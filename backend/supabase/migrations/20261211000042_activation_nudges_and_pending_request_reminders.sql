-- ==============================================================================
-- IDEORA: Wave 1 Automated Lifecycle Nudges & Pending Collaboration Reminders
-- Migration: 20261211000042_activation_nudges_and_pending_request_reminders.sql
--
-- Features:
--   1. Extends `public.email_outbox` `event_type` constraint with:
--      - 'pending_request_reminder'  (48h & 7d escalation to recipient)
--      - 'stale_request_followup'    (14d follow-up to requester)
--      - 'profile_completion_nudge'  (24h onboarding nudge for incomplete bio/skills)
--      - 'draft_idea_reminder'       (48h reminder for unpublished draft ideas)
--   2. Seeds configurable `activation_nudges_config` in `public.platform_settings`.
--   3. Implements idempotent `process_activation_and_retention_nudges(p_dry_run)`
--      and MFA-admin `admin_preview_activation_nudges()` preview RPC.
--   4. Registers bi-hourly pg_cron job `ideora-process-activation-nudges`.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. EXTEND `email_outbox.event_type` CHECK CONSTRAINT
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT c.conname
        FROM pg_catalog.pg_constraint c
        JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'email_outbox'
          AND c.contype = 'c'
          AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%event_type%'
    LOOP
        EXECUTE pg_catalog.format(
            'ALTER TABLE public.email_outbox DROP CONSTRAINT IF EXISTS %I',
            v_con.conname
        );
    END LOOP;

    ALTER TABLE public.email_outbox
        ADD CONSTRAINT chk_email_outbox_event_type CHECK (
            event_type IN (
                'welcome',
                'account_banned',
                'account_suspended',
                'account_unbanned',
                'account_unsuspended',
                'account_suspension_expired',
                'account_review_submitted_admin',
                'account_review_decided',
                'idea_approved',
                'idea_rejected',
                'idea_removed',
                'idea_pending_review',
                'account_warning',
                'moderation_appeal_submitted_admin',
                'moderation_appeal_decided',
                'collaboration_request',
                'role_invited',
                'request_accepted',
                'request_declined',
                'role_filled',
                'new_message',
                'new_message_digest',
                'new_comment',
                'idea_upvoted',
                'feedback_updated',
                'platform_announcement',
                'admin_direct_message',
                'pending_request_reminder',
                'stale_request_followup',
                'profile_completion_nudge',
                'draft_idea_reminder'
            )
        );
END $$;

-- ------------------------------------------------------------------------------
-- 2. SEED `activation_nudges_config` IN `platform_settings`
-- ------------------------------------------------------------------------------
INSERT INTO public.platform_settings (key, value, description)
VALUES (
    'activation_nudges_config',
    pg_catalog.jsonb_build_object(
        'enabled', TRUE,
        'pending_request_48h_enabled', TRUE,
        'pending_request_7d_enabled', TRUE,
        'stale_request_14d_enabled', TRUE,
        'profile_nudge_enabled', TRUE,
        'draft_reminder_enabled', TRUE,
        'max_per_category_per_run', 25
    ),
    'Controls automated lifecycle nudges (pending request reminders, stale follow-ups, incomplete profiles, and draft reminders).'
)
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. PROCESSOR & DRY-RUN PREVIEW RPCS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_activation_and_retention_nudges(
    p_dry_run BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_cfg JSONB := '{}'::jsonb;
    v_enabled BOOLEAN := TRUE;
    v_p48_enabled BOOLEAN := TRUE;
    v_p7d_enabled BOOLEAN := TRUE;
    v_s14d_enabled BOOLEAN := TRUE;
    v_prof_enabled BOOLEAN := TRUE;
    v_draft_enabled BOOLEAN := TRUE;
    v_limit INTEGER := 25;
    v_pending_48h_count INTEGER := 0;
    v_pending_7d_count INTEGER := 0;
    v_stale_14d_count INTEGER := 0;
    v_profile_nudge_count INTEGER := 0;
    v_draft_reminder_count INTEGER := 0;
    v_rec RECORD;
    v_outbox_id UUID;
    v_notif_id UUID;
    v_idem_key TEXT;
BEGIN
    SELECT ps.value INTO v_cfg
    FROM public.platform_settings ps
    WHERE ps.key = 'activation_nudges_config';

    v_enabled := COALESCE((v_cfg->>'enabled')::BOOLEAN, TRUE);
    v_p48_enabled := COALESCE((v_cfg->>'pending_request_48h_enabled')::BOOLEAN, TRUE);
    v_p7d_enabled := COALESCE((v_cfg->>'pending_request_7d_enabled')::BOOLEAN, TRUE);
    v_s14d_enabled := COALESCE((v_cfg->>'stale_request_14d_enabled')::BOOLEAN, TRUE);
    v_prof_enabled := COALESCE((v_cfg->>'profile_nudge_enabled')::BOOLEAN, TRUE);
    v_draft_enabled := COALESCE((v_cfg->>'draft_reminder_enabled')::BOOLEAN, TRUE);
    v_limit := LEAST(GREATEST(COALESCE((v_cfg->>'max_per_category_per_run')::INTEGER, 25), 1), 100);

    IF NOT v_enabled AND NOT COALESCE(p_dry_run, FALSE) THEN
        RETURN pg_catalog.jsonb_build_object(
            'dry_run', COALESCE(p_dry_run, FALSE),
            'enabled', FALSE,
            'pending_48h_count', 0,
            'pending_7d_count', 0,
            'stale_14d_count', 0,
            'profile_nudge_count', 0,
            'draft_reminder_count', 0,
            'total_count', 0
        );
    END IF;

    IF NOT COALESCE(p_dry_run, FALSE) THEN
        PERFORM pg_catalog.set_config('ideora.skip_auto_notification_email', 'true', TRUE);
    END IF;

    -- Category 1: Pending Requests >= 48h and < 7d
    IF v_p48_enabled THEN
        FOR v_rec IN
            SELECT
                cr.id AS request_id,
                cr.idea_id,
                cr.requester_id,
                COALESCE(cr.recipient_id, i.creator_id) AS target_user_id,
                COALESCE(NULLIF(pg_catalog.btrim(tp.full_name), ''), tp.username, 'Builder') AS recipient_name,
                COALESCE(NULLIF(pg_catalog.btrim(rp.full_name), ''), rp.username, 'A builder') AS requester_name,
                rp.username AS requester_username,
                i.title AS idea_title,
                rn.role_title,
                pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now() - cr.created_at) / 86400.0)::INTEGER AS days_waiting
            FROM public.collaboration_requests cr
            LEFT JOIN public.ideas i ON i.id = cr.idea_id AND i.deleted_at IS NULL
            LEFT JOIN public.idea_roles_needed rn ON rn.id = cr.role_id
            JOIN public.profiles tp ON tp.id = COALESCE(cr.recipient_id, i.creator_id)
            JOIN public.profiles rp ON rp.id = cr.requester_id
            JOIN public.profile_security_status s ON s.user_id = tp.id
            LEFT JOIN public.user_settings us ON us.user_id = tp.id
            WHERE cr.status = 'pending'::public.request_status
              AND cr.created_at <= pg_catalog.now() - INTERVAL '48 hours'
              AND cr.created_at > pg_catalog.now() - INTERVAL '7 days'
              AND cr.requester_id != tp.id
              AND (
                  s.account_status = 'active'::public.account_status
                  OR (
                      s.account_status = 'suspended'::public.account_status
                      AND s.suspended_until IS NOT NULL
                      AND s.suspended_until <= pg_catalog.now()
                  )
              )
              AND COALESCE(us.email_collaboration_requests, TRUE) = TRUE
              AND public.resolve_user_email_for_outbox(tp.id, TRUE) IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.email_outbox o
                  WHERE o.idempotency_key = 'nudge:pending_req_48h:' || cr.id::TEXT
              )
            ORDER BY cr.created_at ASC
            LIMIT v_limit
        LOOP
            IF COALESCE(p_dry_run, FALSE) THEN
                v_pending_48h_count := v_pending_48h_count + 1;
            ELSE
                v_idem_key := 'nudge:pending_req_48h:' || v_rec.request_id::TEXT;
                v_outbox_id := public.enqueue_email_outbox(
                    v_idem_key,
                    v_rec.target_user_id,
                    'activity',
                    'pending_request_reminder',
                    pg_catalog.jsonb_build_object(
                        'recipient_name', v_rec.recipient_name,
                        'requester_name', v_rec.requester_name,
                        'requester_username', v_rec.requester_username,
                        'idea_title', v_rec.idea_title,
                        'role_title', v_rec.role_title,
                        'escalation_tier', '48h',
                        'days_waiting', GREATEST(v_rec.days_waiting, 2),
                        'action_path', '/dashboard?tab=incoming'
                    ),
                    NULL,
                    NULL,
                    TRUE
                );
                IF v_outbox_id IS NOT NULL THEN
                    v_pending_48h_count := v_pending_48h_count + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- Category 2: Pending Requests >= 7 days (7-day escalation + paired in-app reminder)
    IF v_p7d_enabled THEN
        FOR v_rec IN
            SELECT
                cr.id AS request_id,
                cr.idea_id,
                cr.requester_id,
                COALESCE(cr.recipient_id, i.creator_id) AS target_user_id,
                COALESCE(NULLIF(pg_catalog.btrim(tp.full_name), ''), tp.username, 'Builder') AS recipient_name,
                COALESCE(NULLIF(pg_catalog.btrim(rp.full_name), ''), rp.username, 'A builder') AS requester_name,
                rp.username AS requester_username,
                i.title AS idea_title,
                rn.role_title,
                pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now() - cr.created_at) / 86400.0)::INTEGER AS days_waiting
            FROM public.collaboration_requests cr
            LEFT JOIN public.ideas i ON i.id = cr.idea_id AND i.deleted_at IS NULL
            LEFT JOIN public.idea_roles_needed rn ON rn.id = cr.role_id
            JOIN public.profiles tp ON tp.id = COALESCE(cr.recipient_id, i.creator_id)
            JOIN public.profiles rp ON rp.id = cr.requester_id
            JOIN public.profile_security_status s ON s.user_id = tp.id
            LEFT JOIN public.user_settings us ON us.user_id = tp.id
            WHERE cr.status = 'pending'::public.request_status
              AND cr.created_at <= pg_catalog.now() - INTERVAL '7 days'
              AND cr.requester_id != tp.id
              AND (
                  s.account_status = 'active'::public.account_status
                  OR (
                      s.account_status = 'suspended'::public.account_status
                      AND s.suspended_until IS NOT NULL
                      AND s.suspended_until <= pg_catalog.now()
                  )
              )
              AND COALESCE(us.email_collaboration_requests, TRUE) = TRUE
              AND public.resolve_user_email_for_outbox(tp.id, TRUE) IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.email_outbox o
                  WHERE o.idempotency_key = 'nudge:pending_req_7d:' || cr.id::TEXT
              )
            ORDER BY cr.created_at ASC
            LIMIT v_limit
        LOOP
            IF COALESCE(p_dry_run, FALSE) THEN
                v_pending_7d_count := v_pending_7d_count + 1;
            ELSE
                v_notif_id := NULL;
                IF NOT EXISTS (
                    SELECT 1
                    FROM public.user_settings us2
                    WHERE us2.user_id = v_rec.target_user_id
                      AND us2.notify_collaboration_requests = FALSE
                ) THEN
                    INSERT INTO public.notifications (
                        recipient_id,
                        actor_id,
                        idea_id,
                        type,
                        title,
                        content
                    ) VALUES (
                        v_rec.target_user_id,
                        v_rec.requester_id,
                        v_rec.idea_id,
                        ('collaboration_request')::public.notification_type,
                        'Pending Request Waiting 7+ Days',
                        v_rec.requester_name || ' has been waiting ' || GREATEST(v_rec.days_waiting, 7)::TEXT || ' days for a response' ||
                        CASE
                            WHEN v_rec.idea_title IS NOT NULL THEN ' on "' || pg_catalog.left(v_rec.idea_title, 100) || '".'
                            ELSE '.'
                        END
                    )
                    RETURNING id INTO v_notif_id;
                END IF;

                v_idem_key := 'nudge:pending_req_7d:' || v_rec.request_id::TEXT;
                v_outbox_id := public.enqueue_email_outbox(
                    v_idem_key,
                    v_rec.target_user_id,
                    'activity',
                    'pending_request_reminder',
                    pg_catalog.jsonb_build_object(
                        'recipient_name', v_rec.recipient_name,
                        'requester_name', v_rec.requester_name,
                        'requester_username', v_rec.requester_username,
                        'idea_title', v_rec.idea_title,
                        'role_title', v_rec.role_title,
                        'escalation_tier', '7d',
                        'days_waiting', GREATEST(v_rec.days_waiting, 7),
                        'action_path', '/dashboard?tab=incoming'
                    ),
                    v_notif_id,
                    NULL,
                    TRUE
                );
                IF v_outbox_id IS NOT NULL THEN
                    v_pending_7d_count := v_pending_7d_count + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- Category 3: Stale Sent Requests >= 14 days (follow-up / re-target nudge to requester)
    IF v_s14d_enabled THEN
        FOR v_rec IN
            SELECT
                cr.id AS request_id,
                cr.requester_id AS target_user_id,
                COALESCE(NULLIF(pg_catalog.btrim(rp.full_name), ''), rp.username, 'Builder') AS recipient_name,
                i.title AS idea_title,
                rn.role_title,
                pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now() - cr.created_at) / 86400.0)::INTEGER AS days_waiting
            FROM public.collaboration_requests cr
            LEFT JOIN public.ideas i ON i.id = cr.idea_id AND i.deleted_at IS NULL
            LEFT JOIN public.idea_roles_needed rn ON rn.id = cr.role_id
            JOIN public.profiles rp ON rp.id = cr.requester_id
            JOIN public.profile_security_status s ON s.user_id = rp.id
            LEFT JOIN public.user_settings us ON us.user_id = rp.id
            WHERE cr.status = 'pending'::public.request_status
              AND cr.created_at <= pg_catalog.now() - INTERVAL '14 days'
              AND (
                  s.account_status = 'active'::public.account_status
                  OR (
                      s.account_status = 'suspended'::public.account_status
                      AND s.suspended_until IS NOT NULL
                      AND s.suspended_until <= pg_catalog.now()
                  )
              )
              AND COALESCE(us.email_request_updates, TRUE) = TRUE
              AND public.resolve_user_email_for_outbox(rp.id, TRUE) IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.email_outbox o
                  WHERE o.idempotency_key = 'nudge:stale_req_14d:' || cr.id::TEXT
              )
            ORDER BY cr.created_at ASC
            LIMIT v_limit
        LOOP
            IF COALESCE(p_dry_run, FALSE) THEN
                v_stale_14d_count := v_stale_14d_count + 1;
            ELSE
                v_idem_key := 'nudge:stale_req_14d:' || v_rec.request_id::TEXT;
                v_outbox_id := public.enqueue_email_outbox(
                    v_idem_key,
                    v_rec.target_user_id,
                    'activity',
                    'stale_request_followup',
                    pg_catalog.jsonb_build_object(
                        'recipient_name', v_rec.recipient_name,
                        'idea_title', v_rec.idea_title,
                        'role_title', v_rec.role_title,
                        'days_waiting', GREATEST(v_rec.days_waiting, 14),
                        'action_path', '/dashboard?tab=sent',
                        'explore_path', '/match'
                    ),
                    NULL,
                    NULL,
                    TRUE
                );
                IF v_outbox_id IS NOT NULL THEN
                    v_stale_14d_count := v_stale_14d_count + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- Category 4: Incomplete Profile 24h Onboarding Nudge
    IF v_prof_enabled THEN
        FOR v_rec IN
            SELECT
                p.id AS target_user_id,
                COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Builder') AS recipient_name,
                (COALESCE(pg_catalog.btrim(p.bio), '') = '') AS missing_bio,
                (COALESCE(pg_catalog.array_length(p.skills, 1), 0) = 0) AS missing_skills,
                (COALESCE(pg_catalog.array_length(p.preferred_roles, 1), 0) = 0) AS missing_roles
            FROM public.profiles p
            JOIN auth.users u ON u.id = p.id
            JOIN public.profile_security_status s ON s.user_id = p.id
            LEFT JOIN public.user_settings us ON us.user_id = p.id
            WHERE u.email_confirmed_at IS NOT NULL
              AND p.created_at <= pg_catalog.now() - INTERVAL '24 hours'
              AND p.created_at >= pg_catalog.now() - INTERVAL '45 days'
              AND (
                  COALESCE(pg_catalog.btrim(p.bio), '') = ''
                  OR COALESCE(pg_catalog.array_length(p.skills, 1), 0) = 0
              )
              AND (
                  s.account_status = 'active'::public.account_status
                  OR (
                      s.account_status = 'suspended'::public.account_status
                      AND s.suspended_until IS NOT NULL
                      AND s.suspended_until <= pg_catalog.now()
                  )
              )
              AND COALESCE(us.email_platform_announcements, TRUE) = TRUE
              AND public.resolve_user_email_for_outbox(p.id, TRUE) IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.email_outbox o
                  WHERE o.idempotency_key = 'nudge:profile_complete_v1:' || p.id::TEXT
              )
            ORDER BY p.created_at ASC
            LIMIT v_limit
        LOOP
            IF COALESCE(p_dry_run, FALSE) THEN
                v_profile_nudge_count := v_profile_nudge_count + 1;
            ELSE
                v_idem_key := 'nudge:profile_complete_v1:' || v_rec.target_user_id::TEXT;
                v_outbox_id := public.enqueue_email_outbox(
                    v_idem_key,
                    v_rec.target_user_id,
                    'activity',
                    'profile_completion_nudge',
                    pg_catalog.jsonb_build_object(
                        'recipient_name', v_rec.recipient_name,
                        'missing_bio', v_rec.missing_bio,
                        'missing_skills', v_rec.missing_skills,
                        'missing_roles', v_rec.missing_roles,
                        'action_path', '/settings'
                    ),
                    NULL,
                    NULL,
                    TRUE
                );
                IF v_outbox_id IS NOT NULL THEN
                    v_profile_nudge_count := v_profile_nudge_count + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- Category 5: Unfinished Draft Ideas >= 48h
    IF v_draft_enabled THEN
        FOR v_rec IN
            SELECT
                i.id AS idea_id,
                i.title AS idea_title,
                i.creator_id AS target_user_id,
                COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Builder') AS recipient_name
            FROM public.ideas i
            JOIN public.profiles p ON p.id = i.creator_id
            JOIN public.profile_security_status s ON s.user_id = p.id
            LEFT JOIN public.user_settings us ON us.user_id = p.id
            WHERE i.status = 'draft'::public.idea_status
              AND i.deleted_at IS NULL
              AND i.updated_at <= pg_catalog.now() - INTERVAL '48 hours'
              AND (
                  s.account_status = 'active'::public.account_status
                  OR (
                      s.account_status = 'suspended'::public.account_status
                      AND s.suspended_until IS NOT NULL
                      AND s.suspended_until <= pg_catalog.now()
                  )
              )
              AND COALESCE(us.email_idea_activity, TRUE) = TRUE
              AND public.resolve_user_email_for_outbox(p.id, TRUE) IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.email_outbox o
                  WHERE o.idempotency_key = 'nudge:draft_idea_48h:' || i.id::TEXT
              )
            ORDER BY i.updated_at ASC
            LIMIT v_limit
        LOOP
            IF COALESCE(p_dry_run, FALSE) THEN
                v_draft_reminder_count := v_draft_reminder_count + 1;
            ELSE
                v_idem_key := 'nudge:draft_idea_48h:' || v_rec.idea_id::TEXT;
                v_outbox_id := public.enqueue_email_outbox(
                    v_idem_key,
                    v_rec.target_user_id,
                    'activity',
                    'draft_idea_reminder',
                    pg_catalog.jsonb_build_object(
                        'recipient_name', v_rec.recipient_name,
                        'idea_id', v_rec.idea_id,
                        'idea_title', v_rec.idea_title,
                        'action_path', '/dashboard?tab=ideas'
                    ),
                    NULL,
                    NULL,
                    TRUE
                );
                IF v_outbox_id IS NOT NULL THEN
                    v_draft_reminder_count := v_draft_reminder_count + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'dry_run', COALESCE(p_dry_run, FALSE),
        'enabled', v_enabled,
        'pending_48h_count', v_pending_48h_count,
        'pending_7d_count', v_pending_7d_count,
        'stale_14d_count', v_stale_14d_count,
        'profile_nudge_count', v_profile_nudge_count,
        'draft_reminder_count', v_draft_reminder_count,
        'total_count', (
            v_pending_48h_count +
            v_pending_7d_count +
            v_stale_14d_count +
            v_profile_nudge_count +
            v_draft_reminder_count
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_activation_and_retention_nudges(BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_activation_and_retention_nudges(BOOLEAN)
    TO service_role;

CREATE OR REPLACE FUNCTION public.admin_preview_activation_nudges()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    RETURN public.process_activation_and_retention_nudges(TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_preview_activation_nudges() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_preview_activation_nudges() TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. REGISTER BI-HOURLY pg_cron JOB (SAFE & IDEMPOTENT)
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
        IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ideora-process-activation-nudges') THEN
            PERFORM cron.schedule(
                'ideora-process-activation-nudges',
                '0 */2 * * *',
                'SELECT public.process_activation_and_retention_nudges(FALSE);'
            );
        END IF;
    END IF;
EXCEPTION
    WHEN OTHERS THEN NULL;
END $$;

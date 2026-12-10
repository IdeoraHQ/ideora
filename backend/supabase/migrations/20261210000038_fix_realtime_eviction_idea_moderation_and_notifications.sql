-- ==============================================================================
-- IDEORA: Realtime Session Eviction, Pre-Moderation Enforcement & Moderation Emails
-- Migration: 20261210000038_fix_realtime_eviction_idea_moderation_and_notifications.sql
--
-- Fixes & Extensions:
--   1. Adds `public.profile_security_status` to `supabase_realtime` publication
--      (with REPLICA IDENTITY FULL) so active frontend sessions receive
--      instant status-change events.
--   2. Extends `public.notification_type` enum ('idea_moderation',
--      'moderation_warning', 'moderation_appeal') and `public.email_outbox`
--      `event_type` CHECK constraint with 7 moderation lifecycle event types.
--   3. Enforces `platform_settings` key `'require_idea_moderation'` securely
--      inside `public.protect_idea_moderation_fields()` without allowing
--      authenticated clients to manipulate moderation metadata, and notifies
--      creators via `trg_notify_idea_premoderation_hold`.
--   4. Updates `public.admin_moderate_idea()` to enforce MFA-verified
--      `public.is_admin()` and emit creator in-app notifications + mandatory
--      transactional lifecycle emails for approved/rejected/removed/pending_review.
--   5. Extends `filter_notification_by_user_preferences()`,
--      `enqueue_email_for_notification()`, and
--      `diagnose_notification_email_eligibility()` to treat `'idea_moderation'`,
--      `'moderation_warning'`, and `'moderation_appeal'` as mandatory lifecycle
--      communications independent of casual activity email toggles.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ADD `public.profile_security_status` TO `supabase_realtime` PUBLICATION
-- ------------------------------------------------------------------------------
ALTER TABLE public.profile_security_status REPLICA IDENTITY FULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (
           SELECT 1
           FROM pg_catalog.pg_publication_tables
           WHERE pubname = 'supabase_realtime'
             AND schemaname = 'public'
             AND tablename = 'profile_security_status'
       ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.profile_security_status;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. EXTEND `notification_type` ENUM & `email_outbox.event_type` CONSTRAINT
-- ------------------------------------------------------------------------------
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'idea_moderation';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'moderation_warning';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'moderation_appeal';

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
                'platform_announcement'
            )
        );
END $$;

-- ------------------------------------------------------------------------------
-- 3. SECURE `require_idea_moderation` ENFORCEMENT & CREATOR HOLD NOTIFICATION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_idea_premoderation_required()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        (
            SELECT (ps.value->>'enabled')::BOOLEAN
            FROM public.platform_settings ps
            WHERE ps.key = 'require_idea_moderation'
        ),
        FALSE
    );
$$;

REVOKE ALL ON FUNCTION public.is_idea_premoderation_required() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_idea_premoderation_required() TO authenticated;

CREATE OR REPLACE FUNCTION public.protect_idea_moderation_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF auth.role() = 'service_role' THEN
        RETURN NEW;
    END IF;

    IF CURRENT_USER IN ('authenticated', 'anon') THEN
        IF TG_OP = 'INSERT' THEN
            IF NEW.moderation_status != 'approved'::public.idea_moderation_status
               OR NEW.moderation_reason IS NOT NULL
               OR NEW.moderated_by IS NOT NULL
               OR NEW.moderated_at IS NOT NULL
               OR NEW.deleted_at IS NOT NULL THEN
                RAISE EXCEPTION 'Unauthorized: Cannot supply moderation or deletion metadata on idea creation.';
            END IF;
            IF NEW.is_community_starter IS TRUE THEN
                RAISE EXCEPTION 'Unauthorized: Only administrators can mark an idea as an Official Starter Initiative.';
            END IF;

            IF NEW.status != 'draft'::public.idea_status
               AND public.is_idea_premoderation_required()
               AND NOT public.is_admin() THEN
                NEW.moderation_status := 'pending_review'::public.idea_moderation_status;
                NEW.moderation_reason := 'Queued for administrator review under platform pre-moderation policy.';
            END IF;
        ELSIF TG_OP = 'UPDATE' THEN
            IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
               OR NEW.moderation_reason IS DISTINCT FROM OLD.moderation_reason
               OR NEW.moderated_by IS DISTINCT FROM OLD.moderated_by
               OR NEW.moderated_at IS DISTINCT FROM OLD.moderated_at
               OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
                RAISE EXCEPTION 'Unauthorized: Idea moderation and deletion fields cannot be modified directly.';
            END IF;
            IF NEW.creator_id IS DISTINCT FROM OLD.creator_id THEN
                RAISE EXCEPTION 'Unauthorized: Idea creator cannot be reassigned.';
            END IF;
            IF NEW.is_community_starter IS DISTINCT FROM OLD.is_community_starter THEN
                RAISE EXCEPTION 'Unauthorized: Starter initiative flag cannot be modified directly.';
            END IF;

            IF OLD.status = 'draft'::public.idea_status
               AND NEW.status != 'draft'::public.idea_status
               AND OLD.moderation_status = 'approved'::public.idea_moderation_status
               AND public.is_idea_premoderation_required()
               AND NOT public.is_admin() THEN
                NEW.moderation_status := 'pending_review'::public.idea_moderation_status;
                NEW.moderation_reason := 'Queued for administrator review under platform pre-moderation policy.';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_idea_moderation_fields() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_protect_idea_moderation_fields ON public.ideas;
CREATE TRIGGER trg_protect_idea_moderation_fields
    BEFORE INSERT OR UPDATE ON public.ideas
    FOR EACH ROW EXECUTE FUNCTION public.protect_idea_moderation_fields();

CREATE OR REPLACE FUNCTION public.handle_idea_premoderation_hold_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_should_notify BOOLEAN := FALSE;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF COALESCE(pg_catalog.current_setting('ideora.skip_premod_hold_notif', TRUE), '') = 'true' THEN
        RETURN NEW;
    END IF;

    IF NEW.status != 'draft'::public.idea_status
       AND NEW.moderation_status = 'pending_review'::public.idea_moderation_status THEN
        IF TG_OP = 'INSERT' THEN
            v_should_notify := TRUE;
        ELSIF OLD.moderation_status != 'pending_review'::public.idea_moderation_status
           OR OLD.status = 'draft'::public.idea_status THEN
            v_should_notify := TRUE;
        END IF;
    END IF;

    IF NOT v_should_notify THEN
        RETURN NEW;
    END IF;

    PERFORM pg_catalog.set_config('ideora.idea_moderation_outcome', 'idea_pending_review', TRUE);
    PERFORM pg_catalog.set_config(
        'ideora.idea_mod_reason',
        COALESCE(NEW.moderation_reason, 'Queued for administrator review under platform pre-moderation policy.'),
        TRUE
    );
    PERFORM pg_catalog.set_config(
        'ideora.idea_mod_dedup_key',
        'premod:' || NEW.id::TEXT || ':' || pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT,
        TRUE
    );

    INSERT INTO public.notifications (
        recipient_id,
        actor_id,
        idea_id,
        type,
        title,
        content
    ) VALUES (
        NEW.creator_id,
        NULL,
        NEW.id,
        ('idea_moderation')::public.notification_type,
        'Idea Submitted for Moderation Review',
        'Your idea "' || pg_catalog.left(COALESCE(NEW.title, 'your idea'), 120) || '" is pending moderator review before appearing in public discovery.'
    );

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'handle_idea_premoderation_hold_notification',
            v_sqlstate, v_errm, v_detail, v_ctx,
            NEW.creator_id, NULL, 'idea_pending_review', NULL,
            pg_catalog.jsonb_build_object('idea_id', NEW.id)
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_idea_premoderation_hold_notification() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_notify_idea_premoderation_hold ON public.ideas;
CREATE TRIGGER trg_notify_idea_premoderation_hold
    AFTER INSERT OR UPDATE OF status, moderation_status ON public.ideas
    FOR EACH ROW EXECUTE FUNCTION public.handle_idea_premoderation_hold_notification();

-- ------------------------------------------------------------------------------
-- 4. UPDATE `admin_moderate_idea` TO NOTIFY & EMAIL CREATOR ON OUTCOME
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_moderate_idea(
    p_idea_id UUID,
    p_moderation_status public.idea_moderation_status,
    p_reason TEXT DEFAULT NULL
)
RETURNS public.ideas
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_idea public.ideas;
    v_updated public.ideas;
    v_clean_reason TEXT;
    v_hist_id UUID;
    v_outcome TEXT;
    v_notif_title TEXT;
    v_notif_content TEXT;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_idea
    FROM public.ideas
    WHERE id = p_idea_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Idea not found.' USING ERRCODE = 'P0002';
    END IF;

    v_clean_reason := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');

    IF p_moderation_status IN ('rejected'::public.idea_moderation_status, 'removed'::public.idea_moderation_status)
       AND v_clean_reason IS NULL THEN
        RAISE EXCEPTION 'A moderation reason is required when rejecting or removing an idea.';
    END IF;

    PERFORM pg_catalog.set_config('ideora.skip_premod_hold_notif', 'true', TRUE);

    UPDATE public.ideas
    SET moderation_status = p_moderation_status,
        moderation_reason = v_clean_reason,
        moderated_by = v_admin_id,
        moderated_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_idea_id
    RETURNING * INTO v_updated;

    INSERT INTO public.idea_moderation_history (
        idea_id, admin_id, previous_status, new_status, reason
    ) VALUES (
        p_idea_id,
        v_admin_id,
        v_idea.moderation_status,
        v_updated.moderation_status,
        v_clean_reason
    )
    RETURNING id INTO v_hist_id;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'admin',
        v_admin_id,
        'idea_moderated',
        'idea',
        p_idea_id,
        pg_catalog.jsonb_build_object(
            'moderation_status', v_idea.moderation_status,
            'moderation_reason', v_idea.moderation_reason
        ),
        pg_catalog.jsonb_build_object(
            'moderation_status', v_updated.moderation_status,
            'moderation_reason', v_updated.moderation_reason
        ),
        v_clean_reason
    );

    IF v_idea.moderation_status IS DISTINCT FROM v_updated.moderation_status THEN
        v_outcome := CASE v_updated.moderation_status
            WHEN 'approved'::public.idea_moderation_status THEN 'idea_approved'
            WHEN 'rejected'::public.idea_moderation_status THEN 'idea_rejected'
            WHEN 'removed'::public.idea_moderation_status THEN 'idea_removed'
            ELSE 'idea_pending_review'
        END;

        v_notif_title := CASE v_updated.moderation_status
            WHEN 'approved'::public.idea_moderation_status THEN 'Idea Approved for Public Discovery'
            WHEN 'rejected'::public.idea_moderation_status THEN 'Idea Moderation Update: Rejected'
            WHEN 'removed'::public.idea_moderation_status THEN 'Idea Removed by Moderation'
            ELSE 'Idea Moved to Moderation Review'
        END;

        v_notif_content := CASE v_updated.moderation_status
            WHEN 'approved'::public.idea_moderation_status THEN
                'Your idea "' || pg_catalog.left(COALESCE(v_updated.title, 'your idea'), 120) || '" has been approved and is visible to Ideora builders.'
            WHEN 'rejected'::public.idea_moderation_status THEN
                'Your idea "' || pg_catalog.left(COALESCE(v_updated.title, 'your idea'), 120) || '" was rejected during moderation.' ||
                CASE WHEN v_clean_reason IS NOT NULL THEN ' Reason: ' || pg_catalog.left(v_clean_reason, 200) ELSE '' END
            WHEN 'removed'::public.idea_moderation_status THEN
                'Your idea "' || pg_catalog.left(COALESCE(v_updated.title, 'your idea'), 120) || '" was removed from Ideora.' ||
                CASE WHEN v_clean_reason IS NOT NULL THEN ' Reason: ' || pg_catalog.left(v_clean_reason, 200) ELSE '' END
            ELSE
                'Your idea "' || pg_catalog.left(COALESCE(v_updated.title, 'your idea'), 120) || '" was placed under moderation review.' ||
                CASE WHEN v_clean_reason IS NOT NULL THEN ' Notes: ' || pg_catalog.left(v_clean_reason, 200) ELSE '' END
        END;

        BEGIN
            PERFORM pg_catalog.set_config('ideora.idea_moderation_outcome', v_outcome, TRUE);
            PERFORM pg_catalog.set_config('ideora.idea_mod_reason', COALESCE(v_clean_reason, ''), TRUE);
            PERFORM pg_catalog.set_config('ideora.idea_mod_dedup_key', v_hist_id::TEXT, TRUE);

            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            ) VALUES (
                v_updated.creator_id,
                CASE WHEN v_updated.creator_id = v_admin_id THEN NULL ELSE v_admin_id END,
                p_idea_id,
                ('idea_moderation')::public.notification_type,
                v_notif_title,
                v_notif_content
            );
        EXCEPTION
            WHEN OTHERS THEN
                GET STACKED DIAGNOSTICS
                    v_sqlstate = RETURNED_SQLSTATE,
                    v_errm = MESSAGE_TEXT,
                    v_detail = PG_EXCEPTION_DETAIL,
                    v_ctx = PG_EXCEPTION_CONTEXT;
                PERFORM public.record_email_enqueue_error(
                    'admin_moderate_idea:notify',
                    v_sqlstate, v_errm, v_detail, v_ctx,
                    v_updated.creator_id, NULL, v_outcome, NULL,
                    pg_catalog.jsonb_build_object('idea_id', p_idea_id)
                );
        END;
    END IF;

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_moderate_idea(UUID, public.idea_moderation_status, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_moderate_idea(UUID, public.idea_moderation_status, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 5. EXTEND NOTIFICATION-TO-EMAIL ROUTER & PREFERENCE FILTER FOR MODERATION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.filter_notification_by_user_preferences()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_prefs public.user_settings;
    v_suppress_in_app BOOLEAN := FALSE;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    -- Always keep critical account review & moderation notices in-app
    IF NEW.type::TEXT IN (
        'account_review',
        'idea_moderation',
        'moderation_warning',
        'moderation_appeal'
    ) THEN
        RETURN NEW;
    END IF;

    SELECT * INTO v_prefs
    FROM public.user_settings
    WHERE user_id = NEW.recipient_id;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF NEW.type::TEXT IN (
        'collaboration_request',
        'request_accepted',
        'request_declined',
        'role_filled'
    ) AND NOT v_prefs.notify_collaboration_requests THEN
        v_suppress_in_app := TRUE;
    ELSIF NEW.type::TEXT = 'new_message'
       AND NOT v_prefs.notify_messages THEN
        v_suppress_in_app := TRUE;
    ELSIF NEW.type::TEXT IN (
        'new_comment',
        'idea_upvoted',
        'feedback_updated'
    ) AND NOT v_prefs.notify_idea_activity THEN
        v_suppress_in_app := TRUE;
    END IF;

    IF v_suppress_in_app THEN
        IF NEW.id IS NULL THEN
            NEW.id := pg_catalog.gen_random_uuid();
        END IF;
        PERFORM pg_catalog.set_config('ideora.muted_notif_enqueued_id', NEW.id::TEXT, TRUE);
        PERFORM public.enqueue_email_for_notification(NEW, NULL);
        RETURN NULL;
    END IF;

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'filter_notification_by_user_preferences',
            v_sqlstate, v_errm, v_detail, v_ctx,
            NEW.recipient_id, NEW.id, NEW.type::TEXT, NULL, '{}'::jsonb
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.filter_notification_by_user_preferences() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.enqueue_email_for_notification(
    p_notif public.notifications,
    p_persisted_notification_id UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_recipient_active BOOLEAN := FALSE;
    v_recipient_name TEXT;
    v_recipient_username TEXT;
    v_actor_name TEXT;
    v_actor_username TEXT;
    v_idea_title TEXT;
    v_idea_slug TEXT;
    v_prefs public.user_settings;
    v_has_prefs BOOLEAN := FALSE;
    v_email_enabled BOOLEAN := TRUE;
    v_event_type TEXT;
    v_transition_cause TEXT;
    v_review_id TEXT;
    v_review_decision TEXT;
    v_admin_notes TEXT;
    v_mod_reason TEXT;
    v_mod_dedup TEXT;
    v_mod_category TEXT;
    v_mod_target_type TEXT;
    v_mod_appeal_role TEXT;
    v_mod_appeal_id TEXT;
    v_conv_id UUID;
    v_throttle public.message_email_throttles;
    v_pair_low UUID;
    v_pair_high UUID;
    v_notif_key_id TEXT;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF p_notif.actor_id IS NOT NULL
       AND p_notif.actor_id = p_notif.recipient_id
       AND p_notif.type::TEXT NOT IN ('idea_moderation', 'moderation_warning', 'moderation_appeal', 'account_review') THEN
        RETURN;
    END IF;

    IF p_persisted_notification_id IS NOT NULL THEN
        v_notif_key_id := p_persisted_notification_id::TEXT;
    ELSE
        v_notif_key_id := 'muted:' || pg_catalog.md5(
            COALESCE(p_notif.recipient_id::TEXT, '') || ':' ||
            COALESCE(p_notif.actor_id::TEXT, '') || ':' ||
            COALESCE(p_notif.idea_id::TEXT, '') || ':' ||
            COALESCE(p_notif.type::TEXT, '') || ':' ||
            COALESCE(p_notif.title, '') || ':' ||
            (pg_catalog.date_part('epoch', pg_catalog.now())::BIGINT / 300)::TEXT
        );
    END IF;

    SELECT full_name, username
    INTO v_recipient_name, v_recipient_username
    FROM public.profiles
    WHERE id = p_notif.recipient_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    v_recipient_name := COALESCE(NULLIF(pg_catalog.btrim(v_recipient_name), ''), v_recipient_username, 'Builder');

    IF p_notif.actor_id IS NOT NULL THEN
        SELECT full_name, username
        INTO v_actor_name, v_actor_username
        FROM public.profiles
        WHERE id = p_notif.actor_id;
        v_actor_name := COALESCE(NULLIF(pg_catalog.btrim(v_actor_name), ''), v_actor_username, 'A builder');
    END IF;

    IF p_notif.idea_id IS NOT NULL THEN
        SELECT title, slug
        INTO v_idea_title, v_idea_slug
        FROM public.ideas
        WHERE id = p_notif.idea_id;
    END IF;

    -- Case A1: Mandatory Account Review & Security Notices
    IF p_notif.type::TEXT = 'account_review' THEN
        v_transition_cause := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.transition_cause', TRUE)), ''), '');
        v_review_id := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_request_id', TRUE)), '');
        v_review_decision := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_decision', TRUE)), '');
        v_admin_notes := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_admin_notes', TRUE)), '');

        IF v_transition_cause = 'appeal_approved' THEN
            RETURN;
        END IF;

        IF v_transition_cause = 'appeal_decided_no_restore' THEN
            PERFORM public.enqueue_email_outbox(
                'lifecycle:review_decided:' || COALESCE(v_review_id, v_notif_key_id),
                p_notif.recipient_id,
                'lifecycle',
                'account_review_decided',
                pg_catalog.jsonb_build_object(
                    'full_name', v_recipient_name,
                    'decision', COALESCE(v_review_decision, 'rejected'),
                    'admin_notes', v_admin_notes,
                    'review_path', '/account-restricted'
                ),
                p_persisted_notification_id,
                NULL,
                FALSE
            );
            RETURN;
        END IF;

        PERFORM public.enqueue_email_outbox(
            'lifecycle:review_admin:' || p_notif.recipient_id::TEXT || ':' || v_notif_key_id,
            p_notif.recipient_id,
            'lifecycle',
            'account_review_submitted_admin',
            pg_catalog.jsonb_build_object(
                'full_name', v_recipient_name,
                'requester_username', v_actor_username,
                'requester_name', v_actor_name,
                'title', p_notif.title,
                'admin_users_path', '/admin/users'
            ),
            p_persisted_notification_id,
            NULL,
            TRUE
        );
        RETURN;
    END IF;

    -- Case A2: Mandatory Idea Moderation Outcomes (approved / rejected / removed / pending_review)
    IF p_notif.type::TEXT = 'idea_moderation' THEN
        v_event_type := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.idea_moderation_outcome', TRUE)), '');
        IF v_event_type IS NULL OR v_event_type NOT IN ('idea_approved', 'idea_rejected', 'idea_removed', 'idea_pending_review') THEN
            IF p_notif.title ILIKE '%Approved%' THEN
                v_event_type := 'idea_approved';
            ELSIF p_notif.title ILIKE '%Rejected%' THEN
                v_event_type := 'idea_rejected';
            ELSIF p_notif.title ILIKE '%Removed%' THEN
                v_event_type := 'idea_removed';
            ELSE
                v_event_type := 'idea_pending_review';
            END IF;
        END IF;

        v_mod_reason := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.idea_mod_reason', TRUE)), '');
        v_mod_dedup := COALESCE(
            NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.idea_mod_dedup_key', TRUE)), ''),
            v_notif_key_id
        );

        PERFORM public.enqueue_email_outbox(
            'lifecycle:' || v_event_type || ':' || v_mod_dedup,
            p_notif.recipient_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'recipient_name', v_recipient_name,
                'idea_id', p_notif.idea_id,
                'idea_title', v_idea_title,
                'idea_slug', v_idea_slug,
                'reason', v_mod_reason,
                'summary_line', pg_catalog.left(COALESCE(p_notif.content, ''), 280),
                'action_path', CASE
                    WHEN v_idea_slug IS NOT NULL AND v_event_type != 'idea_removed' THEN '/ideas/' || v_idea_slug
                    ELSE '/notifications'
                END
            ),
            p_persisted_notification_id,
            NULL,
            TRUE
        );
        RETURN;
    END IF;

    -- Case A3: Mandatory Moderation Warning Notice
    IF p_notif.type::TEXT = 'moderation_warning' THEN
        v_mod_dedup := COALESCE(
            NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_event_id', TRUE)), ''),
            v_notif_key_id
        );
        v_mod_category := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_category', TRUE)), '');
        v_mod_target_type := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_target_type', TRUE)), '');
        v_mod_reason := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_reason', TRUE)), '');

        PERFORM public.enqueue_email_outbox(
            'lifecycle:account_warning:' || v_mod_dedup,
            p_notif.recipient_id,
            'lifecycle',
            'account_warning',
            pg_catalog.jsonb_build_object(
                'recipient_name', v_recipient_name,
                'category', v_mod_category,
                'target_type', v_mod_target_type,
                'reason', v_mod_reason,
                'summary_line', pg_catalog.left(COALESCE(p_notif.content, ''), 280),
                'appeal_path', '/notifications'
            ),
            p_persisted_notification_id,
            NULL,
            FALSE
        );
        RETURN;
    END IF;

    -- Case A4: Mandatory Content Moderation Appeal Notices (admin alerts & appellant outcomes)
    IF p_notif.type::TEXT = 'moderation_appeal' THEN
        v_mod_appeal_role := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_appeal_role', TRUE)), ''), '');
        v_mod_appeal_id := COALESCE(
            NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_appeal_id', TRUE)), ''),
            v_notif_key_id
        );
        v_mod_target_type := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.mod_target_type', TRUE)), '');

        IF v_mod_appeal_role = 'appellant' THEN
            v_review_decision := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_decision', TRUE)), ''), 'reviewed');
            v_admin_notes := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_admin_notes', TRUE)), '');

            PERFORM public.enqueue_email_outbox(
                'lifecycle:mod_appeal_decided:' || v_mod_appeal_id,
                p_notif.recipient_id,
                'lifecycle',
                'moderation_appeal_decided',
                pg_catalog.jsonb_build_object(
                    'recipient_name', v_recipient_name,
                    'decision', v_review_decision,
                    'target_type', v_mod_target_type,
                    'admin_notes', v_admin_notes,
                    'action_path', '/notifications'
                ),
                p_persisted_notification_id,
                NULL,
                FALSE
            );
            RETURN;
        END IF;

        PERFORM public.enqueue_email_outbox(
            'lifecycle:mod_appeal_admin:' || p_notif.recipient_id::TEXT || ':' || v_mod_appeal_id,
            p_notif.recipient_id,
            'lifecycle',
            'moderation_appeal_submitted_admin',
            pg_catalog.jsonb_build_object(
                'full_name', v_recipient_name,
                'requester_username', v_actor_username,
                'requester_name', v_actor_name,
                'target_type', v_mod_target_type,
                'title', p_notif.title,
                'admin_reports_path', '/admin/reports?tab=appeals'
            ),
            p_persisted_notification_id,
            NULL,
            TRUE
        );
        RETURN;
    END IF;

    -- Case B: Ordinary platform activity notifications — enforce active status & user email preferences
    SELECT EXISTS (
        SELECT 1
        FROM public.profile_security_status s
        WHERE s.user_id = p_notif.recipient_id
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          )
    ) INTO v_recipient_active;

    IF NOT v_recipient_active THEN
        RETURN;
    END IF;

    SELECT * INTO v_prefs
    FROM public.user_settings
    WHERE user_id = p_notif.recipient_id;
    v_has_prefs := FOUND;

    IF p_notif.type::TEXT = 'collaboration_request' THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_collaboration_requests ELSE TRUE END;
        v_event_type := CASE
            WHEN p_notif.title ILIKE '%Invitation%' THEN 'role_invited'
            ELSE 'collaboration_request'
        END;
    ELSIF p_notif.type::TEXT IN (
        'request_accepted',
        'request_declined',
        'role_filled'
    ) THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_request_updates ELSE TRUE END;
        v_event_type := p_notif.type::TEXT;
    ELSIF p_notif.type::TEXT = 'new_message' THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_messages ELSE TRUE END;
        v_event_type := 'new_message';
    ELSIF p_notif.type::TEXT IN (
        'new_comment',
        'idea_upvoted',
        'feedback_updated'
    ) THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_idea_activity ELSE TRUE END;
        v_event_type := p_notif.type::TEXT;
    ELSE
        RETURN;
    END IF;

    IF NOT COALESCE(v_email_enabled, TRUE) THEN
        RETURN;
    END IF;

    IF v_event_type = 'new_message' THEN
        IF p_notif.actor_id IS NULL THEN
            RETURN;
        END IF;

        v_pair_low := LEAST(p_notif.recipient_id, p_notif.actor_id);
        v_pair_high := GREATEST(p_notif.recipient_id, p_notif.actor_id);

        SELECT c.id INTO v_conv_id
        FROM public.conversations c
        WHERE LEAST(c.creator_id, c.requester_id) = v_pair_low
          AND GREATEST(c.creator_id, c.requester_id) = v_pair_high
        ORDER BY c.last_message_at DESC
        LIMIT 1;

        IF v_conv_id IS NULL THEN
            RETURN;
        END IF;

        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('msg_email:' || p_notif.recipient_id::TEXT || ':' || p_notif.actor_id::TEXT)
        );

        SELECT * INTO v_throttle
        FROM public.message_email_throttles
        WHERE recipient_user_id = p_notif.recipient_id
          AND sender_user_id = p_notif.actor_id
        FOR UPDATE;

        IF NOT FOUND OR v_throttle.cooldown_until <= pg_catalog.now() THEN
            PERFORM public.enqueue_email_outbox(
                'activity:new_message:' || v_notif_key_id,
                p_notif.recipient_id,
                'activity',
                'new_message',
                pg_catalog.jsonb_build_object(
                    'recipient_name', v_recipient_name,
                    'actor_name', v_actor_name,
                    'actor_username', v_actor_username,
                    'conversation_id', v_conv_id,
                    'idea_title', v_idea_title,
                    'messages_path', '/messages?id=' || v_conv_id::TEXT
                ),
                p_persisted_notification_id,
                NULL,
                TRUE
            );

            INSERT INTO public.message_email_throttles (
                recipient_user_id,
                sender_user_id,
                conversation_id,
                last_immediate_email_at,
                cooldown_until,
                pending_unread_count,
                first_pending_at,
                last_pending_at,
                updated_at
            )
            VALUES (
                p_notif.recipient_id,
                p_notif.actor_id,
                v_conv_id,
                pg_catalog.now(),
                pg_catalog.now() + INTERVAL '15 minutes',
                0,
                NULL,
                NULL,
                pg_catalog.now()
            )
            ON CONFLICT (recipient_user_id, sender_user_id) DO UPDATE
            SET
                conversation_id = EXCLUDED.conversation_id,
                last_immediate_email_at = EXCLUDED.last_immediate_email_at,
                cooldown_until = EXCLUDED.cooldown_until,
                pending_unread_count = 0,
                first_pending_at = NULL,
                last_pending_at = NULL,
                updated_at = pg_catalog.now();
        ELSE
            UPDATE public.message_email_throttles
            SET
                conversation_id = v_conv_id,
                pending_unread_count = pending_unread_count + 1,
                first_pending_at = COALESCE(first_pending_at, pg_catalog.now()),
                last_pending_at = pg_catalog.now(),
                updated_at = pg_catalog.now()
            WHERE recipient_user_id = p_notif.recipient_id
              AND sender_user_id = p_notif.actor_id;
        END IF;

        RETURN;
    END IF;

    PERFORM public.enqueue_email_outbox(
        'activity:' || v_event_type || ':' || v_notif_key_id,
        p_notif.recipient_id,
        'activity',
        v_event_type,
        pg_catalog.jsonb_build_object(
            'recipient_name', v_recipient_name,
            'actor_id', p_notif.actor_id,
            'actor_name', v_actor_name,
            'actor_username', v_actor_username,
            'idea_id', p_notif.idea_id,
            'idea_title', v_idea_title,
            'idea_slug', v_idea_slug,
            'title', p_notif.title,
            'summary_line', pg_catalog.left(COALESCE(p_notif.content, ''), 240),
            'action_path', CASE
                WHEN v_idea_slug IS NOT NULL THEN '/ideas/' || v_idea_slug
                WHEN p_notif.type::TEXT = 'feedback_updated' THEN '/feedback'
                WHEN p_notif.type::TEXT IN ('request_accepted', 'collaboration_request') THEN '/dashboard'
                ELSE '/notifications'
            END
        ),
        p_persisted_notification_id,
        NULL,
        TRUE
    );
EXCEPTION
    WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;

        PERFORM public.record_email_enqueue_error(
            'enqueue_email_for_notification',
            v_sqlstate, v_errm, v_detail, v_ctx,
            p_notif.recipient_id,
            p_persisted_notification_id,
            COALESCE(v_event_type, p_notif.type::TEXT),
            v_notif_key_id,
            pg_catalog.jsonb_build_object(
                'notification_type', p_notif.type::TEXT,
                'persisted', (p_persisted_notification_id IS NOT NULL)
            )
        );
        RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_email_for_notification(public.notifications, UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.diagnose_notification_email_eligibility(
    p_notification_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_notif public.notifications;
    v_recipient_active BOOLEAN := FALSE;
    v_has_confirmed_email BOOLEAN := FALSE;
    v_prefs public.user_settings;
    v_has_prefs BOOLEAN := FALSE;
    v_pref_enabled BOOLEAN := TRUE;
    v_existing_outbox_id UUID;
    v_is_mandatory_security BOOLEAN := FALSE;
    v_reason TEXT := 'eligible';
BEGIN
    IF auth.role() != 'service_role' AND (auth.uid() IS NULL OR NOT public.is_admin()) THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator or service_role access required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_notif
    FROM public.notifications
    WHERE id = p_notification_id;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'notification_id', p_notification_id,
            'eligible', FALSE,
            'reason', 'notification_not_found'
        );
    END IF;

    v_is_mandatory_security := v_notif.type::TEXT IN (
        'account_review',
        'idea_moderation',
        'moderation_warning',
        'moderation_appeal'
    );

    SELECT id INTO v_existing_outbox_id
    FROM public.email_outbox
    WHERE notification_id = p_notification_id
    LIMIT 1;

    SELECT EXISTS (
        SELECT 1
        FROM public.profile_security_status s
        WHERE s.user_id = v_notif.recipient_id
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          )
    ) INTO v_recipient_active;

    v_has_confirmed_email := (
        public.resolve_user_email_for_outbox(
            v_notif.recipient_id,
            v_notif.type::TEXT IN ('idea_moderation') OR NOT v_is_mandatory_security
        ) IS NOT NULL
    );

    SELECT * INTO v_prefs
    FROM public.user_settings
    WHERE user_id = v_notif.recipient_id;
    v_has_prefs := FOUND;

    IF v_is_mandatory_security THEN
        v_pref_enabled := TRUE;
    ELSIF v_notif.type::TEXT = 'collaboration_request' THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_collaboration_requests ELSE TRUE END;
    ELSIF v_notif.type::TEXT IN ('request_accepted', 'request_declined', 'role_filled') THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_request_updates ELSE TRUE END;
    ELSIF v_notif.type::TEXT = 'new_message' THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_messages ELSE TRUE END;
    ELSIF v_notif.type::TEXT IN ('new_comment', 'idea_upvoted', 'feedback_updated') THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_idea_activity ELSE TRUE END;
    ELSE
        v_pref_enabled := TRUE;
    END IF;

    IF NOT v_is_mandatory_security AND v_notif.actor_id IS NOT NULL AND v_notif.actor_id = v_notif.recipient_id THEN
        v_reason := 'actor_equals_recipient';
    ELSIF v_existing_outbox_id IS NOT NULL THEN
        v_reason := 'already_queued';
    ELSIF NOT v_is_mandatory_security AND NOT v_recipient_active THEN
        v_reason := 'recipient_restricted';
    ELSIF NOT v_has_confirmed_email THEN
        v_reason := 'recipient_email_missing_or_unconfirmed';
    ELSIF NOT v_is_mandatory_security AND NOT COALESCE(v_pref_enabled, TRUE) THEN
        v_reason := 'recipient_email_preference_disabled';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'notification_id', v_notif.id,
        'type', v_notif.type::TEXT,
        'eligible', (v_reason = 'eligible'),
        'mandatory_security', v_is_mandatory_security,
        'reason', v_reason,
        'recipient_active', v_recipient_active,
        'has_confirmed_email', v_has_confirmed_email,
        'email_preference_enabled', COALESCE(v_pref_enabled, TRUE),
        'existing_outbox_id', v_existing_outbox_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.diagnose_notification_email_eligibility(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnose_notification_email_eligibility(UUID) TO authenticated, service_role;

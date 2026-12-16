-- ==============================================================================
-- IDEORA: Admin Communications Center (Direct Notices, Controlled Broadcasts,
--         Drafts, Delivery Tracking, Signed Unsubscribe & Resend Webhooks)
-- Migration: 20261211000041_admin_communications_center.sql
--
-- Reuses existing infrastructure without duplication:
--   - public.email_outbox + send-transactional-emails worker
--   - public.notifications + user_settings (notify_platform_announcements,
--     email_platform_announcements)
--   - public.admin_audit_logs + public.platform_settings
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. EXTEND ENUMS, CHECK CONSTRAINTS & WEBHOOK DELIVERY TRACKING COLUMNS
-- ------------------------------------------------------------------------------
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'platform_announcement';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'admin_message';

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
                'admin_direct_message'
            )
        );
END $$;

ALTER TABLE public.email_outbox
    ADD COLUMN IF NOT EXISTS provider_delivery_status TEXT,
    ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS bounced_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_webhook_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_email_outbox_provider_message_id
    ON public.email_outbox(provider_message_id)
    WHERE provider_message_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. SEED CONTROLLED BROADCAST ROLLOUT CONFIGURATION IN `platform_settings`
-- ------------------------------------------------------------------------------
INSERT INTO public.platform_settings (key, value, description)
VALUES (
    'admin_communications_config',
    pg_catalog.jsonb_build_object(
        'full_community_broadcast_enabled', FALSE,
        'max_controlled_broadcast_recipients', 10
    ),
    'Controls phased broadcast rollout and recipient safety limits for the Admin Communications Center.'
)
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. STRICT MFA-VERIFIED ADMIN HELPER (REQUIRES AAL2 + VERIFIED TOTP FACTOR)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_strict_mfa_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT auth.uid() IS NOT NULL
    AND COALESCE(auth.jwt()->>'aal', 'aal1') = 'aal2'
    AND EXISTS (
        SELECT 1
        FROM auth.mfa_factors mf
        WHERE mf.user_id = auth.uid()
          AND mf.status = 'verified'
    )
    AND EXISTS (
        SELECT 1
        FROM public.profiles p
        JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE p.id = auth.uid()
          AND p.role = 'admin'::public.user_role
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          )
    );
$$;

REVOKE ALL ON FUNCTION public.is_strict_mfa_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_strict_mfa_admin() TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. ADMIN COMMUNICATIONS & PER-RECIPIENT TRACKING TABLES
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_communications (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    mode TEXT NOT NULL CHECK (mode IN ('direct', 'broadcast')),
    communication_class TEXT NOT NULL DEFAULT 'optional_announcement' CHECK (
        communication_class IN ('essential_account', 'optional_announcement')
    ),
    CONSTRAINT chk_broadcast_must_be_optional CHECK (
        mode = 'direct' OR communication_class = 'optional_announcement'
    ),
    channel TEXT NOT NULL DEFAULT 'both' CHECK (
        channel IN ('email', 'in_app', 'both')
    ),
    target_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    audience_segment TEXT CHECK (
        audience_segment IS NULL
        OR audience_segment IN (
            'selected_users',
            'all_eligible',
            'founders',
            'collaborators',
            'active_users'
        )
    ),
    selected_user_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    cta_label TEXT,
    cta_path TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (
        status IN ('draft', 'sent', 'cancelled')
    ),
    send_idempotency_key TEXT UNIQUE,
    targeted_count INTEGER NOT NULL DEFAULT 0 CHECK (targeted_count >= 0),
    in_app_sent_count INTEGER NOT NULL DEFAULT 0 CHECK (in_app_sent_count >= 0),
    email_queued_count INTEGER NOT NULL DEFAULT 0 CHECK (email_queued_count >= 0),
    skipped_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    sent_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.admin_communication_recipients (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    communication_id UUID NOT NULL REFERENCES public.admin_communications(id) ON DELETE CASCADE,
    recipient_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    in_app_status TEXT NOT NULL CHECK (
        in_app_status IN ('not_requested', 'delivered', 'skipped_preference', 'skipped_inactive')
    ),
    notification_id UUID REFERENCES public.notifications(id) ON DELETE SET NULL,
    email_enqueue_status TEXT NOT NULL CHECK (
        email_enqueue_status IN (
            'not_requested',
            'queued',
            'skipped_preference',
            'skipped_unconfirmed',
            'skipped_inactive'
        )
    ),
    email_outbox_id UUID REFERENCES public.email_outbox(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    UNIQUE (communication_id, recipient_user_id)
);

CREATE INDEX IF NOT EXISTS idx_admin_communications_status_updated
    ON public.admin_communications(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_communications_sent_at
    ON public.admin_communications(sent_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_comm_recipients_comm_created
    ON public.admin_communication_recipients(communication_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_admin_comm_recipients_outbox
    ON public.admin_communication_recipients(email_outbox_id)
    WHERE email_outbox_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_admin_communications_updated_at ON public.admin_communications;
CREATE TRIGGER set_admin_communications_updated_at
    BEFORE UPDATE ON public.admin_communications
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.admin_communications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_communication_recipients ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.admin_communications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.admin_communication_recipients FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 5. PREVENT NOTIFICATION-TRIGGER DOUBLE EMAILS & WIRE ANNOUNCEMENT PREFERENCES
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
    v_skip_auto_email BOOLEAN := (
        COALESCE(pg_catalog.current_setting('ideora.skip_auto_notification_email', TRUE), '') = 'true'
    );
    v_admin_comm_class TEXT := COALESCE(
        NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.admin_comm_class', TRUE)), ''),
        'optional_announcement'
    );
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

    -- Essential 1:1 admin notices bypass optional announcement in-app filters
    IF NEW.type::TEXT = 'admin_message' AND v_admin_comm_class = 'essential_account' THEN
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
    ELSIF NEW.type::TEXT IN (
        'platform_announcement',
        'admin_message'
    ) AND NOT v_prefs.notify_platform_announcements THEN
        v_suppress_in_app := TRUE;
    END IF;

    IF v_suppress_in_app THEN
        IF NOT v_skip_auto_email THEN
            IF NEW.id IS NULL THEN
                NEW.id := pg_catalog.gen_random_uuid();
            END IF;
            PERFORM pg_catalog.set_config('ideora.muted_notif_enqueued_id', NEW.id::TEXT, TRUE);
            PERFORM public.enqueue_email_for_notification(NEW, NULL);
        END IF;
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

CREATE OR REPLACE FUNCTION public.handle_notification_inserted_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF COALESCE(pg_catalog.current_setting('ideora.skip_auto_notification_email', TRUE), '') = 'true' THEN
        RETURN NEW;
    END IF;

    IF NEW.id IS NOT NULL
       AND COALESCE(pg_catalog.current_setting('ideora.muted_notif_enqueued_id', TRUE), '') = NEW.id::TEXT THEN
        RETURN NEW;
    END IF;

    PERFORM public.enqueue_email_for_notification(NEW, NEW.id);
    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'handle_notification_inserted_email',
            v_sqlstate,
            v_errm,
            v_detail,
            v_ctx,
            NEW.recipient_id,
            NEW.id,
            NEW.type::TEXT,
            NULL,
            '{}'::jsonb
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_notification_inserted_email() FROM PUBLIC;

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
       AND p_notif.type::TEXT NOT IN (
           'idea_moderation',
           'moderation_warning',
           'moderation_appeal',
           'account_review',
           'platform_announcement',
           'admin_message'
       ) THEN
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

    -- Case A2: Mandatory Idea Moderation Outcomes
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

    -- Case A4: Mandatory Content Moderation Appeal Notices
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

    -- Case B: Ordinary platform activity notifications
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
    ELSIF p_notif.type::TEXT = 'platform_announcement' THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_platform_announcements ELSE TRUE END;
        v_event_type := 'platform_announcement';
    ELSIF p_notif.type::TEXT = 'admin_message' THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_platform_announcements ELSE TRUE END;
        v_event_type := 'admin_direct_message';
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
            'summary_line', pg_catalog.left(COALESCE(p_notif.content, ''), 500),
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

-- ------------------------------------------------------------------------------
-- 6. ADMIN COMMUNICATIONS RPCs (STRICT AAL2 MFA ADMIN ONLY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_search_communication_recipients(
    p_query TEXT DEFAULT '',
    p_limit INTEGER DEFAULT 15
)
RETURNS TABLE (
    user_id UUID,
    username TEXT,
    full_name TEXT,
    avatar_url TEXT,
    role public.user_role,
    email TEXT,
    email_confirmed BOOLEAN,
    effective_account_status TEXT,
    notify_platform_announcements BOOLEAN,
    email_platform_announcements BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_search TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_query, '')), '');
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 15), 1), 50);
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        p.id AS user_id,
        p.username,
        p.full_name,
        p.avatar_url,
        p.role,
        u.email::TEXT AS email,
        (u.email_confirmed_at IS NOT NULL) AS email_confirmed,
        CASE
            WHEN s.account_status = 'suspended'::public.account_status
                 AND s.suspended_until IS NOT NULL
                 AND s.suspended_until <= pg_catalog.now() THEN 'active'
            ELSE COALESCE(s.account_status::TEXT, 'unknown')
        END AS effective_account_status,
        COALESCE(us.notify_platform_announcements, TRUE) AS notify_platform_announcements,
        COALESCE(us.email_platform_announcements, TRUE) AS email_platform_announcements
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
    LEFT JOIN public.profile_security_status s ON s.user_id = p.id
    LEFT JOIN public.user_settings us ON us.user_id = p.id
    WHERE (
        v_search IS NULL
        OR p.full_name ILIKE '%' || v_search || '%'
        OR p.username ILIKE '%' || v_search || '%'
        OR COALESCE(u.email::TEXT, '') ILIKE '%' || v_search || '%'
    )
    ORDER BY
        CASE
            WHEN v_search IS NOT NULL AND (
                pg_catalog.lower(p.username) = pg_catalog.lower(v_search)
                OR pg_catalog.lower(COALESCE(u.email::TEXT, '')) = pg_catalog.lower(v_search)
            ) THEN 0
            ELSE 1
        END ASC,
        p.created_at DESC
    LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_search_communication_recipients(TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_search_communication_recipients(TEXT, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_estimate_communication_audience(
    p_mode TEXT DEFAULT 'direct',
    p_communication_class TEXT DEFAULT 'optional_announcement',
    p_channel TEXT DEFAULT 'both',
    p_audience_segment TEXT DEFAULT NULL,
    p_target_user_id UUID DEFAULT NULL,
    p_selected_user_ids UUID[] DEFAULT '{}'::UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_cfg JSONB;
    v_full_enabled BOOLEAN := FALSE;
    v_max_controlled INTEGER := 10;
    v_total_candidates INTEGER := 0;
    v_eligible_in_app INTEGER := 0;
    v_eligible_email INTEGER := 0;
    v_deliverable INTEGER := 0;
    v_skipped_inactive INTEGER := 0;
    v_skipped_unconfirmed INTEGER := 0;
    v_skipped_preference INTEGER := 0;
    v_allowed_by_guard BOOLEAN := TRUE;
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    SELECT ps.value INTO v_cfg
    FROM public.platform_settings ps
    WHERE ps.key = 'admin_communications_config';

    v_full_enabled := COALESCE((v_cfg->>'full_community_broadcast_enabled')::BOOLEAN, FALSE);
    v_max_controlled := LEAST(
        GREATEST(COALESCE((v_cfg->>'max_controlled_broadcast_recipients')::INTEGER, 10), 1),
        500
    );

    WITH candidates AS (
        SELECT
            p.id,
            p.role,
            CASE
                WHEN s.account_status = 'active'::public.account_status THEN TRUE
                WHEN s.account_status = 'suspended'::public.account_status
                     AND s.suspended_until IS NOT NULL
                     AND s.suspended_until <= pg_catalog.now() THEN TRUE
                ELSE FALSE
            END AS is_active,
            COALESCE(us.notify_platform_announcements, TRUE) AS opt_in_app,
            COALESCE(us.email_platform_announcements, TRUE) AS opt_email,
            (
                public.resolve_user_email_for_outbox(
                    p.id,
                    (p_communication_class != 'essential_account')
                ) IS NOT NULL
            ) AS has_deliverable_email
        FROM public.profiles p
        LEFT JOIN public.profile_security_status s ON s.user_id = p.id
        LEFT JOIN public.user_settings us ON us.user_id = p.id
        WHERE (
            (p_mode = 'direct' AND p.id = p_target_user_id)
            OR (
                p_mode = 'broadcast'
                AND (
                    (p_audience_segment = 'selected_users' AND p.id = ANY(COALESCE(p_selected_user_ids, '{}'::UUID[])))
                    OR p_audience_segment = 'all_eligible'
                    OR (p_audience_segment = 'founders' AND (
                        p.role = 'founder'::public.user_role
                        OR EXISTS (
                            SELECT 1
                            FROM public.ideas i
                            WHERE i.creator_id = p.id
                              AND i.deleted_at IS NULL
                        )
                    ))
                    OR (p_audience_segment = 'collaborators' AND p.role = 'collaborator'::public.user_role)
                    OR (p_audience_segment = 'active_users' AND (
                        s.account_status = 'active'::public.account_status
                        OR (
                            s.account_status = 'suspended'::public.account_status
                            AND s.suspended_until IS NOT NULL
                            AND s.suspended_until <= pg_catalog.now()
                        )
                    ))
                )
            )
        )
    ),
    evaluated AS (
        SELECT
            c.*,
            (
                p_channel IN ('in_app', 'both')
                AND (
                    p_communication_class = 'essential_account'
                    OR (c.is_active AND c.opt_in_app)
                )
            ) AS can_in_app,
            (
                p_channel IN ('email', 'both')
                AND c.has_deliverable_email
                AND (
                    p_communication_class = 'essential_account'
                    OR (c.is_active AND c.opt_email)
                )
            ) AS can_email
        FROM candidates c
    )
    SELECT
        COUNT(*)::INTEGER,
        COUNT(*) FILTER (WHERE can_in_app)::INTEGER,
        COUNT(*) FILTER (WHERE can_email)::INTEGER,
        COUNT(*) FILTER (WHERE can_in_app OR can_email)::INTEGER,
        COUNT(*) FILTER (WHERE p_communication_class != 'essential_account' AND NOT is_active)::INTEGER,
        COUNT(*) FILTER (
            WHERE p_channel IN ('email', 'both')
              AND NOT has_deliverable_email
              AND (p_communication_class = 'essential_account' OR is_active)
        )::INTEGER,
        COUNT(*) FILTER (
            WHERE p_communication_class != 'essential_account'
              AND is_active
              AND NOT (can_in_app OR can_email)
              AND (
                  (p_channel = 'in_app' AND NOT opt_in_app)
                  OR (p_channel = 'email' AND has_deliverable_email AND NOT opt_email)
                  OR (p_channel = 'both' AND NOT opt_in_app AND (NOT has_deliverable_email OR NOT opt_email))
              )
        )::INTEGER
    INTO
        v_total_candidates,
        v_eligible_in_app,
        v_eligible_email,
        v_deliverable,
        v_skipped_inactive,
        v_skipped_unconfirmed,
        v_skipped_preference
    FROM evaluated;

    IF p_mode = 'broadcast' THEN
        IF COALESCE(p_audience_segment, '') != 'selected_users' AND NOT v_full_enabled THEN
            v_allowed_by_guard := FALSE;
        ELSIF NOT v_full_enabled AND v_total_candidates > v_max_controlled THEN
            v_allowed_by_guard := FALSE;
        END IF;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'total_candidates', COALESCE(v_total_candidates, 0),
        'eligible_in_app_count', COALESCE(v_eligible_in_app, 0),
        'eligible_email_count', COALESCE(v_eligible_email, 0),
        'deliverable_recipient_count', COALESCE(v_deliverable, 0),
        'skipped_inactive_count', COALESCE(v_skipped_inactive, 0),
        'skipped_unconfirmed_email_count', COALESCE(v_skipped_unconfirmed, 0),
        'skipped_preference_count', COALESCE(v_skipped_preference, 0),
        'full_community_broadcast_enabled', v_full_enabled,
        'max_controlled_broadcast_recipients', v_max_controlled,
        'is_allowed_by_rollout_guard', v_allowed_by_guard
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_estimate_communication_audience(TEXT, TEXT, TEXT, TEXT, UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_estimate_communication_audience(TEXT, TEXT, TEXT, TEXT, UUID, UUID[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_save_communication_draft(
    p_draft_id UUID DEFAULT NULL,
    p_mode TEXT DEFAULT 'direct',
    p_communication_class TEXT DEFAULT 'optional_announcement',
    p_channel TEXT DEFAULT 'both',
    p_target_user_id UUID DEFAULT NULL,
    p_audience_segment TEXT DEFAULT NULL,
    p_selected_user_ids UUID[] DEFAULT '{}'::UUID[],
    p_subject TEXT DEFAULT '',
    p_body TEXT DEFAULT '',
    p_cta_label TEXT DEFAULT NULL,
    p_cta_path TEXT DEFAULT NULL
)
RETURNS public.admin_communications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID := auth.uid();
    v_mode TEXT := pg_catalog.btrim(COALESCE(p_mode, 'direct'));
    v_class TEXT := pg_catalog.btrim(COALESCE(p_communication_class, 'optional_announcement'));
    v_channel TEXT := pg_catalog.btrim(COALESCE(p_channel, 'both'));
    v_segment TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_audience_segment, '')), '');
    v_subject TEXT := pg_catalog.left(pg_catalog.btrim(COALESCE(p_subject, '')), 200);
    v_body TEXT := pg_catalog.left(pg_catalog.btrim(COALESCE(p_body, '')), 8000);
    v_cta_label TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_cta_label, '')), 60), '');
    v_cta_path TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_cta_path, '')), 240), '');
    v_selected_ids UUID[] := '{}'::UUID[];
    v_existing public.admin_communications;
    v_saved public.admin_communications;
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    IF v_mode NOT IN ('direct', 'broadcast') THEN
        RAISE EXCEPTION 'Invalid communication mode.';
    END IF;
    IF v_class NOT IN ('essential_account', 'optional_announcement') THEN
        RAISE EXCEPTION 'Invalid communication classification.';
    END IF;
    IF v_mode = 'broadcast' THEN
        v_class := 'optional_announcement';
    END IF;
    IF v_channel NOT IN ('email', 'in_app', 'both') THEN
        RAISE EXCEPTION 'Invalid delivery channel.';
    END IF;
    IF v_cta_path IS NOT NULL AND (v_cta_path NOT LIKE '/%' OR v_cta_path LIKE '//%') THEN
        RAISE EXCEPTION 'Optional CTA path must be a relative in-app route starting with "/".';
    END IF;

    SELECT COALESCE(ARRAY_AGG(DISTINCT x ORDER BY x), '{}'::UUID[])
    INTO v_selected_ids
    FROM pg_catalog.unnest(COALESCE(p_selected_user_ids, '{}'::UUID[])) AS x
    WHERE x IS NOT NULL;

    IF p_draft_id IS NOT NULL THEN
        SELECT * INTO v_existing
        FROM public.admin_communications
        WHERE id = p_draft_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Draft not found.' USING ERRCODE = 'P0002';
        END IF;

        IF v_existing.status != 'draft' THEN
            RAISE EXCEPTION 'Sent or cancelled communications cannot be modified as drafts.';
        END IF;

        UPDATE public.admin_communications
        SET
            mode = v_mode,
            communication_class = v_class,
            channel = v_channel,
            target_user_id = CASE WHEN v_mode = 'direct' THEN p_target_user_id ELSE NULL END,
            audience_segment = CASE WHEN v_mode = 'broadcast' THEN COALESCE(v_segment, 'selected_users') ELSE NULL END,
            selected_user_ids = CASE WHEN v_mode = 'broadcast' THEN v_selected_ids ELSE '{}'::UUID[] END,
            subject = v_subject,
            body = v_body,
            cta_label = v_cta_label,
            cta_path = v_cta_path,
            updated_by = v_admin_id,
            updated_at = pg_catalog.now()
        WHERE id = p_draft_id
        RETURNING * INTO v_saved;
    ELSE
        INSERT INTO public.admin_communications (
            mode,
            communication_class,
            channel,
            target_user_id,
            audience_segment,
            selected_user_ids,
            subject,
            body,
            cta_label,
            cta_path,
            status,
            created_by,
            updated_by
        )
        VALUES (
            v_mode,
            v_class,
            v_channel,
            CASE WHEN v_mode = 'direct' THEN p_target_user_id ELSE NULL END,
            CASE WHEN v_mode = 'broadcast' THEN COALESCE(v_segment, 'selected_users') ELSE NULL END,
            CASE WHEN v_mode = 'broadcast' THEN v_selected_ids ELSE '{}'::UUID[] END,
            v_subject,
            v_body,
            v_cta_label,
            v_cta_path,
            'draft',
            v_admin_id,
            v_admin_id
        )
        RETURNING * INTO v_saved;
    END IF;

    RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_communication_draft(UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID[], TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_communication_draft(UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID[], TEXT, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_delete_communication_draft(p_draft_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_deleted_id UUID;
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.admin_communications
    WHERE id = p_draft_id
      AND status = 'draft'
    RETURNING id INTO v_deleted_id;

    RETURN v_deleted_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_communication_draft(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_communication_draft(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_send_communication(
    p_draft_id UUID DEFAULT NULL,
    p_mode TEXT DEFAULT 'direct',
    p_communication_class TEXT DEFAULT 'optional_announcement',
    p_channel TEXT DEFAULT 'both',
    p_target_user_id UUID DEFAULT NULL,
    p_audience_segment TEXT DEFAULT NULL,
    p_selected_user_ids UUID[] DEFAULT '{}'::UUID[],
    p_subject TEXT DEFAULT '',
    p_body TEXT DEFAULT '',
    p_cta_label TEXT DEFAULT NULL,
    p_cta_path TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID := auth.uid();
    v_mode TEXT := pg_catalog.btrim(COALESCE(p_mode, 'direct'));
    v_class TEXT := pg_catalog.btrim(COALESCE(p_communication_class, 'optional_announcement'));
    v_channel TEXT := pg_catalog.btrim(COALESCE(p_channel, 'both'));
    v_segment TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_audience_segment, '')), '');
    v_subject TEXT := pg_catalog.btrim(COALESCE(p_subject, ''));
    v_body TEXT := pg_catalog.btrim(COALESCE(p_body, ''));
    v_cta_label TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_cta_label, '')), 60), '');
    v_cta_path TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_cta_path, '')), 240), '');
    v_idem_key TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), 160), '');
    v_selected_ids UUID[] := '{}'::UUID[];
    v_existing public.admin_communications;
    v_comm_id UUID;
    v_cfg JSONB;
    v_full_enabled BOOLEAN := FALSE;
    v_max_controlled INTEGER := 10;
    v_candidate_count INTEGER := 0;
    v_rec RECORD;
    v_in_app_status TEXT;
    v_email_status TEXT;
    v_notif_id UUID;
    v_outbox_id UUID;
    v_targeted_count INTEGER := 0;
    v_in_app_sent_count INTEGER := 0;
    v_email_queued_count INTEGER := 0;
    v_skipped_count INTEGER := 0;
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    -- 1. Idempotency replay protection
    IF v_idem_key IS NOT NULL THEN
        SELECT * INTO v_existing
        FROM public.admin_communications
        WHERE send_idempotency_key = v_idem_key;

        IF FOUND AND v_existing.status = 'sent' THEN
            RETURN pg_catalog.jsonb_build_object(
                'already_sent', TRUE,
                'communication_id', v_existing.id,
                'status', v_existing.status,
                'mode', v_existing.mode,
                'communication_class', v_existing.communication_class,
                'channel', v_existing.channel,
                'targeted_count', v_existing.targeted_count,
                'in_app_sent_count', v_existing.in_app_sent_count,
                'email_queued_count', v_existing.email_queued_count,
                'skipped_count', v_existing.skipped_count,
                'sent_at', v_existing.sent_at
            );
        END IF;
    END IF;

    IF p_draft_id IS NOT NULL THEN
        SELECT * INTO v_existing
        FROM public.admin_communications
        WHERE id = p_draft_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Communication draft not found.' USING ERRCODE = 'P0002';
        END IF;

        IF v_existing.status = 'sent' THEN
            IF v_idem_key IS NOT NULL AND v_existing.send_idempotency_key = v_idem_key THEN
                RETURN pg_catalog.jsonb_build_object(
                    'already_sent', TRUE,
                    'communication_id', v_existing.id,
                    'status', v_existing.status,
                    'mode', v_existing.mode,
                    'communication_class', v_existing.communication_class,
                    'channel', v_existing.channel,
                    'targeted_count', v_existing.targeted_count,
                    'in_app_sent_count', v_existing.in_app_sent_count,
                    'email_queued_count', v_existing.email_queued_count,
                    'skipped_count', v_existing.skipped_count,
                    'sent_at', v_existing.sent_at
                );
            END IF;
            RAISE EXCEPTION 'This communication has already been sent.';
        END IF;

        IF v_existing.status != 'draft' THEN
            RAISE EXCEPTION 'Cancelled drafts cannot be sent.';
        END IF;
    END IF;

    -- 2. Input validation
    IF v_mode NOT IN ('direct', 'broadcast') THEN
        RAISE EXCEPTION 'Invalid communication mode.';
    END IF;
    IF v_class NOT IN ('essential_account', 'optional_announcement') THEN
        RAISE EXCEPTION 'Invalid communication classification.';
    END IF;
    IF v_mode = 'broadcast' AND v_class = 'essential_account' THEN
        RAISE EXCEPTION 'Broadcasts cannot use the essential_account classification; only 1:1 Direct Messages may bypass optional announcement preferences.';
    END IF;
    IF v_channel NOT IN ('email', 'in_app', 'both') THEN
        RAISE EXCEPTION 'Invalid delivery channel.';
    END IF;
    IF pg_catalog.char_length(v_subject) < 3 OR pg_catalog.char_length(v_subject) > 200 THEN
        RAISE EXCEPTION 'Subject must be between 3 and 200 characters.';
    END IF;
    IF pg_catalog.char_length(v_body) < 5 OR pg_catalog.char_length(v_body) > 8000 THEN
        RAISE EXCEPTION 'Message body must be between 5 and 8000 characters.';
    END IF;
    IF v_cta_path IS NOT NULL AND (v_cta_path NOT LIKE '/%' OR v_cta_path LIKE '//%') THEN
        RAISE EXCEPTION 'Optional CTA path must be a relative in-app route starting with "/".';
    END IF;

    SELECT COALESCE(ARRAY_AGG(DISTINCT x ORDER BY x), '{}'::UUID[])
    INTO v_selected_ids
    FROM pg_catalog.unnest(COALESCE(p_selected_user_ids, '{}'::UUID[])) AS x
    WHERE x IS NOT NULL;

    IF v_mode = 'direct' THEN
        IF p_target_user_id IS NULL THEN
            RAISE EXCEPTION 'A target recipient user is required for Direct Messages.';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_target_user_id) THEN
            RAISE EXCEPTION 'Selected recipient user does not exist.' USING ERRCODE = 'P0002';
        END IF;
        v_segment := NULL;
        v_selected_ids := '{}'::UUID[];
    ELSE
        IF v_segment IS NULL OR v_segment NOT IN ('selected_users', 'all_eligible', 'founders', 'collaborators', 'active_users') THEN
            RAISE EXCEPTION 'A valid broadcast audience segment is required.';
        END IF;
        IF v_segment = 'selected_users' AND COALESCE(pg_catalog.array_length(v_selected_ids, 1), 0) = 0 THEN
            RAISE EXCEPTION 'Select at least one recipient user for a controlled broadcast.';
        END IF;
    END IF;

    -- 3. Controlled Broadcast Rollout Guardrail
    SELECT ps.value INTO v_cfg
    FROM public.platform_settings ps
    WHERE ps.key = 'admin_communications_config';

    v_full_enabled := COALESCE((v_cfg->>'full_community_broadcast_enabled')::BOOLEAN, FALSE);
    v_max_controlled := LEAST(
        GREATEST(COALESCE((v_cfg->>'max_controlled_broadcast_recipients')::INTEGER, 10), 1),
        500
    );

    IF v_mode = 'broadcast' AND v_segment != 'selected_users' AND NOT v_full_enabled THEN
        RAISE EXCEPTION 'Full-community segment broadcasts are locked in Admin Settings until controlled verification is completed.';
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_candidate_count
    FROM public.profiles p
    LEFT JOIN public.profile_security_status s ON s.user_id = p.id
    WHERE (
        (v_mode = 'direct' AND p.id = p_target_user_id)
        OR (
            v_mode = 'broadcast'
            AND (
                (v_segment = 'selected_users' AND p.id = ANY(v_selected_ids))
                OR v_segment = 'all_eligible'
                OR (v_segment = 'founders' AND (
                    p.role = 'founder'::public.user_role
                    OR EXISTS (
                        SELECT 1 FROM public.ideas i WHERE i.creator_id = p.id AND i.deleted_at IS NULL
                    )
                ))
                OR (v_segment = 'collaborators' AND p.role = 'collaborator'::public.user_role)
                OR (v_segment = 'active_users' AND (
                    s.account_status = 'active'::public.account_status
                    OR (
                        s.account_status = 'suspended'::public.account_status
                        AND s.suspended_until IS NOT NULL
                        AND s.suspended_until <= pg_catalog.now()
                    )
                ))
            )
        )
    );

    IF COALESCE(v_candidate_count, 0) = 0 THEN
        RAISE EXCEPTION 'No matching recipient accounts found for this selection.';
    END IF;

    IF v_mode = 'broadcast' AND NOT v_full_enabled AND v_candidate_count > v_max_controlled THEN
        RAISE EXCEPTION 'Controlled broadcast limit exceeded (% recipients selected; max allowed while full broadcast is locked is %).',
            v_candidate_count, v_max_controlled;
    END IF;

    -- 4. Create or transition communication record atomically
    v_idem_key := COALESCE(v_idem_key, 'comm-' || pg_catalog.gen_random_uuid()::TEXT);

    IF p_draft_id IS NOT NULL THEN
        UPDATE public.admin_communications
        SET
            mode = v_mode,
            communication_class = v_class,
            channel = v_channel,
            target_user_id = CASE WHEN v_mode = 'direct' THEN p_target_user_id ELSE NULL END,
            audience_segment = v_segment,
            selected_user_ids = v_selected_ids,
            subject = v_subject,
            body = v_body,
            cta_label = v_cta_label,
            cta_path = v_cta_path,
            status = 'sent',
            send_idempotency_key = v_idem_key,
            updated_by = v_admin_id,
            sent_by = v_admin_id,
            sent_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE id = p_draft_id
        RETURNING id INTO v_comm_id;
    ELSE
        INSERT INTO public.admin_communications (
            mode,
            communication_class,
            channel,
            target_user_id,
            audience_segment,
            selected_user_ids,
            subject,
            body,
            cta_label,
            cta_path,
            status,
            send_idempotency_key,
            created_by,
            updated_by,
            sent_by,
            sent_at
        )
        VALUES (
            v_mode,
            v_class,
            v_channel,
            CASE WHEN v_mode = 'direct' THEN p_target_user_id ELSE NULL END,
            v_segment,
            v_selected_ids,
            v_subject,
            v_body,
            v_cta_label,
            v_cta_path,
            'sent',
            v_idem_key,
            v_admin_id,
            v_admin_id,
            v_admin_id,
            pg_catalog.now()
        )
        RETURNING id INTO v_comm_id;
    END IF;

    -- 5. Disable automatic notification-to-email trigger inside this txn so
    --    in_app-only never emails and `both` never double-emails.
    PERFORM pg_catalog.set_config('ideora.skip_auto_notification_email', 'true', TRUE);
    PERFORM pg_catalog.set_config('ideora.admin_comm_class', v_class, TRUE);

    FOR v_rec IN
        SELECT
            p.id AS user_id,
            COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Builder') AS display_name,
            CASE
                WHEN s.account_status = 'active'::public.account_status THEN TRUE
                WHEN s.account_status = 'suspended'::public.account_status
                     AND s.suspended_until IS NOT NULL
                     AND s.suspended_until <= pg_catalog.now() THEN TRUE
                ELSE FALSE
            END AS is_active,
            COALESCE(us.notify_platform_announcements, TRUE) AS opt_in_app,
            COALESCE(us.email_platform_announcements, TRUE) AS opt_email,
            public.resolve_user_email_for_outbox(
                p.id,
                (v_class != 'essential_account')
            ) AS target_email
        FROM public.profiles p
        LEFT JOIN public.profile_security_status s ON s.user_id = p.id
        LEFT JOIN public.user_settings us ON us.user_id = p.id
        WHERE (
            (v_mode = 'direct' AND p.id = p_target_user_id)
            OR (
                v_mode = 'broadcast'
                AND (
                    (v_segment = 'selected_users' AND p.id = ANY(v_selected_ids))
                    OR v_segment = 'all_eligible'
                    OR (v_segment = 'founders' AND (
                        p.role = 'founder'::public.user_role
                        OR EXISTS (
                            SELECT 1 FROM public.ideas i WHERE i.creator_id = p.id AND i.deleted_at IS NULL
                        )
                    ))
                    OR (v_segment = 'collaborators' AND p.role = 'collaborator'::public.user_role)
                    OR (v_segment = 'active_users' AND (
                        s.account_status = 'active'::public.account_status
                        OR (
                            s.account_status = 'suspended'::public.account_status
                            AND s.suspended_until IS NOT NULL
                            AND s.suspended_until <= pg_catalog.now()
                        )
                    ))
                )
            )
        )
        ORDER BY p.created_at ASC, p.id ASC
    LOOP
        v_targeted_count := v_targeted_count + 1;
        v_notif_id := NULL;
        v_outbox_id := NULL;

        -- Evaluate In-App channel
        IF v_channel NOT IN ('in_app', 'both') THEN
            v_in_app_status := 'not_requested';
        ELSIF v_class != 'essential_account' AND NOT v_rec.is_active THEN
            v_in_app_status := 'skipped_inactive';
        ELSIF v_class != 'essential_account' AND NOT v_rec.opt_in_app THEN
            v_in_app_status := 'skipped_preference';
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            )
            VALUES (
                v_rec.user_id,
                NULL,
                NULL,
                (CASE WHEN v_mode = 'direct' THEN 'admin_message' ELSE 'platform_announcement' END)::public.notification_type,
                v_subject,
                pg_catalog.left(v_body, 1500)
            )
            RETURNING id INTO v_notif_id;

            IF v_notif_id IS NOT NULL THEN
                v_in_app_status := 'delivered';
                v_in_app_sent_count := v_in_app_sent_count + 1;
            ELSE
                v_in_app_status := 'skipped_preference';
            END IF;
        END IF;

        -- Evaluate Email channel
        IF v_channel NOT IN ('email', 'both') THEN
            v_email_status := 'not_requested';
        ELSIF v_class != 'essential_account' AND NOT v_rec.is_active THEN
            v_email_status := 'skipped_inactive';
        ELSIF v_class != 'essential_account' AND NOT v_rec.opt_email THEN
            v_email_status := 'skipped_preference';
        ELSIF v_rec.target_email IS NULL THEN
            v_email_status := 'skipped_unconfirmed';
        ELSE
            v_outbox_id := public.enqueue_email_outbox(
                'admin_comm:' || v_comm_id::TEXT || ':' || v_rec.user_id::TEXT,
                v_rec.user_id,
                CASE WHEN v_class = 'essential_account' THEN 'lifecycle' ELSE 'activity' END,
                CASE WHEN v_mode = 'direct' THEN 'admin_direct_message' ELSE 'platform_announcement' END,
                pg_catalog.jsonb_build_object(
                    'communication_id', v_comm_id,
                    'recipient_name', v_rec.display_name,
                    'title', v_subject,
                    'message_body', v_body,
                    'communication_class', v_class,
                    'cta_label', v_cta_label,
                    'action_path', COALESCE(v_cta_path, '/notifications')
                ),
                v_notif_id,
                v_rec.target_email,
                (v_class != 'essential_account')
            );

            IF v_outbox_id IS NOT NULL THEN
                v_email_status := 'queued';
                v_email_queued_count := v_email_queued_count + 1;
            ELSE
                v_email_status := 'skipped_unconfirmed';
            END IF;
        END IF;

        IF v_in_app_status != 'delivered' AND v_email_status != 'queued' THEN
            v_skipped_count := v_skipped_count + 1;
        END IF;

        INSERT INTO public.admin_communication_recipients (
            communication_id,
            recipient_user_id,
            in_app_status,
            notification_id,
            email_enqueue_status,
            email_outbox_id
        )
        VALUES (
            v_comm_id,
            v_rec.user_id,
            v_in_app_status,
            v_notif_id,
            v_email_status,
            v_outbox_id
        );
    END LOOP;

    UPDATE public.admin_communications
    SET
        targeted_count = v_targeted_count,
        in_app_sent_count = v_in_app_sent_count,
        email_queued_count = v_email_queued_count,
        skipped_count = v_skipped_count,
        updated_at = pg_catalog.now()
    WHERE id = v_comm_id;

    INSERT INTO public.admin_audit_logs (
        actor_type,
        admin_id,
        action,
        target_type,
        target_id,
        previous_values,
        new_values,
        reason
    )
    VALUES (
        'admin',
        v_admin_id,
        CASE WHEN v_mode = 'direct' THEN 'admin_direct_communication_sent' ELSE 'admin_broadcast_communication_sent' END,
        'communication',
        v_comm_id,
        NULL,
        pg_catalog.jsonb_build_object(
            'mode', v_mode,
            'communication_class', v_class,
            'channel', v_channel,
            'audience_segment', v_segment,
            'target_user_id', p_target_user_id,
            'subject', pg_catalog.left(v_subject, 120),
            'targeted_count', v_targeted_count,
            'in_app_sent_count', v_in_app_sent_count,
            'email_queued_count', v_email_queued_count,
            'skipped_count', v_skipped_count
        ),
        NULL
    );

    RETURN pg_catalog.jsonb_build_object(
        'already_sent', FALSE,
        'communication_id', v_comm_id,
        'status', 'sent',
        'mode', v_mode,
        'communication_class', v_class,
        'channel', v_channel,
        'targeted_count', v_targeted_count,
        'in_app_sent_count', v_in_app_sent_count,
        'email_queued_count', v_email_queued_count,
        'skipped_count', v_skipped_count,
        'sent_at', pg_catalog.now()
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_send_communication(UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID[], TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_send_communication(UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID[], TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_communications(
    p_status TEXT DEFAULT 'all',
    p_mode TEXT DEFAULT 'all',
    p_limit INTEGER DEFAULT 30,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    mode TEXT,
    communication_class TEXT,
    channel TEXT,
    target_user_id UUID,
    target_username TEXT,
    target_full_name TEXT,
    audience_segment TEXT,
    selected_user_ids UUID[],
    subject TEXT,
    body TEXT,
    cta_label TEXT,
    cta_path TEXT,
    status TEXT,
    targeted_count INTEGER,
    in_app_sent_count INTEGER,
    email_queued_count INTEGER,
    skipped_count INTEGER,
    email_pending_count BIGINT,
    email_sent_count BIGINT,
    email_delivered_count BIGINT,
    email_opened_count BIGINT,
    email_failed_count BIGINT,
    created_by UUID,
    sent_by UUID,
    sender_username TEXT,
    sender_full_name TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        c.id,
        c.mode,
        c.communication_class,
        c.channel,
        c.target_user_id,
        tp.username AS target_username,
        tp.full_name AS target_full_name,
        c.audience_segment,
        c.selected_user_ids,
        c.subject,
        c.body,
        c.cta_label,
        c.cta_path,
        c.status,
        c.targeted_count,
        c.in_app_sent_count,
        c.email_queued_count,
        c.skipped_count,
        COALESCE(agg.pending_cnt, 0)::BIGINT AS email_pending_count,
        COALESCE(agg.sent_cnt, 0)::BIGINT AS email_sent_count,
        COALESCE(agg.delivered_cnt, 0)::BIGINT AS email_delivered_count,
        COALESCE(agg.opened_cnt, 0)::BIGINT AS email_opened_count,
        COALESCE(agg.failed_cnt, 0)::BIGINT AS email_failed_count,
        c.created_by,
        c.sent_by,
        sp.username AS sender_username,
        sp.full_name AS sender_full_name,
        c.sent_at,
        c.created_at,
        c.updated_at
    FROM public.admin_communications c
    LEFT JOIN public.profiles tp ON tp.id = c.target_user_id
    LEFT JOIN public.profiles sp ON sp.id = COALESCE(c.sent_by, c.created_by)
    LEFT JOIN LATERAL (
        SELECT
            COUNT(*) FILTER (WHERE o.status IN ('pending', 'processing')) AS pending_cnt,
            COUNT(*) FILTER (WHERE o.status = 'sent') AS sent_cnt,
            COUNT(*) FILTER (WHERE o.delivered_at IS NOT NULL OR o.provider_delivery_status IN ('delivered', 'opened', 'clicked')) AS delivered_cnt,
            COUNT(*) FILTER (WHERE o.opened_at IS NOT NULL OR o.provider_delivery_status IN ('opened', 'clicked')) AS opened_cnt,
            COUNT(*) FILTER (WHERE o.status = 'failed' OR o.bounced_at IS NOT NULL OR o.provider_delivery_status IN ('bounced', 'complained')) AS failed_cnt
        FROM public.admin_communication_recipients r
        JOIN public.email_outbox o ON o.id = r.email_outbox_id
        WHERE r.communication_id = c.id
    ) agg ON TRUE
    WHERE (p_status IS NULL OR p_status = 'all' OR c.status = p_status)
      AND (p_mode IS NULL OR p_mode = 'all' OR c.mode = p_mode)
    ORDER BY COALESCE(c.sent_at, c.updated_at, c.created_at) DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_communications(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_communications(TEXT, TEXT, INTEGER, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_communication_recipients(
    p_communication_id UUID,
    p_limit INTEGER DEFAULT 50,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    recipient_user_id UUID,
    username TEXT,
    full_name TEXT,
    recipient_email TEXT,
    in_app_status TEXT,
    in_app_read BOOLEAN,
    email_enqueue_status TEXT,
    email_outbox_status TEXT,
    provider_delivery_status TEXT,
    provider_message_id TEXT,
    attempt_count INTEGER,
    last_error TEXT,
    sent_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    opened_at TIMESTAMPTZ,
    bounced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_strict_mfa_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active MFA-verified administrator access required.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        r.id,
        r.recipient_user_id,
        p.username,
        p.full_name,
        COALESCE(o.recipient_email, u.email::TEXT) AS recipient_email,
        r.in_app_status,
        COALESCE(n.is_read, FALSE) AS in_app_read,
        r.email_enqueue_status,
        o.status AS email_outbox_status,
        o.provider_delivery_status,
        o.provider_message_id,
        o.attempt_count,
        o.last_error,
        o.sent_at,
        o.delivered_at,
        o.opened_at,
        o.bounced_at,
        r.created_at
    FROM public.admin_communication_recipients r
    JOIN public.profiles p ON p.id = r.recipient_user_id
    LEFT JOIN auth.users u ON u.id = r.recipient_user_id
    LEFT JOIN public.notifications n ON n.id = r.notification_id
    LEFT JOIN public.email_outbox o ON o.id = r.email_outbox_id
    WHERE r.communication_id = p_communication_id
    ORDER BY r.created_at ASC, p.username ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_communication_recipients(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_communication_recipients(UUID, INTEGER, INTEGER) TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. SERVICE-ROLE RPCS: SIGNED ONE-CLICK UNSUBSCRIBE & RESEND WEBHOOK EVENTS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.unsubscribe_user_announcement_emails(
    p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
        RETURN FALSE;
    END IF;

    INSERT INTO public.user_settings (
        user_id,
        email_platform_announcements,
        updated_at
    )
    VALUES (
        p_user_id,
        FALSE,
        pg_catalog.now()
    )
    ON CONFLICT (user_id) DO UPDATE
    SET
        email_platform_announcements = FALSE,
        updated_at = pg_catalog.now();

    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.unsubscribe_user_announcement_emails(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unsubscribe_user_announcement_emails(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.record_email_webhook_event(
    p_provider_message_id TEXT,
    p_event_type TEXT,
    p_occurred_at TIMESTAMPTZ DEFAULT NULL,
    p_error TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_msg_id TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), '');
    v_event TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_event_type, '')));
    v_ts TIMESTAMPTZ := COALESCE(p_occurred_at, pg_catalog.now());
    v_updated_id UUID;
BEGIN
    IF v_msg_id IS NULL OR v_event = '' THEN
        RETURN FALSE;
    END IF;

    IF v_event = 'email.delivered' THEN
        UPDATE public.email_outbox
        SET
            provider_delivery_status = CASE
                WHEN provider_delivery_status IN ('opened', 'clicked') THEN provider_delivery_status
                ELSE 'delivered'
            END,
            delivered_at = COALESCE(delivered_at, v_ts),
            last_webhook_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE provider_message_id = v_msg_id
        RETURNING id INTO v_updated_id;
    ELSIF v_event IN ('email.opened', 'email.clicked') THEN
        UPDATE public.email_outbox
        SET
            provider_delivery_status = CASE
                WHEN v_event = 'email.clicked' THEN 'clicked'
                WHEN provider_delivery_status = 'clicked' THEN 'clicked'
                ELSE 'opened'
            END,
            opened_at = COALESCE(opened_at, v_ts),
            delivered_at = COALESCE(delivered_at, v_ts),
            last_webhook_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE provider_message_id = v_msg_id
        RETURNING id INTO v_updated_id;
    ELSIF v_event IN ('email.bounced', 'email.complained') THEN
        UPDATE public.email_outbox
        SET
            provider_delivery_status = CASE WHEN v_event = 'email.complained' THEN 'complained' ELSE 'bounced' END,
            bounced_at = COALESCE(bounced_at, v_ts),
            status = 'failed',
            last_error = pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(p_error), ''), 'Resend reported ' || v_event), 1000),
            last_webhook_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE provider_message_id = v_msg_id
        RETURNING id INTO v_updated_id;
    ELSIF v_event IN ('email.sent', 'email.delivery_delayed') THEN
        UPDATE public.email_outbox
        SET
            provider_delivery_status = CASE
                WHEN provider_delivery_status IN ('delivered', 'opened', 'clicked', 'bounced', 'complained') THEN provider_delivery_status
                WHEN v_event = 'email.delivery_delayed' THEN 'delivery_delayed'
                ELSE 'sent'
            END,
            last_webhook_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE provider_message_id = v_msg_id
        RETURNING id INTO v_updated_id;
    END IF;

    RETURN v_updated_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_email_webhook_event(TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_email_webhook_event(TEXT, TEXT, TIMESTAMPTZ, TEXT) TO service_role;

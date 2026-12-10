-- ==============================================================================
-- IDEORA: Centralized Transactional & Platform Activity Email Notification System
-- Migration: 20261209000036_centralized_email_outbox_and_preferences.sql
--
-- Features & Security Guarantees:
--   1. Extends `public.user_settings` with per-category email preference toggles
--      independent of in-app notification toggles, under strict `auth.uid()` RLS.
--   2. Creates `public.email_outbox` (transactional outbox + delivery/retry log
--      with provider `Idempotency-Key` support) and `public.message_email_throttles`
--      (15-minute cooldown + unread digest follow-up state). Both tables have RLS
--      enabled and zero direct `anon`/`authenticated` client access.
--   3. Mandatory Account Lifecycle triggers (bypassing activity preferences):
--      - `welcome`: `auth.users` AFTER INSERT OR UPDATE OF `email_confirmed_at`
--        (verified OAuth + email verification signups; never duplicated).
--      - `account_banned`, `account_suspended`, `account_unbanned`,
--        `account_unsuspended`, `account_suspension_expired`: genuine effective
--        state transitions on `public.profile_security_status`.
--   4. Independent Suspension Expiry enforcement:
--      - `process_expired_suspensions()` & `reconcile_my_expired_suspension()`
--        normalize expired suspensions even when the Resend worker is offline.
--   5. Unified Appeal & Activity Notification Pipeline:
--      - Guarantees single authoritative email when an appeal approves & restores
--        access; sends `account_review_decided` for non-restoring decisions even
--        while restricted; notifies active admins of new review submissions.
--      - Integrates `BEFORE`/`AFTER INSERT ON public.notifications` so Email
--        preferences fire independently of In-App toggles without ever letting
--        email errors abort core actions or expose private DM message content.
--      - Implements 15-minute message cooldown + unread digest follow-up (`process_due_message_email_digests`)
--        cleared automatically when `mark_conversation_messages_as_read` runs.
--   6. Worker batch-claim (with stale lock crash recovery) & admin observability
--      RPCs (privacy-redacted).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. EXTEND `public.user_settings` WITH INDEPENDENT EMAIL PREFERENCES
-- ------------------------------------------------------------------------------
ALTER TABLE public.user_settings
    ADD COLUMN IF NOT EXISTS email_collaboration_requests BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS email_request_updates BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS email_messages BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS email_idea_activity BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS email_platform_announcements BOOLEAN NOT NULL DEFAULT TRUE;

-- ------------------------------------------------------------------------------
-- 2. TRANSACTIONAL EMAIL OUTBOX & MESSAGE DIGEST THROTTLE TABLES
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key TEXT NOT NULL UNIQUE,
    provider_idempotency_key TEXT NOT NULL DEFAULT ('ideora-' || pg_catalog.replace(gen_random_uuid()::TEXT, '-', '')),
    recipient_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    recipient_email TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('lifecycle', 'activity')),
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'welcome',
            'account_banned',
            'account_suspended',
            'account_unbanned',
            'account_unsuspended',
            'account_suspension_expired',
            'account_review_submitted_admin',
            'account_review_decided',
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
    ),
    template_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    notification_id UUID REFERENCES public.notifications(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'processing', 'sent', 'failed', 'cancelled')
    ),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    locked_at TIMESTAMPTZ,
    lock_token UUID,
    provider_message_id TEXT,
    last_http_status INTEGER,
    last_error TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_due
    ON public.email_outbox(status, next_attempt_at, category, created_at)
    WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_email_outbox_recipient_created
    ON public.email_outbox(recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_outbox_event_status
    ON public.email_outbox(event_type, status, created_at DESC);

DROP TRIGGER IF EXISTS set_email_outbox_updated_at ON public.email_outbox;
CREATE TRIGGER set_email_outbox_updated_at
    BEFORE UPDATE ON public.email_outbox
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.message_email_throttles (
    recipient_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    sender_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    last_immediate_email_at TIMESTAMPTZ NOT NULL,
    cooldown_until TIMESTAMPTZ NOT NULL,
    pending_unread_count INTEGER NOT NULL DEFAULT 0 CHECK (pending_unread_count >= 0),
    first_pending_at TIMESTAMPTZ,
    last_pending_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    PRIMARY KEY (recipient_user_id, sender_user_id)
);

CREATE INDEX IF NOT EXISTS idx_message_email_throttles_due_digests
    ON public.message_email_throttles(cooldown_until)
    WHERE pending_unread_count > 0;

CREATE INDEX IF NOT EXISTS idx_message_email_throttles_conv_recipient
    ON public.message_email_throttles(conversation_id, recipient_user_id);

-- Strict lockdown: zero direct client reads or writes
ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_email_throttles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.email_outbox FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.message_email_throttles FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. INTERNAL EMAIL RESOLUTION & SANITIZED ENQUEUE HELPERS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_user_email_for_outbox(
    p_user_id UUID,
    p_require_confirmed BOOLEAN DEFAULT TRUE
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT NULLIF(pg_catalog.btrim(u.email), '')
    FROM auth.users u
    WHERE u.id = p_user_id
      AND u.email IS NOT NULL
      AND pg_catalog.btrim(u.email) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      AND (
          NOT p_require_confirmed
          OR u.email_confirmed_at IS NOT NULL
      );
$$;

REVOKE ALL ON FUNCTION public.resolve_user_email_for_outbox(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enqueue_email_outbox(
    p_idempotency_key TEXT,
    p_recipient_user_id UUID,
    p_category TEXT,
    p_event_type TEXT,
    p_template_payload JSONB DEFAULT '{}'::jsonb,
    p_notification_id UUID DEFAULT NULL,
    p_override_email TEXT DEFAULT NULL,
    p_require_confirmed BOOLEAN DEFAULT TRUE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_email TEXT;
    v_profile_id UUID;
    v_payload JSONB;
    v_inserted_id UUID;
BEGIN
    IF p_idempotency_key IS NULL OR pg_catalog.btrim(p_idempotency_key) = '' THEN
        RETURN NULL;
    END IF;

    v_email := NULLIF(pg_catalog.btrim(COALESCE(p_override_email, '')), '');
    IF v_email IS NULL AND p_recipient_user_id IS NOT NULL THEN
        v_email := public.resolve_user_email_for_outbox(p_recipient_user_id, p_require_confirmed);
    END IF;

    IF v_email IS NULL OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
        RETURN NULL;
    END IF;

    IF p_recipient_user_id IS NOT NULL THEN
        SELECT id INTO v_profile_id
        FROM public.profiles
        WHERE id = p_recipient_user_id;
    END IF;

    v_payload := COALESCE(p_template_payload, '{}'::jsonb);

    -- Privacy defense-in-depth: never persist DM message content keys in outbox payloads
    IF p_event_type IN ('new_message', 'new_message_digest') THEN
        v_payload := v_payload - 'body' - 'message' - 'content' - 'preview' - 'snippet';
    END IF;

    INSERT INTO public.email_outbox (
        idempotency_key,
        recipient_user_id,
        recipient_email,
        category,
        event_type,
        template_payload,
        notification_id
    )
    VALUES (
        p_idempotency_key,
        v_profile_id,
        pg_catalog.lower(v_email),
        p_category,
        p_event_type,
        v_payload,
        p_notification_id
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_inserted_id;

    RETURN v_inserted_id;
EXCEPTION
    WHEN OTHERS THEN
        -- Outbox insertion must never break auth, moderation, messaging, or notifications
        RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_email_outbox(TEXT, UUID, TEXT, TEXT, JSONB, UUID, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 4. SIGNUP / VERIFICATION WELCOME EMAIL TRIGGER ON `auth.users`
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_auth_user_welcome_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_should_send BOOLEAN := FALSE;
    v_full_name TEXT;
    v_username TEXT;
    v_provider TEXT;
BEGIN
    IF NEW.email_confirmed_at IS NULL OR NEW.email IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_should_send := TRUE;
    ELSIF TG_OP = 'UPDATE' AND OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL THEN
        v_should_send := TRUE;
    END IF;

    IF NOT v_should_send THEN
        RETURN NEW;
    END IF;

    SELECT full_name, username
    INTO v_full_name, v_username
    FROM public.profiles
    WHERE id = NEW.id;

    v_full_name := COALESCE(
        NULLIF(pg_catalog.btrim(v_full_name), ''),
        NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data->>'full_name'), ''),
        NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data->>'name'), ''),
        NULLIF(pg_catalog.split_part(NEW.email, '@', 1), ''),
        'Builder'
    );

    v_username := COALESCE(
        NULLIF(pg_catalog.btrim(v_username), ''),
        NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data->>'username'), '')
    );

    v_provider := COALESCE(NULLIF(pg_catalog.btrim(NEW.raw_app_meta_data->>'provider'), ''), 'email');

    PERFORM public.enqueue_email_outbox(
        'lifecycle:welcome:' || NEW.id::TEXT,
        NEW.id,
        'lifecycle',
        'welcome',
        pg_catalog.jsonb_build_object(
            'full_name', v_full_name,
            'username', v_username,
            'auth_provider', v_provider,
            'dashboard_path', '/dashboard',
            'explore_path', '/explore'
        ),
        NULL,
        NEW.email,
        TRUE
    );

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_auth_user_welcome_email() FROM PUBLIC;

-- Alphabetically `trg_auth_user_welcome_email` executes AFTER `on_auth_user_created`
DROP TRIGGER IF EXISTS trg_auth_user_welcome_email ON auth.users;
CREATE TRIGGER trg_auth_user_welcome_email
    AFTER INSERT OR UPDATE OF email_confirmed_at ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_auth_user_welcome_email();

-- ------------------------------------------------------------------------------
-- 5. AUTHORITATIVE ACCOUNT STATUS TRANSITION EMAIL TRIGGER
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_profile_security_status_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_prev_effective_status TEXT;
    v_new_effective_status TEXT;
    v_full_name TEXT;
    v_username TEXT;
    v_cause TEXT;
    v_review_id TEXT;
    v_admin_notes TEXT;
    v_idem_key TEXT;
    v_event_type TEXT;
    v_reason TEXT;
BEGIN
    -- Normal initial provisioning of an active account emits no restriction/restoration email
    IF TG_OP = 'INSERT' AND NEW.account_status = 'active'::public.account_status THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_prev_effective_status := 'active';
    ELSE
        -- Treat an already-expired prior suspension as effectively active
        IF OLD.account_status = 'suspended'::public.account_status
           AND OLD.suspended_until IS NOT NULL
           AND OLD.suspended_until <= pg_catalog.now() THEN
            v_prev_effective_status := 'active';
        ELSE
            v_prev_effective_status := OLD.account_status::TEXT;
        END IF;

        -- Ignore idempotent updates carrying the exact same status/reason/expiry
        IF OLD.account_status IS NOT DISTINCT FROM NEW.account_status
           AND OLD.status_reason IS NOT DISTINCT FROM NEW.status_reason
           AND OLD.suspended_until IS NOT DISTINCT FROM NEW.suspended_until THEN
            RETURN NEW;
        END IF;
    END IF;

    IF NEW.account_status = 'suspended'::public.account_status
       AND NEW.suspended_until IS NOT NULL
       AND NEW.suspended_until <= pg_catalog.now() THEN
        v_new_effective_status := 'active';
    ELSE
        v_new_effective_status := NEW.account_status::TEXT;
    END IF;

    -- No genuine effective status transition occurred
    IF v_prev_effective_status = v_new_effective_status THEN
        RETURN NEW;
    END IF;

    SELECT full_name, username
    INTO v_full_name, v_username
    FROM public.profiles
    WHERE id = NEW.user_id;

    v_full_name := COALESCE(NULLIF(pg_catalog.btrim(v_full_name), ''), v_username, 'Builder');
    v_reason := NULLIF(pg_catalog.btrim(COALESCE(NEW.status_reason, '')), '');
    v_cause := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.transition_cause', TRUE)), ''), 'manual_admin');
    v_review_id := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_request_id', TRUE)), '');
    v_admin_notes := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_admin_notes', TRUE)), '');

    IF v_new_effective_status = 'banned' THEN
        v_event_type := 'account_banned';
        v_idem_key := 'lifecycle:banned:' || NEW.user_id::TEXT || ':' || pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT;

        PERFORM public.enqueue_email_outbox(
            v_idem_key,
            NEW.user_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'full_name', v_full_name,
                'username', v_username,
                'reason', v_reason,
                'review_path', '/account-restricted',
                'transition_at', NEW.updated_at
            ),
            NULL,
            NULL,
            FALSE
        );

    ELSIF v_new_effective_status = 'suspended' THEN
        v_event_type := 'account_suspended';
        v_idem_key := 'lifecycle:suspended:' || NEW.user_id::TEXT || ':' || pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT;

        PERFORM public.enqueue_email_outbox(
            v_idem_key,
            NEW.user_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'full_name', v_full_name,
                'username', v_username,
                'reason', v_reason,
                'has_expiry', (NEW.suspended_until IS NOT NULL),
                'suspended_until', NEW.suspended_until,
                'review_path', '/account-restricted',
                'transition_at', NEW.updated_at
            ),
            NULL,
            NULL,
            FALSE
        );

    ELSIF v_new_effective_status = 'active' THEN
        IF v_prev_effective_status = 'banned' OR (TG_OP = 'UPDATE' AND OLD.account_status = 'banned'::public.account_status) THEN
            v_event_type := 'account_unbanned';
        ELSIF v_cause = 'suspension_expired' THEN
            v_event_type := 'account_suspension_expired';
        ELSE
            v_event_type := 'account_unsuspended';
        END IF;

        IF v_cause = 'appeal_approved' AND v_review_id IS NOT NULL THEN
            v_idem_key := 'lifecycle:appeal_restored:' || v_review_id;
        ELSIF v_event_type = 'account_suspension_expired' AND TG_OP = 'UPDATE' THEN
            v_idem_key := 'lifecycle:suspension_expired:' || NEW.user_id::TEXT || ':' ||
                pg_catalog.date_part('epoch', COALESCE(OLD.suspended_until, OLD.updated_at))::BIGINT::TEXT;
        ELSE
            v_idem_key := 'lifecycle:' || v_event_type || ':' || NEW.user_id::TEXT || ':' ||
                pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT;
        END IF;

        PERFORM public.enqueue_email_outbox(
            v_idem_key,
            NEW.user_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'full_name', v_full_name,
                'username', v_username,
                'via_appeal', (v_cause = 'appeal_approved'),
                'admin_notes', v_admin_notes,
                'dashboard_path', '/dashboard',
                'transition_at', NEW.updated_at
            ),
            NULL,
            NULL,
            FALSE
        );
    END IF;

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_profile_security_status_email() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_profile_security_status_email ON public.profile_security_status;
CREATE TRIGGER trg_profile_security_status_email
    AFTER INSERT OR UPDATE OF account_status, status_reason, suspended_until ON public.profile_security_status
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_profile_security_status_email();

-- ------------------------------------------------------------------------------
-- 6. INDEPENDENT SUSPENSION EXPIRY RECONCILIATION (WORKS OFFLINE FROM WORKER)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_expired_suspensions()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_row public.profile_security_status;
    v_processed INTEGER := 0;
BEGIN
    PERFORM pg_catalog.set_config('ideora.transition_cause', 'suspension_expired', TRUE);

    FOR v_row IN
        SELECT *
        FROM public.profile_security_status s
        WHERE s.account_status = 'suspended'::public.account_status
          AND s.suspended_until IS NOT NULL
          AND s.suspended_until <= pg_catalog.now()
        FOR UPDATE SKIP LOCKED
    LOOP
        UPDATE public.profile_security_status
        SET
            account_status = 'active'::public.account_status,
            status_reason = NULL,
            suspended_until = NULL,
            updated_by = NULL,
            updated_at = pg_catalog.now()
        WHERE user_id = v_row.user_id;

        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'system',
            NULL,
            'user_suspension_expired',
            'profile',
            v_row.user_id,
            pg_catalog.jsonb_build_object(
                'account_status', v_row.account_status,
                'status_reason', v_row.status_reason,
                'suspended_until', v_row.suspended_until
            ),
            pg_catalog.jsonb_build_object(
                'account_status', 'active',
                'status_reason', NULL,
                'suspended_until', NULL
            ),
            'Temporary suspension period expired automatically'
        );

        v_processed := v_processed + 1;
    END LOOP;

    RETURN v_processed;
END;
$$;

REVOKE ALL ON FUNCTION public.process_expired_suspensions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_expired_suspensions() TO service_role;

-- Safe per-caller reconciliation so expired users normalize upon sign-in even if
-- external cron/worker is temporarily offline
CREATE OR REPLACE FUNCTION public.reconcile_my_expired_suspension()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID;
    v_row public.profile_security_status;
BEGIN
    v_uid := auth.uid();
    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT * INTO v_row
    FROM public.profile_security_status
    WHERE user_id = v_uid
      AND account_status = 'suspended'::public.account_status
      AND suspended_until IS NOT NULL
      AND suspended_until <= pg_catalog.now()
    FOR UPDATE SKIP LOCKED;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    PERFORM pg_catalog.set_config('ideora.transition_cause', 'suspension_expired', TRUE);

    UPDATE public.profile_security_status
    SET
        account_status = 'active'::public.account_status,
        status_reason = NULL,
        suspended_until = NULL,
        updated_by = NULL,
        updated_at = pg_catalog.now()
    WHERE user_id = v_uid;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'system',
        NULL,
        'user_suspension_expired',
        'profile',
        v_uid,
        pg_catalog.jsonb_build_object(
            'account_status', v_row.account_status,
            'status_reason', v_row.status_reason,
            'suspended_until', v_row.suspended_until
        ),
        pg_catalog.jsonb_build_object(
            'account_status', 'active',
            'status_reason', NULL,
            'suspended_until', NULL
        ),
        'Temporary suspension period expired automatically'
    );

    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_my_expired_suspension() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_my_expired_suspension() TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. COORDINATE APPEAL RESOLUTION FOR ONE AUTHORITATIVE EMAIL
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_resolve_account_review_request(
    p_request_id UUID,
    p_decision TEXT,
    p_admin_notes TEXT DEFAULT NULL,
    p_restore_account BOOLEAN DEFAULT NULL
)
RETURNS public.account_review_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_req public.account_review_requests;
    v_updated public.account_review_requests;
    v_prev_sec public.profile_security_status;
    v_clean_notes TEXT;
    v_should_restore BOOLEAN;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    IF p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'Invalid review decision. Expected approved or rejected.';
    END IF;

    SELECT * INTO v_req
    FROM public.account_review_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account review request not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_req.user_id = v_admin_id THEN
        RAISE EXCEPTION 'Forbidden: Administrators cannot resolve their own review request.';
    END IF;

    IF v_req.status != 'pending' THEN
        RAISE EXCEPTION 'This review request has already been resolved.';
    END IF;

    v_clean_notes := NULLIF(pg_catalog.btrim(COALESCE(p_admin_notes, '')), '');
    v_should_restore := CASE
        WHEN p_decision = 'approved' THEN COALESCE(p_restore_account, TRUE)
        ELSE FALSE
    END;

    UPDATE public.account_review_requests
    SET status = p_decision,
        admin_notes = v_clean_notes,
        reviewed_by = v_admin_id,
        reviewed_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    PERFORM pg_catalog.set_config('ideora.review_request_id', p_request_id::TEXT, TRUE);
    PERFORM pg_catalog.set_config('ideora.review_decision', p_decision, TRUE);
    PERFORM pg_catalog.set_config('ideora.review_admin_notes', COALESCE(v_clean_notes, ''), TRUE);

    IF v_should_restore THEN
        PERFORM pg_catalog.set_config('ideora.transition_cause', 'appeal_approved', TRUE);

        SELECT * INTO v_prev_sec
        FROM public.profile_security_status
        WHERE user_id = v_req.user_id
        FOR UPDATE;

        INSERT INTO public.profile_security_status (
            user_id, account_status, status_reason, suspended_until, updated_by, updated_at
        ) VALUES (
            v_req.user_id, 'active'::public.account_status, NULL, NULL, v_admin_id, pg_catalog.now()
        )
        ON CONFLICT (user_id) DO UPDATE
        SET account_status = 'active'::public.account_status,
            status_reason = NULL,
            suspended_until = NULL,
            updated_by = v_admin_id,
            updated_at = pg_catalog.now();

        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'admin',
            v_admin_id,
            'user_status_updated',
            'profile',
            v_req.user_id,
            pg_catalog.jsonb_build_object(
                'account_status', COALESCE(v_prev_sec.account_status, v_req.restriction_status),
                'status_reason', v_prev_sec.status_reason,
                'suspended_until', v_prev_sec.suspended_until
            ),
            pg_catalog.jsonb_build_object(
                'account_status', 'active',
                'status_reason', NULL,
                'suspended_until', NULL
            ),
            COALESCE(v_clean_notes, 'Account review approved')
        );
    ELSE
        PERFORM pg_catalog.set_config('ideora.transition_cause', 'appeal_decided_no_restore', TRUE);
    END IF;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'admin',
        v_admin_id,
        'account_review_resolved',
        'account_review_request',
        p_request_id,
        pg_catalog.jsonb_build_object('status', v_req.status, 'user_id', v_req.user_id),
        pg_catalog.jsonb_build_object('status', p_decision, 'restored', v_should_restore),
        v_clean_notes
    );

    INSERT INTO public.notifications (
        recipient_id,
        actor_id,
        idea_id,
        type,
        title,
        content
    ) VALUES (
        v_req.user_id,
        v_admin_id,
        NULL,
        'account_review'::public.notification_type,
        CASE
            WHEN p_decision = 'approved' THEN 'Account Review Approved — Access Restored'
            ELSE 'Account Review Request Update'
        END,
        CASE
            WHEN p_decision = 'approved' THEN
                'Your account review request has been approved and access to Ideora has been restored.' ||
                CASE WHEN v_clean_notes IS NOT NULL THEN ' Notes: ' || pg_catalog.left(v_clean_notes, 240) ELSE '' END
            ELSE
                'Your account review request was reviewed and declined.' ||
                CASE WHEN v_clean_notes IS NOT NULL THEN ' Notes: ' || pg_catalog.left(v_clean_notes, 240) ELSE '' END
        END
    );

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_account_review_request(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_resolve_account_review_request(UUID, TEXT, TEXT, BOOLEAN) TO authenticated;

-- ------------------------------------------------------------------------------
-- 8. UNIFIED NOTIFICATION EMAIL ROUTER + 15-MIN MESSAGE COOLDOWN/DIGEST
-- ------------------------------------------------------------------------------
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
    v_conv_id UUID;
    v_throttle public.message_email_throttles;
    v_pair_low UUID;
    v_pair_high UUID;
    v_notif_key_id TEXT;
BEGIN
    -- Never email the user who triggered the action
    IF p_notif.actor_id IS NOT NULL AND p_notif.actor_id = p_notif.recipient_id THEN
        RETURN;
    END IF;

    v_notif_key_id := COALESCE(p_persisted_notification_id, p_notif.id, gen_random_uuid())::TEXT;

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

    -- Case A: Security & Account Review notifications (always delivered independently of activity toggles)
    IF p_notif.type = 'account_review'::public.notification_type THEN
        v_transition_cause := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.transition_cause', TRUE)), ''), '');
        v_review_id := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_request_id', TRUE)), '');
        v_review_decision := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_decision', TRUE)), '');
        v_admin_notes := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_admin_notes', TRUE)), '');

        -- When an appeal restores access, handle_profile_security_status_email() already enqueued
        -- the authoritative restoration email with appeal context; skip duplicate alert.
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

        -- Otherwise this is an appeal submitted notification sent to active admins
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

    -- Case B: Ordinary activity notifications — check recipient is effectively active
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

    IF p_notif.type = 'collaboration_request'::public.notification_type THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_collaboration_requests ELSE TRUE END;
        v_event_type := CASE
            WHEN p_notif.title ILIKE '%Invitation%' THEN 'role_invited'
            ELSE 'collaboration_request'
        END;
    ELSIF p_notif.type IN (
        'request_accepted'::public.notification_type,
        'request_declined'::public.notification_type,
        'role_filled'::public.notification_type
    ) THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_request_updates ELSE TRUE END;
        v_event_type := p_notif.type::TEXT;
    ELSIF p_notif.type = 'new_message'::public.notification_type THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_messages ELSE TRUE END;
        v_event_type := 'new_message';
    ELSIF p_notif.type IN (
        'new_comment'::public.notification_type,
        'idea_upvoted'::public.notification_type,
        'feedback_updated'::public.notification_type
    ) THEN
        v_email_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_idea_activity ELSE TRUE END;
        v_event_type := p_notif.type::TEXT;
    ELSE
        RETURN;
    END IF;

    IF NOT COALESCE(v_email_enabled, TRUE) THEN
        RETURN;
    END IF;

    -- Special handling for Direct Messages: 15-minute cooldown + unread digest tracking,
    -- NEVER including private message body content in email payloads.
    IF v_event_type = 'new_message' THEN
        IF p_notif.actor_id IS NULL THEN
            RETURN;
        END IF;

        v_pair_low := LEAST(p_notif.recipient_id, p_notif.actor_id);
        v_pair_high := GREATEST(p_notif.recipient_id, p_notif.actor_id);

        SELECT c.id INTO v_conv_id
        FROM public.conversations c
        WHERE c.participant_low = v_pair_low
          AND c.participant_high = v_pair_high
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
            -- Inside active 15-minute cooldown: suppress immediate email and record unread follow-up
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

    -- All other activity events
    PERFORM public.enqueue_email_outbox(
        'activity:' || v_event_type || ':' || v_notif_key_id,
        p_notif.recipient_id,
        'activity',
        v_event_type,
        pg_catalog.jsonb_build_object(
            'recipient_name', v_recipient_name,
            'actor_name', v_actor_name,
            'actor_username', v_actor_username,
            'idea_id', p_notif.idea_id,
            'idea_title', v_idea_title,
            'idea_slug', v_idea_slug,
            'title', p_notif.title,
            'summary_line', pg_catalog.left(COALESCE(p_notif.content, ''), 240),
            'action_path', CASE
                WHEN v_idea_slug IS NOT NULL THEN '/ideas/' || v_idea_slug
                WHEN p_notif.type = 'feedback_updated'::public.notification_type THEN '/feedback'
                WHEN p_notif.type IN ('request_accepted'::public.notification_type, 'collaboration_request'::public.notification_type) THEN '/dashboard'
                ELSE '/notifications'
            END
        ),
        p_persisted_notification_id,
        NULL,
        TRUE
    );
EXCEPTION
    WHEN OTHERS THEN
        RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_email_for_notification(public.notifications, UUID) FROM PUBLIC;

-- Update BEFORE INSERT filter so suppressed in-app notifications STILL trigger enabled emails
CREATE OR REPLACE FUNCTION public.filter_notification_by_user_preferences()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_prefs public.user_settings;
    v_suppress_in_app BOOLEAN := FALSE;
BEGIN
    -- Always keep critical account review/security notifications in-app
    IF NEW.type = 'account_review'::public.notification_type THEN
        RETURN NEW;
    END IF;

    SELECT * INTO v_prefs
    FROM public.user_settings
    WHERE user_id = NEW.recipient_id;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF NEW.type IN (
        'collaboration_request'::public.notification_type,
        'request_accepted'::public.notification_type,
        'request_declined'::public.notification_type,
        'role_filled'::public.notification_type
    ) AND NOT v_prefs.notify_collaboration_requests THEN
        v_suppress_in_app := TRUE;
    ELSIF NEW.type = 'new_message'::public.notification_type
       AND NOT v_prefs.notify_messages THEN
        v_suppress_in_app := TRUE;
    ELSIF NEW.type IN (
        'new_comment'::public.notification_type,
        'idea_upvoted'::public.notification_type
    ) AND NOT v_prefs.notify_idea_activity THEN
        v_suppress_in_app := TRUE;
    END IF;

    IF v_suppress_in_app THEN
        -- Deliver independent email notification even when user muted the in-app bell item
        PERFORM public.enqueue_email_for_notification(NEW, NULL);
        RETURN NULL;
    END IF;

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
BEGIN
    PERFORM public.enqueue_email_for_notification(NEW, NEW.id);
    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_notification_inserted_email() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_enqueue_email_after_notification ON public.notifications;
CREATE TRIGGER trg_enqueue_email_after_notification
    AFTER INSERT ON public.notifications
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_notification_inserted_email();

-- ------------------------------------------------------------------------------
-- 9. CONSOLIDATED DIGEST PROCESSOR & READ-RECEIPT CANCELLATION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_conversation_messages_as_read(p_conversation_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID;
    v_updated_count INTEGER;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_active_user() THEN
        RAISE EXCEPTION 'Account is suspended or banned' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.conversations
        WHERE id = p_conversation_id
          AND (creator_id = v_user_id OR requester_id = v_user_id)
    ) THEN
        RAISE EXCEPTION 'Unauthorized: conversation not found or access denied' USING ERRCODE = '42501';
    END IF;

    UPDATE public.messages
    SET read_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE conversation_id = p_conversation_id
      AND sender_id != v_user_id
      AND read_at IS NULL;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    -- Clear pending post-cooldown digest counters once the recipient reads the conversation
    UPDATE public.message_email_throttles
    SET
        pending_unread_count = 0,
        first_pending_at = NULL,
        last_pending_at = NULL,
        updated_at = pg_catalog.now()
    WHERE conversation_id = p_conversation_id
      AND recipient_user_id = v_user_id
      AND pending_unread_count > 0;

    -- Cancel any unsent digest email for this conversation that is still pending
    UPDATE public.email_outbox
    SET
        status = 'cancelled',
        last_error = 'Cancelled because recipient read conversation before dispatch',
        updated_at = pg_catalog.now()
    WHERE recipient_user_id = v_user_id
      AND event_type = 'new_message_digest'
      AND status = 'pending'
      AND template_payload->>'conversation_id' = p_conversation_id::TEXT;

    RETURN v_updated_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_conversation_messages_as_read(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_conversation_messages_as_read(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.process_due_message_email_digests()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_throttle public.message_email_throttles;
    v_actual_unread INTEGER;
    v_is_active BOOLEAN;
    v_email_msgs BOOLEAN;
    v_recipient_name TEXT;
    v_sender_name TEXT;
    v_sender_username TEXT;
    v_enqueued INTEGER := 0;
    v_idem_key TEXT;
BEGIN
    FOR v_throttle IN
        SELECT *
        FROM public.message_email_throttles t
        WHERE t.pending_unread_count > 0
          AND t.cooldown_until <= pg_catalog.now()
        FOR UPDATE SKIP LOCKED
    LOOP
        SELECT COUNT(*)::INTEGER
        INTO v_actual_unread
        FROM public.messages m
        WHERE m.conversation_id = v_throttle.conversation_id
          AND m.sender_id = v_throttle.sender_user_id
          AND m.read_at IS NULL
          AND m.deleted_at IS NULL;

        IF v_actual_unread <= 0 THEN
            UPDATE public.message_email_throttles
            SET pending_unread_count = 0,
                first_pending_at = NULL,
                last_pending_at = NULL,
                updated_at = pg_catalog.now()
            WHERE recipient_user_id = v_throttle.recipient_user_id
              AND sender_user_id = v_throttle.sender_user_id;
            CONTINUE;
        END IF;

        SELECT EXISTS (
            SELECT 1
            FROM public.profile_security_status s
            WHERE s.user_id = v_throttle.recipient_user_id
              AND (
                  s.account_status = 'active'::public.account_status
                  OR (
                      s.account_status = 'suspended'::public.account_status
                      AND s.suspended_until IS NOT NULL
                      AND s.suspended_until <= pg_catalog.now()
                  )
              )
        ) INTO v_is_active;

        SELECT COALESCE(us.email_messages, TRUE)
        INTO v_email_msgs
        FROM public.user_settings us
        WHERE us.user_id = v_throttle.recipient_user_id;
        v_email_msgs := COALESCE(v_email_msgs, TRUE);

        IF NOT v_is_active OR NOT v_email_msgs THEN
            UPDATE public.message_email_throttles
            SET pending_unread_count = 0,
                first_pending_at = NULL,
                last_pending_at = NULL,
                updated_at = pg_catalog.now()
            WHERE recipient_user_id = v_throttle.recipient_user_id
              AND sender_user_id = v_throttle.sender_user_id;
            CONTINUE;
        END IF;

        SELECT COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Builder')
        INTO v_recipient_name
        FROM public.profiles p
        WHERE p.id = v_throttle.recipient_user_id;

        SELECT
            COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'A builder'),
            p.username
        INTO v_sender_name, v_sender_username
        FROM public.profiles p
        WHERE p.id = v_throttle.sender_user_id;

        v_idem_key := 'activity:msg_digest:' ||
            v_throttle.recipient_user_id::TEXT || ':' ||
            v_throttle.sender_user_id::TEXT || ':' ||
            pg_catalog.date_part('epoch', v_throttle.cooldown_until)::BIGINT::TEXT;

        IF public.enqueue_email_outbox(
            v_idem_key,
            v_throttle.recipient_user_id,
            'activity',
            'new_message_digest',
            pg_catalog.jsonb_build_object(
                'recipient_name', COALESCE(v_recipient_name, 'Builder'),
                'actor_name', COALESCE(v_sender_name, 'A builder'),
                'actor_username', v_sender_username,
                'conversation_id', v_throttle.conversation_id,
                'additional_unread_count', LEAST(v_throttle.pending_unread_count, v_actual_unread),
                'total_unread_count', v_actual_unread,
                'messages_path', '/messages?id=' || v_throttle.conversation_id::TEXT
            ),
            NULL,
            NULL,
            TRUE
        ) IS NOT NULL THEN
            v_enqueued := v_enqueued + 1;
        END IF;

        UPDATE public.message_email_throttles
        SET
            pending_unread_count = 0,
            first_pending_at = NULL,
            last_pending_at = NULL,
            last_immediate_email_at = pg_catalog.now(),
            cooldown_until = pg_catalog.now() + INTERVAL '15 minutes',
            updated_at = pg_catalog.now()
        WHERE recipient_user_id = v_throttle.recipient_user_id
          AND sender_user_id = v_throttle.sender_user_id;
    END LOOP;

    RETURN v_enqueued;
END;
$$;

REVOKE ALL ON FUNCTION public.process_due_message_email_digests() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_due_message_email_digests() TO service_role;

-- ------------------------------------------------------------------------------
-- 10. WORKER CLAIM & COMPLETION RPCS (LOCK RECOVERY + PROVIDER IDEMPOTENCY)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_email_outbox_batch(
    p_batch_size INTEGER DEFAULT 25,
    p_stale_lock_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    id UUID,
    idempotency_key TEXT,
    provider_idempotency_key TEXT,
    recipient_user_id UUID,
    recipient_email TEXT,
    category TEXT,
    event_type TEXT,
    template_payload JSONB,
    attempt_count INTEGER,
    max_attempts INTEGER,
    lock_token UUID,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 25), 1), 100);
    v_stale_secs INTEGER := LEAST(GREATEST(COALESCE(p_stale_lock_seconds, 300), 60), 3600);
BEGIN
    -- Run scheduled normalizers safely before claiming due emails
    BEGIN
        PERFORM public.process_expired_suspensions();
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    BEGIN
        PERFORM public.process_due_message_email_digests();
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    -- Permanently fail crashed/timed-out items that already exhausted max_attempts
    UPDATE public.email_outbox o
    SET
        status = 'failed',
        last_error = COALESCE(o.last_error, 'Worker crashed or timed out after final attempt'),
        locked_at = NULL,
        lock_token = NULL,
        updated_at = pg_catalog.now()
    WHERE o.status = 'processing'
      AND o.locked_at IS NOT NULL
      AND o.locked_at <= pg_catalog.now() - pg_catalog.make_interval(secs => v_stale_secs)
      AND o.attempt_count >= o.max_attempts;

    RETURN QUERY
    WITH due AS (
        SELECT o.id
        FROM public.email_outbox o
        WHERE (
            o.status = 'pending'
            AND o.next_attempt_at <= pg_catalog.now()
            AND o.attempt_count < o.max_attempts
        ) OR (
            o.status = 'processing'
            AND o.locked_at IS NOT NULL
            AND o.locked_at <= pg_catalog.now() - pg_catalog.make_interval(secs => v_stale_secs)
            AND o.attempt_count < o.max_attempts
        )
        ORDER BY
            CASE WHEN o.category = 'lifecycle' THEN 0 ELSE 1 END ASC,
            o.next_attempt_at ASC,
            o.created_at ASC
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.email_outbox o
        SET
            status = 'processing',
            attempt_count = o.attempt_count + 1,
            locked_at = pg_catalog.now(),
            lock_token = gen_random_uuid(),
            updated_at = pg_catalog.now()
        FROM due
        WHERE o.id = due.id
        RETURNING
            o.id,
            o.idempotency_key,
            o.provider_idempotency_key,
            o.recipient_user_id,
            o.recipient_email,
            o.category,
            o.event_type,
            o.template_payload,
            o.attempt_count,
            o.max_attempts,
            o.lock_token,
            o.created_at
    )
    SELECT * FROM claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_email_outbox_batch(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_email_outbox_batch(INTEGER, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_email_outbox_item(
    p_id UUID,
    p_lock_token UUID,
    p_outcome TEXT,
    p_provider_message_id TEXT DEFAULT NULL,
    p_http_status INTEGER DEFAULT NULL,
    p_error TEXT DEFAULT NULL,
    p_retry_delay_seconds INTEGER DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_existing public.email_outbox;
    v_delay INTEGER;
BEGIN
    IF p_outcome NOT IN ('sent', 'retry', 'failed', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid email outbox completion outcome: %', p_outcome;
    END IF;

    SELECT * INTO v_existing
    FROM public.email_outbox
    WHERE id = p_id
      AND status = 'processing'
      AND lock_token = p_lock_token
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    IF p_outcome = 'sent' THEN
        UPDATE public.email_outbox
        SET
            status = 'sent',
            provider_message_id = COALESCE(NULLIF(pg_catalog.btrim(p_provider_message_id), ''), provider_message_id),
            last_http_status = p_http_status,
            last_error = NULL,
            sent_at = pg_catalog.now(),
            locked_at = NULL,
            lock_token = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_id;
        RETURN TRUE;
    END IF;

    IF p_outcome = 'retry' AND v_existing.attempt_count < v_existing.max_attempts THEN
        v_delay := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 60), 15), 86400);
        UPDATE public.email_outbox
        SET
            status = 'pending',
            last_http_status = p_http_status,
            last_error = pg_catalog.left(COALESCE(p_error, 'Temporary delivery failure'), 1000),
            next_attempt_at = pg_catalog.now() + pg_catalog.make_interval(secs => v_delay),
            locked_at = NULL,
            lock_token = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_id;
        RETURN TRUE;
    END IF;

    -- Either terminal 'failed'/'cancelled', or retry exhausted max_attempts
    UPDATE public.email_outbox
    SET
        status = CASE WHEN p_outcome = 'cancelled' THEN 'cancelled' ELSE 'failed' END,
        last_http_status = p_http_status,
        last_error = pg_catalog.left(COALESCE(p_error, 'Delivery failed'), 1000),
        locked_at = NULL,
        lock_token = NULL,
        updated_at = pg_catalog.now()
    WHERE id = p_id;

    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_email_outbox_item(UUID, UUID, TEXT, TEXT, INTEGER, TEXT, INTEGER)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_email_outbox_item(UUID, UUID, TEXT, TEXT, INTEGER, TEXT, INTEGER)
    TO service_role;

-- ------------------------------------------------------------------------------
-- 11. ADMIN OBSERVABILITY RPCS (PRIVACY-REDACTED, STRICT is_admin() GATE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_email_outbox_summary()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    RETURN (
        SELECT pg_catalog.jsonb_build_object(
            'pending_count', COUNT(*) FILTER (WHERE status = 'pending'),
            'processing_count', COUNT(*) FILTER (WHERE status = 'processing'),
            'sent_count', COUNT(*) FILTER (WHERE status = 'sent'),
            'failed_count', COUNT(*) FILTER (WHERE status = 'failed'),
            'cancelled_count', COUNT(*) FILTER (WHERE status = 'cancelled'),
            'retried_count', COUNT(*) FILTER (WHERE attempt_count > 1 OR (status = 'pending' AND attempt_count >= 1)),
            'pending_digests_count', (SELECT COUNT(*) FROM public.message_email_throttles WHERE pending_unread_count > 0),
            'last_sent_at', MAX(sent_at)
        )
        FROM public.email_outbox
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_email_outbox_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_email_outbox_summary() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_email_outbox(
    p_status TEXT DEFAULT 'all',
    p_category TEXT DEFAULT 'all',
    p_only_retried BOOLEAN DEFAULT FALSE,
    p_limit INTEGER DEFAULT 30,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    recipient_user_id UUID,
    recipient_username TEXT,
    recipient_email TEXT,
    category TEXT,
    event_type TEXT,
    status TEXT,
    attempt_count INTEGER,
    max_attempts INTEGER,
    next_attempt_at TIMESTAMPTZ,
    provider_message_id TEXT,
    last_http_status INTEGER,
    last_error TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    safe_metadata JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        o.id,
        o.recipient_user_id,
        p.username AS recipient_username,
        o.recipient_email,
        o.category,
        o.event_type,
        o.status,
        o.attempt_count,
        o.max_attempts,
        o.next_attempt_at,
        o.provider_message_id,
        o.last_http_status,
        o.last_error,
        o.sent_at,
        o.created_at,
        o.updated_at,
        (o.template_payload - 'body' - 'message' - 'content' - 'preview' - 'snippet') AS safe_metadata
    FROM public.email_outbox o
    LEFT JOIN public.profiles p ON p.id = o.recipient_user_id
    WHERE (p_status IS NULL OR p_status = 'all' OR o.status = p_status)
      AND (p_category IS NULL OR p_category = 'all' OR o.category = p_category)
      AND (NOT COALESCE(p_only_retried, FALSE) OR o.attempt_count > 1)
    ORDER BY o.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_email_outbox(TEXT, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_email_outbox(TEXT, TEXT, BOOLEAN, INTEGER, INTEGER) TO authenticated;

-- ------------------------------------------------------------------------------
-- 12. OPTIONAL IDEMPOTENT pg_cron REGISTRATION FOR INDEPENDENT EXPIRY & DIGESTS
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
        IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ideora-process-expired-suspensions') THEN
            PERFORM cron.schedule(
                'ideora-process-expired-suspensions',
                '* * * * *',
                'SELECT public.process_expired_suspensions();'
            );
        END IF;

        IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ideora-process-message-digests') THEN
            PERFORM cron.schedule(
                'ideora-process-message-digests',
                '* * * * *',
                'SELECT public.process_due_message_email_digests();'
            );
        END IF;
    END IF;
EXCEPTION
    WHEN OTHERS THEN NULL;
END $$;

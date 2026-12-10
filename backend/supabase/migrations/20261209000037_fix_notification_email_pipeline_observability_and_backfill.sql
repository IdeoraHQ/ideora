-- ==============================================================================
-- IDEORA: Notification-to-Email Pipeline Hardening, Error Observability & Safe Backfill
-- Migration: 20261209000037_fix_notification_email_pipeline_observability_and_backfill.sql
--
-- Diagnosed Issues Addressed:
--   1. Silent Exception Swallowing: Adds privacy-redacted `public.email_enqueue_errors`
--      and `public.record_email_enqueue_error()` (with `RAISE WARNING` + SQLSTATE/
--      detail/context logging) across outbox enqueue, trigger routing, lifecycle
--      transitions, suspension expiry, and digest processors without ever aborting
--      in-app notifications or core user mutations.
--   2. Missing Producer Trigger for `'idea_upvoted'`: Adds `handle_new_upvote_notification()`
--      on `public.idea_upvotes` (with 24h anti-toggle-spam deduplication).
--   3. `search_path = ''` Qualification & `new_message` Lookup Resilience:
--      Replaces unqualified `gen_random_uuid()` with `pg_catalog.gen_random_uuid()`,
--      uses deterministic `provider_idempotency_key := 'ideora-' || pg_catalog.md5(...)`,
--      and resolves `conversations` via `LEAST`/`GREATEST` participant pairs.
--   4. `BEFORE INSERT` vs `AFTER INSERT` Separation & Muted In-App Dedup:
--      Includes `'feedback_updated'` in `notify_idea_activity` filtering, uses a
--      deterministic 5-minute key when a muted in-app notification (`RETURN NULL`)
--      is not persisted, and guards against duplicate enqueue attempts via
--      `ideora.muted_notif_enqueued_id`.
--   5. Safe Historical Backfill & Diagnostics: Adds `diagnose_notification_email_eligibility()`,
--      `backfill_historical_notification_emails()` (respecting recency, unread state,
--      unresolved request relevance, preferences, confirmed email, active status,
--      and DM privacy), and extends Admin Outbox observability with enqueue error
--      tracking.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. DIAGNOSTIC ENQUEUE ERROR LOG TABLE & SAFE LOGGER
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_enqueue_errors (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    source_function TEXT NOT NULL,
    sqlstate TEXT NOT NULL,
    error_message TEXT NOT NULL,
    error_detail TEXT,
    error_context TEXT,
    recipient_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    notification_id UUID,
    event_type TEXT,
    idempotency_key TEXT,
    diagnostic_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_email_enqueue_errors_created
    ON public.email_enqueue_errors(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_enqueue_errors_event_created
    ON public.email_enqueue_errors(event_type, created_at DESC);

ALTER TABLE public.email_enqueue_errors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_enqueue_errors FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_email_enqueue_error(
    p_source_function TEXT,
    p_sqlstate TEXT,
    p_error_message TEXT,
    p_error_detail TEXT DEFAULT NULL,
    p_error_context TEXT DEFAULT NULL,
    p_recipient_user_id UUID DEFAULT NULL,
    p_notification_id UUID DEFAULT NULL,
    p_event_type TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL,
    p_meta JSONB DEFAULT '{}'::jsonb
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_safe_meta JSONB;
    v_profile_id UUID;
BEGIN
    v_safe_meta := COALESCE(p_meta, '{}'::jsonb)
        - 'body' - 'message' - 'content' - 'preview' - 'snippet';

    IF p_recipient_user_id IS NOT NULL THEN
        SELECT id INTO v_profile_id
        FROM public.profiles
        WHERE id = p_recipient_user_id;
    END IF;

    RAISE WARNING '[ideora-email-pipeline] sqlstate=% source=% event=% msg=%',
        COALESCE(p_sqlstate, 'XX000'),
        COALESCE(p_source_function, 'unknown'),
        COALESCE(p_event_type, 'n/a'),
        pg_catalog.left(COALESCE(p_error_message, 'Unknown error'), 300);

    INSERT INTO public.email_enqueue_errors (
        source_function,
        sqlstate,
        error_message,
        error_detail,
        error_context,
        recipient_user_id,
        notification_id,
        event_type,
        idempotency_key,
        diagnostic_meta
    )
    VALUES (
        COALESCE(NULLIF(pg_catalog.btrim(p_source_function), ''), 'unknown'),
        COALESCE(NULLIF(pg_catalog.btrim(p_sqlstate), ''), 'XX000'),
        pg_catalog.left(COALESCE(p_error_message, 'Unknown enqueue error'), 1000),
        NULLIF(pg_catalog.left(COALESCE(p_error_detail, ''), 1000), ''),
        NULLIF(pg_catalog.left(COALESCE(p_error_context, ''), 1500), ''),
        v_profile_id,
        p_notification_id,
        NULLIF(pg_catalog.btrim(COALESCE(p_event_type, '')), ''),
        NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), ''),
        v_safe_meta
    );
EXCEPTION
    WHEN OTHERS THEN
        NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_email_enqueue_error(TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, TEXT, JSONB)
    FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 2. HARDEN OUTBOX ENQUEUE WITH DETERMINISTIC KEY & DIAGNOSTIC ERROR LOGGING
-- ------------------------------------------------------------------------------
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
    v_provider_idem_key TEXT;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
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

    v_provider_idem_key := 'ideora-' || pg_catalog.md5(p_idempotency_key);

    INSERT INTO public.email_outbox (
        idempotency_key,
        provider_idempotency_key,
        recipient_user_id,
        recipient_email,
        category,
        event_type,
        template_payload,
        notification_id
    )
    VALUES (
        p_idempotency_key,
        v_provider_idem_key,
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
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;

        PERFORM public.record_email_enqueue_error(
            'enqueue_email_outbox',
            v_sqlstate,
            v_errm,
            v_detail,
            v_ctx,
            p_recipient_user_id,
            p_notification_id,
            p_event_type,
            p_idempotency_key,
            pg_catalog.jsonb_build_object(
                'category', p_category,
                'require_confirmed', p_require_confirmed
            )
        );
        RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_email_outbox(TEXT, UUID, TEXT, TEXT, JSONB, UUID, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;

-- Also add diagnostic capture to lifecycle triggers & fix unqualified gen_random_uuid() in claim RPC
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
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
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
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'handle_auth_user_welcome_email',
            v_sqlstate,
            v_errm,
            v_detail,
            v_ctx,
            NEW.id,
            NULL,
            'welcome',
            'lifecycle:welcome:' || NEW.id::TEXT,
            '{}'::jsonb
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_auth_user_welcome_email() FROM PUBLIC;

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
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF TG_OP = 'INSERT' AND NEW.account_status = 'active'::public.account_status THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_prev_effective_status := 'active';
    ELSE
        IF OLD.account_status = 'suspended'::public.account_status
           AND OLD.suspended_until IS NOT NULL
           AND OLD.suspended_until <= pg_catalog.now() THEN
            v_prev_effective_status := 'active';
        ELSE
            v_prev_effective_status := OLD.account_status::TEXT;
        END IF;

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
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'handle_profile_security_status_email',
            v_sqlstate,
            v_errm,
            v_detail,
            v_ctx,
            NEW.user_id,
            NULL,
            v_event_type,
            v_idem_key,
            '{}'::jsonb
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_profile_security_status_email() FROM PUBLIC;

-- ------------------------------------------------------------------------------
-- 3. HARDEN NOTIFICATION-TO-EMAIL ROUTING, MUTED DEDUP & DIAGNOSTICS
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
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF p_notif.actor_id IS NOT NULL AND p_notif.actor_id = p_notif.recipient_id THEN
        RETURN;
    END IF;

    IF p_persisted_notification_id IS NOT NULL THEN
        v_notif_key_id := p_persisted_notification_id::TEXT;
    ELSE
        -- Deterministic 5-minute deduplication key when in-app notification was muted (RETURN NULL)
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

    -- Case A: Mandatory Security & Account Review notifications
    IF p_notif.type = 'account_review'::public.notification_type THEN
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
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;

        PERFORM public.record_email_enqueue_error(
            'enqueue_email_for_notification',
            v_sqlstate,
            v_errm,
            v_detail,
            v_ctx,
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

-- Harden BEFORE INSERT preference filter: keep feedback_updated parity, isolate muted notifications,
-- prevent duplicate AFTER INSERT enqueue attempts, and log diagnostics on any failure.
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
        'idea_upvoted'::public.notification_type,
        'feedback_updated'::public.notification_type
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

DROP TRIGGER IF EXISTS trg_filter_notification_by_preferences ON public.notifications;
CREATE TRIGGER trg_filter_notification_by_preferences
    BEFORE INSERT ON public.notifications
    FOR EACH ROW EXECUTE FUNCTION public.filter_notification_by_user_preferences();

DROP TRIGGER IF EXISTS trg_enqueue_email_after_notification ON public.notifications;
CREATE TRIGGER trg_enqueue_email_after_notification
    AFTER INSERT ON public.notifications
    FOR EACH ROW EXECUTE FUNCTION public.handle_notification_inserted_email();

ALTER TABLE public.notifications ENABLE TRIGGER trg_filter_notification_by_preferences;
ALTER TABLE public.notifications ENABLE TRIGGER trg_enqueue_email_after_notification;

-- Harden claim_email_outbox_batch to use pg_catalog.gen_random_uuid() and log normalizer failures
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
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    BEGIN
        PERFORM public.process_expired_suspensions();
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'claim_email_outbox_batch:process_expired_suspensions',
            v_sqlstate, v_errm, v_detail, v_ctx
        );
    END;

    BEGIN
        PERFORM public.process_due_message_email_digests();
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'claim_email_outbox_batch:process_due_message_email_digests',
            v_sqlstate, v_errm, v_detail, v_ctx
        );
    END;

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
            lock_token = pg_catalog.gen_random_uuid(),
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

-- ------------------------------------------------------------------------------
-- 4. ADD MISSING `'idea_upvoted'` NOTIFICATION PRODUCER TRIGGER
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_upvote_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_idea_title TEXT;
    v_idea_creator UUID;
    v_actor_name TEXT;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    SELECT title, creator_id
    INTO v_idea_title, v_idea_creator
    FROM public.ideas
    WHERE id = NEW.idea_id
      AND deleted_at IS NULL;

    IF v_idea_creator IS NULL OR v_idea_creator = NEW.user_id THEN
        RETURN NEW;
    END IF;

    -- Prevent toggle-upvote notification & email spam within 24 hours
    IF EXISTS (
        SELECT 1
        FROM public.notifications n
        WHERE n.recipient_id = v_idea_creator
          AND n.actor_id = NEW.user_id
          AND n.idea_id = NEW.idea_id
          AND n.type = 'idea_upvoted'::public.notification_type
          AND n.created_at > pg_catalog.now() - INTERVAL '24 hours'
    ) OR EXISTS (
        SELECT 1
        FROM public.email_outbox o
        WHERE o.recipient_user_id = v_idea_creator
          AND o.event_type = 'idea_upvoted'
          AND o.template_payload->>'idea_id' = NEW.idea_id::TEXT
          AND o.template_payload->>'actor_id' = NEW.user_id::TEXT
          AND o.created_at > pg_catalog.now() - INTERVAL '24 hours'
    ) THEN
        RETURN NEW;
    END IF;

    SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'Someone')
    INTO v_actor_name
    FROM public.profiles
    WHERE id = NEW.user_id;

    INSERT INTO public.notifications (
        recipient_id,
        actor_id,
        idea_id,
        type,
        title,
        content
    )
    VALUES (
        v_idea_creator,
        NEW.user_id,
        NEW.idea_id,
        'idea_upvoted'::public.notification_type,
        'Your Idea Received an Upvote',
        COALESCE(v_actor_name, 'Someone') || ' upvoted "' || COALESCE(v_idea_title, 'your idea') || '".'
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
            'handle_new_upvote_notification',
            v_sqlstate, v_errm, v_detail, v_ctx,
            v_idea_creator, NULL, 'idea_upvoted', NULL,
            pg_catalog.jsonb_build_object('idea_id', NEW.idea_id)
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_upvote_notification() FROM PUBLIC;

DROP TRIGGER IF EXISTS on_idea_upvote_notification ON public.idea_upvotes;
CREATE TRIGGER on_idea_upvote_notification
    AFTER INSERT ON public.idea_upvotes
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_upvote_notification();

-- ------------------------------------------------------------------------------
-- 5. DIAGNOSTIC ELIGIBILITY INSPECTOR & SAFE HISTORICAL BACKFILL
-- ------------------------------------------------------------------------------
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
            v_notif.type != 'account_review'::public.notification_type
        ) IS NOT NULL
    );

    SELECT * INTO v_prefs
    FROM public.user_settings
    WHERE user_id = v_notif.recipient_id;
    v_has_prefs := FOUND;

    IF v_notif.type = 'collaboration_request'::public.notification_type THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_collaboration_requests ELSE TRUE END;
    ELSIF v_notif.type IN ('request_accepted'::public.notification_type, 'request_declined'::public.notification_type, 'role_filled'::public.notification_type) THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_request_updates ELSE TRUE END;
    ELSIF v_notif.type = 'new_message'::public.notification_type THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_messages ELSE TRUE END;
    ELSIF v_notif.type IN ('new_comment'::public.notification_type, 'idea_upvoted'::public.notification_type, 'feedback_updated'::public.notification_type) THEN
        v_pref_enabled := CASE WHEN v_has_prefs THEN v_prefs.email_idea_activity ELSE TRUE END;
    ELSE
        v_pref_enabled := TRUE;
    END IF;

    IF v_notif.actor_id IS NOT NULL AND v_notif.actor_id = v_notif.recipient_id THEN
        v_reason := 'actor_equals_recipient';
    ELSIF v_existing_outbox_id IS NOT NULL THEN
        v_reason := 'already_queued';
    ELSIF v_notif.type != 'account_review'::public.notification_type AND NOT v_recipient_active THEN
        v_reason := 'recipient_restricted';
    ELSIF NOT v_has_confirmed_email THEN
        v_reason := 'recipient_email_missing_or_unconfirmed';
    ELSIF v_notif.type != 'account_review'::public.notification_type AND NOT COALESCE(v_pref_enabled, TRUE) THEN
        v_reason := 'recipient_email_preference_disabled';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'notification_id', v_notif.id,
        'type', v_notif.type::TEXT,
        'eligible', (v_reason = 'eligible'),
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

CREATE OR REPLACE FUNCTION public.backfill_historical_notification_emails(
    p_max_age INTERVAL DEFAULT INTERVAL '72 hours',
    p_dry_run BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_notif public.notifications;
    v_cutoff TIMESTAMPTZ := pg_catalog.now() - COALESCE(p_max_age, INTERVAL '72 hours');
    v_scanned INTEGER := 0;
    v_enqueued INTEGER := 0;
    v_skipped_stale_or_resolved INTEGER := 0;
    v_skipped_ineligible INTEGER := 0;
    v_skipped_already_queued INTEGER := 0;
    v_is_active BOOLEAN;
    v_has_confirmed BOOLEAN;
    v_prefs public.user_settings;
    v_has_prefs BOOLEAN;
    v_pref_ok BOOLEAN;
    v_has_pending_collab BOOLEAN;
    v_has_unread_dm BOOLEAN;
    v_dm_row RECORD;
    v_recipient_name TEXT;
    v_sender_name TEXT;
    v_sender_username TEXT;
    v_outbox_id UUID;
BEGIN
    IF CURRENT_USER NOT IN ('postgres', 'supabase_admin') AND auth.role() != 'service_role' THEN
        RAISE EXCEPTION 'Unauthorized: service_role required for backfill.' USING ERRCODE = '42501';
    END IF;

    -- 1. Backfill recent unread notifications that never received an outbox entry
    FOR v_notif IN
        SELECT n.*
        FROM public.notifications n
        WHERE n.created_at >= v_cutoff
          AND n.is_read = FALSE
        ORDER BY n.created_at ASC
    LOOP
        v_scanned := v_scanned + 1;

        IF v_notif.actor_id IS NOT NULL AND v_notif.actor_id = v_notif.recipient_id THEN
            v_skipped_ineligible := v_skipped_ineligible + 1;
            CONTINUE;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM public.email_outbox o
            WHERE o.notification_id = v_notif.id
        ) THEN
            v_skipped_already_queued := v_skipped_already_queued + 1;
            CONTINUE;
        END IF;

        IF v_notif.type = 'new_message'::public.notification_type AND EXISTS (
            SELECT 1
            FROM public.email_outbox o
            JOIN public.conversations c
              ON c.id::TEXT = (o.template_payload->>'conversation_id')
            WHERE o.recipient_user_id = v_notif.recipient_id
              AND o.event_type IN ('new_message', 'new_message_digest')
              AND (c.creator_id = v_notif.actor_id OR c.requester_id = v_notif.actor_id)
              AND o.created_at >= v_cutoff
        ) THEN
            v_skipped_already_queued := v_skipped_already_queued + 1;
            CONTINUE;
        END IF;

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
        ) INTO v_is_active;

        v_has_confirmed := (
            public.resolve_user_email_for_outbox(
                v_notif.recipient_id,
                v_notif.type != 'account_review'::public.notification_type
            ) IS NOT NULL
        );

        IF NOT v_has_confirmed OR (v_notif.type != 'account_review'::public.notification_type AND NOT v_is_active) THEN
            v_skipped_ineligible := v_skipped_ineligible + 1;
            CONTINUE;
        END IF;

        SELECT * INTO v_prefs
        FROM public.user_settings
        WHERE user_id = v_notif.recipient_id;
        v_has_prefs := FOUND;

        v_pref_ok := TRUE;
        IF v_notif.type = 'collaboration_request'::public.notification_type THEN
            v_pref_ok := CASE WHEN v_has_prefs THEN v_prefs.email_collaboration_requests ELSE TRUE END;
        ELSIF v_notif.type IN ('request_accepted'::public.notification_type, 'request_declined'::public.notification_type, 'role_filled'::public.notification_type) THEN
            v_pref_ok := CASE WHEN v_has_prefs THEN v_prefs.email_request_updates ELSE TRUE END;
        ELSIF v_notif.type = 'new_message'::public.notification_type THEN
            v_pref_ok := CASE WHEN v_has_prefs THEN v_prefs.email_messages ELSE TRUE END;
        ELSIF v_notif.type IN ('new_comment'::public.notification_type, 'idea_upvoted'::public.notification_type, 'feedback_updated'::public.notification_type) THEN
            v_pref_ok := CASE WHEN v_has_prefs THEN v_prefs.email_idea_activity ELSE TRUE END;
        END IF;

        IF NOT COALESCE(v_pref_ok, TRUE) THEN
            v_skipped_ineligible := v_skipped_ineligible + 1;
            CONTINUE;
        END IF;

        -- Skip stale collaboration_request notifications whose underlying request is no longer pending
        IF v_notif.type = 'collaboration_request'::public.notification_type THEN
            SELECT EXISTS (
                SELECT 1
                FROM public.collaboration_requests cr
                LEFT JOIN public.ideas i ON i.id = cr.idea_id
                WHERE cr.status = 'pending'::public.request_status
                  AND cr.idea_id IS NOT DISTINCT FROM v_notif.idea_id
                  AND cr.requester_id = v_notif.actor_id
                  AND CASE
                        WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                        ELSE COALESCE(i.creator_id, cr.recipient_id)
                      END = v_notif.recipient_id
            ) INTO v_has_pending_collab;

            IF NOT v_has_pending_collab THEN
                v_skipped_stale_or_resolved := v_skipped_stale_or_resolved + 1;
                CONTINUE;
            END IF;
        END IF;

        -- Skip historical new_message notifications if all messages from that sender are now read
        IF v_notif.type = 'new_message'::public.notification_type THEN
            SELECT EXISTS (
                SELECT 1
                FROM public.messages m
                JOIN public.conversations c ON c.id = m.conversation_id
                WHERE m.sender_id = v_notif.actor_id
                  AND (c.creator_id = v_notif.recipient_id OR c.requester_id = v_notif.recipient_id)
                  AND m.read_at IS NULL
                  AND m.deleted_at IS NULL
            ) INTO v_has_unread_dm;

            IF NOT v_has_unread_dm THEN
                v_skipped_stale_or_resolved := v_skipped_stale_or_resolved + 1;
                CONTINUE;
            END IF;
        END IF;

        IF p_dry_run THEN
            v_enqueued := v_enqueued + 1;
        ELSE
            PERFORM public.enqueue_email_for_notification(v_notif, v_notif.id);
            IF EXISTS (
                SELECT 1 FROM public.email_outbox o
                WHERE o.notification_id = v_notif.id
                   OR (
                       v_notif.type = 'new_message'::public.notification_type
                       AND o.recipient_user_id = v_notif.recipient_id
                       AND o.event_type IN ('new_message', 'new_message_digest')
                       AND o.created_at >= v_cutoff
                   )
            ) THEN
                v_enqueued := v_enqueued + 1;
            END IF;
        END IF;
    END LOOP;

    -- 2. Backfill recent unread DMs that had no notifications row (pre-035 LEFT JOIN bug on general chats),
    -- consolidated per (recipient, sender) pair with zero private message content.
    FOR v_dm_row IN
        SELECT
            CASE WHEN m.sender_id = c.creator_id THEN c.requester_id ELSE c.creator_id END AS recipient_id,
            m.sender_id,
            c.id AS conversation_id,
            COUNT(*)::INTEGER AS unread_count
        FROM public.messages m
        JOIN public.conversations c ON c.id = m.conversation_id
        WHERE m.created_at >= v_cutoff
          AND m.read_at IS NULL
          AND m.deleted_at IS NULL
        GROUP BY 1, 2, 3
    LOOP
        v_scanned := v_scanned + 1;

        IF EXISTS (
            SELECT 1
            FROM public.email_outbox o
            WHERE o.recipient_user_id = v_dm_row.recipient_id
              AND o.event_type IN ('new_message', 'new_message_digest')
              AND o.template_payload->>'conversation_id' = v_dm_row.conversation_id::TEXT
              AND o.created_at >= v_cutoff
        ) THEN
            v_skipped_already_queued := v_skipped_already_queued + 1;
            CONTINUE;
        END IF;

        SELECT EXISTS (
            SELECT 1
            FROM public.profile_security_status s
            WHERE s.user_id = v_dm_row.recipient_id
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
        INTO v_pref_ok
        FROM public.user_settings us
        WHERE us.user_id = v_dm_row.recipient_id;
        v_pref_ok := COALESCE(v_pref_ok, TRUE);

        IF NOT v_is_active OR NOT v_pref_ok
           OR public.resolve_user_email_for_outbox(v_dm_row.recipient_id, TRUE) IS NULL THEN
            v_skipped_ineligible := v_skipped_ineligible + 1;
            CONTINUE;
        END IF;

        IF p_dry_run THEN
            v_enqueued := v_enqueued + 1;
        ELSE
            SELECT COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'Builder')
            INTO v_recipient_name
            FROM public.profiles p
            WHERE p.id = v_dm_row.recipient_id;

            SELECT
                COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username, 'A builder'),
                p.username
            INTO v_sender_name, v_sender_username
            FROM public.profiles p
            WHERE p.id = v_dm_row.sender_id;

            v_outbox_id := public.enqueue_email_outbox(
                'activity:msg_backfill:' || v_dm_row.recipient_id::TEXT || ':' || v_dm_row.sender_id::TEXT || ':' || v_dm_row.conversation_id::TEXT,
                v_dm_row.recipient_id,
                'activity',
                'new_message_digest',
                pg_catalog.jsonb_build_object(
                    'recipient_name', COALESCE(v_recipient_name, 'Builder'),
                    'actor_name', COALESCE(v_sender_name, 'A builder'),
                    'actor_username', v_sender_username,
                    'conversation_id', v_dm_row.conversation_id,
                    'additional_unread_count', v_dm_row.unread_count,
                    'total_unread_count', v_dm_row.unread_count,
                    'messages_path', '/messages?id=' || v_dm_row.conversation_id::TEXT
                ),
                NULL,
                NULL,
                TRUE
            );

            IF v_outbox_id IS NOT NULL THEN
                v_enqueued := v_enqueued + 1;
            END IF;
        END IF;
    END LOOP;

    IF NOT p_dry_run AND v_enqueued > 0 THEN
        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'system',
            NULL,
            'email_outbox_historical_backfill',
            'email_outbox',
            NULL,
            NULL,
            pg_catalog.jsonb_build_object(
                'scanned_count', v_scanned,
                'enqueued_count', v_enqueued,
                'skipped_stale_or_resolved', v_skipped_stale_or_resolved,
                'skipped_ineligible', v_skipped_ineligible,
                'skipped_already_queued', v_skipped_already_queued
            ),
            'Safe backfill of recent eligible unread notifications and DMs'
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'dry_run', p_dry_run,
        'cutoff', v_cutoff,
        'scanned_count', v_scanned,
        'enqueued_count', v_enqueued,
        'skipped_stale_or_resolved', v_skipped_stale_or_resolved,
        'skipped_preferences_or_ineligible', v_skipped_ineligible,
        'skipped_already_queued', v_skipped_already_queued
    );
END;
$$;

REVOKE ALL ON FUNCTION public.backfill_historical_notification_emails(INTERVAL, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_historical_notification_emails(INTERVAL, BOOLEAN) TO service_role;

-- ------------------------------------------------------------------------------
-- 6. EXTEND ADMIN OBSERVABILITY WITH ENQUEUE ERRORS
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
            'enqueue_errors_count', (SELECT COUNT(*) FROM public.email_enqueue_errors),
            'last_sent_at', MAX(sent_at),
            'last_enqueue_error_at', (SELECT MAX(created_at) FROM public.email_enqueue_errors)
        )
        FROM public.email_outbox
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_email_outbox_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_email_outbox_summary() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_email_enqueue_errors(
    p_limit INTEGER DEFAULT 25,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    source_function TEXT,
    sqlstate TEXT,
    error_message TEXT,
    error_detail TEXT,
    recipient_user_id UUID,
    notification_id UUID,
    event_type TEXT,
    idempotency_key TEXT,
    diagnostic_meta JSONB,
    created_at TIMESTAMPTZ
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
        e.id,
        e.source_function,
        e.sqlstate,
        e.error_message,
        e.error_detail,
        e.recipient_user_id,
        e.notification_id,
        e.event_type,
        e.idempotency_key,
        (e.diagnostic_meta - 'body' - 'message' - 'content' - 'preview' - 'snippet') AS diagnostic_meta,
        e.created_at
    FROM public.email_enqueue_errors e
    ORDER BY e.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_email_enqueue_errors(INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_email_enqueue_errors(INTEGER, INTEGER) TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. RUN SAFE ONE-TIME HISTORICAL BACKFILL FOR RECENT UNREAD ACTIONABLE EVENTS
-- ------------------------------------------------------------------------------
SELECT public.backfill_historical_notification_emails(INTERVAL '72 hours', FALSE);

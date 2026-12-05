-- ==============================================================================
-- IDEORA: Account Review Requests, Notifications & Dedicated Restriction Screens
-- Migration: 20261204000032_account_review_requests_and_restriction_screens.sql
--
-- Features & Security Guarantees:
--   1. Adds `'account_review'` notification type so both active admins (new
--      appeals) and affected users (review decisions) are notified reliably.
--   2. Extends `public.get_my_account_restriction()` to include `restricted_since`
--      so suspended users see accurate start and expiry dates.
--   3. Creates `public.account_review_requests` with strict RLS (read-only own
--      or admin; zero direct client writes) and a partial unique index to
--      prevent duplicate pending review requests.
--   4. Adds `public.submit_account_review_request(TEXT)` callable only by
--      currently restricted authenticated users, alerting all active admins
--      via `public.notifications` and logging to `public.admin_audit_logs`.
--   5. Adds `public.admin_list_account_review_requests(...)` and
--      `public.admin_resolve_account_review_request(...)` enforcing
--      `public.is_admin()`, atomic status reversal on approval, audit trail,
--      and user decision notification.
--   6. Preserves restricted identity authentication (`auth.users.banned_until`
--      cleared) while blocking 100% of protected application features and data
--      via `public.is_active_user()` and RLS.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. NOTIFICATION ENUM VALUE FOR ACCOUNT REVIEW WORKFLOW
-- ------------------------------------------------------------------------------
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'account_review';

-- ------------------------------------------------------------------------------
-- 2. EXTEND `get_my_account_restriction()` WITH `restricted_since`
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_my_account_restriction();

CREATE OR REPLACE FUNCTION public.get_my_account_restriction()
RETURNS TABLE (
    account_status public.account_status,
    status_reason TEXT,
    restricted_since TIMESTAMPTZ,
    suspended_until TIMESTAMPTZ,
    is_restricted BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        COALESCE(s.account_status, 'banned'::public.account_status) AS account_status,
        CASE
            WHEN s.user_id IS NULL THEN 'Account security status record missing.'
            ELSE s.status_reason
        END AS status_reason,
        s.updated_at AS restricted_since,
        s.suspended_until,
        NOT (
            s.user_id IS NOT NULL
            AND (
                s.account_status = 'active'::public.account_status
                OR (
                    s.account_status = 'suspended'::public.account_status
                    AND s.suspended_until IS NOT NULL
                    AND s.suspended_until <= pg_catalog.now()
                )
            )
        ) AS is_restricted
    FROM public.profiles p
    LEFT JOIN public.profile_security_status s ON s.user_id = p.id
    WHERE p.id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.get_my_account_restriction() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_account_restriction() TO authenticated;

-- ------------------------------------------------------------------------------
-- 3. KEEP RESTRICTED IDENTITY SESSIONS REACHABLE FOR RESTRICTION & APPEAL UI
-- ------------------------------------------------------------------------------
-- All protected data, mutations, AI, storage, and admin operations remain
-- strictly blocked by `public.is_active_user() = FALSE`. Clearing legacy
-- `auth.users.banned_until` allows both Email and OAuth restricted users to
-- prove their identity and reach the dedicated Restriction & Request a Review
-- screen instead of receiving a generic auth failure.
DO $$
BEGIN
    UPDATE auth.users
    SET banned_until = NULL
    WHERE banned_until IS NOT NULL;
EXCEPTION
    WHEN OTHERS THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.admin_update_user_status(
    p_target_user_id UUID,
    p_new_status public.account_status,
    p_reason TEXT DEFAULT NULL,
    p_suspended_until TIMESTAMPTZ DEFAULT NULL
)
RETURNS public.profile_security_status
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_acting_admin public.profiles;
    v_acting_sec public.profile_security_status;
    v_target public.profiles;
    v_prev_sec public.profile_security_status;
    v_updated public.profile_security_status;
    v_remaining_admins INTEGER;
    v_effective_until TIMESTAMPTZ;
    v_clean_reason TEXT;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.profiles
    WHERE id IN (v_admin_id, p_target_user_id)
       OR role = 'admin'::public.user_role
    ORDER BY id ASC
    FOR UPDATE;

    SELECT * INTO v_acting_admin
    FROM public.profiles
    WHERE id = v_admin_id;

    SELECT * INTO v_acting_sec
    FROM public.profile_security_status
    WHERE user_id = v_admin_id;

    IF v_acting_admin.id IS NULL
       OR v_acting_admin.role != 'admin'::public.user_role
       OR v_acting_sec.user_id IS NULL
       OR NOT (
           v_acting_sec.account_status = 'active'::public.account_status
           OR (
               v_acting_sec.account_status = 'suspended'::public.account_status
               AND v_acting_sec.suspended_until IS NOT NULL
               AND v_acting_sec.suspended_until <= pg_catalog.now()
           )
       ) THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_target
    FROM public.profiles
    WHERE id = p_target_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target profile not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_target.id = v_admin_id AND p_new_status != 'active'::public.account_status THEN
        RAISE EXCEPTION 'Forbidden: Administrators cannot suspend or ban themselves.';
    END IF;

    IF p_new_status = 'suspended'::public.account_status
       AND p_suspended_until IS NOT NULL
       AND p_suspended_until <= pg_catalog.now() THEN
        RAISE EXCEPTION 'Invalid suspension expiry: suspended_until must be in the future.';
    END IF;

    IF v_target.role = 'admin'::public.user_role AND p_new_status != 'active'::public.account_status THEN
        SELECT COUNT(*) INTO v_remaining_admins
        FROM public.profiles p
        JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE p.id != p_target_user_id
          AND p.role = 'admin'::public.user_role
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          );

        IF v_remaining_admins < 1 THEN
            RAISE EXCEPTION 'Forbidden: Cannot suspend or ban the last active administrator.';
        END IF;
    END IF;

    SELECT * INTO v_prev_sec
    FROM public.profile_security_status
    WHERE user_id = p_target_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        v_prev_sec.account_status := 'active'::public.account_status;
        v_prev_sec.status_reason := NULL;
        v_prev_sec.suspended_until := NULL;
    END IF;

    v_effective_until := CASE
        WHEN p_new_status = 'suspended'::public.account_status THEN p_suspended_until
        ELSE NULL
    END;

    v_clean_reason := CASE
        WHEN p_new_status = 'active'::public.account_status THEN NULL
        ELSE NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '')
    END;

    INSERT INTO public.profile_security_status (
        user_id, account_status, status_reason, suspended_until, updated_by, updated_at
    ) VALUES (
        p_target_user_id, p_new_status, v_clean_reason, v_effective_until, v_admin_id, pg_catalog.now()
    )
    ON CONFLICT (user_id) DO UPDATE
    SET account_status = EXCLUDED.account_status,
        status_reason = EXCLUDED.status_reason,
        suspended_until = EXCLUDED.suspended_until,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'admin',
        v_admin_id,
        'user_status_updated',
        'profile',
        p_target_user_id,
        pg_catalog.jsonb_build_object(
            'account_status', v_prev_sec.account_status,
            'status_reason', v_prev_sec.status_reason,
            'suspended_until', v_prev_sec.suspended_until
        ),
        pg_catalog.jsonb_build_object(
            'account_status', v_updated.account_status,
            'status_reason', v_updated.status_reason,
            'suspended_until', v_updated.suspended_until
        ),
        NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '')
    );

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_user_status(UUID, public.account_status, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user_status(UUID, public.account_status, TEXT, TIMESTAMPTZ) TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. ACCOUNT REVIEW REQUESTS TABLE & RLS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_review_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    restriction_status public.account_status NOT NULL CHECK (
        restriction_status IN ('banned'::public.account_status, 'suspended'::public.account_status)
    ),
    restriction_reason TEXT,
    restricted_since TIMESTAMPTZ,
    suspended_until TIMESTAMPTZ,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_notes TEXT,
    reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT chk_review_message_length CHECK (
        pg_catalog.char_length(pg_catalog.btrim(message)) BETWEEN 20 AND 2000
    ),
    CONSTRAINT chk_review_admin_notes_length CHECK (
        admin_notes IS NULL OR pg_catalog.char_length(admin_notes) <= 2000
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_account_review_one_pending_per_user
    ON public.account_review_requests (user_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_account_review_requests_status_created
    ON public.account_review_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_account_review_requests_user_created
    ON public.account_review_requests (user_id, created_at DESC);

DROP TRIGGER IF EXISTS set_account_review_requests_updated_at ON public.account_review_requests;
CREATE TRIGGER set_account_review_requests_updated_at
    BEFORE UPDATE ON public.account_review_requests
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.account_review_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_review_requests FROM PUBLIC, authenticated, anon;
GRANT SELECT ON public.account_review_requests TO authenticated;

DROP POLICY IF EXISTS "Users and admins can view own account review requests" ON public.account_review_requests;
CREATE POLICY "Users and admins can view own account review requests"
    ON public.account_review_requests FOR SELECT
    TO authenticated
    USING (
        auth.uid() = user_id
        OR public.is_admin()
    );

-- ------------------------------------------------------------------------------
-- 5. RESTRICTED USER RPC: SUBMIT REVIEW REQUEST & NOTIFY ADMINS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_account_review_request(
    p_message TEXT
)
RETURNS public.account_review_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID;
    v_profile public.profiles;
    v_sec public.profile_security_status;
    v_clean_message TEXT;
    v_pending public.account_review_requests;
    v_recent_rejection public.account_review_requests;
    v_created public.account_review_requests;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
    END IF;

    v_clean_message := NULLIF(pg_catalog.btrim(COALESCE(p_message, '')), '');
    IF v_clean_message IS NULL
       OR pg_catalog.char_length(v_clean_message) < 20
       OR pg_catalog.char_length(v_clean_message) > 2000 THEN
        RAISE EXCEPTION 'Please provide between 20 and 2000 characters explaining your review request.';
    END IF;

    SELECT * INTO v_profile
    FROM public.profiles
    WHERE id = v_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Profile not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO v_sec
    FROM public.profile_security_status
    WHERE user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account security status record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_sec.account_status = 'active'::public.account_status THEN
        RAISE EXCEPTION 'Your account is currently active and does not require a review.';
    END IF;

    IF v_sec.account_status = 'suspended'::public.account_status
       AND v_sec.suspended_until IS NOT NULL
       AND v_sec.suspended_until <= pg_catalog.now() THEN
        RAISE EXCEPTION 'Your suspension period has expired. Refresh or sign in again to continue using Ideora.';
    END IF;

    SELECT * INTO v_pending
    FROM public.account_review_requests
    WHERE user_id = v_user_id
      AND status = 'pending'
    FOR UPDATE;

    IF FOUND THEN
        RAISE EXCEPTION 'A review request for this account is already pending.' USING ERRCODE = '23505';
    END IF;

    -- Prevent duplicate/spam submissions within 24 hours of a rejected decision for the same restriction event
    SELECT * INTO v_recent_rejection
    FROM public.account_review_requests
    WHERE user_id = v_user_id
      AND status = 'rejected'
      AND reviewed_at IS NOT NULL
      AND reviewed_at >= v_sec.updated_at
      AND reviewed_at > pg_catalog.now() - INTERVAL '24 hours'
    ORDER BY reviewed_at DESC
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION 'A previous review was recently decided. You may submit a new review request 24 hours after that decision.';
    END IF;

    INSERT INTO public.account_review_requests (
        user_id,
        restriction_status,
        restriction_reason,
        restricted_since,
        suspended_until,
        message,
        status
    ) VALUES (
        v_user_id,
        v_sec.account_status,
        v_sec.status_reason,
        v_sec.updated_at,
        v_sec.suspended_until,
        v_clean_message,
        'pending'
    )
    RETURNING * INTO v_created;

    -- Alert every active administrator via in-app notification so the appeal reaches the admin team
    INSERT INTO public.notifications (
        recipient_id,
        actor_id,
        idea_id,
        type,
        title,
        content
    )
    SELECT
        p.id,
        v_user_id,
        NULL,
        'account_review'::public.notification_type,
        pg_catalog.format(
            'New %s review request from @%s',
            v_sec.account_status::TEXT,
            COALESCE(v_profile.username, 'user')
        ),
        pg_catalog.left(v_clean_message, 220)
    FROM public.profiles p
    JOIN public.profile_security_status s ON s.user_id = p.id
    WHERE p.role = 'admin'::public.user_role
      AND p.id != v_user_id
      AND (
          s.account_status = 'active'::public.account_status
          OR (
              s.account_status = 'suspended'::public.account_status
              AND s.suspended_until IS NOT NULL
              AND s.suspended_until <= pg_catalog.now()
          )
      );

    INSERT INTO public.admin_audit_logs (
        actor_type,
        admin_id,
        action,
        target_type,
        target_id,
        previous_values,
        new_values
    ) VALUES (
        'system',
        NULL,
        'account_review_submitted',
        'account_review_request',
        v_created.id,
        pg_catalog.jsonb_build_object(
            'user_id', v_user_id,
            'restriction_status', v_sec.account_status
        ),
        pg_catalog.jsonb_build_object(
            'status', 'pending'
        )
    );

    RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_account_review_request(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_account_review_request(TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 6. ADMIN RPCS FOR REVIEWING & RESOLVING APPEALS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_account_review_requests(
    p_status TEXT DEFAULT NULL,
    p_limit INTEGER DEFAULT 50,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    user_id UUID,
    username TEXT,
    full_name TEXT,
    avatar_url TEXT,
    user_role public.user_role,
    current_account_status public.account_status,
    current_status_reason TEXT,
    current_suspended_until TIMESTAMPTZ,
    restriction_status public.account_status,
    restriction_reason TEXT,
    restricted_since TIMESTAMPTZ,
    suspended_until TIMESTAMPTZ,
    message TEXT,
    status TEXT,
    admin_notes TEXT,
    reviewed_by UUID,
    reviewer_username TEXT,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ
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
        r.id,
        r.user_id,
        p.username,
        p.full_name,
        p.avatar_url,
        p.role AS user_role,
        s.account_status AS current_account_status,
        s.status_reason AS current_status_reason,
        s.suspended_until AS current_suspended_until,
        r.restriction_status,
        r.restriction_reason,
        r.restricted_since,
        r.suspended_until,
        r.message,
        r.status,
        r.admin_notes,
        r.reviewed_by,
        rev.username AS reviewer_username,
        r.reviewed_at,
        r.created_at,
        r.updated_at
    FROM public.account_review_requests r
    JOIN public.profiles p ON p.id = r.user_id
    LEFT JOIN public.profile_security_status s ON s.user_id = r.user_id
    LEFT JOIN public.profiles rev ON rev.id = r.reviewed_by
    WHERE p_status IS NULL OR p_status = 'all' OR r.status = p_status
    ORDER BY
        CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END ASC,
        r.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_account_review_requests(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_account_review_requests(TEXT, INTEGER, INTEGER) TO authenticated;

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

    IF v_should_restore THEN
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

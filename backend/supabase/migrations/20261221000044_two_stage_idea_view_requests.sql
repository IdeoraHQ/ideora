-- ==============================================================================
-- IDEORA: Two-Stage Idea Access (Stage 1 View Approval vs Stage 2 Collaboration)
-- Migration: 20261221000044_two_stage_idea_view_requests.sql
--
-- Summary:
--   1. Adds `require_view_approval BOOLEAN NOT NULL DEFAULT true` to `public.ideas`
--      so ALL existing and newly created ideas stay on Teaser Lock even for
--      signed-in users unless the owner explicitly opts out with a warning.
--   2. Adds `public.idea_view_requests` (RLS-protected, UNIQUE per idea + requester)
--      so builders can request READ-ONLY access to evaluate an idea before
--      applying to collaborate.
--   3. Adds hardened SECURITY DEFINER RPCs:
--        - `public.request_idea_view_access(p_idea_id, p_message)`
--        - `public.respond_idea_view_request(p_request_id, p_decision)`
--        - `public.get_idea_full_details(p_idea_id)`
--      Approving view access NEVER creates a collaboration request, fills a role
--      seat, or adds anyone to a project workspace.
-- ==============================================================================

-- 1. Column default on public.ideas (protects all existing & new ideas immediately)
ALTER TABLE public.ideas
    ADD COLUMN IF NOT EXISTS require_view_approval BOOLEAN NOT NULL DEFAULT true;

-- 2. Enum for view request statuses & notification types
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typname = 'idea_view_request_status'
    ) THEN
        CREATE TYPE public.idea_view_request_status AS ENUM (
            'pending',
            'approved',
            'declined',
            'revoked'
        );
    END IF;
END;
$$;

ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'idea_view_request';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'idea_view_approved';

-- 3. Table: public.idea_view_requests
CREATE TABLE IF NOT EXISTS public.idea_view_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idea_id UUID NOT NULL REFERENCES public.ideas(id) ON DELETE CASCADE,
    requester_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    message TEXT NULL CHECK (message IS NULL OR pg_catalog.char_length(message) <= 1000),
    status public.idea_view_request_status NOT NULL DEFAULT 'pending',
    reviewed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT uq_idea_view_request_pair UNIQUE (idea_id, requester_id)
);

CREATE INDEX IF NOT EXISTS idx_idea_view_requests_idea_status
    ON public.idea_view_requests (idea_id, status);
CREATE INDEX IF NOT EXISTS idx_idea_view_requests_requester_status
    ON public.idea_view_requests (requester_id, status);

ALTER TABLE public.idea_view_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.idea_view_requests FROM PUBLIC, anon;
GRANT SELECT ON public.idea_view_requests TO authenticated;

DROP POLICY IF EXISTS "View requests readable by requester, idea owner, or admin"
    ON public.idea_view_requests;
CREATE POLICY "View requests readable by requester, idea owner, or admin"
    ON public.idea_view_requests FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND (
                requester_id = auth.uid()
                OR EXISTS (
                    SELECT 1 FROM public.ideas i
                    WHERE i.id = idea_view_requests.idea_id
                      AND i.creator_id = auth.uid()
                )
            )
        )
    );

-- 4. RPC: Request read-only access to view full idea details
CREATE OR REPLACE FUNCTION public.request_idea_view_access(
    p_idea_id UUID,
    p_message TEXT DEFAULT NULL
)
RETURNS public.idea_view_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_idea public.ideas%ROWTYPE;
    v_existing public.idea_view_requests%ROWTYPE;
    v_result public.idea_view_requests%ROWTYPE;
    v_clean_msg TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_message, '')), '');
    v_requester_name TEXT;
BEGIN
    IF v_uid IS NULL OR NOT public.is_active_user() THEN
        RAISE EXCEPTION 'Authentication and active account required.' USING ERRCODE = '42501';
    END IF;

    IF v_clean_msg IS NOT NULL AND pg_catalog.char_length(v_clean_msg) > 1000 THEN
        RAISE EXCEPTION 'Message must be 1,000 characters or fewer.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_idea
    FROM public.ideas
    WHERE id = p_idea_id
      AND deleted_at IS NULL
      AND status != 'draft'::public.idea_status
      AND moderation_status = 'approved'::public.idea_moderation_status;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Idea not found or unavailable.' USING ERRCODE = 'P0002';
    END IF;

    IF v_idea.creator_id = v_uid THEN
        RAISE EXCEPTION 'You already own this idea.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_existing
    FROM public.idea_view_requests
    WHERE idea_id = p_idea_id AND requester_id = v_uid;

    IF FOUND THEN
        IF v_existing.status IN ('approved'::public.idea_view_request_status, 'pending'::public.idea_view_request_status) THEN
            RETURN v_existing;
        END IF;

        UPDATE public.idea_view_requests
        SET status = 'pending'::public.idea_view_request_status,
            message = COALESCE(v_clean_msg, message),
            reviewed_by = NULL,
            reviewed_at = NULL,
            updated_at = pg_catalog.now()
        WHERE id = v_existing.id
        RETURNING * INTO v_result;
    ELSE
        INSERT INTO public.idea_view_requests (idea_id, requester_id, message, status)
        VALUES (p_idea_id, v_uid, v_clean_msg, 'pending'::public.idea_view_request_status)
        RETURNING * INTO v_result;
    END IF;

    SELECT COALESCE(NULLIF(pg_catalog.btrim(full_name), ''), username, 'A builder')
    INTO v_requester_name
    FROM public.profiles
    WHERE id = v_uid;

    INSERT INTO public.notifications (recipient_id, actor_id, idea_id, type, title, content)
    VALUES (
        v_idea.creator_id,
        v_uid,
        v_idea.id,
        'idea_view_request'::public.notification_type,
        'New request to view your idea',
        pg_catalog.concat(
            COALESCE(v_requester_name, 'A builder'),
            ' requested read-only access to view "',
            v_idea.title,
            '". Approving view access does not add them to your team.'
        )
    );

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.request_idea_view_access(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_idea_view_access(UUID, TEXT) TO authenticated;

-- 5. RPC: Owner/Admin approves, declines, or revokes read-only view access
CREATE OR REPLACE FUNCTION public.respond_idea_view_request(
    p_request_id UUID,
    p_decision TEXT
)
RETURNS public.idea_view_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_req public.idea_view_requests%ROWTYPE;
    v_idea public.ideas%ROWTYPE;
    v_result public.idea_view_requests%ROWTYPE;
    v_status public.idea_view_request_status;
BEGIN
    IF v_uid IS NULL OR NOT public.is_active_user() THEN
        RAISE EXCEPTION 'Authentication and active account required.' USING ERRCODE = '42501';
    END IF;

    IF p_decision NOT IN ('approved', 'declined', 'revoked') THEN
        RAISE EXCEPTION 'Invalid decision. Expected approved, declined, or revoked.' USING ERRCODE = '22023';
    END IF;
    v_status := p_decision::public.idea_view_request_status;

    SELECT * INTO v_req
    FROM public.idea_view_requests
    WHERE id = p_request_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'View request not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO v_idea
    FROM public.ideas
    WHERE id = v_req.idea_id;

    IF v_idea.creator_id != v_uid AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Only the idea creator or an admin can review view requests.' USING ERRCODE = '42501';
    END IF;

    UPDATE public.idea_view_requests
    SET status = v_status,
        reviewed_by = v_uid,
        reviewed_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_request_id
    RETURNING * INTO v_result;

    IF v_status = 'approved'::public.idea_view_request_status THEN
        INSERT INTO public.notifications (recipient_id, actor_id, idea_id, type, title, content)
        VALUES (
            v_req.requester_id,
            v_uid,
            v_idea.id,
            'idea_view_approved'::public.notification_type,
            'View access approved',
            pg_catalog.concat(
                'The creator approved your request to read the full details of "',
                v_idea.title,
                '". Open the idea to read it and apply if it is a good fit.'
            )
        );
    END IF;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_idea_view_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_idea_view_request(UUID, TEXT) TO authenticated;

-- 6. RPC: Gate full idea description & protected blueprint strictly by Stage 1 or Stage 2
CREATE OR REPLACE FUNCTION public.get_idea_full_details(
    p_idea_id UUID
)
RETURNS TABLE (
    unlocked BOOLEAN,
    reason TEXT,
    description TEXT,
    protected_blueprint TEXT,
    view_request_status TEXT,
    require_view_approval BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_idea public.ideas%ROWTYPE;
    v_req_status TEXT := NULL;
    v_is_collaborator BOOLEAN := FALSE;
    v_blueprint TEXT := NULL;
BEGIN
    SELECT * INTO v_idea
    FROM public.ideas
    WHERE id = p_idea_id
      AND deleted_at IS NULL;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'not_found'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, true;
        RETURN;
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT r.status::TEXT INTO v_req_status
        FROM public.idea_view_requests r
        WHERE r.idea_id = p_idea_id AND r.requester_id = v_uid;

        SELECT EXISTS (
            SELECT 1 FROM public.collaboration_requests cr
            WHERE cr.idea_id = p_idea_id
              AND cr.requester_id = v_uid
              AND cr.status = 'accepted'::public.request_status
        ) INTO v_is_collaborator;
    END IF;

    -- Check creator
    IF v_uid IS NOT NULL AND v_idea.creator_id = v_uid THEN
        SELECT d.blueprint INTO v_blueprint FROM public.idea_protected_details d WHERE d.idea_id = p_idea_id;
        RETURN QUERY SELECT true, 'creator'::TEXT, v_idea.description, v_blueprint, v_req_status, v_idea.require_view_approval;
        RETURN;
    END IF;

    -- Check admin
    IF v_uid IS NOT NULL AND public.is_admin() THEN
        SELECT d.blueprint INTO v_blueprint FROM public.idea_protected_details d WHERE d.idea_id = p_idea_id;
        RETURN QUERY SELECT true, 'admin'::TEXT, v_idea.description, v_blueprint, v_req_status, v_idea.require_view_approval;
        RETURN;
    END IF;

    -- Require active authenticated user for all non-owner reads
    IF v_uid IS NULL OR NOT public.is_active_user() THEN
        RETURN QUERY SELECT false, 'auth_required'::TEXT, NULL::TEXT, NULL::TEXT, v_req_status, v_idea.require_view_approval;
        RETURN;
    END IF;

    -- Stage 2: Accepted collaborator always gets full access (including blueprint)
    IF v_is_collaborator THEN
        SELECT d.blueprint INTO v_blueprint FROM public.idea_protected_details d WHERE d.idea_id = p_idea_id;
        RETURN QUERY SELECT true, 'collaborator'::TEXT, v_idea.description, v_blueprint, v_req_status, v_idea.require_view_approval;
        RETURN;
    END IF;

    -- Stage 1: Approved read-only view request unlocks description & blueprint
    IF v_req_status = 'approved' THEN
        SELECT d.blueprint INTO v_blueprint FROM public.idea_protected_details d WHERE d.idea_id = p_idea_id;
        RETURN QUERY SELECT true, 'view_approved'::TEXT, v_idea.description, v_blueprint, v_req_status, v_idea.require_view_approval;
        RETURN;
    END IF;

    -- Founder explicitly opted out of Teaser Lock (with warning acknowledgment)
    IF v_idea.require_view_approval = false THEN
        RETURN QUERY SELECT true, 'public_opt_out'::TEXT, v_idea.description, NULL::TEXT, v_req_status, false;
        RETURN;
    END IF;

    -- Otherwise: locked on Teaser Mode (even when signed in!)
    RETURN QUERY SELECT false, 'locked'::TEXT, NULL::TEXT, NULL::TEXT, v_req_status, v_idea.require_view_approval;
END;
$$;

REVOKE ALL ON FUNCTION public.get_idea_full_details(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_idea_full_details(UUID) TO authenticated;

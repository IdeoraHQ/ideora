-- ==============================================================================
-- IDEORA: Fix notifications.recipient_id column name in view-request RPCs
-- Migration: 20261221000046_fix_view_request_notification_recipient_id.sql
--
-- Replaces `user_id` with `recipient_id` in `request_idea_view_access` and
-- `respond_idea_view_request`. Safe and idempotent to run on live Supabase.
-- ==============================================================================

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

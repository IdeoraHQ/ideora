-- ==============================================================================
-- IDEORA: Protected Teaser Mode, Featured Case Study Spotlight & Starter Flag
-- Migration: 20261209000034_protected_ideas_case_study_and_starters.sql
--
-- Features & Security Guarantees:
--   1. Adds `is_protected` (creator-configurable Protected Teaser Mode) and
--      `is_community_starter` (admin-controlled Official Open Community / Starter
--      Initiative badge) to `public.ideas`.
--   2. Protects `is_community_starter` at both column-grant and trigger layers so
--      non-admins cannot forge the official starter badge.
--   3. Creates `public.idea_protected_details` storing confidential blueprints
--      outside `public.ideas`. Protected blueprints are readable via RLS ONLY by:
--        - the idea creator (`is_active_user()`)
--        - collaborators with an accepted `collaboration_requests` row (`is_active_user()`)
--        - active project members on `projects`/`project_members` (`is_active_user()`)
--        - active MFA-verified administrators (`public.is_admin()`)
--   4. Adds `public.admin_set_idea_starter_flag(...)` with audit logging.
--   5. Seeds `'featured_case_study'` in `public.platform_settings`, hardens
--      `public.admin_update_platform_setting` with `public.is_admin()`, and
--      exposes `public.get_public_featured_case_study()` safely to `anon` and
--      `authenticated` ONLY when enabled and populated with a real title + outcome.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ADD IDEA PROTECTION & OFFICIAL STARTER COLUMNS
-- ------------------------------------------------------------------------------
ALTER TABLE public.ideas
    ADD COLUMN IF NOT EXISTS is_protected BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS is_community_starter BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_ideas_is_community_starter
    ON public.ideas (is_community_starter)
    WHERE is_community_starter = TRUE AND deleted_at IS NULL;

-- Preserve strict column-level INSERT/UPDATE grants established in migration 008:
-- authenticated users can set `is_protected`, never `is_community_starter`.
GRANT INSERT (is_protected) ON public.ideas TO authenticated;
GRANT UPDATE (is_protected) ON public.ideas TO authenticated;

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
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_idea_moderation_fields() FROM PUBLIC;

-- ------------------------------------------------------------------------------
-- 2. PROTECTED BLUEPRINT STORAGE (`public.idea_protected_details`)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.idea_protected_details (
    idea_id UUID PRIMARY KEY REFERENCES public.ideas(id) ON DELETE CASCADE,
    blueprint TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT chk_idea_protected_blueprint_len CHECK (
        pg_catalog.char_length(pg_catalog.btrim(blueprint)) BETWEEN 20 AND 20000
    )
);

DROP TRIGGER IF EXISTS set_idea_protected_details_updated_at ON public.idea_protected_details;
CREATE TRIGGER set_idea_protected_details_updated_at
    BEFORE UPDATE ON public.idea_protected_details
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.idea_protected_details ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.idea_protected_details FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.idea_protected_details TO authenticated;

DROP POLICY IF EXISTS "Approved collaborators, creators, and admins can read protected blueprint" ON public.idea_protected_details;
CREATE POLICY "Approved collaborators, creators, and admins can read protected blueprint"
    ON public.idea_protected_details FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND (
                EXISTS (
                    SELECT 1 FROM public.ideas i
                    WHERE i.id = idea_protected_details.idea_id
                      AND i.creator_id = auth.uid()
                )
                OR EXISTS (
                    SELECT 1 FROM public.collaboration_requests cr
                    WHERE cr.idea_id = idea_protected_details.idea_id
                      AND cr.status = 'accepted'::public.request_status
                      AND (cr.requester_id = auth.uid() OR cr.recipient_id = auth.uid())
                )
                OR EXISTS (
                    SELECT 1
                    FROM public.projects pr
                    JOIN public.project_members pm ON pm.project_id = pr.id
                    WHERE pr.idea_id = idea_protected_details.idea_id
                      AND pm.user_id = auth.uid()
                )
            )
        )
    );

DROP POLICY IF EXISTS "Creators can insert own idea protected blueprint" ON public.idea_protected_details;
CREATE POLICY "Creators can insert own idea protected blueprint"
    ON public.idea_protected_details FOR INSERT
    TO authenticated
    WITH CHECK (
        public.is_active_user()
        AND EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_protected_details.idea_id
              AND i.creator_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Creators can update own idea protected blueprint" ON public.idea_protected_details;
CREATE POLICY "Creators can update own idea protected blueprint"
    ON public.idea_protected_details FOR UPDATE
    TO authenticated
    USING (
        public.is_active_user()
        AND EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_protected_details.idea_id
              AND i.creator_id = auth.uid()
        )
    )
    WITH CHECK (
        public.is_active_user()
        AND EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_protected_details.idea_id
              AND i.creator_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Creators can delete own idea protected blueprint" ON public.idea_protected_details;
CREATE POLICY "Creators can delete own idea protected blueprint"
    ON public.idea_protected_details FOR DELETE
    TO authenticated
    USING (
        public.is_active_user()
        AND EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_protected_details.idea_id
              AND i.creator_id = auth.uid()
        )
    );

-- ------------------------------------------------------------------------------
-- 3. ADMIN RPC FOR OFFICIAL OPEN COMMUNITY / STARTER INITIATIVE BADGE
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_idea_starter_flag(
    p_idea_id UUID,
    p_is_community_starter BOOLEAN,
    p_reason TEXT DEFAULT NULL
)
RETURNS public.ideas
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_existing public.ideas;
    v_updated public.ideas;
    v_next_flag BOOLEAN;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_existing
    FROM public.ideas i
    WHERE i.id = p_idea_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Idea not found.' USING ERRCODE = 'P0002';
    END IF;

    v_next_flag := COALESCE(p_is_community_starter, FALSE);

    UPDATE public.ideas
    SET is_community_starter = v_next_flag,
        updated_at = pg_catalog.now()
    WHERE id = p_idea_id
    RETURNING * INTO v_updated;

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
        'idea_starter_flag_updated',
        'idea',
        p_idea_id,
        pg_catalog.jsonb_build_object('is_community_starter', v_existing.is_community_starter),
        pg_catalog.jsonb_build_object('is_community_starter', v_updated.is_community_starter),
        NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '')
    );

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_idea_starter_flag(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_idea_starter_flag(UUID, BOOLEAN, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. FEATURED CASE STUDY / SPOTLIGHT SETTING & PUBLIC READ RPC
-- ------------------------------------------------------------------------------
INSERT INTO public.platform_settings (key, value, description)
VALUES (
    'featured_case_study',
    '{
        "enabled": false,
        "badge": "Featured Build Spotlight",
        "title": "",
        "subtitle": "",
        "problem": "",
        "outcome": "",
        "founder_name": "",
        "founder_username": "",
        "roles_filled": [],
        "cta_label": "View Initiative",
        "cta_url": ""
    }'::jsonb,
    'Curated homepage case study / build spotlight. Hidden automatically until enabled with a title and outcome.'
)
ON CONFLICT (key) DO NOTHING;

-- Harden admin_update_platform_setting to strictly enforce active MFA-verified admin access
CREATE OR REPLACE FUNCTION public.admin_update_platform_setting(
    p_key TEXT,
    p_value JSONB,
    p_reason TEXT DEFAULT NULL
)
RETURNS public.platform_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_existing public.platform_settings;
    v_updated public.platform_settings;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_existing
    FROM public.platform_settings ps
    WHERE ps.key = p_key
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Platform setting "%" not found.', p_key USING ERRCODE = 'P0002';
    END IF;

    UPDATE public.platform_settings
    SET
        value = p_value,
        updated_by = v_admin_id,
        updated_at = pg_catalog.now()
    WHERE key = p_key
    RETURNING * INTO v_updated;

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
        'platform_setting_updated',
        'platform_setting',
        NULL,
        pg_catalog.jsonb_build_object('key', p_key, 'value', v_existing.value),
        pg_catalog.jsonb_build_object('key', p_key, 'value', p_value),
        NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '')
    );

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_platform_setting(TEXT, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_setting(TEXT, JSONB, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_public_featured_case_study()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT CASE
        WHEN COALESCE((ps.value->>'enabled')::BOOLEAN, FALSE) = TRUE
         AND pg_catalog.char_length(pg_catalog.btrim(COALESCE(ps.value->>'title', ''))) > 0
         AND pg_catalog.char_length(pg_catalog.btrim(COALESCE(ps.value->>'outcome', ''))) > 0
        THEN ps.value
        ELSE NULL
    END
    FROM public.platform_settings ps
    WHERE ps.key = 'featured_case_study'
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_public_featured_case_study() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_featured_case_study() TO anon, authenticated;

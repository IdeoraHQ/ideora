-- ==============================================================================
-- IDEORA: Enforce Core Admin Platform Settings
-- Migration: 20261221000045_enforce_platform_settings.sql
--
-- Summary:
--   1. Exposes `public.get_public_platform_flags()` (`SECURITY DEFINER`) to
--      `anon` and `authenticated`, returning ONLY non-sensitive global toggles:
--        - `allow_new_registrations`
--        - `feedback_prompt_enabled`
--        - `maintenance_mode_enabled`
--        - `maintenance_message`
--   2. Adds `public.is_maintenance_mode_enabled()` helper and enforces
--      `maintenance_mode` server-side by blocking non-admin INSERT/UPDATE writes
--      on `ideas`, `idea_comments`, `collaboration_requests`, and
--      `idea_view_requests` while allowing admins and `service_role`.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_public_platform_flags()
RETURNS TABLE (
    allow_new_registrations BOOLEAN,
    feedback_prompt_enabled BOOLEAN,
    maintenance_mode_enabled BOOLEAN,
    maintenance_message TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        COALESCE(
            (
                SELECT (ps.value->>'enabled')::BOOLEAN
                FROM public.platform_settings ps
                WHERE ps.key = 'allow_new_registrations'
            ),
            TRUE
        ) AS allow_new_registrations,
        COALESCE(
            (
                SELECT (ps.value->>'enabled')::BOOLEAN
                FROM public.platform_settings ps
                WHERE ps.key = 'feedback_prompt_enabled'
            ),
            TRUE
        ) AS feedback_prompt_enabled,
        COALESCE(
            (
                SELECT (ps.value->>'enabled')::BOOLEAN
                FROM public.platform_settings ps
                WHERE ps.key = 'maintenance_mode'
            ),
            FALSE
        ) AS maintenance_mode_enabled,
        COALESCE(
            (
                SELECT NULLIF(pg_catalog.btrim(ps.value->>'message'), '')
                FROM public.platform_settings ps
                WHERE ps.key = 'maintenance_mode'
            ),
            'Scheduled maintenance is in progress.'
        ) AS maintenance_message;
$$;

REVOKE ALL ON FUNCTION public.get_public_platform_flags() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_platform_flags() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_maintenance_mode_enabled()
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
            WHERE ps.key = 'maintenance_mode'
        ),
        FALSE
    );
$$;

REVOKE ALL ON FUNCTION public.is_maintenance_mode_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_maintenance_mode_enabled() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_maintenance_mode_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.role() = 'service_role' OR public.is_admin() THEN
        RETURN NEW;
    END IF;

    IF public.is_maintenance_mode_enabled() THEN
        RAISE EXCEPTION 'Platform is currently in maintenance mode. Please try again shortly.'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_maintenance_mode_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_maintenance_guard_ideas ON public.ideas;
CREATE TRIGGER trg_maintenance_guard_ideas
    BEFORE INSERT OR UPDATE ON public.ideas
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_maintenance_mode_writes();

DROP TRIGGER IF EXISTS trg_maintenance_guard_comments ON public.idea_comments;
CREATE TRIGGER trg_maintenance_guard_comments
    BEFORE INSERT OR UPDATE ON public.idea_comments
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_maintenance_mode_writes();

DROP TRIGGER IF EXISTS trg_maintenance_guard_collab_requests ON public.collaboration_requests;
CREATE TRIGGER trg_maintenance_guard_collab_requests
    BEFORE INSERT OR UPDATE ON public.collaboration_requests
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_maintenance_mode_writes();

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_tables
        WHERE schemaname = 'public' AND tablename = 'idea_view_requests'
    ) THEN
        DROP TRIGGER IF EXISTS trg_maintenance_guard_view_requests ON public.idea_view_requests;
        CREATE TRIGGER trg_maintenance_guard_view_requests
            BEFORE INSERT OR UPDATE ON public.idea_view_requests
            FOR EACH ROW
            EXECUTE FUNCTION public.enforce_maintenance_mode_writes();
    END IF;
END;
$$;

-- ==============================================================================
-- IDEORA: Public Platform Updates / Changelog Feed
-- Migration: 20261225000048_public_platform_updates_feed.sql
--
-- Exposes sent admin broadcast announcements safely via SECURITY DEFINER RPC
-- so users clicking "Read Update" on platform_announcement notifications land
-- on /updates and see all official updates published by the Ideora team.
-- Never exposes private direct messages, drafts, recipient lists, or metrics.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.get_platform_updates(
    p_limit INTEGER DEFAULT 50
)
RETURNS TABLE (
    id UUID,
    subject TEXT,
    body TEXT,
    cta_label TEXT,
    cta_path TEXT,
    audience_segment TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        ac.id,
        ac.subject,
        ac.body,
        ac.cta_label,
        ac.cta_path,
        ac.audience_segment,
        ac.sent_at,
        ac.created_at
    FROM public.admin_communications ac
    WHERE ac.mode = 'broadcast'
      AND ac.status = 'sent'
      AND pg_catalog.length(pg_catalog.btrim(ac.subject)) > 0
      AND pg_catalog.length(pg_catalog.btrim(ac.body)) > 0
    ORDER BY COALESCE(ac.sent_at, ac.created_at) DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.get_platform_updates(INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_updates(INTEGER) TO anon, authenticated;

-- ==============================================================================
-- IDEORA: Safe Public Idea Teasers & Protected Teaser Mode Default
-- Migration: 20261221000043_public_idea_teasers_and_default_protection.sql
--
-- Summary:
--   1. Defaults `public.ideas.is_protected` to TRUE for all newly created ideas
--      so founders start in Protected Teaser Mode unless they explicitly opt out.
--   2. Keeps `REVOKE SELECT` on `public.profiles`, `public.ideas`,
--      `public.idea_roles_needed`, `public.idea_comments`, and
--      `public.idea_upvotes` for `anon` intact (zero raw table leaks).
--   3. Exposes `public.get_public_idea_teasers(p_limit, p_sort)` (`SECURITY DEFINER`)
--      to `anon` and `authenticated`, returning ONLY safe public teaser fields
--      (title, summary, category, stage, tags, open role counts, and public
--      author display name/handle/avatar). NEVER returns `description`,
--      `idea_protected_details.protected_blueprint`, emails, or comments.
-- ==============================================================================

-- 1. Make Protected Teaser Mode the database default for new ideas
ALTER TABLE public.ideas
    ALTER COLUMN is_protected SET DEFAULT true;

-- 2. Narrow read-only RPC returning safe teaser cards only (Option A)
--    Full `description` and `protected_blueprint` remain locked behind auth
--    and collaborator approval.
CREATE OR REPLACE FUNCTION public.get_public_idea_teasers(
    p_limit INTEGER DEFAULT 24,
    p_sort TEXT DEFAULT 'latest'
)
RETURNS TABLE (
    id UUID,
    slug TEXT,
    title TEXT,
    summary TEXT,
    category TEXT,
    collaboration_type public.collaboration_type,
    status public.idea_status,
    tags TEXT[],
    upvotes_count INTEGER,
    is_protected BOOLEAN,
    is_community_starter BOOLEAN,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    author_id UUID,
    author_username TEXT,
    author_full_name TEXT,
    author_avatar_url TEXT,
    roles_needed JSONB
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        i.id,
        i.slug,
        i.title,
        i.summary,
        i.category,
        i.collaboration_type,
        i.status,
        i.tags,
        i.upvotes_count,
        i.is_protected,
        i.is_community_starter,
        i.created_at,
        i.updated_at,
        p.id AS author_id,
        p.username AS author_username,
        p.full_name AS author_full_name,
        p.avatar_url AS author_avatar_url,
        COALESCE(
            (
                SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                        'id', r.id,
                        'idea_id', r.idea_id,
                        'role_title', r.role_title,
                        'category', r.category,
                        'spots_available', r.spots_available,
                        'spots_filled', r.spots_filled
                    )
                    ORDER BY r.created_at ASC
                )
                FROM public.idea_roles_needed r
                WHERE r.idea_id = i.id
            ),
            '[]'::JSONB
        ) AS roles_needed
    FROM public.ideas i
    LEFT JOIN public.profiles p ON p.id = i.creator_id
    WHERE i.status != 'draft'::public.idea_status
      AND i.moderation_status = 'approved'::public.idea_moderation_status
      AND i.deleted_at IS NULL
    ORDER BY
        CASE WHEN p_sort = 'trending' THEN i.upvotes_count ELSE NULL END DESC NULLS LAST,
        i.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 24), 1), 60);
$$;

REVOKE ALL ON FUNCTION public.get_public_idea_teasers(INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_idea_teasers(INTEGER, TEXT) TO anon, authenticated;

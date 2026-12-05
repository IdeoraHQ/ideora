-- ==============================================================================
-- IDEORA: Public Aggregate Counts + Auth-Gated Ideas & People Discovery
-- Migration: 20261205000033_public_stats_and_auth_gated_discovery.sql
--
-- Summary:
--   1. Prevents unauthenticated (`anon`) visitors from reading individual
--      profiles, ideas, open roles, comments, upvotes, or executing
--      `search_discoverable_people`.
--   2. Resolves `42501: permission denied for function is_admin` when `anon`
--      hit policies without `TO authenticated`.
--   3. Exposes `public.get_public_platform_stats()` (`SECURITY DEFINER`) to
--      `anon` and `authenticated` returning ONLY aggregate counts
--      (`total_ideas`, `total_builders`, `open_roles`) with zero PII or content.
--   4. Enforces `public.is_active_user()` on authenticated reads of discovery
--      tables so restricted (`banned` / `suspended`) accounts stay blocked.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. PUBLIC AGGREGATE-ONLY PLATFORM COUNTS RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_platform_stats()
RETURNS TABLE (
    total_ideas BIGINT,
    total_builders BIGINT,
    open_roles BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        (
            SELECT COUNT(*)::BIGINT
            FROM public.ideas i
            WHERE i.status != 'draft'::public.idea_status
              AND i.moderation_status = 'approved'::public.idea_moderation_status
              AND i.deleted_at IS NULL
        ) AS total_ideas,
        (
            SELECT COUNT(*)::BIGINT
            FROM public.profiles p
            JOIN public.profile_security_status s ON s.user_id = p.id
            WHERE s.account_status = 'active'::public.account_status
               OR (
                   s.account_status = 'suspended'::public.account_status
                   AND s.suspended_until IS NOT NULL
                   AND s.suspended_until <= pg_catalog.now()
               )
        ) AS total_builders,
        (
            SELECT COUNT(*)::BIGINT
            FROM public.idea_roles_needed r
            JOIN public.ideas i ON i.id = r.idea_id
            WHERE i.status != 'draft'::public.idea_status
              AND i.moderation_status = 'approved'::public.idea_moderation_status
              AND i.deleted_at IS NULL
              AND r.spots_filled < r.spots_available
        ) AS open_roles;
$$;

REVOKE ALL ON FUNCTION public.get_public_platform_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_platform_stats() TO anon, authenticated;

-- ------------------------------------------------------------------------------
-- 2. REQUIRE AUTHENTICATED ACTIVE SESSION FOR PROFILES, IDEAS & CHILD TABLES
-- ------------------------------------------------------------------------------
REVOKE SELECT ON public.profiles FROM anon;
REVOKE SELECT ON public.ideas FROM anon;
REVOKE SELECT ON public.idea_roles_needed FROM anon;
REVOKE SELECT ON public.idea_comments FROM anon;
REVOKE SELECT ON public.idea_upvotes FROM anon;

DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;
DROP POLICY IF EXISTS "Profiles are viewable by active authenticated users" ON public.profiles;
CREATE POLICY "Profiles are viewable by active authenticated users"
    ON public.profiles FOR SELECT
    TO authenticated
    USING (
        public.is_active_user()
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "Published ideas are viewable by everyone" ON public.ideas;
DROP POLICY IF EXISTS "Ideas are viewable by active authenticated users" ON public.ideas;
CREATE POLICY "Ideas are viewable by active authenticated users"
    ON public.ideas FOR SELECT
    TO authenticated
    USING (
        (
            public.is_active_user()
            AND (
                (
                    status != 'draft'::public.idea_status
                    AND moderation_status = 'approved'::public.idea_moderation_status
                    AND deleted_at IS NULL
                )
                OR auth.uid() = creator_id
            )
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "Roles needed are viewable by everyone" ON public.idea_roles_needed;
DROP POLICY IF EXISTS "Roles needed are viewable by active authenticated users" ON public.idea_roles_needed;
CREATE POLICY "Roles needed are viewable by active authenticated users"
    ON public.idea_roles_needed FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND EXISTS (
                SELECT 1 FROM public.ideas i
                WHERE i.id = idea_roles_needed.idea_id
                  AND (
                      (
                          i.status != 'draft'::public.idea_status
                          AND i.moderation_status = 'approved'::public.idea_moderation_status
                          AND i.deleted_at IS NULL
                      )
                      OR i.creator_id = auth.uid()
                  )
            )
        )
    );

DROP POLICY IF EXISTS "Comments are viewable by everyone" ON public.idea_comments;
DROP POLICY IF EXISTS "Comments are viewable by active authenticated users" ON public.idea_comments;
CREATE POLICY "Comments are viewable by active authenticated users"
    ON public.idea_comments FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND EXISTS (
                SELECT 1 FROM public.ideas i
                WHERE i.id = idea_comments.idea_id
                  AND (
                      (
                          i.status != 'draft'::public.idea_status
                          AND i.moderation_status = 'approved'::public.idea_moderation_status
                          AND i.deleted_at IS NULL
                      )
                      OR i.creator_id = auth.uid()
                  )
            )
        )
    );

DROP POLICY IF EXISTS "Upvotes viewable by everyone" ON public.idea_upvotes;
DROP POLICY IF EXISTS "Upvotes viewable by active authenticated users" ON public.idea_upvotes;
CREATE POLICY "Upvotes viewable by active authenticated users"
    ON public.idea_upvotes FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND EXISTS (
                SELECT 1 FROM public.ideas i
                WHERE i.id = idea_upvotes.idea_id
                  AND (
                      (
                          i.status != 'draft'::public.idea_status
                          AND i.moderation_status = 'approved'::public.idea_moderation_status
                          AND i.deleted_at IS NULL
                      )
                      OR i.creator_id = auth.uid()
                  )
            )
        )
    );

-- ------------------------------------------------------------------------------
-- 3. LOCK `search_discoverable_people` TO ACTIVE AUTHENTICATED USERS ONLY
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_discoverable_people(
    p_search TEXT DEFAULT NULL,
    p_skill TEXT DEFAULT NULL,
    p_interest TEXT DEFAULT NULL,
    p_role TEXT DEFAULT NULL,
    p_limit INTEGER DEFAULT 30,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    username TEXT,
    full_name TEXT,
    avatar_url TEXT,
    bio TEXT,
    role public.user_role,
    skills TEXT[],
    interests TEXT[],
    preferred_roles TEXT[],
    looking_to_contribute TEXT,
    collaboration_goals TEXT,
    github_url TEXT,
    linkedin_url TEXT,
    website_url TEXT,
    is_discoverable BOOLEAN,
    created_at TIMESTAMPTZ,
    published_ideas_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        p.id,
        p.username,
        p.full_name,
        p.avatar_url,
        p.bio,
        p.role,
        p.skills,
        p.interests,
        p.preferred_roles,
        p.looking_to_contribute,
        p.collaboration_goals,
        p.github_url,
        p.linkedin_url,
        p.website_url,
        p.is_discoverable,
        p.created_at,
        (
            SELECT COUNT(*)
            FROM public.ideas i
            WHERE i.creator_id = p.id
              AND i.status != 'draft'::public.idea_status
              AND i.moderation_status = 'approved'::public.idea_moderation_status
              AND i.deleted_at IS NULL
        ) AS published_ideas_count
    FROM public.profiles p
    JOIN public.profile_security_status s ON s.user_id = p.id
    WHERE auth.uid() IS NOT NULL
      AND public.is_active_user()
      AND p.is_discoverable = TRUE
      AND (
          s.account_status = 'active'::public.account_status
          OR (
              s.account_status = 'suspended'::public.account_status
              AND s.suspended_until IS NOT NULL
              AND s.suspended_until <= pg_catalog.now()
          )
      )
      AND (
          p_search IS NULL
          OR pg_catalog.btrim(p_search) = ''
          OR p.username ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          OR p.full_name ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          OR COALESCE(p.bio, '') ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          OR COALESCE(p.looking_to_contribute, '') ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          OR COALESCE(p.collaboration_goals, '') ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          OR EXISTS (
              SELECT 1 FROM unnest(p.skills) AS sk
              WHERE sk ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          )
          OR EXISTS (
              SELECT 1 FROM unnest(p.interests) AS intr
              WHERE intr ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          )
          OR EXISTS (
              SELECT 1 FROM unnest(p.preferred_roles) AS pr
              WHERE pr ILIKE '%' || pg_catalog.btrim(p_search) || '%'
          )
      )
      AND (
          p_skill IS NULL
          OR pg_catalog.btrim(p_skill) = ''
          OR EXISTS (
              SELECT 1 FROM unnest(p.skills) AS sk
              WHERE pg_catalog.regexp_replace(lower(sk), '[-_\s/]+', '', 'g')
                    LIKE '%' || pg_catalog.regexp_replace(lower(pg_catalog.btrim(p_skill)), '[-_\s/]+', '', 'g') || '%'
          )
      )
      AND (
          p_interest IS NULL
          OR pg_catalog.btrim(p_interest) = ''
          OR EXISTS (
              SELECT 1 FROM unnest(p.interests) AS intr
              WHERE intr ILIKE '%' || pg_catalog.btrim(p_interest) || '%'
          )
      )
      AND (
          p_role IS NULL
          OR pg_catalog.btrim(p_role) = ''
          OR p.role::TEXT ILIKE pg_catalog.btrim(p_role)
          OR EXISTS (
              SELECT 1 FROM unnest(p.preferred_roles) AS pr
              WHERE pg_catalog.regexp_replace(lower(pr), '[-_\s/]+', '', 'g')
                    LIKE '%' || pg_catalog.regexp_replace(lower(pg_catalog.btrim(p_role)), '[-_\s/]+', '', 'g') || '%'
          )
          OR EXISTS (
              SELECT 1 FROM unnest(p.skills) AS sk
              WHERE pg_catalog.regexp_replace(lower(sk), '[-_\s/]+', '', 'g')
                    LIKE '%' || pg_catalog.regexp_replace(lower(pg_catalog.btrim(p_role)), '[-_\s/]+', '', 'g') || '%'
                 OR (
                     lower(pg_catalog.btrim(p_role)) = 'ui/ux'
                     AND lower(sk) = 'design'
                 )
          )
          OR pg_catalog.regexp_replace(lower(COALESCE(p.bio, '')), '[-_\s/]+', '', 'g')
             LIKE '%' || pg_catalog.regexp_replace(lower(pg_catalog.btrim(p_role)), '[-_\s/]+', '', 'g') || '%'
          OR pg_catalog.regexp_replace(lower(COALESCE(p.looking_to_contribute, '')), '[-_\s/]+', '', 'g')
             LIKE '%' || pg_catalog.regexp_replace(lower(pg_catalog.btrim(p_role)), '[-_\s/]+', '', 'g') || '%'
          OR pg_catalog.regexp_replace(lower(COALESCE(p.collaboration_goals, '')), '[-_\s/]+', '', 'g')
             LIKE '%' || pg_catalog.regexp_replace(lower(pg_catalog.btrim(p_role)), '[-_\s/]+', '', 'g') || '%'
      )
    ORDER BY p.updated_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.search_discoverable_people(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_discoverable_people(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated;

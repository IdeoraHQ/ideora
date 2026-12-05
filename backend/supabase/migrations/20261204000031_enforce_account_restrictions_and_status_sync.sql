-- ==============================================================================
-- IDEORA: Authoritative Account Status Enforcement, Provisioning & RLS Hardening
-- Migration: 20261204000031_enforce_account_restrictions_and_status_sync.sql
--
-- Addresses:
--   1. Backfills `public.profile_security_status` for all existing profiles and
--      synchronizes any legacy `profiles` status columns if present.
--   2. Automatically provisions a `profile_security_status` row for every new
--      profile inserted via signup/OAuth/triggers.
--   3. Keeps legacy `profiles.account_status/status_reason/suspended_until` in
--      sync with authoritative `profile_security_status` (and blocks direct client
--      tampering on both `role` and status columns).
--   4. Tightens `is_active_user()`, `is_admin()`, and `search_discoverable_people()`
--      to require an authoritative `profile_security_status` row (missing row = denied).
--   5. Enforces `public.is_active_user()` across all private SELECT policies
--      (conversations, messages, notifications, collaboration_requests, projects,
--      project_members, feedback, feedback_prompt_state, user_settings,
--      account_deletion_requests, reports, idea_moderation_history), draft owner
--      reads, and private/avatar `storage.objects` policies without breaking
--      legitimate public browsing on Explore / People / Profiles.
--   6. Adds `get_my_account_restriction()` RPC and revokes active auth sessions
--      (best-effort) inside `admin_update_user_status()` alongside Auth Admin sync.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. BACKFILL & SYNCHRONIZE AUTHORITATIVE `public.profile_security_status`
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_has_profile_status_cols BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'profiles'
          AND column_name = 'account_status'
    ) INTO v_has_profile_status_cols;

    IF v_has_profile_status_cols THEN
        -- Protect legacy status columns on public.profiles from direct client writes
        REVOKE INSERT (account_status, status_reason, suspended_until) ON public.profiles FROM authenticated, anon;
        REVOKE UPDATE (account_status, status_reason, suspended_until) ON public.profiles FROM authenticated, anon;

        -- Backfill missing security-status rows, preserving any existing restriction on profiles
        INSERT INTO public.profile_security_status (
            user_id,
            account_status,
            status_reason,
            suspended_until,
            updated_at
        )
        SELECT
            p.id,
            COALESCE(p.account_status, 'active'::public.account_status),
            p.status_reason,
            p.suspended_until,
            pg_catalog.now()
        FROM public.profiles p
        LEFT JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE s.user_id IS NULL
        ON CONFLICT (user_id) DO NOTHING;

        -- Ensure legacy profiles columns match authoritative profile_security_status
        UPDATE public.profiles p
        SET
            account_status = s.account_status,
            status_reason = s.status_reason,
            suspended_until = s.suspended_until
        FROM public.profile_security_status s
        WHERE s.user_id = p.id
          AND (
              p.account_status IS DISTINCT FROM s.account_status
              OR p.status_reason IS DISTINCT FROM s.status_reason
              OR p.suspended_until IS DISTINCT FROM s.suspended_until
          );
    ELSE
        INSERT INTO public.profile_security_status (user_id, account_status, updated_at)
        SELECT p.id, 'active'::public.account_status, pg_catalog.now()
        FROM public.profiles p
        LEFT JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE s.user_id IS NULL
        ON CONFLICT (user_id) DO NOTHING;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. AUTOMATIC PROVISIONING & ANTI-DRIFT / ANTI-TAMPER TRIGGERS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ensure_profile_security_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.profile_security_status (user_id, account_status, updated_at)
    VALUES (NEW.id, 'active'::public.account_status, pg_catalog.now())
    ON CONFLICT (user_id) DO NOTHING;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_profile_security_status() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_ensure_profile_security_status ON public.profiles;
CREATE TRIGGER trg_ensure_profile_security_status
    AFTER INSERT ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.ensure_profile_security_status();

CREATE OR REPLACE FUNCTION public.sync_profile_status_from_security_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_has_cols BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'profiles'
          AND column_name = 'account_status'
    ) INTO v_has_cols;

    IF v_has_cols THEN
        UPDATE public.profiles
        SET
            account_status = NEW.account_status,
            status_reason = NEW.status_reason,
            suspended_until = NEW.suspended_until
        WHERE id = NEW.user_id
          AND (
              account_status IS DISTINCT FROM NEW.account_status
              OR status_reason IS DISTINCT FROM NEW.status_reason
              OR suspended_until IS DISTINCT FROM NEW.suspended_until
          );
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_profile_status_from_security_status() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_sync_profile_status_from_security ON public.profile_security_status;
CREATE TRIGGER trg_sync_profile_status_from_security
    AFTER INSERT OR UPDATE ON public.profile_security_status
    FOR EACH ROW EXECUTE FUNCTION public.sync_profile_status_from_security_status();

CREATE OR REPLACE FUNCTION public.protect_profile_security_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_new_json JSONB;
    v_old_json JSONB;
BEGIN
    IF auth.role() = 'service_role' THEN
        RETURN NEW;
    END IF;

    IF CURRENT_USER IN ('authenticated', 'anon') THEN
        v_new_json := pg_catalog.to_jsonb(NEW);

        IF TG_OP = 'INSERT' THEN
            IF NEW.role != 'collaborator'::public.user_role THEN
                RAISE EXCEPTION 'Unauthorized: Cannot set protected profile role directly.';
            END IF;
            IF (v_new_json ? 'account_status')
               AND COALESCE(v_new_json->>'account_status', 'active') != 'active' THEN
                RAISE EXCEPTION 'Unauthorized: Cannot set account status directly.';
            END IF;
        ELSIF TG_OP = 'UPDATE' THEN
            v_old_json := pg_catalog.to_jsonb(OLD);
            IF NEW.role IS DISTINCT FROM OLD.role THEN
                RAISE EXCEPTION 'Unauthorized: Profile role changes must use authorized RPCs.';
            END IF;
            IF (v_new_json->>'account_status' IS DISTINCT FROM v_old_json->>'account_status')
               OR (v_new_json->>'status_reason' IS DISTINCT FROM v_old_json->>'status_reason')
               OR (v_new_json->>'suspended_until' IS DISTINCT FROM v_old_json->>'suspended_until') THEN
                RAISE EXCEPTION 'Unauthorized: Account security status changes must use admin RPCs.';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_profile_security_fields() FROM PUBLIC;

-- ------------------------------------------------------------------------------
-- 3. STRICT AUTHORIZATION HELPERS (MISSING SECURITY RECORD = DENIED)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT auth.uid() IS NOT NULL
    AND EXISTS (
        SELECT 1
        FROM public.profiles p
        JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE p.id = auth.uid()
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          )
    );
$$;

REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;

CREATE OR REPLACE FUNCTION public.is_admin_mfa_verified()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT auth.uid() IS NOT NULL
    AND (
        COALESCE(auth.jwt()->>'aal', 'aal1') = 'aal2'
        OR NOT EXISTS (
            SELECT 1
            FROM auth.mfa_factors mf
            WHERE mf.user_id = auth.uid()
              AND mf.status = 'verified'
        )
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin_mfa_verified() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin_mfa_verified() TO authenticated;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT auth.uid() IS NOT NULL
    AND public.is_admin_mfa_verified()
    AND EXISTS (
        SELECT 1
        FROM public.profiles p
        JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE p.id = auth.uid()
          AND p.role = 'admin'::public.user_role
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          )
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Allow an authenticated caller to inspect their own restriction reason/expiry
CREATE OR REPLACE FUNCTION public.get_my_account_restriction()
RETURNS TABLE (
    account_status public.account_status,
    status_reason TEXT,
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
-- 4. HARDEN `admin_update_user_status` (STRICT ADMIN CHECK + SESSION CLEANUP)
-- ------------------------------------------------------------------------------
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

    -- Best-effort immediate session termination inside auth schema when restricting account
    IF p_new_status != 'active'::public.account_status THEN
        BEGIN
            DELETE FROM auth.refresh_tokens WHERE user_id = p_target_user_id::TEXT;
            DELETE FROM auth.sessions WHERE user_id = p_target_user_id;
        EXCEPTION
            WHEN OTHERS THEN NULL;
        END;
    END IF;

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
-- 5. ENFORCE `is_active_user()` ACROSS PRIVATE `SELECT`, ACCOUNT & STORAGE RLS
-- ------------------------------------------------------------------------------

-- 5A. Conversations & Messages (blocks private DMs and Realtime subscriptions for restricted users)
DROP POLICY IF EXISTS "Participants can view conversations" ON public.conversations;
CREATE POLICY "Participants can view conversations"
    ON public.conversations FOR SELECT
    TO authenticated
    USING (
        public.is_active_user()
        AND (auth.uid() = creator_id OR auth.uid() = requester_id)
    );

DROP POLICY IF EXISTS "Participants can read conversation messages" ON public.messages;
CREATE POLICY "Participants can read conversation messages"
    ON public.messages FOR SELECT
    TO authenticated
    USING (
        public.is_active_user()
        AND EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND (c.creator_id = auth.uid() OR c.requester_id = auth.uid())
        )
    );

-- 5B. Collaboration Requests
DROP POLICY IF EXISTS "View relevant collaboration requests" ON public.collaboration_requests;
CREATE POLICY "View relevant collaboration requests"
    ON public.collaboration_requests FOR SELECT
    TO authenticated
    USING (
        (
            public.is_active_user()
            AND (
                auth.uid() = requester_id
                OR auth.uid() = recipient_id
                OR EXISTS (
                    SELECT 1 FROM public.ideas i
                    WHERE i.id = collaboration_requests.idea_id
                      AND i.creator_id = auth.uid()
                )
            )
        )
        OR public.is_admin()
    );

-- 5C. Notifications
DROP POLICY IF EXISTS "Users view own notifications" ON public.notifications;
CREATE POLICY "Users view own notifications"
    ON public.notifications FOR SELECT
    TO authenticated
    USING (auth.uid() = recipient_id AND public.is_active_user());

-- 5D. Projects & Project Members
DROP POLICY IF EXISTS "Project owners and members can view projects" ON public.projects;
CREATE POLICY "Project owners and members can view projects"
    ON public.projects FOR SELECT
    TO authenticated
    USING (
        public.is_active_user()
        AND (
            owner_id = auth.uid()
            OR public.is_project_member(id, auth.uid())
        )
    );

DROP POLICY IF EXISTS "Project members can view team roster" ON public.project_members;
CREATE POLICY "Project members can view team roster"
    ON public.project_members FOR SELECT
    TO authenticated
    USING (
        public.is_active_user()
        AND public.is_project_member(project_id, auth.uid())
    );

-- 5E. Feedback, Prompt State, User Settings, Deletion Requests, Reports, Moderation History
DROP POLICY IF EXISTS "Users can view own feedback" ON public.feedback;
CREATE POLICY "Users can view own feedback"
    ON public.feedback FOR SELECT
    TO authenticated
    USING ((auth.uid() = user_id AND public.is_active_user()) OR public.is_admin());

DROP POLICY IF EXISTS "Users can read own feedback prompt state" ON public.feedback_prompt_state;
CREATE POLICY "Users can read own feedback prompt state"
    ON public.feedback_prompt_state FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id AND public.is_active_user());

DROP POLICY IF EXISTS "Users can view own settings" ON public.user_settings;
CREATE POLICY "Users can view own settings"
    ON public.user_settings FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id AND public.is_active_user());

DROP POLICY IF EXISTS "Users can insert own settings" ON public.user_settings;
CREATE POLICY "Users can insert own settings"
    ON public.user_settings FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id AND public.is_active_user());

DROP POLICY IF EXISTS "Users can update own settings" ON public.user_settings;
CREATE POLICY "Users can update own settings"
    ON public.user_settings FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id AND public.is_active_user())
    WITH CHECK (auth.uid() = user_id AND public.is_active_user());

DROP POLICY IF EXISTS "Users can view own deletion requests" ON public.account_deletion_requests;
CREATE POLICY "Users can view own deletion requests"
    ON public.account_deletion_requests FOR SELECT
    TO authenticated
    USING ((auth.uid() = user_id AND public.is_active_user()) OR public.is_admin());

DROP POLICY IF EXISTS "Reporters and admins can view reports" ON public.reports;
CREATE POLICY "Reporters and admins can view reports"
    ON public.reports FOR SELECT
    TO authenticated
    USING ((auth.uid() = reporter_id AND public.is_active_user()) OR public.is_admin());

DROP POLICY IF EXISTS "Admins and idea creators can view moderation history" ON public.idea_moderation_history;
CREATE POLICY "Admins and idea creators can view moderation history"
    ON public.idea_moderation_history FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND EXISTS (
                SELECT 1 FROM public.ideas i
                WHERE i.id = idea_moderation_history.idea_id
                  AND i.creator_id = auth.uid()
            )
        )
    );

-- 5F. Ideas & Child Tables: Keep published ideas publicly browsable,
--     but require `is_active_user()` for creator private draft visibility.
DROP POLICY IF EXISTS "Published ideas are viewable by everyone" ON public.ideas;
CREATE POLICY "Published ideas are viewable by everyone"
    ON public.ideas FOR SELECT
    USING (
        (
            status != 'draft'::public.idea_status
            AND moderation_status = 'approved'::public.idea_moderation_status
            AND deleted_at IS NULL
        )
        OR (auth.uid() = creator_id AND public.is_active_user())
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "Roles needed are viewable by everyone" ON public.idea_roles_needed;
CREATE POLICY "Roles needed are viewable by everyone"
    ON public.idea_roles_needed FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_roles_needed.idea_id
              AND (
                  (
                      i.status != 'draft'::public.idea_status
                      AND i.moderation_status = 'approved'::public.idea_moderation_status
                      AND i.deleted_at IS NULL
                  )
                  OR (i.creator_id = auth.uid() AND public.is_active_user())
                  OR public.is_admin()
              )
        )
    );

DROP POLICY IF EXISTS "Comments are viewable by everyone" ON public.idea_comments;
CREATE POLICY "Comments are viewable by everyone"
    ON public.idea_comments FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_comments.idea_id
              AND (
                  (
                      i.status != 'draft'::public.idea_status
                      AND i.moderation_status = 'approved'::public.idea_moderation_status
                      AND i.deleted_at IS NULL
                  )
                  OR (i.creator_id = auth.uid() AND public.is_active_user())
                  OR public.is_admin()
              )
        )
    );

DROP POLICY IF EXISTS "Upvotes viewable by everyone" ON public.idea_upvotes;
CREATE POLICY "Upvotes viewable by everyone"
    ON public.idea_upvotes FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = idea_upvotes.idea_id
              AND (
                  (
                      i.status != 'draft'::public.idea_status
                      AND i.moderation_status = 'approved'::public.idea_moderation_status
                      AND i.deleted_at IS NULL
                  )
                  OR (i.creator_id = auth.uid() AND public.is_active_user())
                  OR public.is_admin()
              )
        )
    );

-- 5G. Storage Objects (`avatars` writes & `feedback-screenshots` access)
DROP POLICY IF EXISTS "Users can upload own avatar" ON storage.objects;
CREATE POLICY "Users can upload own avatar"
    ON storage.objects FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::TEXT
        AND public.is_active_user()
    );

DROP POLICY IF EXISTS "Users can update own avatar" ON storage.objects;
CREATE POLICY "Users can update own avatar"
    ON storage.objects FOR UPDATE
    TO authenticated
    USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::TEXT
        AND public.is_active_user()
    );

DROP POLICY IF EXISTS "Users and admins can read feedback screenshots" ON storage.objects;
CREATE POLICY "Users and admins can read feedback screenshots"
    ON storage.objects FOR SELECT
    TO authenticated
    USING (
        bucket_id = 'feedback-screenshots'
        AND (
            ((storage.foldername(name))[1] = auth.uid()::TEXT AND public.is_active_user())
            OR public.is_admin()
        )
    );

DROP POLICY IF EXISTS "Users can delete own feedback screenshots" ON storage.objects;
CREATE POLICY "Users can delete own feedback screenshots"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
        bucket_id = 'feedback-screenshots'
        AND (storage.foldername(name))[1] = auth.uid()::TEXT
        AND public.is_active_user()
    );


-- ------------------------------------------------------------------------------
-- 6. TIGHTEN PUBLIC PEOPLE DISCOVERY RPC TO REQUIRE AUTHORITATIVE STATUS ROW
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
    WHERE p.is_discoverable = TRUE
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

REVOKE ALL ON FUNCTION public.search_discoverable_people(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_discoverable_people(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO anon, authenticated;

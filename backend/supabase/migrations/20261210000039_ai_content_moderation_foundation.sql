-- ==============================================================================
-- IDEORA: Server-Side AI Content Moderation Foundation & Appeals System
-- Migration: 20261210000039_ai_content_moderation_foundation.sql
--
-- Scope & Security Guarantees:
--   1. Adds moderation_status / moderation_reason to `public.idea_comments` with
--      client-immutability protection (`trg_protect_comment_moderation_fields`)
--      and updated SELECT RLS so held comments stay hidden from the feed while
--      remaining visible to their author and active admins.
--   2. Seeds `'ai_moderation_config'` in `public.platform_settings` with
--      configurable confidence thresholds, target toggles, warning strike
--      escalation rules, and `test_fixture_usernames` allowlist.
--   3. Creates dedicated audit table `public.ai_moderation_events` (excluding
--      private messages completely: target_type CHECK IN ('idea','comment','profile'),
--      applied_action CHECK IN ('allow','pending_review','warn','suspend') — permanent
--      bans always require human administrator action).
--   4. Creates `public.moderation_appeals` + rate-limited submission & admin
--      resolution RPCs integrated with notifications & lifecycle emails.
--   5. Keeps enforcement RPCs (`get_ai_moderation_runtime_config`,
--      `record_and_enforce_ai_moderation_decision`) restricted to `service_role`.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ADD MODERATION STATUS COLUMNS & RLS HARDENING TO `public.idea_comments`
-- ------------------------------------------------------------------------------
ALTER TABLE public.idea_comments
    ADD COLUMN IF NOT EXISTS moderation_status public.idea_moderation_status
        NOT NULL DEFAULT 'approved'::public.idea_moderation_status,
    ADD COLUMN IF NOT EXISTS moderation_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_idea_comments_moderation_status
    ON public.idea_comments(idea_id, moderation_status, created_at DESC);

CREATE OR REPLACE FUNCTION public.protect_comment_moderation_fields()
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
               OR NEW.moderation_reason IS NOT NULL THEN
                RAISE EXCEPTION 'Unauthorized: Cannot supply moderation metadata on comment creation.';
            END IF;
        ELSIF TG_OP = 'UPDATE' THEN
            IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
               OR NEW.moderation_reason IS DISTINCT FROM OLD.moderation_reason THEN
                RAISE EXCEPTION 'Unauthorized: Comment moderation fields cannot be modified directly.';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_comment_moderation_fields() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_protect_comment_moderation_fields ON public.idea_comments;
CREATE TRIGGER trg_protect_comment_moderation_fields
    BEFORE INSERT OR UPDATE ON public.idea_comments
    FOR EACH ROW EXECUTE FUNCTION public.protect_comment_moderation_fields();

DROP POLICY IF EXISTS "Comments are viewable by active authenticated users" ON public.idea_comments;
CREATE POLICY "Comments are viewable by active authenticated users"
    ON public.idea_comments FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (
            public.is_active_user()
            AND (
                idea_comments.moderation_status = 'approved'::public.idea_moderation_status
                OR idea_comments.author_id = auth.uid()
            )
            AND EXISTS (
                SELECT 1
                FROM public.ideas i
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

-- ------------------------------------------------------------------------------
-- 2. CONFIGURABLE AI MODERATION THRESHOLDS IN `public.platform_settings`
-- ------------------------------------------------------------------------------
INSERT INTO public.platform_settings (key, value, description)
VALUES (
    'ai_moderation_config',
    '{
        "enabled": true,
        "evaluate_ideas": true,
        "evaluate_comments": true,
        "evaluate_profiles": true,
        "pending_review_confidence": 0.55,
        "warn_confidence": 0.75,
        "suspend_confidence": 0.90,
        "uncertain_confidence_floor": 0.45,
        "auto_suspend_hours": 72,
        "warn_threshold_for_auto_suspend": 3,
        "warn_window_days": 30,
        "test_fixture_usernames": []
    }'::jsonb,
    'Configurable confidence thresholds, surface toggles, and synthetic test allowlist for Groq AI content moderation.'
)
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. DEDICATED AUDIT TABLE: `public.ai_moderation_events`
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_moderation_events (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    idempotency_key TEXT NOT NULL UNIQUE,
    target_type TEXT NOT NULL CHECK (target_type IN ('idea', 'comment', 'profile')),
    target_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    classification_source TEXT NOT NULL CHECK (
        classification_source IN ('groq', 'test_fixture', 'fallback_error')
    ),
    model TEXT,
    primary_category TEXT NOT NULL,
    categories TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
    severity TEXT NOT NULL CHECK (severity IN ('none', 'low', 'medium', 'high', 'critical')),
    severity_score NUMERIC(4,3) NOT NULL DEFAULT 0 CHECK (severity_score >= 0 AND severity_score <= 1),
    confidence NUMERIC(4,3) NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
    recommended_action TEXT NOT NULL CHECK (
        recommended_action IN ('allow', 'pending_review', 'warn', 'suspend', 'ban_review')
    ),
    applied_action TEXT NOT NULL CHECK (
        applied_action IN ('allow', 'pending_review', 'warn', 'suspend')
    ),
    requires_admin_review BOOLEAN NOT NULL DEFAULT FALSE,
    escalated_for_ban_review BOOLEAN NOT NULL DEFAULT FALSE,
    rationale TEXT,
    content_excerpt TEXT,
    review_status TEXT NOT NULL DEFAULT 'not_required' CHECK (
        review_status IN ('not_required', 'pending_admin', 'upheld', 'overturned')
    ),
    reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    review_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_ai_mod_events_created
    ON public.ai_moderation_events(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_mod_events_user_created
    ON public.ai_moderation_events(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_mod_events_target
    ON public.ai_moderation_events(target_type, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_mod_events_review_queue
    ON public.ai_moderation_events(review_status, escalated_for_ban_review, created_at DESC);

ALTER TABLE public.ai_moderation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_moderation_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_moderation_events TO authenticated;

DROP POLICY IF EXISTS "Users view own non-allow moderation events and admins view all" ON public.ai_moderation_events;
CREATE POLICY "Users view own non-allow moderation events and admins view all"
    ON public.ai_moderation_events FOR SELECT
    TO authenticated
    USING (
        public.is_admin()
        OR (auth.uid() = user_id AND applied_action != 'allow')
    );

-- ------------------------------------------------------------------------------
-- 4. CONTENT & WARNING APPEALS TABLE: `public.moderation_appeals`
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.moderation_appeals (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    moderation_event_id UUID REFERENCES public.ai_moderation_events(id) ON DELETE SET NULL,
    target_type TEXT NOT NULL CHECK (target_type IN ('warning', 'idea', 'comment', 'profile')),
    target_id UUID NOT NULL,
    appeal_reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_notes TEXT,
    reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT chk_moderation_appeal_reason_len CHECK (
        pg_catalog.char_length(pg_catalog.btrim(appeal_reason)) BETWEEN 20 AND 2000
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_moderation_appeals_one_pending_per_target
    ON public.moderation_appeals(user_id, target_type, target_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_moderation_appeals_status_created
    ON public.moderation_appeals(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_moderation_appeals_user_created
    ON public.moderation_appeals(user_id, created_at DESC);

DROP TRIGGER IF EXISTS set_moderation_appeals_updated_at ON public.moderation_appeals;
CREATE TRIGGER set_moderation_appeals_updated_at
    BEFORE UPDATE ON public.moderation_appeals
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.moderation_appeals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.moderation_appeals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.moderation_appeals TO authenticated;

DROP POLICY IF EXISTS "Users view own moderation appeals and admins view all" ON public.moderation_appeals;
CREATE POLICY "Users view own moderation appeals and admins view all"
    ON public.moderation_appeals FOR SELECT
    TO authenticated
    USING (
        auth.uid() = user_id
        OR public.is_admin()
    );

-- ------------------------------------------------------------------------------
-- 5. SERVER-ONLY CONFIG & ATOMIC MODERATION ENFORCEMENT RPCs
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_ai_moderation_runtime_config()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        (
            SELECT ps.value
            FROM public.platform_settings ps
            WHERE ps.key = 'ai_moderation_config'
        ),
        '{
            "enabled": true,
            "evaluate_ideas": true,
            "evaluate_comments": true,
            "evaluate_profiles": true,
            "pending_review_confidence": 0.55,
            "warn_confidence": 0.75,
            "suspend_confidence": 0.90,
            "uncertain_confidence_floor": 0.45,
            "auto_suspend_hours": 72,
            "warn_threshold_for_auto_suspend": 3,
            "warn_window_days": 30,
            "test_fixture_usernames": []
        }'::jsonb
    );
$$;

REVOKE ALL ON FUNCTION public.get_ai_moderation_runtime_config() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_moderation_runtime_config() TO service_role;

CREATE OR REPLACE FUNCTION public.record_and_enforce_ai_moderation_decision(
    p_idempotency_key TEXT,
    p_target_type TEXT,
    p_target_id UUID,
    p_user_id UUID,
    p_content_hash TEXT,
    p_classification_source TEXT,
    p_model TEXT,
    p_primary_category TEXT,
    p_categories TEXT[],
    p_severity TEXT,
    p_severity_score NUMERIC,
    p_confidence NUMERIC,
    p_recommended_action TEXT,
    p_applied_action TEXT,
    p_requires_admin_review BOOLEAN DEFAULT FALSE,
    p_escalated_for_ban_review BOOLEAN DEFAULT FALSE,
    p_rationale TEXT DEFAULT NULL,
    p_content_excerpt TEXT DEFAULT NULL,
    p_suspend_hours INTEGER DEFAULT 72,
    p_warn_threshold INTEGER DEFAULT 3,
    p_warn_window_days INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_existing public.ai_moderation_events;
    v_user_role public.user_role;
    v_final_action TEXT;
    v_requires_review BOOLEAN;
    v_recent_warns INTEGER := 0;
    v_warn_escalated BOOLEAN := FALSE;
    v_event_id UUID;
    v_review_status TEXT;
    v_clean_reason TEXT;
    v_suspend_until TIMESTAMPTZ;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF CURRENT_USER NOT IN ('postgres', 'supabase_admin') AND auth.role() != 'service_role' THEN
        RAISE EXCEPTION 'Unauthorized: Server service role required.' USING ERRCODE = '42501';
    END IF;

    IF p_idempotency_key IS NULL OR pg_catalog.btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'Invalid moderation idempotency_key.';
    END IF;

    IF p_target_type NOT IN ('idea', 'comment', 'profile') THEN
        RAISE EXCEPTION 'Invalid moderation target_type %. Private messages are excluded.', p_target_type;
    END IF;

    IF p_applied_action NOT IN ('allow', 'pending_review', 'warn', 'suspend') THEN
        RAISE EXCEPTION 'Invalid applied_action %. Permanent bans require human admin approval.', p_applied_action;
    END IF;

    -- Serialize duplicate requests on the same content revision
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ai_mod:' || p_idempotency_key));

    SELECT * INTO v_existing
    FROM public.ai_moderation_events
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'already_processed', TRUE,
            'event_id', v_existing.id,
            'applied_action', v_existing.applied_action,
            'escalated_for_ban_review', v_existing.escalated_for_ban_review,
            'account_suspended', (v_existing.applied_action = 'suspend')
        );
    END IF;

    SELECT role INTO v_user_role
    FROM public.profiles
    WHERE id = p_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target user profile not found.' USING ERRCODE = 'P0002';
    END IF;

    -- Never allow AI to warn or suspend administrator accounts automatically
    v_final_action := CASE
        WHEN v_user_role = 'admin'::public.user_role THEN 'allow'
        ELSE p_applied_action
    END;

    v_requires_review := COALESCE(p_requires_admin_review, FALSE)
        OR COALESCE(p_escalated_for_ban_review, FALSE)
        OR v_final_action != 'allow';

    IF v_final_action = 'warn' THEN
        SELECT COUNT(*)::INTEGER INTO v_recent_warns
        FROM public.ai_moderation_events e
        WHERE e.user_id = p_user_id
          AND e.applied_action = 'warn'
          AND e.review_status != 'overturned'
          AND e.created_at >= pg_catalog.now() - pg_catalog.make_interval(days => LEAST(GREATEST(COALESCE(p_warn_window_days, 30), 1), 365));

        IF (v_recent_warns + 1) >= LEAST(GREATEST(COALESCE(p_warn_threshold, 3), 2), 10) THEN
            v_final_action := 'suspend';
            v_warn_escalated := TRUE;
        END IF;
    END IF;

    v_review_status := CASE
        WHEN v_final_action = 'allow' AND NOT v_requires_review THEN 'not_required'
        ELSE 'pending_admin'
    END;

    v_clean_reason := COALESCE(
        NULLIF(pg_catalog.btrim(COALESCE(p_rationale, '')), ''),
        'Flagged by automated content moderation under category: ' || COALESCE(p_primary_category, 'policy_review')
    );

    IF v_warn_escalated THEN
        v_clean_reason := 'Repeated moderation warnings exceeded threshold (' || (v_recent_warns + 1)::TEXT || '): ' || v_clean_reason;
    END IF;

    INSERT INTO public.ai_moderation_events (
        idempotency_key,
        target_type,
        target_id,
        user_id,
        content_hash,
        classification_source,
        model,
        primary_category,
        categories,
        severity,
        severity_score,
        confidence,
        recommended_action,
        applied_action,
        requires_admin_review,
        escalated_for_ban_review,
        rationale,
        content_excerpt,
        review_status
    )
    VALUES (
        p_idempotency_key,
        p_target_type,
        p_target_id,
        p_user_id,
        p_content_hash,
        p_classification_source,
        NULLIF(pg_catalog.btrim(COALESCE(p_model, '')), ''),
        COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_primary_category, '')), ''), 'clean'),
        COALESCE(p_categories, '{}'::TEXT[]),
        p_severity,
        LEAST(GREATEST(COALESCE(p_severity_score, 0), 0), 1),
        LEAST(GREATEST(COALESCE(p_confidence, 0), 0), 1),
        p_recommended_action,
        v_final_action,
        v_requires_review,
        COALESCE(p_escalated_for_ban_review, FALSE),
        pg_catalog.left(v_clean_reason, 1000),
        NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_content_excerpt, '')), 240), ''),
        v_review_status
    )
    RETURNING id INTO v_event_id;

    -- Hold offending idea or comment for review whenever action is not 'allow'
    IF v_final_action IN ('pending_review', 'warn', 'suspend') THEN
        IF p_target_type = 'idea' THEN
            PERFORM pg_catalog.set_config('ideora.skip_premod_hold_notif', 'true', TRUE);

            UPDATE public.ideas
            SET moderation_status = 'pending_review'::public.idea_moderation_status,
                moderation_reason = pg_catalog.left(v_clean_reason, 500),
                moderated_at = pg_catalog.now(),
                updated_at = pg_catalog.now()
            WHERE id = p_target_id
              AND moderation_status = 'approved'::public.idea_moderation_status;

            IF v_final_action = 'pending_review' THEN
                BEGIN
                    PERFORM pg_catalog.set_config('ideora.idea_moderation_outcome', 'idea_pending_review', TRUE);
                    PERFORM pg_catalog.set_config('ideora.idea_mod_reason', pg_catalog.left(v_clean_reason, 500), TRUE);
                    PERFORM pg_catalog.set_config('ideora.idea_mod_dedup_key', 'ai_hold:' || v_event_id::TEXT, TRUE);

                    INSERT INTO public.notifications (
                        recipient_id, actor_id, idea_id, type, title, content
                    ) VALUES (
                        p_user_id,
                        NULL,
                        p_target_id,
                        ('idea_moderation')::public.notification_type,
                        'Idea Held for Moderation Review',
                        'Your submitted idea is temporarily pending moderator review. Reason: ' || pg_catalog.left(v_clean_reason, 220)
                    );
                EXCEPTION
                    WHEN OTHERS THEN
                        GET STACKED DIAGNOSTICS
                            v_sqlstate = RETURNED_SQLSTATE,
                            v_errm = MESSAGE_TEXT,
                            v_detail = PG_EXCEPTION_DETAIL,
                            v_ctx = PG_EXCEPTION_CONTEXT;
                        PERFORM public.record_email_enqueue_error(
                            'record_and_enforce_ai_moderation_decision:idea_hold',
                            v_sqlstate, v_errm, v_detail, v_ctx,
                            p_user_id, NULL, 'idea_pending_review', 'ai_hold:' || v_event_id::TEXT, '{}'::jsonb
                        );
                END;
            END IF;
        ELSIF p_target_type = 'comment' THEN
            UPDATE public.idea_comments
            SET moderation_status = 'pending_review'::public.idea_moderation_status,
                moderation_reason = pg_catalog.left(v_clean_reason, 500),
                updated_at = pg_catalog.now()
            WHERE id = p_target_id
              AND moderation_status = 'approved'::public.idea_moderation_status;
        END IF;
    END IF;

    IF v_final_action = 'pending_review' THEN
        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'system',
            NULL,
            'ai_moderation_held_for_review',
            p_target_type,
            p_target_id,
            NULL,
            pg_catalog.jsonb_build_object(
                'moderation_event_id', v_event_id,
                'primary_category', p_primary_category,
                'confidence', p_confidence,
                'escalated_for_ban_review', p_escalated_for_ban_review
            ),
            pg_catalog.left(v_clean_reason, 500)
        );
    ELSIF v_final_action = 'warn' THEN
        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'system',
            NULL,
            'ai_moderation_warning_issued',
            p_target_type,
            p_target_id,
            NULL,
            pg_catalog.jsonb_build_object(
                'moderation_event_id', v_event_id,
                'primary_category', p_primary_category,
                'confidence', p_confidence,
                'recent_warnings_count', v_recent_warns + 1
            ),
            pg_catalog.left(v_clean_reason, 500)
        );

        BEGIN
            PERFORM pg_catalog.set_config('ideora.mod_event_id', v_event_id::TEXT, TRUE);
            PERFORM pg_catalog.set_config('ideora.mod_category', COALESCE(p_primary_category, 'policy_violation'), TRUE);
            PERFORM pg_catalog.set_config('ideora.mod_target_type', p_target_type, TRUE);
            PERFORM pg_catalog.set_config('ideora.mod_reason', pg_catalog.left(v_clean_reason, 500), TRUE);

            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            ) VALUES (
                p_user_id,
                NULL,
                CASE WHEN p_target_type = 'idea' THEN p_target_id ELSE NULL END,
                ('moderation_warning')::public.notification_type,
                'Account Moderation Warning',
                'Your recent ' || p_target_type || ' triggered a safety warning (' ||
                    COALESCE(p_primary_category, 'policy_review') || '): ' || pg_catalog.left(v_clean_reason, 220)
            );
        EXCEPTION
            WHEN OTHERS THEN
                GET STACKED DIAGNOSTICS
                    v_sqlstate = RETURNED_SQLSTATE,
                    v_errm = MESSAGE_TEXT,
                    v_detail = PG_EXCEPTION_DETAIL,
                    v_ctx = PG_EXCEPTION_CONTEXT;
                PERFORM public.record_email_enqueue_error(
                    'record_and_enforce_ai_moderation_decision:warn',
                    v_sqlstate, v_errm, v_detail, v_ctx,
                    p_user_id, NULL, 'account_warning', v_event_id::TEXT, '{}'::jsonb
                );
        END;
    ELSIF v_final_action = 'suspend' THEN
        v_suspend_until := pg_catalog.now() + pg_catalog.make_interval(
            hours => LEAST(GREATEST(COALESCE(p_suspend_hours, 72), 1), 720)
        );

        INSERT INTO public.profile_security_status (
            user_id, account_status, status_reason, suspended_until, updated_by, updated_at
        ) VALUES (
            p_user_id,
            'suspended'::public.account_status,
            pg_catalog.left(v_clean_reason, 500),
            v_suspend_until,
            NULL,
            pg_catalog.now()
        )
        ON CONFLICT (user_id) DO UPDATE
        SET account_status = CASE
                WHEN public.profile_security_status.account_status = 'banned'::public.account_status
                    THEN 'banned'::public.account_status
                ELSE 'suspended'::public.account_status
            END,
            status_reason = EXCLUDED.status_reason,
            suspended_until = CASE
                WHEN public.profile_security_status.account_status = 'banned'::public.account_status
                    THEN NULL
                ELSE GREATEST(COALESCE(public.profile_security_status.suspended_until, EXCLUDED.suspended_until), EXCLUDED.suspended_until)
            END,
            updated_by = NULL,
            updated_at = pg_catalog.now();

        BEGIN
            DELETE FROM auth.refresh_tokens WHERE user_id = p_user_id::TEXT;
            DELETE FROM auth.sessions WHERE user_id = p_user_id;
        EXCEPTION
            WHEN OTHERS THEN NULL;
        END;

        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'system',
            NULL,
            'ai_moderation_user_suspended',
            'profile',
            p_user_id,
            NULL,
            pg_catalog.jsonb_build_object(
                'moderation_event_id', v_event_id,
                'account_status', 'suspended',
                'suspended_until', v_suspend_until,
                'escalated_for_ban_review', p_escalated_for_ban_review,
                'warn_strike_escalated', v_warn_escalated
            ),
            pg_catalog.left(v_clean_reason, 500)
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'already_processed', FALSE,
        'event_id', v_event_id,
        'applied_action', v_final_action,
        'escalated_for_ban_review', COALESCE(p_escalated_for_ban_review, FALSE),
        'warn_strike_escalated', v_warn_escalated,
        'account_suspended', (v_final_action = 'suspend')
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_and_enforce_ai_moderation_decision(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, NUMERIC, NUMERIC,
    TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_and_enforce_ai_moderation_decision(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, NUMERIC, NUMERIC,
    TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, INTEGER, INTEGER
) TO service_role;

-- ------------------------------------------------------------------------------
-- 6. USER MODERATION APPEAL SUBMISSION & ADMIN OVERSIGHT RPCs
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_moderation_appeal(
    p_target_type TEXT,
    p_target_id UUID,
    p_appeal_reason TEXT,
    p_moderation_event_id UUID DEFAULT NULL
)
RETURNS public.moderation_appeals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID;
    v_clean_reason TEXT;
    v_owner_ok BOOLEAN := FALSE;
    v_created public.moderation_appeals;
    v_username TEXT;
    v_full_name TEXT;
    v_admin_row RECORD;
BEGIN
    v_uid := auth.uid();
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
    END IF;

    IF p_target_type NOT IN ('warning', 'idea', 'comment', 'profile') THEN
        RAISE EXCEPTION 'Invalid appeal target type.';
    END IF;

    v_clean_reason := pg_catalog.btrim(COALESCE(p_appeal_reason, ''));
    IF pg_catalog.char_length(v_clean_reason) < 20 OR pg_catalog.char_length(v_clean_reason) > 2000 THEN
        RAISE EXCEPTION 'Appeal explanation must be between 20 and 2000 characters.';
    END IF;

    IF p_target_type = 'profile' THEN
        v_owner_ok := (p_target_id = v_uid);
    ELSIF p_target_type = 'idea' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ideas i
            WHERE i.id = p_target_id AND i.creator_id = v_uid
        ) INTO v_owner_ok;
    ELSIF p_target_type = 'comment' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.idea_comments c
            WHERE c.id = p_target_id AND c.author_id = v_uid
        ) INTO v_owner_ok;
    ELSIF p_target_type = 'warning' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ai_moderation_events e
            WHERE e.id = p_target_id AND e.user_id = v_uid AND e.applied_action != 'allow'
        ) INTO v_owner_ok;
    END IF;

    IF NOT v_owner_ok THEN
        RAISE EXCEPTION 'Forbidden: You can only appeal moderation decisions on your own account or content.' USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.moderation_appeals a
        WHERE a.user_id = v_uid
          AND a.target_type = p_target_type
          AND a.target_id = p_target_id
          AND a.status = 'pending'
    ) THEN
        RAISE EXCEPTION 'You already have a pending appeal for this item.';
    END IF;

    IF NOT public.check_rate_limit(v_uid, 'moderation_appeal', 3, INTERVAL '24 hours') THEN
        RAISE EXCEPTION 'Rate limit exceeded: You may submit up to 3 moderation appeals per 24 hours.';
    END IF;

    INSERT INTO public.moderation_appeals (
        user_id,
        moderation_event_id,
        target_type,
        target_id,
        appeal_reason
    ) VALUES (
        v_uid,
        p_moderation_event_id,
        p_target_type,
        p_target_id,
        v_clean_reason
    )
    RETURNING * INTO v_created;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'system',
        NULL,
        'moderation_appeal_submitted',
        'moderation_appeal',
        v_created.id,
        NULL,
        pg_catalog.jsonb_build_object(
            'appeal_target_type', p_target_type,
            'appeal_target_id', p_target_id,
            'moderation_event_id', p_moderation_event_id
        ),
        pg_catalog.left(v_clean_reason, 300)
    );

    SELECT username, full_name
    INTO v_username, v_full_name
    FROM public.profiles
    WHERE id = v_uid;

    PERFORM pg_catalog.set_config('ideora.mod_appeal_role', 'admin', TRUE);
    PERFORM pg_catalog.set_config('ideora.mod_appeal_id', v_created.id::TEXT, TRUE);
    PERFORM pg_catalog.set_config('ideora.mod_target_type', p_target_type, TRUE);

    FOR v_admin_row IN
        SELECT p.id
        FROM public.profiles p
        JOIN public.profile_security_status s ON s.user_id = p.id
        WHERE p.role = 'admin'::public.user_role
          AND (
              s.account_status = 'active'::public.account_status
              OR (
                  s.account_status = 'suspended'::public.account_status
                  AND s.suspended_until IS NOT NULL
                  AND s.suspended_until <= pg_catalog.now()
              )
          )
    LOOP
        INSERT INTO public.notifications (
            recipient_id,
            actor_id,
            idea_id,
            type,
            title,
            content
        ) VALUES (
            v_admin_row.id,
            v_uid,
            CASE WHEN p_target_type = 'idea' THEN p_target_id ELSE NULL END,
            ('moderation_appeal')::public.notification_type,
            'New Moderation Appeal Submitted',
            '@' || COALESCE(v_username, 'user') || ' appealed a ' || p_target_type || ' moderation decision.'
        );
    END LOOP;

    RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_moderation_appeal(TEXT, UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_moderation_appeal(TEXT, UUID, TEXT, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_ai_moderation_events(
    p_applied_action TEXT DEFAULT 'all',
    p_review_status TEXT DEFAULT 'all',
    p_only_escalated BOOLEAN DEFAULT FALSE,
    p_limit INTEGER DEFAULT 30,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    target_type TEXT,
    target_id UUID,
    user_id UUID,
    username TEXT,
    full_name TEXT,
    classification_source TEXT,
    model TEXT,
    primary_category TEXT,
    categories TEXT[],
    severity TEXT,
    severity_score NUMERIC,
    confidence NUMERIC,
    recommended_action TEXT,
    applied_action TEXT,
    requires_admin_review BOOLEAN,
    escalated_for_ban_review BOOLEAN,
    rationale TEXT,
    content_excerpt TEXT,
    review_status TEXT,
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    review_notes TEXT,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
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
        e.target_type,
        e.target_id,
        e.user_id,
        p.username,
        p.full_name,
        e.classification_source,
        e.model,
        e.primary_category,
        e.categories,
        e.severity,
        e.severity_score,
        e.confidence,
        e.recommended_action,
        e.applied_action,
        e.requires_admin_review,
        e.escalated_for_ban_review,
        e.rationale,
        e.content_excerpt,
        e.review_status,
        e.reviewed_by,
        e.reviewed_at,
        e.review_notes,
        e.created_at
    FROM public.ai_moderation_events e
    JOIN public.profiles p ON p.id = e.user_id
    WHERE (p_applied_action = 'all' OR e.applied_action = p_applied_action)
      AND (p_review_status = 'all' OR e.review_status = p_review_status)
      AND (NOT p_only_escalated OR e.escalated_for_ban_review = TRUE)
    ORDER BY e.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_ai_moderation_events(TEXT, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_ai_moderation_events(TEXT, TEXT, BOOLEAN, INTEGER, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_review_ai_moderation_event(
    p_event_id UUID,
    p_decision TEXT,
    p_notes TEXT DEFAULT NULL
)
RETURNS public.ai_moderation_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_event public.ai_moderation_events;
    v_updated public.ai_moderation_events;
    v_clean_notes TEXT;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    IF p_decision NOT IN ('upheld', 'overturned') THEN
        RAISE EXCEPTION 'Invalid decision. Expected upheld or overturned.';
    END IF;

    SELECT * INTO v_event
    FROM public.ai_moderation_events
    WHERE id = p_event_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'AI moderation event not found.' USING ERRCODE = 'P0002';
    END IF;

    v_clean_notes := NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '');

    UPDATE public.ai_moderation_events
    SET review_status = p_decision,
        reviewed_by = v_admin_id,
        reviewed_at = pg_catalog.now(),
        review_notes = v_clean_notes
    WHERE id = p_event_id
    RETURNING * INTO v_updated;

    IF p_decision = 'overturned' THEN
        IF v_event.target_type = 'idea' THEN
            UPDATE public.ideas
            SET moderation_status = 'approved'::public.idea_moderation_status,
                moderation_reason = NULL,
                moderated_by = v_admin_id,
                moderated_at = pg_catalog.now(),
                updated_at = pg_catalog.now()
            WHERE id = v_event.target_id
              AND moderation_status = 'pending_review'::public.idea_moderation_status;
        ELSIF v_event.target_type = 'comment' THEN
            UPDATE public.idea_comments
            SET moderation_status = 'approved'::public.idea_moderation_status,
                moderation_reason = NULL,
                updated_at = pg_catalog.now()
            WHERE id = v_event.target_id
              AND moderation_status = 'pending_review'::public.idea_moderation_status;
        END IF;
    END IF;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'admin',
        v_admin_id,
        'ai_moderation_event_reviewed',
        'ai_moderation_event',
        p_event_id,
        pg_catalog.jsonb_build_object('review_status', v_event.review_status),
        pg_catalog.jsonb_build_object('review_status', p_decision, 'applied_action', v_event.applied_action),
        v_clean_notes
    );

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_ai_moderation_event(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_ai_moderation_event(UUID, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_moderation_appeals(
    p_status TEXT DEFAULT 'all',
    p_limit INTEGER DEFAULT 30,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    user_id UUID,
    username TEXT,
    full_name TEXT,
    moderation_event_id UUID,
    target_type TEXT,
    target_id UUID,
    appeal_reason TEXT,
    status TEXT,
    admin_notes TEXT,
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        a.id,
        a.user_id,
        p.username,
        p.full_name,
        a.moderation_event_id,
        a.target_type,
        a.target_id,
        a.appeal_reason,
        a.status,
        a.admin_notes,
        a.reviewed_by,
        a.reviewed_at,
        a.created_at
    FROM public.moderation_appeals a
    JOIN public.profiles p ON p.id = a.user_id
    WHERE (p_status = 'all' OR a.status = p_status)
    ORDER BY a.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_moderation_appeals(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_moderation_appeals(TEXT, INTEGER, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_resolve_moderation_appeal(
    p_appeal_id UUID,
    p_decision TEXT,
    p_admin_notes TEXT DEFAULT NULL
)
RETURNS public.moderation_appeals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID;
    v_appeal public.moderation_appeals;
    v_updated public.moderation_appeals;
    v_clean_notes TEXT;
    v_event public.ai_moderation_events;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Active administrator access and MFA verification required.' USING ERRCODE = '42501';
    END IF;

    IF p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'Invalid appeal decision. Expected approved or rejected.';
    END IF;

    SELECT * INTO v_appeal
    FROM public.moderation_appeals
    WHERE id = p_appeal_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Moderation appeal not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_appeal.user_id = v_admin_id THEN
        RAISE EXCEPTION 'Forbidden: Administrators cannot resolve their own appeal.';
    END IF;

    IF v_appeal.status != 'pending' THEN
        RAISE EXCEPTION 'This moderation appeal has already been resolved.';
    END IF;

    v_clean_notes := NULLIF(pg_catalog.btrim(COALESCE(p_admin_notes, '')), '');

    UPDATE public.moderation_appeals
    SET status = p_decision,
        admin_notes = v_clean_notes,
        reviewed_by = v_admin_id,
        reviewed_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_appeal_id
    RETURNING * INTO v_updated;

    IF p_decision = 'approved' THEN
        IF v_appeal.moderation_event_id IS NOT NULL THEN
            UPDATE public.ai_moderation_events
            SET review_status = 'overturned',
                reviewed_by = v_admin_id,
                reviewed_at = pg_catalog.now(),
                review_notes = COALESCE(v_clean_notes, 'Appeal approved')
            WHERE id = v_appeal.moderation_event_id
            RETURNING * INTO v_event;
        END IF;

        IF v_appeal.target_type = 'idea' THEN
            UPDATE public.ideas
            SET moderation_status = 'approved'::public.idea_moderation_status,
                moderation_reason = NULL,
                moderated_by = v_admin_id,
                moderated_at = pg_catalog.now(),
                updated_at = pg_catalog.now()
            WHERE id = v_appeal.target_id;
        ELSIF v_appeal.target_type = 'comment' THEN
            UPDATE public.idea_comments
            SET moderation_status = 'approved'::public.idea_moderation_status,
                moderation_reason = NULL,
                updated_at = pg_catalog.now()
            WHERE id = v_appeal.target_id;
        ELSIF v_appeal.target_type = 'profile' THEN
            UPDATE public.profile_security_status
            SET account_status = 'active'::public.account_status,
                status_reason = NULL,
                suspended_until = NULL,
                updated_by = v_admin_id,
                updated_at = pg_catalog.now()
            WHERE user_id = v_appeal.user_id
              AND account_status = 'suspended'::public.account_status;
        END IF;
    END IF;

    INSERT INTO public.admin_audit_logs (
        actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
    ) VALUES (
        'admin',
        v_admin_id,
        'moderation_appeal_resolved',
        'moderation_appeal',
        p_appeal_id,
        pg_catalog.jsonb_build_object('status', v_appeal.status),
        pg_catalog.jsonb_build_object('status', p_decision, 'target_type', v_appeal.target_type, 'target_id', v_appeal.target_id),
        v_clean_notes
    );

    PERFORM pg_catalog.set_config('ideora.mod_appeal_role', 'appellant', TRUE);
    PERFORM pg_catalog.set_config('ideora.mod_appeal_id', p_appeal_id::TEXT, TRUE);
    PERFORM pg_catalog.set_config('ideora.mod_target_type', v_appeal.target_type, TRUE);
    PERFORM pg_catalog.set_config('ideora.review_decision', p_decision, TRUE);
    PERFORM pg_catalog.set_config('ideora.review_admin_notes', COALESCE(v_clean_notes, ''), TRUE);

    INSERT INTO public.notifications (
        recipient_id,
        actor_id,
        idea_id,
        type,
        title,
        content
    ) VALUES (
        v_appeal.user_id,
        CASE WHEN v_appeal.user_id = v_admin_id THEN NULL ELSE v_admin_id END,
        CASE WHEN v_appeal.target_type = 'idea' THEN v_appeal.target_id ELSE NULL END,
        ('moderation_appeal')::public.notification_type,
        CASE
            WHEN p_decision = 'approved' THEN 'Moderation Appeal Approved'
            ELSE 'Moderation Appeal Update'
        END,
        CASE
            WHEN p_decision = 'approved' THEN
                'Your moderation appeal for your ' || v_appeal.target_type || ' has been approved.' ||
                CASE WHEN v_clean_notes IS NOT NULL THEN ' Notes: ' || pg_catalog.left(v_clean_notes, 200) ELSE '' END
            ELSE
                'Your moderation appeal for your ' || v_appeal.target_type || ' was reviewed and declined.' ||
                CASE WHEN v_clean_notes IS NOT NULL THEN ' Notes: ' || pg_catalog.left(v_clean_notes, 200) ELSE '' END
        END
    );

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_moderation_appeal(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_resolve_moderation_appeal(UUID, TEXT, TEXT) TO authenticated;

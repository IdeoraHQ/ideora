-- ==============================================================================
-- IDEORA: Fix suspension-expiry email edge case & warning-appeal content restore
-- Migration: 20261210000040_fix_suspension_expiry_email_and_warning_appeal_restore.sql
--
-- Found during live E2E verification on a dedicated test account:
--   1. When an expired suspension was normalized to 'active' (cron/reconcile),
--      handle_profile_security_status_email() treated the OLD row as already
--      'active' and returned early, so no `account_suspension_expired` email
--      was queued. Fix: only treat an expired OLD suspension as effectively
--      active when the NEW status is NOT 'active'.
--   2. Approving an appeal filed against a 'warning' did not restore the
--      held idea/comment. Fix: resolve the underlying target via the linked
--      ai_moderation_events row.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.handle_profile_security_status_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_prev_effective_status TEXT;
    v_new_effective_status TEXT;
    v_full_name TEXT;
    v_username TEXT;
    v_cause TEXT;
    v_review_id TEXT;
    v_admin_notes TEXT;
    v_idem_key TEXT;
    v_event_type TEXT;
    v_reason TEXT;
    v_sqlstate TEXT;
    v_errm TEXT;
    v_detail TEXT;
    v_ctx TEXT;
BEGIN
    IF TG_OP = 'INSERT' AND NEW.account_status = 'active'::public.account_status THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_prev_effective_status := 'active';
    ELSE
        -- An already-expired prior suspension counts as effectively active ONLY when the
        -- new row is not itself the 'active' normalization of that expiry.
        IF OLD.account_status = 'suspended'::public.account_status
           AND OLD.suspended_until IS NOT NULL
           AND OLD.suspended_until <= pg_catalog.now()
           AND NEW.account_status != 'active'::public.account_status THEN
            v_prev_effective_status := 'active';
        ELSE
            v_prev_effective_status := OLD.account_status::TEXT;
        END IF;

        IF OLD.account_status IS NOT DISTINCT FROM NEW.account_status
           AND OLD.status_reason IS NOT DISTINCT FROM NEW.status_reason
           AND OLD.suspended_until IS NOT DISTINCT FROM NEW.suspended_until THEN
            RETURN NEW;
        END IF;
    END IF;

    IF NEW.account_status = 'suspended'::public.account_status
       AND NEW.suspended_until IS NOT NULL
       AND NEW.suspended_until <= pg_catalog.now() THEN
        v_new_effective_status := 'active';
    ELSE
        v_new_effective_status := NEW.account_status::TEXT;
    END IF;

    IF v_prev_effective_status = v_new_effective_status THEN
        RETURN NEW;
    END IF;

    SELECT full_name, username
    INTO v_full_name, v_username
    FROM public.profiles
    WHERE id = NEW.user_id;

    v_full_name := COALESCE(NULLIF(pg_catalog.btrim(v_full_name), ''), v_username, 'Builder');
    v_reason := NULLIF(pg_catalog.btrim(COALESCE(NEW.status_reason, '')), '');
    v_cause := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.transition_cause', TRUE)), ''), 'manual_admin');
    v_review_id := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_request_id', TRUE)), '');
    v_admin_notes := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('ideora.review_admin_notes', TRUE)), '');

    IF v_new_effective_status = 'banned' THEN
        v_event_type := 'account_banned';
        v_idem_key := 'lifecycle:banned:' || NEW.user_id::TEXT || ':' || pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT;

        PERFORM public.enqueue_email_outbox(
            v_idem_key,
            NEW.user_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'full_name', v_full_name,
                'username', v_username,
                'reason', v_reason,
                'review_path', '/account-restricted',
                'transition_at', NEW.updated_at
            ),
            NULL,
            NULL,
            FALSE
        );

    ELSIF v_new_effective_status = 'suspended' THEN
        v_event_type := 'account_suspended';
        v_idem_key := 'lifecycle:suspended:' || NEW.user_id::TEXT || ':' || pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT;

        PERFORM public.enqueue_email_outbox(
            v_idem_key,
            NEW.user_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'full_name', v_full_name,
                'username', v_username,
                'reason', v_reason,
                'has_expiry', (NEW.suspended_until IS NOT NULL),
                'suspended_until', NEW.suspended_until,
                'review_path', '/account-restricted',
                'transition_at', NEW.updated_at
            ),
            NULL,
            NULL,
            FALSE
        );

    ELSIF v_new_effective_status = 'active' THEN
        IF v_prev_effective_status = 'banned' OR (TG_OP = 'UPDATE' AND OLD.account_status = 'banned'::public.account_status) THEN
            v_event_type := 'account_unbanned';
        ELSIF v_cause = 'suspension_expired' THEN
            v_event_type := 'account_suspension_expired';
        ELSE
            v_event_type := 'account_unsuspended';
        END IF;

        IF v_cause = 'appeal_approved' AND v_review_id IS NOT NULL THEN
            v_idem_key := 'lifecycle:appeal_restored:' || v_review_id;
        ELSIF v_event_type = 'account_suspension_expired' AND TG_OP = 'UPDATE' THEN
            v_idem_key := 'lifecycle:suspension_expired:' || NEW.user_id::TEXT || ':' ||
                pg_catalog.date_part('epoch', COALESCE(OLD.suspended_until, OLD.updated_at))::BIGINT::TEXT;
        ELSE
            v_idem_key := 'lifecycle:' || v_event_type || ':' || NEW.user_id::TEXT || ':' ||
                pg_catalog.date_part('epoch', NEW.updated_at)::BIGINT::TEXT;
        END IF;

        PERFORM public.enqueue_email_outbox(
            v_idem_key,
            NEW.user_id,
            'lifecycle',
            v_event_type,
            pg_catalog.jsonb_build_object(
                'full_name', v_full_name,
                'username', v_username,
                'via_appeal', (v_cause = 'appeal_approved'),
                'admin_notes', v_admin_notes,
                'dashboard_path', '/dashboard',
                'transition_at', NEW.updated_at
            ),
            NULL,
            NULL,
            FALSE
        );
    END IF;

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
            v_sqlstate = RETURNED_SQLSTATE,
            v_errm = MESSAGE_TEXT,
            v_detail = PG_EXCEPTION_DETAIL,
            v_ctx = PG_EXCEPTION_CONTEXT;
        PERFORM public.record_email_enqueue_error(
            'handle_profile_security_status_email',
            v_sqlstate,
            v_errm,
            v_detail,
            v_ctx,
            NEW.user_id,
            NULL,
            v_event_type,
            v_idem_key,
            '{}'::jsonb
        );
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_profile_security_status_email() FROM PUBLIC;

-- ------------------------------------------------------------------------------
-- Warning appeal approval now restores the underlying held idea/comment
-- ------------------------------------------------------------------------------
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
    v_event_found BOOLEAN := FALSE;
    v_restore_type TEXT;
    v_restore_id UUID;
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
        v_restore_type := v_appeal.target_type;
        v_restore_id := v_appeal.target_id;

        IF v_appeal.moderation_event_id IS NOT NULL THEN
            UPDATE public.ai_moderation_events
            SET review_status = 'overturned',
                reviewed_by = v_admin_id,
                reviewed_at = pg_catalog.now(),
                review_notes = COALESCE(v_clean_notes, 'Appeal approved')
            WHERE id = v_appeal.moderation_event_id
            RETURNING * INTO v_event;
            v_event_found := FOUND;
        ELSIF v_appeal.target_type = 'warning' THEN
            UPDATE public.ai_moderation_events
            SET review_status = 'overturned',
                reviewed_by = v_admin_id,
                reviewed_at = pg_catalog.now(),
                review_notes = COALESCE(v_clean_notes, 'Appeal approved')
            WHERE id = v_appeal.target_id
              AND user_id = v_appeal.user_id
            RETURNING * INTO v_event;
            v_event_found := FOUND;
        END IF;

        IF v_appeal.target_type = 'warning' AND v_event_found THEN
            v_restore_type := v_event.target_type;
            v_restore_id := v_event.target_id;
        END IF;

        IF v_restore_type = 'idea' THEN
            UPDATE public.ideas
            SET moderation_status = 'approved'::public.idea_moderation_status,
                moderation_reason = NULL,
                moderated_by = v_admin_id,
                moderated_at = pg_catalog.now(),
                updated_at = pg_catalog.now()
            WHERE id = v_restore_id
              AND moderation_status = 'pending_review'::public.idea_moderation_status;
        ELSIF v_restore_type = 'comment' THEN
            UPDATE public.idea_comments
            SET moderation_status = 'approved'::public.idea_moderation_status,
                moderation_reason = NULL,
                updated_at = pg_catalog.now()
            WHERE id = v_restore_id
              AND moderation_status = 'pending_review'::public.idea_moderation_status;
        ELSIF v_restore_type = 'profile' THEN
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

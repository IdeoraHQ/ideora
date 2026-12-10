-- ==============================================================================
-- IDEORA: Consolidate 1:1 Direct Messaging Conversations per Participant Pair
-- Migration: 20261209000035_consolidate_1on1_conversations.sql
--
-- Root Cause Resolved:
--   `public.conversations` previously enforced `collaboration_request_id UNIQUE`
--   with no uniqueness across `(creator_id, requester_id)`, causing multiple chat
--   rooms between the same two builders whenever they collaborated across
--   multiple requests (e.g. a general collaboration request plus an idea/role
--   invitation).
--
-- Architecture & Safety Guarantees:
--   1. Separates 1:1 conversation identity `(participant_low, participant_high)`
--      from collaboration request context by adding nullable FK
--      `public.collaboration_requests.conversation_id` (ON DELETE SET NULL) and
--      relaxing `public.conversations.collaboration_request_id` to nullable,
--      non-unique, ON DELETE SET NULL.
--   2. Acquires `SHARE ROW EXCLUSIVE` locks during consolidation so concurrent
--      requests cannot create duplicate rooms while cleaning up.
--   3. Archives duplicate rooms and message moves in admin-only
--      `conversation_merge_archive` & `conversation_merge_message_map` for
--      deterministic rollback without losing any messages, read receipts,
--      edit timestamps, or soft-delete records.
--   4. Deterministically selects the canonical room per unordered pair
--      `(LEAST(creator_id, requester_id), GREATEST(creator_id, requester_id))`,
--      moves all messages into it, updates timestamps, deletes duplicate rooms,
--      and backfills `collaboration_requests.conversation_id`.
--   5. Updates `get_or_create_conversation()`, `handle_collaboration_request_workflow()`,
--      `edit_message()`, `handle_new_message()` (fixing LEFT JOIN public.ideas
--      for general collaborations), and messaging RLS policies so messaging stays
--      enabled whenever ANY collaboration request between the pair is pending or
--      accepted.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. UPDATE IMMUTABILITY TRIGGERS TO RECOGNIZE AUTHORIZED SERVER MUTATIONS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_message_immutable_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF auth.role() = 'service_role'
       OR (
           CURRENT_USER NOT IN ('authenticated', 'anon')
           AND pg_catalog.current_setting('ideora.internal_message_mutation', TRUE) = 'true'
       ) THEN
        RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
       OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.edited_at IS DISTINCT FROM OLD.edited_at
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
        RAISE EXCEPTION 'Unauthorized: Message content and identity fields are immutable.'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_message_immutable_fields() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.protect_conversation_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF auth.role() = 'service_role'
       OR (
           CURRENT_USER NOT IN ('authenticated', 'anon')
           AND pg_catalog.current_setting('ideora.internal_conversation_mutation', TRUE) = 'true'
       ) THEN
        RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.collaboration_request_id IS DISTINCT FROM OLD.collaboration_request_id
       OR NEW.idea_id IS DISTINCT FROM OLD.idea_id
       OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
       OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Unauthorized: Conversation identity and participant fields are immutable.'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_conversation_identity() FROM PUBLIC;

-- ------------------------------------------------------------------------------
-- 2. ROLLBACK ARCHIVE TABLES (ADMIN-ONLY OBSERVABILITY)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_merge_archive (
    merged_conversation_id UUID PRIMARY KEY,
    canonical_conversation_id UUID NOT NULL,
    original_collaboration_request_id UUID,
    original_idea_id UUID,
    original_creator_id UUID NOT NULL,
    original_requester_id UUID NOT NULL,
    original_created_at TIMESTAMPTZ NOT NULL,
    original_updated_at TIMESTAMPTZ NOT NULL,
    original_last_message_at TIMESTAMPTZ NOT NULL,
    canonical_prev_collaboration_request_id UUID,
    canonical_prev_idea_id UUID,
    canonical_prev_created_at TIMESTAMPTZ,
    canonical_prev_last_message_at TIMESTAMPTZ,
    moved_message_count INTEGER NOT NULL DEFAULT 0,
    merged_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.conversation_merge_message_map (
    message_id UUID PRIMARY KEY,
    previous_conversation_id UUID NOT NULL,
    canonical_conversation_id UUID NOT NULL,
    merged_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.conversation_merge_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_merge_message_map ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.conversation_merge_archive FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.conversation_merge_message_map FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.conversation_merge_archive TO authenticated;
GRANT SELECT ON public.conversation_merge_message_map TO authenticated;

DROP POLICY IF EXISTS "Admins can inspect conversation merge archive" ON public.conversation_merge_archive;
CREATE POLICY "Admins can inspect conversation merge archive"
    ON public.conversation_merge_archive FOR SELECT
    TO authenticated
    USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can inspect conversation merge message map" ON public.conversation_merge_message_map;
CREATE POLICY "Admins can inspect conversation merge message map"
    ON public.conversation_merge_message_map FOR SELECT
    TO authenticated
    USING (public.is_admin());

-- ------------------------------------------------------------------------------
-- 3. DECOUPLE CONVERSATION IDENTITY FROM SINGLE COLLABORATION REQUESTS
-- ------------------------------------------------------------------------------
ALTER TABLE public.collaboration_requests
    ADD COLUMN IF NOT EXISTS conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_collaboration_requests_conversation_id
    ON public.collaboration_requests(conversation_id);

-- Protect new immutable fields on collaboration_requests while permitting internal linking
CREATE OR REPLACE FUNCTION public.protect_collaboration_request_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF auth.role() = 'service_role'
       OR (
           CURRENT_USER NOT IN ('authenticated', 'anon')
           AND pg_catalog.current_setting('ideora.internal_conversation_mutation', TRUE) = 'true'
       ) THEN
        RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.idea_id IS DISTINCT FROM OLD.idea_id
       OR NEW.role_id IS DISTINCT FROM OLD.role_id
       OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
       OR NEW.recipient_id IS DISTINCT FROM OLD.recipient_id
       OR NEW.request_type IS DISTINCT FROM OLD.request_type
       OR NEW.purpose IS DISTINCT FROM OLD.purpose
       OR NEW.message IS DISTINCT FROM OLD.message
       OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Unauthorized: Collaboration request identity and message fields are immutable.'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status != 'pending'::public.request_status THEN
        RAISE EXCEPTION 'Invalid transition: Only pending collaboration requests can change status.';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_collaboration_request_fields() FROM PUBLIC;

-- Drop any UNIQUE or CASCADE FK constraint tying conversations strictly 1:1 to a single request
DO $$
DECLARE
    v_con_name TEXT;
    v_col_attnum SMALLINT;
BEGIN
    SELECT attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.conversations'::regclass
      AND attname = 'collaboration_request_id'
      AND NOT attisdropped;

    IF v_col_attnum IS NOT NULL THEN
        FOR v_con_name IN
            SELECT conname
            FROM pg_catalog.pg_constraint
            WHERE conrelid = 'public.conversations'::regclass
              AND contype IN ('u', 'f')
              AND conkey = ARRAY[v_col_attnum]
        LOOP
            EXECUTE pg_catalog.format(
                'ALTER TABLE public.conversations DROP CONSTRAINT IF EXISTS %I',
                v_con_name
            );
        END LOOP;
    END IF;
END $$;

ALTER TABLE public.conversations
    ALTER COLUMN collaboration_request_id DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint
        WHERE conrelid = 'public.conversations'::regclass
          AND conname = 'conversations_collaboration_request_id_fkey'
    ) THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_collaboration_request_id_fkey
            FOREIGN KEY (collaboration_request_id)
            REFERENCES public.collaboration_requests(id)
            ON DELETE SET NULL;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 4. DETERMINISTIC CONSOLIDATION OF DUPLICATE ROOMS UNDER TABLE LOCK
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_moved_count INTEGER;
BEGIN
    LOCK TABLE public.conversations, public.messages, public.collaboration_requests
        IN SHARE ROW EXCLUSIVE MODE;

    PERFORM pg_catalog.set_config('ideora.internal_message_mutation', 'true', TRUE);
    PERFORM pg_catalog.set_config('ideora.internal_conversation_mutation', 'true', TRUE);

    CREATE TEMP TABLE tmp_conv_consolidation ON COMMIT DROP AS
    WITH msg_stats AS (
        SELECT
            m.conversation_id,
            COUNT(*)::INTEGER AS msg_count,
            MAX(m.created_at) AS max_msg_created_at
        FROM public.messages m
        GROUP BY m.conversation_id
    ),
    ranked AS (
        SELECT
            c.id AS conversation_id,
            LEAST(c.creator_id, c.requester_id) AS pair_low,
            GREATEST(c.creator_id, c.requester_id) AS pair_high,
            c.collaboration_request_id,
            c.idea_id,
            c.creator_id,
            c.requester_id,
            c.created_at,
            c.updated_at,
            c.last_message_at,
            COALESCE(ms.msg_count, 0) AS msg_count,
            ROW_NUMBER() OVER (
                PARTITION BY LEAST(c.creator_id, c.requester_id), GREATEST(c.creator_id, c.requester_id)
                ORDER BY
                    CASE cr.status
                        WHEN 'accepted'::public.request_status THEN 2
                        WHEN 'pending'::public.request_status THEN 1
                        ELSE 0
                    END DESC,
                    COALESCE(ms.msg_count, 0) DESC,
                    COALESCE(ms.max_msg_created_at, c.last_message_at) DESC,
                    c.created_at ASC,
                    c.id ASC
            ) AS rn,
            FIRST_VALUE(c.id) OVER (
                PARTITION BY LEAST(c.creator_id, c.requester_id), GREATEST(c.creator_id, c.requester_id)
                ORDER BY
                    CASE cr.status
                        WHEN 'accepted'::public.request_status THEN 2
                        WHEN 'pending'::public.request_status THEN 1
                        ELSE 0
                    END DESC,
                    COALESCE(ms.msg_count, 0) DESC,
                    COALESCE(ms.max_msg_created_at, c.last_message_at) DESC,
                    c.created_at ASC,
                    c.id ASC
            ) AS canonical_id
        FROM public.conversations c
        LEFT JOIN public.collaboration_requests cr ON cr.id = c.collaboration_request_id
        LEFT JOIN msg_stats ms ON ms.conversation_id = c.id
    )
    SELECT
        r.*,
        canon.collaboration_request_id AS canon_prev_req_id,
        canon.idea_id AS canon_prev_idea_id,
        canon.created_at AS canon_prev_created_at,
        canon.last_message_at AS canon_prev_last_message_at
    FROM ranked r
    JOIN ranked canon
      ON canon.conversation_id = r.canonical_id
     AND canon.rn = 1;

    -- 4A. Record original room metadata for duplicate rows before merging
    INSERT INTO public.conversation_merge_archive (
        merged_conversation_id,
        canonical_conversation_id,
        original_collaboration_request_id,
        original_idea_id,
        original_creator_id,
        original_requester_id,
        original_created_at,
        original_updated_at,
        original_last_message_at,
        canonical_prev_collaboration_request_id,
        canonical_prev_idea_id,
        canonical_prev_created_at,
        canonical_prev_last_message_at,
        moved_message_count
    )
    SELECT
        t.conversation_id,
        t.canonical_id,
        t.collaboration_request_id,
        t.idea_id,
        t.creator_id,
        t.requester_id,
        t.created_at,
        t.updated_at,
        t.last_message_at,
        t.canon_prev_req_id,
        t.canon_prev_idea_id,
        t.canon_prev_created_at,
        t.canon_prev_last_message_at,
        t.msg_count
    FROM tmp_conv_consolidation t
    WHERE t.rn > 1
    ON CONFLICT (merged_conversation_id) DO NOTHING;

    -- 4B. Record message-level mapping before reassigning messages
    INSERT INTO public.conversation_merge_message_map (
        message_id,
        previous_conversation_id,
        canonical_conversation_id
    )
    SELECT
        m.id,
        m.conversation_id,
        t.canonical_id
    FROM public.messages m
    JOIN tmp_conv_consolidation t
      ON t.conversation_id = m.conversation_id
    WHERE t.rn > 1
    ON CONFLICT (message_id) DO NOTHING;

    -- 4C. Move all historical messages cleanly into the canonical conversation
    UPDATE public.messages m
    SET conversation_id = t.canonical_id
    FROM tmp_conv_consolidation t
    WHERE m.conversation_id = t.conversation_id
      AND t.rn > 1;

    GET DIAGNOSTICS v_moved_count = ROW_COUNT;

    -- 4D. Update canonical conversation timestamps to encompass the full pair timeline
    UPDATE public.conversations c
    SET
        created_at = agg.min_created_at,
        last_message_at = GREATEST(
            agg.max_last_message_at,
            COALESCE((SELECT MAX(m.created_at) FROM public.messages m WHERE m.conversation_id = c.id), agg.max_last_message_at)
        ),
        updated_at = pg_catalog.now()
    FROM (
        SELECT
            canonical_id,
            MIN(created_at) AS min_created_at,
            MAX(last_message_at) AS max_last_message_at
        FROM tmp_conv_consolidation
        GROUP BY canonical_id
    ) agg
    WHERE c.id = agg.canonical_id;

    -- 4E. Re-point any message email throttles referencing a duplicate room (if table exists)
    IF to_regclass('public.message_email_throttles') IS NOT NULL THEN
        UPDATE public.message_email_throttles met
        SET conversation_id = t.canonical_id
        FROM tmp_conv_consolidation t
        WHERE met.conversation_id = t.conversation_id
          AND t.rn > 1;
    END IF;

    -- 4F. Delete merged duplicate conversation rows (messages & throttles already moved)
    DELETE FROM public.conversations c
    USING tmp_conv_consolidation t
    WHERE c.id = t.conversation_id
      AND t.rn > 1;

    -- 4G. Link every collaboration_request whose unordered participant pair has a canonical room
    UPDATE public.collaboration_requests cr
    SET conversation_id = c.id
    FROM (
        SELECT
            cr2.id AS request_id,
            LEAST(
                cr2.requester_id,
                CASE
                    WHEN cr2.request_type = 'role_invite' THEN cr2.recipient_id
                    ELSE COALESCE(i2.creator_id, cr2.recipient_id)
                END
            ) AS pair_low,
            GREATEST(
                cr2.requester_id,
                CASE
                    WHEN cr2.request_type = 'role_invite' THEN cr2.recipient_id
                    ELSE COALESCE(i2.creator_id, cr2.recipient_id)
                END
            ) AS pair_high
        FROM public.collaboration_requests cr2
        LEFT JOIN public.ideas i2 ON i2.id = cr2.idea_id
    ) req_pair
    JOIN public.conversations c
      ON LEAST(c.creator_id, c.requester_id) = req_pair.pair_low
     AND GREATEST(c.creator_id, c.requester_id) = req_pair.pair_high
    WHERE cr.id = req_pair.request_id
      AND cr.conversation_id IS DISTINCT FROM c.id;

    -- 4H. Set canonical summary context (collaboration_request_id / idea_id) to best linked request
    UPDATE public.conversations c
    SET
        collaboration_request_id = best.request_id,
        idea_id = best.idea_id
    FROM (
        SELECT DISTINCT ON (cr.conversation_id)
            cr.conversation_id,
            cr.id AS request_id,
            cr.idea_id
        FROM public.collaboration_requests cr
        WHERE cr.conversation_id IS NOT NULL
        ORDER BY
            cr.conversation_id,
            CASE cr.status
                WHEN 'accepted'::public.request_status THEN 3
                WHEN 'pending'::public.request_status THEN 2
                ELSE 1
            END DESC,
            CASE WHEN cr.idea_id IS NOT NULL THEN 1 ELSE 0 END DESC,
            cr.created_at DESC,
            cr.id DESC
    ) best
    WHERE c.id = best.conversation_id
      AND (
          c.collaboration_request_id IS DISTINCT FROM best.request_id
          OR c.idea_id IS DISTINCT FROM best.idea_id
      );

    IF v_moved_count > 0 THEN
        INSERT INTO public.admin_audit_logs (
            actor_type, admin_id, action, target_type, target_id, previous_values, new_values, reason
        ) VALUES (
            'system',
            NULL,
            'conversations_consolidated',
            'conversation',
            NULL,
            NULL,
            pg_catalog.jsonb_build_object(
                'merged_rooms', (SELECT COUNT(*) FROM tmp_conv_consolidation WHERE rn > 1),
                'moved_messages', v_moved_count
            ),
            'Consolidated duplicate 1:1 conversations into one canonical thread per participant pair'
        );
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 5. ENFORCE ONE CONVERSATION PER UNORDERED PARTICIPANT PAIR
-- ------------------------------------------------------------------------------
ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS participant_low UUID GENERATED ALWAYS AS (LEAST(creator_id, requester_id)) STORED,
    ADD COLUMN IF NOT EXISTS participant_high UUID GENERATED ALWAYS AS (GREATEST(creator_id, requester_id)) STORED;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint
        WHERE conrelid = 'public.conversations'::regclass
          AND conname = 'uq_conversations_participant_pair'
    ) THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT uq_conversations_participant_pair UNIQUE (participant_low, participant_high);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_conversations_participants_pair
    ON public.conversations(participant_low, participant_high);

-- ------------------------------------------------------------------------------
-- 6. ACTIVE COLLABORATION CHECKER, RLS POLICIES & MESSAGING RPCS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.conversation_has_active_collaboration(
    p_conversation_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.conversations c
        JOIN public.collaboration_requests cr
          ON (
              cr.conversation_id = c.id
              OR cr.id = c.collaboration_request_id
              OR (
                  LEAST(
                      cr.requester_id,
                      CASE
                          WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                          ELSE COALESCE(
                              (SELECT i.creator_id FROM public.ideas i WHERE i.id = cr.idea_id),
                              cr.recipient_id
                          )
                      END
                  ) = c.participant_low
                  AND GREATEST(
                      cr.requester_id,
                      CASE
                          WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                          ELSE COALESCE(
                              (SELECT i.creator_id FROM public.ideas i WHERE i.id = cr.idea_id),
                              cr.recipient_id
                          )
                      END
                  ) = c.participant_high
              )
          )
        WHERE c.id = p_conversation_id
          AND cr.status IN ('pending'::public.request_status, 'accepted'::public.request_status)
    );
$$;

REVOKE ALL ON FUNCTION public.conversation_has_active_collaboration(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.conversation_has_active_collaboration(UUID) TO authenticated;

-- Refresh INSERT policies on conversations and messages to use pair-aware active check
DROP POLICY IF EXISTS "Participants can create conversations" ON public.conversations;
CREATE POLICY "Participants can create conversations"
    ON public.conversations FOR INSERT
    TO authenticated
    WITH CHECK (
        public.is_active_user()
        AND creator_id != requester_id
        AND (auth.uid() = creator_id OR auth.uid() = requester_id)
        AND EXISTS (
            SELECT 1
            FROM public.collaboration_requests cr
            LEFT JOIN public.ideas i ON i.id = cr.idea_id
            WHERE cr.id = conversations.collaboration_request_id
              AND cr.status IN ('pending'::public.request_status, 'accepted'::public.request_status)
              AND (
                  (cr.requester_id = conversations.requester_id
                   AND CASE WHEN cr.request_type = 'role_invite' THEN cr.recipient_id ELSE COALESCE(i.creator_id, cr.recipient_id) END = conversations.creator_id)
                  OR
                  (cr.requester_id = conversations.creator_id
                   AND CASE WHEN cr.request_type = 'role_invite' THEN cr.recipient_id ELSE COALESCE(i.creator_id, cr.recipient_id) END = conversations.requester_id)
              )
        )
    );

DROP POLICY IF EXISTS "Participants can send messages to active conversations" ON public.messages;
CREATE POLICY "Participants can send messages to active conversations"
    ON public.messages FOR INSERT
    TO authenticated
    WITH CHECK (
        public.is_active_user()
        AND sender_id = auth.uid()
        AND EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND (c.creator_id = auth.uid() OR c.requester_id = auth.uid())
              AND public.conversation_has_active_collaboration(c.id)
        )
    );

-- Keep SELECT / UPDATE policies enforcing is_active_user() + participant membership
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
            SELECT 1
            FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND (c.creator_id = auth.uid() OR c.requester_id = auth.uid())
        )
    );

DROP POLICY IF EXISTS "Participants can update conversations" ON public.conversations;
CREATE POLICY "Participants can update conversations"
    ON public.conversations FOR UPDATE
    TO authenticated
    USING (
        public.is_active_user()
        AND (auth.uid() = creator_id OR auth.uid() = requester_id)
    )
    WITH CHECK (
        public.is_active_user()
        AND (auth.uid() = creator_id OR auth.uid() = requester_id)
    );

DROP POLICY IF EXISTS "Recipients can update message read status" ON public.messages;
CREATE POLICY "Recipients can update message read status"
    ON public.messages FOR UPDATE
    TO authenticated
    USING (
        public.is_active_user()
        AND sender_id != auth.uid()
        AND EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND (c.creator_id = auth.uid() OR c.requester_id = auth.uid())
        )
    )
    WITH CHECK (
        public.is_active_user()
        AND sender_id != auth.uid()
        AND EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND (c.creator_id = auth.uid() OR c.requester_id = auth.uid())
        )
    );

-- Update edit_message() so editing works whenever any pair request is active (not just one pointer)
CREATE OR REPLACE FUNCTION public.edit_message(p_message_id UUID, p_body TEXT)
RETURNS public.messages
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID;
    v_trimmed TEXT;
    v_msg RECORD;
    v_updated public.messages;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_active_user() THEN
        RAISE EXCEPTION 'Account is not active' USING ERRCODE = '42501';
    END IF;

    v_trimmed := pg_catalog.btrim(COALESCE(p_body, ''));
    IF pg_catalog.char_length(v_trimmed) = 0 THEN
        RAISE EXCEPTION 'Message cannot be empty' USING ERRCODE = '22023';
    END IF;

    IF pg_catalog.char_length(v_trimmed) > 5000 THEN
        RAISE EXCEPTION 'Message exceeds the 5,000 character limit' USING ERRCODE = '22023';
    END IF;

    SELECT
        m.id,
        m.conversation_id,
        m.sender_id,
        m.deleted_at,
        c.creator_id,
        c.requester_id
    INTO v_msg
    FROM public.messages m
    JOIN public.conversations c ON c.id = m.conversation_id
    WHERE m.id = p_message_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Message not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_user_id != v_msg.creator_id AND v_user_id != v_msg.requester_id THEN
        RAISE EXCEPTION 'Unauthorized: you are not a participant in this conversation'
            USING ERRCODE = '42501';
    END IF;

    IF v_msg.sender_id != v_user_id THEN
        RAISE EXCEPTION 'Unauthorized: you can only edit messages you sent'
            USING ERRCODE = '42501';
    END IF;

    IF v_msg.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot edit a deleted message' USING ERRCODE = 'P0001';
    END IF;

    IF NOT public.conversation_has_active_collaboration(v_msg.conversation_id) THEN
        RAISE EXCEPTION 'Cannot edit messages when no active collaboration exists for this conversation'
            USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.set_config('ideora.internal_message_mutation', 'true', TRUE);

    UPDATE public.messages
    SET body = v_trimmed,
        edited_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_message_id
    RETURNING * INTO v_updated;

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.edit_message(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.edit_message(UUID, TEXT) TO authenticated;

-- Concurrently safe 1:1 conversation resolution per unordered user pair
CREATE OR REPLACE FUNCTION public.get_or_create_conversation(
    p_request_id UUID
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID;
    v_req RECORD;
    v_conv public.conversations;
    v_pair_low UUID;
    v_pair_high UUID;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_active_user() THEN
        RAISE EXCEPTION 'Account is suspended or banned' USING ERRCODE = '42501';
    END IF;

    SELECT
        cr.id,
        cr.idea_id,
        cr.requester_id,
        cr.status,
        cr.conversation_id,
        CASE
            WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
            ELSE COALESCE(i.creator_id, cr.recipient_id)
        END AS target_recipient_id
    INTO v_req
    FROM public.collaboration_requests cr
    LEFT JOIN public.ideas i ON i.id = cr.idea_id
    WHERE cr.id = p_request_id;

    IF NOT FOUND OR v_req.target_recipient_id IS NULL THEN
        RAISE EXCEPTION 'Collaboration request not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_user_id != v_req.requester_id AND v_user_id != v_req.target_recipient_id THEN
        RAISE EXCEPTION 'Unauthorized: you are not a participant in this collaboration request'
            USING ERRCODE = '42501';
    END IF;

    IF v_req.status NOT IN ('pending'::public.request_status, 'accepted'::public.request_status) THEN
        RAISE EXCEPTION 'Cannot open conversation for % requests', v_req.status USING ERRCODE = 'P0001';
    END IF;

    v_pair_low := LEAST(v_req.requester_id, v_req.target_recipient_id);
    v_pair_high := GREATEST(v_req.requester_id, v_req.target_recipient_id);

    PERFORM pg_catalog.set_config('ideora.internal_conversation_mutation', 'true', TRUE);

    -- Upsert by unordered participant pair so concurrent calls converge on the exact same room
    INSERT INTO public.conversations (
        collaboration_request_id,
        idea_id,
        creator_id,
        requester_id,
        last_message_at
    )
    VALUES (
        v_req.id,
        v_req.idea_id,
        v_req.target_recipient_id,
        v_req.requester_id,
        pg_catalog.now()
    )
    ON CONFLICT (participant_low, participant_high) DO UPDATE
    SET
        collaboration_request_id = EXCLUDED.collaboration_request_id,
        idea_id = EXCLUDED.idea_id,
        updated_at = pg_catalog.now()
    RETURNING * INTO v_conv;

    -- Backfill this request (and any other unlinked pair requests) to point to the canonical room
    UPDATE public.collaboration_requests cr
    SET conversation_id = v_conv.id
    WHERE cr.conversation_id IS DISTINCT FROM v_conv.id
      AND (
          cr.id = v_req.id
          OR (
              LEAST(
                  cr.requester_id,
                  CASE
                      WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                      ELSE COALESCE(
                          (SELECT i2.creator_id FROM public.ideas i2 WHERE i2.id = cr.idea_id),
                          cr.recipient_id
                      )
                  END
              ) = v_pair_low
              AND GREATEST(
                  cr.requester_id,
                  CASE
                      WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                      ELSE COALESCE(
                          (SELECT i2.creator_id FROM public.ideas i2 WHERE i2.id = cr.idea_id),
                          cr.recipient_id
                      )
                  END
              ) = v_pair_high
          )
      );

    RETURN v_conv;
END;
$$;

REVOKE ALL ON FUNCTION public.get_or_create_conversation(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_or_create_conversation(UUID) TO authenticated;

-- Update handle_collaboration_request_workflow() to attach requests & upsert 1:1 conversations
CREATE OR REPLACE FUNCTION public.handle_collaboration_request_workflow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_idea_title TEXT;
    v_idea_creator UUID;
    v_target_recipient UUID;
    v_requester_name TEXT;
    v_recipient_name TEXT;
    v_role_title TEXT;
    v_filled_content TEXT;
    v_accepted_count INTEGER;
    v_notify_recipient UUID;
    v_notify_actor UUID;
    v_notify_title TEXT;
    v_notify_content TEXT;
    v_existing_conv_id UUID;
    v_pair_low UUID;
    v_pair_high UUID;
BEGIN
    SELECT full_name INTO v_requester_name FROM public.profiles WHERE id = NEW.requester_id;

    IF NEW.idea_id IS NOT NULL THEN
        SELECT title, creator_id INTO v_idea_title, v_idea_creator FROM public.ideas WHERE id = NEW.idea_id;
        v_target_recipient := CASE
            WHEN NEW.request_type = 'role_invite' THEN NEW.recipient_id
            ELSE COALESCE(v_idea_creator, NEW.recipient_id)
        END;
        IF NEW.role_id IS NOT NULL THEN
            SELECT role_title INTO v_role_title FROM public.idea_roles_needed WHERE id = NEW.role_id;
        END IF;
    ELSE
        v_target_recipient := NEW.recipient_id;
    END IF;

    SELECT full_name INTO v_recipient_name FROM public.profiles WHERE id = v_target_recipient;

    IF v_target_recipient IS NOT NULL THEN
        v_pair_low := LEAST(NEW.requester_id, v_target_recipient);
        v_pair_high := GREATEST(NEW.requester_id, v_target_recipient);

        SELECT id INTO v_existing_conv_id
        FROM public.conversations
        WHERE participant_low = v_pair_low
          AND participant_high = v_pair_high;
    END IF;

    IF (TG_OP = 'INSERT') THEN
        -- If these two users already share a 1:1 room, associate this request immediately
        IF v_existing_conv_id IS NOT NULL AND NEW.conversation_id IS DISTINCT FROM v_existing_conv_id THEN
            PERFORM pg_catalog.set_config('ideora.internal_conversation_mutation', 'true', TRUE);
            UPDATE public.collaboration_requests
            SET conversation_id = v_existing_conv_id
            WHERE id = NEW.id
              AND conversation_id IS DISTINCT FROM v_existing_conv_id;
        END IF;

        IF v_target_recipient IS NOT NULL THEN
            v_notify_title := CASE
                WHEN NEW.request_type = 'role_invite' THEN 'New Role Invitation'
                WHEN NEW.idea_id IS NOT NULL THEN 'New Collaboration Request'
                ELSE 'New Direct Collaboration Request'
            END;
            v_notify_content := CASE
                WHEN NEW.request_type = 'role_invite' THEN
                    COALESCE(v_requester_name, 'A project owner') || ' invited you to join "' ||
                    COALESCE(v_idea_title, 'an idea') || '"' ||
                    COALESCE(' as ' || v_role_title, '') || '.'
                WHEN NEW.idea_id IS NOT NULL THEN
                    COALESCE(v_requester_name, 'A builder') || ' requested to collaborate on "' ||
                    COALESCE(v_idea_title, 'your idea') || '"' ||
                    COALESCE(' as ' || v_role_title, '') || '.'
                ELSE
                    COALESCE(v_requester_name, 'A builder') || ' wants to collaborate with you (' ||
                    COALESCE(NEW.purpose, 'General Collaboration') || ').'
            END;

            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            )
            SELECT
                v_target_recipient,
                NEW.requester_id,
                NEW.idea_id,
                'collaboration_request',
                v_notify_title,
                v_notify_content
            WHERE NOT EXISTS (
                SELECT 1
                FROM public.notifications n
                WHERE n.recipient_id = v_target_recipient
                  AND n.actor_id = NEW.requester_id
                  AND n.idea_id IS NOT DISTINCT FROM NEW.idea_id
                  AND n.type = 'collaboration_request'::public.notification_type
                  AND n.content = v_notify_content
                  AND n.is_read = FALSE
            );
        END IF;
        RETURN NEW;
    END IF;

    IF (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
        IF (NEW.status = 'accepted'::public.request_status) THEN
            IF NEW.idea_id IS NOT NULL THEN
                IF NEW.role_id IS NOT NULL THEN
                    SELECT COUNT(*)::INTEGER
                    INTO v_accepted_count
                    FROM public.collaboration_requests
                    WHERE role_id = NEW.role_id
                      AND status = 'accepted'::public.request_status;

                    UPDATE public.idea_roles_needed
                    SET spots_filled = LEAST(spots_available, GREATEST(spots_filled, v_accepted_count))
                    WHERE id = NEW.role_id;
                END IF;

                UPDATE public.ideas
                SET collaborators_count = collaborators_count + 1
                WHERE id = NEW.idea_id;
            END IF;

            v_notify_recipient := NEW.requester_id;
            v_notify_actor := v_target_recipient;
            v_notify_title := CASE
                WHEN NEW.request_type = 'role_invite' THEN 'Role Invitation Accepted!'
                ELSE 'Collaboration Request Accepted!'
            END;
            v_notify_content := CASE
                WHEN NEW.request_type = 'role_invite' THEN
                    COALESCE(v_recipient_name, 'A builder') || ' accepted your invitation to join "' ||
                    COALESCE(v_idea_title, 'your idea') || '"' ||
                    COALESCE(' as ' || v_role_title, '') || '!'
                WHEN NEW.idea_id IS NOT NULL THEN
                    'Your application for ' || COALESCE(v_role_title, 'collaboration') ||
                    ' on "' || COALESCE(v_idea_title, 'an idea') || '" has been accepted!'
                ELSE
                    COALESCE(v_recipient_name, 'A builder') || ' accepted your collaboration request! Open Messages to start chatting.'
            END;

            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            )
            SELECT
                v_notify_recipient,
                v_notify_actor,
                NEW.idea_id,
                'request_accepted',
                v_notify_title,
                v_notify_content
            WHERE NOT EXISTS (
                SELECT 1
                FROM public.notifications n
                WHERE n.recipient_id = v_notify_recipient
                  AND n.actor_id = v_notify_actor
                  AND n.idea_id IS NOT DISTINCT FROM NEW.idea_id
                  AND n.type = 'request_accepted'::public.notification_type
                  AND n.content = v_notify_content
            );

            -- Upsert ONE canonical 1:1 conversation per unordered participant pair
            IF v_target_recipient IS NOT NULL THEN
                PERFORM pg_catalog.set_config('ideora.internal_conversation_mutation', 'true', TRUE);

                INSERT INTO public.conversations (
                    collaboration_request_id,
                    idea_id,
                    creator_id,
                    requester_id,
                    last_message_at
                )
                VALUES (
                    NEW.id,
                    NEW.idea_id,
                    v_target_recipient,
                    NEW.requester_id,
                    pg_catalog.now()
                )
                ON CONFLICT (participant_low, participant_high) DO UPDATE
                SET
                    collaboration_request_id = EXCLUDED.collaboration_request_id,
                    idea_id = COALESCE(EXCLUDED.idea_id, public.conversations.idea_id),
                    updated_at = pg_catalog.now()
                RETURNING id INTO v_existing_conv_id;

                UPDATE public.collaboration_requests
                SET conversation_id = v_existing_conv_id
                WHERE id = NEW.id
                  AND conversation_id IS DISTINCT FROM v_existing_conv_id;
            END IF;

        ELSIF (NEW.status = 'declined'::public.request_status) THEN
            v_notify_recipient := NEW.requester_id;
            v_notify_actor := v_target_recipient;
            v_notify_title := CASE
                WHEN NEW.request_type = 'role_invite' THEN 'Role Invitation Update'
                ELSE 'Collaboration Request Update'
            END;
            v_notify_content := CASE
                WHEN NEW.request_type = 'role_invite' THEN
                    COALESCE(v_recipient_name, 'A builder') || ' declined your invitation to join "' ||
                    COALESCE(v_idea_title, 'your idea') || '"' ||
                    COALESCE(' as ' || v_role_title, '') || ' at this time.'
                WHEN NEW.idea_id IS NOT NULL THEN
                    'Your request to join "' || COALESCE(v_idea_title, 'an idea') || '"' ||
                    COALESCE(' as ' || v_role_title, '') || ' was not selected at this time.'
                ELSE
                    COALESCE(v_recipient_name, 'A builder') || ' declined your collaboration request at this time.'
            END;

            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            )
            SELECT
                v_notify_recipient,
                v_notify_actor,
                NEW.idea_id,
                'request_declined',
                v_notify_title,
                v_notify_content
            WHERE NOT EXISTS (
                SELECT 1
                FROM public.notifications n
                WHERE n.recipient_id = v_notify_recipient
                  AND n.actor_id = v_notify_actor
                  AND n.idea_id IS NOT DISTINCT FROM NEW.idea_id
                  AND n.type = 'request_declined'::public.notification_type
                  AND n.content = v_notify_content
            );

        ELSIF (NEW.status = 'role_filled'::public.request_status) THEN
            v_notify_recipient := CASE
                WHEN NEW.request_type = 'role_invite' THEN NEW.recipient_id
                ELSE NEW.requester_id
            END;
            v_filled_content :=
                'The ' || COALESCE(v_role_title, 'open') || ' position on ' ||
                COALESCE(v_idea_title, 'this project') ||
                ' has been filled. Thank you for your interest in the project. This role is no longer accepting applications.';

            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                idea_id,
                type,
                title,
                content
            )
            SELECT
                v_notify_recipient,
                COALESCE(v_idea_creator, v_target_recipient),
                NEW.idea_id,
                'role_filled'::public.notification_type,
                'This role has been filled',
                v_filled_content
            WHERE NOT EXISTS (
                SELECT 1
                FROM public.notifications n
                WHERE n.recipient_id = v_notify_recipient
                  AND n.idea_id IS NOT DISTINCT FROM NEW.idea_id
                  AND n.type = 'role_filled'::public.notification_type
                  AND n.content = v_filled_content
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_collaboration_request_workflow() FROM PUBLIC;

-- Fix handle_new_message() so general collaborations (idea_id IS NULL) also update
-- conversations.last_message_at and emit new_message notifications cleanly
CREATE OR REPLACE FUNCTION public.handle_new_message()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_conv RECORD;
    v_recipient_id UUID;
    v_sender_name TEXT;
    v_preview TEXT;
BEGIN
    SELECT
        c.creator_id,
        c.requester_id,
        c.idea_id,
        i.title AS idea_title,
        p.full_name,
        p.username
    INTO v_conv
    FROM public.conversations c
    LEFT JOIN public.ideas i ON i.id = c.idea_id
    JOIN public.profiles p ON p.id = NEW.sender_id
    WHERE c.id = NEW.conversation_id;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF NEW.sender_id = v_conv.creator_id THEN
        v_recipient_id := v_conv.requester_id;
    ELSE
        v_recipient_id := v_conv.creator_id;
    END IF;

    PERFORM pg_catalog.set_config('ideora.internal_conversation_mutation', 'true', TRUE);

    UPDATE public.conversations
    SET last_message_at = NEW.created_at,
        updated_at = pg_catalog.now()
    WHERE id = NEW.conversation_id;

    v_sender_name := COALESCE(NULLIF(pg_catalog.btrim(v_conv.full_name), ''), v_conv.username, 'Collaborator');
    v_preview := pg_catalog.left(NEW.body, 80);
    IF pg_catalog.char_length(NEW.body) > 80 THEN
        v_preview := v_preview || '...';
    END IF;

    INSERT INTO public.notifications (
        recipient_id,
        actor_id,
        idea_id,
        type,
        title,
        content
    )
    VALUES (
        v_recipient_id,
        NEW.sender_id,
        v_conv.idea_id,
        'new_message',
        'Message from ' || v_sender_name,
        v_preview
    );

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_message() FROM PUBLIC;

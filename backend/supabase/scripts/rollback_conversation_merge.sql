-- ==============================================================================
-- IDEORA: Transactional Rollback Script for 1:1 Conversation Consolidation
-- Script: backend/supabase/scripts/rollback_conversation_merge.sql
--
-- Restores merged duplicate `public.conversations` rows, moves every reassigned
-- `public.messages.conversation_id` back to its `previous_conversation_id`,
-- restores canonical room timestamps/pointers, and drops the unordered-pair
-- uniqueness constraint/archive artifacts introduced by Migration 20261209000035.
--
-- Note: Only run if rolling back Migration 20261209000035 before dropping
-- `public.conversation_merge_archive` and `public.conversation_merge_message_map`.
-- ==============================================================================

BEGIN;

LOCK TABLE public.conversations, public.messages, public.collaboration_requests
    IN SHARE ROW EXCLUSIVE MODE;

SELECT pg_catalog.set_config('ideora.internal_message_mutation', 'true', TRUE);
SELECT pg_catalog.set_config('ideora.internal_conversation_mutation', 'true', TRUE);

-- 1. Drop unordered participant pair uniqueness before re-inserting merged rooms
ALTER TABLE public.conversations
    DROP CONSTRAINT IF EXISTS uq_conversations_participant_pair;

DROP INDEX IF EXISTS public.idx_conversations_participants_pair;

ALTER TABLE public.conversations
    DROP COLUMN IF EXISTS participant_low,
    DROP COLUMN IF EXISTS participant_high;

-- 2. Re-insert archived duplicate conversations with their exact original UUIDs & timestamps
INSERT INTO public.conversations (
    id,
    collaboration_request_id,
    idea_id,
    creator_id,
    requester_id,
    created_at,
    updated_at,
    last_message_at
)
SELECT
    a.merged_conversation_id,
    a.original_collaboration_request_id,
    a.original_idea_id,
    a.original_creator_id,
    a.original_requester_id,
    a.original_created_at,
    a.original_updated_at,
    a.original_last_message_at
FROM public.conversation_merge_archive a
ON CONFLICT (id) DO NOTHING;

-- 3. Restore canonical conversation timestamps and request/idea pointers
UPDATE public.conversations c
SET
    collaboration_request_id = sub.canonical_prev_collaboration_request_id,
    idea_id = sub.canonical_prev_idea_id,
    created_at = sub.canonical_prev_created_at,
    last_message_at = sub.canonical_prev_last_message_at,
    updated_at = pg_catalog.now()
FROM (
    SELECT DISTINCT ON (canonical_conversation_id)
        canonical_conversation_id,
        canonical_prev_collaboration_request_id,
        canonical_prev_idea_id,
        canonical_prev_created_at,
        canonical_prev_last_message_at
    FROM public.conversation_merge_archive
    ORDER BY canonical_conversation_id, merged_at ASC
) sub
WHERE c.id = sub.canonical_conversation_id;

-- 4. Restore moved messages back to their original conversation_id
UPDATE public.messages m
SET
    conversation_id = map.previous_conversation_id
FROM public.conversation_merge_message_map map
WHERE m.id = map.message_id;

-- 5. Detach and drop collaboration_requests.conversation_id
DROP INDEX IF EXISTS public.idx_collaboration_requests_conversation_id;
ALTER TABLE public.collaboration_requests
    DROP COLUMN IF EXISTS conversation_id;

-- 6. Clear message_email_throttles foreign keys if 036 was not yet rolled back
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'conversations'
          AND column_name = 'collaboration_request_id'
    ) THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.conversations WHERE collaboration_request_id IS NULL
        ) THEN
            ALTER TABLE public.conversations
                ALTER COLUMN collaboration_request_id SET NOT NULL;
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conrelid = 'public.conversations'::regclass
              AND contype = 'u'
              AND conname = 'conversations_collaboration_request_id_key'
        ) THEN
            ALTER TABLE public.conversations
                ADD CONSTRAINT conversations_collaboration_request_id_key UNIQUE (collaboration_request_id);
        END IF;
    END IF;
END $$;

COMMIT;

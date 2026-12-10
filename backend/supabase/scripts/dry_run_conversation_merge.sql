-- ==============================================================================
-- IDEORA: Dry-Run Audit for 1:1 Conversation Consolidation
-- Script: backend/supabase/scripts/dry_run_conversation_merge.sql
--
-- Strictly READ-ONLY (SELECT / CTEs only — performs zero mutations).
-- Run in Supabase SQL Editor prior to applying Migration 20261209000035 to
-- inspect duplicate rooms, affected messages, dependent records, and the exact
-- deterministic canonical room selected for each unordered participant pair.
-- Note: Deliberately excludes private message body text.
-- ==============================================================================

-- 1. Summary totals & impact assessment
WITH req_participants AS (
    SELECT
        cr.id,
        cr.status,
        cr.request_type,
        cr.idea_id,
        cr.purpose,
        cr.created_at,
        LEAST(
            cr.requester_id,
            CASE
                WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                ELSE COALESCE(i.creator_id, cr.recipient_id)
            END
        ) AS pair_low,
        GREATEST(
            cr.requester_id,
            CASE
                WHEN cr.request_type = 'role_invite' THEN cr.recipient_id
                ELSE COALESCE(i.creator_id, cr.recipient_id)
            END
        ) AS pair_high
    FROM public.collaboration_requests cr
    LEFT JOIN public.ideas i ON i.id = cr.idea_id
),
msg_stats AS (
    SELECT
        m.conversation_id,
        COUNT(*)::INTEGER AS msg_count,
        COUNT(*) FILTER (WHERE m.read_at IS NULL)::INTEGER AS unread_count,
        COUNT(*) FILTER (WHERE m.edited_at IS NOT NULL)::INTEGER AS edited_count,
        COUNT(*) FILTER (WHERE m.deleted_at IS NOT NULL)::INTEGER AS deleted_count,
        MIN(m.created_at) AS min_msg_created_at,
        MAX(m.created_at) AS max_msg_created_at
    FROM public.messages m
    GROUP BY m.conversation_id
),
ranked_rooms AS (
    SELECT
        c.id AS conversation_id,
        LEAST(c.creator_id, c.requester_id) AS pair_low,
        GREATEST(c.creator_id, c.requester_id) AS pair_high,
        c.creator_id,
        c.requester_id,
        c.collaboration_request_id,
        c.idea_id,
        c.created_at,
        c.last_message_at,
        cr.status AS request_status,
        COALESCE(ms.msg_count, 0) AS msg_count,
        COALESCE(ms.unread_count, 0) AS unread_count,
        COALESCE(ms.edited_count, 0) AS edited_count,
        COALESCE(ms.deleted_count, 0) AS deleted_count,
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
        ) AS room_rank
    FROM public.conversations c
    LEFT JOIN public.collaboration_requests cr ON cr.id = c.collaboration_request_id
    LEFT JOIN msg_stats ms ON ms.conversation_id = c.id
),
pair_groups AS (
    SELECT
        pair_low,
        pair_high,
        COUNT(*) AS room_count
    FROM ranked_rooms
    GROUP BY pair_low, pair_high
),
merged_rooms AS (
    SELECT rr.*
    FROM ranked_rooms rr
    WHERE rr.room_rank > 1
)
SELECT
    (SELECT COUNT(*) FROM public.conversations) AS total_conversations,
    (SELECT COUNT(*) FROM pair_groups) AS distinct_participant_pairs,
    (SELECT COUNT(*) FROM pair_groups WHERE room_count > 1) AS duplicate_pairs,
    (SELECT COUNT(*) FROM merged_rooms) AS duplicate_rooms_to_merge,
    COALESCE((SELECT SUM(msg_count) FROM merged_rooms), 0) AS messages_to_reassign,
    (
        SELECT COUNT(*)
        FROM req_participants rp
        JOIN pair_groups pg
          ON pg.pair_low = rp.pair_low
         AND pg.pair_high = rp.pair_high
    ) AS dependent_collaboration_requests_to_link,
    0 AS project_members_affected,
    (
        SELECT COUNT(*)
        FROM public.reports r
        JOIN merged_rooms mr ON mr.conversation_id = r.target_id
    ) AS reports_targeting_merged_conversations;

-- 2. Detailed plan per unordered participant pair (highlighting duplicate pairs first)
WITH msg_stats AS (
    SELECT
        m.conversation_id,
        COUNT(*)::INTEGER AS msg_count,
        COUNT(*) FILTER (WHERE m.read_at IS NULL)::INTEGER AS unread_count,
        COUNT(*) FILTER (WHERE m.edited_at IS NOT NULL)::INTEGER AS edited_count,
        COUNT(*) FILTER (WHERE m.deleted_at IS NOT NULL)::INTEGER AS deleted_count,
        MAX(m.created_at) AS max_msg_created_at
    FROM public.messages m
    GROUP BY m.conversation_id
),
ranked_rooms AS (
    SELECT
        c.id AS conversation_id,
        LEAST(c.creator_id, c.requester_id) AS pair_low,
        GREATEST(c.creator_id, c.requester_id) AS pair_high,
        c.creator_id,
        c.requester_id,
        c.collaboration_request_id,
        c.idea_id,
        c.created_at,
        c.last_message_at,
        cr.status AS request_status,
        cr.request_type,
        cr.purpose,
        COALESCE(ms.msg_count, 0) AS msg_count,
        COALESCE(ms.unread_count, 0) AS unread_count,
        COALESCE(ms.edited_count, 0) AS edited_count,
        COALESCE(ms.deleted_count, 0) AS deleted_count,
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
        ) AS room_rank,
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
        ) AS expected_canonical_conversation_id,
        COUNT(*) OVER (
            PARTITION BY LEAST(c.creator_id, c.requester_id), GREATEST(c.creator_id, c.requester_id)
        ) AS pair_room_count
    FROM public.conversations c
    LEFT JOIN public.collaboration_requests cr ON cr.id = c.collaboration_request_id
    LEFT JOIN msg_stats ms ON ms.conversation_id = c.id
)
SELECT
    p_low.username AS participant_low_username,
    p_high.username AS participant_high_username,
    rr.pair_room_count,
    CASE WHEN rr.room_rank = 1 THEN 'KEEP_CANONICAL' ELSE 'MERGE_INTO_CANONICAL' END AS action,
    rr.conversation_id,
    rr.expected_canonical_conversation_id,
    rr.collaboration_request_id,
    rr.request_status,
    rr.request_type,
    i.title AS idea_title,
    rr.purpose,
    rr.msg_count,
    rr.unread_count,
    rr.edited_count,
    rr.deleted_count,
    rr.created_at,
    rr.last_message_at
FROM ranked_rooms rr
JOIN public.profiles p_low ON p_low.id = rr.pair_low
JOIN public.profiles p_high ON p_high.id = rr.pair_high
LEFT JOIN public.ideas i ON i.id = rr.idea_id
ORDER BY
    (rr.pair_room_count > 1) DESC,
    rr.pair_low,
    rr.pair_high,
    rr.room_rank ASC;

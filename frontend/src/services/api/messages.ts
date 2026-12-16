import { supabase } from '@/services/supabase/client';
import type { Conversation, ConversationLinkedRequest, Message } from '@/types';

const CONVERSATION_SELECT_MULTI = `
  *,
  idea:ideas(id, title, slug, summary, category, status),
  creator:profiles!conversations_creator_id_fkey(*),
  requester:profiles!conversations_requester_id_fkey(*),
  collaboration_request:collaboration_requests!conversations_collaboration_request_id_fkey(
    id,
    status,
    message,
    role_id,
    request_type,
    purpose,
    requester_id,
    recipient_id,
    created_at,
    role:idea_roles_needed(id, role_title, category, spots_available)
  ),
  collaboration_requests:collaboration_requests!collaboration_requests_conversation_id_fkey(
    id,
    status,
    message,
    role_id,
    request_type,
    purpose,
    idea_id,
    requester_id,
    recipient_id,
    created_at,
    idea:ideas(id, title, slug, summary, category, status),
    role:idea_roles_needed(id, role_title, category, spots_available)
  )
`;

const CONVERSATION_SELECT_LEGACY = `
  *,
  idea:ideas(id, title, slug, summary, category, status),
  creator:profiles!conversations_creator_id_fkey(*),
  requester:profiles!conversations_requester_id_fkey(*),
  collaboration_request:collaboration_requests(
    id,
    status,
    message,
    role_id,
    request_type,
    purpose,
    requester_id,
    recipient_id,
    created_at,
    role:idea_roles_needed(id, role_title, category, spots_available)
  )
`;

export function getConversationCollaborations(
  conv: Conversation
): ConversationLinkedRequest[] {
  const list = Array.isArray(conv.collaboration_requests)
    ? [...conv.collaboration_requests]
    : [];

  if (conv.collaboration_request) {
    const exists = list.some((r) => r.id === conv.collaboration_request?.id);
    if (!exists) {
      list.push({
        id: conv.collaboration_request.id,
        status: conv.collaboration_request.status,
        message: conv.collaboration_request.message,
        role_id: conv.collaboration_request.role_id,
        request_type: conv.collaboration_request.request_type,
        purpose: conv.collaboration_request.purpose,
        idea_id: conv.idea_id ?? conv.idea?.id ?? null,
        requester_id: conv.collaboration_request.requester_id ?? conv.requester_id,
        recipient_id: conv.collaboration_request.recipient_id ?? conv.creator_id,
        created_at: conv.collaboration_request.created_at ?? conv.created_at,
        idea: conv.idea ?? null,
        role: conv.collaboration_request.role ?? null,
      });
    }
  }

  return list.sort((a, b) => {
    const rank = (s: string) => (s === 'accepted' ? 2 : s === 'pending' ? 1 : 0);
    const diff = rank(b.status) - rank(a.status);
    if (diff !== 0) return diff;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });
}

export function hasActiveCollaborationInConversation(conv: Conversation): boolean {
  const linked = getConversationCollaborations(conv);
  if (linked.length === 0) return true;
  return linked.some((r) => r.status === 'pending' || r.status === 'accepted');
}

function isMissingRelationshipError(err: { message?: string; code?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === 'PGRST200' ||
    /relationship|schema cache|collaboration_requests_conversation_id_fkey/i.test(
      err.message || ''
    )
  );
}

/**
 * Fetch all conversations for the authenticated user, ordered by last activity.
 * Includes Idea, Creator profile, Requester profile, and Collaboration Request context.
 */
export async function fetchUserConversations(): Promise<{
  data: Conversation[] | null;
  error: Error | null;
}> {
  try {
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('You must be signed in to access messages');
    }

    // Fetch conversations where user is creator or requester
    let { data, error } = await supabase
      .from('conversations')
      .select(CONVERSATION_SELECT_MULTI)
      .or(`creator_id.eq.${user.id},requester_id.eq.${user.id}`)
      .order('last_message_at', { ascending: false });

    if (error && isMissingRelationshipError(error)) {
      const legacyRes = await supabase
        .from('conversations')
        .select(CONVERSATION_SELECT_LEGACY)
        .or(`creator_id.eq.${user.id},requester_id.eq.${user.id}`)
        .order('last_message_at', { ascending: false });
      data = legacyRes.data as typeof data;
      error = legacyRes.error;
    }

    if (error) throw error;
    if (!data) return { data: [], error: null };

    // For each conversation, fetch the latest message and unread count
    const conversationIds = data.map((c) => c.id);
    if (conversationIds.length === 0) {
      return { data: [], error: null };
    }

    // Fetch unread messages count for this user in parallel
    const [unreadRes, lastMessagesRes] = await Promise.all([
      supabase
        .from('messages')
        .select('conversation_id, id')
        .in('conversation_id', conversationIds)
        .neq('sender_id', user.id)
        .is('read_at', null),
      supabase
        .from('messages')
        .select('*')
        .in('conversation_id', conversationIds)
        .order('created_at', { ascending: false }),
    ]);

    // Map unread counts by conversation
    const unreadMap = new Map<string, number>();
    if (unreadRes.data) {
      for (const msg of unreadRes.data) {
        unreadMap.set(msg.conversation_id, (unreadMap.get(msg.conversation_id) || 0) + 1);
      }
    }

    // Map latest message by conversation
    const latestMessageMap = new Map<string, Message>();
    if (lastMessagesRes.data) {
      for (const msg of lastMessagesRes.data) {
        if (!latestMessageMap.has(msg.conversation_id)) {
          latestMessageMap.set(msg.conversation_id, msg as unknown as Message);
        }
      }
    }

    const rawList = data as unknown as Conversation[];
    const conversations: Conversation[] = rawList.map((c) => ({
      ...c,
      collaboration_requests: getConversationCollaborations(c),
      unread_count: unreadMap.get(c.id) || 0,
      last_message: latestMessageMap.get(c.id) || null,
    }));

    return { data: conversations, error: null };
  } catch (err) {
    console.error('[IDEORA] fetchUserConversations error:', err);
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch a single conversation by ID with all relations.
 */
export async function fetchConversationById(
  conversationId: string
): Promise<{ data: Conversation | null; error: Error | null }> {
  try {
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('You must be signed in to view this conversation');
    }

    let { data, error } = await supabase
      .from('conversations')
      .select(CONVERSATION_SELECT_MULTI)
      .eq('id', conversationId)
      .single();

    if (error && isMissingRelationshipError(error)) {
      const legacyRes = await supabase
        .from('conversations')
        .select(CONVERSATION_SELECT_LEGACY)
        .eq('id', conversationId)
        .single();
      data = legacyRes.data as typeof data;
      error = legacyRes.error;
    }

    if (error) throw error;
    if (!data) return { data: null, error: null };

    // Fetch unread count for current user
    const { count: unreadCount } = await supabase
      .from('messages')
      .select('*', { count: 'exact', head: true })
      .eq('conversation_id', conversationId)
      .neq('sender_id', user.id)
      .is('read_at', null);

    const conv = data as unknown as Conversation;
    return {
      data: {
        ...conv,
        collaboration_requests: getConversationCollaborations(conv),
        unread_count: unreadCount ?? 0,
      },
      error: null,
    };
  } catch (err) {
    console.error('[IDEORA] fetchConversationById error:', err);
    return { data: null, error: err as Error };
  }
}

/**
 * Find or create a conversation for a specific collaboration request.
 * Transaction-safe and verified on the database.
 */
export async function getOrCreateConversation(
  requestId: string
): Promise<{ data: { id: string } | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('get_or_create_conversation', {
      p_request_id: requestId,
    });

    if (error) throw error;
    return { data, error: null };
  } catch (err) {
    console.error('[IDEORA] getOrCreateConversation error:', err);
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch chronological message history for a conversation with cursor pagination.
 * Fetches the newest `limit` messages (or `limit` messages older than `before`).
 */
export async function fetchConversationMessages(
  conversationId: string,
  options?: { limit?: number; before?: string }
): Promise<{ data: Message[] | null; hasMore: boolean; error: Error | null }> {
  const limit = options?.limit ?? 50;
  try {
    let query = supabase
      .from('messages')
      .select(`
        *,
        sender:profiles(*)
      `)
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(limit + 1);

    if (options?.before) {
      query = query.lt('created_at', options.before);
    }

    const { data, error } = await query;

    if (error) throw error;
    const rows = (data as unknown as Message[]) || [];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    // Return in ascending chronological order
    pageRows.reverse();

    return { data: pageRows, hasMore, error: null };
  } catch (err) {
    console.error('[IDEORA] fetchConversationMessages error:', err);
    return { data: null, hasMore: false, error: err as Error };
  }
}

/**
 * Send a message within an authorized conversation.
 */
export async function sendMessage(
  conversationId: string,
  body: string
): Promise<{ data: Message | null; error: Error | null }> {
  try {
    const trimmed = body.trim();
    if (!trimmed) {
      throw new Error('Message cannot be empty');
    }
    if (trimmed.length > 5000) {
      throw new Error('Message exceeds the 5,000 character limit');
    }

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('You must be signed in to send a message');
    }

    const { data, error } = await supabase
      .from('messages')
      .insert({
        conversation_id: conversationId,
        sender_id: user.id,
        body: trimmed,
      })
      .select(`
        *,
        sender:profiles(*)
      `)
      .single();

    if (error) throw error;
    return { data: (data as unknown as Message) || null, error: null };
  } catch (err) {
    console.error('[IDEORA] sendMessage error:', err);
    return { data: null, error: err as Error };
  }
}

/**
 * Mark all unread messages in a conversation as read.
 */
export async function markConversationAsRead(
  conversationId: string
): Promise<{ count: number; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc(
      'mark_conversation_messages_as_read',
      {
        p_conversation_id: conversationId,
      }
    );

    if (error) throw error;
    return { count: data ?? 0, error: null };
  } catch (err) {
    console.error('[IDEORA] markConversationAsRead error:', err);
    return { count: 0, error: err as Error };
  }
}

/**
 * Fetch total unread message count across all conversations for current user.
 */
export async function fetchTotalUnreadMessagesCount(): Promise<number> {
  try {
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) return 0;

    // Get all conversation IDs where user is participant
    const { data: convs, error: convError } = await supabase
      .from('conversations')
      .select('id')
      .or(`creator_id.eq.${user.id},requester_id.eq.${user.id}`);

    if (convError || !convs || convs.length === 0) return 0;

    const convIds = convs.map((c) => c.id);

    const { count, error } = await supabase
      .from('messages')
      .select('*', { count: 'exact', head: true })
      .in('conversation_id', convIds)
      .neq('sender_id', user.id)
      .is('read_at', null);

    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Edit an existing message sent by the authenticated user.
 * Ownership and authorization are enforced at the database level.
 */
export async function editMessage(
  messageId: string,
  body: string
): Promise<{ data: Message | null; error: Error | null }> {
  try {
    const trimmed = body.trim();
    if (!trimmed) {
      throw new Error('Message cannot be empty');
    }
    if (trimmed.length > 5000) {
      throw new Error('Message exceeds the 5,000 character limit');
    }

    const { data, error } = await supabase.rpc('edit_message', {
      p_message_id: messageId,
      p_body: trimmed,
    });

    if (error) throw error;
    return { data: (data as unknown as Message) || null, error: null };
  } catch (err) {
    console.error('[IDEORA] editMessage error:', err);
    return { data: null, error: err as Error };
  }
}

/**
 * Soft-delete a message sent by the authenticated user.
 * Scrubs message body and sets deleted_at in the database.
 */
export async function softDeleteMessage(
  messageId: string
): Promise<{ data: Message | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('soft_delete_message', {
      p_message_id: messageId,
    });

    if (error) throw error;
    return { data: (data as unknown as Message) || null, error: null };
  } catch (err) {
    console.error('[IDEORA] softDeleteMessage error:', err);
    return { data: null, error: err as Error };
  }
}

/**
 * Realtime subscription helper for new, edited, soft-deleted, and read messages
 * in a specific conversation.
 */
export function subscribeToConversationMessages(
  conversationId: string,
  callbacks: {
    onNewMessage: (msg: Message) => void;
    onMessageUpdated?: (msg: Message) => void;
  }
): () => void {
  const channelName = `messages:${conversationId}`;

  const hydrateSender = async (raw: Message): Promise<Message> => {
    try {
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', raw.sender_id)
        .single();

      return {
        ...raw,
        sender: profile || undefined,
      };
    } catch {
      return raw;
    }
  };

  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: `conversation_id=eq.${conversationId}`,
      },
      async (payload) => {
        const hydrated = await hydrateSender(payload.new as Message);
        callbacks.onNewMessage(hydrated);
      }
    )
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'messages',
        filter: `conversation_id=eq.${conversationId}`,
      },
      (payload) => {
        if (callbacks.onMessageUpdated) {
          const updated = payload.new as Message;
          callbacks.onMessageUpdated({
            ...updated,
            // Ensure deleted content is never exposed even in client state
            body: updated.deleted_at ? '' : updated.body,
          });
        }
      }
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}

/**
 * Subscribe to conversation list updates (e.g. new messages in other threads)
 * so the sidebar updates unread counts and previews without full refetches.
 */
export function subscribeToUserConversationUpdates(
  userId: string,
  onConversationChanged: () => void
): () => void {
  const channel = supabase
    .channel(`user-conversations:${userId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'conversations',
      },
      (payload) => {
        const row = (payload.new || payload.old) as {
          creator_id?: string;
          requester_id?: string;
        } | null;
        if (row && (row.creator_id === userId || row.requester_id === userId)) {
          onConversationChanged();
        }
      }
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}

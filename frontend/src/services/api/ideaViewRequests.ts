import { supabase } from '@/services/supabase/client';
import type { UserProfile } from '@/types';

export type IdeaViewRequestStatus = 'pending' | 'approved' | 'declined' | 'revoked';

export interface IdeaViewRequest {
  id: string;
  idea_id: string;
  requester_id: string;
  message: string | null;
  status: IdeaViewRequestStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  requester?: Pick<
    UserProfile,
    'id' | 'username' | 'full_name' | 'avatar_url' | 'skills' | 'role' | 'bio'
  > | null;
  idea?: {
    id: string;
    title: string;
    slug: string;
    creator_id?: string;
  } | null;
}

export interface IdeaFullDetailsResult {
  unlocked: boolean;
  reason: string;
  description: string | null;
  protectedBlueprint: string | null;
  viewRequestStatus: IdeaViewRequestStatus | null;
  requireViewApproval: boolean;
}

function normalizeStatus(value: unknown): IdeaViewRequestStatus | null {
  if (value === 'pending' || value === 'approved' || value === 'declined' || value === 'revoked') {
    return value;
  }
  return null;
}

/**
 * Fetch full idea description & protected blueprint strictly gated by Stage 1
 * (approved read-only view request) or Stage 2 (accepted collaboration request).
 */
export async function fetchIdeaFullDetails(
  ideaId: string
): Promise<{ data: IdeaFullDetailsResult; error: Error | null }> {
  const lockedFallback: IdeaFullDetailsResult = {
    unlocked: false,
    reason: 'locked',
    description: null,
    protectedBlueprint: null,
    viewRequestStatus: null,
    requireViewApproval: true,
  };

  try {
    const { data, error } = await (
      supabase.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: unknown; error: Error | null }>
    )('get_idea_full_details', { p_idea_id: ideaId });

    if (error) throw error;

    const row = (Array.isArray(data) ? data[0] : data) as
      | {
          unlocked?: boolean | null;
          reason?: string | null;
          description?: string | null;
          protected_blueprint?: string | null;
          view_request_status?: string | null;
          require_view_approval?: boolean | null;
        }
      | undefined;

    if (!row) {
      return { data: lockedFallback, error: null };
    }

    return {
      data: {
        unlocked: Boolean(row.unlocked),
        reason: row.reason || (row.unlocked ? 'unlocked' : 'locked'),
        description: row.unlocked ? row.description ?? null : null,
        protectedBlueprint: row.unlocked ? row.protected_blueprint ?? null : null,
        viewRequestStatus: normalizeStatus(row.view_request_status),
        requireViewApproval: row.require_view_approval !== false,
      },
      error: null,
    };
  } catch (err) {
    return { data: lockedFallback, error: err as Error };
  }
}

/**
 * Submit a Stage 1 read-only request to view an idea's full details.
 * Does NOT apply for a role or join the project team.
 */
export async function requestIdeaViewAccess(
  ideaId: string,
  message?: string
): Promise<{ data: IdeaViewRequest | null; error: Error | null }> {
  try {
    const cleanMsg = message?.trim() || null;
    if (cleanMsg && cleanMsg.length > 1000) {
      throw new Error('Intro note must be 1,000 characters or fewer.');
    }

    const { data, error } = await (
      supabase.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: unknown; error: Error | null }>
    )('request_idea_view_access', {
      p_idea_id: ideaId,
      p_message: cleanMsg,
    });

    if (error) throw error;
    return { data: (data as IdeaViewRequest) || null, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Creator/Admin approves, declines, or revokes a Stage 1 read-only view request.
 */
export async function respondIdeaViewRequest(
  requestId: string,
  decision: 'approved' | 'declined' | 'revoked'
): Promise<{ data: IdeaViewRequest | null; error: Error | null }> {
  try {
    const { data, error } = await (
      supabase.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: unknown; error: Error | null }>
    )('respond_idea_view_request', {
      p_request_id: requestId,
      p_decision: decision,
    });

    if (error) throw error;
    return { data: (data as IdeaViewRequest) || null, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * List Stage 1 view requests for an idea (idea creator or admin only via RLS).
 */
export async function fetchIdeaViewRequestsForIdea(
  ideaId: string
): Promise<{ data: IdeaViewRequest[]; error: Error | null }> {
  try {
    const { data, error } = await (
      supabase.from('idea_view_requests' as never) as unknown as {
        select: (cols: string) => {
          eq: (col: string, val: string) => {
            order: (
              col: string,
              opts: { ascending: boolean }
            ) => Promise<{ data: unknown; error: Error | null }>;
          };
        };
      }
    )
      .select(
        'id, idea_id, requester_id, message, status, reviewed_by, reviewed_at, created_at, updated_at, requester:profiles!idea_view_requests_requester_id_fkey(id, username, full_name, avatar_url, skills, role, bio)'
      )
      .eq('idea_id', ideaId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return { data: (data as IdeaViewRequest[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * List all Stage 1 read-only view requests across ideas owned by a founder.
 */
export async function fetchFounderViewRequests(
  creatorId: string
): Promise<{ data: IdeaViewRequest[]; error: Error | null }> {
  try {
    const { data, error } = await (
      supabase.from('idea_view_requests' as never) as unknown as {
        select: (cols: string) => {
          eq: (col: string, val: string) => {
            order: (
              col: string,
              opts: { ascending: boolean }
            ) => Promise<{ data: unknown; error: Error | null }>;
          };
        };
      }
    )
      .select(
        'id, idea_id, requester_id, message, status, reviewed_by, reviewed_at, created_at, updated_at, idea:ideas!inner(id, title, slug, creator_id), requester:profiles!idea_view_requests_requester_id_fkey(id, username, full_name, avatar_url, skills, role, bio)'
      )
      .eq('idea.creator_id', creatorId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return { data: (data as IdeaViewRequest[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

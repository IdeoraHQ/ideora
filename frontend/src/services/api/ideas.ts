import { supabase } from '@/services/supabase/client';
import { recordFeedbackEngagement } from '@/services/api/feedback';
import { evaluateContentModeration } from '@/services/api/moderation';
import { sanitizePostgrestSearch } from '@/utils/url';
import type {
  Database,
  CreateIdeaPayload,
  FeaturedCaseStudy,
  IdeaStatus,
  IdeaComment,
} from '@/types';

type IdeaRow = Database['public']['Tables']['ideas']['Row'];
type IdeaUpdate = Database['public']['Tables']['ideas']['Update'];
type RoleRow = Database['public']['Tables']['idea_roles_needed']['Row'];
type ProfileRow = Database['public']['Tables']['profiles']['Row'];

export interface IdeaWithRelations extends IdeaRow {
  author?: ProfileRow;
  rolesNeeded?: RoleRow[];
}

export interface FetchIdeasFilter {
  category?: string;
  roleCategory?: string;
  collaborationType?: string;
  search?: string;
  tag?: string;
  sortBy?: 'newest' | 'trending';
}

// Fast in-memory cache for published ideas to avoid repeated 10s remote roundtrips
const ideasCache = new Map<string, { data: IdeaWithRelations[]; timestamp: number }>();
const CACHE_TTL_MS = 30000; // 30 seconds

export function invalidateIdeasCache(): void {
  ideasCache.clear();
}

/**
 * Fetch published ideas with author profile and required roles
 */
export async function fetchPublishedIdeas(
  filter: FetchIdeasFilter = {}
): Promise<{ data: IdeaWithRelations[] | null; error: Error | null }> {
  const cacheKey = JSON.stringify(filter);
  const cached = ideasCache.get(cacheKey);

  // Return instantly from cache if fresh
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return { data: cached.data, error: null };
  }

  try {
    let query = supabase
      .from('ideas')
      .select(`
        *,
        author:profiles!ideas_creator_id_fkey(*),
        rolesNeeded:idea_roles_needed(*)
      `)
      .neq('status', 'draft');

    if (filter.sortBy === 'trending') {
      query = query.order('upvotes_count', { ascending: false });
    } else {
      query = query.order('created_at', { ascending: false });
    }

    if (filter.category && filter.category !== 'all') {
      query = query.eq('category', filter.category);
    }

    if (filter.collaborationType && filter.collaborationType !== 'all') {
      query = query.eq(
        'collaboration_type',
        filter.collaborationType as Database['public']['Enums']['collaboration_type']
      );
    }

    if (filter.tag) {
      query = query.contains('tags', [filter.tag]);
    }

    if (filter.search) {
      const safeSearch = sanitizePostgrestSearch(filter.search);
      if (safeSearch) {
        query = query.or(
          `title.ilike.%${safeSearch}%,summary.ilike.%${safeSearch}%`
        );
      }
    }

    const { data, error } = await query;
    if (error) {
      // If network fails but we had stale cache, return stale cache gracefully
      if (cached) return { data: cached.data, error: null };
      throw error;
    }

    let results = (data as unknown as IdeaWithRelations[]) || [];
    if (filter.roleCategory && filter.roleCategory !== 'all') {
      results = results.filter((idea) =>
        Boolean(idea.rolesNeeded?.some((r) => r.category === filter.roleCategory))
      );
    }

    ideasCache.set(cacheKey, { data: results, timestamp: Date.now() });
    return { data: results, error: null };
  } catch (err) {
    if (cached) return { data: cached.data, error: null };
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch ideas created by a specific user (including drafts if owner)
 */
export async function fetchUserIdeas(
  userId: string
): Promise<{ data: IdeaWithRelations[] | null; error: Error | null }> {
  try {
    const { data, error } = await supabase
      .from('ideas')
      .select(`
        *,
        author:profiles!ideas_creator_id_fkey(*),
        rolesNeeded:idea_roles_needed(*)
      `)
      .eq('creator_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return { data: (data as unknown as IdeaWithRelations[]) || [], error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch a single idea by slug or ID
 */
export async function fetchIdeaBySlug(
  slugOrId: string
): Promise<{ data: IdeaWithRelations | null; error: Error | null }> {
  try {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slugOrId);

    let query = supabase
      .from('ideas')
      .select(`
        *,
        author:profiles!ideas_creator_id_fkey(*),
        rolesNeeded:idea_roles_needed(*)
      `);

    if (isUuid) {
      query = query.or(`slug.eq.${slugOrId},id.eq.${slugOrId}`);
    } else {
      query = query.eq('slug', slugOrId);
    }

    const { data, error } = await query.single();

    if (error) throw error;
    return { data: (data as unknown as IdeaWithRelations) || null, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Create a new idea and optionally provision its required collaboration roles
 */
export async function createIdea(
  payload: CreateIdeaPayload
): Promise<{ data: IdeaRow | null; error: Error | null }> {
  try {
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('You must be signed in to submit an idea');
    }

    const cleanBlueprint = payload.protected_blueprint?.trim() || '';
    if (payload.is_protected && (cleanBlueprint.length < 20 || cleanBlueprint.length > 20000)) {
      throw new Error(
        'Protected blueprint must be between 20 and 20,000 characters when Protected Teaser Mode is enabled.'
      );
    }

    const baseSlug = payload.title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const uniqueSlug = `${baseSlug}-${Math.random().toString(36).substring(2, 7)}`;

    // 1. Insert idea record
    const { data: idea, error: ideaError } = await supabase
      .from('ideas')
      .insert({
        creator_id: user.id,
        title: payload.title.trim(),
        slug: uniqueSlug,
        summary: payload.summary.trim(),
        description: payload.description.trim(),
        category: payload.category,
        status: payload.status || 'seeking_collaborators',
        collaboration_type: payload.collaboration_type,
        tags: payload.tags,
        is_protected: Boolean(payload.is_protected),
      })
      .select()
      .single();

    if (ideaError) throw ideaError;

    // 1b. Store confidential blueprint separately inside RLS-protected table
    if (payload.is_protected) {
      const { error: blueprintError } = await supabase
        .from('idea_protected_details')
        .upsert(
          {
            idea_id: idea.id,
            blueprint: cleanBlueprint,
          },
          { onConflict: 'idea_id' }
        );

      if (blueprintError) {
        try {
          await supabase.rpc('soft_delete_own_idea', { p_idea_id: idea.id });
        } catch {
          // Best-effort cleanup if blueprint storage failed
        }
        throw blueprintError;
      }
    }

    // 2. Insert roles needed if provided
    if (payload.roles_needed && payload.roles_needed.length > 0) {
      const rolesToInsert = payload.roles_needed.map((r) => ({
        idea_id: idea.id,
        role_title: r.role_title.trim(),
        category: r.category,
        spots_available: Math.max(1, r.spots_available),
        spots_filled: 0,
        description: r.description?.trim() || null,
      }));

      const { error: rolesError } = await supabase
        .from('idea_roles_needed')
        .insert(rolesToInsert);

      if (rolesError) throw rolesError;
    }

    let finalIdea = idea;
    if (finalIdea.status !== 'draft') {
      const modRes = await evaluateContentModeration('idea', finalIdea.id);
      if (modRes?.evaluated && modRes.appliedAction !== 'allow') {
        const { data: refreshed } = await supabase
          .from('ideas')
          .select('*')
          .eq('id', finalIdea.id)
          .maybeSingle();
        if (refreshed) {
          finalIdea = refreshed;
        }
      }
    }

    invalidateIdeasCache();
    void recordFeedbackEngagement('meaningful_action', 0, 'publish_idea');
    return { data: finalIdea, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Update idea status (creator only)
 */
export async function updateIdeaStatus(
  ideaId: string,
  status: IdeaStatus
): Promise<{ data: IdeaRow | null; error: Error | null }> {
  try {
    const { data, error } = await supabase
      .from('ideas')
      .update({ status })
      .eq('id', ideaId)
      .select()
      .single();

    if (error) throw error;

    let finalData = data;
    if (finalData.status !== 'draft') {
      const modRes = await evaluateContentModeration('idea', finalData.id);
      if (modRes?.evaluated && modRes.appliedAction !== 'allow') {
        const { data: refreshed } = await supabase
          .from('ideas')
          .select('*')
          .eq('id', finalData.id)
          .maybeSingle();
        if (refreshed) {
          finalData = refreshed;
        }
      }
    }

    invalidateIdeasCache();
    return { data: finalData, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Update idea details (creator only)
 */
export async function updateIdea(
  ideaId: string,
  payload: Partial<CreateIdeaPayload>
): Promise<{ data: IdeaRow | null; error: Error | null }> {
  try {
    const cleanBlueprint =
      payload.protected_blueprint !== undefined
        ? payload.protected_blueprint.trim()
        : undefined;

    if (
      payload.is_protected === true &&
      cleanBlueprint !== undefined &&
      (cleanBlueprint.length < 20 || cleanBlueprint.length > 20000)
    ) {
      throw new Error(
        'Protected blueprint must be between 20 and 20,000 characters when Protected Teaser Mode is enabled.'
      );
    }

    const updateData: IdeaUpdate = {};
    if (payload.title !== undefined) updateData.title = payload.title.trim();
    if (payload.summary !== undefined) updateData.summary = payload.summary.trim();
    if (payload.description !== undefined) updateData.description = payload.description.trim();
    if (payload.category !== undefined) updateData.category = payload.category;
    if (payload.collaboration_type !== undefined) updateData.collaboration_type = payload.collaboration_type;
    if (payload.status !== undefined) updateData.status = payload.status;
    if (payload.tags !== undefined) updateData.tags = payload.tags;
    if (payload.is_protected !== undefined) updateData.is_protected = payload.is_protected;

    const { data, error } = await supabase
      .from('ideas')
      .update(updateData)
      .eq('id', ideaId)
      .select()
      .single();

    if (error) throw error;

    if (payload.is_protected === true && cleanBlueprint !== undefined) {
      const { error: bpErr } = await supabase
        .from('idea_protected_details')
        .upsert(
          { idea_id: ideaId, blueprint: cleanBlueprint },
          { onConflict: 'idea_id' }
        );
      if (bpErr) throw bpErr;
    } else if (payload.is_protected === false) {
      await supabase
        .from('idea_protected_details')
        .delete()
        .eq('idea_id', ideaId);
    }

    let finalData = data;
    if (finalData.status !== 'draft') {
      const modRes = await evaluateContentModeration('idea', finalData.id);
      if (modRes?.evaluated && modRes.appliedAction !== 'allow') {
        const { data: refreshed } = await supabase
          .from('ideas')
          .select('*')
          .eq('id', finalData.id)
          .maybeSingle();
        if (refreshed) {
          finalData = refreshed;
        }
      }
    }

    invalidateIdeasCache();
    return { data: finalData, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch confidential blueprint for a Protected Teaser Mode idea.
 * Returns `{ blueprint: null, unlocked: false }` when PostgreSQL RLS denies access.
 */
export async function fetchIdeaProtectedBlueprint(ideaId: string): Promise<{
  blueprint: string | null;
  unlocked: boolean;
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase
      .from('idea_protected_details')
      .select('blueprint')
      .eq('idea_id', ideaId)
      .maybeSingle();

    if (error) throw error;
    const blueprint = data?.blueprint ?? null;
    return {
      blueprint,
      unlocked: Boolean(blueprint),
      error: null,
    };
  } catch (err) {
    return { blueprint: null, unlocked: false, error: err as Error };
  }
}

/**
 * Fetch admin-curated public Featured Case Study / Build Spotlight.
 * Returns `null` when disabled or when required title/outcome fields are blank.
 */
export async function fetchFeaturedCaseStudy(): Promise<FeaturedCaseStudy | null> {
  try {
    const { data, error } = await supabase.rpc('get_public_featured_case_study');
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
      return null;
    }

    const raw = data as Record<string, unknown>;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const outcome = typeof raw.outcome === 'string' ? raw.outcome.trim() : '';
    if (raw.enabled !== true || !title || !outcome) {
      return null;
    }

    const roles = Array.isArray(raw.roles_filled)
      ? raw.roles_filled
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [];

    return {
      enabled: true,
      badge:
        typeof raw.badge === 'string' && raw.badge.trim()
          ? raw.badge.trim()
          : 'Featured Build Spotlight',
      title,
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle.trim() : '',
      problem: typeof raw.problem === 'string' ? raw.problem.trim() : '',
      outcome,
      founder_name: typeof raw.founder_name === 'string' ? raw.founder_name.trim() : '',
      founder_username:
        typeof raw.founder_username === 'string' ? raw.founder_username.trim().replace(/^@+/, '') : '',
      roles_filled: roles,
      cta_label:
        typeof raw.cta_label === 'string' && raw.cta_label.trim()
          ? raw.cta_label.trim()
          : 'View Initiative',
      cta_url: typeof raw.cta_url === 'string' ? raw.cta_url.trim() : '',
    };
  } catch {
    return null;
  }
}

/**
 * Soft-delete an idea (creator only; preserves moderation history)
 */
export async function deleteIdea(
  ideaId: string
): Promise<{ error: Error | null }> {
  try {
    const { error } = await supabase.rpc('soft_delete_own_idea', {
      p_idea_id: ideaId,
    });
    if (error) throw error;
    invalidateIdeasCache();
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Get IDs of ideas upvoted by the current user
 */
export async function fetchUserUpvotedIdeaIds(): Promise<string[]> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user) return [];

    const { data } = await supabase
      .from('idea_upvotes')
      .select('idea_id')
      .eq('user_id', session.user.id);

    return (data || []).map((row) => row.idea_id);
  } catch {
    return [];
  }
}

/**
 * Toggle upvote on an idea (Uses secure atomic backend RPC)
 */
export async function toggleIdeaUpvote(
  ideaId: string
): Promise<{ upvoted: boolean; upvotesCount?: number; error: Error | null }> {
  try {
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('You must be signed in to upvote');
    }

    // Call hardened RPC function toggle_idea_upvote_secure
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.rpc as any)('toggle_idea_upvote_secure', {
      p_idea_id: ideaId,
    });

    if (error) {
      // Graceful fallback to direct table operation
      const { data: existing, error: checkErr } = await supabase
        .from('idea_upvotes')
        .select('created_at')
        .eq('idea_id', ideaId)
        .eq('user_id', user.id)
        .maybeSingle();

      if (checkErr) throw checkErr;

      if (existing) {
        const { error: delErr } = await supabase
          .from('idea_upvotes')
          .delete()
          .eq('idea_id', ideaId)
          .eq('user_id', user.id);

        if (delErr) throw delErr;

        const { data: updatedIdea } = await supabase
          .from('ideas')
          .select('upvotes_count')
          .eq('id', ideaId)
          .single();

        return {
          upvoted: false,
          upvotesCount: updatedIdea?.upvotes_count,
          error: null,
        };
      } else {
        const { error: insErr } = await supabase
          .from('idea_upvotes')
          .insert({ idea_id: ideaId, user_id: user.id });

        if (insErr) throw insErr;

        const { data: updatedIdea } = await supabase
          .from('ideas')
          .select('upvotes_count')
          .eq('id', ideaId)
          .single();

        invalidateIdeasCache();
        return {
          upvoted: true,
          upvotesCount: updatedIdea?.upvotes_count,
          error: null,
        };
      }
    }

    invalidateIdeasCache();
    const res = data as { upvoted: boolean; upvotes_count: number };
    return {
      upvoted: res.upvoted,
      upvotesCount: res.upvotes_count,
      error: null,
    };
  } catch (err) {
    return { upvoted: false, error: err as Error };
  }
}

/**
 * Fetch comments for an idea
 */
export async function fetchIdeaComments(
  ideaId: string
): Promise<{ data: IdeaComment[] | null; error: Error | null }> {
  try {
    const { data, error } = await supabase
      .from('idea_comments')
      .select(`
        *,
        author:profiles(*)
      `)
      .eq('idea_id', ideaId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return { data: (data as unknown as IdeaComment[]) || [], error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Post a comment on an idea
 */
export async function createIdeaComment(
  ideaId: string,
  content: string
): Promise<{ data: IdeaComment | null; error: Error | null }> {
  try {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('Comment cannot be empty');
    }

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('You must be signed in to post a comment');
    }

    const { data, error } = await supabase
      .from('idea_comments')
      .insert({
        idea_id: ideaId,
        author_id: user.id,
        content: trimmed,
      })
      .select(`
        *,
        author:profiles(*)
      `)
      .single();

    if (error) throw error;

    let finalComment = data as unknown as IdeaComment;
    const modRes = await evaluateContentModeration('comment', finalComment.id);
    if (modRes?.evaluated && modRes.appliedAction !== 'allow') {
      const { data: refreshed } = await supabase
        .from('idea_comments')
        .select(`
          *,
          author:profiles(*)
        `)
        .eq('id', finalComment.id)
        .maybeSingle();
      if (refreshed) {
        finalComment = refreshed as unknown as IdeaComment;
      }
    }

    return { data: finalComment, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

export interface PlatformStats {
  totalIdeas: number;
  totalBuilders: number;
  openRoles: number;
}

/**
 * Fetch live platform statistics directly from Supabase.
 * Uses exact head count queries with minimal network overhead.
 */
export async function fetchPlatformStats(): Promise<PlatformStats> {
  try {
    const { data, error } = await supabase.rpc('get_public_platform_stats');

    if (!error) {
      const row = (Array.isArray(data) ? data[0] : data) as
        | {
            total_ideas?: number | string | null;
            total_builders?: number | string | null;
            open_roles?: number | string | null;
          }
        | undefined;

      if (row) {
        return {
          totalIdeas: Number(row.total_ideas ?? 0),
          totalBuilders: Number(row.total_builders ?? 0),
          openRoles: Number(row.open_roles ?? 0),
        };
      }
    }

    // Backwards-compatible count-only fallback if RPC has not been applied yet
    const [ideasRes, profilesRes, rolesRes] = await Promise.all([
      supabase
        .from('ideas')
        .select('*', { count: 'exact', head: true })
        .neq('status', 'draft'),
      supabase
        .from('profiles')
        .select('*', { count: 'exact', head: true }),
      supabase
        .from('idea_roles_needed')
        .select('*', { count: 'exact', head: true }),
    ]);

    return {
      totalIdeas: ideasRes.count ?? 0,
      totalBuilders: profilesRes.count ?? 0,
      openRoles: rolesRes.count ?? 0,
    };
  } catch (err) {
    console.error('Failed to fetch platform statistics:', err);
    return {
      totalIdeas: 0,
      totalBuilders: 0,
      openRoles: 0,
    };
  }
}

export interface RecentIdeaDiscussion {
  id: string;
  content: string;
  created_at: string;
  author: {
    id: string;
    full_name: string | null;
    username: string | null;
    avatar_url: string | null;
  } | null;
  idea: {
    id: string;
    title: string;
    slug: string;
    status: string;
  };
}

/**
 * Fetch recent comments on published ideas for the Explore Community Feed.
 */
export async function fetchRecentIdeaDiscussions(
  limit = 4
): Promise<{ data: RecentIdeaDiscussion[]; error: Error | null }> {
  try {
    const { data, error } = await supabase
      .from('idea_comments')
      .select(`
        id,
        content,
        created_at,
        author:profiles(id, full_name, username, avatar_url),
        idea:ideas!inner(id, title, slug, status)
      `)
      .neq('idea.status', 'draft')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return {
      data: (data as unknown as RecentIdeaDiscussion[]) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

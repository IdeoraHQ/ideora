import { supabase } from '@/services/supabase/client';
import { sanitizePostgrestSearch } from '@/utils/url';
import type {
  AccountReviewStatus,
  AccountStatus,
  AdminAccountReviewRequestItem,
  AdminAiModerationEventItem,
  AdminAudienceEstimate,
  AdminAudienceSegment,
  AccountReviewRequest,
  ActivationNudgesPreviewResult,
  AdminAuditLog,
  AdminCommunicationChannel,
  AdminCommunicationClass,
  AdminCommunicationItem,
  AdminCommunicationMode,
  AdminCommunicationRecipientDelivery,
  AdminCommunicationSendResult,
  AdminEmailEnqueueErrorItem,
  AdminEmailOutboxItem,
  AdminEmailOutboxSummary,
  AdminModerationAppealItem,
  AdminPlatformStats,
  AdminRecipientSearchResult,
  ModerationAppealStatus,
  IdeaModerationHistoryItem,
  IdeaModerationStatus,
  IdeaStatus,
  Json,
  PlatformSetting,
  ProjectStatus,
  Report,
  ReportStatus,
  ReportTargetType,
  UserRole,
} from '@/types';

export interface AdminProjectOverviewItem {
  id: string;
  idea_id: string;
  owner_id: string;
  owner_username: string;
  owner_full_name: string;
  title: string;
  status: ProjectStatus;
  member_count: number;
  created_at: string;
  last_activity_at: string;
}

export interface AdminModeratedIdeaSummary {
  id: string;
  title: string;
  slug: string;
  moderation_status: IdeaModerationStatus;
  moderation_reason: string | null;
  updated_at: string;
  creator?: {
    id: string;
    username: string;
    full_name: string;
  } | null;
}

export interface AdminUserItem {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  bio: string | null;
  skills: string[];
  role: UserRole;
  created_at: string;
  updated_at: string;
  security_status?: {
    account_status: AccountStatus;
    status_reason: string | null;
    suspended_until: string | null;
    updated_at: string;
  } | null;
}

export interface AdminIdeaItem {
  id: string;
  creator_id: string;
  title: string;
  slug: string;
  summary: string;
  description: string;
  category: string;
  status: IdeaStatus;
  moderation_status: IdeaModerationStatus;
  moderation_reason: string | null;
  moderated_at: string | null;
  deleted_at: string | null;
  upvotes_count: number;
  collaborators_count: number;
  is_protected: boolean;
  is_community_starter: boolean;
  created_at: string;
  updated_at: string;
  creator?: {
    id: string;
    username: string;
    full_name: string;
    avatar_url: string | null;
  } | null;
}

/**
 * Fetch aggregate platform metrics from `admin_get_platform_stats` RPC
 */
export async function fetchAdminPlatformStats(): Promise<{
  data: AdminPlatformStats | null;
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase.rpc('admin_get_platform_stats');
    if (error) throw error;
    return { data: data as unknown as AdminPlatformStats, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch privacy-preserving project metadata from `admin_list_projects` RPC
 */
export async function fetchAdminProjectsOverview(): Promise<{
  data: AdminProjectOverviewItem[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase.rpc('admin_list_projects');
    if (error) throw error;
    return {
      data: (data as AdminProjectOverviewItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch recent administrative and system audit log entries
 */
export async function fetchRecentAdminAuditLogs(limit = 10): Promise<{
  data: AdminAuditLog[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase
      .from('admin_audit_logs')
      .select(
        `
        *,
        admin:profiles!admin_audit_logs_admin_id_fkey(id, username, full_name, avatar_url)
      `
      )
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return { data: (data as unknown as AdminAuditLog[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch paginated/filtered audit logs for the Audit Logs page
 */
export async function fetchAdminAuditLogs(filters?: {
  actorType?: 'admin' | 'system' | 'all';
  targetType?: string;
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminAuditLog[]; error: Error | null }> {
  try {
    let query = supabase
      .from('admin_audit_logs')
      .select(
        `
        *,
        admin:profiles!admin_audit_logs_admin_id_fkey(id, username, full_name, avatar_url)
      `
      )
      .order('created_at', { ascending: false });

    if (filters?.actorType && filters.actorType !== 'all') {
      query = query.eq('actor_type', filters.actorType);
    }
    if (filters?.targetType && filters.targetType !== 'all') {
      query = query.eq('target_type', filters.targetType);
    }

    const limit = filters?.limit ?? 30;
    const offset = filters?.offset ?? 0;
    query = query.range(offset, offset + limit - 1);

    const { data, error } = await query;
    if (error) throw error;
    return { data: (data as unknown as AdminAuditLog[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch open or investigating reports for admin overview
 */
export async function fetchAdminOpenReports(limit = 5): Promise<{
  data: Report[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase
      .from('reports')
      .select(
        `
        *,
        reporter:profiles!reports_reporter_id_fkey(id, username, full_name, avatar_url)
      `
      )
      .in('status', ['open', 'investigating'])
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return { data: (data as unknown as Report[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch all reports with optional status/target_type filters and pagination
 */
export async function fetchAdminReports(filters?: {
  status?: ReportStatus | 'all';
  targetType?: ReportTargetType | 'all';
  limit?: number;
  offset?: number;
}): Promise<{ data: Report[]; error: Error | null }> {
  try {
    let query = supabase
      .from('reports')
      .select(
        `
        *,
        reporter:profiles!reports_reporter_id_fkey(id, username, full_name, avatar_url),
        resolver:profiles!reports_resolved_by_fkey(id, username, full_name, avatar_url)
      `
      )
      .order('created_at', { ascending: false });

    if (filters?.status && filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }
    if (filters?.targetType && filters.targetType !== 'all') {
      query = query.eq('target_type', filters.targetType);
    }

    const limit = filters?.limit ?? 30;
    const offset = filters?.offset ?? 0;
    query = query.range(offset, offset + limit - 1);

    const { data, error } = await query;
    if (error) throw error;
    return { data: (data as unknown as Report[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Resolve or update a user report via `admin_resolve_report` RPC
 */
export async function adminResolveReport(params: {
  reportId: string;
  newStatus: ReportStatus;
  resolutionNotes?: string;
}): Promise<{ data: Report | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_resolve_report', {
      p_report_id: params.reportId,
      p_new_status: params.newStatus,
      p_resolution_notes: params.resolutionNotes?.trim() || null,
    });
    if (error) throw error;
    return { data: data as unknown as Report, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch non-approved / moderation-flagged ideas summary for overview
 */
export async function fetchAdminFlaggedIdeas(limit = 5): Promise<{
  data: AdminModeratedIdeaSummary[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase
      .from('ideas')
      .select(
        `
        id,
        title,
        slug,
        moderation_status,
        moderation_reason,
        updated_at,
        creator:profiles!ideas_creator_id_fkey(id, username, full_name)
      `
      )
      .neq('moderation_status', 'approved')
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return {
      data: (data as unknown as AdminModeratedIdeaSummary[]) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch users with security status for User Management
 */
export async function fetchAdminUsers(filters?: {
  search?: string;
  role?: UserRole | 'all';
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminUserItem[]; error: Error | null }> {
  try {
    let query = supabase
      .from('profiles')
      .select(
        `
        id,
        username,
        full_name,
        avatar_url,
        bio,
        skills,
        role,
        created_at,
        updated_at,
        security_status:profile_security_status!profile_security_status_user_id_fkey(account_status, status_reason, suspended_until, updated_at)
      `
      )
      .order('created_at', { ascending: false });

    if (filters?.role && filters.role !== 'all') {
      query = query.eq('role', filters.role);
    }

    const search = sanitizePostgrestSearch(filters?.search);
    if (search) {
      query = query.or(
        `username.ilike.%${search}%,full_name.ilike.%${search}%`
      );
    }

    const limit = filters?.limit ?? 30;
    const offset = filters?.offset ?? 0;
    query = query.range(offset, offset + limit - 1);

    const { data, error } = await query;
    if (error) throw error;
    return { data: (data as unknown as AdminUserItem[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Update a user's role via `admin_update_user_role` RPC
 */
export async function adminUpdateUserRole(params: {
  targetUserId: string;
  newRole: UserRole;
  reason?: string;
}): Promise<{ error: Error | null }> {
  try {
    const { error } = await supabase.rpc('admin_update_user_role', {
      p_target_user_id: params.targetUserId,
      p_new_role: params.newRole,
      p_reason: params.reason?.trim() || null,
    });
    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Update a user's account status via `admin_update_user_status` RPC
 */
export async function adminUpdateUserStatus(params: {
  targetUserId: string;
  newStatus: AccountStatus;
  reason?: string;
  suspendedUntil?: string | null;
}): Promise<{ error: Error | null }> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      throw new Error('Authentication required. Please sign in again.');
    }

    const res = await fetch('/api/admin/user-status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        targetUserId: params.targetUserId,
        newStatus: params.newStatus,
        reason: params.reason?.trim() || null,
        suspendedUntil: params.suspendedUntil || null,
      }),
    });

    const payload = (await res.json().catch(() => null)) as
      | { error?: string; ok?: boolean }
      | null;

    if (!res.ok) {
      throw new Error(
        payload?.error || `Failed to update account status (${res.status}).`
      );
    }

    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Fetch account ban/suspension review requests for Admin Review Queue
 */
export async function fetchAdminAccountReviewRequests(filters?: {
  status?: AccountReviewStatus | 'all';
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminAccountReviewRequestItem[]; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_list_account_review_requests', {
      p_status: filters?.status || 'all',
      p_limit: filters?.limit ?? 50,
      p_offset: filters?.offset ?? 0,
    });

    if (error) throw error;
    return {
      data: (data as AdminAccountReviewRequestItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Approve or reject a restricted user's review request via `admin_resolve_account_review_request` RPC
 */
export async function adminResolveAccountReviewRequest(params: {
  requestId: string;
  decision: 'approved' | 'rejected';
  adminNotes?: string;
  restoreAccount?: boolean;
}): Promise<{ data: AccountReviewRequest | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_resolve_account_review_request', {
      p_request_id: params.requestId,
      p_decision: params.decision,
      p_admin_notes: params.adminNotes?.trim() || null,
      p_restore_account:
        params.decision === 'approved'
          ? (params.restoreAccount ?? true)
          : false,
    });

    if (error) throw error;
    return { data: data as AccountReviewRequest, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch ideas for Idea Moderation page
 */
export async function fetchAdminIdeas(filters?: {
  search?: string;
  moderationStatus?: IdeaModerationStatus | 'all';
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminIdeaItem[]; error: Error | null }> {
  try {
    let query = supabase
      .from('ideas')
      .select(
        `
        id,
        creator_id,
        title,
        slug,
        summary,
        description,
        category,
        status,
        moderation_status,
        moderation_reason,
        moderated_at,
        deleted_at,
        upvotes_count,
        collaborators_count,
        is_protected,
        is_community_starter,
        created_at,
        updated_at,
        creator:profiles!ideas_creator_id_fkey(id, username, full_name, avatar_url)
      `
      )
      .order('created_at', { ascending: false });

    if (filters?.moderationStatus && filters.moderationStatus !== 'all') {
      query = query.eq('moderation_status', filters.moderationStatus);
    }

    const search = sanitizePostgrestSearch(filters?.search);
    if (search) {
      query = query.or(`title.ilike.%${search}%,summary.ilike.%${search}%`);
    }

    const limit = filters?.limit ?? 30;
    const offset = filters?.offset ?? 0;
    query = query.range(offset, offset + limit - 1);

    const { data, error } = await query;
    if (error) throw error;
    return { data: (data as unknown as AdminIdeaItem[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch moderation history for a specific idea
 */
export async function fetchIdeaModerationHistory(ideaId: string): Promise<{
  data: IdeaModerationHistoryItem[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase
      .from('idea_moderation_history')
      .select(
        `
        *,
        admin:profiles!idea_moderation_history_admin_id_fkey(id, username, full_name, avatar_url)
      `
      )
      .eq('idea_id', ideaId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return {
      data: (data as unknown as IdeaModerationHistoryItem[]) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Moderate an idea via `admin_moderate_idea` RPC
 */
export async function adminModerateIdea(params: {
  ideaId: string;
  moderationStatus: IdeaModerationStatus;
  reason?: string;
}): Promise<{ error: Error | null }> {
  try {
    const { error } = await supabase.rpc('admin_moderate_idea', {
      p_idea_id: params.ideaId,
      p_moderation_status: params.moderationStatus,
      p_reason: params.reason?.trim() || null,
    });
    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Mark or unmark an idea as an official Open Community / Starter Initiative
 */
export async function adminSetIdeaStarterFlag(params: {
  ideaId: string;
  isCommunityStarter: boolean;
  reason?: string;
}): Promise<{ error: Error | null }> {
  try {
    const { error } = await supabase.rpc('admin_set_idea_starter_flag', {
      p_idea_id: params.ideaId,
      p_is_community_starter: params.isCommunityStarter,
      p_reason: params.reason?.trim() || null,
    });
    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Fetch platform settings (admin-only via RLS)
 */
export async function fetchAdminPlatformSettings(): Promise<{
  data: PlatformSetting[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase
      .from('platform_settings')
      .select('*')
      .order('key', { ascending: true });
    if (error) throw error;
    return { data: (data as PlatformSetting[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Update a platform setting via `admin_update_platform_setting` RPC
 */
export async function adminUpdatePlatformSetting(params: {
  key: string;
  value: Json;
  reason?: string;
}): Promise<{ data: PlatformSetting | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_update_platform_setting', {
      p_key: params.key,
      p_value: params.value,
      p_reason: params.reason?.trim() || null,
    });
    if (error) throw error;
    return { data: data as PlatformSetting, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch email delivery outbox summary metrics for admins (redacted, zero DM content)
 */
export async function fetchAdminEmailOutboxSummary(): Promise<{
  data: AdminEmailOutboxSummary | null;
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase.rpc('admin_get_email_outbox_summary');
    if (error) throw error;
    return { data: (data as unknown as AdminEmailOutboxSummary) || null, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Fetch paginated transactional/activity email outbox records for admin observability
 */
export async function fetchAdminEmailOutbox(filters?: {
  status?: 'all' | 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled';
  category?: 'all' | 'lifecycle' | 'activity';
  onlyRetried?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminEmailOutboxItem[]; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_list_email_outbox', {
      p_status: filters?.status ?? 'all',
      p_category: filters?.category ?? 'all',
      p_only_retried: filters?.onlyRetried ?? false,
      p_limit: filters?.limit ?? 30,
      p_offset: filters?.offset ?? 0,
    });
    if (error) throw error;
    return {
      data: (data as AdminEmailOutboxItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch recent structured email pipeline enqueue errors for admin diagnostics
 */
export async function fetchAdminEmailEnqueueErrors(
  limit = 25,
  offset = 0
): Promise<{ data: AdminEmailEnqueueErrorItem[]; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_list_email_enqueue_errors', {
      p_limit: limit,
      p_offset: offset,
    });
    if (error) throw error;
    return {
      data: (data as AdminEmailEnqueueErrorItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Fetch AI moderation events for Admin AI Moderation Log
 */
export async function fetchAdminAiModerationEvents(filters?: {
  appliedAction?: 'all' | 'allow' | 'pending_review' | 'warn' | 'suspend';
  reviewStatus?: 'all' | 'not_required' | 'pending_admin' | 'upheld' | 'overturned';
  onlyEscalated?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminAiModerationEventItem[]; error: Error | null }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.rpc as any)(
      'admin_list_ai_moderation_events',
      {
        p_applied_action: filters?.appliedAction ?? 'all',
        p_review_status: filters?.reviewStatus ?? 'all',
        p_only_escalated: filters?.onlyEscalated ?? false,
        p_limit: filters?.limit ?? 30,
        p_offset: filters?.offset ?? 0,
      }
    );
    if (error) throw error;
    return {
      data: (data as AdminAiModerationEventItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Uphold or overturn an AI moderation event (overturn restores pending_review ideas/comments)
 */
export async function adminReviewAiModerationEvent(params: {
  eventId: string;
  decision: 'upheld' | 'overturned';
  notes?: string;
}): Promise<{ error: Error | null }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.rpc as any)(
      'admin_review_ai_moderation_event',
      {
        p_event_id: params.eventId,
        p_decision: params.decision,
        p_notes: params.notes?.trim() || null,
      }
    );
    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Fetch content & warning moderation appeals for Admin Appeals Queue
 */
export async function fetchAdminModerationAppeals(filters?: {
  status?: ModerationAppealStatus | 'all';
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminModerationAppealItem[]; error: Error | null }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.rpc as any)(
      'admin_list_moderation_appeals',
      {
        p_status: filters?.status ?? 'all',
        p_limit: filters?.limit ?? 30,
        p_offset: filters?.offset ?? 0,
      }
    );
    if (error) throw error;
    return {
      data: (data as AdminModerationAppealItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

/**
 * Approve or reject a content/warning moderation appeal
 */
export async function adminResolveModerationAppeal(params: {
  appealId: string;
  decision: 'approved' | 'rejected';
  adminNotes?: string;
}): Promise<{ error: Error | null }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.rpc as any)(
      'admin_resolve_moderation_appeal',
      {
        p_appeal_id: params.appealId,
        p_decision: params.decision,
        p_admin_notes: params.adminNotes?.trim() || null,
      }
    );
    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

// ------------------------------------------------------------------------------
// Admin Communications Center RPCs & Worker Trigger
// ------------------------------------------------------------------------------
export async function searchAdminCommunicationRecipients(
  query: string,
  limit = 15
): Promise<{ data: AdminRecipientSearchResult[]; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_search_communication_recipients', {
      p_query: query.trim(),
      p_limit: limit,
    });
    if (error) throw error;
    return {
      data: (data as AdminRecipientSearchResult[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

export async function estimateAdminCommunicationAudience(params: {
  mode: AdminCommunicationMode;
  communicationClass: AdminCommunicationClass;
  channel: AdminCommunicationChannel;
  audienceSegment?: AdminAudienceSegment | null;
  targetUserId?: string | null;
  selectedUserIds?: string[];
}): Promise<{ data: AdminAudienceEstimate | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_estimate_communication_audience', {
      p_mode: params.mode,
      p_communication_class: params.communicationClass,
      p_channel: params.channel,
      p_audience_segment: params.audienceSegment ?? null,
      p_target_user_id: params.targetUserId ?? null,
      p_selected_user_ids: params.selectedUserIds ?? [],
    });
    if (error) throw error;
    return { data: data as unknown as AdminAudienceEstimate, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

export async function saveAdminCommunicationDraft(params: {
  draftId?: string | null;
  mode: AdminCommunicationMode;
  communicationClass: AdminCommunicationClass;
  channel: AdminCommunicationChannel;
  targetUserId?: string | null;
  audienceSegment?: AdminAudienceSegment | null;
  selectedUserIds?: string[];
  subject: string;
  body: string;
  ctaLabel?: string | null;
  ctaPath?: string | null;
}): Promise<{ data: AdminCommunicationItem | null; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_save_communication_draft', {
      p_draft_id: params.draftId ?? null,
      p_mode: params.mode,
      p_communication_class: params.communicationClass,
      p_channel: params.channel,
      p_target_user_id: params.targetUserId ?? null,
      p_audience_segment: params.audienceSegment ?? null,
      p_selected_user_ids: params.selectedUserIds ?? [],
      p_subject: params.subject,
      p_body: params.body,
      p_cta_label: params.ctaLabel?.trim() || null,
      p_cta_path: params.ctaPath?.trim() || null,
    });
    if (error) throw error;
    return { data: data as unknown as AdminCommunicationItem, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

export async function deleteAdminCommunicationDraft(
  draftId: string
): Promise<{ deleted: boolean; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_delete_communication_draft', {
      p_draft_id: draftId,
    });
    if (error) throw error;
    return { deleted: Boolean(data), error: null };
  } catch (err) {
    return { deleted: false, error: err as Error };
  }
}

export async function triggerAdminEmailWorkerFlush(
  batchSize = 25
): Promise<{ ok: boolean; summary?: unknown; error: Error | null }> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      throw new Error('Active administrator session required.');
    }

    const { data, error } = await supabase.functions.invoke('send-transactional-emails', {
      body: { batchSize },
    });

    if (error) {
      throw new Error(error.message || 'Email worker invocation failed.');
    }

    const payload = (data || null) as { ok?: boolean; error?: string } | null;
    if (payload && payload.ok === false) {
      throw new Error(payload.error || 'Email worker execution returned failure.');
    }

    return { ok: true, summary: data, error: null };
  } catch (err) {
    return { ok: false, error: err as Error };
  }
}

export async function sendAdminCommunication(params: {
  draftId?: string | null;
  mode: AdminCommunicationMode;
  communicationClass: AdminCommunicationClass;
  channel: AdminCommunicationChannel;
  targetUserId?: string | null;
  audienceSegment?: AdminAudienceSegment | null;
  selectedUserIds?: string[];
  subject: string;
  body: string;
  ctaLabel?: string | null;
  ctaPath?: string | null;
  idempotencyKey?: string | null;
}): Promise<{
  data: AdminCommunicationSendResult | null;
  workerFlushed: boolean;
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase.rpc('admin_send_communication', {
      p_draft_id: params.draftId ?? null,
      p_mode: params.mode,
      p_communication_class: params.communicationClass,
      p_channel: params.channel,
      p_target_user_id: params.targetUserId ?? null,
      p_audience_segment: params.audienceSegment ?? null,
      p_selected_user_ids: params.selectedUserIds ?? [],
      p_subject: params.subject,
      p_body: params.body,
      p_cta_label: params.ctaLabel?.trim() || null,
      p_cta_path: params.ctaPath?.trim() || null,
      p_idempotency_key: params.idempotencyKey ?? null,
    });
    if (error) throw error;

    const result = data as unknown as AdminCommunicationSendResult;
    let workerFlushed = false;
    if (result && result.email_queued_count > 0 && !result.already_sent) {
      const flushRes = await triggerAdminEmailWorkerFlush(
        Math.min(Math.max(result.email_queued_count, 5), 50)
      );
      workerFlushed = flushRes.ok;
    }

    return { data: result, workerFlushed, error: null };
  } catch (err) {
    return { data: null, workerFlushed: false, error: err as Error };
  }
}

export async function fetchAdminCommunications(filters?: {
  status?: 'all' | 'draft' | 'sent' | 'cancelled';
  mode?: 'all' | 'direct' | 'broadcast';
  limit?: number;
  offset?: number;
}): Promise<{ data: AdminCommunicationItem[]; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_list_communications', {
      p_status: filters?.status ?? 'all',
      p_mode: filters?.mode ?? 'all',
      p_limit: filters?.limit ?? 30,
      p_offset: filters?.offset ?? 0,
    });
    if (error) throw error;
    return {
      data: (data as AdminCommunicationItem[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

export async function fetchAdminCommunicationRecipients(
  communicationId: string,
  limit = 50,
  offset = 0
): Promise<{ data: AdminCommunicationRecipientDelivery[]; error: Error | null }> {
  try {
    const { data, error } = await supabase.rpc('admin_get_communication_recipients', {
      p_communication_id: communicationId,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) throw error;
    return {
      data: (data as AdminCommunicationRecipientDelivery[] | null) || [],
      error: null,
    };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

export async function previewAdminActivationNudges(): Promise<{
  data: ActivationNudgesPreviewResult | null;
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase.rpc('admin_preview_activation_nudges');
    if (error) throw error;
    return { data: data as unknown as ActivationNudgesPreviewResult, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

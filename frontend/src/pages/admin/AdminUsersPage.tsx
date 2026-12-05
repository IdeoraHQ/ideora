import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ShieldAlert,
  UserCheck,
  ChevronLeft,
  ChevronRight,
  MessageSquareText,
  Clock,
  XCircle,
  Users as UsersIcon,
  ArrowRight,
  Ban,
} from 'lucide-react';
import {
  fetchAdminUsers,
  adminUpdateUserRole,
  adminUpdateUserStatus,
  fetchAdminAccountReviewRequests,
  adminResolveAccountReviewRequest,
  type AdminUserItem,
} from '@/services/api/admin';
import { CustomSelect } from '@/components/common';
import type {
  AccountReviewStatus,
  AccountStatus,
  AdminAccountReviewRequestItem,
  UserRole,
} from '@/types';
import { cn } from '@/utils/cn';

const PAGE_SIZE = 20;

const ROLE_OPTIONS = [
  { label: 'All Roles', value: 'all' },
  { label: 'Founder', value: 'founder' },
  { label: 'Collaborator', value: 'collaborator' },
  { label: 'Admin', value: 'admin' },
];

const STATUS_OPTIONS = [
  { label: 'All Statuses', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Suspended', value: 'suspended' },
  { label: 'Banned', value: 'banned' },
];

const STATUS_BADGE: Record<AccountStatus, string> = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  suspended: 'bg-amber-50 text-amber-700 border-amber-200',
  banned: 'bg-rose-50 text-rose-700 border-rose-200',
};

const REVIEW_STATUS_BADGE: Record<AccountReviewStatus, string> = {
  pending: 'bg-brand-ice text-brand-royal border-brand-pale',
  approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not specified';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not specified';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}

export const AdminUsersPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'reviews' ? 'reviews' : 'users';

  const setActiveTab = (tab: 'users' | 'reviews') => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'reviews') {
      next.set('tab', 'reviews');
    } else {
      next.delete('tab');
    }
    setSearchParams(next, { replace: true });
  };

  // Users state
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<UserRole | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<AccountStatus | 'all'>('all');
  const [page, setPage] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // User action states
  const [targetRole, setTargetRole] = useState<UserRole>('collaborator');
  const [roleReason, setRoleReason] = useState('');
  const [confirmRoleOpen, setConfirmRoleOpen] = useState(false);

  const [targetStatus, setTargetStatus] = useState<AccountStatus>('active');
  const [statusReason, setStatusReason] = useState('');
  const [suspendedUntil, setSuspendedUntil] = useState('');
  const [confirmStatusOpen, setConfirmStatusOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  // Account Review Requests state
  const [reviews, setReviews] = useState<AdminAccountReviewRequestItem[]>([]);
  const [reviewFilter, setReviewFilter] = useState<AccountReviewStatus | 'all'>('pending');
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [loadingReviews, setLoadingReviews] = useState(true);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [adminNotes, setAdminNotes] = useState('');
  const [pendingDecision, setPendingDecision] = useState<'approved' | 'rejected' | null>(null);
  const [resolvingReview, setResolvingReview] = useState(false);
  const [reviewActionMsg, setReviewActionMsg] = useState<string | null>(null);
  const [reviewActionErr, setReviewActionErr] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: fetchErr } = await fetchAdminUsers({
      search,
      role: roleFilter,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    });

    if (fetchErr) {
      setError(fetchErr.message || 'Failed to load users.');
      setLoading(false);
      return;
    }

    const filtered =
      statusFilter === 'all'
        ? data
        : data.filter(
            (u) => (u.security_status?.account_status ?? 'active') === statusFilter
          );

    setUsers(filtered);
    setSelectedId((prev) => {
      if (prev && filtered.some((u) => u.id === prev)) return prev;
      return filtered[0]?.id ?? null;
    });
    setLoading(false);
  }, [search, roleFilter, statusFilter, page]);

  const loadReviews = useCallback(async () => {
    setLoadingReviews(true);
    setReviewsError(null);
    const { data, error: fetchErr } = await fetchAdminAccountReviewRequests({
      status: 'all',
      limit: 100,
      offset: 0,
    });

    if (fetchErr) {
      setReviewsError(fetchErr.message || 'Failed to load account review requests.');
      setLoadingReviews(false);
      return;
    }

    setReviews(data);
    setLoadingReviews(false);
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews]);

  const pendingReviewsCount = useMemo(
    () => reviews.filter((r) => r.status === 'pending').length,
    [reviews]
  );

  const filteredReviews = useMemo(() => {
    if (reviewFilter === 'all') return reviews;
    return reviews.filter((r) => r.status === reviewFilter);
  }, [reviews, reviewFilter]);

  useEffect(() => {
    setSelectedReviewId((prev) => {
      if (prev && filteredReviews.some((r) => r.id === prev)) return prev;
      return filteredReviews[0]?.id ?? null;
    });
  }, [filteredReviews]);

  const selectedReview =
    filteredReviews.find((r) => r.id === selectedReviewId) ?? null;

  useEffect(() => {
    setAdminNotes('');
    setPendingDecision(null);
    setReviewActionErr(null);
  }, [selectedReviewId]);

  const selectedUser = users.find((u) => u.id === selectedId) ?? null;

  const selectedUserLatestReview = useMemo(() => {
    if (!selectedUser) return null;
    return reviews.find((r) => r.user_id === selectedUser.id) ?? null;
  }, [selectedUser, reviews]);

  useEffect(() => {
    if (!selectedUser) return;
    setTargetRole(selectedUser.role);
    setTargetStatus(selectedUser.security_status?.account_status ?? 'active');
    setRoleReason('');
    setStatusReason('');
    setSuspendedUntil('');
    setConfirmRoleOpen(false);
    setConfirmStatusOpen(false);
    setActionMsg(null);
    setActionErr(null);
  }, [selectedUser]);

  const handleRoleUpdate = async () => {
    if (!selectedUser || saving) return;
    setSaving(true);
    setActionErr(null);
    setActionMsg(null);

    const { error: err } = await adminUpdateUserRole({
      targetUserId: selectedUser.id,
      newRole: targetRole,
      reason: roleReason,
    });

    setSaving(false);
    setConfirmRoleOpen(false);
    if (err) {
      setActionErr(err.message || 'Failed to update user role.');
      return;
    }
    setActionMsg(`Role updated to ${targetRole} for @${selectedUser.username}.`);
    await loadUsers();
  };

  const handleStatusUpdate = async () => {
    if (!selectedUser || saving) return;
    setSaving(true);
    setActionErr(null);
    setActionMsg(null);

    const { error: err } = await adminUpdateUserStatus({
      targetUserId: selectedUser.id,
      newStatus: targetStatus,
      reason: statusReason,
      suspendedUntil:
        targetStatus === 'suspended' && suspendedUntil
          ? new Date(suspendedUntil).toISOString()
          : null,
    });

    setSaving(false);
    setConfirmStatusOpen(false);
    if (err) {
      setActionErr(err.message || 'Failed to update account status.');
      return;
    }
    setActionMsg(
      `Account status updated to ${targetStatus} for @${selectedUser.username}.`
    );
    await loadUsers();
  };

  const handleResolveReview = async () => {
    if (!selectedReview || !pendingDecision || resolvingReview) return;
    setResolvingReview(true);
    setReviewActionErr(null);
    setReviewActionMsg(null);

    const { error: err } = await adminResolveAccountReviewRequest({
      requestId: selectedReview.id,
      decision: pendingDecision,
      adminNotes,
      restoreAccount: pendingDecision === 'approved',
    });

    setResolvingReview(false);
    if (err) {
      setReviewActionErr(err.message || 'Failed to resolve review request.');
      return;
    }

    const resolvedUsername = selectedReview.username;
    const wasApproved = pendingDecision === 'approved';
    setPendingDecision(null);
    setAdminNotes('');
    setReviewActionMsg(
      wasApproved
        ? `Approved review request for @${resolvedUsername} and restored account access.`
        : `Declined review request for @${resolvedUsername} and notified the user.`
    );

    await Promise.all([loadReviews(), loadUsers()]);
  };

  const handleRefreshActive = () => {
    if (activeTab === 'reviews') {
      void loadReviews();
    } else {
      void Promise.all([loadUsers(), loadReviews()]);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-light text-typography-navy font-heading tracking-tight">
            User Management &amp; Reviews
          </h1>
          <p className="text-xs text-typography-slate mt-0.5">
            Inspect accounts, manage platform roles, enforce suspensions or bans, and resolve user review requests.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefreshActive}
          disabled={loading || loadingReviews}
          className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-white px-4 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw
            className={cn('h-3.5 w-3.5', (loading || loadingReviews) && 'animate-spin')}
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-border pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('users')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all border',
            activeTab === 'users'
              ? 'border-brand-pale bg-brand-ice text-brand-royal shadow-xs'
              : 'border-surface-border bg-surface-white text-typography-slate hover:text-typography-navy'
          )}
        >
          <UsersIcon className="h-3.5 w-3.5" />
          <span>All Users</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('reviews')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all border',
            activeTab === 'reviews'
              ? 'border-brand-pale bg-brand-ice text-brand-royal shadow-xs'
              : 'border-surface-border bg-surface-white text-typography-slate hover:text-typography-navy'
          )}
        >
          <MessageSquareText className="h-3.5 w-3.5" />
          <span>Review Requests</span>
          {pendingReviewsCount > 0 && (
            <span className="inline-flex items-center justify-center rounded-full bg-brand-royal px-2 py-0.5 text-[10px] font-bold text-white">
              {pendingReviewsCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'users' ? (
        <>
          {/* Search & Filters */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-4 shadow-sm grid grid-cols-1 sm:grid-cols-4 gap-3 items-center">
            <div className="sm:col-span-2 relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setPage(0);
                  setSearch(e.target.value);
                }}
                placeholder="Search by username or full name..."
                className="w-full rounded-xl border border-surface-border bg-surface-soft py-2 pl-9 pr-3 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
            </div>
            <CustomSelect
              value={roleFilter}
              onChange={(val) => {
                setPage(0);
                setRoleFilter(val as UserRole | 'all');
              }}
              options={ROLE_OPTIONS}
              triggerClassName="bg-surface-soft"
            />
            <CustomSelect
              value={statusFilter}
              onChange={(val) => {
                setPage(0);
                setStatusFilter(val as AccountStatus | 'all');
              }}
              options={STATUS_OPTIONS}
              triggerClassName="bg-surface-soft"
            />
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-semibold text-functional-error">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="rounded-2xl border border-surface-border bg-surface-white p-12 flex items-center justify-center gap-2 text-sm text-typography-slate">
              <Loader2 className="h-5 w-5 animate-spin text-brand-royal" />
              <span>Loading users...</span>
            </div>
          ) : users.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
              <p className="text-sm font-semibold text-typography-navy">
                No users match your search or filters.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Users List */}
              <div className="lg:col-span-6 space-y-2.5">
                {users.map((u) => {
                  const status = u.security_status?.account_status ?? 'active';
                  const active = u.id === selectedId;
                  const hasPendingAppeal = reviews.some(
                    (r) => r.user_id === u.id && r.status === 'pending'
                  );
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => setSelectedId(u.id)}
                      className={cn(
                        'w-full text-left rounded-2xl border p-4 transition-all flex items-center justify-between gap-3',
                        active
                          ? 'border-brand-royal bg-brand-ice/40 shadow-sm'
                          : 'border-surface-border bg-surface-white hover:border-brand-light'
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-semibold text-typography-navy truncate">
                            {u.full_name}
                          </p>
                          {hasPendingAppeal && (
                            <span className="shrink-0 rounded-full bg-brand-royal px-2 py-0.5 text-[10px] font-bold text-white">
                              Appeal
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-typography-muted truncate">
                          @{u.username} &bull; Joined{' '}
                          {new Date(u.created_at).toLocaleDateString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="rounded-md bg-surface-soft px-2 py-0.5 text-[11px] font-semibold text-brand-royal border border-surface-border capitalize">
                          {u.role}
                        </span>
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize',
                            STATUS_BADGE[status]
                          )}
                        >
                          {status}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {/* Pagination */}
                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    disabled={page === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy disabled:opacity-50"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Previous
                  </button>
                  <span className="text-xs text-typography-muted">
                    Page {page + 1}
                  </span>
                  <button
                    type="button"
                    disabled={users.length < PAGE_SIZE}
                    onClick={() => setPage((p) => p + 1)}
                    className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy disabled:opacity-50"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Detail & Actions Panel */}
              {selectedUser && (
                <div className="lg:col-span-6 rounded-2xl border border-surface-border bg-surface-white p-6 shadow-sm space-y-5">
                  <div className="border-b border-surface-border pb-4">
                    <h2 className="text-lg font-semibold text-typography-navy font-heading break-words">
                      {selectedUser.full_name}
                    </h2>
                    <p className="text-xs text-typography-muted break-words">
                      @{selectedUser.username} &bull; ID: {selectedUser.id}
                    </p>
                    {selectedUser.bio && (
                      <p className="mt-2 text-xs text-typography-slate leading-relaxed break-words">
                        {selectedUser.bio}
                      </p>
                    )}
                    {selectedUser.skills?.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {selectedUser.skills.map((s) => (
                          <span
                            key={s}
                            className="rounded-md bg-surface-soft px-2 py-0.5 text-[11px] font-medium text-typography-navy border border-surface-border"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {selectedUserLatestReview && (
                    <div className="rounded-xl border border-brand-pale bg-brand-ice/60 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-0.5 min-w-0">
                        <p className="text-xs font-semibold text-brand-deep">
                          {selectedUserLatestReview.status === 'pending'
                            ? 'Pending Account Review Request'
                            : `Latest Review Request (${selectedUserLatestReview.status})`}
                        </p>
                        <p className="text-[11px] text-typography-slate truncate">
                          {selectedUserLatestReview.message}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setReviewFilter(selectedUserLatestReview.status);
                          setSelectedReviewId(selectedUserLatestReview.id);
                          setActiveTab('reviews');
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-brand-royal px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep transition-colors shrink-0 self-start sm:self-auto"
                      >
                        <span>Open Appeal</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {actionErr && (
                    <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-3 text-xs font-semibold text-functional-error">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{actionErr}</span>
                    </div>
                  )}
                  {actionMsg && (
                    <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>{actionMsg}</span>
                    </div>
                  )}

                  {/* Role Management */}
                  <div className="rounded-xl border border-surface-border bg-surface-soft/60 p-4 space-y-3">
                    <h3 className="text-xs font-bold text-typography-navy uppercase tracking-wider flex items-center gap-1.5">
                      <UserCheck className="h-3.5 w-3.5 text-brand-royal" />
                      Role Management
                    </h3>
                    <CustomSelect
                      value={targetRole}
                      onChange={(val) => setTargetRole(val as UserRole)}
                      options={ROLE_OPTIONS.filter((o) => o.value !== 'all')}
                    />
                    <input
                      type="text"
                      value={roleReason}
                      onChange={(e) => setRoleReason(e.target.value)}
                      placeholder="Reason for role change (logged to audit trail)..."
                      className="w-full rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                    />
                    {confirmRoleOpen ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleRoleUpdate}
                          disabled={saving}
                          className="rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep disabled:opacity-60"
                        >
                          {saving ? 'Updating...' : `Confirm Role: ${targetRole}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRoleOpen(false)}
                          className="rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-xs font-semibold text-typography-slate"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={targetRole === selectedUser.role}
                        onClick={() => setConfirmRoleOpen(true)}
                        className="rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep disabled:opacity-50"
                      >
                        Update Role
                      </button>
                    )}
                  </div>

                  {/* Account Status Management */}
                  <div className="rounded-xl border border-surface-border bg-surface-soft/60 p-4 space-y-3">
                    <h3 className="text-xs font-bold text-typography-navy uppercase tracking-wider flex items-center gap-1.5">
                      <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                      Account Status
                    </h3>
                    <CustomSelect
                      value={targetStatus}
                      onChange={(val) => setTargetStatus(val as AccountStatus)}
                      options={STATUS_OPTIONS.filter((o) => o.value !== 'all')}
                    />
                    {targetStatus === 'suspended' && (
                      <input
                        type="datetime-local"
                        value={suspendedUntil}
                        onChange={(e) => setSuspendedUntil(e.target.value)}
                        className="w-full rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                      />
                    )}
                    <input
                      type="text"
                      value={statusReason}
                      onChange={(e) => setStatusReason(e.target.value)}
                      placeholder="Reason for status change..."
                      className="w-full rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                    />
                    {confirmStatusOpen ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleStatusUpdate}
                          disabled={saving}
                          className="rounded-xl bg-functional-error px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                        >
                          {saving
                            ? 'Updating...'
                            : `Confirm Status: ${targetStatus}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmStatusOpen(false)}
                          className="rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-xs font-semibold text-typography-slate"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmStatusOpen(true)}
                        className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        Apply Account Status
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        /* Review Requests Queue Tab */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-surface-border bg-surface-white p-3.5 shadow-sm">
            <div className="inline-flex flex-wrap rounded-xl bg-surface-soft p-1 border border-surface-border gap-1">
              {(
                [
                  { value: 'pending', label: 'Pending' },
                  { value: 'approved', label: 'Approved' },
                  { value: 'rejected', label: 'Declined' },
                  { value: 'all', label: 'All Requests' },
                ] as { value: AccountReviewStatus | 'all'; label: string }[]
              ).map((opt) => {
                const count =
                  opt.value === 'all'
                    ? reviews.length
                    : reviews.filter((r) => r.status === opt.value).length;
                const active = reviewFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setReviewFilter(opt.value)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                      active
                        ? 'bg-surface-white text-brand-royal shadow-2xs border border-surface-border/70'
                        : 'text-typography-slate hover:text-typography-navy'
                    )}
                  >
                    <span>{opt.label}</span>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                        active
                          ? 'bg-brand-ice text-brand-royal'
                          : 'bg-surface-light text-typography-muted'
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {reviewsError && (
            <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-semibold text-functional-error">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{reviewsError}</span>
            </div>
          )}

          {reviewActionMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{reviewActionMsg}</span>
            </div>
          )}

          {loadingReviews ? (
            <div className="rounded-2xl border border-surface-border bg-surface-white p-12 flex items-center justify-center gap-2 text-sm text-typography-slate">
              <Loader2 className="h-5 w-5 animate-spin text-brand-royal" />
              <span>Loading review requests...</span>
            </div>
          ) : filteredReviews.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center space-y-2">
              <MessageSquareText className="mx-auto h-7 w-7 text-typography-muted" />
              <p className="text-sm font-semibold text-typography-navy">
                No {reviewFilter === 'all' ? '' : `${reviewFilter} `}review requests found.
              </p>
              <p className="text-xs text-typography-slate">
                When a banned or suspended user submits an appeal, it will appear here and trigger an admin notification.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Review Requests List */}
              <div className="lg:col-span-5 space-y-2.5">
                {filteredReviews.map((req) => {
                  const active = req.id === selectedReviewId;
                  return (
                    <button
                      key={req.id}
                      type="button"
                      onClick={() => setSelectedReviewId(req.id)}
                      className={cn(
                        'w-full text-left rounded-2xl border p-4 transition-all space-y-2',
                        active
                          ? 'border-brand-royal bg-brand-ice/40 shadow-sm'
                          : 'border-surface-border bg-surface-white hover:border-brand-light'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-typography-navy truncate">
                            {req.full_name}
                          </p>
                          <p className="text-xs text-typography-muted truncate">
                            @{req.username} &bull; {formatDateTime(req.created_at)}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize',
                              STATUS_BADGE[req.restriction_status]
                            )}
                          >
                            {req.restriction_status}
                          </span>
                          <span
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize',
                              REVIEW_STATUS_BADGE[req.status]
                            )}
                          >
                            {req.status === 'rejected' ? 'Declined' : req.status}
                          </span>
                        </div>
                      </div>
                      <p className="text-xs text-typography-slate line-clamp-2 leading-relaxed break-words">
                        {req.message}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Selected Review Detail & Resolution Panel */}
              {selectedReview && (
                <div className="lg:col-span-7 rounded-2xl border border-surface-border bg-surface-white p-6 shadow-sm space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-surface-border pb-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-lg font-semibold text-typography-navy font-heading break-words">
                          {selectedReview.full_name}
                        </h2>
                        <span
                          className={cn(
                            'rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize',
                            REVIEW_STATUS_BADGE[selectedReview.status]
                          )}
                        >
                          {selectedReview.status === 'rejected'
                            ? 'Declined'
                            : selectedReview.status}
                        </span>
                      </div>
                      <p className="text-xs text-typography-muted break-words mt-0.5">
                        @{selectedReview.username} &bull; User ID: {selectedReview.user_id}
                      </p>
                    </div>

                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold capitalize shrink-0',
                        STATUS_BADGE[selectedReview.current_account_status ?? selectedReview.restriction_status]
                      )}
                    >
                      {selectedReview.restriction_status === 'banned' ? (
                        <Ban className="h-3.5 w-3.5" />
                      ) : (
                        <Clock className="h-3.5 w-3.5" />
                      )}
                      <span>
                        Current: {selectedReview.current_account_status ?? 'unknown'}
                      </span>
                    </span>
                  </div>

                  {/* Restriction Metadata Snapshot */}
                  <div className="rounded-xl border border-surface-border bg-surface-soft/70 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-typography-muted">
                        Restriction at Submission
                      </span>
                      <span className="mt-0.5 block font-semibold text-typography-navy capitalize">
                        {selectedReview.restriction_status}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-typography-muted">
                        Submitted On
                      </span>
                      <span className="mt-0.5 block font-medium text-typography-navy">
                        {formatDateTime(selectedReview.created_at)}
                      </span>
                    </div>
                    {selectedReview.restriction_status === 'suspended' && (
                      <>
                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wider text-typography-muted">
                            Suspension Start
                          </span>
                          <span className="mt-0.5 block font-medium text-typography-navy">
                            {formatDateTime(selectedReview.restricted_since)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wider text-typography-muted">
                            Suspension Expiry
                          </span>
                          <span className="mt-0.5 block font-medium text-typography-navy">
                            {selectedReview.suspended_until
                              ? formatDateTime(selectedReview.suspended_until)
                              : 'No expiry set'}
                          </span>
                        </div>
                      </>
                    )}
                    <div className="sm:col-span-2 border-t border-surface-border/60 pt-2.5">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-typography-muted">
                        Disclosed Restriction Reason
                      </span>
                      <span className="mt-0.5 block text-typography-navy leading-relaxed break-words">
                        {selectedReview.restriction_reason || 'No reason recorded.'}
                      </span>
                    </div>
                  </div>

                  {/* User Appeal Message */}
                  <div className="rounded-xl border border-brand-pale bg-brand-ice/40 p-4 space-y-1.5">
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-brand-deep">
                      User&rsquo;s Review Explanation
                    </span>
                    <p className="text-sm text-typography-navy leading-relaxed break-words whitespace-pre-wrap">
                      {selectedReview.message}
                    </p>
                  </div>

                  {reviewActionErr && (
                    <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-3 text-xs font-semibold text-functional-error">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{reviewActionErr}</span>
                    </div>
                  )}

                  {selectedReview.status === 'pending' ? (
                    <div className="rounded-xl border border-surface-border bg-surface-soft/50 p-4 space-y-3.5">
                      <div className="space-y-1">
                        <label
                          htmlFor="admin-review-notes"
                          className="block text-xs font-bold uppercase tracking-wider text-typography-navy"
                        >
                          Decision Notes (included in user notification)
                        </label>
                        <textarea
                          id="admin-review-notes"
                          rows={3}
                          maxLength={2000}
                          value={adminNotes}
                          onChange={(e) => setAdminNotes(e.target.value)}
                          placeholder="Add an explanation for approving/restoring or declining this appeal..."
                          className="w-full rounded-xl border border-surface-border bg-surface-white px-3.5 py-2.5 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                        />
                      </div>

                      {pendingDecision ? (
                        <div className="rounded-xl border border-brand-pale bg-surface-white p-3.5 space-y-3">
                          <p className="text-xs font-medium text-typography-navy leading-relaxed">
                            {pendingDecision === 'approved'
                              ? `Confirm approval of @${selectedReview.username}'s review request? This will immediately restore their account status to Active and notify them.`
                              : `Confirm declining @${selectedReview.username}'s review request? Their account restriction will remain active and they will be notified.`}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleResolveReview()}
                              disabled={resolvingReview}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-60',
                                pendingDecision === 'approved'
                                  ? 'bg-emerald-600 hover:bg-emerald-700'
                                  : 'bg-functional-error hover:opacity-90'
                              )}
                            >
                              {resolvingReview && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              <span>
                                {resolvingReview
                                  ? 'Processing...'
                                  : pendingDecision === 'approved'
                                    ? 'Confirm Approve & Restore Access'
                                    : 'Confirm Decline Appeal'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={resolvingReview}
                              onClick={() => setPendingDecision(null)}
                              className="rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs font-semibold text-typography-slate"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => setPendingDecision('approved')}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Approve &amp; Restore Access</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDecision('rejected')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 transition-colors"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Decline Request</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-surface-border bg-surface-soft/50 p-4 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold uppercase tracking-wider text-typography-navy">
                          Resolution Recorded
                        </span>
                        <span className="text-typography-muted">
                          {selectedReview.reviewed_at
                            ? formatDateTime(selectedReview.reviewed_at)
                            : 'Timestamp unavailable'}
                        </span>
                      </div>
                      <p className="text-typography-slate">
                        Reviewed by{' '}
                        <span className="font-semibold text-typography-navy">
                          @{selectedReview.reviewer_username || 'admin'}
                        </span>
                      </p>
                      {selectedReview.admin_notes && (
                        <div className="rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-typography-navy leading-relaxed break-words">
                          {selectedReview.admin_notes}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

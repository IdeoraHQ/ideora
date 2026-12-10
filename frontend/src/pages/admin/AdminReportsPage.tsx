import React, { useEffect, useState, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Flag,
  ChevronLeft,
  ChevronRight,
  Bot,
  Scale,
  ShieldAlert,
} from 'lucide-react';
import {
  fetchAdminReports,
  adminResolveReport,
  fetchAdminAiModerationEvents,
  adminReviewAiModerationEvent,
  fetchAdminModerationAppeals,
  adminResolveModerationAppeal,
} from '@/services/api/admin';
import { CustomSelect } from '@/components/common';
import type {
  AdminAiModerationEventItem,
  AdminModerationAppealItem,
  ModerationAppealStatus,
  Report,
  ReportStatus,
  ReportTargetType,
} from '@/types';
import { cn } from '@/utils/cn';

const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  { label: 'All Statuses', value: 'all' },
  { label: 'Open', value: 'open' },
  { label: 'Investigating', value: 'investigating' },
  { label: 'Resolved', value: 'resolved' },
  { label: 'Dismissed', value: 'dismissed' },
];

const TARGET_OPTIONS = [
  { label: 'All Target Types', value: 'all' },
  { label: 'Idea', value: 'idea' },
  { label: 'Comment', value: 'comment' },
  { label: 'Profile', value: 'profile' },
  { label: 'Project', value: 'project' },
];

const STATUS_BADGE: Record<ReportStatus, string> = {
  open: 'bg-rose-50 text-rose-700 border-rose-200',
  investigating: 'bg-amber-50 text-amber-700 border-amber-200',
  resolved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  dismissed: 'bg-surface-light text-typography-slate border-surface-border',
};

export const AdminReportsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const activeTab: 'reports' | 'ai-log' | 'appeals' =
    rawTab === 'ai-log'
      ? 'ai-log'
      : rawTab === 'appeals'
        ? 'appeals'
        : 'reports';

  const setActiveTab = (tab: 'reports' | 'ai-log' | 'appeals') => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'reports') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    setSearchParams(next, { replace: true });
  };

  const [reports, setReports] = useState<Report[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ReportStatus | 'all'>('all');
  const [targetFilter, setTargetFilter] = useState<ReportTargetType | 'all'>('all');
  const [page, setPage] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newStatus, setNewStatus] = useState<ReportStatus>('investigating');
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  // AI Moderation Log state
  const [aiEvents, setAiEvents] = useState<AdminAiModerationEventItem[]>([]);
  const [loadingAi, setLoadingAi] = useState(false);
  const [aiActionFilter, setAiActionFilter] = useState<
    'all' | 'allow' | 'pending_review' | 'warn' | 'suspend'
  >('all');
  const [onlyEscalated, setOnlyEscalated] = useState(false);
  const [aiNotesById, setAiNotesById] = useState<Record<string, string>>({});
  const [reviewingEventId, setReviewingEventId] = useState<string | null>(null);

  // Content & Warning Moderation Appeals state
  const [appeals, setAppeals] = useState<AdminModerationAppealItem[]>([]);
  const [loadingAppeals, setLoadingAppeals] = useState(false);
  const [appealStatusFilter, setAppealStatusFilter] = useState<
    ModerationAppealStatus | 'all'
  >('pending');
  const [appealNotesById, setAppealNotesById] = useState<Record<string, string>>({});
  const [resolvingAppealId, setResolvingAppealId] = useState<string | null>(null);
  const [modFeedbackMsg, setModFeedbackMsg] = useState<string | null>(null);
  const [modFeedbackErr, setModFeedbackErr] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: fetchErr } = await fetchAdminReports({
      status: statusFilter,
      targetType: targetFilter,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    });

    if (fetchErr) {
      setError(fetchErr.message || 'Failed to load reports.');
      setLoading(false);
      return;
    }

    setReports(data);
    setSelectedId((prev) => {
      if (prev && data.some((r) => r.id === prev)) return prev;
      return data[0]?.id ?? null;
    });
    setLoading(false);
  }, [statusFilter, targetFilter, page]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const loadAiEvents = useCallback(async () => {
    setLoadingAi(true);
    const { data, error: fetchErr } = await fetchAdminAiModerationEvents({
      appliedAction: aiActionFilter,
      onlyEscalated,
      limit: 40,
      offset: 0,
    });
    setLoadingAi(false);
    if (fetchErr) {
      setModFeedbackErr(fetchErr.message || 'Failed to load AI moderation log.');
      return;
    }
    setAiEvents(data);
  }, [aiActionFilter, onlyEscalated]);

  const loadAppeals = useCallback(async () => {
    setLoadingAppeals(true);
    const { data, error: fetchErr } = await fetchAdminModerationAppeals({
      status: appealStatusFilter,
      limit: 40,
      offset: 0,
    });
    setLoadingAppeals(false);
    if (fetchErr) {
      setModFeedbackErr(fetchErr.message || 'Failed to load moderation appeals.');
      return;
    }
    setAppeals(data);
  }, [appealStatusFilter]);

  useEffect(() => {
    if (activeTab === 'ai-log') {
      void loadAiEvents();
    } else if (activeTab === 'appeals') {
      void loadAppeals();
    }
  }, [activeTab, loadAiEvents, loadAppeals]);

  const handleReviewAiEvent = async (
    eventId: string,
    decision: 'upheld' | 'overturned'
  ) => {
    if (reviewingEventId) return;
    setReviewingEventId(eventId);
    setModFeedbackMsg(null);
    setModFeedbackErr(null);
    const { error: err } = await adminReviewAiModerationEvent({
      eventId,
      decision,
      notes: aiNotesById[eventId],
    });
    setReviewingEventId(null);
    if (err) {
      setModFeedbackErr(err.message);
      return;
    }
    setModFeedbackMsg(`AI moderation event marked as ${decision}.`);
    await loadAiEvents();
  };

  const handleResolveAppeal = async (
    appealId: string,
    decision: 'approved' | 'rejected'
  ) => {
    if (resolvingAppealId) return;
    setResolvingAppealId(appealId);
    setModFeedbackMsg(null);
    setModFeedbackErr(null);
    const { error: err } = await adminResolveModerationAppeal({
      appealId,
      decision,
      adminNotes: appealNotesById[appealId],
    });
    setResolvingAppealId(null);
    if (err) {
      setModFeedbackErr(err.message);
      return;
    }
    setModFeedbackMsg(`Moderation appeal ${decision} and user notified.`);
    await loadAppeals();
  };

  const selectedReport = reports.find((r) => r.id === selectedId) ?? null;

  useEffect(() => {
    if (!selectedReport) return;
    setNewStatus(
      selectedReport.status === 'open' ? 'investigating' : selectedReport.status
    );
    setResolutionNotes(selectedReport.resolution_notes ?? '');
    setConfirmOpen(false);
    setActionMsg(null);
    setActionErr(null);
  }, [selectedReport]);

  const handleResolve = async () => {
    if (!selectedReport || saving) return;
    setSaving(true);
    setActionErr(null);
    setActionMsg(null);

    const { error: err } = await adminResolveReport({
      reportId: selectedReport.id,
      newStatus,
      resolutionNotes,
    });

    setSaving(false);
    setConfirmOpen(false);
    if (err) {
      setActionErr(err.message || 'Failed to update report.');
      return;
    }

    setActionMsg(`Report marked as "${newStatus}".`);
    await loadReports();
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-light text-typography-navy font-heading tracking-tight">
            Reports Management
          </h1>
          <p className="text-xs text-typography-slate mt-0.5">
            Investigate user-submitted complaints and record moderation resolutions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (activeTab === 'reports') void loadReports();
            else if (activeTab === 'ai-log') void loadAiEvents();
            else void loadAppeals();
          }}
          disabled={loading || loadingAi || loadingAppeals}
          className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-white px-4 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw
            className={cn(
              'h-3.5 w-3.5',
              (loading || loadingAi || loadingAppeals) && 'animate-spin'
            )}
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-border pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('reports')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all border',
            activeTab === 'reports'
              ? 'border-brand-pale bg-brand-ice text-brand-royal shadow-xs'
              : 'border-surface-border bg-surface-white text-typography-slate hover:text-typography-navy'
          )}
        >
          <Flag className="h-3.5 w-3.5" />
          <span>User Reports</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('ai-log')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all border',
            activeTab === 'ai-log'
              ? 'border-brand-pale bg-brand-ice text-brand-royal shadow-xs'
              : 'border-surface-border bg-surface-white text-typography-slate hover:text-typography-navy'
          )}
        >
          <Bot className="h-3.5 w-3.5" />
          <span>AI Moderation Log</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('appeals')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all border',
            activeTab === 'appeals'
              ? 'border-brand-pale bg-brand-ice text-brand-royal shadow-xs'
              : 'border-surface-border bg-surface-white text-typography-slate hover:text-typography-navy'
          )}
        >
          <Scale className="h-3.5 w-3.5" />
          <span>Moderation Appeals</span>
        </button>
      </div>

      {activeTab === 'ai-log' ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-surface-border bg-surface-white p-4 shadow-sm flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-[200px]">
              <CustomSelect
                value={aiActionFilter}
                onChange={(val) =>
                  setAiActionFilter(
                    val as 'all' | 'allow' | 'pending_review' | 'warn' | 'suspend'
                  )
                }
                options={[
                  { label: 'All Applied Actions', value: 'all' },
                  { label: 'Allow', value: 'allow' },
                  { label: 'Pending Review', value: 'pending_review' },
                  { label: 'Warn', value: 'warn' },
                  { label: 'Suspend', value: 'suspend' },
                ]}
                triggerClassName="bg-surface-soft"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-typography-navy cursor-pointer">
              <input
                type="checkbox"
                checked={onlyEscalated}
                onChange={(e) => setOnlyEscalated(e.target.checked)}
                className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
              />
              <span>Only Escalated for Ban Review</span>
            </label>
          </div>

          {modFeedbackErr && (
            <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-3.5 text-xs font-semibold text-functional-error">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{modFeedbackErr}</span>
            </div>
          )}
          {modFeedbackMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{modFeedbackMsg}</span>
            </div>
          )}

          {loadingAi ? (
            <div className="rounded-2xl border border-surface-border bg-surface-white p-12 flex items-center justify-center gap-2 text-sm text-typography-slate">
              <Loader2 className="h-5 w-5 animate-spin text-brand-royal" />
              <span>Loading AI moderation events...</span>
            </div>
          ) : aiEvents.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
              <p className="text-sm font-semibold text-typography-navy">
                No AI moderation events recorded for the selected filters.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {aiEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-2xl border border-surface-border bg-surface-white p-5 shadow-sm space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-surface-border bg-surface-soft px-2 py-0.5 text-[10px] font-bold uppercase text-typography-navy">
                        {ev.target_type}
                      </span>
                      <span className="rounded-full border border-brand-pale bg-brand-ice px-2.5 py-0.5 text-[10px] font-semibold text-brand-royal uppercase">
                        Action: {ev.applied_action.replace('_', ' ')}
                      </span>
                      <span className="text-[11px] text-typography-slate font-medium">
                        {ev.primary_category} &bull; conf{' '}
                        {Number(ev.confidence).toFixed(2)} &bull; {ev.classification_source}
                      </span>
                      {ev.escalated_for_ban_review && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[10px] font-bold text-rose-700">
                          <ShieldAlert className="h-3 w-3" />
                          Human Ban Review Required
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-semibold capitalize text-typography-muted">
                      Review: {ev.review_status.replace('_', ' ')}
                    </span>
                  </div>

                  <p className="text-xs text-typography-navy">
                    User: <span className="font-semibold">@{ev.username}</span> (
                    {ev.full_name}) &bull; {new Date(ev.created_at).toLocaleString()}
                  </p>

                  {ev.rationale && (
                    <p className="text-xs text-typography-slate">{ev.rationale}</p>
                  )}

                  {ev.content_excerpt && (
                    <p className="rounded-xl border border-surface-border bg-surface-soft p-3 text-xs text-typography-navy break-words">
                      {ev.content_excerpt}
                    </p>
                  )}

                  {ev.escalated_for_ban_review && (
                    <div className="pt-1">
                      <Link
                        to="/admin/users"
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-royal hover:underline"
                      >
                        Open User Management to confirm permanent ban if warranted &rarr;
                      </Link>
                    </div>
                  )}

                  {ev.review_status === 'pending_admin' && (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-2 border-t border-surface-border">
                      <input
                        type="text"
                        value={aiNotesById[ev.id] || ''}
                        onChange={(e) =>
                          setAiNotesById((prev) => ({
                            ...prev,
                            [ev.id]: e.target.value,
                          }))
                        }
                        placeholder="Optional moderator notes..."
                        className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3 py-1.5 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={reviewingEventId === ev.id}
                          onClick={() => void handleReviewAiEvent(ev.id, 'upheld')}
                          className="rounded-xl border border-surface-border bg-surface-white px-3.5 py-1.5 text-xs font-semibold text-typography-navy hover:bg-surface-soft disabled:opacity-60"
                        >
                          Uphold
                        </button>
                        <button
                          type="button"
                          disabled={reviewingEventId === ev.id}
                          onClick={() => void handleReviewAiEvent(ev.id, 'overturned')}
                          className="rounded-xl bg-brand-royal px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep disabled:opacity-60"
                        >
                          Overturn &amp; Restore
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === 'appeals' ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-surface-border bg-surface-white p-4 shadow-sm flex flex-wrap items-center gap-4">
            <div className="min-w-[200px]">
              <CustomSelect
                value={appealStatusFilter}
                onChange={(val) =>
                  setAppealStatusFilter(val as ModerationAppealStatus | 'all')
                }
                options={[
                  { label: 'Pending Appeals', value: 'pending' },
                  { label: 'Approved Appeals', value: 'approved' },
                  { label: 'Rejected Appeals', value: 'rejected' },
                  { label: 'All Appeals', value: 'all' },
                ]}
                triggerClassName="bg-surface-soft"
              />
            </div>
          </div>

          {modFeedbackErr && (
            <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-3.5 text-xs font-semibold text-functional-error">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{modFeedbackErr}</span>
            </div>
          )}
          {modFeedbackMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{modFeedbackMsg}</span>
            </div>
          )}

          {loadingAppeals ? (
            <div className="rounded-2xl border border-surface-border bg-surface-white p-12 flex items-center justify-center gap-2 text-sm text-typography-slate">
              <Loader2 className="h-5 w-5 animate-spin text-brand-royal" />
              <span>Loading moderation appeals...</span>
            </div>
          ) : appeals.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
              <p className="text-sm font-semibold text-typography-navy">
                No moderation appeals match the selected filter.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {appeals.map((appeal) => (
                <div
                  key={appeal.id}
                  className="rounded-2xl border border-surface-border bg-surface-white p-5 shadow-sm space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-surface-border bg-surface-soft px-2 py-0.5 text-[10px] font-bold uppercase text-typography-navy">
                        {appeal.target_type}
                      </span>
                      <span className="text-xs font-semibold text-typography-navy">
                        @{appeal.username} ({appeal.full_name})
                      </span>
                    </div>
                    <span className="rounded-full border border-surface-border px-2.5 py-0.5 text-[10px] font-semibold capitalize text-typography-slate">
                      {appeal.status}
                    </span>
                  </div>

                  <p className="rounded-xl border border-surface-border bg-surface-soft p-3 text-xs text-typography-navy break-words">
                    {appeal.appeal_reason}
                  </p>

                  {appeal.admin_notes && (
                    <p className="text-xs text-typography-slate">
                      Admin Notes: {appeal.admin_notes}
                    </p>
                  )}

                  {appeal.status === 'pending' && (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-2 border-t border-surface-border">
                      <input
                        type="text"
                        value={appealNotesById[appeal.id] || ''}
                        onChange={(e) =>
                          setAppealNotesById((prev) => ({
                            ...prev,
                            [appeal.id]: e.target.value,
                          }))
                        }
                        placeholder="Moderator resolution notes..."
                        className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3 py-1.5 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={resolvingAppealId === appeal.id}
                          onClick={() =>
                            void handleResolveAppeal(appeal.id, 'rejected')
                          }
                          className="rounded-xl border border-surface-border bg-surface-white px-3.5 py-1.5 text-xs font-semibold text-typography-navy hover:bg-surface-soft disabled:opacity-60"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          disabled={resolvingAppealId === appeal.id}
                          onClick={() =>
                            void handleResolveAppeal(appeal.id, 'approved')
                          }
                          className="rounded-xl bg-brand-royal px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep disabled:opacity-60"
                        >
                          Approve &amp; Restore
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
      {/* Filters */}
      <div className="rounded-2xl border border-surface-border bg-surface-white p-4 shadow-sm flex flex-wrap items-center gap-4">
        <div className="min-w-[200px]">
          <CustomSelect
            value={statusFilter}
            onChange={(val) => {
              setPage(0);
              setStatusFilter(val as ReportStatus | 'all');
            }}
            options={STATUS_OPTIONS}
            triggerClassName="bg-surface-soft"
          />
        </div>
        <div className="min-w-[200px]">
          <CustomSelect
            value={targetFilter}
            onChange={(val) => {
              setPage(0);
              setTargetFilter(val as ReportTargetType | 'all');
            }}
            options={TARGET_OPTIONS}
            triggerClassName="bg-surface-soft"
          />
        </div>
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
          <span>Loading reports...</span>
        </div>
      ) : reports.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
          <p className="text-sm font-semibold text-typography-navy">
            No reports match the selected filters.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 space-y-2.5">
            {reports.map((rep) => {
              const active = rep.id === selectedId;
              return (
                <button
                  key={rep.id}
                  type="button"
                  onClick={() => setSelectedId(rep.id)}
                  className={cn(
                    'w-full text-left rounded-2xl border p-4 transition-all',
                    active
                      ? 'border-brand-royal bg-brand-ice/40 shadow-sm'
                      : 'border-surface-border bg-surface-white hover:border-brand-light'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-typography-slate uppercase">
                      {rep.target_type}
                    </span>
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize',
                        STATUS_BADGE[rep.status]
                      )}
                    >
                      {rep.status}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm font-semibold text-typography-navy line-clamp-1">
                    {rep.reason}
                  </p>
                  <p className="mt-1 text-[11px] text-typography-muted">
                    Reported by @{rep.reporter?.username ?? 'unknown'} &bull;{' '}
                    {new Date(rep.created_at).toLocaleDateString()}
                  </p>
                </button>
              );
            })}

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
                disabled={reports.length < PAGE_SIZE}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy disabled:opacity-50"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {selectedReport && (
            <div className="lg:col-span-7 rounded-2xl border border-surface-border bg-surface-white p-6 shadow-sm space-y-5">
              <div className="border-b border-surface-border pb-4">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-surface-soft px-2.5 py-0.5 text-[11px] font-semibold text-typography-navy border border-surface-border uppercase">
                  <Flag className="h-3 w-3 text-rose-600" />
                  {selectedReport.target_type}
                </span>
                <h2 className="mt-2 text-lg font-semibold text-typography-navy font-heading">
                  {selectedReport.reason}
                </h2>
                <p className="mt-1 text-xs text-typography-muted">
                  Target ID: {selectedReport.target_id} &bull; Reporter: @
                  {selectedReport.reporter?.username ?? 'unknown'}
                </p>
              </div>

              {selectedReport.details && (
                <div className="text-xs text-typography-slate">
                  <p className="font-semibold text-typography-navy mb-1">
                    Reporter Details
                  </p>
                  <p className="rounded-xl bg-surface-soft p-3 border border-surface-border whitespace-pre-line">
                    {selectedReport.details}
                  </p>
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

              <div className="border-t border-surface-border pt-4 space-y-3">
                <div className="max-w-xs">
                  <label className="block text-xs font-bold text-typography-navy mb-1.5">
                    Update Report Status
                  </label>
                  <CustomSelect
                    value={newStatus}
                    onChange={(val) => setNewStatus(val as ReportStatus)}
                    options={STATUS_OPTIONS.filter(
                      (o) => o.value !== 'all' && o.value !== 'open'
                    )}
                    triggerClassName="bg-surface-soft"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-typography-navy mb-1.5">
                    Resolution Notes
                  </label>
                  <textarea
                    rows={3}
                    value={resolutionNotes}
                    onChange={(e) => setResolutionNotes(e.target.value)}
                    placeholder="Document investigation findings and action taken..."
                    className="w-full rounded-xl border border-surface-border bg-surface-soft p-3 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                </div>

                {confirmOpen ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleResolve}
                      disabled={saving}
                      className="rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep disabled:opacity-60"
                    >
                      {saving
                        ? 'Saving...'
                        : `Confirm Status: ${newStatus}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmOpen(false)}
                      className="rounded-xl border border-surface-border bg-surface-white px-3 py-2 text-xs font-semibold text-typography-slate"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(true)}
                    className="rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep"
                  >
                    Update Report
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
};


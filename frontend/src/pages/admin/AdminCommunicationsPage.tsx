import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Mail,
  Send,
  Users,
  UserCheck,
  FileEdit,
  History,
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Trash2,
  Search,
  Lock,
  Sparkles,
  Bell,
  X,
  ExternalLink,
  ShieldAlert,
  Play,
  Save,
} from 'lucide-react';
import {
  deleteAdminCommunicationDraft,
  estimateAdminCommunicationAudience,
  fetchAdminCommunicationRecipients,
  fetchAdminCommunications,
  fetchAdminEmailOutboxSummary,
  saveAdminCommunicationDraft,
  searchAdminCommunicationRecipients,
  sendAdminCommunication,
  triggerAdminEmailWorkerFlush,
} from '@/services/api/admin';
import { CustomSelect } from '@/components/common';
import type {
  AdminAudienceEstimate,
  AdminAudienceSegment,
  AdminCommunicationChannel,
  AdminCommunicationClass,
  AdminCommunicationItem,
  AdminCommunicationMode,
  AdminCommunicationRecipientDelivery,
  AdminEmailOutboxSummary,
  AdminRecipientSearchResult,
} from '@/types';
import { cn } from '@/utils/cn';

type ActiveTab = 'direct' | 'broadcast' | 'drafts' | 'history';

const CHANNEL_OPTIONS: Array<{ label: string; value: AdminCommunicationChannel }> = [
  { label: 'Both Email & In-App Notification', value: 'both' },
  { label: 'Email Only (via Resend)', value: 'email' },
  { label: 'In-App Notification Only', value: 'in_app' },
];

const SEGMENT_OPTIONS: Array<{ label: string; value: AdminAudienceSegment }> = [
  { label: 'Selected Recipients (Controlled Broadcast)', value: 'selected_users' },
  { label: 'All Eligible Accounts', value: 'all_eligible' },
  { label: 'Founders & Idea Creators', value: 'founders' },
  { label: 'Collaborators', value: 'collaborators' },
  { label: 'Active Users Only', value: 'active_users' },
];

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `comm-${crypto.randomUUID()}`;
  }
  return `comm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatSegmentLabel(segment: AdminAudienceSegment | string | null): string {
  switch (segment) {
    case 'selected_users':
      return 'Selected Recipients';
    case 'all_eligible':
      return 'All Eligible Accounts';
    case 'founders':
      return 'Founders & Idea Creators';
    case 'collaborators':
      return 'Collaborators';
    case 'active_users':
      return 'Active Users';
    default:
      return 'Community Audience';
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminCommunicationsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('direct');

  // Outbox Summary & History/Drafts State
  const [outboxSummary, setOutboxSummary] = useState<AdminEmailOutboxSummary | null>(null);
  const [drafts, setDrafts] = useState<AdminCommunicationItem[]>([]);
  const [history, setHistory] = useState<AdminCommunicationItem[]>([]);
  const [historyModeFilter, setHistoryModeFilter] = useState<'all' | 'direct' | 'broadcast'>(
    'all'
  );
  const [loadingLists, setLoadingLists] = useState(true);
  const [flushingWorker, setFlushingWorker] = useState(false);

  // Composer State (no browser storage; all persistence lives in Supabase)
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [communicationClass, setCommunicationClass] =
    useState<AdminCommunicationClass>('optional_announcement');
  const [channel, setChannel] = useState<AdminCommunicationChannel>('both');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [ctaLabel, setCtaLabel] = useState('');
  const [ctaPath, setCtaPath] = useState('');
  const [showPreview, setShowPreview] = useState(true);

  // Direct Message Recipient Picker
  const [directSearchQuery, setDirectSearchQuery] = useState('');
  const [directSearchResults, setDirectSearchResults] = useState<
    AdminRecipientSearchResult[]
  >([]);
  const [searchingDirect, setSearchingDirect] = useState(false);
  const [selectedDirectUser, setSelectedDirectUser] =
    useState<AdminRecipientSearchResult | null>(null);

  // Broadcast Audience State
  const [audienceSegment, setAudienceSegment] =
    useState<AdminAudienceSegment>('selected_users');
  const [broadcastSearchQuery, setBroadcastSearchQuery] = useState('');
  const [broadcastSearchResults, setBroadcastSearchResults] = useState<
    AdminRecipientSearchResult[]
  >([]);
  const [searchingBroadcast, setSearchingBroadcast] = useState(false);
  const [selectedBroadcastUsers, setSelectedBroadcastUsers] = useState<
    AdminRecipientSearchResult[]
  >([]);

  // Server-computed audience eligibility estimate
  const [estimate, setEstimate] = useState<AdminAudienceEstimate | null>(null);
  const [estimating, setEstimating] = useState(false);

  // Save / Send / Confirmation State
  const [savingDraft, setSavingDraft] = useState(false);
  const [deletingDraftId, setDeletingDraftId] = useState<string | null>(null);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [broadcastConfirmed, setBroadcastConfirmed] = useState(false);
  const [sendIdempotencyKey, setSendIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey()
  );
  const [sending, setSending] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [bannerErr, setBannerErr] = useState<string | null>(null);

  // Per-Recipient Delivery Inspector Modal State
  const [inspectingComm, setInspectingComm] = useState<AdminCommunicationItem | null>(
    null
  );
  const [inspectDeliveries, setInspectDeliveries] = useState<
    AdminCommunicationRecipientDelivery[]
  >([]);
  const [loadingInspect, setLoadingInspect] = useState(false);
  const [inspectErr, setInspectErr] = useState<string | null>(null);

  const composerMode: AdminCommunicationMode =
    activeTab === 'broadcast' ? 'broadcast' : 'direct';

  const loadCommunicationsData = useCallback(async () => {
    setLoadingLists(true);
    const [summaryRes, draftsRes, historyRes] = await Promise.all([
      fetchAdminEmailOutboxSummary(),
      fetchAdminCommunications({ status: 'draft', mode: 'all', limit: 50 }),
      fetchAdminCommunications({ status: 'sent', mode: historyModeFilter, limit: 50 }),
    ]);

    if (!summaryRes.error) setOutboxSummary(summaryRes.data);
    if (!draftsRes.error) setDrafts(draftsRes.data);
    if (!historyRes.error) setHistory(historyRes.data);
    setLoadingLists(false);
  }, [historyModeFilter]);

  useEffect(() => {
    void loadCommunicationsData();
  }, [loadCommunicationsData]);

  // Debounced Direct User Search
  useEffect(() => {
    if (activeTab !== 'direct') return;
    let active = true;
    const handle = window.setTimeout(async () => {
      setSearchingDirect(true);
      const { data } = await searchAdminCommunicationRecipients(directSearchQuery, 12);
      if (active) {
        setDirectSearchResults(data);
        setSearchingDirect(false);
      }
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [activeTab, directSearchQuery]);

  // Debounced Broadcast Selected Users Search
  useEffect(() => {
    if (activeTab !== 'broadcast' || audienceSegment !== 'selected_users') return;
    let active = true;
    const handle = window.setTimeout(async () => {
      setSearchingBroadcast(true);
      const { data } = await searchAdminCommunicationRecipients(broadcastSearchQuery, 15);
      if (active) {
        setBroadcastSearchResults(data);
        setSearchingBroadcast(false);
      }
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [activeTab, audienceSegment, broadcastSearchQuery]);

  // Broadcasts must always remain optional announcements (respecting opt-outs & unsubscribe)
  const effectiveClass: AdminCommunicationClass =
    composerMode === 'broadcast' ? 'optional_announcement' : communicationClass;

  const selectedBroadcastIds = useMemo(
    () => selectedBroadcastUsers.map((u) => u.user_id),
    [selectedBroadcastUsers]
  );

  // Live Audience Eligibility Estimate from PostgreSQL
  useEffect(() => {
    if (activeTab !== 'direct' && activeTab !== 'broadcast') return;
    if (composerMode === 'direct' && !selectedDirectUser?.user_id) {
      setEstimate(null);
      return;
    }
    if (
      composerMode === 'broadcast' &&
      audienceSegment === 'selected_users' &&
      selectedBroadcastIds.length === 0
    ) {
      setEstimate(null);
      return;
    }

    let active = true;
    setEstimating(true);
    void estimateAdminCommunicationAudience({
      mode: composerMode,
      communicationClass: effectiveClass,
      channel,
      audienceSegment: composerMode === 'broadcast' ? audienceSegment : null,
      targetUserId: composerMode === 'direct' ? selectedDirectUser?.user_id ?? null : null,
      selectedUserIds:
        composerMode === 'broadcast' && audienceSegment === 'selected_users'
          ? selectedBroadcastIds
          : [],
    }).then(({ data }) => {
      if (active) {
        setEstimate(data);
        setEstimating(false);
      }
    });

    return () => {
      active = false;
    };
  }, [
    activeTab,
    composerMode,
    effectiveClass,
    channel,
    audienceSegment,
    selectedDirectUser,
    selectedBroadcastIds,
  ]);

  const resetComposer = () => {
    setEditingDraftId(null);
    setSubject('');
    setBody('');
    setCtaLabel('');
    setCtaPath('');
    setCommunicationClass('optional_announcement');
    setChannel('both');
    setSelectedDirectUser(null);
    setSelectedBroadcastUsers([]);
    setBroadcastConfirmed(false);
    setSendIdempotencyKey(generateIdempotencyKey());
  };

  const handleResumeDraft = async (draft: AdminCommunicationItem) => {
    setBannerErr(null);
    setBannerMsg(null);
    setEditingDraftId(draft.id);
    setCommunicationClass(
      draft.mode === 'broadcast' ? 'optional_announcement' : draft.communication_class
    );
    setChannel(draft.channel);
    setSubject(draft.subject || '');
    setBody(draft.body || '');
    setCtaLabel(draft.cta_label || '');
    setCtaPath(draft.cta_path || '');
    setSendIdempotencyKey(generateIdempotencyKey());
    setBroadcastConfirmed(false);

    if (draft.mode === 'direct') {
      setActiveTab('direct');
      if (draft.target_user_id) {
        const { data } = await searchAdminCommunicationRecipients(
          draft.target_username || '',
          20
        );
        const matched = data.find((r) => r.user_id === draft.target_user_id) || null;
        setSelectedDirectUser(matched);
      } else {
        setSelectedDirectUser(null);
      }
    } else {
      setActiveTab('broadcast');
      setAudienceSegment(draft.audience_segment || 'selected_users');
      if (draft.selected_user_ids && draft.selected_user_ids.length > 0) {
        const { data } = await searchAdminCommunicationRecipients('', 50);
        const setIds = new Set(draft.selected_user_ids);
        setSelectedBroadcastUsers(data.filter((u) => setIds.has(u.user_id)));
      } else {
        setSelectedBroadcastUsers([]);
      }
    }
  };

  const handleSaveDraft = async () => {
    if (savingDraft) return;
    setBannerErr(null);
    setBannerMsg(null);

    if (ctaPath.trim() && (!ctaPath.trim().startsWith('/') || ctaPath.trim().startsWith('//'))) {
      setBannerErr('Optional CTA path must be a relative Ideora route starting with "/".');
      return;
    }

    setSavingDraft(true);
    const { data, error } = await saveAdminCommunicationDraft({
      draftId: editingDraftId,
      mode: composerMode,
      communicationClass: effectiveClass,
      channel,
      targetUserId: composerMode === 'direct' ? selectedDirectUser?.user_id ?? null : null,
      audienceSegment: composerMode === 'broadcast' ? audienceSegment : null,
      selectedUserIds:
        composerMode === 'broadcast' && audienceSegment === 'selected_users'
          ? selectedBroadcastIds
          : [],
      subject: subject.trim(),
      body: body.trim(),
      ctaLabel: ctaLabel.trim() || null,
      ctaPath: ctaPath.trim() || null,
    });
    setSavingDraft(false);

    if (error || !data) {
      setBannerErr(error?.message || 'Could not save communication draft.');
      return;
    }

    setEditingDraftId(data.id);
    setBannerMsg('Communication draft saved to Supabase.');
    await loadCommunicationsData();
  };

  const handleDeleteDraft = async (draftId: string) => {
    if (deletingDraftId) return;
    setDeletingDraftId(draftId);
    setBannerErr(null);
    const { error } = await deleteAdminCommunicationDraft(draftId);
    setDeletingDraftId(null);

    if (error) {
      setBannerErr(error.message || 'Failed to delete draft.');
      return;
    }

    if (editingDraftId === draftId) {
      setEditingDraftId(null);
    }
    setBannerMsg('Draft deleted.');
    await loadCommunicationsData();
  };

  const validateBeforeConfirmModal = (): boolean => {
    setBannerErr(null);
    setBannerMsg(null);

    if (composerMode === 'direct' && !selectedDirectUser) {
      setBannerErr('Please search and select a recipient user first.');
      return false;
    }
    if (
      composerMode === 'broadcast' &&
      audienceSegment === 'selected_users' &&
      selectedBroadcastIds.length === 0
    ) {
      setBannerErr('Select at least one user for a controlled broadcast.');
      return false;
    }
    if (subject.trim().length < 3) {
      setBannerErr('Subject must be at least 3 characters.');
      return false;
    }
    if (body.trim().length < 5) {
      setBannerErr('Message body must be at least 5 characters.');
      return false;
    }
    if (ctaPath.trim() && (!ctaPath.trim().startsWith('/') || ctaPath.trim().startsWith('//'))) {
      setBannerErr('Optional CTA path must be a relative Ideora route starting with "/".');
      return false;
    }
    if (composerMode === 'broadcast' && estimate && !estimate.is_allowed_by_rollout_guard) {
      setBannerErr(
        estimate.full_community_broadcast_enabled
          ? 'Broadcast exceeds rollout guardrail.'
          : 'Full-community segment broadcasts are locked in Admin Settings. Use Selected Recipients or unlock broadcasts in Platform Settings.'
      );
      return false;
    }
    return true;
  };

  const openConfirmSend = () => {
    if (!validateBeforeConfirmModal()) return;
    setBroadcastConfirmed(false);
    setConfirmModalOpen(true);
  };

  const handleConfirmSend = async () => {
    if (sending) return;
    if (composerMode === 'broadcast' && !broadcastConfirmed) return;

    setSending(true);
    setBannerErr(null);

    const { data, workerFlushed, error } = await sendAdminCommunication({
      draftId: editingDraftId,
      mode: composerMode,
      communicationClass: effectiveClass,
      channel,
      targetUserId: composerMode === 'direct' ? selectedDirectUser?.user_id ?? null : null,
      audienceSegment: composerMode === 'broadcast' ? audienceSegment : null,
      selectedUserIds:
        composerMode === 'broadcast' && audienceSegment === 'selected_users'
          ? selectedBroadcastIds
          : [],
      subject: subject.trim(),
      body: body.trim(),
      ctaLabel: ctaLabel.trim() || null,
      ctaPath: ctaPath.trim() || null,
      idempotencyKey: sendIdempotencyKey,
    });

    setSending(false);
    setConfirmModalOpen(false);

    if (error || !data) {
      setBannerErr(error?.message || 'Failed to send communication.');
      return;
    }

    const flushText =
      data.email_queued_count > 0
        ? workerFlushed
          ? ' Email worker flushed immediately.'
          : ' Emails queued in outbox for Resend dispatch.'
        : '';

    setBannerMsg(
      data.already_sent
        ? 'Duplicate request prevented — this communication had already been dispatched.'
        : `Dispatched: ${data.in_app_sent_count} in-app delivered, ${data.email_queued_count} emails queued, ${data.skipped_count} skipped.${flushText}`
    );

    resetComposer();
    setActiveTab('history');
    await loadCommunicationsData();
  };

  const handleManualFlush = async () => {
    if (flushingWorker) return;
    setFlushingWorker(true);
    setBannerErr(null);
    const { ok, error } = await triggerAdminEmailWorkerFlush(25);
    setFlushingWorker(false);

    if (!ok) {
      setBannerErr(
        error?.message ||
          'Could not trigger immediate worker flush from this environment; pg_cron will still drain the queue every minute.'
      );
    } else {
      setBannerMsg('Email worker triggered and outbox telemetry refreshed.');
    }
    await loadCommunicationsData();
  };

  const openDeliveryInspector = async (comm: AdminCommunicationItem) => {
    setInspectingComm(comm);
    setLoadingInspect(true);
    setInspectErr(null);
    const { data, error } = await fetchAdminCommunicationRecipients(comm.id, 100, 0);
    if (error) {
      setInspectErr(error.message || 'Failed to load recipient delivery log.');
      setInspectDeliveries([]);
    } else {
      setInspectDeliveries(data);
    }
    setLoadingInspect(false);
  };

  const toggleBroadcastUser = (user: AdminRecipientSearchResult) => {
    setSelectedBroadcastUsers((prev) => {
      const exists = prev.some((u) => u.user_id === user.user_id);
      if (exists) {
        return prev.filter((u) => u.user_id !== user.user_id);
      }
      return [...prev, user];
    });
  };

  const previewParagraphs = useMemo(() => {
    const clean = body.trim();
    if (!clean) return ['Your message preview will appear here as you compose.'];
    return clean
      .split(/\n\s*\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [body]);

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-light text-typography-navy font-heading tracking-tight">
            Admin Communications Center
          </h1>
          <p className="text-xs text-typography-slate mt-0.5">
            Compose direct user notices, controlled platform broadcasts, saved drafts, and inspect Resend &amp; in-app delivery logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => void handleManualFlush()}
            disabled={flushingWorker}
            className="inline-flex items-center gap-1.5 rounded-xl border border-brand-pale bg-brand-ice px-3.5 py-2 text-xs font-semibold text-brand-royal hover:bg-brand-pale/60 transition-colors disabled:opacity-60"
          >
            {flushingWorker ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>Flush Email Queue</span>
          </button>

          <button
            type="button"
            onClick={() => void loadCommunicationsData()}
            disabled={loadingLists}
            className="inline-flex items-center gap-1.5 rounded-xl border border-surface-border bg-surface-white px-3.5 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loadingLists && 'animate-spin')} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Outbox Telemetry Strip */}
      {outboxSummary && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="rounded-2xl border border-surface-border bg-surface-white px-4 py-3 shadow-2xs">
            <p className="text-[11px] font-medium text-typography-slate">Queued / Processing</p>
            <p className="mt-0.5 text-xl font-semibold text-brand-royal">
              {(outboxSummary.pending_count || 0) + (outboxSummary.processing_count || 0)}
            </p>
          </div>
          <div className="rounded-2xl border border-surface-border bg-surface-white px-4 py-3 shadow-2xs">
            <p className="text-[11px] font-medium text-typography-slate">Sent via Resend</p>
            <p className="mt-0.5 text-xl font-semibold text-emerald-700">
              {outboxSummary.sent_count || 0}
            </p>
          </div>
          <div className="rounded-2xl border border-surface-border bg-surface-white px-4 py-3 shadow-2xs">
            <p className="text-[11px] font-medium text-typography-slate">Failed Deliveries</p>
            <p
              className={cn(
                'mt-0.5 text-xl font-semibold',
                (outboxSummary.failed_count || 0) > 0
                  ? 'text-functional-error'
                  : 'text-typography-navy'
              )}
            >
              {outboxSummary.failed_count || 0}
            </p>
          </div>
          <div className="rounded-2xl border border-surface-border bg-surface-white px-4 py-3 shadow-2xs">
            <p className="text-[11px] font-medium text-typography-slate">Enqueue Errors</p>
            <p
              className={cn(
                'mt-0.5 text-xl font-semibold',
                (outboxSummary.enqueue_errors_count || 0) > 0
                  ? 'text-amber-700'
                  : 'text-typography-navy'
              )}
            >
              {outboxSummary.enqueue_errors_count || 0}
            </p>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-2xl border border-surface-border bg-surface-white px-4 py-3 shadow-2xs">
            <p className="text-[11px] font-medium text-typography-slate">Last Email Sent</p>
            <p className="mt-1 text-xs font-semibold text-typography-navy truncate">
              {formatDateTime(outboxSummary.last_sent_at)}
            </p>
          </div>
        </div>
      )}

      {/* Alerts */}
      {bannerErr && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-functional-error/30 bg-functional-error-light/60 px-4 py-3 text-xs font-semibold text-functional-error">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="flex-1 break-words">{bannerErr}</span>
          <button type="button" onClick={() => setBannerErr(null)} aria-label="Dismiss error">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {bannerMsg && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
          <span className="flex-1 break-words">{bannerMsg}</span>
          <button type="button" onClick={() => setBannerMsg(null)} aria-label="Dismiss notice">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-border pb-3">
        {(
          [
            { id: 'direct', label: 'Direct Message (1:1)', icon: UserCheck },
            { id: 'broadcast', label: 'Broadcast', icon: Users },
            { id: 'drafts', label: `Drafts (${drafts.length})`, icon: FileEdit },
            { id: 'history', label: `History & Delivery (${history.length})`, icon: History },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setBannerErr(null);
                setActiveTab(tab.id);
              }}
              className={cn(
                'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all',
                active
                  ? 'bg-brand-royal text-white shadow-2xs'
                  : 'bg-surface-white text-typography-slate border border-surface-border hover:bg-surface-light hover:text-typography-navy'
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1 & 2: DIRECT MESSAGE / BROADCAST COMPOSER */}
      {(activeTab === 'direct' || activeTab === 'broadcast') && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Composer Column */}
          <div
            className={cn(
              'rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-6 shadow-2xs space-y-5',
              showPreview ? 'xl:col-span-7' : 'xl:col-span-12'
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-typography-navy font-heading">
                    {composerMode === 'direct'
                      ? 'Send Direct Notice to User'
                      : 'Compose Audience Broadcast'}
                  </h2>
                  {editingDraftId && (
                    <span className="rounded-full bg-brand-ice px-2.5 py-0.5 text-[10px] font-bold text-brand-royal border border-brand-pale">
                      Editing Draft
                    </span>
                  )}
                </div>
                <p className="text-xs text-typography-slate mt-0.5">
                  {composerMode === 'direct'
                    ? 'Confirm exact recipient identity and choose Email, In-App notification, or both.'
                    : 'Start with Selected Recipients for controlled rollout, or unlock full community segments in Admin Settings.'}
                </p>
              </div>

              <div className="flex items-center gap-2">
                {editingDraftId && (
                  <button
                    type="button"
                    onClick={resetComposer}
                    className="rounded-xl border border-surface-border px-3 py-1.5 text-[11px] font-semibold text-typography-slate hover:bg-surface-soft"
                  >
                    New Message
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPreview((p) => !p)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-surface-border bg-surface-soft px-3 py-1.5 text-[11px] font-semibold text-typography-navy hover:bg-surface-light"
                >
                  {showPreview ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" />
                      <span>Hide Preview</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" />
                      <span>Show Preview</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Recipient Selection: Direct Mode */}
            {composerMode === 'direct' ? (
              <div className="space-y-3">
                <label className="block text-xs font-semibold text-typography-navy">
                  1. Find &amp; Confirm Recipient User
                </label>

                {selectedDirectUser ? (
                  <div className="rounded-xl border border-brand-pale bg-brand-ice/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-typography-navy break-words">
                          {selectedDirectUser.full_name}
                        </span>
                        <span className="text-xs text-typography-slate">
                          @{selectedDirectUser.username}
                        </span>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[10px] font-bold uppercase',
                            selectedDirectUser.effective_account_status === 'active'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                          )}
                        >
                          {selectedDirectUser.effective_account_status}
                        </span>
                      </div>
                      <p className="text-xs text-typography-navy break-all">
                        Email:{' '}
                        <strong>
                          {selectedDirectUser.email || 'No email on file'}
                        </strong>{' '}
                        {selectedDirectUser.email_confirmed ? (
                          <span className="text-emerald-700 font-semibold">(Confirmed)</span>
                        ) : (
                          <span className="text-functional-error font-semibold">(Unconfirmed)</span>
                        )}
                      </p>
                      <p className="text-[11px] text-typography-slate">
                        Preferences: In-App Announcements{' '}
                        <strong>
                          {selectedDirectUser.notify_platform_announcements ? 'ON' : 'OFF'}
                        </strong>{' '}
                        &bull; Announcement Emails{' '}
                        <strong>
                          {selectedDirectUser.email_platform_announcements ? 'ON' : 'OFF'}
                        </strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedDirectUser(null)}
                      className="self-start sm:self-center rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy hover:bg-surface-soft shrink-0"
                    >
                      Change User
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="h-4 w-4 text-typography-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={directSearchQuery}
                        onChange={(e) => setDirectSearchQuery(e.target.value)}
                        placeholder="Search by full name, @username, or email..."
                        className="w-full rounded-xl border border-surface-border bg-surface-soft pl-10 pr-4 py-2.5 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                      />
                      {searchingDirect && (
                        <Loader2 className="h-4 w-4 animate-spin text-brand-royal absolute right-3.5 top-1/2 -translate-y-1/2" />
                      )}
                    </div>

                    <div className="max-h-56 overflow-y-auto rounded-xl border border-surface-border divide-y divide-surface-border bg-surface-white">
                      {directSearchResults.length === 0 ? (
                        <p className="p-3 text-xs text-typography-slate text-center">
                          No matching users found.
                        </p>
                      ) : (
                        directSearchResults.map((user) => (
                          <button
                            key={user.user_id}
                            type="button"
                            onClick={() => setSelectedDirectUser(user)}
                            className="w-full text-left px-3.5 py-2.5 hover:bg-brand-ice/40 transition-colors flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-typography-navy truncate">
                                {user.full_name}{' '}
                                <span className="font-normal text-typography-slate">
                                  @{user.username}
                                </span>
                              </p>
                              <p className="text-[11px] text-typography-slate truncate">
                                {user.email || 'No email'} &bull;{' '}
                                {user.email_confirmed ? 'Confirmed' : 'Unconfirmed'}
                              </p>
                            </div>
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize shrink-0',
                                user.effective_account_status === 'active'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-amber-50 text-amber-700'
                              )}
                            >
                              {user.effective_account_status}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Recipient Selection: Broadcast Mode */
              <div className="space-y-3">
                <label className="block text-xs font-semibold text-typography-navy">
                  1. Audience Targeting
                </label>

                <CustomSelect
                  value={audienceSegment}
                  onChange={(val) => setAudienceSegment(val as AdminAudienceSegment)}
                  options={SEGMENT_OPTIONS}
                />

                {audienceSegment === 'selected_users' && (
                  <div className="space-y-2.5 rounded-xl border border-surface-border bg-surface-soft/50 p-3.5">
                    {selectedBroadcastUsers.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {selectedBroadcastUsers.map((u) => (
                          <span
                            key={u.user_id}
                            className="inline-flex items-center gap-1.5 rounded-full border border-brand-pale bg-brand-ice px-2.5 py-1 text-[11px] font-semibold text-brand-royal"
                          >
                            <span>@{u.username}</span>
                            <button
                              type="button"
                              onClick={() => toggleBroadcastUser(u)}
                              aria-label={`Remove ${u.username}`}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="relative">
                      <Search className="h-4 w-4 text-typography-muted absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={broadcastSearchQuery}
                        onChange={(e) => setBroadcastSearchQuery(e.target.value)}
                        placeholder="Search users to add/remove from controlled broadcast..."
                        className="w-full rounded-xl border border-surface-border bg-surface-white pl-9 pr-4 py-2 text-xs text-typography-navy focus:border-brand-royal focus:outline-none"
                      />
                      {searchingBroadcast && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-royal absolute right-3 top-1/2 -translate-y-1/2" />
                      )}
                    </div>

                    <div className="max-h-44 overflow-y-auto rounded-xl border border-surface-border divide-y divide-surface-border bg-surface-white">
                      {broadcastSearchResults.map((user) => {
                        const checked = selectedBroadcastUsers.some(
                          (x) => x.user_id === user.user_id
                        );
                        return (
                          <button
                            key={user.user_id}
                            type="button"
                            onClick={() => toggleBroadcastUser(user)}
                            className="w-full text-left px-3 py-2 hover:bg-surface-soft flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="truncate text-typography-navy">
                              <strong>{user.full_name}</strong> (@{user.username}) &bull;{' '}
                              <span className="text-typography-slate">{user.email || 'No email'}</span>
                            </span>
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0',
                                checked
                                  ? 'bg-brand-royal text-white'
                                  : 'bg-surface-light text-typography-slate'
                              )}
                            >
                              {checked ? 'Selected' : 'Add'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {estimate && !estimate.is_allowed_by_rollout_guard && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900">
                    <Lock className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">
                        Controlled Broadcast Rollout Guard Active
                      </p>
                      <p>
                        Full-community segments (`All Eligible`, `Founders`, `Collaborators`, `Active Users`) are currently locked until controlled test verification is complete, or broadcasts over{' '}
                        {estimate.max_controlled_broadcast_recipients} recipients are blocked.
                      </p>
                      <Link
                        to="/admin/settings"
                        className="inline-flex items-center gap-1 font-semibold text-brand-royal hover:underline"
                      >
                        <span>Configure Rollout Guard in Admin Settings</span>
                        <ExternalLink className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Classification & Channel */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-typography-navy mb-1.5">
                  2. Delivery Channel
                </label>
                <CustomSelect
                  value={channel}
                  onChange={(val) => setChannel(val as AdminCommunicationChannel)}
                  options={CHANNEL_OPTIONS}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-typography-navy mb-1.5">
                  3. Communication Classification
                </label>
                {composerMode === 'broadcast' ? (
                  <div className="rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2.5 text-xs text-typography-slate">
                    <strong className="text-typography-navy">Optional Announcement</strong>{' '}
                    (respects user preferences &amp; includes One-Click Unsubscribe)
                  </div>
                ) : (
                  <CustomSelect
                    value={communicationClass}
                    onChange={(val) =>
                      setCommunicationClass(val as AdminCommunicationClass)
                    }
                    options={[
                      {
                        label: 'Optional Update (respects user settings + Unsubscribe)',
                        value: 'optional_announcement',
                      },
                      {
                        label: 'Essential Account Notice (critical individual outreach)',
                        value: 'essential_account',
                      },
                    ]}
                  />
                )}
              </div>
            </div>

            {effectiveClass === 'essential_account' && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-[11px] text-amber-900 flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                <span>
                  <strong>Essential Account Notice mode:</strong> Bypasses optional announcement preferences and omits unsubscribe links. Use strictly for critical individual account, safety, or compliance communications.
                </span>
              </div>
            )}

            {/* Server-Computed Audience Eligibility Estimate */}
            {(estimating || estimate) && (
              <div className="rounded-xl border border-surface-border bg-surface-soft/70 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-typography-navy">
                    Estimated Server-Side Delivery Breakdown
                  </span>
                  {estimating && <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-royal" />}
                </div>
                {estimate && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div className="rounded-lg bg-surface-white border border-surface-border px-2.5 py-1.5">
                      <span className="text-typography-slate block">Matching</span>
                      <strong className="text-typography-navy">{estimate.total_candidates}</strong>
                    </div>
                    <div className="rounded-lg bg-surface-white border border-surface-border px-2.5 py-1.5">
                      <span className="text-typography-slate block">Deliverable</span>
                      <strong className="text-brand-royal">
                        {estimate.deliverable_recipient_count}
                      </strong>
                    </div>
                    <div className="rounded-lg bg-surface-white border border-surface-border px-2.5 py-1.5">
                      <span className="text-typography-slate block">Email Eligible</span>
                      <strong className="text-emerald-700">{estimate.eligible_email_count}</strong>
                    </div>
                    <div className="rounded-lg bg-surface-white border border-surface-border px-2.5 py-1.5">
                      <span className="text-typography-slate block">Skipped</span>
                      <strong className="text-amber-700">
                        {estimate.skipped_inactive_count +
                          estimate.skipped_unconfirmed_email_count +
                          estimate.skipped_preference_count}
                      </strong>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Subject & Message */}
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-typography-navy">
                    4. Subject
                  </label>
                  <span className="text-[11px] text-typography-muted">
                    {subject.length}/200
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={200}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={
                    composerMode === 'direct'
                      ? 'e.g. Action needed on your Ideora submission'
                      : 'e.g. New protected ideas and builder matching updates on Ideora'
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2.5 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-typography-navy">
                    5. Message Body
                  </label>
                  <span className="text-[11px] text-typography-muted">
                    Separate paragraphs with a blank line ({body.length}/8000)
                  </span>
                </div>
                <textarea
                  rows={6}
                  maxLength={8000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Write a clear, helpful message for the user or Ideora community..."
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2.5 text-sm text-typography-navy leading-relaxed focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                    Optional Action Button Label
                  </label>
                  <input
                    type="text"
                    maxLength={60}
                    value={ctaLabel}
                    onChange={(e) => setCtaLabel(e.target.value)}
                    placeholder="e.g. Open Dashboard"
                    className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                    Optional Relative Route (starts with /)
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={ctaPath}
                    onChange={(e) => setCtaPath(e.target.value)}
                    placeholder="e.g. /dashboard or /explore"
                    className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Composer Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-surface-border">
              <button
                type="button"
                onClick={() => void handleSaveDraft()}
                disabled={savingDraft || sending}
                className="inline-flex items-center gap-1.5 rounded-xl border border-surface-border bg-surface-white px-4 py-2.5 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60"
              >
                {savingDraft ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>{editingDraftId ? 'Update Draft' : 'Save Draft'}</span>
              </button>

              <button
                type="button"
                onClick={openConfirmSend}
                disabled={
                  sending ||
                  (composerMode === 'broadcast' &&
                    Boolean(estimate && !estimate.is_allowed_by_rollout_guard))
                }
                className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-5 py-2.5 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>
                  {composerMode === 'direct' ? 'Preview & Confirm Send' : 'Review & Broadcast'}
                </span>
              </button>
            </div>
          </div>

          {/* Right Live Preview Column */}
          {showPreview && (
            <div className="xl:col-span-5 space-y-4">
              {(channel === 'in_app' || channel === 'both') && (
                <div className="rounded-2xl border border-surface-border bg-surface-white p-5 shadow-2xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-typography-muted flex items-center gap-1.5">
                      <Bell className="h-3.5 w-3.5 text-brand-royal" />
                      In-App Notification Preview
                    </span>
                  </div>
                  <div className="rounded-2xl border border-brand-pale bg-brand-ice/25 p-4 flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-ice border border-brand-pale text-brand-royal">
                      {composerMode === 'direct' ? (
                        <Mail className="h-4 w-4" />
                      ) : (
                        <Sparkles className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <span className="text-[11px] font-semibold text-brand-royal block">
                        {composerMode === 'direct'
                          ? 'Message from Ideora'
                          : 'Platform Announcement'}
                      </span>
                      <p className="text-sm font-semibold text-typography-navy break-words">
                        {subject.trim() || 'Your subject line appears here'}
                      </p>
                      <p className="text-xs text-typography-slate whitespace-pre-line break-words leading-relaxed">
                        {body.trim() || 'Your notification message preview appears here.'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {(channel === 'email' || channel === 'both') && (
                <div className="rounded-2xl border border-surface-border bg-surface-soft p-4 shadow-2xs space-y-2.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-typography-muted flex items-center gap-1.5 px-1">
                    <Mail className="h-3.5 w-3.5 text-brand-royal" />
                    Branded Email Preview (Resend)
                  </span>

                  <div className="rounded-2xl border border-surface-border bg-surface-white overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-surface-border flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-brand-royal" />
                        <span className="text-sm font-semibold text-typography-navy tracking-tight">
                          IDEORA
                        </span>
                      </div>
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase border',
                          effectiveClass === 'essential_account'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-brand-ice text-brand-royal border-brand-pale'
                        )}
                      >
                        {effectiveClass === 'essential_account'
                          ? 'Account Notice'
                          : composerMode === 'direct'
                            ? 'Direct Notice'
                            : 'Platform Update'}
                      </span>
                    </div>

                    <div className="p-5 space-y-3">
                      <h3 className="text-base font-semibold text-typography-navy break-words">
                        {subject.trim() || 'Message from the Ideora Team'}
                      </h3>
                      <p className="text-xs text-typography-charcoal">
                        Hi{' '}
                        {composerMode === 'direct' && selectedDirectUser
                          ? selectedDirectUser.full_name
                          : 'Builder'}
                        ,
                      </p>
                      {previewParagraphs.map((para, idx) => (
                        <p
                          key={idx}
                          className="text-xs text-typography-slate leading-relaxed break-words"
                        >
                          {para}
                        </p>
                      ))}
                      <div className="pt-1">
                        <span className="inline-block rounded-lg bg-brand-royal px-4 py-2 text-xs font-semibold text-white">
                          {ctaLabel.trim() ||
                            (composerMode === 'direct' ? 'Open Notifications' : 'Open Ideora')}
                        </span>
                      </div>
                    </div>

                    <div className="px-5 py-3 bg-surface-soft border-t border-surface-border text-[11px] text-typography-muted space-y-1">
                      <p>
                        {effectiveClass === 'essential_account'
                          ? 'This is an essential account communication sent by an Ideora administrator.'
                          : 'You are receiving this email because Platform Announcements are enabled in your Settings.'}
                      </p>
                      {effectiveClass === 'optional_announcement' && (
                        <p className="text-brand-royal underline">
                          Notification settings &bull; Unsubscribe from announcements
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SAVED DRAFTS */}
      {activeTab === 'drafts' && (
        <div className="rounded-2xl border border-surface-border bg-surface-white shadow-2xs overflow-hidden">
          {drafts.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <FileEdit className="mx-auto h-7 w-7 text-typography-muted" />
              <p className="text-sm font-semibold text-typography-navy">No Saved Drafts</p>
              <p className="text-xs text-typography-slate">
                Save any unfinished direct notice or broadcast from the composer tabs to resume editing later.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-surface-border">
              {drafts.map((draft) => (
                <div
                  key={draft.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-surface-soft/50 transition-colors"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-brand-ice px-2.5 py-0.5 text-[10px] font-bold uppercase text-brand-royal border border-brand-pale">
                        {draft.mode}
                      </span>
                      <span className="rounded-full bg-surface-soft px-2.5 py-0.5 text-[10px] font-semibold uppercase text-typography-slate border border-surface-border">
                        {draft.channel}
                      </span>
                      <span className="text-[11px] text-typography-muted">
                        Updated {formatDateTime(draft.updated_at)}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-typography-navy break-words">
                      {draft.subject || '(Untitled Draft)'}
                    </h3>
                    <p className="text-xs text-typography-slate line-clamp-2 break-words">
                      {draft.body || 'No message body yet.'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleResumeDraft(draft)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors"
                    >
                      <FileEdit className="h-3.5 w-3.5" />
                      <span>Resume Editing</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteDraft(draft.id)}
                      disabled={deletingDraftId === draft.id}
                      className="inline-flex items-center gap-1 rounded-xl border border-functional-error/30 bg-functional-error-light/50 px-3 py-2 text-xs font-semibold text-functional-error hover:bg-functional-error-light disabled:opacity-50"
                    >
                      {deletingDraftId === draft.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: COMMUNICATION HISTORY & DELIVERY TRACKING */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {(['all', 'direct', 'broadcast'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setHistoryModeFilter(m)}
                  className={cn(
                    'rounded-xl px-3.5 py-1.5 text-xs font-semibold capitalize transition-colors',
                    historyModeFilter === m
                      ? 'bg-brand-ice text-brand-royal border border-brand-pale'
                      : 'bg-surface-white text-typography-slate border border-surface-border hover:bg-surface-soft'
                  )}
                >
                  {m === 'all' ? 'All Sent' : m}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-typography-muted">
              &quot;Sent&quot; reflects Resend API acceptance; &quot;Delivered / Opened / Bounced&quot; update when Resend Webhooks are enabled.
            </p>
          </div>

          <div className="rounded-2xl border border-surface-border bg-surface-white shadow-2xs overflow-hidden">
            {history.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <History className="mx-auto h-7 w-7 text-typography-muted" />
                <p className="text-sm font-semibold text-typography-navy">
                  No Sent Communications Yet
                </p>
                <p className="text-xs text-typography-slate">
                  Direct user notices and broadcasts sent from Ideora will appear here with full delivery outcomes.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-surface-border">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-surface-soft/50 transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-brand-ice px-2.5 py-0.5 text-[10px] font-bold uppercase text-brand-royal border border-brand-pale">
                          {item.mode}
                        </span>
                        <span className="rounded-full bg-surface-soft px-2.5 py-0.5 text-[10px] font-semibold uppercase text-typography-slate border border-surface-border">
                          {item.channel}
                        </span>
                        {item.communication_class === 'essential_account' && (
                          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200">
                            Essential Account Notice
                          </span>
                        )}
                        <span className="text-[11px] text-typography-muted">
                          {formatDateTime(item.sent_at)}
                        </span>
                        {item.sender_username && (
                          <span className="text-[11px] text-typography-slate">
                            by <strong>@{item.sender_username}</strong>
                          </span>
                        )}
                      </div>

                      <h3 className="text-sm font-semibold text-typography-navy break-words">
                        {item.subject}
                      </h3>

                      <p className="text-xs text-typography-slate break-words">
                        Target:{' '}
                        {item.mode === 'direct' ? (
                          <strong>
                            {item.target_full_name || 'User'} (
                            {item.target_username ? `@${item.target_username}` : item.target_user_id})
                          </strong>
                        ) : (
                          <strong>
                            {formatSegmentLabel(item.audience_segment)} ({item.targeted_count}{' '}
                            targeted)
                          </strong>
                        )}
                      </p>

                      <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                        <span className="rounded-lg bg-surface-soft border border-surface-border px-2 py-0.5 font-medium text-typography-navy">
                          In-App: {item.in_app_sent_count}
                        </span>
                        <span className="rounded-lg bg-surface-soft border border-surface-border px-2 py-0.5 font-medium text-brand-royal">
                          Queued: {item.email_pending_count}
                        </span>
                        <span className="rounded-lg bg-emerald-50 border border-emerald-200 px-2 py-0.5 font-medium text-emerald-700">
                          Sent: {item.email_sent_count}
                        </span>
                        <span className="rounded-lg bg-brand-ice border border-brand-pale px-2 py-0.5 font-medium text-brand-royal">
                          Delivered: {item.email_delivered_count}
                        </span>
                        <span className="rounded-lg bg-surface-soft border border-surface-border px-2 py-0.5 font-medium text-typography-slate">
                          Opened: {item.email_opened_count}
                        </span>
                        {item.email_failed_count > 0 && (
                          <span className="rounded-lg bg-functional-error-light border border-functional-error/30 px-2 py-0.5 font-semibold text-functional-error">
                            Failed: {item.email_failed_count}
                          </span>
                        )}
                        {item.skipped_count > 0 && (
                          <span className="rounded-lg bg-amber-50 border border-amber-200 px-2 py-0.5 font-medium text-amber-800">
                            Skipped: {item.skipped_count}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void openDeliveryInspector(item)}
                      className="self-start lg:self-center inline-flex items-center gap-1.5 rounded-xl border border-surface-border bg-surface-white px-3.5 py-2 text-xs font-semibold text-typography-navy hover:bg-brand-ice/40 hover:border-brand-pale transition-colors shrink-0"
                    >
                      <Eye className="h-3.5 w-3.5 text-brand-royal" />
                      <span>Inspect Deliveries</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CONFIRMATION MODAL */}
      {confirmModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-typography-navy/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl border border-surface-border bg-surface-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-typography-navy font-heading">
                  {composerMode === 'direct'
                    ? 'Confirm Direct Communication'
                    : 'Confirm Audience Broadcast'}
                </h3>
                <p className="text-xs text-typography-slate mt-0.5">
                  Review target eligibility and channel settings before dispatching.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !sending && setConfirmModalOpen(false)}
                className="text-typography-muted hover:text-typography-navy"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-surface-border bg-surface-soft p-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-typography-slate">Mode</span>
                <strong className="text-typography-navy capitalize">{composerMode}</strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-typography-slate">Channel</span>
                <strong className="text-typography-navy">{channel}</strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-typography-slate">Target</span>
                <strong className="text-typography-navy text-right break-words">
                  {composerMode === 'direct' && selectedDirectUser
                    ? `${selectedDirectUser.full_name} (@${selectedDirectUser.username})`
                    : formatSegmentLabel(audienceSegment)}
                </strong>
              </div>
              {estimate && (
                <div className="flex justify-between gap-2">
                  <span className="text-typography-slate">Deliverable Recipients</span>
                  <strong className="text-brand-royal">
                    {estimate.deliverable_recipient_count} ({estimate.eligible_email_count} emails,{' '}
                    {estimate.eligible_in_app_count} in-app)
                  </strong>
                </div>
              )}
              <div className="pt-2 border-t border-surface-border">
                <span className="text-typography-slate block mb-0.5">Subject</span>
                <strong className="text-typography-navy break-words">{subject}</strong>
              </div>
            </div>

            {composerMode === 'broadcast' && (
              <label className="flex items-start gap-2.5 rounded-xl border border-brand-pale bg-brand-ice/40 p-3 text-xs text-typography-navy cursor-pointer">
                <input
                  type="checkbox"
                  checked={broadcastConfirmed}
                  onChange={(e) => setBroadcastConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                />
                <span>
                  I have confirmed the target segment, estimated recipient count, and preview message, and want to dispatch this broadcast now.
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setConfirmModalOpen(false)}
                disabled={sending}
                className="rounded-xl border border-surface-border px-4 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-soft disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSend()}
                disabled={sending || (composerMode === 'broadcast' && !broadcastConfirmed)}
                className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-5 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-50"
              >
                {sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>{sending ? 'Dispatching...' : 'Confirm & Send Now'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PER-RECIPIENT DELIVERY INSPECTOR MODAL */}
      {inspectingComm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-typography-navy/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border border-surface-border bg-surface-white shadow-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-surface-border flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-typography-navy font-heading truncate">
                  Delivery Inspector: {inspectingComm.subject}
                </h3>
                <p className="text-xs text-typography-slate mt-0.5">
                  Sent {formatDateTime(inspectingComm.sent_at)} &bull; Per-recipient in-app &amp; Resend outbox states
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void openDeliveryInspector(inspectingComm)}
                  disabled={loadingInspect}
                  className="inline-flex items-center gap-1 rounded-xl border border-surface-border px-3 py-1.5 text-xs font-semibold text-typography-navy hover:bg-surface-soft"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', loadingInspect && 'animate-spin')} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInspectingComm(null)}
                  className="text-typography-muted hover:text-typography-navy"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-3">
              {inspectErr && (
                <div className="rounded-xl border border-functional-error/30 bg-functional-error-light p-3 text-xs font-semibold text-functional-error">
                  {inspectErr}
                </div>
              )}

              {loadingInspect ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-typography-slate">
                  <Loader2 className="h-4 w-4 animate-spin text-brand-royal" />
                  <span>Loading per-recipient delivery outcomes...</span>
                </div>
              ) : inspectDeliveries.length === 0 ? (
                <p className="py-8 text-center text-xs text-typography-slate">
                  No recipient records recorded for this communication.
                </p>
              ) : (
                <div className="divide-y divide-surface-border rounded-xl border border-surface-border">
                  {inspectDeliveries.map((rec) => (
                    <div
                      key={rec.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold text-typography-navy truncate">
                          {rec.full_name}{' '}
                          <span className="font-normal text-typography-slate">
                            @{rec.username}
                          </span>
                        </p>
                        <p className="text-[11px] text-typography-slate break-all">
                          {rec.recipient_email || 'No email address'}
                        </p>
                        {rec.provider_message_id && (
                          <p className="text-[10px] font-mono text-typography-muted break-all">
                            Resend ID: {rec.provider_message_id}
                          </p>
                        )}
                        {rec.last_error && (
                          <p className="text-[11px] text-functional-error break-words">
                            Error: {rec.last_error}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <span
                          className={cn(
                            'rounded-lg px-2 py-0.5 text-[10px] font-semibold border',
                            rec.in_app_status === 'delivered'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-surface-soft text-typography-slate border-surface-border'
                          )}
                        >
                          In-App: {rec.in_app_status}
                          {rec.in_app_status === 'delivered'
                            ? rec.in_app_read
                              ? ' (Read)'
                              : ' (Unread)'
                            : ''}
                        </span>

                        <span
                          className={cn(
                            'rounded-lg px-2 py-0.5 text-[10px] font-semibold border',
                            rec.email_outbox_status === 'sent'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : rec.email_outbox_status === 'failed'
                                ? 'bg-functional-error-light text-functional-error border-functional-error/30'
                                : rec.email_outbox_status === 'pending' ||
                                    rec.email_outbox_status === 'processing'
                                  ? 'bg-brand-ice text-brand-royal border-brand-pale'
                                  : 'bg-surface-soft text-typography-slate border-surface-border'
                          )}
                        >
                          Email: {rec.email_outbox_status || rec.email_enqueue_status}
                          {rec.provider_delivery_status
                            ? ` / ${rec.provider_delivery_status}`
                            : ''}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

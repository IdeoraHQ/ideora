import React, { useEffect, useState, useCallback } from 'react';
import {
  RefreshCw,
  Loader2,
  AlertCircle,
  ScrollText,
  ChevronLeft,
  ChevronRight,
  Mail,
} from 'lucide-react';
import {
  fetchAdminAuditLogs,
  fetchAdminEmailEnqueueErrors,
  fetchAdminEmailOutbox,
  fetchAdminEmailOutboxSummary,
} from '@/services/api/admin';
import { CustomSelect } from '@/components/common';
import type {
  AdminAuditLog,
  AdminEmailEnqueueErrorItem,
  AdminEmailOutboxItem,
  AdminEmailOutboxSummary,
} from '@/types';
import { cn } from '@/utils/cn';

const PAGE_SIZE = 25;

const ACTOR_OPTIONS = [
  { label: 'All Actors', value: 'all' },
  { label: 'Admin Actions', value: 'admin' },
  { label: 'System Actions', value: 'system' },
];

const TARGET_OPTIONS = [
  { label: 'All Targets', value: 'all' },
  { label: 'Profile', value: 'profile' },
  { label: 'Idea', value: 'idea' },
  { label: 'Report', value: 'report' },
  { label: 'Feedback', value: 'feedback' },
  { label: 'Platform Setting', value: 'platform_setting' },
];

export const AdminAuditLogsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'audit' | 'emails'>('audit');

  const [logs, setLogs] = useState<AdminAuditLog[]>([]);
  const [actorFilter, setActorFilter] = useState<'all' | 'admin' | 'system'>('all');
  const [targetFilter, setTargetFilter] = useState<string>('all');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [emailSummary, setEmailSummary] = useState<AdminEmailOutboxSummary | null>(null);
  const [emailItems, setEmailItems] = useState<AdminEmailOutboxItem[]>([]);
  const [enqueueErrors, setEnqueueErrors] = useState<AdminEmailEnqueueErrorItem[]>([]);
  const [emailStatusFilter, setEmailStatusFilter] = useState<
    'all' | 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled'
  >('all');
  const [emailCategoryFilter, setEmailCategoryFilter] = useState<
    'all' | 'lifecycle' | 'activity'
  >('all');
  const [onlyRetried, setOnlyRetried] = useState(false);
  const [emailPage, setEmailPage] = useState(0);
  const [loadingEmails, setLoadingEmails] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: fetchErr } = await fetchAdminAuditLogs({
      actorType: actorFilter,
      targetType: targetFilter,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    });

    if (fetchErr) {
      setError(fetchErr.message || 'Failed to load audit logs.');
    } else {
      setLogs(data);
    }
    setLoading(false);
  }, [actorFilter, targetFilter, page]);

  const loadEmails = useCallback(async () => {
    setLoadingEmails(true);
    setEmailError(null);
    const [summaryRes, listRes, errLogRes] = await Promise.all([
      fetchAdminEmailOutboxSummary(),
      fetchAdminEmailOutbox({
        status: emailStatusFilter,
        category: emailCategoryFilter,
        onlyRetried,
        limit: PAGE_SIZE,
        offset: emailPage * PAGE_SIZE,
      }),
      fetchAdminEmailEnqueueErrors(15, 0),
    ]);

    if (summaryRes.error) {
      setEmailError(summaryRes.error.message || 'Failed to load email delivery outbox.');
    } else {
      setEmailSummary(summaryRes.data);
    }

    if (listRes.error) {
      setEmailError(listRes.error.message || 'Failed to load email outbox items.');
    } else {
      setEmailItems(listRes.data);
    }

    if (!errLogRes.error) {
      setEnqueueErrors(errLogRes.data);
    }
    setLoadingEmails(false);
  }, [emailStatusFilter, emailCategoryFilter, onlyRetried, emailPage]);

  useEffect(() => {
    if (activeTab === 'audit') {
      void loadLogs();
    } else {
      void loadEmails();
    }
  }, [activeTab, loadLogs, loadEmails]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-light text-typography-navy font-heading tracking-tight">
            Administrative Audit &amp; Delivery Logs
          </h1>
          <p className="text-xs text-typography-slate mt-0.5">
            Immutable security audit trail and privacy-redacted transactional email outbox observability.
          </p>
        </div>
        <button
          type="button"
          onClick={() => (activeTab === 'audit' ? void loadLogs() : void loadEmails())}
          disabled={activeTab === 'audit' ? loading : loadingEmails}
          className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-white px-4 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw
            className={cn(
              'h-3.5 w-3.5',
              (activeTab === 'audit' ? loading : loadingEmails) && 'animate-spin'
            )}
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* View Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('audit')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold border transition-colors',
            activeTab === 'audit'
              ? 'bg-brand-royal text-white border-brand-royal'
              : 'bg-surface-white text-typography-slate border-surface-border hover:text-typography-navy'
          )}
        >
          <ScrollText className="h-3.5 w-3.5" />
          <span>Security Audit Logs</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('emails')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold border transition-colors',
            activeTab === 'emails'
              ? 'bg-brand-royal text-white border-brand-royal'
              : 'bg-surface-white text-typography-slate border-surface-border hover:text-typography-navy'
          )}
        >
          <Mail className="h-3.5 w-3.5" />
          <span>Email Delivery Outbox</span>
        </button>
      </div>

      {activeTab === 'emails' ? (
        <div className="space-y-4">
          {emailSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
              {[
                { label: 'Pending', value: emailSummary.pending_count },
                { label: 'Processing', value: emailSummary.processing_count },
                { label: 'Sent', value: emailSummary.sent_count },
                { label: 'Retried', value: emailSummary.retried_count },
                { label: 'Failed', value: emailSummary.failed_count },
                { label: 'Pending Digests', value: emailSummary.pending_digests_count },
                { label: 'Enqueue Errors', value: emailSummary.enqueue_errors_count ?? enqueueErrors.length },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-2xl border border-surface-border bg-surface-white p-3.5 shadow-sm"
                >
                  <p className="text-[11px] font-semibold text-typography-slate">{stat.label}</p>
                  <p className="mt-1 text-xl font-semibold text-typography-navy tabular-nums">
                    {stat.value ?? 0}
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="rounded-2xl border border-surface-border bg-surface-white p-4 shadow-sm flex flex-wrap items-center gap-4">
            <div className="min-w-[170px]">
              <CustomSelect
                value={emailStatusFilter}
                onChange={(val) => {
                  setEmailPage(0);
                  setEmailStatusFilter(
                    val as 'all' | 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled'
                  );
                }}
                options={[
                  { label: 'All Statuses', value: 'all' },
                  { label: 'Pending', value: 'pending' },
                  { label: 'Processing', value: 'processing' },
                  { label: 'Sent', value: 'sent' },
                  { label: 'Failed', value: 'failed' },
                  { label: 'Cancelled', value: 'cancelled' },
                ]}
                triggerClassName="bg-surface-soft"
              />
            </div>
            <div className="min-w-[170px]">
              <CustomSelect
                value={emailCategoryFilter}
                onChange={(val) => {
                  setEmailPage(0);
                  setEmailCategoryFilter(val as 'all' | 'lifecycle' | 'activity');
                }}
                options={[
                  { label: 'All Categories', value: 'all' },
                  { label: 'Lifecycle / Security', value: 'lifecycle' },
                  { label: 'Platform Activity', value: 'activity' },
                ]}
                triggerClassName="bg-surface-soft"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-typography-navy cursor-pointer">
              <input
                type="checkbox"
                checked={onlyRetried}
                onChange={(e) => {
                  setEmailPage(0);
                  setOnlyRetried(e.target.checked);
                }}
                className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
              />
              <span>Retried Only</span>
            </label>
          </div>

          {enqueueErrors.length > 0 && (
            <div className="rounded-2xl border border-functional-error/30 bg-functional-error-light/60 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold text-functional-error">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>Pipeline Enqueue Diagnostics ({enqueueErrors.length})</span>
              </div>
              <div className="space-y-2">
                {enqueueErrors.map((errRow) => (
                  <div
                    key={errRow.id}
                    className="rounded-xl border border-functional-error/20 bg-surface-white p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-typography-navy break-words">
                        {errRow.source_function} ({errRow.sqlstate})
                        {errRow.event_type ? ` • ${errRow.event_type}` : ''}
                      </span>
                      <span className="text-[11px] text-typography-muted">
                        {new Date(errRow.created_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-functional-error break-words">{errRow.error_message}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {emailError && (
            <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-semibold text-functional-error">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{emailError}</span>
            </div>
          )}

          {loadingEmails ? (
            <div className="rounded-2xl border border-surface-border bg-surface-white p-12 flex items-center justify-center gap-2 text-sm text-typography-slate">
              <Loader2 className="h-5 w-5 animate-spin text-brand-royal" />
              <span>Loading email delivery logs...</span>
            </div>
          ) : emailItems.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
              <p className="text-sm font-semibold text-typography-navy">
                No email outbox entries match the selected filters.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {emailItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-2xl border border-surface-border bg-surface-white p-4 sm:p-5 shadow-sm space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Mail className="h-4 w-4 text-brand-royal" />
                      <span className="text-xs font-bold text-typography-navy">
                        {item.event_type}
                      </span>
                      <span className="rounded-md bg-brand-ice px-2 py-0.5 text-[10px] font-semibold text-brand-royal uppercase">
                        {item.category}
                      </span>
                      <span
                        className={cn(
                          'rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase border',
                          item.status === 'sent'
                            ? 'bg-functional-success-light text-functional-success border-functional-success/20'
                            : item.status === 'failed'
                              ? 'bg-functional-error-light text-functional-error border-functional-error/20'
                              : 'bg-surface-soft text-typography-slate border-surface-border'
                        )}
                      >
                        {item.status}
                      </span>
                      <span className="text-[11px] text-typography-muted tabular-nums">
                        Attempts: {item.attempt_count}/{item.max_attempts}
                      </span>
                    </div>
                    <span className="text-[11px] text-typography-muted">
                      {new Date(item.sent_at || item.created_at).toLocaleString()}
                    </span>
                  </div>

                  <p className="text-xs text-typography-slate break-words">
                    Recipient:{' '}
                    <strong className="text-typography-navy">{item.recipient_email}</strong>
                    {item.recipient_username && ` (@${item.recipient_username})`}
                    {item.provider_message_id && ` • Resend ID: ${item.provider_message_id}`}
                    {item.last_http_status != null && ` • HTTP ${item.last_http_status}`}
                  </p>

                  {item.last_error && (
                    <p className="text-xs font-medium text-functional-error break-words">
                      Last Error: {item.last_error}
                    </p>
                  )}
                </div>
              ))}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  disabled={emailPage === 0}
                  onClick={() => setEmailPage((p) => Math.max(0, p - 1))}
                  className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy disabled:opacity-50"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Previous
                </button>
                <span className="text-xs text-typography-muted">Page {emailPage + 1}</span>
                <button
                  type="button"
                  disabled={emailItems.length < PAGE_SIZE}
                  onClick={() => setEmailPage((p) => p + 1)}
                  className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy disabled:opacity-50"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <>

      {/* Filters */}
      <div className="rounded-2xl border border-surface-border bg-surface-white p-4 shadow-sm flex flex-wrap items-center gap-4">
        <div className="min-w-[190px]">
          <CustomSelect
            value={actorFilter}
            onChange={(val) => {
              setPage(0);
              setActorFilter(val as 'all' | 'admin' | 'system');
            }}
            options={ACTOR_OPTIONS}
            triggerClassName="bg-surface-soft"
          />
        </div>
        <div className="min-w-[190px]">
          <CustomSelect
            value={targetFilter}
            onChange={(val) => {
              setPage(0);
              setTargetFilter(val);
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
          <span>Loading audit logs...</span>
        </div>
      ) : logs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
          <p className="text-sm font-semibold text-typography-navy">
            No audit log entries match the selected filters.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {logs.map((log) => (
            <div
              key={log.id}
              className="rounded-2xl border border-surface-border bg-surface-white p-4 sm:p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ScrollText className="h-4 w-4 text-brand-royal" />
                  <span className="text-xs font-bold text-typography-navy">
                    {log.action}
                  </span>
                  <span className="rounded-md bg-surface-soft px-2 py-0.5 text-[10px] font-semibold text-typography-slate border border-surface-border uppercase">
                    {log.target_type}
                  </span>
                  <span className="rounded-md bg-brand-ice px-2 py-0.5 text-[10px] font-semibold text-brand-royal uppercase">
                    {log.actor_type}
                  </span>
                </div>
                <span className="text-[11px] text-typography-muted">
                  {new Date(log.created_at).toLocaleString()}
                </span>
              </div>

              <p className="mt-1.5 text-xs text-typography-slate">
                Actor:{' '}
                <strong className="text-typography-navy">
                  {log.admin?.username
                    ? `@${log.admin.username}`
                    : 'System'}
                </strong>
                {log.target_id && ` • Target ID: ${log.target_id}`}
              </p>

              {log.reason && (
                <p className="mt-1 text-xs text-typography-navy">
                  Reason: {log.reason}
                </p>
              )}

              {(log.previous_values || log.new_values) && (
                <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  {log.previous_values && (
                    <pre className="rounded-xl bg-surface-soft p-2.5 border border-surface-border overflow-x-auto text-typography-slate">
                      Prev: {JSON.stringify(log.previous_values)}
                    </pre>
                  )}
                  {log.new_values && (
                    <pre className="rounded-xl bg-brand-ice/40 p-2.5 border border-brand-royal/20 overflow-x-auto text-typography-navy">
                      New: {JSON.stringify(log.new_values)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          ))}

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
              disabled={logs.length < PAGE_SIZE}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy disabled:opacity-50"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};


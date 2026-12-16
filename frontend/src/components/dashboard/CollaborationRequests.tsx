import React from 'react';
import { Link } from 'react-router-dom';
import { Inbox, CheckCircle2, XCircle, ArrowUpRight, RotateCw, MessageSquare, Clock } from 'lucide-react';
import type { CollaborationRequest } from '@/types';
import { getRequestPendingAge } from '@/utils/requestAge';
import { cn } from '@/utils/cn';

interface CollaborationRequestsProps {
  requests: CollaborationRequest[];
  loading?: boolean;
  actionLoadingId?: string | null;
  onAccept?: (id: string) => Promise<void>;
  onDecline?: (id: string) => Promise<void>;
  onMessage?: (id: string) => void;
}

export const CollaborationRequests: React.FC<CollaborationRequestsProps> = ({
  requests,
  loading,
  actionLoadingId,
  onAccept,
  onDecline,
  onMessage,
}) => {
  const pendingRequests = requests.filter((r) => r.status === 'pending');

  return (
    <div className="rounded-2xl border border-surface-border bg-surface-white p-4 sm:p-6 shadow-sm">
      <div className="flex items-start justify-between gap-3 border-b border-surface-border/70 pb-4 mb-4">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-2xl font-light text-typography-navy font-heading flex items-center gap-2">
            <Inbox className="h-5 w-5 text-brand-royal shrink-0" />
            <span className="truncate">Pending Requests</span>
          </h2>
          <p className="text-xs font-normal text-typography-slate mt-0.5">
            Builders requesting to join your team
          </p>
        </div>

        <Link
          to="/dashboard?tab=incoming"
          className="text-xs font-semibold text-brand-royal hover:text-brand-deep flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap pt-1"
        >
          <span>All ({requests.length})</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {loading ? (
        <div className="py-8 text-center text-xs text-typography-muted">
          Loading incoming requests...
        </div>
      ) : pendingRequests.length === 0 ? (
        <div className="rounded-xl border border-dashed border-surface-border p-6 text-center bg-surface-soft/60">
          <Inbox className="mx-auto h-7 w-7 text-typography-muted mb-2 opacity-60" />
          <h3 className="text-sm font-medium text-typography-navy">
            No pending requests
          </h3>
          <p className="text-[11px] text-typography-slate mt-0.5">
            When candidates apply to your roles, review them right here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {pendingRequests.slice(0, 3).map((req) => {
            const age = getRequestPendingAge(req.created_at);
            const isEscalated = age.tier === 'escalated_7d' || age.tier === 'stale_14d';
            return (
              <div
                key={req.id}
                className="rounded-xl border border-surface-border/80 bg-surface-soft p-3.5 space-y-2.5 transition-all hover:border-brand-pale"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      to={`/profile/${req.requester?.username || ''}`}
                      className="text-xs font-medium text-typography-navy hover:text-brand-royal truncate block"
                    >
                      {req.requester?.full_name || 'Builder'}
                    </Link>
                    <p className="text-[11px] text-typography-slate truncate">
                      Role:{' '}
                      <span className="font-medium text-brand-royal">
                        {req.role?.role_title || 'Collaborator'}
                      </span>
                    </p>
                  </div>

                  <span
                    className={cn(
                      'shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                      isEscalated
                        ? 'bg-amber-100 text-amber-800 border border-amber-200'
                        : 'bg-functional-warning-light text-functional-warning'
                    )}
                  >
                    <Clock className="h-2.5 w-2.5" />
                    {age.label}
                  </span>
                </div>

              <p className="text-xs font-normal text-typography-charcoal line-clamp-2 leading-relaxed bg-surface-white p-2.5 rounded-lg border border-surface-border/60">
                {req.message}
              </p>

              <div className="flex items-center justify-end gap-1.5 pt-1">
                {onMessage && (
                  <button
                    type="button"
                    disabled={actionLoadingId === req.id}
                    onClick={() => onMessage(req.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-brand-royal/30 bg-brand-ice px-2.5 py-1 text-[11px] font-semibold text-brand-royal hover:bg-brand-pale/50 transition-colors disabled:opacity-50"
                    title="Direct message this applicant"
                  >
                    <MessageSquare className="h-3 w-3" />
                    Message
                  </button>
                )}
                {onDecline && (
                  <button
                    type="button"
                    disabled={actionLoadingId === req.id}
                    onClick={() => onDecline(req.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-surface-border bg-surface-white px-2.5 py-1 text-[11px] font-medium text-typography-slate hover:bg-functional-error-light hover:text-functional-error transition-colors disabled:opacity-50"
                  >
                    <XCircle className="h-3 w-3" />
                    Decline
                  </button>
                )}
                {onAccept && (
                  <button
                    type="button"
                    disabled={actionLoadingId === req.id}
                    onClick={() => onAccept(req.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-functional-success px-3 py-1 text-[11px] font-semibold text-white shadow-sm hover:opacity-90 transition-opacity disabled:opacity-50"
                  >
                    {actionLoadingId === req.id ? (
                      <RotateCw className="h-3 w-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {actionLoadingId === req.id ? 'Accepting...' : 'Accept'}
                  </button>
                )}
              </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};


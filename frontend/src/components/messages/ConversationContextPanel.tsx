import React from 'react';
import { Link } from 'react-router-dom';
import {
  ExternalLink,
  Lightbulb,
  Users,
  Briefcase,
  X,
  FileText,
  ArrowUpRight,
  CheckCircle2,
  XCircle,
  Loader2,
  Clock,
  PlusCircle,
} from 'lucide-react';
import type { Conversation, ConversationLinkedRequest, UserProfile } from '@/types';
import { getConversationCollaborations } from '@/services/api';
import { getRequestPendingAge } from '@/utils/requestAge';
import { cn } from '@/utils/cn';

interface ConversationContextPanelProps {
  conversation: Conversation;
  currentUserId?: string;
  onClose?: () => void;
  isMobileDrawer?: boolean;
  onRespondToRequest?: (requestId: string, decision: 'accepted' | 'declined') => Promise<void>;
  respondingRequestId?: string | null;
  onStartIdeaFromChat?: () => void;
}

const REQUEST_STATUS_STYLES: Record<string, string> = {
  accepted: 'bg-functional-success-light text-functional-success border-functional-success/20',
  pending: 'bg-functional-warning-light text-functional-warning border-functional-warning/20',
  declined: 'bg-functional-error-light text-functional-error border-functional-error/20',
  withdrawn: 'bg-surface-light text-typography-slate border-surface-border',
};

export const ConversationContextPanel: React.FC<ConversationContextPanelProps> = ({
  conversation,
  currentUserId,
  onClose,
  isMobileDrawer = false,
  onRespondToRequest,
  respondingRequestId,
  onStartIdeaFromChat,
}) => {
  const idea = conversation.idea;
  const req = conversation.collaboration_request;
  const role = req?.role;
  const linkedCollaborations = getConversationCollaborations(conversation);

  const canRespondToRequest = (
    item: Pick<ConversationLinkedRequest, 'status' | 'requester_id' | 'recipient_id'>
  ): boolean => {
    if (!currentUserId || item.status !== 'pending' || item.requester_id === currentUserId) {
      return false;
    }
    if (item.recipient_id) {
      return item.recipient_id === currentUserId;
    }
    return conversation.creator_id === currentUserId;
  };

  const participants: Array<{
    profile?: UserProfile;
    roleLabel: string;
    isCurrentUser: boolean;
  }> = [
    {
      profile: conversation.creator,
      roleLabel: idea ? 'Idea Owner' : 'Recipient',
      isCurrentUser: conversation.creator_id === currentUserId,
    },
    {
      profile: conversation.requester,
      roleLabel: role?.role_title ? `Applicant · ${role.role_title}` : 'Collaborator',
      isCurrentUser: conversation.requester_id === currentUserId,
    },
  ];

  const statusClass =
    (req?.status && REQUEST_STATUS_STYLES[req.status]) ||
    'bg-surface-light text-typography-slate border-surface-border';

  return (
    <aside
      aria-label="Conversation details"
      className={cn(
        'flex flex-col bg-surface-white overflow-y-auto',
        isMobileDrawer
          ? 'h-full w-full'
          : 'w-72 xl:w-80 border-l border-surface-border shrink-0 h-full'
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-surface-border shrink-0">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-typography-slate">
          Collaboration Context
        </h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close context panel"
            className="rounded-lg p-1 text-typography-muted hover:bg-surface-soft hover:text-typography-navy transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="p-4 space-y-5 text-xs">
        {/* Collaboration Status & Role */}
        {linkedCollaborations.length > 0 && (
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
                {linkedCollaborations.length > 1
                  ? `Collaborations (${linkedCollaborations.length})`
                  : 'Request Status'}
              </span>
              {req && (
                <span
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize',
                    statusClass
                  )}
                >
                  {req.status}
                </span>
              )}
            </div>

            {linkedCollaborations.length > 1 && (
              <div className="space-y-2">
                {linkedCollaborations.map((item) => {
                  const itemStatusClass =
                    REQUEST_STATUS_STYLES[item.status] ||
                    'bg-surface-light text-typography-slate border-surface-border';
                  const itemTitle =
                    item.idea?.title ||
                    item.role?.role_title ||
                    item.purpose ||
                    'Direct Collaboration';
                  const itemAge = item.status === 'pending' ? getRequestPendingAge(item.created_at) : null;
                  const canRespond = canRespondToRequest(item);
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-surface-border bg-surface-soft p-2.5 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        {item.idea?.slug ? (
                          <Link
                            to={`/ideas/${item.idea.slug}`}
                            className="text-xs font-semibold text-typography-navy hover:text-brand-royal leading-snug break-words"
                          >
                            {itemTitle}
                          </Link>
                        ) : (
                          <span className="text-xs font-semibold text-typography-navy leading-snug break-words">
                            {itemTitle}
                          </span>
                        )}
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize shrink-0',
                            itemStatusClass
                          )}
                        >
                          {item.status}
                        </span>
                      </div>
                      {item.role?.role_title && item.idea?.title && (
                        <p className="text-[11px] text-typography-slate">
                          Role: {item.role.role_title}
                        </p>
                      )}
                      {itemAge && itemAge.tier !== 'fresh' && (
                        <p className="text-[10px] font-semibold text-amber-700 inline-flex items-center gap-1">
                          <Clock className="h-2.5 w-2.5" />
                          <span>{itemAge.label}</span>
                        </p>
                      )}
                      {canRespond && onRespondToRequest && (
                        <div className="flex items-center gap-1.5 pt-1">
                          <button
                            type="button"
                            disabled={respondingRequestId === item.id}
                            onClick={() => void onRespondToRequest(item.id, 'accepted')}
                            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-functional-success px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-95 disabled:opacity-60"
                          >
                            {respondingRequestId === item.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3 w-3" />
                            )}
                            <span>Accept</span>
                          </button>
                          <button
                            type="button"
                            disabled={respondingRequestId === item.id}
                            onClick={() => void onRespondToRequest(item.id, 'declined')}
                            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-surface-border bg-surface-white px-2.5 py-1.5 text-[11px] font-medium text-typography-slate hover:bg-functional-error-light hover:text-functional-error disabled:opacity-60"
                          >
                            <XCircle className="h-3 w-3" />
                            <span>Decline</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {linkedCollaborations.length === 1 && canRespondToRequest(linkedCollaborations[0]) && onRespondToRequest && (
              <div className="rounded-xl border border-brand-pale bg-brand-ice/40 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-typography-navy">
                    Quick Decision
                  </span>
                  {(() => {
                    const singleAge = getRequestPendingAge(linkedCollaborations[0].created_at);
                    return singleAge.tier !== 'fresh' ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-800">
                        <Clock className="h-2.5 w-2.5" />
                        {singleAge.label}
                      </span>
                    ) : null;
                  })()}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={respondingRequestId === linkedCollaborations[0].id}
                    onClick={() => void onRespondToRequest(linkedCollaborations[0].id, 'accepted')}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-functional-success px-3 py-1.5 text-[11px] font-semibold text-white hover:opacity-95 disabled:opacity-60"
                  >
                    {respondingRequestId === linkedCollaborations[0].id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    <span>Accept</span>
                  </button>
                  <button
                    type="button"
                    disabled={respondingRequestId === linkedCollaborations[0].id}
                    onClick={() => void onRespondToRequest(linkedCollaborations[0].id, 'declined')}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-surface-border bg-surface-white px-3 py-1.5 text-[11px] font-medium text-typography-slate hover:bg-functional-error-light hover:text-functional-error disabled:opacity-60"
                  >
                    <XCircle className="h-3 w-3" />
                    <span>Decline</span>
                  </button>
                </div>
              </div>
            )}

            {role && (
              <div className="rounded-xl border border-surface-border bg-surface-soft p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-typography-slate">
                  <Briefcase className="h-3.5 w-3.5 text-brand-royal shrink-0" />
                  <span>Applied Role</span>
                </div>
                <p className="font-semibold text-typography-navy text-xs">{role.role_title}</p>
                <p className="text-[11px] text-typography-muted capitalize">
                  {role.category} · {role.spots_available}{' '}
                  {role.spots_available === 1 ? 'spot' : 'spots'} configured
                </p>
              </div>
            )}

            {!idea && req?.purpose && (
              <div className="rounded-xl border border-surface-border bg-surface-soft p-3 space-y-1">
                <span className="text-[11px] font-semibold text-typography-slate">Purpose</span>
                <p className="text-xs font-medium text-typography-navy">{req.purpose}</p>
              </div>
            )}

            {req?.message && (
              <div className="rounded-xl border border-surface-border bg-surface-soft p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-typography-slate">
                  <FileText className="h-3.5 w-3.5 text-typography-muted shrink-0" />
                  <span>Initial Pitch</span>
                </div>
                <p className="text-xs text-typography-slate leading-relaxed whitespace-pre-wrap break-words">
                  {req.message}
                </p>
              </div>
            )}
          </section>
        )}

        {/* Related Idea */}
        {idea && (
          <section className="space-y-2.5 pt-2 border-t border-surface-border/70">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
              <Lightbulb className="h-3.5 w-3.5 text-brand-royal" />
              <span>Related Idea</span>
            </div>

            <div className="rounded-xl border border-surface-border bg-surface-soft p-3.5 space-y-2.5">
              <div className="space-y-1">
                <Link
                  to={`/ideas/${idea.slug}`}
                  className="group inline-flex items-start gap-1 text-sm font-semibold text-typography-navy hover:text-brand-royal transition-colors leading-snug"
                >
                  <span>{idea.title}</span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 mt-0.5 text-typography-muted group-hover:text-brand-royal" />
                </Link>
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="rounded-md bg-surface-white border border-surface-border px-1.5 py-0.5 text-[10px] font-medium text-typography-slate">
                    {idea.category}
                  </span>
                  <span className="rounded-md bg-brand-ice px-1.5 py-0.5 text-[10px] font-semibold text-brand-royal capitalize">
                    {idea.status}
                  </span>
                </div>
              </div>

              {idea.summary && (
                <p className="text-xs text-typography-slate leading-relaxed line-clamp-4">
                  {idea.summary}
                </p>
              )}

              <Link
                to={`/ideas/${idea.slug}`}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy hover:bg-surface-light transition-colors"
              >
                <span>Open Idea Page</span>
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </section>
        )}

        {/* Participants */}
        <section className="space-y-2.5 pt-2 border-t border-surface-border/70">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
            <Users className="h-3.5 w-3.5 text-brand-royal" />
            <span>Participants ({participants.length})</span>
          </div>

          <div className="space-y-2">
            {participants.map((item, idx) => {
              const p = item.profile;
              const profileLink = p?.username ? `/profile/${p.username}` : undefined;

              return (
                <div
                  key={p?.id || idx}
                  className="flex items-center gap-2.5 rounded-xl border border-surface-border/70 bg-surface-soft/70 p-2.5"
                >
                  {p?.avatar_url ? (
                    <img
                      src={p.avatar_url}
                      alt={p.full_name || p.username || 'Participant'}
                      className="h-8 w-8 rounded-full object-cover border border-surface-border shrink-0"
                    />
                  ) : (
                    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-royal/10 text-brand-royal text-xs font-bold uppercase shrink-0">
                      {p?.full_name?.charAt(0) || p?.username?.charAt(0) || 'U'}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {profileLink ? (
                        <Link
                          to={profileLink}
                          className="text-xs font-semibold text-typography-navy hover:text-brand-royal truncate transition-colors"
                        >
                          {p?.full_name || `@${p?.username}`}
                        </Link>
                      ) : (
                        <span className="text-xs font-semibold text-typography-navy truncate">
                          {p?.full_name || 'Ideora User'}
                        </span>
                      )}
                      {item.isCurrentUser && (
                        <span className="rounded bg-surface-white border border-surface-border px-1 py-0.2 text-[9px] font-semibold text-typography-muted shrink-0">
                          You
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-typography-slate truncate">{item.roleLabel}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Chat-to-Idea Conversion Prompt */}
        {onStartIdeaFromChat && (
          <section className="space-y-2 pt-2 border-t border-surface-border/70">
            <div className="rounded-xl border border-brand-pale bg-brand-ice/35 p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-typography-navy">
                <Lightbulb className="h-3.5 w-3.5 text-brand-royal shrink-0" />
                <span>Turn Talk into an Idea</span>
              </div>
              <p className="text-[11px] text-typography-slate leading-relaxed">
                Discussing something worth building? Start a shared concept draft with open roles in one click.
              </p>
              <button
                type="button"
                onClick={onStartIdeaFromChat}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand-royal px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep transition-colors"
              >
                <PlusCircle className="h-3.5 w-3.5" />
                <span>Start Idea from Chat</span>
              </button>
            </div>
          </section>
        )}
      </div>
    </aside>
  );
};


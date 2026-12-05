import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Ban,
  CalendarClock,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  MessageSquareText,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import {
  fetchMyAccountReviewRequests,
  submitAccountReviewRequest,
} from '@/services/api/auth';
import { IdeoraLogo } from '@/components/IdeoraLogo';
import { SeoHead } from '@/components/seo/SeoHead';
import type { AccountReviewRequest } from '@/types';
import { cn } from '@/utils/cn';

const MIN_REVIEW_CHARS = 20;
const MAX_REVIEW_CHARS = 2000;
const REJECTION_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function formatDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export const AccountRestrictedPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    loading: authLoading,
    isRestricted,
    isAuthenticated,
    accountRestriction,
    sessionUserId,
    signOut,
    refreshProfile,
  } = useAuth();

  const [reviews, setReviews] = useState<AccountReviewRequest[]>([]);
  const [loadingReviews, setLoadingReviews] = useState(true);
  const [reviewsError, setReviewsError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [appealMessage, setAppealMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const loadReviewRequests = useCallback(async () => {
    if (!sessionUserId) {
      setReviews([]);
      setLoadingReviews(false);
      return;
    }

    setLoadingReviews(true);
    setReviewsError(null);
    const { data, error } = await fetchMyAccountReviewRequests();
    if (error) {
      setReviewsError(error.message || 'Unable to load previous review requests.');
    } else {
      setReviews(data);
    }
    setLoadingReviews(false);
  }, [sessionUserId]);

  useEffect(() => {
    if (!authLoading && isRestricted && sessionUserId) {
      void loadReviewRequests();
    }
  }, [authLoading, isRestricted, sessionUserId, loadReviewRequests]);

  const latestReview = reviews[0] ?? null;

  // Determine whether a previous rejection falls under the 24-hour spam cooldown for this restriction
  const cooldownInfo = useMemo(() => {
    if (!latestReview || latestReview.status !== 'rejected' || !latestReview.reviewed_at) {
      return { inCooldown: false, nextEligibleAt: null as string | null };
    }

    const reviewedMs = Date.parse(latestReview.reviewed_at);
    const restrictedSinceMs = accountRestriction?.restrictedSince
      ? Date.parse(accountRestriction.restrictedSince)
      : null;

    if (Number.isNaN(reviewedMs)) {
      return { inCooldown: false, nextEligibleAt: null };
    }

    const sameRestrictionEvent =
      restrictedSinceMs === null || Number.isNaN(restrictedSinceMs) || reviewedMs >= restrictedSinceMs;
    const nextMs = reviewedMs + REJECTION_COOLDOWN_MS;
    const inCooldown = sameRestrictionEvent && Date.now() < nextMs;

    return {
      inCooldown,
      nextEligibleAt: inCooldown ? formatDateTime(new Date(nextMs).toISOString()) : null,
    };
  }, [latestReview, accountRestriction?.restrictedSince]);

  const hasPendingReview = latestReview?.status === 'pending';
  const canRequestReview = !hasPendingReview && !cooldownInfo.inCooldown;

  const isBanned = accountRestriction?.accountStatus === 'banned';
  const isSuspended = accountRestriction?.accountStatus === 'suspended';

  const formattedStart = formatDateTime(accountRestriction?.restrictedSince);
  const formattedExpiry = formatDateTime(accountRestriction?.suspendedUntil);
  const hasDefinedExpiry = Boolean(accountRestriction?.suspendedUntil && formattedExpiry);

  const handleCheckStatus = async () => {
    if (checkingStatus) return;
    setCheckingStatus(true);
    const result = await refreshProfile();
    setCheckingStatus(false);

    if (!result.restriction?.isRestricted && result.profile) {
      navigate('/dashboard', { replace: true });
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    await signOut();
    navigate('/auth', { replace: true });
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !canRequestReview) return;

    const clean = appealMessage.trim();
    if (clean.length < MIN_REVIEW_CHARS || clean.length > MAX_REVIEW_CHARS) {
      setSubmitError(
        `Please enter between ${MIN_REVIEW_CHARS} and ${MAX_REVIEW_CHARS} characters so our review team has enough context.`
      );
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccess(null);

    const { data, error } = await submitAccountReviewRequest(clean);
    setSubmitting(false);

    if (error) {
      setSubmitError(error.message || 'Unable to submit your review request.');
      return;
    }

    if (data) {
      setReviews((prev) => [data, ...prev.filter((r) => r.id !== data.id)]);
    }
    setAppealMessage('');
    setFormOpen(false);
    setSubmitSuccess(
      'Your review request has been submitted to our moderation team. Submitting a review does not automatically restore account access until an administrator completes the review.'
    );
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-surface-soft flex flex-col items-center justify-center px-4 py-12">
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-surface-border bg-surface-white px-8 py-7 shadow-sm">
          <Loader2 className="h-6 w-6 animate-spin text-brand-royal" />
          <p className="text-xs sm:text-sm font-medium text-typography-slate">
            Verifying account security status...
          </p>
        </div>
      </div>
    );
  }

  if (!sessionUserId) {
    return <Navigate to="/auth" replace />;
  }

  if (!isRestricted || !accountRestriction) {
    return <Navigate to={isAuthenticated ? '/dashboard' : '/auth'} replace />;
  }

  return (
    <div className="min-h-screen bg-surface-soft text-typography-charcoal font-sans flex flex-col">
      <SeoHead
        title={`${isBanned ? 'Account Banned' : 'Account Temporarily Suspended'} | Ideora`}
        description="Account restriction status and review request."
        canonicalPath="/account-restricted"
        noindex
      />

      {/* Top Navigation Strip */}
      <header className="border-b border-surface-border bg-surface-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="text-brand-royal">
              <IdeoraLogo size={28} />
            </div>
            <span className="text-lg font-light tracking-tight text-typography-navy font-heading">
              IDEORA
            </span>
          </div>

          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            className="inline-flex items-center gap-1.5 rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-light transition-colors disabled:opacity-60"
          >
            <LogOut className="h-3.5 w-3.5 text-typography-slate" />
            <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:py-12">
        <div className="w-full max-w-2xl space-y-5">
          {/* Primary Restriction Card */}
          <section className="overflow-hidden rounded-3xl border border-surface-border bg-surface-white shadow-sm">
            {/* Accent Banner Strip (Differentiates Banned vs Suspended clearly) */}
            <div
              className={cn(
                'h-2 w-full',
                isBanned
                  ? 'bg-gradient-to-r from-rose-600 via-rose-500 to-brand-royal'
                  : 'bg-gradient-to-r from-amber-500 via-brand-royal to-brand-deep'
              )}
            />

            <div className="p-6 sm:p-8 space-y-6">
              {/* Status Badge & Header */}
              <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                <div
                  className={cn(
                    'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border',
                    isBanned
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-amber-200 bg-amber-50 text-amber-700'
                  )}
                >
                  {isBanned ? <Ban className="h-6 w-6" /> : <Clock className="h-6 w-6" />}
                </div>

                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold',
                        isBanned
                          ? 'border-rose-200 bg-rose-50 text-rose-700'
                          : 'border-amber-200 bg-amber-50 text-amber-800'
                      )}
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>
                        Account status: {isBanned ? 'Banned' : 'Suspended'}
                      </span>
                    </span>
                  </div>

                  <h1 className="text-2xl sm:text-3xl font-semibold text-typography-navy font-heading tracking-tight leading-snug break-words">
                    {isBanned ? 'Account Banned' : 'Account Temporarily Suspended'}
                  </h1>
                </div>
              </div>

              {/* Core Status Copy */}
              <div className="space-y-3 text-sm text-typography-slate leading-relaxed break-words">
                {isBanned ? (
                  <>
                    <p>
                      Your Ideora account has been banned, and access to the platform is currently restricted.
                    </p>
                    <p>
                      If you believe this decision was made in error, you can request a review from our team.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      Your Ideora account has been temporarily suspended. During this period, access to certain or all platform features is restricted.
                    </p>
                    <p>
                      Please review the information below. If you believe this suspension was made in error, you can request a review from our team.
                    </p>
                  </>
                )}
              </div>

              {/* Details Grid */}
              <div className="rounded-2xl border border-surface-border bg-surface-soft/70 p-4 sm:p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
                      Account Status
                    </p>
                    <p className="mt-1 text-sm font-semibold text-typography-navy">
                      {isBanned ? 'Banned' : 'Suspended'}
                    </p>
                  </div>

                  {isSuspended && (
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
                        Suspension Start Date
                      </p>
                      <p className="mt-1 text-sm font-medium text-typography-navy">
                        {formattedStart || 'Recorded in account security log'}
                      </p>
                    </div>
                  )}

                  {isSuspended && (
                    <div className="sm:col-span-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
                        Suspension Expiry Date & Time
                      </p>
                      <p className="mt-1 text-sm font-medium text-typography-navy">
                        {hasDefinedExpiry
                          ? formattedExpiry
                          : 'No scheduled expiry — pending an authorized administrator decision'}
                      </p>
                    </div>
                  )}
                </div>

                {/* Restriction / Suspension Reason */}
                <div className="border-t border-surface-border/70 pt-3.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
                    {isBanned ? 'Restriction Reason' : 'Suspension Reason'}
                  </p>
                  <p className="mt-1 text-sm text-typography-navy leading-relaxed break-words">
                    {accountRestriction.statusReason
                      ? accountRestriction.statusReason
                      : 'No specific reason details were disclosed. You may ask our team for clarification by submitting a review request below.'}
                  </p>
                </div>

                {/* Suspended-specific restoration guidance */}
                {isSuspended && (
                  <div className="rounded-xl border border-brand-pale bg-brand-ice/70 p-3.5 flex items-start gap-3">
                    <CalendarClock className="h-4 w-4 shrink-0 text-brand-royal mt-0.5" />
                    <div className="text-xs text-typography-navy leading-relaxed break-words space-y-1">
                      {hasDefinedExpiry ? (
                        <>
                          <p className="font-semibold text-brand-deep">
                            Expected Access Restoration: {formattedExpiry}
                          </p>
                          <p className="text-typography-slate">
                            Once this suspension expires, your account is automatically eligible for reactivation—you do not need to submit a review request just to regain access.
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="font-semibold text-brand-deep">
                            Pending Administrator Decision
                          </p>
                          <p className="text-typography-slate">
                            This temporary suspension does not have an automatic expiry date and remains active pending a decision from an authorized administrator.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Latest Review Request Status Card */}
              {loadingReviews ? (
                <div className="flex items-center gap-2 rounded-2xl border border-surface-border bg-surface-soft px-4 py-3 text-xs text-typography-slate">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-royal" />
                  <span>Loading review request status...</span>
                </div>
              ) : reviewsError ? (
                <div className="flex items-center gap-2 rounded-2xl border border-functional-error/30 bg-functional-error-light/50 px-4 py-3 text-xs text-functional-error">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{reviewsError}</span>
                </div>
              ) : latestReview ? (
                <div
                  className={cn(
                    'rounded-2xl border p-4 sm:p-5 space-y-2.5',
                    latestReview.status === 'pending'
                      ? 'border-brand-pale bg-brand-ice/60'
                      : latestReview.status === 'approved'
                        ? 'border-emerald-200 bg-emerald-50/70'
                        : 'border-rose-200 bg-rose-50/60'
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {latestReview.status === 'pending' ? (
                        <Clock className="h-4 w-4 text-brand-royal" />
                      ) : latestReview.status === 'approved' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <XCircle className="h-4 w-4 text-rose-600" />
                      )}
                      <span className="text-xs font-bold uppercase tracking-wider text-typography-navy">
                        Review Request Status:{' '}
                        {latestReview.status === 'pending'
                          ? 'Pending Review'
                          : latestReview.status === 'approved'
                            ? 'Approved'
                            : 'Declined'}
                      </span>
                    </div>
                    <span className="text-[11px] text-typography-muted">
                      Submitted {formatDateTime(latestReview.created_at) || 'recently'}
                    </span>
                  </div>

                  <p className="text-xs text-typography-slate leading-relaxed break-words">
                    {latestReview.message}
                  </p>

                  {latestReview.status === 'pending' && (
                    <p className="text-xs font-medium text-brand-deep leading-relaxed">
                      Our admin team has received your review request and will evaluate your account details. Account access remains restricted while the review is pending.
                    </p>
                  )}

                  {latestReview.admin_notes && (
                    <div className="rounded-xl border border-surface-border bg-surface-white px-3.5 py-2.5 text-xs text-typography-navy space-y-1">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-typography-muted">
                        Administrator Response
                      </span>
                      <p className="leading-relaxed break-words">{latestReview.admin_notes}</p>
                    </div>
                  )}

                  {cooldownInfo.inCooldown && cooldownInfo.nextEligibleAt && (
                    <p className="text-[11px] text-typography-slate">
                      To prevent duplicate submissions, another review request can be submitted after{' '}
                      <span className="font-semibold text-typography-navy">
                        {cooldownInfo.nextEligibleAt}
                      </span>
                      .
                    </p>
                  )}
                </div>
              ) : null}

              {/* Submission Feedback Alerts */}
              {submitSuccess && (
                <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-medium text-emerald-900">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
                  <span className="leading-relaxed break-words">{submitSuccess}</span>
                </div>
              )}

              {submitError && (
                <div className="flex items-start gap-2.5 rounded-2xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-medium text-functional-error">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span className="leading-relaxed break-words">{submitError}</span>
                </div>
              )}

              {/* Request a Review Inline Form */}
              {formOpen && canRequestReview && (
                <form
                  onSubmit={handleSubmitReview}
                  className="rounded-2xl border border-brand-pale bg-surface-soft/50 p-4 sm:p-5 space-y-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="review-appeal-message"
                      className="text-xs font-semibold uppercase tracking-wider text-typography-navy flex items-center gap-1.5"
                    >
                      <MessageSquareText className="h-3.5 w-3.5 text-brand-royal" />
                      <span>Explain Your Situation</span>
                    </label>
                    <span className="text-[11px] text-typography-muted">
                      {appealMessage.trim().length}/{MAX_REVIEW_CHARS}
                    </span>
                  </div>

                  <p className="text-xs text-typography-slate leading-relaxed">
                    Provide relevant context for why this restriction should be reconsidered. Submitting a review request sends your case to our administrators and does not immediately lift the restriction.
                  </p>

                  <textarea
                    id="review-appeal-message"
                    rows={4}
                    maxLength={MAX_REVIEW_CHARS}
                    value={appealMessage}
                    onChange={(e) => setAppealMessage(e.target.value)}
                    placeholder="Explain what happened, clarify any misunderstandings, or share relevant context for our moderation team..."
                    className="w-full rounded-xl border border-surface-border bg-surface-white px-3.5 py-2.5 text-sm text-typography-navy placeholder:text-typography-muted focus:border-brand-royal focus:outline-none focus:ring-2 focus:ring-brand-royal/20"
                    required
                  />

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setFormOpen(false);
                        setSubmitError(null);
                      }}
                      disabled={submitting}
                      className="rounded-xl border border-surface-border bg-surface-white px-4 py-2 text-xs font-semibold text-typography-slate hover:bg-surface-soft transition-colors disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting || appealMessage.trim().length < MIN_REVIEW_CHARS}
                      className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors disabled:opacity-60"
                    >
                      {submitting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      <span>{submitting ? 'Submitting...' : 'Submit Review Request'}</span>
                    </button>
                  </div>
                </form>
              )}

              {/* Action Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-surface-border/70">
                <div className="flex flex-wrap items-center gap-2.5">
                  {canRequestReview && !formOpen && (
                    <button
                      type="button"
                      onClick={() => {
                        setFormOpen(true);
                        setSubmitError(null);
                      }}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand-royal px-5 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
                    >
                      <MessageSquareText className="h-4 w-4" />
                      <span>Request a Review</span>
                    </button>
                  )}

                  {isSuspended && (
                    <button
                      type="button"
                      onClick={() => void handleCheckStatus()}
                      disabled={checkingStatus}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-surface-border bg-surface-soft px-4 py-2.5 text-xs font-semibold text-typography-navy hover:bg-surface-light transition-colors disabled:opacity-60"
                    >
                      <RefreshCw
                        className={cn('h-3.5 w-3.5 text-brand-royal', checkingStatus && 'animate-spin')}
                      />
                      <span>{checkingStatus ? 'Checking...' : 'Check Account Status'}</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={signingOut}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-surface-border bg-surface-white px-4 py-2.5 text-xs font-semibold text-typography-slate hover:text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};

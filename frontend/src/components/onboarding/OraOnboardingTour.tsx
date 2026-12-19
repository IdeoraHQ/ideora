import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  FolderGit2,
  LayoutDashboard,
  Lightbulb,
  PlusCircle,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import {
  ORA_TOUR_STEPS,
  consumePendingSignupTour,
  emitOraTourVisibility,
  getOraTourStatus,
  isOraTourRouteEligible,
  onOraTourReplay,
  saveOraTourStatus,
  shouldAutoStartOraTour,
  type OraTourIconKey,
} from '@/utils/oraTour';
import { cn } from '@/utils/cn';

function renderStepIcon(icon: OraTourIconKey, className = 'h-4 w-4') {
  switch (icon) {
    case 'dashboard':
      return <LayoutDashboard className={className} />;
    case 'explore':
      return <Compass className={className} />;
    case 'match':
      return <Sparkles className={className} />;
    case 'people':
      return <Users className={className} />;
    case 'publish':
      return <PlusCircle className={className} />;
    case 'projects':
      return <FolderGit2 className={className} />;
    case 'ora':
      return <Bot className={className} />;
    case 'sparkles':
    default:
      return <Sparkles className={className} />;
  }
}

export const OraOnboardingTour: React.FC = () => {
  const { profile, isAuthenticated, isRestricted, loading } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [isMinimized, setIsMinimized] = useState(false);
  const [isMobileDetailsOpen, setIsMobileDetailsOpen] = useState(false);
  const checkedUserIdRef = useRef<string | null>(null);

  const currentStep = ORA_TOUR_STEPS[stepIndex] ?? ORA_TOUR_STEPS[0];
  const totalSteps = ORA_TOUR_STEPS.length;
  const isWelcomeStep = stepIndex === 0;
  const isLastStep = stepIndex === totalSteps - 1;
  const progressPercent = Math.round(((stepIndex + 1) / totalSteps) * 100);

  const firstName = profile?.full_name?.trim().split(/\s+/)[0] || 'Builder';
  const roleLabel = profile?.role === 'founder' ? 'Idea Founder' : 'Collaborator / Builder';

  const goToStep = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(totalSteps - 1, nextIndex));
      const targetStep = ORA_TOUR_STEPS[clamped];
      setStepIndex(clamped);
      setIsMobileDetailsOpen(false);
      if (targetStep && location.pathname !== targetStep.route) {
        navigate(targetStep.route);
      }
    },
    [location.pathname, navigate, totalSteps]
  );

  const handleFinish = useCallback(
    (destination?: string) => {
      if (profile?.id) {
        saveOraTourStatus(profile.id, 'completed');
      }
      setIsMinimized(false);
      setIsMobileDetailsOpen(false);
      setIsOpen(false);
      if (destination && location.pathname !== destination) {
        navigate(destination);
      }
    },
    [location.pathname, navigate, profile?.id]
  );

  const handleSkip = useCallback(() => {
    if (profile?.id) {
      saveOraTourStatus(profile.id, 'skipped');
    }
    setIsMinimized(false);
    setIsMobileDetailsOpen(false);
    setIsOpen(false);
  }, [profile?.id]);

  // Notify floating controls (e.g. Ask ORA launcher) when tour visibility changes.
  useEffect(() => {
    const visible = isOpen && isAuthenticated && !isRestricted;
    emitOraTourVisibility(visible);
    return () => {
      emitOraTourVisibility(false);
    };
  }, [isAuthenticated, isOpen, isRestricted]);

  // Close tour automatically if user signs out or becomes restricted.
  useEffect(() => {
    if (!isAuthenticated || isRestricted) {
      setIsOpen(false);
      setIsMinimized(false);
      setIsMobileDetailsOpen(false);
      if (!isAuthenticated) {
        checkedUserIdRef.current = null;
      }
    }
  }, [isAuthenticated, isRestricted]);

  // Auto-start tour once for newly signed-up users on eligible workspace pages.
  useEffect(() => {
    if (loading || !isAuthenticated || isRestricted || !profile?.id) return;
    if (!isOraTourRouteEligible(location.pathname)) return;
    if (checkedUserIdRef.current === profile.id) return;

    checkedUserIdRef.current = profile.id;

    const status = getOraTourStatus(profile.id);
    const hasPendingSignupFlag = consumePendingSignupTour();

    if (
      shouldAutoStartOraTour({
        userId: profile.id,
        createdAt: profile.created_at,
        status,
        hasPendingSignupFlag,
      })
    ) {
      const timer = window.setTimeout(() => {
        setStepIndex(0);
        setIsMinimized(false);
        setIsMobileDetailsOpen(false);
        setIsOpen(true);
      }, 450);

      return () => {
        window.clearTimeout(timer);
      };
    }
  }, [
    isAuthenticated,
    isRestricted,
    loading,
    location.pathname,
    profile?.created_at,
    profile?.id,
  ]);

  // Allow users to replay the ORA tour on demand from Dashboard or Settings.
  useEffect(() => {
    return onOraTourReplay(() => {
      if (!isAuthenticated || isRestricted) return;
      setStepIndex(0);
      setIsMinimized(false);
      setIsMobileDetailsOpen(false);
      setIsOpen(true);
      const firstRoute = ORA_TOUR_STEPS[0]?.route;
      if (firstRoute && location.pathname !== firstRoute) {
        navigate(firstRoute);
      }
    });
  }, [isAuthenticated, isRestricted, location.pathname, navigate]);

  // Keyboard navigation (Esc to skip; ArrowLeft/ArrowRight when not typing in form fields).
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleSkip();
        return;
      }

      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }

      if (event.key === 'ArrowRight') {
        if (isLastStep) {
          handleFinish();
        } else {
          goToStep(stepIndex + 1);
        }
      } else if (event.key === 'ArrowLeft' && stepIndex > 0) {
        goToStep(stepIndex - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [goToStep, handleFinish, handleSkip, isLastStep, isOpen, stepIndex]);

  if (!isOpen || !isAuthenticated || isRestricted) {
    return null;
  }

  // Step 0: Centered Welcome Dialog introducing ORA and letting user start or skip immediately.
  if (isWelcomeStep) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ora-tour-welcome-title"
        aria-describedby="ora-tour-welcome-desc"
      >
        <div className="relative w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-7 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
          <button
            type="button"
            onClick={handleSkip}
            className="absolute right-4 top-4 rounded-lg p-1.5 text-typography-muted hover:text-typography-navy hover:bg-surface-soft transition-colors"
            aria-label="Skip ORA tour"
            title="Skip tour"
          >
            <X className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-brand-royal text-white shadow-sm">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-brand-royal">
                  ORA Website Tour
                </span>
                <span className="rounded-full border border-brand-pale bg-brand-ice px-2 py-0.5 text-[10px] font-semibold text-brand-royal">
                  Step 1 of {totalSteps}
                </span>
              </div>
              <p className="text-[11px] text-typography-muted mt-0.5">
                Personalized for {firstName} &bull; {roleLabel}
              </p>
            </div>
          </div>

          <h2
            id="ora-tour-welcome-title"
            className="mt-4 text-xl sm:text-2xl font-semibold text-typography-navy font-heading tracking-tight"
          >
            {currentStep.title}
          </h2>

          <p
            id="ora-tour-welcome-desc"
            className="mt-2 text-sm text-typography-slate leading-relaxed"
          >
            {currentStep.oraMessage}
          </p>

          <div className="mt-4 space-y-2">
            {currentStep.highlights.map((item) => (
              <div key={item} className="flex items-start gap-2.5 text-xs text-typography-navy">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-brand-royal mt-0.5" />
                <span className="leading-relaxed">{item}</span>
              </div>
            ))}
          </div>

          <div className="mt-4 rounded-xl border border-brand-pale bg-brand-ice/60 p-3 text-xs text-typography-slate leading-relaxed">
            <span className="font-semibold text-brand-royal">Tour stops:</span>{' '}
            Overview &rarr; Explore Ideas &rarr; Ideora Match &rarr; People &rarr; Publish Idea &rarr; Projects &amp; Messages &rarr; Ask ORA.
          </div>

          <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <button
              type="button"
              onClick={handleSkip}
              className="w-full sm:w-auto rounded-xl border border-surface-border bg-surface-soft px-4 py-2.5 text-xs font-semibold text-typography-slate hover:text-typography-navy hover:bg-surface-light transition-colors"
            >
              Skip for now
            </button>
            <button
              type="button"
              onClick={() => goToStep(1)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-brand-royal px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
            >
              <span>Start Tour with ORA</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Steps 1-7: Minimized pill state so users can inspect the entire live page unobstructed.
  if (isMinimized) {
    return (
      <div
        className="fixed bottom-24 right-3 md:bottom-6 md:right-6 z-50 flex items-center gap-1.5 rounded-full border border-brand-royal/30 bg-surface-white/95 px-2.5 py-1.5 shadow-xl backdrop-blur-md animate-in fade-in zoom-in-95 duration-150"
        role="region"
        aria-label="Minimized ORA website tour"
      >
        <button
          type="button"
          onClick={() => setIsMinimized(false)}
          aria-label="Expand ORA tour"
          className="inline-flex items-center gap-2 rounded-full pr-1 text-left focus:outline-none focus:ring-2 focus:ring-brand-royal/40"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-royal text-white shadow-sm">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <span className="leading-tight">
            <span className="block text-[11px] font-bold text-typography-navy">
              ORA Tour
            </span>
            <span className="block text-[10px] text-typography-muted">
              Step {stepIndex + 1}/{totalSteps}
            </span>
          </span>
          <ChevronUp className="h-3.5 w-3.5 text-brand-royal" />
        </button>

        <span className="h-5 w-px bg-surface-border" aria-hidden="true" />

        {isLastStep ? (
          <button
            type="button"
            onClick={() => handleFinish()}
            aria-label="Finish ORA tour"
            className="inline-flex items-center gap-1 rounded-full bg-brand-royal px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-deep transition-colors"
          >
            <CheckCircle2 className="h-3 w-3" />
            <span>Finish</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => goToStep(stepIndex + 1)}
            aria-label="Next tour step"
            className="inline-flex items-center gap-1 rounded-full bg-brand-royal px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-deep transition-colors"
          >
            <span>Next</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        )}

        <button
          type="button"
          onClick={handleSkip}
          className="rounded-full p-1 text-typography-muted hover:text-typography-navy hover:bg-surface-light transition-colors"
          aria-label="Skip ORA tour"
          title="Skip tour"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  // Steps 1-7: Compact bottom dock on mobile (expandable/minimizable); full companion card on desktop.
  return (
    <aside
      className="fixed bottom-24 left-3 right-3 sm:left-auto sm:right-6 md:bottom-6 z-50 sm:w-[400px] max-h-[52vh] sm:max-h-[78vh] flex flex-col overflow-hidden rounded-2xl border border-brand-royal/30 bg-surface-white shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-200"
      role="dialog"
      aria-modal="false"
      aria-labelledby="ora-tour-step-title"
    >
      {/* Top Progress Bar */}
      <div className="h-1 w-full shrink-0 bg-surface-light overflow-hidden">
        <div
          className="h-full bg-brand-royal transition-all duration-300"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4 sm:py-3 border-b border-surface-border bg-surface-soft/70">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-brand-royal text-white shadow-sm">
            {renderStepIcon(currentStep.icon, 'h-3.5 w-3.5 sm:h-4 sm:w-4')}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-typography-navy shrink-0">
                ORA Guide
              </span>
              <span className="rounded-full border border-brand-pale bg-brand-ice px-2 py-0.5 text-[10px] font-semibold text-brand-royal truncate">
                {currentStep.pageLabel}
              </span>
            </div>
            <p className="text-[10px] text-typography-muted leading-tight">
              Step {stepIndex + 1} of {totalSteps}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setIsMinimized(true)}
            className="rounded-lg p-1.5 text-typography-muted hover:text-typography-navy hover:bg-surface-light transition-colors"
            aria-label="Minimize ORA tour to view page"
            title="Minimize to view page"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleSkip}
            className="rounded-lg p-1.5 text-typography-muted hover:text-typography-navy hover:bg-surface-light transition-colors"
            aria-label="Skip ORA tour"
            title="Skip tour"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2.5 sm:p-4 space-y-2.5 sm:space-y-3">
        <div>
          <h3
            id="ora-tour-step-title"
            className="text-sm sm:text-base font-semibold text-typography-navy font-heading leading-snug"
          >
            {currentStep.title}
          </h3>
          <p
            className={cn(
              'mt-1 text-xs sm:text-sm text-typography-slate leading-snug sm:leading-relaxed',
              !isMobileDetailsOpen && 'line-clamp-3 sm:line-clamp-none'
            )}
          >
            {currentStep.oraMessage}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsMobileDetailsOpen((prev) => !prev)}
          aria-expanded={isMobileDetailsOpen}
          className="sm:hidden inline-flex items-center gap-1.5 text-[11px] font-semibold text-brand-royal hover:text-brand-deep transition-colors"
        >
          <span>
            {isMobileDetailsOpen
              ? 'Hide details'
              : `Show key highlights & tip (${currentStep.highlights.length})`}
          </span>
          {isMobileDetailsOpen ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        <div className={cn('space-y-2.5', isMobileDetailsOpen ? 'block' : 'hidden sm:block')}>
          <ul className="space-y-1.5 sm:space-y-2">
            {currentStep.highlights.map((highlight) => (
              <li
                key={highlight}
                className="flex items-start gap-2 text-xs text-typography-navy leading-relaxed"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-brand-royal mt-0.5" />
                <span>{highlight}</span>
              </li>
            ))}
          </ul>

          <div className="rounded-xl border border-brand-pale/80 bg-brand-ice/50 px-3 py-2 text-[11px] text-typography-slate leading-relaxed">
            <span className="font-semibold text-brand-royal">ORA Tip:</span>{' '}
            {currentStep.tip}
          </div>
        </div>

        {isLastStep && (
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => handleFinish('/settings')}
              className="inline-flex flex-col sm:flex-row items-center justify-center gap-1 rounded-xl border border-surface-border bg-surface-soft px-2 py-1.5 sm:py-2 text-[10px] sm:text-[11px] font-semibold text-typography-navy hover:border-brand-royal/40 hover:bg-brand-ice/40 transition-colors"
            >
              <Users className="h-3.5 w-3.5 text-brand-royal shrink-0" />
              <span className="truncate">Profile</span>
            </button>
            <button
              type="button"
              onClick={() => handleFinish('/match')}
              className="inline-flex flex-col sm:flex-row items-center justify-center gap-1 rounded-xl border border-surface-border bg-surface-soft px-2 py-1.5 sm:py-2 text-[10px] sm:text-[11px] font-semibold text-typography-navy hover:border-brand-royal/40 hover:bg-brand-ice/40 transition-colors"
            >
              <Sparkles className="h-3.5 w-3.5 text-brand-royal shrink-0" />
              <span className="truncate">Match</span>
            </button>
            <button
              type="button"
              onClick={() => handleFinish('/ideas/new')}
              className="inline-flex flex-col sm:flex-row items-center justify-center gap-1 rounded-xl border border-surface-border bg-surface-soft px-2 py-1.5 sm:py-2 text-[10px] sm:text-[11px] font-semibold text-typography-navy hover:border-brand-royal/40 hover:bg-brand-ice/40 transition-colors"
            >
              <Lightbulb className="h-3.5 w-3.5 text-brand-royal shrink-0" />
              <span className="truncate">Publish</span>
            </button>
          </div>
        )}
      </div>

      {/* Step Dots + Controls */}
      <div className="shrink-0 px-3.5 py-2.5 sm:px-4 sm:py-3 border-t border-surface-border bg-surface-soft/50 space-y-2 sm:space-y-2.5">
        <div
          className="hidden sm:flex items-center justify-center gap-1.5"
          aria-label="Tour step progress"
        >
          {ORA_TOUR_STEPS.map((step, idx) => (
            <button
              key={step.id}
              type="button"
              onClick={() => goToStep(idx)}
              aria-label={`Go to step ${idx + 1}: ${step.pageLabel}`}
              title={step.pageLabel}
              className={cn(
                'h-1.5 rounded-full transition-all',
                idx === stepIndex
                  ? 'w-5 bg-brand-royal'
                  : idx < stepIndex
                    ? 'w-1.5 bg-brand-royal/45 hover:bg-brand-royal/70'
                    : 'w-1.5 bg-surface-border hover:bg-typography-muted'
              )}
            />
          ))}
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleSkip}
            className="text-xs font-semibold text-typography-muted hover:text-typography-navy transition-colors px-1 py-1"
          >
            Skip
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => goToStep(stepIndex - 1)}
              className="inline-flex items-center gap-1 rounded-xl border border-surface-border bg-surface-white px-3 py-1.5 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>

            {isLastStep ? (
              <button
                type="button"
                onClick={() => handleFinish()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-3.5 sm:px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Finish</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => goToStep(stepIndex + 1)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-3.5 sm:px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
              >
                <span>Next</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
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
    setIsOpen(false);
  }, [profile?.id]);

  // Close tour automatically if user signs out or becomes restricted.
  useEffect(() => {
    if (!isAuthenticated || isRestricted) {
      setIsOpen(false);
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
        <div className="relative w-full max-w-lg rounded-2xl border border-surface-border bg-surface-white p-6 sm:p-7 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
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

  // Steps 1-7: Live floating ORA companion guide anchored bottom-right while navigating pages.
  return (
    <aside
      className="fixed bottom-20 left-3 right-3 sm:left-auto sm:right-6 md:bottom-6 z-50 sm:w-[420px] max-h-[80vh] overflow-y-auto rounded-2xl border border-brand-royal/30 bg-surface-white shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-200"
      role="dialog"
      aria-modal="false"
      aria-labelledby="ora-tour-step-title"
    >
      {/* Top Progress Bar */}
      <div className="h-1 w-full bg-surface-light overflow-hidden rounded-t-2xl">
        <div
          className="h-full bg-brand-royal transition-all duration-300"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-surface-border bg-surface-soft/70">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-royal text-white shadow-sm">
            {renderStepIcon(currentStep.icon, 'h-4 w-4')}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-typography-navy">ORA Guide</span>
              <span className="rounded-full border border-brand-pale bg-brand-ice px-2 py-0.5 text-[10px] font-semibold text-brand-royal truncate">
                {currentStep.pageLabel}
              </span>
            </div>
            <p className="text-[10px] text-typography-muted">
              Step {stepIndex + 1} of {totalSteps}
            </p>
          </div>
        </div>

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

      {/* Body */}
      <div className="p-4 sm:p-5 space-y-3.5">
        <div>
          <h3
            id="ora-tour-step-title"
            className="text-base font-semibold text-typography-navy font-heading"
          >
            {currentStep.title}
          </h3>
          <p className="mt-1.5 text-xs sm:text-sm text-typography-slate leading-relaxed">
            {currentStep.oraMessage}
          </p>
        </div>

        <ul className="space-y-2">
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

        <div className="rounded-xl border border-brand-pale/80 bg-brand-ice/50 px-3 py-2.5 text-[11px] text-typography-slate leading-relaxed">
          <span className="font-semibold text-brand-royal">ORA Tip:</span>{' '}
          {currentStep.tip}
        </div>

        {isLastStep && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
            <button
              type="button"
              onClick={() => handleFinish('/settings')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-surface-border bg-surface-soft px-2.5 py-2 text-[11px] font-semibold text-typography-navy hover:border-brand-royal/40 hover:bg-brand-ice/40 transition-colors"
            >
              <Users className="h-3.5 w-3.5 text-brand-royal" />
              <span>Complete Profile</span>
            </button>
            <button
              type="button"
              onClick={() => handleFinish('/match')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-surface-border bg-surface-soft px-2.5 py-2 text-[11px] font-semibold text-typography-navy hover:border-brand-royal/40 hover:bg-brand-ice/40 transition-colors"
            >
              <Sparkles className="h-3.5 w-3.5 text-brand-royal" />
              <span>Ideora Match</span>
            </button>
            <button
              type="button"
              onClick={() => handleFinish('/ideas/new')}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-surface-border bg-surface-soft px-2.5 py-2 text-[11px] font-semibold text-typography-navy hover:border-brand-royal/40 hover:bg-brand-ice/40 transition-colors"
            >
              <Lightbulb className="h-3.5 w-3.5 text-brand-royal" />
              <span>Publish Idea</span>
            </button>
          </div>
        )}
      </div>

      {/* Step Dots + Controls */}
      <div className="px-4 py-3 border-t border-surface-border bg-surface-soft/50 space-y-3">
        <div className="flex items-center justify-center gap-1.5" aria-label="Tour step progress">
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
            Skip tour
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
                className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Finish Tour</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => goToStep(stepIndex + 1)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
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

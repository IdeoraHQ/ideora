import React from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Circle, Sparkles, ArrowUpRight } from 'lucide-react';
import type { UserProfile } from '@/types';
import { assessProfileCompleteness } from '@/utils/profileCompleteness';
import { cn } from '@/utils/cn';

interface ProfileCompletenessBannerProps {
  profile: UserProfile | null;
}

export const ProfileCompletenessBanner: React.FC<ProfileCompletenessBannerProps> = ({
  profile,
}) => {
  if (!profile) return null;

  const status = assessProfileCompleteness(profile);
  if (status.isComplete) return null;

  return (
    <div className="rounded-2xl border border-brand-pale bg-surface-white p-5 shadow-2xs space-y-3.5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-ice text-brand-royal border border-brand-pale">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-typography-navy font-heading">
                Complete Your Builder Profile
              </h2>
              <span className="rounded-full bg-brand-ice border border-brand-pale px-2 py-0.5 text-[11px] font-bold text-brand-royal">
                {status.percentage}% complete
              </span>
            </div>
            <p className="text-xs text-typography-slate mt-0.5 break-words">
              Complete your bio, skills, and preferred roles so founders trust your applications and Ideora Match recommends relevant projects.
            </p>
          </div>
        </div>

        <Link
          to="/settings"
          className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors shrink-0 self-start sm:self-center"
        >
          <span>Finish Profile</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Progress Bar */}
      <div className="h-2 w-full rounded-full bg-surface-soft overflow-hidden border border-surface-border/60">
        <div
          className="h-full rounded-full bg-brand-royal transition-all duration-300"
          style={{ width: `${Math.max(status.percentage, 8)}%` }}
        />
      </div>

      {/* Checklist Chips */}
      <div className="flex flex-wrap items-center gap-2">
        {status.items.map((item) => (
          <Link
            key={item.key}
            to="/settings"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
              item.done
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-surface-border bg-surface-soft text-typography-navy hover:border-brand-pale hover:bg-brand-ice/40'
            )}
          >
            {item.done ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
            ) : (
              <Circle className="h-3.5 w-3.5 text-typography-muted shrink-0" />
            )}
            <span>{item.label}</span>
          </Link>
        ))}
      </div>
    </div>
  );
};

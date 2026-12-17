import React, { useEffect, useState } from 'react';
import {
  X,
  MailCheck,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  ArrowRight,
} from 'lucide-react';
import { resendSignupVerificationEmail } from '@/services/api';

interface EmailVerificationModalProps {
  isOpen: boolean;
  email: string;
  onClose: () => void;
  onGoToSignIn: () => void;
}

const RESEND_COOLDOWN_SECONDS = 60;

export const EmailVerificationModal: React.FC<EmailVerificationModalProps> = ({
  isOpen,
  email,
  onClose,
  onGoToSignIn,
}) => {
  const [resending, setResending] = useState(false);
  const [resendSent, setResendSent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  // Reset transient resend feedback whenever the modal opens/closes or target email changes.
  useEffect(() => {
    setResendSent(false);
    setResendError(null);
  }, [isOpen, email]);

  // Lock background scroll and allow Escape key dismissal while the modal is open.
  useEffect(() => {
    if (!isOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;

    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [cooldownSeconds]);

  if (!isOpen) return null;

  const handleResend = async () => {
    if (resending || cooldownSeconds > 0) return;
    setResending(true);
    setResendSent(false);
    setResendError(null);

    const { error } = await resendSignupVerificationEmail(email);

    setResending(false);
    if (error) {
      setResendError(error.message || 'Unable to resend verification email.');
      return;
    }

    setResendSent(true);
    setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="verify-email-modal-title"
      aria-describedby="verify-email-modal-desc"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-md rounded-2xl border border-surface-border bg-surface-white p-6 sm:p-7 shadow-xl animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-lg p-1.5 text-typography-muted hover:text-typography-navy hover:bg-surface-soft transition-colors"
          aria-label="Close verification popup"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-ice text-brand-royal">
          <MailCheck className="h-6 w-6" />
        </div>

        <h2
          id="verify-email-modal-title"
          className="mt-4 text-center text-lg sm:text-xl font-semibold text-typography-navy font-heading"
        >
          Check your email to verify your account
        </h2>

        <p
          id="verify-email-modal-desc"
          className="mt-2 text-center text-sm leading-relaxed text-typography-slate"
        >
          We sent a verification link to{' '}
          <span className="font-semibold text-typography-navy break-all">
            {email}
          </span>
          . Open your inbox and click the link to activate your account before
          signing in.
        </p>

        <div className="mt-4 rounded-xl border border-surface-border bg-surface-soft/70 p-3 text-xs leading-relaxed text-typography-slate">
          Didn&rsquo;t receive it within a minute? Check your{' '}
          <span className="font-semibold text-typography-navy">
            Spam / Junk
          </span>{' '}
          or{' '}
          <span className="font-semibold text-typography-navy">Promotions</span>{' '}
          folder, or resend the email below.
        </div>

        {resendSent && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-functional-success/25 bg-functional-success-light px-3.5 py-2.5 text-xs font-medium text-functional-success">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              A new verification link has been sent to{' '}
              <span className="font-semibold break-all">{email}</span>.
            </span>
          </div>
        )}

        {resendError && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-functional-error/25 bg-functional-error-light px-3.5 py-2.5 text-xs font-medium text-functional-error">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{resendError}</span>
          </div>
        )}

        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={onGoToSignIn}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-brand-royal px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors"
          >
            <span>Go to Sign In</span>
            <ArrowRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={handleResend}
            disabled={resending || cooldownSeconds > 0}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-surface-border bg-surface-soft px-4 py-2.5 text-xs font-semibold text-typography-navy hover:bg-surface-light transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {resending ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Sending...</span>
              </>
            ) : cooldownSeconds > 0 ? (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Resend available in {cooldownSeconds}s</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Resend verification email</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

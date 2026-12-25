import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import {
  Sparkles,
  Mail,
  Lock,
  User as UserIcon,
  AtSign,
  Github,
  ArrowRight,
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Check,
  Eye,
  EyeOff,
  ShieldCheck,
  Users,
  Rocket,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { IdeoraLogo } from '@/components/IdeoraLogo';
import { SeoHead } from '@/components/seo/SeoHead';
import { EmailVerificationModal } from '@/components/auth/EmailVerificationModal';
import { getLastAuthMethod, type AuthMethod } from '@/utils/lastAuthMethod';
import { markPendingSignupTour } from '@/utils/oraTour';
import {
  DEFAULT_PLATFORM_FLAGS,
  fetchPublicPlatformFlags,
  type PublicPlatformFlags,
} from '@/services/api/platformFlags';
import type { UserRole, SkillCategory } from '@/types';

const availableSkills: { label: string; value: SkillCategory }[] = [
  { label: 'Frontend', value: 'frontend' },
  { label: 'Backend', value: 'backend' },
  { label: 'Fullstack', value: 'fullstack' },
  { label: 'UI/UX Design', value: 'design' },
  { label: 'Product', value: 'product' },
  { label: 'AI / ML', value: 'ai' },
  { label: 'Marketing / Growth', value: 'marketing' },
];

export const AuthPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { signIn, signUp, signInGoogle, signInGithub } = useAuth();

  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [signupStep, setSignupStep] = useState<1 | 2>(1);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<UserRole>('founder');
  const [skills, setSkills] = useState<string[]>(['fullstack']);
  const [bio, setBio] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verificationEmailSent, setVerificationEmailSent] = useState<string | null>(null);
  const [showVerificationModal, setShowVerificationModal] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [lastAuthMethod] = useState<AuthMethod | null>(() => getLastAuthMethod());
  const [submitting, setSubmitting] = useState(false);
  const [oauthProviderLoading, setOauthProviderLoading] = useState<'google' | 'github' | null>(null);
  const [platformFlags, setPlatformFlags] = useState<PublicPlatformFlags>(DEFAULT_PLATFORM_FLAGS);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPublicPlatformFlags().then((flags) => {
      if (active) setPlatformFlags(flags);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (error) {
      errorBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [error]);

  const redirectTo =
    (location.state as { from?: string } | null)?.from || '/dashboard';

  const toggleSkill = (skill: string) => {
    setSkills((prev) =>
      prev.includes(skill) ? prev.filter((s) => s !== skill) : [...prev, skill]
    );
  };

  const validateSignupStep1 = (): string | null => {
    if (!platformFlags.allowNewRegistrations) {
      return 'New account registrations are temporarily paused by an administrator. Existing members can still sign in.';
    }
    if (fullName.trim().length < 2) {
      return 'Please enter your full name (at least 2 characters).';
    }
    if (username.trim().length < 3) {
      return 'Username must be at least 3 characters long.';
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return 'Please enter a valid email address.';
    }
    if (password.length < 6) {
      return 'Password must be at least 6 characters long.';
    }
    if (password !== confirmPassword) {
      return 'Passwords do not match. Please retype your password to confirm.';
    }
    return null;
  };

  const handleNextSignupStep = () => {
    setError(null);
    const stepErr = validateSignupStep1();
    if (stepErr) {
      setError(stepErr);
      return;
    }
    setSignupStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'signup' && signupStep === 1) {
      handleNextSignupStep();
      return;
    }

    setVerificationEmailSent(null);
    setShowVerificationModal(false);
    setSubmitting(true);

    try {
      if (mode === 'signin') {
        const { error: signInErr, isRestricted } = await signIn(email, password);
        if (signInErr) throw signInErr;
        if (isRestricted) {
          navigate('/account-restricted', { replace: true });
          return;
        }
      } else {
        const step1Err = validateSignupStep1();
        if (step1Err) {
          setSignupStep(1);
          throw new Error(step1Err);
        }
        if (!acceptedTerms) {
          throw new Error(
            'You must accept the Terms of Service and Privacy Policy to create an account.'
          );
        }
        const { error: signUpErr, requiresEmailVerification } = await signUp({
          email,
          password,
          full_name: fullName,
          username,
          role,
          skills,
          bio,
        });
        if (signUpErr) throw signUpErr;
        markPendingSignupTour();
        if (requiresEmailVerification) {
          setVerificationEmailSent(email.trim());
          setShowVerificationModal(true);
          return;
        }
      }
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError((err as Error).message || 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    if (oauthProviderLoading || submitting) return;
    setError(null);
    setOauthProviderLoading('google');
    const { error: googleError } = await signInGoogle(redirectTo);
    if (googleError) {
      setError(googleError.message || 'Unable to start Google sign-in.');
      setOauthProviderLoading(null);
    }
  };

  const handleGithub = async () => {
    if (oauthProviderLoading || submitting) return;
    setError(null);
    setOauthProviderLoading('github');
    const { error: ghError } = await signInGithub(redirectTo);
    if (ghError) {
      setError(ghError.message || 'Unable to start GitHub sign-in.');
      setOauthProviderLoading(null);
    }
  };

  return (
    <div className="min-h-screen bg-surface-soft flex flex-col lg:flex-row">
      <SeoHead
        title={mode === 'signin' ? 'Sign In | Ideora' : 'Create Account | Ideora'}
        description="Sign in or create an Ideora account to publish ideas and collaborate with builders."
        canonicalPath="/auth"
        noindex
      />

      {/* Independent Fixed/Sticky Left Showcase Panel (Desktop) */}
      <aside className="hidden lg:flex lg:w-[44%] xl:w-[42%] lg:shrink-0 lg:sticky lg:top-0 lg:h-screen lg:overflow-hidden flex-col justify-between border-r border-surface-border bg-surface-white px-8 xl:px-12 py-8">
        {/* Top Brand */}
        <Link to="/" className="inline-flex items-center gap-2.5 group w-fit" title="Return to IDEORA">
          <div className="text-brand-royal group-hover:scale-105 transition-transform">
            <IdeoraLogo size={32} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xl font-light tracking-tight text-typography-navy font-heading">
              IDEORA
            </span>
            <span className="rounded-full border border-brand-royal/25 bg-brand-ice/80 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-brand-royal">
              Beta
            </span>
          </div>
        </Link>

        {/* Center About Ideora Content */}
        <div className="my-auto py-6 space-y-5 max-w-md">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-brand-pale bg-brand-ice px-3 py-1 text-xs font-semibold text-brand-royal">
              <Rocket className="h-3.5 w-3.5" />
              <span>Collaborative Venture Ecosystem</span>
            </div>
            <h2 className="text-3xl xl:text-4xl font-light tracking-tight text-typography-navy font-heading leading-[1.15]">
              Where unfinished ideas{' '}
              <span className="text-brand-royal font-normal">find their builders.</span>
            </h2>
            <p className="text-sm text-typography-slate leading-relaxed">
              Publish concepts safely, match with skilled developers, designers, and strategists, and turn raw sparks into shipped products — all in one workspace.
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-start gap-3 rounded-2xl border border-surface-border bg-surface-soft/70 p-3.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-typography-navy">
                  Protected Teaser Mode by Default
                </p>
                <p className="mt-0.5 text-xs text-typography-slate leading-relaxed">
                  Share your spark and open roles first. Builders request read-only access before you reveal your full blueprint.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-2xl border border-surface-border bg-surface-soft/70 p-3.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
                <Users className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-typography-navy">
                  Smart Role &amp; Skill Matching
                </p>
                <p className="mt-0.5 text-xs text-typography-slate leading-relaxed">
                  Ideora Match pairs open roles with verified builders based on real stack overlap — not noisy social feeds.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-2xl border border-surface-border bg-surface-soft/70 p-3.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-typography-navy">
                  Workspaces, 1:1 Chat &amp; Ask ORA AI
                </p>
                <p className="mt-0.5 text-xs text-typography-slate leading-relaxed">
                  Refine your pitch with ORA, manage 1-tap view approvals, and collaborate directly with your build pod.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Left Legal Footer */}
        <div className="text-xs text-typography-muted space-x-2">
          <span>&copy; {new Date().getFullYear()} IDEORA</span>
          <span>&bull;</span>
          <Link to="/privacy" className="hover:text-brand-royal hover:underline">
            Privacy
          </Link>
          <span>&bull;</span>
          <Link to="/terms" className="hover:text-brand-royal hover:underline">
            Terms
          </Link>
        </div>
      </aside>

      {/* Independent Right Column (Scrolls independently while left stays locked) */}
      <div className="flex-1 flex flex-col justify-between min-w-0 py-6 sm:py-8 px-4 sm:px-6 lg:px-10">
        {/* Top Bar (Mobile/Tablet shows Brand + Back; Desktop shows Back to Home right-aligned) */}
        <header className="mx-auto w-full max-w-xl flex items-center justify-between lg:justify-end pb-4">
          <Link to="/" className="flex lg:hidden items-center gap-2.5 group" title="Return to IDEORA">
            <div className="text-brand-royal group-hover:scale-105 transition-transform">
              <IdeoraLogo size={32} />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xl font-light tracking-tight text-typography-navy font-heading">
                IDEORA
              </span>
              <span className="rounded-full border border-brand-royal/25 bg-brand-ice/80 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-brand-royal">
                Beta
              </span>
            </div>
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-typography-slate hover:text-brand-royal transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Home</span>
          </Link>
        </header>

        {/* Main Auth Card */}
        <div className="mx-auto w-full max-w-xl my-auto">
          <div className="rounded-2xl border border-surface-border bg-surface-white p-6 sm:p-8 shadow-sm">
          <div className="inline-flex items-center gap-2 rounded-full bg-brand-ice px-3 py-1 text-xs font-semibold uppercase tracking-wider text-brand-royal mb-4">
            <Sparkles className="h-3.5 w-3.5" />
            {mode === 'signin' ? 'Welcome Back to IDEORA' : 'Join the Builder Network'}
          </div>

          <h1 className="text-2xl sm:text-3xl font-light text-typography-navy tracking-tight">
            {mode === 'signin'
              ? 'Sign in to your account'
              : 'Create your builder profile'}
          </h1>
          <p className="mt-1.5 text-sm font-normal text-typography-slate leading-relaxed">
            {mode === 'signin'
              ? 'Publish ideas, apply for open roles, and collaborate with co-founders.'
              : 'Tell founders and builders what you want to create or contribute.'}
          </p>

        {/* Mode Tabs */}
        <div className="mt-6 grid grid-cols-2 rounded-xl bg-surface-soft p-1 border border-surface-border">
          <button
            type="button"
            onClick={() => {
              setMode('signin');
              setSignupStep(1);
              setError(null);
              setShowPassword(false);
              setShowConfirmPassword(false);
            }}
            className={`rounded-lg py-2 text-xs font-medium transition-all ${
              mode === 'signin'
                ? 'bg-surface-white text-brand-royal shadow-sm'
                : 'text-typography-slate hover:text-typography-navy'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setSignupStep(1);
              setError(null);
              setShowPassword(false);
              setShowConfirmPassword(false);
            }}
            className={`rounded-lg py-2 text-xs font-medium transition-all ${
              mode === 'signup'
                ? 'bg-surface-white text-brand-royal shadow-sm'
                : 'text-typography-slate hover:text-typography-navy'
            }`}
          >
            Create Account
          </button>
        </div>

        {/* 2-Step Signup Progress Indicator */}
        {mode === 'signup' && (
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setSignupStep(1);
              }}
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition-all ${
                signupStep === 1
                  ? 'border-brand-royal bg-brand-ice/70 text-brand-royal'
                  : 'border-brand-pale bg-surface-soft/70 text-typography-navy hover:border-brand-royal/60'
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                  signupStep > 1
                    ? 'bg-functional-success text-white'
                    : 'bg-brand-royal text-white'
                }`}
              >
                {signupStep > 1 ? <Check className="h-3 w-3" /> : '1'}
              </span>
              <span className="text-xs font-bold leading-tight">Account Details</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (signupStep === 1) {
                  handleNextSignupStep();
                }
              }}
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition-all ${
                signupStep === 2
                  ? 'border-brand-royal bg-brand-ice/70 text-brand-royal'
                  : 'border-surface-border bg-surface-soft/40 text-typography-slate hover:border-brand-light'
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                  signupStep === 2
                    ? 'bg-brand-royal text-white'
                    : 'bg-surface-border text-typography-slate'
                }`}
              >
                2
              </span>
              <span className="text-xs font-bold leading-tight">Builder Profile</span>
            </button>
          </div>
        )}

        {error && (
          <div
            ref={errorBannerRef}
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-3 text-xs font-semibold text-functional-error"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {verificationEmailSent && (
          <div className="mt-4 rounded-xl border border-brand-royal/25 bg-brand-ice/60 p-4 text-xs text-typography-navy">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-brand-royal mt-0.5" />
              <div className="space-y-1.5">
                <p className="font-bold text-brand-royal">
                  Check your email to verify your account
                </p>
                <p className="text-typography-slate leading-relaxed">
                  We sent a confirmation link to{' '}
                  <span className="font-semibold text-typography-navy break-all">
                    {verificationEmailSent}
                  </span>
                  . Click the link in your inbox to activate your profile, then
                  sign in.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShowVerificationModal(false);
                      setMode('signin');
                      setVerificationEmailSent(null);
                      setShowPassword(false);
                    }}
                    className="inline-flex items-center gap-1 font-semibold text-brand-royal hover:underline"
                  >
                    Go to Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowVerificationModal(true)}
                    className="inline-flex items-center gap-1 font-semibold text-typography-navy hover:text-brand-royal hover:underline"
                  >
                    View instructions / Resend
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {/* SIGN IN OR SIGNUP STEP 1: ACCOUNT CREDENTIALS */}
          {(mode === 'signin' || signupStep === 1) && (
            <>
              {mode === 'signup' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-typography-navy mb-1.5">
                      Full Name
                    </label>
                    <div className="relative">
                      <UserIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Ada Lovelace"
                        className="w-full rounded-xl border border-surface-border bg-surface-soft py-2.5 pl-10 pr-4 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-typography-navy mb-1.5">
                      Username
                    </label>
                    <div className="relative">
                      <AtSign className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
                      <input
                        type="text"
                        required
                        minLength={3}
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="adalovelace"
                        className="w-full rounded-xl border border-surface-border bg-surface-soft py-2.5 pl-10 pr-4 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-typography-navy mb-1.5">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="builder@ideora.dev"
                    className="w-full rounded-xl border border-surface-border bg-surface-soft py-2.5 pl-10 pr-4 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-typography-navy">
                    Password
                  </label>
                  {mode === 'signin' && (
                    <Link
                      to="/forgot-password"
                      className="text-xs font-semibold text-brand-royal hover:text-brand-deep hover:underline transition-colors"
                    >
                      Forgot Password?
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-surface-border bg-surface-soft py-2.5 pl-10 pr-10 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-typography-muted hover:text-typography-navy transition-colors"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {mode === 'signup' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-bold text-typography-navy">
                      Confirm Password
                    </label>
                    {confirmPassword.length > 0 && (
                      <span
                        className={`text-[11px] font-semibold ${
                          password === confirmPassword
                            ? 'text-functional-success'
                            : 'text-functional-error'
                        }`}
                      >
                        {password === confirmPassword
                          ? 'Passwords match'
                          : 'Passwords do not match'}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Retype your password"
                      className={`w-full rounded-xl border bg-surface-soft py-2.5 pl-10 pr-10 text-sm text-typography-navy focus:bg-surface-white focus:outline-none ${
                        confirmPassword.length > 0 && password !== confirmPassword
                          ? 'border-functional-error focus:border-functional-error'
                          : 'border-surface-border focus:border-brand-royal'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-typography-muted hover:text-typography-navy transition-colors"
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      title={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      aria-pressed={showConfirmPassword}
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* SIGNUP STEP 2: BUILDER PROFILE */}
          {mode === 'signup' && signupStep === 2 && (
            <div className="space-y-4 animate-in fade-in">
              <div>
                <label className="block text-xs font-bold text-typography-navy mb-1.5">
                  Primary Focus
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setRole('founder')}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      role === 'founder'
                        ? 'border-brand-royal bg-brand-ice/60 text-brand-royal'
                        : 'border-surface-border bg-surface-soft text-typography-slate'
                    }`}
                  >
                    <span className="block text-xs font-bold">
                      Idea Founder
                    </span>
                    <span className="mt-0.5 block text-[11px] opacity-80">
                      Pitching concepts &amp; assembling teams
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRole('collaborator')}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      role === 'collaborator'
                        ? 'border-brand-royal bg-brand-ice/60 text-brand-royal'
                        : 'border-surface-border bg-surface-soft text-typography-slate'
                    }`}
                  >
                    <span className="block text-xs font-bold">
                      Collaborator / Builder
                    </span>
                    <span className="mt-0.5 block text-[11px] opacity-80">
                      Joining ideas as co-founder or contributor
                    </span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-typography-navy mb-1.5">
                  Your Core Skills
                </label>
                <div className="flex flex-wrap gap-2">
                  {availableSkills.map((sk) => {
                    const active = skills.includes(sk.value);
                    return (
                      <button
                        key={sk.value}
                        type="button"
                        onClick={() => toggleSkill(sk.value)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-bold border transition-all ${
                          active
                            ? 'bg-brand-royal text-white border-brand-royal'
                            : 'bg-surface-soft text-typography-slate border-surface-border hover:border-brand-light'
                        }`}
                      >
                        {sk.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-typography-navy mb-1.5">
                  Short Bio (Optional)
                </label>
                <textarea
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="What kind of products or technologies excite you?"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft p-3 text-sm text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-surface-border bg-surface-soft/60 p-3 text-xs text-typography-slate cursor-pointer select-none">
                <input
                  type="checkbox"
                  required
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal/40 shrink-0"
                />
                <span className="leading-relaxed">
                  I agree to the{' '}
                  <Link
                    to="/terms"
                    className="font-semibold text-brand-royal hover:underline"
                  >
                    Terms of Service
                  </Link>{' '}
                  and{' '}
                  <Link
                    to="/privacy"
                    className="font-semibold text-brand-royal hover:underline"
                  >
                    Privacy Policy
                  </Link>
                  .
                </span>
              </label>
            </div>
          )}

          {/* Submit / Step Actions */}
          <div className={mode === 'signin' && lastAuthMethod === 'email' ? 'relative pt-1' : 'relative'}>
            {mode === 'signin' && lastAuthMethod === 'email' && (
              <span className="pointer-events-none absolute -top-2 right-3 z-10 inline-flex items-center rounded-full border border-brand-royal/30 bg-surface-white px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-brand-royal shadow-sm">
                Last used
              </span>
            )}
            {mode === 'signup' && signupStep === 2 ? (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setError(null);
                    setSignupStep(1);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-surface-border bg-surface-soft px-4 py-3 text-sm font-semibold text-typography-navy hover:bg-surface-light transition-colors disabled:opacity-60"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    oauthProviderLoading !== null ||
                    !platformFlags.allowNewRegistrations
                  }
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-brand-royal px-5 py-3 text-sm font-semibold text-white shadow-md shadow-brand-royal/20 hover:bg-brand-deep transition-all disabled:opacity-60"
                >
                  <span>
                    {submitting
                      ? 'Creating Account...'
                      : !platformFlags.allowNewRegistrations
                        ? 'Registrations Paused'
                        : 'Create Builder Account'}
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="submit"
                disabled={
                  submitting ||
                  oauthProviderLoading !== null ||
                  (mode === 'signup' && !platformFlags.allowNewRegistrations)
                }
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-brand-royal px-5 py-3 text-sm font-semibold text-white shadow-md shadow-brand-royal/20 hover:bg-brand-deep transition-all disabled:opacity-60"
              >
                <span>
                  {submitting
                    ? 'Authenticating...'
                    : mode === 'signin'
                      ? 'Sign In'
                      : !platformFlags.allowNewRegistrations
                        ? 'Registrations Temporarily Paused'
                        : 'Continue to Profile'}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </form>

        <div className="mt-6">
          <div className="relative flex items-center justify-center">
            <div className="border-t border-surface-border w-full" />
            <span className="bg-surface-white px-3 text-xs text-typography-muted font-normal whitespace-nowrap">
              or continue with
            </span>
            <div className="border-t border-surface-border w-full" />
          </div>

          <div
            className={`mt-4 space-y-3 ${
              mode === 'signin' && (lastAuthMethod === 'google' || lastAuthMethod === 'github')
                ? 'pt-1'
                : ''
            }`}
          >
            <div className="relative">
              {mode === 'signin' && lastAuthMethod === 'google' && (
                <span className="pointer-events-none absolute -top-2.5 right-3 z-10 inline-flex items-center rounded-full bg-brand-royal px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-white shadow-sm">
                  Last used
                </span>
              )}
              <button
                type="button"
                onClick={handleGoogle}
                disabled={oauthProviderLoading !== null || submitting}
                aria-busy={oauthProviderLoading === 'google'}
                className={`w-full inline-flex items-center justify-center gap-2.5 rounded-xl border bg-surface-white px-4 py-2.5 text-sm font-medium text-typography-navy shadow-2xs hover:bg-surface-soft transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  mode === 'signin' && lastAuthMethod === 'google'
                    ? 'border-brand-royal/50 ring-1 ring-brand-royal/15'
                    : 'border-surface-border'
                }`}
              >
                <svg
                  className="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    fill="#4285F4"
                  />
                  <path
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    fill="#34A853"
                  />
                  <path
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                    fill="#FBBC05"
                  />
                  <path
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                    fill="#EA4335"
                  />
                </svg>
                <span>
                  {oauthProviderLoading === 'google'
                    ? 'Redirecting to Google...'
                    : 'Continue with Google'}
                </span>
              </button>
            </div>

            <div className="relative">
              {mode === 'signin' && lastAuthMethod === 'github' && (
                <span className="pointer-events-none absolute -top-2.5 right-3 z-10 inline-flex items-center rounded-full bg-brand-royal px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-white shadow-sm">
                  Last used
                </span>
              )}
              <button
                type="button"
                onClick={handleGithub}
                disabled={oauthProviderLoading !== null || submitting}
                aria-busy={oauthProviderLoading === 'github'}
                className={`w-full inline-flex items-center justify-center gap-2 rounded-xl border bg-surface-soft px-4 py-2.5 text-sm font-semibold text-typography-navy hover:bg-surface-light transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  mode === 'signin' && lastAuthMethod === 'github'
                    ? 'border-brand-royal/50 ring-1 ring-brand-royal/15'
                    : 'border-surface-border'
                }`}
              >
                <Github className="h-4 w-4 shrink-0" />
                <span>
                  {oauthProviderLoading === 'github'
                    ? 'Redirecting to GitHub...'
                    : 'Continue with GitHub'}
                </span>
              </button>
            </div>
          </div>

          <p className="mt-4 text-center text-[11px] leading-relaxed text-typography-muted">
            By continuing with email or OAuth sign-in, you agree to IDEORA&rsquo;s{' '}
            <Link to="/terms" className="font-semibold text-brand-royal hover:underline">
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link to="/privacy" className="font-semibold text-brand-royal hover:underline">
              Privacy Policy
            </Link>
            .
          </p>
        </div>
        </div>
        </div>

        {/* Discreet Auth Footer (Mobile/Tablet only; desktop shows in left panel) */}
        <footer className="lg:hidden pt-8 text-center text-xs text-typography-muted space-x-2">
          <span>&copy; {new Date().getFullYear()} IDEORA &bull; Where ideas find their builders.</span>
          <span>&bull;</span>
          <Link to="/privacy" className="hover:text-brand-royal hover:underline">
            Privacy Policy
          </Link>
          <span>&bull;</span>
          <Link to="/terms" className="hover:text-brand-royal hover:underline">
            Terms of Service
          </Link>
        </footer>
      </div>

      <EmailVerificationModal
        isOpen={showVerificationModal && Boolean(verificationEmailSent)}
        email={verificationEmailSent ?? ''}
        onClose={() => setShowVerificationModal(false)}
        onGoToSignIn={() => {
          setShowVerificationModal(false);
          setMode('signin');
          setError(null);
          setShowPassword(false);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />
    </div>
  );
};

import { supabase } from '@/services/supabase/client';
import type {
  AccountRestrictionInfo,
  AccountReviewRequest,
  UserProfile,
  UserRole,
} from '@/types';

export interface SignUpPayload {
  email: string;
  password: string;
  username: string;
  full_name: string;
  role: UserRole;
  skills: string[];
  bio?: string;
}

export async function fetchMyAccountRestriction(): Promise<AccountRestrictionInfo | null> {
  try {
    const { data, error } = await supabase.rpc('get_my_account_restriction');
    if (!error) {
      const row = (Array.isArray(data) ? data[0] : data) as
        | {
            account_status: 'active' | 'suspended' | 'banned';
            status_reason: string | null;
            restricted_since?: string | null;
            suspended_until: string | null;
            is_restricted: boolean;
          }
        | undefined;
      if (row) {
        return {
          accountStatus: row.account_status,
          statusReason: row.status_reason ?? null,
          restrictedSince: row.restricted_since ?? null,
          suspendedUntil: row.suspended_until ?? null,
          isRestricted: Boolean(row.is_restricted),
        };
      }
      return null;
    }

    // Backwards-compatible fallback if get_my_account_restriction is unavailable
    const { data: activeFlag, error: activeErr } = await supabase.rpc('is_active_user');
    if (!activeErr && activeFlag === false) {
      return {
        accountStatus: 'banned',
        statusReason: null,
        restrictedSince: null,
        suspendedUntil: null,
        isRestricted: true,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchMyAccountReviewRequests(): Promise<{
  data: AccountReviewRequest[];
  error: Error | null;
}> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user) {
      return { data: [], error: null };
    }

    const { data, error } = await supabase
      .from('account_review_requests')
      .select('*')
      .eq('user_id', session.user.id)
      .order('created_at', { ascending: false })
      .limit(10);

    if (error) throw error;
    return { data: (data as AccountReviewRequest[]) || [], error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}

export async function submitAccountReviewRequest(message: string): Promise<{
  data: AccountReviewRequest | null;
  error: Error | null;
}> {
  try {
    const clean = message.trim();
    if (clean.length < 20 || clean.length > 2000) {
      throw new Error(
        'Please provide between 20 and 2000 characters explaining your review request.'
      );
    }

    const { data, error } = await supabase.rpc('submit_account_review_request', {
      p_message: clean,
    });
    if (error) throw error;
    return { data: data as AccountReviewRequest, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

/**
 * Retrieve the currently authenticated user profile or restriction state
 */
export async function getCurrentUserProfile(): Promise<{
  profile: UserProfile | null;
  error: Error | null;
  restriction: AccountRestrictionInfo | null;
  sessionUserId: string | null;
}> {
  try {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError || !session?.user) {
      return { profile: null, error: null, restriction: null, sessionUserId: null };
    }

    const restriction = await fetchMyAccountRestriction();
    if (restriction?.isRestricted) {
      return {
        profile: null,
        error: null,
        restriction,
        sessionUserId: session.user.id,
      };
    }

    // Best-effort DB normalization if a temporary suspension just expired offline
    void Promise.resolve(supabase.rpc('reconcile_my_expired_suspension')).catch(() => {});

    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', session.user.id)
      .maybeSingle();

    if (error) {
      // If the session token is expired or invalid (401), clear local session to stop repeated failures
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((error as any).status === 401 || (error as any).code === 'PGRST301') {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      }
      return { profile: null, error: null, restriction: null, sessionUserId: null };
    }
    return {
      profile: data,
      error: null,
      restriction: null,
      sessionUserId: session.user.id,
    };
  } catch (err) {
    return {
      profile: null,
      error: err as Error,
      restriction: null,
      sessionUserId: null,
    };
  }
}

/**
 * Sign in with email and password
 */
export async function signInWithEmail(
  email: string,
  password: string
): Promise<{
  profile: UserProfile | null;
  error: Error | null;
  restriction: AccountRestrictionInfo | null;
  sessionUserId: string | null;
}> {
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      if (/user is banned/i.test(error.message)) {
        throw new Error(
          'Your account access is currently restricted. Please contact support or try again shortly.'
        );
      }
      throw error;
    }
    if (!data.user) throw new Error('Authentication failed');

    const restriction = await fetchMyAccountRestriction();
    if (restriction?.isRestricted) {
      return {
        profile: null,
        error: null,
        restriction,
        sessionUserId: data.user.id,
      };
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .maybeSingle();

    return {
      profile: profile || null,
      error: null,
      restriction: null,
      sessionUserId: data.user.id,
    };
  } catch (err) {
    return {
      profile: null,
      error: err as Error,
      restriction: null,
      sessionUserId: null,
    };
  }
}

/**
 * Determine the authoritative site origin for auth redirects
 */
const getAuthBaseUrl = (): string => {
  const envUrl = import.meta.env.VITE_SITE_URL;
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin;
  }
  return envUrl || 'https://ideorahq.top';
};

/**
 * Register a new account. Profile creation is handled atomically by the
 * database handle_new_user() trigger on auth.users so signup works both
 * with email verification enabled (session === null) and immediate sessions.
 */
export async function signUpWithEmail(
  payload: SignUpPayload
): Promise<{
  profile: UserProfile | null;
  error: Error | null;
  requiresEmailVerification?: boolean;
}> {
  try {
    const cleanUsername = payload.username
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '');

    if (cleanUsername.length < 3) {
      throw new Error('Username must be at least 3 characters long');
    }

    const safeRole: 'founder' | 'collaborator' =
      payload.role === 'founder' ? 'founder' : 'collaborator';
    const cleanName = payload.full_name.trim();
    const cleanBio = payload.bio?.trim() || null;
    const cleanSkills = Array.isArray(payload.skills) ? payload.skills : [];

    const { data, error } = await supabase.auth.signUp({
      email: payload.email.trim(),
      password: payload.password,
      options: {
        emailRedirectTo: `${getAuthBaseUrl()}/dashboard`,
        data: {
          username: cleanUsername,
          full_name: cleanName,
          role: safeRole,
          skills: cleanSkills,
          bio: cleanBio,
        },
      },
    });

    if (error) throw error;
    if (!data.user) throw new Error('Could not create user account');

    // When email verification is required, signUp returns session === null.
    // The database trigger handle_new_user() already created the profile; do not
    // issue anon writes to public.profiles.
    if (!data.session) {
      return {
        profile: null,
        error: null,
        requiresEmailVerification: true,
      };
    }

    // Immediate session available (e.g., email confirmation disabled):
    // Fetch the profile created by handle_new_user() without duplicate INSERT/UPSERT.
    const { data: createdProfile, error: fetchError } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .maybeSingle();

    if (fetchError) throw fetchError;

    if (createdProfile && createdProfile.role !== safeRole) {
      const { data: roleProfile, error: roleError } = await supabase.rpc(
        'switch_creator_collaborator_role',
        { p_role: safeRole }
      );
      if (roleError) throw roleError;
      return {
        profile: roleProfile,
        error: null,
        requiresEmailVerification: false,
      };
    }

    return {
      profile: createdProfile,
      error: null,
      requiresEmailVerification: false,
    };
  } catch (err) {
    return { profile: null, error: err as Error };
  }
}

/**
 * Resend the signup confirmation email for an unverified account.
 */
export async function resendSignupVerificationEmail(
  email: string
): Promise<{ error: Error | null }> {
  try {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      return { error: new Error('Email address is required.') };
    }

    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: trimmedEmail,
      options: {
        emailRedirectTo: `${getAuthBaseUrl()}/dashboard`,
      },
    });

    return {
      error: error
        ? new Error(error.message || 'Unable to resend verification email.')
        : null,
    };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Sanitize an internal redirect path to prevent open-redirect vulnerabilities.
 * Only relative paths starting with a single '/' are permitted.
 */
export function sanitizeRedirectPath(rawPath?: string | null): string {
  if (!rawPath) return '/dashboard';
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/dashboard';
  }
  return trimmed;
}

/**
 * Sign in via Google OAuth
 */
export async function signInWithGoogle(
  nextPath?: string
): Promise<{ error: Error | null }> {
  try {
    const safeNext = sanitizeRedirectPath(nextPath);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${getAuthBaseUrl()}/auth/callback?next=${encodeURIComponent(safeNext)}`,
      },
    });

    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Sign in via GitHub OAuth
 */
export async function signInWithGithub(
  nextPath?: string
): Promise<{ error: Error | null }> {
  try {
    const safeNext = sanitizeRedirectPath(nextPath);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'github',
      options: {
        redirectTo: `${getAuthBaseUrl()}/auth/callback?next=${encodeURIComponent(safeNext)}`,
      },
    });

    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Sign out current user
 */
export async function signOutUser(): Promise<{ error: Error | null }> {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Request password recovery email using Supabase Auth
 * Sends a secure time-limited recovery link to the user's email
 */
export async function requestPasswordReset(
  email: string,
  redirectTo?: string
): Promise<{ error: Error | null }> {
  try {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address');
    }

    const targetRedirect = redirectTo || `${getAuthBaseUrl()}/reset-password`;
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: targetRedirect,
    });

    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

/**
 * Update authenticated user password
 * Used after following a valid recovery link or active recovery session
 */
export async function updateUserPassword(
  newPassword: string
): Promise<{ error: Error | null }> {
  try {
    if (!newPassword || newPassword.length < 6) {
      throw new Error('Password must be at least 6 characters long');
    }

    const { error } = await supabase.auth.updateUser({
      password: newPassword,
    });

    if (error) throw error;
    return { error: null };
  } catch (err) {
    return { error: err as Error };
  }
}

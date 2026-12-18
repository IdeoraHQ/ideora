import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
} from 'react';
import { supabase } from '@/services/supabase/client';
import {
  getCurrentUserProfile,
  signInWithEmail,
  signUpWithEmail,
  signInWithGoogle,
  signInWithGithub,
  signOutUser,
  type SignUpPayload,
} from '@/services/api/auth';
import { invalidateIdeasCache } from '@/services/api/ideas';
import { onAccountStatusRecheck } from '@/utils/restrictionSignal';
import {
  clearPendingOAuthMethod,
  consumePendingOAuthMethod,
  extractAuthMethodFromSession,
  getLastAuthMethod,
  saveLastAuthMethod,
  setPendingOAuthMethod,
} from '@/utils/lastAuthMethod';
import type { AccountRestrictionInfo, UserProfile } from '@/types';

interface AuthContextValue {
  profile: UserProfile | null;
  loading: boolean;
  isAuthenticated: boolean;
  isRestricted: boolean;
  accountRestriction: AccountRestrictionInfo | null;
  sessionUserId: string | null;
  signIn: (
    email: string,
    password: string
  ) => Promise<{ error: Error | null; isRestricted?: boolean }>;
  signUp: (
    payload: SignUpPayload
  ) => Promise<{ error: Error | null; requiresEmailVerification?: boolean }>;
  signInGoogle: (nextPath?: string) => Promise<{ error: Error | null }>;
  signInGithub: (nextPath?: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<{
    profile: UserProfile | null;
    restriction: AccountRestrictionInfo | null;
  }>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [accountRestriction, setAccountRestriction] =
    useState<AccountRestrictionInfo | null>(null);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const applyAuthState = useCallback(
    (next: {
      profile: UserProfile | null;
      restriction: AccountRestrictionInfo | null;
      sessionUserId: string | null;
    }) => {
      if (!next.profile || next.restriction?.isRestricted) {
        invalidateIdeasCache();
      }
      setSessionUserId(next.sessionUserId);
      setAccountRestriction(next.restriction);
      setProfile(next.restriction?.isRestricted ? null : next.profile);
    },
    []
  );

  const refreshProfile = useCallback(async () => {
    try {
      const result = await getCurrentUserProfile();
      applyAuthState({
        profile: result.profile,
        restriction: result.restriction,
        sessionUserId: result.sessionUserId,
      });
      return {
        profile: result.restriction?.isRestricted ? null : result.profile,
        restriction: result.restriction,
      };
    } catch {
      applyAuthState({ profile: null, restriction: null, sessionUserId: null });
      return { profile: null, restriction: null };
    } finally {
      setLoading(false);
    }
  }, [applyAuthState]);

  useEffect(() => {
    let mounted = true;

    void getCurrentUserProfile().then((result) => {
      if (mounted) {
        applyAuthState({
          profile: result.profile,
          restriction: result.restriction,
          sessionUserId: result.sessionUserId,
        });
        setLoading(false);
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!mounted) return;

      if (event === 'SIGNED_OUT' || !session) {
        applyAuthState({ profile: null, restriction: null, sessionUserId: null });
        setLoading(false);
        return;
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED' ||
        event === 'MFA_CHALLENGE_VERIFIED'
      ) {
        if (event === 'SIGNED_IN') {
          const pendingOAuth = consumePendingOAuthMethod();
          if (pendingOAuth) {
            saveLastAuthMethod(pendingOAuth);
          } else if (!getLastAuthMethod()) {
            const detected = extractAuthMethodFromSession(session);
            if (detected) {
              saveLastAuthMethod(detected);
            }
          }
        }
        const result = await getCurrentUserProfile();
        if (mounted) {
          applyAuthState({
            profile: result.profile,
            restriction: result.restriction,
            sessionUserId: result.sessionUserId,
          });
          setLoading(false);
        }
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [applyAuthState]);

  // Real-time, HTTP error, & focus enforcement so mid-session bans/suspensions or
  // restorations take effect immediately without waiting for a manual page refresh.
  useEffect(() => {
    if (!sessionUserId) return;

    const handleFocus = () => {
      if (document.visibilityState === 'hidden') return;
      void refreshProfile();
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    const unsubscribeSignal = onAccountStatusRecheck(() => {
      void refreshProfile();
    });
    const periodicTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshProfile();
      }
    }, 45_000);

    const channel = supabase
      .channel(`account-security-${sessionUserId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profile_security_status',
          filter: `user_id=eq.${sessionUserId}`,
        },
        () => {
          void refreshProfile();
        }
      )
      .subscribe();

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
      unsubscribeSignal();
      window.clearInterval(periodicTimer);
      void supabase.removeChannel(channel);
    };
  }, [sessionUserId, refreshProfile]);

  // Automatic suspension expiry re-check when a defined expiry timestamp passes
  useEffect(() => {
    if (
      !accountRestriction?.isRestricted ||
      accountRestriction.accountStatus !== 'suspended' ||
      !accountRestriction.suspendedUntil
    ) {
      return;
    }

    const expiryMs = Date.parse(accountRestriction.suspendedUntil);
    if (Number.isNaN(expiryMs)) return;

    const delayMs = Math.max(500, expiryMs - Date.now() + 1000);
    if (delayMs > 2_147_483_647) return;

    const timer = window.setTimeout(() => {
      void refreshProfile();
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [accountRestriction, refreshProfile]);

  const signIn = async (email: string, password: string) => {
    const result = await signInWithEmail(email, password);
    if (!result.error) {
      saveLastAuthMethod('email');
      applyAuthState({
        profile: result.profile,
        restriction: result.restriction,
        sessionUserId: result.sessionUserId,
      });
    }
    return {
      error: result.error,
      isRestricted: Boolean(result.restriction?.isRestricted),
    };
  };

  const signUp = async (payload: SignUpPayload) => {
    const {
      profile: created,
      error,
      requiresEmailVerification,
    } = await signUpWithEmail(payload);
    if (!error && created) {
      saveLastAuthMethod('email');
      applyAuthState({
        profile: created,
        restriction: null,
        sessionUserId: created.id,
      });
    }
    return { error, requiresEmailVerification };
  };

  const signInGoogle = async (nextPath?: string) => {
    setPendingOAuthMethod('google');
    const { error } = await signInWithGoogle(nextPath);
    if (error) {
      clearPendingOAuthMethod();
    }
    return { error };
  };

  const signInGithub = async (nextPath?: string) => {
    setPendingOAuthMethod('github');
    const { error } = await signInWithGithub(nextPath);
    if (error) {
      clearPendingOAuthMethod();
    }
    return { error };
  };

  const signOut = async () => {
    await signOutUser();
    applyAuthState({ profile: null, restriction: null, sessionUserId: null });
  };

  return (
    <AuthContext.Provider
      value={{
        profile,
        loading,
        isAuthenticated: Boolean(profile) && !accountRestriction?.isRestricted,
        isRestricted: Boolean(accountRestriction?.isRestricted),
        accountRestriction,
        sessionUserId,
        signIn,
        signUp,
        signInGoogle,
        signInGithub,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

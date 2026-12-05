import React, { useEffect, useState, useCallback } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/services/supabase/client';
import { AdminMfaGate } from './AdminMfaGate';

/**
 * Route guard for the Admin Control Center.
 * Verifies authenticated profile state, the authoritative database
 * `public.is_admin()` check, and Supabase Auth TOTP MFA (`aal2`)
 * before rendering administrative routes.
 */
export const AdminRoute: React.FC = () => {
  const { profile, loading: authLoading, isAuthenticated } = useAuth();
  const [verifying, setVerifying] = useState<boolean>(true);
  const [isActiveDbUser, setIsActiveDbUser] = useState<boolean>(false);
  const [isDbAdmin, setIsDbAdmin] = useState<boolean>(false);
  const [mfaVerified, setMfaVerified] = useState<boolean>(false);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);

  const checkAdminAndMfa = useCallback(async () => {
    if (authLoading) return;

    if (!isAuthenticated || !profile || profile.role !== 'admin') {
      setIsActiveDbUser(false);
      setIsDbAdmin(false);
      setMfaVerified(false);
      setMfaFactorId(null);
      setVerifying(false);
      return;
    }

    try {
      await supabase.auth.getSession();
      const [
        { data: activeOk, error: activeErr },
        { data: aalData },
        { data: factorsData },
      ] = await Promise.all([
        supabase.rpc('is_active_user'),
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);

      const isActive = !activeErr && Boolean(activeOk);
      const verifiedTotp = (factorsData?.totp ?? []).find((f) => f.status === 'verified');
      const isAal2 = aalData?.currentLevel === 'aal2' && Boolean(verifiedTotp);

      // Only query `is_admin()` once MFA (aal2) is satisfied; at aal1,
      // `public.is_admin()` intentionally returns false when a verified TOTP
      // factor exists so admins must complete `<AdminMfaGate />` first.
      let dbAdmin = false;
      if (isActive && isAal2) {
        const { data: adminOk, error: adminErr } = await supabase.rpc('is_admin');
        dbAdmin = !adminErr && Boolean(adminOk);
      }

      setIsActiveDbUser(isActive);
      setIsDbAdmin(dbAdmin);
      setMfaFactorId(verifiedTotp?.id ?? null);
      setMfaVerified(isAal2);
    } catch {
      setIsActiveDbUser(false);
      setIsDbAdmin(false);
      setMfaVerified(false);
      setMfaFactorId(null);
    } finally {
      setVerifying(false);
    }
  }, [authLoading, isAuthenticated, profile]);

  useEffect(() => {
    void checkAdminAndMfa();
  }, [checkAdminAndMfa]);

  if (authLoading || verifying) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-soft text-typography-navy font-sans">
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-surface-border bg-surface-white px-8 py-6 shadow-sm">
          <Loader2 className="h-6 w-6 animate-spin text-brand-royal" />
          <p className="text-xs font-medium text-typography-slate">
            Verifying administrator access...
          </p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/auth" state={{ from: '/admin' }} replace />;
  }

  if (profile?.role !== 'admin' || !isActiveDbUser) {
    return <Navigate to="/dashboard" replace />;
  }

  if (!mfaVerified) {
    return (
      <AdminMfaGate
        mode={mfaFactorId ? 'verify' : 'enroll'}
        factorId={mfaFactorId}
        onVerified={() => {
          setVerifying(true);
          void checkAdminAndMfa();
        }}
      />
    );
  }

  if (!isDbAdmin) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Outlet />;
};


import React, { useEffect, useState, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import {
  DEFAULT_PLATFORM_FLAGS,
  fetchPublicPlatformFlags,
  onPlatformFlagsRefresh,
  type PublicPlatformFlags,
} from '@/services/api/platformFlags';

export const MaintenanceBanner: React.FC = () => {
  const { pathname } = useLocation();
  const { profile } = useAuth();
  const [flags, setFlags] = useState<PublicPlatformFlags>(DEFAULT_PLATFORM_FLAGS);

  const loadFlags = useCallback(async (force = false) => {
    const next = await fetchPublicPlatformFlags({ force });
    setFlags(next);
  }, []);

  useEffect(() => {
    void loadFlags(false);
  }, [loadFlags, pathname]);

  useEffect(() => {
    return onPlatformFlagsRefresh(() => {
      void loadFlags(true);
    });
  }, [loadFlags]);

  if (!flags.maintenanceModeEnabled) {
    return null;
  }

  const isAdmin = profile?.role === 'admin';

  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-0 z-[60] w-full border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-950 shadow-xs dark:border-amber-600/60 dark:bg-amber-950/90 dark:text-amber-100"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-xs font-medium">
        <span className="inline-flex items-center gap-1.5 font-bold text-amber-900 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          Maintenance Mode
        </span>
        <span className="leading-snug">{flags.maintenanceMessage}</span>
        {isAdmin && (
          <span className="rounded-full border border-amber-400/70 bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-900/60 dark:text-amber-100">
            Admin view — writes remain enabled
          </span>
        )}
      </div>
    </div>
  );
};

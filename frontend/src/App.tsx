import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { PresenceProvider } from '@/context/PresenceContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { AppRoutes } from '@/routes';
import { FloatingAiLauncher } from '@/components/ai/FloatingAiLauncher';
import { MaintenanceBanner } from '@/components/common/MaintenanceBanner';

const OraOnboardingTour = lazy(() =>
  import('@/components/onboarding/OraOnboardingTour').then((mod) => ({
    default: mod.OraOnboardingTour,
  }))
);

const ContextualFeedbackPrompt = lazy(() =>
  import('@/components/feedback/ContextualFeedbackPrompt').then((mod) => ({
    default: mod.ContextualFeedbackPrompt,
  }))
);

const AuthenticatedOverlays: React.FC = () => {
  const { isAuthenticated, isRestricted } = useAuth();
  if (!isAuthenticated || isRestricted) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <OraOnboardingTour />
      <ContextualFeedbackPrompt />
    </Suspense>
  );
};

const ScrollToTop: React.FC = () => {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname]);

  return null;
};

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <AuthProvider>
        <PresenceProvider>
          <ThemeProvider>
            <MaintenanceBanner />
            <AppRoutes />
            <AuthenticatedOverlays />
            <FloatingAiLauncher />
          </ThemeProvider>
        </PresenceProvider>
      </AuthProvider>
    </BrowserRouter>
  );
};

export default App;

import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { MainLayout } from '@/layouts/MainLayout';
import { HomePage } from '@/pages/HomePage';
import { NotFoundPage } from '@/pages/NotFoundPage';

const DashboardLayout = lazy(() =>
  import('@/layouts/DashboardLayout').then((m) => ({ default: m.DashboardLayout }))
);
const AdminRoute = lazy(() =>
  import('@/components/auth/AdminRoute').then((m) => ({ default: m.AdminRoute }))
);
const AdminLayout = lazy(() =>
  import('@/layouts/AdminLayout').then((m) => ({ default: m.AdminLayout }))
);

const ExplorePage = lazy(() =>
  import('@/pages/ExplorePage').then((m) => ({ default: m.ExplorePage }))
);
const PeoplePage = lazy(() =>
  import('@/pages/PeoplePage').then((m) => ({ default: m.PeoplePage }))
);
const IdeoraMatchPage = lazy(() =>
  import('@/pages/IdeoraMatchPage').then((m) => ({ default: m.IdeoraMatchPage }))
);
const AboutPage = lazy(() =>
  import('@/pages/AboutPage').then((m) => ({ default: m.AboutPage }))
);
const UpdatesPage = lazy(() =>
  import('@/pages/UpdatesPage').then((m) => ({ default: m.UpdatesPage }))
);
const AuthPage = lazy(() =>
  import('@/pages/AuthPage').then((m) => ({ default: m.AuthPage }))
);
const AuthCallbackPage = lazy(() =>
  import('@/pages/AuthCallbackPage').then((m) => ({ default: m.AuthCallbackPage }))
);
const AccountRestrictedPage = lazy(() =>
  import('@/pages/AccountRestrictedPage').then((m) => ({
    default: m.AccountRestrictedPage,
  }))
);
const ForgotPasswordPage = lazy(() =>
  import('@/pages/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazy(() =>
  import('@/pages/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage }))
);
const CreateIdeaPage = lazy(() =>
  import('@/pages/CreateIdeaPage').then((m) => ({ default: m.CreateIdeaPage }))
);
const IdeaDetailPage = lazy(() =>
  import('@/pages/IdeaDetailPage').then((m) => ({ default: m.IdeaDetailPage }))
);
const DashboardPage = lazy(() =>
  import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const ProfilePage = lazy(() =>
  import('@/pages/ProfilePage').then((m) => ({ default: m.ProfilePage }))
);
const NotificationsPage = lazy(() =>
  import('@/pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage }))
);
const MessagesPage = lazy(() =>
  import('@/pages/MessagesPage').then((m) => ({ default: m.MessagesPage }))
);
const ProjectsPage = lazy(() =>
  import('@/pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage }))
);
const ProjectDetailPage = lazy(() =>
  import('@/pages/ProjectDetailPage').then((m) => ({ default: m.ProjectDetailPage }))
);
const AdminOverviewPage = lazy(() =>
  import('@/pages/admin/AdminOverviewPage').then((m) => ({
    default: m.AdminOverviewPage,
  }))
);
const AdminFeedbackPage = lazy(() =>
  import('@/pages/admin/AdminFeedbackPage').then((m) => ({
    default: m.AdminFeedbackPage,
  }))
);
const AdminUsersPage = lazy(() =>
  import('@/pages/admin/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage }))
);
const AdminIdeasPage = lazy(() =>
  import('@/pages/admin/AdminIdeasPage').then((m) => ({ default: m.AdminIdeasPage }))
);
const AdminReportsPage = lazy(() =>
  import('@/pages/admin/AdminReportsPage').then((m) => ({
    default: m.AdminReportsPage,
  }))
);
const AdminProjectsPage = lazy(() =>
  import('@/pages/admin/AdminProjectsPage').then((m) => ({
    default: m.AdminProjectsPage,
  }))
);
const AdminAuditLogsPage = lazy(() =>
  import('@/pages/admin/AdminAuditLogsPage').then((m) => ({
    default: m.AdminAuditLogsPage,
  }))
);
const AdminSettingsPage = lazy(() =>
  import('@/pages/admin/AdminSettingsPage').then((m) => ({
    default: m.AdminSettingsPage,
  }))
);
const AdminAiConsolePage = lazy(() =>
  import('@/pages/admin/AdminAiConsolePage').then((m) => ({
    default: m.AdminAiConsolePage,
  }))
);
const AdminCommunicationsPage = lazy(() =>
  import('@/pages/admin/AdminCommunicationsPage').then((m) => ({
    default: m.AdminCommunicationsPage,
  }))
);
const AiWorkspacePage = lazy(() =>
  import('@/pages/AiWorkspacePage').then((m) => ({ default: m.AiWorkspacePage }))
);
const FeedbackPage = lazy(() =>
  import('@/pages/FeedbackPage').then((m) => ({ default: m.FeedbackPage }))
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const PrivacyPolicyPage = lazy(() =>
  import('@/pages/PrivacyPolicyPage').then((m) => ({ default: m.PrivacyPolicyPage }))
);
const TermsOfServicePage = lazy(() =>
  import('@/pages/TermsOfServicePage').then((m) => ({ default: m.TermsOfServicePage }))
);

const RouteLoadingFallback: React.FC = () => (
  <div className="min-h-[60vh] bg-surface-soft flex items-center justify-center p-4">
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-surface-border bg-surface-white px-7 py-6 shadow-sm">
      <Loader2 className="h-6 w-6 animate-spin text-brand-royal" />
      <p className="text-xs font-medium text-typography-slate">Loading page...</p>
    </div>
  </div>
);

const PROTECTED_LOADING_GUARD_PREFIXES = [
  '/dashboard',
  '/notifications',
  '/messages',
  '/ai',
  '/projects',
  '/feedback',
  '/settings',
  '/admin',
  '/ideas/new',
];

const RestrictionGuard: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { loading, isRestricted } = useAuth();
  const location = useLocation();

  if (isRestricted && location.pathname !== '/account-restricted') {
    return <Navigate to="/account-restricted" replace />;
  }

  const shouldWaitForAuthCheck =
    loading &&
    PROTECTED_LOADING_GUARD_PREFIXES.some(
      (prefix) =>
        location.pathname === prefix ||
        location.pathname.startsWith(`${prefix}/`)
    );

  if (shouldWaitForAuthCheck) {
    return (
      <div className="min-h-screen bg-surface-soft flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-surface-border bg-surface-white px-7 py-6 shadow-sm">
          <Loader2 className="h-6 w-6 animate-spin text-brand-royal" />
          <p className="text-xs font-medium text-typography-slate">
            Verifying account status...
          </p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

export const AppRoutes: React.FC = () => {
  return (
    <RestrictionGuard>
      <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
        {/* 1. Dedicated Standalone Authentication & Account Security Pages */}
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/account-restricted" element={<AccountRestrictedPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

      {/* 2. Public Marketing and Discovery Routes wrapped in MainLayout (Navbar + Footer) */}
      <Route path="/" element={<MainLayout />}>
        <Route index element={<HomePage />} />
        <Route path="explore" element={<ExplorePage />} />
        <Route path="match" element={<IdeoraMatchPage />} />
        <Route path="people" element={<PeoplePage />} />
        <Route path="about" element={<AboutPage />} />
        <Route path="updates" element={<UpdatesPage />} />
        <Route path="ideas/new" element={<CreateIdeaPage />} />
        <Route path="ideas/:slug" element={<IdeaDetailPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="profile/:username" element={<ProfilePage />} />
        <Route path="privacy" element={<PrivacyPolicyPage />} />
        <Route path="terms" element={<TermsOfServicePage />} />
      </Route>

      {/* 3. Authenticated App Workspace wrapped in DashboardLayout (Desktop Left Sidebar + Mobile Fixed Bottom Nav) */}
      <Route path="/dashboard" element={<DashboardLayout title="Workspace Overview" breadcrumb="Overview" />}>
        <Route index element={<DashboardPage />} />
      </Route>

      {/* 4. Notifications Center */}
      <Route path="/notifications" element={<DashboardLayout title="Notifications Center" breadcrumb="Notifications" />}>
        <Route index element={<NotificationsPage />} />
      </Route>

      {/* 5. Direct Messaging Workspace */}
      <Route path="/messages" element={<DashboardLayout title="Direct Messages" breadcrumb="Messages" />}>
        <Route index element={<MessagesPage />} />
      </Route>

      {/* 5B. Ask ORA Workspace */}
      <Route path="/ai" element={<DashboardLayout title="Ask ORA" breadcrumb="ORA" />}>
        <Route index element={<AiWorkspacePage />} />
      </Route>

      {/* 6. Projects Hub & Individual Project Workspaces */}
      <Route path="/projects" element={<DashboardLayout title="Projects Hub" breadcrumb="Projects" />}>
        <Route index element={<ProjectsPage />} />
      </Route>
      <Route path="/projects/:id" element={<DashboardLayout title="Project Workspace" breadcrumb="Projects" />}>
        <Route index element={<ProjectDetailPage />} />
      </Route>

      {/* 7. Feedback Center */}
      <Route path="/feedback" element={<DashboardLayout title="Feedback Center" breadcrumb="Feedback" />}>
        <Route index element={<FeedbackPage />} />
      </Route>

      {/* 8. User Settings */}
      <Route path="/settings" element={<DashboardLayout title="Account Settings" breadcrumb="Settings" />}>
        <Route index element={<SettingsPage />} />
      </Route>

      {/* Protected Admin Control Center */}
      <Route path="/admin" element={<AdminRoute />}>
        <Route element={<AdminLayout />}>
          <Route index element={<AdminOverviewPage />} />
          <Route path="feedback" element={<AdminFeedbackPage />} />
          <Route path="users" element={<AdminUsersPage />} />
          <Route path="communications" element={<AdminCommunicationsPage />} />
          <Route path="ideas" element={<AdminIdeasPage />} />
          <Route path="reports" element={<AdminReportsPage />} />
          <Route path="projects" element={<AdminProjectsPage />} />
          <Route path="audit-logs" element={<AdminAuditLogsPage />} />
          <Route path="settings" element={<AdminSettingsPage />} />
          <Route path="ai" element={<AdminAiConsolePage />} />
        </Route>
      </Route>

        {/* 404 Fallback */}
        <Route element={<MainLayout />}>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        </Routes>
      </Suspense>
    </RestrictionGuard>
  );
};

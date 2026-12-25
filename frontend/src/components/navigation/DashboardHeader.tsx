import React, { useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import {
  Search,
  Bell,
  MessageSquare,
  CheckCheck,
  User as UserIcon,
  LogOut,
  Sparkles,
  ExternalLink,
  PlusCircle,
  X,
  ArrowRight,
  FolderGit2,
  ShieldCheck,
  MessageSquarePlus,
  Settings,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ThemeToggle } from '@/components/common';
import {
  fetchUserNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
} from '@/services/api';
import type { NotificationItem } from '@/types';
import { cn } from '@/utils/cn';

interface DashboardHeaderProps {
  title?: string;
  breadcrumb?: string;
  unreadMessagesCount?: number;
}

export const DashboardHeader: React.FC<DashboardHeaderProps> = ({
  title,
  breadcrumb = 'Workspace',
  unreadMessagesCount = 0,
}) => {
  const { profile, isAuthenticated, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  // Load user notifications if authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    const loadNotifs = async () => {
      const { data } = await fetchUserNotifications();
      if (data) setNotifications(data);
    };
    void loadNotifs();
  }, [isAuthenticated, location.pathname]);

  // Click outside listener for dropdowns
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setIsNotifOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const handleMarkRead = async (notif: NotificationItem) => {
    if (!notif.is_read) {
      await markNotificationAsRead(notif.id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, is_read: true } : n))
      );
    }
    setIsNotifOpen(false);
    if (notif.type === 'platform_announcement') {
      navigate('/updates');
    } else if (notif.type === 'new_message') {
      navigate('/messages');
    } else if (notif.type === 'collaboration_request') {
      navigate('/dashboard?tab=incoming');
    } else if (notif.idea?.slug) {
      navigate(`/ideas/${notif.idea.slug}`);
    } else if (notif.type === 'admin_message') {
      navigate('/updates');
    } else {
      navigate('/dashboard');
    }
  };

  const handleMarkAllRead = async () => {
    await markAllNotificationsAsRead();
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const handleSignOut = async () => {
    setIsUserMenuOpen(false);
    await signOut();
    navigate('/');
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      navigate(`/explore?q=${encodeURIComponent(searchQuery.trim())}`);
    }
  };

  return (
    <header className="sticky top-0 z-30 shrink-0 flex h-16 w-full items-center justify-between border-b border-surface-border bg-surface-white/95 px-4 sm:px-6 backdrop-blur-md">
      {/* Left: Breadcrumbs / Title */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex flex-col">
          <div className="flex items-center gap-1.5 text-xs text-typography-muted">
            <Link
              to="/dashboard"
              className="inline-flex items-center gap-1.5 hover:text-brand-royal transition-colors"
            >
              <span>IDEORA</span>
              <span className="rounded-full border border-brand-royal/25 bg-brand-ice/80 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-widest text-brand-royal leading-none">
                Beta
              </span>
            </Link>
            <span>/</span>
            <span className="text-typography-slate font-medium truncate max-w-[140px] sm:max-w-xs">
              {breadcrumb}
            </span>
          </div>
          {title && (
            <h1 className="text-sm sm:text-base font-medium text-typography-navy truncate -mt-0.5">
              {title}
            </h1>
          )}
        </div>
      </div>

      {/* Center: Search Interface (Desktop & Tablet) */}
      <div className="hidden sm:flex flex-1 max-w-[230px] md:max-w-xs lg:max-w-md mx-3 lg:mx-6">
        <form onSubmit={handleSearchSubmit} className="relative w-full">
          <Search
            className={cn(
              'absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 transition-colors',
              isSearchFocused ? 'text-brand-royal' : 'text-typography-muted'
            )}
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onFocus={() => setIsSearchFocused(true)}
            onBlur={() => setIsSearchFocused(false)}
            placeholder="Search ideas, skills, collaborators..."
            className={cn(
              'w-full rounded-xl border border-surface-border bg-surface-soft py-2 pl-10 pr-4 text-xs font-normal text-typography-navy placeholder-typography-muted transition-all focus:bg-surface-white focus:outline-none',
              isSearchFocused && 'border-brand-royal ring-2 ring-brand-pale/60 shadow-sm'
            )}
          />
        </form>
      </div>

      {/* Right: Actions, Notifications & Profile */}
      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        <div className="hidden md:inline-flex xl:hidden">
          <ThemeToggle variant="icon" />
        </div>
        <div className="hidden xl:inline-flex">
          <ThemeToggle variant="compact" />
        </div>
        {/* Quick Publish for tablets/mobile header */}
        <Link
          to="/ideas/new"
          className="hidden sm:inline-flex md:hidden items-center gap-1.5 rounded-xl bg-brand-royal px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep transition-all"
        >
          <PlusCircle className="h-3.5 w-3.5" />
          <span>New Idea</span>
        </Link>

        {/* Direct Messages Link (desktop; mobile uses More drawer in bottom nav) */}
        <Link
          to="/messages"
          className="hidden md:inline-flex relative rounded-xl p-2 text-typography-slate hover:bg-surface-light hover:text-typography-navy transition-colors"
          aria-label="Direct Messages"
          title="Direct Messages"
        >
          <MessageSquare className="h-5 w-5" />
          {unreadMessagesCount > 0 && (
            <span className="absolute top-1 right-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-brand-royal px-1 text-[9px] font-bold text-white shadow-sm">
              {unreadMessagesCount > 9 ? '9+' : unreadMessagesCount}
            </span>
          )}
        </Link>

        {/* Notifications Dropdown */}
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            onClick={() => setIsNotifOpen((prev) => !prev)}
            className="relative rounded-xl p-2 text-typography-slate hover:bg-surface-light hover:text-typography-navy transition-colors"
            aria-label="Notifications"
          >
            <Bell className="h-5 w-5" />
            {unreadCount > 0 && (
              <span className="absolute top-1 right-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-functional-error px-1 text-[9px] font-bold text-white shadow-sm">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {isNotifOpen && (
            <div className="fixed inset-x-3 top-16 sm:absolute sm:inset-auto sm:right-0 sm:top-full sm:mt-2 w-auto sm:w-96 rounded-2xl border border-surface-border bg-surface-white shadow-2xl z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-surface-border px-4 py-3 bg-surface-soft/90 backdrop-blur-sm">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-bold text-typography-navy tracking-wide uppercase">
                    Notifications
                  </span>
                  {unreadCount > 0 ? (
                    <span className="rounded-full bg-brand-royal/10 text-brand-royal px-2 py-0.5 text-[10px] font-bold">
                      {unreadCount} unread
                    </span>
                  ) : (
                    <span className="text-[10px] text-typography-muted font-medium">
                      All caught up
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-royal hover:text-brand-deep transition-colors"
                    >
                      <CheckCheck className="h-3 w-3" />
                      Mark all read
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsNotifOpen(false)}
                    className="rounded-lg p-1 text-typography-muted hover:text-typography-navy hover:bg-surface-light transition-colors"
                    aria-label="Close notifications"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Body */}
              <div className="max-h-80 overflow-y-auto divide-y divide-surface-border">
                {notifications.length === 0 ? (
                  <div className="p-8 text-center text-xs text-typography-muted">
                    <Sparkles className="mx-auto h-6 w-6 text-typography-muted mb-2 opacity-60" />
                    <p className="font-medium text-typography-slate">No notifications yet</p>
                    <p className="text-[11px] text-typography-muted mt-0.5">
                      Updates regarding collaboration and ideas will appear here.
                    </p>
                  </div>
                ) : (
                  notifications.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => handleMarkRead(n)}
                      className={cn(
                        'w-full text-left px-4 py-3.5 transition-colors hover:bg-surface-light',
                        !n.is_read ? 'bg-brand-ice/40' : 'bg-surface-white'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-bold text-typography-navy truncate">
                          {n.title}
                        </span>
                        {!n.is_read && (
                          <span className="h-2 w-2 rounded-full bg-brand-royal shrink-0 mt-1" />
                        )}
                      </div>
                      <p className="mt-1 text-xs text-typography-slate line-clamp-2 leading-relaxed">
                        {n.content}
                      </p>
                      <span className="mt-1.5 block text-[10px] text-typography-muted">
                        {new Date(n.created_at).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </span>
                    </button>
                  ))
                )}
              </div>

              {/* Prominent Footer Button to Notifications Page */}
              <div className="border-t border-surface-border p-3 bg-surface-soft/80">
                <Link
                  to="/notifications"
                  onClick={() => setIsNotifOpen(false)}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-brand-royal py-2.5 px-4 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep active:scale-[0.98] transition-all"
                >
                  <Bell className="h-3.5 w-3.5" />
                  <span>Go to Notifications Page</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          )}
        </div>

        {/* User Profile: direct link on small screens, dropdown on md+ */}
        {profile ? (
          <div className="relative" ref={userMenuRef}>
            <Link
              to={profile.username ? `/profile/${profile.username}` : '/profile'}
              className="md:hidden flex items-center gap-2 rounded-xl border border-surface-border bg-surface-soft p-1 text-xs font-bold text-typography-navy hover:border-brand-light transition-colors"
              aria-label="My Profile"
            >
              {profile.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={profile.full_name}
                  className="h-7 w-7 rounded-lg object-cover border border-surface-border shadow-sm shrink-0"
                />
              ) : (
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-royal text-white text-xs font-bold shadow-sm shrink-0">
                  {profile.full_name?.charAt(0).toUpperCase() || 'U'}
                </div>
              )}
            </Link>

            <button
              type="button"
              onClick={() => setIsUserMenuOpen((prev) => !prev)}
              className="hidden md:flex items-center gap-2 rounded-xl border border-surface-border bg-surface-soft p-1 sm:px-2.5 sm:py-1.5 text-xs font-bold text-typography-navy hover:border-brand-light transition-colors"
            >
              {profile.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={profile.full_name}
                  className="h-7 w-7 rounded-lg object-cover border border-surface-border shadow-sm shrink-0"
                />
              ) : (
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-royal text-white text-xs font-bold shadow-sm shrink-0">
                  {profile.full_name?.charAt(0).toUpperCase() || 'U'}
                </div>
              )}
              <span className="hidden lg:inline max-w-[110px] truncate text-left">
                {profile.full_name}
              </span>
            </button>

            {isUserMenuOpen && (
              <div className="hidden md:block absolute right-0 mt-2 w-56 rounded-2xl border border-surface-border bg-surface-white py-2 shadow-xl z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                <div className="border-b border-surface-border px-4 py-2.5">
                  <p className="text-xs font-medium text-typography-navy truncate">
                    {profile.full_name}
                  </p>
                  <p className="text-[11px] text-typography-muted truncate">
                    @{profile.username} &bull;{' '}
                    <span className="capitalize text-brand-royal font-medium">
                      {profile.role || 'Collaborator'}
                    </span>
                  </p>
                </div>

                <div className="py-1">
                  {profile.role === 'admin' && (
                    <Link
                      to="/admin"
                      onClick={() => setIsUserMenuOpen(false)}
                      className="flex items-center gap-2.5 px-4 py-2 text-xs font-semibold text-brand-royal hover:bg-brand-royal/5"
                    >
                      <ShieldCheck className="h-4 w-4 text-brand-royal" />
                      Admin Center
                    </Link>
                  )}
                  <Link
                    to={`/profile/${profile.username}`}
                    onClick={() => setIsUserMenuOpen(false)}
                    className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-typography-charcoal hover:bg-surface-light"
                  >
                    <UserIcon className="h-4 w-4 text-brand-royal" />
                    View Profile
                  </Link>
                  <Link
                    to="/feedback"
                    onClick={() => setIsUserMenuOpen(false)}
                    className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-typography-charcoal hover:bg-surface-light"
                  >
                    <MessageSquarePlus className="h-4 w-4 text-brand-royal" />
                    Feedback Center
                  </Link>
                  <Link
                    to="/settings"
                    onClick={() => setIsUserMenuOpen(false)}
                    className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-typography-charcoal hover:bg-surface-light"
                  >
                    <Settings className="h-4 w-4 text-brand-royal" />
                    Settings
                  </Link>
                  <Link
                    to="/projects"
                    onClick={() => setIsUserMenuOpen(false)}
                    className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-typography-charcoal hover:bg-surface-light"
                  >
                    <FolderGit2 className="h-4 w-4 text-brand-royal" />
                    Projects Hub
                  </Link>
                  <Link
                    to="/dashboard?tab=ideas"
                    onClick={() => setIsUserMenuOpen(false)}
                    className="flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-typography-charcoal hover:bg-surface-light"
                  >
                    <ExternalLink className="h-4 w-4 text-brand-royal" />
                    My Submitted Ideas
                  </Link>
                </div>

                <div className="border-t border-surface-border pt-1">
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="w-full flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-functional-error hover:bg-functional-error-light text-left transition-colors"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <Link
            to="/auth"
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-royal px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep transition-all"
          >
            Sign In
          </Link>
        )}
      </div>
    </header>
  );
};


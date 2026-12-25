import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Rocket,
  ShieldCheck,
  ArrowRight,
  PlusCircle,
  TrendingUp,
  Zap,
  Globe,
  Users,
  Play,
  Edit3,
  Lightbulb,
  Mail,
  Lock,
  Award,
  CheckCircle2,
} from 'lucide-react';
import { IdeaCard } from '@/features/ideas/components/IdeaCard';
import { SeoHead } from '@/components/seo/SeoHead';
import { sanitizeExternalUrl } from '@/utils/url';
import type { FeaturedCaseStudy, Idea } from '@/types';
import { useAuth } from '@/context/AuthContext';
import {
  fetchPublishedIdeas,
  fetchPublicIdeaTeasers,
  toggleIdeaUpvote,
  fetchUserUpvotedIdeaIds,
  fetchPlatformStats,
  fetchFeaturedCaseStudy,
  type PlatformStats,
} from '@/services/api/ideas';

function resolveSafeSpotlightHref(rawUrl: string): {
  type: 'internal' | 'external';
  href: string;
} | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return { type: 'internal', href: trimmed };
  }
  const external = sanitizeExternalUrl(trimmed);
  if (external) {
    return { type: 'external', href: external };
  }
  return null;
}

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const { isAuthenticated, loading: authLoading } = useAuth();

  const [featuredIdeas, setFeaturedIdeas] = useState<Idea[]>([]);
  const [featuredCaseStudy, setFeaturedCaseStudy] = useState<FeaturedCaseStudy | null>(null);
  const [platformStats, setPlatformStats] = useState<PlatformStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [upvotedIds, setUpvotedIds] = useState<string[]>([]);
  const [upvotingIds, setUpvotingIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    const loadStats = async () => {
      setStatsLoading(true);
      try {
        const [stats, spotlight] = await Promise.all([
          fetchPlatformStats(),
          fetchFeaturedCaseStudy(),
        ]);
        if (isMounted) {
          setPlatformStats(stats);
          setFeaturedCaseStudy(spotlight);
        }
      } finally {
        if (isMounted) setStatsLoading(false);
      }
    };
    void loadStats();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    const loadIdeas = async () => {
      if (authLoading) return;

      if (!isAuthenticated) {
        setLoading(true);
        try {
          const { data } = await fetchPublicIdeaTeasers({
            limit: 6,
            sortBy: 'trending',
          });
          if (isMounted) {
            setFeaturedIdeas(data || []);
            setUpvotedIds([]);
          }
        } catch (err) {
          console.error('Failed to load public idea teasers:', err);
          if (isMounted) {
            setFeaturedIdeas([]);
            setUpvotedIds([]);
          }
        } finally {
          if (isMounted) setLoading(false);
        }
        return;
      }

      setLoading(true);
      try {
        const [{ data }, upvoted] = await Promise.all([
          fetchPublishedIdeas({ sortBy: 'trending' }),
          fetchUserUpvotedIdeaIds(),
        ]);
        if (isMounted) {
          if (data) {
            setFeaturedIdeas(data);
          }
          setUpvotedIds(upvoted);
        }
      } catch (err) {
        console.error('Failed to load homepage data:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    void loadIdeas();
    return () => {
      isMounted = false;
    };
  }, [isAuthenticated, authLoading]);

  const handleToggleUpvote = async (ideaId: string, e: React.MouseEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      navigate('/auth', { state: { from: '/' } });
      return;
    }
    if (upvotingIds.has(ideaId)) return;

    setUpvotingIds((prev) => new Set(prev).add(ideaId));
    try {
      const { upvoted, upvotesCount, error } = await toggleIdeaUpvote(ideaId);
      if (!error) {
        setUpvotedIds((prev) =>
          upvoted ? [...prev, ideaId] : prev.filter((id) => id !== ideaId)
        );
        setFeaturedIdeas((prev) =>
          prev.map((item) =>
            item.id === ideaId
              ? {
                  ...item,
                  upvotes_count:
                    upvotesCount !== undefined
                      ? upvotesCount
                      : Math.max(0, item.upvotes_count + (upvoted ? 1 : -1)),
                }
              : item
          )
        );
      }
    } finally {
      setUpvotingIds((prev) => {
        const next = new Set(prev);
        next.delete(ideaId);
        return next;
      });
    }
  };

  const topIdea = featuredIdeas[0] || null;

  return (
    <div className="relative isolate overflow-hidden bg-surface-soft font-sans">
      <SeoHead
        title="Ideora — Where Unfinished Ideas Find Their Builders"
        description="Discover unfinished ideas, connect with people who share your interests, and collaborate to bring promising projects to life on Ideora."
        canonicalPath="/"
      />
      {/* ========================================================================= */}
      {/* 1. HERO SECTION (Reference: Give Your Ideas A Second Life + Floating Preview) */}
      {/* ========================================================================= */}
      <section className="relative px-4 pt-12 pb-16 sm:px-6 lg:px-8 max-w-7xl mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left Column: Headline, Subtitle, CTAs & Trust Badges */}
          <div className="md:col-span-6 lg:col-span-7 space-y-6 text-left">
            {/* Pill: Turn Ideas into Impact */}
            <div className="inline-flex items-center gap-2 rounded-full border border-brand-pale bg-brand-ice px-4 py-1.5 text-xs font-semibold text-brand-royal shadow-2xs">
              <span className="h-2 w-2 rounded-full bg-brand-royal animate-pulse" />
              <span>Turn Ideas into Impact</span>
            </div>

            {/* Main Headline */}
            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-light tracking-tight text-typography-navy font-heading leading-[1.12]">
              Give Your Ideas <br />
              <span className="text-brand-royal font-normal relative inline-block">
                A Second Life
                <svg
                  className="absolute -bottom-2 left-0 w-full"
                  viewBox="0 0 250 12"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M3 9C60 2.5 190 2.5 247 9"
                    stroke="#2563EB"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            </h1>

            {/* Subheading */}
            <p className="text-base sm:text-lg text-typography-slate font-normal leading-relaxed max-w-xl">
              Too many promising concepts stall before they are built. Ideora is a collaborative platform where idea owners publish unfinished projects and builders discover initiatives to co-create together.
            </p>

            {/* Action Buttons */}
            <div className="pt-2 flex flex-wrap items-center gap-3.5">
              <Link
                to="/explore"
                className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-6 py-3.5 text-sm font-semibold text-white shadow-md shadow-brand-royal/25 hover:bg-brand-deep active:scale-98 transition-all"
              >
                <span>Explore Ideas</span>
                <ArrowRight className="h-4 w-4" />
              </Link>

              <Link
                to="/ideas/new"
                className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-white px-5 py-3.5 text-sm font-semibold text-typography-navy shadow-2xs hover:bg-surface-light hover:border-brand-pale active:scale-98 transition-all"
              >
                <Play className="h-4 w-4 fill-brand-royal text-brand-royal" />
                <span>Publish an Idea</span>
              </Link>
            </div>

            {/* Trust Badges */}
            <div className="pt-4 flex flex-wrap items-center gap-6 text-xs text-typography-slate font-medium">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-brand-royal" />
                <span>Secure & Trusted</span>
              </div>
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-brand-royal" />
                <span>Built for Innovators</span>
              </div>
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-brand-royal" />
                <span>A Growing Community</span>
              </div>
            </div>
          </div>

          {/* Right Column: Hero Live Mockup Card */}
          <div className="md:col-span-6 lg:col-span-5 relative">
            <div className="relative mx-auto md:mx-0 md:ml-auto w-full max-w-md rounded-3xl border border-surface-border/80 bg-surface-white p-5 sm:p-6 lg:p-7 shadow-2xl shadow-brand-royal/10 transition-transform duration-300 hover:-translate-y-1">
              {/* Fake search header */}
              <div className="flex items-center justify-between pb-4 border-b border-surface-border">
                <div className="flex items-center gap-2">
                  <div className="h-2.5 w-2.5 rounded-full bg-functional-error/80" />
                  <div className="h-2.5 w-2.5 rounded-full bg-functional-warning/80" />
                  <div className="h-2.5 w-2.5 rounded-full bg-functional-success/80" />
                </div>
                <span className="text-[11px] font-medium text-typography-slate bg-surface-soft px-3 py-1 rounded-full border border-surface-border">
                  ideorahq.top / workspace
                </span>
              </div>

              {/* Welcome text */}
              <div className="mt-4">
                <p className="text-base font-semibold text-typography-navy font-heading">
                  Welcome back, Builder! 👋
                </p>
                <p className="text-xs text-typography-slate">Great ideas are better together.</p>
              </div>

              {/* 3 Live Metric Mini-Cards */}
              <div className="mt-4 grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-surface-border bg-surface-soft p-2.5 text-center">
                  <span className="block text-lg font-bold text-brand-royal font-heading">
                    {statsLoading ? '-' : platformStats?.totalIdeas ?? 0}
                  </span>
                  <span className="block text-[10px] font-medium text-typography-slate">
                    Total Ideas
                  </span>
                </div>
                <div className="rounded-xl border border-surface-border bg-surface-soft p-2.5 text-center">
                  <span className="block text-lg font-bold text-typography-navy font-heading">
                    {statsLoading ? '-' : platformStats?.totalBuilders ?? 0}
                  </span>
                  <span className="block text-[10px] font-medium text-typography-slate">
                    Collaborators
                  </span>
                </div>
                <div className="rounded-xl border border-surface-border bg-surface-soft p-2.5 text-center">
                  <span className="block text-lg font-bold text-functional-success font-heading">
                    {statsLoading ? '-' : platformStats?.openRoles ?? 0}
                  </span>
                  <span className="block text-[10px] font-medium text-typography-slate">
                    Active Roles
                  </span>
                </div>
              </div>

              {/* Trending / Admin-Pinned Spotlight preview */}
              <div className="mt-5 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-typography-navy">
                  <span className="flex items-center gap-1.5">
                    {featuredCaseStudy ? (
                      <>
                        <Award className="h-3.5 w-3.5 text-brand-royal" />
                        <span className="truncate max-w-[200px]">{featuredCaseStudy.badge}</span>
                      </>
                    ) : (
                      <>
                        <TrendingUp className="h-3.5 w-3.5 text-brand-royal" />
                        <span>Trending Initiative</span>
                      </>
                    )}
                  </span>
                  <Link to="/explore" className="text-[11px] text-brand-royal hover:underline flex items-center shrink-0">
                    See all &rarr;
                  </Link>
                </div>

                {featuredCaseStudy ? (() => {
                  const safeHeroSpotlight = resolveSafeSpotlightHref(featuredCaseStudy.cta_url);
                  const heroTarget =
                    safeHeroSpotlight?.type === 'internal'
                      ? isAuthenticated
                        ? safeHeroSpotlight.href
                        : '/auth'
                      : '/explore';
                  const heroState =
                    safeHeroSpotlight?.type === 'internal' && !isAuthenticated
                      ? { from: safeHeroSpotlight.href }
                      : undefined;

                  return (
                    <Link
                      to={heroTarget}
                      state={heroState}
                      className="block rounded-2xl border border-brand-pale bg-brand-ice/35 p-3.5 hover:border-brand-royal/50 transition-all group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="rounded-md bg-brand-royal/15 px-2 py-0.5 text-[10px] font-semibold text-brand-royal shrink-0">
                          Top Spotlight
                        </span>
                        {(featuredCaseStudy.founder_username || featuredCaseStudy.founder_name) && (
                          <span className="text-[11px] text-typography-muted truncate">
                            by{' '}
                            {featuredCaseStudy.founder_username
                              ? `@${featuredCaseStudy.founder_username}`
                              : featuredCaseStudy.founder_name}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm font-semibold text-typography-navy group-hover:text-brand-royal transition-colors truncate">
                        {featuredCaseStudy.title}
                      </p>
                      <p className="mt-0.5 text-xs text-typography-slate line-clamp-2">
                        {featuredCaseStudy.subtitle || featuredCaseStudy.outcome}
                      </p>

                      <div className="mt-2.5 flex items-center justify-between pt-2 border-t border-brand-pale/70 text-[11px] text-typography-muted">
                        <span className="font-semibold text-brand-royal">
                          Featured by Admin
                        </span>
                        <span className="text-brand-royal font-medium group-hover:translate-x-0.5 transition-transform">
                          {featuredCaseStudy.cta_label} &rarr;
                        </span>
                      </div>
                    </Link>
                  );
                })() : topIdea ? (
                  <Link
                    to={isAuthenticated ? `/ideas/${topIdea.slug}` : '/auth'}
                    state={isAuthenticated ? undefined : { from: `/ideas/${topIdea.slug}` }}
                    className="block rounded-2xl border border-surface-border bg-surface-soft p-3.5 hover:border-brand-pale transition-all group"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="rounded-md bg-brand-ice px-2 py-0.5 text-[10px] font-semibold text-brand-royal shrink-0">
                          {topIdea.category}
                        </span>
                        <span className="text-[11px] text-typography-muted truncate">
                          by @{topIdea.author?.username || 'founder'}
                        </span>
                      </div>
                      {!isAuthenticated && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[9px] font-semibold text-amber-800 shrink-0">
                          <Lock className="h-2.5 w-2.5" />
                          <span>Teaser</span>
                        </span>
                      )}
                    </div>
                    <p className="mt-1.5 text-sm font-semibold text-typography-navy group-hover:text-brand-royal transition-colors truncate">
                      {topIdea.title}
                    </p>
                    <p className="mt-0.5 text-xs text-typography-slate line-clamp-2">
                      {topIdea.summary}
                    </p>

                    <div className="mt-2.5 flex items-center justify-between pt-2 border-t border-surface-border/60 text-[11px] text-typography-muted">
                      <span className="flex items-center gap-1 font-semibold text-brand-royal">
                        {topIdea.upvotes_count} interested
                      </span>
                      <span className="text-brand-royal font-medium group-hover:translate-x-0.5 transition-transform">
                        {isAuthenticated ? 'View Initiative →' : 'Request Full Idea →'}
                      </span>
                    </div>
                  </Link>
                ) : (
                  <Link
                    to="/auth"
                    className="block rounded-2xl border border-brand-pale bg-brand-ice/45 p-4 hover:border-brand-royal/40 transition-all group space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-white border border-brand-pale px-2.5 py-0.5 text-[10px] font-semibold text-brand-royal">
                        <Lock className="h-3 w-3" />
                        <span>Teaser Mode Active</span>
                      </span>
                      <span className="text-[11px] font-semibold text-brand-royal">
                        {statsLoading ? '-' : `${platformStats?.totalIdeas ?? 0} Ideas`}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-typography-navy group-hover:text-brand-royal transition-colors">
                      Protected ideas, open roles
                    </p>
                    <p className="text-xs text-typography-slate leading-relaxed">
                      Create a free account or sign in to request access to full ideas and collaboration roles.
                    </p>
                    <div className="pt-1 flex items-center justify-between text-xs font-semibold text-brand-royal">
                      <span>Join or Sign In</span>
                      <span className="group-hover:translate-x-0.5 transition-transform">&rarr;</span>
                    </div>
                  </Link>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 2. PLATFORM VALUE METRICS BAR (Published Ideas, Builders, Open Roles, Global) */}
        {/* ========================================================================= */}
        <div className="mt-16 grid grid-cols-2 md:grid-cols-4 gap-4 max-w-5xl mx-auto">
          {/* Card 1: Live Published Ideas */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 text-center shadow-2xs flex flex-col items-center justify-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal mb-2">
              <Lightbulb className="h-5 w-5" />
            </div>
            <span className="block text-2xl sm:text-3xl font-bold text-typography-navy font-heading">
              {statsLoading ? '-' : platformStats?.totalIdeas ?? 0}
            </span>
            <span className="mt-1 block text-xs font-medium text-typography-slate">
              Published Ideas
            </span>
          </div>

          {/* Card 2: Creators & Builders */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 text-center shadow-2xs flex flex-col items-center justify-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal mb-2">
              <Users className="h-5 w-5" />
            </div>
            <span className="block text-2xl sm:text-3xl font-bold text-brand-royal font-heading">
              {statsLoading ? '-' : `${platformStats?.totalBuilders ?? 0}+`}
            </span>
            <span className="mt-1 block text-xs font-medium text-typography-slate">
              Creators & Builders
            </span>
          </div>

          {/* Card 3: Open Team Roles */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 text-center shadow-2xs flex flex-col items-center justify-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal mb-2">
              <Rocket className="h-5 w-5" />
            </div>
            <span className="block text-2xl sm:text-3xl font-bold text-typography-navy font-heading">
              {statsLoading ? '-' : `${platformStats?.openRoles ?? 0}+`}
            </span>
            <span className="mt-1 block text-xs font-medium text-typography-slate">
              Open Team Roles
            </span>
          </div>

          {/* Card 4: Global Community */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 text-center shadow-2xs flex flex-col items-center justify-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal mb-2">
              <Globe className="h-5 w-5" />
            </div>
            <span className="block text-2xl sm:text-3xl font-bold text-functional-success font-heading">
              Global
            </span>
            <span className="mt-1 block text-xs font-medium text-typography-slate">
              A Worldwide Community
            </span>
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 3. FEATURED IDEAS SECTION */}
      {/* ========================================================================= */}
      <section className="py-16 bg-surface-white border-t border-surface-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between mb-10 gap-4">
            <div>
              <span className="text-xs font-semibold uppercase tracking-wider text-brand-royal block mb-1">
                FEATURED IDEAS
              </span>
              <h2 className="text-2xl sm:text-3xl font-light text-typography-navy font-heading">
                Amazing ideas, waiting for the right builders
              </h2>
              <p className="text-sm font-normal text-typography-slate mt-1 max-w-2xl">
                Discover innovative ideas from creators around the world, or share yours with the community.
              </p>
            </div>

            <Link
              to="/explore"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-royal hover:text-brand-deep transition-colors self-start sm:self-end bg-brand-ice px-4 py-2 rounded-xl"
            >
              <span>Explore All Ideas</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[1, 2].map((i) => (
                <div
                  key={i}
                  className="rounded-2xl border border-surface-border bg-surface-soft p-6 h-64 animate-pulse"
                />
              ))}
            </div>
          ) : featuredIdeas.length > 0 ? (
            <div className="space-y-6">
              {!isAuthenticated && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-brand-pale bg-brand-ice/45 px-4 py-3 text-xs text-typography-slate">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 shrink-0 text-brand-royal" />
                    <span>
                      <strong className="text-typography-navy">Teaser Mode Preview:</strong>{' '}
                      Browse safe summaries &amp; open roles below. Sign in and request to collaborate to unlock full idea details &amp; protected blueprints.
                    </span>
                  </div>
                  <Link
                    to="/auth"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand-royal px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-deep transition-colors shrink-0"
                  >
                    <span>Sign In Free</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {featuredIdeas.slice(0, 2).map((idea) => (
                  <IdeaCard
                    key={idea.id}
                    idea={idea}
                    isUpvoted={upvotedIds.includes(idea.id)}
                    onToggleUpvote={handleToggleUpvote}
                  />
                ))}
              </div>
            </div>
          ) : !isAuthenticated ? (
            <div className="rounded-3xl border border-brand-pale bg-gradient-to-br from-brand-ice/60 via-surface-white to-surface-soft p-8 sm:p-10 text-center max-w-2xl mx-auto shadow-2xs space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-ice border border-brand-pale text-brand-royal">
                <Lock className="h-5 w-5" />
              </div>
              <div className="space-y-2">
                <h3 className="text-xl sm:text-2xl font-light text-typography-navy font-heading tracking-tight">
                  Sign in to explore {platformStats?.totalIdeas ?? 0} active{' '}
                  {(platformStats?.totalIdeas ?? 0) === 1 ? 'idea' : 'ideas'}
                </h3>
                <p className="text-xs sm:text-sm text-typography-slate leading-relaxed max-w-xl mx-auto">
                  {platformStats?.totalIdeas ?? 0} published{' '}
                  {(platformStats?.totalIdeas ?? 0) === 1 ? 'idea' : 'ideas'},{' '}
                  {platformStats?.totalBuilders ?? 0} builders, and{' '}
                  {platformStats?.openRoles ?? 0} open collaboration roles are live inside Ideora. Sign in or create a free account to view ideas and connect with creators.
                </p>
              </div>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                <Link
                  to="/auth"
                  className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-6 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-sm hover:bg-brand-deep transition-all"
                >
                  <span>Sign In / Join Ideora</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <Link
                  to="/about"
                  className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-white px-5 py-2.5 text-xs sm:text-sm font-semibold text-typography-navy hover:border-brand-pale transition-colors"
                >
                  <span>How Ideora Works</span>
                </Link>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-surface-border bg-surface-soft p-10 text-center max-w-lg mx-auto">
              <Lightbulb className="h-10 w-10 text-brand-royal/60 mx-auto mb-3" />
              <h3 className="text-base font-medium text-typography-navy font-heading">
                Be the First to Publish
              </h3>
              <p className="mt-1 text-xs text-typography-slate leading-relaxed">
                No initiatives published yet. Turn your unfinished concept into the first initiative on IDEORA.
              </p>
              <Link
                to="/ideas/new"
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors"
              >
                <PlusCircle className="h-3.5 w-3.5" />
                Publish an Initiative
              </Link>
            </div>
          )}
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 3B. ADMIN-CURATED FEATURED CASE STUDY / PROOF IN ACTION (Hidden until set) */}
      {/* ========================================================================= */}
      {featuredCaseStudy && (() => {
        const safeCta = resolveSafeSpotlightHref(featuredCaseStudy.cta_url);
        return (
          <section className="py-12 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
            <div className="rounded-3xl border border-brand-pale bg-surface-white p-6 sm:p-8 lg:p-10 shadow-sm space-y-6">
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-surface-border/70 pb-6">
                <div className="space-y-2 max-w-3xl">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-ice border border-brand-pale px-3 py-1 text-xs font-semibold text-brand-royal">
                    <Award className="h-3.5 w-3.5" />
                    <span>{featuredCaseStudy.badge}</span>
                  </span>
                  <h2 className="text-2xl sm:text-3xl font-light text-typography-navy font-heading tracking-tight break-words">
                    {featuredCaseStudy.title}
                  </h2>
                  {featuredCaseStudy.subtitle && (
                    <p className="text-sm text-typography-slate leading-relaxed break-words">
                      {featuredCaseStudy.subtitle}
                    </p>
                  )}
                </div>

                {safeCta && (
                  safeCta.type === 'internal' ? (
                    <Link
                      to={safeCta.href}
                      className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-5 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-xs hover:bg-brand-deep transition-colors shrink-0 self-start"
                    >
                      <span>{featuredCaseStudy.cta_label}</span>
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  ) : (
                    <a
                      href={safeCta.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-5 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-xs hover:bg-brand-deep transition-colors shrink-0 self-start"
                    >
                      <span>{featuredCaseStudy.cta_label}</span>
                      <ArrowRight className="h-4 w-4" />
                    </a>
                  )
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {featuredCaseStudy.problem && (
                  <div className="rounded-2xl border border-surface-border bg-surface-soft p-5 space-y-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-typography-muted block">
                      Where It Started
                    </span>
                    <p className="text-sm text-typography-navy leading-relaxed break-words">
                      {featuredCaseStudy.problem}
                    </p>
                  </div>
                )}

                <div
                  className={`rounded-2xl border border-brand-pale bg-brand-ice/45 p-5 space-y-2 ${
                    featuredCaseStudy.problem ? '' : 'md:col-span-2'
                  }`}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-brand-deep flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 text-brand-royal" />
                    <span>What Collaborators Built</span>
                  </span>
                  <p className="text-sm text-typography-navy leading-relaxed break-words">
                    {featuredCaseStudy.outcome}
                  </p>
                </div>
              </div>

              {(featuredCaseStudy.roles_filled.length > 0 ||
                featuredCaseStudy.founder_name ||
                featuredCaseStudy.founder_username) && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-typography-slate">
                  {featuredCaseStudy.roles_filled.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-typography-navy mr-1">
                        Team Assembled:
                      </span>
                      {featuredCaseStudy.roles_filled.map((role) => (
                        <span
                          key={role}
                          className="rounded-lg border border-surface-border bg-surface-soft px-2.5 py-0.5 text-[11px] font-medium text-typography-navy"
                        >
                          {role}
                        </span>
                      ))}
                    </div>
                  )}

                  {(featuredCaseStudy.founder_name || featuredCaseStudy.founder_username) && (
                    <span className="text-xs text-typography-muted">
                      Led by{' '}
                      <strong className="text-typography-navy">
                        {featuredCaseStudy.founder_name || `@${featuredCaseStudy.founder_username}`}
                      </strong>
                      {featuredCaseStudy.founder_name && featuredCaseStudy.founder_username
                        ? ` (@${featuredCaseStudy.founder_username})`
                        : ''}
                    </span>
                  )}
                </div>
              )}
            </div>
          </section>
        );
      })()}

      {/* ========================================================================= */}
      {/* 4. HOW IT WORKS (3 Simple Steps) */}
      {/* ========================================================================= */}
      <section className="py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
        <div className="text-center max-w-2xl mx-auto mb-14">
          <span className="text-xs font-semibold uppercase tracking-wider text-brand-royal">
            HOW IT WORKS
          </span>
          <h2 className="mt-2 text-3xl font-light text-typography-navy tracking-tight font-heading">
            From idea to impact in 3 simple steps
          </h2>
          <p className="mt-3 text-sm text-typography-slate font-normal leading-relaxed">
            Getting started on IDEORA is easy. Follow these steps and be part of something bigger.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {/* Step 1 */}
          <div className="relative rounded-2xl border border-surface-border bg-surface-white p-6 shadow-2xs hover:border-brand-pale transition-all">
            <div className="flex items-center gap-3 mb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-ice text-brand-royal font-bold text-sm">
                1
              </span>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-soft text-typography-navy">
                <Edit3 className="h-4 w-4" />
              </div>
            </div>
            <h3 className="text-base font-semibold text-typography-navy font-heading">
              Share or Discover Ideas
            </h3>
            <p className="mt-2 text-xs sm:text-sm text-typography-slate font-normal leading-relaxed">
              Post your unfinished ideas or explore innovative concepts from others across software, AI, and design.
            </p>
          </div>

          {/* Step 2 */}
          <div className="relative rounded-2xl border border-surface-border bg-surface-white p-6 shadow-2xs hover:border-brand-pale transition-all">
            <div className="flex items-center gap-3 mb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-ice text-brand-royal font-bold text-sm">
                2
              </span>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-soft text-typography-navy">
                <Users className="h-4 w-4" />
              </div>
            </div>
            <h3 className="text-base font-semibold text-typography-navy font-heading">
              Find Collaborators
            </h3>
            <p className="mt-2 text-xs sm:text-sm text-typography-slate font-normal leading-relaxed">
              Connect with skilled builders, contributors, and dreamers worldwide to fill your required roles.
            </p>
          </div>

          {/* Step 3 */}
          <div className="relative rounded-2xl border border-surface-border bg-surface-white p-6 shadow-2xs hover:border-brand-pale transition-all">
            <div className="flex items-center gap-3 mb-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-ice text-brand-royal font-bold text-sm">
                3
              </span>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-soft text-typography-navy">
                <Rocket className="h-4 w-4" />
              </div>
            </div>
            <h3 className="text-base font-semibold text-typography-navy font-heading">
              Build Something Greater
            </h3>
            <p className="mt-2 text-xs sm:text-sm text-typography-slate font-normal leading-relaxed">
              Turn ideas into real projects and make an impact together with transparent ownership and shared milestones.
            </p>
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 5. COMMUNITY CALLOUT BANNER (Dark Blue Gradient Banner) */}
      {/* ========================================================================= */}
      <section className="px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto mb-16">
        <div className="rounded-3xl bg-gradient-to-r from-brand-royal via-brand-deep to-[#0F172A] p-8 sm:p-10 text-white shadow-xl flex flex-col md:flex-row items-center justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <h2 className="text-2xl sm:text-3xl font-light font-heading tracking-tight">
              Join a community of innovators and builders
            </h2>
            <p className="text-xs sm:text-sm text-white/90 font-normal leading-relaxed">
              Be part of a growing network of creators, developers, and problem solvers.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-6 shrink-0">
            <div className="text-center sm:text-right">
              <span className="block text-2xl sm:text-3xl font-bold font-heading">
                {statsLoading ? '-' : `${platformStats?.totalBuilders ?? 0}+`}
              </span>
              <span className="text-xs text-white/90">Active Members</span>
            </div>

            <Link
              to="/auth"
              className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-xs sm:text-sm font-semibold text-brand-royal shadow-lg hover:bg-brand-ice transition-all active:scale-98"
            >
              <span>Join IDEORA</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 6. WHO IDEORA IS FOR & PLATFORM TRANSPARENCY */}
      {/* ========================================================================= */}
      <section className="py-16 bg-surface-white border-t border-surface-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <span className="text-xs font-semibold uppercase tracking-wider text-brand-royal">
              BUILT FOR REAL COLLABORATION
            </span>
            <h2 className="mt-2 text-3xl font-light text-typography-navy tracking-tight font-heading">
              Who Ideora is for, and how we protect your work
            </h2>
            <p className="mt-2 text-sm text-typography-slate leading-relaxed">
              Whether you have an unfinished concept or want to contribute your skills to someone else&rsquo;s build, Ideora keeps ownership and collaboration transparent.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Card 1: For Idea Creators */}
            <div className="rounded-2xl border border-surface-border bg-surface-soft p-6 space-y-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
                <Lightbulb className="h-5 w-5" />
              </div>
              <h3 className="text-base font-semibold text-typography-navy font-heading">
                Why publish an unfinished idea?
              </h3>
              <p className="text-xs sm:text-sm text-typography-slate leading-relaxed">
                Great projects stall when one person lacks every skill needed to ship. Share a public teaser and open roles while keeping your full technical blueprint locked in Protected Teaser Mode until you approve collaborators.
              </p>
              <Link
                to="/ideas/new"
                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-royal hover:underline"
              >
                Publish an Idea <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {/* Card 2: For Builders & Collaborators */}
            <div className="rounded-2xl border border-surface-border bg-surface-soft p-6 space-y-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
                <Users className="h-5 w-5" />
              </div>
              <h3 className="text-base font-semibold text-typography-navy font-heading">
                Join as a builder — no idea required
              </h3>
              <p className="text-xs sm:text-sm text-typography-slate leading-relaxed">
                List your skills, preferred roles, and interests so creators can discover you in People Discovery, or browse builders and send direct collaboration requests anytime.
              </p>
              <Link
                to="/people"
                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-royal hover:underline"
              >
                Discover Builders <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {/* Card 3: Security, Transparency & Contact */}
            <div className="rounded-2xl border border-surface-border bg-surface-soft p-6 space-y-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <h3 className="text-base font-semibold text-typography-navy font-heading">
                Clear policies &amp; direct support
              </h3>
              <p className="text-xs sm:text-sm text-typography-slate leading-relaxed">
                Accounts use verified authentication and PostgreSQL Row-Level Security. Private emails stay hidden, and you can read how Ideora operates or contact us directly.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                <Link to="/about" className="font-semibold text-brand-royal hover:underline">
                  About Ideora
                </Link>
                <span className="text-typography-muted" aria-hidden="true">&bull;</span>
                <Link to="/privacy" className="font-semibold text-brand-royal hover:underline">
                  Privacy
                </Link>
                <span className="text-typography-muted" aria-hidden="true">&bull;</span>
                <Link to="/terms" className="font-semibold text-brand-royal hover:underline">
                  Terms
                </Link>
                <span className="text-typography-muted" aria-hidden="true">&bull;</span>
                <a
                  href="mailto:hello@ideorahq.top"
                  className="inline-flex items-center gap-1 font-semibold text-brand-royal hover:underline"
                >
                  <Mail className="h-3 w-3" />
                  Contact
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};

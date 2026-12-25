import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Megaphone,
  ArrowRight,
  Calendar,
  Search,
  Sparkles,
  Loader2,
  AlertCircle,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { SeoHead } from '@/components/seo/SeoHead';
import {
  fetchPlatformUpdates,
  type PlatformUpdateItem,
} from '@/services/api/updates';
import { sanitizeExternalUrl } from '@/utils/url';

function resolveUpdateCta(rawPath: string | null): {
  type: 'internal' | 'external';
  href: string;
} | null {
  if (!rawPath) return null;
  const trimmed = rawPath.trim();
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

function formatUpdateDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export const UpdatesPage: React.FC = () => {
  const { profile } = useAuth();
  const [updates, setUpdates] = useState<PlatformUpdateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      const { data, error: fetchErr } = await fetchPlatformUpdates(50);
      if (!active) return;
      if (fetchErr) {
        setError(fetchErr.message || 'Unable to load platform updates right now.');
      } else {
        setUpdates(data);
      }
      setLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const filteredUpdates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return updates;
    return updates.filter(
      (u) =>
        u.subject.toLowerCase().includes(q) ||
        u.body.toLowerCase().includes(q)
    );
  }, [updates, searchQuery]);

  return (
    <div className="min-h-[75vh] bg-surface-soft py-10 sm:py-14 px-4 sm:px-6 lg:px-8">
      <SeoHead
        title="Platform Updates & Changelog | Ideora"
        description="Read official product updates, new features, and announcements from the Ideora team."
        canonicalPath="/updates"
      />

      <div className="mx-auto max-w-4xl space-y-8">
        {/* Hero Header */}
        <div className="rounded-3xl border border-surface-border bg-surface-white p-6 sm:p-8 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-brand-pale bg-brand-ice px-3 py-1 text-xs font-semibold text-brand-royal">
                <Megaphone className="h-3.5 w-3.5" />
                <span>Official Changelog</span>
              </div>
              <h1 className="text-2xl sm:text-4xl font-light tracking-tight text-typography-navy font-heading">
                Ideora Platform Updates
              </h1>
              <p className="text-sm text-typography-slate leading-relaxed max-w-2xl">
                Every new feature, security upgrade, and product announcement dropped by the Ideora team — all in one place.
              </p>
            </div>

            {profile?.role === 'admin' && (
              <Link
                to="/admin/communications"
                className="inline-flex items-center gap-2 rounded-xl bg-brand-royal px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-brand-deep transition-colors shrink-0 self-start"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Post New Update</span>
              </Link>
            )}
          </div>

          {updates.length > 2 && (
            <div className="mt-5 relative max-w-md">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-typography-muted" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search updates..."
                className="w-full rounded-xl border border-surface-border bg-surface-soft py-2.5 pl-10 pr-4 text-xs sm:text-sm text-typography-navy placeholder-typography-muted focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Content */}
        {loading ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-surface-border bg-surface-white py-16 text-center shadow-2xs">
            <Loader2 className="h-6 w-6 animate-spin text-brand-royal mb-2" />
            <p className="text-xs font-medium text-typography-slate">
              Loading platform updates...
            </p>
          </div>
        ) : error ? (
          <div className="flex items-start gap-3 rounded-2xl border border-functional-error/30 bg-functional-error-light p-5 text-xs font-semibold text-functional-error">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        ) : filteredUpdates.length === 0 ? (
          <div className="rounded-2xl border border-surface-border bg-surface-white p-12 text-center shadow-2xs space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-ice text-brand-royal">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-medium text-typography-navy font-heading">
              {searchQuery.trim()
                ? 'No matching updates found'
                : 'No announcements posted yet'}
            </h2>
            <p className="text-xs sm:text-sm text-typography-slate max-w-md mx-auto leading-relaxed">
              {searchQuery.trim()
                ? 'Try clearing your search term to see all Ideora updates.'
                : 'When the Ideora team publishes a new platform broadcast, it will appear here automatically.'}
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {filteredUpdates.map((item, index) => {
              const isLatest = index === 0 && !searchQuery.trim();
              const safeCta = resolveUpdateCta(item.cta_path);
              const dateLabel = formatUpdateDate(item.sent_at || item.created_at);

              return (
                <article
                  key={item.id}
                  className={`rounded-2xl border bg-surface-white p-6 sm:p-8 shadow-2xs transition-all ${
                    isLatest
                      ? 'border-brand-royal/40 ring-1 ring-brand-royal/10'
                      : 'border-surface-border'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-surface-border/70">
                    <div className="flex flex-wrap items-center gap-2">
                      {isLatest && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-brand-royal px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                          <Sparkles className="h-3 w-3" />
                          Latest Update
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 rounded-full border border-brand-pale bg-brand-ice/70 px-2.5 py-0.5 text-[11px] font-semibold text-brand-royal">
                        <ShieldCheck className="h-3 w-3" />
                        Ideora Team
                      </span>
                    </div>

                    {dateLabel && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-typography-muted">
                        <Calendar className="h-3.5 w-3.5" />
                        {dateLabel}
                      </span>
                    )}
                  </div>

                  <h2 className="mt-4 text-xl sm:text-2xl font-medium text-typography-navy font-heading tracking-tight">
                    {item.subject}
                  </h2>

                  <div className="mt-3 text-sm text-typography-charcoal leading-relaxed whitespace-pre-line">
                    {item.body}
                  </div>

                  {safeCta && (
                    <div className="mt-5 pt-4 border-t border-surface-border/60">
                      {safeCta.type === 'internal' ? (
                        <Link
                          to={safeCta.href}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-brand-ice border border-brand-pale px-4 py-2 text-xs font-semibold text-brand-royal hover:bg-brand-royal hover:text-white transition-colors"
                        >
                          <span>{item.cta_label?.trim() || 'Explore Update'}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      ) : (
                        <a
                          href={safeCta.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-xl bg-brand-ice border border-brand-pale px-4 py-2 text-xs font-semibold text-brand-royal hover:bg-brand-royal hover:text-white transition-colors"
                        >
                          <span>{item.cta_label?.trim() || 'Learn More'}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

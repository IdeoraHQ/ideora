import React, { useEffect, useState, useCallback } from 'react';
import {
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Settings,
  Save,
  ShieldCheck,
  Smartphone,
  Award,
} from 'lucide-react';
import { supabase } from '@/services/supabase/client';
import {
  fetchAdminPlatformSettings,
  adminUpdatePlatformSetting,
  fetchAdminIdeas,
  type AdminIdeaItem,
} from '@/services/api/admin';
import { CustomSelect } from '@/components/common';
import type { FeaturedCaseStudy, Json, PlatformSetting } from '@/types';
import { cn } from '@/utils/cn';

function isBooleanSetting(value: Json): value is { enabled: boolean; message?: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).enabled === 'boolean'
  );
}

const DEFAULT_SPOTLIGHT: FeaturedCaseStudy = {
  enabled: false,
  badge: 'Featured Build Spotlight',
  title: '',
  subtitle: '',
  problem: '',
  outcome: '',
  founder_name: '',
  founder_username: '',
  roles_filled: [],
  cta_label: 'View Initiative',
  cta_url: '',
};

function parseSpotlight(value: Json | undefined): FeaturedCaseStudy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_SPOTLIGHT };
  }
  const raw = value as Record<string, unknown>;
  const roles = Array.isArray(raw.roles_filled)
    ? raw.roles_filled.filter((r): r is string => typeof r === 'string')
    : [];
  return {
    enabled: raw.enabled === true,
    badge: typeof raw.badge === 'string' ? raw.badge : DEFAULT_SPOTLIGHT.badge,
    title: typeof raw.title === 'string' ? raw.title : '',
    subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : '',
    problem: typeof raw.problem === 'string' ? raw.problem : '',
    outcome: typeof raw.outcome === 'string' ? raw.outcome : '',
    founder_name: typeof raw.founder_name === 'string' ? raw.founder_name : '',
    founder_username: typeof raw.founder_username === 'string' ? raw.founder_username : '',
    roles_filled: roles,
    cta_label: typeof raw.cta_label === 'string' ? raw.cta_label : DEFAULT_SPOTLIGHT.cta_label,
    cta_url: typeof raw.cta_url === 'string' ? raw.cta_url : '',
  };
}

export const AdminSettingsPage: React.FC = () => {
  const [settings, setSettings] = useState<PlatformSetting[]>([]);
  const [draftValues, setDraftValues] = useState<Record<string, Json>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [totpFactor, setTotpFactor] = useState<{
    id: string;
    friendlyName?: string;
    createdAt?: string;
  } | null>(null);
  const [resettingMfa, setResettingMfa] = useState(false);

  // Featured Case Study Spotlight configuration state
  const [approvedIdeas, setApprovedIdeas] = useState<AdminIdeaItem[]>([]);
  const [selectedPrefillId, setSelectedPrefillId] = useState('');
  const [spotlight, setSpotlight] = useState<FeaturedCaseStudy>(DEFAULT_SPOTLIGHT);
  const [spotlightRolesInput, setSpotlightRolesInput] = useState('');
  const [spotlightReason, setSpotlightReason] = useState('');
  const [savingSpotlight, setSavingSpotlight] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [{ data, error: fetchErr }, { data: factorsData }, ideasRes] = await Promise.all([
      fetchAdminPlatformSettings(),
      supabase.auth.mfa.listFactors(),
      fetchAdminIdeas({ moderationStatus: 'approved', limit: 30 }),
    ]);
    const verifiedTotp = (factorsData?.totp ?? []).find((f) => f.status === 'verified');
    setTotpFactor(
      verifiedTotp
        ? {
            id: verifiedTotp.id,
            friendlyName: verifiedTotp.friendly_name,
            createdAt: verifiedTotp.created_at,
          }
        : null
    );
    if (!ideasRes.error) {
      setApprovedIdeas(ideasRes.data);
    }
    if (fetchErr) {
      setError(fetchErr.message || 'Failed to load platform settings.');
    } else {
      setSettings(data);
      const initialDrafts: Record<string, Json> = {};
      data.forEach((s) => {
        initialDrafts[s.key] = s.value;
      });
      setDraftValues(initialDrafts);

      const caseStudyRow = data.find((s) => s.key === 'featured_case_study');
      const parsed = parseSpotlight(caseStudyRow?.value);
      setSpotlight(parsed);
      setSpotlightRolesInput(parsed.roles_filled.join(', '));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleToggle = (key: string, current: { enabled: boolean; message?: string }) => {
    setDraftValues((prev) => ({
      ...prev,
      [key]: { ...current, enabled: !current.enabled },
    }));
  };

  const handleMessageChange = (
    key: string,
    current: { enabled: boolean; message?: string },
    message: string
  ) => {
    setDraftValues((prev) => ({
      ...prev,
      [key]: { ...current, message },
    }));
  };

  const handleSaveSetting = async (key: string) => {
    if (savingKey) return;
    setSavingKey(key);
    setSaveMsg(null);
    setSaveErr(null);

    const { data, error: err } = await adminUpdatePlatformSetting({
      key,
      value: draftValues[key],
      reason: reasons[key],
    });

    setSavingKey(null);
    if (err || !data) {
      setSaveErr(err?.message || `Failed to update "${key}".`);
      return;
    }

    setSaveMsg(`Updated setting "${key}" and recorded audit log.`);
    setReasons((prev) => ({ ...prev, [key]: '' }));
    await loadSettings();
  };

  const handlePrefillFromIdea = (ideaId: string) => {
    setSelectedPrefillId(ideaId);
    const idea = approvedIdeas.find((i) => i.id === ideaId);
    if (!idea) return;
    setSpotlight((prev) => ({
      ...prev,
      title: idea.title,
      subtitle: idea.summary,
      founder_name: idea.creator?.full_name || prev.founder_name,
      founder_username: idea.creator?.username || prev.founder_username,
      cta_label: 'View Initiative',
      cta_url: `/ideas/${idea.slug}`,
    }));
  };

  const handleSaveSpotlight = async () => {
    if (savingSpotlight) return;
    setSaveMsg(null);
    setSaveErr(null);

    if (spotlight.enabled && (!spotlight.title.trim() || !spotlight.outcome.trim())) {
      setSaveErr(
        'Please provide both a Project Title and Collaboration Progress / Outcome before enabling the public Homepage Spotlight.'
      );
      return;
    }

    const parsedRoles = spotlightRolesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: FeaturedCaseStudy = {
      enabled: spotlight.enabled,
      badge: spotlight.badge.trim() || 'Featured Build Spotlight',
      title: spotlight.title.trim(),
      subtitle: spotlight.subtitle.trim(),
      problem: spotlight.problem.trim(),
      outcome: spotlight.outcome.trim(),
      founder_name: spotlight.founder_name.trim(),
      founder_username: spotlight.founder_username.trim().replace(/^@+/, ''),
      roles_filled: parsedRoles,
      cta_label: spotlight.cta_label.trim() || 'View Initiative',
      cta_url: spotlight.cta_url.trim(),
    };

    setSavingSpotlight(true);
    const { data, error: err } = await adminUpdatePlatformSetting({
      key: 'featured_case_study',
      value: payload as unknown as Json,
      reason: spotlightReason.trim() || 'Updated featured homepage build spotlight',
    });
    setSavingSpotlight(false);

    if (err || !data) {
      setSaveErr(err?.message || 'Failed to save Homepage Spotlight setting.');
      return;
    }

    setSpotlightReason('');
    setSaveMsg(
      payload.enabled
        ? 'Featured Case Study Spotlight saved and published to the homepage.'
        : 'Featured Case Study Spotlight saved (currently hidden from the homepage).'
    );
    await loadSettings();
  };

  const handleResetAuthenticator = async () => {
    if (!totpFactor || resettingMfa) return;
    setResettingMfa(true);
    setSaveErr(null);
    const { error: unenrollErr } = await supabase.auth.mfa.unenroll({
      factorId: totpFactor.id,
    });
    if (unenrollErr) {
      setSaveErr(unenrollErr.message || 'Failed to reset authenticator.');
      setResettingMfa(false);
      return;
    }
    window.location.href = '/admin';
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-light text-typography-navy font-heading tracking-tight">
            Platform Configuration
          </h1>
          <p className="text-xs text-typography-slate mt-0.5">
            Manage global IDEORA feature flags and operational controls.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSettings()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-xl border border-surface-border bg-surface-white px-4 py-2 text-xs font-semibold text-typography-navy hover:bg-surface-soft transition-colors disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-semibold text-functional-error">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {saveErr && (
        <div className="flex items-center gap-2 rounded-xl border border-functional-error/30 bg-functional-error-light p-4 text-xs font-semibold text-functional-error">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{saveErr}</span>
        </div>
      )}
      {saveMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{saveMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-surface-border bg-surface-white p-12 flex items-center justify-center gap-2 text-sm text-typography-slate">
          <Loader2 className="h-5 w-5 animate-spin text-brand-royal" />
          <span>Loading platform settings...</span>
        </div>
      ) : settings.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-surface-border bg-surface-white p-12 text-center">
          <p className="text-sm font-semibold text-typography-navy">
            No platform settings found.
          </p>
          <p className="mt-1 text-xs text-typography-slate">
            Apply migration 20261113000013_admin_center_completion.sql to seed configurable platform settings.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {settings
            .filter((setting) => setting.key !== 'featured_case_study')
            .map((setting) => {
            const draft = draftValues[setting.key] ?? setting.value;
            const boolDraft = isBooleanSetting(draft) ? draft : null;

            return (
              <div
                key={setting.key}
                className="rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-6 shadow-sm space-y-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-ice text-brand-royal shrink-0">
                      <Settings className="h-4 w-4" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-typography-navy">
                        {setting.key.replace(/_/g, ' ')}
                      </h2>
                      <p className="text-xs text-typography-slate mt-0.5">
                        {setting.description}
                      </p>
                    </div>
                  </div>

                  {boolDraft && (
                    <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={boolDraft.enabled}
                        onChange={() => handleToggle(setting.key, boolDraft)}
                        className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                      />
                      <span className="text-xs font-semibold text-typography-navy">
                        {boolDraft.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </label>
                  )}
                </div>

                {boolDraft && typeof boolDraft.message === 'string' && (
                  <input
                    type="text"
                    value={boolDraft.message}
                    onChange={(e) =>
                      handleMessageChange(setting.key, boolDraft, e.target.value)
                    }
                    placeholder="Maintenance banner message..."
                    className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                )}

                <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                  <input
                    type="text"
                    value={reasons[setting.key] ?? ''}
                    onChange={(e) =>
                      setReasons((prev) => ({
                        ...prev,
                        [setting.key]: e.target.value,
                      }))
                    }
                    placeholder="Optional change reason (logged to audit trail)..."
                    className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveSetting(setting.key)}
                    disabled={savingKey === setting.key}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-royal px-4 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-60"
                  >
                    {savingKey === setting.key ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    <span>Save Setting</span>
                  </button>
                </div>

                <p className="text-[11px] text-typography-muted">
                  Last updated {new Date(setting.updated_at).toLocaleString()}
                </p>
              </div>
            );
          })}

          {/* Admin-Curated Homepage Featured Case Study / Spotlight Card */}
          <div className="rounded-2xl border border-brand-pale bg-surface-white p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-surface-border pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-ice text-brand-royal shrink-0">
                  <Award className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-typography-navy">
                    Homepage Featured Case Study / Build Spotlight
                  </h2>
                  <p className="text-xs text-typography-slate mt-0.5">
                    Curate one real finished or active build to show as proof on the public homepage. Remains hidden while disabled or incomplete.
                  </p>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={spotlight.enabled}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                />
                <span className="text-xs font-semibold text-typography-navy">
                  {spotlight.enabled ? 'Visible on Homepage' : 'Hidden'}
                </span>
              </label>
            </div>

            {approvedIdeas.length > 0 && (
              <div className="rounded-xl border border-surface-border bg-surface-soft/70 p-3.5 space-y-1.5">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-typography-muted">
                  Quick Pre-fill from an Approved Idea (Optional)
                </label>
                <CustomSelect
                  value={selectedPrefillId}
                  onChange={handlePrefillFromIdea}
                  placeholder="Select an existing approved idea..."
                  options={[
                    { label: 'Select an approved idea to pre-fill...', value: '' },
                    ...approvedIdeas.map((idea) => ({
                      label: `${idea.title} (@${idea.creator?.username || 'founder'})`,
                      value: idea.id,
                    })),
                  ]}
                  triggerClassName="bg-surface-white"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Spotlight Badge
                </label>
                <input
                  type="text"
                  value={spotlight.badge}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, badge: e.target.value }))
                  }
                  placeholder="Featured Build Spotlight"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Project Title *
                </label>
                <input
                  type="text"
                  value={spotlight.title}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, title: e.target.value }))
                  }
                  placeholder="e.g. Open Campus Study Matcher"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Subtitle / Summary
                </label>
                <input
                  type="text"
                  value={spotlight.subtitle}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, subtitle: e.target.value }))
                  }
                  placeholder="Short description of what the team shipped or advanced..."
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Initial Unfinished Idea / Challenge
                </label>
                <textarea
                  rows={3}
                  value={spotlight.problem}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, problem: e.target.value }))
                  }
                  placeholder="What stalled before collaborators joined..."
                  className="w-full rounded-xl border border-surface-border bg-surface-soft p-3 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Collaboration Outcome / Progress *
                </label>
                <textarea
                  rows={3}
                  value={spotlight.outcome}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, outcome: e.target.value }))
                  }
                  placeholder="Concrete milestone or live launch achieved on Ideora..."
                  className="w-full rounded-xl border border-surface-border bg-surface-soft p-3 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Founder / Lead Name
                </label>
                <input
                  type="text"
                  value={spotlight.founder_name}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, founder_name: e.target.value }))
                  }
                  placeholder="Optional founder display name"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Founder Username
                </label>
                <input
                  type="text"
                  value={spotlight.founder_username}
                  onChange={(e) =>
                    setSpotlight((prev) => ({
                      ...prev,
                      founder_username: e.target.value,
                    }))
                  }
                  placeholder="username (without @)"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Roles Assembled (Comma-separated)
                </label>
                <input
                  type="text"
                  value={spotlightRolesInput}
                  onChange={(e) => setSpotlightRolesInput(e.target.value)}
                  placeholder="e.g. Fullstack Engineer, Product Designer, Founding Advisor"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  CTA Label
                </label>
                <input
                  type="text"
                  value={spotlight.cta_label}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, cta_label: e.target.value }))
                  }
                  placeholder="View Initiative"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  CTA Destination Path or URL
                </label>
                <input
                  type="text"
                  value={spotlight.cta_url}
                  onChange={(e) =>
                    setSpotlight((prev) => ({ ...prev, cta_url: e.target.value }))
                  }
                  placeholder="/ideas/project-slug or https://..."
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
              <input
                type="text"
                value={spotlightReason}
                onChange={(e) => setSpotlightReason(e.target.value)}
                placeholder="Optional audit note for spotlight update..."
                className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveSpotlight()}
                disabled={savingSpotlight}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-royal px-5 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-60"
              >
                {savingSpotlight ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>{savingSpotlight ? 'Saving...' : 'Save Spotlight'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Admin Google Authenticator (2FA) Security Card */}
      <div className="rounded-2xl border border-surface-border bg-surface-white p-5 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-ice text-brand-royal">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-typography-navy font-heading">
                  Admin Google Authenticator (2FA)
                </h2>
                {totpFactor && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-functional-success-light px-2 py-0.5 text-[10px] font-semibold text-functional-success">
                    <ShieldCheck className="h-3 w-3" />
                    AAL2 Active
                  </span>
                )}
              </div>
              <p className="text-xs text-typography-muted mt-0.5">
                {totpFactor
                  ? `Active factor: ${totpFactor.friendlyName || 'Ideora Admin Authenticator'}${
                      totpFactor.createdAt
                        ? ` (enrolled ${new Date(totpFactor.createdAt).toLocaleDateString()})`
                        : ''
                    }`
                  : 'TOTP multi-factor authentication protects Admin Control Center access.'}
              </p>
            </div>
          </div>

          {totpFactor && (
            <button
              type="button"
              onClick={() => void handleResetAuthenticator()}
              disabled={resettingMfa}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-functional-error/30 bg-functional-error-light/50 px-3.5 py-2 text-xs font-semibold text-functional-error hover:bg-functional-error-light transition-colors disabled:opacity-60 shrink-0"
            >
              {resettingMfa && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Reset &amp; Re-scan QR</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};


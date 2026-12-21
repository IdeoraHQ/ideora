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
  Mail,
  BellRing,
} from 'lucide-react';
import { supabase } from '@/services/supabase/client';
import {
  fetchAdminPlatformSettings,
  adminUpdatePlatformSetting,
  fetchAdminIdeas,
  previewAdminActivationNudges,
  type AdminIdeaItem,
} from '@/services/api/admin';
import { triggerPlatformFlagsRefresh } from '@/services/api/platformFlags';
import { CustomSelect } from '@/components/common';
import type {
  ActivationNudgesConfig,
  ActivationNudgesPreviewResult,
  AdminCommunicationsConfig,
  AiModerationConfig,
  FeaturedCaseStudy,
  Json,
  PlatformSetting,
} from '@/types';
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

const DEFAULT_AI_MODERATION_CONFIG: AiModerationConfig = {
  enabled: true,
  evaluate_ideas: true,
  evaluate_comments: true,
  evaluate_profiles: true,
  pending_review_confidence: 0.55,
  warn_confidence: 0.75,
  suspend_confidence: 0.9,
  uncertain_confidence_floor: 0.45,
  auto_suspend_hours: 72,
  warn_threshold_for_auto_suspend: 3,
  warn_window_days: 30,
  test_fixture_usernames: [],
};

const DEFAULT_COMM_CONFIG: AdminCommunicationsConfig = {
  full_community_broadcast_enabled: false,
  max_controlled_broadcast_recipients: 10,
};

function parseCommConfig(value: Json | undefined): AdminCommunicationsConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_COMM_CONFIG };
  }
  const raw = value as Record<string, unknown>;
  return {
    full_community_broadcast_enabled: raw.full_community_broadcast_enabled === true,
    max_controlled_broadcast_recipients:
      typeof raw.max_controlled_broadcast_recipients === 'number' &&
      Number.isFinite(raw.max_controlled_broadcast_recipients)
        ? Math.min(500, Math.max(1, Math.round(raw.max_controlled_broadcast_recipients)))
        : 10,
  };
}

const DEFAULT_NUDGES_CONFIG: ActivationNudgesConfig = {
  enabled: true,
  pending_request_48h_enabled: true,
  pending_request_7d_enabled: true,
  stale_request_14d_enabled: true,
  profile_nudge_enabled: true,
  draft_reminder_enabled: true,
  max_per_category_per_run: 25,
};

function parseNudgesConfig(value: Json | undefined): ActivationNudgesConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_NUDGES_CONFIG };
  }
  const raw = value as Record<string, unknown>;
  const asBool = (v: unknown, fallback: boolean) =>
    typeof v === 'boolean' ? v : fallback;
  return {
    enabled: asBool(raw.enabled, true),
    pending_request_48h_enabled: asBool(raw.pending_request_48h_enabled, true),
    pending_request_7d_enabled: asBool(raw.pending_request_7d_enabled, true),
    stale_request_14d_enabled: asBool(raw.stale_request_14d_enabled, true),
    profile_nudge_enabled: asBool(raw.profile_nudge_enabled, true),
    draft_reminder_enabled: asBool(raw.draft_reminder_enabled, true),
    max_per_category_per_run:
      typeof raw.max_per_category_per_run === 'number' &&
      Number.isFinite(raw.max_per_category_per_run)
        ? Math.min(100, Math.max(1, Math.round(raw.max_per_category_per_run)))
        : 25,
  };
}

function parseAiModerationConfig(value: Json | undefined): AiModerationConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_AI_MODERATION_CONFIG };
  }
  const raw = value as Record<string, unknown>;
  const asNum = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    evaluate_ideas:
      typeof raw.evaluate_ideas === 'boolean' ? raw.evaluate_ideas : true,
    evaluate_comments:
      typeof raw.evaluate_comments === 'boolean' ? raw.evaluate_comments : true,
    evaluate_profiles:
      typeof raw.evaluate_profiles === 'boolean' ? raw.evaluate_profiles : true,
    pending_review_confidence: asNum(raw.pending_review_confidence, 0.55),
    warn_confidence: asNum(raw.warn_confidence, 0.75),
    suspend_confidence: asNum(raw.suspend_confidence, 0.9),
    uncertain_confidence_floor: asNum(raw.uncertain_confidence_floor, 0.45),
    auto_suspend_hours: asNum(raw.auto_suspend_hours, 72),
    warn_threshold_for_auto_suspend: asNum(raw.warn_threshold_for_auto_suspend, 3),
    warn_window_days: asNum(raw.warn_window_days, 30),
    test_fixture_usernames: Array.isArray(raw.test_fixture_usernames)
      ? raw.test_fixture_usernames.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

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

  // AI Content Moderation & Thresholds configuration state
  const [aiModConfig, setAiModConfig] = useState<AiModerationConfig>(
    DEFAULT_AI_MODERATION_CONFIG
  );
  const [fixtureUsernamesInput, setFixtureUsernamesInput] = useState('');
  const [aiModReason, setAiModReason] = useState('');
  const [savingAiMod, setSavingAiMod] = useState(false);

  // Admin Communications Center rollout configuration state
  const [commConfig, setCommConfig] = useState<AdminCommunicationsConfig>(
    DEFAULT_COMM_CONFIG
  );
  const [commReason, setCommReason] = useState('');
  const [savingCommConfig, setSavingCommConfig] = useState(false);

  // Activation & Retention Nudges configuration state
  const [nudgesConfig, setNudgesConfig] = useState<ActivationNudgesConfig>(
    DEFAULT_NUDGES_CONFIG
  );
  const [nudgesReason, setNudgesReason] = useState('');
  const [savingNudgesConfig, setSavingNudgesConfig] = useState(false);
  const [nudgesPreview, setNudgesPreview] = useState<ActivationNudgesPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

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

      const aiModRow = data.find((s) => s.key === 'ai_moderation_config');
      const parsedAiMod = parseAiModerationConfig(aiModRow?.value);
      setAiModConfig(parsedAiMod);
      setFixtureUsernamesInput(parsedAiMod.test_fixture_usernames.join(', '));

      const commRow = data.find((s) => s.key === 'admin_communications_config');
      setCommConfig(parseCommConfig(commRow?.value));

      const nudgesRow = data.find((s) => s.key === 'activation_nudges_config');
      setNudgesConfig(parseNudgesConfig(nudgesRow?.value));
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

    triggerPlatformFlagsRefresh();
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

  const handleSaveAiModConfig = async () => {
    if (savingAiMod) return;
    setSaveMsg(null);
    setSaveErr(null);

    const clampConfidence = (v: number) => Math.min(1, Math.max(0.1, v));
    const pendingConf = clampConfidence(aiModConfig.pending_review_confidence);
    const warnConf = Math.max(pendingConf, clampConfidence(aiModConfig.warn_confidence));
    const suspendConf = Math.max(warnConf, clampConfidence(aiModConfig.suspend_confidence));
    const uncertainFloor = Math.min(
      pendingConf,
      clampConfidence(aiModConfig.uncertain_confidence_floor)
    );

    const allowlist = fixtureUsernamesInput
      .split(',')
      .map((s) => s.trim().replace(/^@+/, '').toLowerCase())
      .filter(Boolean);

    const payload: AiModerationConfig = {
      enabled: aiModConfig.enabled,
      evaluate_ideas: aiModConfig.evaluate_ideas,
      evaluate_comments: aiModConfig.evaluate_comments,
      evaluate_profiles: aiModConfig.evaluate_profiles,
      pending_review_confidence: Math.round(pendingConf * 100) / 100,
      warn_confidence: Math.round(warnConf * 100) / 100,
      suspend_confidence: Math.round(suspendConf * 100) / 100,
      uncertain_confidence_floor: Math.round(uncertainFloor * 100) / 100,
      auto_suspend_hours: Math.min(
        720,
        Math.max(1, Math.round(aiModConfig.auto_suspend_hours))
      ),
      warn_threshold_for_auto_suspend: Math.min(
        10,
        Math.max(2, Math.round(aiModConfig.warn_threshold_for_auto_suspend))
      ),
      warn_window_days: Math.min(
        365,
        Math.max(1, Math.round(aiModConfig.warn_window_days))
      ),
      test_fixture_usernames: allowlist,
    };

    setSavingAiMod(true);
    const { data, error: err } = await adminUpdatePlatformSetting({
      key: 'ai_moderation_config',
      value: payload as unknown as Json,
      reason:
        aiModReason.trim() || 'Updated AI content moderation thresholds and scope',
    });
    setSavingAiMod(false);

    if (err || !data) {
      setSaveErr(err?.message || 'Failed to save AI moderation configuration.');
      return;
    }

    setAiModReason('');
    setSaveMsg('AI content moderation thresholds saved and recorded in audit logs.');
    await loadSettings();
  };

  const handleSaveCommConfig = async () => {
    if (savingCommConfig) return;
    setSaveMsg(null);
    setSaveErr(null);

    const payload: AdminCommunicationsConfig = {
      full_community_broadcast_enabled: commConfig.full_community_broadcast_enabled,
      max_controlled_broadcast_recipients: Math.min(
        500,
        Math.max(1, Math.round(commConfig.max_controlled_broadcast_recipients || 10))
      ),
    };

    setSavingCommConfig(true);
    const { data, error: err } = await adminUpdatePlatformSetting({
      key: 'admin_communications_config',
      value: payload as unknown as Json,
      reason:
        commReason.trim() || 'Updated Admin Communications Center rollout configuration',
    });
    setSavingCommConfig(false);

    if (err || !data) {
      setSaveErr(err?.message || 'Failed to save communications rollout configuration.');
      return;
    }

    setCommReason('');
    setSaveMsg(
      payload.full_community_broadcast_enabled
        ? 'Full-community segment broadcasts enabled in Admin Communications Center.'
        : 'Communications rollout configuration saved (controlled broadcast mode active).'
    );
    await loadSettings();
  };

  const handleSaveNudgesConfig = async () => {
    if (savingNudgesConfig) return;
    setSaveMsg(null);
    setSaveErr(null);

    const payload: ActivationNudgesConfig = {
      enabled: nudgesConfig.enabled,
      pending_request_48h_enabled: nudgesConfig.pending_request_48h_enabled,
      pending_request_7d_enabled: nudgesConfig.pending_request_7d_enabled,
      stale_request_14d_enabled: nudgesConfig.stale_request_14d_enabled,
      profile_nudge_enabled: nudgesConfig.profile_nudge_enabled,
      draft_reminder_enabled: nudgesConfig.draft_reminder_enabled,
      max_per_category_per_run: Math.min(
        100,
        Math.max(1, Math.round(nudgesConfig.max_per_category_per_run || 25))
      ),
    };

    setSavingNudgesConfig(true);
    const { data, error: err } = await adminUpdatePlatformSetting({
      key: 'activation_nudges_config',
      value: payload as unknown as Json,
      reason: nudgesReason.trim() || 'Updated automated activation nudges configuration',
    });
    setSavingNudgesConfig(false);

    if (err || !data) {
      setSaveErr(err?.message || 'Failed to save activation nudges configuration.');
      return;
    }

    setNudgesReason('');
    setSaveMsg('Automated activation & retention nudges settings saved.');
    await loadSettings();
  };

  const handlePreviewNudges = async () => {
    if (loadingPreview) return;
    setLoadingPreview(true);
    setSaveErr(null);
    const { data, error: err } = await previewAdminActivationNudges();
    setLoadingPreview(false);
    if (err) {
      setSaveErr(err.message || 'Could not preview eligible activation nudges.');
      return;
    }
    setNudgesPreview(data);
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
            .filter(
              (setting) =>
                setting.key !== 'featured_case_study' &&
                setting.key !== 'ai_moderation_config' &&
                setting.key !== 'admin_communications_config' &&
                setting.key !== 'activation_nudges_config'
            )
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
                      {setting.key === 'require_idea_moderation' && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 font-medium">
                          Note: Admin accounts automatically bypass pre-moderation — test this setting using a regular non-admin account.
                        </p>
                      )}
                      {setting.key === 'maintenance_mode' && (
                        <p className="text-[11px] text-typography-muted mt-1">
                          Displays a global banner and blocks non-admin writes (ideas, comments, requests). Admin writes stay enabled.
                        </p>
                      )}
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

          {/* AI Content Moderation & Thresholds Configuration Card */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-surface-border pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-ice text-brand-royal shrink-0">
                  <ShieldCheck className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-typography-navy">
                    AI Content Moderation &amp; Thresholds
                  </h2>
                  <p className="text-xs text-typography-slate mt-0.5">
                    Server-side Groq evaluation for submitted ideas, comments, and profile fields (private direct messages are never automatically inspected; permanent bans always require human admin confirmation).
                  </p>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={aiModConfig.enabled}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                />
                <span className="text-xs font-semibold text-typography-navy">
                  {aiModConfig.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </label>
            </div>

            <div className="flex flex-wrap gap-4">
              {(
                [
                  ['evaluate_ideas', 'Evaluate Ideas'],
                  ['evaluate_comments', 'Evaluate Comments'],
                  ['evaluate_profiles', 'Evaluate Profiles'],
                ] as const
              ).map(([field, label]) => (
                <label key={field} className="inline-flex items-center gap-2 text-xs text-typography-navy cursor-pointer">
                  <input
                    type="checkbox"
                    checked={aiModConfig[field]}
                    onChange={(e) =>
                      setAiModConfig((prev) => ({
                        ...prev,
                        [field]: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                  />
                  <span className="font-medium">{label}</span>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Pending Review Confidence (0.1–1.0)
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1"
                  value={aiModConfig.pending_review_confidence}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({
                      ...prev,
                      pending_review_confidence: Number(e.target.value) || 0.55,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Warning Confidence (0.1–1.0)
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1"
                  value={aiModConfig.warn_confidence}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({
                      ...prev,
                      warn_confidence: Number(e.target.value) || 0.75,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Auto-Suspend Confidence (0.1–1.0)
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1"
                  value={aiModConfig.suspend_confidence}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({
                      ...prev,
                      suspend_confidence: Number(e.target.value) || 0.9,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Auto-Suspend Duration (hours)
                </label>
                <input
                  type="number"
                  min="1"
                  max="720"
                  value={aiModConfig.auto_suspend_hours}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({
                      ...prev,
                      auto_suspend_hours: Number(e.target.value) || 72,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Warnings Before Auto-Suspend
                </label>
                <input
                  type="number"
                  min="2"
                  max="10"
                  value={aiModConfig.warn_threshold_for_auto_suspend}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({
                      ...prev,
                      warn_threshold_for_auto_suspend: Number(e.target.value) || 3,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Uncertain Downgrade Floor
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1"
                  value={aiModConfig.uncertain_confidence_floor}
                  onChange={(e) =>
                    setAiModConfig((prev) => ({
                      ...prev,
                      uncertain_confidence_floor: Number(e.target.value) || 0.45,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Allowlisted Test Fixture Usernames (comma-separated)
                </label>
                <input
                  type="text"
                  value={fixtureUsernamesInput}
                  onChange={(e) => setFixtureUsernamesInput(e.target.value)}
                  placeholder="Leave empty in normal production; add only dedicated synthetic test usernames"
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
              <input
                type="text"
                value={aiModReason}
                onChange={(e) => setAiModReason(e.target.value)}
                placeholder="Optional audit note for moderation threshold update..."
                className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveAiModConfig()}
                disabled={savingAiMod}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-royal px-5 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-60"
              >
                {savingAiMod ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>{savingAiMod ? 'Saving...' : 'Save Moderation Config'}</span>
              </button>
            </div>
          </div>

          {/* Admin Communications Center Broadcast Rollout Config */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-surface-border pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-ice text-brand-royal shrink-0">
                  <Mail className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-typography-navy">
                    Admin Communications Center &amp; Broadcast Rollout
                  </h2>
                  <p className="text-xs text-typography-slate mt-0.5">
                    Keep full-community segment broadcasts locked while verifying direct notices and controlled test broadcasts, or unlock platform-wide segments when ready.
                  </p>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={commConfig.full_community_broadcast_enabled}
                  onChange={(e) =>
                    setCommConfig((prev) => ({
                      ...prev,
                      full_community_broadcast_enabled: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                />
                <span className="text-xs font-semibold text-typography-navy">
                  {commConfig.full_community_broadcast_enabled
                    ? 'Full Broadcasts Enabled'
                    : 'Controlled Rollout Only'}
                </span>
              </label>
            </div>

            <div className="max-w-xs">
              <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                Max Recipients While in Controlled Mode (1–500)
              </label>
              <input
                type="number"
                min="1"
                max="500"
                value={commConfig.max_controlled_broadcast_recipients}
                onChange={(e) =>
                  setCommConfig((prev) => ({
                    ...prev,
                    max_controlled_broadcast_recipients: Number(e.target.value) || 10,
                  }))
                }
                className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
              <input
                type="text"
                value={commReason}
                onChange={(e) => setCommReason(e.target.value)}
                placeholder="Optional audit note for communications rollout update..."
                className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveCommConfig()}
                disabled={savingCommConfig}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-royal px-5 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-60"
              >
                {savingCommConfig ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>{savingCommConfig ? 'Saving...' : 'Save Communications Config'}</span>
              </button>
            </div>
          </div>

          {/* Automated Activation & Retention Nudges Card */}
          <div className="rounded-2xl border border-surface-border bg-surface-white p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-surface-border pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-ice text-brand-royal shrink-0">
                  <BellRing className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-typography-navy">
                    Automated Activation &amp; Retention Nudges
                  </h2>
                  <p className="text-xs text-typography-slate mt-0.5">
                    Controls bi-hourly automated reminders via email outbox for pending collaboration requests (48h / 7d / 14d), incomplete profiles (24h+), and unpublished draft ideas (48h+).
                  </p>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={nudgesConfig.enabled}
                  onChange={(e) =>
                    setNudgesConfig((prev) => ({
                      ...prev,
                      enabled: e.target.checked,
                    }))
                  }
                  className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                />
                <span className="text-xs font-semibold text-typography-navy">
                  {nudgesConfig.enabled ? 'Enabled' : 'Paused'}
                </span>
              </label>
            </div>

            <div className="flex flex-wrap gap-4">
              {(
                [
                  ['pending_request_48h_enabled', '48h Pending Request Reminder'],
                  ['pending_request_7d_enabled', '7d Escalation + In-App Alert'],
                  ['stale_request_14d_enabled', '14d Stale Application Follow-up'],
                  ['profile_nudge_enabled', '24h+ Incomplete Profile Nudge'],
                  ['draft_reminder_enabled', '48h+ Draft Idea Reminder'],
                ] as const
              ).map(([field, label]) => (
                <label
                  key={field}
                  className="inline-flex items-center gap-2 text-xs text-typography-navy cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={nudgesConfig[field]}
                    onChange={(e) =>
                      setNudgesConfig((prev) => ({
                        ...prev,
                        [field]: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-surface-border text-brand-royal focus:ring-brand-royal"
                  />
                  <span className="font-medium">{label}</span>
                </label>
              ))}
            </div>

            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="max-w-xs">
                <label className="block text-[11px] font-semibold text-typography-navy mb-1">
                  Max Emails Per Category Per Run (1–100)
                </label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={nudgesConfig.max_per_category_per_run}
                  onChange={(e) =>
                    setNudgesConfig((prev) => ({
                      ...prev,
                      max_per_category_per_run: Number(e.target.value) || 25,
                    }))
                  }
                  className="w-full rounded-xl border border-surface-border bg-surface-soft px-3 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={() => void handlePreviewNudges()}
                disabled={loadingPreview}
                className="inline-flex items-center gap-1.5 rounded-xl border border-brand-pale bg-brand-ice px-3.5 py-2 text-xs font-semibold text-brand-royal hover:bg-brand-pale/60 transition-colors disabled:opacity-60"
              >
                {loadingPreview && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{loadingPreview ? 'Scanning...' : 'Dry-Run Eligible Queue'}</span>
              </button>
            </div>

            {nudgesPreview && (
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 rounded-xl border border-surface-border bg-surface-soft/70 p-3 text-[11px]">
                <div>
                  <span className="text-typography-slate block">48h Requests</span>
                  <strong className="text-typography-navy">{nudgesPreview.pending_48h_count}</strong>
                </div>
                <div>
                  <span className="text-typography-slate block">7d Requests</span>
                  <strong className="text-amber-700">{nudgesPreview.pending_7d_count}</strong>
                </div>
                <div>
                  <span className="text-typography-slate block">14d Follow-ups</span>
                  <strong className="text-typography-navy">{nudgesPreview.stale_14d_count}</strong>
                </div>
                <div>
                  <span className="text-typography-slate block">Incomplete Bio</span>
                  <strong className="text-brand-royal">{nudgesPreview.profile_nudge_count}</strong>
                </div>
                <div>
                  <span className="text-typography-slate block">Saved Drafts</span>
                  <strong className="text-typography-navy">{nudgesPreview.draft_reminder_count}</strong>
                </div>
                <div>
                  <span className="text-typography-slate block">Total Queuable</span>
                  <strong className="text-emerald-700">{nudgesPreview.total_count}</strong>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
              <input
                type="text"
                value={nudgesReason}
                onChange={(e) => setNudgesReason(e.target.value)}
                placeholder="Optional audit note for nudges settings update..."
                className="flex-1 rounded-xl border border-surface-border bg-surface-soft px-3.5 py-2 text-xs text-typography-navy focus:border-brand-royal focus:bg-surface-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveNudgesConfig()}
                disabled={savingNudgesConfig}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-royal px-5 py-2 text-xs font-semibold text-white hover:bg-brand-deep transition-colors disabled:opacity-60"
              >
                {savingNudgesConfig ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>{savingNudgesConfig ? 'Saving...' : 'Save Nudges Config'}</span>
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


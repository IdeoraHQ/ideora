import type { ApiRequest, ApiResponse, AuthenticatedCaller } from '../_ai/core/types';
import {
  authenticateCaller,
  HttpError,
  supabaseRest,
} from '../_ai/core/supabase-server';
import {
  classifyContentForModeration,
  computeModerationContentHash,
  stripModerationFixtureTokens,
} from '../_ai/moderation/classifier';
import { resolveModerationPolicyDecision } from '../_ai/moderation/policy';
import {
  DEFAULT_AI_MODERATION_CONFIG,
  type AiModerationRuntimeConfig,
  type ModerationTargetType,
} from '../_ai/moderation/types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUPPORTED_TARGETS = new Set<ModerationTargetType>(['idea', 'comment', 'profile']);

export interface ModerationEvaluateDependencies {
  authenticateCaller: (req: ApiRequest) => Promise<AuthenticatedCaller>;
  supabaseRest: typeof supabaseRest;
  classify: typeof classifyContentForModeration;
}

function mergeRuntimeConfig(raw: unknown): AiModerationRuntimeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_AI_MODERATION_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled:
      typeof obj.enabled === 'boolean'
        ? obj.enabled
        : DEFAULT_AI_MODERATION_CONFIG.enabled,
    evaluate_ideas:
      typeof obj.evaluate_ideas === 'boolean'
        ? obj.evaluate_ideas
        : DEFAULT_AI_MODERATION_CONFIG.evaluate_ideas,
    evaluate_comments:
      typeof obj.evaluate_comments === 'boolean'
        ? obj.evaluate_comments
        : DEFAULT_AI_MODERATION_CONFIG.evaluate_comments,
    evaluate_profiles:
      typeof obj.evaluate_profiles === 'boolean'
        ? obj.evaluate_profiles
        : DEFAULT_AI_MODERATION_CONFIG.evaluate_profiles,
    pending_review_confidence:
      typeof obj.pending_review_confidence === 'number'
        ? obj.pending_review_confidence
        : DEFAULT_AI_MODERATION_CONFIG.pending_review_confidence,
    warn_confidence:
      typeof obj.warn_confidence === 'number'
        ? obj.warn_confidence
        : DEFAULT_AI_MODERATION_CONFIG.warn_confidence,
    suspend_confidence:
      typeof obj.suspend_confidence === 'number'
        ? obj.suspend_confidence
        : DEFAULT_AI_MODERATION_CONFIG.suspend_confidence,
    uncertain_confidence_floor:
      typeof obj.uncertain_confidence_floor === 'number'
        ? obj.uncertain_confidence_floor
        : DEFAULT_AI_MODERATION_CONFIG.uncertain_confidence_floor,
    auto_suspend_hours:
      typeof obj.auto_suspend_hours === 'number'
        ? obj.auto_suspend_hours
        : DEFAULT_AI_MODERATION_CONFIG.auto_suspend_hours,
    warn_threshold_for_auto_suspend:
      typeof obj.warn_threshold_for_auto_suspend === 'number'
        ? obj.warn_threshold_for_auto_suspend
        : DEFAULT_AI_MODERATION_CONFIG.warn_threshold_for_auto_suspend,
    warn_window_days:
      typeof obj.warn_window_days === 'number'
        ? obj.warn_window_days
        : DEFAULT_AI_MODERATION_CONFIG.warn_window_days,
    test_fixture_usernames: Array.isArray(obj.test_fixture_usernames)
      ? obj.test_fixture_usernames.map((u) => String(u))
      : [],
  };
}

async function loadTargetContent(params: {
  targetType: ModerationTargetType;
  targetId: string;
  caller: AuthenticatedCaller;
  rest: typeof supabaseRest;
}): Promise<{ ownerId: string; text: string; skipReason?: string } | null> {
  const uidEncoded = encodeURIComponent(params.targetId);

  if (params.targetType === 'idea') {
    const rows = await params.rest<
      Array<{
        id: string;
        creator_id: string;
        title: string;
        summary: string;
        description: string;
        tags: string[] | null;
        status: string;
      }>
    >({
      path: `ideas?id=eq.${uidEncoded}&deleted_at=is.null&select=id,creator_id,title,summary,description,tags,status&limit=1`,
      useServiceRole: true,
    });
    const idea = rows?.[0];
    if (!idea) return null;
    if (idea.creator_id !== params.caller.userId && !params.caller.isAdmin) {
      throw new HttpError(403, 'You may only evaluate moderation on your own idea.');
    }
    if (idea.status === 'draft') {
      return { ownerId: idea.creator_id, text: '', skipReason: 'draft_idea_skipped' };
    }
    const parts = [
      `Title: ${idea.title}`,
      `Summary: ${idea.summary}`,
      `Description: ${idea.description}`,
      idea.tags?.length ? `Tags: ${idea.tags.join(', ')}` : '',
    ].filter(Boolean);
    return { ownerId: idea.creator_id, text: parts.join('\n') };
  }

  if (params.targetType === 'comment') {
    const rows = await params.rest<
      Array<{
        id: string;
        author_id: string;
        content: string;
      }>
    >({
      path: `idea_comments?id=eq.${uidEncoded}&select=id,author_id,content&limit=1`,
      useServiceRole: true,
    });
    const comment = rows?.[0];
    if (!comment) return null;
    if (comment.author_id !== params.caller.userId && !params.caller.isAdmin) {
      throw new HttpError(403, 'You may only evaluate moderation on your own comment.');
    }
    return { ownerId: comment.author_id, text: comment.content };
  }

  const rows = await params.rest<
    Array<{
      id: string;
      username: string;
      full_name: string;
      bio: string | null;
      looking_to_contribute: string | null;
      collaboration_goals: string | null;
      skills: string[] | null;
      interests: string[] | null;
      github_url: string | null;
      linkedin_url: string | null;
      website_url: string | null;
    }>
  >({
    path: `profiles?id=eq.${uidEncoded}&select=id,username,full_name,bio,looking_to_contribute,collaboration_goals,skills,interests,github_url,linkedin_url,website_url&limit=1`,
    useServiceRole: true,
  });
  const prof = rows?.[0];
  if (!prof) return null;
  if (prof.id !== params.caller.userId && !params.caller.isAdmin) {
    throw new HttpError(403, 'You may only evaluate moderation on your own profile.');
  }

  const parts = [
    `Name: ${prof.full_name} (@${prof.username})`,
    prof.bio ? `Bio: ${prof.bio}` : '',
    prof.looking_to_contribute ? `Looking to contribute: ${prof.looking_to_contribute}` : '',
    prof.collaboration_goals ? `Collaboration goals: ${prof.collaboration_goals}` : '',
    prof.skills?.length ? `Skills: ${prof.skills.join(', ')}` : '',
    prof.interests?.length ? `Interests: ${prof.interests.join(', ')}` : '',
    prof.website_url ? `Website: ${prof.website_url}` : '',
  ].filter(Boolean);
  return { ownerId: prof.id, text: parts.join('\n') };
}

export function createModerationEvaluateHandler(
  overrides?: Partial<ModerationEvaluateDependencies>
) {
  const deps: ModerationEvaluateDependencies = {
    authenticateCaller: overrides?.authenticateCaller ?? authenticateCaller,
    supabaseRest: overrides?.supabaseRest ?? supabaseRest,
    classify: overrides?.classify ?? classifyContentForModeration,
  };

  return async function handler(req: ApiRequest, res: ApiResponse) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
      const caller = await deps.authenticateCaller(req);
      const body = (typeof req.body === 'string'
        ? JSON.parse(req.body)
        : req.body || {}) as {
        targetType?: unknown;
        targetId?: unknown;
      };

      const rawTargetType =
        typeof body.targetType === 'string'
          ? body.targetType.trim().toLowerCase()
          : '';
      if (!SUPPORTED_TARGETS.has(rawTargetType as ModerationTargetType)) {
        throw new HttpError(
          400,
          'Invalid targetType. Moderation supports only "idea", "comment", and "profile" surfaces (private messages are excluded).'
        );
      }
      const targetType = rawTargetType as ModerationTargetType;

      const targetId =
        typeof body.targetId === 'string' ? body.targetId.trim() : '';
      if (!UUID_REGEX.test(targetId)) {
        throw new HttpError(400, 'A valid targetId UUID is required.');
      }

      const rawConfig = await deps
        .supabaseRest<unknown>({
          path: 'rpc/get_ai_moderation_runtime_config',
          method: 'POST',
          body: {},
          useServiceRole: true,
        })
        .catch(() => DEFAULT_AI_MODERATION_CONFIG);

      const config = mergeRuntimeConfig(rawConfig);
      const surfaceEnabled =
        config.enabled &&
        ((targetType === 'idea' && config.evaluate_ideas) ||
          (targetType === 'comment' && config.evaluate_comments) ||
          (targetType === 'profile' && config.evaluate_profiles));

      if (!surfaceEnabled) {
        return res.status(200).json({
          evaluated: false,
          appliedAction: 'allow',
          skippedReason: 'surface_disabled',
        });
      }

      const loaded = await loadTargetContent({
        targetType,
        targetId,
        caller,
        rest: deps.supabaseRest,
      });

      if (!loaded) {
        throw new HttpError(404, 'Moderation target record not found.');
      }

      if (loaded.skipReason) {
        return res.status(200).json({
          evaluated: false,
          appliedAction: 'allow',
          skippedReason: loaded.skipReason,
        });
      }

      const contentHash = computeModerationContentHash(
        targetType,
        targetId,
        loaded.text
      );
      const idempotencyKey = `${targetType}:${targetId}:${contentHash}`;

      const classification = await deps.classify({
        targetType,
        text: loaded.text,
        callerUsername: caller.username,
        config,
      });

      const resolved = resolveModerationPolicyDecision({
        classification,
        config,
        isCallerAdmin: caller.isAdmin,
      });

      const safeExcerpt = stripModerationFixtureTokens(loaded.text)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);

      const enforcement = await deps.supabaseRest<{
        already_processed?: boolean;
        event_id?: string;
        applied_action?: string;
        escalated_for_ban_review?: boolean;
        warn_strike_escalated?: boolean;
        account_suspended?: boolean;
      }>({
        path: 'rpc/record_and_enforce_ai_moderation_decision',
        method: 'POST',
        body: {
          p_idempotency_key: idempotencyKey,
          p_target_type: targetType,
          p_target_id: targetId,
          p_user_id: loaded.ownerId,
          p_content_hash: contentHash,
          p_classification_source: classification.classificationSource,
          p_model: classification.model,
          p_primary_category: classification.primaryCategory,
          p_categories: classification.categories,
          p_severity: classification.severity,
          p_severity_score: classification.severityScore,
          p_confidence: classification.confidence,
          p_recommended_action: classification.recommendedAction,
          p_applied_action: resolved.appliedAction,
          p_requires_admin_review: resolved.requiresAdminReview,
          p_escalated_for_ban_review: resolved.escalatedForBanReview,
          p_rationale: resolved.reason,
          p_content_excerpt: safeExcerpt || null,
          p_suspend_hours: config.auto_suspend_hours,
          p_warn_threshold: config.warn_threshold_for_auto_suspend,
          p_warn_window_days: config.warn_window_days,
        },
        useServiceRole: true,
      });

      return res.status(200).json({
        evaluated: true,
        alreadyProcessed: Boolean(enforcement?.already_processed),
        eventId: enforcement?.event_id ?? null,
        appliedAction: enforcement?.applied_action ?? resolved.appliedAction,
        primaryCategory: classification.primaryCategory,
        severity: classification.severity,
        confidence: classification.confidence,
        escalatedForBanReview: Boolean(
          enforcement?.escalated_for_ban_review ?? resolved.escalatedForBanReview
        ),
        warnStrikeEscalated: Boolean(enforcement?.warn_strike_escalated),
        accountSuspended: Boolean(enforcement?.account_suspended),
        reason: resolved.reason,
      });
    } catch (err) {
      if (err instanceof HttpError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error('[IDEORA MODERATION] /api/moderation/evaluate error:', err);
      return res.status(500).json({
        error: 'Unexpected moderation server error.',
      });
    }
  };
}

export default createModerationEvaluateHandler();

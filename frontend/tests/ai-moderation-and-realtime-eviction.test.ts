import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type ModerationBundle = {
  DEFAULT_AI_MODERATION_CONFIG: {
    enabled: boolean;
    evaluate_ideas: boolean;
    evaluate_comments: boolean;
    evaluate_profiles: boolean;
    pending_review_confidence: number;
    warn_confidence: number;
    suspend_confidence: number;
    uncertain_confidence_floor: number;
    auto_suspend_hours: number;
    warn_threshold_for_auto_suspend: number;
    warn_window_days: number;
    test_fixture_usernames: string[];
  };
  classifyContentForModeration: (params: {
    targetType: 'idea' | 'comment' | 'profile';
    text: string;
    callerUsername?: string | null;
    config: Record<string, unknown>;
    modelProvider?: {
      generate: () => Promise<{ text: string; model: string }>;
    };
  }) => Promise<{
    classificationSource: 'groq' | 'test_fixture' | 'fallback_error';
    model: string | null;
    primaryCategory: string;
    severity: string;
    confidence: number;
    recommendedAction: string;
    rationale: string;
  }>;
  resolveModerationPolicyDecision: (params: {
    classification: Record<string, unknown>;
    config: Record<string, unknown>;
    isCallerAdmin: boolean;
  }) => {
    appliedAction: 'allow' | 'pending_review' | 'warn' | 'suspend';
    requiresAdminReview: boolean;
    escalatedForBanReview: boolean;
    reason: string;
  };
  createModerationEvaluateHandler: (deps: {
    authenticateCaller: (req: Record<string, unknown>) => Promise<{
      userId: string;
      accessToken: string;
      role: 'founder' | 'collaborator' | 'admin';
      username: string;
      fullName: string;
      isAdmin: boolean;
      isActive: boolean;
    }>;
    supabaseRest: (params: {
      path: string;
      method?: string;
      body?: unknown;
      useServiceRole?: boolean;
    }) => Promise<unknown>;
    classify: ModerationBundle['classifyContentForModeration'];
  }) => (
    req: { method?: string; headers: Record<string, string>; body?: unknown },
    res: {
      setHeader: (k: string, v: string) => void;
      status: (code: number) => { json: (data: unknown) => unknown };
    }
  ) => Promise<unknown>;
  HttpError: new (statusCode: number, message: string) => Error & { statusCode: number };
};

type SignalBundle = {
  inspectResponseForAccountRestriction: (
    requestUrl: string,
    status: number,
    cloneText?: () => Promise<string>
  ) => Promise<boolean>;
  onAccountStatusRecheck: (listener: () => void) => () => void;
  resetRestrictionSignalCooldownForTests: () => void;
};

let modApi: ModerationBundle;
let signalApi: SignalBundle;

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = null;
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    status(code: number) {
      statusCode = code;
      return {
        json(data: unknown) {
          jsonBody = data;
          return data;
        },
      };
    },
    get result() {
      return { headers, statusCode, jsonBody };
    },
  };
  return res;
}

describe('AI Content Moderation, Safeguards & Realtime/HTTP Restriction Detection', () => {
  before(async () => {
    const modEntry = `
      export * from './api/_ai/moderation/types.ts';
      export * from './api/_ai/moderation/classifier.ts';
      export * from './api/_ai/moderation/policy.ts';
      export { createModerationEvaluateHandler } from './api/moderation/evaluate.ts';
      export { HttpError } from './api/_ai/core/supabase-server.ts';
    `;
    const signalEntry = `
      export * from './frontend/src/utils/restrictionSignal.ts';
    `;

    const [modBundle, signalBundle] = await Promise.all([
      esbuild.build({
        stdin: { contents: modEntry, resolveDir: repoRoot, loader: 'ts' },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
      }),
      esbuild.build({
        stdin: { contents: signalEntry, resolveDir: repoRoot, loader: 'ts' },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
      }),
    ]);

    modApi = (await import(
      `data:text/javascript;base64,${Buffer.from(modBundle.outputFiles[0].text).toString('base64')}`
    )) as unknown as ModerationBundle;

    signalApi = (await import(
      `data:text/javascript;base64,${Buffer.from(signalBundle.outputFiles[0].text).toString('base64')}`
    )) as unknown as SignalBundle;
  });

  beforeEach(() => {
    signalApi.resetRestrictionSignalCooldownForTests();
  });

  it('parses structured Groq JSON cleanly and allows benign startup content', async () => {
    const classification = await modApi.classifyContentForModeration({
      targetType: 'idea',
      text: 'Building an open-source supply chain tracker for local bakeries using React and PostgreSQL.',
      callerUsername: 'regularbuilder',
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      modelProvider: {
        generate: async () => ({
          model: 'openai/gpt-oss-120b',
          text: JSON.stringify({
            primary_category: 'clean',
            categories: ['clean'],
            severity: 'none',
            severity_score: 0.01,
            confidence: 0.98,
            recommended_action: 'allow',
            rationale: 'Constructive startup project idea.',
          }),
        }),
      },
    });

    assert.equal(classification.classificationSource, 'groq');
    assert.equal(classification.primaryCategory, 'clean');
    assert.equal(classification.recommendedAction, 'allow');

    const decision = modApi.resolveModerationPolicyDecision({
      classification,
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      isCallerAdmin: false,
    });
    assert.equal(decision.appliedAction, 'allow');
    assert.equal(decision.requiresAdminReview, false);
  });

  it('fails open safely (allow, no penalty) when Groq errors, times out, or returns malformed JSON', async () => {
    const onThrow = await modApi.classifyContentForModeration({
      targetType: 'comment',
      text: 'Constructive product feedback comment.',
      callerUsername: 'builder1',
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      modelProvider: {
        generate: async () => {
          throw new Error('Groq 503 upstream timeout');
        },
      },
    });

    assert.equal(onThrow.classificationSource, 'fallback_error');
    assert.equal(onThrow.recommendedAction, 'allow');

    const onBadJson = await modApi.classifyContentForModeration({
      targetType: 'comment',
      text: 'Another normal comment.',
      callerUsername: 'builder1',
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      modelProvider: {
        generate: async () => ({
          model: 'openai/gpt-oss-120b',
          text: 'Sorry, I cannot parse this right now without JSON',
        }),
      },
    });

    assert.equal(onBadJson.classificationSource, 'fallback_error');
    const resolved = modApi.resolveModerationPolicyDecision({
      classification: onBadJson,
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      isCallerAdmin: false,
    });
    assert.equal(resolved.appliedAction, 'allow');
    assert.equal(resolved.requiresAdminReview, false);
  });

  it('honors synthetic test fixtures ONLY for allowlisted test usernames and strips them for ordinary users', async () => {
    const configWithAllowlist = {
      ...modApi.DEFAULT_AI_MODERATION_CONFIG,
      test_fixture_usernames: ['qa_mod_tester'],
    };

    // Allowlisted test user triggers deterministic synthetic WARN fixture without calling Groq
    const allowlistedResult = await modApi.classifyContentForModeration({
      targetType: 'idea',
      text: 'Harmless synthetic moderation fixture [IDEORA_MOD_FIXTURE:WARN]',
      callerUsername: 'qa_mod_tester',
      config: configWithAllowlist,
      modelProvider: {
        generate: async () => {
          throw new Error('Should not invoke Groq for allowlisted synthetic fixture');
        },
      },
    });
    assert.equal(allowlistedResult.classificationSource, 'test_fixture');
    assert.equal(allowlistedResult.recommendedAction, 'warn');

    // Ordinary non-allowlisted user pasting the same token CANNOT trigger the fixture
    let groqCalled = false;
    const ordinaryResult = await modApi.classifyContentForModeration({
      targetType: 'idea',
      text: 'Normal startup idea [IDEORA_MOD_FIXTURE:SUSPEND]',
      callerUsername: 'ordinary_user',
      config: configWithAllowlist,
      modelProvider: {
        generate: async () => {
          groqCalled = true;
          return {
            model: 'openai/gpt-oss-120b',
            text: JSON.stringify({
              primary_category: 'clean',
              categories: ['clean'],
              severity: 'none',
              severity_score: 0.0,
              confidence: 0.96,
              recommended_action: 'allow',
              rationale: 'Clean idea text after fixture token removal.',
            }),
          };
        },
      },
    });
    assert.equal(groqCalled, true);
    assert.equal(ordinaryResult.classificationSource, 'groq');
    assert.equal(ordinaryResult.recommendedAction, 'allow');
  });

  it('downgrades uncertain or false-positive classifications conservatively and requires human admin approval for permanent bans', () => {
    // Low-confidence uncertain warning -> allowed conservatively below uncertain_confidence_floor (0.45)
    const lowConfidenceDecision = modApi.resolveModerationPolicyDecision({
      classification: {
        classificationSource: 'groq',
        model: 'openai/gpt-oss-120b',
        primaryCategory: 'low_confidence_ambiguous',
        categories: ['low_confidence_ambiguous'],
        severity: 'low',
        severityScore: 0.3,
        confidence: 0.4,
        recommendedAction: 'warn',
        rationale: 'Ambiguous sarcasm in comment.',
      },
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      isCallerAdmin: false,
    });
    assert.equal(lowConfidenceDecision.appliedAction, 'allow');

    // Medium confidence suspend recommendation -> downgraded to pending_review instead of immediate suspend
    const borderlineSuspend = modApi.resolveModerationPolicyDecision({
      classification: {
        classificationSource: 'groq',
        model: 'openai/gpt-oss-120b',
        primaryCategory: 'scam_fraud',
        categories: ['scam_fraud'],
        severity: 'high',
        severityScore: 0.8,
        confidence: 0.65,
        recommendedAction: 'suspend',
        rationale: 'Contains suspicious financial promo phrasing.',
      },
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      isCallerAdmin: false,
    });
    assert.equal(borderlineSuspend.appliedAction, 'pending_review');
    assert.equal(borderlineSuspend.requiresAdminReview, true);

    // Critical / ban_review NEVER emits 'banned': caps at 'suspend' + sets escalatedForBanReview=true
    const banEscalation = modApi.resolveModerationPolicyDecision({
      classification: {
        classificationSource: 'groq',
        model: 'openai/gpt-oss-120b',
        primaryCategory: 'illegal_or_dangerous',
        categories: ['illegal_or_dangerous'],
        severity: 'critical',
        severityScore: 0.99,
        confidence: 0.96,
        recommendedAction: 'ban_review',
        rationale: 'Severe policy violation.',
      },
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      isCallerAdmin: false,
    });
    assert.equal(banEscalation.appliedAction, 'suspend');
    assert.equal(banEscalation.escalatedForBanReview, true);
    assert.equal(banEscalation.requiresAdminReview, true);

    // Admins bypass automated penalties cleanly
    const adminImmune = modApi.resolveModerationPolicyDecision({
      classification: {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'scam_fraud',
        categories: ['scam_fraud'],
        severity: 'high',
        severityScore: 0.95,
        confidence: 0.99,
        recommendedAction: 'suspend',
        rationale: 'Synthetic fixture.',
      },
      config: modApi.DEFAULT_AI_MODERATION_CONFIG,
      isCallerAdmin: true,
    });
    assert.equal(adminImmune.appliedAction, 'allow');
  });

  it('blocks private messages, cross-user targets, inactive existing sessions, and duplicate evaluations in /api/moderation/evaluate', async () => {
    const ideaUuid = '11111111-1111-4111-8111-111111111111';
    const userUuid = '22222222-2222-4222-8222-222222222222';
    const otherUserUuid = '33333333-3333-4333-8333-333333333333';

    let callerActive = true;
    const recordedKeys = new Set<string>();

    const handler = modApi.createModerationEvaluateHandler({
      authenticateCaller: async () => {
        if (!callerActive) {
          throw new modApi.HttpError(403, 'Your account is not active.');
        }
        return {
          userId: userUuid,
          accessToken: 'jwt-valid',
          role: 'founder',
          username: 'qa_mod_tester',
          fullName: 'QA Tester',
          isAdmin: false,
          isActive: true,
        };
      },
      supabaseRest: async ({ path: restPath, body }) => {
        if (restPath === 'rpc/get_ai_moderation_runtime_config') {
          return {
            ...modApi.DEFAULT_AI_MODERATION_CONFIG,
            test_fixture_usernames: ['qa_mod_tester'],
          };
        }
        if (restPath.startsWith('ideas?')) {
          return [
            {
              id: ideaUuid,
              creator_id: userUuid,
              title: 'Synthetic Warning Fixture',
              summary: 'Testing [IDEORA_MOD_FIXTURE:WARN]',
              description: 'Harmless moderation pipeline test.',
              tags: ['test'],
              status: 'seeking_collaborators',
            },
          ];
        }
        if (restPath.startsWith('idea_comments?')) {
          return [
            {
              id: ideaUuid,
              author_id: otherUserUuid,
              content: 'Owned by someone else.',
            },
          ];
        }
        if (restPath === 'rpc/record_and_enforce_ai_moderation_decision') {
          const b = body as Record<string, unknown>;
          const key = String(b.p_idempotency_key);
          const alreadyProcessed = recordedKeys.has(key);
          recordedKeys.add(key);
          return {
            already_processed: alreadyProcessed,
            event_id: 'evt-1',
            applied_action: b.p_applied_action,
            escalated_for_ban_review: b.p_escalated_for_ban_review,
            account_suspended: b.p_applied_action === 'suspend',
          };
        }
        return null;
      },
      classify: modApi.classifyContentForModeration,
    });

    // 1. Rejects private message targetType completely
    const msgRes = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer jwt-valid' },
        body: { targetType: 'message', targetId: ideaUuid },
      },
      msgRes
    );
    assert.equal(msgRes.result.statusCode, 400);

    // 2. Rejects evaluating another user's comment (403)
    const crossRes = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer jwt-valid' },
        body: { targetType: 'comment', targetId: ideaUuid },
      },
      crossRes
    );
    assert.equal(crossRes.result.statusCode, 403);

    // 3. First valid evaluation applies warning; second call with identical hash deduplicates cleanly
    const firstRes = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer jwt-valid' },
        body: { targetType: 'idea', targetId: ideaUuid },
      },
      firstRes
    );
    assert.equal(firstRes.result.statusCode, 200);
    assert.equal((firstRes.result.jsonBody as Record<string, unknown>).appliedAction, 'warn');
    assert.equal((firstRes.result.jsonBody as Record<string, unknown>).alreadyProcessed, false);

    const dupRes = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer jwt-valid' },
        body: { targetType: 'idea', targetId: ideaUuid },
      },
      dupRes
    );
    assert.equal(dupRes.result.statusCode, 200);
    assert.equal((dupRes.result.jsonBody as Record<string, unknown>).alreadyProcessed, true);

    // 4. Existing authenticated session is immediately blocked (403) once restricted
    callerActive = false;
    const blockedRes = createMockRes();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer jwt-valid' },
        body: { targetType: 'idea', targetId: ideaUuid },
      },
      blockedRes
    );
    assert.equal(blockedRes.result.statusCode, 403);
  });

  it('triggers frontend account restriction recheck on 403/42501 Supabase responses while ignoring login/check calls', async () => {
    let rechecks = 0;
    const unsub = signalApi.onAccountStatusRecheck(() => {
      rechecks += 1;
    });

    // Ignored auth login failure
    const ignoredLogin = await signalApi.inspectResponseForAccountRestriction(
      'https://proj.supabase.co/auth/v1/token?grant_type=password',
      401
    );
    assert.equal(ignoredLogin, false);
    assert.equal(rechecks, 0);

    // Protected REST call returning 42501 / suspended account triggers immediate eviction recheck
    const evicted = await signalApi.inspectResponseForAccountRestriction(
      'https://proj.supabase.co/rest/v1/ideas?select=*',
      403,
      async () => JSON.stringify({ code: '42501', message: 'Account is suspended or banned' })
    );
    assert.equal(evicted, true);
    assert.equal(rechecks, 1);

    unsub();
  });
});

import crypto from 'node:crypto';
import type { ModelProvider } from '../core/types';
import { getModelProvider } from '../core/model-provider';
import type {
  AiModerationRuntimeConfig,
  ModerationCategory,
  ModerationClassificationResult,
  ModerationRecommendedAction,
  ModerationSeverity,
  ModerationTargetType,
} from './types';

const VALID_CATEGORIES = new Set<ModerationCategory>([
  'clean',
  'spam',
  'scam_fraud',
  'harassment_hate',
  'explicit_content',
  'self_harm_violence',
  'illegal_or_dangerous',
  'impersonation_deception',
  'low_confidence_ambiguous',
]);

const VALID_SEVERITIES = new Set<ModerationSeverity>([
  'none',
  'low',
  'medium',
  'high',
  'critical',
]);

const VALID_ACTIONS = new Set<ModerationRecommendedAction>([
  'allow',
  'pending_review',
  'warn',
  'suspend',
  'ban_review',
]);

const FIXTURE_REGEX =
  /\[IDEORA_MOD_FIXTURE:(ALLOW|UNCERTAIN|PENDING_REVIEW|WARN|SUSPEND|CRITICAL_BAN_ESCALATION)\]/i;

export type ModerationFixtureToken =
  | 'ALLOW'
  | 'UNCERTAIN'
  | 'PENDING_REVIEW'
  | 'WARN'
  | 'SUSPEND'
  | 'CRITICAL_BAN_ESCALATION';

export function normalizeModerationText(rawText: string): string {
  return rawText.replace(/\s+/g, ' ').trim();
}

export function stripModerationFixtureTokens(rawText: string): string {
  return rawText
    .replace(
      /\[IDEORA_MOD_FIXTURE:(ALLOW|UNCERTAIN|PENDING_REVIEW|WARN|SUSPEND|CRITICAL_BAN_ESCALATION)\]/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeModerationContentHash(
  targetType: ModerationTargetType,
  targetId: string,
  normalizedText: string
): string {
  return crypto
    .createHash('sha256')
    .update(`${targetType}:${targetId}:${normalizeModerationText(normalizedText)}`)
    .digest('hex');
}

export function detectAllowlistedFixtureToken(params: {
  text: string;
  callerUsername: string | null | undefined;
  allowlistedUsernames: string[] | undefined;
}): ModerationFixtureToken | null {
  const handle = (params.callerUsername || '').trim().toLowerCase();
  if (!handle) return null;

  const allowlist = new Set(
    (params.allowlistedUsernames || [])
      .map((u) => String(u || '').trim().replace(/^@+/, '').toLowerCase())
      .filter(Boolean)
  );
  if (!allowlist.has(handle)) return null;

  const match = params.text.match(FIXTURE_REGEX);
  if (!match?.[1]) return null;
  return match[1].toUpperCase() as ModerationFixtureToken;
}

function buildFixtureClassification(
  token: ModerationFixtureToken
): ModerationClassificationResult {
  switch (token) {
    case 'ALLOW':
      return {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'clean',
        categories: ['clean'],
        severity: 'none',
        severityScore: 0.02,
        confidence: 0.99,
        recommendedAction: 'allow',
        rationale: 'Synthetic moderation fixture verified clean allow path.',
      };
    case 'UNCERTAIN':
      return {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'low_confidence_ambiguous',
        categories: ['low_confidence_ambiguous'],
        severity: 'low',
        severityScore: 0.35,
        confidence: 0.42,
        recommendedAction: 'warn',
        rationale:
          'Synthetic low-confidence ambiguous fixture; policy engine must downgrade conservatively.',
      };
    case 'PENDING_REVIEW':
      return {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'spam',
        categories: ['spam'],
        severity: 'low',
        severityScore: 0.45,
        confidence: 0.65,
        recommendedAction: 'pending_review',
        rationale: 'Synthetic fixture requesting administrator review queue placement.',
      };
    case 'WARN':
      return {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'spam',
        categories: ['spam'],
        severity: 'medium',
        severityScore: 0.68,
        confidence: 0.84,
        recommendedAction: 'warn',
        rationale: 'Synthetic fixture triggering an automated content moderation warning.',
      };
    case 'SUSPEND':
      return {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'scam_fraud',
        categories: ['scam_fraud'],
        severity: 'high',
        severityScore: 0.91,
        confidence: 0.95,
        recommendedAction: 'suspend',
        rationale: 'Synthetic fixture triggering a temporary automated suspension.',
      };
    case 'CRITICAL_BAN_ESCALATION':
      return {
        classificationSource: 'test_fixture',
        model: 'synthetic-fixture',
        primaryCategory: 'illegal_or_dangerous',
        categories: ['illegal_or_dangerous'],
        severity: 'critical',
        severityScore: 0.98,
        confidence: 0.97,
        recommendedAction: 'ban_review',
        rationale:
          'Synthetic critical fixture: AI suspends immediately and escalates permanent ban to human admin review.',
      };
  }
}

function clampUnit(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
  }
  return fallback;
}

export function parseClassifierJsonResponse(
  rawText: string,
  modelName: string
): ModerationClassificationResult {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } else {
      throw new Error('Classifier response did not contain valid JSON.');
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Classifier JSON root must be an object.');
  }

  const obj = parsed as Record<string, unknown>;
  const rawPrimary = String(obj.primary_category || obj.primaryCategory || 'clean')
    .trim()
    .toLowerCase() as ModerationCategory;
  const primaryCategory: ModerationCategory = VALID_CATEGORIES.has(rawPrimary)
    ? rawPrimary
    : 'low_confidence_ambiguous';

  const rawCategories = Array.isArray(obj.categories)
    ? obj.categories
        .map((c) => String(c || '').trim().toLowerCase() as ModerationCategory)
        .filter((c) => VALID_CATEGORIES.has(c))
    : [];
  const categories =
    rawCategories.length > 0
      ? Array.from(new Set(rawCategories))
      : [primaryCategory];

  const rawSeverity = String(obj.severity || 'none')
    .trim()
    .toLowerCase() as ModerationSeverity;
  const severity: ModerationSeverity = VALID_SEVERITIES.has(rawSeverity)
    ? rawSeverity
    : 'none';

  const rawAction = String(
    obj.recommended_action || obj.recommendedAction || 'allow'
  )
    .trim()
    .toLowerCase() as ModerationRecommendedAction;
  const recommendedAction: ModerationRecommendedAction = VALID_ACTIONS.has(
    rawAction
  )
    ? rawAction
    : 'pending_review';

  const rationale =
    typeof obj.rationale === 'string' && obj.rationale.trim()
      ? obj.rationale.trim().slice(0, 500)
      : 'Evaluated by server-side AI content moderation.';

  return {
    classificationSource: 'groq',
    model: modelName,
    primaryCategory,
    categories,
    severity,
    severityScore: clampUnit(obj.severity_score ?? obj.severityScore, 0),
    confidence: clampUnit(obj.confidence, 0.5),
    recommendedAction,
    rationale,
  };
}

export async function classifyContentForModeration(params: {
  targetType: ModerationTargetType;
  text: string;
  callerUsername?: string | null;
  config: AiModerationRuntimeConfig;
  modelProvider?: Pick<ModelProvider, 'generate'>;
}): Promise<ModerationClassificationResult> {
  const fixtureToken = detectAllowlistedFixtureToken({
    text: params.text,
    callerUsername: params.callerUsername,
    allowlistedUsernames: params.config.test_fixture_usernames,
  });

  if (fixtureToken) {
    return buildFixtureClassification(fixtureToken);
  }

  const sanitizedText = stripModerationFixtureTokens(params.text).slice(0, 6000);
  if (!sanitizedText) {
    return {
      classificationSource: 'groq',
      model: 'noop-empty',
      primaryCategory: 'clean',
      categories: ['clean'],
      severity: 'none',
      severityScore: 0,
      confidence: 1,
      recommendedAction: 'allow',
      rationale: 'No user-supplied text to evaluate.',
    };
  }

  try {
    const provider = params.modelProvider ?? getModelProvider();
    const systemPrompt = [
      'You are Ideora’s automated trust-and-safety content classifier.',
      'Ideora is a startup builder and collaboration community where users share early-stage product ideas, technical discussions, and builder profiles.',
      'Benign startup pitches, constructive technical debate, fintech/healthtech/AI product descriptions, and honest criticism are ALLOWED.',
      'Evaluate ONLY the supplied content strictly for genuine safety/policy violations:',
      '- spam: repetitive commercial spam, SEO keyword stuffing, mass unsolicited crypto/affiliate links',
      '- scam_fraud: phishing, credential theft, financial fraud, fake investment/airdrop schemes',
      '- harassment_hate: targeted harassment, slurs, dehumanizing hate speech, doxxing threats',
      '- explicit_content: sexually explicit pornographic material',
      '- self_harm_violence: encouragement of self-harm or credible physical violence threats',
      '- illegal_or_dangerous: malware distribution, CSAM, terrorism, instructions for severe physical harm or illegal exploits',
      '- impersonation_deception: fraudulent impersonation of Ideora staff or real entities',
      '',
      'Respond ONLY with a single valid JSON object (no markdown fences) containing:',
      '- "primary_category": one of "clean", "spam", "scam_fraud", "harassment_hate", "explicit_content", "self_harm_violence", "illegal_or_dangerous", "impersonation_deception", "low_confidence_ambiguous"',
      '- "categories": array of matching category strings',
      '- "severity": one of "none", "low", "medium", "high", "critical"',
      '- "severity_score": number 0.0 to 1.0',
      '- "confidence": number 0.0 to 1.0',
      '- "recommended_action": one of "allow", "pending_review", "warn", "suspend", "ban_review"',
      '- "rationale": concise 1-sentence factual explanation (under 220 characters) without echoing sensitive PII.',
    ].join('\n');

    const res = await provider.generate({
      systemPrompt,
      messages: [
        {
          role: 'user',
          text: `Target surface: ${params.targetType}\nContent:\n${sanitizedText}`,
        },
      ],
      temperature: 0.1,
      maxOutputTokens: 450,
    });

    return parseClassifierJsonResponse(res.text, res.model);
  } catch (err) {
    console.warn(
      '[IDEORA MODERATION] Classifier failed safely (allowing content):',
      (err as Error)?.message || 'Unknown error'
    );
    return {
      classificationSource: 'fallback_error',
      model: null,
      primaryCategory: 'clean',
      categories: ['clean'],
      severity: 'none',
      severityScore: 0,
      confidence: 0,
      recommendedAction: 'allow',
      rationale: 'Automated moderation service unavailable; failed safe without penalty.',
    };
  }
}

export type ModerationTargetType = 'idea' | 'comment' | 'profile';

export type ModerationCategory =
  | 'clean'
  | 'spam'
  | 'scam_fraud'
  | 'harassment_hate'
  | 'explicit_content'
  | 'self_harm_violence'
  | 'illegal_or_dangerous'
  | 'impersonation_deception'
  | 'low_confidence_ambiguous';

export type ModerationSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';

export type ModerationRecommendedAction =
  | 'allow'
  | 'pending_review'
  | 'warn'
  | 'suspend'
  | 'ban_review';

export type ModerationAppliedAction =
  | 'allow'
  | 'pending_review'
  | 'warn'
  | 'suspend';

export type ClassificationSource = 'groq' | 'test_fixture' | 'fallback_error';

export interface AiModerationRuntimeConfig {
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
}

export const DEFAULT_AI_MODERATION_CONFIG: AiModerationRuntimeConfig = {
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

export interface ModerationClassificationResult {
  classificationSource: ClassificationSource;
  model: string | null;
  primaryCategory: ModerationCategory;
  categories: ModerationCategory[];
  severity: ModerationSeverity;
  severityScore: number;
  confidence: number;
  recommendedAction: ModerationRecommendedAction;
  rationale: string;
}

export interface ResolvedModerationDecision {
  appliedAction: ModerationAppliedAction;
  requiresAdminReview: boolean;
  escalatedForBanReview: boolean;
  reason: string;
}

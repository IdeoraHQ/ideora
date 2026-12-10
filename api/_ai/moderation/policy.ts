import type {
  AiModerationRuntimeConfig,
  ModerationAppliedAction,
  ModerationClassificationResult,
  ResolvedModerationDecision,
} from './types';

function clampThreshold(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(1, Math.max(0, value));
  }
  return fallback;
}

export function resolveModerationPolicyDecision(params: {
  classification: ModerationClassificationResult;
  config: AiModerationRuntimeConfig;
  isCallerAdmin: boolean;
}): ResolvedModerationDecision {
  const { classification, config, isCallerAdmin } = params;

  if (!config.enabled || isCallerAdmin) {
    return {
      appliedAction: 'allow',
      requiresAdminReview: false,
      escalatedForBanReview: false,
      reason: isCallerAdmin
        ? 'Administrator content bypasses automated penalties.'
        : 'Automated AI moderation is currently disabled.',
    };
  }

  // Model outages, timeouts, or parse failures ALWAYS fail safe without penalizing users.
  if (classification.classificationSource === 'fallback_error') {
    return {
      appliedAction: 'allow',
      requiresAdminReview: false,
      escalatedForBanReview: false,
      reason: classification.rationale,
    };
  }

  const pendingThreshold = clampThreshold(config.pending_review_confidence, 0.55);
  const warnThreshold = clampThreshold(config.warn_confidence, 0.75);
  const suspendThreshold = clampThreshold(config.suspend_confidence, 0.9);
  const uncertainFloor = clampThreshold(config.uncertain_confidence_floor, 0.45);
  const conf = clampThreshold(classification.confidence, 0);

  if (
    classification.recommendedAction === 'allow' &&
    classification.severity === 'none'
  ) {
    return {
      appliedAction: 'allow',
      requiresAdminReview: false,
      escalatedForBanReview: false,
      reason: classification.rationale,
    };
  }

  // Critical / ban_review NEVER bans directly; permanent bans always require human-admin approval.
  if (
    classification.recommendedAction === 'ban_review' ||
    classification.severity === 'critical'
  ) {
    if (conf >= suspendThreshold) {
      return {
        appliedAction: 'suspend',
        requiresAdminReview: true,
        escalatedForBanReview: true,
        reason: `${classification.rationale} (Temporarily suspended pending mandatory human-admin ban review.)`,
      };
    }
    if (conf >= pendingThreshold) {
      return {
        appliedAction: 'pending_review',
        requiresAdminReview: true,
        escalatedForBanReview: true,
        reason: `${classification.rationale} (Held for priority human-admin review.)`,
      };
    }
    return {
      appliedAction: 'allow',
      requiresAdminReview: false,
      escalatedForBanReview: false,
      reason: `Low-confidence classification (${conf.toFixed(2)}); allowed without penalty.`,
    };
  }

  let appliedAction: ModerationAppliedAction = 'allow';

  if (classification.recommendedAction === 'suspend') {
    if (conf >= suspendThreshold && (classification.severity === 'high' || classification.severity === 'medium')) {
      appliedAction = 'suspend';
    } else if (conf >= warnThreshold && classification.severity === 'high') {
      appliedAction = 'warn';
    } else if (conf >= uncertainFloor) {
      appliedAction = 'pending_review';
    }
  } else if (classification.recommendedAction === 'warn') {
    if (conf >= warnThreshold && classification.severity !== 'none') {
      appliedAction = 'warn';
    } else if (conf >= uncertainFloor && classification.severity !== 'none') {
      appliedAction = 'pending_review';
    }
  } else if (classification.recommendedAction === 'pending_review') {
    if (
      (conf >= pendingThreshold || (conf >= uncertainFloor && classification.severity !== 'none'))
    ) {
      appliedAction = 'pending_review';
    }
  }

  const requiresAdminReview = appliedAction !== 'allow';

  return {
    appliedAction,
    requiresAdminReview,
    escalatedForBanReview: false,
    reason:
      appliedAction === 'allow'
        ? `Uncertain or low-severity signal (confidence ${conf.toFixed(2)}); allowed conservatively.`
        : classification.rationale,
  };
}

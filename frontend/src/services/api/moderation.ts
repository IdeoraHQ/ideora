import { supabase } from '@/services/supabase/client';
import { signalAccountStatusRecheck } from '@/utils/restrictionSignal';
import type { ModerationAppealTargetType } from '@/types';

export type ModerationEvaluationTargetType = 'idea' | 'comment' | 'profile';

export interface ModerationEvaluationResult {
  evaluated: boolean;
  alreadyProcessed?: boolean;
  eventId?: string | null;
  appliedAction: 'allow' | 'pending_review' | 'warn' | 'suspend';
  primaryCategory?: string;
  severity?: string;
  confidence?: number;
  escalatedForBanReview?: boolean;
  warnStrikeEscalated?: boolean;
  accountSuspended?: boolean;
  reason?: string;
  skippedReason?: string;
}

/**
 * Evaluate persisted user-generated content (idea, comment, or profile) through
 * the server-side Groq moderation endpoint. Fails open cleanly if the API
 * route is unavailable in static dev so normal workflows are never disrupted.
 */
export async function evaluateContentModeration(
  targetType: ModerationEvaluationTargetType,
  targetId: string
): Promise<ModerationEvaluationResult | null> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      return null;
    }

    const res = await fetch('/api/moderation/evaluate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ targetType, targetId }),
    });

    if (res.status === 401 || res.status === 403) {
      signalAccountStatusRecheck();
      return null;
    }

    if (!res.ok) {
      return null;
    }

    const payload = (await res.json().catch(() => null)) as
      | ModerationEvaluationResult
      | null;

    if (payload?.accountSuspended) {
      signalAccountStatusRecheck();
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Submit an appeal against an automated or manual moderation decision on a
 * warning, idea, comment, or profile.
 */
export async function submitModerationAppeal(params: {
  targetType: ModerationAppealTargetType;
  targetId: string;
  appealReason: string;
  moderationEventId?: string | null;
}): Promise<{ data: Record<string, unknown> | null; error: Error | null }> {
  try {
    const cleanReason = params.appealReason.trim();
    if (cleanReason.length < 20 || cleanReason.length > 2000) {
      throw new Error(
        'Please provide between 20 and 2000 characters explaining your moderation appeal.'
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.rpc as any)('submit_moderation_appeal', {
      p_target_type: params.targetType,
      p_target_id: params.targetId,
      p_appeal_reason: cleanReason,
      p_moderation_event_id: params.moderationEventId ?? null,
    });

    if (error) throw error;
    return { data: (data as Record<string, unknown>) || null, error: null };
  } catch (err) {
    return { data: null, error: err as Error };
  }
}

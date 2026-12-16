import {
  renderOutboxEmail,
  type OutboxEmailRecord,
  type RenderedEmailContent,
} from './templates.ts';
import {
  buildOneClickUnsubscribeUrl,
  signAnnouncementUnsubscribeToken,
} from './unsubscribe.ts';

export const DEFAULT_FROM_EMAIL = 'Ideora <hello@ideorahq.top>';
export const DEFAULT_APP_BASE_URL = 'https://ideorahq.top';
export const BACKOFF_SCHEDULE_SECONDS = [60, 300, 900, 3600, 14400] as const;

export interface ResendSendRequest {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  headers?: Record<string, string>;
}

export interface ResendSendResponse {
  ok: boolean;
  status: number;
  messageId?: string;
  error?: string;
  retryAfterSeconds?: number;
}

export type CompleteOutboxOutcome = 'sent' | 'retry' | 'failed' | 'cancelled';

export interface CompleteOutboxInput {
  id: string;
  lockToken: string;
  outcome: CompleteOutboxOutcome;
  providerMessageId?: string | null;
  httpStatus?: number | null;
  error?: string | null;
  retryDelaySeconds?: number | null;
}

export interface WorkerDependencies {
  claimBatch: (batchSize: number, staleLockSeconds: number) => Promise<OutboxEmailRecord[]>;
  completeItem: (input: CompleteOutboxInput) => Promise<boolean>;
  sendViaResend: (req: ResendSendRequest) => Promise<ResendSendResponse>;
  fromEmail: string;
  appBaseUrl: string;
  batchSize?: number;
  staleLockSeconds?: number;
  unsubscribeSigningMaterial?: string | null;
}

export interface WorkerRunSummary {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  results: Array<{
    id: string;
    event_type: string;
    outcome: CompleteOutboxOutcome;
    http_status: number | null;
    provider_message_id: string | null;
    error: string | null;
  }>;
}

export function constantTimeEquals(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0 && a.length > 0;
}

export function isAuthorizedWorkerRequest(
  headers: Headers,
  secrets: {
    workerSecret?: string;
    serviceRoleKey?: string;
  }
): boolean {
  const headerSecret = (headers.get('x-email-worker-secret') || '').trim();
  const authHeader = (headers.get('authorization') || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';

  if (secrets.workerSecret && headerSecret) {
    if (constantTimeEquals(headerSecret, secrets.workerSecret)) return true;
  }
  if (secrets.workerSecret && bearerToken) {
    if (constantTimeEquals(bearerToken, secrets.workerSecret)) return true;
  }
  if (secrets.serviceRoleKey && bearerToken) {
    if (constantTimeEquals(bearerToken, secrets.serviceRoleKey)) return true;
  }

  return false;
}

export async function verifyStrictMfaAdminJwt(params: {
  supabaseUrl: string;
  anonKey: string;
  authorizationHeader: string | null;
  fetchFn?: typeof fetch;
}): Promise<boolean> {
  const authHeader = (params.authorizationHeader || '').trim();
  const token = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  if (!token || !params.supabaseUrl || !params.anonKey) {
    return false;
  }

  const doFetch = params.fetchFn ?? fetch;
  const baseUrl = params.supabaseUrl.replace(/\/+$/, '');

  try {
    const userRes = await doFetch(`${baseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: params.anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!userRes.ok) {
      return false;
    }

    const rpcRes = await doFetch(`${baseUrl}/rest/v1/rpc/is_strict_mfa_admin`, {
      method: 'POST',
      headers: {
        apikey: params.anonKey,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    if (!rpcRes.ok) {
      return false;
    }

    const result = await rpcRes.json().catch(() => false);
    return result === true;
  } catch {
    return false;
  }
}

export function computeRetryDelaySeconds(
  attemptCount: number,
  retryAfterSeconds?: number
): number {
  if (
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return Math.min(Math.max(Math.ceil(retryAfterSeconds), 15), 86400);
  }
  const idx = Math.min(
    Math.max(attemptCount - 1, 0),
    BACKOFF_SCHEDULE_SECONDS.length - 1
  );
  return BACKOFF_SCHEDULE_SECONDS[idx];
}

export function classifyResendFailure(
  status: number,
  attemptCount: number,
  maxAttempts: number,
  retryAfterSeconds?: number
): { outcome: 'retry' | 'failed'; retryDelaySeconds: number | null } {
  // Retry transient network failures, rate limits, idempotency conflicts, 5xx,
  // and 401/403 (so temporary API key rotation issues are never permanently dropped).
  const isRetryableStatus =
    status === 0 ||
    status === 401 ||
    status === 403 ||
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status >= 500;

  if (isRetryableStatus && attemptCount < maxAttempts) {
    return {
      outcome: 'retry',
      retryDelaySeconds: computeRetryDelaySeconds(attemptCount, retryAfterSeconds),
    };
  }

  return {
    outcome: 'failed',
    retryDelaySeconds: null,
  };
}

export function parseRetryAfterHeader(rawHeader: string | null): number | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedMs)) {
    const diffSecs = Math.ceil((parsedMs - Date.now()) / 1000);
    return diffSecs > 0 ? diffSecs : 15;
  }
  return undefined;
}

export async function runEmailOutboxWorker(
  deps: WorkerDependencies
): Promise<WorkerRunSummary> {
  const batchSize = deps.batchSize ?? 25;
  const staleLockSeconds = deps.staleLockSeconds ?? 300;
  const claimed = await deps.claimBatch(batchSize, staleLockSeconds);

  const summary: WorkerRunSummary = {
    claimed: claimed.length,
    sent: 0,
    retried: 0,
    failed: 0,
    results: [],
  };

  for (const item of claimed) {
    let rendered: RenderedEmailContent;
    let resendHeaders: Record<string, string> | undefined;
    try {
      let unsubscribeUrl: string | undefined;
      if (
        deps.unsubscribeSigningMaterial &&
        item.recipient_user_id &&
        item.category === 'activity' &&
        (item.event_type === 'platform_announcement' ||
          item.event_type === 'admin_direct_message' ||
          item.event_type === 'profile_completion_nudge')
      ) {
        const token = await signAnnouncementUnsubscribeToken(
          item.recipient_user_id,
          deps.unsubscribeSigningMaterial
        );
        unsubscribeUrl = buildOneClickUnsubscribeUrl(
          deps.appBaseUrl || DEFAULT_APP_BASE_URL,
          item.recipient_user_id,
          token
        );
        resendHeaders = {
          'List-Unsubscribe': `<${unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        };
      }
      rendered = renderOutboxEmail(item, deps.appBaseUrl || DEFAULT_APP_BASE_URL, {
        unsubscribeUrl,
      });
    } catch (renderErr) {
      const msg = (renderErr as Error)?.message || 'Template render failed';
      await deps.completeItem({
        id: item.id,
        lockToken: item.lock_token,
        outcome: 'failed',
        httpStatus: null,
        error: msg,
        retryDelaySeconds: null,
      });
      summary.failed += 1;
      summary.results.push({
        id: item.id,
        event_type: item.event_type,
        outcome: 'failed',
        http_status: null,
        provider_message_id: null,
        error: msg,
      });
      continue;
    }

    try {
      const providerRes = await deps.sendViaResend({
        from: deps.fromEmail || DEFAULT_FROM_EMAIL,
        to: [item.recipient_email],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotencyKey: item.provider_idempotency_key || item.idempotency_key,
        ...(resendHeaders ? { headers: resendHeaders } : {}),
      });

      if (providerRes.ok) {
        await deps.completeItem({
          id: item.id,
          lockToken: item.lock_token,
          outcome: 'sent',
          providerMessageId: providerRes.messageId ?? null,
          httpStatus: providerRes.status,
          error: null,
          retryDelaySeconds: null,
        });
        summary.sent += 1;
        summary.results.push({
          id: item.id,
          event_type: item.event_type,
          outcome: 'sent',
          http_status: providerRes.status,
          provider_message_id: providerRes.messageId ?? null,
          error: null,
        });
      } else {
        const classification = classifyResendFailure(
          providerRes.status,
          item.attempt_count,
          item.max_attempts,
          providerRes.retryAfterSeconds
        );
        const errMessage =
          providerRes.error || `Resend returned HTTP ${providerRes.status}`;

        await deps.completeItem({
          id: item.id,
          lockToken: item.lock_token,
          outcome: classification.outcome,
          httpStatus: providerRes.status,
          error: errMessage,
          retryDelaySeconds: classification.retryDelaySeconds,
        });

        if (classification.outcome === 'retry') {
          summary.retried += 1;
        } else {
          summary.failed += 1;
        }

        summary.results.push({
          id: item.id,
          event_type: item.event_type,
          outcome: classification.outcome,
          http_status: providerRes.status,
          provider_message_id: null,
          error: errMessage,
        });
      }
    } catch (networkErr) {
      const errMessage = (networkErr as Error)?.message || 'Resend network error';
      const classification = classifyResendFailure(
        0,
        item.attempt_count,
        item.max_attempts
      );

      await deps.completeItem({
        id: item.id,
        lockToken: item.lock_token,
        outcome: classification.outcome,
        httpStatus: 0,
        error: errMessage,
        retryDelaySeconds: classification.retryDelaySeconds,
      });

      if (classification.outcome === 'retry') {
        summary.retried += 1;
      } else {
        summary.failed += 1;
      }

      summary.results.push({
        id: item.id,
        event_type: item.event_type,
        outcome: classification.outcome,
        http_status: 0,
        provider_message_id: null,
        error: errMessage,
      });
    }
  }

  return summary;
}

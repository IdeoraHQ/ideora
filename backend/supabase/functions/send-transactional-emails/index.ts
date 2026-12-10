import {
  DEFAULT_APP_BASE_URL,
  DEFAULT_FROM_EMAIL,
  isAuthorizedWorkerRequest,
  parseRetryAfterHeader,
  runEmailOutboxWorker,
  type CompleteOutboxInput,
  type ResendSendRequest,
  type ResendSendResponse,
} from './worker.ts';
import type { OutboxEmailRecord } from './templates.ts';

declare const Deno: {
  env: { get: (key: string) => string | undefined };
  serve: (handler: (req: Request) => Promise<Response> | Response) => void;
};

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
};

function getRequiredEnv(name: string): string {
  const val = (Deno.env.get(name) || '').trim();
  if (!val) {
    throw new Error(`Missing required Edge Function secret: ${name}`);
  }
  return val;
}

async function postSupabaseRpc<T>(
  supabaseUrl: string,
  serviceRoleKey: string,
  fnName: string,
  args: Record<string, unknown>
): Promise<T> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(
      `Supabase RPC ${fnName} failed (${res.status}): ${bodyText.slice(0, 300)}`
    );
  }

  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

async function sendEmailViaResend(
  resendApiKey: string,
  req: ResendSendRequest
): Promise<ResendSendResponse> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': req.idempotencyKey,
    },
    body: JSON.stringify({
      from: req.from,
      to: req.to,
      subject: req.subject,
      html: req.html,
      text: req.text,
    }),
  });

  const retryAfterSeconds = parseRetryAfterHeader(res.headers.get('retry-after'));
  const rawBody = await res.text().catch(() => '');
  let parsed: { id?: string; message?: string; error?: string } = {};
  if (rawBody) {
    try {
      parsed = JSON.parse(rawBody) as { id?: string; message?: string; error?: string };
    } catch {
      parsed = { message: rawBody.slice(0, 240) };
    }
  }

  if (res.ok) {
    return {
      ok: true,
      status: res.status,
      messageId: parsed.id,
    };
  }

  return {
    ok: false,
    status: res.status,
    error: parsed.message || parsed.error || `Resend API error (${res.status})`,
    retryAfterSeconds,
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...JSON_HEADERS, Allow: 'POST' },
    });
  }

  try {
    const workerSecret = (Deno.env.get('EMAIL_WORKER_SECRET') || '').trim();
    const serviceRoleKey = getRequiredEnv('SUPABASE_SERVICE_ROLE_KEY');

    if (
      !isAuthorizedWorkerRequest(req.headers, {
        workerSecret: workerSecret || undefined,
        serviceRoleKey,
      })
    ) {
      return new Response(JSON.stringify({ error: 'Unauthorized worker invocation' }), {
        status: 401,
        headers: JSON_HEADERS,
      });
    }

    const supabaseUrl = getRequiredEnv('SUPABASE_URL').replace(/\/+$/, '');
    const resendApiKey = getRequiredEnv('RESEND_API_KEY');
    const fromEmail = (Deno.env.get('EMAIL_FROM') || DEFAULT_FROM_EMAIL).trim();
    const appBaseUrl = (Deno.env.get('APP_BASE_URL') || DEFAULT_APP_BASE_URL).trim();

    let bodyParams: { batchSize?: number; staleLockSeconds?: number } = {};
    const contentLength = req.headers.get('content-length');
    if (contentLength && contentLength !== '0') {
      try {
        bodyParams = (await req.json()) as {
          batchSize?: number;
          staleLockSeconds?: number;
        };
      } catch {
        bodyParams = {};
      }
    }

    const batchSize =
      typeof bodyParams.batchSize === 'number' && Number.isFinite(bodyParams.batchSize)
        ? Math.min(Math.max(Math.floor(bodyParams.batchSize), 1), 100)
        : 25;
    const staleLockSeconds =
      typeof bodyParams.staleLockSeconds === 'number' &&
      Number.isFinite(bodyParams.staleLockSeconds)
        ? Math.min(Math.max(Math.floor(bodyParams.staleLockSeconds), 60), 3600)
        : 300;

    const summary = await runEmailOutboxWorker({
      batchSize,
      staleLockSeconds,
      fromEmail,
      appBaseUrl,
      claimBatch: async (limit, staleSecs) => {
        const rows = await postSupabaseRpc<OutboxEmailRecord[]>(
          supabaseUrl,
          serviceRoleKey,
          'claim_email_outbox_batch',
          {
            p_batch_size: limit,
            p_stale_lock_seconds: staleSecs,
          }
        );
        return Array.isArray(rows) ? rows : [];
      },
      completeItem: async (input: CompleteOutboxInput) => {
        const ok = await postSupabaseRpc<boolean>(
          supabaseUrl,
          serviceRoleKey,
          'complete_email_outbox_item',
          {
            p_id: input.id,
            p_lock_token: input.lockToken,
            p_outcome: input.outcome,
            p_provider_message_id: input.providerMessageId ?? null,
            p_http_status: input.httpStatus ?? null,
            p_error: input.error ?? null,
            p_retry_delay_seconds: input.retryDelaySeconds ?? null,
          }
        );
        return Boolean(ok);
      },
      sendViaResend: (sendReq) => sendEmailViaResend(resendApiKey, sendReq),
    });

    return new Response(JSON.stringify({ ok: true, ...summary }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: (err as Error)?.message || 'Internal email worker failure',
      }),
      {
        status: 500,
        headers: JSON_HEADERS,
      }
    );
  }
});

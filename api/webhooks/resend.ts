import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../_ai/core/types';
import { getSupabaseEnv, HttpError } from '../_ai/core/supabase-server';

export const config = {
  api: {
    bodyParser: false,
  },
};

const MAX_SVIX_TOLERANCE_SECONDS = 300;

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (typeof direct === 'string') return direct.trim();
  if (Array.isArray(direct) && typeof direct[0] === 'string') {
    return direct[0].trim();
  }
  return '';
}

export function verifySvixSignature(params: {
  svixId: string;
  svixTimestamp: string;
  svixSignature: string;
  rawBody: string;
  webhookSecret: string;
  nowSeconds?: number;
}): boolean {
  const { svixId, svixTimestamp, svixSignature, rawBody, webhookSecret } = params;
  if (!svixId || !svixTimestamp || !svixSignature || !webhookSecret) {
    return false;
  }

  if (!/^\d+$/.test(svixTimestamp)) {
    return false;
  }
  const tsSeconds = Number.parseInt(svixTimestamp, 10);
  const currentSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(currentSeconds - tsSeconds) > MAX_SVIX_TOLERANCE_SECONDS) {
    return false;
  }

  const secretPart = webhookSecret.startsWith('whsec_')
    ? webhookSecret.slice('whsec_'.length)
    : webhookSecret;
  const secretBytes = Buffer.from(secretPart, 'base64');
  if (secretBytes.length === 0) {
    return false;
  }

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expectedBase64 = createHmac('sha256', secretBytes)
    .update(signedContent)
    .digest('base64');
  const expectedBuf = Buffer.from(expectedBase64, 'utf8');

  const signatures = svixSignature.split(/\s+/).filter(Boolean);
  for (const sigEntry of signatures) {
    const commaIdx = sigEntry.indexOf(',');
    if (commaIdx <= 0) continue;
    const version = sigEntry.slice(0, commaIdx);
    const sigVal = sigEntry.slice(commaIdx + 1);
    if (version !== 'v1' || !sigVal) continue;
    const providedBuf = Buffer.from(sigVal, 'utf8');
    if (
      providedBuf.length === expectedBuf.length &&
      timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return true;
    }
  }

  return false;
}

async function readRawBody(req: ApiRequest): Promise<string> {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');

  const maybeIterable = req as unknown as AsyncIterable<Buffer | string>;
  if (maybeIterable && typeof maybeIterable[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of maybeIterable) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    }
    if (chunks.length > 0) {
      return Buffer.concat(chunks).toString('utf8');
    }
  }

  if (req.body && typeof req.body === 'object') {
    return JSON.stringify(req.body);
  }
  return '';
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const webhookSecret = (process.env.RESEND_WEBHOOK_SECRET || '').trim();
    if (!webhookSecret) {
      throw new HttpError(
        503,
        'Resend webhook receiver is not configured (missing RESEND_WEBHOOK_SECRET).'
      );
    }

    const rawBody = await readRawBody(req);
    const svixId = readHeader(req.headers, 'svix-id');
    const svixTimestamp = readHeader(req.headers, 'svix-timestamp');
    const svixSignature = readHeader(req.headers, 'svix-signature');

    const valid = verifySvixSignature({
      svixId,
      svixTimestamp,
      svixSignature,
      rawBody,
      webhookSecret,
    });

    if (!valid) {
      throw new HttpError(401, 'Invalid webhook signature.');
    }

    let payload: {
      type?: string;
      created_at?: string;
      data?: {
        email_id?: string;
        bounce?: { message?: string };
        failed?: { reason?: string };
      };
    };

    try {
      payload = JSON.parse(rawBody || '{}');
    } catch {
      throw new HttpError(400, 'Malformed webhook JSON payload.');
    }

    const eventType = typeof payload.type === 'string' ? payload.type.trim() : '';
    const emailId =
      typeof payload.data?.email_id === 'string' ? payload.data.email_id.trim() : '';

    if (!eventType || !emailId) {
      return res.status(200).json({ ok: true, ignored: true });
    }

    const { url, serviceRoleKey } = getSupabaseEnv();
    if (!serviceRoleKey) {
      throw new HttpError(500, 'SUPABASE_SERVICE_ROLE_KEY is required.');
    }

    const errMsg =
      payload.data?.bounce?.message || payload.data?.failed?.reason || null;

    const rpcRes = await fetch(`${url}/rest/v1/rpc/record_email_webhook_event`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_provider_message_id: emailId,
        p_event_type: eventType,
        p_occurred_at:
          typeof payload.created_at === 'string' ? payload.created_at : null,
        p_error: errMsg,
      }),
    });

    if (!rpcRes.ok) {
      throw new HttpError(502, 'Failed to persist webhook delivery event.');
    }

    const matched = Boolean(await rpcRes.json().catch(() => false));
    return res.status(200).json({ ok: true, matched, eventType });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return res.status(500).json({
      error: (err as Error)?.message || 'Failed to process Resend webhook.',
    });
  }
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../_ai/core/types';
import { getSupabaseEnv, HttpError } from '../_ai/core/supabase-server';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function deriveUnsubscribeSigningKey(
  explicitSecret?: string | null,
  fallbackSecret?: string | null
): string | null {
  const cleanExplicit = (explicitSecret || '').trim();
  if (cleanExplicit) return cleanExplicit;
  const cleanFallback = (fallbackSecret || '').trim();
  if (cleanFallback) return `ideora-unsubscribe-v1:${cleanFallback}`;
  return null;
}

export function signAnnouncementUnsubscribeHex(
  userId: string,
  signingKey: string
): string {
  const payload = `ideora:unsub:platform_announcements:${userId.trim().toLowerCase()}`;
  return createHmac('sha256', signingKey).update(payload).digest('hex');
}

export function verifyUnsubscribeToken(
  userId: string,
  providedHex: string,
  signingKey: string
): boolean {
  if (!UUID_REGEX.test(userId.trim())) return false;
  const cleanSig = providedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanSig)) return false;

  const expectedHex = signAnnouncementUnsubscribeHex(userId, signingKey);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(cleanSig, 'hex');
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

function getQueryParam(req: ApiRequest, name: string): string {
  const fromQuery = req.query?.[name];
  if (typeof fromQuery === 'string') return fromQuery.trim();
  if (Array.isArray(fromQuery) && typeof fromQuery[0] === 'string') {
    return fromQuery[0].trim();
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'https://ideorahq.top');
      return (parsed.searchParams.get(name) || '').trim();
    } catch {
      return '';
    }
  }
  return '';
}

function renderHtmlResponse(title: string, message: string, success: boolean): string {
  const appUrl = (
    process.env.APP_BASE_URL ||
    process.env.VITE_APP_URL ||
    'https://ideorahq.top'
  ).replace(/\/+$/, '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${title} | Ideora</title>
</head>
<body style="margin:0;padding:32px 16px;background-color:#F8FAFC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#14213D;">
  <div style="max-width:520px;margin:40px auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;padding:32px;box-shadow:0 4px 16px rgba(20,33,61,0.05);">
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:20px;">
      <span style="display:inline-block;width:10px;height:10px;border-radius:999px;background:#2563EB;"></span>
      <span style="font-size:17px;font-weight:700;letter-spacing:-0.02em;color:#14213D;">IDEORA</span>
    </div>
    <h1 style="margin:0 0 12px 0;font-size:21px;line-height:1.3;font-weight:600;color:${success ? '#14213D' : '#B91C1C'};">${title}</h1>
    <p style="margin:0 0 24px 0;font-size:14px;line-height:1.6;color:#475569;">${message}</p>
    <a href="${appUrl}/settings" style="display:inline-block;background:#2563EB;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:11px 20px;border-radius:10px;">
      Manage Notification Preferences
    </a>
  </div>
</body>
</html>`;
}

function sendHtml(res: ApiResponse, statusCode: number, html: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const target = res.status(statusCode);
  if (typeof target.send === 'function') {
    target.send(html);
  } else {
    target.end(html);
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const uid = getQueryParam(req, 'uid');
    const sig = getQueryParam(req, 'sig');

    if (!UUID_REGEX.test(uid)) {
      throw new HttpError(400, 'Invalid unsubscribe account identifier.');
    }

    const { url, serviceRoleKey } = getSupabaseEnv();
    if (!serviceRoleKey) {
      throw new HttpError(500, 'Server configuration error.');
    }

    const signingKey = deriveUnsubscribeSigningKey(
      process.env.UNSUBSCRIBE_SIGNING_SECRET,
      serviceRoleKey
    );
    if (!signingKey || !verifyUnsubscribeToken(uid, sig, signingKey)) {
      throw new HttpError(403, 'Invalid or expired unsubscribe signature.');
    }

    const rpcRes = await fetch(`${url}/rest/v1/rpc/unsubscribe_user_announcement_emails`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_user_id: uid }),
    });

    if (!rpcRes.ok) {
      throw new HttpError(502, 'Unable to update announcement email preferences.');
    }

    if (method === 'POST') {
      return res.status(200).json({ ok: true, unsubscribed: true, category: 'platform_announcements' });
    }

    return sendHtml(
      res,
      200,
      renderHtmlResponse(
        'Unsubscribed from Announcement Emails',
        'You have been unsubscribed from optional Ideora platform announcement emails. Essential account-security and restriction notices will still be delivered when needed. You can update all preferences anytime in Settings.',
        true
      )
    );
  } catch (err) {
    const statusCode = err instanceof HttpError ? err.statusCode : 500;
    const message = (err as Error)?.message || 'Unable to process unsubscribe request.';
    if (method === 'POST') {
      return res.status(statusCode).json({ error: message });
    }
    return sendHtml(res, statusCode, renderHtmlResponse('Unsubscribe Link Invalid', message, false));
  }
}

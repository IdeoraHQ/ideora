import type { ApiRequest, ApiResponse } from '../_ai/core/types';
import {
  extractBearerToken,
  getSupabaseEnv,
  HttpError,
} from '../_ai/core/supabase-server';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { url, anonKey, serviceRoleKey } = getSupabaseEnv();
    if (!serviceRoleKey) {
      throw new HttpError(500, 'SUPABASE_SERVICE_ROLE_KEY is required on the server.');
    }

    const accessToken = extractBearerToken(req);
    if (!accessToken) {
      throw new HttpError(401, 'Authentication required.');
    }

    const userRes = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!userRes.ok) {
      throw new HttpError(401, 'Invalid or expired session.');
    }

    const authUser = (await userRes.json()) as { id?: string; is_anonymous?: boolean };
    if (!authUser?.id || authUser.is_anonymous) {
      throw new HttpError(401, 'Authenticated user required.');
    }

    const adminRes = await fetch(`${url}/rest/v1/rpc/is_strict_mfa_admin`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    if (!adminRes.ok) {
      throw new HttpError(403, 'Unable to verify MFA administrator authorization.');
    }

    const isAdmin = await adminRes.json().catch(() => false);
    if (isAdmin !== true) {
      throw new HttpError(
        403,
        'Unauthorized: Active MFA-verified administrator access required.'
      );
    }

    const body = (typeof req.body === 'string'
      ? JSON.parse(req.body || '{}')
      : req.body || {}) as { batchSize?: unknown };

    const batchSize =
      typeof body.batchSize === 'number' && Number.isFinite(body.batchSize)
        ? Math.min(Math.max(Math.floor(body.batchSize), 1), 100)
        : 25;

    const workerSecret = (process.env.EMAIL_WORKER_SECRET || '').trim();
    const fnRes = await fetch(`${url}/functions/v1/send-transactional-emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        ...(workerSecret ? { 'x-email-worker-secret': workerSecret } : {}),
      },
      body: JSON.stringify({ batchSize }),
    });

    const summary = await fnRes.json().catch(() => null);
    if (!fnRes.ok) {
      return res.status(502).json({
        error:
          (summary as { error?: string } | null)?.error ||
          `Email worker returned HTTP ${fnRes.status}`,
      });
    }

    return res.status(200).json({ ok: true, summary });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return res.status(500).json({
      error: (err as Error)?.message || 'Failed to invoke email worker.',
    });
  }
}

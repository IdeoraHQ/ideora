import type { ApiRequest, ApiResponse } from '../_ai/core/types';
import {
  extractBearerToken,
  getSupabaseEnv,
  HttpError,
} from '../_ai/core/supabase-server';

type AccountStatus = 'active' | 'suspended' | 'banned';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set<AccountStatus>(['active', 'suspended', 'banned']);

async function parseErrorMessage(
  res: Response,
  fallback: string
): Promise<string> {
  const errText = await res.text().catch(() => '');
  if (!errText) return fallback;
  try {
    const parsed = JSON.parse(errText) as {
      message?: string;
      error?: string;
      error_description?: string;
      msg?: string;
    };
    return (
      parsed.message ||
      parsed.error_description ||
      parsed.msg ||
      parsed.error ||
      fallback
    );
  } catch {
    return errText.slice(0, 240);
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { url, anonKey, serviceRoleKey } = getSupabaseEnv();
    if (!serviceRoleKey) {
      throw new HttpError(
        500,
        'Server configuration error: SUPABASE_SERVICE_ROLE_KEY is required for Auth enforcement.'
      );
    }

    const accessToken = extractBearerToken(req);
    if (!accessToken) {
      throw new HttpError(401, 'Authentication required.');
    }

    // 1. Verify caller identity and MFA-verified admin authorization via Supabase
    const authUserRes = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!authUserRes.ok) {
      throw new HttpError(401, 'Invalid or expired session.');
    }

    const callerUser = (await authUserRes.json()) as {
      id?: string;
      is_anonymous?: boolean;
    };
    if (!callerUser?.id || callerUser.is_anonymous) {
      throw new HttpError(401, 'Authenticated user account required.');
    }

    const isAdminRes = await fetch(`${url}/rest/v1/rpc/is_admin`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    if (!isAdminRes.ok) {
      throw new HttpError(
        isAdminRes.status >= 400 && isAdminRes.status < 500 ? 403 : 502,
        await parseErrorMessage(isAdminRes, 'Unable to verify administrator privileges.')
      );
    }
    const isAdmin = (await isAdminRes.json()) as unknown;
    if (isAdmin !== true) {
      throw new HttpError(
        403,
        'Unauthorized: Active administrator access and MFA verification required.'
      );
    }

    // 2. Validate request body
    const body = (typeof req.body === 'string'
      ? JSON.parse(req.body)
      : req.body || {}) as {
      targetUserId?: unknown;
      newStatus?: unknown;
      reason?: unknown;
      suspendedUntil?: unknown;
    };

    const targetUserId =
      typeof body.targetUserId === 'string' ? body.targetUserId.trim() : '';
    if (!UUID_REGEX.test(targetUserId)) {
      throw new HttpError(400, 'Invalid targetUserId.');
    }

    if (targetUserId === callerUser.id) {
      throw new HttpError(
        400,
        'Administrators cannot change their own account status.'
      );
    }

    if (
      typeof body.newStatus !== 'string' ||
      !VALID_STATUSES.has(body.newStatus as AccountStatus)
    ) {
      throw new HttpError(400, 'Invalid account status.');
    }
    const newStatus = body.newStatus as AccountStatus;

    const reason =
      typeof body.reason === 'string'
        ? body.reason.trim().slice(0, 500) || null
        : null;

    let suspendedUntil: string | null = null;
    if (newStatus === 'suspended' && body.suspendedUntil != null && body.suspendedUntil !== '') {
      if (typeof body.suspendedUntil !== 'string') {
        throw new HttpError(400, 'Invalid suspendedUntil timestamp.');
      }
      const parsedMs = Date.parse(body.suspendedUntil);
      if (Number.isNaN(parsedMs) || parsedMs <= Date.now()) {
        throw new HttpError(
          400,
          'Suspension expiry timestamp must be a valid future date.'
        );
      }
      suspendedUntil = new Date(parsedMs).toISOString();
    }

    // 3. Enforce authoritative database update, last-admin lock, and audit log as acting admin
    const rpcRes = await fetch(`${url}/rest/v1/rpc/admin_update_user_status`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_target_user_id: targetUserId,
        p_new_status: newStatus,
        p_reason: reason,
        p_suspended_until: suspendedUntil,
      }),
    });

    if (!rpcRes.ok) {
      const msg = await parseErrorMessage(
        rpcRes,
        'Database account status update failed.'
      );
      const status =
        rpcRes.status === 401 || rpcRes.status === 403 || rpcRes.status === 400
          ? rpcRes.status
          : 400;
      throw new HttpError(status, msg);
    }

    const updatedStatusRecord = await rpcRes.json().catch(() => null);

    // 4. Ensure GoTrue keeps identity authentication reachable (`ban_duration: 'none'`)
    //    so restricted users can view `/account-restricted` and submit a Review Request,
    //    while `public.is_active_user()` blocks all protected data, APIs, storage, and RPCs.
    const banDuration = 'none';
    const authAdminRes = await fetch(
      `${url}/auth/v1/admin/users/${targetUserId}`,
      {
        method: 'PUT',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ban_duration: banDuration,
        }),
      }
    );

    if (!authAdminRes.ok) {
      const authErrMsg = await parseErrorMessage(
        authAdminRes,
        'Supabase Auth user update failed.'
      );
      return res.status(502).json({
        error: `Database status updated, but Supabase Auth enforcement failed: ${authErrMsg}`,
        statusRecord: updatedStatusRecord,
        authEnforced: false,
      });
    }

    return res.status(200).json({
      ok: true,
      statusRecord: updatedStatusRecord,
      banDuration,
      authEnforced: true,
    });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return res.status(500).json({
      error: (err as Error)?.message || 'Failed to update account status.',
    });
  }
}

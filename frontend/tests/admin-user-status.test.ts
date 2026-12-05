import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type HandlerFn = (req: unknown, res: unknown) => Promise<unknown>;
type AuthenticateCallerFn = (req: unknown) => Promise<{
  userId: string;
  email: string | null;
  isAdmin: boolean;
  isActive: boolean;
  accessToken: string;
}>;

let userStatusHandler: HandlerFn;
let authenticateCaller: AuthenticateCallerFn;

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function createMockRes() {
  let statusCode = 200;
  let body: unknown = undefined;
  const headers: Record<string, string> = {};

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    end() {
      return res;
    },
    get _status() {
      return statusCode;
    },
    get _body() {
      return body;
    },
    get _headers() {
      return headers;
    },
  };
  return res;
}

describe('Backend Account Restriction Enforcement', () => {
  before(async () => {
    const [handlerBundle, supaBundle] = await Promise.all([
      esbuild.build({
        entryPoints: [path.join(repoRoot, 'api/admin/user-status.ts')],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node22',
      }),
      esbuild.build({
        entryPoints: [path.join(repoRoot, 'api/_ai/core/supabase-server.ts')],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node22',
      }),
    ]);

    const handlerUrl = `data:text/javascript;base64,${Buffer.from(
      handlerBundle.outputFiles[0].text
    ).toString('base64')}`;
    const supaUrl = `data:text/javascript;base64,${Buffer.from(
      supaBundle.outputFiles[0].text
    ).toString('base64')}`;

    const handlerMod = await import(handlerUrl);
    const supaMod = await import(supaUrl);
    userStatusHandler = handlerMod.default;
    authenticateCaller = supaMod.authenticateCaller;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('authenticateCaller fails closed (throws 403) if rpc/is_active_user errors', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', email: 'u@example.com' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/profiles')) {
        return new Response(
          JSON.stringify([
            {
              id: '11111111-1111-4111-8111-111111111111',
              role: 'founder',
              username: 'tester',
              full_name: 'Test User',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/rest/v1/rpc/is_admin')) {
        return new Response(JSON.stringify(false), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/rest/v1/rpc/is_active_user')) {
        return new Response(JSON.stringify({ message: 'db error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    await assert.rejects(
      () => authenticateCaller({ headers: { authorization: 'Bearer user-jwt' } }),
      (err: unknown) =>
        err instanceof Error &&
        (err as { statusCode?: number }).statusCode === 403 &&
        err.message === 'Your account is not active.'
    );
  });

  it('rejects non-POST requests and missing auth tokens', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';

    const res405 = createMockRes();
    await userStatusHandler({ method: 'GET', headers: {} }, res405);
    assert.equal(res405._status, 405);

    const res401 = createMockRes();
    await userStatusHandler({ method: 'POST', headers: {} }, res401);
    assert.equal(res401._status, 401);
  });

  it('rejects non-admin callers, self-bans, and past suspension timestamps', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';

    const adminId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';
    let isAdminReturn = false;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: adminId }), { status: 200 });
      }
      if (url.endsWith('/rest/v1/rpc/is_admin')) {
        return new Response(JSON.stringify(isAdminReturn), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const res403 = createMockRes();
    await userStatusHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer caller-jwt' },
        body: { targetUserId: targetId, newStatus: 'banned' },
      },
      res403
    );
    assert.equal(res403._status, 403);

    isAdminReturn = true;
    const resSelf = createMockRes();
    await userStatusHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer caller-jwt' },
        body: { targetUserId: adminId, newStatus: 'banned' },
      },
      resSelf
    );
    assert.equal(resSelf._status, 400);

    const resPast = createMockRes();
    await userStatusHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer caller-jwt' },
        body: {
          targetUserId: targetId,
          newStatus: 'suspended',
          suspendedUntil: '2020-01-01T00:00:00.000Z',
        },
      },
      resPast
    );
    assert.equal(resPast._status, 400);
  });

  it('calls DB RPC as caller JWT then GoTrue Admin API with service role for ban and lift', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';

    const adminId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';
    const calls: { url: string; auth: string; method: string; body?: string }[] = [];

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      calls.push({
        url,
        auth: headers.Authorization || '',
        method: init?.method || 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: adminId }), { status: 200 });
      }
      if (url.endsWith('/rest/v1/rpc/is_admin')) {
        return new Response(JSON.stringify(true), { status: 200 });
      }
      if (url.endsWith('/rest/v1/rpc/admin_update_user_status')) {
        return new Response(
          JSON.stringify({ user_id: targetId, account_status: 'banned' }),
          { status: 200 }
        );
      }
      if (url.endsWith(`/auth/v1/admin/users/${targetId}`)) {
        return new Response(JSON.stringify({ id: targetId }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const banRes = createMockRes();
    await userStatusHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer real-admin-jwt' },
        body: {
          targetUserId: targetId,
          newStatus: 'banned',
          reason: 'Abuse',
        },
      },
      banRes
    );
    assert.equal(banRes._status, 200);
    assert.deepEqual(banRes._body, {
      ok: true,
      statusRecord: { user_id: targetId, account_status: 'banned' },
      banDuration: 'none',
      authEnforced: true,
    });

    const rpcCall = calls.find((c) => c.url.endsWith('/rpc/admin_update_user_status'));
    assert.equal(rpcCall?.auth, 'Bearer real-admin-jwt');

    const authBanCall = calls.find((c) =>
      c.url.endsWith(`/auth/v1/admin/users/${targetId}`)
    );
    assert.equal(authBanCall?.method, 'PUT');
    assert.equal(authBanCall?.auth, 'Bearer service-role-secret');
    assert.equal(authBanCall?.body, JSON.stringify({ ban_duration: 'none' }));

    calls.length = 0;
    const unbanRes = createMockRes();
    await userStatusHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer real-admin-jwt' },
        body: { targetUserId: targetId, newStatus: 'active' },
      },
      unbanRes
    );
    assert.equal(unbanRes._status, 200);
    const authUnbanCall = calls.find((c) =>
      c.url.endsWith(`/auth/v1/admin/users/${targetId}`)
    );
    assert.equal(authUnbanCall?.body, JSON.stringify({ ban_duration: 'none' }));
  });

  it('returns 502 with authEnforced=false if GoTrue Admin API fails', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';

    const adminId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: adminId }), { status: 200 });
      }
      if (url.endsWith('/rest/v1/rpc/is_admin')) {
        return new Response(JSON.stringify(true), { status: 200 });
      }
      if (url.endsWith('/rest/v1/rpc/admin_update_user_status')) {
        return new Response(JSON.stringify({ user_id: targetId }), { status: 200 });
      }
      if (url.endsWith(`/auth/v1/admin/users/${targetId}`)) {
        return new Response(JSON.stringify({ msg: 'User not found' }), { status: 404 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const res502 = createMockRes();
    await userStatusHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer real-admin-jwt' },
        body: { targetUserId: targetId, newStatus: 'banned' },
      },
      res502
    );
    assert.equal(res502._status, 502);
    assert.equal((res502._body as { authEnforced?: boolean }).authEnforced, false);
  });
});

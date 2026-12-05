import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type AuthModule = {
  fetchMyAccountRestriction: () => Promise<{
    accountStatus: 'active' | 'suspended' | 'banned';
    statusReason: string | null;
    restrictedSince: string | null;
    suspendedUntil: string | null;
    isRestricted: boolean;
  } | null>;
  submitAccountReviewRequest: (message: string) => Promise<{
    data: { id: string; status: string; message: string } | null;
    error: Error | null;
  }>;
};

type AdminModule = {
  fetchAdminAccountReviewRequests: (filters?: {
    status?: 'pending' | 'approved' | 'rejected' | 'all';
    limit?: number;
    offset?: number;
  }) => Promise<{ data: Array<{ id: string; status: string }>; error: Error | null }>;
  adminResolveAccountReviewRequest: (params: {
    requestId: string;
    decision: 'approved' | 'rejected';
    adminNotes?: string;
    restoreAccount?: boolean;
  }) => Promise<{
    data: { id: string; status: string } | null;
    error: Error | null;
  }>;
};

type IdeasModule = {
  fetchPlatformStats: () => Promise<{
    totalIdeas: number;
    totalBuilders: number;
    openRoles: number;
  }>;
};

let authApi: AuthModule;
let adminApi: AdminModule;
let ideasApi: IdeasModule;

const originalFetch = globalThis.fetch;

describe('Account Restriction & Review Request Client APIs', () => {
  before(async () => {
    const defineEnv = {
      'import.meta.env.VITE_SUPABASE_URL': '"https://example.supabase.co"',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '"anon-key"',
      'import.meta.env.VITE_SITE_URL': '"https://ideorahq.top"',
    };

    const alias = {
      '@': path.join(repoRoot, 'frontend/src'),
    };

    const [authBundle, adminBundle, ideasBundle] = await Promise.all([
      esbuild.build({
        entryPoints: [path.join(repoRoot, 'frontend/src/services/api/auth.ts')],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        alias,
        define: defineEnv,
      }),
      esbuild.build({
        entryPoints: [path.join(repoRoot, 'frontend/src/services/api/admin.ts')],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        alias,
        define: defineEnv,
      }),
      esbuild.build({
        entryPoints: [path.join(repoRoot, 'frontend/src/services/api/ideas.ts')],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        alias,
        define: defineEnv,
      }),
    ]);

    authApi = (await import(
      `data:text/javascript;base64,${Buffer.from(authBundle.outputFiles[0].text).toString('base64')}`
    )) as AuthModule;
    adminApi = (await import(
      `data:text/javascript;base64,${Buffer.from(adminBundle.outputFiles[0].text).toString('base64')}`
    )) as AdminModule;
    ideasApi = (await import(
      `data:text/javascript;base64,${Buffer.from(ideasBundle.outputFiles[0].text).toString('base64')}`
    )) as IdeasModule;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('rejects short or overlong review requests before issuing an RPC', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const tooShort = await authApi.submitAccountReviewRequest('Too short appeal');
    assert.equal(fetchCalled, false);
    assert.equal(tooShort.data, null);
    assert.match(tooShort.error?.message || '', /between 20 and 2000 characters/i);

    const tooLong = await authApi.submitAccountReviewRequest('x'.repeat(2001));
    assert.equal(fetchCalled, false);
    assert.equal(tooLong.data, null);
    assert.match(tooLong.error?.message || '', /between 20 and 2000 characters/i);
  });

  it('submits valid trimmed appeal to submit_account_review_request RPC', async () => {
    let capturedUrl = '';
    let capturedBody = '';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = typeof init?.body === 'string' ? init.body : '';
      return new Response(
        JSON.stringify({
          id: 'req-123',
          status: 'pending',
          message: 'Please review my account activity; this was triggered in error.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await authApi.submitAccountReviewRequest(
      '   Please review my account activity; this was triggered in error.   '
    );

    assert.equal(result.error, null);
    assert.equal(result.data?.id, 'req-123');
    assert.equal(result.data?.status, 'pending');
    assert.ok(capturedUrl.endsWith('/rest/v1/rpc/submit_account_review_request'));
    assert.deepEqual(JSON.parse(capturedBody), {
      p_message: 'Please review my account activity; this was triggered in error.',
    });
  });

  it('maps get_my_account_restriction fields including restrictedSince and suspendedUntil', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      assert.ok(url.endsWith('/rest/v1/rpc/get_my_account_restriction'));
      return new Response(
        JSON.stringify([
          {
            account_status: 'suspended',
            status_reason: 'Repeated spam comments',
            restricted_since: '2026-12-01T10:00:00.000Z',
            suspended_until: '2026-12-08T10:00:00.000Z',
            is_restricted: true,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const restriction = await authApi.fetchMyAccountRestriction();
    assert.deepEqual(restriction, {
      accountStatus: 'suspended',
      statusReason: 'Repeated spam comments',
      restrictedSince: '2026-12-01T10:00:00.000Z',
      suspendedUntil: '2026-12-08T10:00:00.000Z',
      isRestricted: true,
    });
  });

  it('calls admin_list_account_review_requests and admin_resolve_account_review_request with explicit flags', async () => {
    const rpcBodies: Array<{ url: string; body: Record<string, unknown> }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      rpcBodies.push({ url, body });

      if (url.endsWith('/rest/v1/rpc/admin_list_account_review_requests')) {
        return new Response(JSON.stringify([{ id: 'req-1', status: 'pending' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.endsWith('/rest/v1/rpc/admin_resolve_account_review_request')) {
        return new Response(JSON.stringify({ id: 'req-1', status: body.p_decision }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const listRes = await adminApi.fetchAdminAccountReviewRequests({ status: 'pending' });
    assert.equal(listRes.error, null);
    assert.equal(listRes.data.length, 1);

    const approveRes = await adminApi.adminResolveAccountReviewRequest({
      requestId: 'req-1',
      decision: 'approved',
      adminNotes: 'Verified false positive',
    });
    assert.equal(approveRes.error, null);
    assert.equal(approveRes.data?.status, 'approved');

    const resolveApproveCall = rpcBodies.find((r) =>
      r.url.endsWith('/rpc/admin_resolve_account_review_request')
    );
    assert.deepEqual(resolveApproveCall?.body, {
      p_request_id: 'req-1',
      p_decision: 'approved',
      p_admin_notes: 'Verified false positive',
      p_restore_account: true,
    });

    const rejectRes = await adminApi.adminResolveAccountReviewRequest({
      requestId: 'req-2',
      decision: 'rejected',
      adminNotes: 'Policy violation confirmed',
      restoreAccount: true,
    });
    assert.equal(rejectRes.error, null);
    assert.equal(rejectRes.data?.status, 'rejected');

    const resolveRejectCall = rpcBodies.at(-1);
    assert.deepEqual(resolveRejectCall?.body, {
      p_request_id: 'req-2',
      p_decision: 'rejected',
      p_admin_notes: 'Policy violation confirmed',
      p_restore_account: false,
    });
  });

  it('fetches public aggregate counts via get_public_platform_stats RPC without reading records', async () => {
    const calledUrls: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      assert.ok(url.endsWith('/rest/v1/rpc/get_public_platform_stats'));
      return new Response(
        JSON.stringify([{ total_ideas: 12, total_builders: 17, open_roles: 24 }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const stats = await ideasApi.fetchPlatformStats();
    assert.equal(calledUrls.length, 1);
    assert.deepEqual(stats, {
      totalIdeas: 12,
      totalBuilders: 17,
      openRoles: 24,
    });
  });
});

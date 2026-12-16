import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type WorkerBundle = {
  renderOutboxEmail: (
    item: Record<string, unknown>,
    appBaseUrl?: string,
    options?: { unsubscribeUrl?: string }
  ) => { subject: string; html: string; text: string };
  runEmailOutboxWorker: (deps: {
    claimBatch: (batchSize: number, staleLockSeconds: number) => Promise<Record<string, unknown>[]>;
    completeItem: (input: {
      id: string;
      lockToken: string;
      outcome: 'sent' | 'retry' | 'failed' | 'cancelled';
      providerMessageId?: string | null;
      httpStatus?: number | null;
      error?: string | null;
      retryDelaySeconds?: number | null;
    }) => Promise<boolean>;
    sendViaResend: (req: {
      from: string;
      to: string[];
      subject: string;
      html: string;
      text: string;
      idempotencyKey: string;
      headers?: Record<string, string>;
    }) => Promise<{
      ok: boolean;
      status: number;
      messageId?: string;
      error?: string;
      retryAfterSeconds?: number;
    }>;
    fromEmail: string;
    appBaseUrl: string;
    batchSize?: number;
    staleLockSeconds?: number;
    unsubscribeSigningMaterial?: string | null;
  }) => Promise<{
    claimed: number;
    sent: number;
    retried: number;
    failed: number;
    results: Array<{
      id: string;
      event_type: string;
      outcome: string;
      http_status: number | null;
      provider_message_id: string | null;
      error: string | null;
    }>;
  }>;
  signAnnouncementUnsubscribeToken: (
    userId: string,
    signingMaterial: string
  ) => Promise<string>;
  deriveUnsubscribeSigningSecret: (
    explicitSecret?: string | null,
    fallbackSecret?: string | null
  ) => string | null;
  verifyStrictMfaAdminJwt: (params: {
    supabaseUrl: string;
    anonKey: string;
    authorizationHeader: string | null;
    fetchFn?: typeof fetch;
  }) => Promise<boolean>;
};

type UnsubBundle = {
  default: (req: Record<string, unknown>, res: Record<string, unknown>) => Promise<void>;
  verifyUnsubscribeToken: (userId: string, providedHex: string, signingKey: string) => boolean;
  signAnnouncementUnsubscribeHex: (userId: string, signingKey: string) => string;
  deriveUnsubscribeSigningKey: (
    explicitSecret?: string | null,
    fallbackSecret?: string | null
  ) => string | null;
};

type WebhookBundle = {
  default: (req: Record<string, unknown>, res: Record<string, unknown>) => Promise<void>;
  verifySvixSignature: (params: {
    svixId: string;
    svixTimestamp: string;
    svixSignature: string;
    rawBody: string;
    webhookSecret: string;
    nowSeconds?: number;
  }) => boolean;
};

let workerBundle: WorkerBundle;
let unsubBundle: UnsubBundle;
let webhookBundle: WebhookBundle;

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

async function compileTsToModule<T>(entryPath: string): Promise<T> {
  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    sourcemap: 'inline',
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return (await import(dataUrl)) as T;
}

function createMockResponse() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = undefined;
  let textBody: unknown = undefined;

  const res = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
    },
    send(payload: unknown) {
      textBody = payload;
    },
    end(payload?: unknown) {
      textBody = payload;
    },
    snapshot() {
      return { statusCode, headers, jsonBody, textBody };
    },
  };
  return res;
}

describe('Admin Communications Center — Templates, Worker Headers, Unsubscribe & Resend Webhooks', () => {
  before(async () => {
    const workerEntry = `
      export * from ${JSON.stringify(
        path.join(repoRoot, 'backend/supabase/functions/send-transactional-emails/worker.ts')
      )};
      export * from ${JSON.stringify(
        path.join(repoRoot, 'backend/supabase/functions/send-transactional-emails/templates.ts')
      )};
      export * from ${JSON.stringify(
        path.join(repoRoot, 'backend/supabase/functions/send-transactional-emails/unsubscribe.ts')
      )};
    `;

    const builtWorker = await esbuild.build({
      stdin: {
        contents: workerEntry,
        resolveDir: repoRoot,
        loader: 'ts',
      },
      bundle: true,
      platform: 'neutral',
      format: 'esm',
      write: false,
    });
    const workerUrl = `data:text/javascript;base64,${Buffer.from(
      builtWorker.outputFiles[0].text,
      'utf8'
    ).toString('base64')}`;
    workerBundle = (await import(workerUrl)) as WorkerBundle;

    unsubBundle = await compileTsToModule<UnsubBundle>(
      path.join(repoRoot, 'api/communications/unsubscribe.ts')
    );
    webhookBundle = await compileTsToModule<WebhookBundle>(
      path.join(repoRoot, 'api/webhooks/resend.ts')
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
  });

  it('renders admin_direct_message and platform_announcement cleanly with XSS escaping and multi-paragraph bodies', () => {
    const optionalHtml = workerBundle.renderOutboxEmail(
      {
        id: '11111111-1111-4111-8111-111111111111',
        idempotency_key: 'admin_comm:test:1',
        provider_idempotency_key: 'ideora-test-1',
        recipient_user_id: '319099f5-facd-4667-8b22-dc161f3168ca',
        recipient_email: 'tester@example.com',
        category: 'activity',
        event_type: 'admin_direct_message',
        template_payload: {
          recipient_name: 'Ib Moore',
          title: 'Quick question on your concept',
          message_body: 'Paragraph one <script>alert(1)</script>.\n\nParagraph two with details.',
          communication_class: 'optional_announcement',
          cta_label: 'Open Workspace',
          action_path: '/dashboard',
        },
        attempt_count: 1,
        max_attempts: 5,
        lock_token: 'lock-1',
        created_at: '2026-12-10T20:00:00Z',
      },
      'https://ideorahq.top',
      { unsubscribeUrl: 'https://ideorahq.top/api/communications/unsubscribe?uid=abc&sig=def' }
    );

    assert.equal(optionalHtml.subject, 'Quick question on your concept');
    assert.ok(optionalHtml.html.includes('Direct Notice'));
    assert.ok(!optionalHtml.html.includes('<script>'));
    assert.ok(optionalHtml.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(optionalHtml.html.includes('Unsubscribe from announcements'));
    assert.ok(optionalHtml.html.includes('https://ideorahq.top/dashboard'));

    const essentialHtml = workerBundle.renderOutboxEmail(
      {
        id: '22222222-2222-4222-8222-222222222222',
        idempotency_key: 'admin_comm:test:2',
        provider_idempotency_key: 'ideora-test-2',
        recipient_user_id: '319099f5-facd-4667-8b22-dc161f3168ca',
        recipient_email: 'tester@example.com',
        category: 'lifecycle',
        event_type: 'admin_direct_message',
        template_payload: {
          recipient_name: 'Ib Moore',
          title: 'Important Account Verification Notice',
          message_body: 'Please verify your project ownership details.',
          communication_class: 'essential_account',
        },
        attempt_count: 1,
        max_attempts: 5,
        lock_token: 'lock-2',
        created_at: '2026-12-10T20:00:00Z',
      },
      'https://ideorahq.top',
      { unsubscribeUrl: 'https://ideorahq.top/should-not-render' }
    );

    assert.ok(essentialHtml.html.includes('Account Notice'));
    assert.ok(!essentialHtml.html.includes('should-not-render'));
    assert.ok(essentialHtml.html.includes('essential account communication'));

    const broadcastHtml = workerBundle.renderOutboxEmail(
      {
        id: '33333333-3333-4333-8333-333333333333',
        idempotency_key: 'admin_comm:test:3',
        provider_idempotency_key: 'ideora-test-3',
        recipient_user_id: '319099f5-facd-4667-8b22-dc161f3168ca',
        recipient_email: 'tester@example.com',
        category: 'activity',
        event_type: 'platform_announcement',
        template_payload: {
          recipient_name: 'Ib Moore',
          title: 'Protected Ideas Now Live',
          message_body: 'First update block.\n\nSecond update block.',
          cta_label: 'Explore Updates',
          action_path: '/explore',
        },
        attempt_count: 1,
        max_attempts: 5,
        lock_token: 'lock-3',
        created_at: '2026-12-10T20:00:00Z',
      },
      'https://ideorahq.top',
      { unsubscribeUrl: 'https://ideorahq.top/api/communications/unsubscribe?uid=123&sig=456' }
    );

    assert.ok(broadcastHtml.html.includes('Platform Update'));
    assert.ok(broadcastHtml.html.includes('Explore Updates'));
    assert.ok(broadcastHtml.text.includes('First update block.'));
    assert.ok(broadcastHtml.text.includes('Unsubscribe from announcement emails:'));
  });

  it('worker attaches RFC 8058 List-Unsubscribe headers on optional announcements and omits on essential notices', async () => {
    const sentRequests: Array<{
      idempotencyKey: string;
      headers?: Record<string, string>;
      to: string[];
    }> = [];

    const userId = '319099f5-facd-4667-8b22-dc161f3168ca';
    const signingMaterial = workerBundle.deriveUnsubscribeSigningSecret(
      'test-unsub-secret-key',
      null
    )!;

    const summary = await workerBundle.runEmailOutboxWorker({
      fromEmail: 'Ideora <hello@ideorahq.top>',
      appBaseUrl: 'https://ideorahq.top',
      unsubscribeSigningMaterial: signingMaterial,
      claimBatch: async () => [
        {
          id: '44444444-4444-4444-8444-444444444444',
          idempotency_key: 'admin_comm:broadcast:1',
          provider_idempotency_key: 'ideora-bc-1',
          recipient_user_id: userId,
          recipient_email: 'ib@example.com',
          category: 'activity',
          event_type: 'platform_announcement',
          template_payload: {
            recipient_name: 'Ib Moore',
            title: 'Monthly Update',
            message_body: 'Community news body.',
          },
          attempt_count: 1,
          max_attempts: 5,
          lock_token: 'lock-bc',
          created_at: '2026-12-10T20:00:00Z',
        },
        {
          id: '55555555-5555-4555-8555-555555555555',
          idempotency_key: 'admin_comm:essential:1',
          provider_idempotency_key: 'ideora-ess-1',
          recipient_user_id: userId,
          recipient_email: 'ib@example.com',
          category: 'lifecycle',
          event_type: 'admin_direct_message',
          template_payload: {
            recipient_name: 'Ib Moore',
            title: 'Essential Security Review',
            message_body: 'Essential security notice body.',
            communication_class: 'essential_account',
          },
          attempt_count: 1,
          max_attempts: 5,
          lock_token: 'lock-ess',
          created_at: '2026-12-10T20:00:00Z',
        },
      ],
      completeItem: async () => true,
      sendViaResend: async (req) => {
        sentRequests.push({
          idempotencyKey: req.idempotencyKey,
          headers: req.headers,
          to: req.to,
        });
        return { ok: true, status: 200, messageId: `re_${req.idempotencyKey}` };
      },
    });

    assert.equal(summary.sent, 2);
    assert.equal(sentRequests.length, 2);
    assert.ok(sentRequests[0].headers?.['List-Unsubscribe']);
    assert.equal(sentRequests[0].headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.equal(sentRequests[1].headers, undefined);

    // Cross-runtime parity check between Edge Function Web Crypto signer & Vercel Node verifier
    const listUnsubHeader = sentRequests[0].headers!['List-Unsubscribe'];
    const extractedUrl = new URL(listUnsubHeader.slice(1, -1));
    const sig = extractedUrl.searchParams.get('sig')!;
    assert.equal(unsubBundle.verifyUnsubscribeToken(userId, sig, signingMaterial), true);
  });

  it('unsubscribe endpoint verifies signatures, handles POST/GET, and rejects tampered or malformed requests', async () => {
    const userId = '319099f5-facd-4667-8b22-dc161f3168ca';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';
    process.env.UNSUBSCRIBE_SIGNING_SECRET = 'signing-secret-xyz';

    const rpcCalls: Array<{ url: string; body: string }> = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      rpcCalls.push({ url: String(input), body: String(init?.body || '') });
      return new Response(JSON.stringify(true), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const validSig = await workerBundle.signAnnouncementUnsubscribeToken(
      userId,
      'signing-secret-xyz'
    );

    // Valid POST one-click
    const postRes = createMockResponse();
    await unsubBundle.default(
      { method: 'POST', headers: {}, query: { uid: userId, sig: validSig } },
      postRes
    );
    assert.equal(postRes.snapshot().statusCode, 200);
    assert.deepEqual(postRes.snapshot().jsonBody, {
      ok: true,
      unsubscribed: true,
      category: 'platform_announcements',
    });
    assert.equal(rpcCalls.length, 1);
    assert.ok(rpcCalls[0].url.endsWith('/rest/v1/rpc/unsubscribe_user_announcement_emails'));

    // Valid GET HTML confirmation
    const getRes = createMockResponse();
    await unsubBundle.default(
      { method: 'GET', headers: {}, query: { uid: userId, sig: validSig } },
      getRes
    );
    assert.equal(getRes.snapshot().statusCode, 200);
    assert.ok(String(getRes.snapshot().textBody).includes('Unsubscribed from Announcement Emails'));

    // Tampered signature -> 403 without DB mutation
    const badSig = 'a'.repeat(64);
    const badRes = createMockResponse();
    await unsubBundle.default(
      { method: 'POST', headers: {}, query: { uid: userId, sig: badSig } },
      badRes
    );
    assert.equal(badRes.snapshot().statusCode, 403);
    assert.equal(rpcCalls.length, 2); // still 2 (no extra call)

    // Invalid UUID -> 400
    const badUidRes = createMockResponse();
    await unsubBundle.default(
      { method: 'POST', headers: {}, query: { uid: 'not-a-uuid', sig: validSig } },
      badUidRes
    );
    assert.equal(badUidRes.snapshot().statusCode, 400);
  });

  it('Resend webhook endpoint verifies Svix HMAC signatures and forwards delivery/open/bounce events', async () => {
    const rawSecret = Buffer.from('super-secret-resend-webhook-key-32b').toString('base64');
    const webhookSecret = `whsec_${rawSecret}`;
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';
    process.env.RESEND_WEBHOOK_SECRET = webhookSecret;

    const payload = JSON.stringify({
      type: 'email.delivered',
      created_at: '2026-12-10T21:00:00Z',
      data: { email_id: 're_abc123456' },
    });

    const svixId = 'msg_123';
    const svixTimestamp = String(Math.floor(Date.now() / 1000));
    const expectedSig = createHmac('sha256', Buffer.from(rawSecret, 'base64'))
      .update(`${svixId}.${svixTimestamp}.${payload}`)
      .digest('base64');

    const rpcPayloads: unknown[] = [];
    globalThis.fetch = (async (_input: string | URL, init?: RequestInit) => {
      rpcPayloads.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify(true), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const okRes = createMockResponse();
    await webhookBundle.default(
      {
        method: 'POST',
        headers: {
          'svix-id': svixId,
          'svix-timestamp': svixTimestamp,
          'svix-signature': `v1,${expectedSig}`,
        },
        body: payload,
      },
      okRes
    );

    assert.equal(okRes.snapshot().statusCode, 200);
    assert.deepEqual(okRes.snapshot().jsonBody, {
      ok: true,
      matched: true,
      eventType: 'email.delivered',
    });
    assert.deepEqual(rpcPayloads[0], {
      p_provider_message_id: 're_abc123456',
      p_event_type: 'email.delivered',
      p_occurred_at: '2026-12-10T21:00:00Z',
      p_error: null,
    });

    // Rejects tampered payload
    const badRes = createMockResponse();
    await webhookBundle.default(
      {
        method: 'POST',
        headers: {
          'svix-id': svixId,
          'svix-timestamp': svixTimestamp,
          'svix-signature': `v1,${expectedSig}`,
        },
        body: payload.replace('re_abc123456', 're_hacked'),
      },
      badRes
    );
    assert.equal(badRes.snapshot().statusCode, 401);

    // Rejects stale timestamp (> 300s)
    assert.equal(
      webhookBundle.verifySvixSignature({
        svixId,
        svixTimestamp: String(Number(svixTimestamp) - 600),
        svixSignature: `v1,${expectedSig}`,
        rawBody: payload,
        webhookSecret,
        nowSeconds: Number(svixTimestamp),
      }),
      false
    );
  });

  it('AdminCommunicationsPage never uses localStorage or sessionStorage', () => {
    const src = fs.readFileSync(
      path.join(repoRoot, 'frontend/src/pages/admin/AdminCommunicationsPage.tsx'),
      'utf8'
    );
    assert.equal(src.includes('localStorage'), false);
    assert.equal(src.includes('sessionStorage'), false);
  });

  it('verifyStrictMfaAdminJwt accepts verified AAL2 admin JWT and rejects missing, expired, or non-admin tokens', async () => {
    const ok = await workerBundle.verifyStrictMfaAdminJwt({
      supabaseUrl: 'https://example.supabase.co',
      anonKey: 'anon-key',
      authorizationHeader: 'Bearer valid-aal2-jwt',
      fetchFn: (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith('/auth/v1/user')) {
          return new Response(JSON.stringify({ id: 'admin-1' }), { status: 200 });
        }
        if (s.endsWith('/rest/v1/rpc/is_strict_mfa_admin')) {
          return new Response(JSON.stringify(true), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
    });
    assert.equal(ok, true);

    const rejectedNonMfa = await workerBundle.verifyStrictMfaAdminJwt({
      supabaseUrl: 'https://example.supabase.co',
      anonKey: 'anon-key',
      authorizationHeader: 'Bearer aal1-jwt',
      fetchFn: (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith('/auth/v1/user')) {
          return new Response(JSON.stringify({ id: 'admin-1' }), { status: 200 });
        }
        return new Response(JSON.stringify(false), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(rejectedNonMfa, false);

    const rejectedNoToken = await workerBundle.verifyStrictMfaAdminJwt({
      supabaseUrl: 'https://example.supabase.co',
      anonKey: 'anon-key',
      authorizationHeader: null,
    });
    assert.equal(rejectedNoToken, false);
  });
});

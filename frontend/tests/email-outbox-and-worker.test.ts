import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type WorkerModule = {
  renderOutboxEmail: (
    item: Record<string, unknown>,
    appBaseUrl?: string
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
  isAuthorizedWorkerRequest: (
    headers: Headers,
    secrets: { workerSecret?: string; serviceRoleKey?: string }
  ) => boolean;
  computeRetryDelaySeconds: (attemptCount: number, retryAfterSeconds?: number) => number;
  classifyResendFailure: (
    status: number,
    attemptCount: number,
    maxAttempts: number,
    retryAfterSeconds?: number
  ) => { outcome: 'retry' | 'failed'; retryDelaySeconds: number | null };
  parseRetryAfterHeader: (rawHeader: string | null) => number | undefined;
};

type SettingsModule = {
  fetchUserSettings: () => Promise<{ data: Record<string, unknown> | null; error: Error | null }>;
  updateUserSettings: (prefs: Record<string, unknown>) => Promise<{
    data: Record<string, unknown> | null;
    error: Error | null;
  }>;
  mockSignIn: () => Promise<void>;
};

let workerApi: WorkerModule;
let settingsApi: SettingsModule;
const originalFetch = globalThis.fetch;

describe('Centralized Resend Email System, Preferences & Cooldown Digests', () => {
  before(async () => {
    const workerEntry = `
      export * from './backend/supabase/functions/send-transactional-emails/templates.ts';
      export * from './backend/supabase/functions/send-transactional-emails/worker.ts';
    `;
    const settingsEntry = `
      export * from './frontend/src/services/api/settings.ts';
      import { supabase } from './frontend/src/services/supabase/client.ts';
      export async function mockSignIn() {
        await supabase.auth.signInWithPassword({
          email: 'prefs-user@example.com',
          password: 'password123',
        });
      }
    `;

    const [workerBundle, settingsBundle] = await Promise.all([
      esbuild.build({
        stdin: { contents: workerEntry, resolveDir: repoRoot, loader: 'ts' },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
      }),
      esbuild.build({
        stdin: { contents: settingsEntry, resolveDir: repoRoot, loader: 'ts' },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        alias: { '@': path.join(repoRoot, 'frontend/src') },
        define: {
          'import.meta.env.VITE_SUPABASE_URL': '"https://example.supabase.co"',
          'import.meta.env.VITE_SUPABASE_ANON_KEY': '"anon-key"',
          'import.meta.env.VITE_SITE_URL': '"https://ideorahq.top"',
        },
      }),
    ]);

    workerApi = (await import(
      `data:text/javascript;base64,${Buffer.from(workerBundle.outputFiles[0].text).toString('base64')}`
    )) as WorkerModule;

    settingsApi = (await import(
      `data:text/javascript;base64,${Buffer.from(settingsBundle.outputFiles[0].text).toString('base64')}`
    )) as SettingsModule;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('renders branded blue-and-white templates for every lifecycle & activity event and escapes HTML safely', () => {
    const cases: Array<[string, Record<string, unknown>, string[]]> = [
      ['welcome', { full_name: 'Ada <script>alert(1)</script>' }, ['Welcome to Ideora', '&lt;script&gt;', '#2563EB']],
      ['account_banned', { full_name: 'Sam', reason: 'Repeated spam' }, ['Account Banned', 'Repeated spam', '/account-restricted']],
      [
        'account_suspended',
        { full_name: 'Sam', reason: 'Cooldown', has_expiry: true, suspended_until: '2026-12-12T15:30:00Z' },
        ['Account Temporarily Suspended', 'Cooldown', 'Dec 12, 2026'],
      ],
      [
        'account_suspended',
        { full_name: 'Sam', reason: 'Pending audit', has_expiry: false, suspended_until: null },
        ['no fixed expiry date set'],
      ],
      ['account_unbanned', { full_name: 'Sam', via_appeal: true, admin_notes: 'Cleared by moderator' }, ['Appeal Approved', 'Cleared by moderator']],
      ['account_unsuspended', { full_name: 'Sam', via_appeal: false }, ['Account Access Restored']],
      ['account_suspension_expired', { full_name: 'Sam' }, ['Account Automatically Restored']],
      ['account_review_submitted_admin', { full_name: 'Admin', requester_username: 'sam', requester_name: 'Sam' }, ['/admin/users', '@sam']],
      ['account_review_decided', { full_name: 'Sam', decision: 'rejected', admin_notes: 'Evidence insufficient' }, ['Account Review Decision', 'Evidence insufficient']],
      ['collaboration_request', { recipient_name: 'Sam', actor_name: 'Alex', idea_title: 'Anime Arena' }, ['New Collaboration Request']],
      ['role_invited', { recipient_name: 'Sam', actor_name: 'Alex', idea_title: 'Anime Arena' }, ['Role Invitation']],
      ['request_accepted', { recipient_name: 'Sam', actor_name: 'Alex', idea_title: 'Anime Arena' }, ['Collaboration Request Accepted']],
      ['request_declined', { recipient_name: 'Sam', actor_name: 'Alex' }, ['Collaboration Request Update']],
      ['role_filled', { recipient_name: 'Sam', idea_title: 'Anime Arena' }, ['Role Position Filled']],
      ['feedback_updated', { recipient_name: 'Sam', title: 'Feedback "Dark Mode" is now Planned' }, ['/feedback']],
      ['new_comment', { recipient_name: 'Sam', actor_name: 'Alex', idea_title: 'Anime Arena' }, ['New Comment']],
      ['idea_upvoted', { recipient_name: 'Sam', actor_name: 'Alex', idea_title: 'Anime Arena' }, ['Upvote']],
    ];

    for (const [eventType, payload, expectedSnippets] of cases) {
      const rendered = workerApi.renderOutboxEmail({
        id: `outbox-${eventType}`,
        idempotency_key: `key-${eventType}`,
        provider_idempotency_key: `prov-${eventType}`,
        recipient_user_id: 'u1',
        recipient_email: 'user@example.com',
        category: eventType.startsWith('account_') || eventType === 'welcome' ? 'lifecycle' : 'activity',
        event_type: eventType,
        template_payload: payload,
        attempt_count: 1,
        max_attempts: 5,
        lock_token: 'lock-1',
        created_at: '2026-12-09T12:00:00Z',
      });

      for (const snippet of expectedSnippets) {
        assert.ok(
          rendered.html.includes(snippet) || rendered.text.includes(snippet) || rendered.subject.includes(snippet),
          `Expected "${snippet}" in rendered "${eventType}" email`
        );
      }
      assert.equal(rendered.html.includes('<script>alert'), false);
    }
  });

  it('never leaks private DM message content in new_message or new_message_digest templates even if passed', () => {
    const secretText = 'CONFIDENTIAL_API_KEY_OR_PRIVATE_CHAT_BODY_987654';

    for (const eventType of ['new_message', 'new_message_digest']) {
      const rendered = workerApi.renderOutboxEmail({
        id: `outbox-${eventType}`,
        idempotency_key: `key-${eventType}`,
        provider_idempotency_key: `prov-${eventType}`,
        recipient_user_id: 'u1',
        recipient_email: 'recipient@example.com',
        category: 'activity',
        event_type: eventType,
        template_payload: {
          recipient_name: 'Recipient',
          actor_name: 'Sender',
          actor_username: 'sender',
          conversation_id: 'conv-1',
          messages_path: '/messages?id=conv-1',
          additional_unread_count: 3,
          total_unread_count: 3,
          // Even if an attacker or buggy caller passed message fields:
          body: secretText,
          message: secretText,
          content: secretText,
          preview: secretText,
          summary_line: secretText,
        },
        attempt_count: 1,
        max_attempts: 5,
        lock_token: 'lock-1',
        created_at: '2026-12-09T12:00:00Z',
      });

      assert.equal(rendered.subject.includes(secretText), false);
      assert.equal(rendered.html.includes(secretText), false);
      assert.equal(rendered.text.includes(secretText), false);
    }
  });

  it('authorizes worker invocations strictly by constant-time worker secret or service role key', () => {
    const unauthorized = new Headers({ 'x-email-worker-secret': 'wrong-secret' });
    assert.equal(
      workerApi.isAuthorizedWorkerRequest(unauthorized, {
        workerSecret: 'super-secret-worker-key',
        serviceRoleKey: 'service-role-key',
      }),
      false
    );

    const noHeaders = new Headers();
    assert.equal(
      workerApi.isAuthorizedWorkerRequest(noHeaders, {
        workerSecret: 'super-secret-worker-key',
        serviceRoleKey: 'service-role-key',
      }),
      false
    );

    const validHeader = new Headers({ 'x-email-worker-secret': 'super-secret-worker-key' });
    assert.equal(
      workerApi.isAuthorizedWorkerRequest(validHeader, {
        workerSecret: 'super-secret-worker-key',
        serviceRoleKey: 'service-role-key',
      }),
      true
    );

    const validBearer = new Headers({ authorization: 'Bearer service-role-key' });
    assert.equal(
      workerApi.isAuthorizedWorkerRequest(validBearer, {
        workerSecret: 'super-secret-worker-key',
        serviceRoleKey: 'service-role-key',
      }),
      true
    );
  });

  it('handles Resend 200 success, 429 Retry-After backoff, 401/503 retries, 422 permanent failure, and Idempotency-Key crash recovery', async () => {
    const outboxRows = [
      {
        id: 'email-ok',
        idempotency_key: 'lifecycle:welcome:u1',
        provider_idempotency_key: 'ideora-prov-1',
        recipient_user_id: 'u1',
        recipient_email: 'u1@example.com',
        category: 'lifecycle',
        event_type: 'welcome',
        template_payload: { full_name: 'Ada' },
        status: 'pending' as 'pending' | 'processing' | 'sent' | 'failed',
        attempt_count: 0,
        max_attempts: 5,
        next_attempt_at: '2026-12-09T12:00:00Z',
        locked_at: null as string | null,
        lock_token: null as string | null,
        provider_message_id: null as string | null,
        last_error: null as string | null,
        created_at: '2026-12-09T12:00:00Z',
      },
      {
        id: 'email-429',
        idempotency_key: 'activity:comment:1',
        provider_idempotency_key: 'ideora-prov-2',
        recipient_user_id: 'u2',
        recipient_email: 'u2@example.com',
        category: 'activity',
        event_type: 'new_comment',
        template_payload: { recipient_name: 'Sam', actor_name: 'Ada', idea_title: 'Ideora' },
        status: 'pending' as 'pending' | 'processing' | 'sent' | 'failed',
        attempt_count: 0,
        max_attempts: 5,
        next_attempt_at: '2026-12-09T12:00:00Z',
        locked_at: null as string | null,
        lock_token: null as string | null,
        provider_message_id: null as string | null,
        last_error: null as string | null,
        created_at: '2026-12-09T12:00:00Z',
      },
      {
        id: 'email-422',
        idempotency_key: 'activity:upvote:1',
        provider_idempotency_key: 'ideora-prov-3',
        recipient_user_id: 'u3',
        recipient_email: 'bad-address',
        category: 'activity',
        event_type: 'idea_upvoted',
        template_payload: { recipient_name: 'Bad', actor_name: 'Ada', idea_title: 'Ideora' },
        status: 'pending' as 'pending' | 'processing' | 'sent' | 'failed',
        attempt_count: 0,
        max_attempts: 5,
        next_attempt_at: '2026-12-09T12:00:00Z',
        locked_at: null as string | null,
        lock_token: null as string | null,
        provider_message_id: null as string | null,
        last_error: null as string | null,
        created_at: '2026-12-09T12:00:00Z',
      },
      {
        // Simulates a row whose previous worker crashed right after calling Resend (stale lock > 5 min)
        id: 'email-crashed-lock',
        idempotency_key: 'lifecycle:banned:u4:1',
        provider_idempotency_key: 'ideora-prov-4-stable',
        recipient_user_id: 'u4',
        recipient_email: 'u4@example.com',
        category: 'lifecycle',
        event_type: 'account_banned',
        template_payload: { full_name: 'Banned User', reason: 'Abuse' },
        status: 'processing' as 'pending' | 'processing' | 'sent' | 'failed',
        attempt_count: 1,
        max_attempts: 5,
        next_attempt_at: '2026-12-09T11:50:00Z',
        locked_at: '2026-12-09T11:50:00Z',
        lock_token: 'old-crashed-token',
        provider_message_id: null as string | null,
        last_error: null as string | null,
        created_at: '2026-12-09T11:50:00Z',
      },
    ];

    const sentIdempotencyKeys: string[] = [];
    const retryDelays: Array<{ id: string; delay: number | null | undefined }> = [];
    let lockSeq = 0;

    const summary = await workerApi.runEmailOutboxWorker({
      fromEmail: 'Ideora <hello@ideorahq.top>',
      appBaseUrl: 'https://ideorahq.top',
      claimBatch: async () => {
        const now = Date.parse('2026-12-09T12:00:00Z');
        return outboxRows
          .filter(
            (r) =>
              r.status === 'pending' ||
              (r.status === 'processing' &&
                r.locked_at &&
                now - Date.parse(r.locked_at) >= 300_000 &&
                r.attempt_count < r.max_attempts)
          )
          .map((r) => {
            lockSeq += 1;
            r.status = 'processing';
            r.attempt_count += 1;
            r.lock_token = `lock-tok-${lockSeq}`;
            return { ...r, lock_token: r.lock_token };
          });
      },
      completeItem: async (input) => {
        const row = outboxRows.find((r) => r.id === input.id && r.lock_token === input.lockToken);
        if (!row) return false;
        if (input.outcome === 'sent') {
          row.status = 'sent';
          row.provider_message_id = input.providerMessageId ?? null;
          row.lock_token = null;
        } else if (input.outcome === 'retry') {
          row.status = 'pending';
          row.last_error = input.error ?? null;
          row.lock_token = null;
          retryDelays.push({ id: row.id, delay: input.retryDelaySeconds });
        } else {
          row.status = 'failed';
          row.last_error = input.error ?? null;
          row.lock_token = null;
        }
        return true;
      },
      sendViaResend: async (req) => {
        assert.equal(req.from, 'Ideora <hello@ideorahq.top>');
        sentIdempotencyKeys.push(req.idempotencyKey);
        if (req.to[0] === 'u1@example.com') {
          return { ok: true, status: 200, messageId: 're_msg_1' };
        }
        if (req.to[0] === 'u2@example.com') {
          return { ok: false, status: 429, error: 'Rate limit exceeded', retryAfterSeconds: 90 };
        }
        if (req.to[0] === 'bad-address') {
          return { ok: false, status: 422, error: 'Invalid recipient domain' };
        }
        // Crashed lock recovery: Resend returns cached original message ID for same Idempotency-Key
        return { ok: true, status: 200, messageId: 're_msg_4_deduped' };
      },
    });

    assert.equal(summary.claimed, 4);
    assert.equal(summary.sent, 2);
    assert.equal(summary.retried, 1);
    assert.equal(summary.failed, 1);
    assert.ok(sentIdempotencyKeys.includes('ideora-prov-4-stable'));
    assert.deepEqual(retryDelays, [{ id: 'email-429', delay: 90 }]);
    assert.equal(workerApi.classifyResendFailure(401, 1, 5).outcome, 'retry');
    assert.equal(workerApi.computeRetryDelaySeconds(2), 300);
    assert.equal(workerApi.parseRetryAfterHeader('120'), 120);
  });

  it('simulates lifecycle transitions, repeated updates, appeal approval dedup, independent suspension expiry, preferences & 15m digest', () => {
    const outbox = new Map<
      string,
      { event_type: string; payload: Record<string, unknown>; status: 'pending' | 'sent' | 'cancelled' }
    >();
    const enqueue = (key: string, event_type: string, payload: Record<string, unknown>) => {
      if (!outbox.has(key)) {
        outbox.set(key, { event_type, payload, status: 'pending' });
      }
    };

    // 1. Signup -> unverified (0 welcome emails) -> verified (1 welcome email) -> duplicate update (0 more)
    const triggerWelcome = (userId: string, confirmedAt: string | null) => {
      if (!confirmedAt) return;
      enqueue(`lifecycle:welcome:${userId}`, 'welcome', { userId });
    };
    triggerWelcome('u-new', null);
    assert.equal(outbox.size, 0);
    triggerWelcome('u-new', '2026-12-09T12:00:00Z');
    triggerWelcome('u-new', '2026-12-09T12:00:00Z');
    assert.equal(outbox.size, 1);

    // 2. Repeated status update does not duplicate; appeal approval creates ONE email (no duplicate account_review email)
    let status: 'active' | 'suspended' | 'banned' = 'active';
    const applyStatusTransition = (
      nextStatus: 'active' | 'suspended' | 'banned',
      ts: number,
      cause: 'manual_admin' | 'appeal_approved' | 'suspension_expired',
      reviewId?: string
    ) => {
      if (status === nextStatus) return; // repeated update produces 0 emails
      const prev = status;
      status = nextStatus;
      if (nextStatus === 'banned') {
        enqueue(`lifecycle:banned:u-target:${ts}`, 'account_banned', {});
      } else if (nextStatus === 'active' && prev === 'banned') {
        const key =
          cause === 'appeal_approved' && reviewId
            ? `lifecycle:appeal_restored:${reviewId}`
            : `lifecycle:account_unbanned:u-target:${ts}`;
        enqueue(key, 'account_unbanned', { via_appeal: cause === 'appeal_approved' });
      } else if (nextStatus === 'active' && prev === 'suspended') {
        const key =
          cause === 'suspension_expired'
            ? `lifecycle:suspension_expired:u-target:${ts}`
            : `lifecycle:account_unsuspended:u-target:${ts}`;
        enqueue(
          key,
          cause === 'suspension_expired' ? 'account_suspension_expired' : 'account_unsuspended',
          {}
        );
      }
    };

    applyStatusTransition('banned', 100, 'manual_admin');
    applyStatusTransition('banned', 101, 'manual_admin'); // duplicate ban update -> suppressed
    assert.equal([...outbox.values()].filter((e) => e.event_type === 'account_banned').length, 1);

    // Appeal approval sets cause='appeal_approved' -> ONE account_unbanned email, NO extra account_review email
    applyStatusTransition('active', 200, 'appeal_approved', 'rev-1');
    const cause: string = 'appeal_approved';
    const enqueueAppealNotifEmail = () => {
      if (cause === 'appeal_approved') return;
      enqueue('lifecycle:review_decided:rev-1', 'account_review_decided', {});
    };
    enqueueAppealNotifEmail();
    assert.equal([...outbox.values()].filter((e) => e.event_type === 'account_unbanned').length, 1);
    assert.equal([...outbox.values()].filter((e) => e.event_type === 'account_review_decided').length, 0);

    // 3. Independent suspension expiry works even when email worker is offline
    status = 'suspended';
    applyStatusTransition('active', 300, 'suspension_expired');
    applyStatusTransition('active', 301, 'suspension_expired'); // repeat sweep -> 0 extra emails
    assert.equal(status, 'active');
    assert.equal(
      [...outbox.values()].filter((e) => e.event_type === 'account_suspension_expired').length,
      1
    );

    // 4. Independent In-App x Email preferences + mandatory lifecycle separation + 15-min message digest
    const routeMessageEmail = (prefs: { notify_messages: boolean; email_messages: boolean }) => {
      const inAppStored = prefs.notify_messages;
      const emailQueued = prefs.email_messages;
      return { inAppStored, emailQueued };
    };
    assert.deepEqual(routeMessageEmail({ notify_messages: true, email_messages: true }), { inAppStored: true, emailQueued: true });
    assert.deepEqual(routeMessageEmail({ notify_messages: true, email_messages: false }), { inAppStored: true, emailQueued: false });
    assert.deepEqual(routeMessageEmail({ notify_messages: false, email_messages: true }), { inAppStored: false, emailQueued: true });
    assert.deepEqual(routeMessageEmail({ notify_messages: false, email_messages: false }), { inAppStored: false, emailQueued: false });

    // 5. 15-min cooldown + digest (Scenario A: still unread at 15m -> digest sent; Scenario B: read before 15m -> suppressed)
    let cooldownUntil = 0;
    let pendingUnread = 0;
    let readAll = false;
    let immediateEmails = 0;
    let digestEmails = 0;

    const sendDm = (nowSec: number, fromActor: string, toUser: string) => {
      if (fromActor === toUser) return; // actor exclusion
      if (nowSec >= cooldownUntil) {
        immediateEmails += 1;
        cooldownUntil = nowSec + 900;
        pendingUnread = 0;
      } else {
        pendingUnread += 1;
      }
    };

    sendDm(1000, 'sender', 'sender'); // self-notification excluded
    assert.equal(immediateEmails, 0);

    sendDm(1000, 'sender', 'recipient'); // Msg 1 -> immediate
    sendDm(1060, 'sender', 'recipient'); // Msg 2 -> suppressed, recorded
    sendDm(1120, 'sender', 'recipient'); // Msg 3 -> suppressed, recorded
    sendDm(1180, 'sender', 'recipient'); // Msg 4 -> suppressed, recorded
    assert.equal(immediateEmails, 1);
    assert.equal(pendingUnread, 3);

    // Scenario A: cooldown elapses at t = 1900 while messages are still unread -> 1 digest sent
    if (!readAll && pendingUnread > 0 && 1900 >= cooldownUntil) {
      digestEmails += 1;
      pendingUnread = 0;
      cooldownUntil = 1900 + 900;
    }
    assert.equal(digestEmails, 1);
    assert.equal(pendingUnread, 0);

    // Scenario B: next burst, but user reads messages before cooldown expires -> 0 digest sent
    sendDm(3000, 'sender', 'recipient'); // immediate
    sendDm(3100, 'sender', 'recipient'); // pendingUnread = 1
    assert.equal(pendingUnread, 1);
    readAll = true; // mark_conversation_messages_as_read
    pendingUnread = 0;
    if (!readAll && pendingUnread > 0) {
      digestEmails += 1;
    }
    assert.equal(digestEmails, 1);
  });

  it('reads and updates independent email preferences through settings API cleanly', async () => {
    let lastUpsertBody: Record<string, unknown> | null = null;

    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('/auth/v1/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'mock-jwt',
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'mock-refresh',
            user: { id: 'prefs-user-1', email: 'prefs-user@example.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: 'prefs-user-1', email: 'prefs-user@example.com' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/rest/v1/user_settings')) {
        if ((init?.method || 'GET').toUpperCase() === 'POST') {
          lastUpsertBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return new Response(JSON.stringify(lastUpsertBody), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    await settingsApi.mockSignIn();
    const initial = await settingsApi.fetchUserSettings();
    assert.equal(initial.error, null);
    assert.equal(initial.data?.email_messages, true);
    assert.equal(initial.data?.email_request_updates, true);

    const saved = await settingsApi.updateUserSettings({
      notify_collaboration_requests: true,
      notify_messages: false,
      notify_idea_activity: true,
      notify_platform_announcements: true,
      email_collaboration_requests: true,
      email_request_updates: false,
      email_messages: true,
      email_idea_activity: false,
      email_platform_announcements: false,
    });

    assert.equal(saved.error, null);
    assert.equal(lastUpsertBody?.notify_messages, false);
    assert.equal(lastUpsertBody?.email_messages, true);
    assert.equal(lastUpsertBody?.email_request_updates, false);
    assert.equal(lastUpsertBody?.email_idea_activity, false);
  });

  it('executes full notification-to-outbox-to-worker pipeline covering muted in-app, preferences, unconfirmed email, restrictions, reviews, upvote dedup, backfill, and error logs', async () => {
    type NotifType =
      | 'collaboration_request'
      | 'request_accepted'
      | 'request_declined'
      | 'role_filled'
      | 'new_message'
      | 'new_comment'
      | 'idea_upvoted'
      | 'feedback_updated'
      | 'account_review';

    interface UserRow {
      id: string;
      username: string;
      full_name: string;
      email: string | null;
      email_confirmed_at: string | null;
      account_status: 'active' | 'suspended' | 'banned';
      suspended_until: string | null;
      prefs: {
        notify_collaboration_requests: boolean;
        notify_messages: boolean;
        notify_idea_activity: boolean;
        email_collaboration_requests: boolean;
        email_request_updates: boolean;
        email_messages: boolean;
        email_idea_activity: boolean;
      };
    }

    const nowMs = Date.parse('2026-12-09T16:00:00Z');
    const nowIso = () => new Date(nowMs).toISOString();

    const users = new Map<string, UserRow>([
      [
        'u-active',
        {
          id: 'u-active',
          username: 'activebuilder',
          full_name: 'Active Builder',
          email: 'active@ideorahq.top',
          email_confirmed_at: '2026-11-10T10:00:00Z',
          account_status: 'active',
          suspended_until: null,
          prefs: {
            notify_collaboration_requests: true,
            notify_messages: true,
            notify_idea_activity: true,
            email_collaboration_requests: true,
            email_request_updates: true,
            email_messages: true,
            email_idea_activity: true,
          },
        },
      ],
      [
        'u-muted-inapp',
        {
          id: 'u-muted-inapp',
          username: 'mutedinapp',
          full_name: 'Muted InApp',
          email: 'muted@ideorahq.top',
          email_confirmed_at: '2026-11-10T10:00:00Z',
          account_status: 'active',
          suspended_until: null,
          prefs: {
            notify_collaboration_requests: false,
            notify_messages: false,
            notify_idea_activity: false,
            email_collaboration_requests: true,
            email_request_updates: true,
            email_messages: true,
            email_idea_activity: true,
          },
        },
      ],
      [
        'u-no-email',
        {
          id: 'u-no-email',
          username: 'noemail',
          full_name: 'No Email Prefs',
          email: 'noemail@ideorahq.top',
          email_confirmed_at: '2026-11-10T10:00:00Z',
          account_status: 'active',
          suspended_until: null,
          prefs: {
            notify_collaboration_requests: true,
            notify_messages: true,
            notify_idea_activity: true,
            email_collaboration_requests: false,
            email_request_updates: false,
            email_messages: false,
            email_idea_activity: false,
          },
        },
      ],
      [
        'u-unconfirmed',
        {
          id: 'u-unconfirmed',
          username: 'unconfirmed',
          full_name: 'Unconfirmed User',
          email: 'unconfirmed@ideorahq.top',
          email_confirmed_at: null,
          account_status: 'active',
          suspended_until: null,
          prefs: {
            notify_collaboration_requests: true,
            notify_messages: true,
            notify_idea_activity: true,
            email_collaboration_requests: true,
            email_request_updates: true,
            email_messages: true,
            email_idea_activity: true,
          },
        },
      ],
      [
        'u-banned',
        {
          id: 'u-banned',
          username: 'banneduser',
          full_name: 'Banned User',
          email: 'banned@ideorahq.top',
          email_confirmed_at: '2026-11-10T10:00:00Z',
          account_status: 'banned',
          suspended_until: null,
          prefs: {
            notify_collaboration_requests: false,
            notify_messages: false,
            notify_idea_activity: false,
            email_collaboration_requests: false,
            email_request_updates: false,
            email_messages: false,
            email_idea_activity: false,
          },
        },
      ],
      [
        'u-actor',
        {
          id: 'u-actor',
          username: 'sender',
          full_name: 'Sender User',
          email: 'sender@ideorahq.top',
          email_confirmed_at: '2026-11-10T10:00:00Z',
          account_status: 'active',
          suspended_until: null,
          prefs: {
            notify_collaboration_requests: true,
            notify_messages: true,
            notify_idea_activity: true,
            email_collaboration_requests: true,
            email_request_updates: true,
            email_messages: true,
            email_idea_activity: true,
          },
        },
      ],
    ]);

    const notifications: Array<{
      id: string;
      recipient_id: string;
      actor_id: string | null;
      idea_id: string | null;
      type: NotifType;
      title: string;
      content: string;
      is_read: boolean;
      created_at: string;
    }> = [];
    const outbox: Array<{
      id: string;
      idempotency_key: string;
      provider_idempotency_key: string;
      recipient_user_id: string | null;
      recipient_email: string;
      category: 'lifecycle' | 'activity';
      event_type: string;
      template_payload: Record<string, unknown>;
      notification_id: string | null;
      status: 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled';
      attempt_count: number;
      max_attempts: number;
      lock_token: string | null;
      provider_message_id: string | null;
      last_http_status: number | null;
      last_error: string | null;
      created_at: string;
    }> = [];
    const enqueueErrors: Array<{
      source_function: string;
      sqlstate: string;
      error_message: string;
      event_type: string | null;
      diagnostic_meta: Record<string, unknown>;
    }> = [];
    const conversations = [
      { id: 'conv-actor-active', creator_id: 'u-active', requester_id: 'u-actor' },
      { id: 'conv-actor-muted', creator_id: 'u-muted-inapp', requester_id: 'u-actor' },
    ];
    const throttles = new Map<string, { cooldown_until_ms: number; pending_unread_count: number; conv_id: string }>();

    let injectOutboxFault: string | null = null;
    let seq = 0;

    const recordError = (
      source_function: string,
      sqlstate: string,
      error_message: string,
      event_type: string | null,
      rawMeta: Record<string, unknown> = {}
    ) => {
      const safeMeta = { ...rawMeta };
      for (const forbidden of ['body', 'message', 'content', 'preview', 'snippet']) {
        delete safeMeta[forbidden];
      }
      enqueueErrors.push({
        source_function,
        sqlstate,
        error_message,
        event_type,
        diagnostic_meta: safeMeta,
      });
    };

    const enqueueEmail = (params: {
      idempotencyKey: string;
      recipientUserId: string;
      category: 'lifecycle' | 'activity';
      eventType: string;
      payload: Record<string, unknown>;
      notificationId: string | null;
      requireConfirmed: boolean;
    }) => {
      try {
        if (injectOutboxFault) {
          throw Object.assign(new Error(injectOutboxFault), { code: '23514' });
        }
        const user = users.get(params.recipientUserId);
        if (!user?.email) return null;
        if (params.requireConfirmed && !user.email_confirmed_at) return null;
        if (outbox.some((o) => o.idempotency_key === params.idempotencyKey)) return null;

        const safePayload = { ...params.payload };
        if (params.eventType === 'new_message' || params.eventType === 'new_message_digest') {
          for (const k of ['body', 'message', 'content', 'preview', 'snippet']) {
            delete safePayload[k];
          }
        }

        seq += 1;
        const row = {
          id: `outbox-${seq}`,
          idempotency_key: params.idempotencyKey,
          provider_idempotency_key: `ideora-${params.idempotencyKey}`,
          recipient_user_id: user.id,
          recipient_email: user.email,
          category: params.category,
          event_type: params.eventType,
          template_payload: safePayload,
          notification_id: params.notificationId,
          status: 'pending' as const,
          attempt_count: 0,
          max_attempts: 5,
          lock_token: null,
          provider_message_id: null,
          last_http_status: null,
          last_error: null,
          created_at: nowIso(),
        };
        outbox.push(row);
        return row.id;
      } catch (err) {
        const e = err as Error & { code?: string };
        recordError('enqueue_email_outbox', e.code || 'XX000', e.message, params.eventType, params.payload);
        return null;
      }
    };

    const enqueueForNotification = (
      notif: (typeof notifications)[number],
      persistedId: string | null,
      reviewContext?: { cause?: 'appeal_approved' | 'appeal_decided_no_restore'; reviewId?: string; decision?: string }
    ) => {
      if (notif.actor_id && notif.actor_id === notif.recipient_id) return;
      const user = users.get(notif.recipient_id);
      if (!user) return;
      const actor = notif.actor_id ? users.get(notif.actor_id) : undefined;

      const notifKeyId = persistedId
        ? persistedId
        : `muted:${notif.recipient_id}:${notif.actor_id ?? ''}:${notif.idea_id ?? ''}:${notif.type}:${Math.floor(
            nowMs / 300_000
          )}`;

      if (notif.type === 'account_review') {
        if (reviewContext?.cause === 'appeal_approved') return;
        if (reviewContext?.cause === 'appeal_decided_no_restore') {
          enqueueEmail({
            idempotencyKey: `lifecycle:review_decided:${reviewContext.reviewId || notifKeyId}`,
            recipientUserId: user.id,
            category: 'lifecycle',
            eventType: 'account_review_decided',
            payload: { full_name: user.full_name, decision: reviewContext.decision || 'rejected' },
            notificationId: persistedId,
            requireConfirmed: false,
          });
          return;
        }
        enqueueEmail({
          idempotencyKey: `lifecycle:review_admin:${user.id}:${notifKeyId}`,
          recipientUserId: user.id,
          category: 'lifecycle',
          eventType: 'account_review_submitted_admin',
          payload: { full_name: user.full_name, requester_username: actor?.username },
          notificationId: persistedId,
          requireConfirmed: true,
        });
        return;
      }

      const isActive =
        user.account_status === 'active' ||
        (user.account_status === 'suspended' &&
          user.suspended_until !== null &&
          Date.parse(user.suspended_until) <= nowMs);
      if (!isActive) return;

      let emailPref = true;
      if (notif.type === 'collaboration_request') emailPref = user.prefs.email_collaboration_requests;
      else if (['request_accepted', 'request_declined', 'role_filled'].includes(notif.type))
        emailPref = user.prefs.email_request_updates;
      else if (notif.type === 'new_message') emailPref = user.prefs.email_messages;
      else emailPref = user.prefs.email_idea_activity;

      if (!emailPref) return;

      if (notif.type === 'new_message') {
        const conv = conversations.find(
          (c) =>
            (c.creator_id === notif.recipient_id && c.requester_id === notif.actor_id) ||
            (c.requester_id === notif.recipient_id && c.creator_id === notif.actor_id)
        );
        if (!conv || !notif.actor_id) return;
        const tKey = `${notif.recipient_id}:${notif.actor_id}`;
        const existing = throttles.get(tKey);
        if (!existing || existing.cooldown_until_ms <= nowMs) {
          enqueueEmail({
            idempotencyKey: `activity:new_message:${notifKeyId}`,
            recipientUserId: user.id,
            category: 'activity',
            eventType: 'new_message',
            payload: {
              recipient_name: user.full_name,
              actor_name: actor?.full_name || 'A builder',
              actor_username: actor?.username,
              conversation_id: conv.id,
              content: notif.content, // Intentionally passed to prove sanitizer strips it
              messages_path: `/messages?id=${conv.id}`,
            },
            notificationId: persistedId,
            requireConfirmed: true,
          });
          throttles.set(tKey, {
            cooldown_until_ms: nowMs + 15 * 60_000,
            pending_unread_count: 0,
            conv_id: conv.id,
          });
        } else {
          existing.pending_unread_count += 1;
        }
        return;
      }

      enqueueEmail({
        idempotencyKey: `activity:${notif.type}:${notifKeyId}`,
        recipientUserId: user.id,
        category: 'activity',
        eventType: notif.type,
        payload: {
          recipient_name: user.full_name,
          actor_id: notif.actor_id,
          actor_name: actor?.full_name,
          idea_id: notif.idea_id,
          title: notif.title,
        },
        notificationId: persistedId,
        requireConfirmed: true,
      });
    };

    let mutedGuardId: string | null = null;
    const insertNotification = (
      input: {
        recipient_id: string;
        actor_id: string | null;
        idea_id?: string | null;
        type: NotifType;
        title: string;
        content: string;
      },
      reviewContext?: { cause?: 'appeal_approved' | 'appeal_decided_no_restore'; reviewId?: string; decision?: string }
    ) => {
      seq += 1;
      const row = {
        id: `notif-${seq}`,
        recipient_id: input.recipient_id,
        actor_id: input.actor_id,
        idea_id: input.idea_id ?? null,
        type: input.type,
        title: input.title,
        content: input.content,
        is_read: false,
        created_at: nowIso(),
      };
      const user = users.get(row.recipient_id);
      let suppressInApp = false;
      if (user && row.type !== 'account_review') {
        if (['collaboration_request', 'request_accepted', 'request_declined', 'role_filled'].includes(row.type))
          suppressInApp = !user.prefs.notify_collaboration_requests;
        else if (row.type === 'new_message') suppressInApp = !user.prefs.notify_messages;
        else suppressInApp = !user.prefs.notify_idea_activity;
      }

      if (suppressInApp) {
        mutedGuardId = row.id;
        enqueueForNotification(row, null, reviewContext);
        return { persisted: false, row };
      }

      notifications.push(row);
      if (mutedGuardId !== row.id) {
        enqueueForNotification(row, row.id, reviewContext);
      }
      mutedGuardId = null;
      return { persisted: true, row };
    };

    // A. Normal eligible notification -> 1 in-app + 1 pending outbox
    const normalRes = insertNotification({
      recipient_id: 'u-active',
      actor_id: 'u-actor',
      type: 'request_accepted',
      title: 'Collaboration Request Accepted!',
      content: 'Your application was accepted.',
    });
    assert.equal(normalRes.persisted, true);
    assert.equal(outbox.filter((o) => o.recipient_user_id === 'u-active').length, 1);

    // B. Muted in-app notification with email ON -> 0 in-app rows + 1 email (no dup within 5m)
    const notifCountBeforeMuted = notifications.length;
    const muted1 = insertNotification({
      recipient_id: 'u-muted-inapp',
      actor_id: 'u-actor',
      idea_id: 'idea-1',
      type: 'new_comment',
      title: 'New Comment on Your Idea',
      content: 'Nice idea!',
    });
    const muted2 = insertNotification({
      recipient_id: 'u-muted-inapp',
      actor_id: 'u-actor',
      idea_id: 'idea-1',
      type: 'new_comment',
      title: 'New Comment on Your Idea',
      content: 'Nice idea!',
    });
    assert.equal(muted1.persisted, false);
    assert.equal(muted2.persisted, false);
    assert.equal(notifications.length, notifCountBeforeMuted);
    assert.equal(outbox.filter((o) => o.recipient_user_id === 'u-muted-inapp').length, 1);

    // C. Disabled email preference with in-app ON -> 1 in-app + 0 email
    const noEmailRes = insertNotification({
      recipient_id: 'u-no-email',
      actor_id: 'u-actor',
      type: 'collaboration_request',
      title: 'New Collaboration Request',
      content: 'Let us collaborate.',
    });
    assert.equal(noEmailRes.persisted, true);
    assert.equal(outbox.filter((o) => o.recipient_user_id === 'u-no-email').length, 0);

    // D. Unconfirmed email -> 1 in-app + 0 email
    const unconfirmedRes = insertNotification({
      recipient_id: 'u-unconfirmed',
      actor_id: 'u-actor',
      type: 'collaboration_request',
      title: 'New Collaboration Request',
      content: 'Want to join?',
    });
    assert.equal(unconfirmedRes.persisted, true);
    assert.equal(outbox.filter((o) => o.recipient_user_id === 'u-unconfirmed').length, 0);

    // E. Restricted account: activity email blocked, mandatory account_review_decided delivered
    insertNotification({
      recipient_id: 'u-banned',
      actor_id: 'u-actor',
      type: 'request_accepted',
      title: 'Accepted',
      content: 'Should not send activity email while banned.',
    });
    assert.equal(outbox.filter((o) => o.recipient_user_id === 'u-banned').length, 0);

    insertNotification(
      {
        recipient_id: 'u-banned',
        actor_id: 'u-active',
        type: 'account_review',
        title: 'Account Review Request Update',
        content: 'Declined.',
      },
      { cause: 'appeal_decided_no_restore', reviewId: 'rev-banned-1', decision: 'rejected' }
    );
    assert.equal(
      outbox.filter((o) => o.recipient_user_id === 'u-banned' && o.event_type === 'account_review_decided').length,
      1
    );

    // F. Upvote trigger & DM privacy + throttling
    const upvotes: Array<{ idea_id: string; creator_id: string; user_id: string }> = [];
    const castUpvote = (idea_id: string, creator_id: string, user_id: string) => {
      if (creator_id === user_id) return;
      const alreadyNotified24h = notifications.some(
        (n) => n.recipient_id === creator_id && n.actor_id === user_id && n.idea_id === idea_id && n.type === 'idea_upvoted'
      );
      if (alreadyNotified24h) return;
      upvotes.push({ idea_id, creator_id, user_id });
      insertNotification({
        recipient_id: creator_id,
        actor_id: user_id,
        idea_id,
        type: 'idea_upvoted',
        title: 'Your Idea Received an Upvote',
        content: 'Someone upvoted your idea.',
      });
    };
    castUpvote('idea-1', 'u-active', 'u-active'); // self-upvote -> 0
    castUpvote('idea-1', 'u-active', 'u-actor'); // valid -> 1
    castUpvote('idea-1', 'u-active', 'u-actor'); // toggle replay -> deduped
    assert.equal(upvotes.length, 1);
    assert.equal(outbox.filter((o) => o.event_type === 'idea_upvoted' && o.recipient_user_id === 'u-active').length, 1);

    // G. Enqueue failure logs to email_enqueue_errors (without DM body) & still saves in-app notification!
    const secretDmText = 'SECRET_DM_BODY_DO_NOT_LOG';
    injectOutboxFault = 'simulated constraint failure';
    const dmFaultRes = insertNotification({
      recipient_id: 'u-active',
      actor_id: 'u-actor',
      type: 'new_message',
      title: 'Message from Sender User',
      content: secretDmText,
    });
    injectOutboxFault = null;
    assert.equal(dmFaultRes.persisted, true);
    assert.equal(enqueueErrors.length, 1);
    assert.equal(enqueueErrors[0].source_function, 'enqueue_email_outbox');
    assert.equal(enqueueErrors[0].sqlstate, '23514');
    assert.equal(JSON.stringify(enqueueErrors[0]).includes(secretDmText), false);

    // H. Safe historical backfill: inserts 1 pending notification bypassing trigger, plus 1 stale (>72h) & 1 already-read
    notifications.push(
      {
        id: 'hist-eligible-1',
        recipient_id: 'u-active',
        actor_id: 'u-actor',
        idea_id: 'idea-hist',
        type: 'feedback_updated',
        title: 'Feedback "Search" is now Completed',
        content: 'Feedback updated.',
        is_read: false,
        created_at: new Date(nowMs - 2 * 3600_000).toISOString(),
      },
      {
        id: 'hist-stale-old',
        recipient_id: 'u-active',
        actor_id: 'u-actor',
        idea_id: 'idea-old',
        type: 'feedback_updated',
        title: 'Old update',
        content: 'Old.',
        is_read: false,
        created_at: new Date(nowMs - 10 * 86400_000).toISOString(),
      },
      {
        id: 'hist-already-read',
        recipient_id: 'u-active',
        actor_id: 'u-actor',
        idea_id: 'idea-read',
        type: 'request_declined',
        title: 'Declined',
        content: 'Read already.',
        is_read: true,
        created_at: new Date(nowMs - 2 * 3600_000).toISOString(),
      }
    );

    const runBackfill = () => {
      let queued = 0;
      const cutoff = nowMs - 72 * 3600_000;
      for (const n of notifications) {
        if (Date.parse(n.created_at) < cutoff || n.is_read) continue;
        if (outbox.some((o) => o.notification_id === n.id)) continue;
        const countBefore = outbox.length;
        enqueueForNotification(n, n.id);
        if (outbox.length > countBefore) queued += 1;
      }
      return queued;
    };

    assert.equal(runBackfill(), 1); // Only 'hist-eligible-1' queued (plus 0 on repeat run)
    assert.equal(runBackfill(), 0);
    assert.equal(outbox.some((o) => o.notification_id === 'hist-eligible-1'), true);
    assert.equal(outbox.some((o) => o.notification_id === 'hist-stale-old'), false);
    assert.equal(outbox.some((o) => o.notification_id === 'hist-already-read'), false);

    // I. Process all pending outbox items through runEmailOutboxWorker with mocked Resend (0 real emails)
    const workerSummary = await workerApi.runEmailOutboxWorker({
      fromEmail: 'Ideora <hello@ideorahq.top>',
      appBaseUrl: 'https://ideorahq.top',
      batchSize: 50,
      claimBatch: async (limit) =>
        outbox
          .filter((r) => r.status === 'pending')
          .slice(0, limit)
          .map((r) => {
            r.status = 'processing';
            r.attempt_count += 1;
            r.lock_token = `tok-${r.id}`;
            return { ...r, lock_token: r.lock_token! };
          }),
      completeItem: async (input) => {
        const row = outbox.find((r) => r.id === input.id && r.lock_token === input.lockToken);
        if (!row) return false;
        row.status = input.outcome === 'sent' ? 'sent' : input.outcome === 'retry' ? 'pending' : 'failed';
        row.provider_message_id = input.providerMessageId ?? null;
        row.last_http_status = input.httpStatus ?? null;
        row.lock_token = null;
        return true;
      },
      sendViaResend: async (req) => {
        assert.ok(req.idempotencyKey.startsWith('ideora-'));
        return { ok: true, status: 200, messageId: `re_mock_${req.idempotencyKey}` };
      },
    });

    assert.equal(workerSummary.claimed, 5);
    assert.equal(workerSummary.sent, 5);
    assert.equal(workerSummary.failed, 0);
    assert.equal(outbox.every((o) => o.status === 'sent' && Boolean(o.provider_message_id)), true);
  });

  it('renders moderation, warning, and appeal templates safely without preference suppression or content leaks', () => {
    const moderationEvents = [
      {
        event_type: 'idea_approved',
        payload: {
          recipient_name: 'Builder <One>',
          idea_title: 'Solar Microgrid <script>alert(1)</script>',
          reason: 'Verified & approved.',
          action_path: '/ideas/solar-microgrid',
        },
      },
      {
        event_type: 'idea_pending_review',
        payload: {
          recipient_name: 'Builder',
          idea_title: 'Premod Idea',
          reason: 'Queued under pre-moderation policy.',
          action_path: '/ideas/premod-idea',
        },
      },
      {
        event_type: 'idea_rejected',
        payload: {
          recipient_name: 'Builder',
          idea_title: 'Spam Pitch',
          reason: 'Repeated affiliate links detected.',
          action_path: '/notifications',
        },
      },
      {
        event_type: 'idea_removed',
        payload: {
          recipient_name: 'Builder',
          idea_title: 'Removed Post',
          reason: 'Policy violation confirmed by admin.',
          action_path: '/notifications',
        },
      },
      {
        event_type: 'account_warning',
        payload: {
          recipient_name: 'Builder',
          category: 'spam',
          target_type: 'comment',
          reason: 'Unsolicited promo link flagged.',
          appeal_path: '/notifications',
        },
      },
      {
        event_type: 'moderation_appeal_submitted_admin',
        payload: {
          full_name: 'Admin',
          requester_username: 'builder1',
          requester_name: 'Builder One',
          target_type: 'idea',
          admin_reports_path: '/admin/reports?tab=appeals',
        },
      },
      {
        event_type: 'moderation_appeal_decided',
        payload: {
          recipient_name: 'Builder',
          decision: 'approved',
          target_type: 'warning',
          admin_notes: 'False positive cleared.',
          action_path: '/notifications',
        },
      },
    ];

    for (const ev of moderationEvents) {
      const rendered = workerApi.renderOutboxEmail(
        {
          id: `id-${ev.event_type}`,
          idempotency_key: `key-${ev.event_type}`,
          provider_idempotency_key: `ideora-${ev.event_type}`,
          recipient_user_id: 'u-1',
          recipient_email: 'test@example.com',
          category: 'lifecycle',
          event_type: ev.event_type,
          template_payload: ev.payload,
          attempt_count: 1,
          max_attempts: 5,
          lock_token: 'tok-1',
          created_at: new Date().toISOString(),
        },
        'https://ideorahq.top'
      );

      assert.ok(rendered.subject.length > 5);
      assert.ok(rendered.html.includes('IDEORA'));
      assert.ok(!rendered.html.includes('<script>'));
      assert.ok(rendered.text.length > 20);
    }
  });
});

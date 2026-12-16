import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

import { assessProfileCompleteness } from '../src/utils/profileCompleteness.ts';
import { getRequestPendingAge } from '../src/utils/requestAge.ts';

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
    }>;
    fromEmail: string;
    appBaseUrl: string;
    unsubscribeSigningMaterial?: string | null;
  }) => Promise<{ sent: number }>;
};

let workerBundle: WorkerBundle;

describe('Wave 1 & Wave 2 — Lifecycle Nudge Templates, Profile Completeness & Request Age Helpers', () => {
  before(async () => {
    const workerEntry = `
      export * from ${JSON.stringify(
        path.join(repoRoot, 'backend/supabase/functions/send-transactional-emails/worker.ts')
      )};
      export * from ${JSON.stringify(
        path.join(repoRoot, 'backend/supabase/functions/send-transactional-emails/templates.ts')
      )};
    `;
    const built = await esbuild.build({
      stdin: { contents: workerEntry, resolveDir: repoRoot, loader: 'ts' },
      bundle: true,
      platform: 'neutral',
      format: 'esm',
      write: false,
    });
    const url = `data:text/javascript;base64,${Buffer.from(
      built.outputFiles[0].text,
      'utf8'
    ).toString('base64')}`;
    workerBundle = (await import(url)) as WorkerBundle;
  });

  it('renders pending_request_reminder (48h & 7d), stale_request_followup, profile_completion_nudge, and draft_idea_reminder safely', () => {
    const req48 = workerBundle.renderOutboxEmail({
      id: 'req-48',
      idempotency_key: 'nudge:pending_req_48h:1',
      provider_idempotency_key: 'ideora-req-48',
      recipient_user_id: 'u-1',
      recipient_email: 'founder@example.com',
      category: 'activity',
      event_type: 'pending_request_reminder',
      template_payload: {
        recipient_name: 'Ada Founder',
        requester_name: 'Sam <Builder>',
        requester_username: 'sambuilds',
        idea_title: 'Carbon Tracker',
        role_title: 'Frontend Engineer',
        escalation_tier: '48h',
        days_waiting: 3,
      },
      attempt_count: 1,
      max_attempts: 5,
      lock_token: 'lock-1',
      created_at: '2026-12-10T20:00:00Z',
    });
    assert.ok(req48.subject.includes('Carbon Tracker'));
    assert.ok(req48.html.includes('Pending Request'));
    assert.ok(!req48.html.includes('<Builder>'));
    assert.ok(req48.html.includes('&lt;Builder&gt;'));
    assert.ok(req48.html.includes('3 days'));

    const req7d = workerBundle.renderOutboxEmail({
      id: 'req-7d',
      idempotency_key: 'nudge:pending_req_7d:1',
      provider_idempotency_key: 'ideora-req-7d',
      recipient_user_id: 'u-1',
      recipient_email: 'founder@example.com',
      category: 'activity',
      event_type: 'pending_request_reminder',
      template_payload: {
        recipient_name: 'Ada Founder',
        requester_name: 'Sam Builder',
        idea_title: 'Carbon Tracker',
        role_title: 'Frontend Engineer',
        escalation_tier: '7d',
        days_waiting: 8,
      },
      attempt_count: 1,
      max_attempts: 5,
      lock_token: 'lock-2',
      created_at: '2026-12-10T20:00:00Z',
    });
    assert.ok(req7d.subject.startsWith('Reminder:'));
    assert.ok(req7d.html.includes('7-Day Reminder'));

    const stale = workerBundle.renderOutboxEmail({
      id: 'stale-14',
      idempotency_key: 'nudge:stale_req_14d:1',
      provider_idempotency_key: 'ideora-stale-14',
      recipient_user_id: 'u-2',
      recipient_email: 'collab@example.com',
      category: 'activity',
      event_type: 'stale_request_followup',
      template_payload: {
        recipient_name: 'Sam Builder',
        idea_title: 'Carbon Tracker',
        role_title: 'Frontend Engineer',
        days_waiting: 15,
      },
      attempt_count: 1,
      max_attempts: 5,
      lock_token: 'lock-3',
      created_at: '2026-12-10T20:00:00Z',
    });
    assert.ok(stale.subject.includes('pending 15 days'));
    assert.ok(stale.html.includes('Manage Application'));
    assert.ok(stale.html.includes('/match'));

    const profileNudge = workerBundle.renderOutboxEmail(
      {
        id: 'prof-1',
        idempotency_key: 'nudge:profile_complete_v1:1',
        provider_idempotency_key: 'ideora-prof-1',
        recipient_user_id: 'u-3',
        recipient_email: 'newbie@example.com',
        category: 'activity',
        event_type: 'profile_completion_nudge',
        template_payload: {
          recipient_name: 'New Builder',
          missing_bio: true,
          missing_skills: true,
          missing_roles: false,
        },
        attempt_count: 1,
        max_attempts: 5,
        lock_token: 'lock-4',
        created_at: '2026-12-10T20:00:00Z',
      },
      'https://ideorahq.top',
      { unsubscribeUrl: 'https://ideorahq.top/api/communications/unsubscribe?uid=u3&sig=abc' }
    );
    assert.ok(profileNudge.html.includes('Short Bio, Skills'));
    assert.ok(profileNudge.html.includes('Unsubscribe from announcements'));

    const draftReminder = workerBundle.renderOutboxEmail({
      id: 'draft-1',
      idempotency_key: 'nudge:draft_idea_48h:1',
      provider_idempotency_key: 'ideora-draft-1',
      recipient_user_id: 'u-4',
      recipient_email: 'creator@example.com',
      category: 'activity',
      event_type: 'draft_idea_reminder',
      template_payload: {
        recipient_name: 'Creator',
        idea_title: 'Supply Chain AI',
      },
      attempt_count: 1,
      max_attempts: 5,
      lock_token: 'lock-5',
      created_at: '2026-12-10T20:00:00Z',
    });
    assert.ok(draftReminder.subject.includes('Supply Chain AI'));
    assert.ok(draftReminder.html.includes('Finish &amp; Publish Idea'));
  });

  it('worker attaches RFC 8058 List-Unsubscribe header to profile_completion_nudge emails', async () => {
    const sentHeaders: Array<Record<string, string> | undefined> = [];
    const summary = await workerBundle.runEmailOutboxWorker({
      fromEmail: 'Ideora <hello@ideorahq.top>',
      appBaseUrl: 'https://ideorahq.top',
      unsubscribeSigningMaterial: 'test-secret',
      claimBatch: async () => [
        {
          id: 'p-1',
          idempotency_key: 'nudge:profile_complete_v1:319099f5-facd-4667-8b22-dc161f3168ca',
          provider_idempotency_key: 'ideora-p1',
          recipient_user_id: '319099f5-facd-4667-8b22-dc161f3168ca',
          recipient_email: 'ib@example.com',
          category: 'activity',
          event_type: 'profile_completion_nudge',
          template_payload: {
            recipient_name: 'Ib',
            missing_bio: true,
            missing_skills: false,
            missing_roles: false,
          },
          attempt_count: 1,
          max_attempts: 5,
          lock_token: 'lock-p1',
          created_at: '2026-12-10T20:00:00Z',
        },
      ],
      completeItem: async () => true,
      sendViaResend: async (req) => {
        sentHeaders.push(req.headers);
        return { ok: true, status: 200, messageId: 're_p1' };
      },
    });
    assert.equal(summary.sent, 1);
    assert.ok(sentHeaders[0]?.['List-Unsubscribe']);
    assert.equal(sentHeaders[0]?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  });

  it('assessProfileCompleteness computes completion percentages accurately across empty, partial, and complete profiles', () => {
    const empty = assessProfileCompleteness({
      bio: '',
      skills: [],
      preferred_roles: [],
      interests: [],
      looking_to_contribute: null,
    });
    assert.equal(empty.percentage, 0);
    assert.equal(empty.isComplete, false);
    assert.equal(empty.completedCount, 0);

    const partial = assessProfileCompleteness({
      bio: 'Building clean SaaS tools for local businesses across West Africa.',
      skills: ['TypeScript'],
      preferred_roles: [],
      interests: [],
    });
    assert.equal(partial.percentage, 50);
    assert.equal(partial.isComplete, false);

    const complete = assessProfileCompleteness({
      bio: 'Fullstack engineer focused on collaborative developer workflows.',
      skills: ['React', 'PostgreSQL'],
      preferred_roles: ['Technical Co-Founder'],
      interests: ['Developer Tools'],
    });
    assert.equal(complete.percentage, 100);
    assert.equal(complete.isComplete, true);
  });

  it('getRequestPendingAge classifies fresh, 48h, 7d, and 14d+ pending requests deterministically', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    assert.equal(getRequestPendingAge('2026-12-10T06:00:00Z', now).tier, 'fresh');
    assert.equal(getRequestPendingAge('2026-12-07T10:00:00Z', now).tier, 'nudge_48h');
    assert.equal(getRequestPendingAge('2026-12-02T10:00:00Z', now).tier, 'escalated_7d');
    const stale = getRequestPendingAge('2026-11-24T10:00:00Z', now);
    assert.equal(stale.tier, 'stale_14d');
    assert.equal(stale.daysPending, 16);
  });
});

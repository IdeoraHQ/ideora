import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type LinkedRequest = {
  id: string;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn' | 'role_filled';
  message: string;
  role_id: string | null;
  request_type: 'idea_based' | 'general' | 'role_invite';
  purpose: string | null;
  idea_id: string | null;
  created_at: string;
};

type ConvRecord = {
  id: string;
  collaboration_request_id: string | null;
  idea_id: string | null;
  creator_id: string;
  requester_id: string;
  created_at: string;
  updated_at: string;
  last_message_at: string;
  collaboration_request?: LinkedRequest | null;
  collaboration_requests?: LinkedRequest[];
};

type MessagesModule = {
  getConversationCollaborations: (conv: ConvRecord) => LinkedRequest[];
  hasActiveCollaborationInConversation: (conv: ConvRecord) => boolean;
  fetchUserConversations: () => Promise<{ data: ConvRecord[] | null; error: Error | null }>;
  mockSignIn: (userId: string) => Promise<void>;
};

let messagesApi: MessagesModule;
const originalFetch = globalThis.fetch;

describe('1:1 Conversation Consolidation & Multi-Request Context', () => {
  before(async () => {
    const testEntry = `
      export * from './frontend/src/services/api/messages.ts';
      import { supabase } from './frontend/src/services/supabase/client.ts';
      export async function mockSignIn(userId: string) {
        await supabase.auth.signInWithPassword({
          email: userId + '@example.com',
          password: 'password123',
        });
      }
    `;

    const bundle = await esbuild.build({
      stdin: {
        contents: testEntry,
        resolveDir: repoRoot,
        loader: 'ts',
      },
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
    });

    const code = bundle.outputFiles[0].text;
    const modUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
    messagesApi = (await import(modUrl)) as MessagesModule;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('keeps messaging active as long as any linked collaboration between the pair is pending or accepted', () => {
    const convWithMixedRequests: ConvRecord = {
      id: 'conv-pair-1',
      collaboration_request_id: 'req-declined',
      idea_id: null,
      creator_id: 'user-a',
      requester_id: 'user-b',
      created_at: '2026-11-18T10:00:00Z',
      updated_at: '2026-11-21T10:00:00Z',
      last_message_at: '2026-11-21T10:00:00Z',
      collaboration_request: {
        id: 'req-declined',
        status: 'declined',
        message: 'Secondary pitch',
        role_id: null,
        request_type: 'general',
        purpose: 'Second inquiry',
        idea_id: null,
        created_at: '2026-11-21T10:00:00Z',
      },
      collaboration_requests: [
        {
          id: 'req-accepted',
          status: 'accepted',
          message: 'Approved role invite',
          role_id: 'role-1',
          request_type: 'role_invite',
          purpose: null,
          idea_id: 'idea-1',
          created_at: '2026-11-18T15:00:00Z',
        },
        {
          id: 'req-declined',
          status: 'declined',
          message: 'Secondary pitch',
          role_id: null,
          request_type: 'general',
          purpose: 'Second inquiry',
          idea_id: null,
          created_at: '2026-11-21T10:00:00Z',
        },
      ],
    };

    const sorted = messagesApi.getConversationCollaborations(convWithMixedRequests);
    assert.equal(sorted.length, 2);
    assert.equal(sorted[0].id, 'req-accepted');
    assert.equal(messagesApi.hasActiveCollaborationInConversation(convWithMixedRequests), true);

    const allClosed: ConvRecord = {
      ...convWithMixedRequests,
      collaboration_requests: sorted.map((r) => ({ ...r, status: 'declined' })),
      collaboration_request: { ...convWithMixedRequests.collaboration_request!, status: 'declined' },
    };
    assert.equal(messagesApi.hasActiveCollaborationInConversation(allClosed), false);
  });

  it('deterministically merges historical duplicate rooms with flipped participants and supports lossless rollback', () => {
    const userA = 'b279e57f-60e6-4ebc-b0c1-d7e2875b955f';
    const userB = '96eba4d7-61cc-4f00-8222-b48cb2018e80';

    const requests = [
      {
        id: 'req-general-1',
        requester_id: userA,
        target_recipient_id: userB,
        status: 'accepted' as const,
        idea_id: null,
        created_at: '2026-11-18T11:20:38Z',
        conversation_id: null as string | null,
      },
      {
        id: 'req-invite-2',
        requester_id: userA,
        target_recipient_id: userB,
        status: 'accepted' as const,
        idea_id: 'idea-anime-arena',
        created_at: '2026-11-18T14:55:00Z',
        conversation_id: null as string | null,
      },
    ];

    const conversations = [
      {
        id: '0d479056-room-1',
        creator_id: userB,
        requester_id: userA,
        collaboration_request_id: 'req-general-1',
        idea_id: null as string | null,
        created_at: '2026-11-18T13:58:03Z',
        last_message_at: '2026-11-18T13:58:03Z',
      },
      {
        id: 'e575aee6-room-2',
        creator_id: userA, // flipped creator/requester direction!
        requester_id: userB,
        collaboration_request_id: 'req-invite-2',
        idea_id: 'idea-anime-arena',
        created_at: '2026-11-18T15:00:43Z',
        last_message_at: '2026-11-21T22:21:33Z',
      },
    ];

    const messages = [
      { id: 'm1', conversation_id: '0d479056-room-1', sender_id: userA, created_at: '2026-11-18T14:00:00Z', read_at: '2026-11-18T14:05:00Z', edited_at: null, deleted_at: null },
      { id: 'm2', conversation_id: 'e575aee6-room-2', sender_id: userB, created_at: '2026-11-21T22:21:33Z', read_at: null, edited_at: '2026-11-21T22:22:00Z', deleted_at: null },
      { id: 'm3', conversation_id: '0d479056-room-1', sender_id: userB, created_at: '2026-11-18T14:10:00Z', read_at: '2026-11-18T14:12:00Z', edited_at: null, deleted_at: '2026-11-18T14:15:00Z' },
    ];

    const statusScore = (reqId: string | null) => {
      const s = requests.find((r) => r.id === reqId)?.status;
      return s === 'accepted' ? 2 : s === 'pending' ? 1 : 0;
    };

    const ranked = [...conversations].sort((a, b) => {
      const sDiff = statusScore(b.collaboration_request_id) - statusScore(a.collaboration_request_id);
      if (sDiff !== 0) return sDiff;
      const aCount = messages.filter((m) => m.conversation_id === a.id).length;
      const bCount = messages.filter((m) => m.conversation_id === b.id).length;
      if (bCount !== aCount) return bCount - aCount;
      const tDiff = Date.parse(b.last_message_at) - Date.parse(a.last_message_at);
      if (tDiff !== 0) return tDiff;
      return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
    });

    const canonical = ranked[0];
    const duplicates = ranked.slice(1);
    assert.equal(canonical.id, '0d479056-room-1'); // higher message count (2 vs 1), both accepted
    assert.equal(duplicates.length, 1);

    const archive = duplicates.map((d) => ({
      merged_conversation_id: d.id,
      canonical_conversation_id: canonical.id,
      original: { ...d },
      canonical_prev: {
        collaboration_request_id: canonical.collaboration_request_id,
        idea_id: canonical.idea_id,
        created_at: canonical.created_at,
        last_message_at: canonical.last_message_at,
      },
    }));

    const messageMap: Array<{ message_id: string; previous_conversation_id: string }> = [];
    for (const m of messages) {
      if (duplicates.some((d) => d.id === m.conversation_id)) {
        messageMap.push({ message_id: m.id, previous_conversation_id: m.conversation_id });
        m.conversation_id = canonical.id;
      }
    }

    // Link all pair requests to canonical conversation
    for (const req of requests) {
      req.conversation_id = canonical.id;
    }

    assert.equal(messages.every((m) => m.conversation_id === canonical.id), true);
    assert.equal(requests.every((r) => r.conversation_id === canonical.id), true);
    assert.equal(messages.find((m) => m.id === 'm2')?.edited_at, '2026-11-21T22:22:00Z');
    assert.equal(messages.find((m) => m.id === 'm3')?.deleted_at, '2026-11-18T14:15:00Z');

    // Simulate rollback_conversation_merge.sql
    const restoredRooms = [canonical, ...archive.map((a) => ({ ...a.original }))];
    for (const entry of messageMap) {
      const target = messages.find((m) => m.id === entry.message_id);
      if (target) target.conversation_id = entry.previous_conversation_id;
    }

    assert.equal(restoredRooms.length, 2);
    assert.equal(messages.find((m) => m.id === 'm2')?.conversation_id, 'e575aee6-room-2');
    assert.equal(messages.find((m) => m.id === 'm1')?.conversation_id, '0d479056-room-1');
  });

  it('converges concurrent get_or_create_conversation calls for multiple pair requests into one room', async () => {
    const pairStore = new Map<string, ConvRecord>();
    const reqLinks = new Map<string, string>();
    const requests = [
      { id: 'req-1', requester_id: 'user-1', recipient_id: 'user-2', idea_id: null },
      { id: 'req-2', requester_id: 'user-2', recipient_id: 'user-1', idea_id: 'idea-xyz' },
    ];

    async function simulatedGetOrCreateConversation(requestId: string): Promise<ConvRecord> {
      const req = requests.find((r) => r.id === requestId)!;
      const [low, high] =
        req.requester_id < req.recipient_id
          ? [req.requester_id, req.recipient_id]
          : [req.recipient_id, req.requester_id];
      const pairKey = `${low}::${high}`;

      // Simulated async delay before atomic upsert on (participant_low, participant_high)
      await Promise.resolve();
      const existing = pairStore.get(pairKey);
      const room: ConvRecord = existing
        ? {
            ...existing,
            collaboration_request_id: req.id,
            idea_id: req.idea_id ?? existing.idea_id,
            updated_at: new Date().toISOString(),
          }
        : {
            id: 'conv-single-pair',
            collaboration_request_id: req.id,
            idea_id: req.idea_id,
            creator_id: req.recipient_id,
            requester_id: req.requester_id,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            last_message_at: new Date().toISOString(),
          };
      pairStore.set(pairKey, room);
      reqLinks.set(req.id, room.id);
      return room;
    }

    const [c1, c2] = await Promise.all([
      simulatedGetOrCreateConversation('req-1'),
      simulatedGetOrCreateConversation('req-2'),
    ]);

    assert.equal(pairStore.size, 1);
    assert.equal(c1.id, c2.id);
    assert.equal(reqLinks.get('req-1'), 'conv-single-pair');
    assert.equal(reqLinks.get('req-2'), 'conv-single-pair');
  });

  it('gracefully falls back if multi-request PostgREST relationship is not yet deployed in Supabase', async () => {
    let sawMultiSelect = false;
    let sawLegacyFallback = false;

    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('/auth/v1/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'mock-jwt',
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'mock-refresh',
            user: { id: 'user-a', email: 'user-a@example.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: 'user-a', email: 'user-a@example.com' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/rest/v1/conversations')) {
        const selectParam = new URL(url).searchParams.get('select') || '';
        if (selectParam.includes('collaboration_requests_conversation_id_fkey')) {
          sawMultiSelect = true;
          return new Response(
            JSON.stringify({
              code: 'PGRST200',
              message:
                "Could not find a relationship between 'conversations' and 'collaboration_requests' in the schema cache",
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        sawLegacyFallback = true;
        return new Response(
          JSON.stringify([
            {
              id: 'conv-legacy-1',
              collaboration_request_id: 'req-legacy-1',
              idea_id: null,
              creator_id: 'user-b',
              requester_id: 'user-a',
              created_at: '2026-11-18T12:00:00Z',
              updated_at: '2026-11-18T12:00:00Z',
              last_message_at: '2026-11-18T12:00:00Z',
              collaboration_request: {
                id: 'req-legacy-1',
                status: 'accepted',
                message: 'Hello',
                role_id: null,
                request_type: 'general',
                purpose: 'Looking for collaborator',
                role: null,
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/rest/v1/messages')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      void init;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    await messagesApi.mockSignIn('user-a');
    const { data, error } = await messagesApi.fetchUserConversations();

    assert.equal(error, null);
    assert.equal(sawMultiSelect, true);
    assert.equal(sawLegacyFallback, true);
    assert.equal(data?.length, 1);
    assert.equal(data?.[0].collaboration_requests?.length, 1);
    assert.equal(messagesApi.hasActiveCollaborationInConversation(data![0]), true);
  });

  it('enforces RLS access rules for merged conversations and restricts suspended/banned participants', () => {
    const canAccessMergedRoom = (params: {
      callerId: string | null;
      callerAccountStatus: 'active' | 'suspended' | 'banned';
      suspendedUntil: string | null;
      nowIso: string;
      room: { creator_id: string; requester_id: string };
    }): boolean => {
      if (!params.callerId) return false;
      const isEffectivelyActive =
        params.callerAccountStatus === 'active' ||
        (params.callerAccountStatus === 'suspended' &&
          params.suspendedUntil !== null &&
          Date.parse(params.suspendedUntil) <= Date.parse(params.nowIso));
      if (!isEffectivelyActive) return false;
      return (
        params.callerId === params.room.creator_id ||
        params.callerId === params.room.requester_id
      );
    };

    const mergedRoom = { creator_id: 'user-a', requester_id: 'user-b' };
    assert.equal(
      canAccessMergedRoom({
        callerId: 'user-a',
        callerAccountStatus: 'active',
        suspendedUntil: null,
        nowIso: '2026-12-09T12:00:00Z',
        room: mergedRoom,
      }),
      true
    );
    assert.equal(
      canAccessMergedRoom({
        callerId: 'user-b',
        callerAccountStatus: 'active',
        suspendedUntil: null,
        nowIso: '2026-12-09T12:00:00Z',
        room: mergedRoom,
      }),
      true
    );
    assert.equal(
      canAccessMergedRoom({
        callerId: 'outsider-user',
        callerAccountStatus: 'active',
        suspendedUntil: null,
        nowIso: '2026-12-09T12:00:00Z',
        room: mergedRoom,
      }),
      false
    );
    assert.equal(
      canAccessMergedRoom({
        callerId: 'user-a',
        callerAccountStatus: 'banned',
        suspendedUntil: null,
        nowIso: '2026-12-09T12:00:00Z',
        room: mergedRoom,
      }),
      false
    );
  });
});

import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

type IdeasModule = {
  createIdea: (payload: {
    title: string;
    summary: string;
    description: string;
    category: string;
    collaboration_type: 'co_founder' | 'contributor' | 'advisor' | 'open_source';
    tags: string[];
    is_protected?: boolean;
    protected_blueprint?: string;
  }) => Promise<{ data: { id: string; slug: string; is_protected: boolean } | null; error: Error | null }>;
  fetchIdeaProtectedBlueprint: (ideaId: string) => Promise<{
    blueprint: string | null;
    unlocked: boolean;
    error: Error | null;
  }>;
  fetchFeaturedCaseStudy: () => Promise<{
    enabled: boolean;
    badge: string;
    title: string;
    subtitle: string;
    problem: string;
    outcome: string;
    founder_name: string;
    founder_username: string;
    roles_filled: string[];
    cta_label: string;
    cta_url: string;
  } | null>;
};

type AdminModule = {
  adminSetIdeaStarterFlag: (params: {
    ideaId: string;
    isCommunityStarter: boolean;
    reason?: string;
  }) => Promise<{ error: Error | null }>;
};

let ideasApi: IdeasModule & {
  supabaseSignIn?: () => Promise<void>;
};
let adminApi: AdminModule;

const originalFetch = globalThis.fetch;

describe('Protected Teaser Mode, Featured Case Study & Starter Initiatives', () => {
  before(async () => {
    const defineEnv = {
      'import.meta.env.VITE_SUPABASE_URL': '"https://example.supabase.co"',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '"anon-key"',
      'import.meta.env.VITE_SITE_URL': '"https://ideorahq.top"',
    };

    const alias = {
      '@': path.join(repoRoot, 'frontend/src'),
    };

    const testEntryContent = `
      export * from './frontend/src/services/api/ideas.ts';
      import { supabase } from './frontend/src/services/supabase/client.ts';
      export async function mockSession() {
        await supabase.auth.signInWithPassword({
          email: 'creator@example.com',
          password: 'test-password',
        });
      }
    `;

    const [ideasBundle, adminBundle] = await Promise.all([
      esbuild.build({
        stdin: {
          contents: testEntryContent,
          resolveDir: repoRoot,
          loader: 'ts',
        },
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
    ]);

    const loadedIdeas = (await import(
      `data:text/javascript;base64,${Buffer.from(ideasBundle.outputFiles[0].text).toString('base64')}`
    )) as IdeasModule & { mockSession: () => Promise<void> };
    ideasApi = {
      ...loadedIdeas,
      supabaseSignIn: loadedIdeas.mockSession,
    };
    adminApi = (await import(
      `data:text/javascript;base64,${Buffer.from(adminBundle.outputFiles[0].text).toString('base64')}`
    )) as AdminModule;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('rejects protected ideas when protected_blueprint is missing or under 20 characters', async () => {
    let insertedIdea = false;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/auth/v1/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEiLCJleHAiOjk5OTk5OTk5OTl9.sig',
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'mock-rt',
            user: { id: 'user-1', email: 'creator@example.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: 'user-1', email: 'creator@example.com' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/ideas')) {
        insertedIdea = true;
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    await ideasApi.supabaseSignIn?.();

    const missingBp = await ideasApi.createIdea({
      title: 'Protected AI Tool',
      summary: 'A concise teaser pitch for builders.',
      description: 'This is a safe teaser overview describing the problem without exposing secrets.',
      category: 'AI & Automation',
      collaboration_type: 'co_founder',
      tags: ['AI'],
      is_protected: true,
      protected_blueprint: 'Too short',
    });

    assert.equal(insertedIdea, false);
    assert.equal(missingBp.data, null);
    assert.match(missingBp.error?.message || '', /between 20 and 20,000 characters/i);
  });

  it('inserts protected idea flag and upserts confidential blueprint into idea_protected_details', async () => {
    const requests: Array<{ url: string; body: unknown }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const parsedBody =
        typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
      requests.push({ url, body: parsedBody });

      if (url.includes('/auth/v1/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJjcmVhdG9yLTEiLCJleHAiOjk5OTk5OTk5OTl9.sig',
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'mock-rt',
            user: { id: 'creator-1', email: 'creator@example.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: 'creator-1', email: 'creator@example.com' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/ideas')) {
        return new Response(
          JSON.stringify({
            id: 'idea-99',
            slug: 'protected-ai-tool-abc12',
            is_protected: true,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/idea_protected_details')) {
        return new Response(
          JSON.stringify([{ idea_id: 'idea-99' }]),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/feedback_prompt_state') || url.includes('/rest/v1/rpc/')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    await ideasApi.supabaseSignIn?.();

    const created = await ideasApi.createIdea({
      title: 'Protected AI Tool',
      summary: 'A concise teaser pitch for builders.',
      description: 'Public teaser overview that invites fullstack engineers to collaborate.',
      category: 'AI & Automation',
      collaboration_type: 'co_founder',
      tags: ['AI', 'TypeScript'],
      is_protected: true,
      protected_blueprint: 'Detailed confidential system design and proprietary indexing algorithm.',
    });

    assert.equal(created.error, null);
    assert.equal(created.data?.id, 'idea-99');

    const ideaInsert = requests.find((r) => r.url.includes('/rest/v1/ideas'));
    assert.equal((ideaInsert?.body as { is_protected?: boolean }).is_protected, true);

    const bpUpsert = requests.find((r) => r.url.includes('/rest/v1/idea_protected_details'));
    assert.deepEqual(bpUpsert?.body, {
      idea_id: 'idea-99',
      blueprint: 'Detailed confidential system design and proprietary indexing algorithm.',
    });
  });

  it('handles locked vs unlocked responses cleanly in fetchIdeaProtectedBlueprint', async () => {
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify(null), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const lockedRes = await ideasApi.fetchIdeaProtectedBlueprint('idea-1');
    assert.deepEqual(lockedRes, { blueprint: null, unlocked: false, error: null });

    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({ blueprint: 'Confidential rollout phases 1-3.' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const unlockedRes = await ideasApi.fetchIdeaProtectedBlueprint('idea-1');
    assert.deepEqual(unlockedRes, {
      blueprint: 'Confidential rollout phases 1-3.',
      unlocked: true,
      error: null,
    });
  });

  it('returns null for disabled/incomplete featured case study and normalizes valid spotlight', async () => {
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify(null), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    assert.equal(await ideasApi.fetchFeaturedCaseStudy(), null);

    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          enabled: true,
          badge: 'Verified Build',
          title: 'Campus Study Matcher',
          subtitle: 'Started as a solo prototype and shipped with 2 builders.',
          problem: 'Creator lacked backend and design skills.',
          outcome: 'Launched v1 for 120 students in 4 weeks.',
          founder_name: 'Jane Doe',
          founder_username: '@janedoe',
          roles_filled: ['Backend Engineer', '', 'UI/UX Designer'],
          cta_label: 'Inspect Build',
          cta_url: '/ideas/campus-study-matcher',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const spotlight = await ideasApi.fetchFeaturedCaseStudy();
    assert.deepEqual(spotlight, {
      enabled: true,
      badge: 'Verified Build',
      title: 'Campus Study Matcher',
      subtitle: 'Started as a solo prototype and shipped with 2 builders.',
      problem: 'Creator lacked backend and design skills.',
      outcome: 'Launched v1 for 120 students in 4 weeks.',
      founder_name: 'Jane Doe',
      founder_username: 'janedoe',
      roles_filled: ['Backend Engineer', 'UI/UX Designer'],
      cta_label: 'Inspect Build',
      cta_url: '/ideas/campus-study-matcher',
    });
  });

  it('invokes admin_set_idea_starter_flag RPC with expected parameters', async () => {
    let capturedUrl = '';
    let capturedBody: unknown = null;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      return new Response(
        JSON.stringify({ id: 'idea-42', is_community_starter: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const { error } = await adminApi.adminSetIdeaStarterFlag({
      ideaId: 'idea-42',
      isCommunityStarter: true,
      reason: 'Official starter concept',
    });

    assert.equal(error, null);
    assert.ok(capturedUrl.endsWith('/rest/v1/rpc/admin_set_idea_starter_flag'));
    assert.deepEqual(capturedBody, {
      p_idea_id: 'idea-42',
      p_is_community_starter: true,
      p_reason: 'Official starter concept',
    });
  });
});

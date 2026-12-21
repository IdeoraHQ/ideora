import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..');

describe('Two-Stage Idea Access (Stage 1 View Approval vs Stage 2 Collaboration)', () => {
  it('defines require_view_approval default true, idea_view_requests table with RLS, and hardened RPCs', () => {
    const migrationPath = path.join(
      REPO_ROOT,
      'backend',
      'supabase',
      'migrations',
      '20261221000044_two_stage_idea_view_requests.sql'
    );
    assert.equal(fs.existsSync(migrationPath), true, 'Migration file must exist');

    const sql = fs.readFileSync(migrationPath, 'utf8');
    assert.match(sql, /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+require_view_approval\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+true/i);
    assert.match(sql, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.idea_view_requests/i);
    assert.match(sql, /UNIQUE\s*\(\s*idea_id\s*,\s*requester_id\s*\)/i);
    assert.match(sql, /ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    assert.match(sql, /public\.request_idea_view_access/i);
    assert.match(sql, /public\.respond_idea_view_request/i);
    assert.match(sql, /public\.get_idea_full_details/i);
    assert.match(sql, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.get_idea_full_details/i);
    assert.equal(
      /INSERT\s+INTO\s+public\.notifications\s*\(\s*user_id\b/i.test(sql),
      false,
      'notifications table uses recipient_id, not user_id'
    );
    assert.match(sql, /INSERT\s+INTO\s+public\.notifications\s*\(\s*recipient_id\b/i);

    // Ensure respond_idea_view_request NEVER touches collaboration_requests, roles, or projects
    const respondMatch = sql.match(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.respond_idea_view_request[\s\S]*?\$\$;([\s\S]*?)$/i
    );
    assert.ok(respondMatch);
    const respondBody = sql.slice(
      sql.indexOf('FUNCTION public.respond_idea_view_request'),
      sql.indexOf('REVOKE ALL ON FUNCTION public.respond_idea_view_request')
    );
    assert.equal(
      /INSERT\s+INTO\s+public\.collaboration_requests|UPDATE\s+public\.idea_roles_needed|INSERT\s+INTO\s+public\.projects/i.test(
        respondBody
      ),
      false,
      'Approving view access must never create collaboration requests, fill roles, or add to projects'
    );
  });

  it('masks full descriptions in ideas API list and detail fetches and calls get_idea_full_details', () => {
    const ideasApi = fs.readFileSync(
      path.join(FRONTEND_DIR, 'src', 'services', 'api', 'ideas.ts'),
      'utf8'
    );
    const viewApi = fs.readFileSync(
      path.join(FRONTEND_DIR, 'src', 'services', 'api', 'ideaViewRequests.ts'),
      'utf8'
    );

    assert.match(ideasApi, /description:\s*''/, 'ideas.ts must mask descriptions in feed/detail queries');
    assert.match(ideasApi, /require_view_approval/);
    assert.match(viewApi, /get_idea_full_details/);
    assert.match(viewApi, /request_idea_view_access/);
    assert.match(viewApi, /respond_idea_view_request/);
  });

  it('renders separate View Requests panel and Request to View Full Idea flow in IdeaDetailPage', () => {
    const detailSrc = fs.readFileSync(
      path.join(FRONTEND_DIR, 'src', 'pages', 'IdeaDetailPage.tsx'),
      'utf8'
    );
    assert.match(detailSrc, /Request to View Full Idea/);
    assert.match(detailSrc, /View Requests \(Read-Only Access\)/);
    assert.match(detailSrc, /Approve to View/);
    assert.match(detailSrc, /Revoke View Access/);
    assert.match(detailSrc, /fetchIdeaFullDetails/);
  });

  it('wires idea_view_request and idea_view_approved into email_outbox and Resend templates', () => {
    const emailMigPath = path.join(
      REPO_ROOT,
      'backend',
      'supabase',
      'migrations',
      '20261221000047_email_notifications_for_idea_view_requests.sql'
    );
    const templatesPath = path.join(
      REPO_ROOT,
      'backend',
      'supabase',
      'functions',
      'send-transactional-emails',
      'templates.ts'
    );
    const emailSql = fs.readFileSync(emailMigPath, 'utf8');
    const templatesSrc = fs.readFileSync(templatesPath, 'utf8');

    assert.match(emailSql, /'idea_view_request'/);
    assert.match(emailSql, /'idea_view_approved'/);
    assert.match(emailSql, /public\.enqueue_email_outbox/);
    assert.equal(/INSERT\s+INTO\s+public\.notifications\s*\(\s*user_id\b/i.test(emailSql), false);
    assert.match(templatesSrc, /case\s+'idea_view_request':/);
    assert.match(templatesSrc, /case\s+'idea_view_approved':/);
  });
});

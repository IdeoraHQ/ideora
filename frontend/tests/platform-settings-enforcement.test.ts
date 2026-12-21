import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..');

describe('Admin Platform Settings Enforcement', () => {
  it('defines get_public_platform_flags RPC and maintenance_mode write-guard triggers', () => {
    const migrationPath = path.join(
      REPO_ROOT,
      'backend',
      'supabase',
      'migrations',
      '20261221000045_enforce_platform_settings.sql'
    );
    assert.equal(fs.existsSync(migrationPath), true, 'Migration file must exist');

    const sql = fs.readFileSync(migrationPath, 'utf8');
    assert.match(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.get_public_platform_flags/i);
    assert.match(sql, /allow_new_registrations/i);
    assert.match(sql, /feedback_prompt_enabled/i);
    assert.match(sql, /maintenance_mode_enabled/i);
    assert.match(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.enforce_maintenance_mode_writes/i);
    assert.match(sql, /public\.is_admin\(\)/i, 'Admins must remain able to write during maintenance');
    assert.match(sql, /trg_maintenance_guard_ideas/i);
    assert.match(sql, /trg_maintenance_guard_comments/i);
    assert.match(sql, /trg_maintenance_guard_collab_requests/i);
    assert.match(sql, /trg_maintenance_guard_view_requests/i);
  });

  it('wires maintenance_mode banner in App.tsx and instant refresh in AdminSettingsPage.tsx', () => {
    const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src', 'App.tsx'), 'utf8');
    const bannerSrc = fs.readFileSync(
      path.join(FRONTEND_DIR, 'src', 'components', 'common', 'MaintenanceBanner.tsx'),
      'utf8'
    );
    const adminSrc = fs.readFileSync(
      path.join(FRONTEND_DIR, 'src', 'pages', 'admin', 'AdminSettingsPage.tsx'),
      'utf8'
    );

    assert.match(appSrc, /<MaintenanceBanner\s*\/>/);
    assert.match(bannerSrc, /maintenanceModeEnabled/);
    assert.match(bannerSrc, /maintenanceMessage/);
    assert.match(adminSrc, /triggerPlatformFlagsRefresh/);
    assert.match(adminSrc, /Admin accounts automatically bypass pre-moderation/);
  });

  it('enforces allow_new_registrations in AuthPage and feedback_prompt_enabled in ContextualFeedbackPrompt', () => {
    const authSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src', 'pages', 'AuthPage.tsx'), 'utf8');
    const feedbackSrc = fs.readFileSync(
      path.join(FRONTEND_DIR, 'src', 'components', 'feedback', 'ContextualFeedbackPrompt.tsx'),
      'utf8'
    );

    assert.match(authSrc, /allowNewRegistrations/);
    assert.match(authSrc, /Registrations Temporarily Paused/);
    assert.match(feedbackSrc, /feedbackPromptEnabled/);
    assert.match(feedbackSrc, /!promptEnabled/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..');

describe('Safe Public Idea Teasers & Default Protected Teaser Mode', () => {
  it('defines get_public_idea_teasers RPC safely without exposing description or blueprints', () => {
    const migrationPath = path.join(
      REPO_ROOT,
      'backend',
      'supabase',
      'migrations',
      '20261221000043_public_idea_teasers_and_default_protection.sql'
    );
    assert.equal(fs.existsSync(migrationPath), true, 'Migration file must exist');

    const sql = fs.readFileSync(migrationPath, 'utf8');
    assert.match(sql, /ALTER\s+COLUMN\s+is_protected\s+SET\s+DEFAULT\s+true/i);
    assert.match(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.get_public_idea_teasers/i);
    assert.match(sql, /SECURITY\s+DEFINER/i);
    assert.match(sql, /SET\s+search_path\s*=\s*''/i);
    assert.match(sql, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.get_public_idea_teasers/i);
    assert.match(sql, /TO\s+anon,\s*authenticated/i);

    // Ensure SELECT list never exposes full description or protected blueprint table
    const selectMatch = sql.match(/AS\s+\$\$([\s\S]*?)\$\$;/);
    assert.ok(selectMatch, 'Expected RPC body');
    const body = selectMatch[1];
    assert.equal(/\bi\.description\b/i.test(body), false, 'RPC must not expose ideas.description');
    assert.equal(
      /idea_protected_details|protected_blueprint/i.test(body),
      false,
      'RPC must never query idea_protected_details or protected_blueprint'
    );
  });

  it('defaults Protected Teaser Mode ON in CreateIdeaPage and requires warning acknowledgment to disable', () => {
    const createPath = path.join(FRONTEND_DIR, 'src', 'pages', 'CreateIdeaPage.tsx');
    const src = fs.readFileSync(createPath, 'utf8');

    assert.match(src, /useState\(true\)/, 'CreateIdeaPage must default isProtected to true');
    assert.match(src, /acknowledgedPublicRisk/, 'CreateIdeaPage must track public risk acknowledgment');
    assert.match(src, /Warning\s*—\s*Unprotected Idea/, 'CreateIdeaPage must warn founders when turning off teaser mode');
    assert.match(src, /!isProtected\s*&&\s*!acknowledgedPublicRisk/, 'CreateIdeaPage must block publishing without acknowledgment');
  });

  it('warns founders before disabling Protected Teaser Mode in IdeaDetailPage edit modal', () => {
    const detailPath = path.join(FRONTEND_DIR, 'src', 'pages', 'IdeaDetailPage.tsx');
    const src = fs.readFileSync(detailPath, 'utf8');

    assert.match(src, /editAcknowledgedPublicRisk/, 'IdeaDetailPage must track acknowledgment when disabling protection');
    assert.match(src, /\(idea\.is_protected\s*\|\|\s*requireViewApproval\)\s*&&\s*!editIsProtected\s*&&\s*!editAcknowledgedPublicRisk/);
  });

  it('loads safe public teasers on HomePage and ExplorePage for unauthenticated visitors', () => {
    const homeSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src', 'pages', 'HomePage.tsx'), 'utf8');
    const exploreSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src', 'pages', 'ExplorePage.tsx'), 'utf8');
    const ideasApiSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src', 'services', 'api', 'ideas.ts'), 'utf8');

    assert.match(homeSrc, /fetchPublicIdeaTeasers/);
    assert.match(exploreSrc, /fetchPublicIdeaTeasers/);
    assert.match(ideasApiSrc, /get_public_idea_teasers/);
    assert.match(ideasApiSrc, /description:\s*''/, 'mapPublicIdeaTeaserRow must force empty description');
  });
});

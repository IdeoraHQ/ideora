import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..');

type RgbTriplet = [number, number, number];

function parseRgbVar(cssBlock: string, varName: string): RgbTriplet {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cssBlock.match(new RegExp(`${escaped}:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s*;`));
  assert.ok(match, `Expected CSS variable ${varName} to be defined`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance([r8, g8, b8]: RgbTriplet): number {
  const toLinear = (channel: number) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r8) + 0.7152 * toLinear(g8) + 0.0722 * toLinear(b8);
}

function contrastRatio(fg: RgbTriplet, bg: RgbTriplet): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('PageSpeed, Accessibility & Agentic Browsing Readiness', () => {
  it('provides a valid llms.txt at the public root with H1, summary, and Markdown links', () => {
    const llmsPath = path.join(FRONTEND_DIR, 'public', 'llms.txt');
    assert.equal(fs.existsSync(llmsPath), true, 'frontend/public/llms.txt must exist');

    const content = fs.readFileSync(llmsPath, 'utf8');
    assert.ok(content.trim().length > 50, 'llms.txt must contain meaningful content (> 50 chars)');

    const lines = content.split(/\r?\n/);
    const firstNonEmpty = lines.find((line) => line.trim().length > 0) ?? '';
    assert.match(firstNonEmpty, /^#\s+\S+/, 'llms.txt must start with a single Markdown H1 heading');

    const h1Headings = lines.filter((line) => /^#\s+/.test(line));
    assert.equal(h1Headings.length, 1, 'llms.txt should have exactly one H1 heading');

    const hasBlockquote = lines.some((line) => /^>\s+\S+/.test(line));
    assert.equal(hasBlockquote, true, 'llms.txt must include a blockquote summary');

    const markdownLinks = content.match(/\[[^\]]+\]\(https:\/\/ideorahq\.top\/[^)]*\)/g) ?? [];
    assert.ok(markdownLinks.length >= 5, 'llms.txt must include valid Markdown links to public pages');
  });

  it('configures vercel.json headers and excludes llms.txt and .well-known/ from SPA rewrites', () => {
    const vercelPath = path.join(REPO_ROOT, 'vercel.json');
    const raw = fs.readFileSync(vercelPath, 'utf8');
    const config = JSON.parse(raw) as {
      headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
      rewrites?: Array<{ source: string; destination: string }>;
    };

    const llmsHeaderRule = config.headers?.find((rule) => rule.source === '/llms.txt');
    assert.ok(llmsHeaderRule, 'vercel.json must define headers for /llms.txt');
    const llmsContentType = llmsHeaderRule.headers.find(
      (header) => header.key.toLowerCase() === 'content-type'
    );
    assert.equal(llmsContentType?.value, 'text/markdown; charset=utf-8');

    const spaRewrite = config.rewrites?.find((rule) => rule.destination === '/index.html');
    assert.ok(spaRewrite, 'vercel.json must define the SPA catch-all rewrite to /index.html');

    const rewriteRegex = new RegExp(`^${spaRewrite.source}$`);
    assert.equal(rewriteRegex.test('/llms.txt'), false, 'SPA rewrite must not intercept /llms.txt');
    assert.equal(rewriteRegex.test('/llms-full.txt'), false, 'SPA rewrite must not intercept /llms-full.txt');
    assert.equal(
      rewriteRegex.test('/.well-known/ard.json'),
      false,
      'SPA rewrite must not intercept /.well-known/ard.json'
    );
    assert.equal(
      rewriteRegex.test('/.well-known/ai-catalog.json'),
      false,
      'SPA rewrite must not intercept /.well-known/ai-catalog.json'
    );

    assert.equal(rewriteRegex.test('/explore'), true, 'SPA rewrite must still handle /explore');
    assert.equal(rewriteRegex.test('/match'), true, 'SPA rewrite must still handle /match');
    assert.equal(rewriteRegex.test('/dashboard'), true, 'SPA rewrite must still handle /dashboard');
    assert.equal(
      rewriteRegex.test('/ideas/sample-slug'),
      true,
      'SPA rewrite must still handle /ideas/sample-slug'
    );
  });

  it('preloads self-hosted Outfit font in index.html without render-blocking Google Fonts CSS', () => {
    const htmlPath = path.join(FRONTEND_DIR, 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    assert.match(
      html,
      /<link[^>]+rel=["']preload["'][^>]+href=["']\/fonts\/outfit-latin\.woff2["']/i,
      'index.html must preload the self-hosted /fonts/outfit-latin.woff2 font'
    );
    assert.equal(
      html.includes('fonts.googleapis.com'),
      false,
      'index.html must not include render-blocking fonts.googleapis.com links'
    );
    assert.equal(
      html.includes('fonts.gstatic.com'),
      false,
      'index.html must not include redundant fonts.gstatic.com preconnects'
    );
  });

  it('meets WCAG 2.1 AA (>= 4.5:1) contrast for light and dark typography tokens', () => {
    const cssPath = path.join(FRONTEND_DIR, 'src', 'index.css');
    const css = fs.readFileSync(cssPath, 'utf8');

    const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
    const darkMatch = css.match(/\.dark\s*\{([\s\S]*?)\}/);
    assert.ok(rootMatch, 'Expected :root CSS block in index.css');
    assert.ok(darkMatch, 'Expected .dark CSS block in index.css');

    const rootBlock = rootMatch[1];
    const lightWhite = parseRgbVar(rootBlock, '--color-surface-white');
    const lightSoft = parseRgbVar(rootBlock, '--color-surface-soft');
    const lightSlate = parseRgbVar(rootBlock, '--color-typography-slate');
    const lightMuted = parseRgbVar(rootBlock, '--color-typography-muted');
    const lightSuccess = parseRgbVar(rootBlock, '--color-functional-success');

    for (const [label, fg] of [
      ['light --color-typography-slate', lightSlate],
      ['light --color-typography-muted', lightMuted],
      ['light --color-functional-success', lightSuccess],
    ] as const) {
      const vsWhite = contrastRatio(fg, lightWhite);
      const vsSoft = contrastRatio(fg, lightSoft);
      assert.ok(
        vsWhite >= 4.5,
        `${label} contrast vs surface-white must be >= 4.5 (got ${vsWhite.toFixed(2)})`
      );
      assert.ok(
        vsSoft >= 4.5,
        `${label} contrast vs surface-soft must be >= 4.5 (got ${vsSoft.toFixed(2)})`
      );
    }

    const darkBlock = darkMatch[1];
    const darkWhite = parseRgbVar(darkBlock, '--color-surface-white');
    const darkLight = parseRgbVar(darkBlock, '--color-surface-light');
    const darkSlate = parseRgbVar(darkBlock, '--color-typography-slate');
    const darkMuted = parseRgbVar(darkBlock, '--color-typography-muted');

    for (const [label, fg] of [
      ['dark --color-typography-slate', darkSlate],
      ['dark --color-typography-muted', darkMuted],
    ] as const) {
      const vsWhite = contrastRatio(fg, darkWhite);
      const vsLight = contrastRatio(fg, darkLight);
      assert.ok(
        vsWhite >= 4.5,
        `${label} contrast vs dark surface-white must be >= 4.5 (got ${vsWhite.toFixed(2)})`
      );
      assert.ok(
        vsLight >= 4.5,
        `${label} contrast vs dark surface-light must be >= 4.5 (got ${vsLight.toFixed(2)})`
      );
    }
  });
});

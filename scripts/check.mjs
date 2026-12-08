#!/usr/bin/env node
// The one check command: `npm run check` (or `node scripts/check.mjs`).
// CI runs the same command. Prints one line per step; shows output only on failure.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { delimiter, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['.git', 'node_modules', 'images']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(relative(ROOT, p).split(sep).join('/'));
  }
  return out;
}

let failed = 0;
function step(name, fn) {
  const t = Date.now();
  let problems;
  try { problems = fn(); } catch (e) { problems = [String(e?.stack || e)]; }
  const ms = Date.now() - t;
  if (problems?.length) {
    failed++;
    console.log(`FAIL  ${name} (${ms} ms)`);
    for (const p of problems) console.log(`      ${p}`);
  } else {
    console.log(`ok    ${name} (${ms} ms)`);
  }
}

const files = walk(ROOT);

// 1. Every JS file parses.
step('syntax', () => files
  .filter(f => /\.(m?js)$/.test(f))
  .flatMap(f => {
    const r = spawnSync(process.execPath, ['--check', join(ROOT, f)], { encoding: 'utf8' });
    return r.status === 0 ? [] : [`${f}: ${r.stderr.trim().split('\n').slice(0, 4).join(' | ')}`];
  }));

// 2. Every JSON file parses.
step('json', () => files
  .filter(f => f.endsWith('.json'))
  .flatMap(f => {
    try { JSON.parse(readFileSync(join(ROOT, f), 'utf8')); return []; }
    catch (e) { return [`${f}: ${e.message}`]; }
  }));

// 3. Docs lint: byte caps, no em-dashes in agent docs, paths named in CLAUDE.md exist.
const CAPS = {
  'CLAUDE.md': 6000,
  'docs/templates/COORDINATOR.md': 6000,
  'docs/templates/THREAD_BRIEF.md': 3000,
  'docs/templates/REVIEW.md': 4000,
};
function lintDoc(path, text) {
  const problems = [];
  const cap = CAPS[path];
  if (cap && Buffer.byteLength(text) > cap) problems.push(`${path}: ${Buffer.byteLength(text)} bytes, cap ${cap}`);
  text.split('\n').forEach((line, i) => {
    if (line.includes('—')) problems.push(`${path}:${i + 1}: em-dash; use a comma, colon or new sentence`);
  });
  if (path === 'CLAUDE.md') {
    for (const m of text.matchAll(/`([\w./-]+\.(?:md|mjs|js|json|yml))`/g)) {
      if (!existsSync(join(ROOT, m[1]))) problems.push(`CLAUDE.md names \`${m[1]}\`, which does not exist`);
    }
  }
  return problems;
}
step('docs lint', () => {
  // Self-test: the lint must catch a planted em-dash, or it is broken.
  if (lintDoc('docs/x.md', 'a — b').length === 0) return ['docs lint self-test did not catch a planted em-dash'];
  return files
    .filter(f => f === 'CLAUDE.md' || (f.startsWith('docs/') && f.endsWith('.md')))
    .flatMap(f => lintDoc(f, readFileSync(join(ROOT, f), 'utf8')));
});

// 4. Tests.
step('tests', () => {
  const tests = files.filter(f => /^tests\/.*\.test\.mjs$/.test(f)).map(f => join(ROOT, f));
  const r = spawnSync(process.execPath, ['--test', ...tests], { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 0) return [];
  const out = (r.stdout + r.stderr).split('\n');
  const lines = out.filter(l => /^not ok|error:|expected|actual|# (pass|fail)/.test(l.trim())).slice(0, 40);
  return [`test run exited with ${r.status ?? r.error ?? r.signal}`, ...lines];
});

// 5. The page in a real browser. Playwright is the repo's one development
// dependency (`npm ci`, then `npx playwright install chromium`); it is also
// looked for on NODE_PATH and beside Node. Without Playwright or its
// Chromium the step is skipped, except in CI, where that is a failure.
const nodePath = [process.env.NODE_PATH, join(dirname(process.execPath), '..', 'lib', 'node_modules')]
  .filter(Boolean).join(delimiter);
const browserEnv = { ...process.env, NODE_PATH: nodePath };
const probe = spawnSync(process.execPath, ['-e', `
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { console.log('Playwright is not installed: npm ci'); process.exit(3); }
  if (!require('fs').existsSync(chromium.executablePath())) { console.log('Chromium for Playwright is not installed: npx playwright install chromium'); process.exit(3); }
`], { encoding: 'utf8', cwd: ROOT, env: browserEnv });
const missing = probe.status === 0 ? null : (probe.stdout.trim() || probe.stderr.trim().split('\n')[0] || 'Playwright could not be loaded');

if (missing && !process.env.CI) {
  console.log(`skip  page in a browser (${missing})`);
} else {
  step('page in a browser', () => {
    if (missing) return [missing];
    const r = spawnSync(process.execPath, ['--test', join(ROOT, 'tests/browser/page.browser.mjs')], {
      encoding: 'utf8', cwd: ROOT, env: browserEnv, maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status === 0) return [];
    // Each failed test with the lines under it: the error text is on them
    const out = (r.stdout + r.stderr).split('\n');
    const lines = [];
    out.forEach((line, i) => {
      if (/^\s*not ok/.test(line) && lines.length < 60) {
        lines.push(...out.slice(i, i + 15).filter(l => l.trim() && !/^\s*(---|\.\.\.|duration_ms|type:|location:|code:|stack:)/.test(l)));
      }
    });
    return [`browser test run exited with ${r.status ?? r.error ?? r.signal}`, ...lines.slice(0, 60)];
  });
}

console.log(failed ? `\n${failed} step(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);

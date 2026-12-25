#!/usr/bin/env node
/**
 * CI guard for Requirement 1.3: no non-v1 Platform API string may remain under
 * `src/` outside the documented simulator-scoped exceptions.
 *
 * Rules:
 *   1. Every API path literal under `src/` must start with `/api/v1`.
 *   2. Exceptions: the Simulator-Worker-owned file routes (`/api/gtfs/*` and
 *      `/api/sumo/export`) that the design deliberately leaves simulator-scoped.
 *      The exception list and the non-canonical v1 denylist are mirrored from
 *      `src/shared/apiContract.ts` (the task 1.1 fixture) by parsing its
 *      `ABSENT_LEGACY_ALIASES` entries, so the guard fails loudly (exit code 2)
 *      if that fixture stops carrying them.
 *   3. A v1 literal matching a fixture `NON_CANONICAL_V1_PATH` entry is also a
 *      violation (versioned but absent from the canonical contract).
 *
 * Scope notes:
 *   - Comments are stripped before scanning, so documentation examples never
 *     trip the guard.
 *   - `src/shared/apiContract.ts` and `src/shared/apiContract.test.ts` are
 *     excluded: they ARE the negative fixtures (legacy alias paths) the guard
 *     mirrors, asserted as such by the shared test suite.
 *   - The Preview Runtime (`server.ts`) and other backend sources live outside
 *     `src/` and are governed by task 1.2's backend alias removal.
 *
 * Dependency-free: runs with plain `node scripts/check-api-paths.mjs`
 * (npm run check:api).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(REPO_ROOT, 'src');
const CONTRACT_FILE = join(REPO_ROOT, 'src/shared/apiContract.ts');
const SCANNED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts']);
const EXCLUDED_FILES = new Set([
  join(REPO_ROOT, 'src/shared/apiContract.ts'),
  join(REPO_ROOT, 'src/shared/apiContract.test.ts'),
]);

/* -------------------------------------------------------------------------
 * Fixture mirroring helpers (exported for the unit test).
 * ---------------------------------------------------------------------- */

/**
 * Parse every alias entry of `ABSENT_LEGACY_ALIASES` from the shared contract
 * fixture text. Each occurrence of `kind: '<KIND>'` is paired with the nearest
 * preceding `path: '<path>'` literal (fixture entries are written that way).
 */
export function parseAliasEntries(contractText) {
  const entries = [];
  const kindRe = /kind:\s*'(UNVERSIONED_ALIAS|NON_CANONICAL_V1_PATH)'/g;
  let match;
  while ((match = kindRe.exec(contractText)) !== null) {
    const before = contractText.slice(Math.max(0, match.index - 400), match.index);
    const pathMatch = /path:\s*'([^']+)'/g;
    let lastPath = null;
    let pm;
    while ((pm = pathMatch.exec(before)) !== null) lastPath = pm[1];
    if (lastPath) entries.push({ path: lastPath, kind: match[1] });
  }
  return entries;
}

/** Simulator-scoped prefixes/endings derived from the fixture alias entries. */
export function deriveSimulatorScopedExceptions(entries) {
  const prefixes = new Set(['/api/gtfs/']);
  const exact = new Set(['/api/sumo/export']);
  const anchored = entries.filter(
    (e) =>
      e.path.startsWith('/api/gtfs/') ||
      e.path === '/api/sumo/export' ||
      (e.canonicalPath ?? '').startsWith('/api/v1/gtfs') ||
      e.canonicalPath === '/api/v1/sumo/export'
  );
  for (const e of anchored) {
    if (e.path.startsWith('/api/gtfs/')) prefixes.add('/api/gtfs/');
    if (e.path === '/api/sumo/export') exact.add('/api/sumo/export');
  }
  return { prefixes: [...prefixes].sort(), exact: [...exact].sort() };
}

/** v1 paths that are versioned but absent from the canonical contract. */
export function deriveNonCanonicalV1Denylist(entries) {
  return entries.filter((e) => e.kind === 'NON_CANONICAL_V1_PATH').map((e) => e.path);
}

/** Segment-wise template match; `{param}` segments are wildcards. */
export function matchesTemplate(candidate, template) {
  const cand = candidate.split('?')[0];
  const a = cand.split('/').filter(Boolean);
  const b = template.split('/').filter(Boolean);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const t = b[i];
    if (/^\{.*\}$/.test(t)) continue;
    if (t !== a[i]) return false;
  }
  return true;
}

/** True when the path literal is allowed (canonical v1 or simulator-scoped). */
export function isAllowedPath(candidate, simulatorExceptions, denylist) {
  const path = candidate.split('?')[0];
  if (path === '/api/v1' || path.startsWith('/api/v1/') || path.startsWith('/api/v1?')) {
    return !denylist.some((tpl) => matchesTemplate(path, tpl));
  }
  if (simulatorExceptions.exact.includes(path)) return true;
  return simulatorExceptions.prefixes.some((p) => path.startsWith(p));
}

/** Strip comments (line + block) while preserving string/template contents. */
export function stripComments(source) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && quote !== '`') {
        if (next !== undefined) out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Replace `${expr}` interpolations with a `{p}` wildcard segment. */
export function normalizeTemplateLiterals(code) {
  return code.replace(/\$\{[^}]*\}/g, '{p}');
}

const PATH_TOKEN_RE = /\/api\/[A-Za-z0-9\-_.{}:/]+/g;

/** Extract offending path literals with line numbers from scanned code. */
export function findViolations(code, simulatorExceptions, denylist) {
  const violations = [];
  const lines = normalizeTemplateLiterals(code).split('\n');
  lines.forEach((line, idx) => {
    let m;
    PATH_TOKEN_RE.lastIndex = 0;
    while ((m = PATH_TOKEN_RE.exec(line)) !== null) {
      const candidate = m[0];
      if (!isAllowedPath(candidate, simulatorExceptions, denylist)) {
        violations.push({ line: idx + 1, path: candidate });
      }
    }
  });
  return violations;
}

/* -------------------------------------------------------------------------
 * Script entry point
 * ---------------------------------------------------------------------- */

function collectSourceFiles(dir, acc) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (entry === 'node_modules' || entry === '.git') continue;
    const st = statSync(full);
    if (st.isDirectory()) collectSourceFiles(full, acc);
    else if (SCANNED_EXTENSIONS.has(full.slice(full.lastIndexOf('.')))) acc.push(full);
  }
  return acc;
}

function fail(message) {
  console.error(`[check-api-paths] FAIL: ${message}`);
  process.exit(1);
}

function main() {
  const contractText = readFileSync(CONTRACT_FILE, 'utf8');
  const aliasEntries = parseAliasEntries(contractText);
  if (aliasEntries.length < 10) {
    console.error(
      `[check-api-paths] fixture mirror drift: only ${aliasEntries.length} alias entries parsed from src/shared/apiContract.ts`
    );
    process.exit(2);
  }
  const simulatorExceptions = deriveSimulatorScopedExceptions(aliasEntries);
  const denylist = deriveNonCanonicalV1Denylist(aliasEntries);
  if (!simulatorExceptions.prefixes.includes('/api/gtfs/') || !simulatorExceptions.exact.includes('/api/sumo/export')) {
    console.error(
      '[check-api-paths] fixture mirror drift: simulator-scoped exceptions (/api/gtfs/*, /api/sumo/export) missing from src/shared/apiContract.ts'
    );
    process.exit(2);
  }

  const files = collectSourceFiles(SRC_DIR, []).filter((f) => !EXCLUDED_FILES.has(f));
  const offenders = [];
  for (const file of files) {
    const code = normalizeTemplateLiterals(stripComments(readFileSync(file, 'utf8')));
    for (const v of findViolations(code, simulatorExceptions, denylist)) {
      offenders.push(`${relative(REPO_ROOT, file)}:${v.line}: non-canonical API path "${v.path}"`);
    }
  }

  if (offenders.length > 0) {
    console.error('[check-api-paths] non-v1 or non-canonical API path literals found under src/:');
    for (const o of offenders) console.error(`  ${o}`);
    console.error(
      'All Platform API requests must use canonical /api/v1 paths (Requirement 1.3); only simulator-scoped /api/gtfs/* and /api/sumo/export are exempt.'
    );
    process.exit(1);
  }

  console.log(
    `[check-api-paths] OK: ${files.length} scanned files use canonical /api/v1 paths (exceptions: ${simulatorExceptions.prefixes
      .map((p) => `${p}*`)
      .concat(simulatorExceptions.exact)
      .join(', ')}).`
  );
}

if (process.argv[1] && process.argv[1].endsWith('check-api-paths.mjs')) {
  main();
}

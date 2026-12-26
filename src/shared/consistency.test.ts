/**
 * Consistency smoke tests (task 11.3)
 * Requirements: 9.1, 9.7, 11.1, 11.4
 *
 * These tests read source files as strings and assert structural invariants
 * without requiring a full DOM render environment.
 */

import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

function readSrc(...parts: string[]): string {
  return readFileSync(path.resolve(root, 'src', ...parts), 'utf-8');
}

// ---------------------------------------------------------------------------
// 1. Dashboard route exists in App.tsx
// ---------------------------------------------------------------------------
describe('App.tsx route registration', () => {
  const appSrc = readSrc('App.tsx');

  it('registers the /dashboard path', () => {
    expect(appSrc).toContain('path="/dashboard"');
  });

  it('imports NetworkHealthDashboardPage', () => {
    expect(appSrc).toContain('NetworkHealthDashboardPage');
  });
});

// ---------------------------------------------------------------------------
// 2. Navigation lists include Dashboard
// ---------------------------------------------------------------------------
describe('AppShell navigation constants', () => {
  const shellSrc = readSrc('components', 'layout', 'AppShell.tsx');

  it("includes to: '/dashboard' in navigation", () => {
    expect(shellSrc).toContain("to: '/dashboard'");
  });

  it("includes label: 'Dashboard' in navigation", () => {
    expect(shellSrc).toContain("label: 'Dashboard'");
  });
});

// ---------------------------------------------------------------------------
// 3. LoginPage uses slate-50 tokens and has no gradient class
// ---------------------------------------------------------------------------
describe('LoginPage design tokens', () => {
  const loginSrc = readSrc('pages', 'LoginPage.tsx');

  it('uses bg-slate-50 as the root background', () => {
    expect(loginSrc).toContain('bg-slate-50');
  });

  it('does not contain a from-slate-900 gradient class', () => {
    expect(loginSrc).not.toContain('from-slate-900');
  });
});

// ---------------------------------------------------------------------------
// 4. RegisterPage uses slate-50 tokens and has no gradient class
// ---------------------------------------------------------------------------
describe('RegisterPage design tokens', () => {
  const registerSrc = readSrc('pages', 'RegisterPage.tsx');

  it('uses bg-slate-50 as the root background', () => {
    expect(registerSrc).toContain('bg-slate-50');
  });

  it('does not contain a from-slate-900 gradient class', () => {
    expect(registerSrc).not.toContain('from-slate-900');
  });
});

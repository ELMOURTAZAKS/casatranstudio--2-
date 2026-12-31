# Implementation Plan

## Overview

Replace Firebase authentication with Keycloak OIDC across the React frontend. 8 tasks, executed in dependency order. The backend already supports Keycloak (KC-01 through KC-03 complete). No backend changes in this spec.

**Files changed:** `src/lib/keycloak.ts` (new), `src/lib/firebase.ts`, `src/context/AuthContext.tsx`, `src/pages/LoginPage.tsx`, `src/pages/RegisterPage.tsx`, `src/components/RequireAuth.tsx`, `src/hooks/useTransitStream.ts`, `package.json`, `.env.example`

## Tasks

- [ ] 1. Create `src/lib/keycloak.ts` — Keycloak singleton
  - 1.1 Create the file at `src/lib/keycloak.ts`
  - 1.2 Import `Keycloak` from `'keycloak-js'`
  - 1.3 Create and export a default Keycloak instance reading `VITE_KEYCLOAK_URL`, `VITE_KEYCLOAK_REALM`, `VITE_KEYCLOAK_CLIENT_ID` from `import.meta.env` with fallbacks to `http://localhost:8180`, `casabus`, `casabus-web`
  - 1.4 Add TypeScript check: `npx tsc --noEmit 2>&1 | grep keycloak`
  - _Requirements: 1.1, 3.1_

- [ ] 2. Replace `authFetch` in `src/lib/firebase.ts` with Keycloak token
  - 2.1 Import `keycloak` from `'./keycloak'`
  - 2.2 Rewrite `authFetch` to: call `keycloak.updateToken(60)` when authenticated, attach `Authorization: Bearer <keycloak.token>`, preserve the existing Content-Type logic and `apiUrl()` call
  - 2.3 Keep all other Firebase exports intact (they will be removed in Task 8)
  - 2.4 Verify TypeScript passes
  - _Requirements: 4.1, 4.2, 4.3_

- [ ] 3. Rewrite `src/context/AuthContext.tsx` using Keycloak SDK
  - 3.1 Remove Firebase `onAuthStateChanged` subscription
  - 3.2 Add Keycloak init logic using `check-sso` mode
  - 3.3 Set `loading = false` after init regardless of outcome (keep 6s fallback timer from current code)
  - 3.4 On authenticated: call `loadProfile()` → `authFetch('/api/v1/auth/me')` with 5s AbortSignal timeout
  - 3.5 Register `keycloak.onTokenExpired` to call `updateToken(60)` → on failure call `keycloak.logout()`
  - 3.6 `signIn()` calls `keycloak.login()`. `signOut()` calls `keycloak.logout()`
  - 3.7 Remove `signInEmail` and `registerWithEmail` from the context value and interface
  - 3.8 Keep `firebaseUser` field as `null` for interface compatibility (remove in Task 8)
  - 3.9 TypeScript check: `npx tsc --noEmit 2>&1 | grep AuthContext`
  - _Requirements: 1.4, 2.1–2.5, 3.2, 3.4, 6.1_

- [ ] 4. Rewrite `src/pages/LoginPage.tsx` as OIDC redirect page
  - 4.1 Remove all Firebase imports and form state
  - 4.2 Show a "Sign in" button that calls `keycloak.login()`
  - 4.3 Show a "Create account" link that calls `keycloak.register()`
  - 4.4 Keep the existing left decorative panel (brand stats cards)
  - 4.5 Show a spinner while `keycloak.authenticated` is being determined
  - 4.6 If already authenticated, redirect to `/live` using `<Navigate>`
  - 4.7 TypeScript check
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

- [ ] 5. Rewrite `src/pages/RegisterPage.tsx` as Keycloak registration redirect
  - 5.1 Remove all Firebase imports and form state
  - 5.2 On mount, call `keycloak.register()` to redirect to Keycloak registration
  - 5.3 Show a brief loading state while redirecting
  - 5.4 TypeScript check
  - _Requirements: 8.4_

- [ ] 6. Update `src/components/RequireAuth.tsx` for Keycloak + account status gate
  - 6.1 Replace Firebase `loading` check with Keycloak `authenticated` + profile loaded
  - 6.2 When profile is loaded and status is PENDING: render `<PendingApprovalScreen />` (inline component, not a new file) with logout button
  - 6.3 When status is REJECTED: render `<RejectedScreen />` with logout button
  - 6.4 When status is SUSPENDED: render `<SuspendedScreen />` with logout button
  - 6.5 Keep the 4-second hard-redirect to `/login` for unresolved auth state
  - 6.6 All three screens must be clearly branded with the app name, appropriate message, and a styled "Sign out" button that calls `keycloak.logout()`
  - 6.7 TypeScript check
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5_

- [ ] 7. Update `src/hooks/useTransitStream.ts` for WS ticket authentication
  - 7.1 Before calling `new WebSocket(url)`, call `authFetch('/api/v1/auth/ws-ticket', { method: 'POST' })` if `keycloak.authenticated`
  - 7.2 On success, extract `ticket` from the response JSON
  - 7.3 Pass the ticket as a sub-protocol: `new WebSocket(url, ['casabus-ws-ticket', ticket])`
  - 7.4 On ticket failure (not authenticated, 401, 503): fall back to plain WebSocket connection (maintains backward compat while backend WS auth is being hardened in KC-04)
  - 7.5 TypeScript check
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [ ] 8. Remove Firebase, add Keycloak env vars to `.env.example`
  - 8.1 Add to `.env.example`: `VITE_KEYCLOAK_URL=http://localhost:8180`, `VITE_KEYCLOAK_REALM=casabus`, `VITE_KEYCLOAK_CLIENT_ID=casabus-web`
  - 8.2 Remove Firebase-specific variables from `.env.example` (keep `VITE_GOOGLE_MAPS_API_KEY`)
  - 8.3 Remove remaining Firebase-only exports from `src/lib/firebase.ts` (`auth`, `googleAuthProvider`, `signInWithGoogle`, `logOut`, `signInWithEmail`, `registerWithEmail`) — keep only `authFetch` and `apiUrl` re-export
  - 8.4 Remove `firebaseUser` from `AuthContext` interface and value (replace with `keycloakAuthenticated: boolean`)
  - 8.5 Run `npm run build 2>&1 | tail -5` and report result
  - 8.6 Run `npx tsc --noEmit 2>&1 | grep -v "apiContract.test.ts" | head -20` and fix any errors
  - _Requirements: 7.1, 7.2, 7.3, 7.4_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2", "4", "5"] },
    { "id": 2, "tasks": ["3"] },
    { "id": 3, "tasks": ["6", "7"] },
    { "id": 4, "tasks": ["8"] }
  ]
}
```

## Notes

- Task 7 (WS ticket) uses a soft fallback — the WebSocket still connects without a ticket if the ticket endpoint fails. This preserves functionality while KC-04 (backend WS hardening) is not yet complete.
- Task 8 (Firebase removal) must only run after Tasks 1–7 are verified in the browser. Do not remove Firebase imports until all callers work with Keycloak.
- The `keycloak-js` package is already in `package.json` — no `npm install` needed.
- `silent-check-sso.html` needs to be added to the `public/` directory for silent SSO renewal to work.
- After Task 3, run `npm run build` to catch any broken Firebase references.
- The `AuthContext` `firebaseUser` field is kept as `null` through Task 7 to avoid breaking `RequireAuth` and `AppShell` before they are updated. Task 8 removes it cleanly.

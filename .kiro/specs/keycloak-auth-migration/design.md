# Design Document

## Overview

Replace Firebase authentication with Keycloak OIDC using the `keycloak-js` SDK. The backend Keycloak infrastructure (KC-01 through KC-03) is already complete. This design covers only the React frontend layer. All changes are within `src/` — no backend changes required.

The existing `authFetch` function name is preserved so the 50+ call sites across the codebase need no changes. Only the implementation switches from Firebase ID tokens to Keycloak access tokens.

## Architecture

```
Browser
  │
  ├── keycloak-js SDK (in memory)
  │     ├── manages token lifecycle
  │     ├── handles PKCE redirect flow
  │     └── silent SSO refresh
  │
  ├── src/lib/keycloak.ts         ← new: single Keycloak instance
  ├── src/lib/firebase.ts         ← modified: authFetch uses keycloak.token
  ├── src/context/AuthContext.tsx ← modified: Keycloak instead of Firebase SDK
  ├── src/components/RequireAuth  ← modified: status gate + Keycloak auth check
  ├── src/pages/LoginPage.tsx     ← modified: redirect-to-Keycloak page
  ├── src/pages/RegisterPage.tsx  ← modified: redirect to KC registration URL
  └── src/hooks/useTransitStream  ← modified: WS ticket before connecting
```

## Components and Interfaces

### 1. `src/lib/keycloak.ts` (new)

```typescript
import Keycloak from 'keycloak-js';

const keycloak = new Keycloak({
  url: import.meta.env.VITE_KEYCLOAK_URL ?? 'http://localhost:8180',
  realm: import.meta.env.VITE_KEYCLOAK_REALM ?? 'casabus',
  clientId: import.meta.env.VITE_KEYCLOAK_CLIENT_ID ?? 'casabus-web',
});

export default keycloak;
```

One singleton instance. `initKeycloak()` is called once at app startup in `main.tsx`.

### 2. Modified `src/lib/firebase.ts` — `authFetch`

The existing `authFetch` function signature stays identical. The implementation changes:

```typescript
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  // Ensure a fresh token (refresh if within 60s of expiry)
  if (keycloak.authenticated) {
    await keycloak.updateToken(60).catch(() => {
      keycloak.logout();
      throw new Error('Session expired');
    });
  }
  const headers = new Headers(init.headers);
  if (keycloak.token) {
    headers.set('Authorization', `Bearer ${keycloak.token}`);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(apiUrl(input), { ...init, headers });
}
```

Firebase-specific exports (`auth`, `googleAuthProvider`, `signInWithGoogle`, `logOut`, `signInWithEmail`, `registerWithEmail`) are removed when Firebase is fully removed in the final task.

### 3. Modified `src/context/AuthContext.tsx`

Replace Firebase `onAuthStateChanged` with Keycloak SDK event handlers. The exported `useAuth()` hook interface is preserved — no consumer changes required.

Key state: `keycloakReady: boolean`, `profile: AuthUserProfile | null`, `permissions: RolePermissions`, `sessionState: SessionState`, `loading: boolean`.

Init sequence:
1. `keycloak.init({ onLoad: 'check-sso', silentCheckSsoRedirectUri: window.location.origin + '/silent-check-sso.html' })`
2. If authenticated → call `loadProfile()` → `GET /api/v1/auth/me`
3. Set `loading = false` regardless of outcome (5s timeout)
4. `keycloak.onTokenExpired` → call `keycloak.updateToken(60)` → on failure `keycloak.logout()`

Exposed API (same as current):
```typescript
{
  firebaseUser: null,     // always null — kept for interface compat during transition
  profile: AuthUserProfile | null,
  permissions: RolePermissions,
  sessionState: SessionState,
  loading: boolean,
  signingIn: boolean,
  authError: string | null,
  signIn: () => void,         // calls keycloak.login()
  signOut: () => Promise<void>, // calls keycloak.logout()
  refreshProfile: () => Promise<void>,
}
```

`signInEmail` and `registerWithEmail` are removed (Keycloak handles that).

### 4. Modified `src/pages/LoginPage.tsx`

Simplified to a single redirect page:
- Casabus branding (existing left panel kept)
- One "Sign in" button that calls `keycloak.login()`
- One "Create account" link that calls `keycloak.register()`
- Loading spinner while Keycloak SDK initializes
- No email/password form

### 5. Modified `src/pages/RegisterPage.tsx`

Redirect to Keycloak registration URL immediately on mount. No form.

### 6. Modified `src/components/RequireAuth.tsx`

```
keycloak.authenticated?
  No → redirect to /login
  Yes → loadProfile done?
    No → loading spinner (max 4s hard timeout → redirect /login)
    Yes → profile.status?
      PENDING  → PendingApprovalScreen (logout button)
      REJECTED → RejectedScreen (logout button)
      SUSPENDED → SuspendedScreen (logout button)
      ACTIVE   → render children
      error    → ErrorScreen (retry button)
```

### 7. Modified `src/hooks/useTransitStream.ts`

Before establishing the WebSocket connection:
1. Call `POST /api/v1/auth/ws-ticket` via `authFetch`
2. If successful, include the ticket in the WebSocket connection
3. If the ticket request fails, set `wsConnected = false` and surface the error

The ticket is passed as `protocols` parameter: `new WebSocket(url, ['casabus-ws-ticket', ticket])`. The server validates the ticket on handshake.

If the user is not authenticated (`keycloak.authenticated === false`), skip the WebSocket connection entirely.

## Data Models

No new data models. The `AuthUserProfile`, `RolePermissions`, `SessionState` types from `src/shared/rbacPolicy.ts` are reused unchanged.

New environment variables:
```env
VITE_KEYCLOAK_URL=http://localhost:8180
VITE_KEYCLOAK_REALM=casabus
VITE_KEYCLOAK_CLIENT_ID=casabus-web
```

Removed environment variables (after Firebase removal):
```
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_APP_ID
```

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Keycloak unreachable at init | Show error screen, offer retry |
| Token refresh fails | Logout + redirect to login |
| `/auth/me` returns 503 | Degraded state (no access, retry button) |
| Account status PENDING | Waiting screen, not an error |
| Account status REJECTED/SUSPENDED | Clear message, logout button |
| WS ticket request fails | Surface error, polling fallback |

## Testing Strategy

After each task, verify in the browser:
- Login redirect works → returns to app → `/auth/me` called
- PENDING state shows waiting screen
- ACTIVE state shows Live Network map
- Logout clears session → redirects to Keycloak logout

TypeScript: `npx tsc --noEmit` after each file change.

## Correctness Properties

### Property 1: Token never persists to storage

The access token and refresh token are managed entirely by `keycloak-js` in memory. After this implementation, no auth token appears in `localStorage`, `sessionStorage`, or `document.cookie` from application code.

**Validates: Requirements 3.2, 3.3**

### Property 2: Permissions derive only from backend

For every render path that checks a permission, the value comes from `useAuth().permissions` which is populated exclusively from `/api/v1/auth/me`. No JWT claim parsing happens in the frontend.

**Validates: Requirements 6.1, 6.2, 6.3**

### Property 3: Non-ACTIVE accounts cannot reach operational routes

For every status value other than ACTIVE, `RequireAuth` renders a non-operational screen and prevents `<Outlet />` from rendering. No race condition or partial render exposes operational data to non-ACTIVE accounts.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

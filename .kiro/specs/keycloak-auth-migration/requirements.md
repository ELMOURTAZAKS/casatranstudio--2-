# Requirements Document

## Introduction

The React frontend currently authenticates through Firebase. The Spring Boot backend already has a full Keycloak implementation behind the `casabus.auth.provider=keycloak` property switch (KC-01 through KC-03 complete). KC-05 replaces every Firebase SDK call in the frontend with the Keycloak OIDC flow using the `keycloak-js` package (already installed). Firebase is removed after the new flow is verified end-to-end.

The key behavioral change: every new user starts as PENDING after their first login. No operational access is granted until an Admin explicitly approves them and assigns a role. The frontend must enforce this state machine visually and block access to operational routes for non-ACTIVE accounts.

## Glossary

- **Keycloak**: The OIDC identity provider replacing Firebase, running on port 8180 locally.
- **keycloak-js**: The official Keycloak JavaScript adapter, already installed in `package.json`.
- **PKCE**: Proof Key for Code Exchange — the OAuth2 security extension required for public clients (no client secret in the browser).
- **Account status**: PENDING / ACTIVE / REJECTED / SUSPENDED — stored in PostgreSQL and returned by `/api/v1/auth/me`, not derived from the JWT.
- **WS ticket**: A short-lived, single-use token for WebSocket authentication, obtained from `POST /api/v1/auth/ws-ticket`.
- **authFetch**: The existing function name in `src/lib/firebase.ts` that attaches auth headers to API calls — preserved for compatibility, implementation replaced.

## Requirements

### Requirement 1: OIDC Login and Logout

**User Story:** As a user, I want to log in through Keycloak's standard login form so I don't need separate credentials for this application.

#### Acceptance Criteria

1. WHEN a user clicks "Sign in" THEN the browser SHALL redirect to Keycloak's authorization endpoint using Authorization Code flow with PKCE S256.
2. WHEN Keycloak redirects back after successful authentication THEN the application SHALL receive and validate the authorization code, exchange it for tokens, and store the access token in memory only (never localStorage or sessionStorage).
3. WHEN a user clicks "Sign out" THEN the application SHALL call `keycloak.logout()` which redirects to Keycloak's logout endpoint and clears the local session.
4. WHEN the application loads and a Keycloak session already exists THEN the SDK SHALL silently restore it without redirecting the user.
5. The Google social login button SHALL be available through Keycloak's identity provider federation — no Firebase Google provider is used.

---

### Requirement 2: Account Status Gate

**User Story:** As a dispatcher, I want to see a clear waiting screen if my account is pending approval, so I know my request was received.

#### Acceptance Criteria

1. WHEN a user successfully authenticates with Keycloak AND `/api/v1/auth/me` returns `status: "PENDING"` THEN the application SHALL display a pending-approval screen with a logout button and SHALL NOT render any operational page.
2. WHEN `/api/v1/auth/me` returns `status: "REJECTED"` THEN the application SHALL display a rejection message with a logout button.
3. WHEN `/api/v1/auth/me` returns `status: "SUSPENDED"` THEN the application SHALL display a suspension message with a logout button.
4. WHEN `/api/v1/auth/me` returns `status: "ACTIVE"` with a valid role THEN the application SHALL render the operational interface.
5. WHEN `/api/v1/auth/me` returns HTTP 503 (backend unavailable) THEN the application SHALL show a degraded state with a retry button, NOT grant operational access.

---

### Requirement 3: Token Lifecycle Management

**User Story:** As a user, I want my session to stay active during a working shift without requiring manual re-login.

#### Acceptance Criteria

1. WHEN the access token is within 60 seconds of expiry THEN the SDK SHALL silently refresh it using the refresh token.
2. WHEN the refresh token expires or the refresh call fails THEN the application SHALL log the user out and redirect to the login page.
3. The refresh token SHALL NOT be stored in localStorage or sessionStorage.
4. WHEN `authFetch` is called THEN it SHALL call `keycloak.updateToken(60)` before attaching the token, ensuring a fresh token on every API call.

---

### Requirement 4: Authenticated API Calls

**User Story:** As a dispatcher, I want all API calls to automatically use my current session token without any manual token management.

#### Acceptance Criteria

1. WHEN `authFetch(path, init)` is called THEN it SHALL attach `Authorization: Bearer <keycloak_access_token>` to the request headers.
2. WHEN `authFetch` is called and no Keycloak session exists THEN it SHALL throw an error with message "Not authenticated".
3. The function signature `authFetch(input: string, init?: RequestInit): Promise<Response>` SHALL remain unchanged so existing callers require no modification.

---

### Requirement 5: WebSocket Authentication

**User Story:** As a dispatcher, I want the live telemetry stream to only be available when I am authenticated and approved.

#### Acceptance Criteria

1. WHEN establishing a WebSocket connection THEN the application SHALL first call `POST /api/v1/auth/ws-ticket` to obtain a short-lived ticket.
2. WHEN the ticket is received THEN it SHALL be passed to the WebSocket connection as a sub-protocol value or first message, as defined by the backend contract.
3. WHEN the user is not ACTIVE THEN no WebSocket connection SHALL be established.
4. WHEN the ticket request fails (401, 403, 503) THEN the connection attempt SHALL be aborted and the error surfaced to the user.

---

### Requirement 6: Permissions from Backend Only

**User Story:** As a security engineer, I need all permission decisions to be based on the backend's PostgreSQL record, not on JWT claims.

#### Acceptance Criteria

1. WHEN the application derives user permissions THEN it SHALL use only the `permissions` object returned by `/api/v1/auth/me`, never decode JWT claims to infer permissions.
2. WHEN `/api/v1/auth/me` returns a permissions object THEN `AuthContext` SHALL expose it through `useAuth()` unchanged.
3. The frontend SHALL NOT read Keycloak realm roles or client roles to authorize UI actions.

---

### Requirement 7: Firebase Removal

**User Story:** As a developer, I want all Firebase dependencies removed so the codebase doesn't have two parallel auth systems.

#### Acceptance Criteria

1. WHEN Keycloak authentication is verified end-to-end THEN `firebase`, `firebase/app`, `firebase/auth` imports SHALL be removed from all production source files.
2. WHEN Firebase is removed THEN `VITE_FIREBASE_*` environment variables SHALL be removed from `.env.example`.
3. The `firebase` npm package SHALL be removed from `package.json` after verification.
4. All existing callers of `authFetch` SHALL continue to work without modification after Firebase removal.

---

### Requirement 8: Login and Register Pages

**User Story:** As a user, I want a clean login screen that takes me to Keycloak's authentication form.

#### Acceptance Criteria

1. WHEN an unauthenticated user visits any protected route THEN they SHALL be redirected to a login page.
2. The login page SHALL display a single "Sign in with Keycloak" button that initiates the OIDC redirect.
3. The login page SHALL NOT contain an email/password form (Keycloak's hosted login handles that).
4. WHEN a user wants to register THEN a "Create account" link SHALL redirect to Keycloak's registration URL (`/realms/casabus/protocol/openid-connect/registrations`).
5. The login page visual design SHALL match the existing application style (slate background, blue accent button).

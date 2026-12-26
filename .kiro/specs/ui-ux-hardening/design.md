# Design Document — ui-ux-hardening

## Overview

This design hardens the operator console across four surfaces: session/auth UX, transport integrity, page-level data correctness (Fleet, Incidents, Planning), and operator awareness (notification stack, scenario feedback, Network Health Dashboard, Alert History). The dominant implementation language is TypeScript (React 19 frontend, Node.js Simulator Worker), with Java (Spring Boot Orchestrator) and Python (FastAPI ML Service) for the backend contract fixes. No new frontend dependencies are introduced; tests use the existing vitest + fast-check, JUnit, and pytest stacks.

Guiding principles:

1. **Pure core, thin shell.** Every new behavior that varies with input (auth session classification, fleet merge, notification reducer, remapping, validators, derivations) is extracted into a pure TypeScript module under `src/shared/` or `src/lib/` so it can be property-tested without React or network.
2. **No contract churn.** Existing REST paths, roles, and response shapes stay intact; new fields are additive, and the one intentional contract repair (planning optimize payload/response remap) happens inside the Orchestrator so the ML_Service schema stays snake_case and the frontend stays camelCase.
3. **Design tokens only.** All new UI composes existing Tailwind conventions: white cards (`bg-white`) on `bg-slate-50`, `border-slate-200`, `rounded-xl`/`rounded-lg`, `text-xs` base, blue-600 primaries, lucide-react icons.

## Architecture

```mermaid
flowchart LR
  subgraph Frontend [Studio Frontend :3000]
    AUTH[AuthContext + session classifier]
    SHELL[AppShell: badges, banners, nav]
    NOTIF[Notification stack + Alert history]
    PAGES[Live / Fleet / Incidents / Planning / Dashboard / History]
    PURE[Shared pure modules: merge, remap, validators, effects tables]
  end
  subgraph Spring [Orchestrator :8080]
    SEC[SecurityConfig]
    PLAN[PlanningController + payload remap]
    INC[IncidentController + preview/effects]
    FLEET[FleetController + DepotSeeder]
    WS[WebSocket handler + per-session send locks]
    TELE[Telemetry / SUMO / ML status endpoints]
  end
  subgraph Workers [Data plane]
    ML[ML Service :8000 /optimize/planning snake_case]
    SIM[Simulator Worker :3001 + SUMO TraCI]
    DB[(PostgreSQL)]
    MONGO[(MongoDB)]
  end
  SHELL --> AUTH
  SHELL --> NOTIF
  PAGES --> PURE
  PAGES -->|authFetch /api/v1| Spring
  Spring --> ML
  Spring --> SIM
  Spring --> DB
  Spring --> MONGO
  Spring -->|/ws snapshot| NOTIF
```

## Components and Interfaces

### 1. Session resilience (Requirements 1, 11)

**New pure module `src/shared/sessionState.ts`**

```ts
export type SessionOutcome =
  | { kind: 'no-user' }
  | { kind: 'ok'; profile: unknown }
  | { kind: 'network-error' }
  | { kind: 'http-error'; status: number };

export type SessionState =
  | { status: 'unauthenticated' }
  | { status: 'authenticated' }
  | { status: 'backend_error'; reason: string };

export function classifySession(outcome: SessionOutcome): SessionState {
  switch (outcome.kind) {
    case 'no-user':
      return { status: 'unauthenticated' };
    case 'ok':
      return { status: 'authenticated' };
    case 'http-error':
      return {
        status: 'backend_error',
        reason:
          outcome.status === 401 || outcome.status === 403
            ? 'Your session is active but could not be verified against the backend.'
            : 'Unable to reach server — your session is active but the backend did not respond correctly.',
      };
    default:
      return {
        status: 'backend_error',
        reason: 'Unable to reach server — your session is active but we cannot connect to the backend.',
      };
  }
}
```

**`AuthContext.tsx` changes**

- Add `sessionState: SessionState` to the context value.
- `loadProfile(user)` keeps Firebase ownership: it sets/clears `profile` and `permissions`, but never touches `firebaseUser`. On failure it stores `classifySession(...)` and leaves `profile = null`, permissions guest.
- Map the fetch result: `res.ok` → `{kind:'ok'}`; `!res.ok` → `{kind:'http-error', status: res.status}`; thrown error → `{kind:'network-error'}`; null user → `{kind:'no-user'}`.
- `refreshProfile()` unchanged in signature; it re-runs `loadProfile(auth.currentUser)` and is the Retry target.
- `RequireAuth.tsx` is confirmed to gate on `firebaseUser` only; add a regression test asserting `profile`/`sessionState` never influence the gate.

**`AppShell.tsx` changes**

- Replace the two quoted JSX children `'Sign In'` and `'Sign in with Google'` with plain JSX text.
- In the connecting/full-screen card, branch on `sessionState`:
  - `backend_error`: render the error-state card — title "Backend unreachable", the `reason` string, plus a blue-600 Retry button wired to `void refreshProfile()`. Keep the existing SUMO connection error text distinct from the auth error text.
  - `unauthenticated`: keep the Sign In card as today.
- Header error handling stays keyed to `authError` for Firebase-side failures; backend profile failures surface through the `sessionState` branch and a notification stack entry (`system` category) so the operator is informed even inside the workspace shell.

### 2. WebSocket broadcast serialization (Requirement 2)

`TransitDashboardWebSocketHandler.java` keeps its `CopyOnWriteArrayList<WebSocketSession>` registry and the `AtomicReference<SnapshotState>` cache, and gains per-session send serialization:

```java
private final Map<String, Object> sendLocks = new ConcurrentHashMap<>();
private final Set<String> deadSessions = ConcurrentHashMap.newKeySet();

private void sendLocked(WebSocketSession session, String payload) {
    Object lock = sendLocks.computeIfAbsent(session.getId(), id -> new Object());
    synchronized (lock) {
        try {
            session.sendMessage(new TextMessage(payload));
        } catch (IOException | IllegalStateException failure) {
            log.warn("Dropping WS session {} after send failure: {}",
                session.getId(), failure.getMessage());
            sessions.remove(session);
            deadSessions.add(session.getId());
        }
    }
}
```

- `broadcastSnapshot(...)` keeps the atomic cache swap, then iterates `sessions` and calls `sendLocked(session, envelopePayload)` per open session. One failing session cannot abort the loop.
- `afterConnectionEstablished` delivers the cached envelope via the same `sendLocked` path, so initial delivery and broadcasts share one serialization point per session.
- `afterConnectionClosed`/`handleTransportError` additionally remove the session's lock entry and dead-marker to avoid unbounded map growth.
- Public accessors (`getLatestRawSnapshotJson`, `getLatestCorridorKpisJson`, `getActiveSessionCount`, where the count subtracts dead markers) keep their contracts for `TelemetryController`, `SimulatorController`, and HTTP polling.

### 3. SUMO source-mode header badge (Requirement 3)

**Pure resolver `src/shared/sourceModeBadge.ts`**

```ts
export type SourceBadge = 'SUMO' | 'SIM';
export function resolveSourceBadge(
  traciConnected: boolean,
  sourceMode: 'EXTERNAL_TRACI' | 'INTERNAL_PHYSICS'
): SourceBadge {
  return traciConnected && sourceMode === 'EXTERNAL_TRACI' ? 'SUMO' : 'SIM';
}
```

`AppShell` renders, immediately left of the Auto-Equalize button in header Zone 3, a badge button: `SUMO` → `bg-emerald-50 text-emerald-700 border-emerald-200`, `SIM` → `bg-slate-100 text-slate-600 border-slate-200`, both `rounded-lg px-2 py-1 text-[11px] font-bold`, with `title` explaining the mode, and `onClick={() => navigate('/studio')}`.

### 4. Fleet page enrichment and depot data (Requirement 4)

**Pure merge `src/shared/fleetLiveMerge.ts`**

```ts
export interface FleetRowLivePatch {
  liveSpeedKmh: number | null;
  liveLoad: number | null;
  liveBunchingStatus: string | null;
  liveNextStopName: string | null;
}
export interface SnapshotBusLike {
  busId: string;
  speedKmh?: number;
  load?: number;
  bunchingStatus?: string;
  nextStopName?: string;
}
export function mergeFleetLiveFields<Row extends { busId: string } & FleetRowLivePatch>(
  rows: Row[],
  snapshotBuses: SnapshotBusLike[]
): Row[] {
  const byId = new Map(snapshotBuses.map((b) => [b.busId, b]));
  return rows.map((row) => {
    const live = byId.get(row.busId);
    return live
      ? { ...row, liveSpeedKmh: live.speedKmh ?? null, liveLoad: live.load ?? null,
          liveBunchingStatus: live.bunchingStatus ?? null, liveNextStopName: live.nextStopName ?? null }
      : { ...row, liveSpeedKmh: null, liveLoad: null, liveBunchingStatus: null, liveNextStopName: null };
  });
}
```

**Pure pending-sync predicate** in the same module:

```ts
export function isPendingLiveSync(busId: string, snapshotBusIds: Set<string>): boolean {
  return !snapshotBusIds.has(busId);
}
```

Field names are adapted at the call site to the concrete `SimulationSnapshot` bus shape in `src/shared/types.ts` (`speedKmh`/`load`/`bunchingStatus`/next-stop naming mapped once, in `FleetPage`, not inside the pure module).

**`FleetPage.tsx` changes**

- Derive `snapshotBuses = snapshot?.buses ?? []` and `snapshotBusIds` with `useMemo`; run `mergeFleetLiveFields` over fetched rows before rendering. Row count always equals the PostgreSQL response length; rows without a snapshot match render `Offline / In Depot` cells exactly as today.
- After a successful commission POST, prepend the returned `data.bus` row to local state immediately and tag it with a `Pending SUMO sync` chip (`text-amber-700 bg-amber-50`) computed from `isPendingLiveSync`; the chip disappears on the next snapshot that contains the bus ID. Existing `refreshSnapshot()` call is retained.
- Fleet history panel: when the history response is an empty array, render an empty-state block ("No history recorded yet for this bus — live status shown from SUMO.") instead of a blank area; non-ok responses render the failed-fetch state.
- Depots: on empty array render an explicit "No depots configured" state; on non-ok render "Depots unavailable (HTTP {status})". Both states keep the rest of the page functional.
- Assignment form: keep `routes` sourced from the snapshot; the `onChange` handler is `setAssignRouteId(e.target.value)` only — remove any `apiUrl(...)` usage from the handler (the module-level import stays only if used elsewhere).
- Push depot/assignment failures into the notification stack as `system`-category errors.

**Orchestrator `DepotSeedingService.java`** (new, `service/` package), mirroring `RouteSeedingService`:

- `@Component implements ApplicationRunner`; if `depotRepository.count() == 0`, upsert the Casablanca depot master rows (depotId, name, capacity, coordinates) read from the same `/gtfs/casablanca-seed.json` resource (or a small `/depots/casablanca-depots.json` resource derived from the Simulator Worker depot configuration) and the SUMO network config; idempotent — no-op when rows exist. `FleetController.listDepots()` is unchanged; `SecurityConfig` is unchanged (GET `/api/v1/depots` remains authenticated per the contract matrix).

### 5. Incident dispatch feedback (Requirement 5)

**Shared effect tables `src/shared/incidentEffects.ts`**

```ts
export type IncidentType = 'BLOCKAGE' | 'SLOWDOWN' | 'SURGE';
export const INCIDENT_TYPE_SPEED_SCALE: Record<IncidentType, number> = {
  BLOCKAGE: 0.25, SLOWDOWN: 0.48, SURGE: 0.62,
};
export const SEVERITY_COLOR_CLASS: Record<string, string> = {
  MODERATE: 'bg-amber-50 text-amber-700 border-amber-200',
  HIGH: 'bg-orange-50 text-orange-700 border-orange-200',
  CRITICAL: 'bg-red-50 text-red-700 border-red-200',
};
export const FALLBACK_SEVERITY_CLASS = 'bg-slate-100 text-slate-600 border-slate-200';
```

**Orchestrator additions**

- `IncidentService` exposes `previewCorridorIncident(corridorId, incidentType)` returning `{ corridorId, affectedRouteIds, affectedEdgeIds, speedScale }` using the same edge/route resolution used at trigger time, without persisting anything.
- `IncidentController` gains `GET /api/v1/incidents/corridors/{corridorId}/preview?incidentType=...` (authenticated read, no new role rules — falls under the generic authenticated `/api/**` rule).
- `POST /api/v1/incidents` response adds `affectedRouteIds`, `affectedEdgeIds`, and `speedScale` alongside `ok` and `incident`, sourced from the same `IncidentService` computation that produced the persisted entity.
- Corridor presets: `GET /api/v1/incidents` additionally returns `presets` (id, name, defaultSeverity, routePrefixes) from an Orchestrator-side constant so the frontend stops shipping its own copy; the frontend keeps its built-in list as fallback.

**Frontend changes**

- `IncidentsPage`: preview panel beneath the selectors showing affected route IDs (rendered as route chips), affected SUMO edge count, and resulting speed scale percentage, computed from the preview endpoint; while the preview request is in flight or failed, the panel shows the unavailable message and the Trigger button is disabled.
- Active incident rows: severity badge using `SEVERITY_COLOR_CLASS`; rows carry a Resolve control whose handler updates local state optimistically to `RESOLVED` on success and reloads the list (the existing `loadIncidents()` refresh stays as confirmation), pushing an info notification.
- Live map overlay: `LiveNetworkPage`/`CasablancaMap` accept an optional `incidentZones` prop (`{ corridorId, affectedRouteIds, speedScale }[]`); zones render as route-path overlays with amber/red stroke weighting by severity while any incident is `ACTIVE`. The Live page derives the prop from `GET /api/v1/incidents` (polled alongside snapshot refresh) or from the incident list cached in a small `useIncidentZones` hook.

### 6. Notification stack and alert history (Requirements 6, 10)

**Pure reducer `src/shared/notificationStack.ts`**

```ts
export type NoticeLevel = 'info' | 'warning' | 'error' | 'critical';
export type NoticeCategory = 'system' | 'operational';
export interface NotificationItem {
  id: number; level: NoticeLevel; category: NoticeCategory;
  message: string; createdAt: number;
}
export interface StackState { visible: NotificationItem[]; history: NotificationItem[]; }

export const MAX_VISIBLE = 5;
export const AUTO_DISMISS_MS = 8_000;

export function reduceStack(state: StackState, action: StackAction, now = Date.now()): StackState;
// push:  appends to visible (evicting the oldest visible beyond MAX_VISIBLE)
//        and appends to history (deduplicated by id), newest first.
// dismiss(id): removes exactly that id from visible.
// tick(now): removes info/warning items with createdAt <= now - AUTO_DISMISS_MS;
//        error/critical items are never removed by tick.
// clearHistory(): resets history to [].
export function autoExpires(level: NoticeLevel): boolean;
```

The reducer is pure and clock-injected, so expiry is property-testable without timers.

**Wiring**

- `useTransitStream` replaces `notice`/`pushNotice`/`dismissNotice` with the stack: state held via `useReducer(reduceStack, initialStackState)`; `pushNotice(level, message, category)` dispatches `push`, `dismissNotice(id)` dispatches `dismiss`, and a `useEffect` interval (1s) dispatches `tick(Date.now())`. Existing call sites keep working through compatibility wrappers `pushNotice(level, message)` defaulting category to `system`.
- WS `notice` frames and HTTP error paths dispatch pushes; snapshot-driven operational events (bunching severity escalation to `SEVERE`, hold applied/released acknowledgments) dispatch pushes with category `operational`.
- Critical pushes trigger `playCriticalCue()` in `src/lib/alertCue.ts`: a single short Web Audio oscillator envelope (~180 ms) guarded by a module-level `AudioContext` singleton, plus `navigator.vibrate?.([120])` when available; failures are swallowed (never throw during render).
- `AppShell` renders the stack as a fixed bottom-right column of white `rounded-xl border-slate-200` cards with level-colored left accents (blue/amber/red/red-dark), category tag (`text-[10px] uppercase`), message at `text-xs`, an individual `X` dismiss control, and `role="status"`/`role="alert"` semantics.
- Header gains a bell icon button with a session alert counter; activating it toggles the Alert History panel (fixed right-side drawer, `bg-white rounded-xl border-slate-200`), listing `history` newest-first with timestamp (`HH:MM:SS`), level icon, category tag, and message; a Clear control dispatches `clearHistory()`; empty state renders "No alerts raised in this session."

### 7. Scenario feedback (Requirement 7)

**Shared effects table `src/shared/scenarioEffects.ts`**

```ts
export interface ScenarioEffect {
  label: string;
  speedReductionPct: number;  // 1..99, fraction removed from edge speeds
  headwayImpactPct: number;   // >= 0, predicted headway increase
  routePrefixes: string[];   // affected route id prefixes, [] when network-wide
}
export const SCENARIO_EFFECTS: Record<TrafficScenario, ScenarioEffect | null> = {
  NORMAL_FLOW: null,
  DOWNTOWN_GRIDLOCK: { label: 'Downtown Gridlock', speedReductionPct: 40, headwayImpactPct: 25, routePrefixes: ['CAS_L09', 'CAS_L33'] },
  RAIN_SLOWDOWN: { label: 'Rain Slowdown', speedReductionPct: 25, headwayImpactPct: 12, routePrefixes: [] },
  HUB_EVENT_SURGE: { label: 'Hub Event Surge', speedReductionPct: 15, headwayImpactPct: 18, routePrefixes: ['CAS_L11', 'CAS_L20'] },
  CORRIDOR_INCIDENT: { label: 'Corridor Incident', speedReductionPct: 52, headwayImpactPct: 30, routePrefixes: ['CAS_L05', 'CAS_L11'] },
};
export function affectedRouteIds(effect: ScenarioEffect, allRouteIds: string[]): string[] {
  if (!effect || effect.routePrefixes.length === 0) return allRouteIds;
  return allRouteIds.filter((id) => effect.routePrefixes.some((p) => id.startsWith(p)));
}
```

`LiveNetworkPage` renders, above the map header controls, a scenario chip (`bg-amber-50 text-amber-800 border-amber-300 rounded-lg px-3 py-1.5 text-xs font-bold`) whenever `SCENARIO_EFFECTS[snapshot.config.trafficScenario]` is non-null, expandable into a detail strip listing affected route chips, `-{speedReductionPct}% edge speed`, and `+{headwayImpactPct}% predicted headway`. Changing the scenario from any control surface dispatches a notification ("Scenario changed to {label} — expect +{n}% headway on affected lines.").

### 8. Planning contract and workflow fixes (Requirement 8)

**Orchestrator remap helper** (new `service/PlanningOptimizationContract.java` or static helpers in `PlanningController`):

```java
private static final Map<String, String> OPTIMIZE_FIELD_REMAP = Map.of(
    "oneWayCycleTimeMin", "one_way_cycle_time_min",
    "currentHeadwayMin", "current_headway_min",
    "currentLayoverMin", "current_layover_min",
    "availableFleetCount", "available_fleet_count",
    "currentFleetCount", "current_fleet_count",
    "demandMultiplier", "demand_multiplier");

static Map<String, Object> remapToMlPayload(Map<String, Object> requestPayload) {
    Map<String, Object> out = new LinkedHashMap<>();
    requestPayload.forEach((k, v) -> out.put(OPTIMIZE_FIELD_REMAP.getOrDefault(k, k), v));
    return out;
}

static Map<String, Object> remapSuggestionToFrontend(JsonNode mlResult) {
    return Map.of(
        "solver", mlResult.path("solver").asText("DISCRETE_PLANNING_SOLVER"),
        "suggestedHeadwayMin", mlResult.path("suggested_headway_min").asInt(),
        "suggestedLayoverMin", mlResult.path("suggested_layover_min").asInt(),
        "suggestedFleetCount", mlResult.path("suggested_fleet_count").asInt());
}
```

`optimizeRoutePlan` proxies `remapToMlPayload(requestPayload)` (snake_case keys already present pass through because the map lookup returns the key itself) and returns `remapSuggestionToFrontend(result)`, preserving the audit entry exactly as today.

**Shared frontend validator `src/shared/blockAssignment.ts`**

```ts
export function findDuplicateBusIds(assignments: Record<string, string>): string[] {
  const seen = new Map<string, number>();
  Object.values(assignments).forEach((busId) => seen.set(busId, (seen.get(busId) ?? 0) + 1));
  return [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id).sort();
}
```

- `PlanningPage` block-assignment grid: before submit, compute `findDuplicateBusIds(blockAssignments)`; when non-empty, render an inline validation message naming the duplicated bus IDs and abort submission.
- Orchestrator `PUT /plans/{planId}/blocks` service path re-validates assignments server-side: any bus ID appearing on more than one block returns HTTP 400 with `{"error": "Bus {busId} is assigned to multiple blocks."}`.

**Empty-plan state**: when the route detail response contains no plans, `PlanningPage` renders a `Start Planning` card — headline "No plan for this line yet", a blue-600 button that triggers the existing draft-creation flow (`POST /routes/{routeId}/draft` with default headway/layover inputs), replacing the current "No detail loaded" text.

**Notice unification**: remove the page-local `notice` state; route success/error feedback through `pushNotice` (`operational` category for planning outcomes) per Requirement 11.3.

### 9. Network Health Dashboard (Requirement 9)

**Pure derivation `src/shared/networkHealth.ts`**

```ts
export interface NetworkHealthSummary {
  activeBusCount: number;
  bunchedPairCount: number;
  routesWithActiveIncidents: number;
  sumoConnected: boolean;
  workerHealthy: boolean | null;
  postgresConnected: boolean | null;
  mongoConnected: boolean | null;
  lastTelemetryAt: string | null;
}
export function deriveNetworkHealth(input: {
  snapshot: SimulationSnapshot | null;
  incidents: IncidentRowLike[];
  sumoStatus: { ok?: boolean } | null;
  telemetryStatus: {
    springConnected?: boolean;
    lastSnapshotAt?: string;
    relationalStore?: { connected?: boolean };
    documentStore?: { connected?: boolean };
  } | null;
}): NetworkHealthSummary;
```

Derivation rules: `activeBusCount` counts snapshot buses currently in service per the shared bus status field; `bunchedPairCount` sums `corridorKpis[].bunchedPairCount`; `routesWithActiveIncidents` is the distinct size of route IDs of `status === 'ACTIVE'` incidents; booleans come straight from the status payloads with `null` for "unknown" when a payload was unavailable; `lastTelemetryAt` is `telemetryStatus.lastSnapshotAt`.

**Page and routing**

- New `src/pages/NetworkHealthDashboardPage.tsx`: grid of KPI stat cards (`bg-white rounded-xl border-slate-200 p-5`, big `tabular-nums` value, `text-xs` label), grouped as Network (active buses, bunched pairs, incident routes), SUMO (TraCI connected, worker health), Data (PostgreSQL, MongoDB, last telemetry timestamp). Values color-code green when healthy, red when degraded, slate when unknown.
- `/dashboard` route added inside the authenticated AppShell subtree in `App.tsx`; `TOP_HEADER_ROUTES` and `MOBILE_HEADER_ROUTES` in `AppShell.tsx` gain `{ to: '/dashboard', label: 'Dashboard' }` (desktop header nav shown at `lg` and above as today).
- Data sources: snapshot from `useTransit()` (WS/poll auto-refresh satisfies the live-update criterion), `GET /api/v1/incidents` and `GET /api/v1/telemetry/status` polled every 5 s, `GET /api/v1/sumo/status` polled every 5 s. All existing endpoints; no backend additions.

### 10. Design-system consistency (Requirement 11)

- `LoginPage` (and `RegisterPage` parity): root container becomes `bg-slate-50`; the auth card is `bg-white rounded-xl border-slate-200 shadow-sm p-6 max-w-sm`; the slate gradient classes are removed.
- Page-container convention: every operator page root uses `className="h-full overflow-y-auto bg-slate-50 p-6 text-slate-900"` with a `mx-auto max-w-6xl space-y-5` content wrapper (the pattern already used by `IncidentsPage` and `FleetPage`). Pages currently using `p-4` roots are normalized to this pair of classes; inner card spacing is untouched.
- `PlanningPage` local notice banner is removed in favor of the shared stack (see §8).

## Interfaces (API deltas)

| Surface | Method/Path | Change |
|---|---|---|
| Orchestrator | `POST /api/v1/planning/routes/{routeId}/optimize` | Accept camelCase or snake_case request keys; response becomes `{ solver, suggestedHeadwayMin, suggestedLayoverMin, suggestedFleetCount }` |
| Orchestrator | `GET /api/v1/incidents/corridors/{corridorId}/preview?incidentType=` | New authenticated read returning `{ corridorId, affectedRouteIds, affectedEdgeIds, speedScale }` |
| Orchestrator | `GET /api/v1/incidents` | Response additionally includes `presets` |
| Orchestrator | `POST /api/v1/incidents` | Response additionally includes `affectedRouteIds`, `affectedEdgeIds`, `speedScale` |
| Orchestrator | `PUT /api/v1/planning/plans/{planId}/blocks` | Rejects duplicate bus IDs across blocks with HTTP 400 and a named-bus error body |
| Frontend context | `useTransit()` | `notice`/`dismissNotice` replaced by stack API: `notifications`, `pushNotice(level, message, category?)`, `dismissNotice(id)`, `alertHistory`, `clearAlertHistory()` (compat wrappers keep old call shapes working) |
| Frontend context | `useAuth()` | Adds `sessionState: SessionState` |
| Frontend router | `/dashboard` | New authenticated route rendering `NetworkHealthDashboardPage` |

## Data Models

- `SessionState` and `SessionOutcome` — `src/shared/sessionState.ts` (§1).
- `NotificationItem`, `StackState`, stack actions — `src/shared/notificationStack.ts` (§6).
- `ScenarioEffect` and `SCENARIO_EFFECTS` — `src/shared/scenarioEffects.ts` (§7).
- Incident tables (`INCIDENT_TYPE_SPEED_SCALE`, `SEVERITY_COLOR_CLASS`) — `src/shared/incidentEffects.ts` (§5).
- `NetworkHealthSummary` — `src/shared/networkHealth.ts` (§9).
- Java: `DepotSeedingService` seeds existing `DepotEntity` rows; `VehicleBlockEntity`/assignment payload shapes unchanged except server-side duplicate validation; `SnapshotState` record in the WS handler unchanged.

## Error Handling

- **Auth**: every non-ok or thrown profile load maps to `backend_error` with a specific reason string; Firebase user object is never cleared by a backend failure; Retry is always offered. Firebase-side sign-in failures keep using `authError`.
- **WebSocket**: per-session failures degrade to session eviction plus a warn log; broadcasts continue for remaining sessions; dead sessions never count toward `getActiveSessionCount()`.
- **Fleet**: depots/history fetch failures render explicit empty/unavailable states and push a `system` error notification; commission/assignment failures keep existing inline form feedback plus a stack entry.
- **Incidents**: preview failure disables the trigger with an explicit unavailable message; resolve failures push `error` notifications and leave the row `ACTIVE`.
- **Notifications**: `playCriticalCue` swallows Audio/vibration errors; stack operations never throw during render.
- **Dashboard**: each health tile renders "Unknown" (slate) when its source payload is unavailable instead of blank or zero.
- **Planning**: remap never drops unknown extra keys (pass-through), so forward-compatible payloads survive; duplicate-assignment validation happens client-side first (no request) and server-side again (400).

## Testing Strategy

- **Property tests (vitest + fast-check, `src/shared/*.test.ts` alongside existing fixtures)**: session classifier, RequireAuth predicate, badge resolver, fleet merge, pending-sync predicate, notification reducer (cap/expiry/dismiss/history), category classifier, scenario-effects totality, optimize remap round trip, suggestion response mapping, duplicate-block validator, network health derivation, severity/speed-scale total functions. Each carries the tag **Feature: ui-ux-hardening, Property N: {text}** with ≥100 examples.
- **Component/unit examples (vitest + Testing-library-free assertions where a renderer is unavailable; otherwise pure-render smoke of the small components)**: quoted-label fix, backend-error card + Retry, depot/history empty states, incident preview panel and overlay presence, resolve list update, Start Planning prompt, LoginPage tokens, dashboard navigation entries, alert history panel behaviors.
- **Java tests (JUnit)**: concurrent broadcast serialization with fake sessions, failed-session eviction, cached-envelope delivery, optimize remap/suggestion mapping, duplicate-block 400, depot seeding idempotence, incident response echo keys.
- **No new dependencies**; frontend test runner remains `vitest` with `fast-check` already present.

## Correctness Properties

*Property numbering below consolidates the prework reflection: overlapping acceptance criteria are folded into total-function or reducer properties; acceptance-criteria-level examples remain as unit tasks.*

### Property 1: Session state classification is total and session-preserving

*For any* profile-load outcome in the set {no Firebase user, success, network error, HTTP 5xx, HTTP 401, HTTP 403}, the session classifier returns exactly one of `unauthenticated`, `authenticated`, or `backend_error`; the classifier returns `backend_error` if and only if the outcome is a failure with a Firebase user present, and `unauthenticated` if and only if the Firebase user is absent; the Firebase user object is retained whenever the state is `backend_error`.

**Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6**

### Property 2: RequireAuth gate depends only on the Firebase user

*For any* combination of Firebase user (present or absent), profile (present or absent), and session state (any value), the route guard renders its children if and only if the Firebase user is present; no combination lacking a Firebase user renders children, and no combination having a Firebase user redirects to `/login`.

**Validates: Requirements 1.7, 1.2**

### Property 3: WebSocket sends are serialized per session and survive session failures

*For any* number of concurrent `broadcastSnapshot` invocations and any set of open sessions, each session receives at most one in-flight text message at a time (no overlapping send windows per session), every open healthy session receives every broadcast frame exactly once, and any session whose send throws IOException or IllegalStateException is removed from the active registry while all other sessions still receive the frame; the cached snapshot delivered on connection establishment uses the same serialization.

**Validates: Requirements 2.1, 2.2, 2.3**

### Property 4: Source-mode badge resolution is a total two-valued function

*For any* combination of TraCI connected flag (true or false) and source mode (`EXTERNAL_TRACI` or `INTERNAL_PHYSICS`), the badge resolver returns exactly one of `SUMO` or `SIM`; the resolver returns `SUMO` if and only if TraCI is connected and the source mode is `EXTERNAL_TRACI`.

**Validates: Requirements 3.1, 3.2**

### Property 5: Fleet live merge preserves rows and fills live fields exactly on identity

*For any* list of fleet rows and any list of snapshot buses, the merged output has the same length and the same row order and non-live fields as the input rows; for every row, each live field equals the corresponding field of the unique snapshot bus with the same bus ID when such a bus exists and is null otherwise; and for every commissioned bus ID, the pending-live-sync flag is true if and only if that bus ID is absent from the snapshot bus ID set.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 6: Notification stack invariants hold for every push/dismiss/tick sequence

*For any* initial stack state and any sequence of push, dismiss, and tick actions with arbitrary clocks: the visible stack never exceeds five items and always equals the newest suffix of pushed-not-yet-dismissed items in push order; a tick removes an item if and only if its level is info or warning and its creation timestamp is at least eight seconds before the tick time; error and critical items are never removed by any tick; a dismiss removes exactly the targeted item and no other; and the alert history always contains every pushed item exactly once, newest first, regardless of visibility or expiry.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 10.1**

### Property 7: Notification category assignment is total and disjoint

*For any* alert source in the set {bunching escalation, hold applied, hold released, scenario change, SUMO connection change, backend or command failure, role denial}, the category classifier returns exactly one of `operational` or `system`; sources describing transit-control events classify as `operational` and sources describing platform events classify as `system`.

**Validates: Requirements 6.7, 7.4**

### Property 8: Scenario effects form a bounded total table

*For any* traffic scenario value in the scenario union type, the effects table either maps `NORMAL_FLOW` to no indicator or maps a non-normal scenario to an effect record whose label is non-empty, speed reduction percentage lies in [1, 99], headway impact percentage is non-negative, and whose affected route ID resolution returns a subset of the available route IDs and returns all route IDs exactly when the effect's route prefix list is empty; resolving effects for `NORMAL_FLOW` yields no visible indicator and no detail panel.

**Validates: Requirements 7.1, 7.2, 7.3**

### Property 9: Optimize payload remap is an idempotent value-preserving translation

*For any* planning optimize payload whose keys are drawn from the known camelCase planning fields and arbitrary JSON values, remapping produces exactly the corresponding snake_case keys with unchanged values and passes through every already-snake_case or unknown key unchanged; applying the remap twice yields the same result as applying it once; and for any ML suggestion response with snake_case `suggested_*` fields, the frontend-facing mapping exposes `solver`, `suggestedHeadwayMin`, `suggestedLayoverMin`, and `suggestedFleetCount` with equal values.

**Validates: Requirements 8.1, 8.2**

### Property 10: Duplicate bus detection agrees with multiset multiplicity

*For any* mapping from block IDs to bus IDs, the duplicate validator returns invalid if and only if at least one bus ID occurs on two or more blocks, and the returned duplicate set equals exactly the set of bus IDs whose multiplicity exceeds one; validation passes if and only if every bus ID occurs at most once. The same equivalence governs the server-side rejection: a blocks payload is answered with HTTP 400 naming a duplicated bus ID if and only if some bus ID occurs on multiple blocks.

**Validates: Requirements 8.4, 8.5**

### Property 11: Network health derivation matches reference computations

*For any* snapshot, incident list, SUMO status payload, and telemetry status payload, the derived summary sets active bus count to the number of snapshot buses in active service, bunched pair count to the sum of corridor KPI bunched-pair counts, routes-with-active-incidents to the cardinality of the set of route IDs carrying an ACTIVE incident, each health flag to the corresponding input boolean, unknown flags to null exactly when the source payload is absent, and the last telemetry timestamp to the telemetry status value; no derived field depends on unrelated inputs.

**Validates: Requirements 9.2, 9.3, 9.4, 9.5**

### Property 12: Incident dispatch metadata tables are total and bounded

*For any* incident type in {BLOCKAGE, SLOWDOWN, SURGE}, the speed-scale table returns a value in the open interval (0, 1); for any severity string, the severity color mapping returns exactly one color class, returning the neutral fallback if and only if the severity is not one of MODERATE, HIGH, or CRITICAL; and for any corridor preset and incident type, the preview derivation yields a non-empty affected route ID list.

**Validates: Requirements 5.1, 5.5, 5.2**

Acceptance criteria without dedicated properties remain covered by example, edge-case, smoke, and integration tests as classified in the prework: 1.1 (quoted-label examples), 3.3 (navigation example), 4.4–4.7 (fleet examples/smoke), 5.3/5.4/5.6 (incident examples/edge cases), 6.6 (mocked cue examples), 8.3 (Start Planning example), 9.1/9.6/9.7 (route smoke, refresh example, navigation example), 10.2–10.4 (history panel examples), and 11.1–11.4 (style examples/smoke).

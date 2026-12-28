# Design Document

## Overview

All six requirements are pure frontend fixes — no Spring Boot changes needed. The root cause in every case is the same pattern: the frontend assumes a response shape that the Orchestrator does not return, or sends a request body the controller does not read. The fixes align the frontend to the actual API contract that is already implemented in Java.

## Architecture

```
PlanningPage
  ├── fetchOverview()         GET /api/v1/planning/routes
  │     Returns: RouteEntity[]
  │     Front-end incorrectly reads: plan, draftPlan, activeBusesCount
  │     Fix: use only fields that exist on RouteEntity; enrich lazily
  │
  ├── fetchDetail(routeId)    GET /api/v1/planning/routes/:id
  │     Returns: { route: RouteEntity, plans: DispatchPlanEntity[], blocks: VehicleBlockEntity[] }
  │     Front-end incorrectly maps: directionPlan, stops, trips, assignedBuses, reserveBuses
  │     Fix: map to what actually comes back; show placeholders for absent sections
  │
  ├── handlePublishPlan()     POST /api/v1/planning/plans/:planId/publish
  │     Controller reads: planId from path only (no body needed)
  │     Front-end incorrectly adds body, also fires from wrong phase
  │     Fix: gate on APPROVED status; send no body
  │
  └── planSuggestion card     local state, populated from optimize endpoint
        Fix: redesign to be human-readable

FleetPage
  ├── fetchBusHistory()       GET /api/v1/fleet/history/:busId
  │     Returns: BusAssignmentHistoryEntity[]
  │     Bug: missing finally block → spinner never stops on error
  │     Fix: add finally { setLoadingHistory(false) }
  │
  └── fetchBusesAndDepots()   GET /api/v1/fleet/buses + GET /api/v1/depots
        Fix: add degraded detection; show offline banner
```

## Components and Interfaces

### 1. `fetchOverview` — Stop reading missing plan fields

The current code maps every `RouteEntity` to a `PlanningRouteOverview` with `plan: null` and `draftPlan: null` (correctly), but then the route card tries to render `r.plan?.scheduledHeadwaySec` which falls back correctly to `480`. The route list itself renders fine. The actual problem is that the route list items look sparse because `activeBusesCount`, `tripsCount`, `plan`, and `draftPlan` are all null and nothing enriches them.

**Fix**: After loading the route list, the page already enriches `activeBusesCount` from `liveRouteMap` (which works). The `tripsCount` and `plan`/`draftPlan` are only needed for the selected route's detail panel — they come from `fetchDetail`. Remove the display of `tripsCount` from the route list (it was always 0 anyway). The status badge on the route list card comes from the detail panel state, not the list response, so it only shows when a route is selected.

### 2. `fetchDetail` — Correct response mapping

**Current (broken) mapping:**
```typescript
const raw = await res.json() as {
  plans?: PlanSummary[];
  route?: Record<string, unknown>;
  blocks?: VehicleBlockRow[];
};
const data: PlanningDetailResponse = {
  directionPlan: null,          // ← always null, endpoint doesn't return this
  dispatchPlan: publishedPlan,
  draftPlan,
  stops: [],                     // ← always empty, endpoint doesn't return stops
  blocks: raw.blocks ?? [],      // ← CORRECT, blocks do come back
  trips: [],                     // ← always empty, endpoint doesn't return trips
  assignedBuses: [],             // ← always empty
  reserveBuses: [],              // ← always empty
};
```

**Fix mapping:**
```typescript
const raw = await res.json() as {
  route?: Record<string, unknown>;
  plans?: Record<string, unknown>[];
  blocks?: VehicleBlockRow[];
};
// Guard degraded
if (isDegradedResponse(raw)) { setPlanError('Orchestrator offline...'); return; }

const plans = (raw.plans ?? []).map(p => p as PlanSummary);
const publishedPlan = plans.find(p => p.status === 'PUBLISHED') ?? plans[0] ?? null;
const draftPlan = plans.find(p => p.status === 'DRAFT') ?? null;

const data: PlanningDetailResponse = {
  directionPlan: null,
  dispatchPlan: publishedPlan,
  draftPlan,
  stops: [],       // Not returned by this endpoint — show placeholder
  blocks: (raw.blocks ?? []) as VehicleBlockRow[],
  trips: [],       // Not returned — show placeholder
  assignedBuses: [],
  reserveBuses: [],
};
```

The key change: treat missing sections as "not available from this endpoint" and show a placeholder, not an infinite loading state. The `DispatchPlanEntity` Jackson serializes with camelCase by default (Spring Boot's Jackson config uses camelCase), so `scheduledHeadwaySec`, `layoverMin`, `serviceStart`, `serviceEnd`, `targetFleetCount`, `notes` fields map directly to `PlanSummary`.

### 3. `handlePublishPlan` — Remove body, add APPROVED guard

**Current (broken):**
```typescript
const res = await authFetch(
  `/api/v1/planning/plans/${planId}/publish`,
  {
    method: 'POST',
    body: JSON.stringify({ routeId: selectedRouteId }),  // ← controller ignores this body
  }
);
```

**Fix:**
```typescript
// Gate: plan must be APPROVED
const activePlan = activeDraft ?? publishedPlan;
const targetPlanId = activePlan?.planId;
if (!targetPlanId) return;
if (activePlan?.status !== 'APPROVED') {
  setPlanError('Complete Phase 3 (Assign Blocks & Approve) before publishing.');
  return;
}

const res = await authFetch(
  `/api/v1/planning/plans/${encodeURIComponent(targetPlanId)}/publish`,
  { method: 'POST' }   // ← no body needed, controller reads planId from path
);
```

The Spring `PlanningWorkflowService.publishPlan` reads the plan by `planId` from the path, checks its state machine, and transitions APPROVED → PUBLISHED. If the plan is not APPROVED it throws an `IllegalStateException` which becomes a 400. The front-end gate prevents this.

### 4. `fetchBusHistory` — Add finally block

**Current (broken):**
```typescript
const fetchBusHistory = useCallback(async (busId: string) => {
  setLoadingHistory(true);
  try {
    const res = await authFetch(`/api/v1/fleet/history/${encodeURIComponent(busId)}`);
    if (res.ok) {
      setHistory(await res.json());
    }
    // ← BUG: setLoadingHistory(false) is MISSING here
    // If res.ok is false (503), loading stays true forever
  } catch {
    setHistory([]);
    // ← BUG: setLoadingHistory(false) missing here too
  } finally {
    setLoadingHistory(false);  // ← MISSING, needs to be added
  }
}, []);
```

**Fix**: Add `finally { setLoadingHistory(false) }` and add degraded-mode detection.

### 5. Fleet degraded mode

Add `orchestratorOffline: boolean` state to `FleetPage` (same pattern as PlanningPage after the cpsat-planning-fixes spec). Show an amber banner when `fetchBusesAndDepots` gets a degraded response.

### 6. Plan suggestion card redesign

Replace the current suggestion card (which shows `N×H ≥ 2T+2L` equations and raw solver state) with a clean decision-support card:

```
┌─────────────────────────────────────────────────────────┐
│ ⚡ Optimizer Recommendation           [Discard ×]        │
├─────────────────────────────────────────────────────────┤
│ Headline: "Tighten headway to 6 min — saves ~2 min      │
│            average wait per passenger"                   │
├───────────────┬─────────────────────────────────────────┤
│ Headway       │  8 min  →  6 min  ↓ 2 min  (better)    │
│ Fleet needed  │  4 buses →  5 buses  ↑ 1  ⚠ more buses │
│ Layover       │  6 min  →  7 min   (unchanged)          │
│ Utilization   │  87%                                     │
├─────────────────────────────────────────────────────────┤
│ Why: [rationale text from solver]                        │
├─────────────────────────────────────────────────────────┤
│          [Apply This Plan]  [Discard]                    │
└─────────────────────────────────────────────────────────┘
```

**Data mappings:**
- Headline: computed from `suggestedHeadwayMin` vs current `editHeadwayMin` and estimated wait savings
- Fleet delta: `suggestedFleetCount - editTargetFleet`; amber + `AlertTriangle` if positive, emerald + `CheckCircle2` if negative/zero
- "Apply This Plan" button: sets `editHeadwayMin`, `editLayoverMin`, `editTargetFleet` from suggestion AND immediately calls `handleSaveDraft()` (one-click apply)
- "Discard": calls `setPlanSuggestion(null)`
- Remove: `N×H ≥ 2T+2L` equation block, "Proposed/Current" comparison grid, the 4-box KPI delta row

## Data Models

No new types. All changes are in existing component logic.

**Key field mappings confirmed:**

| Spring field (camelCase) | Front-end field | Lives in |
|--------------------------|-----------------|---------|
| `scheduledHeadwaySec` | `scheduledHeadwaySec` | `DispatchPlanEntity` ✓ |
| `layoverMin` | `layoverMin` | `DispatchPlanEntity` ✓ |
| `serviceStart` | `serviceStart` | `DispatchPlanEntity` ✓ |
| `serviceEnd` | `serviceEnd` | `DispatchPlanEntity` ✓ |
| `targetFleetCount` | `targetFleetCount` | `DispatchPlanEntity` ✓ |
| `minRequiredFleet` | `minRequiredFleet` | `DispatchPlanEntity` ✓ |
| `roundTripCycleMin` | `roundTripCycleMin` | `DispatchPlanEntity` ✓ |
| `planId` | `planId` | `DispatchPlanEntity` ✓ |
| `status` | `status` | `DispatchPlanEntity` ✓ |
| `blockCode` | `blockCode` | `VehicleBlockEntity` ✓ |
| `pullOutTime` | `pullOutTime` | `VehicleBlockEntity` ✓ |
| `pullInTime` | `pullInTime` | `VehicleBlockEntity` ✓ |
| `tripsCount` | `tripsCount` | `VehicleBlockEntity` ✓ |
| `status` | `status` | `VehicleBlockEntity` ✓ |

Spring Boot's default Jackson ObjectMapper serializes JPA entities using getter method names → camelCase. This aligns with what the front-end `PlanSummary` and `VehicleBlockRow` interfaces already declare.

## Error Handling

| Scenario | Current behavior | Fixed behavior |
|----------|-----------------|----------------|
| `fetchDetail` returns degraded | No detection, bad mapping | `isDegradedResponse` check → `planError` banner |
| Publish from non-APPROVED plan | 400 from Spring | Front-end gate with clear error message |
| History request fails | Spinner forever | `finally` block always clears spinner |
| Fleet list returns degraded | Empty roster | Amber offline banner |
| Fleet add returns degraded | Toast error (generic) | Specific "orchestrator offline" message |

## Testing Strategy

These are integration-style behavior fixes. Testing approach per requirement:

**Req 1–3 (Planning data)**: Manual smoke test against Docker stack — open Planning, select a route that has a seeded PUBLISHED plan (from `PlanSeedingService`), verify schedule params populate, verify blocks table shows rows.

**Req 3 (Publish gate)**: Manual — save draft, then try to publish without validating — should see the phase gate error. Then validate, assign blocks (approve), then publish — should succeed.

**Req 4 (History spinner)**: Manual — open Fleet, select any bus, verify history panel shows rows or "No history" message, never spins indefinitely.

**Req 6 (Suggestion card)**: Visual inspection — trigger optimize, verify no equations visible, verify "Apply This Plan" pre-fills parameters and saves draft in one click.

## Correctness Properties

### Property 1: fetchDetail mapping covers all plan states

For every possible `plans` array content (empty, single PUBLISHED, single DRAFT, both present, multiple versions), `fetchDetail` produces a `PlanningDetailResponse` where `dispatchPlan` is the highest-version PUBLISHED plan or the first plan if none is PUBLISHED, and `draftPlan` is the DRAFT plan or null. The result never throws and never leaves the loading state stuck.

**Validates: Requirements 2.1, 2.3**

### Property 2: Publish gate is a total function over plan status

For every value of `currentPhaseStatus` and `activeDraft`, the Publish button is either enabled (status is APPROVED and activeDraft is non-null) or disabled with a specific reason. No status value leaves the button enabled in an invalid state.

**Validates: Requirements 3.1, 3.2**

### Property 3: History loading state terminates

For every possible outcome of `fetchBusHistory` (success, non-ok response, network error, degraded), `loadingHistory` transitions from `true` to `false` exactly once. It never stays `true` after the fetch completes.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4**

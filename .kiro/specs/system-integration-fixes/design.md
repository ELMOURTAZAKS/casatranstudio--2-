# Design Document

## Overview

Five targeted fixes across two layers. The Spring Boot change (Finding 1) is small — one new controller method and one repository method. The frontend changes (Findings 2, 3, 4, 5) are all in existing functions with no new components.

## Architecture

```
Finding 1 — Route list enrichment
  Spring: PlanningController.listRoutes()
    Old: return routeRepository.findAll()   → RouteEntity[]
    New: join routes with latest plans      → { route, latestPlan }[]
  Frontend: fetchOverview() reads latestPlan from each item

Finding 2 — Publish gate status word
  Frontend: handlePublishPlan()
    Old: activePlan?.status !== 'APPROVED'
    New: activePlan?.status !== 'BLOCKED'

Finding 3 — Fleet re-fetch decoupled from snapshot
  Frontend: fetchBusesAndDepots useCallback
    Old: deps = [snapshotBuses, pushNotice]
    New: deps = [pushNotice]
    Live enrichment stays in separate useEffect([snapshotBuses])

Finding 4 — CP-SAT fallback solver opt-in
  Frontend: handleApplyCpSatHolds in LiveNetworkPage
    Add: check data.applyBlockedReason === 'solver_fallback_requires_explicit_opt_in'
    Retry: add forceApplyFallback: true to body

Finding 5 — Phase stepper status vocabulary
  Frontend: phaseSteps array in PlanningPage
    Replace 4 occurrences of 'APPROVED' with 'BLOCKED'
```

## Components and Interfaces

### 1. Spring Boot — Enriched Route List Endpoint

**New repository method** in `DispatchPlanRepository`:
```java
// Find the highest-version plan for each route — one query, no N+1
@Query("SELECT p FROM DispatchPlanEntity p WHERE p.version = " +
       "(SELECT MAX(p2.version) FROM DispatchPlanEntity p2 WHERE p2.routeId = p.routeId)")
List<DispatchPlanEntity> findLatestPerRoute();
```

**Updated controller method**:
```java
@GetMapping("/routes")
public List<Map<String, Object>> listRoutes() {
    List<RouteEntity> routes = routeRepository.findAll();
    Map<String, DispatchPlanEntity> latestByRouteId = planRepository.findLatestPerRoute()
        .stream()
        .collect(Collectors.toMap(DispatchPlanEntity::getRouteId, p -> p, (a, b) -> a));
    return routes.stream().map(route -> {
        Map<String, Object> item = new LinkedHashMap<>();
        item.put("route", route);
        DispatchPlanEntity plan = latestByRouteId.get(route.getRouteId());
        item.put("latestPlan", plan != null ? PlanningWorkflowService.planView(plan) : null);
        return item;
    }).toList();
}
```

**Why not a JPQL JOIN**: `RouteEntity` and `DispatchPlanEntity` are not joined by a JPA relationship (by design — plans are loosely coupled to routes by `routeId` string). The `findLatestPerRoute()` JPQL subquery is the correct N+1-free approach without adding a JPA relationship.

### 2. Frontend — `fetchOverview` reads `latestPlan`

The response shape changes from `RouteEntity[]` to `{ route: RouteEntity, latestPlan: PlanSummary | null }[]`.

```typescript
const fetchOverview = useCallback(async () => {
  setLoading(true);
  try {
    const res = await authFetch('/api/v1/planning/routes');
    if (res.ok) {
      const raw = (await res.json()) as Array<{
        route: Record<string, unknown>;
        latestPlan: Record<string, unknown> | null;
      }>;
      if (isDegradedResponse(raw)) { setOrchestratorOffline(true); return; }
      setOrchestratorOffline(false);

      const data: PlanningRouteOverview[] = raw.map((item) => {
        const r = item.route;
        const p = item.latestPlan as PlanSummary | null;
        return {
          routeId:          String(r.routeId ?? ''),
          shortName:        String(r.shortName ?? ''),
          longName:         String(r.longName ?? ''),
          color:            String(r.color ?? '#94A3B8'),
          baseSpeedKmh:     Number(r.baseSpeedKmh ?? 22),
          totalLengthMeters: Number(r.totalLengthMeters ?? 0),
          stopsCount:       Number(r.stopsCount ?? 0),
          activeBusesCount: 0,            // enriched from live snapshot
          tripsCount:       0,
          plan:    p?.status === 'PUBLISHED' ? p : null,
          draftPlan: p && p.status !== 'PUBLISHED' && p.status !== 'ARCHIVED' ? p : null,
          directions: [],
        };
      });
      setRoutes(data);
      setSelectedRouteId((prev) => prev || data[0]?.routeId || '');
    }
  } finally {
    setLoading(false);
  }
}, []);
```

This fills `r.plan` and `r.draftPlan` correctly from the single returned `latestPlan`. The route card's `r.plan?.scheduledHeadwaySec`, `r.plan?.targetFleetCount`, and `r.draftPlan?.status` will now show real data.

### 3. Frontend — Publish gate fix

**Current (broken):**
```typescript
if (activePlan?.status !== 'APPROVED') { setPlanError('...'); return; }
```

**Fixed:**
```typescript
const nonPublishableStatuses = ['DRAFT', 'VALIDATED'];
if (nonPublishableStatuses.includes(activePlan?.status ?? '')) {
  setPlanError(
    `Complete Phase 3 (Assign Blocks) first. Current status: ${activePlan?.status ?? 'no plan'}`
  );
  return;
}
```

This allows publish from `BLOCKED` (Phase 3 complete), and also from `PUBLISHED` (re-publish path: creating a new DRAFT after a PUBLISHED plan is archived by Spring during re-draft). The old code that checked `!== 'APPROVED'` blocked both.

**Updated publish button disabled condition:**
```typescript
disabled={
  busyAction !== null ||
  (!activeDraft && currentPhaseStatus === 'PUBLISHED') ||
  (activeDraft !== null && ['DRAFT', 'VALIDATED'].includes(activeDraft.status))
}
```

### 4. Frontend — Phase stepper BLOCKED fix

Replace every `'APPROVED'` in the `phaseSteps` array with `'BLOCKED'`. Four occurrences:

```typescript
// Phase 1 done condition
['VALIDATED', 'BLOCKED', 'PUBLISHED'].includes(currentPhaseStatus) && Boolean(activeDraft)

// Phase 2 done condition
['BLOCKED', 'PUBLISHED'].includes(currentPhaseStatus) && Boolean(activeDraft)

// Phase 3 active condition
currentPhaseStatus === 'BLOCKED'

// Phase 3 done condition
currentPhaseStatus === 'PUBLISHED' && !activeDraft
```

Also update `PhaseStepTracker` logic for phase status derivation.

### 5. Frontend — Fleet snapshot decoupling

**Current (broken) `fetchBusesAndDepots`:**
```typescript
const fetchBusesAndDepots = useCallback(async () => {
  // ... uses snapshotBuses for mergeFleetLiveFields
}, [snapshotBuses, pushNotice]);  // ← snapshotBuses changes every 500ms
```

**Fixed — split into two concerns:**
```typescript
// 1. API fetch — no snapshot dependency
const fetchBusesAndDepots = useCallback(async () => {
  setLoading(true);
  try {
    const [busesRes, depotsRes] = await Promise.all([...]);
    if (busesRes.ok) {
      const data = (await busesRes.json()) as FleetBusRow[];
      if (isDegradedResponse(data)) { setOrchestratorOffline(true); return; }
      setOrchestratorOffline(false);
      setBuses(data);  // ← store raw data WITHOUT live enrichment
      setSelectedRowBusId((prev) => prev ?? (data[0]?.busId ?? null));
    }
    // ... depots
  } finally {
    setLoading(false);
  }
}, [pushNotice]);  // ← no snapshotBuses

// 2. Live enrichment — runs on snapshot change without API call
useEffect(() => {
  if (snapshotBuses.length === 0) return;
  setBuses((prev) => mergeFleetLiveFields(prev, snapshotBuses));
}, [snapshotBuses]);  // ← this effect already exists, now it's the ONLY place that uses snapshotBuses
```

This separates "fetch from API" from "apply live overlay". The API fetch happens once on mount and on explicit refresh. The live overlay updates every 500ms without an API call.

### 6. Frontend — CP-SAT fallback opt-in

In `handleApplyCpSatHolds` in `LiveNetworkPage.tsx`, after checking `!res.ok` and before the final success return, add:

```typescript
// Check for fallback-blocked response
const typedData = data as {
  applied?: boolean;
  applyBlockedReason?: string;
  applyOptInFlag?: string;
};
if (!typedData.applied && typedData.applyBlockedReason === 'solver_fallback_requires_explicit_opt_in') {
  // Retry with fallback opt-in
  const retryRes = await authFetch('/api/v1/dispatch/optimize', {
    method: 'POST',
    body: JSON.stringify({
      ...(routeScope !== 'ALL' && { routeId: routeScope }),
      maxHoldSec: maxHoldCap,
      apply: true,
      forceApplyFallback: true,
      buses: liveBuses,
    }),
  });
  const retryData = await retryRes.json();
  if ((retryData as { applied?: boolean }).applied === true) {
    await refreshSnapshot();
    return { applied: true };
  }
  return {
    applied: false,
    reason: 'error',
    message: 'Solver used fallback mode — holds could not be applied. The ML service may be offline.',
  };
}
```

## Data Models

No new TypeScript interfaces needed. The `PlanningRouteOverview` interface already has `plan: PlanSummary | null` and `draftPlan: PlanSummary | null` — those fields will now be populated from the enriched response.

The Spring response shape change (`{ route, latestPlan }[]` instead of `RouteEntity[]`) requires updating the `fetchOverview` type cast only.

## Error Handling

| Scenario | Before | After |
|----------|--------|-------|
| Route list loads — plans always null | Plans never shown | Plans shown from seeded data |
| Publish from BLOCKED plan | Blocked by front-end (wrong gate) | Allowed, hits Spring correctly |
| Publish from DRAFT plan | Blocked (but wrong reason) | Blocked with correct message |
| Phase stepper after Phase 3 | Steps 1+2 pending (wrong) | Steps 1+2 done, Step 3 active |
| Fleet page with running sim | Re-fetches API 120x/min | API fetched once, live overlay only |
| CP-SAT apply with ML offline | "Orchestrator did not confirm" | Retries with fallback, or clear error |

## Testing Strategy

**Finding 1 (route list)**: Open Planning page while Docker stack is running. Each route in the left list must show a plan status badge. L05, L07 etc. should all show "PUBLISHED" (from seeded plans). No route should show empty headway.

**Finding 2+3 (publish gate + stepper)**: Select any route → Save Draft → verify stepper shows Phase 1 active. Click Validate → verify Phase 1 done, Phase 2 active. Click Assign Blocks → verify Phase 2 done, Phase 3 active. Publish button should now be enabled. Click Publish → should succeed.

**Finding 3 (fleet glitch)**: Open Fleet page. Open browser DevTools Network tab. Verify no `/api/v1/fleet/buses` requests appear after the initial page load while the simulation is running.

**Finding 4 (CP-SAT fallback)**: Stop the ML service container (`docker compose stop ml_service`). Open CP-SAT modal, click Apply. The holds should still apply using the fallback solver.

## Correctness Properties

### Property 1: Route overview mapping is total

For every item in the enriched route list response (whether `latestPlan` is null, PUBLISHED, DRAFT, VALIDATED, BLOCKED, or ARCHIVED), `fetchOverview` produces a valid `PlanningRouteOverview` with no thrown errors. When `latestPlan` is null, `plan` and `draftPlan` are both null. When `latestPlan.status === 'PUBLISHED'`, `plan` is set and `draftPlan` is null.

**Validates: Requirements 1.3, 1.4, 1.5**

### Property 2: Publish gate is total over all status values

For every possible `activePlan.status` value, the publish gate produces exactly one outcome: allow (BLOCKED), block-with-message (DRAFT, VALIDATED), or block-already-published (PUBLISHED with no activeDraft). No status value leaves the button in an ambiguous state.

**Validates: Requirements 2.1, 2.2, 2.3**

### Property 3: Fleet fetch rate is O(1) with respect to snapshot ticks

The number of API calls to `GET /api/v1/fleet/buses` per unit time is bounded by explicit user actions (refresh, commission, assign) and NOT by the WebSocket snapshot rate. With a live simulation running, zero additional API calls are made after the initial load.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4**

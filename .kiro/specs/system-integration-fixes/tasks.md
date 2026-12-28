# Implementation Plan

## Overview

Five fixes across two layers. Tasks 1–2 are Spring Boot (Java). Tasks 3–7 are frontend (TypeScript/React). All changes are surgical — no new components, no refactors. Each task maps to exactly one finding from the audit.

**Files changed:**
- `backend-spring/src/main/java/com/casabus/orchestrator/repository/jpa/DispatchPlanRepository.java`
- `backend-spring/src/main/java/com/casabus/orchestrator/controller/PlanningController.java`
- `src/pages/PlanningPage.tsx`
- `src/pages/FleetPage.tsx`
- `src/pages/LiveNetworkPage.tsx`

## Tasks

- [x] 1. Add `findLatestPerRoute()` to `DispatchPlanRepository`
  - 1.1 Open `backend-spring/src/main/java/com/casabus/orchestrator/repository/jpa/DispatchPlanRepository.java`.
  - 1.2 Add a JPQL query method that returns the highest-version plan per route in a single query:
    ```java
    @Query("SELECT p FROM DispatchPlanEntity p WHERE p.version = " +
           "(SELECT MAX(p2.version) FROM DispatchPlanEntity p2 WHERE p2.routeId = p.routeId)")
    List<DispatchPlanEntity> findLatestPerRoute();
    ```
  - 1.3 Add `import org.springframework.data.jpa.repository.Query;` to the imports if not already present.
  - _Requirements: 1.1_

- [x] 2. Update `listRoutes()` in `PlanningController` to return enriched route+plan data
  - 2.1 Open `backend-spring/src/main/java/com/casabus/orchestrator/controller/PlanningController.java`.
  - 2.2 Change the return type of `listRoutes()` from `List<RouteEntity>` to `List<Map<String, Object>>`.
  - 2.3 Rewrite the method body:
    ```java
    @GetMapping("/routes")
    public List<Map<String, Object>> listRoutes() {
        List<RouteEntity> routes = routeRepository.findAll();
        Map<String, DispatchPlanEntity> latestByRouteId = planRepository.findLatestPerRoute()
                .stream()
                .collect(Collectors.toMap(
                        DispatchPlanEntity::getRouteId,
                        p -> p,
                        (a, b) -> a));
        return routes.stream().map(route -> {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("route", route);
            DispatchPlanEntity plan = latestByRouteId.get(route.getRouteId());
            item.put("latestPlan", plan != null ? PlanningWorkflowService.planView(plan) : null);
            return item;
        }).toList();
    }
    ```
  - 2.4 Add `import java.util.stream.Collectors;` to the imports if not already present. `LinkedHashMap`, `Map`, `List` should already be imported.
  - 2.5 Verify the file compiles: run `cd backend-spring && ./mvnw compile -q 2>&1 | tail -20` and report any errors.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [x] 3. Update `fetchOverview` in `PlanningPage.tsx` to read the enriched response
  - 3.1 Open `PlanningPage.tsx`. Find `fetchOverview`.
  - 3.2 Change the type cast on `raw` from `Record<string, unknown>[]` to:
    ```typescript
    Array<{ route: Record<string, unknown>; latestPlan: Record<string, unknown> | null }>
    ```
  - 3.3 Update the `isDegradedResponse` check — `raw` is now an array of objects; check the first element or the array itself. Since `isDegradedResponse` checks for `{ degraded: true }` on the top-level value, and the new response is an array, this check will correctly return `false` (arrays are not degraded objects). The degraded case is already handled by `!res.ok` for 503. Keep the check as-is and confirm it doesn't interfere.
  - 3.4 Change the `data` mapping to read from `item.route` and `item.latestPlan`:
    ```typescript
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
        activeBusesCount: 0,
        tripsCount:       0,
        plan:    p?.status === 'PUBLISHED' ? p : null,
        draftPlan: p != null && p.status !== 'PUBLISHED' && p.status !== 'ARCHIVED' ? p : null,
        directions: [],
      };
    });
    ```
  - 3.5 Run `npx tsc --noEmit 2>&1 | grep "PlanningPage"` and fix any errors.
  - _Requirements: 1.2, 1.3, 1.4, 1.5_

- [x] 4. Fix publish gate and phase stepper to use `BLOCKED` instead of `APPROVED`
  - 4.1 In `handlePublishPlan`, find the APPROVED gate added by the previous spec:
    ```typescript
    if (activePlan?.status !== 'APPROVED') {
    ```
    Replace it with:
    ```typescript
    const nonPublishableStatuses = ['DRAFT', 'VALIDATED'];
    if (nonPublishableStatuses.includes(activePlan?.status ?? '')) {
      setPlanError(
        `Complete Phase 3 (Assign Blocks) first. Current plan status: ${activePlan?.status ?? 'no plan'}.`
      );
      return;
    }
    ```
  - 4.2 Find the Publish button's `disabled` condition. Replace `activeDraft.status !== 'APPROVED'` with `['DRAFT', 'VALIDATED'].includes(activeDraft.status)`:
    ```typescript
    disabled={
      busyAction !== null ||
      (!activeDraft && currentPhaseStatus === 'PUBLISHED') ||
      (activeDraft !== null && ['DRAFT', 'VALIDATED'].includes(activeDraft.status))
    }
    ```
  - 4.3 Find the Publish button's `title` attribute. Update it:
    ```typescript
    title={
      activeDraft !== null && ['DRAFT', 'VALIDATED'].includes(activeDraft.status)
        ? `Complete Phase 3 first (current: ${activeDraft.status})`
        : !activeDraft && currentPhaseStatus === 'PUBLISHED'
        ? 'No draft to publish.'
        : undefined
    }
    ```
  - 4.4 Find the `phaseSteps` array. Replace every occurrence of `'APPROVED'` with `'BLOCKED'`. There are exactly 4 occurrences:
    - Phase 1 "done": `['VALIDATED', 'APPROVED', 'PUBLISHED']` → `['VALIDATED', 'BLOCKED', 'PUBLISHED']`
    - Phase 2 "done": `['APPROVED', 'PUBLISHED']` → `['BLOCKED', 'PUBLISHED']`
    - Phase 3 "active": `currentPhaseStatus === 'APPROVED'` → `currentPhaseStatus === 'BLOCKED'`
    - Phase 3 "done": already `currentPhaseStatus === 'PUBLISHED'` — confirm this is not 'APPROVED', no change needed
  - 4.5 Run `npx tsc --noEmit 2>&1 | grep "PlanningPage"` and fix any errors.
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 3.5_

- [x] 5. Decouple fleet API fetch from snapshot updates in `FleetPage.tsx`
  - 5.1 Open `FleetPage.tsx`. Find `fetchBusesAndDepots`. Read its `useCallback` dependency array.
  - 5.2 Remove `snapshotBuses` from the dependency array. Change `[snapshotBuses, pushNotice]` to `[pushNotice]`.
  - 5.3 Inside `fetchBusesAndDepots`, remove the call to `mergeFleetLiveFields` — set `setBuses(data)` with the raw API data, without merging snapshot fields. The snapshot-based enrichment already happens in the separate `useEffect` below.
  - 5.4 Verify that the existing second `useEffect` (the one that calls `setBuses(prev => mergeFleetLiveFields(prev, snapshotBuses))`) is still present and unchanged. That effect is what keeps live fields updated without triggering an API call.
  - 5.5 In `handleCommissionBus`, after `setBuses((prev) => [newBusRow, ...prev])`, the call to `refreshSnapshot()` should remain. But `fetchBusesAndDepots()` should NOT be called here — the new bus is already prepended to the local state. Remove the `fetchBusesAndDepots()` call from commission success if it exists, OR keep it — but do NOT remove `refreshSnapshot()`.
  - 5.6 Run `npx tsc --noEmit 2>&1 | grep "FleetPage"` and confirm no errors from this change.
  - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 6. Add CP-SAT fallback opt-in retry in `LiveNetworkPage.tsx`
  - 6.1 Open `LiveNetworkPage.tsx`. Find `handleApplyCpSatHolds`. Read the section after `const data = await res.json()`.
  - 6.2 After the `isDegradedResponse(data)` check and before `if (!res.ok)`, add the fallback-blocked check:
    ```typescript
    // Handle fallback solver block — retry with explicit opt-in
    const typedData = data as { applied?: boolean; applyBlockedReason?: string };
    if (!typedData.applied && typedData.applyBlockedReason === 'solver_fallback_requires_explicit_opt_in') {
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
  - 6.3 Note: `liveBuses` is the array built earlier in the same function — it is in scope at this point.
  - 6.4 Run `npx tsc --noEmit 2>&1 | grep "LiveNetworkPage"` and fix any errors.
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 7. Build the Spring Boot backend and verify compilation
  - 7.1 Run `cd "/home/zikom/Downloads/casatranstudio (2)/backend-spring" && ./mvnw compile -q 2>&1`.
  - 7.2 If compile errors exist, fix them in `PlanningController.java` and `DispatchPlanRepository.java`.
  - 7.3 Run the frontend build: `cd "/home/zikom/Downloads/casatranstudio (2)" && npm run build 2>&1 | tail -10`.
  - 7.4 Report the final compile status of both.
  - _Requirements: (all — verification)_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "4", "5", "6"] },
    { "id": 1, "tasks": ["2", "3"] },
    { "id": 2, "tasks": ["7"] }
  ]
}
```

## Notes

- Task 1 must complete before Task 2 — the controller uses `planRepository.findLatestPerRoute()`.
- Tasks 3 and 2 are independent of each other but Task 3 consumes the new endpoint Task 2 creates. Run them in the same wave; they don't share files.
- Task 4 is fully independent of Tasks 1–3. It only touches `PlanningPage.tsx` and fixes status strings.
- Task 5 is fully independent. It only touches `FleetPage.tsx`.
- Task 6 is fully independent. It only touches `LiveNetworkPage.tsx`.
- After Task 7 confirms both compile cleanly, the Docker stack needs to be rebuilt: `docker compose build backend_spring && docker compose up -d backend_spring` to pick up the Spring Boot change.
- The `findLatestPerRoute` JPQL query uses `p.routeId` which maps to the `route_id` column. This field has no JPA `@Column(name=...)` on the `DispatchPlanEntity` — confirm it uses field name `routeId` matching the Java property directly (JPA default: field name maps to `routeId` column if no `@Column`). Check `DispatchPlanEntity.java` for the `routeId` field definition before writing the JPQL.

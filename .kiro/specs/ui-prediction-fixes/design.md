# Design Document

## Overview

Seven targeted fixes across the React frontend and Spring Boot backend of Casatran Studio. All changes are surgical: no new npm dependencies, no new screens, and no backend API changes. The frontend work is concentrated in `BusInspectorDrawer.tsx`, `AppShell.tsx`, `App.tsx`, `ReportsPage.tsx` (replaced), `NotificationsPage.tsx`, and `AdminPage.tsx`. The backend work is a single new `ApplicationRunner` service.

## Architecture

### Component Map

```
Frontend (src/)
├── components/
│   ├── BusInspectorDrawer.tsx   ← Fix 1,2,3,7: ETA formatting + label + roadmap cleanup
│   └── layout/
│       └── AppShell.tsx         ← Fix 4: remove Dashboard nav entries
├── pages/
│   ├── App.tsx                  ← Fix 4: remove /dashboard route
│   ├── ReportsPage.tsx          ← Fix 5: replace with NetworkSummaryPage content
│   ├── NotificationsPage.tsx    ← Fix 6: add max-h-64 overflow-y-auto to lists
│   ├── AdminPage.tsx            ← Fix 6: add max-h-64 overflow-y-auto to lists
│   └── NetworkHealthDashboardPage.tsx  ← Fix 4: file can remain but is unreachable

Backend (backend-spring/src/main/java/com/casabus/orchestrator/)
└── service/
    └── AdminUserSeedingService.java   ← Fix 7: new ApplicationRunner
```

## Component Designs

### Fix 1 & 7: ETA Formatting in BusInspectorDrawer

`formatSec` is already correctly defined in `BusInspectorDrawer.tsx`:

```typescript
export function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m === 0) return `${rem}s`;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}
```

The bug is that the two quick-summary cards and the upcoming-stop rows display ETA values directly with `formatSec` already applied — but the roadmap upcoming-stop ETA label reads `in {formatSec(st.mlEtaSec)}`, which is correct. The actual defect is that the fleet list row (no-selection view) calls `formatSec(bus.predictions.nextStopEtaSec)` correctly already. The quick-summary cards do call `formatSec` but the display text is `{formatSec(pred.nextStopEtaSec)}` — these are already correct.

After careful reading of the file, the two confirmed display bugs are:
1. The quick-summary "Next stop" card renders `{formatSec(pred.nextStopEtaSec)}` correctly but the CI90 line reads `±{pred.nextStopCi90Sec}s` — a raw seconds number, never formatted.
2. The upcoming stop CI90 annotation reads `±{st.ci90Sec}s` — a raw seconds number.

**Fix plan for CI90 display**:
- In the quick-summary card: format the CI90 with `formatSec` and suppress it when it exceeds the ETA.
- In each upcoming stop row: suppress CI90 when `st.ci90Sec > st.mlEtaSec`; otherwise display `±${formatSec(st.ci90Sec)}`.

**Fix plan for fleet list row**:
- The fleet list ETA is already `formatSec(bus.predictions.nextStopEtaSec)` — confirm and leave as-is.

### Fix 2: Bunching Probability Label

In the selected-bus header status badge, change the right-side label from:
```tsx
{pred.bunchingProbability}% bunch risk
```
to:
```tsx
{pred.bunchingProbability}% bunching probability
```

### Fix 3: Remove Boarded/Alighted from Stop Roadmap

Each passed-stop row currently renders two lines:
1. `Arr: HH:MM:SS · Dep: HH:MM:SS · Dwell: Xs` (keep)
2. `+N boarded / −N alighted` (remove)

The alighting estimate `Math.round(2 + (selectedBus.capacity * 0.19))` is a fixed approximation unrelated to actual load. Remove the second line entirely. Keep the JSX structure for the first line and the delay badge unchanged.

```tsx
// BEFORE (passed-stop dwell sub-line):
<>
  <span>Arr: ... · Dep: ... · Dwell: {dwellSec}s</span>
  <span className="text-slate-400"> · +{pass.boardingPax} boarded / −{alightingPax} alighted</span>
</>

// AFTER:
<span>Arr: ... · Dep: ... · Dwell: {dwellSec}s</span>
```

The IIFE that computed `alightingPax` and `deptTime` can be simplified since `alightingPax` is no longer needed.

### Fix 4: Remove Dashboard from Navigation and Routes

**AppShell.tsx** — remove the `{ to: '/dashboard', label: 'Dashboard' }` entry from both `TOP_HEADER_ROUTES` and `MOBILE_HEADER_ROUTES`.

**App.tsx** — remove:
```tsx
import { NetworkHealthDashboardPage } from './pages/NetworkHealthDashboardPage';
...
<Route path="/dashboard" element={<NetworkHealthDashboardPage />} />
```

Since the catch-all `<Route path="*" element={<Navigate to="/live" replace />} />` already exists, navigating to `/dashboard` after the route is removed automatically redirects to `/live`.

The file `NetworkHealthDashboardPage.tsx` is left in place to avoid breaking any git history, but it becomes unreachable.

### Fix 5: Replace ReportsPage with NetworkSummaryPage

Replace the content of `ReportsPage.tsx` entirely. The file path and export name stay the same so `App.tsx` needs no change. The component is renamed to `NetworkSummaryPage` only in comments; the exported symbol stays `ReportsPage`.

**New layout:**

```
NetworkSummaryPage
├── Header: "Network Summary" title + Refresh button
├── Card 1: Top 5 Worst Lines (by headway CV descending)
│   └── Table: Line | Headway CV | On-Time % | Added Wait | Bunched
├── Card 2: Last 10 Simulation Runs
│   └── Table: Time | Scenario | Demand | Buses | Bunched | On-Time | CV
└── Card 3: Holding Events by Mode
    └── Mode breakdown bars (count + avg duration per mode)
```

**Data sources:**
- Top 5 lines: `snapshot.routePerformance`, filtered to top 5 by `headwayCV` descending (from `useTransit`).
- Last 10 runs: `GET /api/v1/telemetry/runs` via `authFetch`, take `.slice(0, 10)`.
- Holdings summary: `GET /api/v1/telemetry/holdings` via `authFetch`, group by `policyMode`.

No trend chart, no `runHistory`, no `SplineAreaChart` import.

**Sorting utility** (TypeScript, inline):
```typescript
const top5Lines = useMemo(() => {
  if (!snapshot?.routePerformance) return [];
  return [...snapshot.routePerformance]
    .sort((a, b) => b.headwayCV - a.headwayCV)
    .slice(0, 5);
}, [snapshot]);
```

### Fix 6: Scrollable Max-Height on Long Lists

Apply `max-h-64 overflow-y-auto` to the scroll-wrapper `div` of each list. The `max-h-64` Tailwind class equals `max-height: 16rem` (256px), which comfortably shows ~5 rows at typical row heights.

**NotificationsPage.tsx** changes:
- Holdings list wrapper: add `max-h-64 overflow-y-auto` (already has `divide-y divide-slate-50`; wrap the existing inner `div` or replace the outer `div`'s classes).
- Audit log list wrapper: same.
- Simulation runs table: wrap the `<div className="overflow-x-auto">` with an additional `max-h-64 overflow-y-auto`.

**AdminPage.tsx** changes:
- Users table wrapper (`<div className="overflow-x-auto">`): add `max-h-64 overflow-y-auto`.
- Depots list wrapper: add `max-h-64 overflow-y-auto` to the `divide-y divide-slate-100` div.
- Audit log list wrapper: add `max-h-64 overflow-y-auto`.

### Fix 7: AdminUserSeedingService (Spring Boot)

Pattern follows the existing `DepotSeedingService` exactly.

```java
package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.time.Instant;

@Component
public class AdminUserSeedingService implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(AdminUserSeedingService.class);

    private final UserRepository userRepository;

    public AdminUserSeedingService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    @Override
    public void run(ApplicationArguments args) {
        long adminCount = userRepository.findAll()
                .stream()
                .filter(u -> "ADMIN".equals(u.getRole()))
                .count();
        if (adminCount > 0) {
            log.info("Admin user already exists ({} ADMIN row(s)) — skipping seed", adminCount);
            return;
        }
        UserEntity admin = new UserEntity();
        admin.setUid("ADMIN_SEED_001");
        admin.setEmail("admin@casabus.ma");
        admin.setDisplayName("Admin User");
        admin.setRole("ADMIN");
        admin.setAssignedDepotId(null);
        admin.setCreatedAt(Instant.now());
        admin.setLastLoginAt(Instant.now());
        userRepository.save(admin);
        log.info("Seeded admin user admin@casabus.ma (uid=ADMIN_SEED_001) into the users table");
    }
}
```

**Note on `UserRepository`**: The existing `UserRepository` only provides `findByUid` and `findAllByOrderByLastLoginAtDesc`. The seeder uses `findAll()` inherited from `JpaRepository` to count ADMIN rows. Alternatively, a `existsByRole(String role)` derived query can be added to `UserRepository` to avoid loading all users. The derived-query approach is preferred for performance if the users table is large.

Add to `UserRepository`:
```java
boolean existsByRole(String role);
```

This avoids loading all rows and is O(1) in the database.

## Components and Interfaces

### BusInspectorDrawer (modified)

**File**: `src/components/BusInspectorDrawer.tsx`

Exports:
- `formatSec(sec: number): string` — unchanged; formats seconds as "Xm Ys" or "Ys".
- `formatClockTime(baseSec: number, offsetSec: number): string` — unchanged.
- `BusInspectorDrawer: React.FC<BusInspectorDrawerProps>` — modified for fixes 1, 2, 3.

Changes inside the component:
- Quick-summary cards: wrap `ci90` values with `formatSec`; suppress when `ci90 > eta`.
- Status badge: change `bunch risk` → `bunching probability`.
- Passed-stop dwell sub-line: remove the `+N boarded / −N alighted` span.
- Upcoming stop CI90 annotation: suppress when `ci90 > mlEtaSec`; format with `formatSec` otherwise.

### AppShell (modified)

**File**: `src/components/layout/AppShell.tsx`

Change: remove `{ to: '/dashboard', label: 'Dashboard' }` from both `TOP_HEADER_ROUTES` and `MOBILE_HEADER_ROUTES` arrays.

### App (modified)

**File**: `src/App.tsx`

Change: remove the `<Route path="/dashboard" element={<NetworkHealthDashboardPage />} />` line and the `import { NetworkHealthDashboardPage }` import. The existing catch-all redirect handles unknown paths.

### ReportsPage (replaced)

**File**: `src/pages/ReportsPage.tsx`

The file is rewritten. The exported symbol `ReportsPage` is preserved so `App.tsx` requires no change. The new component (conceptually "NetworkSummaryPage") contains three cards using the existing design system (`rounded-xl border border-slate-200 bg-white`) and no new imports beyond those already available.

### NotificationsPage (modified)

**File**: `src/pages/NotificationsPage.tsx`

Changes: add `max-h-64 overflow-y-auto` CSS classes to the scroll-container `div` wrapping the holdings list, the audit log list, and the simulation runs table body.

### AdminPage (modified)

**File**: `src/pages/AdminPage.tsx`

Changes: add `max-h-64 overflow-y-auto` to the scroll-container `div` wrapping the users table, the depots list, and the audit log list.

### AdminUserSeedingService (new)

**File**: `backend-spring/src/main/java/com/casabus/orchestrator/service/AdminUserSeedingService.java`

Implements `ApplicationRunner`. Injected dependency: `UserRepository`.

### UserRepository (modified)

**File**: `backend-spring/src/main/java/com/casabus/orchestrator/repository/jpa/UserRepository.java`

Add derived query method:
```java
boolean existsByRole(String role);
```

## Data Models

No new data models. All fields used by the fixes are already present in existing types:

- `BatchPredictionBus.segment_eta_sec`, `terminal_eta_sec` — existing
- `SimulatedBus.predictions.nextStopEtaSec`, `terminusEtaSec`, `nextStopCi90Sec`, `terminusCi90Sec`, `bunchingProbability`, `upcomingStops[].mlEtaSec`, `upcomingStops[].ci90Sec` — existing
- `StopPassage.boardingPax`, `actualSimTimeSec`, `delaySec`, `sequence`, `stopName` — existing
- `UserEntity` fields — existing

## Error Handling

- **Fetch failures in NetworkSummaryPage**: use the same `try/finally` pattern already in `ReportsPage`. On failure, arrays remain empty and the UI shows "No data yet" empty states.
- **AdminUserSeedingService**: wrap the seed in a try/catch; log the error at WARN level but do not crash the application startup. Startup failure for a missing admin seed is worse than operating without it.

## Testing Strategy

### Unit Tests

- `formatSec`: test boundary values (0s, 59s, 60s, 3599s, 3600s) and confirm output format.
- CI90 suppression logic: test with `ci90 > eta` (should suppress) and `ci90 <= eta` (should show).
- AdminUserSeedingService: mock `UserRepository`, verify no insert when ADMIN exists; verify insert fields when no ADMIN exists.
- NetworkSummaryPage top-5 slice: verify that given 8 routes sorted arbitrarily, only the 5 with highest `headwayCV` appear, in descending order.

### Property Tests

- `formatSec` roundtrip: for any `s` in `[0, 86400]`, the minutes and seconds components parsed from `formatSec(s)` reconstruct `s`.
- CI90 visibility: for any `(eta, ci90)` pair, the display rule is deterministic based solely on the inequality.
- AdminUserSeedingService idempotency: for any users table state with ≥ 1 ADMIN row, the row count is unchanged after running the seeder.

### Integration Tests

- Dashboard route removal: navigate to `/dashboard` and confirm redirect to `/live`.
- NetworkSummaryPage fetch: mock `/api/v1/telemetry/runs` and `/api/v1/telemetry/holdings`; verify rendered table rows.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: formatSec output roundtrip for ETA values

*For any* non-negative integer seconds value `s`, `formatSec(s)` produces a string that, when parsed back as minutes and seconds, equals `s`.

**Validates: Requirements 1.1, 1.2, 1.3, 1.6**

### Property 2: CI90 visibility invariant

*For any* upcoming stop where `ci90Sec > mlEtaSec`, the rendered output for that stop's CI90 annotation is absent; and for any upcoming stop where `ci90Sec <= mlEtaSec`, the rendered CI90 annotation is present and equals `±${formatSec(ci90Sec)}`.

**Validates: Requirements 1.4, 1.5**

### Property 3: Passed-stop rows never contain boarded/alighted text

*For any* stop passage in a bus's `stopPassages` array, the rendered roadmap row for that passage does not contain the substring "boarded" or "alighted".

**Validates: Requirements 3.2**

### Property 4: AdminUserSeedingService idempotency

*For any* initial state of the users table that already contains at least one ADMIN row, running `AdminUserSeedingService.run()` leaves the total row count unchanged.

**Validates: Requirements 7.2**

### Property 5: Admin seed creates exactly one row when no ADMIN exists

*For any* initial state of the users table that contains zero ADMIN rows, running `AdminUserSeedingService.run()` increases the ADMIN row count by exactly one, with the seeded row having the specified field values.

**Validates: Requirements 7.1**

### Property 6: Top-5 worst-line selection is a sublist of sorted routes

*For any* `routePerformance` array, the NetworkSummaryPage renders at most 5 lines, and each rendered line has a headway CV value greater than or equal to the headway CV of any line not rendered.

**Validates: Requirements 5.2**

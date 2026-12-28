# Casatran Studio — Bugs & Improvements Context

> **This document is the living reference for every known bug, root-cause analysis,
> UI/UX problem, and planned fix.  Update it whenever a file is changed.**
> Created: 2026-12-27.

---

## 1. System Architecture Quick Reference

### Runtime topology

```
Browser (React 19 + Vite)
  │
  ├─ /ws          → WebSocket snapshots  → server.ts (Node, :3000)
  ├─ /api/v1/simulation/snapshot         → server.ts (physics simulator)
  ├─ /api/v1/simulation/commands         → server.ts (requireAuth + requireRole)
  │
  └─ ALL other /api/v1/* routes          → Spring Boot Orchestrator (:8080)
       └─ /api/v1/dispatch/optimize      (CP-SAT modal calls this)
       └─ /api/v1/planning/*             (Planning page calls these)
       └─ /api/v1/fleet/*
       └─ /api/v1/incidents/*
       └─ /api/v1/auth/me
       └─ /api/v1/ml/*
       └─ /api/v1/gtfs/*
       └─ /api/v1/telemetry/*
```

**Key fact**: In Preview mode (no Spring Boot running), ALL the above Orchestrator
routes return **HTTP 503** with `{ degraded: true, mock: true, ... }`.  The
Operator Console gets a JSON body with `degraded: true` on every fetch.

### Source files and their roles

| File | Role |
|------|------|
| `server.ts` | Preview Runtime entry point. Physics loop, WebSocket broadcast, 503 stubs for all Orchestrator routes. |
| `src/server/simulator.ts` | `BusNetworkSimulator` class — physics engine, hold/release, TraCI bridge. |
| `src/server/cpsatOptimizer.ts` | `optimizeNetworkHoldings()` — discrete branch-and-bound solver used by the **simulator** in preview mode. NOT called by the UI directly. |
| `src/server/planningOptimizer.ts` | `solvePlanningOptimization()` — discrete planning optimizer (headway/fleet/layover). Used by Spring Boot via node helper or directly. |
| `src/components/CpSatOptimizerModal.tsx` | The CP-SAT modal UI. Calls `POST /api/v1/dispatch/optimize` (Spring route). |
| `src/pages/PlanningPage.tsx` | 4-phase planning workflow. Calls all `/api/v1/planning/*` routes. Includes "Suggest Optimal Plan" which calls `/api/v1/planning/routes/:id/optimize`. |
| `src/hooks/useTransitStream.ts` | WebSocket + HTTP polling; `pushNotice`, `sendCommand`, `applyHold`, `releaseHold`. |
| `src/context/AuthContext.tsx` | Firebase auth + `/api/v1/auth/me` profile fetch. `permissions.canDraftOrPublishPlan` etc. |
| `src/lib/apiConfig.ts` | `apiUrl()` and `wsUrl()` — single source of truth for base URL construction. |
| `src/lib/firebase.ts` | `authFetch()` — attaches Firebase JWT Bearer token to every request. |
| `src/components/layout/AppShell.tsx` | Top nav, notifications panel, source badge. |

---

## 2. Known Bugs — Root Cause & Evidence

### BUG-01 · CP-SAT "Apply Holds" shows white screen

**Where**: `CpSatOptimizerModal.tsx`, `handleApply()` function.

**What happens**: User clicks "Apply N Optimal Holds". The modal calls
`onApplyInSumo(scopeRouteId, holdCapSec)`. That function is defined in the
parent component (LiveNetworkPage or the component that renders the modal) and
calls `POST /api/v1/dispatch/optimize` with `apply: true`. In Preview mode
(no Orchestrator), that endpoint returns HTTP 503 with a JSON body
`{ degraded: true, mock: true }`. The calling code does `res.json()` and then
tries to read `.applied` or `.appliedCount` from the degraded object. Because
neither field exists on the 503 body, `applied` is `undefined` / falsy.

The function returns `false`, which causes `handleApply` to call
`setError('Sign in as Dispatcher or Admin to apply holds in Eclipse SUMO.')`
— but `setApplying(false)` is in a `finally` block, so the modal does not
close.  **The white screen is caused by `onClose()` being called only when
`applied === true`**, but `applied` is `false`. So the modal tries to stay
open while the parent re-renders under the error state, possibly unmounting
the modal container and leaving a blank slate.

**Exact code path**:
```
handleApply()
  → onApplyInSumo(scopeRouteId, holdCapSec)   [parent-provided prop]
     → authFetch POST /api/v1/dispatch/optimize { apply: true }
        → HTTP 503 { degraded: true }
        → res.json() returns { degraded: true }
        → caller reads .applied → undefined → returns false
  → applied === false → setError(...)
  → onClose() NOT called
  → setApplying(false) in finally
  → modal stays open but parent may unmount on error re-render
```

**Secondary cause**: `onApplyInSumo` is likely defined in the parent as a
function that checks `res.ok` before reading `.applied`, but if it throws or
returns a non-boolean falsy value, the same white-screen path is hit.

**Fix needed**:
1. Guard `onApplyInSumo` so it handles 503/degraded gracefully.
2. In `handleApply`, always call `onClose()` on success AND on the specific
   "not signed in" error (instead of leaving the modal open in an error state).
3. Show a proper error message inside the modal when apply fails (do not
   silently leave a broken white screen).

---

### BUG-02 · CP-SAT modal re-runs solver on every parent re-render

**Where**: `CpSatOptimizerModal.tsx`, `useCallback` with `routeIdsKey`.

**What happens**: `runPreviewSolve` is wrapped in `useCallback` keyed on
`routeIdsKey = routes.map(r => r.routeId).join(',')`. When the parent
component (LiveNetworkPage) re-renders for any reason (snapshot tick, state
change), it may pass a new `routes` array reference even though the route IDs
are identical. Because `routeIdsKey` is recalculated inside the callback,
the closure re-computes correctly — but the `useEffect` dependency on
`[runPreviewSolve, scopeRouteId, holdCapSec]` will also fire whenever
`runPreviewSolve` reference changes, even if the key is the same.

**Root cause**: `routeIdsKey` is computed inside the component body on every
render, then used as a dependency inside `useCallback`. React compares the
string values so this should be stable — **the actual bug is that the parent
re-renders with a NEW `routes` array reference on EVERY snapshot tick**,
recalculating `routeIdsKey` to the same string, but React sees the same
string so `useCallback` correctly memoizes. The real stability issue is that
calling `POST /api/v1/dispatch/optimize` for 20 routes × 2 directions = 40
concurrent requests fires every time `scopeRouteId` or `holdCapSec` changes —
including programmatic changes from parent (e.g., closing and reopening the
modal).

**Fix needed**: Debounce the solve trigger. Do not auto-solve on mount if the
modal has a stale cache; require explicit "Re-Solve" for subsequent solves, or
at least add a 500 ms debounce to `useEffect`.

---

### BUG-03 · Planning "Publish to SUMO" returns 503 with no actionable feedback

**Where**: `PlanningPage.tsx`, `handlePublishPlan()`.

**What happens**: `POST /api/v1/planning/plans/:planId/publish` returns HTTP
503 with `{ degraded: true, mock: true }`. The error handler does
`throw new Error(data.error || 'Publish failed.')`. Since `data.error` is
`undefined` on the degraded body, it throws `'Publish failed.'` with no
explanation that the Orchestrator is offline.

**Fix needed**: Detect `data.degraded === true` and show a clear message:
"Orchestrator offline — planning changes require the Spring Boot backend."

---

### BUG-04 · Planning "Suggest Optimal Plan" silently fails in Preview mode

**Where**: `PlanningPage.tsx`, `handleSuggestOptimalPlan()`.

**What happens**: `POST /api/v1/planning/routes/:routeId/optimize` returns
503 degraded. The code does `if (!res.ok) throw new Error(data.error || ...)`.
`data.error` is undefined → throws "Optimization failed." with no mention of
the Orchestrator being offline.

**Fix needed**: Same as BUG-03 — detect `data.degraded` and surface the real
cause.

---

### BUG-05 · Planning conflict error on Publish ("conflict or something")

**Where**: `PlanningPage.tsx`, `handlePublishPlan()`.

**What happens (Orchestrator online)**: When publishing a plan that conflicts
with an already-published plan (e.g., the same `routeId` already has a
`PUBLISHED` status row in Postgres), the Spring controller returns HTTP 409
Conflict. The front-end code catches `!res.ok` and throws
`data.error || 'Publish failed.'`. The Spring error body shape is
`{ error: "Plan already published", status: 409 }` or similar. This message
is then shown via `pushNotice('error', message)`, but it appears as a small
toast — easily missed.

**Fix needed**:
- Display 409 conflict errors prominently inside the Planning panel (inline
  error banner, not just a toast).
- Add a specific 409 guard: "A published plan already exists for this route.
  Archive or retire the existing plan before publishing a new one."

---

### BUG-06 · Planning "Publish" button appears even when no draft exists

**Where**: `PlanningPage.tsx`, phase-action buttons.

**What happens**: The "4. Publish to SUMO" button is always visible and
enabled regardless of whether a draft plan exists. Clicking it when
`targetPlanId` is null or the plan is already PUBLISHED triggers a network
request that will either 503 (preview) or 409 (orchestrator). The early
guard `if (!targetPlanId) return;` prevents the fetch but leaves the button
active, misleading the user.

**Fix needed**: Disable/hide the Publish button when `activeDraft` is null
AND the current plan is already PUBLISHED.

---

### BUG-07 · CP-SAT modal "Apply" button remains enabled with 0 holds

**Where**: `CpSatOptimizerModal.tsx`, the Apply button.

**What happens**: Button is `disabled={loading || applying || holdsRecommended === 0}`.
This is correctly disabled at 0, but when transitioning from a "solving" state
to a result with 0 holds, the button briefly flashes enabled before the
`holdsRecommended` count is computed from results.

**Fix needed**: Ensure the disabled state is computed synchronously from
`results` state without intermediate flashing. Add `holdsRecommended === 0`
check at the state level, not just on the button.

---

### BUG-08 · `onApplyInSumo` prop is not wired in LiveNetworkPage

**Where**: This requires finding where `CpSatOptimizerModal` is instantiated.

**Root cause hypothesis**: The `onApplyInSumo` prop signature is:
```ts
onApplyInSumo: (routeId: string | 'ALL', maxHoldSec: number) => Promise<boolean>
```
This is expected to call the Spring Orchestrator's
`POST /api/v1/dispatch/optimize` with `apply: true`. But in Preview mode
this endpoint is a 503 stub. The parent implementation likely does something
like:
```ts
const res = await authFetch('/api/v1/dispatch/optimize', { body: JSON.stringify({ apply: true, ... }) });
const data = await res.json();
return data.applied === true;
```
The 503 body returns `{ degraded: true }`, so `data.applied` is `undefined`,
which is falsy, so `return false` → the modal shows the "Sign in" error
message even if the user IS signed in.

**Fix needed**: Check `data.degraded === true` specifically and return an
appropriate result or error that the modal can distinguish from "not authorized".

---

## 3. UI/UX Problems — Planning Page

### UI-01 · Planning page shows emoji in route list

**Where**: `PlanningPage.tsx`, route list items.

**What**: `{r.activeBusesCount}🚌` — a bus emoji next to the live bus count.
Also `📋` emoji used elsewhere. These look amateur and inconsistent with
Lucide icons used everywhere else.

**Fix**: Replace all emojis with Lucide icon components (`Bus`, `ClipboardList`, etc.).

---

### UI-02 · 4-phase stepper is flat — no visual progress

**Where**: `PlanningPage.tsx`, the 4-phase grid.

**What**: The phase steps are plain `<div>` cards with text. There is no
connecting line, no step number badge, no "done" checkmark, no "current" ring.
The active/done/idle states are shown via border/bg color only — easily
confused.

**Fix**: Redesign as a proper horizontal step tracker: numbered circles
connected by a line, with ✓ for completed steps, a highlighted ring for
active, and grayed text for future steps.

---

### UI-03 · Planning action buttons are poorly grouped and confusing

**Where**: `PlanningPage.tsx`, the action bar in the schedule parameters section.

**What**: Phase 1 "Save Draft", Phase 2 "Validate & Build Blocks", Phase 4
"Publish to SUMO" are all in a single flex row, visually equal, with no
sequential guidance. Phase 3 "Approve Block Assignments" is in a different
section entirely. The user does not know which button to press next.

**Fix**: Make the action bar phase-aware: only highlight the button for the
current phase. Gray out buttons for phases not yet reached. Add a "→ Next
Step" call-to-action that is contextually correct.

---

### UI-04 · "Suggest Optimal Plan" uses Sparkles emoji-adjacent icon

**Where**: `PlanningPage.tsx`.

**What**: `Sparkles` is overused across the page (3+ instances). The button
that calls the CP-SAT planning optimizer feels generic.

**Fix**: Use `Cpu` (the same icon as the CP-SAT modal) for optimization
actions to establish a consistent visual vocabulary. Reserve `Sparkles` for
AI-inference suggestions.

---

### UI-05 · CP-SAT modal lacks a "No Orchestrator" state

**Where**: `CpSatOptimizerModal.tsx`.

**What**: When the Orchestrator is offline (all API calls return 503 with
`{ degraded: true }`), the modal shows the solver spinner indefinitely or
shows "No solver results yet" — no message tells the user that the backend
is offline.

**Fix**: Detect the 503/degraded response in `runPreviewSolve` and show a
dedicated "Orchestrator offline" state inside the modal body.

---

### UI-06 · Planning page has no inline error area

**Where**: `PlanningPage.tsx`.

**What**: All errors are pushed to the toast/notice stack (`pushNotice`).
Toasts auto-dismiss quickly. A user who clicks "Publish" and gets a 409 will
see a brief error toast then no feedback at all.

**Fix**: Add a persistent `planError` state inside PlanningPage rendered as
an inline red banner at the top of the workspace panel. Clear it on next
successful action.

---

### UI-07 · Planning page route list uses live-bus emoji `🚌`

**Where**: `PlanningPage.tsx`, inside the `liveRouteMap` section of each
route button.

**What**: `{liveRouteMap[r.routeId].busCount}🚌` renders a bus emoji.

**Fix**: Replace with a small Lucide `Bus` icon in an emerald badge, matching
the design system.

---

## 4. Data Flow & State

### STATE-01 · `onApplyInSumo` result is `boolean` but callers treat it as tri-state

The prop returns `Promise<boolean>` but callers need to distinguish:
- `true` — applied successfully
- `false (auth)` — user not authorized
- `false (degraded)` — Orchestrator offline
- `false (error)` — real network/backend error

**Fix**: Change the prop to return `Promise<{ applied: boolean; reason?: string }>` 
so the modal can display contextual error messages.

---

### STATE-02 · Planning page does not detect degraded mode

`fetchOverview()` calls `GET /api/v1/planning/routes` which returns 503 in
Preview. The code checks `if (res.ok)` only — no check for `data.degraded`.
When degraded, `routes` stays empty and the page shows "No routes loaded".

**Fix**: Check `degraded === true` from the response body and show a proper
"Orchestrator offline" banner instead of the empty state.

---

### STATE-03 · `blockAssignments` state is never reset when route changes

**Where**: `PlanningPage.tsx`.

**What**: When the user switches to a different route, `blockAssignments`
retains the previous route's assignments. `fetchDetail` rebuilds from
`raw.blocks`, but only if `res.ok`. In degraded mode `res.ok` is false
so blocks are never refreshed, and stale assignments from the previous route
remain visible.

**Fix**: Reset `blockAssignments` to `{}` at the start of `fetchDetail`,
before the fetch completes.

---

### TRANS-01 · CP-SAT modal fires 40 parallel fetches (20 routes × 2 directions)

**Where**: `CpSatOptimizerModal.tsx`, `runPreviewSolve` with `routeScope === 'ALL'`.

**What**: ALL scope fires `routes.flatMap((r) => DIRECTIONS.map(...))` = up to
40 simultaneous `POST /api/v1/dispatch/optimize` requests. Each hits the
Orchestrator. In production this is fine. In preview (503 stubs) all 40
return immediately, but the network overhead could overwhelm a slow connection.

**Fix**: Batch requests in groups of 5 or rate-limit to avoid overwhelming
the backend.

---

## 5. Architecture Relationships & Dependencies

### How CP-SAT modal connects to the system

```
LiveNetworkPage
  ├─ renders CpSatOptimizerModal (when showCpSatModal === true)
  │     ├─ props.routes          ← from simulator snapshot
  │     ├─ props.selectedRouteId ← from WorkspaceStore
  │     ├─ props.maxHoldSec      ← from snapshot.config.maxHoldSec
  │     ├─ props.onClose         ← sets showCpSatModal = false
  │     ├─ props.onApplyInSumo   ← ASYNC: calls POST /api/v1/dispatch/optimize {apply:true}
  │     └─ props.onSelectBusOnMap← sets WorkspaceStore.selectedBusId
  │
  └─ The modal internally calls POST /api/v1/dispatch/optimize {apply:false}
     for the preview solve (read-only, no Orchestrator mutation)
```

### How Planning page connects to the system

```
PlanningPage
  ├─ fetchOverview()   → GET  /api/v1/planning/routes
  ├─ fetchDetail()     → GET  /api/v1/planning/routes/:id?direction=X
  ├─ fetchStopTimes()  → GET  /api/v1/planning/trips/:id/stop-times
  ├─ handleSuggestOptimalPlan() → POST /api/v1/planning/routes/:id/optimize
  ├─ handleSaveDraft()          → POST /api/v1/planning/routes/:id/draft
  ├─ handleValidateDraft()      → POST /api/v1/planning/plans/:id/validate
  ├─ handleSaveBlockAssignments() → PUT /api/v1/planning/plans/:id/blocks
  ├─ handlePublishPlan()          → POST /api/v1/planning/plans/:id/publish
  └─ handleRestoreDefault()       → POST /api/v1/planning/routes/:id/reset-default

  All of the above return HTTP 503 { degraded: true } in Preview mode.
  None of them check data.degraded — they only check !res.ok.
```

### How `authFetch` works

`authFetch(path, init)`:
1. Waits for Firebase auth state ready.
2. Gets current user's Firebase ID token.
3. Adds `Authorization: Bearer <token>` header.
4. Calls `fetch(apiUrl(path), ...)`.

If no Spring Boot is running, `apiUrl(path)` resolves to same-origin
`server.ts` which returns 503. The JWT is attached but ignored by the 503 stub.

### How `onApplyInSumo` applies holds

Expected flow:
1. Modal calls `onApplyInSumo(routeId, maxHoldSec)`.
2. Parent POSTs `{ routeId, maxHoldSec, apply: true }` to `/api/v1/dispatch/optimize`.
3. Spring Orchestrator runs CP-SAT solver, calls `simulator.applyHold()` via
   MQTT or direct call, returns `{ applied: true, appliedCount: N, decisions: [...] }`.
4. Parent returns `true` from the promise.
5. Modal closes.

In Preview mode, step 2 returns 503 → step 4 returns `false` → modal shows
error message AND does not close → white screen if parent unmounts.

---

## 6. What Changed — Changelog

> Append one entry per change made to any source file.

| Date | File changed | What changed | Bug fixed |
|------|-------------|--------------|-----------|
| 2026-12-27 | `src/lib/degradedResponse.ts` | Created: pure `isDegradedResponse(body)` utility | BUG-01, BUG-03, BUG-04 |
| 2026-12-27 | `src/lib/degradedResponse.test.ts` | Created: 8 vitest tests for `isDegradedResponse` | — |
| 2026-12-27 | `src/components/CpSatOptimizerModal.tsx` | Added `ApplyResult` type; changed `onApplyInSumo` prop to return `ApplyResult`; added `degradedMode` and `applyError` state; added `isDegradedResponse` check in `runPreviewSolve`; rewrote `handleApply` to route by failure reason; added degraded mode card; added `applyError` footer banner; added `triggerSolve` debounce (300 ms) and `AlertTriangle` import; batched ALL-scope requests in groups of 5 | BUG-01, BUG-02, BUG-07, BUG-08 |
| 2026-12-27 | `src/pages/LiveNetworkPage.tsx` | Updated `handleApplyCpSatHolds` to return `Promise<ApplyResult>` with 401/403→not_authorized, 503 degraded→degraded, 200→applied; added `isDegradedResponse` import | BUG-01, BUG-08 |
| 2026-12-27 | `src/pages/PlanningPage.tsx` | Added `planError` inline banner; `orchestratorOffline` state and amber offline banner; `isDegradedResponse` checks in all 6 action handlers; 409 conflict guard in `handlePublishPlan`; `setPlanError(null)` on all success paths; `setBlockAssignments({})` reset at start of `fetchDetail`; phase button gating (Publish+Validate `disabled` conditions); removed 🚌 emoji → Lucide `Bus` icon; `Sparkles` → `Cpu` on optimize buttons; `✓ Feasible` → `Check` icon; `PhaseStepTracker` component replacing flat 4-card grid | BUG-03, BUG-04, BUG-05, BUG-06, STATE-02, STATE-03, UI-01, UI-02, UI-03, UI-04, UI-06, UI-07 |
| 2026-12-27 | `src/pages/PlanningPage.tsx` | Fixed `fetchDetail` response mapping to match Spring's `{ route, plans, blocks }` shape; added degraded check; added `setPlanError(null)` on success; added timetable and stop-times placeholders; fixed `handlePublishPlan` to remove body and add APPROVED phase gate with contextual error messages; updated Publish button disabled condition and title; replaced optimizer suggestion card — removed equations/grids, added human-readable headline + delta rows + rationale + Apply/Discard buttons | BUG-03, BUG-04, BUG-05, BUG-06, STATE-02, UI-02, UI-03, UI-06 |
| 2026-12-27 | `src/pages/FleetPage.tsx` | Fixed `fetchBusHistory` with `finally { setLoadingHistory(false) }` and degraded-mode detection; added `historyError` state and amber error banner in history panel; added `orchestratorOffline` state and amber offline banner in roster; added `isDegradedResponse` checks in `fetchBusesAndDepots`, `handleCommissionBus`, and `handleApplyAssignment` | BUG-03, STATE-02 |

---

## 7. Files NOT to re-read unless changed

The following files were fully read and understood on 2026-12-27.
Only re-read if a change was made (check changelog above first):

- `src/components/CpSatOptimizerModal.tsx` (CHANGED — see changelog)
- `src/pages/PlanningPage.tsx` (CHANGED — see changelog)
- `src/lib/degradedResponse.ts` (CREATED — see changelog)
- `src/pages/LiveNetworkPage.tsx` (CHANGED — see changelog)
- `src/server/cpsatOptimizer.ts`
- `src/server/planningOptimizer.ts`
- `src/hooks/useTransitStream.ts`
- `src/context/AuthContext.tsx`
- `src/lib/firebase.ts`
- `src/lib/apiConfig.ts`
- `server.ts` (full file — 503 stubs confirmed)
- `src/App.tsx`
- `src/components/layout/AppShell.tsx` (first 150 lines)
- `ARCHITECTURE_CONTEXT.md`
- `src/pages/FleetPage.tsx` (CHANGED — see changelog)

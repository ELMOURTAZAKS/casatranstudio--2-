# Implementation Plan

## Overview

Six focused frontend fixes across `PlanningPage.tsx` and `FleetPage.tsx`. No Spring Boot changes. Every task is independently verifiable. All changes touch only the two page files plus one shared utility (`isDegradedResponse` already exists from the previous spec).

**Files changed:** `src/pages/PlanningPage.tsx`, `src/pages/FleetPage.tsx`
**Files NOT changed:** any Spring Boot Java files, `server.ts`, the simulator, shared types

## Tasks

- [x] 1. Fix `fetchDetail` response mapping in `PlanningPage.tsx`
  - 1.1 Read `PlanningPage.tsx` from start. Find `fetchDetail`. Note the current `raw` type cast and the mapping into `PlanningDetailResponse`.
  - 1.2 Change the `raw` type cast to `{ route?: Record<string, unknown>; plans?: Record<string, unknown>[]; blocks?: VehicleBlockRow[] }` to match what Spring actually returns.
  - 1.3 After `const raw = await res.json()`, add `isDegradedResponse(raw)` check — if true, call `setPlanError('Orchestrator offline — planning data requires the Spring Boot backend.')` and return.
  - 1.4 Map `publishedPlan` as `plans.find(p => p.status === 'PUBLISHED') ?? plans[0] ?? null` and `draftPlan` as `plans.find(p => p.status === 'DRAFT') ?? null`.
  - 1.5 Set `blocks: (raw.blocks ?? []) as VehicleBlockRow[]` — blocks are returned by the endpoint and must render.
  - 1.6 Set `stops: []`, `trips: []`, `assignedBuses: []`, `reserveBuses: []` explicitly — these are not returned by the endpoint. These empty arrays prevent crashes.
  - 1.7 After completing the mapping, add a `setPlanError(null)` call before `setDetail(data)` to clear any previous error on successful load.
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5_

- [x] 2. Add "Not available" placeholders for sections the endpoint doesn't return
  - 2.1 Find the "Generated Timetable" section (the `detail.trips` table). When `detail.trips` is empty AND `loadingDetail` is false AND `detail.dispatchPlan` is not null, show a small placeholder row: "Trip timetables are not included in this view."
  - 2.2 Find the "Assigned Physical Bus" column in the blocks table. This renders a `<select>` from `candidatePool`. When `candidatePool` is empty (no assigned/reserve buses from the endpoint), the select will just show "— Unassigned —" which is correct — no change needed. Confirm this renders without crashing.
  - 2.3 Find the "Trip Stop Passing Schedule" section. When `stopTimes` is empty AND `selectedTripId` is null (no trip selected because trips are empty), show: "Select a trip to view stop times." This is likely already the case — verify and confirm, no change if already correct.
  - _Requirements: 2.4_

- [x] 3. Fix `handlePublishPlan` — remove body, add APPROVED phase gate
  - 3.1 Read `handlePublishPlan` in `PlanningPage.tsx`.
  - 3.2 Add a phase gate at the top of the function (after the role check): if `activeDraft?.status !== 'APPROVED'` AND `publishedPlan` is non-null (i.e., already published), call `setPlanError('Complete Phase 3 (Assign Blocks & Approve) before publishing.')` and return early.
  - 3.3 Change the `authFetch` call to remove the `body` parameter entirely — the Spring controller reads only `planId` from the URL path and needs no body.
  - 3.4 Keep the existing `isDegradedResponse` check (added by the previous spec) and the 409 conflict check — they remain correct.
  - 3.5 After a successful publish, the existing `pushNotice` and `fetchOverview()`/`fetchDetail()`/`refreshSnapshot()` calls are correct — keep them.
  - _Requirements: 3.1, 3.2, 3.3_

- [x] 4. Fix `fetchBusHistory` spinner in `FleetPage.tsx`
  - 4.1 Read `fetchBusHistory` in `FleetPage.tsx`.
  - 4.2 Add a `finally { setLoadingHistory(false) }` block. The current code has `try { ... } catch { setHistory([]); }` — the `setLoadingHistory(false)` is only inside the `catch` or is missing. Move it to `finally`.
  - 4.3 Inside the `try` block, after `const res = await authFetch(...)`, add a check: if `!res.ok`, parse the body, check `isDegradedResponse(body)` — if degraded, set a local `historyError` state (see 4.4). If not degraded, set `setHistory([])` and add a toast.
  - 4.4 Add a `historyError: string | null` state variable. Render it inside the history panel instead of the row list when non-null.
  - 4.5 Verify: history panel shows "Orchestrator offline — history unavailable." when backend is offline, and "No assignment history for this bus yet." when the response is an empty array.
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

- [x] 5. Add degraded-mode detection to Fleet page data fetches
  - 5.1 Add `const [orchestratorOffline, setOrchestratorOffline] = useState(false)` state in `FleetPage`.
  - 5.2 In `fetchBusesAndDepots`, after `const data = await busesRes.json()`, add `isDegradedResponse(data)` check — if true, `setOrchestratorOffline(true)` and return.
  - 5.3 On successful fetch, call `setOrchestratorOffline(false)` to clear.
  - 5.4 Render the amber offline banner in the fleet roster panel when `orchestratorOffline` is true (same pattern as PlanningPage — amber card with `AlertTriangle`, message, Retry button calling `fetchBusesAndDepots`).
  - 5.5 In `handleCommissionBus`, after `const data = await res.json()`, check `isDegradedResponse(data)` — if true, close the modal and push notice: "Orchestrator offline — commissioning requires the full backend stack."
  - 5.6 In `handleApplyAssignment`, after `const data = await res.json()`, check `isDegradedResponse(data)` — if true, set `feedback({ type: 'err', text: 'Orchestrator offline — assignment requires the full backend stack.' })`.
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 6. Redesign the plan suggestion card in `PlanningPage.tsx`
  - 6.1 Find the `{planSuggestion && (...)}` block. Read it fully.
  - 6.2 Replace the entire suggestion card JSX with the new design from Design §6. Keep the same conditional render (`{planSuggestion && ...}`).
  - 6.3 Headline row: compute `const waitSavingsMin = Math.max(0, Math.round((editHeadwayMin - planSuggestion.suggestedHeadwayMin) / 2))` and render: "Reduce headway to {planSuggestion.suggestedHeadwayMin}m — saves ~{waitSavingsMin} min wait per passenger" (or "Maintain {planSuggestion.suggestedHeadwayMin}m headway" if no change).
  - 6.4 Delta rows as a simple `<dl>` or `<div>` grid — three rows: Headway (old → new, arrow icon, delta text), Fleet needed (old → new, with amber `AlertTriangle` if more buses needed, emerald `CheckCircle2` if fewer), Layover (old → new).
  - 6.5 Utilization row: `{planSuggestion.utilizationPct}% fleet utilization` as a simple labeled value.
  - 6.6 Rationale: `<p className="text-xs text-slate-600 leading-relaxed">{planSuggestion.rationale}</p>`.
  - 6.7 Two action buttons at the bottom:
    - "Apply This Plan" (`bg-blue-600`): calls `setEditHeadwayMin(planSuggestion.suggestedHeadwayMin)`, `setEditLayoverMin(planSuggestion.suggestedLayoverMin)`, `setEditTargetFleet(planSuggestion.suggestedFleetCount)`, then immediately calls `void handleSaveDraft()`, then `setPlanSuggestion(null)`.
    - "Discard" (border button): calls `setPlanSuggestion(null)`.
  - 6.8 Remove: the `grid grid-cols-3` comparison table, the 4-box KPI delta row, the `N×H ≥ 2T+2L` equation `<div>`, and the `Sparkles` header icon (replace with `Cpu` already imported).
  - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5_

- [x] 7. Update `BUGS_AND_IMPROVEMENTS_CONTEXT.md` changelog
  - Add entries for `PlanningPage.tsx` and `FleetPage.tsx` with today's date, what changed, and bug references.
  - _Requirements: (all — context maintenance)_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "4", "5"] },
    { "id": 1, "tasks": ["2", "3", "6"] },
    { "id": 2, "tasks": ["7"] }
  ]
}
```

## Notes

- `isDegradedResponse` is already imported in `PlanningPage.tsx` from the previous spec. Add it to `FleetPage.tsx` as well.
- `BusAssignmentHistoryEntity` serializes `startedAt` as an ISO-8601 string from Jackson. The front-end `BusHistoryRow.startedAt: string` is already compatible — the history rows should render if the fetch succeeds. The only bug is the missing `finally` block.
- The `PlanSummary` interface in `PlanningPage.tsx` already has all the fields that `DispatchPlanEntity` returns (`scheduledHeadwaySec`, `layoverMin`, `serviceStart`, `serviceEnd`, `targetFleetCount`, `planId`, `status`, etc.). No interface changes needed.
- After Task 3, test the full publish flow in this order: (1) Save Draft → verify status becomes DRAFT, (2) Validate → verify status becomes VALIDATED, (3) Assign Blocks → verify status becomes APPROVED, (4) Publish → should now succeed.
- The `handleSaveDraft` call inside "Apply This Plan" (Task 6.7) must check that `busyAction === null` before firing. Add a guard: only call if `busyAction === null`.

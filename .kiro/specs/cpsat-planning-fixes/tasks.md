# Implementation Plan

## Overview

Fix the CP-SAT optimizer modal white-screen bug and its degraded-mode UX, then harden the Planning page with an inline error area, phase-gated buttons, a visual step tracker, emoji removal, and stale-assignment cleanup. All changes are React/TypeScript frontend only. No backend files change.

## Tasks

- [x] 1. Create `src/lib/degradedResponse.ts` utility
  - Export `isDegradedResponse(body: unknown): boolean` — returns `true` only when body is a non-null object with `degraded === true`.
  - Write example tests: `isDegradedResponse({ degraded: true })` → `true`; `isDegradedResponse(null)` → `false`; `isDegradedResponse({ degraded: false })` → `false`; `isDegradedResponse({ ok: true })` → `false`.
  - _Requirements: 2.1, 4.3_

- [x] 2. Update `onApplyInSumo` prop type in `CpSatOptimizerModal.tsx`
  - 2.1 Add `ApplyResult` discriminated union type (see Design §1).
  - 2.2 Change `CpSatOptimizerModalProps.onApplyInSumo` from `Promise<boolean>` to `Promise<ApplyResult>`.
  - 2.3 Add `degradedMode: boolean` and `applyError: string | null` state variables.
  - _Requirements: 3.1_

- [x] 3. Fix `runPreviewSolve` degraded detection in `CpSatOptimizerModal.tsx`
  - 3.1 After parsing each API response body, call `isDegradedResponse(body)` and if true, set `degradedMode(true)`, set `loading(false)`, and return early without updating `results`.
  - 3.2 Reset `degradedMode` to `false` at the start of `runPreviewSolve` so a successful Re-Solve after Orchestrator comes back online clears the degraded card.
  - _Requirements: 2.1, 2.2, 2.3_

- [x] 4. Add "Degraded Mode" card to CP-SAT modal body
  - Render between the loading spinner condition and the results condition: when `degradedMode === true && !loading`, show an amber card with the message from Design §4.
  - Card text: "CP-SAT optimization requires the Spring Boot Orchestrator. Preview Runtime only. Connect the Orchestrator for live solve results."
  - Include a "Re-Solve" button that calls `triggerSolve(scopeRouteId, holdCapSec, true)`.
  - _Requirements: 2.1, 2.2, 2.3_

- [x] 5. Rewrite `handleApply` in `CpSatOptimizerModal.tsx`
  - 5.1 Replace the boolean `applied` check with the `ApplyResult` discriminated pattern (see Design §5).
  - 5.2 On `result.applied === true`: call `runPreviewSolve`, then call `onClose()`. No other path calls `onClose()`.
  - 5.3 On `result.reason === 'degraded'`: set `degradedMode(true)`. Do NOT call `onClose()`.
  - 5.4 On `result.reason === 'not_authorized'`: set `applyError('Sign in as Dispatcher or Admin to apply holds in Eclipse SUMO.')`.
  - 5.5 On `result.reason === 'error'`: set `applyError(result.message ?? 'Failed to apply holds.')`.
  - 5.6 Wrap in `try/catch` — catch sets `applyError`. Always clear `applying` in `finally`.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [x] 6. Render `applyError` banner in CP-SAT modal footer area
  - Above the Close/Apply buttons, render a red inline banner when `applyError` is non-null.
  - Include an `X` dismiss button that clears `applyError`.
  - _Requirements: 1.1, 1.2, 1.5_

- [x] 7. Implement solve debounce and batching in `CpSatOptimizerModal.tsx`
  - 7.1 Add `debounceRef` (see Design §6) and `triggerSolve()` callback.
  - 7.2 Replace the `useEffect` direct call to `runPreviewSolve` with `triggerSolve(scopeRouteId, holdCapSec)`.
  - 7.3 Change the "Re-Solve" button's `onClick` to call `triggerSolve(scopeRouteId, holdCapSec, true)`.
  - 7.4 In `runPreviewSolve` for `routeScope === 'ALL'`, replace `Promise.all(solvePromises)` with the batch loop from Design §7 (groups of 5, 50 ms gap).
  - _Requirements: 11.1, 11.2, 11.3, 11.4_

- [x] 8. Update the parent component that renders `CpSatOptimizerModal` to match new prop type
  - 8.1 Locate where `CpSatOptimizerModal` is rendered (search for `onApplyInSumo=` in the codebase).
  - 8.2 Update the `onApplyInSumo` implementation to return `ApplyResult` instead of `boolean` (see Design §3).
  - 8.3 Map HTTP 401/403 → `{ applied: false, reason: 'not_authorized' }`.
  - 8.4 Map 503 degraded → `{ applied: false, reason: 'degraded' }`.
  - 8.5 Map 200 with `applied: true` → `{ applied: true }`.
  - 8.6 Map all other failures → `{ applied: false, reason: 'error', message: ... }`.
  - _Requirements: 3.2, 3.3, 3.4, 3.5_

- [x] 9. Create `src/lib/degradedResponse.ts` tests
  - Write the example tests described in Task 1 (can be a `.test.ts` file or inline assertions).
  - Covers Property 2 from the design.
  - _Requirements: 2.1_

- [x] 10. Add `planError` state and inline error banner to `PlanningPage.tsx`
  - 10.1 Add `const [planError, setPlanError] = useState<string | null>(null)` near the top of the component.
  - 10.2 Render the inline error banner (see Design §9) at the top of the workspace panel (inside the route detail `<div>`, before the schedule parameters section).
  - 10.3 Import `X` from `lucide-react` if not already imported.
  - _Requirements: 9.1, 9.2, 9.4_

- [x] 11. Detect degraded mode in Planning page data fetches
  - 11.1 In `fetchOverview()`: after `const raw = await res.json()`, call `isDegradedResponse(raw)`. If true, do NOT call `setRoutes` — instead set a new `orchestratorOffline: boolean` state to `true`.
  - 11.2 Render a full-width amber `OrchestratorOfflineBanner` when `orchestratorOffline === true`: "Planning requires the Spring Boot Orchestrator. Start the full Docker stack to manage schedules." with a "Retry" button calling `void fetchOverview()`.
  - 11.3 Reset `orchestratorOffline` to `false` on the next successful `fetchOverview` response.
  - _Requirements: 4.1, 4.2, 4.3_

- [x] 12. Detect degraded mode in Planning action handlers
  - For each of `handleSuggestOptimalPlan`, `handleSaveDraft`, `handleValidateDraft`, `handleSaveBlockAssignments`, `handlePublishPlan`, `handleRestoreDefault`:
  - After `const data = await res.json()`, if `isDegradedResponse(data)` → `setPlanError('Orchestrator offline — this action requires the full backend stack.')` and `return` early (do not throw).
  - _Requirements: 4.3_

- [x] 13. Handle 409 Conflict in `handlePublishPlan`
  - 13.1 After `const data = await res.json()`, check `res.status === 409`.
  - 13.2 If 409: `setPlanError('Conflict: A published plan already exists for this route. Archive the existing plan before publishing a new one.')` — do NOT call `pushNotice` for this error.
  - 13.3 Return early without rethrowing.
  - _Requirements: 5.1, 5.2, 5.3_

- [x] 14. Clear `planError` on successful actions in `PlanningPage.tsx`
  - Add `setPlanError(null)` as the first line of the success branch (`if (!res.ok)` is false) in each of the action handlers updated in Tasks 12–13.
  - _Requirements: 4.4, 9.3_

- [x] 15. Reset `blockAssignments` on route change in `PlanningPage.tsx`
  - Add `setBlockAssignments({})` as the very first statement inside `fetchDetail` (before the `if (!routeId) return` guard).
  - Covers Property 3 from the design.
  - _Requirements: 10.1, 10.2, 10.3_

- [x] 16. Gate phase action buttons in `PlanningPage.tsx`
  - 16.1 Publish button: add `|| (!activeDraft && currentPhaseStatus === 'PUBLISHED')` to the disabled condition; add `title="No draft to publish."`.
  - 16.2 Validate button: add `|| !activeDraft` to the disabled condition; add `title="Save a draft first."`.
  - 16.3 All four action buttons: ensure `busyAction !== null` already disables all (it does — confirm, no code change needed if confirmed).
  - _Requirements: 6.1, 6.2, 6.3, 6.4_

- [x] 17. Remove emojis and replace with Lucide icons in `PlanningPage.tsx`
  - 17.1 Find all occurrences of `🚌` in the JSX and replace with `<Bus className="h-3 w-3 inline text-emerald-700 mr-0.5" />`.
  - 17.2 Replace the `Sparkles` icon on the "Suggest Optimal Plan" button with `Cpu` (already imported in the modal; add import to PlanningPage).
  - 17.3 Search for any other Unicode emoji characters in PlanningPage JSX and replace with appropriate Lucide icons or remove.
  - _Requirements: 8.1, 8.2, 8.4_

- [x] 18. Build `PhaseStepTracker` component and wire into `PlanningPage.tsx`
  - 18.1 Create a small inline `PhaseStepTracker` function component inside `PlanningPage.tsx` (above the main export, or in its own file at `src/components/PhaseStepTracker.tsx`).
  - 18.2 Accepts `steps: StepProps[]` and `className?: string` — renders numbered circles connected by lines.
  - 18.3 Done state: `bg-emerald-600 text-white` with Lucide `Check` h-3 w-3.
  - 18.4 Active state: `bg-blue-600 text-white ring-2 ring-blue-300 ring-offset-1` with step number.
  - 18.5 Pending state: `bg-slate-200 text-slate-500` with step number.
  - 18.6 Connector line: `flex-1 h-0.5 bg-emerald-400` for done→next; `bg-slate-200` otherwise.
  - 18.7 Responsive collapse: `hidden sm:flex` on the full tracker; `sm:hidden` on the compact label.
  - 18.8 Replace the existing 4-card grid in PlanningPage with `<PhaseStepTracker steps={...} />`.
  - 18.9 Map `currentPhaseStatus` to step statuses per the existing done/active logic.
  - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_

- [x] 19. Update `BUGS_AND_IMPROVEMENTS_CONTEXT.md` changelog
  - Add one entry per file changed in this implementation, with date, file name, and bug reference.
  - _Requirements: (all — context maintenance)_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2", "9"] },
    { "id": 2, "tasks": ["3", "7", "10", "15", "17"] },
    { "id": 3, "tasks": ["4", "5", "8", "11", "16"] },
    { "id": 4, "tasks": ["6", "12", "13", "18"] },
    { "id": 5, "tasks": ["14", "19"] }
  ]
}
```

## Notes

- **No backend changes**: Every task targets `src/components/`, `src/pages/`, or `src/lib/`. `server.ts` and all Spring/ML files are untouched.
- **Task 8 requires a codebase search**: The parent that renders `CpSatOptimizerModal` was not read during the initial audit. Use `grep -r "onApplyInSumo" src/` to find it before implementing Task 8.
- **`isDegradedResponse` is intentionally a pure util**: Do not add React imports to `src/lib/degradedResponse.ts`. It must be testable without a DOM.
- **`Bus` icon import**: `PlanningPage.tsx` already imports `Bus` from `lucide-react` — confirm before adding a duplicate import.
- **`Cpu` icon import**: `PlanningPage.tsx` does not currently import `Cpu`. Add it to the existing lucide import line.
- **Context file update**: After completing all tasks, update `BUGS_AND_IMPROVEMENTS_CONTEXT.md` section 6 (changelog) with every file changed and reference the bugs fixed.

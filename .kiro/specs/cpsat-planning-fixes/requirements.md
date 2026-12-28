# Requirements Document

## Introduction

This spec covers two interconnected problem areas in the Casatran Studio operator console:

**CP-SAT Optimizer Modal** (`CpSatOptimizerModal.tsx`): The modal glitches when the user clicks "Apply Holds" — it shows a white screen because the `onApplyInSumo` callback returns a falsy result when the Spring Orchestrator is offline (HTTP 503 degraded). Additionally the modal fires up to 40 parallel API requests on every settings change, the degraded-mode state is not communicated to the user, and the apply-failure UX is broken.

**Planning Page** (`PlanningPage.tsx`): The page fails silently when the Orchestrator is offline (all planning endpoints return 503), publish conflicts (HTTP 409) show only a brief toast, the action buttons are not phase-gated, the 4-phase stepper is visually weak, the page contains emoji characters instead of Lucide icons, there is no persistent inline error area, and block assignments carry over stale data when the user switches routes.

The fixes target only the React frontend and the boundary between the frontend and the Preview Runtime / Orchestrator. No Spring Boot or simulator changes are required.

## Glossary

- **Preview Runtime**: The Node `server.ts` process that hosts the React SPA and returns HTTP 503 for all Orchestrator-owned API routes when Spring Boot is not running.
- **Orchestrator**: The Spring Boot backend at `backend-spring/`, which owns all `/api/v1` planning, dispatch, fleet, ML, and auth capabilities.
- **Degraded mode**: The state when the Orchestrator is unreachable. The Preview Runtime returns `{ degraded: true, mock: true, ... }` with HTTP 503 for Orchestrator-owned routes.
- **CP-SAT modal**: `CpSatOptimizerModal.tsx` — the optimizer UI that calls `POST /api/v1/dispatch/optimize`.
- **Apply holds**: Sending solved hold recommendations to the simulator via the Orchestrator with `apply: true`.
- **Phase gating**: Enabling or disabling planning action buttons based on the current plan status (`DRAFT`, `VALIDATED`, `APPROVED`, `PUBLISHED`).

## Requirements

### Requirement 1: CP-SAT Modal — Apply Holds White Screen Fix

**User Story:** As a dispatcher, when I click "Apply N Optimal Holds" in the CP-SAT optimizer modal, I want to see a clear success or error message and have the modal behave predictably, so I never end up staring at a blank white screen.

#### Acceptance Criteria

1. WHEN the user clicks "Apply N Optimal Holds" AND the Orchestrator is unreachable (HTTP 503 with `{ degraded: true }`) THEN the modal SHALL display an inline error banner reading "Orchestrator offline — connect the Spring Boot backend to apply holds." AND the modal SHALL remain open and fully functional.
2. WHEN `onApplyInSumo` returns a failure reason of `"not_authorized"` THEN the modal SHALL display "Sign in as Dispatcher or Admin to apply holds." AND shall NOT close.
3. WHEN `onApplyInSumo` returns a failure reason of `"degraded"` THEN the modal SHALL display the degraded-mode banner described in criterion 1.
4. WHEN `onApplyInSumo` returns `{ applied: true }` THEN the modal SHALL call `onClose()` exactly once and no blank white screen shall appear.
5. WHEN the apply request fails for any reason THEN the `applying` busy state SHALL be cleared (button re-enabled) and the modal body SHALL remain fully rendered with no blank areas.

---

### Requirement 2: CP-SAT Modal — Degraded Mode State

**User Story:** As a dispatcher, when the Spring Boot Orchestrator is not running, I want the CP-SAT modal to tell me clearly that optimization requires the backend, so I understand why I'm seeing empty results.

#### Acceptance Criteria

1. WHEN `POST /api/v1/dispatch/optimize` returns HTTP 503 AND the response body contains `degraded: true` THEN the modal body SHALL render a "Degraded Mode" card instead of the spinner or empty-results state.
2. The "Degraded Mode" card SHALL display the message "CP-SAT optimization requires the Spring Boot Orchestrator. Preview Runtime only. Connect the Orchestrator for live solve results." with a link/note pointing to the architecture docs.
3. WHEN the Orchestrator comes back online and the user clicks "Re-Solve" THEN the degraded card SHALL be replaced by normal solver results.
4. IF the response is a network error (fetch throws) THEN the existing error state SHALL show instead of the degraded card.

---

### Requirement 3: CP-SAT `onApplyInSumo` Prop Contract

**User Story:** As a frontend engineer, I want `onApplyInSumo` to return a discriminated result so the modal can display contextual feedback instead of guessing why `false` was returned.

#### Acceptance Criteria

1. WHEN `onApplyInSumo` is called THEN it SHALL return `Promise<{ applied: boolean; reason?: 'not_authorized' | 'degraded' | 'error'; message?: string }>`.
2. WHEN the Orchestrator returns HTTP 401 or 403 THEN `onApplyInSumo` SHALL return `{ applied: false, reason: 'not_authorized' }`.
3. WHEN the Orchestrator returns HTTP 503 with `degraded: true` THEN `onApplyInSumo` SHALL return `{ applied: false, reason: 'degraded' }`.
4. WHEN the Orchestrator returns HTTP 200 with `applied: true` THEN `onApplyInSumo` SHALL return `{ applied: true }`.
5. WHEN a network exception is thrown THEN `onApplyInSumo` SHALL return `{ applied: false, reason: 'error', message: <error message> }`.

---

### Requirement 4: Planning Page — Degraded Mode Detection

**User Story:** As a planner, when the Spring Boot backend is not running, I want the Planning page to tell me clearly that it cannot load data, rather than showing an empty corridor list with no explanation.

#### Acceptance Criteria

1. WHEN `GET /api/v1/planning/routes` returns HTTP 503 AND the body contains `degraded: true` THEN the Planning page SHALL render a full-width amber "Orchestrator Offline" banner instead of the empty corridor list.
2. The banner SHALL state "Planning requires the Spring Boot Orchestrator. Start the full Docker stack to manage schedules." with a "Retry" button.
3. WHEN any of the planning action endpoints (draft, validate, blocks, publish, optimize, reset) return a response with `degraded: true` THEN the page SHALL show an inline red error banner inside the workspace panel: "Orchestrator offline — this action requires the full backend stack."
4. WHEN the page already has a `planError` inline banner visible AND a new successful action completes THEN the inline error banner SHALL be cleared.

---

### Requirement 5: Planning Page — Publish Conflict (409) Handling

**User Story:** As a planner, when I try to publish a plan that conflicts with an already-published plan, I want a clear, actionable error message inside the planning workspace — not just a brief toast — so I know exactly what to do next.

#### Acceptance Criteria

1. WHEN `POST /api/v1/planning/plans/:planId/publish` returns HTTP 409 THEN the Planning page SHALL render an inline red error banner in the workspace panel with text: "Conflict: A published plan already exists for this route. Archive the existing plan before publishing a new one."
2. The inline error banner SHALL persist until the user takes another action (not auto-dismiss).
3. WHEN the same 409 error occurs THEN no additional toast notification SHALL be pushed (the inline banner is sufficient).

---

### Requirement 6: Planning Page — Phase Button Gating

**User Story:** As a planner, I want the planning action buttons to be phase-aware so I can't accidentally trigger out-of-sequence actions.

#### Acceptance Criteria

1. WHEN `activeDraft` is null AND the current plan status is `PUBLISHED` THEN the "4. Publish to SUMO" button SHALL be disabled AND its tooltip SHALL read "No draft to publish."
2. WHEN the current phase status is `DRAFT` THEN the "2. Validate & Build Blocks" and "4. Publish to SUMO" buttons SHALL be visually dimmed (opacity-40) but remain accessible to show the disabled state.
3. WHEN the current phase status is `VALIDATED` or `APPROVED` THEN the "1. Save Draft" button SHALL show a secondary style (not the primary CTA) to indicate the phase has advanced.
4. WHEN `busyAction` is non-null THEN ALL four phase action buttons SHALL be disabled simultaneously.

---

### Requirement 7: Planning Page — Phase Stepper Redesign

**User Story:** As a planner, I want a clear visual step tracker at the top of the planning workspace so I can see at a glance which phase is complete, which is active, and what comes next.

#### Acceptance Criteria

1. WHEN the planning workspace loads THEN a horizontal stepper SHALL display four numbered steps: "1 Draft", "2 Validate", "3 Assign Blocks", "4 Publish".
2. WHEN a phase is complete THEN its step circle SHALL show a checkmark icon (Lucide `Check`) with an emerald background.
3. WHEN a phase is active (current) THEN its step circle SHALL show the step number with a blue-600 background and a subtle pulse ring.
4. WHEN a phase is pending (not yet reached) THEN its step circle SHALL show the step number with a slate-200 background and slate-500 text.
5. WHEN the step is complete or active THEN the connector line between it and the next step SHALL be emerald; otherwise it SHALL be slate-200.
6. The stepper SHALL be responsive: on screens narrower than `sm` (640 px) it SHALL collapse to a single "Phase N of 4: [Name]" label.

---

### Requirement 8: Planning Page — Remove Emojis, Use Lucide Icons

**User Story:** As a user, I want the Planning page to use consistent Lucide icons everywhere, with no emoji characters, so the UI looks professional and modern.

#### Acceptance Criteria

1. WHEN the route list renders a live bus count THEN it SHALL use the Lucide `Bus` icon (h-3 w-3 inline) instead of the `🚌` emoji.
2. WHEN the planning page renders any icon THEN it SHALL use a Lucide icon component — no Unicode emoji characters (🚌, ✓, ⚠, ✗, 📋, etc.) SHALL appear anywhere on the page.
3. WHEN the feasibility check is satisfied THEN it SHALL use `CheckCircle2` from Lucide (already imported); WHEN it fails THEN it SHALL use `AlertTriangle` (already imported).
4. The "Suggest Optimal Plan" button SHALL use the `Cpu` icon instead of `Sparkles` to match the CP-SAT vocabulary used in the modal.

---

### Requirement 9: Planning Page — Inline Error State

**User Story:** As a planner, I want errors from planning actions to appear as a persistent inline banner inside the workspace panel, not just as auto-dismissing toasts, so I always know the state of my last action.

#### Acceptance Criteria

1. WHEN any planning action (draft, validate, blocks, publish, optimize, reset-default) throws an error THEN the error message SHALL be stored in a `planError: string | null` state variable.
2. WHEN `planError` is non-null THEN an inline red error banner SHALL be rendered at the top of the workspace (inside the route detail panel), above the schedule parameters section.
3. WHEN a planning action completes successfully THEN `planError` SHALL be reset to null.
4. The inline banner SHALL include an `X` dismiss button so the user can clear it manually.
5. WHEN `planError` contains the string "conflict" (case-insensitive) THEN the banner heading SHALL be "Plan Conflict" and the body SHALL include the resolution hint: "Archive the current published plan before publishing a new one."

---

### Requirement 10: `blockAssignments` State Reset on Route Change

**User Story:** As a planner, when I switch between routes, I want the block assignment dropdowns to reset to their correct values for the newly selected route, not carry over assignments from the previous route.

#### Acceptance Criteria

1. WHEN the user selects a different route in the corridor list THEN `blockAssignments` SHALL be reset to `{}` immediately (before the new detail fetch completes).
2. WHEN `fetchDetail` completes successfully and returns blocks THEN `blockAssignments` SHALL be rebuilt from the returned block data.
3. WHEN `fetchDetail` fails or returns a degraded response THEN `blockAssignments` SHALL remain `{}` (empty, not stale from the previous route).

---

### Requirement 11: CP-SAT Modal — Solve Debounce

**User Story:** As a dispatcher, I want the CP-SAT modal to avoid firing 40 simultaneous API requests on every settings change, so the backend is not overwhelmed and I don't see flickering results.

#### Acceptance Criteria

1. WHEN the user changes `scopeRouteId` or `holdCapSec` THEN the solve request SHALL be delayed by 300 ms (debounce) before firing.
2. WHEN a debounced solve is pending AND the user changes a setting again THEN the previous pending solve SHALL be cancelled.
3. WHEN the user explicitly clicks "Re-Solve" THEN the debounce SHALL be bypassed and the solve SHALL fire immediately.
4. WHEN `scopeRouteId` is `'ALL'` THEN requests SHALL be batched in groups of 5 with a 50 ms gap between groups.

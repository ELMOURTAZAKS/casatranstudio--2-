# Design Document

## Overview

This design covers two frontend modules: `CpSatOptimizerModal.tsx` and `PlanningPage.tsx`. Both pages call Spring Orchestrator endpoints that return HTTP 503 `{ degraded: true }` in Preview mode — but neither currently detects this gracefully. The CP-SAT modal additionally has a broken apply-holds path that leaves a white screen, and the Planning page has weak phase UX, emoji characters, and missing inline error handling.

All changes are pure React/TypeScript frontend. No backend changes are required.

## Architecture

```
CpSatOptimizerModal
  ├── runPreviewSolve()       ← calls POST /api/v1/dispatch/optimize {apply:false}
  │     └── detects 503/degraded → sets degradedMode: true
  ├── handleApply()           ← calls onApplyInSumo (parent-provided)
  │     └── reads discriminated ApplyResult { applied, reason, message }
  └── UI renders one of:
        • loading spinner
        • degraded mode card  (new)
        • solver results table
        • error banner
        • empty / no-action state

PlanningPage
  ├── fetchOverview()         ← GET /api/v1/planning/routes
  │     └── detects degraded → shows OrchestratorOfflineBanner
  ├── fetchDetail()           ← GET /api/v1/planning/routes/:id
  │     └── resets blockAssignments to {} immediately on route change
  ├── planError state         ← inline error banner in workspace panel (new)
  ├── PhaseStepperd           ← new horizontal step tracker component (new)
  └── action handlers
        └── detect 409 Conflict → set planError with conflict message
        └── detect degraded → set planError with offline message
```

## Components and Interfaces

### 1. `ApplyResult` discriminated type (new)

```typescript
// src/components/CpSatOptimizerModal.tsx (replace boolean prop)
type ApplyResult =
  | { applied: true }
  | { applied: false; reason: 'not_authorized' | 'degraded' | 'error'; message?: string };
```

The parent component (`LiveNetworkPage`) provides `onApplyInSumo` returning this type. The modal reads `result.reason` to show contextual error messages.

### 2. `CpSatOptimizerModalProps` — updated prop signature

```typescript
interface CpSatOptimizerModalProps {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  maxHoldSec: number;
  onClose: () => void;
  onApplyInSumo: (routeId: string | 'ALL', maxHoldSec: number) => Promise<ApplyResult>;
  onSelectBusOnMap: (busId: string) => void;
}
```

### 3. CP-SAT modal internal state additions

```typescript
// New state fields
const [degradedMode, setDegradedMode] = useState(false);
const [applyError, setApplyError] = useState<string | null>(null);
```

`degradedMode` is set to `true` when any solve response has `degraded === true`. It shows the "Orchestrator Offline" card instead of the spinner or empty state. Cleared on successful Re-Solve.

### 4. `runPreviewSolve` degraded detection

Inside the existing fetch `.then((res) => res.json())` chain, after getting the parsed body, check:

```typescript
if ('degraded' in body && body.degraded === true) {
  setDegradedMode(true);
  setLoading(false);
  return;
}
```

This is detected per-request. If ANY request in the batch returns degraded, `degradedMode` is set. The other requests (also degraded) return `null` and are filtered out as before.

### 5. `handleApply` fix

```typescript
const handleApply = async () => {
  if (applying) return;
  setApplying(true);
  setApplyError(null);
  try {
    const result = await onApplyInSumo(scopeRouteId, holdCapSec);
    if (result.applied) {
      await runPreviewSolve(scopeRouteId, holdCapSec);
      onClose();
      return;
    }
    // Show contextual error — do NOT close the modal
    if (result.reason === 'degraded') {
      setDegradedMode(true);
    } else if (result.reason === 'not_authorized') {
      setApplyError('Sign in as Dispatcher or Admin to apply holds in Eclipse SUMO.');
    } else {
      setApplyError(result.message ?? 'Failed to apply holds. Check the Orchestrator logs.');
    }
  } catch (err) {
    setApplyError(err instanceof Error ? err.message : 'Unexpected error applying holds.');
  } finally {
    setApplying(false);
    // Modal body is always preserved — parent never unmounts it here
  }
};
```

### 6. Solve debounce

```typescript
const debounceRef = useRef<number | null>(null);

const triggerSolve = useCallback((routeScope: string | 'ALL', capSec: number, immediate = false) => {
  if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
  if (immediate) {
    void runPreviewSolve(routeScope, capSec);
    return;
  }
  debounceRef.current = window.setTimeout(() => {
    void runPreviewSolve(routeScope, capSec);
  }, 300);
}, [runPreviewSolve]);
```

The `useEffect` calls `triggerSolve(scopeRouteId, holdCapSec)`. The "Re-Solve" button calls `triggerSolve(scopeRouteId, holdCapSec, true)`.

### 7. ALL-scope batching

```typescript
// Replace the flat Promise.all with batched groups
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 50;
const batched: SpringOptimizeResponse[][] = [];
for (let i = 0; i < solvePromises.length; i += BATCH_SIZE) {
  const batch = solvePromises.slice(i, i + BATCH_SIZE);
  const results = await Promise.all(batch);
  batched.push(results.filter(isDefined));
  if (i + BATCH_SIZE < solvePromises.length) {
    await new Promise((r) => window.setTimeout(r, BATCH_DELAY_MS));
  }
}
```

### 8. `PhaseStepTracker` component (new, inline in PlanningPage)

A small inline component rendered above the schedule parameters section:

```typescript
interface StepProps {
  number: number;
  label: string;
  status: 'done' | 'active' | 'pending';
}
```

Renders:
- `done`: emerald-600 circle, `Check` icon, `checkmark`; connector line emerald.
- `active`: blue-600 circle, step number, subtle `ring-2 ring-blue-300 ring-offset-1` pulse; connector line slate-200.
- `pending`: slate-200 circle, step number, slate-500 text; connector line slate-200.

Responsive: on `< sm` renders as `<p>Phase {activeStep} of 4: {activeLabel}</p>`.

### 9. `planError` inline banner in PlanningPage

```typescript
const [planError, setPlanError] = useState<string | null>(null);
```

Rendered at the top of the workspace panel (inside the route detail `<div>`), above the schedule parameters:

```tsx
{planError && (
  <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-start justify-between gap-3">
    <div>
      <p className="text-xs font-bold text-red-800">
        {planError.toLowerCase().includes('conflict') ? 'Plan Conflict' : 'Error'}
      </p>
      <p className="text-xs text-red-700 mt-0.5">{planError}</p>
      {planError.toLowerCase().includes('conflict') && (
        <p className="text-xs text-red-600 mt-1">
          Archive the current published plan before publishing a new one.
        </p>
      )}
    </div>
    <button type="button" onClick={() => setPlanError(null)}>
      <X className="h-4 w-4 text-red-500" />
    </button>
  </div>
)}
```

### 10. Degraded detection helper

Shared utility used by both components:

```typescript
// src/lib/degradedResponse.ts (new file)
export function isDegradedResponse(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === 'object' &&
    'degraded' in (body as object) &&
    (body as { degraded?: unknown }).degraded === true
  );
}
```

This avoids duplicating the check in both files.

### 11. Emoji → Lucide icon replacements in PlanningPage

| Emoji/text removed | Replacement |
|--------------------|-------------|
| `{count}🚌` | `<Bus className="h-3 w-3 inline" /> {count}` |
| `Sparkles` on "Suggest Optimal Plan" button | `Cpu` icon (matches modal vocabulary) |
| Any remaining Unicode emoji in JSX | Lucide equivalent from existing imports |

### 12. `blockAssignments` reset

In `fetchDetail`, reset assignments synchronously before the fetch:

```typescript
const fetchDetail = useCallback(async (routeId: string, dir: BusDirection) => {
  if (!routeId) return;
  setBlockAssignments({});   // ← reset immediately (Requirement 10.1)
  setLoadingDetail(true);
  // ... rest unchanged
}, []);
```

The `useEffect` that calls `fetchDetail` already fires on `selectedRouteId` change, so the reset happens on every route switch.

### 13. Phase button gating

The existing button `disabled` conditions are extended:

```typescript
// Publish button — disable when nothing to publish
disabled={
  busyAction !== null ||
  (!activeDraft && currentPhaseStatus === 'PUBLISHED')
}
```

```typescript
// Validate button — disable if no draft exists
disabled={busyAction !== null || !activeDraft}
```

The buttons also gain `title` attributes for tooltip text (Requirement 6.1–6.4).

## Data Models

No new data models. Changes are to existing state types:
- `onApplyInSumo` prop: `Promise<boolean>` → `Promise<ApplyResult>`
- New state: `degradedMode: boolean` in modal
- New state: `applyError: string | null` in modal  
- New state: `planError: string | null` in PlanningPage

## Error Handling

### CP-SAT modal errors

| Scenario | Current behavior | Fixed behavior |
|----------|-----------------|----------------|
| 503 degraded on solve | Spinner or empty state | Degraded card with explanation |
| 503 degraded on apply | White screen | Inline error, modal stays open |
| 401/403 on apply | "Sign in as Dispatcher" (shown) but modal may white-screen | "Sign in as Dispatcher" banner, modal stays open |
| Network error on apply | Unhandled | Generic error banner, modal stays open |

### Planning page errors

| Scenario | Current behavior | Fixed behavior |
|----------|-----------------|----------------|
| 503 on routes load | Empty corridor list | Amber "Orchestrator Offline" full-width banner |
| 503 on any action | "X failed." toast | Inline `planError` banner in workspace |
| 409 on publish | Brief toast "Publish failed." | Inline conflict banner with resolution hint |
| Route change without fetch completing | Stale block assignments | Immediate `blockAssignments` reset |

## Testing Strategy

These changes are UI behavior and conditional rendering — testable as example/component tests and integration smoke tests. Property-based testing is not warranted here because the logic is deterministic switching (no infinite input spaces beyond trivial enum values).

**Example tests (component level)**:
- Render the CP-SAT modal with a mock `onApplyInSumo` returning `{ applied: false, reason: 'degraded' }` and assert the degraded card is shown.
- Render with `onApplyInSumo` returning `{ applied: false, reason: 'not_authorized' }` and assert the sign-in banner is shown.
- Render with `onApplyInSumo` returning `{ applied: true }` and assert `onClose` is called once.
- Render PlanningPage with mock API returning 503 degraded body and assert the amber banner appears.
- Render PlanningPage with mock API returning 409 and assert the conflict banner appears.
- Switch route selection and assert `blockAssignments` is reset before the new detail loads.

**Integration smoke test**:
- With Preview Runtime running (no Orchestrator), open the CP-SAT modal, verify degraded card renders.
- Click Re-Solve — verify no white screen.
- Navigate to Planning, verify offline banner renders, verify no emojis in route list.

**Manual regression**:
- With Orchestrator running, open the CP-SAT modal, verify solve works, click Apply (as Dispatcher role), verify modal closes cleanly.
- Save Draft → Validate → Assign Blocks → Publish: verify each phase enables the next button.
- Publish when already published: verify inline conflict banner.

## Correctness Properties

The core invariants of this feature are discrete switching behaviors rather than infinite-domain numeric properties. Example and edge-case tests cover them fully.

### Property 1: Apply result routing is exhaustive and non-blocking

For every possible `ApplyResult` value that `onApplyInSumo` can return, `handleApply` routes to exactly one UI state (modal closed, error banner, or degraded card) and always calls `setApplying(false)` via `finally`. No path leaves the modal unmounted or blank.

**Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5**

### Property 2: Degraded detection is total and side-effect-free

`isDegradedResponse(body)` returns `true` if and only if `body` is a non-null object with `degraded === true`. Every other input (null, primitive, object without `degraded`, object with `degraded: false`) returns `false`. The function is pure with no side effects.

**Validates: Requirements 2.1, 4.3**

### Property 3: Block assignment isolation on route switch

After `fetchDetail` starts for a new route, `blockAssignments` never contains IDs associated with the previously selected route's blocks. The state is reset to `{}` before the network request is issued.

**Validates: Requirements 10.1, 10.2, 10.3**

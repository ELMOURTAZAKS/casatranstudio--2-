/**
 * Utility for detecting degraded-mode responses from the Preview Runtime.
 *
 * The Preview Runtime returns HTTP 503 with `{ degraded: true, ... }` for all
 * Orchestrator-owned routes when Spring Boot is not running. Both
 * CpSatOptimizerModal and PlanningPage use this check.
 *
 * Pure function — no side effects, no React, no project dependencies.
 */

/**
 * Returns `true` if and only if `body` is a non-null object with `degraded === true`.
 * Every other input (null, primitive, object without the key, `degraded: false`) returns `false`.
 *
 * Validates: Requirements 2.1, 4.3
 */
export function isDegradedResponse(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === 'object' &&
    'degraded' in (body as object) &&
    (body as { degraded?: unknown }).degraded === true
  );
}

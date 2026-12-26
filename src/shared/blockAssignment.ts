/**
 * Block-assignment duplicate-bus validator — shared pure module
 * (ui-ux-hardening task 8.4).
 *
 * Requirement 8.4: before submitting a Block_Assignment in which any bus ID
 * appears on more than one block, the Planning page must reject the
 * submission locally with a validation message naming the duplicated bus.
 * The same multiplicity rule governs the Orchestrator-side HTTP 400
 * rejection (task 8.3).
 *
 * Pure TypeScript only: no React, no network.
 */

/**
 * Returns the sorted list of bus IDs assigned to more than one block.
 *
 * `assignments` maps blockId -> busId. Empty-string bus IDs (unassigned
 * blocks) are ignored, so they can never be reported as duplicates. When no
 * bus ID occurs on two or more blocks the result is `[]`, meaning the
 * assignment is valid for submission.
 */
export function findDuplicateBusIds(assignments: Record<string, string>): string[] {
  const counts = new Map<string, number>();
  for (const busId of Object.values(assignments)) {
    if (busId === '') continue;
    counts.set(busId, (counts.get(busId) ?? 0) + 1);
  }
  const duplicates: string[] = [];
  for (const [busId, count] of counts) {
    if (count > 1) duplicates.push(busId);
  }
  return duplicates.sort();
}

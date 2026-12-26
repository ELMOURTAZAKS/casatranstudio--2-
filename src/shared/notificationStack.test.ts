/**
 * Property tests for the pure notification-stack reducer.
 *
 * **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5**
 * Feature: ui-ux-hardening, Property 6
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  AUTO_DISMISS_MS,
  MAX_VISIBLE,
  reduceStack,
  initialStackState,
  classifyNoticeCategory,
  type NotificationCategory,
  type NotificationLevel,
  type NoticeSource,
} from './notificationStack.ts';

const levelArb = fc.constantFrom<NotificationLevel>(
  'info',
  'warning',
  'error',
  'critical',
);
const categoryArb = fc.constantFrom('operational', 'system') as fc.Arbitrary<string>;

interface PushEvent {
  level: NotificationLevel;
  message: string;
  atMs: number;
}

const pushEventsArb = fc
  .array(fc.tuple(levelArb, categoryArb, fc.string({ minLength: 1, maxLength: 24 })), {
    maxLength: 20,
  })
  .map((entries) => {
    // Distinct messages keep every push observable in history.
    const used = new Set<string>();
    const events: PushEvent[] = [];
    let now = 1_000;
    for (const [level, message] of entries) {
      let unique = message;
      let suffix = 0;
      while (used.has(unique)) {
        unique = `${message}#${suffix++}`;
      }
      used.add(unique);
      events.push({ level, message: unique, atMs: now });
      now += 1_250;
    }
    return events;
  });

function applyPushes(events: PushEvent[]) {
  let state = initialStackState;
  for (const event of events) {
    state = reduceStack(state, { type: 'push', item: { level: event.level, category: 'operational', message: event.message } }, event.atMs);
  }
  return state;
}

describe('reduceStack (ui-ux-hardening property 6)', () => {
  it('caps the visible stack and evicts the oldest items beyond the cap', () => {
    fc.assert(
      fc.property(pushEventsArb, (events) => {
        const state = applyPushes(events);
        expect(state.visible.length).toBeLessThanOrEqual(MAX_VISIBLE);
        if (events.length > MAX_VISIBLE) {
          const expectedTail = events.slice(events.length - MAX_VISIBLE);
          expect(state.visible.map((item) => item.message)).toEqual(
            expectedTail.map((event) => event.message),
          );
        }
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('expires info/warning after the auto-dismiss window and never expires error/critical', () => {
    fc.assert(
      fc.property(pushEventsArb, (events) => {
        if (events.length === 0) return true;
        const lastPushAt = events[events.length - 1].atMs;
        const state = applyPushes(events);
        const ticked = reduceStack(state, { type: 'tick' }, lastPushAt + AUTO_DISMISS_MS + 1);
        for (const item of ticked.visible) {
          expect(item.level === 'error' || item.level === 'critical').toBe(true);
        }
        const survivors = events
          .slice(Math.max(0, events.length - MAX_VISIBLE))
          .filter((event) => event.level === 'error' || event.level === 'critical')
          .map((event) => event.message);
        expect(ticked.visible.map((item) => item.message)).toEqual(survivors);
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('keeps error and critical items visible across a hundred ticks', () => {
    fc.assert(
      fc.property(pushEventsArb, (events) => {
        const durable = events.filter(
          (event) => event.level === 'error' || event.level === 'critical',
        );
        if (durable.length === 0) return true;
        let state = applyPushes(events);
        const start = events[events.length - 1].atMs;
        for (let i = 1; i <= 100; i++) {
          state = reduceStack(state, { type: 'tick' }, start + i * 60_000);
        }
        const durableVisible = state.visible.filter(
          (item) => item.level === 'error' || item.level === 'critical',
        );
        // Durable items survive every tick; only the FIFO visible cap can
        // evict them, so the expectation is the durable tail of the last
        // MAX_VISIBLE pushed events.
        const durableInTail = events
          .slice(Math.max(0, events.length - MAX_VISIBLE))
          .filter((event) => event.level === 'error' || event.level === 'critical')
          .map((event) => event.message);
        expect(durableVisible.map((item) => item.message)).toEqual(durableInTail);
        return true;
      }),
      { numRuns: 120 },
    );
  });

  it('dismisses exactly the targeted visible item', () => {
    fc.assert(
      fc.property(pushEventsArb, fc.nat({ max: 4 }), (events, pickIndex) => {
        const state = applyPushes(events);
        if (state.visible.length === 0) return true;
        const target = state.visible[pickIndex % state.visible.length];
        const next = reduceStack(state, { type: 'dismiss', id: target.id }, target.createdAt + 1);
        expect(next.visible.some((item) => item.id === target.id)).toBe(false);
        expect(next.visible.map((item) => item.id)).toEqual(
          state.visible.filter((item) => item.id !== target.id).map((item) => item.id),
        );
        const historyEntry = next.history.find((item) => item.id === target.id);
        expect(historyEntry?.dismissedAt).toBe(target.createdAt + 1);
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('records every pushed message in history unless deduped inside the window', () => {
    fc.assert(
      fc.property(pushEventsArb, (events) => {
        const state = applyPushes(events);
        const historyMessages = new Set(state.history.map((item) => item.message));
        for (const event of events) {
          expect(historyMessages.has(event.message)).toBe(true);
        }
        return true;
      }),
      { numRuns: 150 },
    );

    // Dedupe window: an identical message+level pushed within 500ms collapses.
    const base = 5_000;
    let state = initialStackState;
    state = reduceStack(state, { type: 'push', item: { level: 'warning', category: 'operational', message: 'Hold applied' } }, base);
    state = reduceStack(state, { type: 'push', item: { level: 'warning', category: 'operational', message: 'Hold applied' } }, base + 499);
    expect(state.history.length).toBe(1);
    state = reduceStack(state, { type: 'push', item: { level: 'warning', category: 'operational', message: 'Hold applied' } }, base + 1_500);
    expect(state.history.length).toBe(2);
  });
});

/**
 * Category classifier properties (task 4.3).
 *
 * **Validates: Requirements 6.7**
 * Feature: ui-ux-hardening, Property 7
 */
const OPERATIONAL_SOURCES: NoticeSource[] = [
  'bunching_escalated',
  'hold_applied',
  'hold_released',
  'scenario_changed',
];

const SYSTEM_SOURCES: NoticeSource[] = [
  'sumo_connected',
  'sumo_disconnected',
  'backend_error',
  'command_failed',
  'role_denied',
];

const ALL_SOURCES: NoticeSource[] = [...OPERATIONAL_SOURCES, ...SYSTEM_SOURCES];

const sourceArb = fc.constantFrom<NoticeSource>(...ALL_SOURCES);

describe('classifyNoticeCategory (ui-ux-hardening property 7)', () => {
  it('assigns the specified category to every NoticeSource in the table', () => {
    const table = new Map<NoticeSource, NotificationCategory>(
      ALL_SOURCES.map((source) => [source, classifyNoticeCategory(source)]),
    );
    for (const source of OPERATIONAL_SOURCES) {
      expect(table.get(source)).toBe('operational');
    }
    for (const source of SYSTEM_SOURCES) {
      expect(table.get(source)).toBe('system');
    }
    // Table coverage: every declared source is classified.
    expect(table.size).toBe(ALL_SOURCES.length);
  });

  it('returns exactly one of the two categories for every source', () => {
    fc.assert(
      fc.property(sourceArb, (source) => {
        const category = classifyNoticeCategory(source);
        expect(category === 'operational' || category === 'system').toBe(true);
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('keeps the operational and system source sets disjoint', () => {
    fc.assert(
      fc.property(fc.subarray(ALL_SOURCES, { minLength: 0, maxLength: ALL_SOURCES.length }), (sources) => {
        const operational = new Set(
          sources.filter((source) => classifyNoticeCategory(source) === 'operational'),
        );
        const system = new Set(
          sources.filter((source) => classifyNoticeCategory(source) === 'system'),
        );
        for (const source of operational) {
          expect(system.has(source)).toBe(false);
        }
        // Every classified source lands in exactly one of the two sets.
        expect(operational.size + system.size).toBe(sources.length);
        return true;
      }),
      { numRuns: 150 },
    );
  });
});

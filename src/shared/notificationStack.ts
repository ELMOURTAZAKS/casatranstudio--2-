/**
 * Pure notification-stack reducer (task 4.1, ui-ux-hardening).
 *
 * Clock-injected, side-effect free model for the stacked notification UI:
 * visible stack capped at five items, auto-expiry for info/warning only,
 * per-item dismissal, and a session-scoped alert history. No React, timer,
 * audio, or DOM access lives here; wiring layers inject `nowMs`.
 *
 * Requirements: 6.1, 6.2, 6.3, 6.4, 6.5.
 */

export type NotificationLevel = 'info' | 'warning' | 'error' | 'critical';

export type NotificationCategory = 'operational' | 'system';

export interface NotificationItem {
  id: string;
  level: NotificationLevel;
  category: NotificationCategory;
  message: string;
  createdAt: number;
  dismissedAt: number | null;
}

export interface StackState {
  /** Currently surfaced items; at most MAX_VISIBLE entries, oldest first. */
  visible: NotificationItem[];
  /** Every pushed item for the session, newest first, deduplicated. */
  history: NotificationItem[];
}

export type StackAction =
  | {
      type: 'push';
      item: Omit<NotificationItem, 'id' | 'createdAt' | 'dismissedAt'>;
    }
  | { type: 'dismiss'; id: string }
  | { type: 'tick' }
  | { type: 'clearHistory' };

export const MAX_VISIBLE = 5;

export const AUTO_DISMISS_MS = 8000;

/** Window within which identical message+level pushes collapse in history. */
export const HISTORY_DEDUPE_MS = 500;

/** Levels that auto-dismiss once AUTO_DISMISS_MS elapses since creation. */
export function autoExpires(level: NotificationLevel): boolean {
  return level === 'info' || level === 'warning';
}

/**
 * Provenance of a notification push (task 4.3, ui-ux-hardening).
 *
 * Operational sources describe the transit operation itself; system sources
 * describe the platform (SUMO link, backend reachability, command transport,
 * authorization).
 */
export type NoticeSource =
  | 'bunching_escalated'
  | 'hold_applied'
  | 'hold_released'
  | 'scenario_changed'
  | 'sumo_connected'
  | 'sumo_disconnected'
  | 'backend_error'
  | 'command_failed'
  | 'role_denied';

/** Pure total classifier from a notification's provenance to its category. */
export function classifyNoticeCategory(source: NoticeSource): NotificationCategory {
  switch (source) {
    case 'bunching_escalated':
    case 'hold_applied':
    case 'hold_released':
    case 'scenario_changed':
      return 'operational';
    case 'sumo_connected':
    case 'sumo_disconnected':
    case 'backend_error':
    case 'command_failed':
    case 'role_denied':
      return 'system';
  }
}

export const initialStackState: StackState = { visible: [], history: [] };

function makeItemId(createdAt: number): string {
  return `${createdAt}-${Math.random().toString(36).slice(2, 10)}`;
}

function withDismissedAt(items: NotificationItem[], id: string, nowMs: number): NotificationItem[] {
  return items.map((item) => (item.id === id ? { ...item, dismissedAt: nowMs } : item));
}

export function reduceStack(state: StackState, action: StackAction, nowMs: number): StackState {
  switch (action.type) {
    case 'push': {
      const item: NotificationItem = {
        ...action.item,
        id: makeItemId(nowMs),
        createdAt: nowMs,
        dismissedAt: null,
      };

      const visible = [...state.visible, item];
      const trimmed =
        visible.length > MAX_VISIBLE ? visible.slice(visible.length - MAX_VISIBLE) : visible;

      const duplicate = state.history.some(
        (entry) =>
          entry.message === item.message &&
          entry.level === item.level &&
          item.createdAt - entry.createdAt <= HISTORY_DEDUPE_MS,
      );
      const history = duplicate ? state.history : [item, ...state.history];

      return { visible: trimmed, history };
    }

    case 'dismiss': {
      // The dismissed item leaves the visible stack immediately and its
      // history entry records when the operator dismissed it.
      return {
        visible: withDismissedAt(
          state.visible.filter((item) => item.id !== action.id),
          action.id,
          nowMs,
        ),
        history: withDismissedAt(state.history, action.id, nowMs),
      };
    }

    case 'tick': {
      const cutoff = nowMs - AUTO_DISMISS_MS;
      return {
        visible: state.visible.filter(
          (item) => item.dismissedAt === null && !(autoExpires(item.level) && item.createdAt <= cutoff),
        ),
        history: state.history,
      };
    }

    case 'clearHistory': {
      return { visible: state.visible, history: [] };
    }
  }
}

/**
 * Pure session-state classifier (task 1.1, ui-ux-hardening).
 *
 * Maps the raw result of a profile load (`GET /api/v1/auth/me`) onto a
 * session outcome the shell can render. The classifier is total: every
 * (httpStatus, thrown) pair yields exactly one outcome. It never touches
 * React, network, or Firebase state; callers in `AuthContext` retain the
 * Firebase user object regardless of the classified outcome.
 *
 * Requirements: 1.3, 1.4, 1.5, 1.6.
 */

/** Outcome kinds for one profile-load attempt against the Orchestrator. */
export type SessionOutcome =
  | 'ok'
  | 'token_expired'
  | 'forbidden'
  | 'backend_error'
  | 'network_error';

/** Classified session state consumed by AppShell rendering decisions. */
export interface SessionState {
  outcome: SessionOutcome;
  reason: string | null;
}

const NETWORK_ERROR_REASON = 'Unable to reach server';
const SERVER_ERROR_REASON = 'Server error. Retrying...';

/** Human-readable text for the non-auth 4xx codes the Orchestrator emits. */
const HTTP_STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  404: 'Not Found',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
};

function isNetworkFailure(thrown: unknown): boolean {
  if (!thrown) {
    return false;
  }
  if (thrown instanceof TypeError) {
    return true;
  }
  if (typeof thrown === 'object') {
    const candidate = thrown as { name?: unknown; message?: unknown };
    const name = typeof candidate.name === 'string' ? candidate.name.toLowerCase() : '';
    const message = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
    return (
      name === 'typeerror' ||
      name === 'aborterror' ||
      message.includes('network') ||
      message.includes('failed to fetch')
    );
  }
  return false;
}

/**
 * Classify one profile-load attempt.
 *
 * @param httpStatus numeric HTTP status when a response arrived, null when
 *   the request never completed (network abort / throw).
 * @param thrown the thrown value when the load path raised, otherwise
 *   null/undefined.
 */
export function classifySession(httpStatus: number | null, thrown: unknown): SessionState {
  if (httpStatus === null) {
    if (thrown === null || thrown === undefined || isNetworkFailure(thrown)) {
      return { outcome: 'network_error', reason: NETWORK_ERROR_REASON };
    }
    // A response-independent failure that is not a network abort (for
    // example a malformed payload) is still a backend-side error.
    return { outcome: 'backend_error', reason: SERVER_ERROR_REASON };
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    return { outcome: 'ok', reason: null };
  }

  if (httpStatus === 401) {
    return {
      outcome: 'token_expired',
      reason: 'Your session has expired. Please verify your account.',
    };
  }

  if (httpStatus === 403) {
    return {
      outcome: 'forbidden',
      reason: 'Access denied. Contact your administrator.',
    };
  }

  if (httpStatus === 500 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return { outcome: 'backend_error', reason: SERVER_ERROR_REASON };
  }

  if (httpStatus >= 400 && httpStatus < 500) {
    const text = HTTP_STATUS_TEXT[httpStatus] ?? 'Request Failed';
    return { outcome: 'backend_error', reason: `HTTP ${httpStatus}: ${text}` };
  }

  // Remaining statuses (1xx, 3xx, exotic 5xx) are treated as backend errors.
  return { outcome: 'backend_error', reason: SERVER_ERROR_REASON };
}

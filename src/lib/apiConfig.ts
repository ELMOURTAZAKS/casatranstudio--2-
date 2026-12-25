/**
 * Centralized API & WebSocket endpoint resolver.
 *
 * - Default (unset env vars): same-origin relative URLs (`/api/v1/...`, `/ws`),
 *   so AI Studio preview (`server.ts` on :3000) and Nginx reverse proxy work
 *   with zero configuration.
 * - Standalone frontend ↔ Spring Boot: set `VITE_API_BASE_URL=http://localhost:8080`
 *   and `VITE_WS_URL=ws://localhost:8080/ws`.
 */

function stripTrailingSlash(raw: string): string {
  return raw.replace(/\/+$/, '');
}

export const API_BASE_URL = stripTrailingSlash(
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || ''
);

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalized}` : normalized;
}

export function wsUrl(path = '/ws'): string {
  const configured = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
  if (configured) {
    return configured;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (API_BASE_URL) {
    const converted = API_BASE_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${converted}${normalized}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalized}`;
}

export function getActiveBackendTarget(): string {
  return API_BASE_URL || 'same-origin (/api/v1 via orchestrator, server.ts preview, or nginx proxy)';
}

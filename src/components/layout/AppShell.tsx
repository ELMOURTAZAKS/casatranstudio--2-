import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bell, LogIn, LogOut, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTransit } from '../../context/TransitStreamContext';
import { resolveSourceBadge } from '../../shared/sourceModeBadge';
import type { NotificationLevel } from '../../shared/notificationStack';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { FloatingMiddleSidebar } from './FloatingMiddleSidebar';
import { ErrorBoundary } from '../ErrorBoundary';

interface HeaderRoute {
  to: string;
  label: string;
  adminOnly?: boolean;
}

const TOP_HEADER_ROUTES: HeaderRoute[] = [
  { to: '/live', label: 'Live Network' },
  { to: '/planning', label: 'Planning' },
  { to: '/fleet', label: 'Fleet' },
  { to: '/incidents', label: 'Incidents' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/reports', label: 'Reports' },
];

const MOBILE_HEADER_ROUTES: HeaderRoute[] = [
  ...TOP_HEADER_ROUTES,
  { to: '/time-space', label: 'Time-Space' },
  { to: '/notifications', label: 'Notifications' },
  { to: '/ml', label: 'ML Engine' },
  { to: '/studio', label: 'GTFS & SUMO' },
  { to: '/admin', label: 'Admin', adminOnly: true },
];

/** Left accent color for each notification level (task 4.6). */
const LEVEL_ACCENT_CLASS: Record<NotificationLevel, string> = {
  info: 'bg-blue-500',
  warning: 'bg-amber-400',
  error: 'bg-red-500',
  critical: 'bg-red-700',
};

/** Text color for the level tag rendered on history rows (Requirement 10.1). */
const LEVEL_TEXT_CLASS: Record<NotificationLevel, string> = {
  info: 'text-blue-600',
  warning: 'text-amber-600',
  error: 'text-red-600',
  critical: 'text-red-700',
};

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

export const AppShell: React.FC = () => {
  const navigate = useNavigate();
  const { profile, permissions, sessionState, refreshProfile, authError, signOut, clearAuthError } =
    useAuth();
  const {
    snapshot,
    error,
    notifications,
    alertHistory,
    dismissNotice,
    pushNotice,
    clearAlertHistory,
    setAutoEqualize,
  } = useTransit();
  const { navSidebarMode, setNavSidebarMode } = useWorkspaceStore();
  const [historyOpen, setHistoryOpen] = useState(false);

  const visibleMobileRoutes = MOBILE_HEADER_ROUTES.filter(
    (item) => !item.adminOnly || profile?.role === 'ADMIN'
  );

  // Surface one system-category error notification per ok -> failure
  // transition of the profile session (task 1.5, Requirement 1.2).
  const prevSessionOutcomeRef = useRef(sessionState.outcome);
  useEffect(() => {
    const previous = prevSessionOutcomeRef.current;
    prevSessionOutcomeRef.current = sessionState.outcome;
    if (sessionState.outcome !== 'ok' && previous === 'ok') {
      pushNotice(
        'error',
        sessionState.reason ?? 'Backend unavailable — your session is still active.',
        'system',
      );
    }
  }, [sessionState, pushNotice]);

  const handleToggleAutoEqualize = async () => {
    if (!snapshot) return;
    if (!permissions.canOperateLiveSim) {
      pushNotice(
        'warning',
        profile
          ? `Role ${profile.role} is read-only on live SUMO controls (Dispatcher or Admin required).`
          : 'Sign in with Google to toggle real-time Auto-Equalize holding.'
      );
      return;
    }
    await setAutoEqualize(!snapshot.config.autoEqualizeEnabled);
  };

  if (!snapshot) {
    return (
      <div className="flex h-screen w-screen flex-col bg-slate-50">
        {/* Minimal top bar so the user knows they're in the app */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-5">
          <span className="text-sm font-bold text-slate-900">Casabus Transit Studio</span>
          {!profile && (
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </button>
          )}
        </header>
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-sm text-center space-y-3">
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
            <p className="text-sm font-medium text-slate-700">
              {error ? 'Connection error' : 'Connecting to simulator...'}
            </p>
            {error && (
              <p className="text-xs text-red-600">{error}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const sourceBadge = resolveSourceBadge(
    snapshot.traciStatus?.connected ?? false,
    snapshot.config?.sourceMode ?? 'INTERNAL_PHYSICS'
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Persistent Top Bar (3-Zone Header) */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5">
        {/* Zone 1: Brand Wordmark */}
        <button
          type="button"
          onClick={() => navigate('/live')}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Casabus Transit Studio
        </button>

        {/* Zone 2: Clean Underlined Primary Tabs */}
        <nav
          aria-label="Primary workspace navigation"
          className="hidden lg:flex items-center gap-6 text-sm font-medium"
        >
          {TOP_HEADER_ROUTES.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `relative py-4 text-sm transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'font-semibold text-blue-600'
                    : 'text-slate-600 hover:text-slate-900'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {item.label}
                  {isActive && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-blue-600" />
                  )}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        {/* Zone 3: Source badge + Primary CTA + Operator Session + Alerts */}
        <div className="flex items-center gap-2.5 shrink-0">
          {/* SUMO source-mode badge (task 3.3, Requirement 3) */}
          <button
            type="button"
            onClick={() => navigate('/studio')}
            title={sourceBadge === 'SUMO' ? 'Simulation: Eclipse SUMO TraCI (click to manage)' : 'Simulation: Internal Physics (click to manage)'}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
              sourceBadge === 'SUMO'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            {sourceBadge === 'SUMO' ? '⬡ SUMO' : '◎ SIM'}
          </button>

          <button
            type="button"
            onClick={() => void handleToggleAutoEqualize()}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              snapshot.config.autoEqualizeEnabled
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">
              {snapshot.config.autoEqualizeEnabled ? 'Auto-Equalize: On' : 'Enable Auto-Equalize'}
            </span>
          </button>

          {profile ? (
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1">
              <div className="hidden sm:block text-right leading-tight">
                <div className="text-[11px] font-semibold text-slate-900 truncate max-w-[130px]">
                  {profile.displayName}
                </div>
                <div className="text-[10px] font-mono font-bold text-blue-700">
                  {profile.role}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void signOut()}
                title="Sign out"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <LogOut className="h-3 w-3" />
                <span className="hidden md:inline">Sign Out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              
              onClick={() => navigate("/login")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <LogIn className="h-3.5 w-3.5 text-blue-600" />
              Sign In
            </button>
          )}

          {/* Alert history bell (task 4.6, Requirement 10) */}
          <button
            type="button"
            onClick={() => setHistoryOpen((open) => !open)}
            title="Alert history"
            aria-label="Toggle alert history"
            className="relative inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-100 cursor-pointer"
          >
            <Bell className="h-4 w-4" />
            {notifications.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white">
                {notifications.length}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Mobile & Tablet Horizontal Tab Bar (< lg) */}
      <nav
        aria-label="Mobile workspace navigation"
        className="flex lg:hidden shrink-0 items-center gap-4 overflow-x-auto border-b border-slate-200 bg-white px-4 text-xs font-medium"
      >
        {visibleMobileRoutes.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              `relative py-2.5 whitespace-nowrap shrink-0 transition-colors ${
                isActive ? 'font-semibold text-blue-600' : 'text-slate-600 hover:text-slate-900'
              }`
            }
          >
            {({ isActive }) => (
              <>
                {item.label}
                {isActive && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-blue-600" />
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {/* Banners */}
      {authError && (
        <div className="flex items-center justify-between border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-900">
          <span>{authError}</span>
          <button
            type="button"
            onClick={clearAuthError}
            className="text-red-700 hover:text-red-900 cursor-pointer"
            aria-label="Dismiss auth error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Backend-error strip with Retry (task 1.5, Requirement 1.2) */}
      {sessionState.outcome !== 'ok' && (
        <div className="flex items-center justify-between gap-4 border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-900">
          <span>
            <span className="font-bold">
              {sessionState.outcome === 'backend_error' || sessionState.outcome === 'network_error'
                ? 'Backend unreachable'
                : 'Session could not be verified'}
            </span>{' '}
            — your session is still active.{' '}
            {sessionState.reason ?? 'The backend did not respond correctly.'}
          </span>
          <button
            type="button"
            onClick={() => void refreshProfile()}
            className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Middle-Floating Left Navigation Sidebar + Full-Width Routed Workspace */}
      <FloatingMiddleSidebar
        mode={navSidebarMode}
        userRole={profile?.role}
        onChangeMode={setNavSidebarMode}
      />

      <main className="flex-1 min-w-0 min-h-0 overflow-hidden">
        <ErrorBoundary><Outlet /></ErrorBoundary>
      </main>

      {/* Notification stack (task 4.6, Requirements 6.3, 6.4) */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-40 flex w-full max-w-sm flex-col gap-2">
        {notifications.map((item) => (
          <div
            key={item.id}
            role={item.level === 'info' || item.level === 'warning' ? 'status' : 'alert'}
            className="pointer-events-auto flex max-w-sm items-stretch gap-2 overflow-hidden rounded-xl border border-slate-200 bg-white p-3 shadow-md transition-transform duration-300 ease-out"
          >
            <span className={`w-1.5 shrink-0 rounded-full ${LEVEL_ACCENT_CLASS[item.level]}`} />
            <span className="min-w-0 flex-1">
              <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                {item.category}
              </span>
              <span className="mt-0.5 block text-xs text-slate-800">{item.message}</span>
            </span>
            <button
              type="button"
              onClick={() => dismissNotice(item.id)}
              className="shrink-0 self-start text-slate-400 transition-colors hover:text-slate-700 cursor-pointer"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      {/* Alert History drawer (task 4.6, Requirement 10) */}
      {historyOpen && (
        <aside className="fixed inset-y-0 right-0 z-50 flex w-80 flex-col border-l border-slate-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-bold text-slate-900">Alert History</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => clearAlertHistory()}
                className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-red-600 transition-colors hover:bg-red-50 cursor-pointer"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="text-slate-400 transition-colors hover:text-slate-700 cursor-pointer"
                aria-label="Close alert history"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {alertHistory.length === 0 ? (
              <p className="text-xs text-slate-500">No alerts yet</p>
            ) : (
              <ul className="space-y-2">
                {alertHistory.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-stretch gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2"
                  >
                    <span
                      className={`w-1.5 shrink-0 rounded-full ${LEVEL_ACCENT_CLASS[item.level]}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-400">
                          {formatClock(item.createdAt)}
                        </span>
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wide ${LEVEL_TEXT_CLASS[item.level]}`}
                        >
                          {item.level}
                        </span>
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          {item.category}
                        </span>
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-800">{item.message}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};

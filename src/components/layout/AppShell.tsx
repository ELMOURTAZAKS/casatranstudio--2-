import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { LogIn, LogOut, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTransit } from '../../context/TransitStreamContext';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { FloatingMiddleSidebar } from './FloatingMiddleSidebar';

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
];

const MOBILE_HEADER_ROUTES: HeaderRoute[] = [
  ...TOP_HEADER_ROUTES,
  { to: '/time-space', label: 'Time-Space' },
  { to: '/ml', label: 'ML Engine' },
  { to: '/studio', label: 'GTFS & SUMO' },
  { to: '/admin', label: 'Admin', adminOnly: true },
];

export const AppShell: React.FC = () => {
  const navigate = useNavigate();
  const { profile, permissions, authError, signOut, clearAuthError } = useAuth();
  const { snapshot, error, notice, dismissNotice, pushNotice, setAutoEqualize } = useTransit();
  const { navSidebarMode, setNavSidebarMode } = useWorkspaceStore();

  const visibleMobileRoutes = MOBILE_HEADER_ROUTES.filter(
    (item) => !item.adminOnly || profile?.role === 'ADMIN'
  );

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
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-base font-bold text-slate-900">Casabus Transit Studio</h1>
          <p className="mt-2 text-xs text-slate-500">
            {error
              ? `Connection error: ${error}`
              : 'Connecting to Casablanca transit simulator...'}
          </p>
          {!profile && (
            <button
              type="button"
              onClick={() => navigate("/login")}
              
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <LogIn className="h-3.5 w-3.5" />
              'Sign in with Google'
            </button>
          )}
          {authError && (
            <p className="mt-2 text-xs text-red-600">{authError}</p>
          )}
        </div>
      </div>
    );
  }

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

        {/* Zone 3: Primary CTA + Operator Session */}
        <div className="flex items-center gap-2.5 shrink-0">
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
              'Sign In'
            </button>
          )}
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

      {notice && (
        <div
          className={`flex items-center justify-between border-b px-5 py-2 text-xs ${
            notice.level === 'error'
              ? 'border-red-200 bg-red-50 text-red-900'
              : notice.level === 'warning'
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-blue-200 bg-blue-50 text-blue-900'
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={dismissNotice}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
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
        <Outlet />
      </main>
    </div>
  );
};

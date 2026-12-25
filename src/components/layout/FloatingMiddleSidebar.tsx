import React, { useEffect, useRef } from 'react';
import { NavLink } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bus,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Layers,
  MapPin,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import type { NavSidebarMode } from '../../store/useWorkspaceStore';
import type { UserRole } from '../../shared/rbacPolicy';

export interface SidebarNavRoute {
  to: string;
  label: string;
  description: string;
  section: 'Operations' | 'Planning & Assets' | 'Telemetry' | 'Platform';
  icon: React.FC<{ className?: string }>;
  adminOnly?: boolean;
}

export const SIDEBAR_NAV_ROUTES: SidebarNavRoute[] = [
  {
    to: '/live',
    label: 'Live Network',
    description: 'Real-time map, TraCI & holds',
    section: 'Operations',
    icon: MapPin,
  },
  {
    to: '/incidents',
    label: 'Incidents',
    description: 'Blockages & speed throttles',
    section: 'Operations',
    icon: ShieldAlert,
  },
  {
    to: '/planning',
    label: 'Service Planning',
    description: '4-phase drafts, blocks & publish',
    section: 'Planning & Assets',
    icon: CalendarClock,
  },
  {
    to: '/fleet',
    label: 'Fleet & Depots',
    description: 'Buses, reserves & commissioning',
    section: 'Planning & Assets',
    icon: Bus,
  },
  {
    to: '/analytics',
    label: 'Analytics & KPIs',
    description: 'Headway CV, bunching & wait',
    section: 'Telemetry',
    icon: BarChart3,
  },
  {
    to: '/time-space',
    label: 'Time-Space',
    description: '1-D Buskit corridor trajectories',
    section: 'Telemetry',
    icon: Activity,
  },
  {
    to: '/ml',
    label: 'ML Engine',
    description: 'XGBoost ETA & arrival audits',
    section: 'Telemetry',
    icon: Cpu,
  },
  {
    to: '/studio',
    label: 'GTFS, SUMO & DBs',
    description: 'PostgreSQL, MongoDB & TraCI',
    section: 'Platform',
    icon: Layers,
  },
  {
    to: '/admin',
    label: 'Admin & RBAC',
    description: 'Operator roles & permissions',
    section: 'Platform',
    icon: Users,
    adminOnly: true,
  },
];

const SECTIONS = ['Operations', 'Planning & Assets', 'Telemetry', 'Platform'] as const;

interface FloatingMiddleSidebarProps {
  mode: NavSidebarMode;
  userRole: UserRole | null | undefined;
  onChangeMode: (mode: NavSidebarMode) => void;
}

export const FloatingMiddleSidebar: React.FC<FloatingMiddleSidebarProps> = ({
  mode,
  userRole,
  onChangeMode,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (mode === 'closed') return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChangeMode('closed');
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onChangeMode('closed');
      }
    };
    window.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [mode, onChangeMode]);

  const visibleRoutes = SIDEBAR_NAV_ROUTES.filter(
    (item) => !item.adminOnly || userRole === 'ADMIN'
  );

  // State 0: Small floating trigger button centered vertically on the left edge
  if (mode === 'closed') {
    return (
      <div
        ref={containerRef}
        className="fixed left-0 top-1/2 -translate-y-1/2 z-40"
      >
        <button
          type="button"
          onClick={() => onChangeMode('compact')}
          aria-label="Open navigation sidebar"
          title="Open studio navigation"
          className="flex h-12 w-4 items-center justify-center rounded-r-lg border border-l-0 border-slate-200 bg-white/95 text-slate-500 shadow-sm backdrop-blur-sm transition-all hover:w-6 hover:bg-white hover:text-blue-600 cursor-pointer"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  const isExpanded = mode === 'expanded';

  // State 1 (compact icon dock) & State 2 (expanded dock), floating in the vertical middle
  return (
    <aside
      ref={containerRef}
      aria-label="Studio navigation"
      className={`fixed left-3 top-1/2 -translate-y-1/2 z-40 flex max-h-[calc(100vh-5.5rem)] flex-col rounded-2xl border border-slate-200 bg-white/95 shadow-xl backdrop-blur-md transition-all duration-150 ${
        isExpanded ? 'w-60' : 'w-14'
      }`}
    >
      {/* Top control strip */}
      <div
        className={`flex shrink-0 items-center border-b border-slate-100 ${
          isExpanded ? 'justify-between px-3 py-2.5' : 'flex-col gap-1 py-2'
        }`}
      >
        {isExpanded && (
          <span className="text-[11px] font-bold tracking-tight text-slate-900">
            Workspace Routes
          </span>
        )}
        <div className={`flex items-center gap-1 ${isExpanded ? '' : 'flex-col'}`}>
          <button
            type="button"
            onClick={() => onChangeMode(isExpanded ? 'compact' : 'expanded')}
            aria-label={isExpanded ? 'Collapse sidebar to icons' : 'Expand sidebar labels'}
            title={isExpanded ? 'Compact icons' : 'Expand sidebar'}
            className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-blue-600 cursor-pointer"
          >
            {isExpanded ? (
              <ChevronLeft className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangeMode('closed')}
            aria-label="Hide navigation sidebar"
            title="Hide sidebar"
            className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Separated sections & icons */}
      <nav className="flex-1 overflow-y-auto py-2 px-1.5 space-y-2">
        {SECTIONS.map((section, sectionIdx) => {
          const items = visibleRoutes.filter((r) => r.section === section);
          if (items.length === 0) return null;

          return (
            <div
              key={section}
              className={sectionIdx > 0 ? 'border-t border-slate-100 pt-2' : ''}
            >
              {isExpanded && (
                <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {section}
                </div>
              )}
              <div className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      title={!isExpanded ? `${item.label} — ${item.description}` : undefined}
                      onClick={() => onChangeMode('closed')}
                      className={({ isActive }) =>
                        `group flex items-center rounded-xl transition-colors ${
                          isExpanded
                            ? 'justify-between gap-2.5 px-2.5 py-2'
                            : 'justify-center h-9 w-10 mx-auto'
                        } ${
                          isActive
                            ? 'bg-blue-50 text-blue-700'
                            : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive
                                  ? 'text-blue-600'
                                  : 'text-slate-500 group-hover:text-slate-800'
                              }`}
                            />
                            {isExpanded && (
                              <div className="min-w-0">
                                <div
                                  className={`text-xs truncate ${
                                    isActive ? 'font-semibold text-blue-700' : 'font-medium'
                                  }`}
                                >
                                  {item.label}
                                </div>
                                <div className="text-[10px] text-slate-500 truncate">
                                  {item.description}
                                </div>
                              </div>
                            )}
                          </div>
                          {isExpanded && isActive && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600" />
                          )}
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>
    </aside>
  );
};

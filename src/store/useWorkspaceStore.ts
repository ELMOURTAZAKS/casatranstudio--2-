import { create } from 'zustand';
import type { DirectionFilter, TransitRoute, TransitStop } from '../shared/types';

export interface SelectedStopRef {
  stop: TransitStop;
  route: TransitRoute;
}

export type NavSidebarMode = 'closed' | 'compact' | 'expanded';

interface WorkspaceState {
  navSidebarMode: NavSidebarMode;
  controlsRailOpen: boolean;
  controlsCollapsed: boolean;
  inspectorOpen: boolean;
  selectedRouteId: string | 'ALL';
  selectedBusId: string | null;
  selectedStop: SelectedStopRef | null;
  directionFilter: DirectionFilter;
  showStops: boolean;
  followBus: boolean;
  cpSatOpen: boolean;

  setNavSidebarMode: (mode: NavSidebarMode) => void;
  setControlsRailOpen: (open: boolean) => void;
  setControlsCollapsed: (collapsed: boolean) => void;
  setInspectorOpen: (open: boolean) => void;
  setSelectedRouteId: (routeId: string | 'ALL') => void;
  setSelectedBusId: (busId: string | null) => void;
  setSelectedStop: (stop: SelectedStopRef | null) => void;
  setDirectionFilter: (dir: DirectionFilter) => void;
  setShowStops: (show: boolean) => void;
  setFollowBus: (follow: boolean) => void;
  setCpSatOpen: (open: boolean) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  navSidebarMode: 'closed',
  controlsRailOpen: true,
  controlsCollapsed: false,
  inspectorOpen: true,
  selectedRouteId: 'ALL',
  selectedBusId: null,
  selectedStop: null,
  directionFilter: 'ALL',
  showStops: true,
  followBus: false,
  cpSatOpen: false,

  setNavSidebarMode: (navSidebarMode) => set({ navSidebarMode }),
  setControlsRailOpen: (controlsRailOpen) => set({ controlsRailOpen }),
  setControlsCollapsed: (controlsCollapsed) => set({ controlsCollapsed }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setSelectedRouteId: (selectedRouteId) => set({ selectedRouteId }),
  setSelectedBusId: (selectedBusId) => set({ selectedBusId }),
  setSelectedStop: (selectedStop) => set({ selectedStop }),
  setDirectionFilter: (directionFilter) => set({ directionFilter }),
  setShowStops: (showStops) => set({ showStops }),
  setFollowBus: (followBus) => set({ followBus }),
  setCpSatOpen: (cpSatOpen) => set({ cpSatOpen }),
}));

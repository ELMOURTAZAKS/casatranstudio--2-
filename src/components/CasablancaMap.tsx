import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  AdvancedMarkerAnchorPoint,
  APILoadingStatus,
  CollisionBehavior,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  ArrowLeftRight,
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  Map as MapIcon,
  Navigation,
  Satellite,
  TrafficCone,
} from 'lucide-react';
import { CasablancaFallbackMap } from './CasablancaFallbackMap';
import type {
  DirectionFilter,
  MapStyleMode,
  SimulatedBus,
  TransitRoute,
  TransitStop,
} from '../shared/types';

interface CasablancaMapProps {
  routes: TransitRoute[];
  buses: SimulatedBus[];
  selectedRouteId: string | 'ALL';
  selectedBusId: string | null;
  selectedStopId: string | null;
  showStops: boolean;
  onToggleStops: () => void;
  directionFilter: DirectionFilter;
  onChangeDirectionFilter: (dir: DirectionFilter) => void;
  followBus: boolean;
  onDisableFollow: () => void;
  onSelectBus: (busId: string | null) => void;
  onSelectStop: (stop: TransitStop, route: TransitRoute) => void;
}

const CASABLANCA_CENTER = { lat: 33.5865, lng: -7.6038 };

function RoutePolylinesLayer({
  routes,
  selectedRouteId,
  selectedBusRouteId,
  directionFilter,
  showDirectionArrows,
}: {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  selectedBusRouteId: string | null;
  directionFilter: DirectionFilter;
  showDirectionArrows: boolean;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const coreLib = useMapsLibrary('core');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  useEffect(() => {
    if (!map || !mapsLib || !coreLib) return;

    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    const activeRouteFocus = selectedBusRouteId ?? (selectedRouteId === 'ALL' ? null : selectedRouteId);

    const created: google.maps.Polyline[] = [];
    routes.forEach((route) => {
      const isFocused = activeRouteFocus === null || activeRouteFocus === route.routeId;
      const basePath = route.shape.map((pt) => ({ lat: pt.lat, lng: pt.lng }));
      const path = directionFilter === 'INBOUND' ? [...basePath].reverse() : basePath;
      const baseWeight = isFocused ? (activeRouteFocus === route.routeId ? 5 : 3.2) : 2;

      if (isFocused) {
        const casing = new mapsLib.Polyline({
          path,
          strokeColor: '#FFFFFF',
          strokeOpacity: 0.88,
          strokeWeight: baseWeight + 2.5,
          zIndex: activeRouteFocus === route.routeId ? 11 : 8,
          map,
        });
        created.push(casing);
      }

      const icons: google.maps.IconSequence[] | undefined =
        showDirectionArrows && isFocused
          ? [
              {
                icon: {
                  path: coreLib.SymbolPath.FORWARD_CLOSED_ARROW,
                  scale: activeRouteFocus === route.routeId ? 3.2 : 2.3,
                  strokeColor: '#FFFFFF',
                  strokeWeight: 1.2,
                  fillColor: route.color,
                  fillOpacity: 1,
                },
                offset: '60px',
                repeat: activeRouteFocus === route.routeId ? '130px' : '220px',
              },
            ]
          : undefined;

      const line = new mapsLib.Polyline({
        path,
        strokeColor: route.color,
        strokeOpacity: isFocused ? 0.92 : 0.2,
        strokeWeight: baseWeight,
        icons,
        zIndex: activeRouteFocus === route.routeId ? 12 : isFocused ? 9 : 2,
        map,
      });
      created.push(line);
    });

    polylinesRef.current = created;

    return () => {
      created.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, [map, mapsLib, coreLib, routes, selectedRouteId, selectedBusRouteId, directionFilter, showDirectionArrows]);

  return null;
}

function TrafficLayerOverlay({ enabled }: { enabled: boolean }) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib || !enabled) return;
    const layer = new mapsLib.TrafficLayer({ map });
    return () => {
      layer.setMap(null);
    };
  }, [map, mapsLib, enabled]);

  return null;
}

function RouteCameraFitter({
  routes,
  selectedRouteId,
  selectedBus,
  followBus,
  recenterSignal,
}: {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  selectedBus: SimulatedBus | null;
  followBus: boolean;
  recenterSignal: number;
}) {
  const map = useMap();
  const coreLib = useMapsLibrary('core');
  const lastFittedRouteRef = useRef<string | null>(null);
  const lastRecenterRef = useRef<number>(0);
  const lastFollowBusIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!map || !coreLib || followBus) return;
    const forceRecenter = recenterSignal !== lastRecenterRef.current;
    if (!forceRecenter && lastFittedRouteRef.current === selectedRouteId) return;
    lastFittedRouteRef.current = selectedRouteId;
    lastRecenterRef.current = recenterSignal;

    const targetRoutes =
      selectedRouteId === 'ALL'
        ? routes
        : routes.filter((r) => r.routeId === selectedRouteId);

    if (targetRoutes.length === 0) return;
    const bounds = new coreLib.LatLngBounds();
    targetRoutes.forEach((r) => {
      r.shape.forEach((pt) => bounds.extend({ lat: pt.lat, lng: pt.lng }));
    });
    map.fitBounds(bounds, { top: 64, right: 44, bottom: 44, left: 44 });
  }, [map, coreLib, routes, selectedRouteId, followBus, recenterSignal]);

  // Continuous smooth camera follow when Follow Bus is locked
  useEffect(() => {
    if (!map || !selectedBus) {
      lastFollowBusIdRef.current = null;
      return;
    }

    if (followBus) {
      if (lastFollowBusIdRef.current !== selectedBus.busId) {
        lastFollowBusIdRef.current = selectedBus.busId;
        const currentZoom = map.getZoom() ?? 12;
        if (currentZoom < 17) {
          map.setZoom(17);
        }
      }
      map.panTo({ lat: selectedBus.lat, lng: selectedBus.lng });
    } else {
      lastFollowBusIdRef.current = null;
    }
  }, [map, followBus, selectedBus?.busId, selectedBus?.lat, selectedBus?.lng]);

  // One-time pan when selecting a bus (even when follow is off)
  const lastSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!map || !selectedBus) {
      lastSelectedIdRef.current = null;
      return;
    }
    if (lastSelectedIdRef.current !== selectedBus.busId) {
      lastSelectedIdRef.current = selectedBus.busId;
      map.panTo({ lat: selectedBus.lat, lng: selectedBus.lng });
    }
  }, [map, selectedBus]);

  return null;
}

function BusMarker({
  bus,
  isSelected,
  showLabels,
  onSelect,
}: {
  bus: SimulatedBus;
  isSelected: boolean;
  showLabels: boolean;
  onSelect: (busId: string, marker: google.maps.marker.AdvancedMarkerElement | null) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();

  const statusColors =
    bus.state === 'HOLDING'
      ? { stroke: '#D97706', body: '#FEF3C7', roof: '#F59E0B', pillBg: '#FFFBEB', text: '#92400E', badge: `${Math.ceil(bus.activeHoldRemainingSec)}s` }
      : bus.bunchingStatus === 'BUNCHED'
      ? { stroke: '#DC2626', body: '#FEE2E2', roof: '#EF4444', pillBg: '#FEF2F2', text: '#991B1B', badge: 'BUNCH' }
      : bus.bunchingStatus === 'CONVERGING'
      ? { stroke: '#D97706', body: '#FEF3C7', roof: '#F59E0B', pillBg: '#FFFBEB', text: '#92400E', badge: 'CONV' }
      : { stroke: isSelected ? '#1D4ED8' : '#0F172A', body: '#FFFFFF', roof: bus.routeColor, pillBg: '#FFFFFF', text: '#0F172A', badge: null };

  const zIndex = isSelected ? 1000 : bus.bunchingStatus === 'BUNCHED' ? 650 : 400;

  return (
    <AdvancedMarker
      ref={markerRef}
      position={{ lat: bus.lat, lng: bus.lng }}
      zIndex={zIndex}
      anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
      collisionBehavior={CollisionBehavior.REQUIRED}
      onClick={() => onSelect(bus.busId, marker)}
      title={`${bus.fleetCode} (${bus.direction}) · ${bus.speedKmh} km/h · ${bus.nextStopName}`}
    >
      <div
        className="group relative flex flex-col items-center cursor-pointer select-none transition-transform duration-150"
        style={{ transform: isSelected ? 'scale(1.16)' : 'scale(1)' }}
      >
        {/* Horizontal readable route + direction pill */}
        {(showLabels || isSelected || bus.bunchingStatus === 'BUNCHED') && (
          <div
            className="mb-0.5 flex items-center gap-1 rounded-md border px-1.5 py-0.5 shadow-sm leading-none"
            style={{
              backgroundColor: statusColors.pillBg,
              borderColor: isSelected ? '#1A73E8' : statusColors.stroke,
            }}
          >
            <span
              className="inline-flex h-3.5 min-w-[22px] items-center justify-center rounded px-1 text-[9px] font-bold text-white"
              style={{ backgroundColor: bus.routeColor }}
            >
              {bus.routeShortName}
            </span>
            <span className="font-mono tabular-nums text-[10px] font-semibold text-slate-900">
              {bus.fleetCode.split('-')[1] ?? bus.fleetCode}
            </span>
            <span
              className={`font-mono text-[8.5px] font-bold ${
                bus.direction === 'INBOUND' ? 'text-indigo-700' : 'text-slate-500'
              }`}
              title={bus.direction}
            >
              {bus.direction === 'INBOUND' ? '←' : '→'}
            </span>
            {statusColors.badge && (
              <span
                className="font-mono tabular-nums text-[8.5px] font-bold"
                style={{ color: statusColors.text }}
              >
                {statusColors.badge}
              </span>
            )}
          </div>
        )}

        {/* Top-down directional bus SVG rotated along street bearing (0 deg = North/up) */}
        <div className="relative flex items-center justify-center">
          {bus.bunchingStatus === 'BUNCHED' && (
            <span
              className="absolute h-8 w-8 rounded-full bg-red-500/20 ring-1 ring-red-400/50"
              aria-hidden="true"
            />
          )}
          <svg
            width="22"
            height="34"
            viewBox="0 0 24 38"
            className="drop-shadow-sm"
            style={{ transform: `rotate(${Math.round(bus.bearing)}deg)` }}
            aria-hidden="true"
          >
            {/* Outer chassis */}
            <rect
              x="4"
              y="3"
              width="16"
              height="32"
              rx="4.5"
              fill={statusColors.body}
              stroke={statusColors.stroke}
              strokeWidth={isSelected ? 2 : 1.5}
            />
            {/* Front headlights */}
            <rect x="6.5" y="2.2" width="3" height="1.6" rx="0.8" fill="#FACC15" />
            <rect x="14.5" y="2.2" width="3" height="1.6" rx="0.8" fill="#FACC15" />
            {/* Panoramic front windshield */}
            <path
              d="M6 8.5 C6 6.2, 18 6.2, 18 8.5 L17.4 11.8 L6.6 11.8 Z"
              fill="#1E293B"
            />
            {/* Route color roof stripe & AC units */}
            <rect x="6.8" y="13.2" width="10.4" height="15.2" rx="2" fill={statusColors.roof} fillOpacity="0.92" />
            <rect x="8.5" y="15.2" width="7" height="4.2" rx="1" fill="#FFFFFF" fillOpacity="0.85" />
            <rect x="8.5" y="21.5" width="7" height="4.2" rx="1" fill="#FFFFFF" fillOpacity="0.85" />
            {/* Rear window */}
            <rect x="7" y="30" width="10" height="2.4" rx="1" fill="#334155" />
            {/* Side mirrors */}
            <rect x="2.2" y="7.5" width="2" height="3.2" rx="0.8" fill={statusColors.stroke} />
            <rect x="19.8" y="7.5" width="2" height="3.2" rx="0.8" fill={statusColors.stroke} />
          </svg>
        </div>
      </div>
    </AdvancedMarker>
  );
}

export const CasablancaMap: React.FC<CasablancaMapProps> = ({
  routes,
  buses,
  selectedRouteId,
  selectedBusId,
  selectedStopId,
  showStops,
  onToggleStops,
  directionFilter,
  onChangeDirectionFilter,
  followBus,
  onDisableFollow,
  onSelectBus,
  onSelectStop,
}) => {
  const apiLoadingStatus = useApiLoadingStatus();
  const [authFailed, setAuthFailed] = useState(false);
  const [mapStyle, setMapStyle] = useState<MapStyleMode>('roadmap');
  const [showTraffic, setShowTraffic] = useState(false);
  const [showDirectionArrows, setShowDirectionArrows] = useState(true);
  const [showBusLabels, setShowBusLabels] = useState(true);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [infoStop, setInfoStop] = useState<{
    stop: TransitStop;
    route: TransitRoute;
    anchor: google.maps.marker.AdvancedMarkerElement;
  } | null>(null);

  useEffect(() => {
    (window as any).gm_authFailure = () => {
      setAuthFailed(true);
    };
    return () => {
      delete (window as any).gm_authFailure;
    };
  }, []);

  const selectedBus = useMemo(
    () => buses.find((b) => b.busId === selectedBusId) ?? null,
    [buses, selectedBusId]
  );

  const visibleRoutes = useMemo(
    () =>
      selectedRouteId === 'ALL'
        ? routes
        : routes.filter((r) => r.routeId === selectedRouteId),
    [routes, selectedRouteId]
  );

  const visibleBuses = useMemo(() => {
    return buses.filter((b) => {
      if (selectedRouteId !== 'ALL' && b.routeId !== selectedRouteId) return false;
      if (directionFilter !== 'ALL' && b.direction !== directionFilter) return false;
      return true;
    });
  }, [buses, selectedRouteId, directionFilter]);

  const handleBusClick = useCallback(
    (busId: string) => {
      setInfoStop(null);
      onSelectBus(busId);
    },
    [onSelectBus]
  );

  if (
    authFailed ||
    apiLoadingStatus === APILoadingStatus.FAILED ||
    apiLoadingStatus === APILoadingStatus.AUTH_FAILURE
  ) {
    return (
      <CasablancaFallbackMap
        routes={routes}
        buses={buses}
        selectedRouteId={selectedRouteId}
        selectedBusId={selectedBusId}
        selectedStopId={selectedStopId}
        showStops={showStops}
        followBus={followBus}
        reasonNotice="Vector Map Mode · Google Maps auth failed or invalid API key"
        onDisableFollow={onDisableFollow}
        onSelectBus={onSelectBus}
        onSelectStop={onSelectStop}
      />
    );
  }

  return (
    <div className="relative h-full w-full">
      <GoogleMap
        defaultCenter={CASABLANCA_CENTER}
        defaultZoom={12}
        minZoom={11}
        maxZoom={20}
        mapId="DEMO_MAP_ID"
        mapTypeId={mapStyle}
        gestureHandling="greedy"
        disableDefaultUI={false}
        streetViewControl={false}
        mapTypeControl={false}
        fullscreenControl={false}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '100%' }}
        onDragstart={() => {
          if (followBus) onDisableFollow();
        }}
        onClick={() => {
          setInfoStop(null);
        }}
      >
        <TrafficLayerOverlay enabled={showTraffic} />
        <RoutePolylinesLayer
          routes={routes}
          selectedRouteId={selectedRouteId}
          selectedBusRouteId={selectedBus?.routeId ?? null}
          directionFilter={directionFilter}
          showDirectionArrows={showDirectionArrows}
        />
        <RouteCameraFitter
          routes={routes}
          selectedRouteId={selectedRouteId}
          selectedBus={selectedBus}
          followBus={followBus}
          recenterSignal={recenterSignal}
        />

        {showStops &&
          visibleRoutes.map((route) =>
            route.stops.map((stop) => {
              const isSelectedStop = selectedStopId === stop.stopId;
              const isBusRoute = selectedBus?.routeId === route.routeId || selectedRouteId === route.routeId;
              return (
                <StopMarker
                  key={`${route.routeId}_${stop.stopId}`}
                  stop={stop}
                  route={route}
                  isSelected={isSelectedStop}
                  emphasized={isBusRoute}
                  alwaysShow={selectedRouteId !== 'ALL'}
                  onSelect={(marker) => {
                    if (marker) {
                      setInfoStop({ stop, route, anchor: marker });
                    }
                    onSelectStop(stop, route);
                  }}
                />
              );
            })
          )}

        {visibleBuses.map((bus) => (
          <BusMarker
            key={bus.busId}
            bus={bus}
            isSelected={bus.busId === selectedBusId}
            showLabels={showBusLabels}
            onSelect={handleBusClick}
          />
        ))}

        {infoStop && (
          <InfoWindow
            anchor={infoStop.anchor}
            onCloseClick={() => setInfoStop(null)}
            pixelOffset={[0, -6]}
          >
            <div className="min-w-[190px] p-0.5 text-slate-900">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">
                  {infoStop.stop.stopName}
                </span>
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
                  style={{ backgroundColor: infoStop.route.color }}
                >
                  {infoStop.route.shortName}
                </span>
              </div>
              <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-600">
                <div className="flex justify-between">
                  <span>Waiting Queue</span>
                  <span className="tabular-nums font-semibold text-slate-900">
                    {infoStop.stop.waitingPassengers} pax
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Arrival Rate</span>
                  <span className="tabular-nums font-medium">
                    {infoStop.stop.arrivalRatePaxPerMin.toFixed(1)} pax/min
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Control Point</span>
                  <span className="font-medium">
                    {infoStop.stop.isControlPoint ? 'Yes (Holding Enabled)' : 'Standard Stop'}
                  </span>
                </div>
              </div>
            </div>
          </InfoWindow>
        )}
      </GoogleMap>

      {/* Floating Google Maps Visual & Layer Controls Bar */}
      <div className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-1.5 max-w-[calc(100%-24px)]">
        {/* Map Type Switcher */}
        <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur-sm">
          {(
            [
              { id: 'roadmap', label: 'Map', icon: MapIcon },
              { id: 'satellite', label: 'Satellite', icon: Satellite },
              { id: 'hybrid', label: 'Hybrid', icon: Satellite },
              { id: 'terrain', label: 'Terrain', icon: Compass },
            ] as const
          ).map((m) => {
            const Icon = m.icon;
            const active = mapStyle === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setMapStyle(m.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3 w-3" />
                {m.label}
              </button>
            );
          })}
        </div>

        {/* Outbound / Inbound Direction Filter */}
        <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur-sm">
          {(
            [
              { id: 'ALL', label: 'Both Dir' },
              { id: 'OUTBOUND', label: 'Outbound →' },
              { id: 'INBOUND', label: 'Inbound ←' },
            ] as const
          ).map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => onChangeDirectionFilter(d.id)}
              className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                directionFilter === d.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>

        {/* Visual Layer Toggles */}
        <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur-sm">
          <button
            type="button"
            onClick={() => setShowTraffic((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              showTraffic
                ? 'bg-amber-500 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="Toggle live Google Maps traffic layer"
          >
            <TrafficCone className="h-3 w-3" />
            Traffic
          </button>
          <button
            type="button"
            onClick={() => setShowDirectionArrows((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              showDirectionArrows
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="Toggle directional arrows along lines"
          >
            <Navigation className="h-3 w-3" />
            Arrows
          </button>
          <button
            type="button"
            onClick={onToggleStops}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              showStops
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="Toggle bus stop markers"
          >
            Stops
          </button>
          <button
            type="button"
            onClick={() => setShowBusLabels((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              showBusLabels
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="Toggle bus code & direction pills"
          >
            {showBusLabels ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            Labels
          </button>
          <button
            type="button"
            onClick={() => setRecenterSignal((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title="Fit map view to selected corridor(s)"
          >
            <ArrowLeftRight className="h-3 w-3" />
            Fit
          </button>
        </div>
      </div>



      {/* Subtle Map Legend anchored cleanly */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-[11px] text-slate-700 shadow-sm backdrop-blur-sm">
        <span className="font-medium text-slate-900">Fleet State</span>
        <span className="text-slate-300" aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3.5 w-2 rounded-sm border border-slate-800 bg-blue-600" />
          Nominal
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3.5 w-2 rounded-sm border border-amber-600 bg-amber-400" />
          Converging / Holding
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3.5 w-2 rounded-sm border border-red-600 bg-red-500" />
          Bunched (&lt;300m)
        </span>
      </div>
    </div>
  );
};

function StopMarker({
  stop,
  route,
  isSelected,
  emphasized,
  alwaysShow,
  onSelect,
}: {
  stop: TransitStop;
  route: TransitRoute;
  isSelected: boolean;
  emphasized: boolean;
  alwaysShow: boolean;
  onSelect: (marker: google.maps.marker.AdvancedMarkerElement | null) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();

  const size = isSelected ? 15 : emphasized ? (stop.isControlPoint ? 14 : 10) : stop.isControlPoint ? 11 : 7;

  return (
    <AdvancedMarker
      ref={markerRef}
      position={{ lat: stop.lat, lng: stop.lng }}
      zIndex={isSelected ? 550 : emphasized ? 220 : stop.isControlPoint ? 120 : 40}
      anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
      collisionBehavior={
        alwaysShow || isSelected
          ? CollisionBehavior.REQUIRED
          : CollisionBehavior.OPTIONAL_AND_HIDES_LOWER_PRIORITY
      }
      onClick={() => onSelect(marker)}
      title={`${stop.stopName} (${stop.waitingPassengers} waiting)`}
    >
      <div
        className="flex items-center justify-center rounded-full border bg-white transition-transform duration-150 cursor-pointer"
        style={{
          width: size,
          height: size,
          borderColor: route.color,
          borderWidth: stop.isControlPoint || emphasized ? 2 : 1.5,
          transform: isSelected ? 'scale(1.25)' : 'scale(1)',
        }}
      >
        {(stop.isControlPoint || emphasized) && (
          <div
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: route.color }}
          />
        )}
      </div>
    </AdvancedMarker>
  );
}

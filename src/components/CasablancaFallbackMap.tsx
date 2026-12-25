import React, { useMemo, useRef, useState } from 'react';
import { Crosshair, Minus, Plus, RotateCcw } from 'lucide-react';
import type { DirectionFilter, SimulatedBus, TransitRoute, TransitStop } from '../shared/types';

interface CasablancaFallbackMapProps {
  routes: TransitRoute[];
  buses: SimulatedBus[];
  selectedRouteId: string | 'ALL';
  selectedBusId: string | null;
  selectedStopId: string | null;
  showStops: boolean;
  onToggleStops?: () => void;
  directionFilter?: DirectionFilter;
  onChangeDirectionFilter?: (dir: DirectionFilter) => void;
  followBus: boolean;
  reasonNotice?: string;
  onDisableFollow: () => void;
  onSelectBus: (busId: string | null) => void;
  onSelectStop: (stop: TransitStop, route: TransitRoute) => void;
}

const COS_CASA = Math.cos((33.58 * Math.PI) / 180);

export const CasablancaFallbackMap: React.FC<CasablancaFallbackMapProps> = ({
  routes,
  buses,
  selectedRouteId,
  selectedBusId,
  selectedStopId,
  showStops,
  onToggleStops,
  directionFilter = 'ALL',
  onChangeDirectionFilter,
  followBus,
  reasonNotice,
  onDisableFollow,
  onSelectBus,
  onSelectStop,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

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

  const visibleBuses = useMemo(
    () =>
      buses.filter((b) => {
        if (selectedRouteId !== 'ALL' && b.routeId !== selectedRouteId) return false;
        if (directionFilter !== 'ALL' && b.direction !== directionFilter) return false;
        return true;
      }),
    [buses, selectedRouteId, directionFilter]
  );

  const bounds = useMemo(() => {
    const pts = routes.flatMap((r) => r.shape);
    if (pts.length === 0) {
      return { minLat: 33.48, maxLat: 33.72, minLng: -7.72, maxLng: -7.36 };
    }
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of pts) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
    const padLat = Math.max(0.012, (maxLat - minLat) * 0.08);
    const padLng = Math.max(0.015, (maxLng - minLng) * 0.08);
    return {
      minLat: minLat - padLat,
      maxLat: maxLat + padLat,
      minLng: minLng - padLng,
      maxLng: maxLng + padLng,
    };
  }, [routes]);

  const W = 1000;
  const H = 680;
  const project = (lat: number, lng: number) => {
    const spanLng = Math.max(0.01, (bounds.maxLng - bounds.minLng) * COS_CASA);
    const spanLat = Math.max(0.01, bounds.maxLat - bounds.minLat);
    const scale = Math.min((W - 80) / spanLng, (H - 80) / spanLat);
    const offsetX = (W - spanLng * scale) / 2;
    const offsetY = (H - spanLat * scale) / 2;
    return {
      x: offsetX + (lng - bounds.minLng) * COS_CASA * scale,
      y: H - offsetY - (lat - bounds.minLat) * scale,
    };
  };

  const activeFocusRouteId =
    selectedBus?.routeId ?? (selectedRouteId === 'ALL' ? null : selectedRouteId);

  // Follow Bus centering transform
  const followTransform = useMemo(() => {
    if (!followBus || !selectedBus) return null;
    const pt = project(selectedBus.lat, selectedBus.lng);
    const z = Math.max(1.85, zoom);
    return {
      scale: z,
      tx: W / 2 - pt.x * z,
      ty: H / 2 - pt.y * z,
    };
  }, [followBus, selectedBus, zoom, bounds]);

  const currentTransform = followTransform
    ? `translate(${followTransform.tx.toFixed(1)}, ${followTransform.ty.toFixed(1)}) scale(${followTransform.scale.toFixed(2)})`
    : `translate(${(W / 2 + pan.x - (W / 2) * zoom).toFixed(1)}, ${(H / 2 + pan.y - (H / 2) * zoom).toFixed(1)}) scale(${zoom.toFixed(2)})`;

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-slate-100 select-none"
      onWheel={(e) => {
        const delta = e.deltaY < 0 ? 0.14 : -0.14;
        setZoom((z) => Number(Math.max(0.8, Math.min(4, z + delta)).toFixed(2)));
      }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button, [data-interactive="true"]')) return;
        dragRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          origX: pan.x,
          origY: pan.y,
        };
      }}
      onPointerMove={(e) => {
        if (!dragRef.current) return;
        if (followBus) onDisableFollow();
        setPan({
          x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
          y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
        });
      }}
      onPointerUp={() => {
        dragRef.current = null;
      }}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-full w-full cursor-grab active:cursor-grabbing"
        onClick={() => onSelectBus(null)}
      >
        <defs>
          <pattern id="casaGrid" width="50" height="50" patternUnits="userSpaceOnUse">
            <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#E2E8F0" strokeWidth="0.8" />
          </pattern>
        </defs>
        <rect width={W} height={H} fill="#F8FAFC" />
        <rect width={W} height={H} fill="url(#casaGrid)" />

        <g transform={currentTransform}>
          {/* Subtle Atlantic coastline shading north-west of Casablanca */}
          <path
            d={`M -200 -200 L ${W + 200} -200 L ${W + 200} 95 C 720 135, 520 175, 360 220 C 200 265, 80 340, -200 410 Z`}
            fill="#E0F2FE"
            fillOpacity={0.65}
          />
          <text
            x={210}
            y={120}
            className="fill-sky-700/50 text-[13px] font-semibold tracking-widest"
          >
            ATLANTIC OCEAN
          </text>

          {/* 12 Casablanca Route Polylines */}
          {routes.map((route) => {
            const focused = activeFocusRouteId === null || activeFocusRouteId === route.routeId;
            const d = route.shape
              .map((pt, idx) => {
                const { x, y } = project(pt.lat, pt.lng);
                return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
              })
              .join(' ');
            return (
              <path
                key={route.routeId}
                d={d}
                fill="none"
                stroke={route.color}
                strokeOpacity={focused ? 0.85 : 0.16}
                strokeWidth={focused ? (activeFocusRouteId === route.routeId ? 4.2 : 2.6) : 1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}

          {/* Corridor Stops */}
          {showStops &&
            visibleRoutes.map((route) =>
              route.stops.map((stop) => {
                const { x, y } = project(stop.lat, stop.lng);
                const isSel = selectedStopId === stop.stopId;
                return (
                  <g
                    key={`${route.routeId}_${stop.stopId}`}
                    data-interactive="true"
                    className="cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectStop(stop, route);
                    }}
                  >
                    <circle
                      cx={x}
                      cy={y}
                      r={isSel ? 6 : stop.isControlPoint ? 4.4 : 3.2}
                      fill="#FFFFFF"
                      stroke={route.color}
                      strokeWidth={isSel ? 2.5 : 1.7}
                    />
                    {(stop.isControlPoint || activeFocusRouteId === route.routeId || isSel) && (
                      <text
                        x={x + 7}
                        y={y + 3}
                        className="fill-slate-700 text-[9px] font-medium pointer-events-none"
                      >
                        {stop.stopName}
                      </text>
                    )}
                  </g>
                );
              })
            )}

          {/* Live Directional Buses */}
          {visibleBuses.map((bus) => {
            const { x, y } = project(bus.lat, bus.lng);
            const isSel = bus.busId === selectedBusId;
            const strokeColor =
              bus.bunchingStatus === 'BUNCHED'
                ? '#DC2626'
                : bus.state === 'HOLDING' || bus.bunchingStatus === 'CONVERGING'
                ? '#D97706'
                : isSel
                ? '#1D4ED8'
                : '#0F172A';
            const bodyFill =
              bus.bunchingStatus === 'BUNCHED'
                ? '#FEE2E2'
                : bus.state === 'HOLDING' || bus.bunchingStatus === 'CONVERGING'
                ? '#FEF3C7'
                : '#FFFFFF';
            const roofFill =
              bus.bunchingStatus === 'BUNCHED'
                ? '#EF4444'
                : bus.state === 'HOLDING' || bus.bunchingStatus === 'CONVERGING'
                ? '#F59E0B'
                : bus.routeColor;

            return (
              <g
                key={bus.busId}
                data-interactive="true"
                transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)})`}
                className="cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectBus(bus.busId);
                }}
              >
                {bus.bunchingStatus === 'BUNCHED' && (
                  <circle r={16} fill="#DC2626" fillOpacity={0.16} />
                )}

                {/* Rotated directional bus chassis */}
                <g transform={`rotate(${Math.round(bus.bearing)}) scale(${isSel ? 1.15 : 0.92})`}>
                  <rect
                    x={-6.5}
                    y={-12}
                    width={13}
                    height={24}
                    rx={3.5}
                    fill={bodyFill}
                    stroke={strokeColor}
                    strokeWidth={isSel ? 1.8 : 1.3}
                  />
                  <rect x={-4.5} y={-12.5} width={2.4} height={1.3} rx={0.6} fill="#FACC15" />
                  <rect x={2.1} y={-12.5} width={2.4} height={1.3} rx={0.6} fill="#FACC15" />
                  <path d="M -4.6 -7.2 C -4.6 -9.2, 4.6 -9.2, 4.6 -7.2 L 4.1 -4.6 L -4.1 -4.6 Z" fill="#1E293B" />
                  <rect x={-4.2} y={-3.4} width={8.4} height={11.2} rx={1.6} fill={roofFill} />
                  <rect x={-2.8} y={-1.8} width={5.6} height={3.2} rx={0.8} fill="#FFFFFF" fillOpacity={0.85} />
                  <rect x={-2.8} y={3} width={5.6} height={3.2} rx={0.8} fill="#FFFFFF" fillOpacity={0.85} />
                  <rect x={-3.8} y={8.8} width={7.6} height={1.8} rx={0.7} fill="#334155" />
                </g>

                {/* Horizontal readable route pill */}
                <g transform="translate(0, -18)">
                  <rect
                    x={-21}
                    y={-6.5}
                    width={42}
                    height={12}
                    rx={3.5}
                    fill={isSel ? bus.routeColor : '#FFFFFF'}
                    stroke={strokeColor}
                    strokeWidth={1.1}
                  />
                  <text
                    x={0}
                    y={2.2}
                    textAnchor="middle"
                    className={`font-mono text-[7.5px] font-bold tabular-nums ${
                      isSel ? 'fill-white' : 'fill-slate-900'
                    }`}
                  >
                    {bus.fleetCode} {bus.direction === 'INBOUND' ? '←' : '→'}
                  </text>
                </g>
              </g>
            );
          })}
        </g>
      </svg>

      {/* Top-Left Direction & Stops Visual Controls */}
      {(onChangeDirectionFilter || onToggleStops) && (
        <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
          {onChangeDirectionFilter && (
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
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          )}
          {onToggleStops && (
            <button
              type="button"
              onClick={onToggleStops}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold shadow-sm cursor-pointer ${
                showStops
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white/95 text-slate-600'
              }`}
            >
              Stops
            </button>
          )}
        </div>
      )}

      {/* Top-Right Notice for Vector Map Mode */}
      {reasonNotice && (
        <div className="absolute top-3 right-3 z-10 max-w-xs rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-[11px] text-slate-600 shadow-sm backdrop-blur-sm">
          {reasonNotice}
        </div>
      )}

      {/* Zoom Controls */}
      <div className="absolute bottom-14 right-3 z-10 flex flex-col gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(8, Number((z + 0.5).toFixed(2))))}
          className="rounded p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
          aria-label="Zoom in"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.8, Number((z - 0.35).toFixed(2))))}
          className="rounded p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
          aria-label="Zoom out"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
            if (followBus) onDisableFollow();
          }}
          className="rounded p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
          aria-label="Reset view"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

import React, { useMemo } from 'react';
import { Bus, Clock, Layers, MapPin, Users, X } from 'lucide-react';
import type { SimulatedBus, TransitRoute, TransitStop } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';

interface StopInspectorModalProps {
  stop: TransitStop;
  route: TransitRoute;
  allRoutes: TransitRoute[];
  activeBuses: SimulatedBus[];
  onClose: () => void;
  onSelectBus?: (busId: string) => void;
  onFocusRoute?: (routeId: string) => void;
}

function approxMetersBetween(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sLat = Math.sin(dLat / 2);
  const sLng = Math.sin(dLng / 2);
  const h =
    sLat * sLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sLng * sLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export const StopInspectorModal: React.FC<StopInspectorModalProps> = ({
  stop,
  route,
  allRoutes,
  activeBuses,
  onClose,
  onSelectBus,
  onFocusRoute,
}) => {
  const intersectingRoutes = useMemo(() => {
    const matches: {
      route: TransitRoute;
      matchedStopName: string;
      distanceMeters: number;
      isExactStop: boolean;
    }[] = [];

    for (const r of allRoutes) {
      let bestStop: TransitStop | null = null;
      let bestDist = Infinity;

      for (const s of r.stops) {
        if (s.stopId === stop.stopId) {
          bestStop = s;
          bestDist = 0;
          break;
        }
        const d = approxMetersBetween(stop, s);
        if (d < bestDist) {
          bestDist = d;
          bestStop = s;
        }
      }

      if (bestStop && (bestDist === 0 || bestDist <= 280)) {
        matches.push({
          route: r,
          matchedStopName: bestStop.stopName,
          distanceMeters: Math.round(bestDist),
          isExactStop: r.routeId === route.routeId || bestDist === 0,
        });
      }
    }

    // Ensure primary route is always first
    matches.sort((a, b) => {
      if (a.route.routeId === route.routeId) return -1;
      if (b.route.routeId === route.routeId) return 1;
      return a.distanceMeters - b.distanceMeters;
    });

    return matches;
  }, [allRoutes, route.routeId, stop]);

  const intersectingRouteIds = useMemo(
    () => new Set(intersectingRoutes.map((m) => m.route.routeId)),
    [intersectingRoutes]
  );

  const approachingBuses = useMemo(() => {
    return activeBuses
      .filter((b) => intersectingRouteIds.has(b.routeId))
      .map((b) => ({
        bus: b,
        distanceMeters: Math.round(approxMetersBetween(b, stop)),
      }))
      .sort((a, b) => a.distanceMeters - b.distanceMeters)
      .slice(0, 6);
  }, [activeBuses, intersectingRouteIds, stop]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-6 py-4">
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white shadow-xs"
              style={{ backgroundColor: route.color }}
            >
              <MapPin className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                  {stop.stopId}
                </span>
                <span
                  className="rounded px-2 py-0.5 text-[11px] font-bold text-white"
                  style={{ backgroundColor: route.color }}
                >
                  {route.shortName}
                </span>
                {stop.isControlPoint && (
                  <span className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                    Holding Control Point
                  </span>
                )}
              </div>
              <h3 className="mt-1 text-base font-bold text-slate-900">{stop.stopName}</h3>
              <p className="text-[11px] font-mono text-slate-500">
                {stop.lat.toFixed(5)}, {stop.lng.toFixed(5)} · Stop #{stop.sequence} along {route.longName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close stop inspector"
            className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] overflow-y-auto p-6 space-y-5">
          {/* Stop Metrics */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center gap-1 text-[11px] text-slate-500">
                <Users className="h-3.5 w-3.5 text-blue-600" />
                Waiting Pax
              </div>
              <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {stop.waitingPassengers}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Arrival Rate</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {stop.arrivalRatePaxPerMin.toFixed(1)}
                <span className="ml-1 text-[11px] font-normal text-slate-500">/min</span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Expected Wait</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {formatSec(stop.expectedWaitSec)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Avg Dwell / Q</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {stop.avgDwellSec}s
                <span className="ml-1 text-[11px] font-normal text-slate-500">
                  ({stop.qFactor.toFixed(2)})
                </span>
              </div>
            </div>
          </div>

          {/* Intersecting Casabus Lines */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-700">
                <Layers className="h-3.5 w-3.5 text-blue-600" />
                Lines Passing Through or Transferring Here ({intersectingRoutes.length})
              </h4>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
              {/* Visual Corridor Hub Bar */}
              <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b border-slate-200">
                <span className="text-[11px] font-medium text-slate-500 mr-1">Corridors:</span>
                {intersectingRoutes.map((m) => (
                  <span
                    key={m.route.routeId}
                    className="inline-flex items-center rounded px-2 py-0.5 text-[11px] font-bold text-white shadow-2xs"
                    style={{ backgroundColor: m.route.color }}
                  >
                    {m.route.shortName}
                  </span>
                ))}
              </div>

              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
                {intersectingRoutes.map((m) => {
                  const busesOnLine = activeBuses.filter((b) => b.routeId === m.route.routeId).length;
                  return (
                    <div
                      key={m.route.routeId}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="inline-flex h-6 min-w-[38px] items-center justify-center rounded px-1.5 text-[11px] font-bold text-white shrink-0"
                          style={{ backgroundColor: m.route.color }}
                        >
                          {m.route.shortName}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-900">
                            {m.route.longName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {m.distanceMeters === 0
                              ? 'Direct stop on route'
                              : `Transfer walk ~${m.distanceMeters}m (${m.matchedStopName})`}{' '}
                            · H={formatSec(m.route.scheduledHeadwaySec)} · {busesOnLine} buses
                          </div>
                        </div>
                      </div>
                      {onFocusRoute && (
                        <button
                          type="button"
                          onClick={() => {
                            onFocusRoute(m.route.routeId);
                            onClose();
                          }}
                          className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-colors shrink-0 cursor-pointer"
                        >
                          Focus Line
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Approaching Live Buses */}
          <div className="space-y-2.5">
            <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-700">
              <Bus className="h-3.5 w-3.5 text-blue-600" />
              Nearest Active Buses Serving This Hub
            </h4>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {approachingBuses.map(({ bus, distanceMeters }) => {
                const etaSec = Math.round(
                  distanceMeters / Math.max(2.5, (bus.speedKmh * 1000) / 3600)
                );
                const statusBadge =
                  bus.bunchingStatus === 'BUNCHED'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : bus.bunchingStatus === 'CONVERGING'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200';

                return (
                  <button
                    key={bus.busId}
                    type="button"
                    onClick={() => {
                      if (onSelectBus) {
                        onSelectBus(bus.busId);
                        onClose();
                      }
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left hover:border-blue-300 hover:bg-blue-50/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="inline-flex h-6 min-w-[36px] items-center justify-center rounded px-1.5 text-[11px] font-bold text-white"
                        style={{ backgroundColor: bus.routeColor }}
                      >
                        {bus.routeShortName}
                      </span>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-900">
                            {bus.fleetCode}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadge}`}>
                            {bus.bunchingStatus}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {bus.speedKmh.toFixed(0)} km/h · {bus.passengerLoad}/{bus.capacity} pax · {distanceMeters}m away
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="inline-flex items-center gap-1 text-xs font-bold tabular-nums text-blue-700">
                        <Clock className="h-3.5 w-3.5" />
                        {formatSec(etaSec)}
                      </div>
                      <div className="text-[10px] text-slate-400">Est. arrival</div>
                    </div>
                  </button>
                );
              })}
              {approachingBuses.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                  No active buses currently assigned to intersecting lines.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-slate-200 bg-slate-50 px-6 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

import type {
  BunchingStatus,
  BunchingTrendPoint,
  DemandRegime,
  HoldingEvent,
  HoldingPolicy,
  NetworkKPIs,
  RoutePerformanceMetric,
  SimConfig,
  SimulatedBus,
  SimulationSnapshot,
  StopPassageRecord,
  SumoSignalState,
  TimeSpacePoint,
  TraciBridgeStatus,
  TrafficScenario,
  TransitRoute,
  TransitStop,
} from '../shared/types.ts';
import {
  buildPreloadedCasablancaRoutes,
  positionAlongShape,
  projectGeoOntoShapeNearDistance,
} from './gtfsData.ts';
import { TransitMLPredictor } from './mlPredictor.ts';
import {
  compileSumoNetworkGraph,
  computeScenarioEdgeSpeedMps,
  getJunctionSignalState,
  resolveEdgeForDistance,
  type SumoNetworkGraph,
} from './sumoNetwork.ts';
import { XGBoostPredictionRuntime } from './xgbTreeEvaluator.ts';

const DEMAND_RATES: Record<DemandRegime, number> = {
  OFF_PEAK: 0.65,
  MIDDAY: 1.0,
  MORNING_PEAK: 1.5,
  EVENING_SURGE: 1.75,
};

export type TraciOutgoingCommand =
  | {
      type: 'traci:syncConfig';
      trafficScenario: TrafficScenario;
      trafficIntensity: number;
      speedMultiplier: number;
      demandRegime: DemandRegime;
    }
  | { type: 'traci:scenario'; scenario: TrafficScenario; intensity: number }
  | { type: 'traci:intensity'; intensity: number }
  | { type: 'traci:demand'; demandRegime: DemandRegime }
  | { type: 'traci:speed'; speedMultiplier: number }
  | { type: 'traci:hold'; busId: string; fleetCode: string; holdSec: number; stopName: string }
  | { type: 'traci:releaseHold'; busId: string; fleetCode: string }
  | { type: 'traci:dwell'; busId: string; fleetCode: string; dwellSec: number }
  | { type: 'traci:perturb'; busId: string; fleetCode: string; delaySec: number }
  | {
      type: 'traci:addVehicle';
      busId: string;
      fleetCode: string;
      routeId: string;
      initialEdgeId?: string;
    }
  | {
      type: 'traci:reassignVehicle';
      busId: string;
      fleetCode: string;
      routeId: string;
      initialEdgeId?: string;
    }
  | { type: 'traci:removeVehicle'; busId: string; fleetCode: string }
  | {
      type: 'traci:syncRouteFleet';
      routeId: string;
      scheduledHeadwaySec: number;
      vehicles: { busId: string; fleetCode: string; initialEdgeId?: string }[];
    }
  | {
      type: 'traci:corridorIncident';
      incidentId: string;
      edgeIds: string[];
      speedScale: number;
      routeIds: string[];
    }
  | { type: 'traci:resolveIncident'; incidentId: string }
  | { type: 'traci:reset' }
  | { type: 'sim:setRunning'; running: boolean };

export class BusNetworkSimulator {
  private routes: TransitRoute[];
  private sumoGraph: SumoNetworkGraph;
  private buses: SimulatedBus[] = [];
  private xgbRuntime: XGBoostPredictionRuntime;
  private predictor: TransitMLPredictor;
  private config: SimConfig;
  private holdingEvents: HoldingEvent[] = [];
  private timeSpaceHistory: TimeSpacePoint[] = [];
  private bunchingTrend: BunchingTrendPoint[] = [];
  private routeBunchingExposure: Record<string, number> = {};
  private stopFractionalPax: Record<string, number> = {};
  private activeCorridorEdgeScales: Record<string, number> = {};
  private activeIncidentEdgesMap: Record<string, { edgeIds: string[]; speedScale: number }> = {};
  private holdingEventSeq = 0;
  private lastHistorySampleSec = -10;
  private lastTraciStep: number | null = null;
  private manualOverrideToInternal = false;
  private traciStatus: TraciBridgeStatus = {
    connected: false,
    clientAddress: null,
    lastHeartbeatIso: null,
    sumoStep: 0,
    mappedVehicles: 0,
    lastCommandAck: null,
    syncedScenario: 'NORMAL_FLOW',
    syncedIntensity: 1.0,
  };
  private pendingTraciCommands: TraciOutgoingCommand[] = [];

  constructor() {
    this.routes = buildPreloadedCasablancaRoutes();
    this.sumoGraph = compileSumoNetworkGraph(this.routes);
    this.xgbRuntime = new XGBoostPredictionRuntime();
    this.predictor = new TransitMLPredictor(this.xgbRuntime);
    this.config = {
      running: true,
      speedMultiplier: 2,
      simTimeSec: 0,
      simClockBaseSec: 7 * 3600,
      demandRegime: 'MORNING_PEAK',
      trafficScenario: 'NORMAL_FLOW',
      trafficIntensity: 1.0,
      holdingPolicy: 'NONE',
      autoEqualizeEnabled: false,
      maxHoldSec: 90,
      sourceMode: 'INTERNAL_PHYSICS',
      gtfsSourceName: 'Casabus Alsa Casablanca (20 Lines: L05–L900)',
    };
    this.initializeFleet();
  }

  public async syncFastApiMl(): Promise<void> {
    await this.predictor.flushFastApiSync();
  }

  public getRoutes(): TransitRoute[] {
    return this.routes;
  }

  public getPendingTraciCommands(): TraciOutgoingCommand[] {
    const cmds = [...this.pendingTraciCommands];
    this.pendingTraciCommands = [];
    return cmds;
  }

  private enqueueTraciCommand(cmd: TraciOutgoingCommand): void {
    if (this.traciStatus.connected || this.config.sourceMode === 'EXTERNAL_TRACI') {
      this.pendingTraciCommands.push(cmd);
    }
  }

  public getTraciSyncConfigPacket(): TraciOutgoingCommand {
    return {
      type: 'traci:syncConfig',
      trafficScenario: this.config.trafficScenario,
      trafficIntensity: this.config.trafficIntensity,
      speedMultiplier: this.config.speedMultiplier,
      demandRegime: this.config.demandRegime,
    };
  }

  public loadRoutes(newRoutes: TransitRoute[], sourceName: string): void {
    this.routes = newRoutes;
    this.sumoGraph = compileSumoNetworkGraph(this.routes);
    this.config.gtfsSourceName = sourceName;
    this.reset();
  }

  public updateRouteScheduledHeadway(routeId: string, scheduledHeadwaySec: number): void {
    const route = this.routes.find((r) => r.routeId === routeId);
    if (!route) return;
    route.scheduledHeadwaySec = scheduledHeadwaySec;
    for (const bus of this.buses) {
      if (bus.routeId === routeId) {
        bus.scheduledHeadwaySec = scheduledHeadwaySec;
      }
    }
    this.recomputeHeadwaysAndPredictions();
  }

  public reset(): void {
    this.config.simTimeSec = 0;
    this.config.running = true;
    this.lastTraciStep = null;
    this.holdingEvents = [];
    this.timeSpaceHistory = [];
    this.bunchingTrend = [];
    this.routeBunchingExposure = {};
    this.stopFractionalPax = {};
    this.activeCorridorEdgeScales = {};
    this.activeIncidentEdgesMap = {};
    this.lastHistorySampleSec = -10;
    this.predictor = new TransitMLPredictor(this.xgbRuntime);
    this.routes.forEach((r) => {
      const baseSpeedMps = Number(((r.baseSpeedKmh * 1000) / 3600).toFixed(2));
      r.linkSpeedsMps = r.stops.slice(0, -1).map((_, idx) => {
        const dip =
          idx >= Math.floor(r.stops.length * 0.35) && idx <= Math.ceil(r.stops.length * 0.65)
            ? 0.86
            : 1.0;
        return Number((baseSpeedMps * dip).toFixed(2));
      });
      r.stops.forEach((s) => {
        s.waitingPassengers = Math.round(s.arrivalRatePaxPerMin * 2.5);
        s.lastDepartureSimTimeSec = 0;
        s.qFactor = Number(Math.min(0.18, 0.04 + s.arrivalRatePaxPerMin * 0.032).toFixed(3));
        s.avgDwellSec = Math.round(6 + s.arrivalRatePaxPerMin * 5.2);
        s.expectedWaitSec = Math.round(r.scheduledHeadwaySec / 2);
        s.maxWaitSec = r.scheduledHeadwaySec;
        s.recentHeadways = [];
      });
    });
    this.initializeFleet();
    this.enqueueTraciCommand({ type: 'traci:reset' });
    this.enqueueTraciCommand({ type: 'sim:setRunning', running: this.config.running });
    this.enqueueTraciCommand(this.getTraciSyncConfigPacket());
  }

  private recomputeStopWaitStats(stop: TransitStop, fallbackHeadwaySec: number): void {
    if (stop.recentHeadways.length === 0) {
      stop.expectedWaitSec = Math.round(fallbackHeadwaySec / 2);
      stop.maxWaitSec = fallbackHeadwaySec;
      return;
    }
    const hws = stop.recentHeadways.map((h) => h.headwaySec);
    const mean = hws.reduce((a, b) => a + b, 0) / hws.length;
    const variance = hws.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / hws.length;
    // Buskit expected passenger wait time: E[W] = H_bar/2 * (1 + CV^2) = mean/2 + var/(2*mean)
    stop.expectedWaitSec = Math.round(mean / 2 + variance / Math.max(1, 2 * mean));
    stop.maxWaitSec = Math.round(Math.max(...hws));
  }

  private resetStopHistory(): void {
    for (const route of this.routes) {
      this.routeBunchingExposure[route.routeId] = 0;
      const targetH = route.scheduledHeadwaySec;
      route.stops.forEach((stop) => {
        stop.recentHeadways = [];
        stop.lastDepartureSimTimeSec = 0;
        stop.avgDwellSec = Math.round(6 + stop.arrivalRatePaxPerMin * 5.2);
        this.recomputeStopWaitStats(stop, targetH);
      });
    }
  }

  private getLoopProgressMeters(bus: SimulatedBus, totalLen: number): number {
    return bus.direction === 'INBOUND'
      ? Math.max(0, 2 * totalLen - bus.distanceAlongRouteMeters)
      : Math.max(0, bus.distanceAlongRouteMeters);
  }

  private initializeFleet(): void {
    this.resetStopHistory();
    const created: SimulatedBus[] = [];
    let globalIdx = 1;

    for (const route of this.routes) {
      const busCount = route.totalLengthMeters > 16000 ? 5 : 4;
      const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
      const totalLen = Math.max(200, route.totalLengthMeters);
      const loopLen = 2 * totalLen;

      for (let i = 0; i < busCount; i++) {
        const evenFraction = i / busCount;
        let perturbation = 0;
        if ((route.shortName === 'L11' || route.shortName === 'L19') && i === 1) {
          perturbation = -0.12;
        } else if ((route.shortName === 'L07' || route.shortName === 'L38') && i === 1) {
          perturbation = -0.09;
        }

        const loopDist = (((evenFraction + perturbation) * loopLen) % loopLen + loopLen) % loopLen;
        const isInbound = loopDist > totalLen;
        const direction = isInbound ? 'INBOUND' : 'OUTBOUND';
        const dist = isInbound
          ? Math.max(40, Math.min(totalLen - 40, loopLen - loopDist))
          : Math.max(40, Math.min(totalLen - 40, loopDist));

        const pos = positionAlongShape(route.shape, dist);
        const bearing = isInbound ? (pos.bearing + 180) % 360 : pos.bearing;

        let nextStopIdx = 0;
        let lastPassedIdx = 0;
        if (isInbound) {
          let found = -1;
          for (let s = route.stops.length - 1; s >= 0; s--) {
            if (route.stops[s].distanceAlongRouteMeters < dist) {
              found = s;
              break;
            }
          }
          nextStopIdx = found >= 0 ? found : 0;
          lastPassedIdx = Math.min(route.stops.length - 1, nextStopIdx + 1);
        } else {
          const found = route.stops.findIndex((s) => s.distanceAlongRouteMeters > dist);
          nextStopIdx = found >= 0 ? found : route.stops.length - 1;
          lastPassedIdx = Math.max(0, nextStopIdx - 1);
        }

        const edge = resolveEdgeForDistance(this.sumoGraph, route.routeId, dist);
        const directedTraveledDist = isInbound ? totalLen - dist : dist;
        const directedPassedCount = isInbound
          ? Math.max(0, route.stops.length - 1 - lastPassedIdx)
          : lastPassedIdx;
        const scheduledElapsedSec = directedTraveledDist / baseSpeedMps + directedPassedCount * 14;
        const tripStartSimTimeSec = -Math.round(scheduledElapsedSec * (1 + perturbation * 0.8));

        const stopPassages: StopPassageRecord[] = [];
        const startIdx = isInbound ? route.stops.length - 1 : 0;
        const stepDir = isInbound ? -1 : 1;
        for (
          let sIdx = startIdx;
          isInbound ? sIdx >= lastPassedIdx : sIdx <= lastPassedIdx;
          sIdx += stepDir
        ) {
          const st = route.stops[sIdx];
          if (!st) continue;
          const dFromStart = isInbound ? totalLen - st.distanceAlongRouteMeters : st.distanceAlongRouteMeters;
          const orderFromStart = isInbound ? route.stops.length - 1 - sIdx : sIdx;
          const schedTime = Math.round(
            tripStartSimTimeSec + dFromStart / baseSpeedMps + orderFromStart * 14
          );
          const jitter = Math.round((perturbation > 0 ? 18 : -4) + ((sIdx * 7 + i * 5) % 15));
          const actualTime = Math.min(0, schedTime + jitter);
          stopPassages.push({
            stopId: st.stopId,
            stopName: st.stopName,
            sequence: st.sequence,
            actualSimTimeSec: actualTime,
            scheduledSimTimeSec: schedTime,
            delaySec: actualTime - schedTime,
            boardingPax: 3 + ((sIdx + i) % 7),
          });
        }

        const prevStopDist = route.stops[lastPassedIdx]?.distanceAlongRouteMeters ?? 0;
        const nextStopDist =
          route.stops[nextStopIdx]?.distanceAlongRouteMeters ?? route.totalLengthMeters;
        const segSpan = Math.max(1, Math.abs(nextStopDist - prevStopDist));
        const segmentProgressPct = Math.round(
          Math.max(0, Math.min(100, (Math.abs(dist - prevStopDist) / segSpan) * 100))
        );

        const fleetCode = `${route.shortName}-${String(i + 1).padStart(2, '0')}`;
        created.push({
          busId: `BUS_${route.shortName}_${globalIdx++}`,
          fleetCode,
          routeId: route.routeId,
          routeShortName: route.shortName,
          routeColor: route.color,
          tripId: `TRIP_${route.shortName}_${i + 1}`,
          tripStartSimTimeSec,
          direction,
          tripCount: 1,
          lat: pos.lat,
          lng: pos.lng,
          bearing,
          distanceAlongRouteMeters: dist,
          speedKmh: route.baseSpeedKmh,
          passengerLoad: 18 + ((i * 9) % 28),
          capacity: 85,
          lastPassedStopIndex: lastPassedIdx,
          lastPassedStopName: route.stops[lastPassedIdx]?.stopName ?? 'Origin',
          nextStopIndex: nextStopIdx,
          nextStopName: route.stops[nextStopIdx]?.stopName ?? 'Terminus',
          segmentProgressPct,
          terminusStopName: isInbound
            ? (route.stops[0]?.stopName ?? 'Origin')
            : (route.stops[route.stops.length - 1]?.stopName ?? 'Terminus'),
          state: 'RUNNING',
          dwellRemainingSec: 0,
          activeHoldRemainingSec: 0,
          totalHoldAppliedSec: 0,
          forwardHeadwaySec: route.scheduledHeadwaySec,
          backwardHeadwaySec: route.scheduledHeadwaySec,
          scheduledHeadwaySec: route.scheduledHeadwaySec,
          physicalSpacingMeters: Math.round(loopLen / busCount),
          isSpacingBunched: false,
          bunchingStatus: 'NOMINAL',
          congestionIndex: 1.05,
          stopPassages,
          predictions: {
            nextStopEtaSec: 60,
            nextStopScheduledEtaSec: 60,
            nextStopCi90Sec: 8,
            terminusEtaSec: 600,
            terminusScheduledEtaSec: 600,
            terminusCi90Sec: 35,
            scheduleDeviationSec: 0,
            bunchingProbability: 12,
            recommendedHoldSec: 0,
            controlReason: 'Initializing telemetry.',
            modelConfidence: 0.92,
            stopQImpactSec: 4,
            linkSpeedKmh: route.baseSpeedKmh,
            topFeatures: [],
            upcomingStops: [],
          },
          sumoEdgeId: isInbound && edge
            ? `${edge.edgeId}_REV`
            : edge?.edgeId ?? `E_${route.shortName}_0_1`,
          sumoLaneIndex: 0,
          sumoSignalState: 'FREE',
          telemetrySource:
            this.config.sourceMode === 'EXTERNAL_TRACI' ? 'EXTERNAL_TRACI' : 'SUMO_GRAPH',
          lastUpdatedSimTimeSec: 0,
        });
      }
    }

    this.buses = created;
    this.recomputeHeadwaysAndPredictions();
    this.sampleHistoryPoint();
  }

  public reassignBus(
    busId: string,
    targetRouteId: string | null,
    inService: boolean,
    fleetCode?: string
  ): void {
    const existing = this.buses.find((b) => b.busId === busId);
    const resolvedFleetCode = fleetCode || existing?.fleetCode || busId;

    if (!inService) {
      this.buses = this.buses.filter((b) => b.busId !== busId);
      this.enqueueTraciCommand({
        type: 'traci:removeVehicle',
        busId,
        fleetCode: resolvedFleetCode,
      });
      this.recomputeHeadwaysAndPredictions();
      return;
    }

    const route =
      this.routes.find((r) => r.routeId === targetRouteId) ?? this.routes[0];
    if (!route) return;

    const totalLen = Math.max(200, route.totalLengthMeters);
    const dist =
      existing && existing.routeId === route.routeId
        ? existing.distanceAlongRouteMeters
        : Math.min(totalLen - 60, Math.max(50, totalLen * 0.12));
    const pos = positionAlongShape(route.shape, dist);
    const nextIdx = Math.max(
      1,
      route.stops.findIndex((s) => s.distanceAlongRouteMeters > dist)
    );
    const lastIdx = Math.max(0, nextIdx - 1);
    const edge = resolveEdgeForDistance(this.sumoGraph, route.routeId, dist);

    if (existing) {
      if (existing.routeId !== route.routeId) {
        existing.routeId = route.routeId;
        existing.routeShortName = route.shortName;
        existing.routeColor = route.color;
        existing.direction = 'OUTBOUND';
        existing.distanceAlongRouteMeters = dist;
        existing.lat = pos.lat;
        existing.lng = pos.lng;
        existing.bearing = pos.bearing;
        existing.lastPassedStopIndex = lastIdx;
        existing.lastPassedStopName = route.stops[lastIdx]?.stopName ?? 'Origin';
        existing.nextStopIndex = nextIdx;
        existing.nextStopName = route.stops[nextIdx]?.stopName ?? 'Terminus';
        existing.terminusStopName = route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
        existing.scheduledHeadwaySec = route.scheduledHeadwaySec;
        existing.sumoEdgeId = edge?.edgeId ?? `E_${route.shortName}_0_1`;
        existing.state = 'RUNNING';
        existing.activeHoldRemainingSec = 0;
        existing.dwellRemainingSec = 0;
        existing.stopPassages = [];
        this.enqueueTraciCommand({
          type: 'traci:reassignVehicle',
          busId: existing.busId,
          fleetCode: existing.fleetCode,
          routeId: route.routeId,
          initialEdgeId: existing.sumoEdgeId,
        });
      }
    } else {
      const code = fleetCode || `${route.shortName}-R1`;
      const initialEdgeId = edge?.edgeId ?? `E_${route.shortName}_0_1`;
      this.buses.push({
        busId,
        fleetCode: code,
        routeId: route.routeId,
        routeShortName: route.shortName,
        routeColor: route.color,
        tripId: `TRIP_${route.shortName}_RES_${Math.round(this.config.simTimeSec)}`,
        tripStartSimTimeSec: Math.round(this.config.simTimeSec),
        direction: 'OUTBOUND',
        tripCount: 1,
        lat: pos.lat,
        lng: pos.lng,
        bearing: pos.bearing,
        distanceAlongRouteMeters: dist,
        speedKmh: route.baseSpeedKmh,
        passengerLoad: 12,
        capacity: 85,
        lastPassedStopIndex: lastIdx,
        lastPassedStopName: route.stops[lastIdx]?.stopName ?? 'Origin',
        nextStopIndex: nextIdx,
        nextStopName: route.stops[nextIdx]?.stopName ?? 'Terminus',
        segmentProgressPct: 10,
        terminusStopName: route.stops[route.stops.length - 1]?.stopName ?? 'Terminus',
        state: 'RUNNING',
        dwellRemainingSec: 0,
        activeHoldRemainingSec: 0,
        totalHoldAppliedSec: 0,
        forwardHeadwaySec: route.scheduledHeadwaySec,
        backwardHeadwaySec: route.scheduledHeadwaySec,
        scheduledHeadwaySec: route.scheduledHeadwaySec,
        physicalSpacingMeters: Math.round(totalLen / 3),
        isSpacingBunched: false,
        bunchingStatus: 'NOMINAL',
        congestionIndex: 1.0,
        stopPassages: [],
        predictions: {
          nextStopEtaSec: 60,
          nextStopScheduledEtaSec: 60,
          nextStopCi90Sec: 8,
          terminusEtaSec: 600,
          terminusScheduledEtaSec: 600,
          terminusCi90Sec: 35,
          scheduleDeviationSec: 0,
          bunchingProbability: 10,
          recommendedHoldSec: 0,
          controlReason: 'Dispatched from reserve.',
          modelConfidence: 0.92,
          stopQImpactSec: 4,
          linkSpeedKmh: route.baseSpeedKmh,
          topFeatures: [],
          upcomingStops: [],
        },
        sumoEdgeId: initialEdgeId,
        sumoLaneIndex: 0,
        sumoSignalState: 'FREE',
        telemetrySource:
          this.config.sourceMode === 'EXTERNAL_TRACI' ? 'EXTERNAL_TRACI' : 'SUMO_GRAPH',
        lastUpdatedSimTimeSec: this.config.simTimeSec,
      });
      this.enqueueTraciCommand({
        type: 'traci:addVehicle',
        busId,
        fleetCode: code,
        routeId: route.routeId,
        initialEdgeId,
      });
    }
    this.recomputeHeadwaysAndPredictions();
  }

  public syncRouteFleetFromPlan(
    routeId: string,
    scheduledHeadwaySec: number,
    assignedBuses: { busId: string; fleetCode: string; capacity?: number }[]
  ): void {
    const route = this.routes.find((r) => r.routeId === routeId);
    if (!route) return;
    route.scheduledHeadwaySec = scheduledHeadwaySec;

    const desiredIds = new Set(assignedBuses.map((b) => b.busId));
    // Remove surplus buses from this route (or moved buses from other routes)
    this.buses = this.buses.filter(
      (b) => (b.routeId !== routeId && !desiredIds.has(b.busId)) || desiredIds.has(b.busId)
    );

    const totalLen = Math.max(200, route.totalLengthMeters);
    const loopLen = 2 * totalLen;
    const traciVehicles: { busId: string; fleetCode: string; initialEdgeId?: string }[] = [];

    assignedBuses.forEach((b, idx) => {
      const existing = this.buses.find((x) => x.busId === b.busId);
      const frac = idx / Math.max(1, assignedBuses.length);
      const loopDist = (frac * loopLen) % loopLen;
      const isInbound = loopDist > totalLen;
      const dist = isInbound
        ? Math.max(40, Math.min(totalLen - 40, loopLen - loopDist))
        : Math.max(40, Math.min(totalLen - 40, loopDist));
      const edge = resolveEdgeForDistance(this.sumoGraph, route.routeId, dist);
      const edgeId = edge ? (isInbound ? `${edge.edgeId}_REV` : edge.edgeId) : undefined;

      if (!existing || existing.routeId !== route.routeId) {
        this.reassignBus(b.busId, route.routeId, true, b.fleetCode);
      } else {
        existing.scheduledHeadwaySec = scheduledHeadwaySec;
        if (typeof b.capacity === 'number') existing.capacity = b.capacity;
      }

      traciVehicles.push({
        busId: b.busId,
        fleetCode: b.fleetCode,
        initialEdgeId: edgeId,
      });
    });

    this.enqueueTraciCommand({
      type: 'traci:syncRouteFleet',
      routeId,
      scheduledHeadwaySec,
      vehicles: traciVehicles,
    });
    this.recomputeHeadwaysAndPredictions();
  }

  public applyCorridorIncident(
    incidentId: string,
    edgeIds: string[],
    speedScale: number,
    routeIds: string[]
  ): void {
    this.activeIncidentEdgesMap[incidentId] = { edgeIds, speedScale };
    this.rebuildIncidentEdgeScales();
    this.enqueueTraciCommand({
      type: 'traci:corridorIncident',
      incidentId,
      edgeIds,
      speedScale,
      routeIds,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.lastCommandAck = `Corridor incident ${incidentId} throttled ${edgeIds.length} SUMO edges`;
    }
  }

  public resolveCorridorIncident(incidentId: string): void {
    delete this.activeIncidentEdgesMap[incidentId];
    this.rebuildIncidentEdgeScales();
    this.enqueueTraciCommand({
      type: 'traci:resolveIncident',
      incidentId,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.lastCommandAck = `Resolved corridor incident ${incidentId} in SUMO`;
    }
  }

  private rebuildIncidentEdgeScales(): void {
    const next: Record<string, number> = {};
    for (const inc of Object.values(this.activeIncidentEdgesMap)) {
      for (const eid of inc.edgeIds) {
        next[eid] = Math.min(next[eid] ?? 1.0, inc.speedScale);
      }
    }
    this.activeCorridorEdgeScales = next;
  }

  public setRunning(running: boolean): void {
    this.config.running = running;
  }

  public setSpeed(speedMultiplier: number): void {
    this.config.speedMultiplier = Math.max(1, Math.min(20, speedMultiplier));
    this.enqueueTraciCommand({
      type: 'traci:speed',
      speedMultiplier: this.config.speedMultiplier,
    });
  }

  public setDemandRegime(regime: DemandRegime): void {
    this.config.demandRegime = regime;
    this.enqueueTraciCommand({
      type: 'traci:demand',
      demandRegime: regime,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.lastCommandAck = `Synced demand regime ${regime} to SUMO`;
    }
  }

  public setTrafficScenario(scenario: TrafficScenario): void {
    this.config.trafficScenario = scenario;
    this.enqueueTraciCommand({
      type: 'traci:scenario',
      scenario,
      intensity: this.config.trafficIntensity,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.syncedScenario = scenario;
      this.traciStatus.lastCommandAck = `Synced scenario ${scenario} to SUMO edges`;
    }
  }

  public setTrafficIntensity(intensity: number): void {
    this.config.trafficIntensity = Number(Math.max(0.6, Math.min(1.8, intensity)).toFixed(2));
    this.enqueueTraciCommand({
      type: 'traci:intensity',
      intensity: this.config.trafficIntensity,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.syncedIntensity = this.config.trafficIntensity;
      this.traciStatus.lastCommandAck = `Synced traffic intensity ${this.config.trafficIntensity}x to SUMO edges`;
    }
  }

  public setAutoEqualize(enabled: boolean): void {
    this.config.autoEqualizeEnabled = enabled;
    this.config.holdingPolicy = enabled ? 'ML_EQUALIZER' : 'NONE';
  }

  public setHoldingPolicy(policy: HoldingPolicy): void {
    this.config.holdingPolicy = policy;
    this.config.autoEqualizeEnabled = policy !== 'NONE';
  }

  public setSourceMode(mode: 'INTERNAL_PHYSICS' | 'EXTERNAL_TRACI', fromUser = true): void {
    this.config.sourceMode = mode;
    if (fromUser) {
      this.manualOverrideToInternal = mode === 'INTERNAL_PHYSICS' && this.traciStatus.connected;
    }
    const telemetrySource = mode === 'EXTERNAL_TRACI' ? 'EXTERNAL_TRACI' : 'SUMO_GRAPH';
    for (const bus of this.buses) {
      bus.telemetrySource = telemetrySource;
    }
  }

  public onTraciConnected(clientAddress: string): void {
    this.manualOverrideToInternal = false;
    this.lastTraciStep = null;
    this.traciStatus = {
      ...this.traciStatus,
      connected: true,
      clientAddress,
      lastHeartbeatIso: new Date().toISOString(),
      syncedScenario: this.config.trafficScenario,
      syncedIntensity: this.config.trafficIntensity,
      lastCommandAck: 'Auto-switched to External SUMO TraCI & synced scenario edges',
    };
    this.setSourceMode('EXTERNAL_TRACI', false);
  }

  public onTraciDisconnected(): boolean {
    this.traciStatus = {
      ...this.traciStatus,
      connected: false,
      clientAddress: null,
    };
    this.lastTraciStep = null;
    this.manualOverrideToInternal = false;
    if (this.config.sourceMode === 'EXTERNAL_TRACI') {
      this.setSourceMode('INTERNAL_PHYSICS', false);
      return true;
    }
    return false;
  }

  public updateTraciStatus(partial: Partial<TraciBridgeStatus>): void {
    this.traciStatus = { ...this.traciStatus, ...partial };
  }

  private accumulateStopPassengers(simDt: number): void {
    const scenario = this.config.trafficScenario;
    const regime = this.config.demandRegime;
    for (const route of this.routes) {
      for (const stop of route.stops) {
        // Use per-stop demand profile if available (from casablanca-seed.json demandProfile),
        // otherwise fall back to global DEMAND_RATES scale.
        const profile = (stop as any).demandProfile as {
          morningPeakMultiplier?: number;
          eveningSurgeMultiplier?: number;
          middayMultiplier?: number;
          offPeakMultiplier?: number;
          baseMultiplier?: number;
        } | undefined;

        let demandScale: number;
        if (profile) {
          demandScale = regime === 'MORNING_PEAK' ? (profile.morningPeakMultiplier ?? 1.5)
            : regime === 'EVENING_SURGE' ? (profile.eveningSurgeMultiplier ?? 1.75)
            : regime === 'MIDDAY' ? (profile.middayMultiplier ?? 1.0)
            : regime === 'OFF_PEAK' ? (profile.offPeakMultiplier ?? 0.65)
            : (profile.baseMultiplier ?? 1.0);
        } else {
          demandScale = DEMAND_RATES[regime];
        }

        // Scenario overlays on top of per-stop demand
        let scenarioStopScale = 1.0;
        if (scenario === 'HUB_EVENT_SURGE' && stop.isControlPoint) {
          scenarioStopScale = 1.8; // was 2.45 — tempered because profiles already boost hubs
        } else if (scenario === 'DOWNTOWN_GRIDLOCK' && stop.isControlPoint) {
          scenarioStopScale = 1.2;
        } else if (scenario === 'CORRIDOR_INCIDENT') {
          scenarioStopScale = 0.85; // incident reduces passengers at affected stops
        }

        const expectedArrivals =
          (stop.arrivalRatePaxPerMin / 60) * demandScale * scenarioStopScale * simDt;
        const accKey = `\${route.routeId}:\${stop.stopId}`;
        const accumulated = (this.stopFractionalPax[accKey] ?? 0) + expectedArrivals;
        const arrivals = Math.floor(accumulated);
        this.stopFractionalPax[accKey] = accumulated - arrivals;
        stop.waitingPassengers = Math.min(80, stop.waitingPassengers + arrivals);
      }
    }
  }

  private processStopArrival(
    bus: SimulatedBus,
    route: TransitRoute,
    stop: TransitStop,
    stopIndex: number,
    simTimeSec: number,
    opts?: {
      externalControlled?: boolean;
      externalPax?: number;
    }
  ): boolean {
    this.predictor.recordStopArrival(bus, stop.stopId, simTimeSec);

    const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
    const isTerminus =
      bus.direction === 'INBOUND' ? stopIndex <= 0 : stopIndex >= route.stops.length - 1;
    const alighting = Math.min(
      bus.passengerLoad,
      Math.round(2 + bus.passengerLoad * (isTerminus ? 1.0 : 0.19))
    );
    const spaceAvailable = Math.max(0, bus.capacity - (bus.passengerLoad - alighting));
    const boarding = Math.min(spaceAvailable, stop.waitingPassengers);
    stop.waitingPassengers = Math.max(0, stop.waitingPassengers - boarding);

    const directedDist =
      bus.direction === 'INBOUND'
        ? route.totalLengthMeters - stop.distanceAlongRouteMeters
        : stop.distanceAlongRouteMeters;
    const directedOrder =
      bus.direction === 'INBOUND' ? route.stops.length - 1 - stopIndex : stopIndex;
    const scheduledSimTimeSec = Math.round(
      bus.tripStartSimTimeSec + directedDist / baseSpeedMps + directedOrder * 14
    );
    const actualSimTimeSec = Math.round(simTimeSec);
    const delaySec = actualSimTimeSec - scheduledSimTimeSec;

    if (typeof opts?.externalPax === 'number' && opts.externalPax > 0) {
      bus.passengerLoad = opts.externalPax;
    } else {
      bus.passengerLoad = Math.max(0, bus.passengerLoad - alighting + boarding);
    }

    const scenarioDwellScale =
      this.config.trafficScenario === 'RAIN_SLOWDOWN'
        ? 1.24
        : this.config.trafficScenario === 'HUB_EVENT_SURGE'
        ? 1.2
        : 1.0;
    const dwellSec = (4 + boarding * 1.85 + alighting * 0.95) * scenarioDwellScale;

    if (!opts?.externalControlled) {
      bus.dwellRemainingSec = Number(dwellSec.toFixed(1));
      bus.state = 'BOARDING';
      bus.speedKmh = 0;
    } else if (dwellSec >= 10 && !isTerminus && bus.activeHoldRemainingSec <= 0) {
      // Coupling real boarding queue delay back into SUMO when passenger load is elevated
      this.enqueueTraciCommand({
        type: 'traci:dwell',
        busId: bus.busId,
        fleetCode: bus.fleetCode,
        dwellSec: Math.min(28, Math.round(dwellSec)),
      });
    }

    if (stop.lastDepartureSimTimeSec > 0) {
      const arrivalHeadwaySec = Math.max(
        30,
        Math.min(
          route.scheduledHeadwaySec * 2.5,
          Math.round(simTimeSec - stop.lastDepartureSimTimeSec)
        )
      );
      const sampleQ = Math.min(0.28, Math.max(0.02, dwellSec / Math.max(60, arrivalHeadwaySec)));
      stop.qFactor = Number((stop.qFactor * 0.68 + sampleQ * 0.32).toFixed(3));
      stop.avgDwellSec = Math.round(stop.avgDwellSec * 0.65 + dwellSec * 0.35);
      stop.recentHeadways.push({
        simTimeSec: actualSimTimeSec,
        fleetCode: bus.fleetCode,
        headwaySec: arrivalHeadwaySec,
        dwellSec: Math.round(dwellSec),
        delaySec,
      });
      if (stop.recentHeadways.length > 16) stop.recentHeadways.shift();
      this.recomputeStopWaitStats(stop, route.scheduledHeadwaySec);
    } else {
      stop.avgDwellSec = Math.round(dwellSec);
    }
    stop.lastDepartureSimTimeSec = simTimeSec + dwellSec;

    bus.stopPassages.push({
      stopId: stop.stopId,
      stopName: stop.stopName,
      sequence: stop.sequence,
      actualSimTimeSec,
      scheduledSimTimeSec,
      delaySec,
      boardingPax: boarding,
      // Store cumulative route distance — MQTT publisher computes segment distance from adjacent records
      distMeters: Math.round(directedDist),
    });
    if (bus.stopPassages.length > 35) bus.stopPassages.shift();

    // Execute selected Buskit Holding Control Policy at control stops
    if (
      this.config.holdingPolicy !== 'NONE' &&
      stop.isControlPoint &&
      !isTerminus
    ) {
      let holdToApply = 0;
      let holdMode: HoldingEvent['mode'] = 'AUTO_EQUALIZER';
      let holdReason = bus.predictions.controlReason;

      if (this.config.holdingPolicy === 'FIXED_60S') {
        if (bus.forwardHeadwaySec < route.scheduledHeadwaySec * 0.72) {
          holdToApply = 60;
          holdMode = 'FIXED_60S';
          holdReason = `Buskit Fixed 60s hold triggered (fwd headway ${bus.forwardHeadwaySec}s < 72% target).`;
        }
      } else if (this.config.holdingPolicy === 'NAIVE_HEADWAY') {
        const deficit = route.scheduledHeadwaySec - bus.forwardHeadwaySec;
        if (deficit > route.scheduledHeadwaySec * 0.15) {
          holdToApply = Math.min(this.config.maxHoldSec, Math.round(deficit));
          holdMode = 'NAIVE_HEADWAY';
          holdReason = `Buskit Naive Headway hold (${holdToApply}s = H_target − H_fwd).`;
        }
      } else if (this.config.holdingPolicy === 'ML_EQUALIZER') {
        if (bus.predictions.recommendedHoldSec >= 12) {
          holdToApply = bus.predictions.recommendedHoldSec;
          holdMode = 'AUTO_EQUALIZER';
        }
      }

      if (holdToApply >= 10) {
        this.applyHold(bus.busId, holdToApply, holdMode, holdReason);
      }
    }

    return isTerminus;
  }

  public ingestTraciFrame(payload: {
    step?: number;
    scenario?: TrafficScenario;
    intensity?: number;
    vehicles?: {
      id: string;
      routeId?: string;
      direction?: 'OUTBOUND' | 'INBOUND' | null;
      lat: number;
      lng: number;
      speedKmh: number;
      bearing?: number;
      passengerLoad?: number;
      distanceMeters?: number;
      roadId?: string;
      laneIndex?: number;
      isStopped?: boolean;
    }[];
  }): void {
    const wasConnected = this.traciStatus.connected;
    this.traciStatus.connected = true;
    this.traciStatus.lastHeartbeatIso = new Date().toISOString();
    if (payload.scenario) this.traciStatus.syncedScenario = payload.scenario;
    if (typeof payload.intensity === 'number') this.traciStatus.syncedIntensity = payload.intensity;

    if (!wasConnected && !this.manualOverrideToInternal) {
      this.setSourceMode('EXTERNAL_TRACI', false);
    }

    let simDt = 1.0;
    if (typeof payload.step === 'number') {
      if (this.lastTraciStep !== null && payload.step > this.lastTraciStep) {
        simDt = Math.max(0.5, Math.min(10, payload.step - this.lastTraciStep));
      }
      this.lastTraciStep = payload.step;
      this.traciStatus.sumoStep = payload.step;
    }

    if (!Array.isArray(payload.vehicles) || payload.vehicles.length === 0) return;

    this.traciStatus.mappedVehicles = payload.vehicles.length;

    if (this.config.sourceMode !== 'EXTERNAL_TRACI') return;
    if (!this.config.running) return;

    this.config.simTimeSec += simDt;
    this.accumulateStopPassengers(simDt);

    for (const v of payload.vehicles) {
      const normalizedIncomingId = v.id.replace(/_/g, '-');
      const target = this.buses.find(
        (b) =>
          b.busId === v.id ||
          b.fleetCode === v.id ||
          b.fleetCode === normalizedIncomingId
      );
      if (!target) continue;

      const route =
        (v.routeId
          ? this.routes.find(
              (r) =>
                r.routeId === v.routeId ||
                r.shortName === v.routeId ||
                r.routeId.replace(/[^a-zA-Z0-9_]/g, '_') === v.routeId
            )
          : undefined) ?? this.routes.find((r) => r.routeId === target.routeId);

      target.telemetrySource = 'EXTERNAL_TRACI';
      target.speedKmh = Number(Math.max(0, v.speedKmh).toFixed(1));
      if (typeof v.laneIndex === 'number') {
        target.sumoLaneIndex = v.laneIndex;
      }

      if (target.activeHoldRemainingSec > 0) {
        target.activeHoldRemainingSec = Math.max(0, target.activeHoldRemainingSec - simDt);
      }

      if (route && route.shape.length >= 2) {
        const prevDist = target.distanceAlongRouteMeters;
        const prevDirection = target.direction;
        const rawRoadId = typeof v.roadId === 'string' ? v.roadId : '';
        const isRevRoad = rawRoadId.endsWith('_REV');
        const canonicalRoadId = isRevRoad ? rawRoadId.slice(0, -4) : rawRoadId;

        const inferredDirection: 'OUTBOUND' | 'INBOUND' =
          v.direction === 'INBOUND' || isRevRoad
            ? 'INBOUND'
            : v.direction === 'OUTBOUND' || (rawRoadId.length > 0 && !rawRoadId.startsWith(':'))
            ? 'OUTBOUND'
            : prevDirection;

        let hintDist = prevDist;
        let matchedEdge =
          canonicalRoadId && !canonicalRoadId.startsWith(':')
            ? this.sumoGraph.edgeMap[canonicalRoadId]
            : undefined;

        if (!matchedEdge && canonicalRoadId && !canonicalRoadId.startsWith(':')) {
          const match = /^E_.+_(\d+)_(\d+)$/.exec(canonicalRoadId);
          if (match) {
            const fromIdx = Number(match[1]);
            const toIdx = Number(match[2]);
            const dFrom = route.stops[fromIdx]?.distanceAlongRouteMeters;
            const dTo = route.stops[toIdx]?.distanceAlongRouteMeters;
            if (typeof dFrom === 'number' && typeof dTo === 'number') {
              hintDist = (dFrom + dTo) / 2;
            }
          }
        } else if (matchedEdge) {
          hintDist = (matchedEdge.startDistM + matchedEdge.endDistM) / 2;
        }

        const proj = projectGeoOntoShapeNearDistance(
          route.shape,
          { lat: v.lat, lng: v.lng },
          hintDist,
          Math.max(2500, route.totalLengthMeters * 0.35)
        );

        if (proj.lateralErrorMeters <= 400) {
          target.lat = proj.lat;
          target.lng = proj.lng;
          const dirBearing =
            inferredDirection === 'INBOUND' ? (proj.bearing + 180) % 360 : proj.bearing;
          target.bearing = Number(dirBearing.toFixed(1));
          target.distanceAlongRouteMeters = proj.distanceAlongRouteMeters;
        } else {
          target.lat = v.lat;
          target.lng = v.lng;
          if (typeof v.bearing === 'number') target.bearing = v.bearing;
          target.distanceAlongRouteMeters = Math.max(
            0,
            Math.min(route.totalLengthMeters, hintDist)
          );
        }

        const resolvedEdge =
          matchedEdge ??
          resolveEdgeForDistance(this.sumoGraph, route.routeId, target.distanceAlongRouteMeters);
        target.sumoEdgeId =
          rawRoadId.length > 0 ? rawRoadId : resolvedEdge?.edgeId ?? target.sumoEdgeId;

        const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
        const speedMps = (target.speedKmh * 1000) / 3600;
        if (resolvedEdge) {
          const scenarioEdge = computeScenarioEdgeSpeedMps(
            resolvedEdge,
            this.config.trafficScenario,
            this.config.trafficIntensity,
            DEMAND_RATES[this.config.demandRegime],
            this.config.simTimeSec
          );
          if (target.speedKmh >= 4) {
            const measuredRatio = route.baseSpeedKmh / target.speedKmh;
            target.congestionIndex = Number(
              Math.max(
                0.85,
                Math.min(3.5, measuredRatio * 0.65 + scenarioEdge.congestionIndex * 0.35)
              ).toFixed(2)
            );
          } else {
            target.congestionIndex = scenarioEdge.congestionIndex;
          }
        }

        if (route.linkSpeedsMps && route.linkSpeedsMps.length > 0 && target.speedKmh >= 2) {
          const rawLIdx =
            inferredDirection === 'INBOUND' ? target.nextStopIndex : target.nextStopIndex - 1;
          const lIdx = Math.max(0, Math.min(route.linkSpeedsMps.length - 1, rawLIdx));
          const prevLinkMps = route.linkSpeedsMps[lIdx] ?? baseSpeedMps;
          route.linkSpeedsMps[lIdx] = Number((prevLinkMps * 0.85 + speedMps * 0.15).toFixed(2));
        }

        // Detect direction turnaround at termini cleanly in SUMO TraCI
        if (inferredDirection !== prevDirection) {
          if (inferredDirection === 'INBOUND') {
            const endIdx = Math.max(0, route.stops.length - 1);
            const endStop = route.stops[endIdx];
            if (endStop && target.lastPassedStopIndex < endIdx) {
              this.processStopArrival(target, route, endStop, endIdx, this.config.simTimeSec, {
                externalControlled: true,
                externalPax: v.passengerLoad,
              });
            }
            target.direction = 'INBOUND';
            target.tripCount = (target.tripCount ?? 1) + 1;
            target.tripId = `TRIP_${route.shortName}_${target.fleetCode.split('-')[1] ?? '01'}_${target.tripCount}`;
            target.tripStartSimTimeSec = Math.round(this.config.simTimeSec);
            target.lastPassedStopIndex = endIdx;
            target.lastPassedStopName = endStop?.stopName ?? 'Terminus';
            target.nextStopIndex = Math.max(0, endIdx - 1);
            target.terminusStopName = route.stops[0]?.stopName ?? 'Origin';
            target.nextStopName =
              route.stops[target.nextStopIndex]?.stopName ?? target.terminusStopName;
            target.stopPassages = endStop
              ? [
                  {
                    stopId: endStop.stopId,
                    stopName: endStop.stopName,
                    sequence: endStop.sequence,
                    actualSimTimeSec: Math.round(this.config.simTimeSec),
                    scheduledSimTimeSec: Math.round(this.config.simTimeSec),
                    delaySec: 0,
                    boardingPax: 8,
                  },
                ]
              : [];
          } else {
            const startStop = route.stops[0];
            if (startStop && target.lastPassedStopIndex > 0) {
              this.processStopArrival(target, route, startStop, 0, this.config.simTimeSec, {
                externalControlled: true,
                externalPax: v.passengerLoad,
              });
            }
            target.direction = 'OUTBOUND';
            target.tripCount = (target.tripCount ?? 1) + 1;
            target.tripId = `TRIP_${route.shortName}_${target.fleetCode.split('-')[1] ?? '01'}_${target.tripCount}`;
            target.tripStartSimTimeSec = Math.round(this.config.simTimeSec);
            target.lastPassedStopIndex = 0;
            target.lastPassedStopName = startStop?.stopName ?? 'Origin';
            target.nextStopIndex = route.stops.length > 1 ? 1 : 0;
            target.terminusStopName =
              route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
            target.nextStopName =
              route.stops[target.nextStopIndex]?.stopName ?? target.terminusStopName;
            target.stopPassages = startStop
              ? [
                  {
                    stopId: startStop.stopId,
                    stopName: startStop.stopName,
                    sequence: startStop.sequence,
                    actualSimTimeSec: Math.round(this.config.simTimeSec),
                    scheduledSimTimeSec: Math.round(this.config.simTimeSec),
                    delaySec: 0,
                    boardingPax: 8,
                  },
                ]
              : [];
          }
          if (typeof v.passengerLoad !== 'number') {
            const originQueue = route.stops[0]?.waitingPassengers ?? 8;
            const boardingOnTurn = Math.min(target.capacity, Math.max(6, Math.round(originQueue * 0.65)));
            target.passengerLoad = boardingOnTurn;
          }
        } else if (target.direction === 'INBOUND') {
          while (target.nextStopIndex >= 0) {
            const upcoming = route.stops[target.nextStopIndex];
            if (!upcoming) break;
            if (target.distanceAlongRouteMeters <= upcoming.distanceAlongRouteMeters + 22) {
              const hitTerminus = this.processStopArrival(
                target,
                route,
                upcoming,
                target.nextStopIndex,
                this.config.simTimeSec,
                { externalControlled: true, externalPax: v.passengerLoad }
              );
              target.lastPassedStopIndex = target.nextStopIndex;
              target.lastPassedStopName = upcoming.stopName;
              if (hitTerminus || target.nextStopIndex === 0) break;
              target.nextStopIndex -= 1;
            } else {
              break;
            }
          }
          target.nextStopName =
            route.stops[target.nextStopIndex]?.stopName ?? target.terminusStopName;
        } else {
          while (target.nextStopIndex < route.stops.length) {
            const upcoming = route.stops[target.nextStopIndex];
            if (!upcoming) break;
            if (target.distanceAlongRouteMeters >= upcoming.distanceAlongRouteMeters - 22) {
              const hitTerminus = this.processStopArrival(
                target,
                route,
                upcoming,
                target.nextStopIndex,
                this.config.simTimeSec,
                { externalControlled: true, externalPax: v.passengerLoad }
              );
              target.lastPassedStopIndex = target.nextStopIndex;
              target.lastPassedStopName = upcoming.stopName;
              if (hitTerminus || target.nextStopIndex >= route.stops.length - 1) break;
              target.nextStopIndex += 1;
            } else {
              break;
            }
          }
          target.nextStopName =
            route.stops[target.nextStopIndex]?.stopName ?? target.terminusStopName;
        }

        const prevD = route.stops[target.lastPassedStopIndex]?.distanceAlongRouteMeters ?? 0;
        const nextD =
          route.stops[target.nextStopIndex]?.distanceAlongRouteMeters ?? route.totalLengthMeters;
        const traciSegSpan = Math.max(1, Math.abs(nextD - prevD));
        const traciDistPct = Math.max(
          0,
          Math.min(100, (Math.abs(target.distanceAlongRouteMeters - prevD) / traciSegSpan) * 100)
        );
        // Blend with time-based progress to keep bar aligned with ETA countdown
        const traciEtaSec = target.predictions?.nextStopEtaSec ?? 999;
        const traciBaseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
        const traciSchedSegSec = Math.max(10, traciSegSpan / traciBaseSpeedMps);
        const traciTimePct = Math.max(0, Math.min(100, (1 - traciEtaSec / traciSchedSegSec) * 100));
        target.segmentProgressPct = Math.round(traciDistPct * 0.6 + traciTimePct * 0.4);
      } else {
        target.lat = v.lat;
        target.lng = v.lng;
        if (typeof v.bearing === 'number') target.bearing = v.bearing;
        if (typeof v.distanceMeters === 'number') {
          target.distanceAlongRouteMeters = v.distanceMeters;
        }
        if (typeof v.roadId === 'string') target.sumoEdgeId = v.roadId;
      }

      if (typeof v.passengerLoad === 'number' && v.passengerLoad > 0) {
        target.passengerLoad = v.passengerLoad;
      }

      const stopped = Boolean(v.isStopped) || target.speedKmh < 1.4;
      const atTerminus =
        target.direction === 'INBOUND'
          ? target.nextStopIndex === 0 && target.distanceAlongRouteMeters <= 45
          : target.nextStopIndex >= (route?.stops.length ?? 1) - 1 &&
            target.distanceAlongRouteMeters >= (route?.totalLengthMeters ?? 1000) - 45;

      if (target.activeHoldRemainingSec > 0) {
        target.state = 'HOLDING';
        target.sumoSignalState = 'FREE';
      } else if (v.isStopped && atTerminus) {
        target.state = 'LAYOVER';
        target.sumoSignalState = 'FREE';
      } else if (v.isStopped) {
        target.state = 'BOARDING';
        target.sumoSignalState = 'FREE';
      } else if (stopped) {
        target.state = 'BOARDING';
        target.sumoSignalState = 'RED_WAIT';
      } else {
        target.state = 'RUNNING';
        target.sumoSignalState = 'GREEN';
      }
      target.lastUpdatedSimTimeSec = this.config.simTimeSec;
    }

    this.recomputeHeadwaysAndPredictions(simDt);
    if (this.config.simTimeSec - this.lastHistorySampleSec >= 5) {
      this.sampleHistoryPoint();
    }
  }

  public injectBusDelay(busId: string, delaySec: number): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    const clampedDelay = Math.max(15, delaySec);
    bus.dwellRemainingSec += clampedDelay;
    bus.state = 'BOARDING';
    bus.speedKmh = 0;
    this.enqueueTraciCommand({
      type: 'traci:perturb',
      busId: bus.busId,
      fleetCode: bus.fleetCode,
      delaySec: clampedDelay,
    });
  }

  public surgeStopDemand(routeId: string, stopId: string, extraPax: number): void {
    const route = this.routes.find((r) => r.routeId === routeId);
    const stop = route?.stops.find((s) => s.stopId === stopId);
    if (!stop) return;
    stop.waitingPassengers = Math.min(65, stop.waitingPassengers + extraPax);
  }

  public applyHold(
    busId: string,
    holdSec: number,
    mode: HoldingEvent['mode'] = 'MANUAL',
    reason = 'Dispatcher manual holding command'
  ): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    const clamped = Math.max(10, Math.min(this.config.maxHoldSec, Math.round(holdSec)));
    bus.activeHoldRemainingSec = clamped;
    bus.totalHoldAppliedSec += clamped;
    bus.state = 'HOLDING';
    bus.speedKmh = 0;

    this.holdingEventSeq += 1;
    this.holdingEvents.unshift({
      id: `HOLD_${Math.round(this.config.simTimeSec)}_${this.holdingEventSeq}`,
      simTimeSec: Math.round(this.config.simTimeSec),
      timestampIso: new Date().toISOString(),
      busId: bus.busId,
      fleetCode: bus.fleetCode,
      routeShortName: bus.routeShortName,
      stopName: bus.nextStopName,
      holdDurationSec: clamped,
      mode,
      reason,
    });
    if (this.holdingEvents.length > 50) this.holdingEvents.pop();

    if (this.config.sourceMode === 'EXTERNAL_TRACI' || this.traciStatus.connected) {
      this.enqueueTraciCommand({
        type: 'traci:hold',
        busId: bus.busId,
        fleetCode: bus.fleetCode,
        holdSec: clamped,
        stopName: bus.nextStopName,
      });
      this.traciStatus.lastCommandAck = `Hold ${clamped}s queued for ${bus.fleetCode}`;
    }
  }

  public releaseHold(busId: string): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    bus.activeHoldRemainingSec = 0;
    if (bus.state === 'HOLDING') {
      bus.state = bus.dwellRemainingSec > 0 ? 'BOARDING' : 'RUNNING';
    }
    this.enqueueTraciCommand({
      type: 'traci:releaseHold',
      busId: bus.busId,
      fleetCode: bus.fleetCode,
    });
  }

  public step(realDeltaSec: number): void {
    if (!this.config.running) return;
    if (this.config.sourceMode === 'EXTERNAL_TRACI' && this.traciStatus.connected) {
      // External SUMO TraCI drives simulation clock and all vehicle positions via ingestTraciFrame()
      return;
    }

    const simDt = Math.min(10, realDeltaSec * this.config.speedMultiplier);
    this.config.simTimeSec += simDt;
    const demandScale = DEMAND_RATES[this.config.demandRegime];
    const scenario = this.config.trafficScenario;
    const trafficIntensity = this.config.trafficIntensity;

    // 1. Accumulate passengers stochastically at every Casablanca stop
    this.accumulateStopPassengers(simDt);

    // Group buses strictly by (routeId, direction) for same-direction IDM car-following
    const busesByRoute: Record<string, SimulatedBus[]> = {};
    for (const b of this.buses) {
      if (!busesByRoute[b.routeId]) busesByRoute[b.routeId] = [];
      busesByRoute[b.routeId].push(b);
    }
    const leadLookup: Record<string, { lead: SimulatedBus; gapM: number }> = {};
    for (const route of this.routes) {
      const routeFleet = busesByRoute[route.routeId] ?? [];
      const totalLen = Math.max(100, route.totalLengthMeters);
      for (const dir of ['OUTBOUND', 'INBOUND'] as const) {
        const dirFleet = routeFleet
          .filter((b) => b.direction === dir)
          .sort((a, b) => {
            const da = dir === 'INBOUND' ? totalLen - a.distanceAlongRouteMeters : a.distanceAlongRouteMeters;
            const db = dir === 'INBOUND' ? totalLen - b.distanceAlongRouteMeters : b.distanceAlongRouteMeters;
            return da - db;
          });
        for (let i = 0; i < dirFleet.length - 1; i++) {
          const curr = dirFleet[i];
          const lead = dirFleet[i + 1];
          const da = dir === 'INBOUND' ? totalLen - curr.distanceAlongRouteMeters : curr.distanceAlongRouteMeters;
          const db = dir === 'INBOUND' ? totalLen - lead.distanceAlongRouteMeters : lead.distanceAlongRouteMeters;
          const gapM = Math.max(1, db - da);
          leadLookup[curr.busId] = { lead, gapM };
        }
      }
    }

    // 2. Advance each bus along its canonical SUMO junction/edge graph
    for (let rIdx = 0; rIdx < this.routes.length; rIdx++) {
      const route = this.routes[rIdx];
      const fleet = busesByRoute[route.routeId] ?? [];
      const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);

      for (const bus of fleet) {
        bus.telemetrySource = 'SUMO_GRAPH';
        const currentEdge = resolveEdgeForDistance(
          this.sumoGraph,
          route.routeId,
          bus.distanceAlongRouteMeters
        );
        if (currentEdge) {
          bus.sumoEdgeId = currentEdge.edgeId;
        }

        if (bus.activeHoldRemainingSec > 0) {
          bus.activeHoldRemainingSec = Math.max(0, bus.activeHoldRemainingSec - simDt);
          bus.state = 'HOLDING';
          bus.speedKmh = 0;
          bus.sumoLaneIndex = 0;
          bus.sumoSignalState = 'FREE';
          if (bus.activeHoldRemainingSec === 0) {
            bus.state = bus.dwellRemainingSec > 0 ? 'BOARDING' : 'RUNNING';
          }
          continue;
        }

        if (bus.dwellRemainingSec > 0) {
          bus.dwellRemainingSec = Math.max(0, bus.dwellRemainingSec - simDt);
          bus.state = 'BOARDING';
          bus.speedKmh = 0;
          bus.sumoLaneIndex = 0;
          bus.sumoSignalState = 'FREE';
          if (bus.dwellRemainingSec === 0) {
            bus.state = 'RUNNING';
          }
          continue;
        }

        // SUMO Edge scenario speed limit & congestion calculation
        const edgeMetrics = currentEdge
          ? computeScenarioEdgeSpeedMps(
              currentEdge,
              scenario,
              trafficIntensity,
              demandScale,
              this.config.simTimeSec
            )
          : { maxSpeedMps: baseSpeedMps, congestionIndex: 1.0 };

        bus.congestionIndex = edgeMetrics.congestionIndex;

        // Traffic signal phase check at shared SUMO junction ahead
        const toNode = currentEdge ? this.sumoGraph.junctionMap[currentEdge.toNodeId] : undefined;
        const signalState: SumoSignalState = getJunctionSignalState(
          toNode,
          this.config.simTimeSec,
          rIdx
        );
        bus.sumoSignalState = signalState;

        const distToEdgeEnd = currentEdge
          ? bus.direction === 'INBOUND'
            ? bus.distanceAlongRouteMeters - currentEdge.startDistM
            : currentEdge.endDistM - bus.distanceAlongRouteMeters
          : 999;

        if (signalState === 'RED_WAIT' && distToEdgeEnd >= 4 && distToEdgeEnd <= 28) {
          bus.speedKmh = 0;
          bus.state = 'RUNNING';
          bus.sumoLaneIndex = 0;
          continue;
        }

        // Intelligent Driver Model (IDM) car-following constraint on SUMO edge
        const leadInfo = leadLookup[bus.busId];
        let idmScale = 1.0;
        let laneIdx = 0;
        if (leadInfo && leadInfo.gapM < 120) {
          const desiredGap = 14 + ((bus.speedKmh / 3.6) * 1.6);
          if (leadInfo.gapM < 22 && leadInfo.lead.speedKmh < 2) {
            // Pull into passing lane 1 if lead bus is holding/boarding at curb bay
            laneIdx = 1;
            idmScale = 0.72;
          } else if (leadInfo.gapM < desiredGap) {
            idmScale = Math.max(0.25, leadInfo.gapM / Math.max(1, desiredGap));
          }
        }
        // Keep curb lane 0 when approaching next bus stop bay
        const nextStop = route.stops[bus.nextStopIndex];
        const distToNextStop = nextStop
          ? bus.direction === 'INBOUND'
            ? bus.distanceAlongRouteMeters - nextStop.distanceAlongRouteMeters
            : nextStop.distanceAlongRouteMeters - bus.distanceAlongRouteMeters
          : 999;
        bus.sumoLaneIndex = distToNextStop <= 120 ? 0 : laneIdx;

        const loadFactor = 1 - Math.min(0.18, (bus.passengerLoad / bus.capacity) * 0.16);
        const incidentEdgeScale = currentEdge
          ? this.activeCorridorEdgeScales[currentEdge.edgeId] ??
            this.activeCorridorEdgeScales[`${currentEdge.edgeId}_REV`] ??
            1.0
          : 1.0;
        const edgeMaxKmh = edgeMetrics.maxSpeedMps * 3.6 * incidentEdgeScale;
        const targetSpeedKmh = edgeMaxKmh * loadFactor * idmScale;

        bus.speedKmh = Number(Math.max(4.0, Math.min(46, targetSpeedKmh)).toFixed(1));
        bus.state = 'RUNNING';

        const speedMps = (bus.speedKmh * 1000) / 3600;
        const prevDist = bus.distanceAlongRouteMeters;
        let nextDist =
          bus.direction === 'INBOUND'
            ? prevDist - speedMps * simDt
            : prevDist + speedMps * simDt;

        // Update Buskit per-link speed window gently while bus traverses the SUMO edge
        if (route.linkSpeedsMps && route.linkSpeedsMps.length > 0) {
          const rawLIdx = bus.direction === 'INBOUND' ? bus.nextStopIndex : bus.nextStopIndex - 1;
          const lIdx = Math.max(0, Math.min(route.linkSpeedsMps.length - 1, rawLIdx));
          const prevLinkMps = route.linkSpeedsMps[lIdx] ?? baseSpeedMps;
          route.linkSpeedsMps[lIdx] = Number((prevLinkMps * 0.9 + speedMps * 0.1).toFixed(2));
        }

        // Check if bus reaches its upcoming stop bay along its active travel direction
        const reachedStop =
          nextStop &&
          (bus.direction === 'INBOUND'
            ? nextDist <= nextStop.distanceAlongRouteMeters
            : nextDist >= nextStop.distanceAlongRouteMeters);

        if (reachedStop && nextStop) {
          nextDist = nextStop.distanceAlongRouteMeters;
          const isTerminus = this.processStopArrival(
            bus,
            route,
            nextStop,
            bus.nextStopIndex,
            this.config.simTimeSec
          );

          if (isTerminus) {
            // Preserve the terminus stop passage that processStopArrival just pushed,
            // so the roadmap of the new trip starts from the terminus as its first passed stop.
            const terminusPassage = bus.stopPassages[bus.stopPassages.length - 1];
            const flipToInbound = bus.direction === 'OUTBOUND';
            bus.direction = flipToInbound ? 'INBOUND' : 'OUTBOUND';
            bus.tripCount = (bus.tripCount ?? 1) + 1;
            bus.tripId = `TRIP_${route.shortName}_${bus.fleetCode.split('-')[1] ?? '01'}_${bus.tripCount}`;
            bus.tripStartSimTimeSec = Math.round(this.config.simTimeSec + 18);
            bus.lastPassedStopIndex = bus.nextStopIndex;
            bus.lastPassedStopName = nextStop.stopName;
            bus.nextStopIndex = flipToInbound
              ? Math.max(0, route.stops.length - 2)
              : route.stops.length > 1
              ? 1
              : 0;
            bus.terminusStopName = flipToInbound
              ? (route.stops[0]?.stopName ?? 'Origin')
              : (route.stops[route.stops.length - 1]?.stopName ?? 'Terminus');
            const originStop = flipToInbound ? route.stops[route.stops.length - 1] : route.stops[0];
            const turnBoard = Math.min(
              bus.capacity,
              Math.max(6, Math.round((originStop?.waitingPassengers ?? 8) * 0.65))
            );
            bus.passengerLoad = turnBoard;
            bus.dwellRemainingSec = 18;
            bus.state = 'LAYOVER';
            // Reset passage history for the new trip, keeping only the terminus anchor.
            bus.stopPassages = terminusPassage ? [terminusPassage] : [];
          } else {
            bus.lastPassedStopIndex = bus.nextStopIndex;
            bus.lastPassedStopName = nextStop.stopName;
            bus.nextStopIndex += bus.direction === 'INBOUND' ? -1 : 1;
          }
          bus.nextStopName = route.stops[bus.nextStopIndex]?.stopName ?? bus.terminusStopName;
        }

        if (bus.direction === 'OUTBOUND' && nextDist >= route.totalLengthMeters) {
          nextDist = route.totalLengthMeters;
          bus.direction = 'INBOUND';
          bus.tripCount = (bus.tripCount ?? 1) + 1;
          bus.tripStartSimTimeSec = Math.round(this.config.simTimeSec + 18);
          bus.lastPassedStopIndex = Math.max(0, route.stops.length - 1);
          bus.lastPassedStopName = route.stops[bus.lastPassedStopIndex]?.stopName ?? 'Terminus';
          bus.nextStopIndex = Math.max(0, route.stops.length - 2);
          bus.terminusStopName = route.stops[0]?.stopName ?? 'Origin';
          bus.nextStopName = route.stops[bus.nextStopIndex]?.stopName ?? bus.terminusStopName;
          bus.dwellRemainingSec = 18;
          bus.state = 'LAYOVER';
          bus.stopPassages = [];
        } else if (bus.direction === 'INBOUND' && nextDist <= 0) {
          nextDist = 0;
          bus.direction = 'OUTBOUND';
          bus.tripCount = (bus.tripCount ?? 1) + 1;
          bus.tripStartSimTimeSec = Math.round(this.config.simTimeSec + 18);
          bus.lastPassedStopIndex = 0;
          bus.lastPassedStopName = route.stops[0]?.stopName ?? 'Origin';
          bus.nextStopIndex = route.stops.length > 1 ? 1 : 0;
          bus.terminusStopName = route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
          bus.nextStopName = route.stops[bus.nextStopIndex]?.stopName ?? bus.terminusStopName;
          bus.dwellRemainingSec = 18;
          bus.state = 'LAYOVER';
          bus.stopPassages = [];
        }

        bus.distanceAlongRouteMeters = Math.max(0, Math.min(route.totalLengthMeters, nextDist));
        const newEdge = resolveEdgeForDistance(
          this.sumoGraph,
          route.routeId,
          bus.distanceAlongRouteMeters
        );
        if (newEdge) bus.sumoEdgeId = newEdge.edgeId;

        const prevStopDist = route.stops[bus.lastPassedStopIndex]?.distanceAlongRouteMeters ?? 0;
        const upcomingStopDist =
          route.stops[bus.nextStopIndex]?.distanceAlongRouteMeters ?? route.totalLengthMeters;
        const segSpan = Math.max(1, Math.abs(upcomingStopDist - prevStopDist));
        const distBasedPct = Math.max(
          0,
          Math.min(100, (Math.abs(bus.distanceAlongRouteMeters - prevStopDist) / segSpan) * 100)
        );
        // Blend distance-based progress with time-based progress so the bar correlates
        // with the ETA countdown rather than just physical position.
        const nextEtaSec = bus.predictions?.nextStopEtaSec ?? 999;
        const schedSegSec = Math.max(10, segSpan / baseSpeedMps);
        const timeBasedPct = Math.max(0, Math.min(100, (1 - nextEtaSec / schedSegSec) * 100));
        bus.segmentProgressPct = Math.round(distBasedPct * 0.6 + timeBasedPct * 0.4);

        const geo = positionAlongShape(route.shape, bus.distanceAlongRouteMeters);
        bus.lat = geo.lat;
        bus.lng = geo.lng;
        bus.bearing = bus.direction === 'INBOUND' ? (geo.bearing + 180) % 360 : geo.bearing;
        bus.lastUpdatedSimTimeSec = this.config.simTimeSec;
      }
    }

    // 3. Recompute headways, 1-D physical spacing, bunching exposure, and ML predictions
    this.recomputeHeadwaysAndPredictions(simDt);

    // 4. Sample Time-Space & Bunching trend ring buffers every 5 simulated seconds
    if (this.config.simTimeSec - this.lastHistorySampleSec >= 5) {
      this.sampleHistoryPoint();
    }
  }

  private sampleHistoryPoint(): void {
    this.lastHistorySampleSec = this.config.simTimeSec;
    for (const bus of this.buses) {
      this.timeSpaceHistory.push({
        simTimeSec: Math.round(this.config.simTimeSec),
        busId: bus.busId,
        fleetCode: bus.fleetCode,
        routeId: bus.routeId,
        distanceMeters: Math.round(bus.distanceAlongRouteMeters),
        direction: bus.direction,
        bunchingStatus: bus.bunchingStatus,
        isHolding: bus.state === 'HOLDING',
      });
    }
    const maxPoints = this.buses.length * 72;
    if (this.timeSpaceHistory.length > maxPoints) {
      this.timeSpaceHistory = this.timeSpaceHistory.slice(-maxPoints);
    }

    const kpis = this.computeKPIs();
    this.bunchingTrend.push({
      simTimeSec: Math.round(this.config.simTimeSec),
      bunchedCount: kpis.bunchedPairsCount,
      spacingBunchedCount: kpis.spacingBunchedCount,
      convergingCount: kpis.convergingCount,
      nominalCount: Math.max(
        0,
        kpis.totalBuses - kpis.bunchedPairsCount - kpis.convergingCount
      ),
      activeHolds: kpis.activeHoldsCount,
      headwayCV: kpis.headwayCV,
      avgExcessWaitSec: kpis.avgExcessWaitSec,
      bunchingExposureVehSec: kpis.bunchingExposureVehSec,
    });
    if (this.bunchingTrend.length > 72) {
      this.bunchingTrend.shift();
    }
  }

  private recomputeHeadwaysAndPredictions(simDt = 0): void {
    this.predictor.clearPendingBatch();
    const busesByRoute: Record<string, SimulatedBus[]> = {};
    for (const bus of this.buses) {
      if (!busesByRoute[bus.routeId]) busesByRoute[bus.routeId] = [];
      busesByRoute[bus.routeId].push(bus);
    }

    for (const route of this.routes) {
      const fleet = busesByRoute[route.routeId] ?? [];
      if (fleet.length === 0) continue;

      const totalLen = Math.max(100, route.totalLengthMeters);
      const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
      const nominalSpacingM = Math.round(route.scheduledHeadwaySec * baseSpeedMps);

      // Evaluate bunching and headways strictly per (routeId, direction)
      // Buses on different lines or traveling in opposite directions NEVER bunch together.
      for (const dir of ['OUTBOUND', 'INBOUND'] as const) {
        const dirFleet = fleet
          .filter((b) => b.direction === dir)
          .sort((a, b) => {
            const da = dir === 'INBOUND' ? totalLen - a.distanceAlongRouteMeters : a.distanceAlongRouteMeters;
            const db = dir === 'INBOUND' ? totalLen - b.distanceAlongRouteMeters : b.distanceAlongRouteMeters;
            return da - db;
          });

        for (let i = 0; i < dirFleet.length; i++) {
          const current = dirFleet[i];
          const hasLeadSameDir = i < dirFleet.length - 1;
          const lead = hasLeadSameDir ? dirFleet[i + 1] : undefined;
          const trail = i > 0 ? dirFleet[i - 1] : undefined;

          const currDirDist =
            dir === 'INBOUND'
              ? totalLen - current.distanceAlongRouteMeters
              : current.distanceAlongRouteMeters;

          let fwdDist = nominalSpacingM;
          if (lead) {
            const leadDirDist =
              dir === 'INBOUND'
                ? totalLen - lead.distanceAlongRouteMeters
                : lead.distanceAlongRouteMeters;
            fwdDist = Math.max(1, leadDirDist - currDirDist);
          }

          let bwdDist = nominalSpacingM;
          if (trail) {
            const trailDirDist =
              dir === 'INBOUND'
                ? totalLen - trail.distanceAlongRouteMeters
                : trail.distanceAlongRouteMeters;
            bwdDist = Math.max(1, currDirDist - trailDirDist);
          }

          current.physicalSpacingMeters = Math.round(fwdDist);
          current.isSpacingBunched = hasLeadSameDir && fwdDist < 300;
          // For the leading bus in a direction, use directional chain mean headway so Headway CV strictly reflects uneven spacing
          if (hasLeadSameDir) {
            current.forwardHeadwaySec = Math.round(fwdDist / baseSpeedMps);
          } else if (dirFleet.length >= 2) {
            const followerMeanSec =
              dirFleet
                .slice(0, dirFleet.length - 1)
                .reduce((s, b) => s + b.forwardHeadwaySec, 0) /
              Math.max(1, dirFleet.length - 1);
            current.forwardHeadwaySec = Math.round(followerMeanSec);
          } else {
            current.forwardHeadwaySec = route.scheduledHeadwaySec;
          }
          current.backwardHeadwaySec = Math.round(bwdDist / baseSpeedMps);

          const ratio = current.forwardHeadwaySec / Math.max(60, route.scheduledHeadwaySec);
          let status: BunchingStatus = 'NOMINAL';
          // Thresholds tuned for Casablanca urban corridors:
          // BUNCHED: headway < 25% of scheduled OR physical gap < 100m
          // CONVERGING: headway 25–50% of scheduled (approaching bunching)
          // These are less aggressive than the previous 0.42/0.72 thresholds
          // which flagged buses 2+ km apart as CONVERGING.
          current.isSpacingBunched = hasLeadSameDir && fwdDist < 100;
          if (hasLeadSameDir && (ratio < 0.25 || current.isSpacingBunched)) {
            status = 'BUNCHED';
          } else if (hasLeadSameDir && ratio < 0.50) {
            status = 'CONVERGING';
          }
          current.bunchingStatus = status;

          if (simDt > 0 && status === 'BUNCHED') {
            this.routeBunchingExposure[route.routeId] =
              (this.routeBunchingExposure[route.routeId] ?? 0) + simDt;
          }

          current.predictions = this.predictor.predictForBus(
            current,
            route,
            lead ?? current,
            this.config.demandRegime,
            this.config.simTimeSec,
            this.config.maxHoldSec
          );
        }
      }
    }
  }

  private computeRoutePerformance(): RoutePerformanceMetric[] {
    return this.routes.map((route) => {
      const fleet = this.buses.filter((b) => b.routeId === route.routeId);
      const headways = fleet.map((b) => b.forwardHeadwaySec);
      const meanH =
        headways.reduce((s, h) => s + h, 0) / Math.max(1, headways.length);
      const varianceH =
        headways.reduce((s, h) => s + Math.pow(h - meanH, 2), 0) /
        Math.max(1, headways.length);
      const stdH = Math.sqrt(varianceH);
      const headwayCV = meanH > 0 ? Number(((stdH / meanH) * 100).toFixed(1)) : 0;
      const excessWaitSec = meanH > 0 ? Math.round(varianceH / (2 * meanH)) : 0;

      const bunchedCount = fleet.filter((b) => b.bunchingStatus === 'BUNCHED').length;
      const spacingBunchedCount = fleet.filter((b) => b.isSpacingBunched).length;
      const convergingCount = fleet.filter((b) => b.bunchingStatus === 'CONVERGING').length;
      const nominalCount = fleet.filter((b) => b.bunchingStatus === 'NOMINAL').length;
      const holdingCount = fleet.filter((b) => b.state === 'HOLDING').length;

      const avgSpeedKmh = Number(
        (
          fleet.reduce((s, b) => s + b.speedKmh, 0) / Math.max(1, fleet.length)
        ).toFixed(1)
      );
      const avgLoadPct = Math.round(
        fleet.reduce((s, b) => s + (b.passengerLoad / Math.max(1, b.capacity)) * 100, 0) /
          Math.max(1, fleet.length)
      );
      const onTimePct = Math.round((nominalCount / Math.max(1, fleet.length)) * 100);
      const totalWaitingPax = route.stops.reduce((s, st) => s + st.waitingPassengers, 0);
      const totalHoldAppliedSec = fleet.reduce((s, b) => s + b.totalHoldAppliedSec, 0);
      const avgQFactor = Number(
        (
          route.stops.reduce((s, st) => s + st.qFactor, 0) / Math.max(1, route.stops.length)
        ).toFixed(3)
      );

      return {
        routeId: route.routeId,
        shortName: route.shortName,
        longName: route.longName,
        color: route.color,
        activeBuses: fleet.length,
        bunchedCount,
        spacingBunchedCount,
        convergingCount,
        nominalCount,
        holdingCount,
        scheduledHeadwaySec: route.scheduledHeadwaySec,
        avgForwardHeadwaySec: Math.round(meanH),
        headwayCV,
        avgSpeedKmh,
        excessWaitSec,
        onTimePct,
        avgLoadPct,
        totalWaitingPax,
        bunchingExposureVehSec: Math.round(this.routeBunchingExposure[route.routeId] ?? 0),
        totalHoldAppliedSec: Math.round(totalHoldAppliedSec),
        avgQFactor,
      };
    });
  }

  private computeAvgStopQFactor(): number {
    let sum = 0;
    let count = 0;
    for (const r of this.routes) {
      for (const s of r.stops) {
        sum += s.qFactor;
        count += 1;
      }
    }
    return count > 0 ? Number((sum / count).toFixed(3)) : 0.08;
  }

  private computeKPIs(): NetworkKPIs {
    // Normalize forward headways by each route's scheduled headway so mixing 450s & 900s lines never inflates CV
    const normHeadways = this.buses.map(
      (b) => b.forwardHeadwaySec / Math.max(60, b.scheduledHeadwaySec)
    );
    const meanNorm =
      normHeadways.reduce((s, h) => s + h, 0) / Math.max(1, normHeadways.length);
    const varNorm =
      normHeadways.reduce((s, h) => s + Math.pow(h - meanNorm, 2), 0) /
      Math.max(1, normHeadways.length);
    const stdNorm = Math.sqrt(varNorm);
    const headwayCV = meanNorm > 0 ? Number(((stdNorm / meanNorm) * 100).toFixed(1)) : 0;

    // Bus-weighted network mean of per-route Buskit Excess Wait: Var(H_r) / (2 * Mean(H_r))
    const routeMetrics = this.computeRoutePerformance();
    let totalExcessWaitWeighted = 0;
    let totalBusesWeighted = 0;
    for (const rm of routeMetrics) {
      totalExcessWaitWeighted += rm.excessWaitSec * rm.activeBuses;
      totalBusesWeighted += rm.activeBuses;
    }
    const avgExcessWaitSec =
      totalBusesWeighted > 0 ? Math.round(totalExcessWaitWeighted / totalBusesWeighted) : 0;

    const bunchedPairsCount = this.buses.filter(
      (b) => b.bunchingStatus === 'BUNCHED'
    ).length;
    const spacingBunchedCount = this.buses.filter((b) => b.isSpacingBunched).length;
    const convergingCount = this.buses.filter(
      (b) => b.bunchingStatus === 'CONVERGING'
    ).length;
    const activeHoldsCount = this.buses.filter(
      (b) => b.state === 'HOLDING'
    ).length;

    const nominalCount = this.buses.filter(
      (b) => b.bunchingStatus === 'NOMINAL'
    ).length;
    const onTimePct = Math.round(
      (nominalCount / Math.max(1, this.buses.length)) * 100
    );

    const totalWaitingPassengers = this.routes.reduce(
      (sum, r) =>
        sum + r.stops.reduce((sSum, st) => sSum + st.waitingPassengers, 0),
      0
    );

    const bunchingExposureVehSec = Math.round(
      Object.values(this.routeBunchingExposure).reduce((a, b) => a + b, 0)
    );
    const totalHoldPenaltySec = Math.round(
      this.buses.reduce((s, b) => s + b.totalHoldAppliedSec, 0)
    );
    const avgStopQFactor = this.computeAvgStopQFactor();
    const mlDiag = this.predictor.getDiagnostics(avgStopQFactor, 100);

    return {
      totalBuses: this.buses.length,
      activeRoutes: this.routes.length,
      bunchedPairsCount,
      spacingBunchedCount,
      convergingCount,
      activeHoldsCount,
      headwayCV,
      avgExcessWaitSec,
      onTimePct,
      mlNextStopMaeSec: mlDiag.nextStopMaeSec,
      mlTerminusMaeSec: mlDiag.terminusMaeSec,
      totalWaitingPassengers,
      bunchingExposureVehSec,
      totalHoldPenaltySec,
      avgStopQFactor,
    };
  }

  public getRunSummaryForPersistence() {
    const kpis = this.computeKPIs();
    return {
      simClockBaseSec: this.config.simClockBaseSec,
      elapsedSimSec: Math.round(this.config.simTimeSec),
      scenario: this.config.trafficScenario,
      demandRegime: this.config.demandRegime,
      trafficIntensity: this.config.trafficIntensity,
      totalBuses: kpis.totalBuses,
      bunchedCount: kpis.bunchedPairsCount,
      headwayCv: kpis.headwayCV,
      avgExcessWaitSec: kpis.avgExcessWaitSec,
      onTimePct: kpis.onTimePct,
    };
  }

  public getSnapshot(): SimulationSnapshot {
    const avgQ = this.computeAvgStopQFactor();
    return {
      config: { ...this.config },
      routes: this.routes,
      buses: this.buses,
      kpis: this.computeKPIs(),
      routePerformance: this.computeRoutePerformance(),
      bunchingTrend: [...this.bunchingTrend],
      holdingEvents: this.holdingEvents,
      timeSpaceHistory: this.timeSpaceHistory,
      traciStatus: { ...this.traciStatus },
      mlDiagnostics: this.predictor.getDiagnostics(avgQ, 100),
    };
  }
}

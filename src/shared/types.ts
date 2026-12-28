export type BusOperationalState = 'RUNNING' | 'BOARDING' | 'HOLDING' | 'LAYOVER';

export type BusDirection = 'OUTBOUND' | 'INBOUND';

export type BunchingStatus = 'NOMINAL' | 'CONVERGING' | 'BUNCHED';

export type DemandRegime = 'OFF_PEAK' | 'MIDDAY' | 'MORNING_PEAK' | 'EVENING_SURGE';

export type TrafficScenario =
  | 'NORMAL_FLOW'
  | 'DOWNTOWN_GRIDLOCK'
  | 'HUB_EVENT_SURGE'
  | 'RAIN_SLOWDOWN'
  | 'CORRIDOR_INCIDENT';

export type SimSourceMode = 'INTERNAL_PHYSICS' | 'EXTERNAL_TRACI';

export type SimTelemetrySource = 'SUMO_GRAPH' | 'EXTERNAL_TRACI';

export type SumoSignalState = 'FREE' | 'GREEN' | 'RED_WAIT';

export type HoldingPolicy = 'NONE' | 'FIXED_60S' | 'NAIVE_HEADWAY' | 'ML_EQUALIZER';

export interface LatLngPoint {
  lat: number;
  lng: number;
  distFromStartMeters?: number;
}

export interface StopHeadwaySample {
  simTimeSec: number;
  fleetCode: string;
  headwaySec: number;
  dwellSec: number;
  delaySec: number;
}

export interface TransitStop {
  stopId: string;
  stopName: string;
  lat: number;
  lng: number;
  sequence: number;
  distanceAlongRouteMeters: number;
  isControlPoint: boolean;
  arrivalRatePaxPerMin: number;
  waitingPassengers: number;
  lastDepartureSimTimeSec: number;
  // Buskit stop-level analytics
  qFactor: number; // rolling dwell / headway amplification factor
  avgDwellSec: number;
  expectedWaitSec: number;
  maxWaitSec: number;
  recentHeadways: StopHeadwaySample[];
}

export interface TransitRoute {
  routeId: string;
  shortName: string;
  longName: string;
  color: string;
  textColor: string;
  scheduledHeadwaySec: number;
  totalLengthMeters: number;
  baseSpeedKmh: number;
  stops: TransitStop[];
  shape: LatLngPoint[];
  linkSpeedsMps?: number[];
  encodedPolyline?: string;
}

export interface FeatureContribution {
  feature: string;
  label: string;
  impactSec: number;
}

export interface UpcomingStopPrediction {
  stopId: string;
  stopName: string;
  sequence: number;
  distanceMeters: number;
  mlEtaSec: number;
  scheduledEtaSec: number;
  ci90Sec: number;
  isControlPoint: boolean;
}

export interface StopPassageRecord {
  stopId: string;
  stopName: string;
  sequence: number;
  actualSimTimeSec: number;
  scheduledSimTimeSec: number;
  delaySec: number;
  boardingPax: number;
  distMeters?: number;        // segment distance from route origin to this stop
  actualTravelSec?: number;   // actual time since previous stop (ground-truth ETA label)
  kinematicBaseSec?: number;  // minimum possible time = distMeters / speed
}

export interface BusPredictions {
  nextStopEtaSec: number;
  nextStopScheduledEtaSec: number;
  nextStopCi90Sec: number;
  terminusEtaSec: number;
  terminusScheduledEtaSec: number;
  terminusCi90Sec: number;
  scheduleDeviationSec: number;
  bunchingProbability: number; // 0..100
  recommendedHoldSec: number;
  controlReason: string;
  modelConfidence: number; // 0..1
  stopQImpactSec: number;
  linkSpeedKmh: number;
  topFeatures: FeatureContribution[];
  upcomingStops: UpcomingStopPrediction[];
}

export interface SimulatedBus {
  busId: string;
  fleetCode: string;
  routeId: string;
  routeShortName: string;
  routeColor: string;
  tripId: string;
  tripStartSimTimeSec: number;
  direction: BusDirection;
  tripCount: number;
  lat: number;
  lng: number;
  bearing: number;
  distanceAlongRouteMeters: number;
  speedKmh: number;
  passengerLoad: number;
  capacity: number;
  lastPassedStopIndex: number;
  lastPassedStopName: string;
  nextStopIndex: number;
  nextStopName: string;
  segmentProgressPct: number; // 0..100 between lastPassedStop and nextStop
  terminusStopName: string;
  state: BusOperationalState;
  dwellRemainingSec: number;
  activeHoldRemainingSec: number;
  totalHoldAppliedSec: number;
  forwardHeadwaySec: number;
  backwardHeadwaySec: number;
  scheduledHeadwaySec: number;
  physicalSpacingMeters: number; // 1-D spacing to leading vehicle
  isSpacingBunched: boolean; // Buskit < 300m threshold
  bunchingStatus: BunchingStatus;
  congestionIndex: number; // 1.0 = free flow, > 1.5 = congested
  stopPassages: StopPassageRecord[];
  predictions: BusPredictions;
  sumoEdgeId: string;
  sumoLaneIndex: number;
  sumoSignalState: SumoSignalState;
  telemetrySource: SimTelemetrySource;
  lastUpdatedSimTimeSec: number;
}

export interface TimeSpacePoint {
  simTimeSec: number;
  busId: string;
  fleetCode: string;
  routeId: string;
  distanceMeters: number;
  direction?: BusDirection;
  bunchingStatus: BunchingStatus;
  isHolding: boolean;
}

export interface HoldingEvent {
  id: string;
  simTimeSec: number;
  timestampIso: string;
  busId: string;
  fleetCode: string;
  routeShortName: string;
  stopName: string;
  holdDurationSec: number;
  mode: 'MANUAL' | 'AUTO_EQUALIZER' | 'FIXED_60S' | 'NAIVE_HEADWAY' | 'CP_SAT' | 'TRACI';
  reason: string;
}

export interface RoutePerformanceMetric {
  routeId: string;
  shortName: string;
  longName: string;
  color: string;
  activeBuses: number;
  bunchedCount: number;
  spacingBunchedCount: number;
  convergingCount: number;
  nominalCount: number;
  holdingCount: number;
  scheduledHeadwaySec: number;
  avgForwardHeadwaySec: number;
  headwayCV: number;
  avgSpeedKmh: number;
  excessWaitSec: number;
  onTimePct: number;
  avgLoadPct: number;
  totalWaitingPax: number;
  bunchingExposureVehSec: number;
  totalHoldAppliedSec: number;
  avgQFactor: number;
}

export interface BunchingTrendPoint {
  simTimeSec: number;
  bunchedCount: number;
  spacingBunchedCount: number;
  convergingCount: number;
  nominalCount: number;
  activeHolds: number;
  headwayCV: number;
  avgExcessWaitSec: number;
  bunchingExposureVehSec: number;
}

export interface NetworkKPIs {
  totalBuses: number;
  activeRoutes: number;
  bunchedPairsCount: number;
  spacingBunchedCount: number;
  convergingCount: number;
  activeHoldsCount: number;
  headwayCV: number; // Coefficient of variation (%)
  avgExcessWaitSec: number;
  onTimePct: number;
  mlNextStopMaeSec: number | null;
  mlTerminusMaeSec: number | null;
  totalWaitingPassengers: number;
  bunchingExposureVehSec: number;
  totalHoldPenaltySec: number;
  avgStopQFactor: number;
}

export interface SimConfig {
  running: boolean;
  speedMultiplier: number; // 1, 2, 5, 10
  simTimeSec: number;
  simClockBaseSec: number; // e.g., 7 * 3600 (07:00:00)
  demandRegime: DemandRegime;
  trafficScenario: TrafficScenario;
  trafficIntensity: number; // 0.7..1.8 traffic wave multiplier
  holdingPolicy: HoldingPolicy;
  autoEqualizeEnabled: boolean;
  maxHoldSec: number;
  sourceMode: SimSourceMode;
  gtfsSourceName: string;
}

export interface TraciBridgeStatus {
  connected: boolean;
  clientAddress: string | null;
  lastHeartbeatIso: string | null;
  sumoStep: number;
  mappedVehicles: number;
  lastCommandAck: string | null;
  syncedScenario?: TrafficScenario;
  syncedIntensity?: number;
}

export type MLInferenceEngine = 'FASTAPI_XGBOOST' | 'XGBOOST_JSON_TREES';

export interface StopPredictionAuditItem {
  id: string;
  simTimeSec: number;
  busId: string;
  fleetCode: string;
  routeShortName: string;
  stopName: string;
  predictedArrivalSimSec: number;
  actualArrivalSimSec: number;
  scheduledArrivalSimSec: number;
  mlErrorSec: number;
  baselineErrorSec: number;
  predictedBunchProb: number;
  wasBunched: boolean;
}

export interface MLModelDiagnostics {
  architecture: string;
  engine: MLInferenceEngine;
  trainingSource: string;
  fastapiConnected: boolean;
  fastapiUrl: string;
  xgboostVersion: string;
  numTreesEta: number;
  numTreesBunching: number;
  maxDepth: number;
  calibrationSamples: number;
  evaluatedArrivals: number;
  nextStopMaeSec: number | null;
  terminusMaeSec: number | null;
  bunchingPrecisionPct: number | null;
  bunchingEvaluatedCount: number;
  onlineKalmanGain: number;
  avgQFactor: number;
  linkSpeedCoveragePct: number;
  featureWeights: {
    name: string;
    weight: number;
    unit: string;
  }[];
  recentErrorHistory: {
    simTimeSec: number;
    mlMaeSec: number;
    baselineScheduleMaeSec: number;
  }[];
  recentAudits: StopPredictionAuditItem[];
}

/**
 * Per-corridor KPI snapshot broadcast by the Orchestrator (task 5.2).
 * Requirement 7.1 — broadcasted over WebSocket.
 */
export type BunchingSeverityLevel = 'NONE' | 'WARNING' | 'SEVERE';

/** @deprecated Use BunchingSeverityLevel for plain level comparisons */
export type BunchingSeverity = BunchingSeverityLevel;

export interface BunchingSeverityDetail {
  worstSeverity: BunchingSeverityLevel;
  severe: number;
  warning: number;
}

export interface CorridorKpi {
  /** Canonical corridor identifier, e.g. "R1_OUTBOUND" */
  corridorKey: string;
  routeId: string;
  direction: BusDirection;
  bunchingSeverity: BunchingSeverityDetail;
  bunchedPairCount: number;
  meanHeadwaySec: number;
  headwayCvPct: number;
  activeHoldCount: number;
  /** null when no prediction is available for this corridor yet */
  segmentEtaAvailable: boolean;
  terminalEtaAvailable: boolean;
}

/**
 * Per-bus canonical ETA payload returned by POST /api/v1/predict/batch
 * (Requirements 3.2, 4.3).
 */
export interface BatchPredictionBus {
  busId: string;
  segment_eta_sec: number | null;
  terminal_eta_sec: number | null;
  engine: string;
}

export interface BatchPredictionResponse {
  predictions: BatchPredictionBus[];
}

export interface SimulationSnapshot {
  config: SimConfig;
  routes: TransitRoute[];
  buses: SimulatedBus[];
  kpis: NetworkKPIs;
  routePerformance: RoutePerformanceMetric[];
  bunchingTrend: BunchingTrendPoint[];
  holdingEvents: HoldingEvent[];
  timeSpaceHistory: TimeSpacePoint[];
  traciStatus: TraciBridgeStatus;
  mlDiagnostics: MLModelDiagnostics;
  /** Present when the Orchestrator attaches corridor KPIs to the snapshot (task 5.2). */
  corridorKpis?: CorridorKpi[];
}

export type WsClientMessage =
  | { type: 'sim:setRunning'; running: boolean }
  | { type: 'sim:setSpeed'; speedMultiplier: number }
  | { type: 'sim:setDemand'; demandRegime: DemandRegime }
  | { type: 'sim:setScenario'; scenario: TrafficScenario }
  | { type: 'sim:setTrafficIntensity'; intensity: number }
  | { type: 'sim:reset' }
  | { type: 'sim:perturb'; busId: string; delaySec: number }
  | { type: 'sim:surgeStop'; routeId: string; stopId: string; extraPax: number }
  | { type: 'control:setAutoEqualize'; enabled: boolean }
  | { type: 'control:setHoldingPolicy'; policy: HoldingPolicy }
  | { type: 'control:applyHold'; busId: string; holdSec: number }
  | { type: 'control:releaseHold'; busId: string }
  | { type: 'sim:setSourceMode'; sourceMode: SimSourceMode };

export type WsServerMessage =
  | { type: 'snapshot'; payload: SimulationSnapshot }
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; message: string };

export type ActiveView = 'map' | 'planning' | 'fleet' | 'analytics' | 'timespace' | 'ml' | 'gtfs';

export type MapStyleMode = 'roadmap' | 'satellite' | 'hybrid' | 'terrain';

export type DirectionFilter = 'ALL' | 'OUTBOUND' | 'INBOUND';

export interface RouteDirectionPlan {
  routeId: string;
  direction: BusDirection;
  headsign: string;
  originStopName: string;
  destinationStopName: string;
  firstDeparture: string;
  lastDeparture: string;
  cycleTimeMin: number;
  layoverMin: number;
  stopsCount: number;
}

export interface DispatchPlanRecord {
  routeId: string;
  scheduledHeadwaySec: number;
  peakHeadwaySec: number;
  offpeakHeadwaySec: number;
  serviceStart: string;
  serviceEnd: string;
  layoverMin: number;
  targetFleetCount: number;
  isDefaultGtfs: boolean;
  updatedAt: string;
}

export interface GtfsTripRecord {
  tripId: string;
  routeId: string;
  direction: BusDirection;
  serviceId: string;
  headsign: string;
  departureTime: string;
  arrivalTime: string;
  durationMin: number;
  blockId: string;
}

export interface GtfsStopTimeRecord {
  tripId: string;
  stopSequence: number;
  stopId: string;
  stopName: string;
  arrivalTime: string;
  departureTime: string;
  distanceMeters: number;
  isControlPoint: boolean;
}



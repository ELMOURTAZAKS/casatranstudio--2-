import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bus,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  FileEdit,
  Layers,
  MapPin,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UploadCloud,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTransit } from '../context/TransitStreamContext';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { apiUrl } from '../lib/apiConfig';
import { authFetch } from '../lib/firebase';
import { isDegradedResponse } from '../lib/degradedResponse';
import { formatSec } from '../components/BusInspectorDrawer';
import { findDuplicateBusIds } from '../shared/blockAssignment';
import type {
  BusDirection,
  DispatchPlanRecord,
  GtfsStopTimeRecord,
  GtfsTripRecord,
  RouteDirectionPlan,
} from '../shared/types';

interface PlanSummary extends DispatchPlanRecord {
  planId: string;
  version: number;
  status: string;
  minRequiredFleet: number;
  roundTripCycleMin: number;
  notes: string;
}

interface PlanningRouteOverview {
  routeId: string;
  shortName: string;
  longName: string;
  color: string;
  baseSpeedKmh: number;
  totalLengthMeters: number;
  stopsCount: number;
  activeBusesCount: number;
  tripsCount: number;
  plan: PlanSummary | null;
  draftPlan: PlanSummary | null;
  directions: RouteDirectionPlan[];
}

interface VehicleBlockRow {
  blockId: string;
  planId: string;
  routeId: string;
  blockCode: string;
  assignedBusId: string | null;
  assignedFleetCode: string | null;
  pullOutTime: string;
  pullInTime: string;
  tripsCount: number;
  status: string;
}

interface BusCandidateRow {
  busId: string;
  fleetCode: string;
  plateNumber: string;
  status: string;
  driverName: string;
  depotName: string;
  model: string;
}

interface PlanningDetailResponse {
  directionPlan: RouteDirectionPlan | null;
  dispatchPlan: PlanSummary | null;
  draftPlan: PlanSummary | null;
  stops: {
    stopSequence: number;
    stopId: string;
    stopName: string;
    distanceMeters: number;
    isControlPoint: boolean;
    arrivalRatePaxPerMin: number;
  }[];
  blocks: VehicleBlockRow[];
  trips: GtfsTripRecord[];
  assignedBuses: BusCandidateRow[];
  reserveBuses: BusCandidateRow[];
}

interface StepDef {
  number: number;
  label: string;
  status: 'done' | 'active' | 'pending';
}

const PhaseStepTracker: React.FC<{ steps: StepDef[] }> = ({ steps }) => {
  const activeStep = steps.find((s) => s.status === 'active') ?? steps[0];
  return (
    <>
      {/* Full stepper — hidden on mobile */}
      <div className="hidden sm:flex items-center">
        {steps.map((step, idx) => (
          <React.Fragment key={step.number}>
            <div className="flex flex-col items-center gap-1.5">
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold shrink-0 transition-colors ${
                  step.status === 'done'
                    ? 'bg-emerald-600 text-white'
                    : step.status === 'active'
                    ? 'bg-blue-600 text-white ring-2 ring-blue-300 ring-offset-1'
                    : 'bg-slate-200 text-slate-500'
                }`}
              >
                {step.status === 'done' ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <span>{step.number}</span>
                )}
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap ${
                  step.status === 'active'
                    ? 'text-blue-700'
                    : step.status === 'done'
                    ? 'text-emerald-700'
                    : 'text-slate-400'
                }`}
              >
                {step.label}
              </span>
            </div>
            {idx < steps.length - 1 && (
              <div
                className={`h-0.5 flex-1 mx-2 mb-5 ${
                  step.status === 'done' ? 'bg-emerald-400' : 'bg-slate-200'
                }`}
              />
            )}
          </React.Fragment>
        ))}
      </div>
      {/* Compact label — mobile only */}
      <p className="sm:hidden text-xs font-semibold text-slate-700">
        Phase {activeStep.number} of {steps.length}: {activeStep.label}
      </p>
    </>
  );
};

export const PlanningPage: React.FC = () => {
  const navigate = useNavigate();
  const { permissions, profile } = useAuth();
  const { snapshot, refreshSnapshot, pushNotice } = useTransit();
  const { setSelectedRouteId: focusMapRoute, setSelectedBusId } = useWorkspaceStore();

  const [routes, setRoutes] = useState<PlanningRouteOverview[]>([]);
  const [loading, setLoading] = useState(true);
  const [orchestratorOffline, setOrchestratorOffline] = useState(false);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const [direction, setDirection] = useState<BusDirection>('OUTBOUND');
  const [detail, setDetail] = useState<PlanningDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [stopTimes, setStopTimes] = useState<GtfsStopTimeRecord[]>([]);
  const [loadingStopTimes, setLoadingStopTimes] = useState(false);

  const [editHeadwayMin, setEditHeadwayMin] = useState<number>(8);
  const [editLayoverMin, setEditLayoverMin] = useState<number>(6);
  const [editStart, setEditStart] = useState<string>('05:30');
  const [editEnd, setEditEnd] = useState<string>('22:30');
  const [editTargetFleet, setEditTargetFleet] = useState<number>(4);
  const [editNotes, setEditNotes] = useState<string>('');
  const [blockAssignments, setBlockAssignments] = useState<Record<string, string>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planSuggestion, setPlanSuggestion] = useState<{
    solver: string;
    suggestedHeadwayMin: number;
    suggestedLayoverMin: number;
    suggestedFleetCount: number;
    roundTripCycleMin: number;
    utilizationPct: number;
    rationale: string;
  } | null>(null);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/v1/planning/routes');
      if (!res.ok) {
        // Handle non-200 (503 degraded, 401, 5xx)
        const body = await res.json().catch(() => ({}));
        if (isDegradedResponse(body)) setOrchestratorOffline(true);
        return;
      }
      const raw = await res.json();
      // Guard: Spring now returns enriched { route, latestPlan }[] but handle
      // any non-array response (e.g. a 200 with an error body) safely.
      if (!Array.isArray(raw)) {
        if (isDegradedResponse(raw)) setOrchestratorOffline(true);
        return;
      }
      setOrchestratorOffline(false);
      const data: PlanningRouteOverview[] = (raw as Array<{
        route: Record<string, unknown>;
        latestPlan: Record<string, unknown> | null;
      }>).map((item) => {
        const r = item.route ?? {};
        const p = item.latestPlan as PlanSummary | null;
        return {
          routeId:           String(r.routeId ?? ''),
          shortName:         String(r.shortName ?? ''),
          longName:          String(r.longName ?? ''),
          color:             String(r.color ?? '#94A3B8'),
          baseSpeedKmh:      Number(r.baseSpeedKmh ?? 22),
          totalLengthMeters: Number(r.totalLengthMeters ?? 0),
          stopsCount:        Number(r.stopsCount ?? 0),
          activeBusesCount:  0,
          tripsCount:        0,
          plan:      p?.status === 'PUBLISHED' ? p : null,
          draftPlan: p != null && p.status !== 'PUBLISHED' && p.status !== 'ARCHIVED' ? p : null,
          directions: [],
        };
      });
      setRoutes(data);
      setSelectedRouteId((prev) => prev || data[0]?.routeId || '');
    } catch {
      // Network error — leave existing routes, don't blank the page
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchDetail = useCallback(async (routeId: string, dir: BusDirection) => {
    setBlockAssignments({});
    if (!routeId) return;
    setLoadingDetail(true);
    try {
      // Fetch plan detail and bus roster in parallel
      const [res, busesRes] = await Promise.all([
        authFetch(`/api/v1/planning/routes/${encodeURIComponent(routeId)}?direction=${dir}`),
        authFetch('/api/v1/fleet/buses'),
      ]);

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (isDegradedResponse(body)) {
          setPlanError('Orchestrator offline — planning data requires the Spring Boot backend.');
        }
        setDetail(null);
        return;
      }

      const raw = (await res.json()) as {
        route?: Record<string, unknown>;
        plans?: Record<string, unknown>[];
        blocks?: VehicleBlockRow[];
      };

      if (isDegradedResponse(raw)) {
        setPlanError('Orchestrator offline — planning data requires the Spring Boot backend.');
        setDetail(null);
        return;
      }

      // Build bus candidate pool from fleet roster
      let allBuses: BusCandidateRow[] = [];
      if (busesRes.ok) {
        const fleetRaw = await busesRes.json().catch(() => []);
        if (Array.isArray(fleetRaw)) {
          allBuses = (fleetRaw as Record<string, unknown>[]).map((b) => ({
            busId:      String(b.busId ?? b.bus_id ?? ''),
            fleetCode:  String(b.fleetCode ?? b.fleet_code ?? ''),
            plateNumber:String(b.plateNumber ?? b.plate_number ?? ''),
            status:     String(b.status ?? 'DEPOT_RESERVE'),
            driverName: String(b.driverName ?? b.driver_name ?? ''),
            depotName:  String(b.depotName ?? b.depot_name ?? ''),
            model:      String(b.model ?? ''),
          }));
        }
      }

      const assignedBuses = allBuses.filter((b) => b.status === 'IN_SERVICE');
      const reserveBuses  = allBuses.filter((b) => b.status === 'DEPOT_RESERVE');

      const plans = (raw.plans ?? []) as unknown as PlanSummary[];
      const publishedPlan = plans.find((p) => p.status === 'PUBLISHED') ?? plans[0] ?? null;
      const draftPlan     = plans.find((p) => p.status === 'DRAFT') ?? null;

      const data: PlanningDetailResponse = {
        directionPlan: null,
        dispatchPlan:  publishedPlan,
        draftPlan,
        stops:         [],
        blocks:        (raw.blocks ?? []) as VehicleBlockRow[],
        trips:         [],
        assignedBuses,
        reserveBuses,
      };

      setPlanError(null);
      setDetail(data);

      const activePlan = draftPlan ?? publishedPlan;
      if (activePlan) {
        setEditHeadwayMin(Math.round((activePlan.scheduledHeadwaySec ?? 480) / 60));
        setEditLayoverMin(activePlan.layoverMin ?? 6);
        setEditStart(activePlan.serviceStart ?? '05:30');
        setEditEnd(activePlan.serviceEnd ?? '22:30');
        setEditTargetFleet(activePlan.targetFleetCount ?? 4);
        setEditNotes(activePlan.notes || '');
      }

      const blockMap: Record<string, string> = {};
      for (const blk of (raw.blocks ?? [])) {
        blockMap[blk.blockId] = blk.assignedBusId ?? '';
      }
      setBlockAssignments(blockMap);
      setSelectedTripId(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const fetchStopTimes = useCallback(async (tripId: string | null) => {
    if (!tripId) {
      setStopTimes([]);
      return;
    }
    setLoadingStopTimes(true);
    try {
      const res = await authFetch(`/api/v1/planning/trips/${encodeURIComponent(tripId)}/stop-times`);
      if (res.ok) setStopTimes(await res.json());
    } finally {
      setLoadingStopTimes(false);
    }
  }, []);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  useEffect(() => {
    if (selectedRouteId) {
      setPlanSuggestion(null);
      void fetchDetail(selectedRouteId, direction);
    }
  }, [selectedRouteId, direction, fetchDetail]);

  useEffect(() => {
    void fetchStopTimes(selectedTripId);
  }, [selectedTripId, fetchStopTimes]);

  // Live SUMO route data keyed by routeId
  const liveRouteMap = useMemo(() => {
    if (!snapshot) return {};
    const map: Record<string, { busCount: number; avgHeadwaySec: number; bunchedCount: number }> = {};
    for (const bus of snapshot.buses) {
      if (!map[bus.routeId]) map[bus.routeId] = { busCount: 0, avgHeadwaySec: 0, bunchedCount: 0 };
      map[bus.routeId].busCount++;
      map[bus.routeId].avgHeadwaySec += bus.forwardHeadwaySec ?? 0;
      if (bus.bunchingStatus === 'BUNCHED' || bus.bunchingStatus === 'CONVERGING') {
        map[bus.routeId].bunchedCount++;
      }
    }
    for (const k of Object.keys(map)) {
      if (map[k].busCount > 0) {
        map[k].avgHeadwaySec = Math.round(map[k].avgHeadwaySec / map[k].busCount);
      }
    }
    return map;
  }, [snapshot]);

  const activeRoute = useMemo(
    () => routes.find((r) => r.routeId === selectedRouteId) ?? null,
    [routes, selectedRouteId]
  );

  const activeDraft = detail?.draftPlan ?? null;
  const publishedPlan = detail?.dispatchPlan ?? null;
  const currentPhaseStatus = activeDraft?.status ?? publishedPlan?.status ?? 'PUBLISHED';

  const phaseSteps: StepDef[] = [
    {
      number: 1,
      label: 'Draft',
      status:
        ['VALIDATED', 'BLOCKED', 'PUBLISHED'].includes(currentPhaseStatus) && Boolean(activeDraft)
          ? 'done'
          : currentPhaseStatus === 'DRAFT'
          ? 'active'
          : 'pending',
    },
    {
      number: 2,
      label: 'Validate',
      status:
        ['BLOCKED', 'PUBLISHED'].includes(currentPhaseStatus) && Boolean(activeDraft)
          ? 'done'
          : currentPhaseStatus === 'VALIDATED'
          ? 'active'
          : 'pending',
    },
    {
      number: 3,
      label: 'Assign Blocks',
      status:
        currentPhaseStatus === 'PUBLISHED' && !activeDraft
          ? 'done'
          : currentPhaseStatus === 'BLOCKED'
          ? 'active'
          : 'pending',
    },
    {
      number: 4,
      label: 'Publish',
      status:
        currentPhaseStatus === 'PUBLISHED' && !activeDraft
          ? 'done'
          : currentPhaseStatus === 'PUBLISHED' && Boolean(activeDraft)
          ? 'active'
          : 'pending',
    },
  ];

  const feasibility = useMemo(() => {
    const cycleTimeMin = detail?.directionPlan?.cycleTimeMin ?? 32;
    const roundTripTimeMin = cycleTimeMin * 2 + editLayoverMin * 2;
    const minFleetRequired = Math.ceil(roundTripTimeMin / Math.max(1, editHeadwayMin));
    const isSufficient = editTargetFleet >= minFleetRequired;
    return { roundTripTimeMin, minFleetRequired, isSufficient };
  }, [detail, editLayoverMin, editHeadwayMin, editTargetFleet]);

  const requirePlannerRole = () => {
    if (permissions.canDraftOrPublishPlan) return true;
    const msg = profile
      ? `Role ${profile.role} cannot edit service plans (Planner or Admin required).`
      : 'Sign in with Google from the top bar as Planner or Admin to edit schedules.';
    pushNotice('error', msg, 'operational');
    return false;
  };

  const handleSuggestOptimalPlan = async () => {
    if (!selectedRouteId || !detail) return;
    setBusyAction('optimize');
    try {
      const availableFleetCount = Math.max(
        editTargetFleet,
        (detail.assignedBuses?.length ?? 0) + (detail.reserveBuses?.length ?? 0)
      );
      const res = await authFetch(
        `/api/v1/planning/routes/${encodeURIComponent(selectedRouteId)}/optimize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            oneWayCycleTimeMin: detail.directionPlan?.cycleTimeMin ?? 32,
            currentHeadwayMin: editHeadwayMin,
            currentLayoverMin: editLayoverMin,
            currentFleetCount: editTargetFleet,
            availableFleetCount,
            targetHeadwayMin: editHeadwayMin,
            serviceStart: editStart,
            serviceEnd: editEnd,
          }),
        }
      );
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setPlanError('Orchestrator offline — this action requires the full backend stack.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Optimization failed.');
      setPlanError(null);
      setPlanSuggestion({
        solver: data.solver || 'DISCRETE_PLANNING_SOLVER',
        suggestedHeadwayMin: data.suggestedHeadwayMin,
        suggestedLayoverMin: data.suggestedLayoverMin,
        suggestedFleetCount: data.suggestedFleetCount,
        roundTripCycleMin: data.roundTripCycleMin,
        utilizationPct: data.utilizationPct,
        rationale: data.rationale,
      });
      setEditHeadwayMin(data.suggestedHeadwayMin);
      setEditLayoverMin(data.suggestedLayoverMin);
      setEditTargetFleet(data.suggestedFleetCount);
      pushNotice(
        'info',
        `Applied ${data.solver} suggestion to draft inputs: ${data.suggestedHeadwayMin}m headway, ${data.suggestedLayoverMin}m layover, ${data.suggestedFleetCount} buses. Save Draft to persist.`,
        'operational',
      );
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Unable to compute optimal plan.',
        'operational',
      );
    } finally {
      setBusyAction(null);
    }
  };

  // Phase 1: Save Draft
  const handleSaveDraft = async () => {
    if (!selectedRouteId || !requirePlannerRole()) return;
    setBusyAction('draft');
    try {
      const res = await authFetch(
        `/api/v1/planning/routes/${encodeURIComponent(selectedRouteId)}/draft`,
        {
          method: 'POST',
          body: JSON.stringify({
            scheduledHeadwaySec: editHeadwayMin * 60,
            layoverMin: editLayoverMin,
            serviceStart: editStart,
            serviceEnd: editEnd,
            targetFleetCount: editTargetFleet,
            notes: editNotes,
          }),
        }
      );
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setPlanError('Orchestrator offline — this action requires the full backend stack.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Failed to save draft.');
      setPlanError(null);
      await Promise.all([fetchOverview(), fetchDetail(selectedRouteId, direction)]);
      pushNotice(
        'info',
        `Phase 1 Complete: Saved Draft ${data.plan.planId} (Status: DRAFT). Run Phase 2 Validation next.`,
        'operational',
      );
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Save draft failed.',
        'operational',
      );
    } finally {
      setBusyAction(null);
    }
  };

  // Phase 2: Validate Feasibility & Build Blocks
  const handleValidateDraft = async () => {
    if (!selectedRouteId || !requirePlannerRole()) return;
    const targetPlanId = activeDraft?.planId ?? publishedPlan?.planId;
    if (!targetPlanId) return;
    setBusyAction('validate');
    try {
      const res = await authFetch(
        `/api/v1/planning/plans/${encodeURIComponent(targetPlanId)}/validate`,
        {
          method: 'POST',
          body: JSON.stringify({ routeId: selectedRouteId }),
        }
      );
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setPlanError('Orchestrator offline — this action requires the full backend stack.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Validation failed.');
      setPlanError(null);
      await Promise.all([fetchOverview(), fetchDetail(selectedRouteId, direction)]);
      pushNotice(
        'info',
        `Phase 2 Validated: Generated ${data.blocks.length} vehicle blocks and ${data.tripsCount} trips (${
          data.feasibility?.fleetSufficientForHeadway ? 'Sufficient Fleet' : 'Fleet Deficit'
        }).`,
        'operational',
      );
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Validation failed.',
        'operational',
      );
    } finally {
      setBusyAction(null);
    }
  };

  // Phase 3: Save Physical Bus Block Assignments
  const handleSaveBlockAssignments = async () => {
    if (!selectedRouteId || !requirePlannerRole() || !detail) return;
    const targetPlanId = activeDraft?.planId ?? publishedPlan?.planId;
    if (!targetPlanId) return;

    const dupes = findDuplicateBusIds(blockAssignments);
    if (dupes.length > 0) {
      pushNotice('error', `Duplicate bus assignment: ${dupes.join(', ')} assigned to multiple blocks`, 'operational');
      return;
    }

    const orderedBusIds = detail.blocks
      .map((b) => blockAssignments[b.blockId])
      .filter((id): id is string => Boolean(id));

    setBusyAction('blocks');
    try {
      const res = await authFetch(
        `/api/v1/planning/plans/${encodeURIComponent(targetPlanId)}/blocks`,
        {
          method: 'PUT',
          body: JSON.stringify({ routeId: selectedRouteId, busIds: orderedBusIds }),
        }
      );
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setPlanError('Orchestrator offline — this action requires the full backend stack.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Block assignment failed.');
      setPlanError(null);
      await Promise.all([fetchOverview(), fetchDetail(selectedRouteId, direction)]);
      pushNotice(
        'info',
        `Phase 3 Approved: Assigned ${orderedBusIds.length} physical buses to vehicle blocks. Ready to Publish to SUMO.`,
        'operational',
      );
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Block update failed.',
        'operational',
      );
    } finally {
      setBusyAction(null);
    }
  };

  // Phase 4: Publish to Live SUMO & PostgreSQL
  const handlePublishPlan = async () => {
    if (!selectedRouteId || !requirePlannerRole()) return;

    const activePlan = activeDraft ?? publishedPlan;
    const targetPlanId = activePlan?.planId;
    if (!targetPlanId) return;

    // Gate: publish only works from BLOCKED (Phase 3 complete) or PUBLISHED (re-publish path)
    const nonPublishableStatuses = ['DRAFT', 'VALIDATED'];
    if (nonPublishableStatuses.includes(activePlan?.status ?? '')) {
      setPlanError(
        `Complete Phase 3 (Assign Blocks) first. Current plan status: ${activePlan?.status ?? 'no plan'}.`
      );
      return;
    }

    setBusyAction('publish');
    try {
      const res = await authFetch(
        `/api/v1/planning/plans/${encodeURIComponent(targetPlanId)}/publish`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setPlanError('Orchestrator offline — this action requires the full backend stack.');
        return;
      }
      // 409 Conflict — an already-published plan exists for this route
      if (res.status === 409) {
        setPlanError(
          'Conflict: A published plan already exists for this route. Archive the existing plan before publishing a new one.'
        );
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Publish failed.');
      setPlanError(null);
      await Promise.all([
        fetchOverview(),
        fetchDetail(selectedRouteId, direction),
        refreshSnapshot(),
      ]);
      pushNotice(
        'info',
        `Phase 4 Published: Plan ${data.planId} live in PostgreSQL & Eclipse SUMO (${data.assignedBuses.length} active buses, ${data.retiredBusIds.length} returned to depot reserve).`,
        'operational',
      );
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Publish failed.',
        'operational',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreDefault = async () => {
    if (!selectedRouteId || !requirePlannerRole()) return;
    setBusyAction('reset');
    try {
      const res = await authFetch(
        `/api/v1/planning/routes/${encodeURIComponent(selectedRouteId)}/reset-default`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (isDegradedResponse(data)) {
        setPlanError('Orchestrator offline — this action requires the full backend stack.');
        return;
      }
      if (!res.ok) throw new Error('Failed to restore GTFS default.');
      setPlanError(null);
      await Promise.all([
        fetchOverview(),
        fetchDetail(selectedRouteId, direction),
        refreshSnapshot(),
      ]);
      pushNotice('info', 'Restored baseline Casabus GTFS plan and vehicle blocks.', 'operational');
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Reset failed.',
        'operational',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const candidatePool = useMemo(() => {
    if (!detail) return [];
    const seen = new Set<string>();
    const list: BusCandidateRow[] = [];
    for (const b of [...(detail.assignedBuses ?? []), ...(detail.reserveBuses ?? [])]) {
      if (!seen.has(b.busId)) {
        seen.add(b.busId);
        list.push(b);
      }
    }
    return list;
  }, [detail]);

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto max-w-7xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg font-bold tracking-tight text-slate-900">
                Casabus 4-Phase Service Planning &amp; Vehicle Blocking
              </h1>
              <span
                className={`rounded-md border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
                  currentPhaseStatus === 'PUBLISHED'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : currentPhaseStatus === 'BLOCKED' || currentPhaseStatus === 'VALIDATED'
                    ? 'border-blue-200 bg-blue-50 text-blue-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                {currentPhaseStatus}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Draft schedules in PostgreSQL, validate headway cycle sizing, assign depot buses to vehicle blocks, and publish live to Eclipse SUMO
            </p>
          </div>
          <div className="flex items-center gap-2">
            {activeRoute && (
              <button
                type="button"
                onClick={() => {
                  focusMapRoute(activeRoute.routeId);
                  setSelectedBusId(null);
                  navigate('/live');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <MapPin className="h-3.5 w-3.5 text-blue-600" />
                View {activeRoute.shortName} on Map
              </button>
            )}
            <button
              type="button"
              onClick={() => void fetchOverview()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* 4-Phase Stepper */}
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-4">
          <PhaseStepTracker steps={phaseSteps} />
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Route Selector */}
          <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col max-h-[820px]">
            <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">
                Casabus Corridors ({routes.length})
              </span>
              <span className="text-[11px] text-slate-500">PG Plans</span>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {orchestratorOffline && (
                <div className="p-5 space-y-3">
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                      <span className="text-xs font-bold text-amber-900">Orchestrator Offline</span>
                    </div>
                    <p className="text-xs text-amber-800">
                      Planning requires the Spring Boot Orchestrator. Start the full Docker stack to manage schedules.
                    </p>
                    <button
                      type="button"
                      onClick={() => void fetchOverview()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-50 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry
                    </button>
                  </div>
                </div>
              )}
              {loading && (
                <div className="p-6 text-center text-xs text-slate-500">
                  <div className="mx-auto mb-2 h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
                  Loading Casabus Alsa corridors...
                </div>
              )}
              {!loading && routes.length === 0 && (
                <div className="p-6 text-center space-y-3">
                  <div className="text-xs font-semibold text-slate-700">No routes loaded</div>
                  <p className="text-[11px] text-slate-500">
                    Routes auto-seed from the Casabus Alsa Casablanca GTFS dataset on startup.
                    If this is empty, trigger a manual seed:
                  </p>
                  <button
                    type="button"
                    onClick={() => void fetchOverview()}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 cursor-pointer"
                  >
                    Retry Load
                  </button>
                </div>
              )}
              {routes.map((r) => {
                const isSelected = r.routeId === selectedRouteId;
                return (
                  <button
                    key={r.routeId}
                    type="button"
                    onClick={() => setSelectedRouteId(r.routeId)}
                    className={`w-full px-4 py-3 text-left transition-colors cursor-pointer ${
                      isSelected ? 'bg-blue-50/90' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="inline-flex h-5 min-w-[36px] items-center justify-center rounded px-1.5 text-[11px] font-bold text-white shrink-0"
                          style={{ backgroundColor: r.color }}
                        >
                          {r.shortName}
                        </span>
                        <span className="truncate text-xs font-semibold text-slate-900">
                          {r.longName}
                        </span>
                      </div>
                      {r.draftPlan && (
                        <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 shrink-0">
                          {r.draftPlan.status}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                      <span>
                        H={formatSec(r.plan?.scheduledHeadwaySec ?? 480)} ·{' '}
                        {(r.totalLengthMeters / 1000).toFixed(1)} km
                      </span>
                      <span>
                        {r.activeBusesCount}/{r.plan?.targetFleetCount ?? 4} buses · {r.tripsCount}{' '}
                        trips
                      </span>
                    </div>
                    {liveRouteMap[r.routeId] && (
                      <div className="mt-1 flex items-center gap-1.5 text-[10px]">
                        <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-emerald-700 font-mono">
                          LIVE <Bus className="h-3 w-3 inline text-emerald-700 mr-0.5" />{liveRouteMap[r.routeId].busCount}
                        </span>
                        {liveRouteMap[r.routeId].bunchedCount > 0 && (
                          <span className="rounded bg-red-50 border border-red-200 px-1.5 py-0.5 text-red-700 font-semibold">
                            {liveRouteMap[r.routeId].bunchedCount} bunched
                          </span>
                        )}
                        <span className="text-slate-400">
                          H≈{Math.round(liveRouteMap[r.routeId].avgHeadwaySec / 60)}m live
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Planning Workspace */}
          <div className="lg:col-span-8 space-y-5">
            {planError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-red-800">
                    {planError.toLowerCase().includes('conflict') ? 'Plan Conflict' : 'Error'}
                  </p>
                  <p className="text-xs text-red-700 mt-0.5">{planError}</p>
                  {planError.toLowerCase().includes('conflict') && (
                    <p className="text-xs text-red-600 mt-1">
                      Archive the current published plan before publishing a new one.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPlanError(null)}
                  className="shrink-0 rounded p-0.5 text-red-400 hover:text-red-600 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            {activeRoute && detail ? (
              <>
                {/* Current Live Plan Summary — always show if a published plan exists */}
                {publishedPlan && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 uppercase tracking-wide">
                          Live Published Plan
                        </span>
                        <span className="text-[11px] text-emerald-700 font-mono">{publishedPlan.planId}</span>
                      </div>
                      <span className="text-[11px] text-emerald-600">
                        Updated: {publishedPlan.updatedAt ? new Date(publishedPlan.updatedAt as string).toLocaleDateString() : 'at startup'}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
                      <div className="rounded-lg bg-white border border-emerald-200 p-2.5 text-center">
                        <div className="text-[10px] text-slate-500 font-medium">Headway</div>
                        <div className="mt-0.5 font-bold text-slate-900 font-mono tabular-nums">
                          {Math.round((publishedPlan.scheduledHeadwaySec ?? 480) / 60)} min
                        </div>
                      </div>
                      <div className="rounded-lg bg-white border border-emerald-200 p-2.5 text-center">
                        <div className="text-[10px] text-slate-500 font-medium">Fleet</div>
                        <div className="mt-0.5 font-bold text-slate-900 font-mono tabular-nums">
                          {publishedPlan.targetFleetCount ?? '—'} buses
                        </div>
                      </div>
                      <div className="rounded-lg bg-white border border-emerald-200 p-2.5 text-center">
                        <div className="text-[10px] text-slate-500 font-medium">Service</div>
                        <div className="mt-0.5 font-bold text-slate-900 font-mono tabular-nums">
                          {publishedPlan.serviceStart ?? '05:30'} – {publishedPlan.serviceEnd ?? '22:30'}
                        </div>
                      </div>
                      <div className="rounded-lg bg-white border border-emerald-200 p-2.5 text-center">
                        <div className="text-[10px] text-slate-500 font-medium">Layover</div>
                        <div className="mt-0.5 font-bold text-slate-900 font-mono tabular-nums">
                          {publishedPlan.layoverMin ?? 6} min
                        </div>
                      </div>
                    </div>
                    {activeDraft && (
                      <p className="mt-2 text-[11px] text-amber-700 font-medium">
                        ⚠ A draft plan is in progress (v{activeDraft.version}, {activeDraft.status}) — complete all phases to replace this published plan.
                      </p>
                    )}
                  </div>
                )}
                {!detail.draftPlan && !detail.dispatchPlan && (
                  <div className="rounded-xl border border-slate-200 bg-white p-6 text-center space-y-3">
                    <p className="text-sm font-bold text-slate-900">No plan for this route yet</p>
                    <p className="text-xs text-slate-500">
                      Click Optimize to get a CP-SAT suggestion, then Save Draft to begin.
                    </p>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleSuggestOptimalPlan()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                    >
                      <Cpu className="h-3.5 w-3.5" />
                      {busyAction === 'optimize' ? 'Solving...' : 'Start with Optimize'}
                    </button>
                  </div>
                )}
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="inline-flex h-7 min-w-[44px] items-center justify-center rounded-md px-2 text-xs font-bold text-white"
                        style={{ backgroundColor: activeRoute.color }}
                      >
                        {activeRoute.shortName}
                      </span>
                      <div>
                        <h2 className="text-sm font-bold text-slate-900">
                          {detail.directionPlan?.headsign ?? activeRoute.longName}
                        </h2>
                        <p className="text-xs text-slate-500">
                          {detail.directionPlan?.originStopName} →{' '}
                          {detail.directionPlan?.destinationStopName} · {detail.stops?.length ?? 0} stops
                        </p>
                      </div>
                    </div>

                    <div className="inline-flex rounded-lg bg-slate-100 p-1">
                      {(['OUTBOUND', 'INBOUND'] as BusDirection[]).map((dir) => (
                        <button
                          key={dir}
                          type="button"
                          onClick={() => setDirection(dir)}
                          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                            direction === dir
                              ? 'bg-white text-blue-700 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" />
                          {dir === 'OUTBOUND' ? 'Outbound (Dir 0)' : 'Inbound (Dir 1)'}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Phase 1 & 2 Controls */}
                  <div className="border-t border-slate-200 pt-4 space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <FileEdit className="h-4 w-4 text-blue-600" />
                        <h3 className="text-sm font-bold text-slate-900">
                          Schedule Parameters ({activeDraft ? `Draft ${activeDraft.planId}` : `Live ${publishedPlan?.planId ?? ''}`})
                        </h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleSuggestOptimalPlan()}
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
                        >
                          <Cpu className="h-3 w-3" />
                          {busyAction === 'optimize' ? 'Solving...' : 'Suggest Optimal Plan'}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleRestoreDefault()}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Restore GTFS Default
                        </button>
                      </div>
                    </div>

                    {planSuggestion && (
                      <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-4 space-y-3">
                        {/* Header */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Cpu className="h-4 w-4 text-blue-600 shrink-0" />
                            <span className="text-xs font-bold text-blue-900">Optimizer Recommendation</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPlanSuggestion(null)}
                            className="rounded p-0.5 text-blue-400 hover:text-blue-700 cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {/* Headline */}
                        <p className="text-xs font-semibold text-slate-800">
                          {planSuggestion.suggestedHeadwayMin < editHeadwayMin
                            ? `Reduce headway to ${planSuggestion.suggestedHeadwayMin} min — saves ~${Math.max(0, Math.round((editHeadwayMin - planSuggestion.suggestedHeadwayMin) / 2))} min average wait per passenger`
                            : planSuggestion.suggestedHeadwayMin > editHeadwayMin
                            ? `Increase headway to ${planSuggestion.suggestedHeadwayMin} min — reduces fleet pressure`
                            : `Maintain current ${planSuggestion.suggestedHeadwayMin} min headway — already optimal`}
                        </p>

                        {/* Delta rows */}
                        <div className="space-y-1.5 text-xs">
                          {/* Headway delta */}
                          <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200 px-3 py-2">
                            <span className="text-slate-600 font-medium">Headway</span>
                            <div className="flex items-center gap-2 font-mono tabular-nums">
                              <span className="text-slate-500">{editHeadwayMin} min</span>
                              <span className="text-slate-400">→</span>
                              <span className={`font-bold ${planSuggestion.suggestedHeadwayMin < editHeadwayMin ? 'text-emerald-700' : planSuggestion.suggestedHeadwayMin > editHeadwayMin ? 'text-amber-700' : 'text-slate-700'}`}>
                                {planSuggestion.suggestedHeadwayMin} min
                              </span>
                              {planSuggestion.suggestedHeadwayMin !== editHeadwayMin && (
                                <span className={`text-[11px] font-semibold ${planSuggestion.suggestedHeadwayMin < editHeadwayMin ? 'text-emerald-600' : 'text-amber-600'}`}>
                                  {planSuggestion.suggestedHeadwayMin < editHeadwayMin ? '↓' : '↑'}{Math.abs(planSuggestion.suggestedHeadwayMin - editHeadwayMin)} min
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Fleet delta */}
                          <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200 px-3 py-2">
                            <span className="text-slate-600 font-medium">Buses needed</span>
                            <div className="flex items-center gap-2 font-mono tabular-nums">
                              <span className="text-slate-500">{editTargetFleet}</span>
                              <span className="text-slate-400">→</span>
                              <span className={`font-bold ${planSuggestion.suggestedFleetCount > editTargetFleet ? 'text-amber-700' : planSuggestion.suggestedFleetCount < editTargetFleet ? 'text-emerald-700' : 'text-slate-700'}`}>
                                {planSuggestion.suggestedFleetCount}
                              </span>
                              {planSuggestion.suggestedFleetCount !== editTargetFleet && (
                                <div className="flex items-center gap-1">
                                  {planSuggestion.suggestedFleetCount > editTargetFleet ? (
                                    <><AlertTriangle className="h-3 w-3 text-amber-500" /><span className="text-[11px] font-semibold text-amber-600">+{planSuggestion.suggestedFleetCount - editTargetFleet} more</span></>
                                  ) : (
                                    <><CheckCircle2 className="h-3 w-3 text-emerald-500" /><span className="text-[11px] font-semibold text-emerald-600">{planSuggestion.suggestedFleetCount - editTargetFleet} fewer</span></>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Layover delta */}
                          <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200 px-3 py-2">
                            <span className="text-slate-600 font-medium">Terminus layover</span>
                            <div className="flex items-center gap-2 font-mono tabular-nums">
                              <span className="text-slate-500">{editLayoverMin} min</span>
                              <span className="text-slate-400">→</span>
                              <span className="font-bold text-slate-700">{planSuggestion.suggestedLayoverMin} min</span>
                              {planSuggestion.suggestedLayoverMin === editLayoverMin && (
                                <span className="text-[11px] text-slate-400">unchanged</span>
                              )}
                            </div>
                          </div>

                          {/* Utilization */}
                          {planSuggestion.utilizationPct != null && (
                            <div className="flex items-center justify-between px-3 py-1 text-[11px] text-slate-500">
                              <span>Fleet utilization</span>
                              <span className="font-mono font-semibold text-slate-700">{planSuggestion.utilizationPct}%</span>
                            </div>
                          )}
                        </div>

                        {/* Rationale */}
                        {planSuggestion.rationale && (
                          <p className="text-xs text-slate-600 leading-relaxed border-t border-blue-200/60 pt-2">
                            {planSuggestion.rationale}
                          </p>
                        )}

                        {/* Actions */}
                        <div className="flex items-center gap-2 pt-1 border-t border-blue-200/60">
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => {
                              setEditHeadwayMin(planSuggestion.suggestedHeadwayMin);
                              setEditLayoverMin(planSuggestion.suggestedLayoverMin);
                              setEditTargetFleet(planSuggestion.suggestedFleetCount);
                              setPlanSuggestion(null);
                              if (busyAction === null) void handleSaveDraft();
                            }}
                            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Apply This Plan
                          </button>
                          <button
                            type="button"
                            onClick={() => setPlanSuggestion(null)}
                            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Discard
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">
                          Headway (min)
                        </label>
                        <input
                          type="number"
                          min={3}
                          max={40}
                          value={editHeadwayMin}
                          onChange={(e) => setEditHeadwayMin(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">
                          Layover (min)
                        </label>
                        <input
                          type="number"
                          min={2}
                          max={25}
                          value={editLayoverMin}
                          onChange={(e) => setEditLayoverMin(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">
                          First Dep
                        </label>
                        <input
                          type="text"
                          value={editStart}
                          onChange={(e) => setEditStart(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">
                          Last Dep
                        </label>
                        <input
                          type="text"
                          value={editEnd}
                          onChange={(e) => setEditEnd(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-700">
                          Target Fleet
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={24}
                          value={editTargetFleet}
                          onChange={(e) => setEditTargetFleet(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        {feasibility.isSufficient ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                        )}
                        <span>
                          Round-Trip: <strong>{feasibility.roundTripTimeMin}m</strong> · Min Required:{' '}
                          <strong>{feasibility.minFleetRequired} buses</strong> · Target:{' '}
                          <strong>{editTargetFleet} buses</strong>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleSaveDraft()}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                        >
                          {busyAction === 'draft' ? 'Saving...' : '1. Save Draft'}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null || !activeDraft}
                          title={!activeDraft ? 'Save a draft first.' : undefined}
                          onClick={() => void handleValidateDraft()}
                          className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 cursor-pointer disabled:opacity-50"
                        >
                          {busyAction === 'validate' ? 'Validating...' : '2. Validate & Build Blocks'}
                        </button>
                        <button
                          type="button"
                          disabled={
                            busyAction !== null ||
                            (!activeDraft && currentPhaseStatus === 'PUBLISHED') ||
                            (activeDraft !== null && ['DRAFT', 'VALIDATED'].includes(activeDraft.status))
                          }
                          title={
                            activeDraft !== null && ['DRAFT', 'VALIDATED'].includes(activeDraft.status)
                              ? `Complete Phase 3 first (current: ${activeDraft.status})`
                              : !activeDraft && currentPhaseStatus === 'PUBLISHED'
                              ? 'No draft to publish.'
                              : undefined
                          }
                          onClick={() => void handlePublishPlan()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                        >
                          <UploadCloud className="h-3.5 w-3.5" />
                          {busyAction === 'publish' ? 'Publishing...' : '4. Publish to SUMO'}
                        </button>
                      </div>
                    </div>

                    {/* Notifications are shown via the global pushNotice stack */}
                  </div>
                </div>

                {/* Phase 3: Vehicle Block Assignments */}
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Layers className="h-4 w-4 text-blue-600" />
                      <h3 className="text-sm font-bold text-slate-900">
                        Phase 3: Vehicle Blocks &amp; Physical Bus Assignments ({detail.blocks.length} blocks)
                      </h3>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null || detail.blocks.length === 0}
                      onClick={() => void handleSaveBlockAssignments()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      {busyAction === 'blocks' ? 'Assigning...' : '3. Approve Block Assignments'}
                    </button>
                  </div>

                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                        <tr>
                          <th className="px-3 py-2 font-semibold">Block Code</th>
                          <th className="px-3 py-2 font-semibold">Pull-Out / Pull-In</th>
                          <th className="px-3 py-2 font-semibold text-right">Trips</th>
                          <th className="px-3 py-2 font-semibold">Assigned Physical Bus</th>
                          <th className="px-3 py-2 font-semibold">State</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {detail.blocks.map((blk) => (
                          <tr key={blk.blockId}>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {blk.blockCode}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {blk.pullOutTime} → {blk.pullInTime}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {blk.tripsCount}
                            </td>
                            <td className="px-3 py-2">
                              <select
                                value={blockAssignments[blk.blockId] ?? ''}
                                onChange={(e) =>
                                  setBlockAssignments((prev) => ({
                                    ...prev,
                                    [blk.blockId]: e.target.value,
                                  }))
                                }
                                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-mono text-slate-900"
                              >
                                <option value="">— Unassigned —</option>
                                {candidatePool.map((bus) => (
                                  <option key={bus.busId} value={bus.busId}>
                                    {bus.fleetCode} ({bus.status === 'DEPOT_RESERVE' ? 'Reserve' : 'On Line'} · {bus.depotName})
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-flex rounded px-2 py-0.5 text-[10px] font-semibold ${
                                  blk.status === 'ACTIVE'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : blk.assignedBusId
                                    ? 'bg-blue-50 text-blue-700'
                                    : 'bg-amber-50 text-amber-800'
                                }`}
                              >
                                {blk.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Timetables & Stop Schedule */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <Clock className="h-4 w-4 text-slate-500" />
                        <h4 className="text-xs font-bold text-slate-900">
                          Generated Timetable ({detail.trips?.length ?? 0} Trips)
                        </h4>
                      </div>
                      <span className="font-mono text-[10px] text-slate-500">{direction}</span>
                    </div>

                    <div className="max-h-[320px] overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
                      {(detail.trips ?? []).length === 0 && !loadingDetail && (
                        <div className="px-3 py-4 text-center text-xs text-slate-400">
                          Trip timetables are generated after publishing. Run Phase 2 Validation to build trips.
                        </div>
                      )}
                      {(detail.trips ?? []).map((trip) => (
                        <button
                          key={trip.tripId}
                          type="button"
                          onClick={() => setSelectedTripId(trip.tripId)}
                          className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between cursor-pointer ${
                            trip.tripId === selectedTripId
                              ? 'bg-blue-50 font-semibold text-blue-900'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <span className="font-mono text-[11px]">{trip.departureTime}</span>
                          <span className="text-slate-500 text-[11px]">→ {trip.arrivalTime}</span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {trip.blockId.slice(-6)} ({trip.durationMin}m)
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <CalendarClock className="h-4 w-4 text-slate-500" />
                        <h4 className="text-xs font-bold text-slate-900">
                          Trip Stop Passing Schedule ({stopTimes.length})
                        </h4>
                      </div>
                      <Bus className="h-3.5 w-3.5 text-slate-400" />
                    </div>

                    {loadingStopTimes ? (
                      <div className="py-10 text-center text-xs text-slate-400">
                        Loading stop times…
                      </div>
                    ) : (
                      <div className="max-h-[320px] overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
                        {!selectedTripId && stopTimes.length === 0 && !loadingStopTimes && (
                          <div className="px-3 py-4 text-center text-xs text-slate-400">
                            Select a trip from the timetable to view its stop-by-stop schedule.
                          </div>
                        )}
                        {stopTimes.map((st) => (
                          <div
                            key={`${st.tripId}_${st.stopSequence}`}
                            className="px-3 py-1.5 text-xs flex items-center justify-between"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono text-[10px] text-slate-400 w-4">
                                {st.stopSequence}
                              </span>
                              <span className="truncate text-slate-800 text-[11px]">
                                {st.stopName}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-700 shrink-0">
                              {st.departureTime}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-xs text-slate-500">
                {loading || loadingDetail
                  ? 'Loading GTFS service planning from Cloud SQL PostgreSQL...'
                  : 'Select a corridor to inspect schedules and vehicle blocks.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

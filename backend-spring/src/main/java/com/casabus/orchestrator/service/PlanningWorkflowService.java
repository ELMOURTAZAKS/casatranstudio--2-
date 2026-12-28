package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.BusEntity;
import com.casabus.orchestrator.domain.jpa.DispatchPlanEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.domain.jpa.VehicleBlockEntity;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DispatchPlanRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.VehicleBlockRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Orchestrator-owned planning workflow (Requirement 8.5): draft creation,
 * feasibility validation, vehicle block assignment, and publish with plan
 * versioning. The math mirrors the Preview Runtime's
 * src/server/vehicleBlocking.ts (computeScheduleFeasibility and
 * generateVehicleBlocksAndTrips) and the persistence semantics mirror
 * src/db/planningRepoPg.ts, so both runtimes evolve the same dispatch_plans /
 * vehicle_blocks rows with field-compatible values. Status vocabulary follows
 * the canonical contract: DRAFT -> VALIDATED -> BLOCKED -> PUBLISHED, with
 * prior published versions archived when a new version publishes.
 */
@Service
public class PlanningWorkflowService {

    private static final String STATUS_DRAFT = "DRAFT";
    private static final String STATUS_VALIDATED = "VALIDATED";
    private static final String STATUS_BLOCKED = "BLOCKED";
    private static final String STATUS_APPROVED = "APPROVED";
    private static final String STATUS_PUBLISHED = "PUBLISHED";
    private static final String STATUS_ARCHIVED = "ARCHIVED";

    private final RouteRepository routeRepository;
    private final DispatchPlanRepository planRepository;
    private final VehicleBlockRepository blockRepository;
    private final BusRepository busRepository;

    public PlanningWorkflowService(
            RouteRepository routeRepository,
            DispatchPlanRepository planRepository,
            VehicleBlockRepository blockRepository,
            BusRepository busRepository) {
        this.routeRepository = routeRepository;
        this.planRepository = planRepository;
        this.blockRepository = blockRepository;
        this.busRepository = busRepository;
    }

    // ------------------------------------------------------------------ views

    public static Map<String, Object> planView(DispatchPlanEntity plan) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("planId", plan.getPlanId());
        view.put("routeId", plan.getRouteId());
        view.put("version", plan.getVersion());
        view.put("status", plan.getStatus());
        view.put("defaultHeadwaySec", plan.getDefaultHeadwaySec());
        view.put("scheduledHeadwaySec", plan.getScheduledHeadwaySec());
        view.put("peakHeadwaySec", plan.getPeakHeadwaySec());
        view.put("offpeakHeadwaySec", plan.getOffpeakHeadwaySec());
        view.put("serviceStart", plan.getServiceStart());
        view.put("serviceEnd", plan.getServiceEnd());
        view.put("layoverMin", plan.getLayoverMin());
        view.put("targetFleetCount", plan.getTargetFleetCount());
        view.put("minRequiredFleet", plan.getMinRequiredFleet());
        view.put("roundTripCycleMin", plan.getRoundTripCycleMin());
        view.put("isDefaultGtfs", plan.getIsDefaultGtfs());
        view.put("notes", plan.getNotes());
        view.put("updatedAt", plan.getUpdatedAt() == null ? null : plan.getUpdatedAt().toString());
        return view;
    }

    public static Map<String, Object> blockView(VehicleBlockEntity block) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("blockId", block.getBlockId());
        view.put("planId", block.getPlanId());
        view.put("routeId", block.getRouteId());
        view.put("blockCode", block.getBlockCode());
        view.put("assignedBusId", block.getAssignedBusId());
        // Contract alias so the canonical blocks shape carries busId directly.
        view.put("busId", block.getAssignedBusId());
        view.put("assignedFleetCode", block.getAssignedFleetCode());
        view.put("depotId", block.getDepotId());
        view.put("pullOutTime", block.getPullOutTime());
        view.put("pullInTime", block.getPullInTime());
        view.put("tripsCount", block.getTripsCount());
        view.put("status", block.getStatus());
        return view;
    }

    private static Map<String, Object> feasibilityView(Feasibility feasibility) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("oneWayRunMin", feasibility.oneWayRunMin());
        view.put("roundTripCycleMin", feasibility.roundTripCycleMin());
        view.put("minRequiredFleet", feasibility.minRequiredFleet());
        view.put("feasible", feasibility.feasible());
        view.put("fleetSufficientForHeadway", feasibility.fleetSufficientForHeadway());
        view.put("depotPoolSufficient", feasibility.depotPoolSufficient());
        view.put("effectiveHeadwaySec", feasibility.effectiveHeadwaySec());
        view.put("dailyTripsEstimate", feasibility.dailyTripsEstimate());
        view.put("warnings", feasibility.warnings());
        return view;
    }

    // -------------------------------------------------------------- workflow

    /** Phase 1: creates or refreshes the next DRAFT version for the route. */
    @Transactional
    public Map<String, Object> createOrUpdateDraft(
            String routeId, Map<String, Object> body, String actorUid) {
        RouteEntity route = requireRoute(routeId);
        List<DispatchPlanEntity> existing =
                planRepository.findByRouteIdOrderByVersionDesc(route.getRouteId());
        int maxVersion = existing.stream()
                .map(DispatchPlanEntity::getVersion)
                .filter(v -> v != null)
                .mapToInt(Integer::intValue)
                .max().orElse(0);
        DispatchPlanEntity editable = existing.stream()
                .filter(plan -> isDraftLike(plan.getStatus()))
                .findFirst().orElse(null);
        DispatchPlanEntity published = existing.stream()
                .filter(plan -> STATUS_PUBLISHED.equals(plan.getStatus()))
                .findFirst().orElse(null);

        int headway = clamp(round(toDouble(body.get("scheduledHeadwaySec"),
                route.getScheduledHeadwaySec())), 180, 2400);
        int layover = clamp(round(toDouble(body.get("layoverMin"), 6)), 2, 25);
        int fleet = clamp(round(toDouble(body.get("targetFleetCount"), 4)), 1, 24);
        String serviceStart = text(body.get("serviceStart"), "05:30");
        String serviceEnd = text(body.get("serviceEnd"), "22:30");
        String notes = body.get("notes") instanceof String s ? s : "";

        Feasibility feasibility = computeScheduleFeasibility(new FeasibilityInput(
                route.getTotalLengthMeters(), route.getBaseSpeedKmh(), route.getStopsCount(),
                headway, layover, serviceStart, serviceEnd, fleet, null));

        DispatchPlanEntity plan = editable != null ? editable : new DispatchPlanEntity();
        if (editable == null) {
            plan.setPlanId("PLAN_" + route.getRouteId() + "_V" + (maxVersion + 1));
            plan.setRouteId(route.getRouteId());
            plan.setVersion(maxVersion + 1);
        }
        plan.setStatus(STATUS_DRAFT);
        plan.setDefaultHeadwaySec(published != null && published.getDefaultHeadwaySec() != null
                ? published.getDefaultHeadwaySec()
                : route.getScheduledHeadwaySec());
        plan.setScheduledHeadwaySec(headway);
        plan.setPeakHeadwaySec(Math.max(180, Math.round(headway * 0.85f)));
        plan.setOffpeakHeadwaySec(Math.round(headway * 1.25f));
        plan.setServiceStart(serviceStart);
        plan.setServiceEnd(serviceEnd);
        plan.setLayoverMin(layover);
        plan.setTargetFleetCount(fleet);
        plan.setMinRequiredFleet(feasibility.minRequiredFleet());
        plan.setRoundTripCycleMin(feasibility.roundTripCycleMin());
        plan.setIsDefaultGtfs(false);
        plan.setNotes(notes);
        plan.setCreatedByUid(actorUid);
        plan.setUpdatedAt(Instant.now());
        plan = planRepository.save(plan);

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("ok", true);
        payload.put("plan", planView(plan));
        payload.put("feasibility", feasibilityView(feasibility));
        return payload;
    }

    /** Phase 2: feasibility validation; DRAFT -> VALIDATED only on pass. */
    @Transactional
    public Map<String, Object> validateDraft(String planId) {
        DispatchPlanEntity plan = requirePlan(planId);
        RouteEntity route = requireRoute(plan.getRouteId());
        requireState(plan, STATUS_DRAFT, STATUS_VALIDATED);

        List<String> candidatePool = candidateBusIds(route, null);
        List<VehicleBlockEntity> blocks = generateBlocks(plan, route, candidatePool);
        Feasibility feasibility = feasibilityFor(plan, route, candidatePool.size());
        List<Map<String, Object>> violations = violationsFor(feasibility, false);
        if (violations.isEmpty()) {
            plan.setStatus(STATUS_VALIDATED);
        }
        plan.setMinRequiredFleet(feasibility.minRequiredFleet());
        plan.setRoundTripCycleMin(feasibility.roundTripCycleMin());
        plan.setUpdatedAt(Instant.now());
        plan = planRepository.save(plan);

        Map<String, Object> payload = workflowPayload(plan, feasibility, blocks, violations);
        payload.put("ok", violations.isEmpty());
        payload.put("planStatus", plan.getStatus());
        return payload;
    }

    /** Phase 3: assigns physical buses to blocks; VALIDATED -> BLOCKED. */
    @Transactional
    public Map<String, Object> assignBlocks(String planId, List<String> explicitBusIds) {
        DispatchPlanEntity plan = requirePlan(planId);
        RouteEntity route = requireRoute(plan.getRouteId());
        requireState(plan, STATUS_VALIDATED, STATUS_BLOCKED, STATUS_APPROVED);

        List<String> candidateIds = candidateBusIds(route, explicitBusIds);
        List<VehicleBlockEntity> blocks = generateBlocks(plan, route, candidateIds);

        // Requirement 8.5: server-side duplicate-bus validation. Any bus ID
        // placed on more than one block rejects the whole assignment before
        // anything is persisted, naming the duplicated bus for the operator.
        String duplicateBusId = firstDuplicateBusId(blocks);
        if (duplicateBusId != null) {
            throw new IllegalArgumentException(
                    "Duplicate bus assignment: busId " + duplicateBusId
                            + " appears on multiple blocks");
        }

        boolean fullyAssigned = blocks.stream().allMatch(b -> b.getAssignedBusId() != null);
        List<Map<String, Object>> violations = violationsFor(
                feasibilityFor(plan, route, candidateIds.size()), !fullyAssigned);

        blockRepository.deleteByPlanId(plan.getPlanId());
        blockRepository.saveAll(blocks);

        if (fullyAssigned && violations.isEmpty()) {
            plan.setStatus(STATUS_BLOCKED);
            plan.setUpdatedAt(Instant.now());
            plan = planRepository.save(plan);
        }

        Map<String, Object> payload = workflowPayload(plan,
                feasibilityFor(plan, route, candidateIds.size()), blocks, violations);
        payload.put("ok", violations.isEmpty());
        payload.put("planStatus", plan.getStatus());
        payload.put("busIds", candidateIds);
        return payload;
    }

    /** Phase 4: publish with version deactivation and live-dispatch sync. */
    @Transactional
    public Map<String, Object> publishPlan(String planId, String actorUid) {
        DispatchPlanEntity plan = requirePlan(planId);
        RouteEntity route = requireRoute(plan.getRouteId());
        requireState(plan, STATUS_BLOCKED, STATUS_APPROVED, STATUS_VALIDATED);

        List<VehicleBlockEntity> blocks = new ArrayList<>(blockRepository.findByPlanId(plan.getPlanId()));
        if (blocks.isEmpty()) {
            blocks = generateBlocks(plan, route, candidateBusIds(route, null));
            blockRepository.saveAll(blocks);
        }
        blocks.sort(Comparator.comparing(VehicleBlockEntity::getBlockCode,
                Comparator.nullsLast(Comparator.naturalOrder())));

        List<BusEntity> buses = busRepository.findAll();
        List<BusEntity> previouslyOnRoute = buses.stream()
                .filter(bus -> route.getRouteId().equals(bus.getRouteId())
                        && "IN_SERVICE".equals(bus.getStatus()))
                .toList();
        List<String> desiredBusIds = blocks.stream()
                .map(VehicleBlockEntity::getAssignedBusId)
                .filter(id -> id != null)
                .toList();
        List<String> retiredBusIds = previouslyOnRoute.stream()
                .map(BusEntity::getBusId)
                .filter(id -> !desiredBusIds.contains(id))
                .toList();

        Instant now = Instant.now();
        for (DispatchPlanEntity prior : planRepository.findByRouteIdAndStatus(
                route.getRouteId(), STATUS_PUBLISHED)) {
            prior.setStatus(STATUS_ARCHIVED);
            prior.setUpdatedAt(now);
            planRepository.save(prior);
        }
        plan.setStatus(STATUS_PUBLISHED);
        plan.setApprovedByUid(actorUid);
        plan.setPublishedAt(now);
        plan.setUpdatedAt(now);
        plan = planRepository.save(plan);

        route.setScheduledHeadwaySec(plan.getScheduledHeadwaySec());
        routeRepository.save(route);

        for (VehicleBlockEntity block : blocks) {
            block.setStatus("ACTIVE");
        }
        blockRepository.saveAll(blocks);

        List<Map<String, Object>> assignedBuses = new ArrayList<>();
        for (BusEntity bus : buses) {
            if (desiredBusIds.contains(bus.getBusId())) {
                bus.setRouteId(route.getRouteId());
                bus.setStatus("IN_SERVICE");
                bus.setLastUpdated(now);
                busRepository.save(bus);
                Map<String, Object> view = new LinkedHashMap<>();
                view.put("busId", bus.getBusId());
                view.put("fleetCode", bus.getFleetCode());
                view.put("capacity", bus.getCapacity());
                assignedBuses.add(view);
            } else if (retiredBusIds.contains(bus.getBusId())) {
                bus.setStatus("DEPOT_RESERVE");
                bus.setLastUpdated(now);
                busRepository.save(bus);
            }
        }

        List<Map<String, Object>> tripSync = generateTripSummaries(plan, route, blocks);
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("ok", true);
        payload.put("planId", plan.getPlanId());
        payload.put("routeId", route.getRouteId());
        payload.put("status", plan.getStatus());
        payload.put("version", plan.getVersion());
        payload.put("scheduledHeadwaySec", plan.getScheduledHeadwaySec());
        payload.put("targetFleetCount", plan.getTargetFleetCount());
        payload.put("assignedBuses", assignedBuses);
        payload.put("retiredBusIds", retiredBusIds);
        payload.put("blocks", blocks.stream().map(PlanningWorkflowService::blockView).toList());
        payload.put("tripsCount", tripSync.size());
        payload.put("trips", tripSync);
        return payload;
    }

    /**
     * Mirrors the Preview Runtime's publish-sync command: a route fleet sync
     * payload carrying the assigned vehicles and the generated trip schedule so
     * the Simulator Worker can adopt the published plan.
     */
    public Map<String, Object> buildPublishSyncCommand(Map<String, Object> publishPayload) {
        Map<String, Object> command = new LinkedHashMap<>();
        command.put("type", "traci:syncRouteFleet");
        command.put("routeId", publishPayload.get("routeId"));
        command.put("planId", publishPayload.get("planId"));
        command.put("scheduledHeadwaySec", publishPayload.get("scheduledHeadwaySec"));
        command.put("vehicles", publishPayload.get("assignedBuses"));
        command.put("retiredBusIds", publishPayload.get("retiredBusIds"));
        command.put("trips", publishPayload.get("trips"));
        return command;
    }

    // ----------------------------------------------------------- domain math

    private record FeasibilityInput(
            Double totalLengthMeters,
            Double baseSpeedKmh,
            Integer stopsCount,
            int headwaySec,
            int layoverMin,
            String serviceStart,
            String serviceEnd,
            int targetFleetCount,
            Integer availableDepotFleetCount) {
    }

    private record Feasibility(
            int oneWayRunMin,
            int roundTripCycleMin,
            int minRequiredFleet,
            boolean feasible,
            boolean fleetSufficientForHeadway,
            boolean depotPoolSufficient,
            int effectiveHeadwaySec,
            int dailyTripsEstimate,
            List<String> warnings) {
    }

    /**
     * Port of computeScheduleFeasibility in src/server/vehicleBlocking.ts,
     * including the warning vocabulary served to the Operator Console.
     */
    private static Feasibility computeScheduleFeasibility(FeasibilityInput input) {
        int safeHeadway = clamp(input.headwaySec(), 180, 3600);
        int safeLayover = clamp(input.layoverMin(), 2, 30);
        int safeTargetFleet = Math.max(1, input.targetFleetCount());
        double baseSpeedKmh = input.baseSpeedKmh() == null ? 22.0 : input.baseSpeedKmh();
        int stopsCount = input.stopsCount() == null ? 0 : input.stopsCount();
        double totalLengthMeters = input.totalLengthMeters() == null ? 0.0 : input.totalLengthMeters();
        double baseSpeedMps = Math.max(3.5, (Math.max(8.0, baseSpeedKmh) * 1000.0) / 3600.0);
        int dwellEstimateSec = Math.max(0, stopsCount - 2) * 14;
        long oneWayRunSec = Math.round(totalLengthMeters / baseSpeedMps + dwellEstimateSec);
        int oneWayRunMin = Math.max(12, (int) Math.round(oneWayRunSec / 60.0));
        int roundTripCycleMin = oneWayRunMin * 2 + safeLayover * 2;
        int minRequiredFleet = Math.max(2,
                (int) Math.ceil((roundTripCycleMin * 60.0) / safeHeadway));

        int startSec = parseHhMmToSeconds(input.serviceStart(), 5 * 3600 + 30 * 60);
        int rawEndSec = parseHhMmToSeconds(input.serviceEnd(), 22 * 3600 + 30 * 60);
        int endSec = Math.max(startSec + 3600, rawEndSec);
        int serviceSpanSec = endSec - startSec;
        int tripsPerDirection = Math.max(1, serviceSpanSec / safeHeadway + 1);
        int dailyTripsEstimate = tripsPerDirection * 2;

        boolean fleetSufficientForHeadway = safeTargetFleet >= minRequiredFleet;
        boolean depotPoolSufficient = input.availableDepotFleetCount() == null
                || safeTargetFleet <= input.availableDepotFleetCount();
        boolean feasible = fleetSufficientForHeadway && depotPoolSufficient;
        int effectiveHeadwaySec = Math.max(safeHeadway,
                (int) Math.round((roundTripCycleMin * 60.0) / safeTargetFleet));

        List<String> warnings = new ArrayList<>();
        if (!fleetSufficientForHeadway) {
            warnings.add(String.format(Locale.ROOT,
                    "Target fleet (%d) is below minimum %d buses needed for %d min headway across a %d min cycle (effective headway degrades to %d min).",
                    safeTargetFleet, minRequiredFleet, Math.round(safeHeadway / 60.0),
                    roundTripCycleMin, Math.round(effectiveHeadwaySec / 60.0)));
        }
        if (!depotPoolSufficient && input.availableDepotFleetCount() != null) {
            warnings.add(String.format(Locale.ROOT,
                    "Requested %d buses exceeds available route + reserve pool (%d operational units).",
                    safeTargetFleet, input.availableDepotFleetCount()));
        }
        return new Feasibility(oneWayRunMin, roundTripCycleMin, minRequiredFleet, feasible,
                fleetSufficientForHeadway, depotPoolSufficient, effectiveHeadwaySec,
                dailyTripsEstimate, warnings);
    }

    /**
     * Port of the block construction half of generateVehicleBlocksAndTrips in
     * src/server/vehicleBlocking.ts: block identifiers, pull-out/pull-in
     * anchors, and bus pairing stay byte-compatible with Preview output.
     */
    private List<VehicleBlockEntity> generateBlocks(
            DispatchPlanEntity plan, RouteEntity route, List<String> candidateBusIds) {
        List<BusEntity> buses = busRepository.findAll().stream()
                .sorted(Comparator.comparing(BusEntity::getFleetCode,
                        Comparator.nullsLast(Comparator.naturalOrder())))
                .toList();
        Map<String, BusEntity> busesById = new LinkedHashMap<>();
        buses.forEach(bus -> busesById.put(bus.getBusId(), bus));

        Feasibility feasibility = feasibilityFor(plan, route, null);
        int headway = plan.getScheduledHeadwaySec();
        int layover = plan.getLayoverMin();
        int startSec = parseHhMmToSeconds(plan.getServiceStart(), 5 * 3600 + 30 * 60);
        int endSec = Math.max(startSec + 3600,
                parseHhMmToSeconds(plan.getServiceEnd(), 22 * 3600 + 30 * 60));
        int safeFleet = Math.max(1, plan.getTargetFleetCount());

        List<VehicleBlockEntity> blocks = new ArrayList<>();
        for (int i = 0; i < safeFleet; i++) {
            String busId = candidateBusIds != null && i < candidateBusIds.size()
                    ? candidateBusIds.get(i) : null;
            BusEntity bus = busId != null ? busesById.get(busId) : null;
            String blockCode = "BLK_" + route.getShortName() + "_"
                    + String.format(Locale.ROOT, "%02d", i + 1);
            int pullOutSec = Math.max(0, startSec - 15 * 60 + i * Math.round(headway / 2.0f));
            int pullInSec = endSec + feasibility.oneWayRunMin() * 60 + layover * 60;

            VehicleBlockEntity block = new VehicleBlockEntity();
            block.setBlockId(plan.getPlanId() + "_" + blockCode);
            block.setPlanId(plan.getPlanId());
            block.setRouteId(route.getRouteId());
            block.setBlockCode(blockCode);
            block.setAssignedBusId(bus != null ? bus.getBusId() : null);
            block.setAssignedFleetCode(bus != null ? bus.getFleetCode() : null);
            block.setDepotId(bus != null ? bus.getDepotId() : null);
            block.setPullOutTime(formatGtfsTimeFromSeconds(pullOutSec));
            block.setPullInTime(formatGtfsTimeFromSeconds(pullInSec));
            block.setTripsCount(0);
            block.setStatus(bus != null ? "ASSIGNED" : "UNASSIGNED");
            blocks.add(block);
        }

        for (Map<String, Object> trip : generateTripSummaries(plan, route, blocks)) {
            for (VehicleBlockEntity block : blocks) {
                if (block.getBlockCode().equals(trip.get("blockCode"))) {
                    block.setTripsCount(block.getTripsCount() + 1);
                }
            }
        }
        return blocks;
    }

    /**
     * Port of the trip scheduling half of generateVehicleBlocksAndTrips:
     * staggered OUTBOUND/INBOUND departures across the service window with
     * peak-hour speed degradation, used for trips counts and the publish-sync
     * trip payload.
     */
    private static List<Map<String, Object>> generateTripSummaries(
            DispatchPlanEntity plan, RouteEntity route, List<VehicleBlockEntity> blocks) {
        int headway = plan.getScheduledHeadwaySec();
        int startSec = parseHhMmToSeconds(plan.getServiceStart(), 5 * 3600 + 30 * 60);
        int endSec = Math.max(startSec + 3600,
                parseHhMmToSeconds(plan.getServiceEnd(), 22 * 3600 + 30 * 60));
        double baseSpeedMps = Math.max(3.5,
                ((route.getBaseSpeedKmh() == null ? 22.0 : route.getBaseSpeedKmh()) * 1000.0) / 3600.0);
        int stopsCount = route.getStopsCount() == null ? 0 : route.getStopsCount();
        long oneWayRunSec = Math.round(route.getTotalLengthMeters() / baseSpeedMps
                + Math.max(0, stopsCount - 2) * 14L);
        int stepSec = Math.max(180, headway);
        int inboundOffset = Math.round(headway / 2.0f);

        List<Map<String, Object>> trips = new ArrayList<>();
        for (String direction : new String[] {"OUTBOUND", "INBOUND"}) {
            int tripIdx = 1;
            int offset = "INBOUND".equals(direction) ? inboundOffset : 0;
            String prefix = "OUTBOUND".equals(direction) ? "OUT" : "IN";
            for (int dep = startSec + offset; dep <= endSec && tripIdx <= 48; dep += stepSec) {
                int hour = dep / 3600;
                boolean isPeak = (hour >= 7 && hour <= 9) || (hour >= 17 && hour <= 19);
                double speedFactor = isPeak ? 0.86 : 1.0;
                int tripRunSec = (int) Math.round(oneWayRunSec / speedFactor);
                VehicleBlockEntity block = blocks.isEmpty() ? null
                        : blocks.get((tripIdx - 1) % blocks.size());
                Map<String, Object> trip = new LinkedHashMap<>();
                trip.put("tripId", plan.getPlanId() + "_" + prefix + "_"
                        + String.format(Locale.ROOT, "%02d", tripIdx));
                trip.put("planId", plan.getPlanId());
                trip.put("routeId", route.getRouteId());
                trip.put("direction", direction);
                trip.put("serviceId", "WEEKDAY_DEFAULT");
                trip.put("departureTime", formatGtfsTimeFromSeconds(dep));
                trip.put("arrivalTime", formatGtfsTimeFromSeconds(dep + tripRunSec));
                trip.put("durationMin", Math.round(tripRunSec / 60.0f));
                trip.put("blockCode", block != null ? block.getBlockCode() : null);
                trips.add(trip);
                tripIdx++;
            }
        }
        return trips;
    }

    private static List<Map<String, Object>> violationsFor(
            Feasibility feasibility, boolean blocksUnassigned) {
        List<Map<String, Object>> violations = new ArrayList<>();
        if (!feasibility.fleetSufficientForHeadway()) {
            violations.add(violation("FLEET_BELOW_MIN_REQUIRED",
                    feasibility.warnings().stream()
                            .filter(w -> w.startsWith("Target fleet"))
                            .findFirst().orElse("Target fleet is below the minimum required fleet.")));
        }
        if (!feasibility.depotPoolSufficient()) {
            violations.add(violation("DEPOT_POOL_INSUFFICIENT",
                    feasibility.warnings().stream()
                            .filter(w -> w.startsWith("Requested"))
                            .findFirst().orElse("Requested fleet exceeds the available depot pool.")));
        }
        if (blocksUnassigned) {
            violations.add(violation("BLOCKS_UNASSIGNED",
                    "Some vehicle blocks have no physical bus assigned; pair every block before publishing."));
        }
        return violations;
    }

    private static Map<String, Object> violation(String code, String message) {
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("code", code);
        entry.put("message", message);
        return entry;
    }

    private Map<String, Object> workflowPayload(DispatchPlanEntity plan, Feasibility feasibility,
            List<VehicleBlockEntity> blocks, List<Map<String, Object>> violations) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("plan", planView(plan));
        payload.put("blocks", blocks.stream().map(PlanningWorkflowService::blockView).toList());
        payload.put("violations", violations);
        payload.put("feasibility", feasibilityView(feasibility));
        payload.put("tripsCount", blocks.stream()
                .mapToInt(b -> b.getTripsCount() == null ? 0 : b.getTripsCount())
                .sum());
        return payload;
    }

    private Feasibility feasibilityFor(DispatchPlanEntity plan, RouteEntity route,
            Integer availableDepotFleetCount) {
        return computeScheduleFeasibility(new FeasibilityInput(
                route.getTotalLengthMeters(), route.getBaseSpeedKmh(), route.getStopsCount(),
                plan.getScheduledHeadwaySec(), plan.getLayoverMin(),
                plan.getServiceStart(), plan.getServiceEnd(), plan.getTargetFleetCount(),
                availableDepotFleetCount));
    }

    private List<String> candidateBusIds(RouteEntity route, List<String> explicitBusIds) {
        if (explicitBusIds != null && !explicitBusIds.isEmpty()) {
            return explicitBusIds;
        }
        List<BusEntity> buses = busRepository.findAll().stream()
                .sorted(Comparator.comparing(BusEntity::getFleetCode,
                        Comparator.nullsLast(Comparator.naturalOrder())))
                .toList();
        List<String> pool = new ArrayList<>();
        buses.stream()
                .filter(bus -> route.getRouteId().equals(bus.getRouteId())
                        && "IN_SERVICE".equals(bus.getStatus()))
                .forEach(bus -> pool.add(bus.getBusId()));
        buses.stream()
                .filter(bus -> "DEPOT_RESERVE".equals(bus.getStatus()))
                .forEach(bus -> pool.add(bus.getBusId()));
        return pool;
    }

    /** Returns the first bus ID carried by more than one block, else null. */
    private static String firstDuplicateBusId(List<VehicleBlockEntity> blocks) {
        Map<String, Boolean> seen = new LinkedHashMap<>();
        for (VehicleBlockEntity block : blocks) {
            String busId = block.getAssignedBusId();
            if (busId == null || busId.isBlank()) {
                continue;
            }
            if (Boolean.TRUE.equals(seen.put(busId, Boolean.TRUE))) {
                return busId;
            }
        }
        return null;
    }

    private RouteEntity requireRoute(String routeId) {
        if (routeId == null) {
            throw new PlanningWorkflowException(PlanningWorkflowException.Kind.NOT_FOUND,
                    "Target route for plan not found.");
        }
        return routeRepository.findById(routeId)
                .orElseThrow(() -> new PlanningWorkflowException(
                        PlanningWorkflowException.Kind.NOT_FOUND, "Route not found"));
    }

    private DispatchPlanEntity requirePlan(String planId) {
        return planRepository.findById(planId)
                .orElseThrow(() -> new PlanningWorkflowException(
                        PlanningWorkflowException.Kind.NOT_FOUND, "Plan not found"));
    }

    private static void requireState(DispatchPlanEntity plan, String... allowedStatuses) {
        String status = plan.getStatus() == null ? "" : plan.getStatus();
        for (String allowed : allowedStatuses) {
            if (allowed.equals(status)) {
                return;
            }
        }
        throw new PlanningWorkflowException(PlanningWorkflowException.Kind.INVALID_STATE,
                "Plan status " + status + " cannot advance through this workflow phase.");
    }

    private static boolean isDraftLike(String status) {
        return STATUS_DRAFT.equals(status) || STATUS_VALIDATED.equals(status)
                || STATUS_BLOCKED.equals(status) || STATUS_APPROVED.equals(status);
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }

    private static double toDouble(Object value, double fallback) {
        if (value instanceof Number number) {
            return number.doubleValue();
        }
        if (value instanceof String text) {
            try {
                return Double.parseDouble(text);
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        return fallback;
    }

    private static int round(double value) {
        return (int) Math.round(value);
    }

    private static String text(Object value, String fallback) {
        if (value instanceof String s && !s.isBlank()) {
            return s;
        }
        return fallback;
    }

    /** Port of parseHhMmToSeconds in src/server/vehicleBlocking.ts. */
    private static int parseHhMmToSeconds(String hhmm, int fallbackSec) {
        if (hhmm == null || hhmm.isBlank()) {
            return fallbackSec;
        }
        String[] parts = hhmm.split(":");
        if (parts.length < 2) {
            return fallbackSec;
        }
        try {
            int h = Math.max(0, Math.min(27, Integer.parseInt(parts[0].trim())));
            int m = Math.max(0, Math.min(59, Integer.parseInt(parts[1].trim())));
            return h * 3600 + m * 60;
        } catch (NumberFormatException ignored) {
            return fallbackSec;
        }
    }

    /** Port of formatGtfsTimeFromSeconds in src/server/vehicleBlocking.ts. */
    private static String formatGtfsTimeFromSeconds(int totalSeconds) {
        int s = Math.max(0, totalSeconds);
        int h = s / 3600;
        int rem = s % 3600;
        int m = rem / 60;
        int sec = rem % 60;
        return String.format(Locale.ROOT, "%02d:%02d:%02d", h, m, sec);
    }
}

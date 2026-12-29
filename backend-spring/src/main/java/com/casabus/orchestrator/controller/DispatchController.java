package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.security.OperatorRole;
import com.casabus.orchestrator.service.SimulationCommandService;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;

/**
 * Stop-anchored CP-SAT holding dispatch endpoint (Requirements 6.1, 6.4, 6.5).
 *
 * <p>Two modes, matching the Preview Runtime's /api/v1/dispatch/optimize
 * behavior:</p>
 *
 * <ul>
 *   <li><b>Preview</b> ({@code apply} absent/false, any authenticated role):
 *       the ML Service's CP-SAT decisions are returned enriched with corridor
 *       identity, the stop anchor, and the expected post-hold headway, and
 *       nothing is dispatched, persisted, or audited beyond the read-like
 *       policy that already governs the call.</li>
 *   <li><b>Apply</b> ({@code apply: true}, ADMIN/DISPATCHER only): each
 *       decision whose hold reaches the minimum dispatch threshold publishes
 *       one {@code control:applyHold} MQTT command carrying the camelCase
 *       {@code busId}/{@code holdSec}/{@code targetStopId} fields the
 *       Simulator Worker consumes, and one HoldingEventEntity row with origin
 *       {@code CP_SAT} is persisted per applied decision before the
 *       AUTHORIZED operator action log entry is written.</li>
 * </ul>
 *
 * <p><b>Corridor context rule:</b> holding is solved per corridor
 * {@code (routeId, direction)}; INBOUND and OUTBOUND are never mixed in one
 * solver call. The request must therefore identify corridor context either
 * explicitly (routeId plus direction, or corridorId "ROUTE:DIRECTION") or
 * through bus inputs carrying route and direction; when neither is present the
 * controller falls back to the latest MQTT telemetry snapshot to derive the
 * corridors. If no corridor context can be resolved, the request fails with a
 * 400 JSON body instead of solving a direction-blind corridor.</p>
 *
 * <p><b>Degraded solver rule (Preview Runtime parity):</b> holds are never
 * applied from a degraded solver response. A response counts as degraded when
 * the ML Service is unreachable (the client's {@code FALLBACK} /
 * {@code HEURISTIC_FALLBACK} shape), when OR-Tools is missing (solver label or
 * provenance fallback flag), or when the CP-SAT status is not reported.
 * Applying a degraded suggestion requires the explicit opt-in flag
 * {@code forceApplyFallback: true} in the request ({@code applyOnFallback}
 * is accepted as a legacy alias); without it apply mode degrades to a
 * preview-equivalent response with {@code applyBlockedReason} explaining the
 * refusal. This mirrors the Preview Runtime, whose apply path only executes
 * the solver it just ran and never silently executes a fallback it did not
 * observe — the Node CP-SAT optimizer always answers with its real solver
 * label, so its apply loop can only ever dispatch decisions the operator just
 * saw. The opt-in flag is the Orchestrator's honest equivalent of that
 * guarantee for a solver living behind HTTP.</p>
 *
 * <p><b>Ordering rule:</b> authentication (filter chain) and the apply-mode
 * role re-check always precede request-body validation, so a token-less
 * apply request answers 401 and an under-privileged apply request answers
 * 403 with a DENIED audit entry even when its body would also fail corridor
 * validation with 400. Body validation only runs for authenticated callers,
 * and the 400 path dispatches nothing, persists nothing, and writes no audit
 * entry (preview stays an authenticated read-like call).</p>
 */
@RestController
@RequestMapping("/api/v1")
public class DispatchController {

    private static final Logger log = LoggerFactory.getLogger(DispatchController.class);
    private static final String ENDPOINT = "/api/v1/dispatch/optimize";
    private static final int MIN_APPLY_HOLD_SEC = 10;
    private static final int DEFAULT_SCHEDULED_HEADWAY_SEC = 300;
    private static final int DEFAULT_MIN_HEADWAY_SEC = 60;
    private static final int DEFAULT_MAX_HOLD_SEC = 90;
    private static final String SOLVER_CP_SAT = "OR_TOOLS_CP_SAT";

    private final FastApiOptimizationClient optimizationClient;
    private final SimulationCommandService commandService;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;
    private final HoldingEventRepository holdingRepository;
    private final TransitDashboardWebSocketHandler webSocketHandler;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public DispatchController(
            FastApiOptimizationClient optimizationClient,
            SimulationCommandService commandService,
            OperatorActionAuditService auditService,
            AuthContextService authContext,
            HoldingEventRepository holdingRepository,
            TransitDashboardWebSocketHandler webSocketHandler) {
        this.optimizationClient = optimizationClient;
        this.commandService = commandService;
        this.auditService = auditService;
        this.authContext = authContext;
        this.holdingRepository = holdingRepository;
        this.webSocketHandler = webSocketHandler;
    }

    /** Per-bus solver input, normalized from request or snapshot bus frames. */
    private static final class BusInput {
        final String busId;
        final String fleetCode;
        final String routeId;
        final String direction;
        final int scheduledHeadwaySec;
        final int currentHeadwaySec;
        final int scheduledArrivalSec;
        final int estimatedArrivalSec;
        final int passengerLoad;
        final int waitingPassengers;
        final int maxHoldSec;
        final String nextStopId;
        final String nextStopName;

        BusInput(String busId, String fleetCode, String routeId, String direction,
                int scheduledHeadwaySec, int currentHeadwaySec, int scheduledArrivalSec,
                int estimatedArrivalSec, int passengerLoad, int waitingPassengers,
                int maxHoldSec, String nextStopId, String nextStopName) {
            this.busId = busId;
            this.fleetCode = fleetCode;
            this.routeId = routeId;
            this.direction = direction;
            this.scheduledHeadwaySec = scheduledHeadwaySec;
            this.currentHeadwaySec = currentHeadwaySec;
            this.scheduledArrivalSec = scheduledArrivalSec;
            this.estimatedArrivalSec = estimatedArrivalSec;
            this.passengerLoad = passengerLoad;
            this.waitingPassengers = waitingPassengers;
            this.maxHoldSec = maxHoldSec;
            this.nextStopId = nextStopId;
            this.nextStopName = nextStopName;
        }
    }

    private static final class CorridorRequest {
        final String routeId;
        final String direction;
        final int maxHoldSec;
        final Integer scheduledHeadwaySec;
        final long simTimeSec;
        final boolean applyOnFallback;
        final List<BusInput> requestBuses;

        CorridorRequest(String routeId, String direction, int maxHoldSec, Integer scheduledHeadwaySec,
                long simTimeSec, boolean applyOnFallback, List<BusInput> requestBuses) {
            this.routeId = routeId;
            this.direction = direction;
            this.maxHoldSec = maxHoldSec;
            this.scheduledHeadwaySec = scheduledHeadwaySec;
            this.simTimeSec = simTimeSec;
            this.applyOnFallback = applyOnFallback;
            this.requestBuses = requestBuses;
        }
    }

    private static final class CorridorSolve {
        final String routeId;
        final String direction;
        final JsonNode result;
        final boolean degraded;
        final List<BusInput> fleet;
        final List<ObjectNode> decisions = new ArrayList<>();
        final Map<String, BusInput> busesById = new HashMap<>();

        CorridorSolve(String routeId, String direction, JsonNode result, boolean degraded,
                List<BusInput> fleet) {
            this.routeId = routeId;
            this.direction = direction;
            this.result = result;
            this.degraded = degraded;
            this.fleet = fleet;
        }
    }

    @PostMapping("/dispatch/optimize")
    public ResponseEntity<?> optimizeCorridorHoldings(@RequestBody JsonNode requestPayload) {
        OperatorPrincipal operator = authContext.require();
        JsonNode body = requestPayload == null ? objectMapper.createObjectNode() : requestPayload;
        boolean shouldApply = body.path("apply").asBoolean(false);
        if (shouldApply && !canApplyHolds(operator.getRole())) {
            auditService.recordDenied(operator, OperatorActionNames.CPSAT_OPTIMIZE_APPLY,
                    ENDPOINT, "apply mode requires role ADMIN or DISPATCHER");
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of(
                    "error", "forbidden",
                    "status", 403,
                    "message", "insufficient_role",
                    "uid", operator.getUid()));
        }

        CorridorRequest context = parseCorridorRequest(body);
        if (context == null) {
            return ResponseEntity.badRequest().body(Map.of(
                    "error", "invalid_request",
                    "status", 400,
                    "message", "corridor context is required: supply routeId and direction "
                            + "(or corridorId 'ROUTE:DIRECTION'), or bus inputs / live telemetry "
                            + "carrying route and direction"));
        }

        List<BusInput> buses = context.requestBuses;
        long simTimeSec = context.simTimeSec;
        if (buses.isEmpty()) {
            buses = busesFromLiveSnapshot();
            if (simTimeSec <= 0) {
                simTimeSec = latestSnapshotSimTimeSec();
            }
        }
        Map<String, List<BusInput>> corridors = groupCorridors(buses, context.routeId, context.direction);
        if (corridors.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of(
                    "error", "invalid_request",
                    "status", 400,
                    "message", "no buses resolve for the requested corridor; supply direction "
                            + "with routeId or ensure live telemetry carries route and direction"));
        }

        List<CorridorSolve> solves = new ArrayList<>();
        for (Map.Entry<String, List<BusInput>> entry : corridors.entrySet()) {
            String[] corridor = entry.getKey().split("::", 2);
            List<BusInput> fleet = entry.getValue();
            JsonNode mlResult = optimizationClient.requestHoldingOptimization(
                    buildHoldingRequest(corridor[0], corridor[1], fleet, context));
            solves.add(new CorridorSolve(corridor[0], corridor[1], mlResult, isDegraded(mlResult), fleet));
        }

        ObjectNode response = mergeSolverResponses(solves);
        ArrayNode decisions = response.putArray("decisions");
        for (CorridorSolve solve : solves) {
            appendCorridorDecisions(solve, decisions);
        }

        boolean anyDegraded = solves.stream().anyMatch(solve -> solve.degraded);
        boolean applyBlockedByFallback = shouldApply && anyDegraded && !context.applyOnFallback;
        int appliedCount = 0;
        List<String> anchorStopIds = new ArrayList<>();
        if (shouldApply && !applyBlockedByFallback) {
            for (CorridorSolve solve : solves) {
                for (ObjectNode decision : solve.decisions) {
                    int holdSec = decision.path("recommended_hold_sec").asInt(0);
                    String busId = decision.path("bus_id").asText("");
                    if (holdSec < MIN_APPLY_HOLD_SEC || busId.isBlank()) {
                        continue;
                    }
                    String targetStopId = decision.path("target_stop_id").asText("");
                    if (targetStopId.isBlank()) {
                        BusInput bus = solve.busesById.get(busId);
                        targetStopId = bus != null && bus.nextStopId != null ? bus.nextStopId : "";
                    }
                    try {
                        dispatchHoldCommand(solve, decision, busId, holdSec, targetStopId);
                        persistHoldingEvent(solve, decision, operator, busId, targetStopId, holdSec, simTimeSec);
                        decision.put("applied", true);
                        appliedCount++;
                        if (!targetStopId.isBlank()) {
                            anchorStopIds.add(targetStopId);
                        }
                    } catch (RuntimeException mqttFailure) {
                        log.warn("Hold command dispatch failed for bus {}: {}", busId, mqttFailure.getMessage());
                        decision.put("applied", false);
                        decision.put("dispatchError", mqttFailure.getMessage());
                    }
                }
            }
        }
        if (shouldApply) {
            Map<String, Object> auditDetails = new LinkedHashMap<>();
            auditDetails.put("appliedDecisions", appliedCount);
            auditDetails.put("dispatchedCommandCount", appliedCount);
            auditDetails.put("corridorsSolved", solves.size());
            auditDetails.put("anchorStopIds", String.join(",", anchorStopIds));
            auditDetails.put("fallbackBlocked", applyBlockedByFallback);
            auditService.recordAuthorized(operator, OperatorActionNames.CPSAT_OPTIMIZE_APPLY,
                    targetId(body), ENDPOINT, auditDetails);
        }

        response.put("mode", shouldApply ? "APPLY" : "PREVIEW");
        response.put("applied", shouldApply && !applyBlockedByFallback && appliedCount > 0);
        response.put("appliedCount", appliedCount);
        response.put("dispatchedCommandCount", appliedCount);
        if (applyBlockedByFallback) {
            response.put("applyBlockedReason", "solver_fallback_requires_explicit_opt_in");
            response.put("applyOptInFlag", "forceApplyFallback");
        }
        return ResponseEntity.ok(response);
    }

    // ------------------------------------------------------------- request parsing

    private CorridorRequest parseCorridorRequest(JsonNode body) {
        String routeId = text(body, "routeId", "route_id");
        String direction = normalizeDirection(text(body, "direction"));
        String corridorId = text(body, "corridorId", "corridor_id");
        if (routeId.isBlank() && direction == null && !corridorId.isBlank()) {
            String[] parts = corridorId.split(":", 2);
            routeId = parts[0];
            if (parts.length == 2) {
                String parsedDirection = normalizeDirection(parts[1]);
                if (parsedDirection == null) {
                    return null;
                }
                direction = parsedDirection;
            }
        }
        String rawDirection = text(body, "direction");
        if (rawDirection != null && !rawDirection.isBlank() && direction == null) {
            return null;
        }
        List<BusInput> requestBuses = new ArrayList<>();
        JsonNode busesNode = body.path("buses");
        boolean routeIdProvidedInBody = !routeId.isBlank();
        String firstBusRouteId = "";
        String firstBusDirection = null;
        for (JsonNode busNode : busesNode.isArray() ? busesNode : List.<JsonNode>of()) {
            BusInput bus = busInputFromRequestNode(busNode, routeId, direction);
            if (bus != null) {
                requestBuses.add(bus);
                if (firstBusRouteId.isBlank()) {
                    firstBusRouteId = bus.routeId;
                    firstBusDirection = bus.direction;
                }
            }
        }
        if (!routeIdProvidedInBody && !firstBusRouteId.isBlank()) {
            final String inferredRouteId = firstBusRouteId;
            final String inferredDirection = firstBusDirection;
            // Single-corridor inference: with no body route scope, bus inputs
            // may pin one corridor. When they span more than one corridor the
            // request is network-wide instead, so every corridor direction
            // keeps solving separately rather than collapsing onto the first
            // bus's direction.
            boolean singleCorridor = requestBuses.stream()
                    .allMatch(bus -> bus.routeId.equals(inferredRouteId)
                            && bus.direction.equals(inferredDirection));
            if (singleCorridor) {
                routeId = inferredRouteId;
                direction = direction == null ? inferredDirection : direction;
            } else {
                routeId = "ALL";
            }
        }
        // 'ALL' keeps the Preview Runtime's network-wide scope: corridors are
        // then derived from request buses or the latest telemetry snapshot.
        boolean explicitCorridor = !routeId.isBlank() && !"ALL".equalsIgnoreCase(routeId) && direction != null;
        boolean allScope = "ALL".equalsIgnoreCase(routeId);
        boolean hasCorridorContext = explicitCorridor || allScope || !requestBuses.isEmpty();
        if (!hasCorridorContext) {
            return null;
        }
        int maxHoldSec = clamp(intOr(body, 90, "maxHoldSec", "max_hold_sec"), 10, DEFAULT_MAX_HOLD_SEC);
        Integer scheduledHeadwaySec = optionalInt(body, "scheduledHeadwaySec", "scheduled_headway_sec");
        long simTimeSec = body.path("simTimeSec").asLong(body.path("sim_time_sec").asLong(0L));
        // forceApplyFallback is the documented opt-in; applyOnFallback is kept
        // as a legacy alias so older console builds keep working.
        boolean forceApplyFallback = readBooleanFlag(body,
                "forceApplyFallback", "force_apply_fallback", "applyOnFallback", "apply_on_fallback");
        return new CorridorRequest(routeId, direction, maxHoldSec, scheduledHeadwaySec,
                simTimeSec, forceApplyFallback, requestBuses);
    }

    private BusInput busInputFromRequestNode(JsonNode bus, String requestRouteId, String requestDirection) {
        String busId = text(bus, "bus_id", "busId");
        String routeId = firstNonBlank(text(bus, "route_id", "routeId"), requestRouteId);
        String direction = normalizeDirection(text(bus, "direction"));
        if (direction == null) {
            direction = requestDirection;
        }
        if (busId.isBlank() || routeId.isBlank() || direction == null) {
            return null;
        }
        return toBusInput(bus, busId, routeId, direction, null, null);
    }

    private BusInput toBusInput(JsonNode bus, String busId, String routeId, String direction,
            JsonNode routeNode, JsonNode nextStopNode) {
        Integer requestedHeadway = optionalInt(bus, "scheduled_headway_sec", "scheduledHeadwaySec");
        int routeHeadway = routeNode != null
                ? routeNode.path("scheduledHeadwaySec").asInt(DEFAULT_SCHEDULED_HEADWAY_SEC)
                : DEFAULT_SCHEDULED_HEADWAY_SEC;
        int scheduledHeadwaySec = requestedHeadway != null ? requestedHeadway
                : bus.path("scheduledHeadwaySec").asInt(routeHeadway);
        int estimatedArrivalSec = bus.path("predictions").path("nextStopEtaSec").asInt(
                intOr(bus, 0, "estimated_arrival_sec", "estimatedArrivalSec", "nextStopEtaSec"));
        int scheduledArrivalSec = bus.path("predictions").path("nextStopScheduledEtaSec").asInt(
                intOr(bus, estimatedArrivalSec, "scheduled_arrival_sec", "scheduledArrivalSec",
                        "nextStopScheduledEtaSec"));
        int currentHeadwaySec = intOr(bus, scheduledHeadwaySec, "current_headway_sec", "currentHeadwaySec",
                "forward_headway_sec", "forwardHeadwaySec");
        int passengerLoad = intOr(bus, 20, "passenger_load", "passengerLoad");
        int waitingPassengers = nextStopNode != null
                ? nextStopNode.path("waitingPassengers").asInt(15)
                : intOr(bus, 15, "waiting_passengers", "waitingPassengers");
        int maxHoldSec = clamp(intOr(bus, DEFAULT_MAX_HOLD_SEC, "max_hold_sec", "maxHoldSec"), 10, 240);
        String nextStopId = firstNonBlank(text(bus, "next_stop_id", "nextStopId"),
                nextStopNode != null ? nextStopNode.path("stopId").asText("") : "");
        String nextStopName = firstNonBlank(text(bus, "next_stop_name", "nextStopName"),
                nextStopNode != null ? nextStopNode.path("stopName").asText("") : "");
        return new BusInput(busId, text(bus, "fleet_code", "fleetCode"), routeId, direction,
                scheduledHeadwaySec, currentHeadwaySec, scheduledArrivalSec, estimatedArrivalSec,
                passengerLoad, waitingPassengers, maxHoldSec, nextStopId, nextStopName);
    }

    private List<BusInput> busesFromLiveSnapshot() {
        String raw = webSocketHandler.getLatestRawSnapshotJson();
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        try {
            JsonNode root = objectMapper.readTree(raw);
            JsonNode snapshot = root.has("type") && root.has("payload") ? root.path("payload") : root;
            Map<String, JsonNode> routesByRouteId = new HashMap<>();
            JsonNode routesNode = snapshot.path("routes");
            if (routesNode.isArray()) {
                for (JsonNode route : routesNode) {
                    routesByRouteId.put(route.path("routeId").asText(""), route);
                }
            }
            JsonNode busesNode = snapshot.path("buses");
            List<BusInput> buses = new ArrayList<>();
            if (busesNode.isArray()) {
                for (JsonNode bus : busesNode) {
                    String routeId = bus.path("routeId").asText("");
                    if (routeId.isBlank()) {
                        continue;
                    }
                    JsonNode routeNode = routesByRouteId.get(routeId);
                    JsonNode stops = routeNode != null ? routeNode.path("stops") : null;
                    JsonNode nextStopNode = stops != null && stops.isArray() && stops.size() > 0
                            ? stops.get(Math.min(stops.size() - 1,
                                    Math.max(0, bus.path("nextStopIndex").asInt(0))))
                            : null;
                    String direction = normalizeDirection(bus.path("direction").asText("OUTBOUND"));
                    buses.add(toBusInput(bus, bus.path("busId").asText(""), routeId, direction,
                            routeNode, nextStopNode));
                }
            }
            return buses;
        } catch (Exception ex) {
            log.warn("Failed to derive corridor buses from the latest telemetry snapshot: {}", ex.getMessage());
            return List.of();
        }
    }

    private long latestSnapshotSimTimeSec() {
        String raw = webSocketHandler.getLatestRawSnapshotJson();
        if (raw == null || raw.isBlank()) {
            return 0L;
        }
        try {
            JsonNode root = objectMapper.readTree(raw);
            JsonNode snapshot = root.has("type") && root.has("payload") ? root.path("payload") : root;
            return snapshot.path("config").path("simTimeSec").asLong(0L);
        } catch (Exception ex) {
            return 0L;
        }
    }

    private Map<String, List<BusInput>> groupCorridors(List<BusInput> buses, String routeId, String direction) {
        Map<String, List<BusInput>> corridors = new TreeMap<>();
        for (BusInput bus : buses) {
            boolean routeMatches = routeId == null || routeId.isBlank() || "ALL".equalsIgnoreCase(routeId)
                    || routeId.equals(bus.routeId);
            boolean directionMatches = direction == null || direction.equals(bus.direction);
            if (routeMatches && directionMatches) {
                corridors.computeIfAbsent(bus.routeId + "::" + bus.direction, key -> new ArrayList<>()).add(bus);
            }
        }
        return corridors;
    }

    // ------------------------------------------------------------ ML service calls

    private Map<String, Object> buildHoldingRequest(String routeId, String direction,
            List<BusInput> fleet, CorridorRequest context) {
        int corridorHeadway = context.scheduledHeadwaySec != null ? context.scheduledHeadwaySec
                : fleet.stream().findFirst().map(bus -> bus.scheduledHeadwaySec)
                        .orElse(DEFAULT_SCHEDULED_HEADWAY_SEC);
        List<Map<String, Object>> busPayloads = new ArrayList<>(fleet.size());
        for (BusInput bus : fleet) {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("bus_id", bus.busId);
            payload.put("route_id", bus.routeId);
            payload.put("scheduled_headway_sec", bus.scheduledHeadwaySec);
            payload.put("current_headway_sec", bus.currentHeadwaySec);
            payload.put("scheduled_arrival_sec", bus.scheduledArrivalSec);
            payload.put("estimated_arrival_sec", bus.estimatedArrivalSec);
            payload.put("passenger_load", bus.passengerLoad);
            payload.put("waiting_passengers", bus.waitingPassengers);
            payload.put("max_hold_sec", Math.min(bus.maxHoldSec, context.maxHoldSec));
            payload.put("min_headway_sec", DEFAULT_MIN_HEADWAY_SEC);
            payload.put("next_stop_id", bus.nextStopId);
            payload.put("next_stop_name", bus.nextStopName);
            busPayloads.add(payload);
        }
        Map<String, Object> request = new LinkedHashMap<>();
        request.put("corridor_id", routeId + ":" + direction);
        request.put("scheduled_headway_sec", corridorHeadway);
        request.put("buses", busPayloads);
        return request;
    }

    private static boolean isDegraded(JsonNode result) {
        String solver = result.path("solver").asText("");
        String status = result.path("status").asText("");
        JsonNode provenance = result.path("provenance");
        return "FALLBACK".equalsIgnoreCase(status)
                || !SOLVER_CP_SAT.equals(solver)
                || (provenance.isObject() && provenance.path("fallback").asBoolean(false));
    }

    private ObjectNode mergeSolverResponses(List<CorridorSolve> solves) {
        ObjectNode response = objectMapper.createObjectNode();
        String mergedSolver = SOLVER_CP_SAT;
        String mergedStatus = "OPTIMIZED";
        double solverTimeMs = 0.0;
        boolean anyFallbackStatus = false;
        for (CorridorSolve solve : solves) {
            String solver = solve.result.path("solver").asText(SOLVER_CP_SAT);
            String status = solve.result.path("status").asText("OPTIMIZED");
            if (!SOLVER_CP_SAT.equals(solver)) {
                mergedSolver = solver;
            }
            if (!"OPTIMIZED".equalsIgnoreCase(status)) {
                mergedStatus = status;
            }
            if ("FALLBACK".equalsIgnoreCase(status)) {
                anyFallbackStatus = true;
            }
            solverTimeMs += solve.result.path("solver_time_ms").asDouble(0.0);
        }
        response.put("status", anyFallbackStatus ? "FALLBACK" : mergedStatus);
        response.put("solver", mergedSolver);
        response.put("solver_time_ms", Math.round(solverTimeMs * 100.0) / 100.0);
        response.put("corridors_solved", solves.size());
        if (solves.size() == 1) {
            response.put("corridor_id", solves.get(0).routeId + ":" + solves.get(0).direction);
        }
        // Solver provenance forwards unmodified (Requirement 11.3): the single
        // corridor's provenance node is copied verbatim, and multi-corridor
        // solves additionally expose each corridor's untouched node.
        JsonNode firstProvenance = null;
        ObjectNode corridorProvenance = null;
        for (CorridorSolve solve : solves) {
            JsonNode provenance = solve.result.get("provenance");
            if (provenance == null || !provenance.isObject()) {
                continue;
            }
            if (firstProvenance == null) {
                firstProvenance = provenance;
            }
            if (corridorProvenance == null) {
                corridorProvenance = objectMapper.createObjectNode();
            }
            corridorProvenance.set(solve.routeId + ":" + solve.direction, provenance);
        }
        if (firstProvenance != null) {
            response.set("provenance", firstProvenance);
        }
        if (corridorProvenance != null && solves.size() > 1) {
            response.set("corridor_provenance", corridorProvenance);
        }
        // Honest degraded markers survive even when the ML Service is offline
        // and its fallback body carries no provenance block of its own.
        if (solves.stream().anyMatch(solve -> solve.degraded)) {
            response.put("fallback", true);
        } else {
            response.put("fallback", false);
        }
        JsonNode first = solves.get(0).result;
        if (first.has("error")) {
            response.set("error", first.get("error"));
        }
        return response;
    }

    private void appendCorridorDecisions(CorridorSolve solve, ArrayNode decisions) {
        for (BusInput bus : solve.fleet) {
            solve.busesById.put(bus.busId, bus);
        }
        JsonNode rawDecisions = solve.result.path("decisions");
        if (!rawDecisions.isArray()) {
            return;
        }
        List<ObjectNode> corridorDecisions = new ArrayList<>();
        for (JsonNode raw : rawDecisions) {
            if (!raw.isObject()) {
                continue;
            }
            ObjectNode decision = raw.deepCopy();
            decision.put("route_id", solve.routeId);
            decision.put("direction", solve.direction);
            BusInput bus = solve.busesById.get(decision.path("bus_id").asText(""));
            if (bus != null) {
                if (!decision.hasNonNull("fleet_code") || decision.path("fleet_code").asText("").isBlank()) {
                    decision.put("fleet_code", bus.fleetCode);
                }
                if (!decision.hasNonNull("target_stop_id") || decision.path("target_stop_id").asText("").isBlank()) {
                    decision.put("target_stop_id", bus.nextStopId == null ? "" : bus.nextStopId);
                }
                if (!decision.hasNonNull("target_stop_name") || decision.path("target_stop_name").asText("").isBlank()) {
                    decision.put("target_stop_name", bus.nextStopName == null ? "" : bus.nextStopName);
                }
            }
            decision.put("applied", false);
            corridorDecisions.add(decision);
        }
        corridorDecisions.sort((a, b) -> Integer.compare(
                a.path("target_departure_sec").asInt(0), b.path("target_departure_sec").asInt(0)));
        Integer previousDeparture = null;
        for (ObjectNode decision : corridorDecisions) {
            int departure = decision.path("target_departure_sec").asInt(0);
            int expectedHeadway;
            if (previousDeparture == null) {
                BusInput bus = solve.busesById.get(decision.path("bus_id").asText(""));
                expectedHeadway = bus != null ? bus.currentHeadwaySec : DEFAULT_SCHEDULED_HEADWAY_SEC;
            } else {
                expectedHeadway = Math.max(0, departure - previousDeparture);
            }
            decision.put("expected_post_hold_headway_sec", expectedHeadway);
            previousDeparture = departure;
            decisions.add(decision);
            solve.decisions.add(decision);
        }
    }

    private void dispatchHoldCommand(CorridorSolve solve, ObjectNode decision, String busId,
            int holdSec, String targetStopId) {
        Map<String, Object> command = new HashMap<>();
        command.put("type", "control:applyHold");
        command.put("busId", busId);
        command.put("holdSec", holdSec);
        command.put("targetStopId", targetStopId);
        command.put("routeId", solve.routeId);
        command.put("direction", solve.direction);
        command.put("origin", "CP_SAT");
        command.put("reason", decision.path("reason").asText(""));
        commandService.dispatchCommand(command);
    }

    private void persistHoldingEvent(CorridorSolve solve, ObjectNode decision, OperatorPrincipal operator,
            String busId, String targetStopId, int holdSec, long simTimeSec) {
        try {
            HoldingEventEntity event = new HoldingEventEntity();
            event.setId("CP_SAT_" + UUID.randomUUID());
            event.setSimTimeSec((int) simTimeSec);
            event.setBusId(busId);
            BusInput bus = solve.busesById.get(busId);
            event.setFleetCode(bus != null && bus.fleetCode != null ? bus.fleetCode : "");
            event.setRouteId(solve.routeId);
            event.setDirection(solve.direction);
            event.setTargetStopId(targetStopId);
            event.setStopName(decision.path("target_stop_name").asText(
                    bus != null && bus.nextStopName != null ? bus.nextStopName : ""));
            event.setHoldDurationSec(holdSec);
            event.setPolicyMode("CP_SAT");
            event.setReason(decision.path("reason").asText(""));
            event.setActorUid(operator.getUid());
            event.setAppliedAt(Instant.now());
            holdingRepository.save(event);
        } catch (RuntimeException failure) {
            log.warn("Failed to persist CP_SAT holding event for bus {}: {}", busId, failure.getMessage());
        }
    }

    // -------------------------------------------------------------------- helpers

    private static boolean canApplyHolds(OperatorRole role) {
        return role == OperatorRole.ADMIN || role == OperatorRole.DISPATCHER;
    }

    private static String targetId(JsonNode body) {
        String routeId = text(body, "routeId", "route_id");
        return routeId != null && !routeId.isBlank() ? routeId : "ALL";
    }

    private static String text(JsonNode node, String... keys) {
        for (String key : keys) {
            JsonNode value = node.get(key);
            if (value != null && value.isTextual() && !value.asText().isBlank()) {
                return value.asText();
            }
        }
        return "";
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return "";
    }

    private static Integer optionalInt(JsonNode node, String... keys) {
        for (String key : keys) {
            JsonNode value = node.get(key);
            if (value != null && value.canConvertToInt()) {
                return value.asInt();
            }
        }
        return null;
    }

    private static int intOr(JsonNode node, int fallback, String... keys) {
        for (String key : keys) {
            JsonNode value = node.get(key);
            if (value != null && value.isNumber()) {
                return value.asInt();
            }
        }
        return fallback;
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(Math.max(min, max), value));
    }

    private static boolean readBooleanFlag(JsonNode node, String... keys) {
        for (String key : keys) {
            JsonNode value = node.get(key);
            if (value != null && value.isBoolean()) {
                return value.asBoolean();
            }
        }
        return false;
    }

    private static String normalizeDirection(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String normalized = raw.trim().toUpperCase(Locale.ROOT);
        return "INBOUND".equals(normalized) || "OUTBOUND".equals(normalized) ? normalized : null;
    }
}

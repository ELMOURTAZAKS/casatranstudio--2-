package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.DispatchPlanEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.domain.jpa.RouteStopEntity;
import com.casabus.orchestrator.domain.jpa.StopEntity;
import com.casabus.orchestrator.domain.jpa.VehicleBlockEntity;
import com.casabus.orchestrator.repository.jpa.DispatchPlanRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.RouteStopRepository;
import com.casabus.orchestrator.repository.jpa.StopRepository;
import com.casabus.orchestrator.repository.jpa.VehicleBlockRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.service.PlanningWorkflowException;
import com.casabus.orchestrator.service.PlanningWorkflowService;
import com.casabus.orchestrator.service.SimulationCommandService;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * Planning reads, CP-SAT suggestion passthrough, and the canonical plan
 * workflow (Requirement 8.5). Workflow mutations run under the PLANNER/ADMIN
 * path guards declared in SecurityConfig and write AUTHORIZED audit entries
 * with the Preview Runtime's action-name vocabulary. Unknown route/plan ids
 * answer 404 with a JSON body; invalid phase transitions answer 409 naming
 * the plan's current status; duplicate block-bus assignments answer 400
 * naming the duplicated bus (Requirements 8.1, 8.2, 8.5).
 */
@RestController
@RequestMapping("/api/v1/planning")
public class PlanningController {

    /**
     * camelCase -> snake_case translation for the ML_Service planning schema
     * (Requirement 8.1). Already-snake_case and unknown keys pass through
     * unchanged, so the remap is an idempotent, value-preserving map copy.
     */
    private static final Map<String, String> OPTIMIZE_FIELD_REMAP;

    static {
        Map<String, String> remap = new LinkedHashMap<>();
        remap.put("oneWayCycleTimeMin", "one_way_cycle_time_min");
        remap.put("currentHeadwayMin", "current_headway_min");
        remap.put("currentLayoverMin", "current_layover_min");
        remap.put("availableFleetCount", "available_fleet_count");
        remap.put("currentFleetCount", "current_fleet_count");
        remap.put("targetHeadwayMin", "target_headway_min");
        remap.put("demandMultiplier", "demand_multiplier");
        remap.put("serviceStart", "service_start");
        remap.put("serviceEnd", "service_end");
        OPTIMIZE_FIELD_REMAP = Collections.unmodifiableMap(remap);
    }

    private final RouteRepository routeRepository;
    private final DispatchPlanRepository planRepository;
    private final VehicleBlockRepository blockRepository;
    private final RouteStopRepository routeStopRepository;
    private final StopRepository stopRepository;
    private final FastApiOptimizationClient optimizationClient;
    private final PlanningWorkflowService workflowService;
    private final SimulationCommandService commandService;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public PlanningController(
            RouteRepository routeRepository,
            DispatchPlanRepository planRepository,
            VehicleBlockRepository blockRepository,
            RouteStopRepository routeStopRepository,
            StopRepository stopRepository,
            FastApiOptimizationClient optimizationClient,
            PlanningWorkflowService workflowService,
            SimulationCommandService commandService,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.routeRepository = routeRepository;
        this.planRepository = planRepository;
        this.blockRepository = blockRepository;
        this.routeStopRepository = routeStopRepository;
        this.stopRepository = stopRepository;
        this.optimizationClient = optimizationClient;
        this.workflowService = workflowService;
        this.commandService = commandService;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    @GetMapping("/routes")
    public List<Map<String, Object>> listRoutes() {
        List<RouteEntity> routes = routeRepository.findAll();
        Map<String, DispatchPlanEntity> latestByRouteId = planRepository.findLatestPerRoute()
                .stream()
                .collect(Collectors.toMap(
                        DispatchPlanEntity::getRouteId,
                        p -> p,
                        (a, b) -> a));
        return routes.stream().map(route -> {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("route", route);
            DispatchPlanEntity plan = latestByRouteId.get(route.getRouteId());
            item.put("latestPlan", plan != null ? PlanningWorkflowService.planView(plan) : null);
            return item;
        }).toList();
    }

    @GetMapping("/routes/{routeId}")
    public ResponseEntity<Map<String, Object>> getRoutePlans(
            @PathVariable String routeId,
            @RequestParam(defaultValue = "OUTBOUND") String direction) {
        return routeRepository.findById(routeId)
                .map(route -> {
                    List<DispatchPlanEntity> plans = planRepository.findByRouteIdOrderByVersionDesc(routeId);
                    DispatchPlanEntity active = plans.isEmpty() ? null : plans.get(0);
                    List<VehicleBlockEntity> blocks = active != null
                            ? blockRepository.findByPlanId(active.getPlanId())
                            : List.of();

                    // Build ordered stop list for the requested direction
                    String normalizedDir = "INBOUND".equalsIgnoreCase(direction) ? "INBOUND" : "OUTBOUND";
                    List<RouteStopEntity> routeStops = routeStopRepository
                            .findByRouteIdAndDirectionOrderByStopSequenceAsc(routeId, normalizedDir);
                    Map<String, StopEntity> stopById = stopRepository.findAll()
                            .stream().collect(Collectors.toMap(StopEntity::getStopId, s -> s, (a, b) -> a));
                    List<Map<String, Object>> stopViews = routeStops.stream().map(rs -> {
                        StopEntity stop = stopById.get(rs.getStopId());
                        Map<String, Object> sv = new LinkedHashMap<>();
                        sv.put("stopSequence", rs.getStopSequence());
                        sv.put("stopId", rs.getStopId());
                        sv.put("stopName", stop != null ? stop.getStopName() : rs.getStopId());
                        sv.put("distanceAlongRouteMeters", rs.getDistanceAlongRouteMeters());
                        sv.put("isControlPoint", stop != null && Boolean.TRUE.equals(stop.getIsControlPoint()));
                        sv.put("arrivalRatePaxPerMin", stop != null ? stop.getArrivalRatePaxPerMin() : 0.0);
                        return sv;
                    }).toList();

                    Map<String, Object> response = new LinkedHashMap<>();
                    response.put("route", route);
                    response.put("direction", normalizedDir);
                    response.put("plans", plans);
                    response.put("blocks", blocks);
                    response.put("stops", stopViews);
                    return ResponseEntity.ok(response);
                })
                .orElse(notFound("Route not found"));
    }

    /**
     * POST /api/v1/planning/routes/{routeId}/optimize — CP-SAT suggestion passthrough.
     * camelCase planning keys are remapped to the ML_Service's snake_case
     * schema before proxying; the ML snake_case response is mirrored back into
     * the console's camelCase suggestion fields while every original ML field
     * (status, rationale, data_source, provenance, ...) passes through.
     */
    @PostMapping("/routes/{routeId}/optimize")
    public ResponseEntity<Map<String, Object>> optimizeRoutePlan(
            @PathVariable String routeId,
            @RequestBody(required = false) Map<String, Object> requestPayload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> body = requestPayload == null ? new LinkedHashMap<>() : requestPayload;
        Map<String, Object> mlPayload = remapPlanningPayload(body);
        mlPayload.putIfAbsent("route_id", routeId);
        JsonNode result = optimizationClient.requestPlanningOptimization(mlPayload);
        Map<String, Object> suggestion = suggestionView(result);
        auditService.recordAuthorized(operator, OperatorActionNames.PLANNING_OPTIMIZE, routeId,
                "/api/v1/planning/routes/" + routeId + "/optimize", Map.of("routeId", routeId));
        return ResponseEntity.ok(suggestion);
    }

    /**
     * Copies every request key unchanged except the camelCase planning keys,
     * which translate to the ML_Service snake_case vocabulary. Idempotent:
     * snake_case and unknown keys map to themselves.
     */
    static Map<String, Object> remapPlanningPayload(Map<String, Object> body) {
        Map<String, Object> out = new LinkedHashMap<>();
        body.forEach((key, value) -> out.put(OPTIMIZE_FIELD_REMAP.getOrDefault(key, key), value));
        return out;
    }

    /**
     * Builds the console suggestion view (Requirement 8.2): the ML document is
     * forwarded field-for-field, then mirrored with the four camelCase
     * suggestion keys mapped from the ML snake_case response fields.
     */
    static Map<String, Object> suggestionView(JsonNode mlResult) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (mlResult != null && mlResult.isObject()) {
            mlResult.fields().forEachRemaining(field -> out.put(field.getKey(), field.getValue()));
        }
        JsonNode result = mlResult == null ? null : mlResult;
        out.put("solver", textOr(result, "solver", "DISCRETE_PLANNING_SOLVER"));
        out.put("suggestedHeadwayMin", intOr(result, "suggested_headway_min", 0));
        out.put("suggestedLayoverMin", intOr(result, "suggested_layover_min", 0));
        JsonNode fleet = firstPresent(result, "suggested_fleet_count", "required_fleet_count");
        out.put("suggestedFleetCount", fleet == null ? 0 : fleet.asInt(0));
        if (hasText(result, "rationale")) {
            out.put("rationale", result.path("rationale").asText());
        }
        if (result != null && result.hasNonNull("utilization_pct")) {
            out.put("utilizationPct", result.path("utilization_pct").asDouble());
        }
        if (result != null && result.hasNonNull("round_trip_cycle_min")) {
            out.put("roundTripCycleMin", result.path("round_trip_cycle_min").asInt());
        }
        return out;
    }

    private static String textOr(JsonNode node, String field, String fallback) {
        return node != null && node.hasNonNull(field)
                ? node.path(field).asText() : fallback;
    }

    private static int intOr(JsonNode node, String field, int fallback) {
        return node != null && node.hasNonNull(field)
                ? node.path(field).asInt(fallback) : fallback;
    }

    private static boolean hasText(JsonNode node, String field) {
        return node != null && node.hasNonNull(field)
                && !node.path(field).asText().isBlank();
    }

    private static JsonNode firstPresent(JsonNode node, String... fields) {
        if (node == null) {
            return null;
        }
        for (String field : fields) {
            if (node.hasNonNull(field)) {
                return node.path(field);
            }
        }
        return null;
    }

    // ------------------------------------------------------- plan workflow

    /** Phase 1: save or refresh the next DRAFT plan version for the route. */
    @PostMapping("/routes/{routeId}/draft")
    public ResponseEntity<Map<String, Object>> saveScheduleDraft(
            @PathVariable String routeId,
            @RequestBody(required = false) Map<String, Object> requestPayload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> payload = workflowService.createOrUpdateDraft(
                routeId, orEmpty(requestPayload), operator.getUid());
        auditService.recordAuthorized(operator, OperatorActionNames.PLANNING_SAVE_DRAFT,
                String.valueOf(((Map<?, ?>) payload.get("plan")).get("planId")),
                "/api/v1/planning/routes/" + routeId + "/draft",
                Map.of("routeId", routeId,
                        "headwaySec", ((Map<?, ?>) payload.get("plan")).get("scheduledHeadwaySec"),
                        "targetFleetCount", ((Map<?, ?>) payload.get("plan")).get("targetFleetCount")));
        return ResponseEntity.ok(payload);
    }

    /** Phase 2: feasibility validation; DRAFT -> VALIDATED only on pass. */
    @PostMapping("/plans/{planId}/validate")
    public ResponseEntity<Map<String, Object>> validatePlan(
            @PathVariable String planId,
            @RequestBody(required = false) Map<String, Object> requestPayload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> payload = workflowService.validateDraft(planId);
        auditService.recordAuthorized(operator, OperatorActionNames.PLANNING_VALIDATE_DRAFT, planId,
                "/api/v1/planning/plans/" + planId + "/validate",
                Map.of("planId", planId,
                        "status", payload.get("planStatus"),
                        "blocksCount", ((List<?>) payload.get("blocks")).size()));
        return ResponseEntity.ok(payload);
    }

    /** Phase 3: pair physical buses with the validated plan's blocks. */
    @PutMapping("/plans/{planId}/blocks")
    public ResponseEntity<Map<String, Object>> assignBlocks(
            @PathVariable String planId,
            @RequestBody(required = false) Map<String, Object> requestPayload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> body = orEmpty(requestPayload);
        Object busIds = body.get("busIds");
        if (!(busIds instanceof List<?> ids)) {
            return badRequest("busIds array is required.");
        }
        List<String> orderedBusIds = ids.stream()
                .map(String::valueOf)
                .toList();
        Map<String, Object> payload;
        try {
            payload = workflowService.assignBlocks(planId, orderedBusIds);
        } catch (IllegalArgumentException duplicate) {
            // Requirement 8.5: duplicate bus assignments across blocks are a
            // client error naming the duplicated bus, never a 500.
            return badRequest(duplicate.getMessage());
        }
        auditService.recordAuthorized(operator, OperatorActionNames.PLANNING_ASSIGN_BLOCKS, planId,
                "/api/v1/planning/plans/" + planId + "/blocks",
                Map.of("planId", planId, "busIds", orderedBusIds));
        return ResponseEntity.ok(payload);
    }

    /** Phase 4: publish the blocked plan and synchronize live dispatch. */
    @PostMapping("/plans/{planId}/publish")
    public ResponseEntity<Map<String, Object>> publishPlan(
            @PathVariable String planId,
            @RequestBody(required = false) Map<String, Object> requestPayload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> payload = workflowService.publishPlan(planId, operator.getUid());
        Map<String, Object> command = workflowService.buildPublishSyncCommand(payload);
        commandService.dispatchCommand(command);
        auditService.recordAuthorized(operator, OperatorActionNames.PLANNING_PUBLISH_PLAN, planId,
                "/api/v1/planning/plans/" + planId + "/publish",
                Map.of("planId", planId,
                        "routeId", payload.get("routeId"),
                        "scheduledHeadwaySec", payload.get("scheduledHeadwaySec"),
                        "assignedCount", ((List<?>) payload.get("assignedBuses")).size(),
                        "retiredCount", ((List<?>) payload.get("retiredBusIds")).size()));
        return ResponseEntity.ok(payload);
    }

    // ------------------------------------------------------- error mapping

    /** Maps workflow failures onto the contract's JSON 404/409 bodies. */
    @org.springframework.web.bind.annotation.ExceptionHandler(PlanningWorkflowException.class)
    public ResponseEntity<Map<String, Object>> handleWorkflowFailure(PlanningWorkflowException failure) {
        if (failure.getKind() == PlanningWorkflowException.Kind.NOT_FOUND) {
            return notFound(failure.getMessage());
        }
        return conflict(failure.getMessage());
    }

    private static ResponseEntity<Map<String, Object>> notFound(String message) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(errorBody(404, "not_found", message));
    }

    private static ResponseEntity<Map<String, Object>> conflict(String message) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(errorBody(409, "conflict", message));
    }

    private static ResponseEntity<Map<String, Object>> badRequest(String message) {
        return ResponseEntity.badRequest().body(errorBody(400, "bad_request", message));
    }

    private static Map<String, Object> errorBody(int status, String error, String message) {
        return Map.of("error", error, "status", status, "message", message);
    }

    private static Map<String, Object> orEmpty(Map<String, Object> body) {
        return body == null ? Map.of() : body;
    }
}

package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.BusEntity;
import com.casabus.orchestrator.domain.jpa.DispatchPlanEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.jpa.VehicleBlockEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DispatchPlanRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.jpa.VehicleBlockRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.PlanningWorkflowService;
import com.casabus.orchestrator.service.SimulationCommandService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the canonical planning workflow (Requirement 8.5): the
 * draft -> validate -> blocks -> publish happy path with plan versioning and
 * the MQTT publish-sync payload, validation failure behavior that never
 * advances status, JSON 404/409/400 mapping, and the 401/403 guard matrix
 * with DENIED audit entries (Requirements 2.3, 2.4, 2.5).
 */
@WebMvcTest(controllers = PlanningController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class, PlanningWorkflowService.class})
class PlanningWorkflowSliceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private RouteRepository routeRepository;

    @MockBean
    private DispatchPlanRepository dispatchPlanRepository;

    @MockBean
    private VehicleBlockRepository vehicleBlockRepository;

    @MockBean
    private BusRepository busRepository;

    @MockBean
    private FastApiOptimizationClient optimizationClient;

    @MockBean
    private SimulationCommandService simulationCommandService;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private BusTelemetryRepository busTelemetryRepository;

    @MockBean
    private StopPassageRepository stopPassageRepository;

    @MockBean
    private MlPredictionAuditRepository mlPredictionAuditRepository;

    @MockBean
    private com.casabus.orchestrator.repository.jpa.RouteStopRepository routeStopRepository;

    @MockBean
    private com.casabus.orchestrator.repository.jpa.StopRepository stopRepository;

    private RouteEntity route;
    private final Map<String, DispatchPlanEntity> plans = new ConcurrentHashMap<>();
    private final Map<String, VehicleBlockEntity> blocks = new ConcurrentHashMap<>();
    private final List<BusEntity> buses = new ArrayList<>();

    @BeforeEach
    void setUp() {
        route = new RouteEntity();
        route.setRouteId("R1");
        route.setShortName("38");
        route.setLongName("Casablanca corridor");
        route.setColor("#123456");
        route.setScheduledHeadwaySec(600);
        route.setBaseSpeedKmh(22.0);
        route.setTotalLengthMeters(9000.0);
        route.setStopsCount(12);

        plans.put("PLAN_R1_V1", publishedPlan("PLAN_R1_V1", 1));

        buses.add(bus("BUS-1", "F-01", "R1", "IN_SERVICE", "DEP-A"));
        buses.add(bus("BUS-2", "F-02", null, "DEPOT_RESERVE", "DEP-B"));
        buses.add(bus("BUS-3", "F-03", "R1", "IN_SERVICE", "DEP-A"));
        buses.add(bus("BUS-9", "F-09", "R1", "IN_SERVICE", "DEP-A"));

        when(routeRepository.findById("R1")).thenReturn(Optional.of(route));
        when(routeRepository.findById(anyString())).thenAnswer(invocation ->
                "R1".equals(invocation.getArgument(0)) ? Optional.of(route) : Optional.empty());
        when(routeRepository.save(any(RouteEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        when(dispatchPlanRepository.findById(anyString()))
                .thenAnswer(invocation -> Optional.ofNullable(plans.get(invocation.getArgument(0))));
        when(dispatchPlanRepository.findByRouteIdOrderByVersionDesc(anyString()))
                .thenAnswer(invocation -> {
                    String routeId = invocation.getArgument(0);
                    return plans.values().stream()
                            .filter(plan -> routeId.equals(plan.getRouteId()))
                            .sorted(Comparator.comparing(DispatchPlanEntity::getVersion,
                                    Comparator.nullsLast(Comparator.reverseOrder())))
                            .toList();
                });
        when(dispatchPlanRepository.findByRouteIdAndStatus(anyString(), anyString()))
                .thenAnswer(invocation -> {
                    String routeId = invocation.getArgument(0);
                    String status = invocation.getArgument(1);
                    return plans.values().stream()
                            .filter(plan -> routeId.equals(plan.getRouteId())
                                    && status.equals(plan.getStatus()))
                            .toList();
                });
        when(dispatchPlanRepository.save(any(DispatchPlanEntity.class)))
                .thenAnswer(invocation -> {
                    DispatchPlanEntity plan = invocation.getArgument(0);
                    plans.put(plan.getPlanId(), plan);
                    return plan;
                });

        when(vehicleBlockRepository.findByPlanId(anyString()))
                .thenAnswer(invocation -> {
                    String planId = invocation.getArgument(0);
                    return blocks.values().stream()
                            .filter(block -> planId.equals(block.getPlanId()))
                            .sorted(Comparator.comparing(VehicleBlockEntity::getBlockCode,
                                    Comparator.nullsLast(Comparator.naturalOrder())))
                            .toList();
                });
        doAnswer(invocation -> {
            String planId = invocation.getArgument(0);
            blocks.values().removeIf(block -> planId.equals(block.getPlanId()));
            return null;
        }).when(vehicleBlockRepository).deleteByPlanId(anyString());
        when(vehicleBlockRepository.save(any(VehicleBlockEntity.class)))
                .thenAnswer(invocation -> {
                    VehicleBlockEntity block = invocation.getArgument(0);
                    blocks.put(block.getBlockId(), block);
                    return block;
                });
        when(vehicleBlockRepository.saveAll(any()))
                .thenAnswer(invocation -> {
                    Iterable<VehicleBlockEntity> toSave = invocation.getArgument(0);
                    List<VehicleBlockEntity> saved = new ArrayList<>();
                    toSave.forEach(block -> {
                        blocks.put(block.getBlockId(), block);
                        saved.add(block);
                    });
                    return saved;
                });

        when(busRepository.findAll()).thenReturn(buses);
        when(busRepository.save(any(BusEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        when(optimizationClient.requestPlanningOptimization(any()))
                .thenReturn(MAPPER.createObjectNode());
        when(optimizationClient.requestHoldingOptimization(any()))
                .thenReturn(MAPPER.createObjectNode());
        when(optimizationClient.triggerMlRetrain(anyBoolean()))
                .thenReturn(MAPPER.createObjectNode());
    }

    // ---------------------------------------------------------------- fixtures

    private static DispatchPlanEntity publishedPlan(String planId, int version) {
        DispatchPlanEntity plan = new DispatchPlanEntity();
        plan.setPlanId(planId);
        plan.setRouteId("R1");
        plan.setVersion(version);
        plan.setStatus("PUBLISHED");
        plan.setDefaultHeadwaySec(600);
        plan.setScheduledHeadwaySec(600);
        plan.setPeakHeadwaySec(510);
        plan.setOffpeakHeadwaySec(750);
        plan.setServiceStart("05:30");
        plan.setServiceEnd("22:30");
        plan.setLayoverMin(6);
        plan.setTargetFleetCount(3);
        plan.setMinRequiredFleet(2);
        plan.setRoundTripCycleMin(66);
        plan.setIsDefaultGtfs(true);
        plan.setNotes("Initial GTFS baseline schedule");
        plan.setUpdatedAt(Instant.now());
        return plan;
    }

    private static BusEntity bus(String busId, String fleetCode, String routeId,
            String status, String depotId) {
        BusEntity bus = new BusEntity();
        bus.setBusId(busId);
        bus.setFleetCode(fleetCode);
        bus.setPlateNumber("PL-" + busId);
        bus.setRouteId(routeId);
        bus.setDepotId(depotId);
        bus.setStatus(status);
        bus.setModel("Articulated");
        bus.setManufacturer("MAN");
        bus.setCapacity(90);
        bus.setDriverName("Driver " + busId);
        bus.setDepotName("Depot " + depotId);
        bus.setLastUpdated(Instant.now());
        return bus;
    }

    // ------------------------------------------------------------ auth helpers

    private static Jwt firebaseJwt(String uid) {
        return Jwt.withTokenValue("test-token-value")
                .header("alg", "RS256")
                .subject(uid)
                .claim("email", uid + "@casatran.ma")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .build();
    }

    private void authenticateAs(String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(firebaseJwt(uid));
    }

    private static MockHttpServletRequestBuilder postJson(String uri, Object body) throws Exception {
        return post(uri).contentType(MediaType.APPLICATION_JSON)
                .content(MAPPER.writeValueAsString(body));
    }

    private static MockHttpServletRequestBuilder postJsonAuth(String uri, Object body) throws Exception {
        return post(uri).contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer test-token-value")
                .content(MAPPER.writeValueAsString(body));
    }

    private static MockHttpServletRequestBuilder putJson(String uri, Object body) throws Exception {
        return put(uri).contentType(MediaType.APPLICATION_JSON)
                .content(MAPPER.writeValueAsString(body));
    }

    private static MockHttpServletRequestBuilder putJsonAuth(String uri, Object body) throws Exception {
        return put(uri).contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer test-token-value")
                .content(MAPPER.writeValueAsString(body));
    }

    private List<OperatorActionLogDocument> capturedAuditEntries() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository, org.mockito.Mockito.atLeastOnce()).save(captor.capture());
        return captor.getAllValues();
    }

    // ------------------------------------------------------------ happy path

    @Test
    void draftValidateBlocksPublishWorkflowProducesVersionedPublishAndMqttSync() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJsonAuth("/api/v1/planning/routes/R1/draft", Map.of(
                        "scheduledHeadwaySec", 2400,
                        "layoverMin", 6,
                        "serviceStart", "05:30",
                        "serviceEnd", "22:30",
                        "targetFleetCount", 3,
                        "notes", "evening headway relief")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.plan.planId").value("PLAN_R1_V2"))
                .andExpect(jsonPath("$.plan.routeId").value("R1"))
                .andExpect(jsonPath("$.plan.version").value(2))
                .andExpect(jsonPath("$.plan.status").value("DRAFT"))
                .andExpect(jsonPath("$.plan.scheduledHeadwaySec").value(2400))
                .andExpect(jsonPath("$.plan.layoverMin").value(6))
                .andExpect(jsonPath("$.plan.serviceStart").value("05:30"))
                .andExpect(jsonPath("$.plan.serviceEnd").value("22:30"))
                .andExpect(jsonPath("$.plan.targetFleetCount").value(3));

        DispatchPlanEntity draft = plans.get("PLAN_R1_V2");
        assertEquals("DRAFT", draft.getStatus());
        assertEquals("uid-planner", draft.getCreatedByUid());

        mockMvc.perform(postJsonAuth("/api/v1/planning/plans/PLAN_R1_V2/validate",
                        Map.of("routeId", "R1")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.planStatus").value("VALIDATED"))
                .andExpect(jsonPath("$.violations").isEmpty())
                .andExpect(jsonPath("$.tripsCount").isNumber())
                .andExpect(jsonPath("$.blocks.length()").value(3))
                .andExpect(jsonPath("$.blocks[0].blockId").value("PLAN_R1_V2_BLK_38_01"))
                .andExpect(jsonPath("$.blocks[0].busId").value("BUS-1"))
                .andExpect(jsonPath("$.blocks[0].tripsCount").isNumber());
        assertEquals("VALIDATED", plans.get("PLAN_R1_V2").getStatus());
        // Validation is a pure feasibility phase: blocks persist only on assignment.
        assertTrue(blocks.isEmpty());

        mockMvc.perform(putJsonAuth("/api/v1/planning/plans/PLAN_R1_V2/blocks", Map.of(
                        "routeId", "R1",
                        "busIds", List.of("BUS-1", "BUS-2", "BUS-3"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.planStatus").value("BLOCKED"))
                .andExpect(jsonPath("$.violations").isEmpty())
                .andExpect(jsonPath("$.blocks.length()").value(3))
                .andExpect(jsonPath("$.blocks[0].assignedBusId").value("BUS-1"))
                .andExpect(jsonPath("$.blocks[0].pullOutTime").isString())
                .andExpect(jsonPath("$.blocks[0].pullInTime").isString());
        assertEquals("BLOCKED", plans.get("PLAN_R1_V2").getStatus());
        assertEquals(3, blocks.size());

        mockMvc.perform(postJsonAuth("/api/v1/planning/plans/PLAN_R1_V2/publish",
                        Map.of("routeId", "R1")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.planId").value("PLAN_R1_V2"))
                .andExpect(jsonPath("$.status").value("PUBLISHED"))
                .andExpect(jsonPath("$.scheduledHeadwaySec").value(2400))
                .andExpect(jsonPath("$.assignedBuses.length()").value(3))
                .andExpect(jsonPath("$.assignedBuses[0].busId").value("BUS-1"))
                .andExpect(jsonPath("$.assignedBuses[0].fleetCode").value("F-01"))
                .andExpect(jsonPath("$.assignedBuses[0].capacity").value(90))
                .andExpect(jsonPath("$.retiredBusIds.length()").value(1))
                .andExpect(jsonPath("$.retiredBusIds[0]").value("BUS-9"));

        assertEquals("PUBLISHED", plans.get("PLAN_R1_V2").getStatus());
        assertEquals("uid-planner", plans.get("PLAN_R1_V2").getApprovedByUid());
        // Prior published version is deactivated by the new publication.
        assertEquals("ARCHIVED", plans.get("PLAN_R1_V1").getStatus());
        assertEquals(2400, route.getScheduledHeadwaySec());
        assertEquals("ACTIVE", blocks.values().iterator().next().getStatus());
        assertEquals("IN_SERVICE", buses.stream()
                .filter(bus -> "BUS-2".equals(bus.getBusId())).findFirst().orElseThrow().getStatus());
        assertEquals("DEPOT_RESERVE", buses.stream()
                .filter(bus -> "BUS-9".equals(bus.getBusId())).findFirst().orElseThrow().getStatus());

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        Map<String, Object> command = commandCaptor.getValue();
        assertEquals("traci:syncRouteFleet", command.get("type"));
        assertEquals("R1", command.get("routeId"));
        assertEquals("PLAN_R1_V2", command.get("planId"));
        assertEquals(2400, command.get("scheduledHeadwaySec"));
        List<?> vehicles = (List<?>) command.get("vehicles");
        assertEquals(3, vehicles.size());
        assertEquals("BUS-1", ((Map<?, ?>) vehicles.get(0)).get("busId"));
        assertEquals("F-01", ((Map<?, ?>) vehicles.get(0)).get("fleetCode"));
        List<?> retired = (List<?>) command.get("retiredBusIds");
        assertEquals(List.of("BUS-9"), retired);
        List<?> trips = (List<?>) command.get("trips");
        assertFalse(trips.isEmpty());

        List<String> auditedActions = capturedAuditEntries().stream()
                .map(OperatorActionLogDocument::getActionType)
                .toList();
        assertTrue(auditedActions.contains(OperatorActionNames.PLANNING_SAVE_DRAFT));
        assertTrue(auditedActions.contains(OperatorActionNames.PLANNING_VALIDATE_DRAFT));
        assertTrue(auditedActions.contains(OperatorActionNames.PLANNING_ASSIGN_BLOCKS));
        assertTrue(auditedActions.contains(OperatorActionNames.PLANNING_PUBLISH_PLAN));
        assertTrue(capturedAuditEntries().stream()
                .allMatch(entry -> "AUTHORIZED".equals(entry.getDetails().get("outcome"))));
    }

    @Test
    void optimizeRemapsCamelCasePayloadAndMirrorsSnakeCaseSuggestion() throws Exception {
        authenticateAs("uid-planner", "PLANNER");
        com.fasterxml.jackson.databind.JsonNode mlResult = MAPPER.readTree("""
                {"status":"OPTIMIZED","solver":"OR_TOOLS_CP_SAT","route_id":"R1",
                 "suggested_headway_min":7,"suggested_layover_min":5,
                 "suggested_fleet_count":4,"round_trip_cycle_min":24,
                 "utilization_pct":85.0,"rationale":"tuned","data_source":"MONGODB"}
                """);
        when(optimizationClient.requestPlanningOptimization(any())).thenReturn(mlResult);

        java.util.Map<String, Object> optimizeRequest = new java.util.LinkedHashMap<>();
        optimizeRequest.put("oneWayCycleTimeMin", 45);
        optimizeRequest.put("currentHeadwayMin", 8);
        optimizeRequest.put("currentLayoverMin", 6);
        optimizeRequest.put("availableFleetCount", 8);
        optimizeRequest.put("currentFleetCount", 4);
        optimizeRequest.put("targetHeadwayMin", 7);
        optimizeRequest.put("demandMultiplier", 1.2);
        optimizeRequest.put("serviceStart", "05:30");
        optimizeRequest.put("serviceEnd", "22:30");
        optimizeRequest.put("already_snake_case", "keep-me");
        optimizeRequest.put("unknownKey", 42);

        mockMvc.perform(postJsonAuth("/api/v1/planning/routes/R1/optimize", optimizeRequest))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.solver").value("OR_TOOLS_CP_SAT"))
                .andExpect(jsonPath("$.suggestedHeadwayMin").value(7))
                .andExpect(jsonPath("$.suggestedLayoverMin").value(5))
                .andExpect(jsonPath("$.suggestedFleetCount").value(4))
                .andExpect(jsonPath("$.utilizationPct").value(85.0))
                .andExpect(jsonPath("$.roundTripCycleMin").value(24))
                .andExpect(jsonPath("$.rationale").value("tuned"))
                // ML document fields still pass through untouched.
                .andExpect(jsonPath("$.status").value("OPTIMIZED"))
                .andExpect(jsonPath("$.data_source").value("MONGODB"));

        ArgumentCaptor<Object> payloadCaptor = ArgumentCaptor.forClass(Object.class);
        verify(optimizationClient).requestPlanningOptimization(payloadCaptor.capture());
        @SuppressWarnings("unchecked")
        Map<String, Object> sent = (Map<String, Object>) payloadCaptor.getValue();
        assertEquals(45, sent.get("one_way_cycle_time_min"));
        assertEquals(8, sent.get("current_headway_min"));
        assertEquals(6, sent.get("current_layover_min"));
        assertEquals(8, sent.get("available_fleet_count"));
        assertEquals(4, sent.get("current_fleet_count"));
        assertEquals(7, sent.get("target_headway_min"));
        assertEquals(1.2, ((Number) sent.get("demand_multiplier")).doubleValue(), 0.0001);
        assertEquals("05:30", sent.get("service_start"));
        assertEquals("22:30", sent.get("service_end"));
        assertEquals("keep-me", sent.get("already_snake_case"));
        assertEquals(42, sent.get("unknownKey"));
        assertEquals("R1", sent.get("route_id"));
        org.junit.jupiter.api.Assertions.assertFalse(sent.containsKey("oneWayCycleTimeMin"));
        org.junit.jupiter.api.Assertions.assertFalse(sent.containsKey("currentHeadwayMin"));
    }

    @Test
    void duplicateBusAssignmentAnswers400NamingDuplicatedBusAndPersistsNothing() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJsonAuth("/api/v1/planning/routes/R1/draft", Map.of(
                        "scheduledHeadwaySec", 2400,
                        "targetFleetCount", 3)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plan.status").value("DRAFT"));

        mockMvc.perform(postJsonAuth("/api/v1/planning/plans/PLAN_R1_V2/validate", Map.of()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.planStatus").value("VALIDATED"));

        mockMvc.perform(putJsonAuth("/api/v1/planning/plans/PLAN_R1_V2/blocks", Map.of(
                        "busIds", List.of("BUS-1", "BUS-1", "BUS-3"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("bad_request"))
                .andExpect(jsonPath("$.message").value(
                        org.hamcrest.Matchers.containsString("BUS-1")));

        assertTrue(blocks.isEmpty());
        assertEquals("VALIDATED", plans.get("PLAN_R1_V2").getStatus());
    }

    @Test
    void validationFailureReturnsViolationsAndKeepsDraftStatus() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        mockMvc.perform(postJsonAuth("/api/v1/planning/routes/R1/draft", Map.of(
                        "scheduledHeadwaySec", 480,
                        "layoverMin", 6,
                        "targetFleetCount", 2)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plan.status").value("DRAFT"));

        mockMvc.perform(postJsonAuth("/api/v1/planning/plans/PLAN_R1_V2/validate",
                        Map.of("routeId", "R1")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.planStatus").value("DRAFT"))
                .andExpect(jsonPath("$.violations.length()").value(1))
                .andExpect(jsonPath("$.violations[0].code").value("FLEET_BELOW_MIN_REQUIRED"))
                .andExpect(jsonPath("$.violations[0].message").isString());

        assertEquals("DRAFT", plans.get("PLAN_R1_V2").getStatus());
        assertTrue(blocks.isEmpty());
    }

    // ------------------------------------------------------- 404/409/400 paths

    @Test
    void unknownRouteAndPlanReferencesAnswerJson404() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJsonAuth("/api/v1/planning/routes/R404/draft", Map.of()))
                .andExpect(status().isNotFound())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("not_found"))
                .andExpect(jsonPath("$.status").value(404))
                .andExpect(jsonPath("$.message").value("Route not found"));

        mockMvc.perform(postJsonAuth("/api/v1/planning/plans/PLAN_MISSING/validate", Map.of()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("not_found"))
                .andExpect(jsonPath("$.message").value("Plan not found"));
    }

    @Test
    void invalidPhaseTransitionsAnswerJson409NamingCurrentStatus() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJsonAuth("/api/v1/planning/plans/PLAN_R1_V1/publish", Map.of("routeId", "R1")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error").value("conflict"))
                .andExpect(jsonPath("$.status").value(409))
                .andExpect(jsonPath("$.message").value("Plan status PUBLISHED cannot advance through this workflow phase."));

        mockMvc.perform(putJsonAuth("/api/v1/planning/plans/PLAN_R1_V1/blocks", Map.of(
                        "busIds", List.of("BUS-1"))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error").value("conflict"));

        mockMvc.perform(putJsonAuth("/api/v1/planning/plans/PLAN_R1_V1/blocks", Map.of("routeId", "R1")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("bad_request"))
                .andExpect(jsonPath("$.message").value("busIds array is required."));
    }

    // ----------------------------------------------------------- guard matrix

    @Test
    void anonymousPlanningMutationsAreRejectedWith401AndNoSideEffects() throws Exception {
        mockMvc.perform(postJson("/api/v1/planning/routes/R1/draft", Map.of()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(operatorActionLogRepository);
        assertTrue(plans.size() == 1);
        assertTrue(blocks.isEmpty());
    }

    @Test
    void dispatcherPlanningMutationsAreDenied403AndAuditLogged() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(postJson("/api/v1/planning/routes/R1/draft", Map.of())
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-dispatcher"));

        mockMvc.perform(postJson("/api/v1/planning/plans/PLAN_R1_V1/validate", Map.of())
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden());

        mockMvc.perform(putJson("/api/v1/planning/plans/PLAN_R1_V1/blocks", Map.of("busIds", List.of()))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden());

        mockMvc.perform(postJson("/api/v1/planning/plans/PLAN_R1_V1/publish", Map.of())
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden());

        List<OperatorActionLogDocument> entries = capturedAuditEntries();
        List<String> deniedActions = entries.stream()
                .map(OperatorActionLogDocument::getActionType)
                .toList();
        assertTrue(deniedActions.contains(OperatorActionNames.PLANNING_SAVE_DRAFT));
        assertTrue(deniedActions.contains(OperatorActionNames.PLANNING_VALIDATE_DRAFT));
        assertTrue(deniedActions.contains(OperatorActionNames.PLANNING_ASSIGN_BLOCKS));
        assertTrue(deniedActions.contains(OperatorActionNames.PLANNING_PUBLISH_PLAN));
        assertTrue(entries.stream()
                .allMatch(entry -> "DENIED".equals(entry.getDetails().get("outcome"))));
        assertTrue(entries.stream()
                .allMatch(entry -> "DISPATCHER".equals(entry.getActorRole())));
        // No workflow side effects happened for the denied dispatcher.
        assertTrue(blocks.isEmpty());
        assertEquals("PUBLISHED", plans.get("PLAN_R1_V1").getStatus());
    }
}

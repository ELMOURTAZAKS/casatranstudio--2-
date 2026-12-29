package com.casabus.orchestrator.security;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DispatchPlanRepository;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.jpa.VehicleBlockRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.service.PlanningWorkflowService;
import com.casabus.orchestrator.service.SimulationCommandService;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the method-level guards on mutating /api/v1 endpoints
 * (Requirements 2.3, 2.4, 2.5): anonymous mutations fail 401 without side
 * effects, wrong-role mutations fail 403 and write a DENIED
 * operator_action_logs entry, and correct-role mutations succeed and write an
 * AUTHORIZED entry. Guards for endpoints whose controllers arrive in later
 * tasks (GTFS import, fleet mutations) are exercised directly at the security
 * layer.
 */
@WebMvcTest(controllers = {
        com.casabus.orchestrator.controller.DispatchController.class,
        com.casabus.orchestrator.controller.MlController.class,
        com.casabus.orchestrator.controller.PlanningController.class,
        com.casabus.orchestrator.controller.SimulationCommandController.class,
        com.casabus.orchestrator.controller.TelemetryController.class})
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class, PlanningWorkflowService.class})
class MutatingEndpointRbacSliceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private SimulationRunRepository simulationRunRepository;

    @MockBean
    private HoldingEventRepository holdingEventRepository;

    @MockBean
    private BusTelemetryRepository busTelemetryRepository;

    @MockBean
    private StopPassageRepository stopPassageRepository;

    @MockBean
    private MlPredictionAuditRepository mlPredictionAuditRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private RouteRepository routeRepository;

    @MockBean
    private com.casabus.orchestrator.repository.jpa.RouteStopRepository routeStopRepository;

    @MockBean
    private com.casabus.orchestrator.repository.jpa.StopRepository stopRepository;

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
    private TransitDashboardWebSocketHandler transitDashboardWebSocketHandler;

    @MockBean
    private TelemetryIngestionService telemetryIngestionService;

    private ObjectNode holdingResultWithDecision;

    @BeforeEach
    void setUp() {
        // All shared stubs are lenient on purpose: not every test in this
        // class exercises the ML client (401/403/400 paths never reach it),
        // and strict stubbing turned that into order-dependent
        // UnnecessaryStubbing failures attributed to whichever dispatch/RBAC
        // test happened to run last.
        holdingResultWithDecision = MAPPER.createObjectNode();
        ArrayNode decisions = holdingResultWithDecision.putArray("decisions");
        ObjectNode decision = decisions.addObject();
        decision.put("bus_id", "BUS-1");
        decision.put("recommended_hold_sec", 20);
        decision.put("target_stop_id", "STOP-3");
        decision.put("target_stop_name", "Stop C");
        holdingResultWithDecision.put("status", "OPTIMIZED");
        holdingResultWithDecision.put("solver", "OR_TOOLS_CP_SAT");
        lenient().when(optimizationClient.requestHoldingOptimization(any()))
                .thenReturn(holdingResultWithDecision);
        lenient().when(optimizationClient.requestPlanningOptimization(any()))
                .thenReturn(MAPPER.createObjectNode());
        lenient().when(optimizationClient.triggerMlRetrain(anyBoolean()))
                .thenReturn(MAPPER.createObjectNode());
    }

    private static void stubOperator(UserRepository userRepository, String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        lenient().when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
    }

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
        stubOperator(userRepository, uid, role);
        lenient().when(firebaseJwtDecoder.decode(anyString())).thenReturn(firebaseJwt(uid));
    }

    private static MockHttpServletRequestBuilder postJson(String uri, String body) {
        return post(uri).contentType(MediaType.APPLICATION_JSON).content(body);
    }

    /** Valid corridor-context dispatch body (route + direction + bus inputs). */
    private static String corridorOptimizeBody(boolean apply) throws Exception {
        Map<String, Object> bus = new LinkedHashMap<>();
        bus.put("bus_id", "BUS-1");
        bus.put("route_id", "R1");
        bus.put("direction", "OUTBOUND");
        bus.put("scheduled_headway_sec", 300);
        bus.put("current_headway_sec", 90);
        bus.put("scheduled_arrival_sec", 120);
        bus.put("estimated_arrival_sec", 150);
        bus.put("passenger_load", 30);
        bus.put("waiting_passengers", 8);
        bus.put("next_stop_id", "STOP-3");
        bus.put("next_stop_name", "Stop C");
        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("routeId", "R1");
        body.put("direction", "OUTBOUND");
        body.put("maxHoldSec", 60);
        body.put("apply", apply);
        body.put("buses", List.of(bus));
        return MAPPER.writeValueAsString(body);
    }

    private OperatorActionLogDocument capturedAuditEntry() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }

    // --------------------------------------------------------------- 401 cases

    @Test
    void anonymousMlRetrainIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/ml/retrain"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));

        verifyNoInteractions(operatorActionLogRepository);
        verifyNoInteractions(optimizationClient);
    }

    @Test
    void anonymousSimulationCommandIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(postJson("/api/v1/simulation/commands", "{\"type\":\"control:setSpeed\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(operatorActionLogRepository);
        verifyNoInteractions(simulationCommandService);
    }

    @Test
    void anonymousDispatchApplyIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(postJson("/api/v1/dispatch/optimize",
                        "{\"routeId\":\"R1\",\"apply\":true}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(operatorActionLogRepository);
        verifyNoInteractions(optimizationClient);
        verifyNoInteractions(simulationCommandService);
    }

    // --------------------------------------------------------------- 403 cases

    @Test
    void dispatcherMlRetrainIsDenied403AndAuditLogged() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/ml/retrain").header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.message").value("insufficient_role"))
                .andExpect(jsonPath("$.uid").value("uid-dispatcher"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.ML_RETRAIN, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/ml/retrain", entry.getDetails().get("endpoint"));
        verify(optimizationClient, never()).triggerMlRetrain(anyBoolean());
    }

    @Test
    void plannerTelemetryRunsDeleteIsDenied403AndAuditLogged() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(delete("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.TELEMETRY_CLEAR_RUNS, entry.getActionType());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        verify(busTelemetryRepository, never()).deleteAll();
        verify(simulationRunRepository, never()).deleteAll();
    }

    @Test
    void plannerDispatchApplyIsDenied403AndAuditLogged() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJson("/api/v1/dispatch/optimize",
                        MAPPER.writeValueAsString(Map.of("routeId", "R1", "apply", true)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.CPSAT_OPTIMIZE_APPLY, entry.getActionType());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/dispatch/optimize", entry.getDetails().get("endpoint"));
        verify(optimizationClient, never()).requestHoldingOptimization(any());
        verifyNoInteractions(simulationCommandService);
    }

    @Test
    void plannerGtfsImportIsDenied403EvenThoughItsControllerIsPending() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/gtfs/import").header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.GTFS_IMPORT, entry.getActionType());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
    }

    // ------------------------------------------------------ authorized mutations

    @Test
    void plannerMlRetrainSucceedsAndWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/ml/retrain").header("Authorization", "Bearer token"))
                .andExpect(status().isOk());

        verify(optimizationClient).triggerMlRetrain(true);
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.ML_RETRAIN, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/ml/retrain", entry.getDetails().get("endpoint"));
    }

    @Test
    void adminTelemetryRunsDeleteSucceedsAndWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        mockMvc.perform(delete("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.cleared").value(true));

        verify(busTelemetryRepository).deleteAll();
        verify(holdingEventRepository).deleteAll();
        verify(simulationRunRepository).deleteAll();
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.TELEMETRY_CLEAR_RUNS, entry.getActionType());
        assertEquals("ADMIN", entry.getActorRole());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    @Test
    void dispatcherDispatchApplyDispatchesAnchoredHoldAndWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorOptimizeBody(true))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk());

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        assertEquals("control:applyHold", commandCaptor.getValue().get("type"));
        assertEquals("BUS-1", commandCaptor.getValue().get("busId"));
        assertEquals(20, commandCaptor.getValue().get("holdSec"));
        assertEquals("STOP-3", commandCaptor.getValue().get("targetStopId"));
        assertEquals("R1", commandCaptor.getValue().get("routeId"));
        assertEquals("OUTBOUND", commandCaptor.getValue().get("direction"));

        ArgumentCaptor<HoldingEventEntity> holdingCaptor =
                ArgumentCaptor.forClass(HoldingEventEntity.class);
        verify(holdingEventRepository).save(holdingCaptor.capture());
        HoldingEventEntity holdingEvent = holdingCaptor.getValue();
        assertEquals("BUS-1", holdingEvent.getBusId());
        assertEquals("R1", holdingEvent.getRouteId());
        assertEquals("OUTBOUND", holdingEvent.getDirection());
        assertEquals("STOP-3", holdingEvent.getTargetStopId());
        assertEquals(Integer.valueOf(20), holdingEvent.getHoldDurationSec());
        assertEquals("CP_SAT", holdingEvent.getPolicyMode());

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Object> mlRequestCaptor = ArgumentCaptor.forClass((Class<Object>) (Class<?>) Map.class);
        verify(optimizationClient).requestHoldingOptimization(mlRequestCaptor.capture());
        Map<?, ?> mlRequest = (Map<?, ?>) mlRequestCaptor.getValue();
        assertEquals("R1:OUTBOUND", mlRequest.get("corridor_id"));
        List<?> mlBuses = (List<?>) mlRequest.get("buses");
        assertEquals(1, mlBuses.size());
        assertEquals("STOP-3", ((Map<?, ?>) mlBuses.get(0)).get("next_stop_id"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.CPSAT_OPTIMIZE_APPLY, entry.getActionType());
        assertEquals("R1", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals(1, entry.getDetails().get("appliedDecisions"));
    }

    @Test
    void plannerDispatchPreviewSucceedsWithoutApplyAuditOrCommandDispatch() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorOptimizeBody(false))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk());

        verify(optimizationClient).requestHoldingOptimization(any());
        verifyNoInteractions(simulationCommandService);
        verify(holdingEventRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherApplyWithoutCorridorContextIsRejectedWith400JsonAndNoSideEffects() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(postJson("/api/v1/dispatch/optimize",
                        MAPPER.writeValueAsString(Map.of("apply", true)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_request"))
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.message").isNotEmpty());

        verify(optimizationClient, never()).requestHoldingOptimization(any());
        verifyNoInteractions(simulationCommandService);
        verify(holdingEventRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherApplyWithRouteButNoDirectionIsRejectedWith400Json() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(postJson("/api/v1/dispatch/optimize",
                        MAPPER.writeValueAsString(Map.of("routeId", "R1", "apply", true)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("invalid_request"));

        verify(optimizationClient, never()).requestHoldingOptimization(any());
        verifyNoInteractions(simulationCommandService);
    }

    @Test
    void dispatcherSimulationCommandSucceedsAndWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(postJson("/api/v1/simulation/commands",
                        MAPPER.writeValueAsString(Map.of("type", "control:setSpeed", "value", 9)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.dispatched").value(true));

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        assertEquals("control:setSpeed", commandCaptor.getValue().get("type"));
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.SIMULATION_COMMAND, entry.getActionType());
        assertEquals("control:setSpeed", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("control:setSpeed", entry.getDetails().get("commandType"));
    }

    @Test
    void plannerPlanningOptimizeSucceedsAndWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(postJson("/api/v1/planning/routes/R1/optimize",
                        MAPPER.writeValueAsString(Map.of("headwaySec", 300)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk());

        verify(optimizationClient).requestPlanningOptimization(any());
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.PLANNING_OPTIMIZE, entry.getActionType());
        assertEquals("R1", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    @Test
    void fleetMutationGuardAdmitsPermittedRolesTowardTheFleetController() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        // FleetController is outside this slice's controller list, so the
        // guard passes and MVC answers 404; anonymous or wrong-role requests
        // never reach this state.
        mockMvc.perform(postJson("/api/v1/fleet/buses",
                        MAPPER.writeValueAsString(Map.of("fleetCode", "BUS-9")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound());
        verify(operatorActionLogRepository, never()).save(any());
    }
}

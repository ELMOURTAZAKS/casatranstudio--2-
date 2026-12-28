package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.SimulationCommandService;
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
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the CP-SAT holding dispatch contract (Requirements 6.1,
 * 6.4, 6.5): preview mode returns enriched stop-anchored decisions without
 * dispatching or persisting anything, apply mode dispatches one anchored
 * control:applyHold per threshold-reaching decision and persists the CP_SAT
 * holding event, wrong-role apply stays a 403 with a DENIED audit entry and no
 * commands, and degraded solver responses never apply holds unless the request
 * opts in explicitly.
 */
@WebMvcTest(controllers = com.casabus.orchestrator.controller.DispatchController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class DispatchHoldingSliceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private HoldingEventRepository holdingEventRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private FastApiOptimizationClient optimizationClient;

    @MockBean
    private SimulationCommandService simulationCommandService;

    @MockBean
    private TransitDashboardWebSocketHandler transitDashboardWebSocketHandler;

    @BeforeEach
    void setUp() {
        // Lenient on purpose: individual tests override or ignore the snapshot
        // stub, and strict stubbing would turn that into order-dependent
        // UnnecessaryStubbing failures across the class.
        lenient().when(transitDashboardWebSocketHandler.getLatestRawSnapshotJson()).thenReturn(null);
    }

    // --------------------------------------------------------------- test fixtures

    private static ObjectNode cpSatResult() {
        return cpSatResult("BUS-1", 35, "STOP-3", "Stop C", 185);
    }

    /** Corridor-scoped CP-SAT result fixture for one bus of one corridor. */
    private static ObjectNode cpSatResult(String busId, int holdSec, String stopId,
            String stopName, int targetDepartureSec) {
        ObjectNode result = MAPPER.createObjectNode();
        result.put("status", "OPTIMIZED");
        result.put("solver", "OR_TOOLS_CP_SAT");
        result.put("solver_time_ms", 12.5);
        ArrayNode decisions = result.putArray("decisions");
        ObjectNode decision = decisions.addObject();
        decision.put("bus_id", busId);
        decision.put("recommended_hold_sec", holdSec);
        decision.put("target_departure_sec", targetDepartureSec);
        decision.put("target_stop_id", stopId);
        decision.put("target_stop_name", stopName);
        decision.put("reason", "Hold " + holdSec + "s at " + stopName
                + " to stagger convoy toward 300s headway.");
        ObjectNode provenance = result.putObject("provenance");
        provenance.put("solver", "OR_TOOLS_CP_SAT");
        provenance.put("status", "OPTIMAL");
        provenance.put("fallback", false);
        provenance.put("reason", "OR-Tools CP-SAT solved the model");
        return result;
    }

    private static ObjectNode fallbackResult() {
        ObjectNode result = MAPPER.createObjectNode();
        result.put("status", "FALLBACK");
        result.put("solver", "HEURISTIC_FALLBACK");
        result.put("error", "ml_service unavailable");
        ArrayNode decisions = result.putArray("decisions");
        ObjectNode decision = decisions.addObject();
        decision.put("bus_id", "BUS-1");
        decision.put("recommended_hold_sec", 45);
        decision.put("target_departure_sec", 195);
        decision.put("target_stop_id", "STOP-4");
        decision.put("target_stop_name", "Stop D");
        decision.put("reason", "Staggered fallback: hold 45s at Stop D.");
        ObjectNode provenance = result.putObject("provenance");
        provenance.put("solver", "HEURISTIC_FALLBACK");
        provenance.put("status", "FALLBACK");
        provenance.put("fallback", true);
        provenance.put("reason", "ortools CP-SAT unavailable");
        return result;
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

    /** Corridor-context request body carrying one OUTBOUND convoy bus input. */
    private static String corridorBody(boolean apply, String optInFlag) throws Exception {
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
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("routeId", "R1");
        body.put("direction", "OUTBOUND");
        body.put("maxHoldSec", 60);
        body.put("apply", apply);
        if (optInFlag != null) {
            body.put(optInFlag, true);
        }
        body.put("buses", List.of(bus));
        return MAPPER.writeValueAsString(body);
    }

    private static String corridorBody(boolean apply, boolean legacyOptIn) throws Exception {
        return corridorBody(apply, legacyOptIn ? "applyOnFallback" : null);
    }

    /**
     * Network-wide request body carrying one bus per corridor (R1 OUTBOUND and
     * R2 INBOUND) so the controller must solve two direction-isolated
     * corridors and never mix them in one solver call.
     */
    private static String multiCorridorBody(boolean apply) throws Exception {
        Map<String, Object> outbound = new LinkedHashMap<>();
        outbound.put("bus_id", "BUS-1");
        outbound.put("route_id", "R1");
        outbound.put("direction", "OUTBOUND");
        outbound.put("scheduled_headway_sec", 300);
        outbound.put("current_headway_sec", 90);
        outbound.put("estimated_arrival_sec", 150);
        outbound.put("next_stop_id", "STOP-3");
        outbound.put("next_stop_name", "Stop C");
        Map<String, Object> inbound = new LinkedHashMap<>();
        inbound.put("bus_id", "BUS-2");
        inbound.put("route_id", "R2");
        inbound.put("direction", "INBOUND");
        inbound.put("scheduled_headway_sec", 300);
        inbound.put("current_headway_sec", 240);
        inbound.put("estimated_arrival_sec", 150);
        inbound.put("next_stop_id", "STOP-9");
        inbound.put("next_stop_name", "Stop I");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("routeId", "ALL");
        body.put("apply", apply);
        body.put("buses", List.of(outbound, inbound));
        return MAPPER.writeValueAsString(body);
    }

    private OperatorActionLogDocument capturedAuditEntry() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }

    // ------------------------------------------------------------------ preview

    @Test
    void previewModeReturnsStopAnchoredDecisionsWithoutDispatchOrPersistence() throws Exception {
        authenticateAs("uid-planner", "PLANNER");
        when(optimizationClient.requestHoldingOptimization(any())).thenReturn(cpSatResult());

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorBody(false, false))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.mode").value("PREVIEW"))
                .andExpect(jsonPath("$.applied").value(false))
                .andExpect(jsonPath("$.appliedCount").value(0))
                .andExpect(jsonPath("$.dispatchedCommandCount").value(0))
                .andExpect(jsonPath("$.status").value("OPTIMIZED"))
                .andExpect(jsonPath("$.solver").value("OR_TOOLS_CP_SAT"))
                .andExpect(jsonPath("$.corridor_id").value("R1:OUTBOUND"))
                .andExpect(jsonPath("$.provenance.solver").value("OR_TOOLS_CP_SAT"))
                .andExpect(jsonPath("$.provenance.status").value("OPTIMAL"))
                .andExpect(jsonPath("$.provenance.fallback").value(false))
                .andExpect(jsonPath("$.provenance.reason").value("OR-Tools CP-SAT solved the model"))
                .andExpect(jsonPath("$.decisions[0].bus_id").value("BUS-1"))
                .andExpect(jsonPath("$.decisions[0].route_id").value("R1"))
                .andExpect(jsonPath("$.decisions[0].direction").value("OUTBOUND"))
                .andExpect(jsonPath("$.decisions[0].recommended_hold_sec").value(35))
                .andExpect(jsonPath("$.decisions[0].target_stop_id").value("STOP-3"))
                .andExpect(jsonPath("$.decisions[0].target_stop_name").value("Stop C"))
                .andExpect(jsonPath("$.decisions[0].expected_post_hold_headway_sec").value(90))
                .andExpect(jsonPath("$.decisions[0].applied").value(false));

        verifyNoInteractions(simulationCommandService);
        verify(holdingEventRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    // -------------------------------------------------------------------- apply

    @Test
    void applyModeDispatchesAnchoredCommandsAndPersistsCpSatHoldingEvents() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(optimizationClient.requestHoldingOptimization(any())).thenReturn(cpSatResult());

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorBody(true, false))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mode").value("APPLY"))
                .andExpect(jsonPath("$.applied").value(true))
                .andExpect(jsonPath("$.appliedCount").value(1))
                .andExpect(jsonPath("$.dispatchedCommandCount").value(1))
                .andExpect(jsonPath("$.decisions[0].applied").value(true));

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        assertEquals("control:applyHold", commandCaptor.getValue().get("type"));
        assertEquals("BUS-1", commandCaptor.getValue().get("busId"));
        assertEquals(35, commandCaptor.getValue().get("holdSec"));
        assertEquals("STOP-3", commandCaptor.getValue().get("targetStopId"));

        ArgumentCaptor<HoldingEventEntity> holdingCaptor =
                ArgumentCaptor.forClass(HoldingEventEntity.class);
        verify(holdingEventRepository).save(holdingCaptor.capture());
        HoldingEventEntity holdingEvent = holdingCaptor.getValue();
        assertEquals("BUS-1", holdingEvent.getBusId());
        assertEquals("R1", holdingEvent.getRouteId());
        assertEquals("OUTBOUND", holdingEvent.getDirection());
        assertEquals("STOP-3", holdingEvent.getTargetStopId());
        assertEquals(Integer.valueOf(35), holdingEvent.getHoldDurationSec());
        assertEquals("CP_SAT", holdingEvent.getPolicyMode());
        assertEquals("uid-dispatcher", holdingEvent.getActorUid());

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.CPSAT_OPTIMIZE_APPLY, entry.getActionType());
        assertEquals("R1", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals(1, entry.getDetails().get("appliedDecisions"));
        assertEquals("STOP-3", entry.getDetails().get("anchorStopIds"));
    }

    @Test
    void wrongRoleApplyIsRejected403WithDeniedAuditAndNoCommands() throws Exception {
        authenticateAs("uid-planner", "PLANNER");
        when(optimizationClient.requestHoldingOptimization(any())).thenReturn(cpSatResult());

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorBody(true, false))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.CPSAT_OPTIMIZE_APPLY, entry.getActionType());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        verify(optimizationClient, never()).requestHoldingOptimization(any());
        verifyNoInteractions(simulationCommandService);
        verify(holdingEventRepository, never()).save(any());
    }

    // ---------------------------------------------------- degraded solver handling

    @Test
    void applyModeRefusesToDispatchDegradedSolverDecisionsWithoutOptIn() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(optimizationClient.requestHoldingOptimization(any())).thenReturn(fallbackResult());

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorBody(true, false))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.applied").value(false))
                .andExpect(jsonPath("$.appliedCount").value(0))
                .andExpect(jsonPath("$.dispatchedCommandCount").value(0))
                .andExpect(jsonPath("$.applyBlockedReason")
                        .value("solver_fallback_requires_explicit_opt_in"))
                .andExpect(jsonPath("$.applyOptInFlag").value("forceApplyFallback"))
                .andExpect(jsonPath("$.solver").value("HEURISTIC_FALLBACK"))
                .andExpect(jsonPath("$.provenance.solver").value("HEURISTIC_FALLBACK"))
                .andExpect(jsonPath("$.decisions[0].bus_id").value("BUS-1"))
                .andExpect(jsonPath("$.decisions[0].applied").value(false));

        verifyNoInteractions(simulationCommandService);
        verify(holdingEventRepository, never()).save(any());
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals(0, entry.getDetails().get("appliedDecisions"));
        assertEquals(true, entry.getDetails().get("fallbackBlocked"));
    }

    @Test
    void applyModeAppliesDegradedDecisionsOnlyAfterExplicitOptIn() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(optimizationClient.requestHoldingOptimization(any())).thenReturn(fallbackResult());

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", corridorBody(true, true))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.applied").value(true))
                .andExpect(jsonPath("$.appliedCount").value(1))
                .andExpect(jsonPath("$.decisions[0].applied").value(true));

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        assertEquals("control:applyHold", commandCaptor.getValue().get("type"));
        assertEquals(45, commandCaptor.getValue().get("holdSec"));
        assertEquals("STOP-4", commandCaptor.getValue().get("targetStopId"));

        ArgumentCaptor<HoldingEventEntity> holdingCaptor =
                ArgumentCaptor.forClass(HoldingEventEntity.class);
        verify(holdingEventRepository).save(holdingCaptor.capture());
        assertEquals("CP_SAT", holdingCaptor.getValue().getPolicyMode());
        assertEquals("STOP-4", holdingCaptor.getValue().getTargetStopId());
    }

    @Test
    void applyModeAppliesDegradedDecisionsWithTheForceApplyFallbackFlag() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(optimizationClient.requestHoldingOptimization(any())).thenReturn(fallbackResult());

        mockMvc.perform(postJson("/api/v1/dispatch/optimize",
                        corridorBody(true, "forceApplyFallback"))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.applied").value(true))
                .andExpect(jsonPath("$.appliedCount").value(1))
                .andExpect(jsonPath("$.decisions[0].applied").value(true));

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        assertEquals("control:applyHold", commandCaptor.getValue().get("type"));
        assertEquals("BUS-1", commandCaptor.getValue().get("busId"));
        assertEquals("STOP-4", commandCaptor.getValue().get("targetStopId"));
        assertEquals("R1", commandCaptor.getValue().get("routeId"));
        assertEquals("OUTBOUND", commandCaptor.getValue().get("direction"));

        ArgumentCaptor<HoldingEventEntity> holdingCaptor =
                ArgumentCaptor.forClass(HoldingEventEntity.class);
        verify(holdingEventRepository).save(holdingCaptor.capture());
        assertEquals("CP_SAT", holdingCaptor.getValue().getPolicyMode());
        assertEquals("OUTBOUND", holdingCaptor.getValue().getDirection());
    }

    @Test
    void applyModeSolvesEachDirectionIsolatedCorridorSeparatelyAndAnchorsEveryCommand()
            throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        // The ML Service answers per corridor, so stub answers keyed on the
        // corridor_id the controller actually sent to /optimize/holdings.
        when(optimizationClient.requestHoldingOptimization(any())).thenAnswer(invocation -> {
            Map<?, ?> request = (Map<?, ?>) invocation.getArgument(0);
            String corridorId = String.valueOf(request.get("corridor_id"));
            if ("R1:OUTBOUND".equals(corridorId)) {
                return cpSatResult("BUS-1", 35, "STOP-3", "Stop C", 185);
            }
            return cpSatResult("BUS-2", 45, "STOP-9", "Stop I", 195);
        });

        mockMvc.perform(postJson("/api/v1/dispatch/optimize", multiCorridorBody(true))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mode").value("APPLY"))
                .andExpect(jsonPath("$.applied").value(true))
                .andExpect(jsonPath("$.appliedCount").value(2))
                .andExpect(jsonPath("$.dispatchedCommandCount").value(2))
                .andExpect(jsonPath("$.corridors_solved").value(2))
                .andExpect(jsonPath("$.decisions.length()").value(2))
                .andExpect(jsonPath("$.decisions[0].bus_id").value("BUS-1"))
                .andExpect(jsonPath("$.decisions[0].route_id").value("R1"))
                .andExpect(jsonPath("$.decisions[0].direction").value("OUTBOUND"))
                .andExpect(jsonPath("$.decisions[0].target_stop_id").value("STOP-3"))
                .andExpect(jsonPath("$.decisions[0].target_stop_name").value("Stop C"))
                .andExpect(jsonPath("$.decisions[0].recommended_hold_sec").value(35))
                .andExpect(jsonPath("$.decisions[0].expected_post_hold_headway_sec").value(90))
                .andExpect(jsonPath("$.decisions[1].bus_id").value("BUS-2"))
                .andExpect(jsonPath("$.decisions[1].route_id").value("R2"))
                .andExpect(jsonPath("$.decisions[1].direction").value("INBOUND"))
                .andExpect(jsonPath("$.decisions[1].target_stop_id").value("STOP-9"))
                .andExpect(jsonPath("$.decisions[1].recommended_hold_sec").value(45))
                .andExpect(jsonPath("$.decisions[1].expected_post_hold_headway_sec").value(240));

        ArgumentCaptor<Map<String, Object>> requestCaptor = ArgumentCaptor.forClass(Map.class);
        verify(optimizationClient, times(2)).requestHoldingOptimization(requestCaptor.capture());
        List<Map<String, Object>> mlRequests = requestCaptor.getAllValues();
        assertEquals(2, mlRequests.size());
        assertEquals("R1:OUTBOUND", mlRequests.get(0).get("corridor_id"));
        assertEquals("R2:INBOUND", mlRequests.get(1).get("corridor_id"));
        for (Map<String, Object> request : mlRequests) {
            List<?> buses = (List<?>) request.get("buses");
            assertEquals(1, buses.size());
        }

        ArgumentCaptor<Map<String, Object>> commandCaptor = ArgumentCaptor.forClass(Map.class);
        verify(simulationCommandService, times(2)).dispatchCommand(commandCaptor.capture());
        List<Map<String, Object>> commands = commandCaptor.getAllValues();
        assertEquals(2, commands.size());
        for (Map<String, Object> command : commands) {
            assertEquals("control:applyHold", command.get("type"));
            assertEquals("CP_SAT", command.get("origin"));
            if ("BUS-1".equals(command.get("busId"))) {
                assertEquals(35, command.get("holdSec"));
                assertEquals("STOP-3", command.get("targetStopId"));
                assertEquals("R1", command.get("routeId"));
                assertEquals("OUTBOUND", command.get("direction"));
            } else {
                assertEquals("BUS-2", command.get("busId"));
                assertEquals(45, command.get("holdSec"));
                assertEquals("STOP-9", command.get("targetStopId"));
                assertEquals("R2", command.get("routeId"));
                assertEquals("INBOUND", command.get("direction"));
            }
        }

        ArgumentCaptor<HoldingEventEntity> holdingCaptor =
                ArgumentCaptor.forClass(HoldingEventEntity.class);
        verify(holdingEventRepository, times(2)).save(holdingCaptor.capture());
        List<HoldingEventEntity> events = holdingCaptor.getAllValues();
        assertEquals(2, events.size());
        for (HoldingEventEntity event : events) {
            assertEquals("CP_SAT", event.getPolicyMode());
            if ("BUS-1".equals(event.getBusId())) {
                assertEquals("R1", event.getRouteId());
                assertEquals("OUTBOUND", event.getDirection());
                assertEquals("STOP-3", event.getTargetStopId());
                assertEquals(Integer.valueOf(35), event.getHoldDurationSec());
            } else {
                assertEquals("BUS-2", event.getBusId());
                assertEquals("R2", event.getRouteId());
                assertEquals("INBOUND", event.getDirection());
                assertEquals("STOP-9", event.getTargetStopId());
                assertEquals(Integer.valueOf(45), event.getHoldDurationSec());
            }
            assertEquals("uid-dispatcher", event.getActorUid());
        }

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.CPSAT_OPTIMIZE_APPLY, entry.getActionType());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals(2, entry.getDetails().get("appliedDecisions"));
        assertEquals(2, entry.getDetails().get("corridorsSolved"));
        assertEquals("STOP-3,STOP-9", entry.getDetails().get("anchorStopIds"));
    }
}

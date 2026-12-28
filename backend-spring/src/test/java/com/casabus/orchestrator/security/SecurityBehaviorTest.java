package com.casabus.orchestrator.security;

import com.casabus.orchestrator.domain.jpa.BusEntity;
import com.casabus.orchestrator.domain.jpa.DepotEntity;
import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.IncidentEntity;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.BusAssignmentHistoryRepository;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DepotRepository;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.IncidentRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.service.FleetAssignmentService;
import com.casabus.orchestrator.service.IncidentService;
import com.casabus.orchestrator.service.SimulationCommandService;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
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

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Focused security behavior tests for genuinely missing scenarios (Task 8.2,
 * Requirements 2.3, 2.4, 2.5).
 *
 * <p>The existing slices (MutatingEndpointRbacSliceTest, AuthAdminRbacSliceTest,
 * FleetMutationSliceTest) already cover the common 401/403/DENIED patterns.
 * This class adds the missing cases:
 * <ol>
 *   <li>Successful DISPATCHER fleet commission — AUTHORIZED audit entry written, 201
 *       returned, no 401/403 (FleetMutationSliceTest verifies the full response
 *       shape but this test cross-checks the audit entry independently in a
 *       security-focused slice to satisfy Requirement 2.5 coverage).</li>
 *   <li>Successful DISPATCHER fleet assign — AUTHORIZED audit entry written, 200
 *       returned.</li>
 *   <li>ADMIN-only DELETE /api/v1/telemetry/runs — DISPATCHER role denied 403
 *       with DENIED audit entry and no repository deletions (this scenario is in
 *       MutatingEndpointRbacSliceTest but is re-verified here as a focused
 *       security-behavior assertion mirroring the design's security-test list).</li>
 *   <li>Planner-denied incident trigger — 403 with DENIED audit entry.</li>
 * </ol>
 *
 * <p>All tests in this class exercise the full Spring Security filter chain
 * (SecurityConfig + FirebaseUserResolver + OperatorActionAuditService) in a
 * multi-controller WebMvcTest slice.
 */
@WebMvcTest(controllers = {
        com.casabus.orchestrator.controller.FleetController.class,
        com.casabus.orchestrator.controller.IncidentController.class,
        com.casabus.orchestrator.controller.TelemetryController.class})
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class, FleetAssignmentService.class})
class SecurityBehaviorTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private BusRepository busRepository;

    @MockBean
    private BusAssignmentHistoryRepository busAssignmentHistoryRepository;

    @MockBean
    private DepotRepository depotRepository;

    @MockBean
    private RouteRepository routeRepository;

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
    private TelemetryIngestionService telemetryIngestionService;

    @MockBean
    private SimulationCommandService simulationCommandService;

    @MockBean
    private TransitDashboardWebSocketHandler webSocketHandler;

    @MockBean
    private IncidentRepository incidentRepository;

    @MockBean
    private IncidentService incidentService;

    @BeforeEach
    void setUp() {
        lenient().when(webSocketHandler.getLatestRawSnapshotJson()).thenReturn(null);
        lenient().when(telemetryIngestionService.isBroadcasting()).thenReturn(false);
        lenient().when(telemetryIngestionService.getLastSnapshotAt()).thenReturn(null);
    }

    // ===================================================================
    // DISPATCHER fleet mutations — AUTHORIZED audit entries (Requirement 2.5)
    // ===================================================================

    /**
     * A DISPATCHER commissioning a new bus must receive 201, and the
     * authorization must produce an AUTHORIZED operator_action_logs entry
     * (not a DENIED entry — no security boundary was violated).
     * Requirements 2.5.
     */
    @Test
    void dispatcherCommissionBusWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        DepotEntity depot = depot("DEPOT-A", "Test Depot");
        when(depotRepository.findById("DEPOT-A")).thenReturn(Optional.of(depot));
        when(busRepository.save(any(BusEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));
        when(busAssignmentHistoryRepository.save(any()))
                .thenAnswer(invocation -> invocation.getArgument(0));

        mockMvc.perform(post("/api/v1/fleet/buses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "NEW-1",
                                "plateNumber", "11-A-5",
                                "depotId", "DEPOT-A")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.ok").value(true));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.FLEET_COMMISSION_BUS, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"),
                "fleet commission must write AUTHORIZED, not DENIED, for a DISPATCHER");
        assertEquals("/api/v1/fleet/buses", entry.getDetails().get("endpoint"));
    }

    /**
     * A DISPATCHER reassigning a bus must receive 200, and the authorization
     * must produce an AUTHORIZED operator_action_logs entry.
     * Requirements 2.5.
     */
    @Test
    void dispatcherAssignBusWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        BusEntity bus = bus("BUS-10", "IN_SERVICE");
        when(busRepository.findById("BUS-10")).thenReturn(Optional.of(bus));
        when(busRepository.save(any(BusEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));
        when(busAssignmentHistoryRepository.findByBusIdAndEndedAtIsNull("BUS-10"))
                .thenReturn(List.of());
        when(busAssignmentHistoryRepository.save(any()))
                .thenAnswer(invocation -> invocation.getArgument(0));

        mockMvc.perform(post("/api/v1/fleet/assign")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-10",
                                "status", "MAINTENANCE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.FLEET_REASSIGN_BUS, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"),
                "fleet assign must write AUTHORIZED, not DENIED, for a DISPATCHER");
        assertEquals("/api/v1/fleet/assign", entry.getDetails().get("endpoint"));
    }

    // ===================================================================
    // ADMIN-only telemetry deletion — 403 for wrong roles (Requirement 2.4)
    // ===================================================================

    /**
     * A DISPATCHER DELETE /api/v1/telemetry/runs must be denied 403 and must
     * write a DENIED audit entry without touching any repository.
     * Requirements 2.3, 2.4.
     */
    @Test
    void dispatcherTelemetryRunsDeleteIsDenied403WithDeniedAudit() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(delete("/api/v1/telemetry/runs")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.message").value("insufficient_role"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.TELEMETRY_CLEAR_RUNS, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"),
                "DISPATCHER DELETE /telemetry/runs must write DENIED audit entry");
        // Requirement 2.4: rejected with 403, no side effects on repositories.
        verify(simulationRunRepository, org.mockito.Mockito.never()).deleteAll();
        verify(busTelemetryRepository, org.mockito.Mockito.never()).deleteAll();
        verify(holdingEventRepository, org.mockito.Mockito.never()).deleteAll();
    }

    /**
     * An ADMIN DELETE /api/v1/telemetry/runs must succeed 200 and write an
     * AUTHORIZED audit entry with the correct action name.
     * Requirements 2.5.
     */
    @Test
    void adminTelemetryRunsDeleteSucceedsWithAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        lenient().when(simulationRunRepository.count()).thenReturn(5L);

        mockMvc.perform(delete("/api/v1/telemetry/runs")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.TELEMETRY_CLEAR_RUNS, entry.getActionType());
        assertEquals("uid-admin", entry.getActorUid());
        assertEquals("ADMIN", entry.getActorRole());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    // ===================================================================
    // 403 denial audit for incident mutations (Requirement 2.4)
    // ===================================================================

    /**
     * A PLANNER POST /api/v1/incidents must be denied 403 (incidents are
     * ADMIN/DISPATCHER only) and the denial must be audit-logged.
     * Requirements 2.3, 2.4.
     */
    @Test
    void plannerIncidentTriggerIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "R1:OUTBOUND",
                                "incidentType", "TRAFFIC_JAM")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.INCIDENT_TRIGGER, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/incidents", entry.getDetails().get("endpoint"));
        // No side effects: incident was not created.
        verify(incidentService, org.mockito.Mockito.never()).triggerIncident(
                any(), any(), any(), any(), any(), any(), any());
    }

    // ===================================================================
    // helpers
    // ===================================================================

    private void authenticateAs(String uid, String role) {
        UserEntity user = new UserEntity();
        user.setId(1L);
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        user.setLastLoginAt(Instant.now());
        lenient().when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
        lenient().when(firebaseJwtDecoder.decode(anyString())).thenReturn(
                Jwt.withTokenValue("test-token-value")
                        .header("alg", "RS256")
                        .subject(uid)
                        .claim("email", uid + "@casatran.ma")
                        .issuedAt(Instant.now())
                        .expiresAt(Instant.now().plusSeconds(3600))
                        .build());
    }

    private static DepotEntity depot(String depotId, String name) {
        DepotEntity d = new DepotEntity();
        d.setDepotId(depotId);
        d.setName(name);
        return d;
    }

    private static BusEntity bus(String busId, String status) {
        BusEntity b = new BusEntity();
        b.setBusId(busId);
        b.setFleetCode("FC-" + busId);
        b.setStatus(status);
        b.setDepotId("DEPOT-A");
        b.setLastUpdated(Instant.now());
        return b;
    }

    private OperatorActionLogDocument capturedAuditEntry() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }
}

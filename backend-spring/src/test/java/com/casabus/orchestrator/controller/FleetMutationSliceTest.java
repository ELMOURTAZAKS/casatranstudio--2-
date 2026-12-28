package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.BusAssignmentHistoryEntity;
import com.casabus.orchestrator.domain.jpa.BusEntity;
import com.casabus.orchestrator.domain.jpa.DepotEntity;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.BusAssignmentHistoryRepository;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DepotRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.FleetAssignmentService;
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
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the fleet mutations and history reads owned by
 * FleetController (Requirement 1.4): preview-parity success shapes for
 * commission and assign, bus_assignment_history writes with the Preview
 * Runtime's event-type vocabulary, most-recent-first history ordering, 401
 * for anonymous mutations without side effects, and 403 with a DENIED audit
 * entry for roles outside the canonical ADMIN/DISPATCHER guard.
 */
@WebMvcTest(controllers = FleetController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class, FleetAssignmentService.class})
class FleetMutationSliceTest {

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
    private DepotRepository depotRepository;

    @MockBean
    private RouteRepository routeRepository;

    @MockBean
    private BusAssignmentHistoryRepository historyRepository;

    private BusEntity persistedBus;
    private BusAssignmentHistoryEntity openSegment;

    @BeforeEach
    void setUp() {
        DepotEntity depot = new DepotEntity();
        depot.setDepotId("DEPOT_X");
        depot.setName("Sidi Bernoussi Depot");
        when(depotRepository.findById("DEPOT_X")).thenReturn(Optional.of(depot));

        persistedBus = new BusEntity();
        persistedBus.setBusId("BUS-1");
        persistedBus.setFleetCode("RES-901");
        persistedBus.setPlateNumber("88400-D-6");
        persistedBus.setRouteId("L05");
        persistedBus.setDepotId("DEPOT_X");
        persistedBus.setStatus("IN_SERVICE");
        persistedBus.setDepotName("Sidi Bernoussi Depot");
        persistedBus.setLastUpdated(Instant.now());
        when(busRepository.findById("BUS-1")).thenReturn(Optional.of(persistedBus));
        when(busRepository.save(any(BusEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        when(routeRepository.existsById("L05")).thenReturn(true);
        when(routeRepository.existsById("L09")).thenReturn(true);

        openSegment = historySegment(7L, "BUS-1", "DISPATCH_ASSIGNMENT");
        when(historyRepository.findByBusIdAndEndedAtIsNull("BUS-1"))
                .thenReturn(List.of(openSegment));
        when(historyRepository.save(any(BusAssignmentHistoryEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));
        when(historyRepository.findTop100ByBusIdOrderByIdDesc("BUS-1"))
                .thenReturn(List.of(historySegment(12L, "BUS-1", "LINE_REASSIGNMENT"),
                        historySegment(7L, "BUS-1", "DISPATCH_ASSIGNMENT")));
    }

    private static BusAssignmentHistoryEntity historySegment(long id, String busId, String eventType) {
        BusAssignmentHistoryEntity segment = new BusAssignmentHistoryEntity();
        segment.setId(id);
        segment.setBusId(busId);
        segment.setPreviousRouteId("L05");
        segment.setRouteId("L09");
        segment.setPreviousStatus("IN_SERVICE");
        segment.setStatus("IN_SERVICE");
        segment.setEventType(eventType);
        segment.setDetails("segment " + id);
        segment.setStartedAt(Instant.now());
        return segment;
    }

    private static void stubOperator(UserRepository userRepository, String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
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
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(firebaseJwt(uid));
    }

    private OperatorActionLogDocument capturedAuditEntry() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }

    // --------------------------------------------------------------- 401 cases

    @Test
    void anonymousCommissionIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "RES-950", "plateNumber", "1-A-6", "depotId", "DEPOT_X"))))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));

        verifyNoInteractions(busRepository, historyRepository, depotRepository,
                operatorActionLogRepository);
    }

    @Test
    void anonymousAssignIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-1", "status", "MAINTENANCE"))))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(busRepository, historyRepository, operatorActionLogRepository);
    }

    @Test
    void anonymousHistoryListingIsRejectedWith401Json() throws Exception {
        mockMvc.perform(get("/api/v1/fleet/history/BUS-1"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(historyRepository);
    }

    // --------------------------------------------------------------- 403 cases

    @Test
    void plannerCommissionIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "RES-950", "plateNumber", "1-A-6", "depotId", "DEPOT_X")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.FLEET_COMMISSION_BUS, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/fleet/buses", entry.getDetails().get("endpoint"));
        verifyNoInteractions(busRepository, historyRepository, depotRepository);
    }

    @Test
    void plannerAssignIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-1", "status", "MAINTENANCE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.FLEET_REASSIGN_BUS, entry.getActionType());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/fleet/assign", entry.getDetails().get("endpoint"));
        verifyNoInteractions(busRepository, historyRepository);
    }

    // ------------------------------------------------------- commission cases

    @Test
    void dispatcherCommissionAnswers201PreviewShapeAndWritesAssignmentHistory() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "nw-1", "plateNumber", "1000-A-6",
                                "depotId", "DEPOT_X", "routeId", "L05", "status", "IN_SERVICE",
                                "capacity", 500)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.bus.busId").value("BUS_NW-1"))
                .andExpect(jsonPath("$.bus.fleetCode").value("NW-1"))
                .andExpect(jsonPath("$.bus.status").value("IN_SERVICE"))
                .andExpect(jsonPath("$.bus.routeId").value("L05"))
                .andExpect(jsonPath("$.bus.depotId").value("DEPOT_X"))
                .andExpect(jsonPath("$.bus.depotName").value("Sidi Bernoussi Depot"))
                .andExpect(jsonPath("$.bus.capacity").value(160))
                .andExpect(jsonPath("$.bus.model").value("Citaro G Hybrid"))
                .andExpect(jsonPath("$.bus.manufacturer").value("Mercedes-Benz"))
                .andExpect(jsonPath("$.bus.driverName").value("Y. El Mansouri"))
                .andExpect(jsonPath("$.bus.mileageKm").value(0.0))
                .andExpect(jsonPath("$.bus.totalTrips").value(0));

        ArgumentCaptor<BusEntity> busCaptor = ArgumentCaptor.forClass(BusEntity.class);
        verify(busRepository).save(busCaptor.capture());
        assertEquals("BUS_NW-1", busCaptor.getValue().getBusId());

        ArgumentCaptor<BusAssignmentHistoryEntity> historyCaptor =
                ArgumentCaptor.forClass(BusAssignmentHistoryEntity.class);
        verify(historyRepository).save(historyCaptor.capture());
        BusAssignmentHistoryEntity segment = historyCaptor.getValue();
        assertEquals("BUS_NW-1", segment.getBusId());
        assertEquals("FLEET_COMMISSIONED", segment.getEventType());
        assertEquals("IN_SERVICE", segment.getStatus());
        assertNull(segment.getPreviousStatus());
        assertNull(segment.getPreviousRouteId());
        assertEquals("L05", segment.getRouteId());
        assertEquals("uid-dispatcher", segment.getChangedByUid());
        assertNull(segment.getEndedAt());
        assertEquals("Commissioned new vehicle NW-1 (1000-A-6) at Sidi Bernoussi Depot",
                segment.getDetails());

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.FLEET_COMMISSION_BUS, entry.getActionType());
        assertEquals("BUS_NW-1", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("NW-1", entry.getDetails().get("fleetCode"));
        assertEquals("DEPOT_X", entry.getDetails().get("depotId"));
    }

    @Test
    void dispatcherCommissionDefaultsStatusAndClampsCapacityLikePreview() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "RES-950", "plateNumber", "2-B-6",
                                "depotId", "DEPOT_X", "status", "FLYING", "capacity", 5)))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.bus.status").value("DEPOT_RESERVE"))
                .andExpect(jsonPath("$.bus.capacity").value(40));
    }

    @Test
    void dispatcherCommissionMissingRequiredFieldsAnswers400WithoutWrites() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of("fleetCode", "RES-950")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error")
                        .value("fleetCode, plateNumber, and depotId are required."));

        verifyNoInteractions(busRepository, historyRepository);
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherCommissionUnknownDepotAnswers404WithoutWrites() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "RES-950", "plateNumber", "3-C-6",
                                "depotId", "DEPOT_MISSING")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("Depot not found"));

        verifyNoInteractions(busRepository, historyRepository);
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherCommissionUnknownRouteAnswers404WithoutWrites() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/buses").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "fleetCode", "RES-950", "plateNumber", "4-D-6",
                                "depotId", "DEPOT_X", "routeId", "NOPE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("Route not found"));

        verify(busRepository, never()).save(any());
        verify(historyRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    // ---------------------------------------------------------- assign cases

    @Test
    void dispatcherAssignClosesOpenSegmentAppendsTransitionAndAudits() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-1", "routeId", "L09",
                                "status", "MAINTENANCE", "reason", "Brake inspection")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.bus.busId").value("BUS-1"))
                .andExpect(jsonPath("$.bus.status").value("MAINTENANCE"))
                .andExpect(jsonPath("$.bus.routeId").value("L09"));

        ArgumentCaptor<BusEntity> busCaptor = ArgumentCaptor.forClass(BusEntity.class);
        verify(busRepository).save(busCaptor.capture());
        assertEquals("MAINTENANCE", busCaptor.getValue().getStatus());
        assertEquals("L09", busCaptor.getValue().getRouteId());
        assertNotNull(busCaptor.getValue().getLastUpdated());

        ArgumentCaptor<BusAssignmentHistoryEntity> historyCaptor =
                ArgumentCaptor.forClass(BusAssignmentHistoryEntity.class);
        verify(historyRepository, org.mockito.Mockito.times(2)).save(historyCaptor.capture());
        BusAssignmentHistoryEntity closed = historyCaptor.getAllValues().get(0);
        assertEquals(Long.valueOf(7L), closed.getId());
        assertNotNull(closed.getEndedAt());
        BusAssignmentHistoryEntity appended = historyCaptor.getAllValues().get(1);
        assertEquals("BUS-1", appended.getBusId());
        assertEquals("MAINTENANCE_HOLD", appended.getEventType());
        assertEquals("IN_SERVICE", appended.getPreviousStatus());
        assertEquals("MAINTENANCE", appended.getStatus());
        assertEquals("L05", appended.getPreviousRouteId());
        assertEquals("L09", appended.getRouteId());
        assertEquals("Brake inspection", appended.getDetails());
        assertEquals("uid-dispatcher", appended.getChangedByUid());
        assertNull(appended.getEndedAt());

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.FLEET_REASSIGN_BUS, entry.getActionType());
        assertEquals("BUS-1", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("MAINTENANCE", entry.getDetails().get("status"));
    }

    @Test
    void dispatcherAssignMissingStatusAnswers400WithoutWrites() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of("busId", "BUS-1")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("busId and status are required"));

        verifyNoInteractions(historyRepository);
        verify(busRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherAssignInvalidStatusAnswers400WithoutWrites() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-1", "status", "FLYING")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Invalid fleet status."));

        verifyNoInteractions(historyRepository);
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherAssignUnknownBusAnswers404WithoutWritesOrAudit() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-404", "status", "MAINTENANCE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("Bus not found"));

        verifyNoInteractions(historyRepository);
        verify(busRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherAssignUnknownRouteAnswers404WithoutPartialWrites() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/fleet/assign").contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "busId", "BUS-1", "routeId", "NOPE", "status", "MAINTENANCE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("Route not found"));

        verifyNoInteractions(historyRepository);
        verify(busRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    // ------------------------------------------------------- history listing

    @Test
    void plannerHistoryListingAnswersSegmentsMostRecentFirst() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(get("/api/v1/fleet/history/BUS-1").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$[0].id").value(12))
                .andExpect(jsonPath("$[0].eventType").value("LINE_REASSIGNMENT"))
                .andExpect(jsonPath("$[0].busId").value("BUS-1"))
                .andExpect(jsonPath("$[0].previousRouteId").value("L05"))
                .andExpect(jsonPath("$[0].routeId").value("L09"))
                .andExpect(jsonPath("$[0].previousStatus").value("IN_SERVICE"))
                .andExpect(jsonPath("$[0].status").value("IN_SERVICE"))
                .andExpect(jsonPath("$[0].details").value("segment 12"))
                .andExpect(jsonPath("$[0].startedAt").exists())
                .andExpect(jsonPath("$[1].id").value(7))
                .andExpect(jsonPath("$[1].eventType").value("DISPATCH_ASSIGNMENT"));

        verify(historyRepository).findTop100ByBusIdOrderByIdDesc("BUS-1");
    }

    @Test
    void busDetailAnswersBusHistoryAndLiveEnvelope() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/fleet/buses/BUS-1").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.bus.busId").value("BUS-1"))
                .andExpect(jsonPath("$.bus.status").value("IN_SERVICE"))
                .andExpect(jsonPath("$.history[0].id").value(12))
                .andExpect(jsonPath("$.history.length()").value(2));

        verify(historyRepository).findTop100ByBusIdOrderByIdDesc("BUS-1");
    }

    @Test
    void busDetailForUnknownBusAnswers404Json() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/fleet/buses/BUS-404").header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("Bus not found"));
    }
}

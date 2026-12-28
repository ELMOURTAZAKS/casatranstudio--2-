package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.IncidentEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.IncidentRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.RouteStopRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.IncidentService;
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

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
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
 * Slice test for IncidentController mutations (Requirement 1.4):
 *
 * <ul>
 *   <li>Anonymous requests → 401 without side effects</li>
 *   <li>PLANNER trigger/resolve → 403 with DENIED audit entry</li>
 *   <li>DISPATCHER trigger success → 201 with persisted entity, MQTT corridorIncident payload,
 *       direction and corridor fields, AUTHORIZED audit entry</li>
 *   <li>DISPATCHER resolve success → 200 with RESOLVED entity, MQTT resolveIncident payload,
 *       AUTHORIZED audit entry</li>
 *   <li>GET listing reflects created and resolved incidents</li>
 *   <li>Unknown incidentId → 404 JSON</li>
 *   <li>Duplicate resolve → 409 naming the state</li>
 *   <li>Malformed payload → 400 with no persistence</li>
 * </ul>
 */
@WebMvcTest(controllers = IncidentController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class, IncidentService.class})
class IncidentMutationSliceTest {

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
    private IncidentRepository incidentRepository;

    @MockBean
    private RouteRepository routeRepository;

    @MockBean
    private RouteStopRepository routeStopRepository;

    @MockBean
    private SimulationCommandService simulationCommandService;

    // ----------------------------------------------------------------- setup

    @BeforeEach
    void setUp() {
        when(routeRepository.existsById("R1")).thenReturn(true);
        when(routeRepository.existsById("L05")).thenReturn(true);
        when(routeRepository.findAll()).thenReturn(List.of(
                route("CAS_L09", "L09"), route("CAS_L33", "L33"), route("CAS_L05", "L05")));
        // incidentRepository.save returns whatever entity is passed in
        when(incidentRepository.save(any(IncidentEntity.class)))
                .thenAnswer(inv -> inv.getArgument(0));
    }

    private static RouteEntity route(String routeId, String shortName) {
        RouteEntity route = new RouteEntity();
        route.setRouteId(routeId);
        route.setShortName(shortName);
        route.setLongName("Casablanca " + shortName);
        route.setColor("#123456");
        route.setScheduledHeadwaySec(600);
        route.setBaseSpeedKmh(22.0);
        route.setTotalLengthMeters(9000.0);
        route.setStopsCount(8);
        return route;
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

    private static IncidentEntity activeIncident(String id) {
        IncidentEntity e = new IncidentEntity();
        e.setIncidentId(id);
        e.setCorridorId("BLVD_MOHAMMED_V");
        e.setCorridorName("Boulevard Mohammed V");
        e.setIncidentType("BLOCKAGE");
        e.setSeverity("HIGH");
        e.setSpeedScale(0.25);
        e.setStatus("ACTIVE");
        e.setRouteId("R1");
        e.setDirection("OUTBOUND");
        e.setTriggeredAt(Instant.now());
        return e;
    }

    private static IncidentEntity resolvedIncident(String id) {
        IncidentEntity e = activeIncident(id);
        e.setStatus("RESOLVED");
        e.setResolvedAt(Instant.now());
        return e;
    }

    // ----------------------------------------------------------------- 401 cases

    @Test
    void anonymousTriggerIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "BLVD_MOHAMMED_V",
                                "incidentType", "BLOCKAGE"))))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));

        verifyNoInteractions(incidentRepository, simulationCommandService,
                operatorActionLogRepository);
    }

    @Test
    void anonymousResolveIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/incidents/INC_001/resolve"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(incidentRepository, simulationCommandService,
                operatorActionLogRepository);
    }

    // ----------------------------------------------------------------- 403 cases

    @Test
    void plannerTriggerIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "BLVD_MOHAMMED_V",
                                "incidentType", "BLOCKAGE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.message").value("insufficient_role"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.INCIDENT_TRIGGER, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/incidents", entry.getDetails().get("endpoint"));
        verifyNoInteractions(incidentRepository, simulationCommandService);
    }

    @Test
    void plannerResolveIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/incidents/INC_001/resolve")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.INCIDENT_RESOLVE, entry.getActionType());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        verifyNoInteractions(incidentRepository, simulationCommandService);
    }

    // ----------------------------------------------------------------- trigger success

    @Test
    void dispatcherTriggerAnswers201WithPersistedEntityAndMqttPayload() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "BLVD_MOHAMMED_V",
                                "incidentType", "SLOWDOWN",
                                "severity", "MODERATE",
                                "routeId", "R1",
                                "direction", "OUTBOUND",
                                "corridorName", "Boulevard Mohammed V")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.incident.incidentId").isNotEmpty())
                .andExpect(jsonPath("$.incident.status").value("ACTIVE"))
                .andExpect(jsonPath("$.incident.incidentType").value("SLOWDOWN"))
                .andExpect(jsonPath("$.incident.severity").value("MODERATE"))
                .andExpect(jsonPath("$.incident.routeId").value("R1"))
                .andExpect(jsonPath("$.incident.direction").value("OUTBOUND"))
                .andExpect(jsonPath("$.incident.corridorId").value("BLVD_MOHAMMED_V"))
                .andExpect(jsonPath("$.incident.triggeredAt").exists())
                // Effect echo fields (Requirement 5.2): explicit routeId first,
                // then the corridor preset's matched CAS_L09/CAS_L33 routes.
                .andExpect(jsonPath("$.affectedRouteIds.length()").value(3))
                .andExpect(jsonPath("$.affectedRouteIds[0]").value("R1"))
                .andExpect(jsonPath("$.affectedRouteIds[1]").value("CAS_L09"))
                .andExpect(jsonPath("$.affectedRouteIds[2]").value("CAS_L33"))
                .andExpect(jsonPath("$.affectedEdgeIds").isArray())
                .andExpect(jsonPath("$.affectedEdgeIds.length()").value(org.hamcrest.Matchers.greaterThan(0)))
                .andExpect(jsonPath("$.speedScale").value(0.48));

        // Verify entity was persisted
        ArgumentCaptor<IncidentEntity> entityCaptor = ArgumentCaptor.forClass(IncidentEntity.class);
        verify(incidentRepository).save(entityCaptor.capture());
        IncidentEntity saved = entityCaptor.getValue();
        assertEquals("ACTIVE", saved.getStatus());
        assertEquals("SLOWDOWN", saved.getIncidentType());
        assertEquals("MODERATE", saved.getSeverity());
        assertEquals("R1", saved.getRouteId());
        assertEquals("OUTBOUND", saved.getDirection());
        assertEquals("BLVD_MOHAMMED_V", saved.getCorridorId());
        assertNotNull(saved.getTriggeredAt());
        // Affected route/edge effect columns are persisted as JSON arrays.
        org.junit.jupiter.api.Assertions.assertTrue(
                saved.getAffectedRouteIds().contains("CAS_L09"));
        org.junit.jupiter.api.Assertions.assertTrue(
                saved.getAffectedEdgeIds().length() > 2);

        // Verify MQTT command payload contains direction and corridor fields
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> commandCaptor =
                ArgumentCaptor.forClass((Class<Map<String, Object>>) (Class<?>) Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        Map<String, Object> cmd = commandCaptor.getValue();
        assertEquals("traci:corridorIncident", cmd.get("type"));
        assertNotNull(cmd.get("incidentId"));
        assertEquals("BLVD_MOHAMMED_V", cmd.get("corridorId"));
        assertEquals("OUTBOUND", cmd.get("direction"));
        assertEquals(0.48, (Double) cmd.get("speedScale"), 0.001);

        // Verify audit entry
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.INCIDENT_TRIGGER, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/incidents", entry.getDetails().get("endpoint"));
        assertEquals("BLVD_MOHAMMED_V", entry.getDetails().get("corridorId"));
    }

    @Test
    void adminTriggerBlockageInboundCorrectlyPersistsDirectionAndSpeedScale() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "AV_HASAN_II",
                                "incidentType", "BLOCKAGE",
                                "direction", "INBOUND",
                                "routeId", "L05")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.incident.direction").value("INBOUND"))
                .andExpect(jsonPath("$.incident.incidentType").value("BLOCKAGE"));

        ArgumentCaptor<IncidentEntity> captor = ArgumentCaptor.forClass(IncidentEntity.class);
        verify(incidentRepository).save(captor.capture());
        assertEquals("INBOUND", captor.getValue().getDirection());
        assertEquals(0.25, captor.getValue().getSpeedScale(), 0.001);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> cmdCaptor =
                ArgumentCaptor.forClass((Class<Map<String, Object>>) (Class<?>) Map.class);
        verify(simulationCommandService).dispatchCommand(cmdCaptor.capture());
        assertEquals("INBOUND", cmdCaptor.getValue().get("direction"));
    }

    @Test
    void triggerWithoutRouteIdSucceedsWhenCorridorIdProvided() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "ZERKTOUNI",
                                "incidentType", "SURGE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.incident.status").value("ACTIVE"));

        verify(incidentRepository).save(any(IncidentEntity.class));
        verify(simulationCommandService).dispatchCommand(any());
    }

    // ----------------------------------------------------------------- resolve success

    @Test
    void dispatcherResolveAnswers200WithResolvedEntityAndMqttPayload() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        IncidentEntity active = activeIncident("INC_BLVD_001");
        when(incidentRepository.findById("INC_BLVD_001")).thenReturn(Optional.of(active));

        mockMvc.perform(post("/api/v1/incidents/INC_BLVD_001/resolve")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.incident.incidentId").value("INC_BLVD_001"))
                .andExpect(jsonPath("$.incident.status").value("RESOLVED"))
                .andExpect(jsonPath("$.incident.resolvedAt").exists());

        // Verify entity state updated
        ArgumentCaptor<IncidentEntity> entityCaptor = ArgumentCaptor.forClass(IncidentEntity.class);
        verify(incidentRepository).save(entityCaptor.capture());
        assertEquals("RESOLVED", entityCaptor.getValue().getStatus());
        assertNotNull(entityCaptor.getValue().getResolvedAt());

        // Verify MQTT resolve command
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> commandCaptor =
                ArgumentCaptor.forClass((Class<Map<String, Object>>) (Class<?>) Map.class);
        verify(simulationCommandService).dispatchCommand(commandCaptor.capture());
        Map<String, Object> cmd = commandCaptor.getValue();
        assertEquals("traci:resolveIncident", cmd.get("type"));
        assertEquals("INC_BLVD_001", cmd.get("incidentId"));

        // Verify audit entry
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.INCIDENT_RESOLVE, entry.getActionType());
        assertEquals("INC_BLVD_001", entry.getTargetId());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    // ----------------------------------------------------------------- GET listing

    @Test
    void getListingReflectsCreatedAndResolvedIncidents() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        IncidentEntity active = activeIncident("INC_A");
        IncidentEntity resolved = resolvedIncident("INC_B");
        when(incidentRepository.findAllByOrderByTriggeredAtDesc())
                .thenReturn(List.of(resolved, active));

        mockMvc.perform(get("/api/v1/incidents")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.incidents.length()").value(2))
                .andExpect(jsonPath("$.incidents[0].incidentId").value("INC_B"))
                .andExpect(jsonPath("$.incidents[0].status").value("RESOLVED"))
                .andExpect(jsonPath("$.incidents[1].incidentId").value("INC_A"))
                .andExpect(jsonPath("$.incidents[1].status").value("ACTIVE"));

        verify(incidentRepository).findAllByOrderByTriggeredAtDesc();
    }

    @Test
    void listResponseCarriesTheTenCasablancaCorridorPresets() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(incidentRepository.findAllByOrderByTriggeredAtDesc()).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/incidents")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.presets").isArray())
                .andExpect(jsonPath("$.presets.length()").value(10))
                .andExpect(jsonPath("$.presets[0].id").value("BLVD_MOHAMMED_V"))
                .andExpect(jsonPath("$.presets[0].name").isNotEmpty())
                .andExpect(jsonPath("$.presets[0].defaultSeverity").value("HIGH"))
                .andExpect(jsonPath("$.presets[0].routePrefixes").isArray());
    }

    // ------------------------------------------------------- corridor preview

    @Test
    void corridorPreviewAnswersEffectFieldsWithoutPersisting() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/incidents/corridors/BLVD_MOHAMMED_V/preview")
                        .param("incidentType", "BLOCKAGE")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.corridorId").value("BLVD_MOHAMMED_V"))
                .andExpect(jsonPath("$.corridorName").isNotEmpty())
                .andExpect(jsonPath("$.affectedRouteIds.length()").value(2))
                .andExpect(jsonPath("$.affectedRouteIds[0]").value("CAS_L09"))
                .andExpect(jsonPath("$.affectedRouteIds[1]").value("CAS_L33"))
                .andExpect(jsonPath("$.affectedEdgeIds.length()").value(
                        org.hamcrest.Matchers.greaterThan(0)))
                .andExpect(jsonPath("$.speedScale").value(0.25));

        verifyNoInteractions(incidentRepository, simulationCommandService,
                operatorActionLogRepository);
    }

    @Test
    void anonymousCorridorPreviewIsRejectedWith401() throws Exception {
        mockMvc.perform(get("/api/v1/incidents/corridors/BLVD_MOHAMMED_V/preview"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(incidentRepository, simulationCommandService,
                operatorActionLogRepository);
    }

    @Test
    void corridorPreviewWithInvalidIncidentTypeAnswers400() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/incidents/corridors/BLVD_MOHAMMED_V/preview")
                        .param("incidentType", "EXPLOSION")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").isNotEmpty());

        verifyNoInteractions(incidentRepository, simulationCommandService,
                operatorActionLogRepository);
    }

    // ----------------------------------------------------------------- error cases

    @Test
    void unknownIncidentIdAnswers404Json() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(incidentRepository.findById("MISSING")).thenReturn(Optional.empty());

        mockMvc.perform(post("/api/v1/incidents/MISSING/resolve")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").isNotEmpty());

        verify(incidentRepository, never()).save(any());
        verify(simulationCommandService, never()).dispatchCommand(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void duplicateResolveAnswers409NamingState() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        IncidentEntity already = resolvedIncident("INC_ALREADY");
        when(incidentRepository.findById("INC_ALREADY")).thenReturn(Optional.of(already));

        mockMvc.perform(post("/api/v1/incidents/INC_ALREADY/resolve")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error").value(
                        org.hamcrest.Matchers.containsString("RESOLVED")));

        verify(incidentRepository, never()).save(any());
        verify(simulationCommandService, never()).dispatchCommand(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void malformedPayloadMissingCorridorIdAnswers400WithNoPersistence() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of("incidentType", "BLOCKAGE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").isNotEmpty());

        verify(incidentRepository, never()).save(any());
        verify(simulationCommandService, never()).dispatchCommand(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void malformedPayloadMissingIncidentTypeAnswers400WithNoPersistence() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of("corridorId", "ZERKTOUNI")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").isNotEmpty());

        verify(incidentRepository, never()).save(any());
        verify(simulationCommandService, never()).dispatchCommand(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void unknownRouteIdAnswers404WithNoPersistence() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(routeRepository.existsById("NOPE")).thenReturn(false);

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "ZERKTOUNI",
                                "incidentType", "BLOCKAGE",
                                "routeId", "NOPE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value(
                        org.hamcrest.Matchers.containsString("Route not found")));

        verify(incidentRepository, never()).save(any());
        verify(simulationCommandService, never()).dispatchCommand(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void invalidIncidentTypeAnswers400WithNoPersistence() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "ZERKTOUNI",
                                "incidentType", "EXPLOSION")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").isNotEmpty());

        verify(incidentRepository, never()).save(any());
        verify(simulationCommandService, never()).dispatchCommand(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    // --------------------------------------------- example: Requirement 5.2 trigger response shape

    /**
     * Example test (task 6.6, ui-ux-hardening).
     *
     * Verifies that the trigger response body includes the created {@code incident}
     * plus the three effect-echo fields {@code affectedRouteIds},
     * {@code affectedEdgeIds}, and {@code speedScale} required by Requirement 5.2,
     * so the frontend can render the affected zone straight from the trigger
     * response without a follow-up GET.
     */
    @Test
    void triggerResponseIncludesIncidentAndThreeEffectKeys() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(MAPPER.writeValueAsString(Map.of(
                                "corridorId", "BLVD_MOHAMMED_V",
                                "incidentType", "BLOCKAGE")))
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isCreated())
                // incident object is present
                .andExpect(jsonPath("$.incident").exists())
                .andExpect(jsonPath("$.incident.incidentId").isNotEmpty())
                // effect-echo fields are present and have the right types
                .andExpect(jsonPath("$.affectedRouteIds").isArray())
                .andExpect(jsonPath("$.affectedEdgeIds").isArray())
                .andExpect(jsonPath("$.speedScale").isNumber())
                // BLOCKAGE speed scale must be 0.25
                .andExpect(jsonPath("$.speedScale").value(0.25));
    }
}
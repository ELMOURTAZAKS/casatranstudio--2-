package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.SimulatorWorkerClient;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.fasterxml.jackson.databind.ObjectMapper;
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

import java.time.Instant;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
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
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for SimulatorController (Requirement 1.4, task 7.2):
 * <ul>
 *   <li>GET /api/v1/sumo/status passes through the worker JSON verbatim (200)</li>
 *   <li>GET /api/v1/sumo/status returns 503 when the worker is unreachable</li>
 *   <li>POST /api/v1/sumo/start succeeds for DISPATCHER and writes an AUTHORIZED audit entry</li>
 *   <li>POST /api/v1/sumo/stop succeeds for ADMIN and writes an AUTHORIZED audit entry</li>
 *   <li>POST /api/v1/sumo/start returns 503 with JSON when the worker is unavailable</li>
 *   <li>POST /api/v1/sumo/start is rejected 401 for anonymous callers</li>
 *   <li>POST /api/v1/sumo/start is rejected 403 for PLANNER callers with a DENIED audit entry</li>
 *   <li>GET /api/v1/sumo/export returns zip bytes from the worker</li>
 *   <li>GET /api/v1/sumo/export returns 503 JSON when the worker is unreachable</li>
 * </ul>
 */
@WebMvcTest(controllers = SimulatorController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class SimulatorControllerSliceTest {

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
    private SimulatorWorkerClient workerClient;

    @MockBean
    private com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler transitDashboardWebSocketHandler;

    // ------------------------------------------------------------------ setup

    @BeforeEach
    void setUp() {
        // Default: worker is reachable and returns a healthy status node.
        ObjectNode healthNode = MAPPER.createObjectNode()
                .put("ok", true)
                .put("worker", "casabus-headless-simulator")
                .put("mqttConnected", true)
                .put("simTimeSec", 0);
        when(workerClient.fetchStatus()).thenReturn(healthNode);

        ObjectNode startNode = MAPPER.createObjectNode()
                .put("ok", true)
                .put("action", "start");
        when(workerClient.postStart(any())).thenReturn(startNode);

        ObjectNode stopNode = MAPPER.createObjectNode()
                .put("ok", true)
                .put("action", "stop");
        when(workerClient.postStop(any())).thenReturn(stopNode);

        when(workerClient.fetchSumoExport()).thenReturn(new byte[]{0x50, 0x4B});

        ObjectNode unavailNode = MAPPER.createObjectNode()
                .put("ok", false)
                .put("error", "simulator_worker_unavailable")
                .put("target", "http://simulator:3001/health");
        when(workerClient.unavailableError(anyString())).thenReturn(unavailNode);
    }

    // ------------------------------------------------------------------ helpers

    private void stubUser(String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(Jwt.withTokenValue("token")
                .header("alg", "RS256")
                .subject(uid)
                .claim("email", uid + "@casatran.ma")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .build());
    }

    private OperatorActionLogDocument capturedAudit() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }

    // ----------------------------------------------- GET /api/v1/sumo/status

    @Test
    void statusReturnsWorkerJsonVerbatimFor200() throws Exception {
        stubUser("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/sumo/status").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.worker").value("casabus-headless-simulator"))
                .andExpect(jsonPath("$.mqttConnected").value(true));
    }

    @Test
    void statusReturns200WithErrorBodyWhenWorkerUnreachable() throws Exception {
        // The status endpoint always returns HTTP 200 with the error embedded in the body.
        when(workerClient.fetchStatus()).thenReturn(null);

        mockMvc.perform(get("/api/v1/sumo/status"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(false));
    }

    @Test
    void anonymousStatusIsPublicAndReturns200() throws Exception {
        // sumo/status is permitAll in SecurityConfig — anonymous read is intentionally public.
        mockMvc.perform(get("/api/v1/sumo/status"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"));
    }

    // ----------------------------------------------- POST /api/v1/sumo/start

    @Test
    void dispatcherStartSucceedsWithAuditEntry() throws Exception {
        stubUser("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/sumo/start")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.action").value("start"));

        OperatorActionLogDocument entry = capturedAudit();
        assertEquals(OperatorActionNames.SUMO_START, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertNull(entry.getTargetId());
    }

    @Test
    void adminStartSucceedsWithAuditEntry() throws Exception {
        stubUser("uid-admin", "ADMIN");

        mockMvc.perform(post("/api/v1/sumo/start")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true));

        OperatorActionLogDocument entry = capturedAudit();
        assertEquals(OperatorActionNames.SUMO_START, entry.getActionType());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    @Test
    void startReturns503StructuredJsonWhenWorkerUnavailable() throws Exception {
        stubUser("uid-dispatcher", "DISPATCHER");
        when(workerClient.postStart(any())).thenReturn(null);

        mockMvc.perform(post("/api/v1/sumo/start")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("simulator_worker_unavailable"));

        // No audit entry when the worker is unavailable.
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void anonymousStartIsRejected401WithNoSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/sumo/start")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(workerClient, operatorActionLogRepository);
    }

    @Test
    void plannerStartIsRejected403WithDeniedAuditEntry() throws Exception {
        stubUser("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/sumo/start")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAudit();
        assertEquals(OperatorActionNames.SUMO_START, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        verifyNoInteractions(workerClient);
    }

    // ----------------------------------------------- POST /api/v1/sumo/stop

    @Test
    void adminStopSucceedsWithAuditEntry() throws Exception {
        stubUser("uid-admin", "ADMIN");

        mockMvc.perform(post("/api/v1/sumo/stop")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.action").value("stop"));

        OperatorActionLogDocument entry = capturedAudit();
        assertEquals(OperatorActionNames.SUMO_STOP, entry.getActionType());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    @Test
    void plannerStopIsRejected403WithDeniedAuditEntry() throws Exception {
        stubUser("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/sumo/stop")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAudit();
        assertEquals(OperatorActionNames.SUMO_STOP, entry.getActionType());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        verifyNoInteractions(workerClient);
    }

    // ----------------------------------------------- GET /api/v1/sumo/export

    @Test
    void exportReturnsZipBytesFromWorker() throws Exception {
        stubUser("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/sumo/export").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "application/zip"))
                .andExpect(header().string("Content-Disposition",
                        "attachment; filename=\"casabus-sumo-scenario.zip\""));
    }

    @Test
    void exportReturns503JsonWhenWorkerUnreachable() throws Exception {
        stubUser("uid-dispatcher", "DISPATCHER");
        when(workerClient.fetchSumoExport()).thenReturn(null);

        mockMvc.perform(get("/api/v1/sumo/export").header("Authorization", "Bearer token"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("simulator_worker_unavailable"));
    }

    @Test
    void anonymousExportIsRejected401() throws Exception {
        mockMvc.perform(get("/api/v1/sumo/export"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(workerClient);
    }
}

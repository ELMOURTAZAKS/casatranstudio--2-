package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.SecurityConfig;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.time.Instant;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the canonical batch prediction endpoint
 * POST /api/v1/predict/batch (Requirements 3.2, 4.3, 5.3):
 *
 * <ul>
 *   <li>Anonymous requests are rejected with 401 JSON without touching the
 *       ML Service.</li>
 *   <li>Authenticated requests receive the ML Service response verbatim —
 *       provenance block, per-bus segment_eta_sec, terminal_eta_sec (when
 *       present), bunching state with severity/corridor/pair identifiers, and
 *       bunching_risk — with document-equality as the strongest verbatim
 *       assertion.</li>
 *   <li>ML Service unavailability surfaces a structured 503 JSON naming the
 *       endpoint, the error cause, and the fallback engine.</li>
 * </ul>
 */
@WebMvcTest(controllers = PredictionController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class PredictionBatchSliceTest {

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
    private FastApiOptimizationClient optimizationClient;

    @MockBean
    private com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler transitDashboardWebSocketHandler;

    // ------------------------------------------------------------------ fixtures

    /**
     * A representative ML Service /predict/batch response carrying per-bus
     * segment_eta_sec, terminal_eta_sec, bunching state (severity, corridor,
     * pair identifiers, spacing, headway deviation), bunching_risk, and a
     * top-level Engine Provenance block (engine, fallback).
     */
    private static ObjectNode mlServiceResponse() {
        ObjectMapper m = MAPPER;
        ObjectNode response = m.createObjectNode();

        // Top-level Engine Provenance (Requirement 11.1).
        ObjectNode provenance = response.putObject("provenance");
        provenance.put("engine", "FASTAPI_XGBOOST");
        provenance.put("fallback", false);
        provenance.put("reason", "XGBoost ETA model loaded");

        // Per-bus predictions array.
        ArrayNode buses = response.putArray("buses");

        // Bus 1 — leader, not bunched.
        ObjectNode bus1 = buses.addObject();
        bus1.put("bus_id", "BUS-1");
        bus1.put("route_id", "R1");
        bus1.put("direction", "OUTBOUND");
        bus1.put("segment_eta_sec", 42.5);
        bus1.put("terminal_eta_sec", 310.0);
        ObjectNode bunching1 = bus1.putObject("bunching");
        bunching1.put("bunched", false);
        bunching1.put("severity", "NONE");
        bunching1.put("corridor", "R1:OUTBOUND");
        bunching1.putNull("paired_bus_id");
        bunching1.putNull("spacing_m");
        bunching1.putNull("headway_deviation_sec");
        bus1.put("bunching_risk", 0.08);

        // Bus 2 — trailing bus, bunched.
        ObjectNode bus2 = buses.addObject();
        bus2.put("bus_id", "BUS-2");
        bus2.put("route_id", "R1");
        bus2.put("direction", "OUTBOUND");
        bus2.put("segment_eta_sec", 11.0);
        bus2.put("terminal_eta_sec", 278.0);
        ObjectNode bunching2 = bus2.putObject("bunching");
        bunching2.put("bunched", true);
        bunching2.put("severity", "HIGH");
        bunching2.put("corridor", "R1:OUTBOUND");
        bunching2.put("paired_bus_id", "BUS-1");
        bunching2.put("spacing_m", 180.0);
        bunching2.put("headway_deviation_sec", -210);
        bus2.put("bunching_risk", 0.91);

        return response;
    }

    /**
     * The structured fallback shape returned by FastApiOptimizationClient
     * when the ML Service is unreachable (postJson helper, status=FALLBACK).
     */
    private static ObjectNode mlServiceFallbackShape() {
        ObjectNode fallback = MAPPER.createObjectNode();
        fallback.put("status", "FALLBACK");
        fallback.put("solver", "XGBOOST_JSON_TREES");
        fallback.put("error", "ml_service unavailable");
        return fallback;
    }

    private static void stubOperator(UserRepository userRepository, String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
    }

    private void authenticateAs(String uid, String role) {
        stubOperator(userRepository, uid, role);
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(
                Jwt.withTokenValue("test-token-value")
                        .header("alg", "RS256")
                        .subject(uid)
                        .claim("email", uid + "@casatran.ma")
                        .issuedAt(Instant.now())
                        .expiresAt(Instant.now().plusSeconds(3600))
                        .build());
    }

    @BeforeEach
    void setUp() {
        // Default: ML Service returns the full prediction document.
        when(optimizationClient.requestBatchPredictions(any()))
                .thenReturn(mlServiceResponse());
    }

    // ------------------------------------------------------------------ guards

    /**
     * Requirement 2.3: a token-less POST /api/v1/predict/batch must be
     * rejected 401 with a JSON error body and without calling the ML Service.
     */
    @Test
    void anonymousBatchPredictionIsRejectedWith401Json() throws Exception {
        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[]}"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));

        verifyNoInteractions(optimizationClient);
    }

    // ----------------------------------------------- verbatim passthrough

    /**
     * Requirements 3.2, 4.3, 5.3: an authenticated DISPATCHER request must
     * receive the ML Service response unmodified — provenance block, per-bus
     * segment_eta_sec, terminal_eta_sec, bunching state with severity / corridor
     * / pair identifiers / spacing / headway deviation, and bunching_risk.
     * Document equality is the strongest verbatim assertion.
     */
    @Test
    void authenticatedDispatcherReceivesMlServiceResponseVerbatim() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        ObjectNode expected = mlServiceResponse();

        MvcResult result = mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[{\"bus_id\":\"BUS-1\"},{\"bus_id\":\"BUS-2\"}]}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                // Engine Provenance present and unchanged (Requirement 11.1).
                .andExpect(jsonPath("$.provenance.engine").value("FASTAPI_XGBOOST"))
                .andExpect(jsonPath("$.provenance.fallback").value(false))
                // Per-bus segment_eta_sec (Requirement 3.2).
                .andExpect(jsonPath("$.buses[0].segment_eta_sec").value(42.5))
                .andExpect(jsonPath("$.buses[1].segment_eta_sec").value(11.0))
                // Per-bus terminal_eta_sec (Requirement 4.3).
                .andExpect(jsonPath("$.buses[0].terminal_eta_sec").value(310.0))
                .andExpect(jsonPath("$.buses[1].terminal_eta_sec").value(278.0))
                // Bunching state: severity, corridor, pair identifiers, spacing,
                // headway deviation (Requirement 5.3).
                .andExpect(jsonPath("$.buses[0].bunching.bunched").value(false))
                .andExpect(jsonPath("$.buses[0].bunching.severity").value("NONE"))
                .andExpect(jsonPath("$.buses[0].bunching.corridor").value("R1:OUTBOUND"))
                .andExpect(jsonPath("$.buses[1].bunching.bunched").value(true))
                .andExpect(jsonPath("$.buses[1].bunching.severity").value("HIGH"))
                .andExpect(jsonPath("$.buses[1].bunching.corridor").value("R1:OUTBOUND"))
                .andExpect(jsonPath("$.buses[1].bunching.paired_bus_id").value("BUS-1"))
                .andExpect(jsonPath("$.buses[1].bunching.spacing_m").value(180.0))
                .andExpect(jsonPath("$.buses[1].bunching.headway_deviation_sec").value(-210))
                // bunching_risk from XGBoost classifier.
                .andExpect(jsonPath("$.buses[0].bunching_risk").value(0.08))
                .andExpect(jsonPath("$.buses[1].bunching_risk").value(0.91))
                .andReturn();

        // Full-document equality: no field may be added, dropped, or renamed
        // by the Orchestrator layer (Requirement 11.3 honest provenance
        // passthrough).
        JsonNode forwarded = MAPPER.readTree(result.getResponse().getContentAsString());
        assertEquals(expected, forwarded);
    }

    /**
     * Any authenticated role (ADMIN, PLANNER, DISPATCHER) may read batch
     * predictions — Requirement 2.3 forbids anonymous reads but imposes no
     * role restriction on this read-only endpoint.
     */
    @Test
    void authenticatedPlannerAlsoReceivesMlServiceResponseVerbatim() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[]}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.provenance.engine").value("FASTAPI_XGBOOST"))
                .andExpect(jsonPath("$.buses").isArray());
    }

    /**
     * Requirements 3.2, 4.3: when the ML Service emits terminal_eta_sec the
     * Orchestrator forwards it; when absent the field simply stays absent —
     * it is never synthesized locally (task constraint: "do not synthesize it
     * in Spring").
     */
    @Test
    void terminalEtaAbsenceIsForwardedWithoutSynthesis() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        // Build a response where terminal_eta_sec is absent (ML Service has
        // not yet wired terminal_eta_payload() into /predict/batch).
        ObjectNode responseWithoutTerminalEta = MAPPER.createObjectNode();
        responseWithoutTerminalEta.putObject("provenance")
                .put("engine", "FASTAPI_XGBOOST")
                .put("fallback", false);
        ArrayNode buses = responseWithoutTerminalEta.putArray("buses");
        ObjectNode bus = buses.addObject();
        bus.put("bus_id", "BUS-1");
        bus.put("segment_eta_sec", 55.0);
        // terminal_eta_sec intentionally absent.
        bus.putObject("bunching").put("severity", "NONE");
        bus.put("bunching_risk", 0.03);

        when(optimizationClient.requestBatchPredictions(any()))
                .thenReturn(responseWithoutTerminalEta);

        MvcResult result = mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[{\"bus_id\":\"BUS-1\"}]}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.buses[0].segment_eta_sec").value(55.0))
                .andReturn();

        JsonNode forwarded = MAPPER.readTree(result.getResponse().getContentAsString());
        // terminal_eta_sec must not appear: the Orchestrator must not add it.
        assertEquals(responseWithoutTerminalEta, forwarded);
        assertEquals(0,
                forwarded.path("buses").get(0).path("terminal_eta_sec").asInt(-1) == -1 ? 0 : 1,
                "terminal_eta_sec must not be synthesized when absent from ML Service response");
    }

    // --------------------------------------------------- service unavailability

    /**
     * Requirements 3.2, 3.3: when the ML Service is unreachable the controller
     * must return HTTP 503 with a structured JSON body naming the endpoint,
     * the error cause, and (when present) the fallback engine — never an empty
     * or opaque 500.
     */
    @Test
    void mlServiceUnavailabilityReturns503StructuredJson() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(optimizationClient.requestBatchPredictions(any()))
                .thenReturn(mlServiceFallbackShape());

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[{\"bus_id\":\"BUS-1\"}]}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.error").value("ml_service_unavailable"))
                .andExpect(jsonPath("$.status").value(503))
                .andExpect(jsonPath("$.endpoint").value("/api/v1/predict/batch"));
    }

    /**
     * The 503 JSON body must include the fallback solver label from the client
     * response so the console can display honest degradation (Requirement 3.3).
     */
    @Test
    void mlServiceUnavailability503BodyCarriesFallbackSolverLabel() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(optimizationClient.requestBatchPredictions(any()))
                .thenReturn(mlServiceFallbackShape());

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.solver").value("XGBOOST_JSON_TREES"))
                .andExpect(jsonPath("$.detail").value("ml_service unavailable"));
    }
}

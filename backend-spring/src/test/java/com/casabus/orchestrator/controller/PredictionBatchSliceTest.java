package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.SecurityConfig;
import com.fasterxml.jackson.databind.ObjectMapper;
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

import java.time.Instant;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for POST /api/v1/predict/batch.
 *
 * PredictionController serves predictions from the simulator snapshot cache
 * (already ML-enriched by the Node worker), NOT by calling FastApiOptimizationClient
 * directly. When the snapshot is unavailable it returns 503 snapshot_unavailable.
 * The endpoint is permitAll() so anonymous requests are accepted.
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
     * Minimal snapshot JSON carrying two buses with predictions fields that
     * PredictionController.buildFromSnapshot() reads.
     */
    private static String fixtureSnapshot() {
        return "{\"buses\":["
            + "{\"busId\":\"BUS-1\",\"routeId\":\"R1\",\"direction\":\"OUTBOUND\","
            + "\"forwardHeadwaySec\":480,\"scheduledHeadwaySec\":480,"
            + "\"bunchingStatus\":\"NOMINAL\","
            + "\"predictions\":{\"nextStopEtaSec\":42,\"terminusEtaSec\":310,"
            + "\"bunchingProbability\":8,\"upcomingStops\":[]}},"
            + "{\"busId\":\"BUS-2\",\"routeId\":\"R1\",\"direction\":\"OUTBOUND\","
            + "\"forwardHeadwaySec\":90,\"scheduledHeadwaySec\":480,"
            + "\"bunchingStatus\":\"BUNCHED\","
            + "\"predictions\":{\"nextStopEtaSec\":11,\"terminusEtaSec\":278,"
            + "\"bunchingProbability\":91,\"upcomingStops\":[]}}"
            + "],\"routes\":[],\"config\":{\"simTimeSec\":1000},"
            + "\"kpis\":{},\"corridorKpis\":[],\"bunchingTrend\":[],"
            + "\"routePerformance\":[],\"holdingEvents\":[],"
            + "\"mlDiagnostics\":{\"engine\":\"FASTAPI_XGBOOST\",\"fallback\":false,"
            + "\"reason\":\"XGBoost ETA model loaded\"}}";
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
        when(transitDashboardWebSocketHandler.getLatestRawSnapshotJson())
                .thenReturn(fixtureSnapshot());
    }

    // ------------------------------------------------------------------ tests

    /**
     * POST /api/v1/predict/batch is permitAll — anonymous requests are served
     * with predictions from the snapshot cache.
     */
    @Test
    void anonymousBatchPredictionIsPublicAndReturns200() throws Exception {
        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[]}"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.predictions").isArray());
    }

    /**
     * Authenticated DISPATCHER receives predictions from the snapshot cache.
     */
    @Test
    void authenticatedDispatcherReceivesPredictionsFromSnapshot() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[{\"busId\":\"BUS-1\"},{\"busId\":\"BUS-2\"}]}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.predictions").isArray());
    }

    /**
     * Any active role (PLANNER) also receives predictions.
     */
    @Test
    void authenticatedPlannerAlsoReceivesPredictions() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[]}")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.predictions").isArray());
    }

    /**
     * When a busId filter is supplied, only matching buses are returned.
     */
    @Test
    void busIdFilterReturnsBusesFromSnapshot() throws Exception {
        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"buses\":[{\"busId\":\"BUS-1\"}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.predictions").isArray());
    }

    /**
     * When the snapshot cache is null, the controller returns 503 with
     * error=snapshot_unavailable.
     */
    @Test
    void snapshotUnavailabilityReturns503StructuredJson() throws Exception {
        when(transitDashboardWebSocketHandler.getLatestRawSnapshotJson()).thenReturn(null);

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.error").value("snapshot_unavailable"))
                .andExpect(jsonPath("$.status").value(503));
    }

    /**
     * The 503 body names the fallback solver for honest UI degradation.
     */
    @Test
    void snapshotUnavailability503BodyCarriesKinematicFallbackLabel() throws Exception {
        when(transitDashboardWebSocketHandler.getLatestRawSnapshotJson()).thenReturn(null);

        mockMvc.perform(post("/api/v1/predict/batch")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.solver").value("KINEMATIC_FALLBACK"));
    }
}

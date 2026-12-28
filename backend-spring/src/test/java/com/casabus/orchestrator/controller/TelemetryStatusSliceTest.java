package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.util.Optional;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for /api/v1/telemetry/status and /api/v1/simulation/snapshot
 * (Requirements 9.4, 9.5):
 * <ul>
 *   <li>status response carries the canonical nested shape — broadcasting and
 *       lastSnapshotAt at the top level, relationalStore/telemetryStore blocks
 *       with connected and error fields, and telemetryStore.collectionCounts
 *       with the four named counters — and no legacy flat keys;</li>
 *   <li>a relational repository failure yields relationalStore.connected:false
 *       with the error surfaced while the response stays HTTP 200, broadcasting
 *       stays true, and telemetryStore remains connected:true;</li>
 *   <li>a Telemetry Store failure yields telemetryStore.connected:false with
 *       the error surfaced while relationalStore stays connected:true
 *       (disconnected-but-broadcasting honesty);</li>
 *   <li>GET /api/v1/simulation/snapshot with no snapshot returns 503 with a
 *       JSON error body.</li>
 * </ul>
 */
@WebMvcTest(controllers = {TelemetryController.class, SnapshotAndConfigController.class})
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class TelemetryStatusSliceTest {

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
    private TelemetryIngestionService telemetryIngestionService;

    @MockBean
    private TransitDashboardWebSocketHandler webSocketHandler;

    // ------------------------------------------------------------------ setup

    @BeforeEach
    void setUp() {
        // Default: all repositories respond normally with zero counts.
        when(simulationRunRepository.count()).thenReturn(0L);
        when(holdingEventRepository.count()).thenReturn(0L);
        when(busTelemetryRepository.count()).thenReturn(0L);
        when(stopPassageRepository.count()).thenReturn(0L);
        when(mlPredictionAuditRepository.count()).thenReturn(0L);
        when(operatorActionLogRepository.count()).thenReturn(0L);

        // Default: broadcasting with a recent snapshot.
        when(telemetryIngestionService.isBroadcasting()).thenReturn(true);
        when(telemetryIngestionService.getLastSnapshotAt())
                .thenReturn(Instant.parse("2024-06-01T10:00:00Z"));

        // Default: no snapshot has arrived for the raw-snapshot endpoint.
        when(webSocketHandler.getLatestRawSnapshotJson()).thenReturn(null);
        when(webSocketHandler.getActiveSessionCount()).thenReturn(0);
    }

    private void stubAuthenticatedUser(String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(
                Jwt.withTokenValue("test-token")
                        .header("alg", "RS256")
                        .subject(uid)
                        .claim("email", uid + "@casatran.ma")
                        .issuedAt(Instant.now())
                        .expiresAt(Instant.now().plusSeconds(3600))
                        .build());
    }

    // ------------------------------------------------- correct nested shape

    /**
     * Verifies the canonical status payload nesting pinned by the /api/v1
     * endpoint matrix: broadcasting/lastSnapshotAt plus relationalStore and
     * telemetryStore blocks with connected/error fields and a
     * telemetryStore.collectionCounts block carrying the four named counters.
     * Legacy flat keys (postgres, mongodb, springConnected) must be absent.
     */
    @Test
    void statusResponseHasCanonicalNestedShapeWithAllRequiredKeys() throws Exception {
        stubAuthenticatedUser("uid-dispatcher", "DISPATCHER");
        when(simulationRunRepository.count()).thenReturn(5L);
        when(holdingEventRepository.count()).thenReturn(3L);
        when(busTelemetryRepository.count()).thenReturn(120L);
        when(stopPassageRepository.count()).thenReturn(40L);
        when(mlPredictionAuditRepository.count()).thenReturn(15L);
        when(operatorActionLogRepository.count()).thenReturn(8L);

        mockMvc.perform(get("/api/v1/telemetry/status")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                // Top-level broadcast state
                .andExpect(jsonPath("$.broadcasting").value(true))
                .andExpect(jsonPath("$.lastSnapshotAt").value("2024-06-01T10:00:00Z"))
                // relationalStore block
                .andExpect(jsonPath("$.relationalStore").exists())
                .andExpect(jsonPath("$.relationalStore.connected").value(true))
                .andExpect(jsonPath("$.relationalStore.error").isEmpty())
                // telemetryStore block
                .andExpect(jsonPath("$.telemetryStore").exists())
                .andExpect(jsonPath("$.telemetryStore.connected").value(true))
                .andExpect(jsonPath("$.telemetryStore.error").isEmpty())
                .andExpect(jsonPath("$.telemetryStore.collectionCounts").exists())
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.busTelemetry").value(120))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.stopPassages").value(40))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.mlAudits").value(15))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.operatorActionLogs").value(8))
                // Honest-health superset fields kept for preview-parity consumers.
                .andExpect(jsonPath("$.relationalStore.database").value("PostgreSQL"))
                .andExpect(jsonPath("$.relationalStore.runsCount").value(5))
                .andExpect(jsonPath("$.relationalStore.holdingEventsCount").value(3))
                .andExpect(jsonPath("$.telemetryStore.configured").value(true))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.mlPredictionAudits").value(15))
                // Legacy flat preview keys must NOT be present (Requirement 1.2).
                .andExpect(jsonPath("$.postgres").doesNotExist())
                .andExpect(jsonPath("$.mongodb").doesNotExist());
    }

    // ---------------------------------------- relationalStore disconnection

    /**
     * When the Relational Store is unreachable (count() throws), the response
     * stays HTTP 200, relationalStore.connected is false with the error
     * surfaced, and the telemetryStore block plus broadcasting state are
     * unaffected (Requirement 9.5).
     */
    @Test
    void relationalStoreExceptionYieldsConnectedFalseWithErrorWhileResponseIsStill200() throws Exception {
        stubAuthenticatedUser("uid-dispatcher", "DISPATCHER");
        when(simulationRunRepository.count()).thenThrow(
                new DataAccessResourceFailureException("postgres unavailable"));
        when(busTelemetryRepository.count()).thenReturn(10L);
        when(stopPassageRepository.count()).thenReturn(5L);
        when(mlPredictionAuditRepository.count()).thenReturn(2L);
        when(operatorActionLogRepository.count()).thenReturn(1L);

        mockMvc.perform(get("/api/v1/telemetry/status")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.broadcasting").value(true))
                // Relational store disconnected, counts degrade to -1, error surfaced
                .andExpect(jsonPath("$.relationalStore.connected").value(false))
                .andExpect(jsonPath("$.relationalStore.error").value("postgres unavailable"))
                .andExpect(jsonPath("$.relationalStore.runsCount").value(-1))
                .andExpect(jsonPath("$.relationalStore.holdingEventsCount").value(-1))
                // Telemetry store still connected with its counts intact
                .andExpect(jsonPath("$.telemetryStore.connected").value(true))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.busTelemetry").value(10))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.stopPassages").value(5));
    }

    // ---------------------------------------- telemetryStore disconnection

    /**
     * When the Telemetry Store is unreachable (count() throws), the response
     * stays HTTP 200, telemetryStore.connected is false with the error
     * surfaced, and the relationalStore block remains connected:true — the
     * disconnected-but-broadcasting case reported honestly (Requirement 9.5).
     */
    @Test
    void telemetryStoreExceptionYieldsConnectedFalseWithErrorWhileRelationalStoreUnaffected() throws Exception {
        stubAuthenticatedUser("uid-dispatcher", "DISPATCHER");
        when(simulationRunRepository.count()).thenReturn(7L);
        when(holdingEventRepository.count()).thenReturn(2L);
        when(busTelemetryRepository.count()).thenThrow(
                new org.springframework.data.mongodb.UncategorizedMongoDbException(
                        "mongo unavailable", new RuntimeException()));

        mockMvc.perform(get("/api/v1/telemetry/status")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.broadcasting").value(true))
                // Relational store still connected
                .andExpect(jsonPath("$.relationalStore.connected").value(true))
                .andExpect(jsonPath("$.relationalStore.error").isEmpty())
                // Telemetry store disconnected, counts degrade to -1, error surfaced
                .andExpect(jsonPath("$.telemetryStore.connected").value(false))
                .andExpect(jsonPath("$.telemetryStore.error").value("mongo unavailable"))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.busTelemetry").value(-1))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.stopPassages").value(-1));
    }

    // ---------------------------------------- snapshot absent → 503 JSON

    /**
     * When no telemetry snapshot has been received yet, GET
     * /api/v1/simulation/snapshot must return HTTP 503 with a JSON body
     * carrying an "error" field (Requirement 9.5 / task 6.2).
     */
    @Test
    void snapshotAbsentReturns503WithJsonErrorBody() throws Exception {
        stubAuthenticatedUser("uid-dispatcher", "DISPATCHER");
        when(webSocketHandler.getLatestRawSnapshotJson()).thenReturn(null);

        mockMvc.perform(get("/api/v1/simulation/snapshot")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value(
                        "Waiting for simulator telemetry snapshot over MQTT."));
    }

    /**
     * A blank (whitespace-only) snapshot string is treated the same as null —
     * the endpoint returns 503 JSON rather than an empty 200 body.
     */
    @Test
    void snapshotBlankStringReturns503WithJsonErrorBody() throws Exception {
        stubAuthenticatedUser("uid-dispatcher", "DISPATCHER");
        when(webSocketHandler.getLatestRawSnapshotJson()).thenReturn("   ");

        mockMvc.perform(get("/api/v1/simulation/snapshot")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value(
                        "Waiting for simulator telemetry snapshot over MQTT."));
    }
}

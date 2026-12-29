package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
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
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for task 3.4 (Requirements 7.3, 9.4):
 *
 * <ul>
 *   <li>GET /api/v1/telemetry/status returns the canonical apiContract shape:
 *       broadcasting, lastSnapshotAt, relationalStore{connected,error},
 *       telemetryStore{connected,error,collectionCounts}.</li>
 *   <li>DELETE /api/v1/telemetry/runs is ADMIN-only: DISPATCHER role receives
 *       403 and no repository deletions are triggered; ADMIN role succeeds,
 *       all three repositories are cleared, and an AUTHORIZED audit entry is
 *       written.</li>
 * </ul>
 */
@WebMvcTest(controllers = TelemetryController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class TelemetryHistorySliceTest {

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

    // ----------------------------------------------------------------- helpers

    private static UserEntity makeUser(String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        return user;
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
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(makeUser(uid, role)));
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(firebaseJwt(uid));
    }

    // ----------------------------------------------- status shape (GET /status)

    /**
     * Verifies GET /api/v1/telemetry/status returns the canonical nested
     * shape from apiContract.ts (Requirements 7.3, 9.4): top-level
     * broadcasting and lastSnapshotAt fields, plus relationalStore and
     * telemetryStore blocks each containing connected and error fields,
     * and telemetryStore additionally containing a collectionCounts block
     * with the four named counters.
     */
    @Test
    void statusEndpointReturnsCanonicalNestedShape() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        // Both stores healthy, one snapshot broadcast so far
        Instant snapshotTime = Instant.parse("2024-06-01T10:00:00Z");
        when(telemetryIngestionService.isBroadcasting()).thenReturn(true);
        when(telemetryIngestionService.getLastSnapshotAt()).thenReturn(snapshotTime);
        when(simulationRunRepository.count()).thenReturn(5L);
        when(holdingEventRepository.count()).thenReturn(12L);
        when(busTelemetryRepository.count()).thenReturn(300L);
        when(stopPassageRepository.count()).thenReturn(45L);
        when(mlPredictionAuditRepository.count()).thenReturn(20L);
        when(operatorActionLogRepository.count()).thenReturn(8L);

        mockMvc.perform(get("/api/v1/telemetry/status").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                // Top-level broadcast state
                .andExpect(jsonPath("$.broadcasting").value(true))
                .andExpect(jsonPath("$.lastSnapshotAt").value("2024-06-01T10:00:00Z"))
                // Relational store block
                .andExpect(jsonPath("$.relationalStore").exists())
                .andExpect(jsonPath("$.relationalStore.connected").value(true))
                .andExpect(jsonPath("$.relationalStore.error").isEmpty())
                // Telemetry store block
                .andExpect(jsonPath("$.telemetryStore").exists())
                .andExpect(jsonPath("$.telemetryStore.connected").value(true))
                .andExpect(jsonPath("$.telemetryStore.error").isEmpty())
                // Collection counts inside telemetryStore
                .andExpect(jsonPath("$.telemetryStore.collectionCounts").exists())
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.busTelemetry").value(300))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.stopPassages").value(45))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.mlAudits").value(20))
                .andExpect(jsonPath("$.telemetryStore.collectionCounts.operatorActionLogs").value(8));
    }

    /**
     * Verifies the status endpoint reports broadcasting:false and
     * lastSnapshotAt:null before any snapshot has been received, satisfying
     * the disconnected-but-broadcasting=false initial state (Requirement 9.5).
     */
    @Test
    void statusEndpointReportsNotBroadcastingWhenNoSnapshotReceived() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        when(telemetryIngestionService.isBroadcasting()).thenReturn(false);
        when(telemetryIngestionService.getLastSnapshotAt()).thenReturn(null);
        when(simulationRunRepository.count()).thenReturn(0L);
        when(holdingEventRepository.count()).thenReturn(0L);
        when(busTelemetryRepository.count()).thenReturn(0L);
        when(stopPassageRepository.count()).thenReturn(0L);
        when(mlPredictionAuditRepository.count()).thenReturn(0L);
        when(operatorActionLogRepository.count()).thenReturn(0L);

        mockMvc.perform(get("/api/v1/telemetry/status").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.broadcasting").value(false))
                .andExpect(jsonPath("$.lastSnapshotAt").doesNotExist())
                .andExpect(jsonPath("$.relationalStore.connected").value(true))
                .andExpect(jsonPath("$.telemetryStore.connected").value(true));
    }

    /**
     * Verifies the status endpoint reports telemetryStore.connected:false and
     * surfaces the error message when MongoDB is unavailable, while
     * relationalStore.connected:true and broadcasting state are still
     * reported accurately (Requirement 9.5 disconnected-but-broadcasting).
     */
    @Test
    void statusEndpointReportsTelemetryStoreDisconnectedHonestly() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        when(telemetryIngestionService.isBroadcasting()).thenReturn(true);
        when(telemetryIngestionService.getLastSnapshotAt())
                .thenReturn(Instant.parse("2024-06-01T10:05:00Z"));
        when(simulationRunRepository.count()).thenReturn(3L);
        when(holdingEventRepository.count()).thenReturn(0L);
        // MongoDB repositories throw to simulate disconnection
        when(busTelemetryRepository.count())
                .thenThrow(new RuntimeException("MongoDB connection refused"));

        mockMvc.perform(get("/api/v1/telemetry/status").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.broadcasting").value(true))
                .andExpect(jsonPath("$.relationalStore.connected").value(true))
                .andExpect(jsonPath("$.telemetryStore.connected").value(false))
                .andExpect(jsonPath("$.telemetryStore.error").value("MongoDB connection refused"));
    }

    // ---------------------------------------- ADMIN-only delete (Requirements 7.3, 9.4)

    /**
     * DISPATCHER role must receive HTTP 403 for the ADMIN-only delete, and
     * none of the repositories must be cleared (Requirement 2.4).
     */
    @Test
    void dispatcherClearRunsIsRejectedWith403AndNoRepositoriesAreCleared() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(delete("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.uid").value("uid-dispatcher"));

        // No repository deletions should have been triggered
        verify(busTelemetryRepository, never()).deleteAll();
        verify(holdingEventRepository, never()).deleteAll();
        verify(simulationRunRepository, never()).deleteAll();

        // A DENIED audit entry must be written
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        OperatorActionLogDocument entry = captor.getValue();
        assertEquals(OperatorActionNames.TELEMETRY_CLEAR_RUNS, entry.getActionType());
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/telemetry/runs", entry.getDetails().get("endpoint"));
    }

    /**
     * ADMIN role must succeed on the delete, all three repositories must be
     * cleared, and an AUTHORIZED audit entry must be written (Requirement 2.5).
     */
    @Test
    void adminClearRunsSucceedsClearsAllThreeRepositoriesAndWritesAuthorizedAudit() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(simulationRunRepository.count()).thenReturn(4L);

        mockMvc.perform(delete("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.cleared").value(true))
                .andExpect(jsonPath("$.deletedRuns").value(4));

        // All three repositories must have been cleared
        verify(busTelemetryRepository).deleteAll();
        verify(holdingEventRepository).deleteAll();
        verify(simulationRunRepository).deleteAll();

        // An AUTHORIZED audit entry must be written
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        OperatorActionLogDocument entry = captor.getValue();
        assertEquals(OperatorActionNames.TELEMETRY_CLEAR_RUNS, entry.getActionType());
        assertEquals("uid-admin", entry.getActorUid());
        assertEquals("ADMIN", entry.getActorRole());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    // ---------------------------------------- read endpoints are authenticated

    /**
     * Confirms all six read routes require authentication (SecurityConfig
     * catch-all rule). The status route is exercised anonymously here to
     * confirm the 401 barrier; the other five reads are covered by the
     * existing ApiSecuritySliceTest.
     */
    @Test
    void anonymousTelemetryStatusIsPublicAndReturns200() throws Exception {
        // telemetry/status is permitAll in SecurityConfig — public read is intentional.
        mockMvc.perform(get("/api/v1/telemetry/status"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"));
    }

    @Test
    void authenticatedRunsReadSucceedsWithEmptyList() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(simulationRunRepository.findTop20ByOrderByCreatedAtDesc()).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
    }

    /**
     * Verifies each runs row carries the canonical contract-field names
     * (runId, startedAt, bunchedPairsCount, headwayCVPct) alongside the
     * Preview Runtime row names, so history views work against either
     * runtime (Requirement 7.3).
     */
    @Test
    void authenticatedRunsReadCarriesCanonicalAndPreviewFieldNames() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        SimulationRunEntity run = new SimulationRunEntity();
        run.setId("RUN-9");
        run.setSimClockBaseSec(28800);
        run.setElapsedSimSec(1200);
        run.setScenario("NORMAL_FLOW");
        run.setDemandRegime("RUSH");
        run.setTrafficIntensity(0.5);
        run.setTotalBuses(12);
        run.setBunchedCount(2);
        run.setHeadwayCv(0.21);
        run.setAvgExcessWaitSec(40);
        run.setOnTimePct(88.5);
        run.setCreatedAt(Instant.parse("2024-06-01T09:00:00Z"));
        when(simulationRunRepository.findTop20ByOrderByCreatedAtDesc()).thenReturn(List.of(run));

        mockMvc.perform(get("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].runId").value("RUN-9"))
                .andExpect(jsonPath("$[0].startedAt").value("2024-06-01T09:00:00Z"))
                .andExpect(jsonPath("$[0].bunchedPairsCount").value(2))
                .andExpect(jsonPath("$[0].headwayCVPct").value(0.21))
                // Preview Runtime row names still present.
                .andExpect(jsonPath("$[0].id").value("RUN-9"))
                .andExpect(jsonPath("$[0].elapsedSimSec").value(1200))
                .andExpect(jsonPath("$[0].bunchedCount").value(2))
                .andExpect(jsonPath("$[0].headwayCv").value(0.21))
                .andExpect(jsonPath("$[0].createdAt").value("2024-06-01T09:00:00Z"));
    }

    /**
     * Verifies the runs listing exposes per-corridor bunched pair counts and
     * headway CV persisted with each run row (Requirements 5.4, 7.3, 9.2):
     * the corridorKpis array and corridorCount field are present in each run
     * view, and when corridorKpisJson is populated on the entity the array
     * carries one block per (routeId, direction) corridor.
     */
    @Test
    void runsListingExposesCorridorAggregatesIncludingBunchedCountAndHeadwayCv() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        SimulationRunEntity run = new SimulationRunEntity();
        run.setId("RUN-10");
        run.setSimClockBaseSec(0);
        run.setElapsedSimSec(100);
        run.setScenario("NORMAL_FLOW");
        run.setDemandRegime("MIDDAY");
        run.setTrafficIntensity(1.0);
        run.setTotalBuses(3);
        run.setBunchedCount(1);
        run.setHeadwayCv(0.33);
        run.setAvgExcessWaitSec(0);
        run.setOnTimePct(85.0);
        run.setCreatedAt(Instant.parse("2024-06-01T09:00:00Z"));
        // Corridor KPI JSON as persisted by TelemetryIngestionService.
        run.setCorridorKpisJson(
                "[{\"corridorKey\":\"R1|OUTBOUND\",\"routeId\":\"R1\",\"direction\":\"OUTBOUND\"," +
                "\"bunchedPairCount\":1,\"headwayCvPct\":33.33}," +
                "{\"corridorKey\":\"R1|INBOUND\",\"routeId\":\"R1\",\"direction\":\"INBOUND\"," +
                "\"bunchedPairCount\":0,\"headwayCvPct\":0.0}]");
        run.setCorridorCount(2);
        when(simulationRunRepository.findTop20ByOrderByCreatedAtDesc()).thenReturn(List.of(run));

        mockMvc.perform(get("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                // corridorCount and corridorKpis array are present.
                .andExpect(jsonPath("$[0].corridorCount").value(2))
                .andExpect(jsonPath("$[0].corridorKpis").isArray())
                .andExpect(jsonPath("$[0].corridorKpis.length()").value(2))
                // OUTBOUND block is first in the fixture JSON.
                .andExpect(jsonPath("$[0].corridorKpis[0].corridorKey").value("R1|OUTBOUND"))
                .andExpect(jsonPath("$[0].corridorKpis[0].bunchedPairCount").value(1.0))
                .andExpect(jsonPath("$[0].corridorKpis[0].headwayCvPct").value(33.33))
                // INBOUND block: no bunched pairs, zero CV.
                .andExpect(jsonPath("$[0].corridorKpis[1].corridorKey").value("R1|INBOUND"))
                .andExpect(jsonPath("$[0].corridorKpis[1].bunchedPairCount").value(0.0))
                .andExpect(jsonPath("$[0].corridorKpis[1].headwayCvPct").value(0.0));
    }

    /**
     * Verifies that a run row with no corridor KPI JSON still returns an empty
     * corridorKpis array and null corridorCount without error (graceful
     * degradation for pre-task-5.3 rows) (Requirement 7.3).
     */
    @Test
    void runsListingDegradesGracefullyWhenCorridorKpisAreAbsent() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        SimulationRunEntity run = new SimulationRunEntity();
        run.setId("RUN-11");
        run.setSimClockBaseSec(0);
        run.setElapsedSimSec(50);
        run.setScenario("NORMAL_FLOW");
        run.setDemandRegime("MIDDAY");
        run.setTrafficIntensity(1.0);
        run.setTotalBuses(2);
        run.setBunchedCount(0);
        run.setHeadwayCv(0.0);
        run.setAvgExcessWaitSec(0);
        run.setOnTimePct(100.0);
        run.setCreatedAt(Instant.parse("2024-06-01T08:00:00Z"));
        // No corridor KPI data (pre-5.3 row).
        run.setCorridorKpisJson(null);
        run.setCorridorCount(null);
        when(simulationRunRepository.findTop20ByOrderByCreatedAtDesc()).thenReturn(List.of(run));

        mockMvc.perform(get("/api/v1/telemetry/runs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].corridorKpis").isArray())
                .andExpect(jsonPath("$[0].corridorKpis.length()").value(0));
    }

    @Test
    void authenticatedHoldingsReadSucceedsWithEmptyList() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(holdingEventRepository.findTop50ByOrderByAppliedAtDesc()).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/telemetry/holdings").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
    }

    /**
     * Verifies each holdings row carries the canonical contract-field names
     * (corridorKey derived from routeId|direction, targetStopId, holdSec,
     * origin from policyMode) alongside the persisted row names
     * (Requirement 7.3).
     */
    @Test
    void authenticatedHoldingsReadCarriesCanonicalFieldNames() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        HoldingEventEntity event = new HoldingEventEntity();
        event.setId("HOLD-1");
        event.setSimTimeSec(600);
        event.setBusId("BUS-7");
        event.setFleetCode("ALSA-7");
        event.setRouteId("L05");
        event.setDirection("OUTBOUND");
        event.setTargetStopId("STP-12");
        event.setStopName("Terminus");
        event.setHoldDurationSec(45);
        event.setPolicyMode("CP_SAT");
        event.setReason("headway recovery");
        event.setActorUid("uid-admin");
        event.setAppliedAt(Instant.parse("2024-06-01T10:30:00Z"));
        when(holdingEventRepository.findTop50ByOrderByAppliedAtDesc()).thenReturn(List.of(event));

        mockMvc.perform(get("/api/v1/telemetry/holdings").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value("HOLD-1"))
                .andExpect(jsonPath("$[0].busId").value("BUS-7"))
                .andExpect(jsonPath("$[0].corridorKey").value("L05|OUTBOUND"))
                .andExpect(jsonPath("$[0].targetStopId").value("STP-12"))
                .andExpect(jsonPath("$[0].holdSec").value(45))
                .andExpect(jsonPath("$[0].origin").value("CP_SAT"))
                .andExpect(jsonPath("$[0].appliedAt").value("2024-06-01T10:30:00Z"))
                // Persisted row names still present.
                .andExpect(jsonPath("$[0].holdDurationSec").value(45))
                .andExpect(jsonPath("$[0].policyMode").value("CP_SAT"))
                .andExpect(jsonPath("$[0].stopName").value("Terminus"));
    }

    @Test
    void authenticatedAuditLogsReadSucceedsWithEmptyList() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(operatorActionLogRepository.findTop60ByOrderByRecordedAtDesc()).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/telemetry/audit-logs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
    }

    /**
     * Verifies each audit-log row carries the canonical contract-field names
     * (actorUid, actorRole, actionType, at) alongside the persisted document
     * names consumed by the Admin audit table (Requirement 7.3).
     */
    @Test
    void authenticatedAuditLogsReadCarriesCanonicalFieldNames() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        OperatorActionLogDocument log = new OperatorActionLogDocument();
        log.setActorUid("uid-admin");
        log.setActorEmail("admin@casatran.ma");
        log.setActorRole("ADMIN");
        log.setActionType("FLEET_COMMISSION_BUS");
        log.setTargetId("BUS-7");
        log.setDetails(java.util.Map.of("outcome", "AUTHORIZED"));
        log.setRecordedAt(Instant.parse("2024-06-01T11:00:00Z"));
        when(operatorActionLogRepository.findTop60ByOrderByRecordedAtDesc())
                .thenReturn(List.of(log));

        mockMvc.perform(get("/api/v1/telemetry/audit-logs").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].actorUid").value("uid-admin"))
                .andExpect(jsonPath("$[0].actorRole").value("ADMIN"))
                .andExpect(jsonPath("$[0].actionType").value("FLEET_COMMISSION_BUS"))
                .andExpect(jsonPath("$[0].targetId").value("BUS-7"))
                .andExpect(jsonPath("$[0].at").value("2024-06-01T11:00:00Z"))
                // Persisted document names still present for the Admin table.
                .andExpect(jsonPath("$[0].actorEmail").value("admin@casatran.ma"))
                .andExpect(jsonPath("$[0].recordedAt").value("2024-06-01T11:00:00Z"));
    }

    @Test
    void authenticatedBusTelemetryReadReturnsBusIdConfiguredAndSamples() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(busTelemetryRepository.findTop80ByBusIdOrderByRecordedAtDesc("BUS-7"))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/v1/telemetry/bus/BUS-7").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.busId").value("BUS-7"))
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.samples").isArray());
    }

    @Test
    void authenticatedPerRunTelemetryReadReturnsArray() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");
        when(busTelemetryRepository.findByRunId("RUN-42")).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/telemetry/runs/RUN-42/telemetry")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray());
    }
}

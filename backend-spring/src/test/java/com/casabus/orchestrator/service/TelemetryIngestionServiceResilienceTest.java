package com.casabus.orchestrator.service;

import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.dao.DataAccessResourceFailureException;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

/**
 * Focused resilience tests for the broadcast-first invariant (Requirements 9.1, 9.5,
 * task 6.3).
 *
 * <p>These tests verify four specific invariants:
 * <ol>
 *   <li>Snapshot broadcast fires even when {@link SimulationRunRepository#save} throws.</li>
 *   <li>Snapshot broadcast fires even when {@link BusTelemetryRepository#saveAll} throws.</li>
 *   <li>A {@code stop_passage} MongoDB {@code save()} failure does not throw to the caller.</li>
 *   <li>An {@code ml_audit} MongoDB {@code save()} failure does not throw to the caller.</li>
 * </ol>
 */
class TelemetryIngestionServiceResilienceTest {

    private static final String SNAPSHOT_TOPIC = "transit/telemetry/snapshot";

    private final ObjectMapper mapper = new ObjectMapper();

    private final SimulationRunRepository runRepository       = mock(SimulationRunRepository.class);
    private final HoldingEventRepository  holdingRepository   = mock(HoldingEventRepository.class);
    private final BusTelemetryRepository  telemetryRepository = mock(BusTelemetryRepository.class);
    private final StopPassageRepository   stopPassageRepo     = mock(StopPassageRepository.class);
    private final MlPredictionAuditRepository mlAuditRepo     = mock(MlPredictionAuditRepository.class);
    private final TransitDashboardWebSocketHandler wsHandler  = mock(TransitDashboardWebSocketHandler.class);

    private TelemetryIngestionService service() {
        CorridorKpiService kpiService = new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5);
        return new TelemetryIngestionService(
                runRepository, holdingRepository, telemetryRepository,
                stopPassageRepo, mlAuditRepo, kpiService, wsHandler);
    }

    /** Minimal valid snapshot payload carrying one bus. */
    private String minimalSnapshot() {
        ObjectNode snapshot = mapper.createObjectNode();
        ObjectNode config = snapshot.putObject("config");
        config.put("simTimeSec", 100);
        config.put("simClockBaseSec", 0);
        config.put("trafficScenario", "NORMAL_FLOW");
        config.put("sourceMode", "BUILTIN_SUMO");
        ObjectNode kpis = snapshot.putObject("kpis");
        kpis.put("totalBuses", 1);
        kpis.put("bunchedPairsCount", 0);
        kpis.put("headwayCV", 0.0);
        snapshot.withArray("buses").addObject()
                .put("busId", "B1")
                .put("routeId", "R1")
                .put("direction", "OUTBOUND");
        return snapshot.toString();
    }

    // ----------------------------------------------------------------
    // 1. Broadcast fires even when SimulationRunRepository.save() throws
    // ----------------------------------------------------------------

    /**
     * When {@code SimulationRunRepository.save()} throws a
     * {@link DataAccessResourceFailureException} (simulating a Relational Store
     * outage), the WebSocket broadcast that fired before the persistence call
     * must still have been invoked, and the exception must not propagate to the
     * caller (Requirements 9.1, 9.5).
     */
    @Test
    void broadcastFiresEvenWhenRunRepositorySaveThrows() {
        doThrow(new DataAccessResourceFailureException("PG down"))
                .when(runRepository).save(any());

        // Must not throw at all.
        assertDoesNotThrow(() ->
                service().processTelemetryMessage(SNAPSHOT_TOPIC, minimalSnapshot()));

        // The broadcast must have been called despite the subsequent PG failure.
        verify(wsHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());

        // The service must still report the snapshot as broadcast (isBroadcasting() == true).
        TelemetryIngestionService svc = service();
        doThrow(new DataAccessResourceFailureException("PG down")).when(runRepository).save(any());
        svc.processTelemetryMessage(SNAPSHOT_TOPIC, minimalSnapshot());
        assertNotNull(svc.getLastSnapshotAt(),
                "lastSnapshotAt must be set even when runRepository.save() throws");
    }

    /**
     * The broadcast call happens strictly before the runRepository.save() call;
     * InOrder verifies this ordering contract (Requirement 9.1 broadcast-first).
     */
    @Test
    void broadcastPrecedesRunRepositorySaveInCallOrder() {
        doThrow(new DataAccessResourceFailureException("PG down"))
                .when(runRepository).save(any());

        // Even though save() throws, it must be invoked after broadcastSnapshot.
        // We capture the inOrder to verify the ordering up to the point of the throw.
        TelemetryIngestionService svc = service();
        svc.processTelemetryMessage(SNAPSHOT_TOPIC, minimalSnapshot());

        InOrder inOrder = inOrder(wsHandler, runRepository);
        inOrder.verify(wsHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());
        // runRepository.save was attempted after the broadcast (even though it threw).
        inOrder.verify(runRepository, times(1)).save(any());
    }

    // ----------------------------------------------------------------
    // 2. Broadcast fires even when BusTelemetryRepository.saveAll() throws
    // ----------------------------------------------------------------

    /**
     * When {@code BusTelemetryRepository.saveAll()} throws (simulating a
     * Telemetry Store / MongoDB outage on the bus-telemetry batch), the
     * broadcast that completed before persistence must have fired, and the
     * exception must not propagate (Requirements 9.1, 9.5).
     */
    @Test
    void broadcastFiresEvenWhenBusTelemetryRepositorySaveAllThrows() {
        doThrow(new RuntimeException("MongoDB saveAll failed — Telemetry Store down"))
                .when(telemetryRepository).saveAll(any());

        assertDoesNotThrow(() ->
                service().processTelemetryMessage(SNAPSHOT_TOPIC, minimalSnapshot()));

        // Broadcast must have been invoked regardless of the MongoDB failure.
        verify(wsHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());
    }

    /**
     * The broadcast call happens before {@code BusTelemetryRepository.saveAll()};
     * InOrder verifies the ordering (Requirement 9.1 broadcast-first).
     */
    @Test
    void broadcastPrecedesBusTelemetryBatchInCallOrder() {
        doThrow(new RuntimeException("MongoDB saveAll failed"))
                .when(telemetryRepository).saveAll(any());

        TelemetryIngestionService svc = service();
        svc.processTelemetryMessage(SNAPSHOT_TOPIC, minimalSnapshot());

        InOrder inOrder = inOrder(wsHandler, telemetryRepository);
        inOrder.verify(wsHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());
        inOrder.verify(telemetryRepository, times(1)).saveAll(any());
    }

    // ----------------------------------------------------------------
    // 3. stop_passage MongoDB save() failure does not throw to caller
    // ----------------------------------------------------------------

    /**
     * When the MongoDB {@code save()} call in {@code ingestStopPassage} throws
     * a {@link RuntimeException}, the exception must be caught and must not
     * propagate to the MQTT listener (Requirements 9.1, 9.5).
     */
    @Test
    void stopPassageMongoSaveFailureDoesNotThrowToCaller() {
        doThrow(new RuntimeException("MongoDB stop_passage save failed — Telemetry Store down"))
                .when(stopPassageRepo).save(any());

        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"busId\":\"B1\","
                + "\"stopId\":\"S1\","
                + "\"direction\":\"OUTBOUND\""
                + "}";

        // The exception must be absorbed; the caller (MQTT listener) must not see it.
        assertDoesNotThrow(() ->
                service().processTelemetryMessage("transit/telemetry/stop_passage", payload));

        // The save was attempted (validation passed) but the exception was swallowed.
        verify(stopPassageRepo, times(1)).save(any());
    }

    /**
     * A second well-formed stop_passage message received after the first save()
     * threw must still be processed independently (subsequent-message isolation).
     */
    @Test
    void stopPassageSubsequentMessageStillProcessedAfterSaveFailure() {
        when(stopPassageRepo.save(any()))
                .thenThrow(new RuntimeException("MongoDB down"))
                .thenReturn(null);  // second call succeeds

        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"busId\":\"B1\","
                + "\"stopId\":\"S1\""
                + "}";

        TelemetryIngestionService svc = service();

        // First message: save throws — exception must not propagate.
        assertDoesNotThrow(() -> svc.processTelemetryMessage("transit/telemetry/stop_passage", payload));
        // Second message: save succeeds; still called, no exception.
        assertDoesNotThrow(() -> svc.processTelemetryMessage("transit/telemetry/stop_passage", payload));

        verify(stopPassageRepo, times(2)).save(any());
    }

    // ----------------------------------------------------------------
    // 4. ml_audit MongoDB save() failure does not throw to caller
    // ----------------------------------------------------------------

    /**
     * When the MongoDB {@code save()} call in {@code ingestMlAudit} throws, the
     * exception must be caught and must not propagate to the MQTT listener
     * (Requirements 9.1, 9.5).
     */
    @Test
    void mlAuditMongoSaveFailureDoesNotThrowToCaller() {
        doThrow(new RuntimeException("MongoDB ml_audit save failed — Telemetry Store down"))
                .when(mlAuditRepo).save(any());

        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"busId\":\"B1\","
                + "\"predictedSegmentEtaSec\":60.0,"
                + "\"actualSegmentEtaSec\":55.0,"
                + "\"bunchingProb\":0.0,"
                + "\"bunchingObserved\":false"
                + "}";

        assertDoesNotThrow(() ->
                service().processTelemetryMessage("transit/telemetry/ml_audit", payload));

        verify(mlAuditRepo, times(1)).save(any());
    }

    /**
     * A second well-formed ml_audit message received after the first save()
     * threw must still be processed independently (subsequent-message isolation).
     */
    @Test
    void mlAuditSubsequentMessageStillProcessedAfterSaveFailure() {
        when(mlAuditRepo.save(any()))
                .thenThrow(new RuntimeException("MongoDB down"))
                .thenReturn(null);  // second call succeeds

        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"busId\":\"B1\","
                + "\"bunchingProb\":0.0,"
                + "\"bunchingObserved\":false"
                + "}";

        TelemetryIngestionService svc = service();
        assertDoesNotThrow(() -> svc.processTelemetryMessage("transit/telemetry/ml_audit", payload));
        assertDoesNotThrow(() -> svc.processTelemetryMessage("transit/telemetry/ml_audit", payload));

        verify(mlAuditRepo, times(2)).save(any());
    }
}

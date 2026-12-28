package com.casabus.orchestrator.pipeline;

import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import com.casabus.orchestrator.domain.mongo.BusTelemetryDocument;
import com.casabus.orchestrator.domain.mongo.MlPredictionAuditDocument;
import com.casabus.orchestrator.domain.mongo.StopPassageDocument;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.service.CorridorKpiService;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

import java.util.List;
import java.util.stream.StreamSupport;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/**
 * Pipeline integration tests that assemble real service collaborators and
 * verify end-to-end data flow across the ingestion pipeline (Task 8.3).
 *
 * <p>These tests wire the real {@link TelemetryIngestionService} against mocked
 * repositories to validate the cross-cutting invariants that the individual
 * unit-test slices only verify in isolation:</p>
 *
 * <ol>
 *   <li><b>Broadcast-before-persistence ordering</b> (Requirements 9.1, 9.2):
 *       a snapshot entering {@code processTelemetryMessage()} must trigger a
 *       WebSocket broadcast call that completes before both the relational
 *       run-row write and the telemetry document batch.</li>
 *   <li><b>All three pipeline outputs produced</b> (Requirements 9.1, 9.2):
 *       a single snapshot message produces exactly one WS broadcast, one run
 *       row, and one telemetry-document batch — in that order.</li>
 *   <li><b>Stop-passage events persist to Telemetry Store</b> (Requirements 3.4,
 *       9.3): a {@code stop_passage} MQTT message produces exactly one
 *       {@link StopPassageDocument} with all required fields populated.</li>
 *   <li><b>ML-audit events persist to Telemetry Store</b> (Requirements 3.4,
 *       9.3): an {@code ml_audit} MQTT message with terminal ETA fields produces
 *       a complete {@link MlPredictionAuditDocument} with all fields populated.</li>
 *   <li><b>Broadcast path is independent of persistence failures</b>
 *       (Requirements 9.1, 9.5): when both the relational store write and the
 *       telemetry-document batch fail, the WebSocket broadcast still fires and
 *       the service remains in the broadcasting state.</li>
 *   <li><b>Per-corridor KPIs accompany the run row</b> (Requirements 5.4, 9.2):
 *       the persisted run row carries a non-null corridorKpisJson containing
 *       one block per (routeId, direction) corridor, with bunchedPairCount and
 *       headwayCvPct populated.</li>
 * </ol>
 *
 * <p>The holding-apply dispatch (Requirements 6.1, 6.4) and GTFS import/export
 * round-trip (Requirements 10.2, 10.3) are already exhaustively covered by
 * {@code DispatchHoldingSliceTest} and {@code GtfsIngestionServiceTest}
 * respectively; this class does not duplicate those scenarios but references
 * the coverage via documentation.</p>
 *
 * <p>ML provenance passthrough (Requirements 11.1, 11.3) is already covered
 * by {@code MlEndpointProvenanceSliceTest} and
 * {@code FastApiOptimizationClientPassthroughTest}.</p>
 */
class PipelineIntegrationTest {

    private static final String SNAPSHOT_TOPIC = "transit/telemetry/snapshot";
    private static final String STOP_PASSAGE_TOPIC = "transit/telemetry/stop_passage";
    private static final String ML_AUDIT_TOPIC = "transit/telemetry/ml_audit";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    // Real CorridorKpiService; mocked repositories.
    private final SimulationRunRepository runRepository = mock(SimulationRunRepository.class);
    private final HoldingEventRepository holdingRepository = mock(HoldingEventRepository.class);
    private final BusTelemetryRepository telemetryRepository = mock(BusTelemetryRepository.class);
    private final StopPassageRepository stopPassageRepository = mock(StopPassageRepository.class);
    private final MlPredictionAuditRepository mlAuditRepository = mock(MlPredictionAuditRepository.class);
    private final TransitDashboardWebSocketHandler webSocketHandler =
            mock(TransitDashboardWebSocketHandler.class);

    private TelemetryIngestionService ingestion;

    @BeforeEach
    void setUp() {
        CorridorKpiService kpiService = new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5);
        ingestion = new TelemetryIngestionService(
                runRepository, holdingRepository, telemetryRepository,
                stopPassageRepository, mlAuditRepository, kpiService, webSocketHandler);
    }

    // ===================================================================
    // 1. Broadcast fires before persistence — both relational and Mongo
    //    (Requirements 9.1, 9.2)
    // ===================================================================

    /**
     * When a snapshot message arrives, the WebSocket broadcast must fire
     * before the run row is written to the Relational Store AND before the
     * telemetry-document batch is written to the Telemetry Store.
     *
     * <p>InOrder verifies the sequential call order across the three outputs:
     * broadcast → save (run row) → saveAll (telemetry batch).
     */
    @Test
    void snapshotProcessingBroadcastsBeforeRelationalAndMongoWrites() {
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, twoCorridorSnapshot(100));

        InOrder order = inOrder(webSocketHandler, runRepository, telemetryRepository);
        order.verify(webSocketHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());
        order.verify(runRepository, times(1)).save(any(SimulationRunEntity.class));
        order.verify(telemetryRepository, times(1)).saveAll(any());
    }

    // ===================================================================
    // 2. All three pipeline outputs produced in one message (Req 9.1, 9.2)
    // ===================================================================

    /**
     * A single snapshot message must produce exactly one broadcast call, one
     * run-row write, one telemetry-batch write, and no stop-passage or
     * ml-audit writes. This verifies the pipeline does not fan-out or
     * short-circuit any output.
     */
    @Test
    void singleSnapshotProducesAllThreePipelineOutputs() {
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, twoCorridorSnapshot(100));

        // Exactly one of each output.
        verify(webSocketHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());
        verify(runRepository, times(1)).save(any(SimulationRunEntity.class));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<BusTelemetryDocument>> docsCaptor =
                ArgumentCaptor.forClass((Class<List<BusTelemetryDocument>>) (Class<?>) List.class);
        verify(telemetryRepository, times(1)).saveAll(docsCaptor.capture());
        // Two buses in the fixture snapshot → two telemetry documents.
        assertEquals(2, docsCaptor.getValue().size(),
                "telemetry batch must contain one document per bus in the snapshot");

        // No stop-passage or ml-audit writes from a snapshot message.
        verify(stopPassageRepository, times(0)).save(any());
        verify(mlAuditRepository, times(0)).save(any());
    }

    // ===================================================================
    // 3. Per-corridor KPIs in the run row (Requirements 5.4, 9.2)
    // ===================================================================

    /**
     * The persisted run row must carry a corridorKpisJson with one block per
     * (routeId, direction) corridor from the fixture snapshot.  The blocks
     * must include bunchedPairCount and headwayCvPct (Requirements 5.4, 9.2).
     */
    @Test
    void persistedRunRowCarriesPerCorridorKpisForBothDirections() throws Exception {
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, twoCorridorSnapshot(100));

        ArgumentCaptor<SimulationRunEntity> runCaptor =
                ArgumentCaptor.forClass(SimulationRunEntity.class);
        verify(runRepository).save(runCaptor.capture());
        SimulationRunEntity run = runCaptor.getValue();

        // Scalar KPIs present.
        assertEquals(2, run.getTotalBuses());

        // Corridor KPI JSON present and parses to exactly 2 blocks.
        assertNotNull(run.getCorridorKpisJson(),
                "corridorKpisJson must be populated when corridor derivation succeeds");
        JsonNode corridorKpis = MAPPER.readTree(run.getCorridorKpisJson());
        assertTrue(corridorKpis.isArray());
        assertEquals(2, corridorKpis.size(),
                "one corridor KPI block per direction must be present");

        // Both corridor keys must appear.
        List<String> corridorKeys = StreamSupport.stream(corridorKpis.spliterator(), false)
                .map(node -> node.path("corridorKey").asText())
                .toList();
        assertTrue(corridorKeys.contains("R1|OUTBOUND"), "R1|OUTBOUND corridor block missing");
        assertTrue(corridorKeys.contains("R1|INBOUND"), "R1|INBOUND corridor block missing");

        // Each block must carry bunchedPairCount and headwayCvPct.
        for (JsonNode block : corridorKpis) {
            assertTrue(block.has("bunchedPairCount"),
                    "corridor block missing bunchedPairCount: " + block);
            assertTrue(block.has("headwayCvPct"),
                    "corridor block missing headwayCvPct: " + block);
        }
    }

    // ===================================================================
    // 4. Stop-passage events persist to Telemetry Store (Req 3.4, 9.3)
    // ===================================================================

    /**
     * A well-formed stop_passage MQTT message must produce exactly one
     * StopPassageDocument persisted with all required fields populated.
     * No snapshot writes (run row or telemetry batch) must occur.
     * Requirements 3.4, 9.3.
     */
    @Test
    void stopPassageMqttMessagePersistsCompleteDocumentToTelemetryStore() {
        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"direction\":\"OUTBOUND\","
                + "\"busId\":\"B1\","
                + "\"fleetCode\":\"FC-B1\","
                + "\"stopId\":\"S5\","
                + "\"stopName\":\"Central Bus Hub\","
                + "\"distMeters\":2500.0,"
                + "\"simTimeSec\":1800,"
                + "\"actualTravelSec\":110.0,"
                + "\"kinematicBaseSec\":90.0,"
                + "\"dwellSec\":15.0,"
                + "\"waitingPax\":12,"
                + "\"passengerLoad\":45,"
                + "\"congestionIdx\":1.6,"
                + "\"forwardHeadwaySec\":480.0"
                + "}";

        ingestion.processTelemetryMessage(STOP_PASSAGE_TOPIC, payload);

        // Exactly one stop-passage document persisted.
        ArgumentCaptor<StopPassageDocument> captor =
                ArgumentCaptor.forClass(StopPassageDocument.class);
        verify(stopPassageRepository, times(1)).save(captor.capture());
        StopPassageDocument doc = captor.getValue();

        assertEquals("R1", doc.getRouteId());
        assertEquals("OUTBOUND", doc.getDirection());
        assertEquals("B1", doc.getBusId());
        assertEquals("FC-B1", doc.getFleetCode());
        assertEquals("S5", doc.getStopId());
        assertEquals("Central Bus Hub", doc.getStopName());
        assertEquals(2500.0, doc.getDistMeters(), 1e-9);
        assertEquals(1800L, doc.getSimTimeSec());
        assertEquals(110.0, doc.getActualTravelSec(), 1e-9);
        assertEquals(90.0, doc.getKinematicBaseSec(), 1e-9);
        assertEquals(15.0, doc.getDwellSec(), 1e-9);
        assertEquals(12, doc.getWaitingPax());
        assertEquals(45, doc.getPassengerLoad());
        assertEquals(1.6, doc.getCongestionIdx(), 1e-9);
        assertEquals(480.0, doc.getForwardHeadwaySec(), 1e-9);
        assertNotNull(doc.getRecordedAt());

        // No run row or telemetry batch from a stop_passage message.
        verify(runRepository, times(0)).save(any());
        verify(telemetryRepository, times(0)).saveAll(any());
    }

    // ===================================================================
    // 5. ML-audit events persist to Telemetry Store (Req 3.4, 9.3)
    // ===================================================================

    /**
     * An ml_audit MQTT message carrying both Segment ETA and Terminal ETA
     * prediction fields must produce a complete MlPredictionAuditDocument
     * with all fields populated and non-null terminal ETA values.
     * Requirements 3.4, 9.3.
     */
    @Test
    void mlAuditMqttMessageWithTerminalEtaPersistsCompleteDocumentToTelemetryStore() {
        String payload = "{"
                + "\"runId\":\"RUN-PIPELINE-001\","
                + "\"routeId\":\"R1\","
                + "\"direction\":\"OUTBOUND\","
                + "\"busId\":\"B1\","
                + "\"engine\":\"FASTAPI_XGBOOST\","
                + "\"predictedSegmentEtaSec\":80.0,"
                + "\"actualSegmentEtaSec\":75.0,"
                + "\"predictedTerminalEtaSec\":620.0,"
                + "\"actualTerminalEtaSec\":590.0,"
                + "\"bunchingProb\":0.08,"
                + "\"bunchingObserved\":false,"
                + "\"simTimeSec\":3600"
                + "}";

        ingestion.processTelemetryMessage(ML_AUDIT_TOPIC, payload);

        ArgumentCaptor<MlPredictionAuditDocument> captor =
                ArgumentCaptor.forClass(MlPredictionAuditDocument.class);
        verify(mlAuditRepository, times(1)).save(captor.capture());
        MlPredictionAuditDocument doc = captor.getValue();

        assertEquals("RUN-PIPELINE-001", doc.getRunId());
        assertEquals("R1", doc.getRouteId());
        assertEquals("OUTBOUND", doc.getDirection());
        assertEquals("B1", doc.getBusId());
        assertEquals("FASTAPI_XGBOOST", doc.getEngine());
        assertEquals(80.0, doc.getPredictedSegmentEtaSec(), 1e-9);
        assertEquals(75.0, doc.getActualSegmentEtaSec(), 1e-9);
        // Terminal ETA fields must be populated, not null (Requirement 3.4).
        assertNotNull(doc.getPredictedTerminalEtaSec(),
                "predictedTerminalEtaSec must be populated from ml_audit payload");
        assertNotNull(doc.getActualTerminalEtaSec(),
                "actualTerminalEtaSec must be populated from ml_audit payload");
        assertEquals(620.0, doc.getPredictedTerminalEtaSec(), 1e-9);
        assertEquals(590.0, doc.getActualTerminalEtaSec(), 1e-9);
        assertEquals(0.08, doc.getBunchingProb(), 1e-9);
        assertFalse(doc.getBunchingObserved());
        assertEquals(3600L, doc.getSimTimeSec());
        assertNotNull(doc.getRecordedAt());

        // No run row or telemetry batch from an ml_audit message.
        verify(runRepository, times(0)).save(any());
        verify(telemetryRepository, times(0)).saveAll(any());
    }

    // ===================================================================
    // 6. Broadcast fires even when both stores fail (Req 9.1, 9.5)
    // ===================================================================

    /**
     * When both the relational store write and the Telemetry Store batch
     * fail (simulating a full infrastructure outage), the WebSocket broadcast
     * that fired before the persistence must still have been invoked, the
     * exception must not propagate to the caller, and the service must remain
     * in the broadcasting state.
     * Requirements 9.1, 9.5.
     */
    @Test
    void broadcastFiresEvenWhenBothStoresFail() {
        org.mockito.Mockito.doThrow(new RuntimeException("PG down"))
                .when(runRepository).save(any());
        org.mockito.Mockito.doThrow(new RuntimeException("Mongo down"))
                .when(telemetryRepository).saveAll(any());

        // Must not throw.
        org.junit.jupiter.api.Assertions.assertDoesNotThrow(() ->
                ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, twoCorridorSnapshot(200)));

        // The broadcast must still have been called.
        verify(webSocketHandler, times(1)).broadcastSnapshot(anyString(), anyString(), any());

        // The service must report itself as broadcasting (last snapshot arrived).
        assertTrue(ingestion.isBroadcasting(),
                "service must remain broadcasting even after dual store failure");
        assertNotNull(ingestion.getLastSnapshotAt(),
                "lastSnapshotAt must be recorded even after store failures");
    }

    // ===================================================================
    // helpers
    // ===================================================================

    /**
     * Builds a minimal snapshot JSON with two buses: B1 on R1|OUTBOUND and
     * B2 on R1|INBOUND. Used to exercise two-corridor KPI derivation.
     */
    private static String twoCorridorSnapshot(long simTimeSec) {
        ObjectNode snapshot = MAPPER.createObjectNode();
        ObjectNode config = snapshot.putObject("config");
        config.put("simTimeSec", simTimeSec);
        config.put("simClockBaseSec", 0);
        config.put("trafficScenario", "NORMAL_FLOW");
        config.put("sourceMode", "BUILTIN_SUMO");
        ObjectNode kpis = snapshot.putObject("kpis");
        kpis.put("totalBuses", 2);
        kpis.put("bunchedPairsCount", 0);
        kpis.put("headwayCV", 0.0);
        snapshot.withArray("routes").addObject()
                .put("routeId", "R1")
                .put("totalLengthMeters", 3000);
        ArrayNode buses = snapshot.withArray("buses");
        ObjectNode outbound = buses.addObject();
        outbound.put("busId", "B1");
        outbound.put("routeId", "R1");
        outbound.put("direction", "OUTBOUND");
        outbound.put("distanceAlongRouteMeters", 1500);
        outbound.put("forwardHeadwaySec", 480);
        outbound.put("scheduledHeadwaySec", 480);
        outbound.put("state", "RUNNING");
        outbound.put("activeHoldRemainingSec", 0);
        outbound.putObject("predictions").put("nextStopEtaSec", 60).put("terminusEtaSec", 480);
        ObjectNode inbound = buses.addObject();
        inbound.put("busId", "B2");
        inbound.put("routeId", "R1");
        inbound.put("direction", "INBOUND");
        inbound.put("distanceAlongRouteMeters", 2000);
        inbound.put("forwardHeadwaySec", 480);
        inbound.put("scheduledHeadwaySec", 480);
        inbound.put("state", "RUNNING");
        inbound.put("activeHoldRemainingSec", 0);
        return snapshot.toString();
    }
}

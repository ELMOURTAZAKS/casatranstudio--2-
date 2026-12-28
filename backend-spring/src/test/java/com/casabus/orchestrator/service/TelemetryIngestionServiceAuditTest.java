package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.mongo.MlPredictionAuditDocument;
import com.casabus.orchestrator.domain.mongo.StopPassageDocument;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Unit tests for stop_passage and ml_audit ingestion paths.
 * Requirements 3.4, 9.3 (task 6.1).
 *
 * <p>Coverage:
 * <ul>
 *   <li>stop_passage with all required fields persists a complete StopPassageDocument.</li>
 *   <li>ml_audit with segment + terminal ETA fields persists a complete MlPredictionAuditDocument
 *       including nullable terminal fields.</li>
 *   <li>ml_audit without terminal ETA fields persists with null terminal fields (no crash).</li>
 *   <li>Malformed stop_passage (missing busId) logs a warning and skips save.</li>
 *   <li>Malformed ml_audit (missing routeId) logs a warning and skips save.</li>
 * </ul>
 */
class TelemetryIngestionServiceAuditTest {

    private final SimulationRunRepository runRepository       = mock(SimulationRunRepository.class);
    private final HoldingEventRepository  holdingRepository   = mock(HoldingEventRepository.class);
    private final BusTelemetryRepository  telemetryRepository = mock(BusTelemetryRepository.class);
    private final StopPassageRepository   stopPassageRepo     = mock(StopPassageRepository.class);
    private final MlPredictionAuditRepository mlAuditRepo     = mock(MlPredictionAuditRepository.class);
    private final TransitDashboardWebSocketHandler wsHandler  = mock(TransitDashboardWebSocketHandler.class);
    private final CorridorKpiService kpiService               =
            new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5);

    private TelemetryIngestionService service() {
        return new TelemetryIngestionService(
                runRepository, holdingRepository, telemetryRepository,
                stopPassageRepo, mlAuditRepo, kpiService, wsHandler);
    }

    // ================================================================
    //  stop_passage
    // ================================================================

    /**
     * A well-formed stop_passage payload with every required field must result
     * in exactly one StopPassageDocument persisted, with all fields populated
     * without truncation.  Requirements 3.4, 9.3.
     */
    @Test
    void stopPassageWithAllFieldsPersistedComplete() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"direction\":\"OUTBOUND\","
                + "\"busId\":\"B42\","
                + "\"fleetCode\":\"FC-7\","
                + "\"stopId\":\"S10\","
                + "\"stopName\":\"Central Station\","
                + "\"distMeters\":1500.5,"
                + "\"simTimeSec\":3600,"
                + "\"actualTravelSec\":95.0,"
                + "\"kinematicBaseSec\":80.0,"
                + "\"dwellSec\":12.5,"
                + "\"waitingPax\":7,"
                + "\"passengerLoad\":23,"
                + "\"congestionIdx\":1.4,"
                + "\"forwardHeadwaySec\":420.0"
                + "}";

        service().processTelemetryMessage("transit/telemetry/stop_passage", payload);

        ArgumentCaptor<StopPassageDocument> captor =
                ArgumentCaptor.forClass(StopPassageDocument.class);
        verify(stopPassageRepo, times(1)).save(captor.capture());

        StopPassageDocument doc = captor.getValue();
        assertEquals("R1",               doc.getRouteId());
        assertEquals("OUTBOUND",         doc.getDirection());
        assertEquals("B42",              doc.getBusId());
        assertEquals("FC-7",             doc.getFleetCode());
        assertEquals("S10",              doc.getStopId());
        assertEquals("Central Station",  doc.getStopName());
        assertEquals(1500.5,             doc.getDistMeters(),   1e-9);
        assertEquals(3600L,              doc.getSimTimeSec());
        assertEquals(95.0,               doc.getActualTravelSec(),   1e-9);
        assertEquals(80.0,               doc.getKinematicBaseSec(),  1e-9);
        assertEquals(12.5,               doc.getDwellSec(),           1e-9);
        assertEquals(7,                  doc.getWaitingPax());
        assertEquals(23,                 doc.getPassengerLoad());
        assertEquals(1.4,                doc.getCongestionIdx(),     1e-9);
        assertEquals(420.0,              doc.getForwardHeadwaySec(), 1e-9);
        assertNotNull(doc.getRecordedAt());
    }

    /**
     * A stop_passage payload with an alternate spelling "waitingPassengers"
     * must still map to waitingPax.
     */
    @Test
    void stopPassageAcceptsAlternateWaitingPassengersSpelling() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R2\","
                + "\"direction\":\"INBOUND\","
                + "\"busId\":\"B5\","
                + "\"stopId\":\"S3\","
                + "\"waitingPassengers\":4"
                + "}";

        service().processTelemetryMessage("transit/telemetry/stop_passage", payload);

        ArgumentCaptor<StopPassageDocument> captor =
                ArgumentCaptor.forClass(StopPassageDocument.class);
        verify(stopPassageRepo, times(1)).save(captor.capture());
        assertEquals(4, captor.getValue().getWaitingPax());
        assertEquals("INBOUND", captor.getValue().getDirection());
    }

    /**
     * A malformed stop_passage missing busId must log a warning and never call
     * save.  Requirements 9.3 (input validation).
     */
    @Test
    void stopPassageMissingBusIdSkipsWithoutSave() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"stopId\":\"S10\""
                + "}";

        service().processTelemetryMessage("transit/telemetry/stop_passage", payload);

        verify(stopPassageRepo, never()).save(any());
    }

    /**
     * A malformed stop_passage missing stopId must log a warning and never call
     * save.
     */
    @Test
    void stopPassageMissingStopIdSkipsWithoutSave() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"busId\":\"B1\""
                + "}";

        service().processTelemetryMessage("transit/telemetry/stop_passage", payload);

        verify(stopPassageRepo, never()).save(any());
    }

    /**
     * A malformed stop_passage missing routeId must log a warning and never
     * call save.
     */
    @Test
    void stopPassageMissingRouteIdSkipsWithoutSave() throws Exception {
        String payload = "{"
                + "\"busId\":\"B1\","
                + "\"stopId\":\"S1\""
                + "}";

        service().processTelemetryMessage("transit/telemetry/stop_passage", payload);

        verify(stopPassageRepo, never()).save(any());
    }

    // ================================================================
    //  ml_audit
    // ================================================================

    /**
     * An ml_audit payload carrying both segment and terminal ETA fields must
     * persist a complete MlPredictionAuditDocument with all terminal ETA fields
     * populated.  Requirements 3.4, 9.3.
     */
    @Test
    void mlAuditWithSegmentAndTerminalEtaFieldsPersistedComplete() throws Exception {
        String payload = "{"
                + "\"runId\":\"RUN-001\","
                + "\"routeId\":\"R1\","
                + "\"direction\":\"OUTBOUND\","
                + "\"busId\":\"B10\","
                + "\"engine\":\"FASTAPI_XGBOOST\","
                + "\"predictedSegmentEtaSec\":72.5,"
                + "\"actualSegmentEtaSec\":68.0,"
                + "\"predictedTerminalEtaSec\":540.0,"
                + "\"actualTerminalEtaSec\":510.0,"
                + "\"bunchingProb\":0.12,"
                + "\"bunchingObserved\":false,"
                + "\"simTimeSec\":7200"
                + "}";

        service().processTelemetryMessage("transit/telemetry/ml_audit", payload);

        ArgumentCaptor<MlPredictionAuditDocument> captor =
                ArgumentCaptor.forClass(MlPredictionAuditDocument.class);
        verify(mlAuditRepo, times(1)).save(captor.capture());

        MlPredictionAuditDocument doc = captor.getValue();
        assertEquals("RUN-001",            doc.getRunId());
        assertEquals("R1",                 doc.getRouteId());
        assertEquals("OUTBOUND",           doc.getDirection());
        assertEquals("B10",                doc.getBusId());
        assertEquals("FASTAPI_XGBOOST",    doc.getEngine());
        assertEquals(72.5,                 doc.getPredictedSegmentEtaSec(), 1e-9);
        assertEquals(68.0,                 doc.getActualSegmentEtaSec(),    1e-9);
        // Terminal ETA fields must be present and accurate.
        assertNotNull(doc.getPredictedTerminalEtaSec(),
                "predictedTerminalEtaSec must not be null when payload carries it");
        assertNotNull(doc.getActualTerminalEtaSec(),
                "actualTerminalEtaSec must not be null when payload carries it");
        assertEquals(540.0,                doc.getPredictedTerminalEtaSec(), 1e-9);
        assertEquals(510.0,                doc.getActualTerminalEtaSec(),    1e-9);
        assertEquals(0.12,                 doc.getBunchingProb(),            1e-9);
        assertFalse(doc.getBunchingObserved());
        assertEquals(7200L,                doc.getSimTimeSec());
        assertNotNull(doc.getRecordedAt());
    }

    /**
     * An ml_audit payload without terminal ETA fields must persist cleanly with
     * null terminal ETA fields — no NPE, no skip.  Requirements 3.4, 9.3.
     */
    @Test
    void mlAuditWithoutTerminalEtaFieldsPersistsWithNullTerminalFields() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R2\","
                + "\"direction\":\"INBOUND\","
                + "\"busId\":\"B20\","
                + "\"engine\":\"FASTAPI_XGBOOST\","
                + "\"predictedSegmentEtaSec\":55.0,"
                + "\"actualSegmentEtaSec\":60.0,"
                + "\"bunchingProb\":0.0,"
                + "\"bunchingObserved\":false,"
                + "\"simTimeSec\":1800"
                + "}";

        service().processTelemetryMessage("transit/telemetry/ml_audit", payload);

        ArgumentCaptor<MlPredictionAuditDocument> captor =
                ArgumentCaptor.forClass(MlPredictionAuditDocument.class);
        verify(mlAuditRepo, times(1)).save(captor.capture());

        MlPredictionAuditDocument doc = captor.getValue();
        assertEquals("R2",    doc.getRouteId());
        assertEquals("INBOUND", doc.getDirection());
        assertEquals(55.0,    doc.getPredictedSegmentEtaSec(), 1e-9);
        assertEquals(60.0,    doc.getActualSegmentEtaSec(),    1e-9);
        // Terminal ETA fields absent in payload → must be null, not 0.0 or any default.
        assertNull(doc.getPredictedTerminalEtaSec(),
                "predictedTerminalEtaSec must be null when payload omits it");
        assertNull(doc.getActualTerminalEtaSec(),
                "actualTerminalEtaSec must be null when payload omits it");
    }

    /**
     * An ml_audit payload using legacy field names predictedEtaSec /
     * actualEtaSec (pre-6.1 simulator output) maps correctly to segment ETA
     * fields.
     */
    @Test
    void mlAuditAcceptsLegacyEtaFieldNames() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R3\","
                + "\"busId\":\"B30\","
                + "\"predictedEtaSec\":90.0,"
                + "\"actualEtaSec\":85.0,"
                + "\"bunchingProb\":0.0,"
                + "\"bunchingObserved\":false"
                + "}";

        service().processTelemetryMessage("transit/telemetry/ml_audit", payload);

        ArgumentCaptor<MlPredictionAuditDocument> captor =
                ArgumentCaptor.forClass(MlPredictionAuditDocument.class);
        verify(mlAuditRepo, times(1)).save(captor.capture());

        MlPredictionAuditDocument doc = captor.getValue();
        assertEquals(90.0, doc.getPredictedSegmentEtaSec(), 1e-9);
        assertEquals(85.0, doc.getActualSegmentEtaSec(),    1e-9);
        assertNull(doc.getPredictedTerminalEtaSec());
        assertNull(doc.getActualTerminalEtaSec());
    }

    /**
     * An ml_audit payload with an explicit null terminal ETA value (JSON null)
     * must leave the terminal fields null — no default or coercion.
     */
    @Test
    void mlAuditWithExplicitNullTerminalEtaPersistsWithNullTerminalFields() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R4\","
                + "\"busId\":\"B40\","
                + "\"predictedSegmentEtaSec\":30.0,"
                + "\"actualSegmentEtaSec\":32.0,"
                + "\"predictedTerminalEtaSec\":null,"
                + "\"actualTerminalEtaSec\":null,"
                + "\"bunchingProb\":0.0,"
                + "\"bunchingObserved\":false"
                + "}";

        service().processTelemetryMessage("transit/telemetry/ml_audit", payload);

        ArgumentCaptor<MlPredictionAuditDocument> captor =
                ArgumentCaptor.forClass(MlPredictionAuditDocument.class);
        verify(mlAuditRepo, times(1)).save(captor.capture());
        assertNull(captor.getValue().getPredictedTerminalEtaSec());
        assertNull(captor.getValue().getActualTerminalEtaSec());
    }

    /**
     * A malformed ml_audit missing routeId must log a warning and never call
     * save.  Requirements 9.3 (input validation).
     */
    @Test
    void mlAuditMissingRouteIdSkipsWithoutSave() throws Exception {
        String payload = "{"
                + "\"busId\":\"B1\","
                + "\"predictedSegmentEtaSec\":50.0,"
                + "\"actualSegmentEtaSec\":55.0"
                + "}";

        service().processTelemetryMessage("transit/telemetry/ml_audit", payload);

        verify(mlAuditRepo, never()).save(any());
    }

    /**
     * A malformed ml_audit missing busId must log a warning and never call
     * save.
     */
    @Test
    void mlAuditMissingBusIdSkipsWithoutSave() throws Exception {
        String payload = "{"
                + "\"routeId\":\"R1\","
                + "\"predictedSegmentEtaSec\":50.0,"
                + "\"actualSegmentEtaSec\":55.0"
                + "}";

        service().processTelemetryMessage("transit/telemetry/ml_audit", payload);

        verify(mlAuditRepo, never()).save(any());
    }

    /**
     * A completely malformed (unparseable) MQTT payload must not throw and must
     * not call any repository.  Requirements 9.3 (error resilience).
     */
    @Test
    void malformedJsonPayloadDoesNotThrow() {
        assertDoesNotThrow(() ->
            service().processTelemetryMessage("transit/telemetry/stop_passage", "{broken json"));
        verify(stopPassageRepo, never()).save(any());

        assertDoesNotThrow(() ->
            service().processTelemetryMessage("transit/telemetry/ml_audit", "not-json-at-all"));
        verify(mlAuditRepo, never()).save(any());
    }
}

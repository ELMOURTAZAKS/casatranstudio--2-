package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import com.casabus.orchestrator.domain.mongo.BusTelemetryDocument;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/**
 * Throttled-persistence coverage for Requirements 5.4 and 9.2 (task 5.3):
 * each persisted simulation run row records the per-corridor bunched pair
 * counts and headway CV derived for that same snapshot, keyed by
 * (routeId, direction); the simulated-time throttle stays unchanged; and a
 * corridor KPI serialization failure still persists the run row with the
 * scalar KPI fields only.
 */
class TelemetryIngestionServicePersistenceTest {

    private static final String SNAPSHOT_TOPIC = "transit/telemetry/snapshot";

    private final ObjectMapper mapper = new ObjectMapper();

    private final SimulationRunRepository runRepository = mock(SimulationRunRepository.class);
    private final HoldingEventRepository holdingRepository = mock(HoldingEventRepository.class);
    private final BusTelemetryRepository telemetryRepository = mock(BusTelemetryRepository.class);
    private final StopPassageRepository stopPassageRepository = mock(StopPassageRepository.class);
    private final MlPredictionAuditRepository mlAuditRepository = mock(MlPredictionAuditRepository.class);
    private final TransitDashboardWebSocketHandler webSocketHandler = mock(TransitDashboardWebSocketHandler.class);

    private TelemetryIngestionService service(CorridorKpiService corridorKpiService) {
        return new TelemetryIngestionService(
                runRepository, holdingRepository, telemetryRepository,
                stopPassageRepository, mlAuditRepository, corridorKpiService, webSocketHandler);
    }

    private CorridorKpiService realKpiService() {
        return new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5);
    }

    /**
     * A derivation service whose blocks cannot be serialized: the returned
     * map carries an opaque object value Jackson refuses to render, while the
     * scalar KPI path stays intact.
     */
    private CorridorKpiService unserializableKpiService() {
        return new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5) {
            @Override
            public List<Map<String, Object>> deriveCorridorKpis(JsonNode snapshotRoot) {
                Map<String, Object> block = new LinkedHashMap<>();
                block.put("corridorKey", "R1|OUTBOUND");
                block.put("poison", new Object());
                return List.of(block);
            }
        };
    }

    /**
     * Fixture route R1 served in both directions. The OUTBOUND corridor
     * carries two buses spaced 10 m apart (a severe bunched pair) with
     * observed headways 480 s and 240 s; the INBOUND corridor carries a
     * single regular bus.
     */
    private String fixtureSnapshotJson(long simTimeSec) {
        ObjectNode snapshot = mapper.createObjectNode();
        ObjectNode config = snapshot.putObject("config");
        config.put("simTimeSec", simTimeSec);
        config.put("simClockBaseSec", 0);
        config.put("trafficScenario", "NORMAL_FLOW");
        config.put("sourceMode", "BUILTIN_SUMO");
        ObjectNode kpis = snapshot.putObject("kpis");
        kpis.put("totalBuses", 3);
        kpis.put("bunchedPairsCount", 1);
        kpis.put("headwayCV", 33.33);
        snapshot.withArray("routes").addObject().put("routeId", "R1").put("totalLengthMeters", 4000);
        ArrayNode buses = snapshot.withArray("buses");
        buses.addObject()
                .put("busId", "B1")
                .put("routeId", "R1")
                .put("direction", "OUTBOUND")
                .put("distanceAlongRouteMeters", 1000)
                .put("forwardHeadwaySec", 480)
                .put("scheduledHeadwaySec", 480);
        buses.addObject()
                .put("busId", "B2")
                .put("routeId", "R1")
                .put("direction", "OUTBOUND")
                .put("distanceAlongRouteMeters", 1010)
                .put("forwardHeadwaySec", 240)
                .put("scheduledHeadwaySec", 480);
        buses.addObject()
                .put("busId", "B3")
                .put("routeId", "R1")
                .put("direction", "INBOUND")
                .put("distanceAlongRouteMeters", 2000)
                .put("forwardHeadwaySec", 480)
                .put("scheduledHeadwaySec", 480);
        return snapshot.toString();
    }

    private SimulationRunEntity solePersistedRun() {
        ArgumentCaptor<SimulationRunEntity> captor =
                ArgumentCaptor.forClass(SimulationRunEntity.class);
        verify(runRepository, times(1)).save(captor.capture());
        return captor.getValue();
    }

    // ------------------------------------ run row carries corridor aggregates

    /**
     * The throttled run write persists the corridor KPI JSON with one block
     * per (routeId, direction) corridor of the fixture route, including the
     * per-corridor bunched pair count and headway CV, alongside the scalar
     * KPI fields kept for backward compatibility (Requirements 5.4, 9.2).
     */
    @Test
    void persistedRunRecordsPerCorridorBunchedCountAndHeadwayCvForBothDirections() throws Exception {
        service(realKpiService()).processTelemetryMessage(SNAPSHOT_TOPIC, fixtureSnapshotJson(100));

        SimulationRunEntity run = solePersistedRun();

        // Scalar KPI fields are untouched (backward compatibility).
        assertEquals(3, run.getTotalBuses());
        assertEquals(1, run.getBunchedCount());
        assertEquals(33.33, run.getHeadwayCv(), 1e-9);

        // Corridor aggregates: one block per corridor of route R1.
        assertNotNull(run.getCorridorKpisJson());
        assertEquals(Integer.valueOf(2), run.getCorridorCount());
        JsonNode corridorKpis = mapper.readTree(run.getCorridorKpisJson());
        assertEquals(2, corridorKpis.size());

        JsonNode outboundBlock = null;
        JsonNode inboundBlock = null;
        for (JsonNode block : corridorKpis) {
            if ("R1|OUTBOUND".equals(block.path("corridorKey").asText())) {
                outboundBlock = block;
            } else if ("R1|INBOUND".equals(block.path("corridorKey").asText())) {
                inboundBlock = block;
            }
        }
        assertNotNull(outboundBlock, "persisted run must record the R1|OUTBOUND corridor");
        assertNotNull(inboundBlock, "persisted run must record the R1|INBOUND corridor");

        // OUTBOUND: 10 m spacing flags one severe bunched pair; headways
        // 480/240 s give mean 360 s and CV 120/360 = 33.33%.
        assertEquals("OUTBOUND", outboundBlock.path("direction").asText());
        assertEquals(1, outboundBlock.path("bunchedPairCount").asInt());
        assertEquals(33.33, outboundBlock.path("headwayCvPct").asDouble(), 1e-9);

        // INBOUND: single bus, no bunched pairs, zero headway CV.
        assertEquals("INBOUND", inboundBlock.path("direction").asText());
        assertEquals(0, inboundBlock.path("bunchedPairCount").asInt());
        assertEquals(0.0, inboundBlock.path("headwayCvPct").asDouble(), 1e-9);

        // The throttled telemetry batch still accompanies the run write.
        ArgumentCaptor<List<BusTelemetryDocument>> docs =
                ArgumentCaptor.forClass(List.class);
        verify(telemetryRepository, times(1)).saveAll(docs.capture());
        assertEquals(3, docs.getValue().size());
    }

    // ------------------------------------ throttle interval unchanged

    /**
     * The simulated-time throttle stays exactly as before task 5.3: snapshots
     * inside the persistence interval produce no extra run writes, while the
     * first snapshot past the interval writes a new run row.
     */
    @Test
    void throttleWindowIsUnchangedByCorridorPersistence() {
        TelemetryIngestionService ingestion = service(realKpiService());
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, fixtureSnapshotJson(100));
        // Same-window tick (100 -> 105, delta < 10 sim sec): no extra write.
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, fixtureSnapshotJson(105));
        // Only one run row must have been persisted for these two ticks.
        verify(runRepository, times(1)).save(any(SimulationRunEntity.class));
    }

    /**
     * A snapshot past the throttle window (100 + 10 = 110 sim sec) triggers a
     * second run write; the inter-write interval is unchanged by corridor
     * persistence (Requirements 9.2).
     */
    @Test
    void secondSnapshotPastThrottleWindowTriggersSecondRunWrite() {
        TelemetryIngestionService ingestion = service(realKpiService());
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, fixtureSnapshotJson(100));
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, fixtureSnapshotJson(110));
        verify(runRepository, times(2)).save(any(SimulationRunEntity.class));
    }

    // ------------------------------------ serialization failure degrades gracefully

    /**
     * When the CorridorKpiService returns blocks that cannot be serialized to
     * JSON, the run row is still persisted with the scalar KPI fields populated
     * and corridorKpisJson left null (never aborted) (Requirements 5.4, 9.2).
     */
    @Test
    void serializationFailureStillPersistsRunRowWithScalarKpisOnly() {
        service(unserializableKpiService()).processTelemetryMessage(SNAPSHOT_TOPIC, fixtureSnapshotJson(200));

        SimulationRunEntity run = solePersistedRun();

        // Scalar KPI fields must be intact.
        assertEquals(3, run.getTotalBuses());
        assertEquals(1, run.getBunchedCount());
        assertEquals(33.33, run.getHeadwayCv(), 1e-9);

        // Corridor aggregates must be absent (null, not an error) because the
        // serialization failed; the run write must not have been aborted.
        assertNull(run.getCorridorKpisJson(),
                "corridorKpisJson must be null when serialization fails, not an exception");
        assertNull(run.getCorridorCount(),
                "corridorCount must be null when serialization fails");
    }
}

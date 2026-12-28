package com.casabus.orchestrator.service;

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

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

/**
 * Broadcast-envelope coverage for Requirement 7.1 / task 5.2: every snapshot
 * message is broadcast through the WebSocket handler carrying a derived
 * corridorKpis array with the required keys, the raw snapshot payload stays
 * unmodified, and a corridor KPI derivation failure never blocks the
 * broadcast (the envelope simply omits corridorKpis).
 */
class TelemetryIngestionServiceBroadcastTest {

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

    /** A derivation service whose KPI path always fails. */
    private CorridorKpiService failingKpiService() {
        return new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5) {
            @Override
            public List<Map<String, Object>> deriveCorridorKpis(JsonNode snapshotRoot) {
                throw new IllegalStateException("corridor KPI derivation exploded");
            }
        };
    }

    private String fixtureSnapshotJson() {
        ObjectNode snapshot = mapper.createObjectNode();
        ObjectNode config = snapshot.putObject("config");
        config.put("simTimeSec", 100);
        config.put("simClockBaseSec", 0);
        config.put("trafficScenario", "NORMAL_FLOW");
        config.put("sourceMode", "BUILTIN_SUMO");
        ObjectNode kpis = snapshot.putObject("kpis");
        kpis.put("totalBuses", 2);
        kpis.put("bunchedPairsCount", 0);
        kpis.put("headwayCV", 0.0);
        snapshot.withArray("routes").addObject().put("routeId", "R1").put("totalLengthMeters", 2000);
        ArrayNode buses = snapshot.withArray("buses");
        ObjectNode outbound = buses.addObject();
        outbound.put("busId", "B1");
        outbound.put("routeId", "R1");
        outbound.put("direction", "OUTBOUND");
        outbound.put("distanceAlongRouteMeters", 1000);
        outbound.put("forwardHeadwaySec", 480);
        outbound.put("scheduledHeadwaySec", 480);
        outbound.put("state", "RUNNING");
        outbound.put("activeHoldRemainingSec", 0);
        outbound.putObject("predictions").put("nextStopEtaSec", 60).put("terminusEtaSec", 600);
        ObjectNode inbound = buses.addObject();
        inbound.put("busId", "B2");
        inbound.put("routeId", "R1");
        inbound.put("direction", "INBOUND");
        inbound.put("distanceAlongRouteMeters", 1900);
        inbound.put("forwardHeadwaySec", 240);
        inbound.put("scheduledHeadwaySec", 480);
        inbound.put("state", "HOLDING");
        inbound.put("activeHoldRemainingSec", 45);
        return snapshot.toString();
    }

    // ------------------------------------ envelope carries corridor KPIs

    /**
     * The broadcast envelope wraps the untouched snapshot payload and carries
     * the derived corridorKpis array (both inside the payload and at the
     * envelope's top level), with every required per-corridor key present.
     */
    @Test
    void broadcastEnvelopeCarriesCorridorKpisWithRequiredKeys() throws Exception {
        String fixture = fixtureSnapshotJson();
        service(realKpiService()).processTelemetryMessage(SNAPSHOT_TOPIC, fixture);

        ArgumentCaptor<String> envelope = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> raw = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> corridorKpis = ArgumentCaptor.forClass(String.class);
        verify(webSocketHandler).broadcastSnapshot(envelope.capture(), raw.capture(), corridorKpis.capture());

        // The raw snapshot forwarded to consumers is byte-identical to the
        // MQTT payload: the console-facing snapshot fields are unaltered.
        assertEquals(fixture, raw.getValue());

        JsonNode envelopeNode = mapper.readTree(envelope.getValue());
        assertEquals("snapshot", envelopeNode.path("type").asText());
        JsonNode payload = envelopeNode.path("payload");
        assertEquals(2, payload.path("buses").size());
        assertTrue(payload.path("kpis").has("totalBuses"));

        JsonNode kpis = payload.path("corridorKpis");
        assertTrue(kpis.isArray(), "payload.corridorKpis must be an array");
        assertEquals(2, kpis.size());
        assertEquals(envelopeNode.path("corridorKpis"), kpis);

        JsonNode outboundBlock = null;
        JsonNode inboundBlock = null;
        for (JsonNode block : kpis) {
            if ("R1|OUTBOUND".equals(block.path("corridorKey").asText())) {
                outboundBlock = block;
            } else if ("R1|INBOUND".equals(block.path("corridorKey").asText())) {
                inboundBlock = block;
            }
        }
        assertTrue(outboundBlock != null && inboundBlock != null,
                "expected one KPI block per (routeId, direction) corridor");

        for (JsonNode block : kpis) {
            for (String key : new String[]{
                    "corridorKey", "direction", "headwayCvPct", "meanHeadwaySec",
                    "bunchedPairCount", "bunchingSeverity", "activeHoldCount",
                    "segmentEtaAvailable", "terminalEtaAvailable"}) {
                assertTrue(block.has(key), "corridor KPI block missing key " + key);
            }
        }

        // Outbound corridor: prediction payload present, no active holds.
        assertEquals("OUTBOUND", outboundBlock.path("direction").asText());
        assertEquals(480.0, outboundBlock.path("meanHeadwaySec").asDouble(), 1e-9);
        assertEquals(0.0, outboundBlock.path("headwayCvPct").asDouble(), 1e-9);
        assertTrue(outboundBlock.path("segmentEtaAvailable").asBoolean());
        assertTrue(outboundBlock.path("terminalEtaAvailable").asBoolean());
        assertEquals(0, outboundBlock.path("activeHoldCount").asInt());

        // Inbound corridor: honest degradation for absent prediction payload.
        assertEquals("INBOUND", inboundBlock.path("direction").asText());
        assertEquals(240.0, inboundBlock.path("meanHeadwaySec").asDouble(), 1e-9);
        assertFalse(inboundBlock.path("segmentEtaAvailable").asBoolean());
        assertFalse(inboundBlock.path("terminalEtaAvailable").asBoolean());
        assertEquals(1, inboundBlock.path("activeHoldCount").asInt());

        // The corridor KPI JSON handed to the handler carries the same array.
        JsonNode kpisJson = mapper.readTree(corridorKpis.getValue());
        assertEquals(2, kpisJson.size());
    }

    // ------------------------------------ derivation failure resilience

    /**
     * A corridor KPI derivation failure must never block the snapshot
     * broadcast: the envelope still wraps the snapshot payload and simply
     * omits the corridorKpis array (Requirement 7.1 degradation honesty).
     */
    @Test
    void corridorKpiFailureStillBroadcastsTheSnapshot() throws Exception {
        String fixture = fixtureSnapshotJson();
        TelemetryIngestionService ingestion = service(failingKpiService());
        ingestion.processTelemetryMessage(SNAPSHOT_TOPIC, fixture);

        ArgumentCaptor<String> envelope = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> raw = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> corridorKpis = ArgumentCaptor.forClass(String.class);
        verify(webSocketHandler).broadcastSnapshot(envelope.capture(), raw.capture(), corridorKpis.capture());

        JsonNode envelopeNode = mapper.readTree(envelope.getValue());
        assertEquals("snapshot", envelopeNode.path("type").asText());
        assertEquals(2, envelopeNode.path("payload").path("buses").size());
        assertFalse(envelopeNode.path("payload").has("corridorKpis"));
        assertFalse(envelopeNode.has("corridorKpis"));
        assertNull(corridorKpis.getValue());
        assertEquals(fixture, raw.getValue());
        assertTrue(ingestion.isBroadcasting());
    }

    /** An enveloped MQTT frame is unwrapped and enriched the same way. */
    @Test
    void envelopedSnapshotFrameIsAlsoEnrichedWithCorridorKpis() throws Exception {
        ObjectNode envelope = mapper.createObjectNode();
        envelope.put("type", "snapshot");
        envelope.set("payload", mapper.readTree(fixtureSnapshotJson()));

        service(realKpiService()).processTelemetryMessage("transit/telemetry/snapshot", envelope.toString());

        ArgumentCaptor<String> broadcast = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> raw = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> corridorKpis = ArgumentCaptor.forClass(String.class);
        verify(webSocketHandler).broadcastSnapshot(broadcast.capture(), raw.capture(), corridorKpis.capture());

        JsonNode broadcastNode = mapper.readTree(broadcast.getValue());
        assertEquals(2, broadcastNode.path("payload").path("corridorKpis").size());
        // The raw snapshot handed over carries the original payload fields,
        // serialized from the envelope's payload node, without corridorKpis.
        JsonNode rawNode = mapper.readTree(raw.getValue());
        assertEquals(2, rawNode.path("buses").size());
        assertFalse(rawNode.has("corridorKpis"));
        assertEquals(2, mapper.readTree(corridorKpis.getValue()).size());
    }
}

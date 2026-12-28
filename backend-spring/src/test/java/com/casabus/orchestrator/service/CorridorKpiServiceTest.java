package com.casabus.orchestrator.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Unit coverage for the per-corridor KPI derivation (Requirement 7.1 /
 * task 5.2): strict (routeId, direction) grouping isolation, headway
 * regularity computation from snapshot forward-headway fields, detector
 * severity mapping at the configured thresholds, ETA availability honesty,
 * and holding-activity counting.
 */
class CorridorKpiServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();

    private CorridorKpiService service() {
        return new CorridorKpiService(0.5, 0.75, 50.0, 120.0, 480.0, 6.5);
    }

    private JsonNode kpisFor(ObjectNode snapshot) {
        return mapper.valueToTree(service().deriveCorridorKpis(snapshot));
    }

    private JsonNode block(JsonNode kpis, String key) {
        for (JsonNode block : kpis) {
            if (key.equals(block.path("corridorKey").asText())) {
                return block;
            }
        }
        return null;
    }

    private ObjectNode snapshot() {
        return mapper.createObjectNode();
    }

    private ArrayNode buses(ObjectNode snapshot) {
        ArrayNode buses = snapshot.withArray("buses");
        return buses;
    }

    /** Bus frame positioned through explicit corridor progress meters. */
    private ObjectNode bus(String id, String route, String direction, double progress, double headway) {
        ObjectNode bus = mapper.createObjectNode();
        bus.put("busId", id);
        bus.put("routeId", route);
        bus.put("direction", direction);
        bus.put("progressM", progress);
        bus.put("forwardHeadwaySec", headway);
        bus.put("scheduledHeadwaySec", 480);
        return bus;
    }

    /** Bus frame positioned through the along-route distance axis. */
    private ObjectNode busByDistance(String id, String route, String direction, double dist, double headway) {
        ObjectNode bus = bus(id, route, direction, 0, headway);
        bus.remove("progressM");
        bus.put("distanceAlongRouteMeters", dist);
        bus.put("speedKmh", 20);
        return bus;
    }

    // ------------------------------------------------ grouping isolation

    /**
     * Corridor identity is (routeId, direction): buses on different routes or
     * opposite directions of the same route are never compared, so bunched
     * pair counts stay confined to the corridor whose buses actually
     * converged (Requirement 5.1 feeding Requirement 7.1 KPIs).
     */
    @Test
    void groupingIsStrictPerRouteAndDirection() {
        ObjectNode snapshot = snapshot();
        snapshot.withArray("routes")
                .addObject().put("routeId", "R1").put("totalLengthMeters", 2000);
        snapshot.withArray("routes")
                .addObject().put("routeId", "R2").put("totalLengthMeters", 2000);
        ArrayNode buses = buses(snapshot);
        // R1 OUTBOUND: A/B converge to 20 m -> exactly one SEVERE pair.
        buses.add(busByDistance("A", "R1", "OUTBOUND", 1000, 480));
        buses.add(busByDistance("B", "R1", "OUTBOUND", 980, 480));
        buses.add(busByDistance("G", "R1", "OUTBOUND", 500, 480));
        // R1 INBOUND bus whose progress (2000-1510=490) sits 10 m from the
        // OUTBOUND bus G at 500: mixing directions would flag an extra pair.
        buses.add(busByDistance("H", "R1", "INBOUND", 1510, 480));
        buses.add(busByDistance("C", "R1", "INBOUND", 0, 480));
        buses.add(busByDistance("D", "R1", "INBOUND", 1900, 480));
        // R2 OUTBOUND converging pair flagged only inside R2.
        buses.add(busByDistance("E", "R2", "OUTBOUND", 1000, 480));
        buses.add(busByDistance("F", "R2", "OUTBOUND", 990, 480));

        JsonNode kpis = kpisFor(snapshot);
        assertEquals(3, kpis.size());
        assertEquals("R1|INBOUND", kpis.get(0).path("corridorKey").asText());
        assertEquals("R1|OUTBOUND", kpis.get(1).path("corridorKey").asText());
        assertEquals("R2|OUTBOUND", kpis.get(2).path("corridorKey").asText());

        JsonNode r1Out = block(kpis, "R1|OUTBOUND");
        JsonNode r1In = block(kpis, "R1|INBOUND");
        JsonNode r2Out = block(kpis, "R2|OUTBOUND");
        assertNotNull(r1Out);
        assertNotNull(r1In);
        assertNotNull(r2Out);

        // Only the genuinely converged corridor pairs are counted.
        assertEquals(1, r1Out.path("bunchedPairCount").asInt());
        assertEquals(1, r2Out.path("bunchedPairCount").asInt());
        assertEquals(0, r1In.path("bunchedPairCount").asInt());
        assertEquals("SEVERE", r1Out.path("bunchingSeverity").path("worstSeverity").asText());
        assertEquals("NONE", r1In.path("bunchingSeverity").path("worstSeverity").asText());

        assertEquals(3, r1Out.path("busCount").asInt());
        assertEquals(3, r1In.path("busCount").asInt());
    }

    // ------------------------------------------------ headway regularity

    /**
     * Headway regularity derives from the snapshot's forward-headway fields:
     * mean headway and the coefficient of variation in percent, computed
     * across the corridor's buses only.
     */
    @Test
    void headwayMeanAndCvComputedFromCorridorHeadways() {
        ObjectNode snapshot = snapshot();
        ArrayNode buses = buses(snapshot);
        buses.add(bus("A", "R3", "OUTBOUND", 1000, 480));
        buses.add(bus("B", "R3", "OUTBOUND", 500, 480));
        buses.add(bus("C", "R3", "OUTBOUND", 0, 480));
        buses.add(bus("D", "R4", "OUTBOUND", 1000, 300));
        buses.add(bus("E", "R4", "OUTBOUND", 500, 600));
        buses.add(bus("F", "R4", "OUTBOUND", 0, 600));

        JsonNode kpis = kpisFor(snapshot);

        JsonNode uniform = block(kpis, "R3|OUTBOUND");
        assertEquals(3, uniform.path("busCount").asInt());
        assertEquals(480.0, uniform.path("meanHeadwaySec").asDouble(), 1e-9);
        assertEquals(0.0, uniform.path("headwayCvPct").asDouble(), 1e-9);

        JsonNode spread = block(kpis, "R4|OUTBOUND");
        assertEquals(500.0, spread.path("meanHeadwaySec").asDouble(), 1e-9);
        // Population std = sqrt(((200)^2+100^2+100^2)/3) = sqrt(20000); CV% = 28.28.
        assertEquals(28.28, spread.path("headwayCvPct").asDouble(), 1e-9);
        // Widely spaced convoys carry no bunched pairs.
        assertEquals(0, spread.path("bunchedPairCount").asInt());
    }

    // ------------------------------------------------ severity boundaries

    /**
     * Severity mapping matches the ML Service detector thresholds exactly at
     * the boundaries: ratio 0.5 and spacing 50 m are SEVERE, ratio 0.75 and
     * spacing 120 m are WARNING, values just above are NONE (Requirement 5.2).
     */
    @Test
    void severityMappingAtThresholdBoundaries() {
        ObjectNode snapshot = snapshot();
        ArrayNode buses = buses(snapshot);
        addPair(buses, "R10", 1000, 500, 240);   // ratio exactly 0.5 -> SEVERE
        addPair(buses, "R11", 1000, 500, 288);   // ratio 0.6 -> WARNING
        addPair(buses, "R12", 1000, 500, 384);   // ratio 0.8 -> NONE
        addPair(buses, "R13", 1000, 950, 480);   // spacing exactly 50 -> SEVERE
        addPair(buses, "R14", 1000, 880, 480);   // spacing exactly 120 -> WARNING
        addPair(buses, "R15", 1000, 879, 480);   // spacing 121 -> NONE

        JsonNode kpis = kpisFor(snapshot);
        assertEquals(6, kpis.size());

        assertWorst(kpis, "R10|OUTBOUND", "SEVERE", 1, 0);
        assertWorst(kpis, "R11|OUTBOUND", "WARNING", 0, 1);
        assertWorst(kpis, "R12|OUTBOUND", "NONE", 0, 0);
        assertWorst(kpis, "R13|OUTBOUND", "SEVERE", 1, 0);
        assertWorst(kpis, "R14|OUTBOUND", "WARNING", 0, 1);
        assertWorst(kpis, "R15|OUTBOUND", "NONE", 0, 0);
    }

    // ------------------------------------ ETA availability and hold counts

    /**
     * Segment/Terminal ETA availability is reported honestly from the
     * snapshot's per-bus prediction payload (true only when present), and
     * holding activity counts buses currently holding plus corridor-scoped
     * holding events referenced by the snapshot frame.
     */
    @Test
    void etaAvailabilityAndHoldingActivityAreDerivedPerCorridor() {
        ObjectNode snapshot = snapshot();
        ArrayNode events = snapshot.withArray("holdingEvents");
        events.addObject().put("routeId", "R6").put("direction", "OUTBOUND").put("busId", "X1").put("applied", true);
        events.addObject().put("routeId", "R5").put("direction", "INBOUND").put("busId", "X9").put("applied", true);

        ArrayNode buses = buses(snapshot);
        // R5 OUTBOUND: predictions present; two buses actively holding.
        ObjectNode p1 = bus("P1", "R5", "OUTBOUND", 1000, 480);
        p1.put("state", "HOLDING");
        p1.putObject("predictions").put("nextStopEtaSec", 60).put("terminusEtaSec", 600);
        buses.add(p1);
        ObjectNode p2 = bus("P2", "R5", "OUTBOUND", 0, 480);
        p2.put("activeHoldRemainingSec", 45);
        buses.add(p2);
        // R6 OUTBOUND: no prediction payload -> honest false flags; holding
        // activity comes from the corridor-scoped snapshot event only.
        buses.add(bus("Q1", "R6", "OUTBOUND", 1000, 480));
        buses.add(bus("Q2", "R6", "OUTBOUND", 0, 480));

        JsonNode kpis = kpisFor(snapshot);

        JsonNode r5 = block(kpis, "R5|OUTBOUND");
        assertTrue(r5.path("segmentEtaAvailable").asBoolean());
        assertTrue(r5.path("terminalEtaAvailable").asBoolean());
        assertEquals(2, r5.path("activeHoldCount").asInt());

        JsonNode r6 = block(kpis, "R6|OUTBOUND");
        assertTrue(!r6.path("segmentEtaAvailable").asBoolean());
        assertTrue(!r6.path("terminalEtaAvailable").asBoolean());
        // The INBOUND-scoped R5 event must not leak into R6 OUTBOUND.
        assertEquals(1, r6.path("activeHoldCount").asInt());
    }

    /** A snapshot without usable bus frames yields an empty KPI array. */
    @Test
    void snapshotWithoutBusesYieldsNoCorridorBlocks() {
        assertTrue(service().deriveCorridorKpis(snapshot()).isEmpty());
        assertTrue(service().deriveCorridorKpis(mapper.createObjectNode().set("buses",
                mapper.createArrayNode())).isEmpty());
    }

    // ------------------------------------------------------------- helpers

    private void addPair(ArrayNode buses, String route, double leaderProgress,
                         double trailerProgress, double trailerHeadway) {
        buses.add(bus(route + "-L", route, "OUTBOUND", leaderProgress, 480));
        buses.add(bus(route + "-T", route, "OUTBOUND", trailerProgress, trailerHeadway));
    }

    private void assertWorst(JsonNode kpis, String key, String worst, int severe, int warning) {
        JsonNode block = block(kpis, key);
        assertNotNull(block, "missing corridor block " + key);
        assertEquals(worst, block.path("bunchingSeverity").path("worstSeverity").asText());
        assertEquals(severe, block.path("bunchingSeverity").path("severe").asInt());
        assertEquals(warning, block.path("bunchingSeverity").path("warning").asInt());
        assertEquals(severe + warning, block.path("bunchedPairCount").asInt());
    }
}

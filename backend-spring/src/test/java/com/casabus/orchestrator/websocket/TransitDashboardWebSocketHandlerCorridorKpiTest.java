package com.casabus.orchestrator.websocket;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * Requirement 7.1 / task 5.2 coverage for the WebSocket handler half of the
 * corridor KPI broadcast extension: the three-argument broadcast records the
 * latest corridor KPI payload for late-joining consumers, while the legacy
 * two-argument broadcast resets it to the honest empty array.
 */
class TransitDashboardWebSocketHandlerCorridorKpiTest {

    private TransitDashboardWebSocketHandler handler() {
        // The command service is not exercised by broadcast state; a null
        // collaborator keeps this a pure handler unit test.
        return new TransitDashboardWebSocketHandler(null);
    }

    @Test
    void broadcastRecordsLatestCorridorKpis() {
        TransitDashboardWebSocketHandler handler = handler();
        String corridorKpis = "[{\"corridorKey\":\"R1|OUTBOUND\",\"bunchedPairCount\":1}]";
        handler.broadcastSnapshot("{\"type\":\"snapshot\"}", "{}", corridorKpis);
        assertEquals(corridorKpis, handler.getLatestCorridorKpisJson());
        assertEquals("{}", handler.getLatestRawSnapshotJson());
    }

    @Test
    void legacyBroadcastWithoutKpisReportsEmptyArrayHonestly() {
        TransitDashboardWebSocketHandler handler = handler();
        handler.broadcastSnapshot("{\"type\":\"snapshot\"}", "{}", "[{\"corridorKey\":\"R1|OUTBOUND\"}]");
        handler.broadcastSnapshot("{\"type\":\"snapshot\"}", "{}");
        assertEquals("[]", handler.getLatestCorridorKpisJson());
    }

    @Test
    void blankCorridorKpisPayloadIsReportedAsEmptyArray() {
        TransitDashboardWebSocketHandler handler = handler();
        handler.broadcastSnapshot("{\"type\":\"snapshot\"}", "{}", "   ");
        assertEquals("[]", handler.getLatestCorridorKpisJson());
        assertEquals(0, handler.getActiveSessionCount());
    }
}

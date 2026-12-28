package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.Map;

@RestController
@RequestMapping("/api/v1")
public class SnapshotAndConfigController {

    private final TransitDashboardWebSocketHandler webSocketHandler;
    private final String googleMapsApiKey;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public SnapshotAndConfigController(
            TransitDashboardWebSocketHandler webSocketHandler,
            @Value("${casabus.google-maps-api-key:}") String googleMapsApiKey) {
        this.webSocketHandler = webSocketHandler;
        this.googleMapsApiKey = googleMapsApiKey;
    }

    @GetMapping("/health")
    public Map<String, Object> getHealth() {
        return Map.of(
                "ok", true,
                "service", "casabus-spring-orchestrator",
                "time", Instant.now().toString(),
                "wsClients", webSocketHandler.getActiveSessionCount()
        );
    }

    @GetMapping("/client-config")
    public Map<String, String> getClientConfig() {
        return Map.of("googleMapsApiKey", googleMapsApiKey != null ? googleMapsApiKey : "");
    }

    /**
     * Returns a lightweight simulation snapshot for HTTP polling clients.
     *
     * The raw snapshot is ~1.5 MB because it includes full route shape arrays
     * (149 KB), per-stop demand profiles (109 KB), and long bus passage/prediction
     * histories. The WebSocket already streams the full payload efficiently.
     * HTTP polling only needs: config, kpis, buses (trimmed), traciStatus,
     * mlDiagnostics, bunchingTrend, routePerformance, holdingEvents, and
     * corridorKpis. Routes and their heavy fields are stripped.
     */
    @GetMapping(value = "/simulation/snapshot", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> getLatestSnapshot() {
        String rawSnapshot = webSocketHandler.getLatestRawSnapshotJson();
        if (rawSnapshot == null || rawSnapshot.isBlank()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body("{\"error\":\"Waiting for simulator telemetry snapshot over MQTT.\"}");
        }

        try {
            JsonNode snapshot = objectMapper.readTree(rawSnapshot);
            if (!snapshot.isObject()) {
                return ok(rawSnapshot);
            }
            ObjectNode slim = (ObjectNode) snapshot.deepCopy();

            // --- Strip the two heaviest fields entirely from HTTP snapshot ---
            // timeSpaceHistory: 6000+ entries × 184 bytes = 1.1 MB — only needed by WS
            slim.remove("timeSpaceHistory");

            // --- Strip heavy route fields: shapes, linkSpeeds, full stop arrays ---
            // The stop array per route is 11 KB × 20 routes = 219 KB. HTTP clients only
            // need routeId, shortName, longName, color, scheduledHeadwaySec, totalLength.
            // The full stop data is available via the WebSocket stream and /api/v1/planning.
            JsonNode routes = slim.path("routes");
            if (routes.isArray()) {
                ArrayNode slimRoutes = objectMapper.createArrayNode();
                for (JsonNode route : routes) {
                    ObjectNode r = (ObjectNode) route.deepCopy();
                    r.remove("shape");
                    r.remove("linkSpeedsMps");
                    r.remove("stops"); // 11 KB per route — not needed for map/kpi rendering
                    slimRoutes.add(r);
                }
                slim.set("routes", slimRoutes);
            }

            // --- Trim per-bus heavy arrays ---
            JsonNode buses = slim.path("buses");
            if (buses.isArray()) {
                ArrayNode slimBuses = objectMapper.createArrayNode();
                for (JsonNode bus : buses) {
                    ObjectNode b = (ObjectNode) bus.deepCopy();
                    // Keep only last 3 stopPassages (was 35 — saves ~900 bytes/bus = 77 KB fleet-wide)
                    trimArray(b, "stopPassages", 3);
                    // Trim upcomingStops inside predictions to 3 stops
                    ObjectNode preds = (ObjectNode) b.path("predictions").deepCopy();
                    if (preds.isObject()) {
                        trimArray(preds, "upcomingStops", 3);
                        b.set("predictions", preds);
                    }
                    slimBuses.add(b);
                }
                slim.set("buses", slimBuses);
            }

            // --- Merge corridorKpis ---
            String corridorKpisJson = webSocketHandler.getLatestCorridorKpisJson();
            if (corridorKpisJson != null && !corridorKpisJson.isBlank() && !corridorKpisJson.equals("[]")) {
                try {
                    JsonNode kpis = objectMapper.readTree(corridorKpisJson);
                    slim.set("corridorKpis", kpis);
                } catch (Exception ignored) {}
            }

            return ok(objectMapper.writeValueAsString(slim));

        } catch (Exception e) {
            // On any parse/transform error, serve the raw snapshot unchanged
            return ok(rawSnapshot);
        }
    }

    private ResponseEntity<String> ok(String body) {
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    private static void trimArray(ObjectNode node, String field, int maxItems) {
        JsonNode arr = node.path(field);
        if (!arr.isArray() || arr.size() <= maxItems) return;
        ArrayNode trimmed = ((ArrayNode) arr.deepCopy());
        while (trimmed.size() > maxItems) trimmed.remove(0);
        node.set(field, trimmed);
    }
}

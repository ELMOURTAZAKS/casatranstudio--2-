package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.*;

/**
 * Canonical batch prediction endpoint (Requirements 3.2, 4.3, 5.3).
 *
 * Returns per-bus ETA, bunching, and provenance from the live snapshot.
 * The snapshot is already enriched by the ML Service via the simulator's
 * syncFastApiMl() cycle, so we serve predictions directly from it rather
 * than making a redundant ML Service round-trip for every HTTP poll.
 *
 * When busIds are provided in the request body, only those buses are returned.
 * When no busIds are provided or the array is empty, all buses are returned.
 * Falls back to calling the ML Service directly if the snapshot is unavailable.
 */
@RestController
@RequestMapping("/api/v1/predict")
public class PredictionController {

    private static final Logger log = LoggerFactory.getLogger(PredictionController.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final FastApiOptimizationClient optimizationClient;
    private final TransitDashboardWebSocketHandler webSocketHandler;

    public PredictionController(
            FastApiOptimizationClient optimizationClient,
            TransitDashboardWebSocketHandler webSocketHandler) {
        this.optimizationClient = optimizationClient;
        this.webSocketHandler = webSocketHandler;
    }

    @PostMapping("/batch")
    public ResponseEntity<JsonNode> predictBatch(
            @RequestBody(required = false) JsonNode requestPayload) {

        // Extract optional busIds filter
        Set<String> requestedIds = new HashSet<>();
        if (requestPayload != null) {
            JsonNode busIdsNode = requestPayload.path("busIds");
            if (!busIdsNode.isMissingNode() && busIdsNode.isArray()) {
                busIdsNode.forEach(n -> requestedIds.add(n.asText()));
            }
            // Also support legacy "buses" array of objects with busId field
            JsonNode busesNode = requestPayload.path("buses");
            if (!busesNode.isMissingNode() && busesNode.isArray()) {
                busesNode.forEach(n -> {
                    String id = n.isTextual() ? n.asText() : n.path("busId").asText();
                    if (!id.isBlank()) requestedIds.add(id);
                });
            }
        }

        // Serve predictions from the live snapshot (already ML-enriched)
        String rawSnapshot = webSocketHandler.getLatestRawSnapshotJson();
        if (rawSnapshot != null && !rawSnapshot.isBlank()) {
            try {
                return ResponseEntity.ok(buildFromSnapshot(rawSnapshot, requestedIds));
            } catch (Exception ex) {
                log.warn("Could not build predictions from snapshot: {}", ex.getMessage());
            }
        }

        // Fallback: not enough data yet
        ObjectNode fallback = MAPPER.createObjectNode();
        fallback.put("error", "snapshot_unavailable");
        fallback.put("status", 503);
        fallback.put("detail", "Waiting for simulator telemetry snapshot.");
        fallback.put("solver", "KINEMATIC_FALLBACK");
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(fallback);
    }

    private JsonNode buildFromSnapshot(String rawSnapshot, Set<String> requestedIds) throws Exception {
        JsonNode snap = MAPPER.readTree(rawSnapshot);
        JsonNode buses = snap.path("buses");
        JsonNode mlDiagnostics = snap.path("mlDiagnostics");

        ArrayNode predictions = MAPPER.createArrayNode();

        for (JsonNode bus : buses) {
            String busId = bus.path("busId").asText();
            if (!requestedIds.isEmpty() && !requestedIds.contains(busId)) continue;

            JsonNode preds = bus.path("predictions");
            ObjectNode entry = MAPPER.createObjectNode();
            entry.put("busId", busId);
            entry.put("fleet_code", bus.path("fleet_code").asText(""));
            entry.put("route_id", bus.path("route_id").asText(""));
            entry.put("direction", bus.path("direction").asText(""));

            // Segment ETA
            entry.put("segment_eta_sec", preds.path("nextStopEtaSec").asDouble(0));
            entry.put("segment_scheduled_eta_sec", preds.path("nextStopScheduledEtaSec").asDouble(0));
            entry.put("segment_ci90_sec", preds.path("nextStopCi90Sec").asDouble(0));

            // Terminal ETA
            entry.put("terminal_eta_sec", preds.path("terminusEtaSec").asDouble(0));
            entry.put("terminal_scheduled_eta_sec", preds.path("terminusScheduledEtaSec").asDouble(0));
            entry.put("terminal_ci90_sec", preds.path("terminusCi90Sec").asDouble(0));

            // Next stop info
            entry.put("next_stop_name", bus.path("next_stop_name").asText(""));
            entry.put("terminus_stop_name", bus.path("terminus_stop_name").asText(""));

            // Bunching
            entry.put("bunching_status", bus.path("bunching_status").asText("NOMINAL"));
            entry.put("bunching_probability", preds.path("bunching_probability").asDouble(0));
            entry.put("physical_spacing_meters", bus.path("physical_spacing_meters").asDouble(0));
            entry.put("forward_headway_sec", bus.path("forward_headway_sec").asDouble(0));
            entry.put("scheduled_headway_sec", bus.path("scheduled_headway_sec").asDouble(0));

            // Hold recommendation
            entry.put("recommended_hold_sec", preds.path("recommended_hold_sec").asDouble(0));
            entry.put("control_reason", preds.path("control_reason").asText(""));

            // Upcoming stops
            if (preds.has("upcoming_stops")) {
                entry.set("upcoming_stops", preds.path("upcoming_stops"));
            }

            // Schedule deviation
            entry.put("schedule_deviation_sec", preds.path("schedule_deviation_sec").asDouble(0));

            predictions.add(entry);
        }

        // Build response with provenance from mlDiagnostics
        ObjectNode response = MAPPER.createObjectNode();
        response.set("predictions", predictions);
        response.put("count", predictions.size());

        // Engine provenance
        ObjectNode provenance = MAPPER.createObjectNode();
        provenance.put("engine", mlDiagnostics.path("engine").asText("XGBOOST_JSON_TREES"));
        provenance.put("fallback", mlDiagnostics.path("fallback").asBoolean(false));
        provenance.put("trainingSource", mlDiagnostics.path("trainingSource").asText(""));
        response.set("provenance", provenance);

        // Contract-matrix mirrors (frozen predict-batch shape {engine, results}):
        // top-level aliases of the same provenance engine and prediction rows.
        response.put("engine", provenance.path("engine").asText());
        response.set("results", predictions);

        return response;
    }
}

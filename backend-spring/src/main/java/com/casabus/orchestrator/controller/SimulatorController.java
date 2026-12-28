package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.SimulatorWorkerClient;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * Orchestrator-owned simulator control endpoints (Requirement 1.4, task 7.2).
 *
 * <p>All four canonical SUMO routes are served here; the Orchestrator proxies
 * them to the Simulator Worker via {@link SimulatorWorkerClient}:
 * <ul>
 *   <li>GET  /api/v1/sumo/status  — authenticated read; passthrough to worker /health</li>
 *   <li>POST /api/v1/sumo/start   — ADMIN/DISPATCHER (SecurityConfig); audited</li>
 *   <li>POST /api/v1/sumo/stop    — ADMIN/DISPATCHER (SecurityConfig); audited</li>
 *   <li>GET  /api/v1/sumo/export  — authenticated read; returns zip bytes verbatim</li>
 * </ul>
 *
 * <p>Mutations write AUTHORIZED audit log entries via
 * {@link OperatorActionAuditService}. Worker unavailability is returned as
 * a structured 503 JSON body naming the target (design error-handling section).
 */
@RestController
@RequestMapping("/api/v1/sumo")
public class SimulatorController {

    private static final String ENDPOINT_STATUS = "/api/v1/sumo/status";
    private static final String ENDPOINT_START  = "/api/v1/sumo/start";
    private static final String ENDPOINT_STOP   = "/api/v1/sumo/stop";
    private static final String ENDPOINT_EXPORT = "/api/v1/sumo/export";

    private final SimulatorWorkerClient workerClient;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;
    private final com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler webSocketHandler;

    public SimulatorController(
            SimulatorWorkerClient workerClient,
            OperatorActionAuditService auditService,
            AuthContextService authContext,
            com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler webSocketHandler) {
        this.workerClient = workerClient;
        this.auditService = auditService;
        this.authContext = authContext;
        this.webSocketHandler = webSocketHandler;
    }

    /**
     * GET /api/v1/sumo/status — public (permitAll in SecurityConfig).
     * Returns the real TraCI bridge connection state from the latest snapshot,
     * enriched with the worker health. This gives the Studio page accurate
     * "SUMO connected / N vehicles mapped" data.
     */
    @GetMapping("/status")
    public ResponseEntity<JsonNode> status() {
        JsonNode workerHealth = workerClient.fetchStatus();
        // Merge traciStatus from the latest snapshot into the response
        String rawSnapshot = webSocketHandler != null ? webSocketHandler.getLatestRawSnapshotJson() : null;
        com.fasterxml.jackson.databind.node.ObjectNode response =
                new com.fasterxml.jackson.databind.ObjectMapper().createObjectNode();
        if (workerHealth != null) {
            workerHealth.fields().forEachRemaining(e -> response.set(e.getKey(), e.getValue()));
        } else {
            response.put("ok", false);
            response.put("error", "Simulator Worker unreachable");
        }
        if (rawSnapshot != null && !rawSnapshot.isBlank()) {
            try {
                JsonNode snap = new com.fasterxml.jackson.databind.ObjectMapper().readTree(rawSnapshot);
                JsonNode traci = snap.path("traciStatus");
                if (traci.isObject()) {
                    response.set("traciStatus", traci);
                    response.put("sourceMode", snap.path("config").path("sourceMode").asText("INTERNAL_PHYSICS"));
                }
            } catch (Exception ignored) {}
        }
        return ResponseEntity.ok(response);
    }

    /**
     * POST /api/v1/sumo/start — ADMIN or DISPATCHER (SecurityConfig rule).
     * Forwards the request body to the Worker and writes an AUTHORIZED audit
     * entry on success, or returns 503 when the Worker is unreachable.
     */
    @PostMapping("/start")
    public ResponseEntity<JsonNode> start(@RequestBody(required = false) Map<String, Object> body) {
        OperatorPrincipal operator = authContext.require();
        JsonNode result = workerClient.postStart(body != null ? body : Map.of());
        if (result == null) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .body(workerClient.unavailableError("/api/sumo/start"));
        }
        auditService.recordAuthorized(operator, OperatorActionNames.SUMO_START,
                null, ENDPOINT_START, Map.of("action", "start"));
        return ResponseEntity.ok(result);
    }

    /**
     * POST /api/v1/sumo/stop — ADMIN or DISPATCHER (SecurityConfig rule).
     * Forwards the request body to the Worker and writes an AUTHORIZED audit
     * entry on success, or returns 503 when the Worker is unreachable.
     */
    @PostMapping("/stop")
    public ResponseEntity<JsonNode> stop(@RequestBody(required = false) Map<String, Object> body) {
        OperatorPrincipal operator = authContext.require();
        JsonNode result = workerClient.postStop(body != null ? body : Map.of());
        if (result == null) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .body(workerClient.unavailableError("/api/sumo/stop"));
        }
        auditService.recordAuthorized(operator, OperatorActionNames.SUMO_STOP,
                null, ENDPOINT_STOP, Map.of("action", "stop"));
        return ResponseEntity.ok(result);
    }

    /**
     * GET /api/v1/sumo/export — authenticated.
     * Returns the SUMO scenario zip produced by the Worker verbatim, or 503
     * when the Worker is unreachable.
     */
    @GetMapping("/export")
    public ResponseEntity<?> export() {
        byte[] zipBytes = workerClient.fetchSumoExport();
        if (zipBytes == null) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(workerClient.unavailableError("/api/sumo/export"));
        }
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/zip"))
                .header("Content-Disposition", "attachment; filename=\"casabus-sumo-scenario.zip\"")
                .body(zipBytes);
    }
}

package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.IncidentEntity;
import com.casabus.orchestrator.repository.jpa.IncidentRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.service.IncidentService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.HashMap;import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;

/**
 * Incident reads and mutations under the canonical /api/v1 contract
 * (Requirement 1.4). Response shapes and MQTT command payloads mirror the
 * Preview Runtime handlers in server.ts and src/db/incidentsRepo.ts.
 * Mutations are guarded to ADMIN/DISPATCHER at the security layer and each
 * authorized mutation writes an AUTHORIZED operator_action_logs entry.
 *
 * <ul>
 *   <li>GET  /api/v1/incidents                       — incidents plus corridor presets</li>
 *   <li>GET  /api/v1/incidents/corridors/{id}/preview — pre-trigger effect preview (authenticated read)</li>
 *   <li>POST /api/v1/incidents                       — trigger corridor incident (ADMIN/DISPATCHER)</li>
 *   <li>POST /api/v1/incidents/{id}/resolve          — resolve active incident   (ADMIN/DISPATCHER)</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/incidents")
public class IncidentController {

    private static final String TRIGGER_ENDPOINT = "/api/v1/incidents";
    private static final String RESOLVE_ENDPOINT_PREFIX = "/api/v1/incidents/";

    private final IncidentRepository incidentRepository;
    private final IncidentService incidentService;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public IncidentController(
            IncidentRepository incidentRepository,
            IncidentService incidentService,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.incidentRepository = incidentRepository;
        this.incidentService = incidentService;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    /** GET /api/v1/incidents — incidents newest-first plus the corridor preset table. */
    @GetMapping
    public Map<String, Object> listIncidents() {
        List<IncidentEntity> incidents = incidentRepository.findAllByOrderByTriggeredAtDesc();
        Map<String, Object> payload = new HashMap<>();
        payload.put("incidents", incidents);
        payload.put("presets", IncidentService.corridorPresets());
        return payload;
    }

    /**
     * GET /api/v1/incidents/corridors/{corridorId}/preview?incidentType=BLOCKAGE —
     * pre-trigger effect preview (Requirements 5.1, 5.2): affected route ids,
     * throttled SUMO edge ids, and the resulting speed scale, computed with
     * the same resolution as triggering but without persisting anything.
     * Stays an authenticated read under the generic /api/** rule.
     */
    @GetMapping("/corridors/{corridorId}/preview")
    public ResponseEntity<Map<String, Object>> previewCorridorIncident(
            @PathVariable String corridorId,
            @RequestParam(name = "incidentType", defaultValue = "BLOCKAGE") String incidentType) {
        authContext.require();
        try {
            return ResponseEntity.ok(
                    incidentService.previewCorridorIncident(corridorId, incidentType));
        } catch (IllegalArgumentException malformed) {
            return badRequest(malformed.getMessage());
        }
    }

    /**
     * POST /api/v1/incidents — trigger a corridor incident.
     * Accepts: corridorId, incidentType, severity (optional), routeId (optional),
     *          corridorName (optional), direction (optional).
     * Mirrors the Preview Runtime's triggerAndPersistIncident + applyCorridorIncident flow.
     */
    @PostMapping
    public ResponseEntity<Map<String, Object>> triggerIncident(
            @RequestBody(required = false) Map<String, Object> payload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> body = payload == null ? Map.of() : payload;

        String corridorId = text(body.get("corridorId"));
        String incidentType = text(body.get("incidentType"));
        String severity = optionalText(body.get("severity"));
        String routeId = optionalText(body.get("routeId"));
        String corridorName = optionalText(body.get("corridorName"));
        String direction = optionalText(body.get("direction"));

        try {
            IncidentEntity created = incidentService.triggerIncident(
                    routeId, corridorId, corridorName, incidentType,
                    severity, direction, operator.getUid());

            Map<String, Object> auditDetails = new HashMap<>();
            auditDetails.put("corridorId", created.getCorridorId());
            auditDetails.put("incidentType", created.getIncidentType());
            auditDetails.put("direction", created.getDirection());
            auditDetails.put("routeId", created.getRouteId());
            auditService.recordAuthorized(operator, OperatorActionNames.INCIDENT_TRIGGER,
                    created.getIncidentId(), TRIGGER_ENDPOINT, auditDetails);

            Map<String, Object> response = new HashMap<>();
            response.put("ok", true);
            response.put("incident", created);
            // Effect echo fields (Requirement 5.2) so the frontend can render
            // the affected zone straight from the trigger response.
            response.put("affectedRouteIds",
                    IncidentService.parseJsonArray(created.getAffectedRouteIds()));
            response.put("affectedEdgeIds",
                    IncidentService.parseJsonArray(created.getAffectedEdgeIds()));
            response.put("speedScale", created.getSpeedScale() != null
                    ? created.getSpeedScale()
                    : IncidentService.speedScaleFor(created.getIncidentType()));
            return ResponseEntity.status(HttpStatus.CREATED).body(response);

        } catch (NoSuchElementException missing) {
            return notFound(missing.getMessage());
        } catch (IllegalArgumentException malformed) {
            return badRequest(malformed.getMessage());
        }
    }

    /**
     * POST /api/v1/incidents/{incidentId}/resolve — mark an active incident resolved.
     * Publishes traci:resolveIncident over MQTT and records resolvedAt.
     * Returns 404 when the incidentId does not exist and 409 when already resolved.
     */
    @PostMapping("/{incidentId}/resolve")
    public ResponseEntity<Map<String, Object>> resolveIncident(
            @PathVariable String incidentId) {
        OperatorPrincipal operator = authContext.require();

        try {
            IncidentEntity resolved = incidentService.resolveIncident(incidentId);

            Map<String, Object> auditDetails = new HashMap<>();
            auditDetails.put("corridorId", resolved.getCorridorId());
            auditDetails.put("corridorName", resolved.getCorridorName());
            auditDetails.put("direction", resolved.getDirection());
            auditService.recordAuthorized(operator, OperatorActionNames.INCIDENT_RESOLVE,
                    resolved.getIncidentId(),
                    RESOLVE_ENDPOINT_PREFIX + incidentId + "/resolve",
                    auditDetails);

            Map<String, Object> response = new HashMap<>();
            response.put("ok", true);
            response.put("incident", resolved);
            return ResponseEntity.ok(response);

        } catch (NoSuchElementException missing) {
            return notFound(missing.getMessage());
        } catch (IllegalStateException conflict) {
            return conflict(conflict.getMessage());
        }
    }

    // ------------------------------------------------------------------ utils

    private static ResponseEntity<Map<String, Object>> badRequest(String message) {
        return ResponseEntity.badRequest().body(Map.of("error", message));
    }

    private static ResponseEntity<Map<String, Object>> notFound(String message) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", message));
    }

    private static ResponseEntity<Map<String, Object>> conflict(String message) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", message));
    }

    private static String text(Object value) {
        return value == null ? "" : String.valueOf(value).trim();
    }

    private static String optionalText(Object value) {
        if (value == null) return null;
        String s = String.valueOf(value).trim();
        return s.isEmpty() ? null : s;
    }
}

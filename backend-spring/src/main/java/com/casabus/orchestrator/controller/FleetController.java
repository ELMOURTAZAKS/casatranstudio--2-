package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.BusAssignmentHistoryEntity;
import com.casabus.orchestrator.domain.jpa.BusEntity;
import com.casabus.orchestrator.domain.jpa.DepotEntity;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DepotRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.service.FleetAssignmentService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;

/**
 * Fleet reads and mutations under the canonical /api/v1 contract
 * (Requirement 1.4). Response shapes mirror the Preview Runtime handlers in
 * server.ts and src/db/fleetRepo.ts: bus commission answers 201 with
 * {ok, bus}, assignment answers 200 with {ok, bus}, bus detail answers
 * {bus, history, live}, and per-bus history answers the most-recent-first
 * assignment segment list. Mutations write an AUTHORIZED
 * operator_action_logs entry through the shared audit vocabulary.
 */
@RestController
@RequestMapping("/api/v1")
public class FleetController {

    private static final String COMMISSION_ENDPOINT = "/api/v1/fleet/buses";
    private static final String ASSIGN_ENDPOINT = "/api/v1/fleet/assign";

    private final DepotRepository depotRepository;
    private final BusRepository busRepository;
    private final FleetAssignmentService fleetAssignmentService;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public FleetController(
            DepotRepository depotRepository,
            BusRepository busRepository,
            FleetAssignmentService fleetAssignmentService,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.depotRepository = depotRepository;
        this.busRepository = busRepository;
        this.fleetAssignmentService = fleetAssignmentService;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    @GetMapping("/depots")
    public List<DepotEntity> listDepots() {
        return depotRepository.findAll();
    }

    @GetMapping("/fleet/buses")
    public List<BusEntity> listBuses() {
        return busRepository.findAll();
    }

    @GetMapping("/fleet/buses/{busId}")
    public ResponseEntity<Map<String, Object>> getBus(@PathVariable String busId) {
        return busRepository.findById(busId)
                .<ResponseEntity<Map<String, Object>>>map(bus -> ResponseEntity.ok(busDetail(bus)))
                .orElse(notFound("Bus not found"));
    }

    /** POST /api/v1/fleet/buses — commission a vehicle (ADMIN/DISPATCHER). */
    @PostMapping("/fleet/buses")
    public ResponseEntity<Map<String, Object>> commissionBus(
            @RequestBody(required = false) Map<String, Object> payload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> body = payload == null ? Map.of() : payload;
        String fleetCode = text(body.get("fleetCode"));
        String plateNumber = text(body.get("plateNumber"));
        String depotId = text(body.get("depotId"));
        if (fleetCode.isBlank() || plateNumber.isBlank() || depotId.isBlank()) {
            return badRequest("fleetCode, plateNumber, and depotId are required.");
        }
        try {
            BusEntity created = fleetAssignmentService.commissionBus(
                    fleetCode.trim(),
                    plateNumber.trim(),
                    optionalText(body.get("routeId")),
                    depotId.trim(),
                    optionalText(body.get("status")),
                    optionalText(body.get("model")),
                    optionalText(body.get("manufacturer")),
                    optionalInteger(body.get("capacity")),
                    optionalText(body.get("driverName")),
                    operator.getUid());
            Map<String, Object> auditDetails = new HashMap<>();
            auditDetails.put("fleetCode", created.getFleetCode());
            auditDetails.put("routeId", created.getRouteId());
            auditDetails.put("status", created.getStatus());
            auditDetails.put("depotId", created.getDepotId());
            auditService.recordAuthorized(operator, OperatorActionNames.FLEET_COMMISSION_BUS,
                    created.getBusId(), COMMISSION_ENDPOINT, auditDetails);
            Map<String, Object> response = new HashMap<>();
            response.put("ok", true);
            response.put("bus", created);
            return ResponseEntity.status(HttpStatus.CREATED).body(response);
        } catch (NoSuchElementException missing) {
            return notFound(missing.getMessage());
        } catch (IllegalArgumentException malformed) {
            return badRequest(malformed.getMessage());
        }
    }

    /** POST /api/v1/fleet/assign — reassign a vehicle (ADMIN/DISPATCHER). */
    @PostMapping("/fleet/assign")
    public ResponseEntity<Map<String, Object>> assignBus(
            @RequestBody(required = false) Map<String, Object> payload) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> body = payload == null ? Map.of() : payload;
        String busId = optionalText(body.get("busId"));
        String status = optionalText(body.get("status"));
        if (busId == null || status == null) {
            return badRequest("busId and status are required");
        }
        try {
            BusEntity updated = fleetAssignmentService.assignBus(
                    busId,
                    optionalText(body.get("routeId")),
                    status,
                    optionalText(body.get("reason")),
                    optionalText(body.get("blockId")),
                    operator.getUid());
            Map<String, Object> auditDetails = new HashMap<>();
            auditDetails.put("routeId", updated.getRouteId());
            auditDetails.put("status", updated.getStatus());
            auditDetails.put("reason", optionalText(body.get("reason")));
            auditService.recordAuthorized(operator, OperatorActionNames.FLEET_REASSIGN_BUS,
                    updated.getBusId(), ASSIGN_ENDPOINT, auditDetails);
            Map<String, Object> response = new HashMap<>();
            response.put("ok", true);
            response.put("bus", updated);
            return ResponseEntity.ok(response);
        } catch (NoSuchElementException missing) {
            return notFound(missing.getMessage());
        } catch (IllegalArgumentException malformed) {
            return badRequest(malformed.getMessage());
        }
    }

    /** GET /api/v1/fleet/history/{busId} — assignment timeline, newest first. */
    @GetMapping("/fleet/history/{busId}")
    public List<BusAssignmentHistoryEntity> busHistory(@PathVariable String busId) {
        return fleetAssignmentService.busHistory(busId);
    }

    private Map<String, Object> busDetail(BusEntity bus) {
        Map<String, Object> detail = new HashMap<>();
        detail.put("bus", bus);
        detail.put("history", fleetAssignmentService.busHistory(bus.getBusId()));
        // Live simulator enrichment stays a Preview Runtime concern; the
        // Orchestrator reports the field honestly as absent.
        detail.put("live", null);
        return detail;
    }

    private static ResponseEntity<Map<String, Object>> badRequest(String message) {
        return ResponseEntity.badRequest().body(Map.of("error", message));
    }

    private static ResponseEntity<Map<String, Object>> notFound(String message) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", message));
    }

    private static String text(Object value) {
        return value == null ? "" : String.valueOf(value);
    }

    private static String optionalText(Object value) {
        if (value == null) {
            return null;
        }
        String rendered = String.valueOf(value);
        return rendered.isBlank() ? null : rendered;
    }

    private static Integer optionalInteger(Object value) {
        if (value instanceof Number number) {
            return number.intValue();
        }
        return null;
    }
}

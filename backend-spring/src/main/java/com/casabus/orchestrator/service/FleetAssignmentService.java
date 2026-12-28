package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.BusAssignmentHistoryEntity;
import com.casabus.orchestrator.domain.jpa.BusEntity;
import com.casabus.orchestrator.domain.jpa.DepotEntity;
import com.casabus.orchestrator.repository.jpa.BusAssignmentHistoryRepository;
import com.casabus.orchestrator.repository.jpa.BusRepository;
import com.casabus.orchestrator.repository.jpa.DepotRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Locale;
import java.util.NoSuchElementException;
import java.util.Objects;
import java.util.Set;

/**
 * Fleet mutation semantics mirrored from the Preview Runtime's
 * src/db/fleetRepo.ts (createNewBus / updateBusAssignment / getBusHistory):
 * bus id derivation, defaulted commission fields, status transition event
 * types, history detail text, and most-recent-first history ordering.
 * Both mutations are transactional so a failure never leaves a partially
 * written bus row or assignment history segment (Requirement 1.4).
 */
@Service
public class FleetAssignmentService {

    public static final Set<String> FLEET_STATUSES = Set.of(
            "IN_SERVICE", "MAINTENANCE", "OUT_OF_SERVICE", "DEPOT_RESERVE");

    private static final String DEFAULT_MODEL = "Citaro G Hybrid";
    private static final String DEFAULT_MANUFACTURER = "Mercedes-Benz";
    private static final String DEFAULT_DRIVER = "Y. El Mansouri";
    private static final String DEFAULT_DEPOT_STATUS = "DEPOT_RESERVE";

    private final BusRepository busRepository;
    private final DepotRepository depotRepository;
    private final RouteRepository routeRepository;
    private final BusAssignmentHistoryRepository historyRepository;

    public FleetAssignmentService(
            BusRepository busRepository,
            DepotRepository depotRepository,
            RouteRepository routeRepository,
            BusAssignmentHistoryRepository historyRepository) {
        this.busRepository = busRepository;
        this.depotRepository = depotRepository;
        this.routeRepository = routeRepository;
        this.historyRepository = historyRepository;
    }

    /**
     * Commissions a new vehicle and appends its FLEET_COMMISSIONED history
     * segment. Unknown depots and unknown routes are rejected before any
     * write; invalid or missing status falls back to DEPOT_RESERVE exactly
     * like the Preview Runtime.
     */
    @Transactional
    public BusEntity commissionBus(
            String fleetCode,
            String plateNumber,
            String routeId,
            String depotId,
            String status,
            String model,
            String manufacturer,
            Integer capacity,
            String driverName,
            String actorUid) {
        DepotEntity depot = depotRepository.findById(depotId)
                .orElseThrow(() -> new NoSuchElementException("Depot not found"));
        String assignedRouteId = normalizeOptionalRouteId(routeId);
        if (assignedRouteId != null && !routeRepository.existsById(assignedRouteId)) {
            throw new NoSuchElementException("Route not found");
        }
        String resolvedStatus = status != null && FLEET_STATUSES.contains(status)
                ? status
                : DEFAULT_DEPOT_STATUS;

        Instant now = Instant.now();
        BusEntity bus = new BusEntity();
        bus.setBusId("BUS_" + fleetCode.replaceAll("[^a-zA-Z0-9_-]", "_")
                .toUpperCase(Locale.ROOT));
        bus.setFleetCode(fleetCode.toUpperCase(Locale.ROOT));
        bus.setPlateNumber(plateNumber);
        bus.setRouteId(assignedRouteId);
        bus.setDepotId(depot.getDepotId());
        bus.setStatus(resolvedStatus);
        bus.setModel(orDefault(model, DEFAULT_MODEL));
        bus.setManufacturer(orDefault(manufacturer, DEFAULT_MANUFACTURER));
        bus.setCapacity(clampCapacity(capacity));
        bus.setYear(now.atZone(ZoneOffset.UTC).getYear());
        bus.setMileageKm(0.0);
        bus.setTotalTrips(0);
        bus.setDriverName(orDefault(driverName, DEFAULT_DRIVER));
        bus.setDepotName(depot.getName());
        bus.setLastUpdated(now);

        BusEntity created;
        try {
            created = busRepository.save(bus);
        } catch (DataIntegrityViolationException duplicate) {
            throw new IllegalArgumentException("Fleet code or plate already exists.");
        }

        BusAssignmentHistoryEntity segment = new BusAssignmentHistoryEntity();
        segment.setBusId(created.getBusId());
        segment.setPreviousRouteId(null);
        segment.setRouteId(created.getRouteId());
        segment.setPreviousStatus(null);
        segment.setStatus(created.getStatus());
        segment.setEventType("FLEET_COMMISSIONED");
        segment.setDetails("Commissioned new vehicle " + created.getFleetCode() + " ("
                + created.getPlateNumber() + ") at " + created.getDepotName());
        segment.setChangedByUid(actorUid);
        segment.setStartedAt(now);
        segment.setEndedAt(null);
        historyRepository.save(segment);
        return created;
    }

    /**
     * Applies a bus reassignment: closes the open history segment, updates
     * the persisted bus row, and appends the transition segment, mirroring
     * updateBusAssignment's event-type and detail-text mapping.
     */
    @Transactional
    public BusEntity assignBus(
            String busId,
            String routeId,
            String status,
            String reason,
            String blockId,
            String actorUid) {
        if (status == null || !FLEET_STATUSES.contains(status)) {
            throw new IllegalArgumentException("Invalid fleet status.");
        }
        BusEntity current = busRepository.findById(busId)
                .orElseThrow(() -> new NoSuchElementException("Bus not found"));
        String previousRouteId = current.getRouteId();
        String previousStatus = current.getStatus();
        String nextRouteId = normalizeOptionalRouteId(routeId);
        if (nextRouteId == null) {
            nextRouteId = previousRouteId;
        } else if (!routeRepository.existsById(nextRouteId)) {
            throw new NoSuchElementException("Route not found");
        }

        Instant now = Instant.now();
        for (BusAssignmentHistoryEntity open : historyRepository.findByBusIdAndEndedAtIsNull(busId)) {
            open.setEndedAt(now);
            historyRepository.save(open);
        }

        current.setRouteId(nextRouteId);
        current.setStatus(status);
        current.setLastUpdated(now);
        BusEntity updated = busRepository.save(current);

        BusAssignmentHistoryEntity segment = new BusAssignmentHistoryEntity();
        segment.setBusId(busId);
        segment.setBlockId(blockId);
        segment.setPreviousRouteId(previousRouteId);
        segment.setRouteId(nextRouteId);
        segment.setPreviousStatus(previousStatus);
        segment.setStatus(status);
        segment.setEventType(resolveEventType(previousStatus, status, previousRouteId, nextRouteId));
        segment.setDetails(resolveDetails(reason, previousRouteId, nextRouteId, previousStatus, status));
        segment.setChangedByUid(actorUid);
        segment.setStartedAt(now);
        segment.setEndedAt(null);
        historyRepository.save(segment);
        return updated;
    }

    /** Per-bus assignment timeline, most recent first (Preview parity). */
    public List<BusAssignmentHistoryEntity> busHistory(String busId) {
        return historyRepository.findTop100ByBusIdOrderByIdDesc(busId);
    }

    private static String resolveEventType(String previousStatus, String status,
            String previousRouteId, String nextRouteId) {
        boolean statusChanged = !Objects.equals(previousStatus, status);
        boolean routeChanged = !Objects.equals(previousRouteId, nextRouteId);
        if (statusChanged && !"IN_SERVICE".equals(status)) {
            return switch (status) {
                case "MAINTENANCE" -> "MAINTENANCE_HOLD";
                case "OUT_OF_SERVICE" -> "OUT_OF_SERVICE";
                default -> "DEPOT_RETURN";
            };
        }
        if (routeChanged) {
            return "LINE_REASSIGNMENT";
        }
        return "STATUS_UPDATE";
    }

    private static String resolveDetails(String reason, String previousRouteId, String nextRouteId,
            String previousStatus, String status) {
        if (reason != null && !reason.isBlank()) {
            return reason.trim();
        }
        if (!Objects.equals(previousRouteId, nextRouteId)) {
            return "Reassigned from " + (previousRouteId != null ? previousRouteId : "Unassigned")
                    + " to line " + nextRouteId + " (status: " + status + ")";
        }
        return "Operational status changed from " + previousStatus + " to " + status
                + " on line " + (nextRouteId != null ? nextRouteId : "Depot");
    }

    private static String normalizeOptionalRouteId(String routeId) {
        if (routeId == null || routeId.isBlank()) {
            return null;
        }
        return routeId.trim();
    }

    private static String orDefault(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value;
    }

    private static int clampCapacity(Integer capacity) {
        int requested = capacity == null || capacity == 0 ? 95 : capacity;
        return Math.max(40, Math.min(160, requested));
    }
}

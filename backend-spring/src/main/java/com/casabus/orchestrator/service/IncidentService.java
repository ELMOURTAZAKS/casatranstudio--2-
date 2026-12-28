package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.IncidentEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.domain.jpa.RouteStopEntity;
import com.casabus.orchestrator.repository.jpa.IncidentRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.RouteStopRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NoSuchElementException;

/**
 * Business logic for incident trigger, preview, and resolve, mirroring the
 * Preview Runtime's incidentsRepo.ts behaviour. Trigger creates an ACTIVE
 * entity from the corridorId/incidentType payload, resolves the affected
 * routes/edges exactly like the preview path, publishes the
 * traci:corridorIncident command over MQTT, and returns the persisted entity.
 * Resolve marks the incident RESOLVED and publishes traci:resolveIncident.
 */
@Service
public class IncidentService {

    static final String[] VALID_TYPES = {"BLOCKAGE", "SLOWDOWN", "SURGE"};
    static final String[] VALID_SEVERITIES = {"MODERATE", "HIGH", "CRITICAL"};
    static final String[] VALID_DIRECTIONS = {"OUTBOUND", "INBOUND"};

    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * Casablanca corridor master presets (Requirement 5.1 / 5.2): the same
     * table the Incidents_Page ships as its built-in fallback, now served by
     * the Orchestrator so the console stops maintaining a divergent copy.
     * progressRange mirrors the Preview Runtime's corridor window used to
     * select which SUMO edges a corridor incident throttles.
     */
    record CorridorPreset(
            String id,
            String name,
            String defaultSeverity,
            List<String> routePrefixes,
            double progressFrom,
            double progressTo) {
    }

    static final List<CorridorPreset> CORRIDOR_PRESETS = List.of(
            new CorridorPreset("BLVD_MOHAMMED_V", "Bd Mohammed V / Centre-Ville", "HIGH",
                    List.of("CAS_L09", "CAS_L33"), 0.30, 0.65),
            new CorridorPreset("BLVD_FAR", "Avenue des FAR / Casa-Port", "HIGH",
                    List.of("CAS_L05", "CAS_L11"), 0.25, 0.60),
            new CorridorPreset("TWIN_CENTER", "Twin Center / Maârif", "MODERATE",
                    List.of("CAS_L19", "CAS_L38", "CAS_L60"), 0.30, 0.65),
            new CorridorPreset("OULED_ZIANE", "Gare Ouled Ziane", "MODERATE",
                    List.of("CAS_L11", "CAS_L20"), 0.30, 0.62),
            new CorridorPreset("SIDI_MOUMEN", "Sidi Moumen / Zone Industrielle", "MODERATE",
                    List.of("CAS_L90"), 0.35, 0.70),
            new CorridorPreset("AIN_SEBAA", "Ain Sebaa / Roches Noires", "HIGH",
                    List.of("CAS_L23", "CAS_L33", "CAS_L82"), 0.30, 0.65),
            new CorridorPreset("CORNICHE", "Corniche Ain Diab", "MODERATE",
                    List.of("CAS_L05", "CAS_L50"), 0.35, 0.75),
            new CorridorPreset("PLACE_CONCORDE", "Place de la Concorde", "CRITICAL",
                    List.of("CAS_L11", "CAS_L33", "CAS_L55"), 0.30, 0.62),
            new CorridorPreset("MOHAMMEDIA_RTE", "Route Mohammedia / L900", "MODERATE",
                    List.of("CAS_L900"), 0.35, 0.70),
            new CorridorPreset("LISSASFA", "Lissasfa / Dar Bouazza", "MODERATE",
                    List.of("CAS_L16", "CAS_L50"), 0.35, 0.70));

    private record CorridorEffects(
            String corridorId,
            String corridorName,
            List<String> affectedRouteIds,
            List<String> affectedEdgeIds,
            List<String> detourEdgeIds,
            double speedScale) {
    }

    private final IncidentRepository incidentRepository;
    private final RouteRepository routeRepository;
    private final RouteStopRepository routeStopRepository;
    private final SimulationCommandService commandService;

    public IncidentService(
            IncidentRepository incidentRepository,
            RouteRepository routeRepository,
            RouteStopRepository routeStopRepository,
            SimulationCommandService commandService) {
        this.incidentRepository = incidentRepository;
        this.routeRepository = routeRepository;
        this.routeStopRepository = routeStopRepository;
        this.commandService = commandService;
    }

    // ---------------------------------------------------------------- presets

    /** Contract view of the corridor preset table served on GET /api/v1/incidents. */
    public static List<Map<String, Object>> corridorPresets() {
        List<Map<String, Object>> views = new ArrayList<>();
        for (CorridorPreset preset : CORRIDOR_PRESETS) {
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("id", preset.id());
            view.put("name", preset.name());
            view.put("defaultSeverity", preset.defaultSeverity());
            view.put("routePrefixes", preset.routePrefixes());
            views.add(view);
        }
        return views;
    }

    // ---------------------------------------------------------------- preview

    /**
     * Pre-trigger preview (Requirements 5.1, 5.2): resolves the affected
     * routes, throttled SUMO edges, and resulting speed scale for a corridor /
     * incident-type pair using exactly the resolution used at trigger time,
     * without persisting anything.
     *
     * @throws IllegalArgumentException when corridorId/incidentType are blank
     *                                  or the incident type is unknown
     */
    public Map<String, Object> previewCorridorIncident(String corridorId, String incidentType) {
        requireValid(corridorId, incidentType);
        CorridorEffects effects = resolveCorridorEffects(corridorId, incidentType, null, null);
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("corridorId", effects.corridorId());
        payload.put("corridorName", effects.corridorName());
        payload.put("incidentType", incidentType.trim().toUpperCase(Locale.ROOT));
        payload.put("affectedRouteIds", effects.affectedRouteIds());
        payload.put("affectedEdgeIds", effects.affectedEdgeIds());
        payload.put("speedScale", effects.speedScale());
        return payload;
    }

    // ---------------------------------------------------------------- trigger

    /**
     * Creates, persists, and dispatches a new corridor incident.
     *
     * @param routeId       required; must exist in routes table
     * @param corridorId    required; corridor preset identifier
     * @param corridorName  human-readable corridor name (may be null; defaults to preset name)
     * @param incidentType  BLOCKAGE | SLOWDOWN | SURGE
     * @param severity      MODERATE | HIGH | CRITICAL (nullable; defaults to preset/HIGH)
     * @param direction     OUTBOUND | INBOUND (nullable; defaults to OUTBOUND)
     * @param triggeredByUid actor uid for audit trail
     * @return the persisted IncidentEntity
     * @throws NoSuchElementException   if routeId is not found
     * @throws IllegalArgumentException if required fields are blank or enum values are invalid
     */
    public IncidentEntity triggerIncident(
            String routeId,
            String corridorId,
            String corridorName,
            String incidentType,
            String severity,
            String direction,
            String triggeredByUid) {

        requireValid(corridorId, incidentType);
        String resolvedSeverity = blank(severity)
                ? presetFor(corridorId).defaultSeverity()
                : severity.trim().toUpperCase(Locale.ROOT);
        if (!validEnum(resolvedSeverity, VALID_SEVERITIES)) {
            throw new IllegalArgumentException(
                    "severity must be MODERATE, HIGH, or CRITICAL.");
        }
        String resolvedDirection = blank(direction) ? "OUTBOUND" : direction.trim().toUpperCase(Locale.ROOT);
        if (!validEnum(resolvedDirection, VALID_DIRECTIONS)) {
            throw new IllegalArgumentException("direction must be OUTBOUND or INBOUND.");
        }

        // Validate routeId when provided; corridorId-only requests (no explicit routeId) are
        // accepted since the Preview Runtime uses a preset system that may not have a DB route.
        if (!blank(routeId)) {
            if (!routeRepository.existsById(routeId.trim())) {
                throw new NoSuchElementException("Route not found: " + routeId);
            }
        }

        CorridorEffects effects = resolveCorridorEffects(
                corridorId, incidentType, routeId, corridorName);

        String incidentId = "INC_" + effects.corridorId() + "_" + System.currentTimeMillis();

        IncidentEntity entity = new IncidentEntity();
        entity.setIncidentId(incidentId);
        entity.setRouteId(blank(routeId) ? null : routeId.trim());
        entity.setDirection(resolvedDirection);
        entity.setCorridorId(effects.corridorId());
        entity.setCorridorName(effects.corridorName());
        entity.setIncidentType(incidentType.trim().toUpperCase(Locale.ROOT));
        entity.setSeverity(resolvedSeverity);
        entity.setSpeedScale(effects.speedScale());
        entity.setAffectedRouteIds(writeJsonArray(effects.affectedRouteIds()));
        entity.setAffectedEdgeIds(writeJsonArray(effects.affectedEdgeIds()));
        entity.setDetourEdgeIds(writeJsonArray(effects.detourEdgeIds()));
        entity.setReroutedBusIds(writeJsonArray(List.of()));
        entity.setStatus("ACTIVE");
        entity.setTriggeredByUid(triggeredByUid);
        entity.setTriggeredAt(Instant.now());

        incidentRepository.save(entity);

        // Publish the traci:corridorIncident command over MQTT so the Simulator Worker
        // throttles the resolved SUMO edges (mirrors simulator.applyCorridorIncident).
        Map<String, Object> command = new LinkedHashMap<>();
        command.put("type", "traci:corridorIncident");
        command.put("incidentId", incidentId);
        command.put("edgeIds", effects.affectedEdgeIds());
        command.put("detourEdgeIds", effects.detourEdgeIds());
        command.put("speedScale", effects.speedScale());
        command.put("routeIds", effects.affectedRouteIds());
        command.put("corridorId", effects.corridorId());
        command.put("direction", resolvedDirection);
        commandService.dispatchCommand(command);

        return entity;
    }

    /**
     * Marks the incident RESOLVED, records resolvedAt, and dispatches the
     * traci:resolveIncident command.
     *
     * @throws NoSuchElementException if no incident with the given id exists
     * @throws IllegalStateException  if the incident is already RESOLVED
     */
    public IncidentEntity resolveIncident(String incidentId) {
        IncidentEntity entity = incidentRepository.findById(incidentId)
                .orElseThrow(() -> new NoSuchElementException(
                        "Incident not found: " + incidentId));
        if ("RESOLVED".equals(entity.getStatus())) {
            throw new IllegalStateException(
                    "Incident " + incidentId + " is already in state RESOLVED.");
        }
        entity.setStatus("RESOLVED");
        entity.setResolvedAt(Instant.now());
        incidentRepository.save(entity);

        // Publish the traci:resolveIncident command over MQTT (mirrors
        // simulator.resolveCorridorIncident in server.ts).
        Map<String, Object> command = new LinkedHashMap<>();
        command.put("type", "traci:resolveIncident");
        command.put("incidentId", incidentId);
        commandService.dispatchCommand(command);

        return entity;
    }

    // ---------------------------------------------------- shared resolution

    /**
     * Speed-scale table shared by trigger, preview, and response echo fields.
     */
    public static double speedScaleFor(String incidentType) {
        String type = incidentType == null ? "" : incidentType.trim().toUpperCase(Locale.ROOT);
        return switch (type) {
            case "BLOCKAGE" -> 0.25;
            case "SLOWDOWN" -> 0.48;
            case "SURGE" -> 0.62;
            default -> 0.35;
        };
    }

    /** Parses a persisted JSON array column back into a string list. */
    public static List<String> parseJsonArray(String json) {
        if (json == null || json.isBlank()) {
            return List.of();
        }
        try {
            JsonNode node = JSON.readTree(json);
            if (!node.isArray()) {
                return List.of();
            }
            List<String> values = new ArrayList<>();
            node.forEach(item -> values.add(item.asText()));
            return values;
        } catch (Exception malformed) {
            return List.of();
        }
    }

    private static void requireValid(String corridorId, String incidentType) {
        if (blank(corridorId) || blank(incidentType)) {
            throw new IllegalArgumentException("corridorId and incidentType are required.");
        }
        if (!validEnum(incidentType, VALID_TYPES)) {
            throw new IllegalArgumentException(
                    "incidentType must be BLOCKAGE, SLOWDOWN, or SURGE.");
        }
    }

    private static CorridorPreset presetFor(String corridorId) {
        String normalized = corridorId == null ? "" : corridorId.trim().toUpperCase(Locale.ROOT);
        return CORRIDOR_PRESETS.stream()
                .filter(preset -> preset.id().toUpperCase(Locale.ROOT).equals(normalized))
                .findFirst()
                .orElse(CORRIDOR_PRESETS.get(0));
    }

    /**
     * Port of resolveCorridorTargets in src/db/incidentsRepo.ts: preset
     * fallback, affected route resolution against persisted routes, and
     * SUMO edge selection through the corridor's progress window. Edge ids
     * keep the Preview Runtime's {@code E_<route>_<i>_<i+1>} vocabulary with
     * {@code _REV} twins, so both runtimes throttle the same edges.
     */
    private CorridorEffects resolveCorridorEffects(
            String corridorId, String incidentType, String routeId, String corridorName) {
        CorridorPreset preset = presetFor(corridorId);
        // Keep the operator's corridor identifier verbatim (upper-cased); the
        // preset drives naming, prefixes, and the edge progress window only.
        String normalizedCorridorId = corridorId.trim().toUpperCase(Locale.ROOT);
        String resolvedCorridorName = blank(corridorName)
                ? preset.name()
                : corridorName.trim();

        List<RouteEntity> routes = safeRoutes();
        LinkedHashSet<String> affectedRouteIds = new LinkedHashSet<>();
        if (!blank(routeId)) {
            affectedRouteIds.add(routeId.trim());
        }
        List<RouteEntity> matching = routes.stream()
                .filter(route -> matchesAnyPrefix(route, preset.routePrefixes()))
                .toList();
        if (!matching.isEmpty()) {
            matching.forEach(route -> affectedRouteIds.add(route.getRouteId()));
        } else {
            // No persisted route matches the preset prefixes yet: fall back to the
            // prefixes themselves (they are the canonical CAS_L* route ids) and,
            // when routes exist at all, to the first two like the Preview Runtime.
            preset.routePrefixes().forEach(prefix -> affectedRouteIds.add(prefix));
            if (routes.size() > 1 && affectedRouteIds.isEmpty()) {
                routes.stream().limit(2).forEach(route -> affectedRouteIds.add(route.getRouteId()));
            }
        }

        LinkedHashSet<String> affectedEdgeIds = new LinkedHashSet<>();
        LinkedHashSet<String> detourEdgeIds = new LinkedHashSet<>();
        Map<String, RouteEntity> routesById = new LinkedHashMap<>();
        routes.forEach(route -> routesById.put(route.getRouteId(), route));
        for (String affectedRouteId : affectedRouteIds) {
            collectCorridorEdges(affectedRouteId, routesById.get(affectedRouteId),
                    preset, affectedEdgeIds, detourEdgeIds);
        }
        // Detour candidates are capped like the Preview Runtime (slice(0, 12)).
        List<String> detours = detourEdgeIds.stream().limit(12).toList();

        return new CorridorEffects(
                normalizedCorridorId,
                resolvedCorridorName,
                List.copyOf(affectedRouteIds),
                List.copyOf(affectedEdgeIds),
                detours,
                speedScaleFor(incidentType));
    }

    private static boolean matchesAnyPrefix(RouteEntity route, List<String> prefixes) {
        String routeId = route.getRouteId() == null ? "" : route.getRouteId().trim();
        String shortName = route.getShortName() == null ? "" : route.getShortName().trim();
        for (String prefix : prefixes) {
            String p = prefix.trim().toUpperCase(Locale.ROOT);
            if (!p.isEmpty()
                    && (routeId.toUpperCase(Locale.ROOT).equals(p)
                        || routeId.toUpperCase(Locale.ROOT).startsWith(p)
                        || shortName.toUpperCase(Locale.ROOT).equals(p))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Derives the corridor-window edges of one route. When persisted stop
     * sequences exist they drive edge bounds exactly like the Preview graph;
     * otherwise edge count comes from the route's stopsCount (or a stable
     * default), keeping preview output deterministic and non-empty.
     */
    private void collectCorridorEdges(
            String routeId,
            RouteEntity route,
            CorridorPreset preset,
            LinkedHashSet<String> affectedEdgeIds,
            LinkedHashSet<String> detourEdgeIds) {
        String cleanRouteId = routeId.replaceAll("[^a-zA-Z0-9_]", "_");
        List<RouteStopEntity> stops = List.of();
        try {
            List<RouteStopEntity> persisted =
                    routeStopRepository.findByRouteIdAndDirectionOrderByStopSequenceAsc(
                            routeId, "OUTBOUND");
            if (persisted != null) {
                stops = persisted;
            }
        } catch (RuntimeException unavailable) {
            stops = List.of();
        }

        double totalLengthMeters = route != null && route.getTotalLengthMeters() != null
                && route.getTotalLengthMeters() > 0
                ? route.getTotalLengthMeters() : 0.0;

        if (stops.size() >= 2) {
            for (int idx = 1; idx < stops.size(); idx++) {
                double startDist = distanceOr(stops.get(idx - 1), 0.0);
                double endDist = distanceOr(stops.get(idx), startDist);
                double total = totalLengthMeters > 0
                        ? Math.max(100.0, totalLengthMeters) : 100.0;
                double progress = ((startDist + endDist) / 2.0) / total;
                String edgeId = "E_" + cleanRouteId + "_" + (idx - 1) + "_" + idx;
                if (progress >= preset.progressFrom() && progress <= preset.progressTo()) {
                    affectedEdgeIds.add(edgeId);
                    affectedEdgeIds.add(edgeId + "_REV");
                } else if (idx > 1 && idx < stops.size() - 1) {
                    detourEdgeIds.add(edgeId);
                }
            }
            return;
        }

        int stopCount = route != null && route.getStopsCount() != null
                ? route.getStopsCount() : 8;
        for (int i = 0; i + 1 < stopCount; i++) {
            double progress = (i + 1.0) / Math.max(1, stopCount);
            String edgeId = "E_" + cleanRouteId + "_" + i + "_" + (i + 1);
            if (progress >= preset.progressFrom() && progress <= preset.progressTo()) {
                affectedEdgeIds.add(edgeId);
                affectedEdgeIds.add(edgeId + "_REV");
            } else if (i > 0 && i < stopCount - 1) {
                detourEdgeIds.add(edgeId);
            }
        }
    }

    private static double distanceOr(RouteStopEntity stop, double fallback) {
        Double distance = stop.getDistanceAlongRouteMeters();
        return distance != null ? distance : fallback;
    }

    private List<RouteEntity> safeRoutes() {
        try {
            List<RouteEntity> routes = routeRepository.findAll();
            return routes == null ? List.of() : routes;
        } catch (RuntimeException unavailable) {
            return List.of();
        }
    }

    private static String writeJsonArray(List<String> values) {
        try {
            return JSON.writeValueAsString(values == null ? List.of() : values);
        } catch (Exception failure) {
            return "[]";
        }
    }

    // ------------------------------------------------------------------ utils

    private static boolean blank(String s) {
        return s == null || s.isBlank();
    }

    private static boolean validEnum(String value, String[] allowed) {
        for (String a : allowed) {
            if (a.equalsIgnoreCase(value)) return true;
        }
        return false;
    }
}

package com.casabus.orchestrator.service;

import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Derives per-corridor KPI blocks from a telemetry snapshot payload
 * (Requirement 7.1).
 *
 * A corridor is identified strictly by (routeId, direction): buses of
 * different routes or opposite directions of the same route are never
 * compared. The bunching evaluation is a minimal Java port of the ML
 * Service's deterministic corridor detector (ml_service/bunching.py):
 * buses are ordered leader-to-tail by their travel progress along the
 * corridor direction, every consecutive (leader, trailing) pair is scored
 * against headway-ratio and physical-spacing thresholds, and a pair at or
 * below a severe threshold is SEVERE while a pair at or below the warning
 * threshold is WARNING.
 *
 * Threshold defaults mirror the ML Service environment defaults
 * (headway ratio 0.5/0.75, spacing 50 m/120 m, scheduled headway 480 s,
 * fallback speed 6.5 m/s) and are overridable through properties.
 *
 * The service is pure with respect to the snapshot tree: it never mutates
 * the parsed frame, and a derivation failure for one corridor only omits
 * that corridor's block so KPI degradation never blocks broadcasting.
 */
@Service
public class CorridorKpiService {

    private static final Logger log = LoggerFactory.getLogger(CorridorKpiService.class);

    public static final String SEVERITY_SEVERE = "SEVERE";
    public static final String SEVERITY_WARNING = "WARNING";
    public static final String SEVERITY_NONE = "NONE";

    private final double severeHeadwayRatio;
    private final double warningHeadwayRatio;
    private final double severeSpacingM;
    private final double warningSpacingM;
    private final double defaultScheduledHeadwaySec;
    private final double defaultSpeedMps;

    public CorridorKpiService(
            @Value("${casatran.corridor.bunching.severe-headway-ratio:0.5}") double severeHeadwayRatio,
            @Value("${casatran.corridor.bunching.warning-headway-ratio:0.75}") double warningHeadwayRatio,
            @Value("${casatran.corridor.bunching.severe-spacing-m:50}") double severeSpacingM,
            @Value("${casatran.corridor.bunching.warning-spacing-m:120}") double warningSpacingM,
            @Value("${casatran.corridor.bunching.default-scheduled-headway-sec:480}") double defaultScheduledHeadwaySec,
            @Value("${casatran.corridor.bunching.default-speed-mps:6.5}") double defaultSpeedMps) {
        this.severeHeadwayRatio = severeHeadwayRatio;
        this.warningHeadwayRatio = warningHeadwayRatio;
        this.severeSpacingM = severeSpacingM;
        this.warningSpacingM = warningSpacingM;
        this.defaultScheduledHeadwaySec = defaultScheduledHeadwaySec;
        this.defaultSpeedMps = defaultSpeedMps;
    }

    // ---------------------------------------------------------------- api

    /**
     * Derives the corridor KPI blocks for one snapshot payload, grouped by
     * (routeId, direction) and ordered by corridor key for stable payloads.
     * Returns an empty list when the snapshot carries no usable bus frames.
     */
    public List<Map<String, Object>> deriveCorridorKpis(JsonNode snapshotRoot) {
        List<Map<String, Object>> blocks = new ArrayList<>();
        if (snapshotRoot == null || !snapshotRoot.isObject()) {
            return blocks;
        }
        JsonNode busesNode = snapshotRoot.path("buses");
        if (!busesNode.isArray() || busesNode.isEmpty()) {
            return blocks;
        }
        Map<String, Double> routeLengthM = readRouteLengths(snapshotRoot.path("routes"));
        Map<String, List<BusFrame>> corridors = new TreeMap<>();

        for (JsonNode bus : busesNode) {
            BusFrame frame = parseBusFrame(bus, routeLengthM);
            if (frame.routeId == null || frame.direction == null || frame.progressM == null) {
                // Unidentifiable or unpositioned buses stay isolated: strict
                // corridor isolation drops them from pairwise evaluation.
                continue;
            }
            corridors.computeIfAbsent(corridorKey(frame.routeId, frame.direction),
                    k -> new ArrayList<>()).add(frame);
        }

        JsonNode holdingEvents = snapshotRoot.path("holdingEvents");

        for (Map.Entry<String, List<BusFrame>> entry : corridors.entrySet()) {
            try {
                blocks.add(buildCorridorBlock(entry.getKey(), entry.getValue(), holdingEvents));
            } catch (Exception ex) {
                // Degrade per corridor: omit the failing block, keep others.
                log.warn("Skipping corridor KPI block for {}: {}", entry.getKey(), ex.getMessage());
            }
        }
        return blocks;
    }

    public static String corridorKey(String routeId, String direction) {
        return (routeId == null || routeId.isBlank() ? "UNKNOWN" : routeId)
                + "|"
                + (direction == null || direction.isBlank() ? "UNKNOWN" : direction);
    }

    // ------------------------------------------------------------ internals

    private Map<String, Double> readRouteLengths(JsonNode routesNode) {
        Map<String, Double> lengths = new LinkedHashMap<>();
        if (routesNode != null && routesNode.isArray()) {
            for (JsonNode route : routesNode) {
                String routeId = firstText(route, "routeId", "route_id");
                Double totalLen = firstDouble(route, "totalLengthMeters", "total_length_meters", "totalLenMeters");
                if (routeId != null && totalLen != null && totalLen > 0) {
                    lengths.put(routeId, totalLen);
                }
            }
        }
        return lengths;
    }

    private BusFrame parseBusFrame(JsonNode bus, Map<String, Double> routeLengthM) {
        BusFrame frame = new BusFrame();
        frame.busId = firstText(bus, "busId", "bus_id");
        frame.routeId = firstText(bus, "routeId", "route_id");
        frame.direction = normalizeDirection(firstText(bus, "direction"));
        Double distanceAlongRoute = firstDouble(bus,
                "progressM", "progress_m", "distance_along_route_m",
                "distanceAlongRouteMeters", "distanceMeters");
        // Direction-aware progress: explicit progress fields win; otherwise
        // the raw along-stop-axis distance is interpreted per direction
        // (OUTBOUND progresses with the axis, INBOUND against it).
        if (distanceAlongRoute == null) {
            frame.progressM = null;
        } else if ("INBOUND".equals(frame.direction)) {
            Double totalLen = frame.routeId == null ? null : routeLengthM.get(frame.routeId);
            frame.progressM = totalLen == null ? null : Math.max(0.0, totalLen - distanceAlongRoute);
        } else {
            frame.progressM = Math.max(0.0, distanceAlongRoute);
        }
        frame.headwaySec = firstDouble(bus,
                "forwardHeadwaySec", "forward_headway_sec",
                "observedHeadwaySec", "currentHeadwaySec");
        frame.scheduledHeadwaySec = firstDouble(bus, "scheduledHeadwaySec", "scheduled_headway_sec");
        Double speedMps = firstDouble(bus, "speedMps", "speed_mps");
        if (speedMps == null) {
            Double speedKmh = firstDouble(bus, "speedKmh", "speed_kmh");
            speedMps = speedKmh == null ? null : speedKmh / 3.6;
        }
        frame.speedMps = speedMps;
        Double holdRemaining = firstDouble(bus, "activeHoldRemainingSec", "active_hold_remaining_sec");
        String state = firstText(bus, "state");
        Boolean holdingFlag = firstBoolean(bus, "isHolding", "holding");
        frame.holdActive = (holdRemaining != null && holdRemaining > 0)
                || "HOLDING".equals(state)
                || Boolean.TRUE.equals(holdingFlag);
        JsonNode predictions = bus.path("predictions");
        frame.segmentEtaSec = firstDouble(bus, "segmentEtaSec", "segment_eta_sec");
        if (frame.segmentEtaSec == null) {
            frame.segmentEtaSec = firstDouble(predictions, "nextStopEtaSec", "next_stop_eta_sec");
        }
        frame.terminalEtaSec = firstDouble(bus, "terminalEtaSec", "terminal_eta_sec");
        if (frame.terminalEtaSec == null) {
            frame.terminalEtaSec = firstDouble(predictions, "terminusEtaSec", "terminus_eta_sec");
        }
        return frame;
    }

    private Map<String, Object> buildCorridorBlock(String key, List<BusFrame> members, JsonNode holdingEvents) {
        members.sort(Comparator.comparing(BusFrame::progressSafe).reversed());

        String routeId = members.get(0).routeId;
        String direction = members.get(0).direction;

        int severePairs = 0;
        int warningPairs = 0;
        boolean anySegmentEta = false;
        boolean anyTerminalEta = false;
        double headwaySum = 0.0;
        int headwayCount = 0;
        List<Double> headways = new ArrayList<>();
        int activeHoldCount = 0;

        for (BusFrame bus : members) {
            if (bus.segmentEtaSec != null) {
                anySegmentEta = true;
            }
            if (bus.terminalEtaSec != null) {
                anyTerminalEta = true;
            }
            if (bus.holdActive) {
                activeHoldCount++;
            }
            if (bus.headwaySec != null && bus.headwaySec >= 0) {
                headways.add(bus.headwaySec);
                headwaySum += bus.headwaySec;
                headwayCount++;
            }
        }

        for (int i = 0; i + 1 < members.size(); i++) {
            BusFrame leader = members.get(i);
            BusFrame trailer = members.get(i + 1);
            double spacingM = Math.max(0.0, leader.progressSafe() - trailer.progressSafe());

            double scheduled = trailer.scheduledHeadwaySec != null ? trailer.scheduledHeadwaySec
                    : (leader.scheduledHeadwaySec != null ? leader.scheduledHeadwaySec : defaultScheduledHeadwaySec);
            if (scheduled <= 0) {
                scheduled = defaultScheduledHeadwaySec;
            }
            Double observed = (trailer.headwaySec != null && trailer.headwaySec >= 0) ? trailer.headwaySec : null;
            if (observed == null) {
                double speed = (trailer.speedMps != null && trailer.speedMps > 0) ? trailer.speedMps : defaultSpeedMps;
                observed = spacingM / speed;
            }
            Double headwayRatio = scheduled > 0 ? observed / scheduled : null;

            String severity = severityFor(headwayRatio, spacingM);
            if (SEVERITY_SEVERE.equals(severity)) {
                severePairs++;
            } else if (SEVERITY_WARNING.equals(severity)) {
                warningPairs++;
            }
        }

        int snapshotHoldEvents = countHoldingEvents(holdingEvents, routeId, direction);

        String worstSeverity = severePairs > 0 ? SEVERITY_SEVERE
                : (warningPairs > 0 ? SEVERITY_WARNING : SEVERITY_NONE);

        Map<String, Object> bunchingSeverityObj = new LinkedHashMap<>();
        bunchingSeverityObj.put("worstSeverity", worstSeverity);
        bunchingSeverityObj.put("severe", severePairs);
        bunchingSeverityObj.put("warning", warningPairs);

        Map<String, Object> block = new LinkedHashMap<>();
        block.put("corridorKey", key);
        block.put("routeId", routeId);
        block.put("direction", direction);
        block.put("busCount", members.size());
        block.put("headwayCvPct", headwayCvPct(headways, headwaySum, headwayCount));
        block.put("meanHeadwaySec", headwayCount > 0 ? round2(headwaySum / headwayCount) : 0.0);
        block.put("bunchedPairCount", severePairs + warningPairs);
        block.put("bunchingSeverity", bunchingSeverityObj);
        block.put("activeHoldCount", activeHoldCount + snapshotHoldEvents);
        block.put("segmentEtaAvailable", anySegmentEta);
        block.put("terminalEtaAvailable", anyTerminalEta);
        return block;
    }

    /**
     * Severity mapping ported from ml_service/bunching.py: at-or-below the
     * severe threshold (either dimension) is SEVERE, then at-or-below the
     * warning threshold is WARNING, otherwise NONE.
     */
    private String severityFor(Double headwayRatio, double spacingM) {
        if (headwayRatio != null && headwayRatio <= severeHeadwayRatio) {
            return SEVERITY_SEVERE;
        }
        if (spacingM <= severeSpacingM) {
            return SEVERITY_SEVERE;
        }
        if (headwayRatio != null && headwayRatio <= warningHeadwayRatio) {
            return SEVERITY_WARNING;
        }
        if (spacingM <= warningSpacingM) {
            return SEVERITY_WARNING;
        }
        return SEVERITY_NONE;
    }

    private double headwayCvPct(List<Double> headways, double sum, int count) {
        if (count == 0) {
            return 0.0;
        }
        double mean = sum / count;
        if (mean <= 0) {
            return 0.0;
        }
        double variance = 0.0;
        for (double h : headways) {
            double delta = h - mean;
            variance += delta * delta;
        }
        variance /= count;
        return round2(Math.sqrt(variance) / mean * 100.0);
    }

    private int countHoldingEvents(JsonNode holdingEvents, String routeId, String direction) {
        if (holdingEvents == null || !holdingEvents.isArray() || holdingEvents.isEmpty()) {
            return 0;
        }
        int count = 0;
        for (JsonNode event : holdingEvents) {
            String eventRoute = firstText(event, "routeId", "route_id");
            String eventDirection = normalizeDirection(firstText(event, "direction"));
            String busId = firstText(event, "busId", "bus_id");
            Double remaining = firstDouble(event, "activeHoldRemainingSec", "holdRemainingSec");
            boolean active = (remaining != null && remaining > 0)
                    || Boolean.TRUE.equals(firstBoolean(event, "active", "applied"));
            if (eventRoute == null || !eventRoute.equals(routeId)) {
                continue;
            }
            if (eventDirection != null && !eventDirection.equals(direction)) {
                continue;
            }
            if (busId == null || active) {
                count++;
            }
        }
        return count;
    }

    private static String normalizeDirection(String raw) {
        if (raw == null) {
            return null;
        }
        String key = raw.trim().toUpperCase();
        switch (key) {
            case "INBOUND":
            case "I":
            case "0":
                return "INBOUND";
            case "OUTBOUND":
            case "O":
            case "1":
                return "OUTBOUND";
            default:
                return key.isEmpty() ? null : key;
        }
    }

    private static String firstText(JsonNode node, String... names) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return null;
        }
        for (String name : names) {
            JsonNode value = node.path(name);
            if (!value.isMissingNode() && !value.isNull()) {
                String text = value.asText(null);
                if (text != null && !text.isBlank()) {
                    return text;
                }
            }
        }
        return null;
    }

    private static Double firstDouble(JsonNode node, String... names) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return null;
        }
        for (String name : names) {
            JsonNode value = node.path(name);
            if (value.isNumber()) {
                return value.asDouble();
            }
            if (value.isTextual()) {
                try {
                    return Double.parseDouble(value.asText().trim());
                } catch (NumberFormatException ignored) {
                    // fall through to the next alias
                }
            }
        }
        return null;
    }

    private static Boolean firstBoolean(JsonNode node, String... names) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return null;
        }
        for (String name : names) {
            JsonNode value = node.path(name);
            if (value.isBoolean()) {
                return value.asBoolean();
            }
        }
        return null;
    }

    private static double round2(double value) {
        return Math.round(value * 100.0) / 100.0;
    }

    /** Minimal parsed view of one snapshot bus frame used for KPI derivation. */
    private static final class BusFrame {
        String busId;
        String routeId;
        String direction;
        Double progressM;
        Double headwaySec;
        Double scheduledHeadwaySec;
        Double speedMps;
        boolean holdActive;
        Double segmentEtaSec;
        Double terminalEtaSec;

        double progressSafe() {
            return progressM == null ? 0.0 : progressM;
        }
    }
}

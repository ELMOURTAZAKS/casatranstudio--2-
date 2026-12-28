package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import com.casabus.orchestrator.domain.mongo.BusTelemetryDocument;
import com.casabus.orchestrator.domain.mongo.MlPredictionAuditDocument;
import com.casabus.orchestrator.domain.mongo.StopPassageDocument;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Ingests MQTT telemetry frames from Mosquitto:
 * <ul>
 *   <li>{@code transit/telemetry/snapshot} — broadcast WS + throttled PG run &amp; Mongo bus_telemetry batch</li>
 *   <li>{@code transit/telemetry/holding} — PG holding_events</li>
 *   <li>{@code transit/telemetry/stop_passage} — Mongo stop_passage_events (training ground truth)</li>
 *   <li>{@code transit/telemetry/ml_audit} — Mongo ml_prediction_audits (model drift tracking)</li>
 * </ul>
 *
 * <h2>Broadcast-first invariant (Requirements 9.1, 9.5)</h2>
 * <p>For every snapshot, the WebSocket fan-out via
 * {@link com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler#broadcastSnapshot}
 * is <strong>always completed before any persistence call is attempted</strong>.
 * Persistence exceptions (whether from the Relational Store via
 * {@link com.casabus.orchestrator.repository.jpa.SimulationRunRepository} or from the
 * Telemetry Store via
 * {@link com.casabus.orchestrator.repository.mongo.BusTelemetryRepository}) are caught
 * individually and logged; they never propagate back to the MQTT listener or suppress the
 * broadcast that already fired.  A complete Telemetry Store outage therefore never
 * interrupts live WebSocket fan-out.</p>
 *
 * <p>Similarly, each {@code stop_passage} and {@code ml_audit} record is persisted inside
 * its own try/catch so a single malformed-document save failure cannot kill processing of
 * subsequent messages (Requirement 9.3).</p>
 */
@Service
public class TelemetryIngestionService {

    private static final Logger log = LoggerFactory.getLogger(TelemetryIngestionService.class);
    private static final long PERSIST_INTERVAL_SIM_SEC = 10L;

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final SimulationRunRepository runRepository;
    private final HoldingEventRepository holdingRepository;
    private final BusTelemetryRepository telemetryRepository;
    private final StopPassageRepository stopPassageRepository;
    private final MlPredictionAuditRepository mlAuditRepository;
    private final CorridorKpiService corridorKpiService;
    private final TransitDashboardWebSocketHandler webSocketHandler;

    private volatile long lastPersistedSimSec = -PERSIST_INTERVAL_SIM_SEC;
    private volatile String activeRunId = "BOOT";
    /** Wall-clock instant of the most recent snapshot broadcast; null until first snapshot arrives. */
    private volatile Instant lastSnapshotAt = null;

    public TelemetryIngestionService(
            SimulationRunRepository runRepository,
            HoldingEventRepository holdingRepository,
            BusTelemetryRepository telemetryRepository,
            StopPassageRepository stopPassageRepository,
            MlPredictionAuditRepository mlAuditRepository,
            CorridorKpiService corridorKpiService,
            TransitDashboardWebSocketHandler webSocketHandler) {
        this.runRepository = runRepository;
        this.holdingRepository = holdingRepository;
        this.telemetryRepository = telemetryRepository;
        this.stopPassageRepository = stopPassageRepository;
        this.mlAuditRepository = mlAuditRepository;
        this.corridorKpiService = corridorKpiService;
        this.webSocketHandler = webSocketHandler;
    }

    public void processTelemetryMessage(String topic, String payload) {
        try {
            JsonNode root = objectMapper.readTree(payload);
            if (topic.endsWith("/holding") || topic.contains("holding")) {
                ingestHoldingEvent(root);
            } else if (topic.endsWith("/stop_passage") || topic.contains("stop_passage")) {
                ingestStopPassage(root);
            } else if (topic.endsWith("/ml_audit") || topic.contains("ml_audit")) {
                ingestMlAudit(root);
            } else if (topic.contains("snapshot") || root.has("kpis") || root.path("payload").has("kpis")) {
                handleSnapshotMessage(root, payload);
            }
        } catch (Exception ex) {
            log.error("Failed to process MQTT payload on {}: {}", topic, ex.getMessage());
        }
    }

    /**
     * Processes one snapshot frame: enriches the broadcast envelope with per-corridor KPIs,
     * fans the envelope out to all connected WebSocket sessions, then — after the broadcast
     * returns — throttles the write to the Relational Store and Telemetry Store.
     *
     * <p><strong>Broadcast-first contract (Requirements 9.1, 9.5):</strong>
     * {@code webSocketHandler.broadcastSnapshot()} is called <em>before</em> any persistence
     * code runs.  All persistence calls that follow are individually wrapped so that a
     * Relational Store or Telemetry Store failure never suppresses the broadcast that
     * already completed.</p>
     */
    private void handleSnapshotMessage(JsonNode root, String rawPayload) throws Exception {
        boolean hasEnvelope = root.has("type") && root.has("payload");
        JsonNode snapshotNode = hasEnvelope ? root.path("payload") : root;
        String rawSnapshotJson = hasEnvelope ? objectMapper.writeValueAsString(snapshotNode) : rawPayload;

        // Rebuild the broadcast envelope around a copy of the snapshot so the
        // raw snapshot forwarded to consumers and persistence stays untouched.
        ObjectNode payloadNode = snapshotNode.isObject()
                ? ((ObjectNode) snapshotNode).deepCopy()
                : objectMapper.createObjectNode();
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("type", "snapshot");
        envelope.set("payload", payloadNode);

        // Requirement 7.1: attach per-corridor KPI blocks to the broadcast
        // envelope. Derivation runs with a 150 ms budget so a pathological
        // snapshot cannot stall the broadcast thread. Failures and timeouts
        // degrade honestly to broadcasting without corridorKpis.
        java.util.List<java.util.Map<String, Object>> corridorKpis = null;
        String corridorKpisJson = null;
        try {
            final JsonNode snapshotForKpi = snapshotNode;
            java.util.concurrent.Future<java.util.List<java.util.Map<String, Object>>> kpiFuture =
                java.util.concurrent.Executors.newSingleThreadExecutor().submit(
                    () -> corridorKpiService.deriveCorridorKpis(snapshotForKpi));
            corridorKpis = kpiFuture.get(150, java.util.concurrent.TimeUnit.MILLISECONDS);
            if (corridorKpis != null && !corridorKpis.isEmpty()) {
                ArrayNode corridorKpisNode = objectMapper.valueToTree(corridorKpis);
                payloadNode.set("corridorKpis", corridorKpisNode);
                envelope.set("corridorKpis", corridorKpisNode);
                corridorKpisJson = objectMapper.writeValueAsString(corridorKpisNode);
            }
        } catch (java.util.concurrent.TimeoutException tex) {
            log.warn("Corridor KPI derivation timed out (>150ms); broadcasting without corridorKpis");
        } catch (Exception ex) {
            log.warn("Corridor KPI derivation failed; broadcasting snapshot without corridorKpis: {}",
                    ex.getMessage());
        }
        String envelopeJson = objectMapper.writeValueAsString(envelope);

        // ----------------------------------------------------------------
        // BROADCAST FIRST (Requirements 9.1, 9.5): fan-out to WebSocket
        // clients completes here, before any persistence call that could
        // throw. A subsequent Relational Store or Telemetry Store outage
        // cannot retroactively suppress this broadcast.
        // ----------------------------------------------------------------
        this.lastSnapshotAt = Instant.now();
        webSocketHandler.broadcastSnapshot(envelopeJson, rawSnapshotJson, corridorKpisJson);

        // Throttled persistence follows the broadcast and is guarded so
        // persistence failures never propagate to the caller (Req 9.5).
        long simTimeSec = snapshotNode.path("config").path("simTimeSec").asLong(0L);
        if (simTimeSec < lastPersistedSimSec || simTimeSec - lastPersistedSimSec >= PERSIST_INTERVAL_SIM_SEC) {
            lastPersistedSimSec = simTimeSec;
            persistSnapshot(snapshotNode, simTimeSec, corridorKpis, corridorKpisJson);
        }
    }

    private void persistSnapshot(JsonNode root, long simTimeSec,
            java.util.List<java.util.Map<String, Object>> corridorKpis,
            String corridorKpisJson) {
        JsonNode configNode = root.path("config");
        JsonNode kpiNode = root.path("kpis");
        String runId = "SP_" + configNode.path("simClockBaseSec").asLong(0L)
                + "_" + simTimeSec + "_" + System.currentTimeMillis();

        SimulationRunEntity run = new SimulationRunEntity();
        run.setId(runId);
        run.setSimClockBaseSec(configNode.path("simClockBaseSec").asInt(0));
        run.setElapsedSimSec((int) simTimeSec);
        run.setScenario(configNode.path("trafficScenario").asText("NORMAL_FLOW"));
        run.setDemandRegime(configNode.path("demandRegime").asText("MIDDAY"));
        run.setTrafficIntensity(configNode.path("trafficIntensity").asDouble(1.0));
        run.setSourceMode(configNode.path("sourceMode").asText("BUILTIN_SUMO"));
        run.setTotalBuses(kpiNode.path("totalBuses").asInt(0));
        run.setBunchedCount(kpiNode.path("bunchedPairsCount").asInt(0));
        run.setHeadwayCv(kpiNode.path("headwayCV").asDouble(0.0));
        run.setAvgExcessWaitSec(kpiNode.path("avgExcessWaitSec").asInt(0));
        run.setOnTimePct(kpiNode.path("onTimePct").asDouble(85.0));

        // Requirements 5.4 / 9.2: persist the per-corridor aggregates derived
        // for this same snapshot, keyed by (routeId, direction) inside each
        // block's corridorKey. Serialization failures degrade to a run row
        // carrying the scalar KPI fields only; they never abort the write.
        String corridorKpisColumn = null;
        Integer corridorCount = null;
        if (corridorKpis != null && !corridorKpis.isEmpty()) {
            try {
                corridorKpisColumn = corridorKpisJson != null ? corridorKpisJson
                        : objectMapper.writeValueAsString(corridorKpis);
                corridorCount = corridorKpis.size();
            } catch (Exception ex) {
                log.warn("Corridor KPI serialization failed; persisting run {} with scalar KPIs only: {}",
                        runId, ex.getMessage());
            }
        }
        run.setCorridorKpisJson(corridorKpisColumn);
        run.setCorridorCount(corridorCount);

        run.setCreatedAt(Instant.now());

        // Relational Store write (Requirements 9.1, 9.5): wrapped so a
        // DataAccessException from PostgreSQL does not abort the Mongo batch
        // that follows and cannot propagate past processTelemetryMessage.
        try {
            runRepository.save(run);
            this.activeRunId = runId;
        } catch (Exception ex) {
            log.error("Relational Store write failed for run {}; Telemetry Store batch will still run: {}",
                    runId, ex.getMessage());
        }

        // Telemetry Store write (Requirements 9.1, 9.5): wrapped individually
        // so a MongoException or DataAccessException from the Telemetry Store
        // does not propagate to the caller. The broadcast that completed
        // before this method was called is unaffected.
        JsonNode busesNode = root.path("buses");
        if (busesNode.isArray() && !busesNode.isEmpty()) {
            Instant now = Instant.now();
            List<BusTelemetryDocument> docs = new ArrayList<>(busesNode.size());
            for (JsonNode b : busesNode) {
                BusTelemetryDocument d = new BusTelemetryDocument();
                d.setRunId(runId);
                d.setBusId(b.path("busId").asText(""));
                d.setFleetCode(b.path("fleetCode").asText(""));
                d.setRouteId(b.path("routeId").asText(""));
                d.setRouteShortName(b.path("routeShortName").asText(""));
                d.setDirection(b.path("direction").asText("OUTBOUND"));
                d.setTripId(b.path("tripId").asText(""));
                d.setTripCount(b.path("tripCount").asInt(1));
                d.setLat(b.path("lat").asDouble(0.0));
                d.setLng(b.path("lng").asDouble(0.0));
                d.setSpeedKmh(b.path("speedKmh").asDouble(0.0));
                d.setForwardHeadwaySec(b.path("forwardHeadwaySec").asLong(0L));
                d.setPhysicalSpacingMeters(b.path("physicalSpacingMeters").asLong(0L));
                d.setBunchingStatus(b.path("bunchingStatus").asText("NOMINAL"));
                d.setScheduledHeadwaySec(b.path("scheduledHeadwaySec").asLong(480L));
                d.setSumoEdgeId(b.path("sumoEdgeId").asText(""));
                d.setSumoLaneIndex(b.path("sumoLaneIndex").asInt(0));
                d.setPassengerLoad(b.path("passengerLoad").asInt(0));
                d.setSimTimeSec(simTimeSec);
                d.setRecordedAt(now);
                docs.add(d);
            }
            try {
                telemetryRepository.saveAll(docs);
            } catch (Exception ex) {
                log.error("Telemetry Store (MongoDB) bus-telemetry batch write failed for run {}; "
                        + "broadcast already completed and is unaffected: {}",
                        runId, ex.getMessage());
            }
        }
    }

    private void ingestHoldingEvent(JsonNode node) {
        HoldingEventEntity evt = new HoldingEventEntity();
        String id = node.path("id").asText("");
        evt.setId(id.isBlank() ? "HOLD_" + UUID.randomUUID() : id);
        evt.setSimTimeSec(node.path("simTimeSec").asInt(0));
        evt.setBusId(node.path("busId").asText(""));
        evt.setFleetCode(node.path("fleetCode").asText(""));
        evt.setRouteId(node.path("routeId").asText(node.path("routeShortName").asText("")));
        evt.setStopName(node.path("stopName").asText(""));
        evt.setHoldDurationSec(node.path("holdDurationSec").asInt(0));
        evt.setPolicyMode(node.path("mode").asText("MANUAL"));
        evt.setReason(node.path("reason").asText(""));
        evt.setAppliedAt(Instant.now());
        holdingRepository.save(evt);
    }

    private void ingestStopPassage(JsonNode node) {
        // Requirement 9.3: validate required fields; log and skip malformed records.
        String routeId = node.path("routeId").asText("");
        String busId = node.path("busId").asText("");
        String stopId = node.path("stopId").asText("");
        if (routeId.isBlank() || busId.isBlank() || stopId.isBlank()) {
            log.warn("stop_passage record missing required fields (routeId={}, busId={}, stopId={}); skipping",
                    routeId.isBlank() ? "<missing>" : routeId,
                    busId.isBlank() ? "<missing>" : busId,
                    stopId.isBlank() ? "<missing>" : stopId);
            return;
        }
        StopPassageDocument doc = new StopPassageDocument();
        doc.setRouteId(routeId);
        // direction: INBOUND/OUTBOUND carried by the simulator telemetry frame (Requirement 3.4, 9.3).
        doc.setDirection(node.path("direction").asText("OUTBOUND"));
        doc.setBusId(busId);
        doc.setFleetCode(node.path("fleetCode").asText(""));
        doc.setStopId(stopId);
        doc.setStopName(node.path("stopName").asText(""));
        doc.setDistMeters(node.path("distMeters").asDouble(0.0));
        // simTimeSec serves as arrivalTime (sim-clock seconds at stop arrival).
        doc.setSimTimeSec(node.path("simTimeSec").asLong(0L));
        // actualTravelSec is the segment travel time (segmentTravelSec in the task spec).
        doc.setActualTravelSec(node.path("actualTravelSec").asDouble(0.0));
        doc.setKinematicBaseSec(node.path("kinematicBaseSec").asDouble(0.0));
        doc.setDwellSec(node.path("dwellSec").asDouble(0.0));
        // waitingPax / waitingPassengers — accept either spelling from the payload.
        int waitingPax = node.has("waitingPax")
                ? node.path("waitingPax").asInt(0)
                : node.path("waitingPassengers").asInt(0);
        doc.setWaitingPax(waitingPax);
        doc.setPassengerLoad(node.path("passengerLoad").asInt(0));
        doc.setCongestionIdx(node.path("congestionIdx").asDouble(1.0));
        doc.setForwardHeadwaySec(node.path("forwardHeadwaySec").asDouble(480.0));
        // Scenario labels for XGBoost demand_factor feature (Task 5).
        String demandRegime = node.path("demandRegime").asText("");
        if (!demandRegime.isBlank()) doc.setDemandRegime(demandRegime);
        String scenario = node.path("scenario").asText("");
        if (!scenario.isBlank()) doc.setScenario(scenario);
        doc.setRecordedAt(Instant.now());
        // Requirements 9.1, 9.5: a Telemetry Store failure on this single
        // record must not kill processing of subsequent messages.
        try {
            stopPassageRepository.save(doc);
        } catch (Exception ex) {
            log.error("Telemetry Store (MongoDB) save failed for stop_passage routeId={} busId={} stopId={}; "
                    + "subsequent messages will continue processing: {}",
                    routeId, busId, stopId, ex.getMessage());
        }
    }

    private void ingestMlAudit(JsonNode node) {
        // Requirement 3.4, 9.3: validate required fields; log and skip malformed records.
        String busId = node.path("busId").asText("");
        String routeId = node.path("routeId").asText("");
        if (busId.isBlank() || routeId.isBlank()) {
            log.warn("ml_audit record missing required fields (busId={}, routeId={}); skipping",
                    busId.isBlank() ? "<missing>" : busId,
                    routeId.isBlank() ? "<missing>" : routeId);
            return;
        }
        MlPredictionAuditDocument doc = new MlPredictionAuditDocument();
        doc.setRunId(node.path("runId").asText(activeRunId));
        doc.setRouteId(routeId);
        // direction carried by the ML batch response frame (Requirement 3.4, 9.3).
        doc.setDirection(node.path("direction").asText("OUTBOUND"));
        doc.setBusId(busId);
        doc.setEngine(node.path("engine").asText("FASTAPI_XGBOOST"));

        // Segment ETA audit fields — accept new canonical names and legacy names.
        double predictedSeg = node.has("predictedSegmentEtaSec")
                ? node.path("predictedSegmentEtaSec").asDouble(0.0)
                : node.path("predictedEtaSec").asDouble(0.0);
        double actualSeg = node.has("actualSegmentEtaSec")
                ? node.path("actualSegmentEtaSec").asDouble(0.0)
                : node.path("actualEtaSec").asDouble(0.0);
        doc.setPredictedSegmentEtaSec(predictedSeg);
        doc.setActualSegmentEtaSec(actualSeg);

        // Terminal ETA audit fields — nullable; set only when payload carries them (Requirement 3.4).
        if (node.has("predictedTerminalEtaSec") && !node.path("predictedTerminalEtaSec").isNull()) {
            doc.setPredictedTerminalEtaSec(node.path("predictedTerminalEtaSec").asDouble());
        }
        if (node.has("actualTerminalEtaSec") && !node.path("actualTerminalEtaSec").isNull()) {
            doc.setActualTerminalEtaSec(node.path("actualTerminalEtaSec").asDouble());
        }

        doc.setBunchingProb(node.path("bunchingProb").asDouble(0.0));
        doc.setBunchingObserved(node.path("bunchingObserved").asBoolean(false));
        doc.setSimTimeSec(node.path("simTimeSec").asLong(0L));
        doc.setRecordedAt(Instant.now());
        // Requirements 9.1, 9.5: a Telemetry Store failure on this single
        // record must not kill processing of subsequent messages.
        try {
            mlAuditRepository.save(doc);
        } catch (Exception ex) {
            log.error("Telemetry Store (MongoDB) save failed for ml_audit busId={} routeId={}; "
                    + "subsequent messages will continue processing: {}",
                    busId, routeId, ex.getMessage());
        }
    }

    /**
     * Returns the wall-clock instant at which the most recent snapshot was
     * broadcast; null before the first snapshot arrives (Requirement 9.4).
     */
    public Instant getLastSnapshotAt() {
        return lastSnapshotAt;
    }

    /**
     * Returns true when at least one snapshot has been broadcast (Requirement 9.4).
     */
    public boolean isBroadcasting() {
        return lastSnapshotAt != null;
    }
}

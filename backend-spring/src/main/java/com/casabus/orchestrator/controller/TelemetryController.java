package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import com.casabus.orchestrator.domain.mongo.BusTelemetryDocument;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Canonical history reads under /api/v1/telemetry (Requirements 7.3, 9.4).
 *
 * <p>All six read endpoints are authenticated (SecurityConfig catch-all rule).
 * DELETE /api/v1/telemetry/runs is ADMIN-only by explicit SecurityConfig rule.
 *
 * <p>GET /api/v1/telemetry/status reports the canonical honest-health shape
 * pinned by apiContract.ts: springConnected/broadcasting/lastSnapshotAt at the
 * top level plus nested relationalStore (connected, database, runsCount,
 * holdingEventsCount, error) and telemetryStore (configured, connected, error,
 * collections and collectionCounts with busTelemetry/stopPassages/
 * mlPredictionAudits/mlAudits/operatorActionLogs counters). Both store probes are independent: an exception in one
 * yields connected:false, a surfaced error, and counts of -1 for that store
 * while the other store result and the 200 response are unaffected
 * (Requirement 9.5: disconnected-but-broadcasting).
 */
@RestController
@RequestMapping("/api/v1/telemetry")
public class TelemetryController {

    private final SimulationRunRepository runRepository;
    private final HoldingEventRepository holdingRepository;
    private final BusTelemetryRepository telemetryRepository;
    private final StopPassageRepository stopPassageRepository;
    private final MlPredictionAuditRepository mlAuditRepository;
    private final OperatorActionLogRepository auditLogRepository;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;
    private final TelemetryIngestionService ingestionService;
    /** True when a Telemetry Store (MongoDB) URI is configured for this Orchestrator. */
    private final boolean mongoConfigured;

    public TelemetryController(
            SimulationRunRepository runRepository,
            HoldingEventRepository holdingRepository,
            BusTelemetryRepository telemetryRepository,
            StopPassageRepository stopPassageRepository,
            MlPredictionAuditRepository mlAuditRepository,
            OperatorActionLogRepository auditLogRepository,
            OperatorActionAuditService auditService,
            AuthContextService authContext,
            TelemetryIngestionService ingestionService,
            @Value("${spring.data.mongodb.uri:}") String mongoUri) {
        this.runRepository = runRepository;
        this.holdingRepository = holdingRepository;
        this.telemetryRepository = telemetryRepository;
        this.stopPassageRepository = stopPassageRepository;
        this.mlAuditRepository = mlAuditRepository;
        this.auditLogRepository = auditLogRepository;
        this.auditService = auditService;
        this.authContext = authContext;
        this.ingestionService = ingestionService;
        this.mongoConfigured = mongoUri != null && !mongoUri.isBlank();
    }

    // ------------------------------------------------------------------ reads

    /**
     * Runs listing mirrors the Preview Runtime's persisted simulation_runs rows
     * (Requirement 7.3) while also carrying the canonical contract-field names
     * pinned by the /api/v1 endpoint matrix (runId, startedAt,
     * bunchedPairsCount, headwayCVPct), so console history views work against
     * either runtime without branching.
     */
    @GetMapping("/runs")
    public List<Map<String, Object>> getLatestRuns() {
        return runRepository.findTop20ByOrderByCreatedAtDesc().stream()
                .map(TelemetryController::runView)
                .toList();
    }

    @GetMapping("/runs/{runId}/telemetry")
    public List<BusTelemetryDocument> getTelemetryForRun(@PathVariable String runId) {
        return telemetryRepository.findByRunId(runId);
    }

    @GetMapping("/bus/{busId}")
    public Map<String, Object> getBusTelemetry(@PathVariable String busId) {
        List<BusTelemetryDocument> samples =
                telemetryRepository.findTop80ByBusIdOrderByRecordedAtDesc(busId);
        return Map.of("busId", busId, "configured", true, "samples", samples);
    }

    @GetMapping("/holdings")
    public List<Map<String, Object>> getRecentHoldings() {
        return holdingRepository.findTop50ByOrderByAppliedAtDesc().stream()
                .map(TelemetryController::holdingView)
                .toList();
    }

    @GetMapping("/audit-logs")
    public List<Map<String, Object>> getAuditLogs() {
        return auditLogRepository.findTop60ByOrderByRecordedAtDesc().stream()
                .map(TelemetryController::auditLogView)
                .toList();
    }

    // ----------------------------------------------------------------- status

    /**
     * Honest health report (Requirements 9.4, 9.5), shaped exactly like the
     * canonical {@code src/shared/apiContract.ts} telemetry-status fixture:
     * <pre>
     * {
     *   "springConnected": true,
     *   "broadcasting": boolean,
     *   "lastSnapshotAt": "ISO-8601 | null",
     *   "relationalStore": { "connected", "database", "runsCount",
     *                        "holdingEventsCount", "error" },
     *   "telemetryStore":  { "configured", "connected", "error",
     *                        "collections": { "busTelemetry", "stopPassages",
     *                                         "mlPredictionAudits",
     *                                         "operatorActionLogs" },
     *                        "collectionCounts": { ...same counters plus the
     *                          legacy mlAudits alias... } }
     * }
     * </pre>
     *
     * <p>Each store is probed independently through {@code repository.count()}.
     * A failing probe reports {@code connected:false}, surfaces the exception
     * message in {@code error}, and reports {@code -1} counts for that store
     * only; the HTTP response stays 200 and the other store's result, as well
     * as live WebSocket broadcasting, are unaffected (Requirement 9.5:
     * disconnected-but-broadcasting). Legacy flat keys (postgres, mongodb,
     * springConnected) are intentionally absent (Requirement 1.2).
     */
    @GetMapping("/status")
    public Map<String, Object> getTelemetryStatus() {
        // ----- Relational Store probe (PostgreSQL via JPA) -----
        long runsCount = -1L;
        long holdingEventsCount = -1L;
        boolean pgConnected;
        String pgError = null;
        try {
            runsCount = runRepository.count();
            holdingEventsCount = holdingRepository.count();
            pgConnected = true;
        } catch (Exception ex) {
            pgConnected = false;
            pgError = ex.getMessage();
        }

        Map<String, Object> relationalStore = new LinkedHashMap<>();
        relationalStore.put("connected", pgConnected);
        relationalStore.put("database", "PostgreSQL");
        relationalStore.put("runsCount", runsCount);
        relationalStore.put("holdingEventsCount", holdingEventsCount);
        relationalStore.put("error", pgError);

        // ----- Telemetry Store probe (MongoDB via Spring Data) -----
        long busTelemetry = -1L;
        long stopPassages = -1L;
        long mlPredictionAudits = -1L;
        long operatorActionLogs = -1L;
        boolean mongoConnected;
        String mongoError = null;
        try {
            busTelemetry = telemetryRepository.count();
            stopPassages = stopPassageRepository.count();
            mlPredictionAudits = mlAuditRepository.count();
            operatorActionLogs = auditLogRepository.count();
            mongoConnected = true;
        } catch (Exception ex) {
            mongoConnected = false;
            mongoError = ex.getMessage();
        }

        // Canonical counter block: apiContract.ts names, plus the mlAudits
        // alias kept field-compatible with preview-parity consumers.
        Map<String, Object> collections = new LinkedHashMap<>();
        collections.put("busTelemetry", busTelemetry);
        collections.put("stopPassages", stopPassages);
        collections.put("mlPredictionAudits", mlPredictionAudits);
        collections.put("operatorActionLogs", operatorActionLogs);

        Map<String, Object> collectionCounts = new LinkedHashMap<>();
        collectionCounts.put("busTelemetry", busTelemetry);
        collectionCounts.put("stopPassages", stopPassages);
        collectionCounts.put("mlPredictionAudits", mlPredictionAudits);
        collectionCounts.put("mlAudits", mlPredictionAudits);
        collectionCounts.put("operatorActionLogs", operatorActionLogs);

        Map<String, Object> telemetryStore = new LinkedHashMap<>();
        telemetryStore.put("configured", mongoConfigured);
        telemetryStore.put("connected", mongoConnected);
        telemetryStore.put("error", mongoError);
        telemetryStore.put("collections", collections);
        telemetryStore.put("collectionCounts", collectionCounts);

        // ----- Broadcast state from the ingestion service -----
        Instant lastSnapshotAt = ingestionService.getLastSnapshotAt();

        Map<String, Object> status = new LinkedHashMap<>();
        status.put("springConnected", true);
        status.put("broadcasting", ingestionService.isBroadcasting());
        status.put("lastSnapshotAt", lastSnapshotAt != null ? lastSnapshotAt.toString() : null);
        status.put("relationalStore", relationalStore);
        status.put("telemetryStore", telemetryStore);
        return status;
    }

    // --------------------------------------------------------------- mutation

    @DeleteMapping("/runs")
    public ResponseEntity<Map<String, Object>> clearRuns() {
        OperatorPrincipal operator = authContext.require();
        auditService.recordAuthorized(operator, OperatorActionNames.TELEMETRY_CLEAR_RUNS, "ALL",
                "/api/v1/telemetry/runs", Map.of("scope", "ALL"));
        long deletedRuns = runRepository.count();
        telemetryRepository.deleteAll();
        holdingRepository.deleteAll();
        runRepository.deleteAll();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ok", true);
        body.put("cleared", true);
        body.put("deletedRuns", deletedRuns);
        return ResponseEntity.ok(body);
    }

    // ------------------------------------------------------ projection helpers

    private static final ObjectMapper RUN_JSON = new ObjectMapper();

    private static Map<String, Object> runView(SimulationRunEntity run) {
        Map<String, Object> view = new LinkedHashMap<>();
        // Canonical contract-field names (apiContract.ts telemetry-runs-list).
        view.put("runId", run.getId());
        view.put("startedAt", run.getCreatedAt() != null ? run.getCreatedAt().toString() : null);
        view.put("elapsedSimSec", run.getElapsedSimSec());
        view.put("bunchedPairsCount", run.getBunchedCount());
        view.put("headwayCVPct", run.getHeadwayCv());
        // Requirements 5.4 / 7.3: per-corridor bunched pair counts and
        // headway CV persisted with the run, keyed by corridorKey =
        // routeId|direction. Unreadable or absent corridor JSON degrades to an
        // empty array with a null corridorCount instead of failing the read.
        view.put("corridorKpis", parseCorridorKpis(run.getCorridorKpisJson()));
        view.put("corridorCount", run.getCorridorCount());
        // Preview Runtime row names, kept so degraded preview mode and the
        // persisted-history table render identically (Requirement 7.3).
        view.put("id", run.getId());
        view.put("simClockBaseSec", run.getSimClockBaseSec());
        view.put("scenario", run.getScenario());
        view.put("demandRegime", run.getDemandRegime());
        view.put("trafficIntensity", run.getTrafficIntensity());
        view.put("sourceMode", run.getSourceMode());
        view.put("totalBuses", run.getTotalBuses());
        view.put("bunchedCount", run.getBunchedCount());
        view.put("headwayCv", run.getHeadwayCv());
        view.put("avgExcessWaitSec", run.getAvgExcessWaitSec());
        view.put("onTimePct", run.getOnTimePct());
        view.put("createdAt", run.getCreatedAt() != null ? run.getCreatedAt().toString() : null);
        return view;
    }

    /** Parses a persisted run's corridor KPI JSON array; malformed rows degrade to an empty list. */
    private static List<Map<String, Object>> parseCorridorKpis(String corridorKpisJson) {
        if (corridorKpisJson == null || corridorKpisJson.isBlank()) {
            return List.of();
        }
        try {
            JsonNode node = RUN_JSON.readTree(corridorKpisJson);
            List<Map<String, Object>> blocks = new java.util.ArrayList<>(node.size());
            for (JsonNode block : node) {
                Map<String, Object> mapped = new LinkedHashMap<>();
                block.fields().forEachRemaining(entry -> {
                    JsonNode value = entry.getValue();
                    if (value.isNumber()) {
                        mapped.put(entry.getKey(), value.asDouble());
                    } else if (value.isBoolean()) {
                        mapped.put(entry.getKey(), value.asBoolean());
                    } else {
                        mapped.put(entry.getKey(), value.asText(null));
                    }
                });
                blocks.add(mapped);
            }
            return blocks;
        } catch (Exception ex) {
            return List.of();
        }
    }

    private static Map<String, Object> holdingView(HoldingEventEntity event) {
        String corridorKey = event.getRouteId() == null ? ""
                : (event.getDirection() == null || event.getDirection().isEmpty())
                        ? event.getRouteId()
                        : event.getRouteId() + "|" + event.getDirection();
        Map<String, Object> view = new LinkedHashMap<>();
        // Canonical contract-field names (apiContract.ts telemetry-holdings).
        view.put("id", event.getId());
        view.put("busId", event.getBusId());
        view.put("corridorKey", corridorKey);
        view.put("targetStopId", event.getTargetStopId());
        view.put("holdSec", event.getHoldDurationSec());
        view.put("origin", event.getPolicyMode());
        view.put("appliedAt", event.getAppliedAt() != null ? event.getAppliedAt().toString() : null);
        // Persisted row names, kept for preview-parity consumers.
        view.put("simTimeSec", event.getSimTimeSec());
        view.put("fleetCode", event.getFleetCode());
        view.put("routeId", event.getRouteId());
        view.put("direction", event.getDirection());
        view.put("stopName", event.getStopName());
        view.put("holdDurationSec", event.getHoldDurationSec());
        view.put("policyMode", event.getPolicyMode());
        view.put("reason", event.getReason());
        view.put("actorUid", event.getActorUid());
        return view;
    }

    private static Map<String, Object> auditLogView(OperatorActionLogDocument log) {
        Map<String, Object> view = new LinkedHashMap<>();
        // Canonical contract-field names (apiContract.ts telemetry-audit-logs).
        view.put("actorUid", log.getActorUid());
        view.put("actorRole", log.getActorRole());
        view.put("actionType", log.getActionType());
        view.put("targetId", log.getTargetId());
        view.put("at", log.getRecordedAt() != null ? log.getRecordedAt().toString() : null);
        // Persisted document names, kept for the Admin audit table.
        view.put("id", log.getId());
        view.put("actorEmail", log.getActorEmail());
        view.put("details", log.getDetails());
        view.put("recordedAt", log.getRecordedAt() != null ? log.getRecordedAt().toString() : null);
        return view;
    }
}

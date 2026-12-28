package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.service.GtfsIngestionException;
import com.casabus.orchestrator.service.GtfsIngestionService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Canonical GTFS endpoints owned by the Orchestrator (Requirements 10.1–10.5).
 *
 * <ul>
 *   <li>POST /api/v1/gtfs/import — ADMIN (SecurityConfig): multipart GTFS zip
 *       import that transactionally populates routes, corridor directions,
 *       ordered route stops, stops, trips with Direction, and stop times;</li>
 *   <li>POST /api/v1/gtfs/reset-casablanca — ADMIN: transactional reseed of
 *       the bundled Casablanca network master data;</li>
 *   <li>GET /api/v1/gtfs/export — ADMIN (SecurityConfig, frozen contract
 *       fixture): renders the persisted relational state back to a GTFS zip
 *       byte stream.</li>
 * </ul>
 *
 * <p>Both mutations write AUTHORIZED audit entries with the Preview Runtime's
 * GTFS action vocabulary. Ingestion failures answer 422 with a structured
 * body naming the offending file, record key, and reason, and the rolled-back
 * transaction leaves previously persisted rows untouched (Requirement 10.4).
 * A successful mutation returns {@code authoritativeSource=RELATIONAL_STORE}
 * (Requirement 10.5).
 */
@RestController
@RequestMapping("/api/v1/gtfs")
public class GtfsController {

    static final String ENDPOINT_IMPORT = "/api/v1/gtfs/import";
    static final String ENDPOINT_RESET = "/api/v1/gtfs/reset-casablanca";
    static final String ENDPOINT_EXPORT = "/api/v1/gtfs/export";
    static final String AUTHORITATIVE_SOURCE = "RELATIONAL_STORE";

    private final GtfsIngestionService ingestionService;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public GtfsController(
            GtfsIngestionService ingestionService,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.ingestionService = ingestionService;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    /** POST /api/v1/gtfs/import (multipart file field) — ADMIN-only. */
    @PostMapping(value = "/import", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> importFeed(@RequestParam("file") MultipartFile file) {
        OperatorPrincipal operator = authContext.require();
        GtfsIngestionService.ImportResult result = ingestionService.importFeed(readUpload(file));
        auditService.recordAuthorized(operator, OperatorActionNames.GTFS_IMPORT,
                result.source(), ENDPOINT_IMPORT, auditDetails(result));
        return ResponseEntity.ok(successBody(result, "importedCounts"));
    }

    /** POST /api/v1/gtfs/reset-casablanca — ADMIN-only. */
    @PostMapping("/reset-casablanca")
    public ResponseEntity<Map<String, Object>> resetCasablanca() {
        OperatorPrincipal operator = authContext.require();
        GtfsIngestionService.ImportResult result = ingestionService.resetCasablanca();
        auditService.recordAuthorized(operator, OperatorActionNames.GTFS_RESET_CASABLANCA,
                result.source(), ENDPOINT_RESET, auditDetails(result));
        return ResponseEntity.ok(successBody(result, "resetCounts"));
    }

    /** GET /api/v1/gtfs/export — ADMIN-only (frozen contract fixture guard). */
    @GetMapping("/export")
    public ResponseEntity<byte[]> exportFeed() {
        authContext.require();
        byte[] zipBytes = ingestionService.exportZip();
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/zip"))
                .header("Content-Disposition", "attachment; filename=\"casatran-gtfs-export.zip\"")
                .body(zipBytes);
    }

    // ------------------------------------------------ structured failures

    @ExceptionHandler(GtfsIngestionException.class)
    public ResponseEntity<Map<String, Object>> ingestionFailure(GtfsIngestionException failure) {
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(Map.of(
                "error", "gtfs_ingestion_failed",
                "status", 422,
                "file", failure.getFile(),
                "record", failure.getRecordKey(),
                "reason", failure.getReason(),
                "message", failure.getMessage(),
                "rolledBack", true));
    }

    @ExceptionHandler({MultipartException.class, MaxUploadSizeExceededException.class, IOException.class})
    public ResponseEntity<Map<String, Object>> uploadFailure(Exception failure) {
        return ResponseEntity.badRequest().body(Map.of(
                "error", "gtfs_import_rejected",
                "status", 400,
                "reason", failure.getMessage() == null ? "unreadable multipart upload" : failure.getMessage()));
    }

    // ------------------------------------------------------------ helpers

    private static byte[] readUpload(MultipartFile file) {
        try {
            return file.getBytes();
        } catch (IOException failure) {
            throw new GtfsIngestionException("upload", "file",
                    "unreadable multipart upload: " + failure.getMessage());
        }
    }

    /**
     * Fixture-aligned success body: the frozen apiContract.ts matrix pins the
     * nested count objects ({@code importedCounts} for import,
     * {@code resetCounts} for reset) with routes/directions/stops/trips/
     * stopTimes keys (Requirement 1.4); {@code routeStops} rides along in the
     * same object and {@code authoritativeSource} names the Relational Store
     * as the single authoritative master-data source (Requirement 10.5).
     */
    private static Map<String, Object> successBody(
            GtfsIngestionService.ImportResult result, String countsField) {
        Map<String, Object> counts = new LinkedHashMap<>();
        counts.put("routes", result.routes());
        counts.put("directions", result.directions());
        counts.put("routeStops", result.routeStops());
        counts.put("stops", result.stops());
        counts.put("trips", result.trips());
        counts.put("stopTimes", result.stopTimes());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ok", true);
        body.put(countsField, counts);
        body.put("source", result.source());
        body.put("authoritativeSource", AUTHORITATIVE_SOURCE);
        body.put("warnings", result.warnings());
        return body;
    }

    private static Map<String, Object> auditDetails(GtfsIngestionService.ImportResult result) {
        return Map.of(
                "source", result.source(),
                "routes", result.routes(),
                "directions", result.directions(),
                "routeStops", result.routeStops(),
                "stops", result.stops(),
                "trips", result.trips(),
                "stopTimes", result.stopTimes(),
                "warnings", result.warnings() == null ? List.of() : result.warnings());
    }
}

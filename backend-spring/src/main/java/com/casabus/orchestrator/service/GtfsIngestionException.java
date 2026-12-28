package com.casabus.orchestrator.service;

/**
 * Structured GTFS ingestion failure naming the offending file, the record
 * key inside that file, and the reason (Requirement 10.4). Thrown from
 * inside the ingestion transaction so the Relational Store keeps its
 * previously persisted rows untouched.
 */
public class GtfsIngestionException extends RuntimeException {

    private final String file;
    private final String recordKey;
    private final String reason;

    public GtfsIngestionException(String file, String recordKey, String reason) {
        super("GTFS ingestion failed in " + file + " at record '" + recordKey + "': " + reason);
        this.file = file;
        this.recordKey = recordKey;
        this.reason = reason;
    }

    public String getFile() { return file; }
    public String getRecordKey() { return recordKey; }
    public String getReason() { return reason; }
}

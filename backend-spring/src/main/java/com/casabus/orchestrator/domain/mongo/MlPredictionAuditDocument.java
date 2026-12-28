package com.casabus.orchestrator.domain.mongo;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.CompoundIndex;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.Instant;

/**
 * Audit trail comparing XGBoost ETA and bunching predictions against observed conditions.
 *
 * <p>Requirements 3.4, 9.3: captures busId, routeId, direction, predictedSegmentEtaSec,
 * actualSegmentEtaSec, predictedTerminalEtaSec (nullable), actualTerminalEtaSec (nullable),
 * bunchingProb, bunchingObserved, engine (provenance label), simTimeSec, and recordedAt.
 * Terminal ETA fields are nullable and absent in older records.
 */
@Document(collection = "ml_prediction_audits")
@CompoundIndex(name = "idx_ml_route_recorded", def = "{'routeId': 1, 'recordedAt': -1}")
public class MlPredictionAuditDocument {

    @Id
    private String id;
    private String runId;
    private String routeId;
    /** Travel direction of the bus: INBOUND or OUTBOUND. Requirements 3.4, 9.3. */
    private String direction;
    private String busId;
    private String engine;

    // Segment ETA audit fields (Requirements 3.4).
    private Double predictedSegmentEtaSec;
    private Double actualSegmentEtaSec;

    // Terminal ETA audit fields — nullable; absent in records predating this addition (Requirements 3.4, 4.1).
    private Double predictedTerminalEtaSec;
    private Double actualTerminalEtaSec;

    private Double bunchingProb;
    private Boolean bunchingObserved;
    private Long simTimeSec;
    private Instant recordedAt = Instant.now();

    // ---- backward-compat aliases kept for existing code that writes/reads predictedEtaSec / actualEtaSec ----

    /** @deprecated Use {@link #getPredictedSegmentEtaSec()}. Kept for backward compatibility. */
    @Deprecated
    public Double getPredictedEtaSec() { return predictedSegmentEtaSec; }
    /** @deprecated Use {@link #setPredictedSegmentEtaSec(Double)}. Kept for backward compatibility. */
    @Deprecated
    public void setPredictedEtaSec(Double v) { this.predictedSegmentEtaSec = v; }
    /** @deprecated Use {@link #getActualSegmentEtaSec()}. Kept for backward compatibility. */
    @Deprecated
    public Double getActualEtaSec() { return actualSegmentEtaSec; }
    /** @deprecated Use {@link #setActualSegmentEtaSec(Double)}. Kept for backward compatibility. */
    @Deprecated
    public void setActualEtaSec(Double v) { this.actualSegmentEtaSec = v; }

    // ---- canonical accessors ----

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getRunId() { return runId; }
    public void setRunId(String runId) { this.runId = runId; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getEngine() { return engine; }
    public void setEngine(String engine) { this.engine = engine; }
    public Double getPredictedSegmentEtaSec() { return predictedSegmentEtaSec; }
    public void setPredictedSegmentEtaSec(Double predictedSegmentEtaSec) { this.predictedSegmentEtaSec = predictedSegmentEtaSec; }
    public Double getActualSegmentEtaSec() { return actualSegmentEtaSec; }
    public void setActualSegmentEtaSec(Double actualSegmentEtaSec) { this.actualSegmentEtaSec = actualSegmentEtaSec; }
    public Double getPredictedTerminalEtaSec() { return predictedTerminalEtaSec; }
    public void setPredictedTerminalEtaSec(Double predictedTerminalEtaSec) { this.predictedTerminalEtaSec = predictedTerminalEtaSec; }
    public Double getActualTerminalEtaSec() { return actualTerminalEtaSec; }
    public void setActualTerminalEtaSec(Double actualTerminalEtaSec) { this.actualTerminalEtaSec = actualTerminalEtaSec; }
    public Double getBunchingProb() { return bunchingProb; }
    public void setBunchingProb(Double bunchingProb) { this.bunchingProb = bunchingProb; }
    public Boolean getBunchingObserved() { return bunchingObserved; }
    public void setBunchingObserved(Boolean bunchingObserved) { this.bunchingObserved = bunchingObserved; }
    public Long getSimTimeSec() { return simTimeSec; }
    public void setSimTimeSec(Long simTimeSec) { this.simTimeSec = simTimeSec; }
    public Instant getRecordedAt() { return recordedAt; }
    public void setRecordedAt(Instant recordedAt) { this.recordedAt = recordedAt; }
}

package com.casabus.orchestrator.domain.mongo;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.CompoundIndex;
import org.springframework.data.mongodb.core.index.CompoundIndexes;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.Instant;

/**
 * High-frequency vehicle telemetry persisted to MongoDB (`bus_telemetry`).
 * Shared directly with ml_service/mongo_loader.py for XGBoost retraining.
 */
@Document(collection = "bus_telemetry")
@CompoundIndexes({
        @CompoundIndex(name = "idx_run_recorded", def = "{'runId': 1, 'recordedAt': -1}"),
        @CompoundIndex(name = "idx_route_recorded", def = "{'routeId': 1, 'recordedAt': -1}"),
        @CompoundIndex(name = "idx_bus_recorded", def = "{'busId': 1, 'recordedAt': -1}")
})
public class BusTelemetryDocument {

    @Id
    private String id;
    private String runId;
    private String busId;
    private String fleetCode;
    private String routeId;
    private String routeShortName;
    private String direction;
    private String tripId;
    private Integer tripCount;
    private Double lat;
    private Double lng;
    private Double speedKmh;
    private Long forwardHeadwaySec;
    private Long physicalSpacingMeters;
    private String bunchingStatus;
    private Long scheduledHeadwaySec;
    private String sumoEdgeId;
    private Integer sumoLaneIndex;
    private Integer passengerLoad;
    private Long simTimeSec;
    private Instant recordedAt = Instant.now();

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getRunId() { return runId; }
    public void setRunId(String runId) { this.runId = runId; }
    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getFleetCode() { return fleetCode; }
    public void setFleetCode(String fleetCode) { this.fleetCode = fleetCode; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getRouteShortName() { return routeShortName; }
    public void setRouteShortName(String routeShortName) { this.routeShortName = routeShortName; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getTripId() { return tripId; }
    public void setTripId(String tripId) { this.tripId = tripId; }
    public Integer getTripCount() { return tripCount; }
    public void setTripCount(Integer tripCount) { this.tripCount = tripCount; }
    public Double getLat() { return lat; }
    public void setLat(Double lat) { this.lat = lat; }
    public Double getLng() { return lng; }
    public void setLng(Double lng) { this.lng = lng; }
    public Double getSpeedKmh() { return speedKmh; }
    public void setSpeedKmh(Double speedKmh) { this.speedKmh = speedKmh; }
    public Long getForwardHeadwaySec() { return forwardHeadwaySec; }
    public void setForwardHeadwaySec(Long forwardHeadwaySec) { this.forwardHeadwaySec = forwardHeadwaySec; }
    public Long getPhysicalSpacingMeters() { return physicalSpacingMeters; }
    public void setPhysicalSpacingMeters(Long physicalSpacingMeters) { this.physicalSpacingMeters = physicalSpacingMeters; }
    public String getBunchingStatus() { return bunchingStatus; }
    public void setBunchingStatus(String bunchingStatus) { this.bunchingStatus = bunchingStatus; }
    public Long getScheduledHeadwaySec() { return scheduledHeadwaySec; }
    public void setScheduledHeadwaySec(Long scheduledHeadwaySec) { this.scheduledHeadwaySec = scheduledHeadwaySec; }
    public String getSumoEdgeId() { return sumoEdgeId; }
    public void setSumoEdgeId(String sumoEdgeId) { this.sumoEdgeId = sumoEdgeId; }
    public Integer getSumoLaneIndex() { return sumoLaneIndex; }
    public void setSumoLaneIndex(Integer sumoLaneIndex) { this.sumoLaneIndex = sumoLaneIndex; }
    public Integer getPassengerLoad() { return passengerLoad; }
    public void setPassengerLoad(Integer passengerLoad) { this.passengerLoad = passengerLoad; }
    public Long getSimTimeSec() { return simTimeSec; }
    public void setSimTimeSec(Long simTimeSec) { this.simTimeSec = simTimeSec; }
    public Instant getRecordedAt() { return recordedAt; }
    public void setRecordedAt(Instant recordedAt) { this.recordedAt = recordedAt; }
}

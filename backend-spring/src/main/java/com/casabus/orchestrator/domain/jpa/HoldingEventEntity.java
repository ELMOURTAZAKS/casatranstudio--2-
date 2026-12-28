package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;

import java.time.Instant;

@Entity
@Table(
        name = "holding_events",
        indexes = {
                @Index(name = "idx_holding_events_bus_id", columnList = "bus_id"),
                @Index(name = "idx_holding_events_applied_at", columnList = "applied_at")
        }
)
public class HoldingEventEntity {

    @Id
    @Column(length = 128)
    private String id;

    @Column(name = "sim_time_sec", nullable = false)
    private Integer simTimeSec = 0;

    @Column(name = "bus_id", nullable = false, length = 64)
    private String busId;

    @Column(name = "fleet_code", nullable = false, length = 64)
    private String fleetCode = "";

    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId = "";

    /**
     * Corridor direction leg (INBOUND/OUTBOUND) for CP-SAT-applied holds.
     * Nullable plus defaulted so inserts that predate corridor-aware holding
     * (Preview Runtime Drizzle writes) keep succeeding.
     */
    @Column(name = "direction", length = 16)
    private String direction = "";

    /**
     * Stop anchor the hold was dispatched for; '' when only a stop name was
     * available. Nullable for the same backward-compatibility reason as
     * {@link #direction}.
     */
    @Column(name = "target_stop_id", length = 64)
    private String targetStopId = "";

    @Column(name = "stop_name", nullable = false, length = 128)
    private String stopName = "";

    @Column(name = "hold_duration_sec", nullable = false)
    private Integer holdDurationSec = 0;

    @Column(name = "policy_mode", nullable = false, length = 64)
    private String policyMode = "MANUAL";

    @Column(nullable = false, length = 256)
    private String reason = "";

    @Column(name = "actor_uid", length = 128)
    private String actorUid;

    @Column(name = "applied_at", nullable = false)
    private Instant appliedAt = Instant.now();

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public Integer getSimTimeSec() { return simTimeSec; }
    public void setSimTimeSec(Integer simTimeSec) { this.simTimeSec = simTimeSec; }
    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getFleetCode() { return fleetCode; }
    public void setFleetCode(String fleetCode) { this.fleetCode = fleetCode; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getTargetStopId() { return targetStopId; }
    public void setTargetStopId(String targetStopId) { this.targetStopId = targetStopId; }
    public String getStopName() { return stopName; }
    public void setStopName(String stopName) { this.stopName = stopName; }
    public Integer getHoldDurationSec() { return holdDurationSec; }
    public void setHoldDurationSec(Integer holdDurationSec) { this.holdDurationSec = holdDurationSec; }
    public String getPolicyMode() { return policyMode; }
    public void setPolicyMode(String policyMode) { this.policyMode = policyMode; }
    public String getReason() { return reason; }
    public void setReason(String reason) { this.reason = reason; }
    public String getActorUid() { return actorUid; }
    public void setActorUid(String actorUid) { this.actorUid = actorUid; }
    public Instant getAppliedAt() { return appliedAt; }
    public void setAppliedAt(Instant appliedAt) { this.appliedAt = appliedAt; }
}

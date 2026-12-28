package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

@Entity
@Table(name = "dispatch_plans")
public class DispatchPlanEntity {

    @Id
    @Column(name = "plan_id", length = 64)
    private String planId;

    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId;

    @Column(nullable = false)
    private Integer version = 1;

    @Column(nullable = false, length = 32)
    private String status = "PUBLISHED";

    @Column(name = "default_headway_sec", nullable = false)
    private Integer defaultHeadwaySec;

    @Column(name = "scheduled_headway_sec", nullable = false)
    private Integer scheduledHeadwaySec;

    @Column(name = "peak_headway_sec", nullable = false)
    private Integer peakHeadwaySec;

    @Column(name = "offpeak_headway_sec", nullable = false)
    private Integer offpeakHeadwaySec;

    @Column(name = "service_start", nullable = false, length = 16)
    private String serviceStart;

    @Column(name = "service_end", nullable = false, length = 16)
    private String serviceEnd;

    @Column(name = "layover_min", nullable = false)
    private Integer layoverMin;

    @Column(name = "target_fleet_count", nullable = false)
    private Integer targetFleetCount;

    @Column(name = "min_required_fleet", nullable = false)
    private Integer minRequiredFleet = 2;

    @Column(name = "round_trip_cycle_min", nullable = false)
    private Integer roundTripCycleMin = 60;

    @Column(name = "is_default_gtfs", nullable = false)
    private Boolean isDefaultGtfs = true;

    @Column(nullable = false, length = 512)
    private String notes = "";

    @Column(name = "created_by_uid", length = 128)
    private String createdByUid;

    @Column(name = "approved_by_uid", length = 128)
    private String approvedByUid;

    @Column(name = "published_at")
    private Instant publishedAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt = Instant.now();

    public String getPlanId() { return planId; }
    public void setPlanId(String planId) { this.planId = planId; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public Integer getVersion() { return version; }
    public void setVersion(Integer version) { this.version = version; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public Integer getDefaultHeadwaySec() { return defaultHeadwaySec; }
    public void setDefaultHeadwaySec(Integer defaultHeadwaySec) { this.defaultHeadwaySec = defaultHeadwaySec; }
    public Integer getScheduledHeadwaySec() { return scheduledHeadwaySec; }
    public void setScheduledHeadwaySec(Integer scheduledHeadwaySec) { this.scheduledHeadwaySec = scheduledHeadwaySec; }
    public Integer getPeakHeadwaySec() { return peakHeadwaySec; }
    public void setPeakHeadwaySec(Integer peakHeadwaySec) { this.peakHeadwaySec = peakHeadwaySec; }
    public Integer getOffpeakHeadwaySec() { return offpeakHeadwaySec; }
    public void setOffpeakHeadwaySec(Integer offpeakHeadwaySec) { this.offpeakHeadwaySec = offpeakHeadwaySec; }
    public String getServiceStart() { return serviceStart; }
    public void setServiceStart(String serviceStart) { this.serviceStart = serviceStart; }
    public String getServiceEnd() { return serviceEnd; }
    public void setServiceEnd(String serviceEnd) { this.serviceEnd = serviceEnd; }
    public Integer getLayoverMin() { return layoverMin; }
    public void setLayoverMin(Integer layoverMin) { this.layoverMin = layoverMin; }
    public Integer getTargetFleetCount() { return targetFleetCount; }
    public void setTargetFleetCount(Integer targetFleetCount) { this.targetFleetCount = targetFleetCount; }
    public Integer getMinRequiredFleet() { return minRequiredFleet; }
    public void setMinRequiredFleet(Integer minRequiredFleet) { this.minRequiredFleet = minRequiredFleet; }
    public Integer getRoundTripCycleMin() { return roundTripCycleMin; }
    public void setRoundTripCycleMin(Integer roundTripCycleMin) { this.roundTripCycleMin = roundTripCycleMin; }
    public Boolean getIsDefaultGtfs() { return isDefaultGtfs; }
    public void setIsDefaultGtfs(Boolean isDefaultGtfs) { this.isDefaultGtfs = isDefaultGtfs; }
    public String getNotes() { return notes; }
    public void setNotes(String notes) { this.notes = notes; }
    public String getCreatedByUid() { return createdByUid; }
    public void setCreatedByUid(String createdByUid) { this.createdByUid = createdByUid; }
    public String getApprovedByUid() { return approvedByUid; }
    public void setApprovedByUid(String approvedByUid) { this.approvedByUid = approvedByUid; }
    public Instant getPublishedAt() { return publishedAt; }
    public void setPublishedAt(Instant publishedAt) { this.publishedAt = publishedAt; }
    public Instant getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(Instant updatedAt) { this.updatedAt = updatedAt; }
}

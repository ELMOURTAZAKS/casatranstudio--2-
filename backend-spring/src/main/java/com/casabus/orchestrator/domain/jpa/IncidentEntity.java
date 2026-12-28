package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

@Entity
@Table(name = "incidents")
public class IncidentEntity {

    @Id
    @Column(name = "incident_id", length = 64)
    private String incidentId;

    @Column(name = "corridor_id", nullable = false, length = 64)
    private String corridorId;

    @Column(name = "corridor_name", nullable = false, length = 128)
    private String corridorName;

    @Column(name = "incident_type", nullable = false, length = 32)
    private String incidentType;

    @Column(nullable = false, length = 32)
    private String severity;

    @Column(name = "speed_scale", nullable = false)
    private Double speedScale = 0.35;

    @Column(name = "affected_route_ids", nullable = false, columnDefinition = "TEXT")
    private String affectedRouteIds = "[]";

    @Column(name = "affected_edge_ids", nullable = false, columnDefinition = "TEXT")
    private String affectedEdgeIds = "[]";

    @Column(name = "detour_edge_ids", nullable = false, columnDefinition = "TEXT")
    private String detourEdgeIds = "[]";

    @Column(name = "rerouted_bus_ids", nullable = false, columnDefinition = "TEXT")
    private String reroutedBusIds = "[]";

    @Column(nullable = false, length = 32)
    private String status = "ACTIVE";

    @Column(name = "route_id", length = 64)
    private String routeId;

    @Column(name = "direction", length = 16)
    private String direction;

    @Column(name = "triggered_by_uid", length = 128)
    private String triggeredByUid;

    @Column(name = "triggered_at", nullable = false)
    private Instant triggeredAt = Instant.now();

    @Column(name = "resolved_at")
    private Instant resolvedAt;

    public String getIncidentId() { return incidentId; }
    public void setIncidentId(String incidentId) { this.incidentId = incidentId; }
    public String getCorridorId() { return corridorId; }
    public void setCorridorId(String corridorId) { this.corridorId = corridorId; }
    public String getCorridorName() { return corridorName; }
    public void setCorridorName(String corridorName) { this.corridorName = corridorName; }
    public String getIncidentType() { return incidentType; }
    public void setIncidentType(String incidentType) { this.incidentType = incidentType; }
    public String getSeverity() { return severity; }
    public void setSeverity(String severity) { this.severity = severity; }
    public Double getSpeedScale() { return speedScale; }
    public void setSpeedScale(Double speedScale) { this.speedScale = speedScale; }
    public String getAffectedRouteIds() { return affectedRouteIds; }
    public void setAffectedRouteIds(String affectedRouteIds) { this.affectedRouteIds = affectedRouteIds; }
    public String getAffectedEdgeIds() { return affectedEdgeIds; }
    public void setAffectedEdgeIds(String affectedEdgeIds) { this.affectedEdgeIds = affectedEdgeIds; }
    public String getDetourEdgeIds() { return detourEdgeIds; }
    public void setDetourEdgeIds(String detourEdgeIds) { this.detourEdgeIds = detourEdgeIds; }
    public String getReroutedBusIds() { return reroutedBusIds; }
    public void setReroutedBusIds(String reroutedBusIds) { this.reroutedBusIds = reroutedBusIds; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getTriggeredByUid() { return triggeredByUid; }
    public void setTriggeredByUid(String triggeredByUid) { this.triggeredByUid = triggeredByUid; }
    public Instant getTriggeredAt() { return triggeredAt; }
    public void setTriggeredAt(Instant triggeredAt) { this.triggeredAt = triggeredAt; }
    public Instant getResolvedAt() { return resolvedAt; }
    public void setResolvedAt(Instant resolvedAt) { this.resolvedAt = resolvedAt; }
}

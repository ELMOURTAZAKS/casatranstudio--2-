package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * Row of the bus_assignment_history table, field-compatible with the Drizzle
 * schema in src/db/schema.ts (bus_id, block_id, previous_route_id, route_id,
 * previous_status, status, event_type, details, changed_by_uid, started_at,
 * ended_at). Every fleet mutation appends one row so the console's per-bus
 * history timeline matches the Preview Runtime byte-for-byte.
 */
@Entity
@Table(name = "bus_assignment_history")
public class BusAssignmentHistoryEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "id")
    private Long id;

    @Column(name = "bus_id", nullable = false, length = 64)
    private String busId;

    @Column(name = "block_id", length = 64)
    private String blockId;

    @Column(name = "previous_route_id", length = 64)
    private String previousRouteId;

    @Column(name = "route_id", length = 64)
    private String routeId;

    @Column(name = "previous_status", length = 32)
    private String previousStatus;

    @Column(name = "status", nullable = false, length = 32)
    private String status;

    @Column(name = "event_type", nullable = false, length = 64)
    private String eventType;

    @Column(name = "details", nullable = false, columnDefinition = "text")
    private String details;

    @Column(name = "changed_by_uid", length = 128)
    private String changedByUid;

    @Column(name = "started_at", nullable = false)
    private Instant startedAt = Instant.now();

    @Column(name = "ended_at")
    private Instant endedAt;

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getBlockId() { return blockId; }
    public void setBlockId(String blockId) { this.blockId = blockId; }
    public String getPreviousRouteId() { return previousRouteId; }
    public void setPreviousRouteId(String previousRouteId) { this.previousRouteId = previousRouteId; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getPreviousStatus() { return previousStatus; }
    public void setPreviousStatus(String previousStatus) { this.previousStatus = previousStatus; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getEventType() { return eventType; }
    public void setEventType(String eventType) { this.eventType = eventType; }
    public String getDetails() { return details; }
    public void setDetails(String details) { this.details = details; }
    public String getChangedByUid() { return changedByUid; }
    public void setChangedByUid(String changedByUid) { this.changedByUid = changedByUid; }
    public Instant getStartedAt() { return startedAt; }
    public void setStartedAt(Instant startedAt) { this.startedAt = startedAt; }
    public Instant getEndedAt() { return endedAt; }
    public void setEndedAt(Instant endedAt) { this.endedAt = endedAt; }
}

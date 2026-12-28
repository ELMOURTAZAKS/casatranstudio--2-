package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "vehicle_blocks")
public class VehicleBlockEntity {

    @Id
    @Column(name = "block_id", length = 64)
    private String blockId;

    @Column(name = "plan_id", nullable = false, length = 64)
    private String planId;

    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId;

    @Column(name = "block_code", nullable = false, length = 64)
    private String blockCode;

    @Column(name = "assigned_bus_id", length = 64)
    private String assignedBusId;

    @Column(name = "assigned_fleet_code", length = 64)
    private String assignedFleetCode;

    @Column(name = "depot_id", length = 64)
    private String depotId;

    @Column(name = "pull_out_time", nullable = false, length = 16)
    private String pullOutTime;

    @Column(name = "pull_in_time", nullable = false, length = 16)
    private String pullInTime;

    @Column(name = "trips_count", nullable = false)
    private Integer tripsCount = 0;

    @Column(nullable = false, length = 32)
    private String status = "ASSIGNED";

    public String getBlockId() { return blockId; }
    public void setBlockId(String blockId) { this.blockId = blockId; }
    public String getPlanId() { return planId; }
    public void setPlanId(String planId) { this.planId = planId; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getBlockCode() { return blockCode; }
    public void setBlockCode(String blockCode) { this.blockCode = blockCode; }
    public String getAssignedBusId() { return assignedBusId; }
    public void setAssignedBusId(String assignedBusId) { this.assignedBusId = assignedBusId; }
    public String getAssignedFleetCode() { return assignedFleetCode; }
    public void setAssignedFleetCode(String assignedFleetCode) { this.assignedFleetCode = assignedFleetCode; }
    public String getDepotId() { return depotId; }
    public void setDepotId(String depotId) { this.depotId = depotId; }
    public String getPullOutTime() { return pullOutTime; }
    public void setPullOutTime(String pullOutTime) { this.pullOutTime = pullOutTime; }
    public String getPullInTime() { return pullInTime; }
    public void setPullInTime(String pullInTime) { this.pullInTime = pullInTime; }
    public Integer getTripsCount() { return tripsCount; }
    public void setTripsCount(Integer tripsCount) { this.tripsCount = tripsCount; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
}

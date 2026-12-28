package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** Row of the canonical {@code gtfs_trips} table; direction is OUTBOUND or INBOUND. */
@Entity
@Table(name = "gtfs_trips")
public class GtfsTripEntity {

    @Id
    @Column(name = "trip_id", length = 96)
    private String tripId;

    @Column(name = "plan_id", length = 64)
    private String planId;

    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId;

    /** OUTBOUND or INBOUND. */
    @Column(nullable = false, length = 16)
    private String direction;

    @Column(name = "service_id", nullable = false, length = 64)
    private String serviceId;

    @Column(nullable = false, length = 256)
    private String headsign;

    @Column(name = "departure_time", nullable = false, length = 16)
    private String departureTime;

    @Column(name = "arrival_time", nullable = false, length = 16)
    private String arrivalTime;

    @Column(name = "duration_min", nullable = false)
    private Integer durationMin;

    @Column(name = "block_id", nullable = false, length = 96)
    private String blockId;

    @Column(name = "is_default_gtfs", nullable = false)
    private Boolean isDefaultGtfs = true;

    public String getTripId() { return tripId; }
    public void setTripId(String tripId) { this.tripId = tripId; }
    public String getPlanId() { return planId; }
    public void setPlanId(String planId) { this.planId = planId; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getServiceId() { return serviceId; }
    public void setServiceId(String serviceId) { this.serviceId = serviceId; }
    public String getHeadsign() { return headsign; }
    public void setHeadsign(String headsign) { this.headsign = headsign; }
    public String getDepartureTime() { return departureTime; }
    public void setDepartureTime(String departureTime) { this.departureTime = departureTime; }
    public String getArrivalTime() { return arrivalTime; }
    public void setArrivalTime(String arrivalTime) { this.arrivalTime = arrivalTime; }
    public Integer getDurationMin() { return durationMin; }
    public void setDurationMin(Integer durationMin) { this.durationMin = durationMin; }
    public String getBlockId() { return blockId; }
    public void setBlockId(String blockId) { this.blockId = blockId; }
    public Boolean getIsDefaultGtfs() { return isDefaultGtfs; }
    public void setIsDefaultGtfs(Boolean isDefaultGtfs) { this.isDefaultGtfs = isDefaultGtfs; }
}

package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** Row of the canonical {@code route_directions} table; corridor identity is (routeId, direction). */
@Entity
@Table(name = "route_directions")
public class RouteDirectionEntity {

    @Id
    @Column(name = "id", length = 160)
    private String id;

    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId;

    /** OUTBOUND or INBOUND. */
    @Column(nullable = false, length = 16)
    private String direction;

    @Column(nullable = false, length = 256)
    private String headsign;

    @Column(name = "origin_stop_name", nullable = false, length = 256)
    private String originStopName;

    @Column(name = "destination_stop_name", nullable = false, length = 256)
    private String destinationStopName;

    @Column(name = "first_departure", nullable = false, length = 16)
    private String firstDeparture;

    @Column(name = "last_departure", nullable = false, length = 16)
    private String lastDeparture;

    @Column(name = "cycle_time_min", nullable = false)
    private Integer cycleTimeMin;

    @Column(name = "layover_min", nullable = false)
    private Integer layoverMin;

    @Column(name = "stops_count", nullable = false)
    private Integer stopsCount;

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getHeadsign() { return headsign; }
    public void setHeadsign(String headsign) { this.headsign = headsign; }
    public String getOriginStopName() { return originStopName; }
    public void setOriginStopName(String originStopName) { this.originStopName = originStopName; }
    public String getDestinationStopName() { return destinationStopName; }
    public void setDestinationStopName(String destinationStopName) {
        this.destinationStopName = destinationStopName;
    }
    public String getFirstDeparture() { return firstDeparture; }
    public void setFirstDeparture(String firstDeparture) { this.firstDeparture = firstDeparture; }
    public String getLastDeparture() { return lastDeparture; }
    public void setLastDeparture(String lastDeparture) { this.lastDeparture = lastDeparture; }
    public Integer getCycleTimeMin() { return cycleTimeMin; }
    public void setCycleTimeMin(Integer cycleTimeMin) { this.cycleTimeMin = cycleTimeMin; }
    public Integer getLayoverMin() { return layoverMin; }
    public void setLayoverMin(Integer layoverMin) { this.layoverMin = layoverMin; }
    public Integer getStopsCount() { return stopsCount; }
    public void setStopsCount(Integer stopsCount) { this.stopsCount = stopsCount; }
}

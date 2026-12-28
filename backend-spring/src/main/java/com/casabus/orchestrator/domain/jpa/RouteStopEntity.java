package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

/** Row of the canonical {@code route_stops} table: ordered stops of one corridor direction. */
@Entity
@Table(name = "route_stops")
@IdClass(RouteStopId.class)
public class RouteStopEntity {

    @Id
    @Column(name = "route_id", length = 64)
    private String routeId;

    @Id
    @Column(nullable = false, length = 16)
    private String direction;

    @Id
    @Column(name = "stop_sequence", nullable = false)
    private Integer stopSequence;

    @Column(name = "stop_id", nullable = false, length = 64)
    private String stopId;

    @Column(name = "distance_along_route_meters", nullable = false)
    private Double distanceAlongRouteMeters;

    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public Integer getStopSequence() { return stopSequence; }
    public void setStopSequence(Integer stopSequence) { this.stopSequence = stopSequence; }
    public String getStopId() { return stopId; }
    public void setStopId(String stopId) { this.stopId = stopId; }
    public Double getDistanceAlongRouteMeters() { return distanceAlongRouteMeters; }
    public void setDistanceAlongRouteMeters(Double distanceAlongRouteMeters) {
        this.distanceAlongRouteMeters = distanceAlongRouteMeters;
    }
}

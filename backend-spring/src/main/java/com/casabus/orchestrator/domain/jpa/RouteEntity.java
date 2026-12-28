package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "routes")
public class RouteEntity {

    @Id
    @Column(name = "route_id", length = 64)
    private String routeId;

    @Column(name = "short_name", nullable = false, length = 32)
    private String shortName;

    @Column(name = "long_name", nullable = false, length = 256)
    private String longName;

    @Column(nullable = false, length = 32)
    private String color;

    @Column(name = "scheduled_headway_sec", nullable = false)
    private Integer scheduledHeadwaySec;

    @Column(name = "base_speed_kmh", nullable = false)
    private Double baseSpeedKmh = 22.0;

    @Column(name = "total_length_meters", nullable = false)
    private Double totalLengthMeters;

    @Column(name = "stops_count", nullable = false)
    private Integer stopsCount;

    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getShortName() { return shortName; }
    public void setShortName(String shortName) { this.shortName = shortName; }
    public String getLongName() { return longName; }
    public void setLongName(String longName) { this.longName = longName; }
    public String getColor() { return color; }
    public void setColor(String color) { this.color = color; }
    public Integer getScheduledHeadwaySec() { return scheduledHeadwaySec; }
    public void setScheduledHeadwaySec(Integer scheduledHeadwaySec) { this.scheduledHeadwaySec = scheduledHeadwaySec; }
    public Double getBaseSpeedKmh() { return baseSpeedKmh; }
    public void setBaseSpeedKmh(Double baseSpeedKmh) { this.baseSpeedKmh = baseSpeedKmh; }
    public Double getTotalLengthMeters() { return totalLengthMeters; }
    public void setTotalLengthMeters(Double totalLengthMeters) { this.totalLengthMeters = totalLengthMeters; }
    public Integer getStopsCount() { return stopsCount; }
    public void setStopsCount(Integer stopsCount) { this.stopsCount = stopsCount; }
}

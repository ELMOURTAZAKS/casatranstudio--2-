package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** Row of the canonical {@code stops} table (src/db/schema.ts parity). */
@Entity
@Table(name = "stops")
public class StopEntity {

    @Id
    @Column(name = "stop_id", length = 64)
    private String stopId;

    @Column(name = "stop_name", nullable = false, length = 256)
    private String stopName;

    @Column(nullable = false)
    private Double lat;

    @Column(nullable = false)
    private Double lng;

    @Column(name = "is_control_point", nullable = false)
    private Boolean isControlPoint = false;

    @Column(name = "arrival_rate_pax_per_min", nullable = false)
    private Double arrivalRatePaxPerMin = 1.0;

    public String getStopId() { return stopId; }
    public void setStopId(String stopId) { this.stopId = stopId; }
    public String getStopName() { return stopName; }
    public void setStopName(String stopName) { this.stopName = stopName; }
    public Double getLat() { return lat; }
    public void setLat(Double lat) { this.lat = lat; }
    public Double getLng() { return lng; }
    public void setLng(Double lng) { this.lng = lng; }
    public Boolean getIsControlPoint() { return isControlPoint; }
    public void setIsControlPoint(Boolean isControlPoint) { this.isControlPoint = isControlPoint; }
    public Double getArrivalRatePaxPerMin() { return arrivalRatePaxPerMin; }
    public void setArrivalRatePaxPerMin(Double arrivalRatePaxPerMin) {
        this.arrivalRatePaxPerMin = arrivalRatePaxPerMin;
    }
}

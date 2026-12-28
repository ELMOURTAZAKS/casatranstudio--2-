package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

/** Row of the canonical {@code gtfs_stop_times} table. */
@Entity
@Table(name = "gtfs_stop_times")
@IdClass(GtfsStopTimeId.class)
public class GtfsStopTimeEntity {

    @Id
    @Column(name = "trip_id", length = 96)
    private String tripId;

    @Id
    @Column(name = "stop_sequence", nullable = false)
    private Integer stopSequence;

    @Column(name = "stop_id", nullable = false, length = 64)
    private String stopId;

    @Column(name = "arrival_time", nullable = false, length = 16)
    private String arrivalTime;

    @Column(name = "departure_time", nullable = false, length = 16)
    private String departureTime;

    @Column(name = "distance_meters", nullable = false)
    private Double distanceMeters;

    public String getTripId() { return tripId; }
    public void setTripId(String tripId) { this.tripId = tripId; }
    public Integer getStopSequence() { return stopSequence; }
    public void setStopSequence(Integer stopSequence) { this.stopSequence = stopSequence; }
    public String getStopId() { return stopId; }
    public void setStopId(String stopId) { this.stopId = stopId; }
    public String getArrivalTime() { return arrivalTime; }
    public void setArrivalTime(String arrivalTime) { this.arrivalTime = arrivalTime; }
    public String getDepartureTime() { return departureTime; }
    public void setDepartureTime(String departureTime) { this.departureTime = departureTime; }
    public Double getDistanceMeters() { return distanceMeters; }
    public void setDistanceMeters(Double distanceMeters) { this.distanceMeters = distanceMeters; }
}

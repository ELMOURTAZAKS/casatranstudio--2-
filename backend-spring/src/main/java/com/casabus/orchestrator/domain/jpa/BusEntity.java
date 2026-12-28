package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

@Entity
@Table(name = "buses")
public class BusEntity {

    @Id
    @Column(name = "bus_id", length = 64)
    private String busId;

    @Column(name = "fleet_code", nullable = false, unique = true, length = 64)
    private String fleetCode;

    @Column(name = "plate_number", nullable = false, length = 64)
    private String plateNumber;

    @Column(name = "route_id", length = 64)
    private String routeId;

    @Column(name = "depot_id", length = 64)
    private String depotId;

    @Column(nullable = false, length = 32)
    private String status = "IN_SERVICE";

    @Column(nullable = false, length = 128)
    private String model;

    @Column(nullable = false, length = 128)
    private String manufacturer;

    @Column(nullable = false)
    private Integer capacity = 85;

    @Column(nullable = false)
    private Integer year = 2022;

    @Column(name = "mileage_km", nullable = false)
    private Double mileageKm = 24000.0;

    @Column(name = "total_trips", nullable = false)
    private Integer totalTrips = 320;

    @Column(name = "driver_name", nullable = false, length = 128)
    private String driverName;

    @Column(name = "depot_name", nullable = false, length = 128)
    private String depotName;

    @Column(name = "last_updated", nullable = false)
    private Instant lastUpdated = Instant.now();

    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getFleetCode() { return fleetCode; }
    public void setFleetCode(String fleetCode) { this.fleetCode = fleetCode; }
    public String getPlateNumber() { return plateNumber; }
    public void setPlateNumber(String plateNumber) { this.plateNumber = plateNumber; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDepotId() { return depotId; }
    public void setDepotId(String depotId) { this.depotId = depotId; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getModel() { return model; }
    public void setModel(String model) { this.model = model; }
    public String getManufacturer() { return manufacturer; }
    public void setManufacturer(String manufacturer) { this.manufacturer = manufacturer; }
    public Integer getCapacity() { return capacity; }
    public void setCapacity(Integer capacity) { this.capacity = capacity; }
    public Integer getYear() { return year; }
    public void setYear(Integer year) { this.year = year; }
    public Double getMileageKm() { return mileageKm; }
    public void setMileageKm(Double mileageKm) { this.mileageKm = mileageKm; }
    public Integer getTotalTrips() { return totalTrips; }
    public void setTotalTrips(Integer totalTrips) { this.totalTrips = totalTrips; }
    public String getDriverName() { return driverName; }
    public void setDriverName(String driverName) { this.driverName = driverName; }
    public String getDepotName() { return depotName; }
    public void setDepotName(String depotName) { this.depotName = depotName; }
    public Instant getLastUpdated() { return lastUpdated; }
    public void setLastUpdated(Instant lastUpdated) { this.lastUpdated = lastUpdated; }
}

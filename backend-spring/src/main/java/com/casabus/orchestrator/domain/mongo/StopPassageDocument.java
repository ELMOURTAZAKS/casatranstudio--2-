package com.casabus.orchestrator.domain.mongo;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.CompoundIndex;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.Instant;

/**
 * Stop-level arrival/dwell/headway observations collected from simulation/TraCI
 * for training XGBoost link travel-time residual models.
 *
 * <p>Requirements 3.4, 9.3: captures routeId, direction, busId, stopId,
 * arrivalTime (simTimeSec), dwellSec, waitingPax, congestionIdx,
 * actualTravelSec (segmentTravelSec), and kinematicBaseSec.
 */
@Document(collection = "stop_passage_events")
@CompoundIndex(name = "idx_stop_route_recorded", def = "{'routeId': 1, 'recordedAt': -1}")
public class StopPassageDocument {

    @Id
    private String id;
    private String routeId;
    /** Travel direction of the bus: INBOUND or OUTBOUND. Requirements 3.4, 9.3. */
    private String direction;
    private String busId;
    private String fleetCode;
    private String stopId;
    private String stopName;
    private Double distMeters;
    /** Sim-clock seconds at the moment the bus arrives at the stop (arrivalTime). */
    private Long simTimeSec;
    private Double actualTravelSec;
    private Double kinematicBaseSec;
    private Double dwellSec;
    private Integer waitingPax;
    private Integer passengerLoad;
    private Double congestionIdx;
    private Double forwardHeadwaySec;
    /** Demand regime active when this passage was recorded (e.g. MORNING_PEAK). Used by mongo_loader for demand_factor. */
    private String demandRegime;
    /** Traffic scenario active when this passage was recorded (e.g. DOWNTOWN_GRIDLOCK). */
    private String scenario;
    private Instant recordedAt = Instant.now();

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getFleetCode() { return fleetCode; }
    public void setFleetCode(String fleetCode) { this.fleetCode = fleetCode; }
    public String getStopId() { return stopId; }
    public void setStopId(String stopId) { this.stopId = stopId; }
    public String getStopName() { return stopName; }
    public void setStopName(String stopName) { this.stopName = stopName; }
    public Double getDistMeters() { return distMeters; }
    public void setDistMeters(Double distMeters) { this.distMeters = distMeters; }
    public Long getSimTimeSec() { return simTimeSec; }
    public void setSimTimeSec(Long simTimeSec) { this.simTimeSec = simTimeSec; }
    public Double getActualTravelSec() { return actualTravelSec; }
    public void setActualTravelSec(Double actualTravelSec) { this.actualTravelSec = actualTravelSec; }
    public Double getKinematicBaseSec() { return kinematicBaseSec; }
    public void setKinematicBaseSec(Double kinematicBaseSec) { this.kinematicBaseSec = kinematicBaseSec; }
    public Double getDwellSec() { return dwellSec; }
    public void setDwellSec(Double dwellSec) { this.dwellSec = dwellSec; }
    public Integer getWaitingPax() { return waitingPax; }
    public void setWaitingPax(Integer waitingPax) { this.waitingPax = waitingPax; }
    public Integer getPassengerLoad() { return passengerLoad; }
    public void setPassengerLoad(Integer passengerLoad) { this.passengerLoad = passengerLoad; }
    public Double getCongestionIdx() { return congestionIdx; }
    public void setCongestionIdx(Double congestionIdx) { this.congestionIdx = congestionIdx; }
    public Double getForwardHeadwaySec() { return forwardHeadwaySec; }
    public void setForwardHeadwaySec(Double forwardHeadwaySec) { this.forwardHeadwaySec = forwardHeadwaySec; }
    public String getDemandRegime() { return demandRegime; }
    public void setDemandRegime(String demandRegime) { this.demandRegime = demandRegime; }
    public String getScenario() { return scenario; }
    public void setScenario(String scenario) { this.scenario = scenario; }
    public Instant getRecordedAt() { return recordedAt; }
    public void setRecordedAt(Instant recordedAt) { this.recordedAt = recordedAt; }
}

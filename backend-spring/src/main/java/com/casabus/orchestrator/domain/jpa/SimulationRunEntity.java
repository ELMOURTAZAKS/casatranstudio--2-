package com.casabus.orchestrator.domain.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;

import java.time.Instant;

@Entity
@Table(
        name = "simulation_runs",
        indexes = {
                @Index(name = "idx_simulation_runs_created_at", columnList = "created_at"),
                @Index(name = "idx_simulation_runs_scenario", columnList = "scenario")
        }
)
public class SimulationRunEntity {

    @Id
    @Column(length = 128)
    private String id;

    @Column(name = "sim_clock_base_sec", nullable = false)
    private Integer simClockBaseSec;

    @Column(name = "elapsed_sim_sec", nullable = false)
    private Integer elapsedSimSec;

    @Column(nullable = false, length = 64)
    private String scenario;

    @Column(name = "demand_regime", nullable = false, length = 64)
    private String demandRegime;

    @Column(name = "traffic_intensity", nullable = false)
    private Double trafficIntensity;

    @Column(name = "source_mode", nullable = false, length = 64)
    private String sourceMode = "BUILTIN_SUMO";

    @Column(name = "total_buses", nullable = false)
    private Integer totalBuses;

    @Column(name = "bunched_count", nullable = false)
    private Integer bunchedCount;

    @Column(name = "headway_cv", nullable = false)
    private Double headwayCv;

    @Column(name = "avg_excess_wait_sec", nullable = false)
    private Integer avgExcessWaitSec;

    @Column(name = "on_time_pct", nullable = false)
    private Double onTimePct;

    /**
     * Per-corridor aggregates persisted with each throttled run row
     * (Requirements 5.4, 9.2): the CorridorKpiService block array keyed by
     * corridorKey = routeId|direction, serialized as the same JSON that the
     * broadcast envelope carries, so each persisted run records per-corridor
     * bunched pair counts and headway CV for both directions of every route.
     *
     * <p>Parity note: the Drizzle mirror in {@code src/db/schema.ts}
     * {@code simulation_runs} keeps only the scalar KPI columns; these two
     * Orchestrator-owned columns are the documented supersisted projection
     * of the canonical backend and are absent from the TypeScript schema.
     */
    @Column(name = "corridor_kpis", columnDefinition = "text")
    private String corridorKpisJson;

    /** Number of distinct (routeId, direction) corridors in {@link #corridorKpisJson}. */
    @Column(name = "corridor_count")
    private Integer corridorCount;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public Integer getSimClockBaseSec() { return simClockBaseSec; }
    public void setSimClockBaseSec(Integer simClockBaseSec) { this.simClockBaseSec = simClockBaseSec; }
    public Integer getElapsedSimSec() { return elapsedSimSec; }
    public void setElapsedSimSec(Integer elapsedSimSec) { this.elapsedSimSec = elapsedSimSec; }
    public String getScenario() { return scenario; }
    public void setScenario(String scenario) { this.scenario = scenario; }
    public String getDemandRegime() { return demandRegime; }
    public void setDemandRegime(String demandRegime) { this.demandRegime = demandRegime; }
    public Double getTrafficIntensity() { return trafficIntensity; }
    public void setTrafficIntensity(Double trafficIntensity) { this.trafficIntensity = trafficIntensity; }
    public String getSourceMode() { return sourceMode; }
    public void setSourceMode(String sourceMode) { this.sourceMode = sourceMode; }
    public Integer getTotalBuses() { return totalBuses; }
    public void setTotalBuses(Integer totalBuses) { this.totalBuses = totalBuses; }
    public Integer getBunchedCount() { return bunchedCount; }
    public void setBunchedCount(Integer bunchedCount) { this.bunchedCount = bunchedCount; }
    public Double getHeadwayCv() { return headwayCv; }
    public void setHeadwayCv(Double headwayCv) { this.headwayCv = headwayCv; }
    public Integer getAvgExcessWaitSec() { return avgExcessWaitSec; }
    public void setAvgExcessWaitSec(Integer avgExcessWaitSec) { this.avgExcessWaitSec = avgExcessWaitSec; }
    public Double getOnTimePct() { return onTimePct; }
    public void setOnTimePct(Double onTimePct) { this.onTimePct = onTimePct; }
    public String getCorridorKpisJson() { return corridorKpisJson; }
    public void setCorridorKpisJson(String corridorKpisJson) { this.corridorKpisJson = corridorKpisJson; }
    public Integer getCorridorCount() { return corridorCount; }
    public void setCorridorCount(Integer corridorCount) { this.corridorCount = corridorCount; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
}

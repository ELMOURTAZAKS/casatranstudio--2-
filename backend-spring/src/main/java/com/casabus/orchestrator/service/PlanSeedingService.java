package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.DispatchPlanEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.repository.jpa.DispatchPlanRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * On startup, if any route has no published dispatch plan, seed a default
 * PUBLISHED plan from the route's GTFS-derived parameters. This gives the
 * Planning page a baseline plan to compare the CP-SAT optimization against.
 *
 * Fleet equation: N × H ≥ 2T + 2L
 * Where N = fleet count, H = headway seconds, T = one-way cycle time, L = layover seconds.
 */
@Component
public class PlanSeedingService implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(PlanSeedingService.class);

    private final RouteRepository routeRepository;
    private final DispatchPlanRepository planRepository;

    public PlanSeedingService(RouteRepository routeRepository, DispatchPlanRepository planRepository) {
        this.routeRepository = routeRepository;
        this.planRepository = planRepository;
    }

    @Override
    public void run(ApplicationArguments args) {
        List<RouteEntity> routes = routeRepository.findAll();
        if (routes.isEmpty()) {
            log.info("PlanSeedingService: no routes found — skipping plan seeding");
            return;
        }

        List<DispatchPlanEntity> toSave = new ArrayList<>();
        int skipped = 0;

        for (RouteEntity route : routes) {
            List<DispatchPlanEntity> existing = planRepository.findByRouteIdOrderByVersionDesc(route.getRouteId());
            if (!existing.isEmpty()) {
                skipped++;
                continue;
            }
            toSave.add(buildDefaultPlan(route));
        }

        if (!toSave.isEmpty()) {
            planRepository.saveAll(toSave);
            log.info("PlanSeedingService: seeded {} default plans ({} routes already had plans)",
                    toSave.size(), skipped);
        } else {
            log.info("PlanSeedingService: all {} routes already have plans — skipping", skipped);
        }
    }

    private DispatchPlanEntity buildDefaultPlan(RouteEntity route) {
        int headwaySec = route.getScheduledHeadwaySec() != null ? route.getScheduledHeadwaySec() : 480;
        int headwayMin = Math.max(1, headwaySec / 60);
        int layoverMin = 6;
        double speedMps = (route.getBaseSpeedKmh() != null ? route.getBaseSpeedKmh() : 22.0) * 1000.0 / 3600.0;
        double totalLenM = route.getTotalLengthMeters() != null ? route.getTotalLengthMeters() : 10000.0;

        // One-way cycle time in minutes (distance / speed)
        int cycleTimeMin = (int) Math.ceil(totalLenM / speedMps / 60.0);
        // Fleet equation: N = ceil((2 * cycleTime + 2 * layover) / headway)
        int roundTripMin = 2 * cycleTimeMin + 2 * layoverMin;
        int minFleet = (int) Math.ceil((double) roundTripMin / headwayMin);
        int targetFleet = Math.max(minFleet, Math.min(minFleet + 1, 8));

        DispatchPlanEntity plan = new DispatchPlanEntity();
        plan.setPlanId("DEFAULT_" + route.getRouteId() + "_V1");
        plan.setRouteId(route.getRouteId());
        plan.setVersion(1);
        plan.setStatus("PUBLISHED");
        plan.setScheduledHeadwaySec(headwaySec);
        plan.setDefaultHeadwaySec(headwaySec);
        // Peak is 20% tighter, off-peak 30% wider
        plan.setPeakHeadwaySec((int) Math.round(headwaySec * 0.80));
        plan.setOffpeakHeadwaySec((int) Math.round(headwaySec * 1.30));
        plan.setLayoverMin(layoverMin);
        plan.setServiceStart("05:30");
        plan.setServiceEnd("22:30");
        plan.setTargetFleetCount(targetFleet);
        plan.setMinRequiredFleet(minFleet);
        plan.setRoundTripCycleMin(roundTripMin);
        plan.setIsDefaultGtfs(true);
        plan.setNotes("Auto-seeded from GTFS baseline — optimize with CP-SAT for improvement");
        plan.setCreatedByUid("SYSTEM");
        plan.setPublishedAt(Instant.now());
        plan.setUpdatedAt(Instant.now());
        return plan;
    }
}

package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.DepotEntity;
import com.casabus.orchestrator.repository.jpa.DepotRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * Seeds the depots table at startup when it is empty (Requirement 4.6), so
 * the Fleet page's depot selectors always carry the Casablanca depot master
 * data derived from the Simulator Worker / SUMO network configuration.
 * Idempotent: when any depot row already exists the runner is a no-op, so
 * operator-managed depot data is never overwritten. FleetController and
 * SecurityConfig are unchanged — GET /api/v1/depots stays an authenticated
 * read over whatever rows this seed or operators persisted.
 */
@Component
public class DepotSeedingService implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DepotSeedingService.class);

    private final DepotRepository depotRepository;

    public DepotSeedingService(DepotRepository depotRepository) {
        this.depotRepository = depotRepository;
    }

    @Override
    public void run(ApplicationArguments args) {
        long existing = depotRepository.count();
        if (existing > 0) {
            log.info("Depots table already seeded ({} rows) — skipping auto-seed", existing);
            return;
        }
        List<DepotEntity> seeded = new ArrayList<>();
        seeded.add(depot("DEPOT_HAY_HASSANI", "Dépôt Hay Hassani", 33.5588, -7.6698, 180));
        seeded.add(depot("DEPOT_AIN_SEBAA", "Dépôt Aïn Sebaâ", 33.6102, -7.5285, 220));
        seeded.add(depot("DEPOT_OULED_ZIANE", "Dépôt Ouled Ziane", 33.5706, -7.5903, 150));
        seeded.add(depot("DEPOT_LISSASFA", "Dépôt Lissasfa / Dar Bouazza", 33.5244, -7.6949, 130));
        depotRepository.saveAll(seeded);
        log.info("Seeded {} Casablanca depots into the empty depots table", seeded.size());
    }

    private static DepotEntity depot(String depotId, String name, double lat, double lng,
            int capacity) {
        DepotEntity entity = new DepotEntity();
        entity.setDepotId(depotId);
        entity.setName(name);
        entity.setLat(lat);
        entity.setLng(lng);
        entity.setCapacity(capacity);
        return entity;
    }
}

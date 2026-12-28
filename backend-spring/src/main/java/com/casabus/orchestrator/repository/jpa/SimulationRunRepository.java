package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.SimulationRunEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface SimulationRunRepository extends JpaRepository<SimulationRunEntity, String> {
    List<SimulationRunEntity> findTop20ByOrderByCreatedAtDesc();
    List<SimulationRunEntity> findByScenarioOrderByCreatedAtDesc(String scenario);
}

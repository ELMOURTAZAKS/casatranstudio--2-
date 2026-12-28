package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.IncidentEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface IncidentRepository extends JpaRepository<IncidentEntity, String> {
    List<IncidentEntity> findAllByOrderByTriggeredAtDesc();
}

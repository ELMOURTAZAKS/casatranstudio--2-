package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.BusEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface BusRepository extends JpaRepository<BusEntity, String> {
    List<BusEntity> findByRouteId(String routeId);
    List<BusEntity> findByStatus(String status);
}

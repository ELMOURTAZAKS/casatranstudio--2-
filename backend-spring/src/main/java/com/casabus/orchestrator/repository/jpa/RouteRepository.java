package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.RouteEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface RouteRepository extends JpaRepository<RouteEntity, String> {
}

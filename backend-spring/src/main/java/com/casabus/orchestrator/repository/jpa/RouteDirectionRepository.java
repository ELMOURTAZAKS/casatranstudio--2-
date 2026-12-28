package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.RouteDirectionEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface RouteDirectionRepository extends JpaRepository<RouteDirectionEntity, String> {
}

package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.GtfsTripEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface GtfsTripRepository extends JpaRepository<GtfsTripEntity, String> {

    List<GtfsTripEntity> findByRouteIdAndDirection(String routeId, String direction);
}

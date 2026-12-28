package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.RouteStopEntity;
import com.casabus.orchestrator.domain.jpa.RouteStopId;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface RouteStopRepository extends JpaRepository<RouteStopEntity, RouteStopId> {

    List<RouteStopEntity> findByRouteIdAndDirectionOrderByStopSequenceAsc(String routeId, String direction);
}

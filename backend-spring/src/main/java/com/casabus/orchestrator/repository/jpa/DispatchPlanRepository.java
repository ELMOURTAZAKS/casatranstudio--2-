package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.DispatchPlanEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface DispatchPlanRepository extends JpaRepository<DispatchPlanEntity, String> {
    List<DispatchPlanEntity> findByRouteIdOrderByVersionDesc(String routeId);
    List<DispatchPlanEntity> findByRouteIdAndStatus(String routeId, String status);

    @Query("SELECT p FROM DispatchPlanEntity p WHERE p.version = " +
           "(SELECT MAX(p2.version) FROM DispatchPlanEntity p2 WHERE p2.routeId = p.routeId)")
    List<DispatchPlanEntity> findLatestPerRoute();
}

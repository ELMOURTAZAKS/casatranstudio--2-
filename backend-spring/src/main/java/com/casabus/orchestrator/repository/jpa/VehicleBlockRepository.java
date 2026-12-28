package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.VehicleBlockEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface VehicleBlockRepository extends JpaRepository<VehicleBlockEntity, String> {
    List<VehicleBlockEntity> findByPlanId(String planId);
    void deleteByPlanId(String planId);
}

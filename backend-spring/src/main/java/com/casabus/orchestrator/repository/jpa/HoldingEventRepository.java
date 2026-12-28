package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.HoldingEventEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface HoldingEventRepository extends JpaRepository<HoldingEventEntity, String> {
    List<HoldingEventEntity> findTop50ByOrderByAppliedAtDesc();
    List<HoldingEventEntity> findByBusIdOrderByAppliedAtDesc(String busId);
}

package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.DepotEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface DepotRepository extends JpaRepository<DepotEntity, String> {
}

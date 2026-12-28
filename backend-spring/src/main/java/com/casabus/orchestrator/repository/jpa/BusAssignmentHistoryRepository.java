package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.BusAssignmentHistoryEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface BusAssignmentHistoryRepository extends JpaRepository<BusAssignmentHistoryEntity, Long> {

    /** Per-bus timeline listing, most recent first, capped like the Preview Runtime. */
    List<BusAssignmentHistoryEntity> findTop100ByBusIdOrderByIdDesc(String busId);

    /** Currently open assignment segments that a new assignment must close. */
    List<BusAssignmentHistoryEntity> findByBusIdAndEndedAtIsNull(String busId);
}

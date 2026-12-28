package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.jpa.GtfsStopTimeEntity;
import com.casabus.orchestrator.domain.jpa.GtfsStopTimeId;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface GtfsStopTimeRepository extends JpaRepository<GtfsStopTimeEntity, GtfsStopTimeId> {

    List<GtfsStopTimeEntity> findByTripIdOrderByStopSequenceAsc(String tripId);
}

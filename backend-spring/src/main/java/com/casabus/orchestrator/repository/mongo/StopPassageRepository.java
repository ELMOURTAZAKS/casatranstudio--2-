package com.casabus.orchestrator.repository.mongo;

import com.casabus.orchestrator.domain.mongo.StopPassageDocument;
import org.springframework.data.mongodb.repository.MongoRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface StopPassageRepository extends MongoRepository<StopPassageDocument, String> {
    List<StopPassageDocument> findTop100ByRouteIdOrderByRecordedAtDesc(String routeId);
}

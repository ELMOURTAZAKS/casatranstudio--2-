package com.casabus.orchestrator.repository.mongo;

import com.casabus.orchestrator.domain.mongo.MlPredictionAuditDocument;
import org.springframework.data.mongodb.repository.MongoRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface MlPredictionAuditRepository extends MongoRepository<MlPredictionAuditDocument, String> {
    List<MlPredictionAuditDocument> findTop100ByRouteIdOrderByRecordedAtDesc(String routeId);
}

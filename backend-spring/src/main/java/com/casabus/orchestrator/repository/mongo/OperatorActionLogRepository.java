package com.casabus.orchestrator.repository.mongo;

import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import org.springframework.data.mongodb.repository.MongoRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface OperatorActionLogRepository extends MongoRepository<OperatorActionLogDocument, String> {
    List<OperatorActionLogDocument> findTop60ByOrderByRecordedAtDesc();
}

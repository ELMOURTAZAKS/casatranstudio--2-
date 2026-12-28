package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/v1/ml")
public class MlController {

    private static final String RETRAIN_ENDPOINT = "/api/v1/ml/retrain";

    private final FastApiOptimizationClient optimizationClient;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public MlController(
            FastApiOptimizationClient optimizationClient,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.optimizationClient = optimizationClient;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    @GetMapping("/status")
    public ResponseEntity<JsonNode> getMlStatus() {
        // Requirement 11.3: the ML Service status document (engine identity,
        // training-source keys, provenance block, model metadata, Mongo
        // connectivity) is forwarded unmodified; absent fields stay absent.
        return ResponseEntity.ok(optimizationClient.fetchMlStatus());
    }

    @PostMapping("/retrain")
    public ResponseEntity<JsonNode> retrainModels(@RequestBody(required = false) Map<String, Object> body) {
        OperatorPrincipal operator = authContext.require();
        boolean useMongoDb = body == null
                || (!Boolean.FALSE.equals(body.get("useMongoDb"))
                    && !Boolean.FALSE.equals(body.get("use_mongodb")));
        JsonNode result = optimizationClient.triggerMlRetrain(useMongoDb);
        auditService.recordAuthorized(operator, OperatorActionNames.ML_RETRAIN, "MODELS",
                RETRAIN_ENDPOINT, Map.of("useMongoDb", useMongoDb));
        return ResponseEntity.ok(result);
    }
}

package com.casabus.orchestrator.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.client.RestTemplateBuilder;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.util.Collections;
import java.util.Map;

/**
 * Typed HTTP client isolating Spring Boot from the standalone FastAPI
 * XGBoost + OR-Tools CP-SAT microservice.
 */
@Component
public class FastApiOptimizationClient {

    private static final Logger log = LoggerFactory.getLogger(FastApiOptimizationClient.class);
    private final RestTemplate restTemplate;
    private final String mlServiceUrl;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public FastApiOptimizationClient(
            RestTemplateBuilder restTemplateBuilder,
            @Value("${ml.service.url:http://localhost:8000}") String mlServiceUrl) {
        this.restTemplate = restTemplateBuilder
                .setConnectTimeout(Duration.ofMillis(2000))
                .setReadTimeout(Duration.ofMillis(6000))
                .build();
        this.mlServiceUrl = mlServiceUrl.replaceAll("/+$", "");
    }

    public JsonNode requestHoldingOptimization(Object requestPayload) {
        return postJson("/optimize/holdings", requestPayload, "HEURISTIC_FALLBACK");
    }

    public JsonNode requestPlanningOptimization(Object requestPayload) {
        return postJson("/optimize/planning", requestPayload, "DISCRETE_PLANNING_SOLVER");
    }

    public JsonNode requestBatchPredictions(Object requestPayload) {
        return postJson("/predict/batch", requestPayload, "XGBOOST_JSON_TREES");
    }

    /**
     * Console-compat engine label for a retrain response that really was
     * produced by the FastAPI trainer. It is only attached when the ML
     * Service answered, so the label never claims an engine that did not run.
     */
    private static final String TRAINER_MODE_FASTAPI = "FASTAPI_XGBOOST";

    /**
     * Honest degraded labels used only when the ML Service is unreachable.
     * They name the unavailability itself instead of claiming any prediction
     * engine, so forwarded documents never present fallback output as
     * full-model output (Requirement 11.1's honesty rule).
     */
    private static final String ENGINE_ML_SERVICE_UNAVAILABLE = "ML_SERVICE_UNAVAILABLE";
    private static final String MODE_ML_SERVICE_OFFLINE = "ML_SERVICE_OFFLINE";

    /**
     * Retrain plumbing (Requirement 11.2): the ML Service's /train document is
     * forwarded verbatim, including its training provenance block
     * (engine, training_source, source_kind, sample counts, fallback flag and
     * reason). Only console-compat top-level keys are added when absent, and
     * camelCase mirrors are derived exclusively from fields the service
     * actually emitted, so no provenance is synthesized locally.
     */
    public JsonNode triggerMlRetrain(boolean useMongoDb) {
        JsonNode response = postForJson("/train", Map.of("use_mongodb", useMongoDb));
        if (response == null) {
            return objectMapper.createObjectNode()
                    .put("ok", false)
                    .put("mode", MODE_ML_SERVICE_OFFLINE)
                    .put("message",
                            "FastAPI ML service is unreachable; ensure ml_service container is running.");
        }
        if (response instanceof ObjectNode body) {
            if (!body.has("ok")) {
                body.put("ok", true);
            }
            if (!body.has("mode")) {
                body.put("mode", TRAINER_MODE_FASTAPI);
            }
            mirrorTrainingSourceFields(body);
        }
        return response;
    }

    /**
     * Derives the contract's camelCase engine/training-source keys from fields
     * the ML Service emitted (snake_case originals or the provenance block).
     * Mirrors are added only when the source field exists and the console key
     * is absent: absent provenance fields stay absent.
     */
    private void mirrorTrainingSourceFields(ObjectNode body) {
        JsonNode provenance = body.path("provenance");
        mirrorFromSource(body, "engine", provenance.path("engine"));
        mirrorFromSource(body, "trainingSource",
                firstTextual(provenance.path("training_source"), body.path("source_kind")));
        mirrorFromSource(body, "sourceKind",
                firstTextual(body.path("source_kind"), provenance.path("source_kind")));
    }

    private static JsonNode firstTextual(JsonNode first, JsonNode second) {
        return first.isTextual() ? first : second;
    }

    private static void mirrorFromSource(ObjectNode body, String targetKey, JsonNode source) {
        if (source.isTextual() && !source.asText().isEmpty() && !body.has(targetKey)) {
            body.put(targetKey, source.asText());
        }
    }

    /**
     * Status plumbing (Requirements 11.1, 11.2, 11.3): the ML Service's
     * /status document — provenance block (prediction/training/solver),
     * engine and training-source keys, model metadata, and Mongo connectivity
     * reporting — is forwarded verbatim as a parsed JsonNode. Nothing is
     * rebuilt, renamed, or dropped.
     */
    public JsonNode fetchMlStatus() {
        JsonNode status = fetchJson("/status");
        if (status != null) {
            return status;
        }
        // The service answered /health but not /status: forward the real
        // health document (it carries its own provenance block) verbatim.
        JsonNode health = fetchJson("/health");
        if (health != null) {
            return health;
        }
        return mlServiceUnavailableDocument();
    }

    /** Health passthrough: forwards the service's /health document verbatim. */
    public JsonNode fetchMlHealth() {
        JsonNode health = fetchJson("/health");
        if (health != null) {
            return health;
        }
        return mlServiceUnavailableDocument();
    }

    /**
     * Degraded shape when the ML Service cannot be reached. It reports the
     * unavailability honestly and deliberately omits any provenance block,
     * engine identity, or training-source fields rather than fabricating
     * them locally.
     */
    private JsonNode mlServiceUnavailableDocument() {
        return objectMapper.createObjectNode()
                .put("ok", false)
                .put("fastapiConnected", false)
                .put("engine", ENGINE_ML_SERVICE_UNAVAILABLE)
                .put("fallback", true)
                .put("reason", "ml_service unreachable at " + mlServiceUrl
                        + "; engine provenance unavailable");
    }

    public boolean isServiceHealthy() {
        try {
            ResponseEntity<String> res = restTemplate.getForEntity(mlServiceUrl + "/health", String.class);
            return res.getStatusCode().is2xxSuccessful();
        } catch (Exception e) {
            return false;
        }
    }

    private JsonNode postJson(String path, Object payload, String fallbackSolver) {
        JsonNode response = postForJson(path, payload);
        if (response != null) {
            return response;
        }
        return objectMapper.createObjectNode()
                .put("status", "FALLBACK")
                .put("solver", fallbackSolver)
                .put("error", "ml_service unavailable");
    }

    /** GET passthrough helper: returns the service document verbatim or null. */
    private JsonNode fetchJson(String path) {
        try {
            ResponseEntity<String> res = restTemplate.getForEntity(mlServiceUrl + path, String.class);
            if (res.getStatusCode().is2xxSuccessful() && res.getBody() != null) {
                return objectMapper.readTree(res.getBody());
            }
        } catch (Exception ex) {
            log.debug("FastAPI GET {} failed: {}", path, ex.getMessage());
        }
        return null;
    }

    /** POST passthrough helper: returns the service document verbatim or null. */
    private JsonNode postForJson(String path, Object payload) {
        try {
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            headers.setAccept(Collections.singletonList(MediaType.APPLICATION_JSON));
            HttpEntity<Object> entity = new HttpEntity<>(payload, headers);
            ResponseEntity<String> response = restTemplate.postForEntity(
                    mlServiceUrl + path, entity, String.class
            );
            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                return objectMapper.readTree(response.getBody());
            }
        } catch (Exception ex) {
            log.warn("FastAPI request {} failed: {}", path, ex.getMessage());
        }
        return null;
    }
}

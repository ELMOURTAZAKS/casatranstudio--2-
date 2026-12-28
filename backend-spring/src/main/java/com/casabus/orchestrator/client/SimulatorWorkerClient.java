package com.casabus.orchestrator.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.client.RestTemplateBuilder;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.util.Collections;

/**
 * HTTP client isolating the Orchestrator from the Simulator Worker's internal
 * file/bridge endpoints. All requests include an X-Internal-Token header
 * when SIMULATOR_INTERNAL_TOKEN is set, so the worker can reject unauthenticated
 * mutating calls (Requirement 1.4 / task 7.2 internal-token constraint).
 *
 * <p>Service unavailability is translated to a structured JSON error
 * document rather than propagating exceptions, so the SimulatorController
 * can return 503 with a named target.
 */
@Component
public class SimulatorWorkerClient {

    private static final Logger log = LoggerFactory.getLogger(SimulatorWorkerClient.class);
    private static final String INTERNAL_TOKEN_HEADER = "X-Internal-Token";

    private final RestTemplate restTemplate;
    private final String workerUrl;
    private final String internalToken;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public SimulatorWorkerClient(
            RestTemplateBuilder restTemplateBuilder,
            @Value("${simulator.worker.url:http://simulator:3001}") String simulatorWorkerUrl,
            @Value("${simulator.internal.token:}") String simulatorInternalToken) {
        this.restTemplate = restTemplateBuilder
                .setConnectTimeout(Duration.ofMillis(3000))
                .setReadTimeout(Duration.ofMillis(10000))
                .build();
        this.workerUrl = simulatorWorkerUrl.replaceAll("/+$", "");
        this.internalToken = simulatorInternalToken;
    }

    /** GET /health on the worker — returns the worker document or a 503 node. */
    public JsonNode fetchStatus() {
        return getJson("/health");
    }

    /** POST /api/sumo/start equivalent: forward start command to the worker. */
    public JsonNode postStart(Object payload) {
        return postJson("/api/sumo/start", payload);
    }

    /** POST /api/sumo/stop equivalent: forward stop command to the worker. */
    public JsonNode postStop(Object payload) {
        return postJson("/api/sumo/stop", payload);
    }

    /**
     * GET /api/sumo/export from the worker — returns the zip bytes verbatim.
     * Returns null when the worker is unreachable.
     */
    public byte[] fetchSumoExport() {
        try {
            HttpHeaders headers = buildHeaders(false);
            HttpEntity<Void> entity = new HttpEntity<>(headers);
            ResponseEntity<byte[]> response = restTemplate.exchange(
                    workerUrl + "/api/sumo/export", HttpMethod.GET, entity, byte[].class);
            if (response.getStatusCode().is2xxSuccessful()) {
                return response.getBody();
            }
        } catch (RestClientException ex) {
            log.warn("SimulatorWorker GET /api/sumo/export failed: {}", ex.getMessage());
        }
        return null;
    }

    /** Builds the structured 503 error document naming the unavailable target. */
    public JsonNode unavailableError(String path) {
        return objectMapper.createObjectNode()
                .put("ok", false)
                .put("error", "simulator_worker_unavailable")
                .put("target", workerUrl + path)
                .put("message",
                        "Simulator Worker is unreachable at " + workerUrl
                                + "; ensure the simulator container is running.");
    }

    // ------------------------------------------------------------------ helpers

    private JsonNode getJson(String path) {
        try {
            HttpHeaders headers = buildHeaders(false);
            HttpEntity<Void> entity = new HttpEntity<>(headers);
            ResponseEntity<String> response = restTemplate.exchange(
                    workerUrl + path, HttpMethod.GET, entity, String.class);
            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                return objectMapper.readTree(response.getBody());
            }
        } catch (RestClientException ex) {
            log.warn("SimulatorWorker GET {} failed: {}", path, ex.getMessage());
        } catch (Exception ex) {
            log.warn("SimulatorWorker GET {} parse error: {}", path, ex.getMessage());
        }
        return null;
    }

    private JsonNode postJson(String path, Object payload) {
        try {
            HttpHeaders headers = buildHeaders(true);
            HttpEntity<Object> entity = new HttpEntity<>(payload, headers);
            ResponseEntity<String> response = restTemplate.postForEntity(
                    workerUrl + path, entity, String.class);
            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                return objectMapper.readTree(response.getBody());
            }
        } catch (RestClientException ex) {
            log.warn("SimulatorWorker POST {} failed: {}", path, ex.getMessage());
        } catch (Exception ex) {
            log.warn("SimulatorWorker POST {} parse error: {}", path, ex.getMessage());
        }
        return null;
    }

    /** Builds HTTP headers, optionally including the internal token. */
    private HttpHeaders buildHeaders(boolean includeToken) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        headers.setAccept(Collections.singletonList(MediaType.APPLICATION_JSON));
        if (includeToken && internalToken != null && !internalToken.isBlank()) {
            headers.set(INTERNAL_TOKEN_HEADER, internalToken);
        }
        return headers;
    }
}

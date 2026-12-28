package com.casabus.orchestrator.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.web.client.RestTemplateBuilder;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Passthrough fidelity for the canonical ML endpoints (Requirements 11.1,
 * 11.2, 11.3): the status and retrain responses must forward the ML Service
 * documents verbatim — provenance block, engine identity, training-source
 * kind/label, sample counts, and fallback reasons — and service
 * unavailability must surface the honest degraded shape instead of a
 * fabricated FastAPI response. A real local HTTP server stands in for the
 * ML Service so the client's actual HTTP and parsing path is exercised.
 */
class FastApiOptimizationClientPassthroughTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private HttpServer server;
    private FastApiOptimizationClient client;

    @BeforeEach
    void setUp() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
        String baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
        client = new FastApiOptimizationClient(new RestTemplateBuilder(), baseUrl);
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    private void stub(String path, int status, String body) {
        server.createContext(path, exchange -> respond(exchange, status, body));
    }

    private static void respond(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    private static String statusDocument() {
        return """
                {
                  "ok": true,
                  "engine": "FASTAPI_XGBOOST",
                  "fallback": false,
                  "reason": null,
                  "xgboostVersion": "2.0.3",
                  "numTreesEta": 48,
                  "numTreesBunching": 36,
                  "maxDepth": 4,
                  "trainingSource": "MONGODB",
                  "sourceKind": "MONGODB",
                  "provenance": {
                    "prediction": {
                      "engine": "FASTAPI_XGBOOST",
                      "fallback": false,
                      "training_source": "MONGODB",
                      "training_samples": 16000
                    },
                    "training": {
                      "engine": "FASTAPI_XGBOOST_TRAINER",
                      "training_source": "MONGODB",
                      "source_kind": "MONGODB",
                      "fallback": false,
                      "reason": "trained on persisted MongoDB telemetry",
                      "training_samples": 16000,
                      "eta_samples": 8000,
                      "bunch_samples": 8000
                    },
                    "solver": {
                      "solver": "OR_TOOLS_CP_SAT",
                      "fallback": false,
                      "reason": "OR-Tools CP-SAT available"
                    }
                  },
                  "modelMeta": {
                    "eta_trees": 48,
                    "bunch_trees": 36,
                    "max_depth": 4,
                    "training_samples": 16000,
                    "training_source": "Casabus Simulator Rollouts",
                    "source_kind": "MONGODB"
                  },
                  "mongodb": {
                    "configured": true,
                    "connected": true,
                    "database": "casatran",
                    "busTelemetryCount": 4211,
                    "stopPassageCount": 1904,
                    "mlAuditCount": 77,
                    "error": null
                  }
                }
                """;
    }

    @Test
    void statusPassthroughForwardsTheServiceDocumentVerbatim() throws IOException {
        stub("/status", 200, statusDocument());
        stub("/health", 200, "{\"ok\":true,\"engine\":\"FASTAPI_XGBOOST\"}");

        JsonNode result = client.fetchMlStatus();

        // Full-document equality is the strongest verbatim assertion: nothing
        // may be rebuilt, renamed, dropped, or added by the Orchestrator.
        assertEquals(MAPPER.readTree(statusDocument()), result);
    }

    @Test
    void statusFallsBackToTheRealHealthDocumentVerbatim() throws IOException {
        String healthDocument = """
                {
                  "ok": true,
                  "engine": "KINEMATIC_FALLBACK",
                  "fallback": true,
                  "reason": "XGBoost boosters are not loaded",
                  "trainingSource": "SYNTHETIC_FALLBACK",
                  "sourceKind": "SYNTHETIC_FALLBACK",
                  "provenance": {
                    "engine": "KINEMATIC_FALLBACK",
                    "fallback": true,
                    "training_source": "SYNTHETIC_FALLBACK"
                  }
                }
                """;
        stub("/status", 500, "{\"error\":\"boom\"}");
        stub("/health", 200, healthDocument);

        JsonNode result = client.fetchMlStatus();

        assertEquals(MAPPER.readTree(healthDocument), result);
    }

    @Test
    void statusUnavailabilitySurfacesTheHonestDegradedShape() {
        // No route is registered and the server is stopped: every request
        // fails, so the client must degrade honestly rather than fabricate a
        // FastAPI status or provenance block.
        server.stop(0);
        FastApiOptimizationClient unreachable = new FastApiOptimizationClient(
                new RestTemplateBuilder(),
                "http://127.0.0.1:1");

        JsonNode result = unreachable.fetchMlStatus();

        assertFalse(result.path("ok").asBoolean(true));
        assertFalse(result.path("fastapiConnected").asBoolean(true));
        assertEquals("ML_SERVICE_UNAVAILABLE", result.path("engine").asText());
        assertTrue(result.path("fallback").asBoolean());
        assertTrue(result.path("reason").asText().contains("ml_service unreachable"));
        assertTrue(result.path("provenance").isMissingNode(),
                "degraded shape must not synthesize a provenance block");
        assertTrue(result.path("modelMeta").isMissingNode());
        assertTrue(result.path("mongodb").isMissingNode());
    }

    @Test
    void retrainPassthroughForwardsTrainingProvenanceAndFallbackLabels() throws IOException {
        String trainDocument = """
                {
                  "ok": true,
                  "eta_features": ["kinematic_base_sec"],
                  "training_samples": 16000,
                  "eta_samples": 8000,
                  "bunch_samples": 8000,
                  "training_source": "Casabus Kinematic Rollouts (Synthetic Fallback)",
                  "source_kind": "SYNTHETIC_FALLBACK",
                  "xgboost_version": "2.0.3",
                  "trained_at": "2026-02-01T10:00:00+00:00",
                  "provenance": {
                    "engine": "FASTAPI_XGBOOST_TRAINER",
                    "training_source": "SYNTHETIC_FALLBACK",
                    "training_source_label": "Casabus Kinematic Rollouts (Synthetic Fallback)",
                    "source_kind": "SYNTHETIC_FALLBACK",
                    "fallback": true,
                    "reason": "no persisted telemetry or exported trajectories available; trained on synthetic kinematic fallback data",
                    "training_samples": 16000,
                    "eta_samples": 8000,
                    "bunch_samples": 8000
                  }
                }
                """;
        AtomicReference<String> capturedTrainBody = new AtomicReference<>();
        server.createContext("/train", (HttpHandler) exchange -> {
            capturedTrainBody.set(new String(exchange.getRequestBody().readAllBytes(),
                    StandardCharsets.UTF_8));
            respond(exchange, 200, trainDocument);
        });

        JsonNode result = client.triggerMlRetrain(true);

        // Console-compat keys derived from service-emitted fields only.
        assertTrue(result.path("ok").asBoolean());
        assertEquals("FASTAPI_XGBOOST", result.path("mode").asText());
        assertEquals("FASTAPI_XGBOOST_TRAINER", result.path("engine").asText());
        assertEquals("SYNTHETIC_FALLBACK", result.path("trainingSource").asText());
        assertEquals("SYNTHETIC_FALLBACK", result.path("sourceKind").asText());
        // Verbatim training provenance and fallback labeling.
        assertEquals("FASTAPI_XGBOOST_TRAINER",
                result.path("provenance").path("engine").asText());
        assertEquals("SYNTHETIC_FALLBACK",
                result.path("provenance").path("source_kind").asText());
        assertTrue(result.path("provenance").path("fallback").asBoolean());
        assertTrue(result.path("provenance").path("reason").asText()
                .contains("synthetic kinematic fallback"));
        assertEquals(16000, result.path("provenance").path("training_samples").asInt());
        // Snake_case originals and unrelated fields stay untouched.
        assertEquals("SYNTHETIC_FALLBACK", result.path("source_kind").asText());
        // The service-authored human-readable label stays verbatim at its
        // snake_case key; the camelCase mirror carries the canonical kind.
        assertEquals("Casabus Kinematic Rollouts (Synthetic Fallback)",
                result.path("training_source").asText());
        assertEquals("Casabus Kinematic Rollouts (Synthetic Fallback)",
                result.path("provenance").path("training_source_label").asText());
        assertEquals(8000, result.path("eta_samples").asInt());
        assertEquals("2026-02-01T10:00:00+00:00", result.path("trained_at").asText());
        // The request plumbing still carries the use_mongodb flag.
        assertEquals("{\"use_mongodb\":true}", capturedTrainBody.get());
    }

    @Test
    void retrainForwardsFalseMongoFlagAndKeepsServiceAuthoredEngineKey() throws IOException {
        AtomicReference<String> capturedTrainBody = new AtomicReference<>();
        server.createContext("/train", (HttpHandler) exchange -> {
            capturedTrainBody.set(new String(exchange.getRequestBody().readAllBytes(),
                    StandardCharsets.UTF_8));
            respond(exchange, 200, """
                    {
                      "ok": true,
                      "engine": "SERVICE_AUTHORED_ENGINE",
                      "training_source": "MONGODB",
                      "source_kind": "MONGODB",
                      "training_samples": 120,
                      "provenance": {"engine": "FASTAPI_XGBOOST_TRAINER"}
                    }
                    """);
        });

        JsonNode result = client.triggerMlRetrain(false);

        // An engine key the service authored is never overwritten locally.
        assertEquals("SERVICE_AUTHORED_ENGINE", result.path("engine").asText());
        assertEquals("{\"use_mongodb\":false}", capturedTrainBody.get());
        assertEquals(120, result.path("training_samples").asInt());
    }

    @Test
    void retrainUnavailabilitySurfacesTheHonestDegradedShape() {
        server.stop(0);
        FastApiOptimizationClient unreachable = new FastApiOptimizationClient(
                new RestTemplateBuilder(),
                "http://127.0.0.1:1");

        JsonNode result = unreachable.triggerMlRetrain(true);

        assertFalse(result.path("ok").asBoolean());
        assertEquals("ML_SERVICE_OFFLINE", result.path("mode").asText());
        assertTrue(result.path("message").asText().contains("unreachable"));
        assertTrue(result.path("provenance").isMissingNode(),
                "degraded retrain shape must not fabricate training provenance");
        assertTrue(result.path("engine").isMissingNode());
        assertTrue(result.path("trainingSource").isMissingNode());
        assertTrue(result.path("sourceKind").isMissingNode());
    }
}

package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * On startup, if the routes table is empty, seeds it from the Simulator Worker's
 * live snapshot. This allows the Planning page to work without a manual GTFS import.
 * Routes from the simulator carry realistic Casablanca line names, colors, lengths,
 * stops counts, and headways derived from the Casabus Alsa Casablanca GTFS dataset.
 */
@Component
public class RouteSeedingService implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(RouteSeedingService.class);
    private final RouteRepository routeRepository;
    private final String simulatorWorkerUrl;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public RouteSeedingService(
            RouteRepository routeRepository,
            @org.springframework.beans.factory.annotation.Value("${casabus.simulator-worker-url:http://simulator:3001}") String simulatorWorkerUrl) {
        this.routeRepository = routeRepository;
        this.simulatorWorkerUrl = simulatorWorkerUrl;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (routeRepository.count() > 0) {
            log.info("Routes table already seeded ({} routes) — skipping auto-seed", routeRepository.count());
            return;
        }
        log.info("Routes table empty — attempting auto-seed from Simulator Worker snapshot...");

        try {
            List<RouteEntity> seeded = seedFromCasablancaJson();
            if (!seeded.isEmpty()) {
                log.info("Auto-seeded {} Casabus Alsa routes into PostgreSQL from embedded seed", seeded.size());
                return;
            }
        } catch (Exception ex) {
            log.warn("Auto-seed from casablanca-seed.json failed: {}", ex.getMessage());
        }
        log.warn("Could not auto-seed routes. Use POST /api/v1/gtfs/reset-casablanca to load manually.");
    }

    private List<RouteEntity> seedFromSimulator() throws Exception {
        HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build();

        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(simulatorWorkerUrl + "/api/sumo/export"))
                .timeout(Duration.ofSeconds(15))
                .GET()
                .build();

        // Try the simulator snapshot instead — it's always available
        HttpRequest snapRequest = HttpRequest.newBuilder()
                .uri(URI.create(simulatorWorkerUrl.replace(":3001", ":3001") + "/health"))
                .timeout(Duration.ofSeconds(5))
                .GET()
                .build();
        client.send(snapRequest, HttpResponse.BodyHandlers.ofString()); // health check

        // Use the MQTT snapshot that TelemetryIngestionService has cached
        // We can't call it directly, so read from the simulator's /health to confirm it's up
        // then trigger the GTFS reset-casablanca endpoint on ourselves

        HttpRequest selfReset = HttpRequest.newBuilder()
                .uri(URI.create("http://simulator:3001/api/gtfs/reset-casablanca"))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .header("X-Internal-Token", System.getenv().getOrDefault("SIMULATOR_INTERNAL_TOKEN", "casabus-internal-dev-token-change-in-prod"))
                .POST(HttpRequest.BodyPublishers.noBody())
                .build();

        HttpResponse<String> resetResp = client.send(selfReset, HttpResponse.BodyHandlers.ofString());
        if (resetResp.statusCode() != 200) {
            throw new RuntimeException("Simulator reset returned " + resetResp.statusCode());
        }

        // Now call our own GTFS reset-casablanca to seed from the casablanca-seed.json
        return seedFromCasablancaJson();
    }

    private List<RouteEntity> seedFromCasablancaJson() {
        // Try to load the embedded Casablanca seed JSON from resources
        try (var stream = getClass().getResourceAsStream("/gtfs/casablanca-seed.json")) {
            if (stream == null) {
                log.warn("casablanca-seed.json not found in resources");
                return List.of();
            }
            JsonNode seed = objectMapper.readTree(stream);
            // Seed JSON is a flat array of route objects
            JsonNode routes = seed.isArray() ? seed : seed.path("routes");
            if (!routes.isArray() || routes.isEmpty()) return List.of();

            List<RouteEntity> entities = new ArrayList<>();
            for (JsonNode r : routes) {
                RouteEntity entity = new RouteEntity();
                entity.setRouteId(r.path("routeId").asText());
                entity.setShortName(r.path("shortName").asText(r.path("routeId").asText()));
                entity.setLongName(r.path("longName").asText(r.path("shortName").asText("")));
                entity.setColor(r.path("color").asText("#3B82F6"));
                entity.setScheduledHeadwaySec(r.path("scheduledHeadwaySec").asInt(480));
                entity.setBaseSpeedKmh(r.path("baseSpeedKmh").asDouble(22.0));
                entity.setTotalLengthMeters(r.path("totalLengthMeters").asDouble(10000));
                int stopsCount = r.path("stops").isArray() ? r.path("stops").size() : r.path("stopsCount").asInt(8);
                entity.setStopsCount(stopsCount);
                entities.add(entity);
            }

            if (!entities.isEmpty()) {
                routeRepository.saveAll(entities);
            }
            return entities;
        } catch (Exception e) {
            log.warn("Could not seed from casablanca-seed.json: {}", e.getMessage());
            return List.of();
        }
    }
}

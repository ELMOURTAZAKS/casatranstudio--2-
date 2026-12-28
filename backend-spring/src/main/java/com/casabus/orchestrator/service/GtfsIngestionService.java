package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.GtfsStopTimeEntity;
import com.casabus.orchestrator.domain.jpa.GtfsTripEntity;
import com.casabus.orchestrator.domain.jpa.RouteDirectionEntity;
import com.casabus.orchestrator.domain.jpa.RouteEntity;
import com.casabus.orchestrator.domain.jpa.RouteStopEntity;
import com.casabus.orchestrator.domain.jpa.StopEntity;
import com.casabus.orchestrator.repository.jpa.GtfsStopTimeRepository;
import com.casabus.orchestrator.repository.jpa.GtfsTripRepository;
import com.casabus.orchestrator.repository.jpa.RouteDirectionRepository;
import com.casabus.orchestrator.repository.jpa.RouteRepository;
import com.casabus.orchestrator.repository.jpa.RouteStopRepository;
import com.casabus.orchestrator.repository.jpa.StopRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.transaction.Transactional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * Orchestrator-owned GTFS ingestion, Casablanca reset, and GTFS export over
 * the Relational Store (Requirements 10.1–10.5). The parsing rules port the
 * proven logic of {@code src/server/gtfsParser.ts} and the bundled Casablanca
 * seed of {@code src/server/gtfsData.ts} / {@code casablancaRoadRoutes.ts},
 * but every row lands in the canonical relational tables defined by
 * {@code src/db/schema.ts}: routes, route_directions, route_stops (ordered
 * per corridor direction), stops, gtfs_trips (with Direction), and
 * gtfs_stop_times.
 *
 * <p>Import and reset are transactional replace operations: they clear the
 * network master-data tables and repopulate them inside one transaction, so a
 * malformed record rolls everything back and leaves previously persisted data
 * unchanged (Requirement 10.4), while a successful run establishes the
 * Relational Store as the single authoritative source of network master data
 * (Requirement 10.5). Export renders exactly the persisted rows back into a
 * GTFS zip byte stream (Requirement 10.3).
 */
@Service
public class GtfsIngestionService {

    public static final String DIRECTION_OUTBOUND = "OUTBOUND";
    public static final String DIRECTION_INBOUND = "INBOUND";
    public static final String SOURCE_GTFS_UPLOAD = "gtfs_upload";
    public static final String SOURCE_CASABLANCA_SEED = "casablanca_seed";

    private static final String SEED_RESOURCE = "/gtfs/casablanca-seed.json";
    private static final String[] ROUTE_PALETTE = {
            "#1A73E8", "#0D9488", "#D97706", "#7C3AED",
            "#0284C7", "#DC2626", "#16A34A", "#9333EA"
    };
    private static final int SERVICE_BASE_SEC = 7 * 3600;
    private static final int SYNTH_DWELL_SEC = 18;

    private static final Logger log = LoggerFactory.getLogger(GtfsIngestionService.class);

    private final RouteRepository routeRepository;
    private final StopRepository stopRepository;
    private final RouteDirectionRepository directionRepository;
    private final RouteStopRepository routeStopRepository;
    private final GtfsTripRepository tripRepository;
    private final GtfsStopTimeRepository stopTimeRepository;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final int maxRoutes;

    public GtfsIngestionService(
            RouteRepository routeRepository,
            StopRepository stopRepository,
            RouteDirectionRepository directionRepository,
            RouteStopRepository routeStopRepository,
            GtfsTripRepository tripRepository,
            GtfsStopTimeRepository stopTimeRepository,
            @Value("${casabus.gtfs.max-routes:20}") int maxRoutes) {
        this.routeRepository = routeRepository;
        this.stopRepository = stopRepository;
        this.directionRepository = directionRepository;
        this.routeStopRepository = routeStopRepository;
        this.tripRepository = tripRepository;
        this.stopTimeRepository = stopTimeRepository;
        this.maxRoutes = Math.max(1, maxRoutes);
    }

    /** Summary of one ingestion run, rendered by the controller as JSON. */
    public record ImportResult(
            int routes,
            int directions,
            int routeStops,
            int stops,
            int trips,
            int stopTimes,
            List<String> warnings,
            String source) {
    }

    // ------------------------------------------------------------ public API

    /** Parses an uploaded GTFS zip feed and repopulates the Relational Store. */
    @Transactional
    public ImportResult importFeed(byte[] zipBytes) {
        Map<String, String> files = readZipTextEntries(zipBytes);
        return ingestTextFeed(files, SOURCE_GTFS_UPLOAD, false);
    }

    /** Repopulates the Relational Store from the bundled Casablanca seed. */
    @Transactional
    public ImportResult resetCasablanca() {
        JsonNode root;
        try (InputStream stream = getClass().getResourceAsStream(SEED_RESOURCE)) {
            if (stream == null) {
                throw new GtfsIngestionException("casablanca-seed.json", "resource",
                        "bundled Casablanca seed resource is missing");
            }
            root = objectMapper.readTree(stream);
        } catch (IOException failure) {
            throw new GtfsIngestionException("casablanca-seed.json", "resource",
                    "unreadable bundled Casablanca seed: " + failure.getMessage());
        }
        return ingestSeedFeed(root, SOURCE_CASABLANCA_SEED);
    }

    /** Renders the persisted relational network master data as a GTFS zip. */
    @Transactional
    public byte[] exportZip() {
        List<RouteEntity> routes = new ArrayList<>(routeRepository.findAll());
        List<StopEntity> stops = new ArrayList<>(stopRepository.findAll());
        List<GtfsTripEntity> trips = new ArrayList<>(tripRepository.findAll());
        List<GtfsStopTimeEntity> stopTimes = new ArrayList<>(stopTimeRepository.findAll());

        routes.sort(java.util.Comparator.comparing(RouteEntity::getRouteId));
        stops.sort(java.util.Comparator.comparing(StopEntity::getStopId));
        trips.sort(java.util.Comparator.comparing(GtfsTripEntity::getTripId));
        stopTimes.sort(java.util.Comparator
                .comparing(GtfsStopTimeEntity::getTripId)
                .thenComparing(GtfsStopTimeEntity::getStopSequence));

        List<String> routesLines = new ArrayList<>();
        routesLines.add("route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color");
        for (RouteEntity route : routes) {
            routesLines.add(String.join(",",
                    csvField(route.getRouteId()),
                    csvField("CASATRAN"),
                    csvField(route.getShortName()),
                    csvField(route.getLongName()),
                    "3",
                    csvField(route.getColor().replace("#", "")),
                    csvField("FFFFFF")));
        }

        List<String> stopsLines = new ArrayList<>();
        stopsLines.add("stop_id,stop_name,stop_lat,stop_lon");
        for (StopEntity stop : stops) {
            stopsLines.add(String.join(",",
                    csvField(stop.getStopId()),
                    csvField(stop.getStopName()),
                    String.format(Locale.ROOT, "%.6f", stop.getLat()),
                    String.format(Locale.ROOT, "%.6f", stop.getLng())));
        }

        List<String> tripsLines = new ArrayList<>();
        tripsLines.add("route_id,service_id,trip_id,direction_id,trip_headsign,block_id");
        for (GtfsTripEntity trip : trips) {
            tripsLines.add(String.join(",",
                    csvField(trip.getRouteId()),
                    csvField(trip.getServiceId()),
                    csvField(trip.getTripId()),
                    DIRECTION_INBOUND.equals(trip.getDirection()) ? "1" : "0",
                    csvField(trip.getHeadsign()),
                    csvField(trip.getBlockId())));
        }

        List<String> stopTimesLines = new ArrayList<>();
        stopTimesLines.add("trip_id,arrival_time,departure_time,stop_id,stop_sequence");
        for (GtfsStopTimeEntity stopTime : stopTimes) {
            stopTimesLines.add(String.join(",",
                    csvField(stopTime.getTripId()),
                    csvField(stopTime.getArrivalTime()),
                    csvField(stopTime.getDepartureTime()),
                    csvField(stopTime.getStopId()),
                    String.valueOf(stopTime.getStopSequence())));
        }

        Map<String, byte[]> entries = new LinkedHashMap<>();
        entries.put("routes.txt", text(routesLines));
        entries.put("stops.txt", text(stopsLines));
        entries.put("trips.txt", text(tripsLines));
        entries.put("stop_times.txt", text(stopTimesLines));
        return zip(entries);
    }

    // ------------------------------------------------- uploaded GTFS import

    private ImportResult ingestTextFeed(Map<String, String> files, String source, boolean defaultFeed) {
        if (isBlank(files.get("routes.txt")) || isBlank(files.get("stops.txt"))) {
            throw new GtfsIngestionException("zip", "feed",
                    "GTFS feed must contain at least routes.txt and stops.txt.");
        }
        List<Map<String, String>> routeRows = parseCsv(files.get("routes.txt"), "routes.txt");
        List<Map<String, String>> stopRows = parseCsv(files.get("stops.txt"), "stops.txt");
        List<Map<String, String>> tripRows = files.containsKey("trips.txt")
                ? parseCsv(files.get("trips.txt"), "trips.txt") : List.of();
        List<Map<String, String>> stopTimeRows = files.containsKey("stop_times.txt")
                ? parseCsv(files.get("stop_times.txt"), "stop_times.txt") : List.of();

        // Stops registry.
        Map<String, double[]> stopCoords = new LinkedHashMap<>();
        List<StopEntity> stopEntities = new ArrayList<>();
        for (int i = 0; i < stopRows.size(); i++) {
            Map<String, String> row = stopRows.get(i);
            String recordKey = recordKey(row, "stop_id", "row " + (i + 2));
            String stopId = trimmed(row.get("stop_id"));
            if (isBlank(stopId)) {
                throw new GtfsIngestionException("stops.txt", recordKey, "missing stop_id");
            }
            double lat = parseCoordinate(row.get("stop_lat"));
            double lng = parseCoordinate(row.get("stop_lon"));
            if (Double.isNaN(lat) || Double.isNaN(lng)) {
                throw new GtfsIngestionException("stops.txt", recordKey,
                        "invalid stop coordinates (stop_lat='" + raw(row.get("stop_lat"))
                                + "', stop_lon='" + raw(row.get("stop_lon")) + "')");
            }
            if (stopCoords.containsKey(stopId)) {
                continue;
            }
            stopCoords.put(stopId, new double[]{lat, lng});
            StopEntity stop = new StopEntity();
            stop.setStopId(stopId);
            stop.setStopName(firstNonBlank(row.get("stop_name"), stopId));
            stop.setLat(lat);
            stop.setLng(lng);
            stop.setIsControlPoint(false);
            stop.setArrivalRatePaxPerMin(1.0);
            stopEntities.add(stop);
        }
        if (stopEntities.isEmpty()) {
            throw new GtfsIngestionException("stops.txt", "feed", "no valid stop records found");
        }

        // Route rows (color validated here, remaining fields derived below).
        Map<String, String[]> routeRowById = new LinkedHashMap<>();
        for (int i = 0; i < routeRows.size(); i++) {
            Map<String, String> row = routeRows.get(i);
            String recordKey = recordKey(row, "route_id", "row " + (i + 2));
            String routeId = trimmed(row.get("route_id"));
            if (isBlank(routeId)) {
                throw new GtfsIngestionException("routes.txt", recordKey, "missing route_id");
            }
            routeRowById.putIfAbsent(routeId, new String[]{
                    firstNonBlank(row.get("route_short_name"), routeId),
                    firstNonBlank(row.get("route_long_name"), "Route " + routeId),
                    hexColorOrNull(row.get("route_color"))
            });
        }

        // Trips with Direction (direction_id 0 -> OUTBOUND, 1 -> INBOUND).
        Map<String, TripSeed> tripSeeds = new LinkedHashMap<>();
        for (int i = 0; i < tripRows.size(); i++) {
            Map<String, String> row = tripRows.get(i);
            String recordKey = recordKey(row, "trip_id", "row " + (i + 2));
            String tripId = trimmed(row.get("trip_id"));
            String routeId = trimmed(row.get("route_id"));
            if (isBlank(tripId)) {
                throw new GtfsIngestionException("trips.txt", recordKey, "missing trip_id");
            }
            if (isBlank(routeId) || !routeRowById.containsKey(routeId)) {
                throw new GtfsIngestionException("trips.txt", recordKey,
                        "unknown route_id '" + raw(row.get("route_id")) + "'");
            }
            String direction = mapDirection(row.get("direction_id"));
            if (direction == null) {
                throw new GtfsIngestionException("trips.txt", recordKey,
                        "invalid direction_id '" + raw(row.get("direction_id")) + "'");
            }
            if (tripSeeds.containsKey(tripId)) {
                continue;
            }
            TripSeed seed = new TripSeed();
            seed.tripId = tripId;
            seed.routeId = routeId;
            seed.direction = direction;
            seed.serviceId = firstNonBlank(row.get("service_id"), "WEEKDAY");
            seed.headsign = firstNonBlank(row.get("trip_headsign"), "");
            seed.blockId = firstNonBlank(row.get("block_id"), "BLK_" + tripId);
            tripSeeds.put(tripId, seed);
        }

        // Stop times grouped per trip.
        for (int i = 0; i < stopTimeRows.size(); i++) {
            Map<String, String> row = stopTimeRows.get(i);
            String tripId = trimmed(row.get("trip_id"));
            String recordKey = !isBlank(tripId)
                    ? tripId + "#" + firstNonBlank(row.get("stop_sequence"), "?")
                    : "row " + (i + 2);
            if (isBlank(tripId)) {
                throw new GtfsIngestionException("stop_times.txt", recordKey, "missing trip_id");
            }
            TripSeed seed = tripSeeds.get(tripId);
            if (seed == null) {
                throw new GtfsIngestionException("stop_times.txt", recordKey,
                        "unknown trip_id '" + tripId + "'");
            }
            String stopId = trimmed(row.get("stop_id"));
            if (isBlank(stopId) || !stopCoords.containsKey(stopId)) {
                throw new GtfsIngestionException("stop_times.txt", recordKey,
                        "unknown stop_id '" + raw(row.get("stop_id")) + "'");
            }
            Integer sequence = parseInteger(row.get("stop_sequence"));
            if (sequence == null) {
                throw new GtfsIngestionException("stop_times.txt", recordKey,
                        "invalid stop_sequence '" + raw(row.get("stop_sequence")) + "'");
            }
            for (StopTimeSeed existing : seed.times) {
                if (existing.sequence == sequence) {
                    throw new GtfsIngestionException("stop_times.txt", recordKey,
                            "duplicate stop_sequence " + sequence + " for trip '" + tripId + "'");
                }
            }
            String arrival = trimmed(row.get("arrival_time"));
            String departure = trimmed(row.get("departure_time"));
            if (!isBlank(arrival) && parseTimeSec(arrival) == null) {
                throw new GtfsIngestionException("stop_times.txt", recordKey,
                        "invalid arrival_time '" + arrival + "'");
            }
            if (!isBlank(departure) && parseTimeSec(departure) == null) {
                throw new GtfsIngestionException("stop_times.txt", recordKey,
                        "invalid departure_time '" + departure + "'");
            }
            if (isBlank(arrival) && isBlank(departure)) {
                arrival = null;
                departure = null;
            }
            StopTimeSeed time = new StopTimeSeed();
            time.sequence = sequence;
            time.stopId = stopId;
            time.arrival = arrival;
            time.departure = departure;
            seed.times.add(time);
        }
        for (TripSeed seed : tripSeeds.values()) {
            seed.times.sort(java.util.Comparator.comparingInt(t -> t.sequence));
        }

        return persistNetwork(stopCoords, stopEntities, routeRowById, tripSeeds, source, defaultFeed);
    }

    // ------------------------------------------------- Casablanca seed reset

    private ImportResult ingestSeedFeed(JsonNode root, String source) {
        Map<String, double[]> stopCoords = new LinkedHashMap<>();
        List<StopEntity> stopEntities = new ArrayList<>();
        Map<String, String[]> routeRowById = new LinkedHashMap<>();
        Map<String, TripSeed> tripSeeds = new LinkedHashMap<>();

        for (JsonNode routeNode : root) {
            String routeId = routeNode.path("routeId").asText("");
            if (isBlank(routeId)) {
                throw new GtfsIngestionException("casablanca-seed.json", "route",
                        "seed route record is missing routeId");
            }
            double baseSpeedKmh = routeNode.path("baseSpeedKmh").asDouble(22.0);
            int headwaySec = routeNode.path("scheduledHeadwaySec").asInt(480);
            List<StopTimeSeed> outbound = new ArrayList<>();
            JsonNode stopsNode = routeNode.path("stops");
            double prevLat = Double.NaN;
            double prevLng = Double.NaN;
            int cumulative = 0;
            for (int i = 0; i < stopsNode.size(); i++) {
                JsonNode stopNode = stopsNode.get(i);
                String stopId = stopNode.path("id").asText("");
                double lat = stopNode.path("lat").asDouble(Double.NaN);
                double lng = stopNode.path("lng").asDouble(Double.NaN);
                if (isBlank(stopId) || Double.isNaN(lat) || Double.isNaN(lng)) {
                    throw new GtfsIngestionException("casablanca-seed.json",
                            routeId + "#" + (i + 1), "seed stop record is missing id or coordinates");
                }
                if (!stopCoords.containsKey(stopId)) {
                    stopCoords.put(stopId, new double[]{lat, lng});
                    StopEntity stop = new StopEntity();
                    stop.setStopId(stopId);
                    stop.setStopName(stopNode.path("name").asText(stopId));
                    stop.setLat(lat);
                    stop.setLng(lng);
                    stop.setIsControlPoint(stopNode.path("isControlPoint").asBoolean(false));
                    stop.setArrivalRatePaxPerMin(stopNode.path("rate").asDouble(1.0));
                    stopEntities.add(stop);
                }
                if (!Double.isNaN(prevLat)) {
                    cumulative += Math.round(haversineMeters(prevLat, prevLng, lat, lng));
                }
                StopTimeSeed time = new StopTimeSeed();
                time.sequence = i + 1;
                time.stopId = stopId;
                time.arrival = null;
                time.departure = null;
                time.distanceMeters = (double) cumulative;
                outbound.add(time);
                prevLat = lat;
                prevLng = lng;
            }
            if (outbound.size() < 2) {
                throw new GtfsIngestionException("casablanca-seed.json", routeId,
                        "seed route needs at least two ordered stops");
            }

            routeRowById.put(routeId, new String[]{
                    routeNode.path("shortName").asText(routeId),
                    routeNode.path("longName").asText("Route " + routeId),
                    hexColorOrNull(routeNode.path("color").asText(null))
            });

            TripSeed outboundTrip = new TripSeed();
            outboundTrip.tripId = "TRIP_" + routeId + "_OUT";
            outboundTrip.routeId = routeId;
            outboundTrip.direction = DIRECTION_OUTBOUND;
            outboundTrip.serviceId = "WEEKDAY";
            outboundTrip.headsign = "";
            outboundTrip.blockId = "BLK_" + routeId + "_OUT";
            outboundTrip.times = outbound;
            outboundTrip.seedHeadwaySec = (double) headwaySec;
            outboundTrip.seedBaseSpeedKmh = baseSpeedKmh;
            tripSeeds.put(outboundTrip.tripId, outboundTrip);

            List<StopTimeSeed> inbound = new ArrayList<>();
            List<StopTimeSeed> reversedSource = new ArrayList<>(outbound);
            java.util.Collections.reverse(reversedSource);
            double inLat = Double.NaN;
            double inLng = Double.NaN;
            int inCumulative = 0;
            int seq = 0;
            for (StopTimeSeed reversedTime : reversedSource) {
                double[] coords = stopCoords.get(reversedTime.stopId);
                if (!Double.isNaN(inLat)) {
                    inCumulative += Math.round(haversineMeters(inLat, inLng, coords[0], coords[1]));
                }
                StopTimeSeed time = new StopTimeSeed();
                time.sequence = ++seq;
                time.stopId = reversedTime.stopId;
                time.arrival = null;
                time.departure = null;
                time.distanceMeters = (double) inCumulative;
                inbound.add(time);
                inLat = coords[0];
                inLng = coords[1];
            }
            TripSeed inboundTrip = new TripSeed();
            inboundTrip.tripId = "TRIP_" + routeId + "_IN";
            inboundTrip.routeId = routeId;
            inboundTrip.direction = DIRECTION_INBOUND;
            inboundTrip.serviceId = "WEEKDAY";
            inboundTrip.headsign = "";
            inboundTrip.blockId = "BLK_" + routeId + "_IN";
            inboundTrip.times = inbound;
            inboundTrip.seedHeadwaySec = (double) headwaySec;
            inboundTrip.seedBaseSpeedKmh = baseSpeedKmh;
            tripSeeds.put(inboundTrip.tripId, inboundTrip);
        }
        return persistNetwork(stopCoords, stopEntities, routeRowById, tripSeeds, source, true);
    }

    // --------------------------------------------------- shared persistence

    private ImportResult persistNetwork(
            Map<String, double[]> stopCoords,
            List<StopEntity> stopEntities,
            Map<String, String[]> routeRowById,
            Map<String, TripSeed> tripSeeds,
            String source,
            boolean defaultFeed) {

        // Corridors keyed by (routeId, direction); representative trip = most stops.
        Map<String, List<TripSeed>> corridors = new LinkedHashMap<>();
        for (TripSeed seed : tripSeeds.values()) {
            if (seed.times.size() < 2) {
                continue;
            }
            corridors.computeIfAbsent(seed.routeId + "|" + seed.direction, k -> new ArrayList<>()).add(seed);
        }

        List<String> warnings = new ArrayList<>();
        List<RouteEntity> routeEntities = new ArrayList<>();
        List<RouteDirectionEntity> directionEntities = new ArrayList<>();
        List<RouteStopEntity> routeStopEntities = new ArrayList<>();
        List<GtfsTripEntity> tripEntities = new ArrayList<>();
        List<GtfsStopTimeEntity> stopTimeEntities = new ArrayList<>();
        Set<String> persistedRouteIds = new LinkedHashSet<>();

        int totalRoutesInFeed = routeRowById.size();
        int paletteIndex = 0;
        for (Map.Entry<String, String[]> entry : routeRowById.entrySet()) {
            String routeId = entry.getKey();
            List<List<TripSeed>> routeCorridors = new ArrayList<>();
            for (String direction : new String[]{DIRECTION_OUTBOUND, DIRECTION_INBOUND}) {
                List<TripSeed> corridor = corridors.get(routeId + "|" + direction);
                if (corridor != null) {
                    routeCorridors.add(corridor);
                }
            }
            if (routeCorridors.isEmpty()) {
                warnings.add("route '" + routeId + "' skipped: no corridor with at least two stop times in feed");
                continue;
            }
            if (persistedRouteIds.size() >= maxRoutes) {
                warnings.add("route '" + routeId + "' skipped: max-routes cap of " + maxRoutes + " reached");
                continue;
            }

            double corridorLength = 0.0;
            int corridorStops = 0;
            Double seedHeadway = null;
            Double seedSpeed = null;
            for (List<TripSeed> corridor : routeCorridors) {
                TripSeed representative = corridor.get(0);
                for (TripSeed candidate : corridor) {
                    if (candidate.times.size() > representative.times.size()) {
                        representative = candidate;
                    }
                }
                corridorLength = Math.max(corridorLength,
                        cumulativeDistance(stopCoords, representative.times));
                corridorStops = Math.max(corridorStops, representative.times.size());
                if (representative.seedHeadwaySec != null) {
                    seedHeadway = representative.seedHeadwaySec;
                    seedSpeed = representative.seedBaseSpeedKmh;
                }
            }
            // Scheduled headway from trip departures, ported from the GTFS parser.
            int headway = scheduledHeadwaySec(tripSeeds.values(), routeId, seedHeadway);

            RouteEntity route = new RouteEntity();
            route.setRouteId(routeId);
            route.setShortName(entry.getValue()[0]);
            route.setLongName(entry.getValue()[1]);
            String color = entry.getValue()[2];
            route.setColor(color != null ? color : ROUTE_PALETTE[paletteIndex++ % ROUTE_PALETTE.length]);
            route.setScheduledHeadwaySec(headway);
            route.setBaseSpeedKmh(seedSpeed != null ? seedSpeed : (corridorLength > 15000 ? 28 : 21));
            route.setTotalLengthMeters(Math.max(1.0, corridorLength));
            route.setStopsCount(corridorStops);
            routeEntities.add(route);
            persistedRouteIds.add(routeId);

            double baseSpeedKmh = route.getBaseSpeedKmh();
            for (String direction : new String[]{DIRECTION_OUTBOUND, DIRECTION_INBOUND}) {
                List<TripSeed> corridor = corridors.get(routeId + "|" + direction);
                if (corridor == null) {
                    continue;
                }
                TripSeed representative = corridor.get(0);
                for (TripSeed candidate : corridor) {
                    if (candidate.times.size() > representative.times.size()) {
                        representative = candidate;
                    }
                }

                String originStopName = stopName(stopEntities, representative.times.get(0).stopId);
                String destinationStopName = stopName(stopEntities,
                        representative.times.get(representative.times.size() - 1).stopId);
                String firstDeparture = "07:00:00";
                String lastDeparture = "21:00:00";
                List<Integer> departures = corridorDepartures(corridor);
                if (!departures.isEmpty()) {
                    firstDeparture = formatTime(departures.get(0));
                    lastDeparture = formatTime(departures.get(departures.size() - 1));
                }
                double speedMps = baseSpeedKmh * 1000.0 / 3600.0;
                double cycleMin = speedMps > 0
                        ? (2.0 * route.getTotalLengthMeters() / speedMps) / 60.0 + 2 * 10 : 60;

                RouteDirectionEntity directionRow = new RouteDirectionEntity();
                directionRow.setId(routeId + ":" + direction);
                directionRow.setRouteId(routeId);
                directionRow.setDirection(direction);
                directionRow.setHeadsign(destinationStopName);
                directionRow.setOriginStopName(originStopName);
                directionRow.setDestinationStopName(destinationStopName);
                directionRow.setFirstDeparture(firstDeparture);
                directionRow.setLastDeparture(lastDeparture);
                directionRow.setCycleTimeMin((int) Math.max(1, Math.round(cycleMin)));
                directionRow.setLayoverMin(10);
                directionRow.setStopsCount(representative.times.size());
                directionEntities.add(directionRow);

                double cumulative = 0.0;
                double prevLat = Double.NaN;
                double prevLng = Double.NaN;
                int sequence = 0;
                for (StopTimeSeed time : representative.times) {
                    double[] coords = stopCoords.get(time.stopId);
                    if (!Double.isNaN(prevLat)) {
                        cumulative += haversineMeters(prevLat, prevLng, coords[0], coords[1]);
                    }
                    RouteStopEntity routeStop = new RouteStopEntity();
                    routeStop.setRouteId(routeId);
                    routeStop.setDirection(direction);
                    routeStop.setStopSequence(++sequence);
                    routeStop.setStopId(time.stopId);
                    routeStop.setDistanceAlongRouteMeters(round1(cumulative));
                    routeStopEntities.add(routeStop);
                    prevLat = coords[0];
                    prevLng = coords[1];
                }
            }
        }

        if (routeEntities.isEmpty()) {
            throw new GtfsIngestionException("routes.txt", "feed",
                    "No complete routes (with trips, stop_times, and valid stop coordinates) could be built"
                            + " from this GTFS feed.");
        }
        if (totalRoutesInFeed > routeEntities.size()) {
            warnings.add("Loaded top " + routeEntities.size() + " routes out of " + totalRoutesInFeed
                    + " in the feed to keep real-time simulation crisp.");
        }

        // Trips and stop times for persisted routes only.
        for (TripSeed seed : tripSeeds.values()) {
            if (!persistedRouteIds.contains(seed.routeId)) {
                continue;
            }
            RouteEntity route = routeEntities.stream()
                    .filter(candidate -> candidate.getRouteId().equals(seed.routeId)).findFirst().orElseThrow();
            double speedMps = route.getBaseSpeedKmh() * 1000.0 / 3600.0;

            double cumulative = 0.0;
            double prevLat = Double.NaN;
            double prevLng = Double.NaN;
            int firstSec = SERVICE_BASE_SEC;
            int lastSec = SERVICE_BASE_SEC;
            for (int i = 0; i < seed.times.size(); i++) {
                StopTimeSeed time = seed.times.get(i);
                double[] coords = stopCoords.get(time.stopId);
                if (!Double.isNaN(prevLat)) {
                    cumulative += haversineMeters(prevLat, prevLng, coords[0], coords[1]);
                }
                double distance = time.distanceMeters != null ? time.distanceMeters : cumulative;
                int arrivalSec = parseTimeSec(time.arrival) != null ? parseTimeSec(time.arrival)
                        : parseTimeSec(time.departure) != null ? parseTimeSec(time.departure)
                        : SERVICE_BASE_SEC + (int) Math.round(distance / speedMps) + i * SYNTH_DWELL_SEC;
                if (i == 0) {
                    firstSec = arrivalSec;
                }
                lastSec = arrivalSec;
                GtfsStopTimeEntity stopTime = new GtfsStopTimeEntity();
                stopTime.setTripId(seed.tripId);
                stopTime.setStopSequence(time.sequence);
                stopTime.setStopId(time.stopId);
                stopTime.setArrivalTime(isBlank(time.arrival) ? formatTime(arrivalSec) : time.arrival);
                stopTime.setDepartureTime(isBlank(time.departure) ? formatTime(arrivalSec) : time.departure);
                stopTime.setDistanceMeters(round1(distance));
                stopTimeEntities.add(stopTime);
                prevLat = coords[0];
                prevLng = coords[1];
            }
            String destinationStopName = seed.times.isEmpty() ? ""
                    : stopName(stopEntities, seed.times.get(seed.times.size() - 1).stopId);

            GtfsTripEntity trip = new GtfsTripEntity();
            trip.setTripId(seed.tripId);
            trip.setPlanId(null);
            trip.setRouteId(seed.routeId);
            trip.setDirection(seed.direction);
            trip.setServiceId(seed.serviceId);
            trip.setHeadsign(firstNonBlank(seed.headsign, destinationStopName));
            trip.setDepartureTime(formatTime(firstSec));
            trip.setArrivalTime(formatTime(lastSec));
            trip.setDurationMin((int) Math.max(0, Math.round((lastSec - firstSec) / 60.0)));
            trip.setBlockId(seed.blockId);
            trip.setIsDefaultGtfs(defaultFeed);
            tripEntities.add(trip);
        }

        // Transactional replace: clear previous master data, then persist.
        stopTimeRepository.deleteAllInBatch();
        tripRepository.deleteAllInBatch();
        routeStopRepository.deleteAllInBatch();
        directionRepository.deleteAllInBatch();
        stopRepository.deleteAllInBatch();
        routeRepository.deleteAllInBatch();

        routeRepository.saveAll(routeEntities);
        stopRepository.saveAll(stopEntities);
        directionRepository.saveAll(directionEntities);
        routeStopRepository.saveAll(routeStopEntities);
        tripRepository.saveAll(tripEntities);
        stopTimeRepository.saveAll(stopTimeEntities);

        log.info("GTFS ingestion from '{}' persisted routes={}, directions={}, routeStops={}, stops={},"
                        + " trips={}, stopTimes={}", source, routeEntities.size(), directionEntities.size(),
                routeStopEntities.size(), stopEntities.size(), tripEntities.size(), stopTimeEntities.size());
        return new ImportResult(routeEntities.size(), directionEntities.size(), routeStopEntities.size(),
                stopEntities.size(), tripEntities.size(), stopTimeEntities.size(), List.copyOf(warnings), source);
    }

    // ------------------------------------------------------------ helpers

    private static final class TripSeed {
        String tripId;
        String routeId;
        String direction;
        String serviceId;
        String headsign;
        String blockId;
        Double seedHeadwaySec;
        Double seedBaseSpeedKmh;
        List<StopTimeSeed> times = new ArrayList<>();
    }

    private static final class StopTimeSeed {
        Integer sequence;
        String stopId;
        String arrival;
        String departure;
        Double distanceMeters;
    }

    private Map<String, String> readZipTextEntries(byte[] zipBytes) {
        Map<String, String> files = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.isDirectory()) {
                    continue;
                }
                String base = entry.getName();
                int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
                if (slash >= 0) {
                    base = base.substring(slash + 1);
                }
                if (!base.toLowerCase(Locale.ROOT).endsWith(".txt")) {
                    continue;
                }
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                zip.transferTo(buffer);
                files.putIfAbsent(base.toLowerCase(Locale.ROOT),
                        new String(buffer.toByteArray(), StandardCharsets.UTF_8));
            }
        } catch (IOException | RuntimeException failure) {
            throw new GtfsIngestionException("upload", "zip",
                    "unreadable GTFS zip upload: " + failure.getMessage());
        }
        return files;
    }

    /** RFC-4180-ish CSV parser ported from src/server/gtfsParser.ts. */
    private List<Map<String, String>> parseCsv(String csvText, String file) {
        String cleaned = csvText == null ? "" : csvText.replace("\uFEFF", "");
        List<String> lines = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        boolean inQuotes = false;
        for (int i = 0; i < cleaned.length(); i++) {
            char ch = cleaned.charAt(i);
            if (ch == '"') {
                if (inQuotes && i + 1 < cleaned.length() && cleaned.charAt(i + 1) == '"') {
                    current.append('"');
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if ((ch == '\n' || ch == '\r') && !inQuotes) {
                if (ch == '\r' && i + 1 < cleaned.length() && cleaned.charAt(i + 1) == '\n') {
                    i++;
                }
                if (!current.toString().trim().isEmpty()) {
                    lines.add(current.toString());
                }
                current.setLength(0);
            } else {
                current.append(ch);
            }
        }
        if (!current.toString().trim().isEmpty()) {
            lines.add(current.toString());
        }
        if (lines.size() < 2) {
            throw new GtfsIngestionException(file, "feed", "file is empty or has no header row");
        }
        List<String> headers = splitRow(lines.get(0));
        List<Map<String, String>> rows = new ArrayList<>();
        for (int i = 1; i < lines.size(); i++) {
            List<String> values = splitRow(lines.get(i));
            Map<String, String> record = new LinkedHashMap<>();
            for (int c = 0; c < headers.size(); c++) {
                record.put(headers.get(c), c < values.size() ? values.get(c) : "");
            }
            rows.add(record);
        }
        return rows;
    }

    private List<String> splitRow(String row) {
        List<String> cols = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < row.length(); i++) {
            char ch = row.charAt(i);
            if (ch == '"') {
                if (quoted && i + 1 < row.length() && row.charAt(i + 1) == '"') {
                    field.append('"');
                    i++;
                } else {
                    quoted = !quoted;
                }
            } else if (ch == ',' && !quoted) {
                cols.add(field.toString().trim());
                field.setLength(0);
            } else {
                field.append(ch);
            }
        }
        cols.add(field.toString().trim());
        return cols;
    }

    private int scheduledHeadwaySec(Iterable<TripSeed> trips, String routeId, Double seedHeadway) {
        if (seedHeadway != null) {
            return (int) Math.round(seedHeadway);
        }
        List<Integer> startTimes = new ArrayList<>();
        for (TripSeed seed : trips) {
            if (!seed.routeId.equals(routeId) || seed.times.isEmpty()) {
                continue;
            }
            StopTimeSeed first = seed.times.get(0);
            Integer sec = parseTimeSec(first.departure) != null ? parseTimeSec(first.departure)
                    : parseTimeSec(first.arrival);
            if (sec != null) {
                startTimes.add(sec);
            }
        }
        if (startTimes.size() < 2) {
            return 480;
        }
        startTimes.sort(Integer::compareTo);
        List<Integer> diffs = new ArrayList<>();
        for (int i = 1; i < startTimes.size(); i++) {
            int diff = startTimes.get(i) - startTimes.get(i - 1);
            if (diff >= 120 && diff <= 2400) {
                diffs.add(diff);
            }
        }
        if (diffs.isEmpty()) {
            return 480;
        }
        return (int) Math.round(diffs.stream().mapToInt(Integer::intValue).average().orElse(480));
    }

    private List<Integer> corridorDepartures(List<TripSeed> corridor) {
        List<Integer> departures = new ArrayList<>();
        for (TripSeed seed : corridor) {
            Integer sec = parseTimeSec(seed.times.isEmpty() ? null : seed.times.get(0).departure);
            if (sec == null && !seed.times.isEmpty()) {
                sec = parseTimeSec(seed.times.get(0).arrival);
            }
            if (sec != null) {
                departures.add(sec);
            }
        }
        departures.sort(Integer::compareTo);
        return departures;
    }

    private double cumulativeDistance(Map<String, double[]> stopCoords, List<StopTimeSeed> times) {
        double total = 0.0;
        double prevLat = Double.NaN;
        double prevLng = Double.NaN;
        for (StopTimeSeed time : times) {
            double[] coords = stopCoords.get(time.stopId);
            if (coords == null) {
                continue;
            }
            if (!Double.isNaN(prevLat)) {
                total += haversineMeters(prevLat, prevLng, coords[0], coords[1]);
            }
            prevLat = coords[0];
            prevLng = coords[1];
        }
        return total;
    }

    private String stopName(List<StopEntity> stops, String stopId) {
        for (StopEntity stop : stops) {
            if (stop.getStopId().equals(stopId)) {
                return stop.getStopName();
            }
        }
        return stopId;
    }

    private String mapDirection(String directionId) {
        String raw = trimmed(directionId);
        if (isBlank(raw) || "0".equals(raw)) {
            return DIRECTION_OUTBOUND;
        }
        if ("1".equals(raw)) {
            return DIRECTION_INBOUND;
        }
        return null;
    }

    private String hexColorOrNull(String value) {
        String raw = trimmed(value);
        if (isBlank(raw)) {
            return null;
        }
        String hex = raw.startsWith("#") ? raw.substring(1) : raw;
        return hex.matches("[0-9A-Fa-f]{6}") ? "#" + hex.toUpperCase(Locale.ROOT) : null;
    }

    private double parseCoordinate(String value) {
        if (isBlank(value)) {
            return Double.NaN;
        }
        try {
            return Double.parseDouble(value.trim());
        } catch (NumberFormatException failure) {
            return Double.NaN;
        }
    }

    private Integer parseInteger(String value) {
        if (isBlank(value)) {
            return null;
        }
        try {
            return Integer.valueOf(value.trim());
        } catch (NumberFormatException failure) {
            return null;
        }
    }

    private Integer parseTimeSec(String hhmmss) {
        if (isBlank(hhmmss)) {
            return null;
        }
        String[] parts = hhmmss.trim().split(":");
        if (parts.length != 3) {
            return null;
        }
        try {
            int h = Integer.parseInt(parts[0].trim());
            int m = Integer.parseInt(parts[1].trim());
            int s = Integer.parseInt(parts[2].trim());
            return h * 3600 + m * 60 + s;
        } catch (NumberFormatException failure) {
            return null;
        }
    }

    private String formatTime(int sec) {
        int h = sec / 3600;
        int m = (sec % 3600) / 60;
        int s = sec % 60;
        return String.format(Locale.ROOT, "%02d:%02d:%02d", h, m, s);
    }

    private double haversineMeters(double lat1, double lng1, double lat2, double lng2) {
        double radius = 6371000.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double sinLat = Math.sin(dLat / 2);
        double sinLng = Math.sin(dLng / 2);
        double h = sinLat * sinLat
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2)) * sinLng * sinLng;
        return 2 * radius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }

    private double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }

    private String recordKey(Map<String, String> row, String idColumn, String fallback) {
        String value = trimmed(row.get(idColumn));
        return isBlank(value) ? fallback : value;
    }

    private String raw(String value) {
        return value == null ? "" : value;
    }

    private String trimmed(String value) {
        return value == null ? null : value.trim();
    }

    private boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }

    private String firstNonBlank(String value, String fallback) {
        return isBlank(value) ? fallback : value;
    }

    private String csvField(String value) {
        String safe = value == null ? "" : value;
        if (safe.contains(",") || safe.contains("\"") || safe.contains("\n") || safe.contains("\r")) {
            return "\"" + safe.replace("\"", "\"\"") + "\"";
        }
        return safe;
    }

    private byte[] text(List<String> lines) {
        return String.join("\n", lines).getBytes(StandardCharsets.UTF_8);
    }

    private byte[] zip(Map<String, byte[]> entries) {
        try (ByteArrayOutputStream buffer = new ByteArrayOutputStream();
             ZipOutputStream zip = new ZipOutputStream(buffer)) {
            for (Map.Entry<String, byte[]> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue());
                zip.closeEntry();
            }
            zip.finish();
            return buffer.toByteArray();
        } catch (IOException failure) {
            throw new IllegalStateException("Failed to render GTFS export zip: " + failure.getMessage(), failure);
        }
    }
}

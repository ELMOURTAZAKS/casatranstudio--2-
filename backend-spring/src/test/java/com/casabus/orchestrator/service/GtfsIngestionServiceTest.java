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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Repository-mocked coverage for the Orchestrator-owned GTFS ingestion
 * service (Requirements 10.1–10.5): a valid zip feed populates routes, corridor
 * directions, ordered route stops per direction, stops, trips carrying
 * Direction, and stop times; a malformed record rolls the transaction back
 * with a structured file/record/reason error and zero persisted rows; the
 * Casablanca reset repopulates the bundled seed including both corridor
 * directions; and export renders the persisted rows back into a
 * GTFS-consistent zip (round-trip consistency).
 */
@ExtendWith(MockitoExtension.class)
class GtfsIngestionServiceTest {

    @Mock
    private RouteRepository routeRepository;
    @Mock
    private StopRepository stopRepository;
    @Mock
    private RouteDirectionRepository directionRepository;
    @Mock
    private RouteStopRepository routeStopRepository;
    @Mock
    private GtfsTripRepository tripRepository;
    @Mock
    private GtfsStopTimeRepository stopTimeRepository;

    private GtfsIngestionService service;

    private final List<RouteEntity> savedRoutes = new ArrayList<>();
    private final List<StopEntity> savedStops = new ArrayList<>();
    private final List<RouteDirectionEntity> savedDirections = new ArrayList<>();
    private final List<RouteStopEntity> savedRouteStops = new ArrayList<>();
    private final List<GtfsTripEntity> savedTrips = new ArrayList<>();
    private final List<GtfsStopTimeEntity> savedStopTimes = new ArrayList<>();

    @BeforeEach
    void setUp() {
        service = new GtfsIngestionService(routeRepository, stopRepository, directionRepository,
                routeStopRepository, tripRepository, stopTimeRepository, 20);
        savedRoutes.clear();
        savedStops.clear();
        savedDirections.clear();
        savedRouteStops.clear();
        savedTrips.clear();
        savedStopTimes.clear();
    }

    // ------------------------------------------------------------- fixtures

    private static Map<String, String> validFeed() {
        Map<String, String> files = new LinkedHashMap<>();
        files.put("routes.txt", String.join("\n",
                "route_id,agency_id,route_short_name,route_long_name,route_type,route_color",
                "R1,CASABUS,41,\"Route 41 Downtown\",3,1A73E8"));
        files.put("stops.txt", String.join("\n",
                "stop_id,stop_name,stop_lat,stop_lon",
                "S1,\"Origin Stop\",33.590000,-7.610000",
                "S2,\"Middle Stop\",33.595000,-7.620000",
                "S3,\"Terminal Stop\",33.600000,-7.630000"));
        files.put("trips.txt", String.join("\n",
                "route_id,service_id,trip_id,direction_id,trip_headsign,block_id",
                "R1,WEEKDAY,T_OUT,0,Terminal Stop,BLK-A",
                "R1,WEEKDAY,T_OUT2,0,Terminal Stop,BLK-A2",
                "R1,WEEKDAY,T_IN,1,Origin Stop,BLK-B"));
        files.put("stop_times.txt", String.join("\n",
                "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
                "T_OUT,08:00:00,08:00:10,S1,1",
                "T_OUT,08:05:00,08:05:12,S2,2",
                "T_OUT,08:10:00,08:10:15,S3,3",
                "T_OUT2,08:30:00,08:30:10,S1,1",
                "T_OUT2,08:35:00,08:35:12,S2,2",
                "T_OUT2,08:40:00,08:40:15,S3,3",
                "T_IN,09:00:00,09:00:10,S3,1",
                "T_IN,09:05:00,09:05:12,S2,2",
                "T_IN,09:10:00,09:10:15,S1,3"));
        return files;
    }

    private static byte[] zip(Map<String, String> entries) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(buffer)) {
            for (Map.Entry<String, String> entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
            zip.finish();
        }
        return buffer.toByteArray();
    }

    private static Map<String, String> unzip(byte[] zipBytes) throws IOException {
        Map<String, String> files = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                zip.transferTo(buffer);
                files.put(entry.getName(), new String(buffer.toByteArray(), StandardCharsets.UTF_8));
            }
        }
        return files;
    }

    @SuppressWarnings("unchecked")
    private void capturePersistedWrites() {
        when(routeRepository.saveAll(any(Iterable.class))).thenAnswer(invocation -> {
            ((Iterable<RouteEntity>) invocation.getArgument(0)).forEach(savedRoutes::add);
            return savedRoutes;
        });
        when(stopRepository.saveAll(any(Iterable.class))).thenAnswer(invocation -> {
            ((Iterable<StopEntity>) invocation.getArgument(0)).forEach(savedStops::add);
            return savedStops;
        });
        when(directionRepository.saveAll(any(Iterable.class))).thenAnswer(invocation -> {
            ((Iterable<RouteDirectionEntity>) invocation.getArgument(0)).forEach(savedDirections::add);
            return savedDirections;
        });
        when(routeStopRepository.saveAll(any(Iterable.class))).thenAnswer(invocation -> {
            ((Iterable<RouteStopEntity>) invocation.getArgument(0)).forEach(savedRouteStops::add);
            return savedRouteStops;
        });
        when(tripRepository.saveAll(any(Iterable.class))).thenAnswer(invocation -> {
            ((Iterable<GtfsTripEntity>) invocation.getArgument(0)).forEach(savedTrips::add);
            return savedTrips;
        });
        when(stopTimeRepository.saveAll(any(Iterable.class))).thenAnswer(invocation -> {
            ((Iterable<GtfsStopTimeEntity>) invocation.getArgument(0)).forEach(savedStopTimes::add);
            return savedStopTimes;
        });
    }

    private static List<RouteStopEntity> corridorStops(
            List<RouteStopEntity> rows, String routeId, String direction) {
        List<RouteStopEntity> corridor = new ArrayList<>();
        for (RouteStopEntity row : rows) {
            if (routeId.equals(row.getRouteId()) && direction.equals(row.getDirection())) {
                corridor.add(row);
            }
        }
        corridor.sort((a, b) -> Integer.compare(a.getStopSequence(), b.getStopSequence()));
        return corridor;
    }

    // ------------------------------------------------- successful import path

    @Test
    void importFeedPersistsRoutesDirectionsOrderedStopsDirectionTripsAndStopTimes()
            throws Exception {
        capturePersistedWrites();

        GtfsIngestionService.ImportResult result = service.importFeed(zip(validFeed()));

        assertEquals("gtfs_upload", result.source());
        assertEquals(1, result.routes());
        assertEquals(2, result.directions());
        assertEquals(6, result.routeStops());
        assertEquals(3, result.stops());
        assertEquals(3, result.trips());
        assertEquals(9, result.stopTimes());

        // Transactional replace semantics: master-data tables are cleared first.
        verify(routeRepository).deleteAllInBatch();
        verify(stopRepository).deleteAllInBatch();
        verify(directionRepository).deleteAllInBatch();
        verify(routeStopRepository).deleteAllInBatch();
        verify(tripRepository).deleteAllInBatch();
        verify(stopTimeRepository).deleteAllInBatch();

        // Routes.
        assertEquals(1, savedRoutes.size());
        RouteEntity route = savedRoutes.get(0);
        assertEquals("R1", route.getRouteId());
        assertEquals("41", route.getShortName());
        assertEquals("Route 41 Downtown", route.getLongName());
        assertEquals("#1A73E8", route.getColor());
        assertEquals(Integer.valueOf(3), route.getStopsCount());
        assertNotNull(route.getTotalLengthMeters());
        assertTrue(route.getTotalLengthMeters() > 0);
        // Scheduled headway estimation ported from the GTFS parser: the two
        // outbound trip departures sit 1800 s apart.
        assertEquals(Integer.valueOf(1800), route.getScheduledHeadwaySec());

        // Stops.
        assertEquals(Set.of("S1", "S2", "S3"),
                new LinkedHashSet<>(savedStops.stream().map(StopEntity::getStopId).toList()));
        StopEntity origin = savedStops.stream()
                .filter(stop -> "S1".equals(stop.getStopId())).findFirst().orElseThrow();
        assertEquals("Origin Stop", origin.getStopName());
        assertEquals(33.59, origin.getLat(), 1e-9);

        // Corridor directions.
        assertEquals(Set.of("R1:OUTBOUND", "R1:INBOUND"),
                new LinkedHashSet<>(savedDirections.stream().map(RouteDirectionEntity::getId).toList()));
        RouteDirectionEntity outbound = savedDirections.stream()
                .filter(row -> "R1:OUTBOUND".equals(row.getId())).findFirst().orElseThrow();
        RouteDirectionEntity inbound = savedDirections.stream()
                .filter(row -> "R1:INBOUND".equals(row.getId())).findFirst().orElseThrow();
        assertEquals("R1", outbound.getRouteId());
        assertEquals("OUTBOUND", outbound.getDirection());
        assertEquals("Terminal Stop", outbound.getDestinationStopName());
        assertEquals("Origin Stop", outbound.getOriginStopName());
        assertEquals("Terminal Stop", outbound.getHeadsign());
        assertEquals("08:00:10", outbound.getFirstDeparture());
        assertEquals("08:30:10", outbound.getLastDeparture());
        assertEquals(Integer.valueOf(3), outbound.getStopsCount());
        assertEquals("INBOUND", inbound.getDirection());
        assertEquals("Origin Stop", inbound.getDestinationStopName());

        // Ordered route stops per corridor direction (Requirement 10.2).
        List<RouteStopEntity> outStops = corridorStops(savedRouteStops, "R1", "OUTBOUND");
        List<RouteStopEntity> inStops = corridorStops(savedRouteStops, "R1", "INBOUND");
        assertEquals(3, outStops.size());
        assertEquals(3, inStops.size());
        assertEquals(List.of("S1", "S2", "S3"),
                outStops.stream().map(RouteStopEntity::getStopId).toList());
        assertEquals(List.of(1, 2, 3),
                outStops.stream().map(RouteStopEntity::getStopSequence).toList());
        assertEquals(List.of("S3", "S2", "S1"),
                inStops.stream().map(RouteStopEntity::getStopId).toList());
        assertEquals(List.of(1, 2, 3),
                inStops.stream().map(RouteStopEntity::getStopSequence).toList());
        for (RouteStopEntity row : savedRouteStops) {
            assertNotNull(row.getDistanceAlongRouteMeters());
            assertTrue(row.getDistanceAlongRouteMeters() >= 0);
        }

        // Trips carry Direction mapped from direction_id (0 -> OUTBOUND, 1 -> INBOUND).
        GtfsTripEntity outTrip = savedTrips.stream()
                .filter(trip -> "T_OUT".equals(trip.getTripId())).findFirst().orElseThrow();
        GtfsTripEntity inTrip = savedTrips.stream()
                .filter(trip -> "T_IN".equals(trip.getTripId())).findFirst().orElseThrow();
        assertEquals("R1", outTrip.getRouteId());
        assertEquals("OUTBOUND", outTrip.getDirection());
        assertEquals("Terminal Stop", outTrip.getHeadsign());
        assertEquals("WEEKDAY", outTrip.getServiceId());
        assertEquals("BLK-A", outTrip.getBlockId());
        assertEquals("08:00:00", outTrip.getDepartureTime());
        assertEquals("08:10:00", outTrip.getArrivalTime());
        assertEquals("INBOUND", inTrip.getDirection());
        assertEquals("Origin Stop", inTrip.getHeadsign());
        assertEquals("09:00:00", inTrip.getDepartureTime());
        assertFalse(outTrip.getIsDefaultGtfs());

        // Stop times keep trip anchoring, sequences, and scheduled times.
        List<GtfsStopTimeEntity> outTimes = savedStopTimes.stream()
                .filter(time -> "T_OUT".equals(time.getTripId()))
                .sorted((a, b) -> Integer.compare(a.getStopSequence(), b.getStopSequence()))
                .toList();
        assertEquals(List.of("S1", "S2", "S3"),
                outTimes.stream().map(GtfsStopTimeEntity::getStopId).toList());
        assertEquals(List.of(1, 2, 3),
                outTimes.stream().map(GtfsStopTimeEntity::getStopSequence).toList());
        assertEquals("08:00:00", outTimes.get(0).getArrivalTime());
        assertEquals("08:00:10", outTimes.get(0).getDepartureTime());
        assertEquals("S3", savedStopTimes.stream()
                .filter(time -> "T_IN".equals(time.getTripId())
                        && Integer.valueOf(1).equals(time.getStopSequence()))
                .findFirst().orElseThrow().getStopId());
        for (GtfsStopTimeEntity time : savedStopTimes) {
            assertNotNull(time.getDistanceMeters());
        }
    }

    // -------------------------------------------------- rollback error paths

    @Test
    void malformedStopCoordinateRollsBackWithStructuredPerRecordError() throws Exception {
        Map<String, String> feed = validFeed();
        feed.put("stops.txt", String.join("\n",
                "stop_id,stop_name,stop_lat,stop_lon",
                "S1,\"Origin Stop\",33.590000,-7.610000",
                "S9,\"Broken Stop\",not-a-number,-7.630000"));
        byte[] zipBytes = zip(feed);

        GtfsIngestionException failure = assertThrows(GtfsIngestionException.class,
                () -> service.importFeed(zipBytes));

        assertEquals("stops.txt", failure.getFile());
        assertEquals("S9", failure.getRecordKey());
        assertTrue(failure.getReason().contains("invalid stop coordinates"));
        assertTrue(failure.getMessage().contains("stops.txt"));
        assertTrue(failure.getMessage().contains("S9"));

        // Requirement 10.4: rollback leaves previously persisted rows untouched.
        verify(routeRepository, never()).saveAll(any(Iterable.class));
        verify(stopRepository, never()).saveAll(any(Iterable.class));
        verify(directionRepository, never()).saveAll(any(Iterable.class));
        verify(routeStopRepository, never()).saveAll(any(Iterable.class));
        verify(tripRepository, never()).saveAll(any(Iterable.class));
        verify(stopTimeRepository, never()).saveAll(any(Iterable.class));
        verify(routeRepository, never()).deleteAllInBatch();
        verify(stopRepository, never()).deleteAllInBatch();
    }

    @Test
    void malformedTripDirectionRollsBackWithStructuredPerRecordError() throws Exception {
        Map<String, String> feed = validFeed();
        feed.put("trips.txt", String.join("\n",
                "route_id,service_id,trip_id,direction_id,trip_headsign",
                "R1,WEEKDAY,T_OUT,7,Terminal"));
        byte[] zipBytes = zip(feed);

        GtfsIngestionException failure = assertThrows(GtfsIngestionException.class,
                () -> service.importFeed(zipBytes));

        assertEquals("trips.txt", failure.getFile());
        assertEquals("T_OUT", failure.getRecordKey());
        assertTrue(failure.getReason().contains("invalid direction_id"));

        verify(routeRepository, never()).saveAll(any(Iterable.class));
        verify(stopRepository, never()).saveAll(any(Iterable.class));
        verify(tripRepository, never()).saveAll(any(Iterable.class));
        verify(stopTimeRepository, never()).saveAll(any(Iterable.class));
        verify(tripRepository, never()).deleteAllInBatch();
    }

    @Test
    void feedMissingRequiredFilesIsRejectedWithStructuredError() {
        GtfsIngestionException failure = assertThrows(GtfsIngestionException.class,
                () -> service.importFeed(zip(Map.of("routes.txt", "route_id\nR1"))));

        assertEquals("zip", failure.getFile());
        assertTrue(failure.getReason().contains("routes.txt and stops.txt"));

        verify(routeRepository, never()).saveAll(any(Iterable.class));
        verify(stopRepository, never()).saveAll(any(Iterable.class));
    }

    // --------------------------------------------------------- seed reset

    @Test
    void resetCasablancaRepopulatesBothCorridorDirectionsFromBundledSeed() {
        capturePersistedWrites();

        GtfsIngestionService.ImportResult result = service.resetCasablanca();

        assertEquals("casablanca_seed", result.source());
        assertTrue(result.routes() >= 1);
        assertEquals(savedRoutes.size(), result.routes());
        assertEquals(savedDirections.size(), result.directions());
        assertEquals(savedRouteStops.size(), result.routeStops());
        assertEquals(savedTrips.size(), result.trips());
        assertEquals(savedStopTimes.size(), result.stopTimes());

        verify(routeRepository).deleteAllInBatch();
        verify(tripRepository).deleteAllInBatch();

        assertTrue(savedRoutes.stream().anyMatch(route -> "CAS_L05".equals(route.getRouteId())));
        assertTrue(savedDirections.stream()
                .anyMatch(row -> "CAS_L05:OUTBOUND".equals(row.getId())));
        assertTrue(savedDirections.stream()
                .anyMatch(row -> "CAS_L05:INBOUND".equals(row.getId())));

        StopEntity seedStop = savedStops.stream()
                .filter(stop -> "L05_S01".equals(stop.getStopId())).findFirst().orElseThrow();
        assertEquals("Gare Casa-Port", seedStop.getStopName());
        assertEquals(Boolean.TRUE, seedStop.getIsControlPoint());

        List<RouteStopEntity> outbound = corridorStops(savedRouteStops, "CAS_L05", "OUTBOUND");
        List<RouteStopEntity> inbound = corridorStops(savedRouteStops, "CAS_L05", "INBOUND");
        assertFalse(outbound.isEmpty());
        assertEquals(outbound.size(), inbound.size());
        assertEquals("L05_S01", outbound.get(0).getStopId());
        assertEquals("L05_S09", outbound.get(outbound.size() - 1).getStopId());
        assertEquals("L05_S09", inbound.get(0).getStopId());
        assertEquals("L05_S01", inbound.get(inbound.size() - 1).getStopId());

        GtfsTripEntity outTrip = savedTrips.stream()
                .filter(trip -> "TRIP_CAS_L05_OUT".equals(trip.getTripId())).findFirst().orElseThrow();
        GtfsTripEntity inTrip = savedTrips.stream()
                .filter(trip -> "TRIP_CAS_L05_IN".equals(trip.getTripId())).findFirst().orElseThrow();
        assertEquals("OUTBOUND", outTrip.getDirection());
        assertEquals("INBOUND", inTrip.getDirection());
        assertEquals(Boolean.TRUE, outTrip.getIsDefaultGtfs());
        assertEquals(Boolean.TRUE, inTrip.getIsDefaultGtfs());
        assertTrue(savedStopTimes.stream()
                .anyMatch(time -> "TRIP_CAS_L05_OUT".equals(time.getTripId())
                        && Integer.valueOf(1).equals(time.getStopSequence())));
    }

    // ------------------------------------------------------ export round-trip

    @Test
    void exportRendersPersistedRowsBackIntoGtfsConsistentZip() throws Exception {
        capturePersistedWrites();
        service.importFeed(zip(validFeed()));

        when(routeRepository.findAll()).thenReturn(savedRoutes);
        when(stopRepository.findAll()).thenReturn(savedStops);
        when(tripRepository.findAll()).thenReturn(savedTrips);
        when(stopTimeRepository.findAll()).thenReturn(savedStopTimes);

        Map<String, String> exported = unzip(service.exportZip());

        assertEquals(Set.of("routes.txt", "stops.txt", "trips.txt", "stop_times.txt"),
                exported.keySet());
        assertTrue(exported.get("routes.txt").startsWith("route_id,"));
        assertTrue(exported.get("routes.txt").contains("R1,CASATRAN,41,"));
        assertTrue(exported.get("routes.txt").contains("1A73E8"));
        assertTrue(exported.get("stops.txt").startsWith("stop_id,stop_name,stop_lat,stop_lon"));
        assertTrue(exported.get("stops.txt").contains("S1,Origin Stop,33.590000"));
        assertTrue(exported.get("stops.txt").contains("S3,Terminal Stop"));
        assertTrue(exported.get("trips.txt").startsWith(
                "route_id,service_id,trip_id,direction_id,trip_headsign,block_id"));
        assertTrue(exported.get("trips.txt").contains("R1,WEEKDAY,T_OUT,0"));
        assertTrue(exported.get("trips.txt").contains("R1,WEEKDAY,T_IN,1"));
        assertTrue(exported.get("stop_times.txt").startsWith(
                "trip_id,arrival_time,departure_time,stop_id,stop_sequence"));
        assertTrue(exported.get("stop_times.txt").contains("T_OUT,08:00:00,08:00:10,S1,1"));
        assertTrue(exported.get("stop_times.txt").contains("T_IN,09:10:00,09:10:15,S1,3"));
    }

    @Test
    void exportOfEmptyStoreRendersHeaderOnlyGtfsFiles() throws Exception {
        when(routeRepository.findAll()).thenReturn(List.of());
        when(stopRepository.findAll()).thenReturn(List.of());
        when(tripRepository.findAll()).thenReturn(List.of());
        when(stopTimeRepository.findAll()).thenReturn(List.of());

        Map<String, String> exported = unzip(service.exportZip());

        assertEquals(Set.of("routes.txt", "stops.txt", "trips.txt", "stop_times.txt"),
                exported.keySet());
        for (String file : exported.values()) {
            assertEquals(1, file.split("\n").length);
            assertFalse(file.isBlank());
        }
    }
}

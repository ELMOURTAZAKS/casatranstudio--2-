package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.DepotEntity;
import com.casabus.orchestrator.repository.jpa.DepotRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Feature: ui-ux-hardening, depot seeding coverage.
 *
 * Validates: Requirements 4.6
 *
 * Requirement 4.6: an empty depots table gains the Casablanca depot master
 * rows at startup, while a non-empty table is left untouched so
 * operator-managed depot data is never overwritten.
 */
@ExtendWith(MockitoExtension.class)
class DepotSeedingServiceTest {

    @Mock
    private DepotRepository depotRepository;

    @Test
    void emptyRepositoryIsSeededWithTheCasablancaDepotMasterRows() throws Exception {
        when(depotRepository.count()).thenReturn(0L);
        when(depotRepository.saveAll(any())).thenAnswer(inv -> inv.getArgument(0));

        new DepotSeedingService(depotRepository).run(null);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<DepotEntity>> captor =
                ArgumentCaptor.forClass((Class<List<DepotEntity>>) (Class<?>) List.class);
        verify(depotRepository).saveAll(captor.capture());
        List<DepotEntity> seeded = captor.getValue();
        assertEquals(4, seeded.size());

        assertEquals("DEPOT_HAY_HASSANI", seeded.get(0).getDepotId());
        assertEquals("Dépôt Hay Hassani", seeded.get(0).getName());
        assertEquals(33.5588, seeded.get(0).getLat(), 1e-4);
        assertEquals(-7.6698, seeded.get(0).getLng(), 1e-4);
        assertEquals(180, seeded.get(0).getCapacity());

        assertEquals("DEPOT_AIN_SEBAA", seeded.get(1).getDepotId());
        assertEquals("Dépôt Aïn Sebaâ", seeded.get(1).getName());
        assertEquals(33.6102, seeded.get(1).getLat(), 1e-4);
        assertEquals(-7.5285, seeded.get(1).getLng(), 1e-4);
        assertEquals(220, seeded.get(1).getCapacity());

        assertEquals("DEPOT_OULED_ZIANE", seeded.get(2).getDepotId());
        assertEquals("Dépôt Ouled Ziane", seeded.get(2).getName());
        assertEquals(33.5706, seeded.get(2).getLat(), 1e-4);
        assertEquals(-7.5903, seeded.get(2).getLng(), 1e-4);
        assertEquals(150, seeded.get(2).getCapacity());

        assertEquals("DEPOT_LISSASFA", seeded.get(3).getDepotId());
        assertEquals("Dépôt Lissasfa / Dar Bouazza", seeded.get(3).getName());
        assertEquals(33.5244, seeded.get(3).getLat(), 1e-4);
        assertEquals(-7.6949, seeded.get(3).getLng(), 1e-4);
        assertEquals(130, seeded.get(3).getCapacity());
    }

    @Test
    void populatedRepositoryIsLeftUntouchedByTheRunner() throws Exception {
        when(depotRepository.count()).thenReturn(4L);

        new DepotSeedingService(depotRepository).run(null);

        verify(depotRepository).count();
        verify(depotRepository, never()).saveAll(any());
    }
}

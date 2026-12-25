/**
 * Tests for TraCI-related behavior in BusNetworkSimulator.
 *
 * Covers:
 *   - Property 6: TraCI connect/disconnect restores INTERNAL_PHYSICS mode (Requirements 5.3)
 *   - Property 7: EXTERNAL_TRACI mode prevents internal kinematics from moving buses (Requirements 5.7)
 *   - Property 4: applyHold in EXTERNAL_TRACI mode always enqueues traci:hold (Requirements 4.1)
 *   - Requirement 4.3: applyCorridorIncident enqueues traci:corridorIncident
 *
 * Task 5.1 — setup file for simulator TraCI command propagation tests.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { assert as fcAssert, property, string, double, integer } from 'fast-check';
import { BusNetworkSimulator } from '../simulator.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return a fresh simulator. Construction loads the full Casablanca fleet. */
function makeSimulator(): BusNetworkSimulator {
  return new BusNetworkSimulator();
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('BusNetworkSimulator — TraCI integration', () => {
  let sim: BusNetworkSimulator;

  beforeEach(() => {
    sim = makeSimulator();
  });

  // -------------------------------------------------------------------------
  // Test 3: TraCI connect/disconnect restores INTERNAL_PHYSICS mode
  // -------------------------------------------------------------------------
  describe('onTraciConnected / onTraciDisconnected mode transitions', () => {
    it('starts in INTERNAL_PHYSICS mode', () => {
      const snapshot = sim.getSnapshot();
      expect(snapshot.config.sourceMode).toBe('INTERNAL_PHYSICS');
    });

    it('switches to EXTERNAL_TRACI on connect', () => {
      sim.onTraciConnected('test-client:1234');
      expect(sim.getSnapshot().config.sourceMode).toBe('EXTERNAL_TRACI');
    });

    it('restores INTERNAL_PHYSICS after disconnect', () => {
      sim.onTraciConnected('test-client:1234');
      sim.onTraciDisconnected();
      expect(sim.getSnapshot().config.sourceMode).toBe('INTERNAL_PHYSICS');
    });

    it('sets traciStatus.connected=false after disconnect', () => {
      sim.onTraciConnected('test-client:1234');
      sim.onTraciDisconnected();
      expect(sim.getSnapshot().traciStatus.connected).toBe(false);
    });

    it('sets traciStatus.connected=true after connect', () => {
      sim.onTraciConnected('test-client:1234');
      expect(sim.getSnapshot().traciStatus.connected).toBe(true);
    });

    /**
     * Property 6 — Validates: Requirements 5.3
     *
     * For any client address string, calling onTraciConnected() then
     * onTraciDisconnected() must restore sourceMode to INTERNAL_PHYSICS and
     * traciStatus.connected to false.
     *
     * We reuse a single simulator instance and reset it between runs to avoid
     * paying the full fleet-initialization cost (≈1 s) on every fast-check iteration.
     */
    it('Property 6: connect→disconnect always restores INTERNAL_PHYSICS for any client address', () => {
      // One simulator, reused across all fast-check iterations (construction is expensive).
      const s = makeSimulator();
      fcAssert(
        property(
          string({ minLength: 1, maxLength: 64 }),
          (clientAddr) => {
            s.onTraciConnected(clientAddr);
            s.onTraciDisconnected();
            const snap = s.getSnapshot();
            expect(snap.config.sourceMode).toBe('INTERNAL_PHYSICS');
            expect(snap.traciStatus.connected).toBe(false);
          }
        )
      );
    });
  });

  // -------------------------------------------------------------------------
  // Test 4: step() in EXTERNAL_TRACI mode must not advance positions via physics
  // -------------------------------------------------------------------------
  describe('step() in EXTERNAL_TRACI mode', () => {
    it('does not change bus distanceAlongRouteMeters when TraCI is connected', () => {
      sim.onTraciConnected('test-client:1234');

      const before = sim
        .getSnapshot()
        .buses.map((b) => ({ busId: b.busId, dist: b.distanceAlongRouteMeters }));

      // Step without calling ingestTraciFrame — positions must not change.
      sim.step(1.0);

      const after = sim
        .getSnapshot()
        .buses.map((b) => ({ busId: b.busId, dist: b.distanceAlongRouteMeters }));

      for (const a of after) {
        const b = before.find((x) => x.busId === a.busId);
        expect(b).toBeDefined();
        expect(a.dist).toBe(b!.dist);
      }
    });

    it('does not change bus lat/lng when TraCI is connected and step() is called', () => {
      sim.onTraciConnected('test-client:1234');

      const before = sim
        .getSnapshot()
        .buses.map((b) => ({ busId: b.busId, lat: b.lat, lng: b.lng }));

      sim.step(1.0);

      const after = sim
        .getSnapshot()
        .buses.map((b) => ({ busId: b.busId, lat: b.lat, lng: b.lng }));

      for (const a of after) {
        const b = before.find((x) => x.busId === a.busId);
        expect(b).toBeDefined();
        expect(a.lat).toBe(b!.lat);
        expect(a.lng).toBe(b!.lng);
      }
    });

    /**
     * Property 7 — Validates: Requirements 5.7
     *
     * For any step delta in EXTERNAL_TRACI mode with connected TraCI, calling
     * step() must not change any bus's distanceAlongRouteMeters, lat, or lng
     * unless ingestTraciFrame() has been called between the two observations.
     *
     * We reuse a single simulator instance (connected) across iterations.
     */
    it('Property 7: step() never moves buses in EXTERNAL_TRACI mode for any delta', () => {
      const s = makeSimulator();
      s.onTraciConnected('test-client:4321');

      fcAssert(
        property(
          double({ min: 0.1, max: 5.0, noNaN: true }),
          (delta) => {
            const before = s
              .getSnapshot()
              .buses.map((b) => ({
                busId: b.busId,
                dist: b.distanceAlongRouteMeters,
                lat: b.lat,
                lng: b.lng,
              }));

            s.step(delta);

            const after = s
              .getSnapshot()
              .buses.map((b) => ({
                busId: b.busId,
                dist: b.distanceAlongRouteMeters,
                lat: b.lat,
                lng: b.lng,
              }));

            for (const a of after) {
              const b = before.find((x) => x.busId === a.busId);
              expect(b).toBeDefined();
              expect(a.dist).toBe(b!.dist);
              expect(a.lat).toBe(b!.lat);
              expect(a.lng).toBe(b!.lng);
            }
          }
        )
      );
    });
  });

  // -------------------------------------------------------------------------
  // Test 5: applyHold in EXTERNAL_TRACI enqueues traci:hold command
  // -------------------------------------------------------------------------
  describe('applyHold in EXTERNAL_TRACI mode', () => {
    it('enqueues a traci:hold command for the target bus', () => {
      sim.onTraciConnected('test-client:1234');
      // Drain commands enqueued by onTraciConnected/reset before our assertion.
      sim.getPendingTraciCommands();

      const { buses } = sim.getSnapshot();
      expect(buses.length).toBeGreaterThan(0);
      const bus = buses[0];

      sim.applyHold(bus.busId, 30, 'MANUAL', 'unit test');

      const cmds = sim.getPendingTraciCommands();
      const holdCmd = cmds.find(
        (c) => c.type === 'traci:hold' && 'busId' in c && c.busId === bus.busId
      );
      expect(holdCmd).toBeDefined();
      expect(holdCmd!.type).toBe('traci:hold');
    });

    it('traci:hold command carries the correct holdSec', () => {
      sim.onTraciConnected('test-client:1234');
      sim.getPendingTraciCommands();

      const bus = sim.getSnapshot().buses[0];
      sim.applyHold(bus.busId, 60, 'MANUAL', 'unit test');

      const cmds = sim.getPendingTraciCommands();
      const holdCmd = cmds.find(
        (c) => c.type === 'traci:hold' && 'busId' in c && c.busId === bus.busId
      );
      expect(holdCmd).toBeDefined();
      // holdSec is clamped by applyHold to [10, maxHoldSec=90]
      if (holdCmd && holdCmd.type === 'traci:hold') {
        expect(holdCmd.holdSec).toBe(60);
        expect(holdCmd.fleetCode).toBe(bus.fleetCode);
      }
    });

    it('traci:hold command carries the correct fleetCode', () => {
      sim.onTraciConnected('test-client:1234');
      sim.getPendingTraciCommands();

      const bus = sim.getSnapshot().buses[1] ?? sim.getSnapshot().buses[0];
      sim.applyHold(bus.busId, 45, 'MANUAL', 'fleet code check');

      const cmds = sim.getPendingTraciCommands();
      const holdCmd = cmds.find(
        (c) => c.type === 'traci:hold' && 'fleetCode' in c && c.fleetCode === bus.fleetCode
      );
      expect(holdCmd).toBeDefined();
    });

    it('does NOT enqueue traci:hold when in INTERNAL_PHYSICS mode (not connected)', () => {
      // Simulator starts in INTERNAL_PHYSICS and traciStatus.connected=false
      sim.getPendingTraciCommands(); // drain constructor commands

      const bus = sim.getSnapshot().buses[0];
      sim.applyHold(bus.busId, 30, 'MANUAL', 'internal mode');

      const cmds = sim.getPendingTraciCommands();
      const holdCmd = cmds.find((c) => c.type === 'traci:hold');
      // No traci:hold should be enqueued when disconnected/INTERNAL_PHYSICS
      expect(holdCmd).toBeUndefined();
    });

    /**
     * Property 4 — Validates: Requirements 4.1
     *
     * For any bus from the simulator fleet and any holdSec in [10, 90],
     * calling applyHold() while in EXTERNAL_TRACI mode must result in
     * getPendingTraciCommands() returning at least one traci:hold command
     * whose fleetCode matches the target bus.
     *
     * We reuse a single simulator instance (connected) across iterations.
     */
    it('Property 4: applyHold in EXTERNAL_TRACI always enqueues traci:hold for any holdSec', () => {
      const s = makeSimulator();
      s.onTraciConnected('test');

      fcAssert(
        property(
          integer({ min: 10, max: 90 }),
          integer({ min: 0, max: 3 }),
          (holdSec, busIndex) => {
            s.getPendingTraciCommands(); // drain before each iteration

            const buses = s.getSnapshot().buses;
            const bus = buses[busIndex % buses.length];

            s.applyHold(bus.busId, holdSec, 'MANUAL', 'property test');

            const cmds = s.getPendingTraciCommands();
            const holdCmd = cmds.find(
              (c) => c.type === 'traci:hold' && 'fleetCode' in c && c.fleetCode === bus.fleetCode
            );
            expect(holdCmd).toBeDefined();
          }
        )
      );
    });
  });

  // -------------------------------------------------------------------------
  // Test 6: applyCorridorIncident enqueues traci:corridorIncident
  // -------------------------------------------------------------------------
  describe('applyCorridorIncident in EXTERNAL_TRACI mode', () => {
    it('enqueues a traci:corridorIncident command', () => {
      sim.onTraciConnected('test-client:1234');
      sim.getPendingTraciCommands(); // drain

      const route = sim.getRoutes()[0];
      sim.applyCorridorIncident('INC-001', ['E_L05_S01_S02'], 0.4, [route.routeId]);

      const cmds = sim.getPendingTraciCommands();
      const incidentCmd = cmds.find((c) => c.type === 'traci:corridorIncident');
      expect(incidentCmd).toBeDefined();
    });

    it('traci:corridorIncident carries the correct incidentId and edgeIds', () => {
      sim.onTraciConnected('test-client:1234');
      sim.getPendingTraciCommands();

      const route = sim.getRoutes()[0];
      const edgeIds = ['E_L05_S01_S02', 'E_L05_S02_S03'];
      sim.applyCorridorIncident('INC-002', edgeIds, 0.35, [route.routeId]);

      const cmds = sim.getPendingTraciCommands();
      const incidentCmd = cmds.find(
        (c) => c.type === 'traci:corridorIncident' && 'incidentId' in c && c.incidentId === 'INC-002'
      );
      expect(incidentCmd).toBeDefined();
      if (incidentCmd && incidentCmd.type === 'traci:corridorIncident') {
        expect(incidentCmd.edgeIds).toEqual(edgeIds);
        expect(incidentCmd.speedScale).toBe(0.35);
      }
    });

    it('resolveCorridorIncident enqueues a traci:resolveIncident command', () => {
      sim.onTraciConnected('test-client:1234');
      sim.getPendingTraciCommands();

      const route = sim.getRoutes()[0];
      sim.applyCorridorIncident('INC-003', ['E_L05_S01_S02'], 0.5, [route.routeId]);
      sim.resolveCorridorIncident('INC-003');

      const cmds = sim.getPendingTraciCommands();
      const resolveCmd = cmds.find(
        (c) => c.type === 'traci:resolveIncident' && 'incidentId' in c && c.incidentId === 'INC-003'
      );
      expect(resolveCmd).toBeDefined();
    });

    it('apply-then-resolve enqueues both traci:corridorIncident and traci:resolveIncident', () => {
      sim.onTraciConnected('test-client:1234');
      sim.getPendingTraciCommands();

      const route = sim.getRoutes()[0];
      sim.applyCorridorIncident('INC-BOTH', ['E_L05_S01_S02'], 0.4, [route.routeId]);
      sim.resolveCorridorIncident('INC-BOTH');

      const cmds = sim.getPendingTraciCommands();
      expect(cmds.some((c) => c.type === 'traci:corridorIncident')).toBe(true);
      expect(cmds.some((c) => c.type === 'traci:resolveIncident')).toBe(true);
    });
  });
});

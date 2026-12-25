/**
 * Canonical `/api/v1` endpoint contract matrix — shared fixture (task 1.1).
 *
 * Single source of truth for contract tests (task 8.1), the frontend CI
 * non-v1 API-string guard (task 1.3), and Nginx routing verification
 * (task 1.4). Derived from the authoritative contract table in
 * `.kiro/specs/casatran-architecture/design.md` ("Canonical `/api/v1`
 * Contract (Orchestrator-owned)") and Requirements 1.1, 1.4, 1.5.
 *
 * This module is data only. It must not import application code and it must
 * stay JSON-serializable so both TypeScript tooling and language-agnostic
 * contract harnesses can consume it (`contractToJson()`).
 */

export const API_V1_PREFIX = '/api/v1';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** RBAC personas enforced by the Orchestrator (Requirement 2.x). */
export type ContractRole = 'ADMIN' | 'PLANNER' | 'DISPATCHER';

/**
 * Endpoint guard:
 * - 'PUBLIC'         : no bearer token required
 * - 'AUTHENTICATED'  : any verified Firebase ID token (any of the three roles)
 * - role array       : any-of list; the caller's resolved role must be a member
 */
export type GuardSpec = 'PUBLIC' | 'AUTHENTICATED' | readonly ContractRole[];

/* ---------------------------------------------------------------------------
 * Response shape descriptors — field names and types only, no fabricated
 * values. Optional fields carry a trailing '?' in the field name; nullable
 * scalars are expressed as 'type|null'.
 * ------------------------------------------------------------------------- */

export type ScalarFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'string|null'
  | 'number|null'
  | 'boolean|null';

export interface ObjectShape {
  readonly kind: 'object';
  readonly fields: Readonly<Record<string, FieldSpec>>;
}

export interface ArrayShape {
  readonly kind: 'array';
  readonly items: FieldSpec;
}

export type FieldSpec = ScalarFieldType | ObjectShape | ArrayShape;

export type ResponseShape = ObjectShape | ArrayShape;

export interface BinaryResponseShape {
  readonly kind: 'binary';
  readonly contentType: string;
}

export const obj = (fields: Record<string, FieldSpec>): ObjectShape => ({
  kind: 'object',
  fields,
});

export const arr = (items: FieldSpec): ArrayShape => ({ kind: 'array', items });

export const bin = (contentType: string): BinaryResponseShape => ({
  kind: 'binary',
  contentType,
});

export interface ApiV1EndpointSpec {
  /** Stable capability slug used by test suites and coverage checks. */
  readonly id: string;
  readonly path: string;
  readonly method: HttpMethod;
  readonly guard: GuardSpec;
  /** Happy-path status code. */
  readonly expectedStatus: number;
  /** Response shape fixture (field names/types only). */
  readonly responseShape: ResponseShape | BinaryResponseShape;
  /** True when the JSON body must carry Engine Provenance (Requirement 11.x). */
  readonly engineProvenance?: boolean;
  /** True when the JSON body must identify its training data source. */
  readonly trainingSourceProvenance?: boolean;
  /** Requirement anchors validated by contract tests for this endpoint. */
  readonly requirements: readonly string[];
  /** Free-form implementation notes (guards nuance, backend path, etc.). */
  readonly notes?: string;
}

/* ---------------------------------------------------------------------------
 * Reusable shape fragments
 * ------------------------------------------------------------------------- */

const userShape = obj({
  uid: 'string',
  email: 'string',
  role: 'string',
});

const permissionsShape = obj({
  canOperateLiveSim: 'boolean',
  canDraftOrPublishPlan: 'boolean',
  canManageFleet: 'boolean',
  canManageUsers: 'boolean',
  canAuditCompliance: 'boolean',
});

const busShape = obj({
  busId: 'string',
  fleetCode: 'string',
  routeId: 'string|null',
  status: 'string',
  depotId: 'string|null',
  capacity: 'number',
});

const simulationSnapshotShape = obj({
  config: obj({
    running: 'boolean',
    speedMultiplier: 'number',
    simTimeSec: 'number',
    holdingPolicy: 'string',
    sourceMode: 'string',
  }),
  routes: arr(obj({ routeId: 'string', shortName: 'string', scheduledHeadwaySec: 'number' })),
  buses: arr(
    obj({
      busId: 'string',
      fleetCode: 'string',
      routeId: 'string',
      direction: 'string',
      speedKmh: 'number',
      bunchingStatus: 'string',
      distanceAlongRouteMeters: 'number',
      passengerLoad: 'number',
      predictions: obj({
        segmentEtaSec: 'number|null',
        terminalEtaSec: 'number|null',
      }),
    })
  ),
  kpis: obj({
    totalBuses: 'number',
    bunchedPairsCount: 'number',
    headwayCV: 'number',
  }),
  routePerformance: arr(
    obj({
      routeId: 'string',
      bunchedCount: 'number',
      holdingCount: 'number',
      headwayCV: 'number',
    })
  ),
  holdingEvents: arr(
    obj({
      id: 'string',
      busId: 'string',
      stopName: 'string',
      holdDurationSec: 'number',
      mode: 'string',
    })
  ),
  traciStatus: obj({ connected: 'boolean', sumoStep: 'number' }),
  mlDiagnostics: obj({
    engine: 'string',
    trainingSource: 'string',
    nextStopMaeSec: 'number|null',
    terminusMaeSec: 'number|null',
  }),
  /** Per-corridor plan-progress KPIs broadcast alongside the snapshot (Requirement 7.1). */
  corridorKpis: arr(
    obj({
      routeId: 'string',
      direction: 'string',
      headwayRegularityPct: 'number',
      bunchedPairCount: 'number',
      activeHolds: 'number',
      segmentEtaAvailable: 'boolean',
      terminalEtaAvailable: 'boolean',
    })
  ),
});

const telemetryFrameShape = obj({
  busId: 'string',
  simTimeSec: 'number',
  lat: 'number',
  lng: 'number',
  speedKmh: 'number',
  direction: 'string',
  corridorKey: 'string',
});

const planningSuggestionShape = obj({
  status: 'string',
  solver: 'string',
  route_id: 'string',
  suggested_headway_sec: 'number',
  suggested_headway_min: 'number',
  suggested_layover_min: 'number',
  suggested_fleet_count: 'number',
  suggested_blocks_count: 'number',
  round_trip_cycle_min: 'number',
  utilization_pct: 'number',
  rationale: 'string',
  data_source: 'string',
});

const planRecordShape = obj({
  planId: 'string',
  routeId: 'string',
  version: 'number',
  status: 'string',
  scheduledHeadwaySec: 'number',
  layoverMin: 'number',
  serviceStart: 'string',
  serviceEnd: 'string',
  targetFleetCount: 'number',
});

const planWorkflowResultShape = obj({
  ok: 'boolean',
  plan: planRecordShape,
  blocks: arr(
    obj({
      blockId: 'string',
      busId: 'string|null',
      tripsCount: 'number',
    })
  ),
  violations: arr(obj({ code: 'string', message: 'string' })),
});

const mlStatusShape = obj({
  ok: 'boolean',
  engine: 'string',
  trainingSource: 'string',
  sourceKind: 'string',
  modelMeta: obj({
    etaTrees: 'number',
    bunchTrees: 'number',
    maxDepth: 'number',
    trainingSamples: 'number',
  }),
  mongodb: obj({
    configured: 'boolean',
    connected: 'boolean',
  }),
});

/* ---------------------------------------------------------------------------
 * Canonical endpoint matrix (design.md contract table)
 * ------------------------------------------------------------------------- */

export const API_V1_ENDPOINTS: readonly ApiV1EndpointSpec[] = [
  {
    id: 'health',
    path: '/api/v1/health',
    method: 'GET',
    guard: 'PUBLIC',
    expectedStatus: 200,
    responseShape: obj({ status: 'string', service: 'string' }),
    requirements: ['1.1', '1.4'],
    notes: 'Served locally by the Orchestrator; no ML Service dependency.',
  },
  {
    id: 'client-config',
    path: '/api/v1/client-config',
    method: 'GET',
    guard: 'PUBLIC',
    expectedStatus: 200,
    responseShape: obj({
      apiVersion: 'string',
      wsPath: 'string',
      simulatorScopedPaths: arr('string'),
      degraded: 'boolean',
    }),
    requirements: ['1.1', '1.4', '12.3'],
    notes: 'Reports Preview Runtime degradation honestly (Requirement 12.3).',
  },
  {
    id: 'auth-me',
    path: '/api/v1/auth/me',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: obj({ user: userShape, permissions: permissionsShape }),
    requirements: ['1.4', '2.6'],
  },
  {
    id: 'admin-users-list',
    path: '/api/v1/admin/users',
    method: 'GET',
    guard: ['ADMIN'],
    expectedStatus: 200,
    responseShape: arr(
      obj({ uid: 'string', email: 'string', role: 'string', 'assignedDepotId?': 'string|null' })
    ),
    requirements: ['1.4', '2.6'],
  },
  {
    id: 'admin-user-role-update',
    path: '/api/v1/admin/users/{uid}/role',
    method: 'PATCH',
    guard: ['ADMIN'],
    expectedStatus: 200,
    responseShape: obj({
      ok: 'boolean',
      user: obj({
        uid: 'string',
        email: 'string',
        role: 'string',
        'assignedDepotId?': 'string|null',
      }),
    }),
    requirements: ['1.4', '2.6'],
    notes: 'Authorized mutations and denials write operator_action_logs (Requirement 2.5).',
  },
  {
    id: 'depots-list',
    path: '/api/v1/depots',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({ depotId: 'string', name: 'string', lat: 'number', lng: 'number', capacity: 'number' })
    ),
    requirements: ['1.4'],
  },
  {
    id: 'fleet-buses-list',
    path: '/api/v1/fleet/buses',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        busId: 'string',
        fleetCode: 'string',
        routeId: 'string|null',
        status: 'string',
        depotId: 'string|null',
        capacity: 'number',
        'liveSpeedKmh?': 'number|null',
        'liveBunchingStatus?': 'string|null',
      })
    ),
    requirements: ['1.4'],
  },
  {
    id: 'fleet-bus-detail',
    path: '/api/v1/fleet/buses/{busId}',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: obj({
      bus: busShape,
      history: arr(obj({ changedAt: 'string', fromStatus: 'string', toStatus: 'string' })),
      'live?': obj({ speedKmh: 'number', bunchingStatus: 'string', nextStopName: 'string' }),
    }),
    requirements: ['1.4'],
  },
  {
    id: 'fleet-bus-history',
    path: '/api/v1/fleet/history/{busId}',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        changedAt: 'string',
        fromStatus: 'string',
        toStatus: 'string',
        'changedByUid?': 'string|null',
      })
    ),
    requirements: ['1.4', '7.3'],
  },
  {
    id: 'fleet-bus-create',
    path: '/api/v1/fleet/buses',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 201,
    responseShape: obj({ ok: 'boolean', bus: busShape }),
    requirements: ['1.4'],
    notes: 'Audited mutation (Requirement 2.5).',
  },
  {
    id: 'fleet-bus-assign',
    path: '/api/v1/fleet/assign',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({ ok: 'boolean', bus: busShape }),
    requirements: ['1.4'],
    notes: 'Writes bus_assignment_history; audited mutation.',
  },
  {
    id: 'planning-routes-list',
    path: '/api/v1/planning/routes',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        routeId: 'string',
        shortName: 'string',
        longName: 'string',
        color: 'string',
        directions: arr(
          obj({
            direction: 'string',
            headsign: 'string',
            stopsCount: 'number',
          })
        ),
        'plan?': planRecordShape,
        'draftPlan?': planRecordShape,
      })
    ),
    requirements: ['1.4'],
  },
  {
    id: 'planning-route-detail',
    path: '/api/v1/planning/routes/{routeId}',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: obj({
      routeId: 'string',
      shortName: 'string',
      direction: 'string',
      stops: arr(
        obj({
          stopId: 'string',
          stopName: 'string',
          sequence: 'number',
          distanceAlongRouteMeters: 'number',
        })
      ),
      trips: arr(obj({ tripId: 'string', direction: 'string', departureTime: 'string' })),
      'plan?': planRecordShape,
    }),
    requirements: ['1.4'],
  },
  {
    id: 'planning-trip-stop-times',
    path: '/api/v1/planning/trips/{tripId}/stop-times',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        tripId: 'string',
        stopSequence: 'number',
        stopId: 'string',
        arrivalTime: 'string',
        departureTime: 'string',
      })
    ),
    requirements: ['1.4'],
  },
  {
    id: 'planning-plan-draft',
    path: '/api/v1/planning/routes/{routeId}/draft',
    method: 'POST',
    guard: ['ADMIN', 'PLANNER'],
    expectedStatus: 200,
    responseShape: obj({ ok: 'boolean', plan: planRecordShape }),
    requirements: ['1.4', '8.5'],
    notes: 'Creates/updates a DRAFT dispatch plan; audited mutation.',
  },
  {
    id: 'planning-plan-validate',
    path: '/api/v1/planning/plans/{planId}/validate',
    method: 'POST',
    guard: ['ADMIN', 'PLANNER'],
    expectedStatus: 200,
    responseShape: planWorkflowResultShape,
    requirements: ['1.4', '8.5'],
    notes: 'Feasibility validation plus vehicle block generation.',
  },
  {
    id: 'planning-plan-blocks',
    path: '/api/v1/planning/plans/{planId}/blocks',
    method: 'PUT',
    guard: ['ADMIN', 'PLANNER'],
    expectedStatus: 200,
    responseShape: planWorkflowResultShape,
    requirements: ['1.4', '8.5'],
    notes: 'Assigns physical buses to vehicle blocks; audited mutation.',
  },
  {
    id: 'planning-plan-publish',
    path: '/api/v1/planning/plans/{planId}/publish',
    method: 'POST',
    guard: ['ADMIN', 'PLANNER'],
    expectedStatus: 200,
    responseShape: obj({
      ok: 'boolean',
      planId: 'string',
      status: 'string',
      scheduledHeadwaySec: 'number',
      assignedBuses: arr(
        obj({ busId: 'string', fleetCode: 'string', capacity: 'number' })
      ),
      retiredBusIds: arr('string'),
    }),
    requirements: ['1.4', '8.5'],
    notes: 'Publishing activates the plan and synchronizes live dispatch.',
  },
  {
    id: 'planning-optimize',
    path: '/api/v1/planning/routes/{routeId}/optimize',
    method: 'POST',
    guard: ['ADMIN', 'PLANNER'],
    expectedStatus: 200,
    responseShape: planningSuggestionShape,
    engineProvenance: true,
    trainingSourceProvenance: true,
    requirements: ['1.4', '8.2', '8.4', '11.1'],
    notes: 'ML Service `/optimize/planning`; data_source labels degraded request-parameters-only suggestions.',
  },
  {
    id: 'predict-batch',
    path: '/api/v1/predict/batch',
    method: 'POST',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: obj({
      engine: 'string',
      results: arr(
        obj({
          bus_id: 'string',
          segment_eta_sec: 'number',
          terminal_eta_sec: 'number',
          bunching: obj({
            state: 'string',
            severity: 'string|null',
            paired_bus_id: 'string|null',
            spacing_m: 'number|null',
            headway_deviation_sec: 'number|null',
          }),
        })
      ),
    }),
    engineProvenance: true,
    requirements: ['1.4', '3.2', '4.3', '5.3', '11.1'],
    notes: 'Proxies ML Service `/predict/batch`; Segment ETA, Terminal ETA, corridor bunching state and provenance.',
  },
  {
    id: 'dispatch-optimize',
    path: '/api/v1/dispatch/optimize',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({
      status: 'string',
      solver: 'string',
      corridor_id: 'string',
      solver_time_ms: 'number',
      applied: 'boolean',
      decisions: arr(
        obj({
          bus_id: 'string',
          target_stop_id: 'string|null',
          recommended_hold_sec: 'number',
          expected_post_hold_headway_sec: 'number',
        })
      ),
    }),
    engineProvenance: true,
    requirements: ['1.4', '6.1', '6.5', '11.1'],
    notes: 'Preview (apply=false) returns decisions only; apply (apply=true) dispatches stop-anchored holds and persists holding events.',
  },
  {
    id: 'incidents-list',
    path: '/api/v1/incidents',
    method: 'GET',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({
      incidents: arr(
        obj({
          incidentId: 'string',
          corridorId: 'string',
          corridorName: 'string',
          routeId: 'string|null',
          direction: 'string|null',
          incidentType: 'string',
          severity: 'string',
          status: 'string',
          triggeredAt: 'string',
          resolvedAt: 'string|null',
        })
      ),
      presets: arr(obj({ corridorId: 'string', label: 'string' })),
    }),
    requirements: ['1.4'],
  },
  {
    id: 'incident-create',
    path: '/api/v1/incidents',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 201,
    responseShape: obj({
      ok: 'boolean',
      record: obj({
        incidentId: 'string',
        corridorId: 'string',
        corridorName: 'string',
        status: 'string',
      }),
      affectedRouteIds: arr('string'),
      speedScale: 'number',
    }),
    requirements: ['1.4'],
    notes: 'Synchronizes corridor slowdown with live simulation; audited mutation.',
  },
  {
    id: 'incident-resolve',
    path: '/api/v1/incidents/{incidentId}/resolve',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({
      ok: 'boolean',
      incident: obj({ incidentId: 'string', status: 'string', resolvedAt: 'string' }),
    }),
    requirements: ['1.4'],
    notes: 'Audited mutation with command synchronization.',
  },
  {
    id: 'simulation-snapshot',
    path: '/api/v1/simulation/snapshot',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: simulationSnapshotShape,
    requirements: ['1.4', '7.1'],
    notes: '503 with a JSON reason when no telemetry snapshot is available (Requirement 9.5 error contract).',
  },
  {
    id: 'simulation-commands',
    path: '/api/v1/simulation/commands',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({ ok: 'boolean', snapshot: simulationSnapshotShape }),
    requirements: ['1.4'],
    notes: 'Publishes commands on transit/commands/control; audited mutation.',
  },
  {
    id: 'sumo-status',
    path: '/api/v1/sumo/status',
    method: 'GET',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({
      running: 'boolean',
      connected: 'boolean',
      sourceMode: 'string',
      sumoStep: 'number',
    }),
    requirements: ['1.4'],
  },
  {
    id: 'sumo-start',
    path: '/api/v1/sumo/start',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({ ok: 'boolean', running: 'boolean', mode: 'string' }),
    requirements: ['1.4'],
    notes: 'Orchestrator-owned simulator control; the Worker accepts only the internal token.',
  },
  {
    id: 'sumo-stop',
    path: '/api/v1/sumo/stop',
    method: 'POST',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: obj({ ok: 'boolean', running: 'boolean', mode: 'string' }),
    requirements: ['1.4'],
  },
  {
    id: 'sumo-export',
    path: '/api/v1/sumo/export',
    method: 'GET',
    guard: ['ADMIN', 'DISPATCHER'],
    expectedStatus: 200,
    responseShape: bin('application/zip'),
    requirements: ['1.4'],
    notes: 'SUMO scenario archive rendered from persisted state.',
  },
  {
    id: 'gtfs-import',
    path: '/api/v1/gtfs/import',
    method: 'POST',
    guard: ['ADMIN'],
    expectedStatus: 200,
    responseShape: obj({
      ok: 'boolean',
      importedCounts: obj({
        routes: 'number',
        directions: 'number',
        stops: 'number',
        trips: 'number',
        stopTimes: 'number',
      }),
    }),
    requirements: ['1.4', '10.1', '10.2', '10.4'],
    notes: 'Transactional GTFS zip ingestion; structured per-record error and rollback on failure.',
  },
  {
    id: 'gtfs-reset-casablanca',
    path: '/api/v1/gtfs/reset-casablanca',
    method: 'POST',
    guard: ['ADMIN'],
    expectedStatus: 200,
    responseShape: obj({
      ok: 'boolean',
      resetCounts: obj({
        routes: 'number',
        directions: 'number',
        stops: 'number',
        trips: 'number',
        stopTimes: 'number',
      }),
    }),
    requirements: ['1.4', '10.1', '10.5'],
  },
  {
    id: 'gtfs-export',
    path: '/api/v1/gtfs/export',
    method: 'GET',
    guard: ['ADMIN'],
    expectedStatus: 200,
    responseShape: bin('application/zip'),
    requirements: ['1.4', '10.3'],
    notes: 'Feed consistent with currently persisted relational data.',
  },
  {
    id: 'telemetry-status',
    path: '/api/v1/telemetry/status',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: obj({
      broadcasting: 'boolean',
      lastSnapshotAt: 'string|null',
      relationalStore: obj({ connected: 'boolean', error: 'string|null' }),
      telemetryStore: obj({
        connected: 'boolean',
        error: 'string|null',
        collectionCounts: obj({
          busTelemetry: 'number',
          stopPassages: 'number',
          mlAudits: 'number',
          operatorActionLogs: 'number',
        }),
      }),
    }),
    requirements: ['1.4', '7.3', '9.4', '9.5'],
    notes: 'Reports store connectivity honestly, including disconnected-but-broadcasting.',
  },
  {
    id: 'telemetry-runs-list',
    path: '/api/v1/telemetry/runs',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        runId: 'string',
        startedAt: 'string',
        elapsedSimSec: 'number',
        bunchedPairsCount: 'number',
        headwayCVPct: 'number',
        'corridorKpis?': arr(
          obj({
            routeId: 'string',
            direction: 'string',
            bunchedCount: 'number',
            headwayCVPct: 'number',
          })
        ),
      })
    ),
    requirements: ['1.4', '5.4', '7.3', '9.2'],
  },
  {
    id: 'telemetry-run-frames',
    path: '/api/v1/telemetry/runs/{runId}/telemetry',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(telemetryFrameShape),
    requirements: ['1.4', '7.3'],
  },
  {
    id: 'telemetry-bus-frames',
    path: '/api/v1/telemetry/bus/{busId}',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(telemetryFrameShape),
    requirements: ['1.4', '7.3'],
  },
  {
    id: 'telemetry-holdings',
    path: '/api/v1/telemetry/holdings',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        id: 'string',
        busId: 'string',
        corridorKey: 'string',
        targetStopId: 'string',
        holdSec: 'number',
        origin: 'string',
        appliedAt: 'string',
      })
    ),
    requirements: ['1.4', '6.4', '7.3'],
  },
  {
    id: 'telemetry-audit-logs',
    path: '/api/v1/telemetry/audit-logs',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: arr(
      obj({
        actorUid: 'string',
        actorRole: 'string',
        actionType: 'string',
        'targetId?': 'string|null',
        at: 'string',
      })
    ),
    requirements: ['1.4', '7.3'],
  },
  {
    id: 'telemetry-runs-delete',
    path: '/api/v1/telemetry/runs',
    method: 'DELETE',
    guard: ['ADMIN'],
    expectedStatus: 200,
    responseShape: obj({ ok: 'boolean', deletedRuns: 'number' }),
    requirements: ['1.4'],
    notes: 'ADMIN-only destructive history reset replacing the legacy unauthenticated delete path.',
  },
  {
    id: 'ml-status',
    path: '/api/v1/ml/status',
    method: 'GET',
    guard: 'AUTHENTICATED',
    expectedStatus: 200,
    responseShape: mlStatusShape,
    engineProvenance: true,
    trainingSourceProvenance: true,
    requirements: ['1.4', '7.3', '11.1', '11.2'],
    notes: 'Forwards ML Service status, engine identity and training source unmodified.',
  },
  {
    id: 'ml-retrain',
    path: '/api/v1/ml/retrain',
    method: 'POST',
    guard: ['ADMIN', 'PLANNER'],
    expectedStatus: 200,
    responseShape: obj({
      ok: 'boolean',
      engine: 'string',
      trainingSource: 'string',
      sourceKind: 'string',
      metrics: obj({
        etaMaeSec: 'number|null',
        bunchingPrecisionPct: 'number|null',
      }),
    }),
    engineProvenance: true,
    trainingSourceProvenance: true,
    requirements: ['1.4', '11.1', '11.2'],
    notes: 'Audited mutation; provenance forwarded unmodified (Requirement 11.3).',
  },
];

/* ---------------------------------------------------------------------------
 * Negative fixtures — Requirement 1.5 (unknown path 404) and the legacy
 * unversioned aliases that task 1.2 removes (Requirements 1.1, 1.2).
 * ------------------------------------------------------------------------- */

export interface UnknownPath404Case {
  readonly path: string;
  readonly method: HttpMethod;
  readonly expectedStatus: 404;
  /** The JSON error body must name the unsupported path (Requirement 1.5). */
  readonly responseBodyNamesPath: true;
  readonly responseShape: ObjectShape;
  readonly requirements: readonly string[];
}

export const UNKNOWN_PATH_404_CASES: readonly UnknownPath404Case[] = [
  {
    path: '/api/v1/does-not-exist',
    method: 'GET',
    expectedStatus: 404,
    responseBodyNamesPath: true,
    responseShape: obj({ error: 'string', path: 'string' }),
    requirements: ['1.5'],
  },
  {
    path: '/api/v1/fleet/teleport',
    method: 'POST',
    expectedStatus: 404,
    responseBodyNamesPath: true,
    responseShape: obj({ error: 'string', path: 'string' }),
    requirements: ['1.5'],
  },
  {
    path: '/api/v1/telemetry/unknown-subresource',
    method: 'GET',
    expectedStatus: 404,
    responseBodyNamesPath: true,
    responseShape: obj({ error: 'string', path: 'string' }),
    requirements: ['1.5'],
  },
];

export type LegacyAliasKind = 'UNVERSIONED_ALIAS' | 'NON_CANONICAL_V1_PATH';

export interface AbsentLegacyAliasSpec {
  readonly path: string;
  readonly method: HttpMethod;
  readonly kind: LegacyAliasKind;
  /** Canonical replacement under /api/v1, or null when the capability itself is out of contract. */
  readonly canonicalPath: string | null;
  readonly expectedStatus: 404;
  readonly requirements: readonly string[];
  readonly notes?: string;
}

export const ABSENT_LEGACY_ALIASES: readonly AbsentLegacyAliasSpec[] = [
  { path: '/api/health', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/health', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/client-config', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/client-config', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/snapshot', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/simulation/snapshot', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/command', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/simulation/commands', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/depots', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/depots', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/fleet/buses', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/fleet/buses', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/fleet/buses/{busId}', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/fleet/buses/{busId}', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/fleet/assign', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/fleet/assign', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/fleet/history/{busId}', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/fleet/history/{busId}', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/planning/routes', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/planning/routes', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/planning/routes/{routeId}', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/planning/routes/{routeId}', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/planning/trips/{tripId}/stop-times', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/planning/trips/{tripId}/stop-times', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/planning/routes/{routeId}/optimize', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/planning/routes/{routeId}/optimize', expectedStatus: 404, requirements: ['1.2'] },
  {
    path: '/api/planning/routes/{routeId}/reset-default',
    method: 'POST',
    kind: 'UNVERSIONED_ALIAS',
    canonicalPath: null,
    expectedStatus: 404,
    requirements: ['1.2'],
    notes: 'Preview-only workflow shortcut; not part of the canonical contract.',
  },
  { path: '/api/dispatch/optimize', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/dispatch/optimize', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/dispatch/health', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/health', expectedStatus: 404, requirements: ['1.2'] },
  {
    path: '/api/v1/dispatch/health',
    method: 'GET',
    kind: 'NON_CANONICAL_V1_PATH',
    canonicalPath: '/api/v1/health',
    expectedStatus: 404,
    requirements: ['1.1', '1.2'],
    notes: 'Versioned but absent from the canonical contract table; must 404 like any unknown path.',
  },
  { path: '/api/sumo/status', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/sumo/status', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/sumo/start', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/sumo/start', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/sumo/stop', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/sumo/stop', expectedStatus: 404, requirements: ['1.2'] },
  {
    path: '/api/sumo/export',
    method: 'GET',
    kind: 'UNVERSIONED_ALIAS',
    canonicalPath: '/api/v1/sumo/export',
    expectedStatus: 404,
    requirements: ['1.2'],
    notes: 'Simulator Worker keeps serving its simulator-scoped /api/sumo/export internally; this alias must not resolve on the Orchestrator.',
  },
  { path: '/api/ml/status', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/ml/status', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/ml/retrain', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/ml/retrain', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/history/status', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/telemetry/status', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/history/runs', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/telemetry/runs', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/history/runs', method: 'DELETE', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/telemetry/runs', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/history/runs/{runId}/telemetry', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/telemetry/runs/{runId}/telemetry', expectedStatus: 404, requirements: ['1.2'] },
  { path: '/api/history/holdings', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/telemetry/holdings', expectedStatus: 404, requirements: ['1.2'] },
  {
    path: '/api/gtfs/import',
    method: 'POST',
    kind: 'UNVERSIONED_ALIAS',
    canonicalPath: '/api/v1/gtfs/import',
    expectedStatus: 404,
    requirements: ['1.2'],
    notes: 'Simulator-scoped /api/gtfs/* file routes stay Worker-only; canonical ingestion moves under /api/v1.',
  },
  {
    path: '/api/gtfs/reset-casablanca',
    method: 'POST',
    kind: 'UNVERSIONED_ALIAS',
    canonicalPath: '/api/v1/gtfs/reset-casablanca',
    expectedStatus: 404,
    requirements: ['1.2'],
  },
  {
    path: '/api/gtfs/export',
    method: 'GET',
    kind: 'UNVERSIONED_ALIAS',
    canonicalPath: '/api/v1/gtfs/export',
    expectedStatus: 404,
    requirements: ['1.2'],
    notes: 'Legacy console alias; the Worker keeps only simulator-scoped file endpoints.',
  },
];

/* ---------------------------------------------------------------------------
 * Typed loader helpers
 * ------------------------------------------------------------------------- */

export function listEndpoints(): readonly ApiV1EndpointSpec[] {
  return API_V1_ENDPOINTS;
}

export function canonicalPaths(): readonly string[] {
  return API_V1_ENDPOINTS.map((endpoint) => endpoint.path);
}

export function legacyAliasPaths(): readonly string[] {
  return ABSENT_LEGACY_ALIASES.map((alias) => alias.path);
}

export interface ResolvedEndpoint {
  readonly spec: ApiV1EndpointSpec;
  /** Concrete path produced by substituting template {param} placeholders. */
  readonly concretePath: string;
  readonly pathParams: Readonly<Record<string, string>>;
}

function templateSegments(template: string): string[] {
  return template.split('/').filter((segment) => segment.length > 0);
}

/** Matches a concrete request path against a `{param}`-templated contract path. */
export function matchEndpoint(
  method: string,
  concretePath: string
): ResolvedEndpoint | null {
  const targetSegments = templateSegments(concretePath);
  for (const spec of API_V1_ENDPOINTS) {
    if (spec.method !== method.toUpperCase()) continue;
    const specSegments = templateSegments(spec.path);
    if (specSegments.length !== targetSegments.length) continue;
    const pathParams: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < specSegments.length; i += 1) {
      const specSegment = specSegments[i]!;
      const targetSegment = targetSegments[i]!;
      const templateParam = /^\{(\w+)\}$/.exec(specSegment);
      if (templateParam) {
        pathParams[templateParam[1]!] = decodeURIComponent(targetSegment);
      } else if (specSegment !== targetSegment) {
        matched = false;
        break;
      }
    }
    if (matched) return { spec, concretePath, pathParams };
  }
  return null;
}

/** True when the (method, path) pair is part of the canonical contract. */
export function isCanonicalRoute(method: string, concretePath: string): boolean {
  return matchEndpoint(method, concretePath) !== null;
}

/** Role decision helper mirroring the Orchestrator guard semantics. */
export function isRolePermitted(guard: GuardSpec, role: ContractRole | null): boolean {
  if (guard === 'PUBLIC') return true;
  if (guard === 'AUTHENTICATED') return role !== null;
  return role !== null && guard.includes(role);
}

/** Stable JSON rendering of the whole matrix for cross-language harnesses. */
export function contractToJson(): string {
  return JSON.stringify(
    {
      apiPrefix: API_V1_PREFIX,
      endpoints: API_V1_ENDPOINTS,
      negative: {
        unknownPath404: UNKNOWN_PATH_404_CASES,
        absentLegacyAliases: ABSENT_LEGACY_ALIASES,
      },
    },
    null,
    2
  );
}

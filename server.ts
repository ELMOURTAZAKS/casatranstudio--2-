/**
 * server.ts — Preview Runtime (console hosting + simulator bridge only)
 *
 * ARCHITECTURE NOTE (Requirement 12.1, 12.2, 12.3):
 * ===================================================
 * This file is intentionally NOT an implementation of canonical business logic.
 * The Spring Boot Orchestrator owns the full /api/v1 contract. This Preview Runtime
 * does only three things:
 *
 *   1. Hosts the Operator Console (React app) with Vite dev middleware or static files.
 *   2. Runs the direction-aware physics simulator and exposes simulator-scoped endpoints:
 *        GET  /api/v1/simulation/snapshot    — live simulator state
 *        POST /api/v1/simulation/commands    — physics commands (hold, speed, reset…)
 *        GET  /api/v1/sumo/status            — SUMO runner status
 *        POST /api/v1/sumo/start             — start SUMO (simulator-scoped)
 *        POST /api/v1/sumo/stop              — stop SUMO (simulator-scoped)
 *        GET  /api/v1/health                 — preview liveness check
 *        GET  /api/v1/client-config          — Google Maps key injection
 *   3. Bridges the SUMO TraCI WebSocket (/ws/traci) and broadcasts snapshots over /ws.
 *
 * SIMULATOR-SCOPED ROUTES (design §Simulator Worker boundary):
 *        GET  /api/sumo/export               — SUMO scenario bundle (Simulator Worker only)
 *
 * Every other /api/v1 endpoint returns HTTP 503 with a degraded-mode JSON body
 * so the Operator Console can display honest degradation rather than silently
 * serving stale mock data (Requirement 12.3).
 *
 * When the Orchestrator is not reachable, a 'preview:degraded' notice is broadcast
 * to all WebSocket clients so the Console can show a degradation banner.
 *
 * REMOVED BUSINESS LOGIC (Tasks 3.1–3.6, 5.1, 7.1; Requirements 12.2):
 *   - Fleet mutations (createNewBus, updateBusAssignment, getBusHistory) → Orchestrator
 *   - Planning workflow (draft, validate, blocks, publish) → Orchestrator
 *   - Incident management (trigger, resolve) → Orchestrator
 *   - Dispatch/holding CP-SAT optimization → Orchestrator → ML Service
 *   - GTFS import/export transactional logic → Orchestrator GtfsIngestionService
 *   - ML retrain/status (non-pass-through) → Orchestrator → ML Service
 *   - Auth/admin user management endpoints → Orchestrator SecurityConfig
 *   - Depot reads → Orchestrator JPA
 *   - Telemetry history (runs, holdings, audit-logs) → Orchestrator
 *   - Batch ETA prediction → Orchestrator → ML Service
 */

import 'dotenv/config';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import express from 'express';
import JSZip from 'jszip';
import { WebSocketServer, WebSocket } from 'ws';
import mqtt from 'mqtt';
import { BusNetworkSimulator } from './src/server/simulator.ts';
import { generateSumoBundle } from './src/server/sumoExporter.ts';
import { EmbeddedSumoRunner } from './src/server/sumoRunner.ts';
import { requireAuth, requireRole, type AuthRequest } from './src/middleware/auth.ts';
import type { WsClientMessage, WsServerMessage } from './src/shared/types.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isValidGoogleMapsKey(val?: string | null): val is string {
  return Boolean(val && val.trim().startsWith('AIza') && val.trim().length > 20);
}

function readMapsKeyFromEnvFiles(): string {
  const candidates = [
    process.env.VITE_GOOGLE_MAPS_API_KEY,
    process.env.GOOGLE_MAPS_API_KEY,
  ];
  for (const c of candidates) {
    if (isValidGoogleMapsKey(c)) return c.trim();
  }
  for (const fname of ['.env', '.env.example']) {
    try {
      const p = path.resolve(process.cwd(), fname);
      if (fs.existsSync(p)) {
        const text = fs.readFileSync(p, 'utf8');
        const m = text.match(/^(?:VITE_)?GOOGLE_MAPS_API_KEY\s*=\s*(.+)$/m);
        if (isValidGoogleMapsKey(m?.[1])) return m![1].trim();
      }
    } catch {
      // ignore missing env file
    }
  }
  return '';
}

/**
 * Standard 503 response body for every endpoint that was removed because the
 * Orchestrator now owns the capability (Requirement 12.3).
 */
function previewDegradedResponse(path: string) {
  return {
    degraded: true,
    mock: true,
    reason:
      'Preview Runtime: this capability is owned by the Orchestrator. ' +
      'Connect to /api/v1 on the Orchestrator for live data.',
    path,
  };
}

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  const simulator = new BusNetworkSimulator();
  const server = http.createServer(app);
  const clientWss = new WebSocketServer({ noServer: true });
  const traciWss = new WebSocketServer({ noServer: true });
  const springBackendUrl = process.env.SPRING_BACKEND_URL || 'http://127.0.0.1:8080';

  // -------------------------------------------------------------------------
  // Orchestrator reachability probe (Requirement 12.3 — honest degradation)
  // -------------------------------------------------------------------------
  let orchestratorReachable = false;

  const probeOrchestrator = async (): Promise<void> => {
    try {
      const r = await fetch(`${springBackendUrl}/api/v1/health`, {
        signal: AbortSignal.timeout(1500),
      });
      orchestratorReachable = r.ok;
    } catch {
      orchestratorReachable = false;
    }

    if (!orchestratorReachable) {
      // Broadcast a degradation notice so the Console can display a banner.
      broadcastNotice(
        'warning',
        'Preview Runtime: Orchestrator is not reachable. All canonical /api/v1 ' +
          'capabilities (fleet, planning, incidents, ML, GTFS, auth) are unavailable. ' +
          `Connect the Spring Boot Orchestrator at ${springBackendUrl} for live data.`
      );
    }
  };

  // Probe 2 s after boot and every 30 s thereafter.
  setTimeout(() => void probeOrchestrator(), 2000);
  setInterval(() => void probeOrchestrator(), 30000);

  // -------------------------------------------------------------------------
  // Simulator telemetry tick (simulator-internal only, no PG/Mongo writes)
  // The Orchestrator owns throttled persistence (Requirement 9.1, 9.2).
  // -------------------------------------------------------------------------
  let lastClientActivityMs = Date.now();

  const touchClientActivity = () => {
    lastClientActivityMs = Date.now();
  };

  // =========================================================================
  // MQTT bridge (Simulator Worker responsibility — publishes telemetry topics)
  // =========================================================================
  const mqttBrokerUrl = process.env.MQTT_BROKER_URL || 'mqtt://127.0.0.1:1883';
  let mqttClient: mqtt.MqttClient | null = null;
  let mqttConnected = false;

  const broadcastSnapshot = () => {
    const hasWsClients = clientWss.clients.size > 0;
    const hasMqtt = mqttConnected && mqttClient !== null;
    if (!hasWsClients && !hasMqtt) {
      return;
    }

    const msg: WsServerMessage = {
      type: 'snapshot',
      payload: simulator.getSnapshot(),
    };
    const serialized = JSON.stringify(msg);
    if (hasWsClients) {
      for (const client of clientWss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(serialized);
        }
      }
    }
    if (hasMqtt && mqttClient) {
      mqttClient.publish('transit/telemetry/snapshot', serialized, { qos: 0 });
    }
  };

  const broadcastNotice = (level: 'info' | 'warning' | 'error', message: string) => {
    const serialized = JSON.stringify({
      type: 'notice',
      level,
      message,
    } satisfies WsServerMessage);
    for (const client of clientWss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  const sumoRunner = new EmbeddedSumoRunner(simulator, () => {
    broadcastSnapshot();
  });

  const flushPendingTraciCommands = () => {
    const pending = simulator.getPendingTraciCommands();
    if (pending.length === 0) return;
    for (const cmd of pending) {
      sumoRunner.sendCommand(cmd);
      if (traciWss.clients.size > 0) {
        const serialized = JSON.stringify(cmd);
        for (const tc of traciWss.clients) {
          if (tc.readyState === WebSocket.OPEN) tc.send(serialized);
        }
      }
    }
  };

  // Simulator command handler — simulator-physics only, no DB writes.
  // All auditing and persistence is the Orchestrator's responsibility (Req 9.2, 9.3).
  const handleClientCommand = (msg: WsClientMessage) => {
    switch (msg.type) {
      case 'sim:setRunning':
        simulator.setRunning(msg.running);
        sumoRunner.sendCommand({ type: 'sim:setRunning', running: msg.running });
        break;
      case 'sim:setSpeed':
        simulator.setSpeed(msg.speedMultiplier);
        break;
      case 'sim:setDemand':
        simulator.setDemandRegime(msg.demandRegime);
        break;
      case 'sim:setScenario':
        simulator.setTrafficScenario(msg.scenario);
        break;
      case 'sim:setTrafficIntensity':
        simulator.setTrafficIntensity(msg.intensity);
        break;
      case 'sim:reset':
        simulator.reset();
        sumoRunner.resetStepCounter();
        break;
      case 'sim:perturb':
        simulator.injectBusDelay(msg.busId, msg.delaySec);
        break;
      case 'sim:surgeStop':
        simulator.surgeStopDemand(msg.routeId, msg.stopId, msg.extraPax);
        break;
      case 'control:setAutoEqualize':
        simulator.setAutoEqualize(msg.enabled);
        break;
      case 'control:setHoldingPolicy':
        simulator.setHoldingPolicy(msg.policy);
        break;
      case 'control:applyHold':
        // Physics-side hold only. Persistence and audit are Orchestrator-owned.
        simulator.applyHold(msg.busId, msg.holdSec, 'MANUAL', 'Dispatcher manual hold');
        if (mqttConnected && mqttClient) {
          mqttClient.publish(
            'transit/telemetry/holding',
            JSON.stringify({
              busId: msg.busId,
              holdDurationSec: msg.holdSec,
              mode: 'MANUAL',
              reason: 'Dispatcher manual hold',
            })
          );
        }
        break;
      case 'control:releaseHold':
        simulator.releaseHold(msg.busId);
        break;
      case 'sim:setSourceMode':
        simulator.setSourceMode(msg.sourceMode);
        if (
          msg.sourceMode === 'EXTERNAL_TRACI' &&
          sumoRunner.getStatus().installed &&
          !sumoRunner.getStatus().running
        ) {
          sumoRunner.start();
        }
        break;
    }

    flushPendingTraciCommands();
    broadcastSnapshot();
  };

  const connectMqttIfReachable = () => {
    if (mqttClient) return;
    try {
      const parsed = new URL(mqttBrokerUrl);
      const host = parsed.hostname || '127.0.0.1';
      const port = Number(parsed.port || 1883);
      const probe = net.createConnection({ host, port });
      probe.setTimeout(350);
      probe.once('connect', () => {
        probe.destroy();
        if (mqttClient) return;
        mqttClient = mqtt.connect(mqttBrokerUrl, {
          reconnectPeriod: 10000,
          connectTimeout: 2000,
          clientId: 'casabus_node_simulator',
        });
        mqttClient.on('connect', () => {
          mqttConnected = true;
          mqttClient?.subscribe('transit/commands/control');
        });
        mqttClient.on('message', (topic, payload) => {
          if (topic === 'transit/commands/control') {
            try {
              const cmd = JSON.parse(payload.toString()) as WsClientMessage;
              if (cmd && typeof cmd.type === 'string') {
                handleClientCommand(cmd);
              }
            } catch {
              // Ignore malformed MQTT frames
            }
          }
        });
        mqttClient.on('error', () => {
          mqttConnected = false;
        });
        mqttClient.on('close', () => {
          mqttConnected = false;
        });
      });
      probe.once('timeout', () => probe.destroy());
      probe.once('error', () => probe.destroy());
    } catch {
      mqttConnected = false;
    }
  };

  connectMqttIfReachable();
  const mqttProbeInterval = setInterval(() => {
    if (!mqttClient && (clientWss.clients.size > 0 || Date.now() - lastClientActivityMs < 60000)) {
      connectMqttIfReachable();
    }
  }, 60000);
  mqttProbeInterval.unref?.();

  // =========================================================================
  // WebSocket upgrades
  // =========================================================================

  // /ws — Browser snapshot & notices broadcast (console hosting)
  clientWss.on('connection', (ws) => {
    touchClientActivity();
    ws.send(
      JSON.stringify({
        type: 'snapshot',
        payload: simulator.getSnapshot(),
      } satisfies WsServerMessage)
    );

    // Send degradation banner immediately if the Orchestrator is not reachable.
    if (!orchestratorReachable) {
      ws.send(
        JSON.stringify({
          type: 'notice',
          level: 'warning',
          message:
            'Preview Runtime: Orchestrator is not reachable. Fleet, planning, incidents, ML, ' +
            'GTFS, and auth capabilities are unavailable. Connect the Spring Boot Orchestrator ' +
            `at ${springBackendUrl} for live data.`,
        } satisfies WsServerMessage)
      );
    }

    ws.on('message', () => {
      // Mutating commands must go via authenticated HTTP /api/v1/simulation/commands
      // so Firebase RBAC is enforced (Requirement 2.1).
      ws.send(
        JSON.stringify({
          type: 'notice',
          level: 'warning',
          message: 'Control commands require an authenticated HTTP session via the Orchestrator.',
        } satisfies WsServerMessage)
      );
    });
  });

  // /ws/traci — External SUMO TraCI bridge (Simulator Worker boundary)
  traciWss.on('connection', (ws, req) => {
    const addr = req.socket.remoteAddress ?? 'traci-client';
    simulator.onTraciConnected(addr);
    ws.send(JSON.stringify(simulator.getTraciSyncConfigPacket()));
    broadcastNotice(
      'info',
      `SUMO TraCI bridge connected (${addr}) — auto-switched live fleet to External SUMO.`
    );
    broadcastSnapshot();

    ws.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString());
        if (frame.type === 'traci:frame') {
          simulator.ingestTraciFrame(frame);
          flushPendingTraciCommands();
          broadcastSnapshot();
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (traciWss.clients.size === 0) {
        const switchedToInternal = simulator.onTraciDisconnected();
        if (switchedToInternal) {
          broadcastNotice(
            'warning',
            'SUMO TraCI bridge disconnected; resumed built-in SUMO-Graph engine.'
          );
        }
        broadcastSnapshot();
      }
    });
  });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = request.url?.split('?')[0];
    if (urlPath === '/ws') {
      clientWss.handleUpgrade(request, socket, head, (ws) => {
        clientWss.emit('connection', ws, request);
      });
    } else if (urlPath === '/ws/traci') {
      traciWss.handleUpgrade(request, socket, head, (ws) => {
        traciWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // =========================================================================
  // Preview Runtime: liveness + console config (kept — console hosting)
  // =========================================================================

  app.get('/api/v1/health', (_req, res) => {
    res.json({
      ok: true,
      runtime: 'preview',
      orchestratorReachable,
      orchestratorUrl: springBackendUrl,
      time: new Date().toISOString(),
    });
  });

  app.get('/api/v1/client-config', (_req, res) => {
    res.json({ googleMapsApiKey: readMapsKeyFromEnvFiles() });
  });

  // =========================================================================
  // Simulator-scoped endpoints (kept — Simulator Worker boundary per design)
  // =========================================================================

  // Live snapshot from the physics engine.
  app.get('/api/v1/simulation/snapshot', (_req, res) => {
    touchClientActivity();
    res.json(simulator.getSnapshot());
  });

  // Physics command bus — authenticated so Firebase RBAC applies.
  app.post(
    '/api/v1/simulation/commands',
    requireAuth,
    requireRole('ADMIN', 'DISPATCHER'),
    (req: AuthRequest, res) => {
      touchClientActivity();
      try {
        const cmd = req.body as WsClientMessage;
        if (!cmd || typeof cmd.type !== 'string') {
          return res.status(400).json({ error: 'Invalid command payload.' });
        }
        handleClientCommand(cmd);
        res.json({ ok: true, snapshot: simulator.getSnapshot() });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to execute command.',
        });
      }
    }
  );

  // SUMO runner control (Simulator Worker boundary).
  app.get('/api/v1/sumo/status', (_req, res) => res.json(sumoRunner.getStatus()));

  app.post(
    '/api/v1/sumo/start',
    requireAuth,
    requireRole('ADMIN', 'DISPATCHER'),
    (req: AuthRequest, res) => {
      const result = sumoRunner.start();
      broadcastSnapshot();
      res.status(result.ok ? 200 : 400).json({ ...result, status: sumoRunner.getStatus() });
    }
  );

  app.post(
    '/api/v1/sumo/stop',
    requireAuth,
    requireRole('ADMIN', 'DISPATCHER'),
    (req: AuthRequest, res) => {
      sumoRunner.stop();
      broadcastSnapshot();
      res.json({ ok: true, status: sumoRunner.getStatus() });
    }
  );

  // SIMULATOR-SCOPED: SUMO scenario bundle export (design §Simulator Worker boundary).
  // This route is intentionally NOT under /api/v1 and is only for the Simulator Worker.
  app.get('/api/sumo/export', async (_req, res) => {
    const snap = simulator.getSnapshot();
    const bundle = generateSumoBundle(simulator.getRoutes(), snap.buses);
    const zip = new JSZip();
    for (const [filename, content] of Object.entries(bundle)) {
      zip.file(filename, content);
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="casabus-sumo-scenario.zip"');
    res.send(buf);
  });

  // =========================================================================
  // DEGRADED STUBS — Orchestrator-owned canonical capabilities
  //
  // All endpoints below previously contained business logic that now belongs
  // exclusively to the Spring Boot Orchestrator.  They are retained as stub
  // routes returning HTTP 503 so:
  //   (a) the Operator Console receives an honest degradation signal instead of
  //       silently hanging or receiving stale data (Requirement 12.3), and
  //   (b) no production capability accidentally depends on this Node process.
  //
  // Each stub is annotated with the task that moved its implementation to the
  // Orchestrator so the removal is traceable (Requirement 12.2).
  // =========================================================================

  // ---- Auth & Admin (removed: Task 2.3) ------------------------------------

  /**
   * REMOVED: Auth/admin user management.
   * Previously implemented listAllUsers / updateUserRoleAndDepot from usersRepo.ts.
   * Now owned by Orchestrator SecurityConfig + AdminController.
   */
  app.get('/api/v1/auth/me', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/auth/me'));
  });

  app.get('/api/v1/admin/users', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/admin/users'));
  });

  app.patch('/api/v1/admin/users/:uid/role', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/admin/users/:uid/role'));
  });

  // ---- Depots (removed: Task 3.1) ------------------------------------------

  /**
   * REMOVED: Depot reads backed by JPA getAllDepots().
   * Now owned by Orchestrator FleetController.
   */
  app.get('/api/v1/depots', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/depots'));
  });

  // ---- Fleet management (removed: Task 3.1) --------------------------------

  /**
   * REMOVED: Fleet roster reads and mutations (createNewBus, updateBusAssignment,
   * getBusHistory backed by fleetRepo.ts / JPA).
   * Now owned by Orchestrator FleetController (Tasks 3.1, Req 1.4).
   */
  app.get('/api/v1/fleet/buses', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/fleet/buses'));
  });

  app.get('/api/v1/fleet/buses/:busId', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/fleet/buses/:busId'));
  });

  app.post('/api/v1/fleet/buses', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/fleet/buses'));
  });

  app.post('/api/v1/fleet/assign', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/fleet/assign'));
  });

  app.get('/api/v1/fleet/history/:busId', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/fleet/history/:busId'));
  });

  // ---- Planning workflow (removed: Task 3.2) --------------------------------

  /**
   * REMOVED: Planning reads and 4-phase workflow (draft, validate, blocks, publish)
   * backed by planningRepoPg.ts.
   * Now owned by Orchestrator PlanningController (Task 3.2, Req 8.5).
   */
  app.get('/api/v1/planning/routes', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/routes'));
  });

  app.get('/api/v1/planning/routes/:routeId', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/routes/:routeId'));
  });

  app.get('/api/v1/planning/trips/:tripId/stop-times', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/trips/:tripId/stop-times'));
  });

  app.post('/api/v1/planning/routes/:routeId/optimize', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/routes/:routeId/optimize'));
  });

  app.post('/api/v1/planning/routes/:routeId/draft', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/routes/:routeId/draft'));
  });

  app.post('/api/v1/planning/plans/:planId/validate', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/plans/:planId/validate'));
  });

  app.put('/api/v1/planning/plans/:planId/blocks', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/plans/:planId/blocks'));
  });

  app.post('/api/v1/planning/plans/:planId/publish', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/plans/:planId/publish'));
  });

  app.post('/api/v1/planning/routes/:routeId/reset-default', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/planning/routes/:routeId/reset-default'));
  });

  // ---- Incidents (removed: Task 3.3) ----------------------------------------

  /**
   * REMOVED: Incident trigger, list, and resolve backed by incidentsRepo.ts.
   * Now owned by Orchestrator IncidentController (Task 3.3, Req 1.4).
   */
  app.get('/api/v1/incidents', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/incidents'));
  });

  app.post('/api/v1/incidents', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/incidents'));
  });

  app.post('/api/v1/incidents/:incidentId/resolve', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/incidents/:incidentId/resolve'));
  });

  // ---- Dispatch / holding optimization (removed: Task 5.1) -----------------

  /**
   * REMOVED: CP-SAT holding optimization (optimizeNetworkHoldings from cpsatOptimizer.ts),
   * apply-mode command dispatch, holding event persistence, and audit logging.
   * Now owned by Orchestrator DispatchController (Task 5.1, Req 6.1, 6.4, 6.5).
   */
  app.post('/api/v1/dispatch/optimize', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/dispatch/optimize'));
  });

  // ---- Batch ETA prediction (removed: Task 3.6) ----------------------------

  /**
   * REMOVED: Batch Segment ETA + Terminal ETA + bunching state prediction.
   * Now owned by Orchestrator PredictController → ML Service (Task 3.6, Req 3.2, 4.3, 5.3).
   */
  app.post('/api/v1/predict/batch', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/predict/batch'));
  });

  // ---- Telemetry history (removed: Task 3.4) --------------------------------

  /**
   * REMOVED: Telemetry history reads (simulation runs, per-run telemetry, per-bus telemetry,
   * holdings, audit logs) backed by fleetRepo.ts + mongoTelemetry.ts.
   * Now owned by Orchestrator TelemetryController (Task 3.4, Req 7.3, 9.4).
   */
  app.get('/api/v1/telemetry/status', (_req, res) => {
    // Report preview-mode status honestly instead of 503 so the Console
    // can distinguish "degraded" from "completely unreachable".
    res.json({
      degraded: true,
      runtime: 'preview',
      orchestratorReachable,
      orchestratorUrl: springBackendUrl,
      reason:
        'Preview Runtime: telemetry persistence is owned by the Orchestrator. ' +
        'Connect to /api/v1 on the Orchestrator for live persistence status.',
    });
  });

  app.get('/api/v1/telemetry/runs', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/telemetry/runs'));
  });

  app.delete('/api/v1/telemetry/runs', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/telemetry/runs'));
  });

  app.get('/api/v1/telemetry/runs/:runId/telemetry', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/telemetry/runs/:runId/telemetry'));
  });

  app.get('/api/v1/telemetry/holdings', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/telemetry/holdings'));
  });

  app.get('/api/v1/telemetry/bus/:busId', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/telemetry/bus/:busId'));
  });

  app.get('/api/v1/telemetry/audit-logs', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/telemetry/audit-logs'));
  });

  // ---- GTFS ingestion (removed: Task 7.1) -----------------------------------

  /**
   * REMOVED: GTFS import (parseGtfsFiles + syncRoutesToPg + seedOrSyncPgPlanning),
   * Casablanca reset (buildPreloadedCasablancaRoutes + syncRoutesToPg), and GTFS
   * export (exportRoutesToGtfsTextBundle) — the full transactional ingestion path.
   * Now owned by Orchestrator GtfsIngestionService (Task 7.1, Req 10.1–10.4).
   *
   * NOTE: /api/sumo/export (SUMO bundle, non-v1 path) is retained above as it is
   * a Simulator Worker responsibility per the design's boundary (design §Simulator
   * Worker boundary).
   */
  app.post('/api/v1/gtfs/import', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/gtfs/import'));
  });

  app.post('/api/v1/gtfs/reset-casablanca', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/gtfs/reset-casablanca'));
  });

  app.get('/api/v1/gtfs/export', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/gtfs/export'));
  });

  // ---- ML status & retrain (removed: Task 3.5) ------------------------------

  /**
   * REMOVED: ML status read (from simulator.getSnapshot().mlDiagnostics) and
   * ML retrain passthrough with local fallback.
   * Now owned by Orchestrator MlController (Task 3.5, Req 11.1, 11.2, 11.3).
   */
  app.get('/api/v1/ml/status', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/ml/status'));
  });

  app.post('/api/v1/ml/retrain', (_req, res) => {
    res.status(503).json(previewDegradedResponse('/api/v1/ml/retrain'));
  });

  // =========================================================================
  // Physics tick loop (Simulator Worker — not Orchestrator)
  // =========================================================================

  if (sumoRunner.getStatus().installed) {
    const startRes = sumoRunner.start();
    if (startRes.ok) {
      console.log('[SUMO] Real Eclipse SUMO 1.15.0 simulation engine started automatically.');
    }
  }

  let tickBusy = false;
  setInterval(() => {
    if (tickBusy) return;
    const snap = simulator.getSnapshot();
    if (snap.config.sourceMode === 'EXTERNAL_TRACI' && snap.traciStatus.connected) {
      return;
    }
    const active =
      clientWss.clients.size > 0 ||
      mqttConnected ||
      traciWss.clients.size > 0 ||
      Date.now() - lastClientActivityMs < 15000;
    if (!active) return;

    tickBusy = true;
    try {
      simulator.step(0.5);
      flushPendingTraciCommands();
      void simulator.syncFastApiMl();
      broadcastSnapshot();
    } finally {
      tickBusy = false;
    }
  }, 500);

  // =========================================================================
  // Operator Console hosting (Requirement 12.1)
  // =========================================================================

  const distDir = path.resolve(import.meta.dirname, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const isProdMode =
    process.env.NODE_ENV === 'production' ||
    (process.env.npm_lifecycle_event === 'start' && fs.existsSync(distIndexPath));

  if (!isProdMode) {
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use('/api/*', (_req, res) => {
      res.status(404).json({ error: 'API route not found.' });
    });
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(distIndexPath);
    });
  }

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `Port ${PORT} is already in use. Please stop any competing processes or check PORT env var.`
      );
    } else {
      console.error('Server error:', err);
    }
    process.exit(1);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Preview Runtime] Casabus Transit Studio running on http://0.0.0.0:${PORT}\n` +
        `[Preview Runtime] Console hosting only — canonical /api/v1 is owned by the Orchestrator at ${springBackendUrl}\n` +
        `[Preview Runtime] Degraded endpoints return HTTP 503 with { degraded: true, mock: true }`
    );
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});

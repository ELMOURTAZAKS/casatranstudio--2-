import 'dotenv/config';
import http from 'http';
import express from 'express';
import JSZip from 'jszip';
import { WebSocketServer, WebSocket } from 'ws';
import mqtt from 'mqtt';
import { BusNetworkSimulator } from './simulator.ts';
import { buildPreloadedCasablancaRoutes } from './gtfsData.ts';
import { exportRoutesToGtfsTextBundle, parseGtfsFiles } from './gtfsParser.ts';
import { generateSumoBundle } from './sumoExporter.ts';
import { makeInternalTokenMiddleware } from './simulatorTokenMiddleware.ts';
import type { WsClientMessage, WsServerMessage } from '../shared/types.ts';

const SIMULATOR_PORT = Number(process.env.SIMULATOR_PORT || 3001);
const MQTT_BROKER_URL = process.env.MQTT_BROKER_URL || 'mqtt://127.0.0.1:1883';
// Shared secret between the Orchestrator and the Simulator Worker. When set,
// mutating worker endpoints require the caller to supply the token in
// X-Internal-Token. Left empty in local dev to avoid mandatory secret setup.
const SIMULATOR_INTERNAL_TOKEN = process.env.SIMULATOR_INTERNAL_TOKEN || '';

/** Middleware that enforces X-Internal-Token on mutating Worker endpoints. */
const requireInternalToken = makeInternalTokenMiddleware(SIMULATOR_INTERNAL_TOKEN);

async function startSimulatorWorker() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  const simulator = new BusNetworkSimulator();
  const server = http.createServer(app);
  const traciWss = new WebSocketServer({ noServer: true });

  const publishedHoldingIds = new Set<string>();
  const publishedPassageKeys = new Set<string>();
  const publishedAuditKeys = new Set<string>();
  let mqttClient: mqtt.MqttClient | null = null;
  let mqttConnected = false;

  const publishTelemetry = () => {
    if (!mqttConnected || !mqttClient) return;
    const snap = simulator.getSnapshot();

    const msg: WsServerMessage = {
      type: 'snapshot',
      payload: snap,
    };
    mqttClient.publish('transit/telemetry/snapshot', JSON.stringify(msg), { qos: 0 });

    // Publish any newly recorded holding events (manual or auto-equalize) to MQTT
    for (const evt of snap.holdingEvents) {
      if (!publishedHoldingIds.has(evt.id)) {
        publishedHoldingIds.add(evt.id);
        mqttClient.publish(
          'transit/telemetry/holding',
          JSON.stringify({
            id: evt.id,
            busId: evt.busId,
            fleetCode: evt.fleetCode,
            routeId: evt.routeShortName,
            routeShortName: evt.routeShortName,
            stopName: evt.stopName,
            holdDurationSec: evt.holdDurationSec,
            mode: evt.mode,
            reason: evt.reason,
          }),
          { qos: 1 }
        );
      }
    }
    if (publishedHoldingIds.size > 400) {
      const keep = new Set(snap.holdingEvents.map((e) => e.id));
      for (const id of publishedHoldingIds) {
        if (!keep.has(id)) publishedHoldingIds.delete(id);
      }
    }

    // Publish stop-level arrival/delay samples so Spring Boot persists real training ground truth to MongoDB
    for (const bus of snap.buses) {
      const passages = bus.stopPassages;
      if (!passages || passages.length === 0) continue;
      const latest = passages[passages.length - 1];
      const passageKey = `${bus.busId}:${latest.stopId}:${latest.actualSimTimeSec}`;
      if (!publishedPassageKeys.has(passageKey)) {
        publishedPassageKeys.add(passageKey);
        // Segment distance = difference in cumulative route positions between consecutive stops.
        // latest.distMeters is the cumulative directed distance (direction-aware) from route origin.
        const prevPassage = passages.length >= 2 ? passages[passages.length - 2] : null;
        const latestCumDist = latest.distMeters ?? 0;
        const prevCumDist = prevPassage?.distMeters ?? 0;
        const segmentDist = prevPassage ? Math.abs(latestCumDist - prevCumDist) : latestCumDist;
        const distMeters = Math.round(segmentDist);
        // Actual travel time = time since the previous stop arrival
        const actualTravelSec = prevPassage
          ? Math.max(0, latest.actualSimTimeSec - prevPassage.actualSimTimeSec)
          : 0;
        // Kinematic base = minimum time physics allows = distance / free-flow speed
        // Use the route's base speed from the snapshot for an accurate estimate
        const route = snap.routes?.find((r: any) => r.routeId === bus.routeId);
        const baseSpeedMps = route ? (route.baseSpeedKmh * 1000 / 3600) : 6.1;
        const kinematicBaseSec = distMeters > 0
          ? Math.round(distMeters / baseSpeedMps)
          : 0;
        mqttClient.publish(
          'transit/telemetry/stop_passage',
          JSON.stringify({
            routeId: bus.routeId,
            busId: bus.busId,
            fleetCode: bus.fleetCode,
            stopId: latest.stopId,
            stopName: latest.stopName,
            simTimeSec: latest.actualSimTimeSec,
            distMeters,
            actualTravelSec,
            kinematicBaseSec: Math.round(kinematicBaseSec),
            waitingPax: latest.boardingPax,
            passengerLoad: bus.passengerLoad,
            forwardHeadwaySec: bus.forwardHeadwaySec,
            scheduledHeadwaySec: bus.scheduledHeadwaySec,
            congestionIdx: bus.congestionIndex,
            dwellSec: Math.round(4 + (latest.boardingPax ?? 0) * 1.85),
            scenario: snap.config.trafficScenario,
            demandRegime: snap.config.demandRegime,
          }),
          { qos: 0 }
        );
      }
    }
    if (publishedPassageKeys.size > 1500) {
      publishedPassageKeys.clear();
    }

    // Publish recent ML prediction audit samples for drift monitoring in MongoDB
    for (const audit of snap.mlDiagnostics.recentAudits.slice(0, 8)) {
      const auditKey = `${audit.id}`;
      if (!publishedAuditKeys.has(auditKey)) {
        publishedAuditKeys.add(auditKey);
        mqttClient.publish(
          'transit/telemetry/ml_audit',
          JSON.stringify({
            routeId: audit.routeShortName,
            busId: audit.busId,
            engine: snap.mlDiagnostics.engine,
            predictedEtaSec: audit.predictedArrivalSimSec,
            actualEtaSec: audit.actualArrivalSimSec,
            bunchingProb: audit.predictedBunchProb,
            bunchingObserved: audit.wasBunched,
          }),
          { qos: 0 }
        );
      }
    }
    if (publishedAuditKeys.size > 800) {
      publishedAuditKeys.clear();
    }
  };

  const flushPendingTraciCommands = () => {
    const pending = simulator.getPendingTraciCommands();
    if (pending.length === 0 || traciWss.clients.size === 0) return;
    for (const cmd of pending) {
      const serialized = JSON.stringify(cmd);
      for (const tc of traciWss.clients) {
        if (tc.readyState === WebSocket.OPEN) {
          tc.send(serialized);
        }
      }
    }
  };

  const applyCommand = (msg: WsClientMessage) => {
    switch (msg.type) {
      case 'sim:setRunning':
        simulator.setRunning(msg.running);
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
        simulator.applyHold(msg.busId, msg.holdSec, 'MANUAL', 'Dispatcher manual hold');
        break;
      case 'control:releaseHold':
        simulator.releaseHold(msg.busId);
        break;
      case 'sim:setSourceMode':
        simulator.setSourceMode(msg.sourceMode);
        break;
    }
    flushPendingTraciCommands();
    publishTelemetry();
  };

  mqttClient = mqtt.connect(MQTT_BROKER_URL, {
    reconnectPeriod: 3000,
    connectTimeout: 5000,
    clientId: 'casabus_headless_simulator_worker',
  });

  mqttClient.on('connect', () => {
    mqttConnected = true;
    console.log(`[SimulatorWorker] Connected to Mosquitto MQTT at ${MQTT_BROKER_URL}`);
    mqttClient?.subscribe('transit/commands/control', { qos: 1 });
    publishTelemetry();
  });

  mqttClient.on('message', (topic, payload) => {
    if (topic === 'transit/commands/control') {
      try {
        const cmd = JSON.parse(payload.toString()) as WsClientMessage;
        if (cmd && typeof cmd.type === 'string') {
          applyCommand(cmd);
        }
      } catch {
        // Ignore malformed MQTT command JSON
      }
    }
  });

  mqttClient.on('error', (err) => {
    mqttConnected = false;
    console.warn(`[SimulatorWorker] MQTT connection error: ${err.message}`);
  });

  mqttClient.on('close', () => {
    mqttConnected = false;
  });

  // External SUMO TraCI Bridge WebSocket handlers
  traciWss.on('connection', (ws, req) => {
    const addr = req.socket.remoteAddress ?? 'traci-client';
    simulator.onTraciConnected(addr);
    ws.send(JSON.stringify(simulator.getTraciSyncConfigPacket()));
    console.log(`[SimulatorWorker] SUMO TraCI bridge connected (${addr})`);
    publishTelemetry();

    ws.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString());
        if (frame.type === 'traci:frame') {
          simulator.ingestTraciFrame(frame);
          flushPendingTraciCommands();
          publishTelemetry();
        }
      } catch {
        // Ignore malformed external frames
      }
    });

    ws.on('close', () => {
      if (traciWss.clients.size === 0) {
        simulator.onTraciDisconnected();
        publishTelemetry();
      }
    });
  });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = request.url?.split('?')[0];
    if (urlPath === '/ws/traci') {
      traciWss.handleUpgrade(request, socket, head, (ws) => {
        traciWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Lightweight HTTP endpoints strictly for GTFS, SUMO export, and health checks
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      worker: 'casabus-headless-simulator',
      mqttConnected,
      simTimeSec: simulator.getSnapshot().config.simTimeSec,
    });
  });

  app.post('/api/gtfs/import', requireInternalToken, async (req, res) => {
    try {
      const { files, sourceName } = req.body as {
        files: Record<string, string>;
        sourceName?: string;
      };
      if (!files || Object.keys(files).length === 0) {
        res.status(400).json({ error: 'No GTFS files provided.' });
        return;
      }

      const normalized: Record<string, Buffer | string> = {};
      for (const [name, content] of Object.entries(files)) {
        if (name.toLowerCase().endsWith('.zip')) {
          const base64Part = content.includes(',') ? content.split(',')[1] : content;
          normalized[name] = Buffer.from(base64Part, 'base64');
        } else {
          normalized[name] = content;
        }
      }

      const parsed = await parseGtfsFiles(normalized, 20);
      simulator.loadRoutes(
        parsed.routes,
        sourceName || `Custom GTFS (${parsed.routes.length} routes)`
      );
      publishTelemetry();
      res.json({
        ok: true,
        routesLoaded: parsed.routes.length,
        totalRoutesInFeed: parsed.totalRoutesInFeed,
        warnings: parsed.warnings,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse GTFS feed.',
      });
    }
  });

  app.post('/api/gtfs/reset-casablanca', requireInternalToken, (_req, res) => {
    simulator.loadRoutes(
      buildPreloadedCasablancaRoutes(),
      'Casabus Alsa Casablanca (20 Lines: L05–L900)'
    );
    publishTelemetry();
    res.json({ ok: true });
  });

  app.get('/api/gtfs/export', async (_req, res) => {
    const bundle = exportRoutesToGtfsTextBundle(simulator.getRoutes());
    const zip = new JSZip();
    for (const [filename, content] of Object.entries(bundle)) {
      zip.file(filename, content);
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="casablanca-gtfs.zip"');
    res.send(buf);
  });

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

  // 500ms headless simulation loop publishing telemetry over MQTT
  let tickBusy = false;
  setInterval(() => {
    if (tickBusy) return;
    tickBusy = true;
    try {
      simulator.step(0.5);
      flushPendingTraciCommands();
      void simulator.syncFastApiMl();
      publishTelemetry();
    } finally {
      tickBusy = false;
    }
  }, 500);

  server.listen(SIMULATOR_PORT, '0.0.0.0', () => {
    console.log(
      `[SimulatorWorker] Headless SUMO-Graph + TraCI worker listening on :${SIMULATOR_PORT}`
    );
  });
}

startSimulatorWorker().catch((err) => {
  console.error('[SimulatorWorker] Failed to start:', err);
  process.exit(1);
});

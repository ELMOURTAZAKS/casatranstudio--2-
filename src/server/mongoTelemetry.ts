import { MongoClient, type Db } from 'mongodb';
import type { SimulationSnapshot, StopPassageRecord } from '../shared/types.ts';

export interface MongoTelemetryStatus {
  configured: boolean;
  connected: boolean;
  database: string | null;
  collections: {
    busTelemetry: number;
    stopPassages: number;
    mlPredictionAudits: number;
    operatorActionLogs: number;
  };
  lastError: string | null;
  note: string;
}

export interface OperatorAuditLogInput {
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  actionType: string;
  targetId: string;
  details: Record<string, unknown>;
}

class MongoTelemetryService {
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private connecting: Promise<Db | null> | null = null;
  private lastError: string | null = null;
  private lastFramePersistedSimSec = -10;
  private inMemoryAuditBuffer: (OperatorAuditLogInput & { recordedAt: string })[] = [];

  public isConfigured(): boolean {
    return Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim().length > 0);
  }

  private async getDb(): Promise<Db | null> {
    if (this.db) return this.db;
    const uri = process.env.MONGODB_URI?.trim();
    if (!uri) return null;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      try {
        const client = new MongoClient(uri, {
          serverSelectionTimeoutMS: 4000,
          connectTimeoutMS: 4000,
        });
        await client.connect();
        const dbName = process.env.MONGODB_DB_NAME?.trim() || 'casabus_db';
        const database = client.db(dbName);
        await Promise.all([
          database.collection('bus_telemetry').createIndex({ runId: 1, recordedAt: -1 }),
          database.collection('bus_telemetry').createIndex({ routeId: 1, recordedAt: -1 }),
          database.collection('bus_telemetry').createIndex({ busId: 1, recordedAt: -1 }),
          database.collection('stop_passage_events').createIndex({ routeId: 1, recordedAt: -1 }),
          database.collection('ml_prediction_audits').createIndex({ routeId: 1, recordedAt: -1 }),
          database.collection('operator_action_logs').createIndex({ recordedAt: -1 }),
        ]);
        this.client = client;
        this.db = database;
        this.lastError = null;
        return database;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'MongoDB connection error';
        console.error('[MongoDB] Connection failed:', this.lastError);
        return null;
      } finally {
        this.connecting = null;
      }
    })();

    return this.connecting;
  }

  public async getStatus(): Promise<MongoTelemetryStatus> {
    if (!this.isConfigured()) {
      return {
        configured: false,
        connected: false,
        database: null,
        collections: {
          busTelemetry: 0,
          stopPassages: 0,
          mlPredictionAudits: 0,
          operatorActionLogs: 0,
        },
        lastError: null,
        note: 'Set MONGODB_URI in environment variables to enable live MongoDB time-series telemetry persistence.',
      };
    }

    const db = await this.getDb();
    if (!db) {
      return {
        configured: true,
        connected: false,
        database: process.env.MONGODB_DB_NAME?.trim() || 'casabus_db',
        collections: {
          busTelemetry: 0,
          stopPassages: 0,
          mlPredictionAudits: 0,
          operatorActionLogs: 0,
        },
        lastError: this.lastError || 'Unable to connect to MongoDB URI.',
        note: 'MongoDB URI is configured but unreachable from this host.',
      };
    }

    try {
      const [busTelemetry, stopPassages, mlPredictionAudits, operatorActionLogs] = await Promise.all([
        db.collection('bus_telemetry').estimatedDocumentCount(),
        db.collection('stop_passage_events').estimatedDocumentCount(),
        db.collection('ml_prediction_audits').estimatedDocumentCount(),
        db.collection('operator_action_logs').estimatedDocumentCount(),
      ]);
      return {
        configured: true,
        connected: true,
        database: db.databaseName,
        collections: {
          busTelemetry,
          stopPassages,
          mlPredictionAudits,
          operatorActionLogs,
        },
        lastError: null,
        note: 'Live MongoDB telemetry ingestion active.',
      };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'MongoDB query failed';
      return {
        configured: true,
        connected: false,
        database: db.databaseName,
        collections: {
          busTelemetry: 0,
          stopPassages: 0,
          mlPredictionAudits: 0,
          operatorActionLogs: 0,
        },
        lastError: this.lastError,
        note: 'MongoDB error during status probe.',
      };
    }
  }

  public async recordTelemetrySnapshot(runId: string, snap: SimulationSnapshot): Promise<void> {
    const simSec = Math.round(snap.config.simTimeSec);
    if (simSec >= this.lastFramePersistedSimSec && simSec - this.lastFramePersistedSimSec < 10) {
      return;
    }
    this.lastFramePersistedSimSec = simSec;

    const db = await this.getDb();
    if (!db || snap.buses.length === 0) return;

    const recordedAt = new Date();
    const docs = snap.buses.map((b) => ({
      runId,
      busId: b.busId,
      fleetCode: b.fleetCode,
      routeId: b.routeId,
      routeShortName: b.routeShortName,
      direction: b.direction,
      tripId: b.tripId,
      tripCount: b.tripCount,
      lat: b.lat,
      lng: b.lng,
      speedKmh: b.speedKmh,
      forwardHeadwaySec: b.forwardHeadwaySec,
      physicalSpacingMeters: b.physicalSpacingMeters,
      bunchingStatus: b.bunchingStatus,
      sumoEdgeId: b.sumoEdgeId,
      sumoLaneIndex: b.sumoLaneIndex,
      passengerLoad: b.passengerLoad,
      simTimeSec: simSec,
      recordedAt,
    }));

    try {
      await db.collection('bus_telemetry').insertMany(docs, { ordered: false });

      if (snap.mlDiagnostics.recentAudits.length > 0) {
        const latestAudits = snap.mlDiagnostics.recentAudits.slice(0, 12).map((a) => ({
          ...a,
          runId,
          engine: snap.mlDiagnostics.engine,
          recordedAt,
        }));
        await db.collection('ml_prediction_audits').insertMany(latestAudits, { ordered: false });
      }
    } catch (err) {
      console.error('[MongoDB] Telemetry batch write error:', err);
    }
  }

  public async recordStopPassage(
    routeId: string,
    busId: string,
    fleetCode: string,
    passage: StopPassageRecord
  ): Promise<void> {
    const db = await this.getDb();
    if (!db) return;
    try {
      await db.collection('stop_passage_events').insertOne({
        routeId,
        busId,
        fleetCode,
        ...passage,
        recordedAt: new Date(),
      });
    } catch {
      // non-fatal
    }
  }

  public async recordOperatorAudit(entry: OperatorAuditLogInput): Promise<void> {
    const record = { ...entry, recordedAt: new Date().toISOString() };
    this.inMemoryAuditBuffer.unshift(record);
    if (this.inMemoryAuditBuffer.length > 100) this.inMemoryAuditBuffer.pop();

    const db = await this.getDb();
    if (!db) return;
    try {
      await db.collection('operator_action_logs').insertOne({
        ...entry,
        recordedAt: new Date(),
      });
    } catch (err) {
      console.error('[MongoDB] Audit log write failed:', err);
    }
  }

  public async getBusTelemetryHistory(busId: string, limit = 60) {
    const db = await this.getDb();
    if (!db) return [];
    return db
      .collection('bus_telemetry')
      .find({ busId })
      .sort({ recordedAt: -1 })
      .limit(Math.min(200, limit))
      .toArray();
  }

  public async getOperatorAuditLogs(limit = 50) {
    const db = await this.getDb();
    if (!db) return this.inMemoryAuditBuffer.slice(0, limit);
    return db
      .collection('operator_action_logs')
      .find({})
      .sort({ recordedAt: -1 })
      .limit(Math.min(200, limit))
      .toArray();
  }
}

export const mongoTelemetry = new MongoTelemetryService();

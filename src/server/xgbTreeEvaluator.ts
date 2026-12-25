import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';

interface XgbTree {
  left_children: number[];
  right_children: number[];
  split_indices: number[];
  split_conditions: number[];
  base_weights: number[];
  default_left?: number[];
}

interface XgbModelJson {
  learner: {
    feature_names?: string[];
    gradient_booster: {
      model: {
        trees: XgbTree[];
      };
    };
    learner_model_param: {
      base_score: string;
    };
    objective: {
      name: string;
    };
  };
  training_summary?: {
    metric?: string;
    feature_importance_gain?: Record<string, number>;
    n_trees?: number;
    max_depth?: number;
    training_samples?: number;
    training_source?: string;
  };
}

export interface FastApiBusBatchItem {
  bus_id: string;
  segments: {
    kinematic_base_sec: number;
    seg_dist_m: number;
    live_speed_mps: number;
    link_speed_mps: number;
    congestion_idx: number;
    demand_factor: number;
    stop_q_factor: number;
    waiting_pax: number;
    load_ratio: number;
    forward_headway_sec: number;
    is_next_stop: number;
  }[];
  bunch_features: {
    headway_ratio: number;
    physical_spacing_m: number;
    closing_speed_kmh: number;
    queue_imbalance: number;
    stop_q_factor: number;
    congestion_idx: number;
    demand_factor: number;
  };
}

export interface FastApiBusPrediction {
  bus_id: string;
  segment_eta_sec: number[];
  bunching_prob: number;
}

class NativeXGBoostBooster {
  private trees: XgbTree[];
  private baseMargin: number;
  private isLogistic: boolean;
  public readonly numTrees: number;
  public readonly maxDepth: number;
  public readonly trainingSamples: number;
  public readonly trainingSource: string;
  public readonly featureImportance: Record<string, number>;

  constructor(jsonPath: string) {
    const raw = fs.readFileSync(jsonPath, 'utf-8');
    const parsed = JSON.parse(raw) as XgbModelJson;
    this.trees = parsed.learner.gradient_booster.model.trees;
    this.isLogistic = parsed.learner.objective.name === 'binary:logistic';
    const rawBase = Number(parsed.learner.learner_model_param.base_score || '0.5');
    if (this.isLogistic) {
      const p = Math.max(0.001, Math.min(0.999, rawBase));
      this.baseMargin = Math.log(p / (1 - p));
    } else {
      this.baseMargin = Number.isFinite(rawBase) ? rawBase : 0;
    }
    this.numTrees = this.trees.length;
    this.maxDepth = parsed.training_summary?.max_depth ?? 4;
    this.trainingSamples = parsed.training_summary?.training_samples ?? 0;
    this.trainingSource =
      parsed.training_summary?.training_source ?? 'Casabus Simulator Rollouts';
    this.featureImportance = parsed.training_summary?.feature_importance_gain ?? {};
  }

  public predictRow(features: number[]): number {
    let margin = this.baseMargin;
    for (let t = 0; t < this.trees.length; t++) {
      const tree = this.trees[t];
      const lc = tree.left_children;
      const rc = tree.right_children;
      const si = tree.split_indices;
      const sc = tree.split_conditions;
      const bw = tree.base_weights;
      let node = 0;
      let guard = 0;
      while (node >= 0 && lc[node] !== -1 && guard < 32) {
        const val = features[si[node]];
        if (!Number.isFinite(val)) {
          node = (tree.default_left?.[node] ?? 1) ? lc[node] : rc[node];
        } else {
          node = val < sc[node] ? lc[node] : rc[node];
        }
        guard++;
      }
      if (node >= 0 && node < bw.length) {
        margin += bw[node];
      }
    }

    if (this.isLogistic) {
      const clamped = Math.max(-18, Math.min(18, margin));
      return 1 / (1 + Math.exp(-clamped));
    }
    return margin;
  }
}

export class XGBoostPredictionRuntime {
  private etaBooster: NativeXGBoostBooster;
  private bunchBooster: NativeXGBoostBooster;
  public readonly fastapiUrl: string;
  public fastapiConnected = false;
  public xgboostVersion = '2.1.2-json-trees';
  private fastApiResults: Record<string, FastApiBusPrediction> = {};
  private lastProbeMs = 0;
  private offlineProbeFailures = 0;
  private inFlightBatch = false;
  private pythonProcess: ChildProcess | null = null;

  constructor() {
    const artifactsDir = this.resolveArtifactsDir();
    this.etaBooster = new NativeXGBoostBooster(path.join(artifactsDir, 'xgb_link_eta.json'));
    this.bunchBooster = new NativeXGBoostBooster(path.join(artifactsDir, 'xgb_bunching.json'));
    this.fastapiUrl =
      process.env.ML_SERVICE_URL || process.env.FASTAPI_ML_URL || 'http://127.0.0.1:8000';
  }

  private resolveArtifactsDir(): string {
    const candidates = [
      path.resolve(import.meta.dirname, '../../ml_service/artifacts'),
      path.resolve(process.cwd(), 'ml_service/artifacts'),
    ];
    for (const dir of candidates) {
      if (fs.existsSync(path.join(dir, 'xgb_link_eta.json'))) {
        return dir;
      }
    }
    throw new Error('Could not locate ml_service/artifacts/xgb_link_eta.json');
  }

  public tryStartLocalFastApiIfAvailable(): void {
    if (this.pythonProcess || process.env.DISABLE_AUTO_FASTAPI === '1') return;
    // Never auto-spawn local Python in Cloud Run / production containers unless explicitly requested
    const isProductionOrCloudRun =
      process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE);
    if (isProductionOrCloudRun && process.env.AUTO_START_FASTAPI !== '1') {
      return;
    }

    // Probe whether Python has fastapi + xgboost installed locally; if yes, spawn uvicorn cleanly
    try {
      const probe = spawn('python3', ['-c', 'import fastapi, uvicorn, xgboost'], {
        stdio: 'ignore',
      });
      probe.on('error', () => {
        // python3 not installed in environment; rely on embedded XGBoost JSON trees
      });
      probe.on('exit', (code) => {
        if (code !== 0) return;
        try {
          const proc = spawn(
            'python3',
            ['-m', 'uvicorn', 'ml_service.app:app', '--host', '127.0.0.1', '--port', '8000'],
            {
              cwd: path.resolve(import.meta.dirname, '../..'),
              stdio: 'ignore',
            }
          );
          this.pythonProcess = proc;
          proc.on('error', () => {
            this.pythonProcess = null;
            this.fastapiConnected = false;
          });
          proc.on('exit', () => {
            this.pythonProcess = null;
            this.fastapiConnected = false;
          });
        } catch {
          this.pythonProcess = null;
          this.fastapiConnected = false;
        }
      });
    } catch {
      // Ignore spawn failure when python3 is absent
    }
  }

  public get numTreesEta(): number {
    return this.etaBooster.numTrees;
  }

  public get numTreesBunching(): number {
    return this.bunchBooster.numTrees;
  }

  public get maxDepth(): number {
    return this.etaBooster.maxDepth;
  }

  public get trainingSamples(): number {
    return this.etaBooster.trainingSamples;
  }

  public get trainingSource(): string {
    return this.etaBooster.trainingSource;
  }

  public get etaFeatureImportance(): Record<string, number> {
    return this.etaBooster.featureImportance;
  }

  public get bunchFeatureImportance(): Record<string, number> {
    return this.bunchBooster.featureImportance;
  }

  public predictSegmentResidualLocal(features: number[]): number {
    return Math.max(0, this.etaBooster.predictRow(features));
  }

  public predictBunchingProbLocal(features: number[]): number {
    return Math.max(0.01, Math.min(0.99, this.bunchBooster.predictRow(features)));
  }

  public getFastApiBusPrediction(busId: string): FastApiBusPrediction | null {
    if (!this.fastapiConnected) return null;
    return this.fastApiResults[busId] ?? null;
  }

  public async probeAndSyncBatch(items: FastApiBusBatchItem[]): Promise<void> {
    if (this.inFlightBatch) return;
    const now = Date.now();
    const backoffMs = Math.min(60000, 5000 * Math.pow(2, Math.min(4, this.offlineProbeFailures)));
    if (!this.fastapiConnected && now - this.lastProbeMs < backoffMs) {
      return;
    }
    this.lastProbeMs = now;
    this.inFlightBatch = true;

    try {
      if (!this.fastapiConnected) {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 600);
        const hRes = await fetch(`${this.fastapiUrl}/health`, { signal: ctrl.signal });
        clearTimeout(t);
        if (!hRes.ok) {
          this.fastapiConnected = false;
          this.offlineProbeFailures += 1;
          return;
        }
        const hData = (await hRes.json()) as { ok?: boolean; xgboostVersion?: string };
        this.fastapiConnected = Boolean(hData.ok);
        if (this.fastapiConnected) {
          this.offlineProbeFailures = 0;
        } else {
          this.offlineProbeFailures += 1;
        }
        if (hData.xgboostVersion) {
          this.xgboostVersion = `${hData.xgboostVersion} (FastAPI)`;
        }
      }

      if (this.fastapiConnected && items.length > 0) {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 900);
        const res = await fetch(`${this.fastapiUrl}/predict/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items }),
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (!res.ok) {
          this.fastapiConnected = false;
          this.offlineProbeFailures += 1;
          return;
        }
        const data = (await res.json()) as { results?: FastApiBusPrediction[] };
        if (Array.isArray(data.results)) {
          const nextMap: Record<string, FastApiBusPrediction> = {};
          for (const item of data.results) {
            nextMap[item.bus_id] = item;
          }
          this.fastApiResults = nextMap;
        }
      }
    } catch {
      this.fastapiConnected = false;
      this.offlineProbeFailures += 1;
    } finally {
      this.inFlightBatch = false;
    }
  }
}

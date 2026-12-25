import { execSync, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { BusNetworkSimulator, TraciOutgoingCommand } from './simulator.ts';
import { generateSumoBundle } from './sumoExporter.ts';

export interface EmbeddedSumoStatus {
  installed: boolean;
  running: boolean;
  pid: number | null;
  sumoVersion: string | null;
  step: number;
  activeVehicles: number;
  lastError: string | null;
}

export class EmbeddedSumoRunner {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private simulator: BusNetworkSimulator;
  private onFrameCallback: () => void;
  private runtimeDir = path.resolve(process.cwd(), 'data/sumo_runtime');
  private installed = false;
  private sumoVersion: string | null = null;
  private step = 0;
  private activeVehicles = 0;
  private lastError: string | null = null;
  private stdoutBuffer = '';

  constructor(simulator: BusNetworkSimulator, onFrameCallback: () => void) {
    this.simulator = simulator;
    this.onFrameCallback = onFrameCallback;
    this.detectSumoBinary();
  }

  private detectSumoBinary(): void {
    try {
      const ver = execSync('sumo --version', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execSync('which netconvert', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const firstLine = ver.split('\n')[0]?.trim() || 'Eclipse SUMO';
      this.sumoVersion = firstLine;
      this.installed = true;
    } catch {
      this.installed = false;
      this.sumoVersion = null;
    }
  }

  public getStatus(): EmbeddedSumoStatus {
    return {
      installed: this.installed,
      running: this.proc !== null && !this.proc.killed,
      pid: this.proc?.pid ?? null,
      sumoVersion: this.sumoVersion,
      step: this.step,
      activeVehicles: this.activeVehicles,
      lastError: this.lastError,
    };
  }

  public start(): { ok: boolean; message: string } {
    if (!this.installed) {
      return { ok: false, message: 'Eclipse SUMO binary not installed on host.' };
    }
    if (this.proc && !this.proc.killed) {
      return { ok: true, message: 'Eclipse SUMO is already running.' };
    }

    try {
      this.lastError = null;
      fs.mkdirSync(this.runtimeDir, { recursive: true });
      const snap = this.simulator.getSnapshot();
      const bundle = generateSumoBundle(this.simulator.getRoutes(), snap.buses);
      for (const [filename, content] of Object.entries(bundle)) {
        fs.writeFileSync(path.join(this.runtimeDir, filename), content, 'utf8');
      }

      execSync(
        'netconvert --node-files=casabus.nod.xml --edge-files=casabus.edg.xml --connection-files=casabus.con.xml --proj.utm=true --geometry.remove=false --no-turnarounds.tls=false -o casabus.net.xml',
        { cwd: this.runtimeDir, stdio: ['ignore', 'pipe', 'pipe'] }
      );

      const scriptPath = path.resolve(process.cwd(), 'scripts/run_live_sumo.py');
      const child = spawn(
        'python3',
        [
          scriptPath,
          '--cfg',
          path.join(this.runtimeDir, 'casabus_traci.sumocfg'),
          '--net',
          path.join(this.runtimeDir, 'casabus.net.xml'),
          '--fleet',
          path.join(this.runtimeDir, 'casabus_fleet.json'),
        ],
        {
          env: {
            ...process.env,
            SUMO_HOME: process.env.SUMO_HOME || '/usr/share/sumo',
            PYTHONPATH: process.env.PYTHONPATH || '/usr/share/sumo/tools',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        }
      );

      this.proc = child;
      this.stdoutBuffer = '';

      child.stdout.on('data', (chunk: Buffer) => {
        this.stdoutBuffer += chunk.toString('utf8');
        const lines = this.stdoutBuffer.split('\n');
        this.stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const msg = JSON.parse(trimmed);
            if (msg.type === 'sumo:ready') {
              this.simulator.onTraciConnected(`embedded-sumo:${child.pid ?? 'local'}`);
              this.sendCommand(this.simulator.getTraciSyncConfigPacket());
              this.sendCommand({
                type: 'sim:setRunning',
                running: this.simulator.getSnapshot().config.running,
              });
            } else if (msg.type === 'traci:frame') {
              this.step = Number(msg.step ?? this.step + 1);
              this.activeVehicles = Array.isArray(msg.vehicles) ? msg.vehicles.length : 0;
              this.simulator.ingestTraciFrame(msg);
              this.onFrameCallback();
            }
          } catch {
            // Ignore malformed stdout lines
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (text && text.toLowerCase().includes('error')) {
          this.lastError = text.slice(0, 300);
        }
      });

      child.on('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          this.simulator.onTraciDisconnected();
          if (code !== 0 && code !== null && !this.lastError) {
            this.lastError = `SUMO exited with code ${code}`;
          }
        }
      });

      return { ok: true, message: 'Eclipse SUMO 1.15.0 engine started.' };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to launch SUMO.';
      return { ok: false, message: this.lastError };
    }
  }

  public stop(): void {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.write(JSON.stringify({ type: 'sim:shutdown' }) + '\n');
      } catch {
        // ignore
      }
      const p = this.proc;
      setTimeout(() => {
        if (!p.killed) p.kill('SIGTERM');
      }, 250);
    }
    this.proc = null;
    this.simulator.onTraciDisconnected();
  }

  public restart(): { ok: boolean; message: string } {
    this.stop();
    return this.start();
  }

  public resetStepCounter(): void {
    this.step = 0;
  }

  public sendCommand(cmd: TraciOutgoingCommand | { type: 'sim:setRunning'; running: boolean }): void {
    if (!this.proc || this.proc.killed) return;
    try {
      this.proc.stdin.write(JSON.stringify(cmd) + '\n');
    } catch {
      // ignore broken pipe
    }
  }
}

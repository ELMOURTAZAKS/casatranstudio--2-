import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, wsUrl as buildWsUrl } from '../lib/apiConfig';
import { playCriticalCue } from '../lib/alertCue';
import { authFetch } from '../lib/firebase';
import {
  initialStackState,
  reduceStack,
  type NotificationCategory,
  type NotificationItem,
  type NotificationLevel,
  type StackState,
} from '../shared/notificationStack';
import type {
  DemandRegime,
  HoldingPolicy,
  SimSourceMode,
  SimulationSnapshot,
  TrafficScenario,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types';

export function useTransitStream() {
  const [snapshot, setSnapshot] = useState<SimulationSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [httpHealthy, setHttpHealthy] = useState(false);
  const [runtimeMapsKey, setRuntimeMapsKey] = useState('');
  const [clientConfigLoaded, setClientConfigLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Notification stack (task 4.4, ui-ux-hardening): reducer-backed visible
  // stack plus session alert history, clock-injected through reduceStack.
  const [stackState, setStackState] = useState<StackState>(initialStackState);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const backendHealthyRef = useRef(true);
  const traciConnectedRef = useRef<boolean | null>(null);
  const bunchingSeverityRef = useRef<'NONE' | 'WARNING' | 'SEVERE'>('NONE');
  const seenHoldEventIdsRef = useRef<Set<string> | null>(null);

  const pushNotice = useCallback(
    (
      level: NotificationLevel,
      message: string,
      category: NotificationCategory = 'system',
    ) => {
      setStackState((prev) =>
        reduceStack(prev, { type: 'push', item: { level, category, message } }, Date.now()),
      );
      if (level === 'critical') playCriticalCue();
    },
    [],
  );

  const dismissNotice = useCallback((id: string) => {
    setStackState((prev) => reduceStack(prev, { type: 'dismiss', id }, Date.now()));
  }, []);

  const clearAlertHistory = useCallback(() => {
    setStackState((prev) => reduceStack(prev, { type: 'clearHistory' }, Date.now()));
  }, []);

  // 1-second tick expires info/warning items past AUTO_DISMISS_MS.
  useEffect(() => {
    const timer = setInterval(() => {
      setStackState((prev) => reduceStack(prev, { type: 'tick' }, Date.now()));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const [runHistory, setRunHistory] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('casabus_run_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const persistSnapshotRun = useCallback((snap: SimulationSnapshot) => {
    try {
      setRunHistory((prev) => {
        const entry = {
          runId: snap.config.simClockBaseSec,
          timeSec: snap.config.simTimeSec,
          kpis: snap.kpis,
          timestamp: Date.now(),
        };
        const updated = [entry, ...prev.filter((p: any) => p.runId !== entry.runId).slice(0, 49)];
        localStorage.setItem('casabus_run_history', JSON.stringify(updated));
        return updated;
      });
    } catch {
      // Ignore quota errors
    }
  }, []);

  const fetchSnapshot = useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await fetch(apiUrl('/api/v1/simulation/snapshot'), { signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        throw new Error('Simulation API returned non-JSON response.');
      }
      const data = (await res.json()) as SimulationSnapshot;
      setSnapshot(data);
      persistSnapshotRun(data);
      setHttpHealthy(true);
      backendHealthyRef.current = true;
      setError(null);
      return true;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return false;
      const reason =
        err instanceof Error ? err.message : 'Unable to reach simulation server.';
      setHttpHealthy(false);
      setError((prev) => prev ?? reason);
      // One system-category error per healthy -> unhealthy transition so the
      // polling fallback never floods the stack.
      if (backendHealthyRef.current) {
        backendHealthyRef.current = false;
        pushNotice('error', `Backend unreachable: ${reason}`, 'system');
      }
      return false;
    }
  }, [persistSnapshotRun, pushNotice]);

  const sendCommand = useCallback(async (cmd: WsClientMessage): Promise<boolean> => {
    try {
      const res = await authFetch('/api/v1/simulation/commands', {
        method: 'POST',
        body: JSON.stringify(cmd),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; snapshot?: SimulationSnapshot };
        if (data?.snapshot) {
          setSnapshot(data.snapshot);
          persistSnapshotRun(data.snapshot);
          setHttpHealthy(true);
          setError(null);
        }
        return true;
      }

      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 401) {
        pushNotice(
          'warning',
          'Sign in with Google from the top bar to control the live simulation.',
          'system',
        );
      } else if (res.status === 403) {
        pushNotice(
          'error',
          payload.error || 'Your current role does not permit live dispatch controls.',
          'system',
        );
      } else if (payload.error) {
        pushNotice('error', payload.error, 'system');
      }
      return false;
    } catch {
      pushNotice('error', 'Dispatch command could not reach the backend.', 'system');
      return false;
    }
  }, [persistSnapshotRun, pushNotice]);

  useEffect(() => {
    let unmounted = false;
    const controller = new AbortController();

    fetch(apiUrl('/api/v1/client-config'), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: { googleMapsApiKey?: string } | null) => {
        if (!unmounted && cfg?.googleMapsApiKey) {
          setRuntimeMapsKey(cfg.googleMapsApiKey);
        }
      })
      .catch(() => {
        // Fallback to build-time env var
      })
      .finally(() => {
        if (!unmounted) setClientConfigLoaded(true);
      });

    let retryTimer: number | null = null;
    const hydrate = async () => {
      if (unmounted) return;
      const ok = await fetchSnapshot(controller.signal);
      if (!ok && !unmounted) {
        retryTimer = window.setTimeout(hydrate, 1500);
      }
    };
    hydrate();

    const connectWs = () => {
      if (unmounted) return;
      try {
        const targetWsUrl = buildWsUrl('/ws');
        const ws = new WebSocket(targetWsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!unmounted) {
            setWsConnected(true);
            setError(null);
          }
        };

        ws.onmessage = (event) => {
          if (unmounted) return;
          try {
            const msg = JSON.parse(event.data) as WsServerMessage;
            if (msg.type === 'snapshot') {
              setSnapshot(msg.payload);
              persistSnapshotRun(msg.payload);
              setHttpHealthy(true);
            } else if (msg.type === 'notice') {
              pushNotice(msg.level, msg.message, 'system');
            }
          } catch {
            // Ignore malformed WS packets
          }
        };

        ws.onerror = () => {
          if (!unmounted) setWsConnected(false);
        };

        ws.onclose = () => {
          if (unmounted) return;
          setWsConnected(false);
          reconnectTimerRef.current = window.setTimeout(connectWs, 3000);
        };
      } catch {
        setWsConnected(false);
      }
    };

    connectWs();

    return () => {
      unmounted = true;
      controller.abort();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, [fetchSnapshot, persistSnapshotRun, pushNotice]);

  // Snapshot-driven operational notifications (task 4.4): SUMO link
  // transitions, bunching escalation to SEVERE, and hold acknowledgments.
  useEffect(() => {
    if (!snapshot) return;

    const connected = snapshot.traciStatus?.connected === true;
    const prevConnected = traciConnectedRef.current;
    traciConnectedRef.current = connected;
    if (prevConnected !== null && prevConnected !== connected) {
      if (connected) {
        pushNotice('info', 'SUMO TraCI link restored — live street data resumed.', 'system');
      } else {
        pushNotice(
          'warning',
          'SUMO TraCI link lost — falling back to internal physics simulation.',
          'system',
        );
      }
    }

    const severe =
      (snapshot.corridorKpis ?? []).some((kpi) => kpi.bunchingSeverity?.worstSeverity === 'SEVERE') ||
      (snapshot.bunchingTrend.length > 0 &&
        snapshot.bunchingTrend[snapshot.bunchingTrend.length - 1].spacingBunchedCount > 0 &&
        snapshot.kpis.spacingBunchedCount >= Math.max(2, Math.floor(snapshot.kpis.totalBuses / 5)));
    const severity: 'NONE' | 'WARNING' | 'SEVERE' = severe
      ? 'SEVERE'
      : (snapshot.corridorKpis ?? []).some((kpi) => kpi.bunchingSeverity?.worstSeverity === 'WARNING') ||
          (snapshot.bunchingTrend.length > 0 &&
            snapshot.bunchingTrend[snapshot.bunchingTrend.length - 1].spacingBunchedCount > 0)
      ? 'WARNING'
      : 'NONE';
    // Bunching severity tracked internally (used by AppShell badge and Analytics view)
    // but NOT surfaced as toast notifications — the Live map already shows bunching
    // visually on every bus. Toasts were too noisy since bunching is nearly constant.
    bunchingSeverityRef.current = severity;

    const events = snapshot.holdingEvents ?? [];
    if (seenHoldEventIdsRef.current === null) {
      // Baseline the existing hold log once so only new holds notify.
      seenHoldEventIdsRef.current = new Set(events.map((event) => event.id));
    } else {
      const seen = seenHoldEventIdsRef.current;
      for (const event of events) {
        if (!seen.has(event.id)) {
          seen.add(event.id);
          pushNotice('info', `Hold applied to ${event.busId}`, 'operational');
        }
      }
    }
  }, [snapshot, pushNotice]);

  useEffect(() => {
    if (wsConnected) return;
    // Poll every 3s when WS is down (was 1s — reduces request spam and 499 cancellations)
    const pollTimer = window.setInterval(() => {
      void fetchSnapshot();
    }, 3000);
    return () => window.clearInterval(pollTimer);
  }, [wsConnected, fetchSnapshot]);

  const refreshSnapshot = useCallback(async () => {
    await fetchSnapshot();
  }, [fetchSnapshot]);

  const resetSim = useCallback(async () => {
    try {
      localStorage.removeItem('casabus_run_history');
    } catch {
      // Ignore storage errors
    }
    setRunHistory([]);
    await sendCommand({ type: 'sim:reset' });
    await fetchSnapshot();
  }, [sendCommand, fetchSnapshot]);

  return {
    snapshot,
    runHistory,
    connected: wsConnected || httpHealthy,
    wsConnected,
    runtimeMapsKey,
    clientConfigLoaded,
    error,
    // Notification stack API (task 4.4).
    notifications: stackState.visible,
    alertHistory: stackState.history,
    clearAlertHistory,
    // Compatibility view of the oldest visible notification for surfaces
    // still reading a single notice slot (replaced fully by task 4.6).
    notice: (stackState.visible[0] as NotificationItem | null) ?? null,
    dismissNotice,
    pushNotice,
    refreshSnapshot,
    setRunning: (running: boolean) => sendCommand({ type: 'sim:setRunning', running }),
    setSpeed: (speedMultiplier: number) => sendCommand({ type: 'sim:setSpeed', speedMultiplier }),
    setMaxBusSpeed: (maxBusSpeedKmh: number) => sendCommand({ type: 'sim:setMaxBusSpeed', maxBusSpeedKmh } as any),
    setDemandRegime: (demandRegime: DemandRegime) =>
      sendCommand({ type: 'sim:setDemand', demandRegime }),
    setTrafficScenario: (scenario: TrafficScenario) =>
      sendCommand({ type: 'sim:setScenario', scenario }),
    setTrafficIntensity: (intensity: number) =>
      sendCommand({ type: 'sim:setTrafficIntensity', intensity }),
    resetSim,
    perturbBus: (busId: string, delaySec: number) =>
      sendCommand({ type: 'sim:perturb', busId, delaySec }),
    surgeStop: (routeId: string, stopId: string, extraPax: number) =>
      sendCommand({ type: 'sim:surgeStop', routeId, stopId, extraPax }),
    setAutoEqualize: (enabled: boolean) =>
      sendCommand({ type: 'control:setAutoEqualize', enabled }),
    setHoldingPolicy: (policy: HoldingPolicy) =>
      sendCommand({ type: 'control:setHoldingPolicy', policy }),
    applyHold: async (busId: string, holdSec: number) => {
      const ok = await sendCommand({ type: 'control:applyHold', busId, holdSec });
      // Applied-hold acknowledgments also arrive via holdingEvents; release
      // events do not, so acknowledge them here.
      return ok;
    },
    releaseHold: async (busId: string) => {
      const ok = await sendCommand({ type: 'control:releaseHold', busId });
      if (ok) pushNotice('info', `Hold released from ${busId}`, 'operational');
      return ok;
    },
    setSourceMode: (sourceMode: SimSourceMode) =>
      sendCommand({ type: 'sim:setSourceMode', sourceMode }),
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, wsUrl as buildWsUrl } from '../lib/apiConfig';
import { authFetch } from '../lib/firebase';
import type {
  DemandRegime,
  HoldingPolicy,
  SimSourceMode,
  SimulationSnapshot,
  TrafficScenario,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types';

export interface NoticeBanner {
  id: number;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export function useTransitStream() {
  const [snapshot, setSnapshot] = useState<SimulationSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [httpHealthy, setHttpHealthy] = useState(false);
  const [runtimeMapsKey, setRuntimeMapsKey] = useState('');
  const [clientConfigLoaded, setClientConfigLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeBanner | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);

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
      setError(null);
      return true;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return false;
      setHttpHealthy(false);
      setError((prev) =>
        prev ?? (err instanceof Error ? err.message : 'Unable to reach simulation server.')
      );
      return false;
    }
  }, [persistSnapshotRun]);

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
        setNotice({
          id: Date.now(),
          level: 'warning',
          message: 'Sign in with Google from the top bar to control the live simulation.',
        });
      } else if (res.status === 403) {
        setNotice({
          id: Date.now(),
          level: 'error',
          message: payload.error || 'Your current role does not permit live dispatch controls.',
        });
      } else if (payload.error) {
        setNotice({
          id: Date.now(),
          level: 'error',
          message: payload.error,
        });
      }
      return false;
    } catch {
      return false;
    }
  }, [persistSnapshotRun]);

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
              setNotice({ id: Date.now(), level: msg.level, message: msg.message });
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
  }, [fetchSnapshot, persistSnapshotRun]);

  useEffect(() => {
    if (wsConnected) return;
    const pollTimer = window.setInterval(() => {
      void fetchSnapshot();
    }, 1000);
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
    notice,
    dismissNotice: () => setNotice(null),
    pushNotice: (level: NoticeBanner['level'], message: string) =>
      setNotice({ id: Date.now(), level, message }),
    refreshSnapshot,
    setRunning: (running: boolean) => sendCommand({ type: 'sim:setRunning', running }),
    setSpeed: (speedMultiplier: number) => sendCommand({ type: 'sim:setSpeed', speedMultiplier }),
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
    applyHold: (busId: string, holdSec: number) =>
      sendCommand({ type: 'control:applyHold', busId, holdSec }),
    releaseHold: (busId: string) => sendCommand({ type: 'control:releaseHold', busId }),
    setSourceMode: (sourceMode: SimSourceMode) =>
      sendCommand({ type: 'sim:setSourceMode', sourceMode }),
  };
}

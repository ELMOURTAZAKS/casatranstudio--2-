# Casatran Studio — Semantic Code Review

**Verdict: NEEDS_CHANGES**

The platform is structurally sound: broadcast-first telemetry, Firebase JWT verification, RBAC at both the Spring security layer and controller layer, and meaningful test coverage on the simulator physics. However three confirmed bugs will cause visible failures in production — a field-name mismatch between the backend and the frontend's shared type for `CorridorKpi` will blank out the corridor ETA indicators for every user, the `BatchPredictionBus` type declares snake_case field names while `PredictionController` returns camelCase, and the Google Maps API key is committed to `.env` in the repository. These block ship. The remaining items are medium-to-low risk operational gaps.

**Watch for:**
- **confirmed** — `CorridorKpiService` puts `segmentEtaAvailable` / `terminalEtaAvailable` into the JSON block; `CorridorKpi` in `types.ts` and `CorridorProgressPanel.tsx` read `segmentEtaAvailability` / `terminalEtaAvailability`. Every corridor row in the panel will silently show `—` for both ETA flags.
- **confirmed** — `BatchPredictionBus.segment_eta_sec` / `terminal_eta_sec` (snake_case) versus `PredictionController` returning `segmentEtaSec` / `terminalEtaSec` (camelCase). `BusInspectorDrawer` reads `.terminal_eta_sec` and `.segment_eta_sec`, so Terminal ETA will always render `—`.
- **confirmed** — `VITE_GOOGLE_MAPS_API_KEY=AIzaSyCTGK-…` is committed to `.env` in the repo.
- **confirmed** — `SIMULATOR_INTERNAL_TOKEN` is empty in both `.env` and `.env.example`, leaving the simulator worker's GTFS import and reset endpoints unauthenticated in every environment unless the operator explicitly sets the variable.

---

## High-level view

The `CorridorKpi` frontend type and `CorridorProgressPanel` both reference `segmentEtaAvailability` / `terminalEtaAvailability`, but `CorridorKpiService.buildCorridorBlock()` serializes these as `segmentEtaAvailable` / `terminalEtaAvailable`. The mismatch is confirmed by reading both `CorridorKpiService.java:253–254` and `types.ts:331–332`. Every corridor ETA indicator will be falsy at runtime.

The `BatchPredictionBus` shared type uses snake_case (`segment_eta_sec`, `terminal_eta_sec`), while `PredictionController.buildFromSnapshot()` writes camelCase (`segmentEtaSec`, `terminalEtaSec`). `BusInspectorDrawer` reads `.terminal_eta_sec` from the response, which will be `undefined` on every response the Spring controller returns, so Terminal ETA in the inspector always shows `—`.

The committed Google Maps API key in `.env` is an infrastructure secret that should be rotated. The `.env.example` deliberately leaves it blank; someone added the real key to `.env` without the `.gitignore` catching it.

The simulator worker's GTFS import (`/api/gtfs/import`) and reset (`/api/gtfs/reset-casablanca`) are protected by `requireInternalToken` middleware, but that middleware is a no-op when `SIMULATOR_INTERNAL_TOKEN` is empty. The `.env` and `.env.example` both leave it empty. Any caller on the same network can invoke these destructive endpoints without authentication in all current deployments.

`TelemetryIngestionService.handleSnapshotMessage()` runs `CorridorKpiService.deriveCorridorKpis()` synchronously on the MQTT listener thread before the WebSocket broadcast. The derivation iterates every bus in every corridor and computes pairwise headway ratios. At 86 buses across 20 routes this is fast in practice, but it runs on every 500 ms snapshot frame with no timeout or circuit-breaker. A snapshot with unusual cardinality (e.g. 200 buses from SUMO TraCI) could add tens of milliseconds to every broadcast cycle.

`TransitDashboardWebSocketHandler` writes `latestEnvelopePayload`, `latestRawSnapshotJson`, and `latestCorridorKpisJson` as three separate `volatile` assignments. `SnapshotAndConfigController` reads both `latestRawSnapshotJson` and `latestCorridorKpisJson` and merges them, so an HTTP polling client can receive a snapshot where the corridor KPIs belong to the previous frame — a 500 ms staleness window on the merged response.

`start_sumo.sh` runs `netconvert` unconditionally on every invocation, even when `casabus.net.xml` already exists in `$WORK_DIR`, wasting 5–10 seconds on every restart.

---

<details>
<summary>Issues (9)</summary>

1. **CorridorKpi ETA field name mismatch** — `CorridorKpiService` serializes `segmentEtaAvailable` / `terminalEtaAvailable`; the TypeScript type and `CorridorProgressPanel` read `segmentEtaAvailability` / `terminalEtaAvailability`. Rename the Java keys to match the TypeScript interface, or rename the TypeScript interface to match Java — and update the shared type in a single commit.

2. **BatchPredictionBus camelCase/snake_case mismatch** — `PredictionController` returns `segmentEtaSec` / `terminalEtaSec`; the `BatchPredictionBus` interface and `BusInspectorDrawer` consume `segment_eta_sec` / `terminal_eta_sec`. Align the controller output with the TypeScript type, or update both sides together and audit every consumer of `BatchPredictionBus`.

3. **Google Maps API key committed to .env** — `VITE_GOOGLE_MAPS_API_KEY=AIzaSyCTGK-…` is in `.env`. Revoke and re-issue the key, add `.env` to `.gitignore` with a note that `.env.example` is the only committed template, and audit git history to determine whether the key was ever pushed to a remote.

4. **SIMULATOR_INTERNAL_TOKEN empty everywhere** — `makeInternalTokenMiddleware` is a documented no-op when the token is empty, and both `.env` and `.env.example` leave it empty. The simulator worker's GTFS import and reset endpoints are unauthenticated in all current deployments. Set a non-empty default in `docker-compose.yml` or the CI environment and document the production requirement explicitly in the README.

5. **CorridorKpiService runs synchronously on the MQTT broadcast thread** — `deriveCorridorKpis()` is called inline in `handleSnapshotMessage()` before `broadcastSnapshot()`. Add a short-circuit timeout or move the derivation to an async executor with a fallback to null, so a slow derivation cannot stall WebSocket fan-out.

6. **`volatile` fields updated in three separate writes** — `broadcastSnapshot()` writes `latestEnvelopePayload`, `latestRawSnapshotJson`, and `latestCorridorKpisJson` as three separate volatile assignments with no synchronization. A concurrent HTTP reader could observe a mix of values from adjacent snapshot frames. Wrap all three in a single `synchronized` block, or pack them into a single `AtomicReference<SnapshotState>`.

7. **`start_sumo.sh` runs netconvert unconditionally** — Step 6 rebuilds `casabus.net.xml` on every invocation even when the file already exists. Add a file-existence check before the `netconvert` invocation to skip the rebuild when the network file is already present.

8. **`loadProfile` called on every `onAuthStateChanged` including silent token refresh** — `AuthContext.tsx` calls `loadProfile` from `onAuthStateChanged`, which fires on every Firebase auth state event including periodic token refreshes. Each call issues a fresh `GET /api/v1/auth/me`, incrementing backend load proportional to the number of active sessions. Add an identity check (`user.uid === previousUser?.uid`) and skip the profile fetch when only the token was refreshed.

9. **MongoDB is a hard startup dependency with no documented failover** — Spring Boot fails to start if MongoDB is unreachable at startup because all Mongo repository beans initialize eagerly. Document this in the README and add `condition: service_healthy` on the MongoDB service in `docker-compose.yml`.

</details>

---

<details>
<summary>Details</summary>

## CorridorKpi ETA field name mismatch

`CorridorKpiService.buildCorridorBlock()` (line 253–254) writes:

```java
block.put("segmentEtaAvailable", anySegmentEta);
block.put("terminalEtaAvailable", anyTerminalEta);
```

The `CorridorKpi` TypeScript interface (`src/shared/types.ts`, lines 331–332) declares:

```ts
segmentEtaAvailability: boolean;
terminalEtaAvailability: boolean;
```

`CorridorProgressPanel.tsx` (lines 162–166) reads `kpi.segmentEtaAvailability` and `kpi.terminalEtaAvailability`. Since JavaScript property access on a missing key returns `undefined` (falsy), both ETA indicators render `—` for every corridor without any error or warning. The backend tests (`CorridorKpiServiceTest.java`, `TelemetryIngestionServiceBroadcastTest.java`) verify the Java-side key names correctly, so the mismatch is invisible in CI.

**Fix:** rename the Java keys from `segmentEtaAvailable` / `terminalEtaAvailable` to `segmentEtaAvailability` / `terminalEtaAvailability` in `CorridorKpiService.buildCorridorBlock()` (or rename in the TypeScript type), and update the Java tests accordingly.

## BatchPredictionBus camelCase/snake_case mismatch

`PredictionController.buildFromSnapshot()` writes:

```java
entry.put("segmentEtaSec", preds.path("nextStopEtaSec").asDouble(0));   // camelCase
entry.put("terminalEtaSec", preds.path("terminusEtaSec").asDouble(0));  // camelCase
```

The TypeScript `BatchPredictionBus` interface (`src/shared/types.ts`, lines 342–343) declares:

```ts
segment_eta_sec: number | null;
terminal_eta_sec: number | null;
```

`BusInspectorDrawer.tsx` (lines 730–731) reads `selectedBusBatch?.terminal_eta_sec`. Because `terminal_eta_sec` will be `undefined` on every response from the Spring controller, the Terminal ETA card always renders `—` and the engine label shows `awaiting batch` permanently. `segment_eta_sec` has the same problem anywhere it is consumed.

**Fix:** rename `segmentEtaSec` → `segment_eta_sec` and `terminalEtaSec` → `terminal_eta_sec` in `PredictionController.buildFromSnapshot()`, or update `BatchPredictionBus` to camelCase and audit all consumers.

## Google Maps API key committed to .env

`VITE_GOOGLE_MAPS_API_KEY=AIzaSyCTGK-awhbCoKi-AzDlHVyKDHEoR5Vpwpk` is present in `.env`. Vite bakes any `VITE_*` variable into the production bundle at build time, meaning the key is also embedded in every built asset. The `.env.example` deliberately leaves this field blank. The key needs to be revoked and reissued regardless of whether the file was pushed to a remote, because the build artifact already contains it.

## SIMULATOR_INTERNAL_TOKEN empty in all environments

`simulatorTokenMiddleware.ts` (line 22–26) explicitly treats an empty or undefined token as "dev mode — allow all callers." Both `.env` and `.env.example` leave `SIMULATOR_INTERNAL_TOKEN=` blank. The comment in both files documents this correctly for local dev, but there is no mechanism that enforces a non-empty value in staging or production. The endpoints this guards (`/api/gtfs/import`, `/api/gtfs/reset-casablanca`) are destructive — a reset wipes the entire Casablanca GTFS dataset.

The Spring Orchestrator's corresponding endpoints (`/api/v1/gtfs/import`, `/api/v1/gtfs/reset-casablanca`) are correctly guarded with `hasRole("ADMIN")`. The unprotected surface is the simulator worker's own HTTP API, which the Orchestrator calls via `SimulatorWorkerClient` as an internal service. The risk is that any process on the same Docker network can call these endpoints directly.

## CorridorKpiService on the MQTT broadcast thread

`TelemetryIngestionService.handleSnapshotMessage()` calls `corridorKpiService.deriveCorridorKpis(snapshotNode)` before `webSocketHandler.broadcastSnapshot()`. The derivation iterates all buses twice, allocates `BusFrame` lists per corridor, sorts each list, and scans `holdingEvents` for every corridor. At 86 buses / 20 routes this adds a few milliseconds per frame. With 200+ SUMO vehicles it could reach 20–50 ms on a 500 ms cycle. There is no timeout — a pathological snapshot stalls the broadcast rather than falling through to the existing try/catch degradation path that broadcasts without `corridorKpis`.

## Three-write volatile snapshot state

`TransitDashboardWebSocketHandler.broadcastSnapshot()` writes three separate `volatile` fields sequentially. Volatile guarantees visibility of individual writes, not atomicity across all three. `SnapshotAndConfigController` reads both `latestRawSnapshotJson` and `latestCorridorKpisJson` and merges them into the HTTP polling response — a request landing between the second and third write receives a snapshot from frame N merged with corridor KPIs from frame N-1. The practical impact is a one-cycle staleness window, but packing all three into a single `AtomicReference<SnapshotState>` eliminates the hazard without measurable cost.

## start_sumo.sh netconvert on every invocation

`start_sumo.sh` step 6 always runs `netconvert`, even when `casabus.net.xml` already exists in `$WORK_DIR`. Add an existence check:

```bash
if [ ! -f "$WORK_DIR/casabus.net.xml" ]; then
  netconvert ...
fi
```

This avoids the 5–10 second rebuild on subsequent launches, which matters for the development feedback loop where operators frequently restart the bridge to change scenarios.

## onAuthStateChanged profile refetch on token refresh

`AuthContext.tsx` registers `onAuthStateChanged(auth, (user) => { void loadProfile(user); })` (lines 71–74). Firebase fires this callback on every auth state transition, including the automatic token refresh every hour. Each firing triggers a fresh `authFetch('/api/v1/auth/me')`. With many active sessions, hourly refreshes generate a burst of functionally redundant profile fetches. Add a uid-equality check to skip the fetch when only the token changed:

```ts
onAuthStateChanged(auth, (newUser) => {
  setFirebaseUser(newUser);
  if (newUser?.uid !== previousUid) {
    void loadProfile(newUser);
  }
  previousUid = newUser?.uid ?? null;
});
```

## MongoDB startup dependency

Spring Boot will refuse to start if MongoDB is unreachable at startup — `spring-boot-starter-data-mongodb` initializes the connection pool eagerly and throws before the application context is fully loaded. `BusTelemetryRepository`, `StopPassageRepository`, `MlPredictionAuditRepository`, and `OperatorActionLogRepository` are all eagerly injected `MongoRepository` beans. Mid-session, all Mongo `save()` calls in `TelemetryIngestionService` are individually wrapped in try/catch, so a runtime outage degrades gracefully — but a startup failure is not documented as a hard requirement and the Docker healthcheck does not currently reflect this. Document MongoDB as a hard startup dependency and add a Docker `condition: service_healthy` on the MongoDB service in `docker-compose.yml`.

</details>

---

<details>
<summary>File map</summary>

| File | What changed (scope of review) |
|---|---|
| `src/shared/types.ts` | `CorridorKpi` interface declares `segmentEtaAvailability` / `terminalEtaAvailability`; `BatchPredictionBus` declares snake_case ETA fields |
| `src/components/CorridorProgressPanel.tsx` | Reads `kpi.segmentEtaAvailability` / `kpi.terminalEtaAvailability` — mismatches Java output |
| `src/components/BusInspectorDrawer.tsx` | Reads `selectedBusBatch.terminal_eta_sec` / `segment_eta_sec` — mismatches Spring controller output |
| `src/context/AuthContext.tsx` | `loadProfile` called on every `onAuthStateChanged` event including token refresh |
| `src/hooks/useTransitStream.ts` | `fetchSnapshot` uses plain `fetch` (intentional, public endpoint); polling fallback when WS disconnects |
| `src/components/RequireAuth.tsx` | Shows spinner during auth resolution; redirects unauthenticated users |
| `src/components/layout/AppShell.tsx` | AppShell blocked behind `RequireAuth`; no unauthenticated flash |
| `backend-spring/.../PredictionController.java` | Returns `segmentEtaSec` / `terminalEtaSec` (camelCase) — mismatches TypeScript type |
| `backend-spring/.../CorridorKpiService.java` | Serializes `segmentEtaAvailable` / `terminalEtaAvailable` — mismatches TypeScript type |
| `backend-spring/.../TelemetryIngestionService.java` | Synchronous corridor KPI derivation before broadcast; broadcast-first contract |
| `backend-spring/.../TransitDashboardWebSocketHandler.java` | Three separate `volatile` field writes in `broadcastSnapshot()` |
| `backend-spring/.../SecurityConfig.java` | RBAC rules, CORS, audit on 403 |
| `backend-spring/.../FirebaseUserResolver.java` | Race-safe find-or-create with duplicate-key catch |
| `backend-spring/.../OperatorActionAuditService.java` | Audit writes to MongoDB; write failure swallowed |
| `src/server/simulator.ts` | `applyHold` records holding event and enqueues `traci:hold` in TraCI mode |
| `src/server/simulatorWorker.ts` | MQTT command dispatch; TraCI WebSocket bridge |
| `src/server/simulatorTokenMiddleware.ts` | No-op when `SIMULATOR_INTERNAL_TOKEN` is empty |
| `scripts/traci_mqtt_bridge.py` | importlib path is repo-relative; inline fallback present |
| `scripts/start_sumo.sh` | netconvert runs unconditionally on every invocation |
| `.env` | Google Maps API key committed; `SIMULATOR_INTERNAL_TOKEN` empty |

Full diff: `git diff main` from the workspace root.

</details>

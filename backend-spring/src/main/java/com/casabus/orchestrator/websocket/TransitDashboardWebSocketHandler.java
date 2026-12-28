package com.casabus.orchestrator.websocket;

import com.casabus.orchestrator.service.SimulationCommandService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.ReentrantLock;

@Component
public class TransitDashboardWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(TransitDashboardWebSocketHandler.class);
    private final List<WebSocketSession> sessions = new CopyOnWriteArrayList<>();
    private final SimulationCommandService commandService;

    /**
     * All three snapshot fields are packed into a single record and updated
     * atomically via AtomicReference. This prevents the HTTP polling endpoint
     * from observing a mix of envelope/rawSnapshot from frame N and corridor
     * KPIs from frame N-1 when a snapshot update races with an HTTP read.
     */
    private record SnapshotState(
            String envelopePayload,
            String rawSnapshotJson,
            String corridorKpisJson
    ) {}

    private final AtomicReference<SnapshotState> latestSnapshot = new AtomicReference<>(null);

    /**
     * Requirement 2.1: sends to a single WebSocket session are serialized
     * through one dedicated lock per session id, so concurrent broadcasts can
     * never issue a second sendMessage while a session is mid-write (the
     * TEXT_PARTIAL_WRITING / TEXT_BUSY failure class).
     */
    private final Map<String, ReentrantLock> sessionLocks = new ConcurrentHashMap<>();

    /**
     * Requirement 2.2: sessions whose send failed are marked dead so the
     * active-session accessor can report the honest healthy-session count
     * even when eviction happens concurrently with a count read.
     */
    private final Set<String> deadSessions = ConcurrentHashMap.newKeySet();

    public TransitDashboardWebSocketHandler(SimulationCommandService commandService) {
        this.commandService = commandService;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        sessions.add(session);
        deadSessions.remove(session.getId());
        SnapshotState current = latestSnapshot.get();
        // Requirement 2.3: the cached envelope is delivered through the same
        // per-session serialization path as every later broadcast.
        if (current != null && current.envelopePayload() != null) {
            sendLocked(session, new TextMessage(current.envelopePayload()));
        }
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        log.debug("Received WS client frame on session {} (forwarding disabled; use HTTP commands API)", session.getId());
        sendLocked(session, new TextMessage(
                "{\"type\":\"notice\",\"level\":\"warning\",\"message\":\"Control commands require HTTP POST /api/v1/simulation/commands.\"}"
        ));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        cleanup(session);
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        cleanup(session);
        try {
            session.close(CloseStatus.SERVER_ERROR);
        } catch (IOException ignored) {
        }
    }

    public void broadcastSnapshot(String envelopePayload, String rawSnapshotJson) {
        broadcastSnapshot(envelopePayload, rawSnapshotJson, null);
    }

    /**
     * Atomically updates all snapshot state fields and broadcasts to WebSocket clients.
     * Using AtomicReference ensures HTTP polling clients always see a consistent
     * (envelope, raw, corridorKpis) triple from the same frame. Each per-session
     * send runs through {@link #sendLocked}, so one failing session evicts itself
     * without aborting delivery to the remaining open sessions.
     */
    public void broadcastSnapshot(String envelopePayload, String rawSnapshotJson, String corridorKpisJson) {
        latestSnapshot.set(new SnapshotState(envelopePayload, rawSnapshotJson, corridorKpisJson));
        if (sessions.isEmpty()) return;
        TextMessage message = new TextMessage(envelopePayload);
        for (WebSocketSession session : sessions) {
            if (session.isOpen() && !deadSessions.contains(session.getId())) {
                sendLocked(session, message);
            }
        }
    }

    public String getLatestRawSnapshotJson() {
        SnapshotState s = latestSnapshot.get();
        return s != null ? s.rawSnapshotJson() : null;
    }

    public String getLatestCorridorKpisJson() {
        SnapshotState s = latestSnapshot.get();
        String kpis = s != null ? s.corridorKpisJson() : null;
        return kpis == null || kpis.isBlank() ? "[]" : kpis;
    }

    /**
     * Requirement 2.4: open-session count for the HTTP polling endpoints and
     * /api/v1/sumo/status enrichment; dead (evicted) sessions never count.
     * Evicted sessions are already absent from the registry, so the count is
     * taken over registered sessions and only skips any whose id carries a
     * dead marker — never size minus markers, which double-subtracts.
     */
    public int getActiveSessionCount() {
        int active = 0;
        for (WebSocketSession session : sessions) {
            if (!deadSessions.contains(session.getId())) {
                active++;
            }
        }
        return active;
    }

    // ------------------------------------------------------------- internals

    /**
     * Sends one text frame under the session's dedicated lock. A send failure
     * (IOException or IllegalStateException) evicts the session from the
     * registry, marks it dead for the active-count accessor, and never
     * propagates so sibling sessions still receive the frame.
     */
    private void sendLocked(WebSocketSession session, TextMessage message) {
        ReentrantLock lock = sessionLocks.computeIfAbsent(session.getId(), id -> new ReentrantLock());
        lock.lock();
        try {
            session.sendMessage(message);
        } catch (IOException | IllegalStateException failure) {
            log.warn("Dropping WS session {} after send failure: {}",
                    session.getId(), failure.getMessage());
            sessions.remove(session);
            deadSessions.add(session.getId());
            sessionLocks.remove(session.getId());
        } finally {
            lock.unlock();
        }
    }

    private void cleanup(WebSocketSession session) {
        sessions.remove(session);
        sessionLocks.remove(session.getId());
        deadSessions.remove(session.getId());
    }
}

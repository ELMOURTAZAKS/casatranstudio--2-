package com.casabus.orchestrator.websocket;

import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Feature: ui-ux-hardening, Property 3: WebSocket sends are serialized per
 * session and survive session failures.
 *
 * Validates: Requirements 2.1, 2.2, 2.3
 *
 * Requirement 2.1: concurrent broadcastSnapshot invocations never overlap a
 * session's send windows (at most one in-flight text message per session).
 * Requirement 2.2: an IOException on one session evicts only that session
 * while the remaining open sessions still receive every frame.
 * Requirement 2.3: a newly established connection receives the cached
 * snapshot envelope through the same serialized path.
 */
class WebSocketSendLockTest {

    private static final int CONCURRENT_BROADCASTS = 10;

    /**
     * Records the per-session send windows: the peak number of concurrently
     * executing sendMessage calls plus every payload delivered, so tests can
     * assert both serialization and delivery completeness.
     */
    private static final class SendTracker {
        private final AtomicInteger inFlight = new AtomicInteger();
        private final AtomicInteger peakInFlight = new AtomicInteger();
        private final List<String> payloads = new CopyOnWriteArrayList<>();

        void record(String payload) {
            int now = inFlight.incrementAndGet();
            peakInFlight.accumulateAndGet(now, Math::max);
            try {
                // Widen the send window so an unsynchronized handler would
                // observably overlap two sends on the same session.
                Thread.sleep(5);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
            payloads.add(payload);
            inFlight.decrementAndGet();
        }
    }

    private TransitDashboardWebSocketHandler handler() {
        // Broadcast and connection state never touch the command service, so
        // a null collaborator keeps this a pure handler unit test.
        return new TransitDashboardWebSocketHandler(null);
    }

    private WebSocketSession healthySession(String id, SendTracker tracker) throws IOException {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.isOpen()).thenReturn(true);
        doAnswer(invocation -> {
            tracker.record(((TextMessage) invocation.getArgument(0)).getPayload());
            return null;
        }).when(session).sendMessage(ArgumentMatchers.any());
        return session;
    }

    private WebSocketSession failingSession(String id) throws IOException {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.isOpen()).thenReturn(true);
        doAnswer(invocation -> {
            throw new IOException("simulated transport failure");
        }).when(session).sendMessage(ArgumentMatchers.any());
        return session;
    }

    @Test
    void concurrentBroadcastsSerializeSendsPerSessionAndDeliverEveryFrame()
            throws Exception {
        TransitDashboardWebSocketHandler handler = handler();
        SendTracker first = new SendTracker();
        SendTracker second = new SendTracker();
        handler.afterConnectionEstablished(healthySession("session-a", first));
        handler.afterConnectionEstablished(healthySession("session-b", second));

        ExecutorService pool = Executors.newFixedThreadPool(CONCURRENT_BROADCASTS);
        CountDownLatch startGate = new CountDownLatch(1);
        try {
            for (int i = 0; i < CONCURRENT_BROADCASTS; i++) {
                String frame = i + "";
                pool.submit(() -> {
                    try {
                        startGate.await();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                    handler.broadcastSnapshot(
                            "{\"type\":\"snapshot\",\"frame\":\"" + frame + "\"}", "{}");
                });
            }
            startGate.countDown();
            pool.shutdown();
            assertTrue(pool.awaitTermination(30, TimeUnit.SECONDS),
                    "concurrent broadcasts did not finish in time");
        } finally {
            pool.shutdownNow();
        }

        assertEquals(1, first.peakInFlight.get(),
                "session-a must never see overlapping send windows");
        assertEquals(1, second.peakInFlight.get(),
                "session-b must never see overlapping send windows");
        assertEquals(CONCURRENT_BROADCASTS, first.payloads.size(),
                "session-a must receive every broadcast frame");
        assertEquals(CONCURRENT_BROADCASTS, second.payloads.size(),
                "session-b must receive every broadcast frame");
        assertEquals(CONCURRENT_BROADCASTS, new HashSet<>(first.payloads).size(),
                "session-a frames must be distinct");
        assertEquals(CONCURRENT_BROADCASTS, new HashSet<>(second.payloads).size(),
                "session-b frames must be distinct");
    }

    @Test
    void failingSessionIsEvictedWhileRemainingSessionsStillReceiveFrames()
            throws Exception {
        TransitDashboardWebSocketHandler handler = handler();
        SendTracker first = new SendTracker();
        SendTracker third = new SendTracker();
        WebSocketSession healthyA = healthySession("session-a", first);
        WebSocketSession failing = failingSession("session-b");
        WebSocketSession healthyC = healthySession("session-c", third);
        handler.afterConnectionEstablished(healthyA);
        handler.afterConnectionEstablished(failing);
        handler.afterConnectionEstablished(healthyC);
        assertEquals(3, handler.getActiveSessionCount());

        String frame = "{\"type\":\"snapshot\",\"frame\":\"eviction\"}";
        handler.broadcastSnapshot(frame, "{}");

        assertEquals(2, handler.getActiveSessionCount(),
                "the throwing session must be removed from the active registry");
        assertEquals(List.of(frame), first.payloads,
                "the first healthy session must still receive the frame");
        assertEquals(List.of(frame), third.payloads,
                "the second healthy session must still receive the frame");
        verify(failing, times(1)).sendMessage(ArgumentMatchers.any());

        handler.broadcastSnapshot(frame.replace("eviction", "second"), "{}");
        verify(failing, times(1)).sendMessage(ArgumentMatchers.any());
        assertEquals(2, first.payloads.size(),
                "later broadcasts must keep reaching the surviving sessions");
        assertEquals(2, third.payloads.size());
    }

    @Test
    void newlyConnectedSessionReceivesCachedEnvelopeImmediately() throws Exception {
        TransitDashboardWebSocketHandler handler = handler();
        String cachedEnvelope = "{\"type\":\"snapshot\",\"frame\":\"cached\"}";
        // Broadcast with no connected sessions to populate the cache.
        handler.broadcastSnapshot(cachedEnvelope, "{}");
        assertEquals(0, handler.getActiveSessionCount());

        SendTracker lateJoiner = new SendTracker();
        WebSocketSession session = healthySession("session-late", lateJoiner);
        handler.afterConnectionEstablished(session);

        assertEquals(List.of(cachedEnvelope), lateJoiner.payloads,
                "the cached envelope must be delivered on connection");
        assertEquals(1, lateJoiner.payloads.size(),
                "nothing beyond the cached envelope may be sent yet");
        assertEquals(1, handler.getActiveSessionCount());
    }
}

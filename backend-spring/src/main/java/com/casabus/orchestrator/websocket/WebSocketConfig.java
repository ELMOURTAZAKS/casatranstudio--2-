package com.casabus.orchestrator.websocket;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

import java.util.Arrays;

@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final TransitDashboardWebSocketHandler webSocketHandler;
    private final String[] allowedOrigins;

    public WebSocketConfig(
            TransitDashboardWebSocketHandler webSocketHandler,
            @Value("${casabus.cors.allowed-origins:http://localhost:3000,http://127.0.0.1:3000}") String originsCsv) {
        this.webSocketHandler = webSocketHandler;
        this.allowedOrigins = Arrays.stream(originsCsv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toArray(String[]::new);
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(webSocketHandler, "/ws")
                .setAllowedOrigins(allowedOrigins);
    }
}

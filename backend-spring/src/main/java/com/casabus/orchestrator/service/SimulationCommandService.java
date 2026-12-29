package com.casabus.orchestrator.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.stereotype.Service;

import java.util.Map;

@Service
public class SimulationCommandService {

    private static final Logger log = LoggerFactory.getLogger(SimulationCommandService.class);
    private final MessageChannel mqttOutboundChannel;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public SimulationCommandService(@Qualifier("mqttOutboundChannel") MessageChannel mqttOutboundChannel) {
        this.mqttOutboundChannel = mqttOutboundChannel;
    }

    public void dispatchCommand(Map<String, Object> commandPayload) {
        try {
            String json = objectMapper.writeValueAsString(commandPayload);
            mqttOutboundChannel.send(MessageBuilder.withPayload(json).build());
            log.info("Dispatched simulation command to MQTT: {}", commandPayload.get("type"));
        } catch (Exception e) {
            log.error("Failed to publish simulation command to MQTT: {}", e.getMessage());
            throw new RuntimeException("MQTT dispatch failed: " + e.getMessage(), e);
        }
    }

    public void dispatchCommandJson(String rawJson) {
        if (rawJson == null || rawJson.isBlank()) {
            return;
        }
        try {
            objectMapper.readTree(rawJson);
            mqttOutboundChannel.send(MessageBuilder.withPayload(rawJson).build());
        } catch (Exception e) {
            log.warn("Ignored invalid MQTT command JSON: {}", e.getMessage());
        }
    }
}

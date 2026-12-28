package com.casabus.orchestrator.security;

import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Writes operator_action_logs documents to the Telemetry Store for every
 * authorized mutating operator action and every role-denied mutation
 * (Requirements 2.4, 2.5). Log payloads stay small and secret-free: actor
 * identity and role, the canonical action name, the endpoint, an outcome
 * flag, and a couple of operation-specific scalars. Persistence failures are
 * logged and swallowed so auditing can never break the guarded operation.
 */
@Component
public class OperatorActionAuditService {

    public static final String OUTCOME_AUTHORIZED = "AUTHORIZED";
    public static final String OUTCOME_DENIED = "DENIED";

    private static final Logger log = LoggerFactory.getLogger(OperatorActionAuditService.class);

    private final OperatorActionLogRepository repository;

    public OperatorActionAuditService(OperatorActionLogRepository repository) {
        this.repository = repository;
    }

    /** Records an authorized mutating operator action. */
    public void recordAuthorized(OperatorPrincipal operator, String actionType, String targetId,
            String endpoint, Map<String, Object> details) {
        write(operator, actionType, targetId, endpoint, OUTCOME_AUTHORIZED, details);
    }

    /** Records a role-denied mutating request performed by a verified operator. */
    public void recordDenied(OperatorPrincipal operator, String actionType, String endpoint, String reason) {
        write(operator, actionType, null, endpoint, OUTCOME_DENIED, Map.of("reason", safe(reason)));
    }

    private void write(OperatorPrincipal operator, String actionType, String targetId,
            String endpoint, String outcome, Map<String, Object> details) {
        try {
            OperatorActionLogDocument entry = new OperatorActionLogDocument();
            entry.setActorUid(operator != null ? operator.getUid() : null);
            entry.setActorEmail(operator != null ? operator.getEmail() : null);
            entry.setActorRole(operator != null ? operator.getRole().name() : null);
            entry.setActionType(actionType);
            entry.setTargetId(targetId);
            Map<String, Object> enriched = new LinkedHashMap<>();
            enriched.put("endpoint", endpoint);
            enriched.put("outcome", outcome);
            if (details != null) {
                details.forEach(enriched::putIfAbsent);
            }
            entry.setDetails(enriched);
            entry.setRecordedAt(Instant.now());
            repository.save(entry);
        } catch (RuntimeException failure) {
            log.warn("Failed to persist operator action log for action '{}' at '{}': {}",
                    actionType, endpoint, failure.getMessage());
        }
    }

    private static String safe(String value) {
        return value == null ? "" : value;
    }
}

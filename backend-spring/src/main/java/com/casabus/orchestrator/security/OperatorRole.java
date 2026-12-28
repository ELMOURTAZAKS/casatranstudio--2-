package com.casabus.orchestrator.security;

import java.util.Locale;
import java.util.Optional;

/**
 * RBAC roles enforced by the Orchestrator, mirroring the Preview Runtime's
 * persisted users.role values (Requirement 2.2).
 */
public enum OperatorRole {
    ADMIN,
    PLANNER,
    DISPATCHER;

    /**
     * Parses a persisted role string, tolerating surrounding whitespace and
     * casing differences but rejecting anything that is not one of the three
     * canonical roles.
     */
    public static Optional<OperatorRole> from(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        String normalized = value.trim().toUpperCase(Locale.ROOT);
        for (OperatorRole role : values()) {
            if (role.name().equals(normalized)) {
                return Optional.of(role);
            }
        }
        return Optional.empty();
    }
}

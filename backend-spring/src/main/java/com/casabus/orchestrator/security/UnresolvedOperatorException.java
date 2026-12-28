package com.casabus.orchestrator.security;

import org.springframework.security.core.AuthenticationException;

/**
 * Thrown when a verified Firebase token cannot be mapped to a persisted users
 * record with a recognized ADMIN/PLANNER/DISPATCHER role. Surfacing this as an
 * AuthenticationException makes the request fail with HTTP 401 instead of
 * defaulting the caller to any role (Requirement 2.2).
 */
public class UnresolvedOperatorException extends AuthenticationException {

    public UnresolvedOperatorException(String message) {
        super(message);
    }

    public UnresolvedOperatorException(String message, Throwable cause) {
        super(message, cause);
    }
}

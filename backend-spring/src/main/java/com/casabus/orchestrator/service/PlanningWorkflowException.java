package com.casabus.orchestrator.service;

/**
 * Raised when a planning workflow step references a route or plan that is not
 * persisted, so the controller can answer with a JSON 404 body.
 */
public class PlanningWorkflowException extends RuntimeException {

    public enum Kind {
        NOT_FOUND,
        INVALID_STATE
    }

    private final Kind kind;

    public PlanningWorkflowException(Kind kind, String message) {
        super(message);
        this.kind = kind;
    }

    public Kind getKind() {
        return kind;
    }
}

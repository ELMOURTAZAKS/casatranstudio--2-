package com.casabus.orchestrator.security;

/**
 * Principal view exposed to controllers after a Firebase ID token has been
 * verified and resolved against the persisted users record.
 */
public final class OperatorPrincipal {

    private final String uid;
    private final String email;
    private final OperatorRole role;

    public OperatorPrincipal(String uid, String email, OperatorRole role) {
        this.uid = uid;
        this.email = email == null ? "" : email;
        this.role = role;
    }

    public String getUid() { return uid; }
    public String getEmail() { return email; }
    public OperatorRole getRole() { return role; }

    @Override
    public String toString() {
        return "OperatorPrincipal{uid='" + uid + "', email='" + email + "', role=" + role + "}";
    }
}

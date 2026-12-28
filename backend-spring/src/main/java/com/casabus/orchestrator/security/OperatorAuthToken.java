package com.casabus.orchestrator.security;

import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.jwt.Jwt;

import java.util.List;

/**
 * Authentication token produced after a Firebase Jwt has been resolved to a
 * persisted operator principal. Carries a single ROLE_&lt;ROLE&gt; authority so later
 * method-level guards can authorize against the persisted role.
 */
public final class OperatorAuthToken extends AbstractAuthenticationToken {

    private final OperatorPrincipal principal;
    private final transient Jwt jwt;

    public OperatorAuthToken(OperatorPrincipal principal, Jwt jwt) {
        super(List.of(new SimpleGrantedAuthority("ROLE_" + principal.getRole().name())));
        this.principal = principal;
        this.jwt = jwt;
        setAuthenticated(true);
    }

    @Override
    public Object getCredentials() {
        return jwt;
    }

    @Override
    public Object getPrincipal() {
        return principal;
    }

    public OperatorPrincipal getOperator() {
        return principal;
    }

    public Jwt getJwt() {
        return jwt;
    }

    @Override
    public String getName() {
        return principal.getUid();
    }
}

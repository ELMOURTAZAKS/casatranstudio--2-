package com.casabus.orchestrator.security;

import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.stereotype.Component;

import java.util.Optional;

/**
 * Accessor for the resolved operator principal of the current request, for use
 * by controllers and audit logging introduced with the method-level guards.
 */
@Component
public class AuthContextService {

    /** Returns the resolved principal when the request carries one. */
    public Optional<OperatorPrincipal> current() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication instanceof OperatorAuthToken token) {
            return Optional.of(token.getOperator());
        }
        if (authentication instanceof JwtAuthenticationToken jwtToken
                && jwtToken.getPrincipal() instanceof OperatorPrincipal principal) {
            return Optional.of(principal);
        }
        return Optional.empty();
    }

    /** Returns the resolved principal or fails as an unresolved operator (401). */
    public OperatorPrincipal require() {
        return current().orElseThrow(() -> new UnresolvedOperatorException(
                "No resolved operator principal is bound to the current request"));
    }
}

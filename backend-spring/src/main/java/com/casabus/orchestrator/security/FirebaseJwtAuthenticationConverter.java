package com.casabus.orchestrator.security;

import org.springframework.core.convert.converter.Converter;
import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.oauth2.jwt.Jwt;

/**
 * Converts a decoded Firebase Jwt into an OperatorAuthToken backed by the
 * persisted users record. Resolution failures propagate as
 * UnresolvedOperatorException so the request ends as HTTP 401.
 */
public class FirebaseJwtAuthenticationConverter implements Converter<Jwt, AbstractAuthenticationToken> {

    private final FirebaseUserResolver userResolver;

    public FirebaseJwtAuthenticationConverter(FirebaseUserResolver userResolver) {
        this.userResolver = userResolver;
    }

    @Override
    public AbstractAuthenticationToken convert(Jwt jwt) {
        return new OperatorAuthToken(userResolver.resolve(jwt), jwt);
    }
}

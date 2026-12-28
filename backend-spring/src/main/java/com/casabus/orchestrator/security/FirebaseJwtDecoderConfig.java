package com.casabus.orchestrator.security;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtClaimValidator;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

import java.util.List;

/**
 * Builds the Firebase JWKS-backed JwtDecoder. The JWKS endpoint comes from
 * casabus.firebase.jwk-set-uri or is derived from the Firebase project id; the
 * derived issuer and audience are validated alongside standard claim checks.
 */
@Configuration
public class FirebaseJwtDecoderConfig {

    private static final Logger log = LoggerFactory.getLogger(FirebaseJwtDecoderConfig.class);

    @Bean
    public JwtDecoder firebaseJwtDecoder(FirebaseJwksProperties properties) {
        String jwkSetUri = properties.effectiveJwkSetUri();
        if (jwkSetUri == null) {
            log.warn("Firebase JWKS endpoint is not configured (set FIREBASE_PROJECT_ID or "
                    + "casabus.firebase.jwk-set-uri); bearer tokens will be rejected");
            return token -> {
                throw new BadJwtException(
                        "Firebase token verification unavailable: JWKS endpoint not configured");
            };
        }
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withJwkSetUri(jwkSetUri).build();
        decoder.setJwtValidator(jwtValidator(properties));
        log.info("Firebase JwtDecoder configured from JWKS endpoint {}", jwkSetUri);
        return decoder;
    }

    private OAuth2TokenValidator<Jwt> jwtValidator(FirebaseJwksProperties properties) {
        OAuth2TokenValidator<Jwt> validator = properties.effectiveIssuer() != null
                ? JwtValidators.createDefaultWithIssuer(properties.effectiveIssuer())
                : JwtValidators.createDefault();
        if (properties.projectId() != null) {
            JwtClaimValidator<List<String>> audience = new JwtClaimValidator<>("aud",
                    aud -> aud != null && aud.contains(properties.projectId()));
            validator = new DelegatingOAuth2TokenValidator<>(validator, audience);
        }
        return validator;
    }
}

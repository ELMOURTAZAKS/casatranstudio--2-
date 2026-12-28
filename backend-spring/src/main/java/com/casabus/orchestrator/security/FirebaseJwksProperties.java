package com.casabus.orchestrator.security;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Firebase JWKS configuration resolved from application.yml / environment.
 *
 * Firebase tokens are signed by the shared system service account, not a
 * project-specific one. The correct public JWKS endpoint is:
 *   https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com
 *
 * The issuer claim in every Firebase ID token is project-specific:
 *   https://securetoken.google.com/{projectId}
 *
 * casabus.firebase.jwk-set-uri overrides the JWKS endpoint explicitly when set.
 */
@Component
public class FirebaseJwksProperties {

    // Shared signing keys for ALL Firebase projects — not project-specific.
    private static final String FIREBASE_JWKS_URI =
            "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

    private static final String ISSUER_TEMPLATE = "https://securetoken.google.com/%s";

    private final String projectId;
    private final String configuredJwkSetUri;

    public FirebaseJwksProperties(
            @Value("${casabus.firebase.project-id:}") String projectId,
            @Value("${casabus.firebase.jwk-set-uri:}") String configuredJwkSetUri) {
        this.projectId = trimToNull(projectId);
        this.configuredJwkSetUri = trimToNull(configuredJwkSetUri);
    }

    public String projectId() {
        return projectId;
    }

    /**
     * Explicit JWKS URI when configured, otherwise the shared Firebase
     * system endpoint. Never null — Firebase tokens can be verified even
     * without a project-id as long as the issuer validator passes.
     */
    public String effectiveJwkSetUri() {
        if (configuredJwkSetUri != null) {
            return configuredJwkSetUri;
        }
        // Always use the shared system endpoint, not a project-specific one.
        return FIREBASE_JWKS_URI;
    }

    /** Expected Firebase issuer derived from the project id, when known. */
    public String effectiveIssuer() {
        return projectId == null ? null : String.format(ISSUER_TEMPLATE, projectId);
    }

    private static String trimToNull(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return value.trim();
    }
}

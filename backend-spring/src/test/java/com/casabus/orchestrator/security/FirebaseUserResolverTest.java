package com.casabus.orchestrator.security;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Unit coverage for the verified-token -> persisted users record resolution
 * (Requirement 2.2), including the missing-user rejection path.
 */
class FirebaseUserResolverTest {

    private UserRepository userRepository;
    private FirebaseUserResolver resolver;

    @BeforeEach
    void setUp() {
        userRepository = mock(UserRepository.class);
        resolver = new FirebaseUserResolver(userRepository);
    }

    private static org.springframework.security.oauth2.jwt.Jwt jwt(String uid, String email) {
        org.springframework.security.oauth2.jwt.Jwt.Builder builder =
                org.springframework.security.oauth2.jwt.Jwt.withTokenValue("token-value")
                        .header("alg", "RS256")
                        .issuedAt(Instant.now())
                        .expiresAt(Instant.now().plusSeconds(3600));
        if (uid != null) {
            builder.subject(uid);
        }
        if (email != null) {
            builder.claim("email", email);
        }
        return builder.build();
    }

    private static UserEntity user(String uid, String email, String role) {
        UserEntity entity = new UserEntity();
        entity.setUid(uid);
        entity.setEmail(email);
        entity.setRole(role);
        return entity;
    }

    @Test
    void resolvesPersistedAdminRoleAndPrincipalFields() {
        when(userRepository.findByUid("uid-admin")).thenReturn(
                Optional.of(user("uid-admin", "admin@casatran.ma", "ADMIN")));

        OperatorPrincipal principal = resolver.resolve(jwt("uid-admin", "admin@casatran.ma"));

        assertEquals("uid-admin", principal.getUid());
        assertEquals("admin@casatran.ma", principal.getEmail());
        assertEquals(OperatorRole.ADMIN, principal.getRole());
    }

    @Test
    void resolvesPlannerAndDispatcherRoles() {
        when(userRepository.findByUid("uid-planner")).thenReturn(
                Optional.of(user("uid-planner", "planner@casatran.ma", "PLANNER")));
        when(userRepository.findByUid("uid-dispatcher")).thenReturn(
                Optional.of(user("uid-dispatcher", "dispatcher@casatran.ma", "dispatcher ")));

        assertEquals(OperatorRole.PLANNER, resolver.resolve(jwt("uid-planner", null)).getRole());
        assertEquals(OperatorRole.DISPATCHER,
                resolver.resolve(jwt("uid-dispatcher", null)).getRole());
    }

    @Test
    void fallsBackToPersistedEmailWhenTokenClaimIsAbsent() {
        when(userRepository.findByUid("uid-admin")).thenReturn(
                Optional.of(user("uid-admin", "stored@casatran.ma", "ADMIN")));

        OperatorPrincipal principal = resolver.resolve(jwt("uid-admin", null));

        assertEquals("stored@casatran.ma", principal.getEmail());
    }

    @Test
    void rejectsUnknownUidAsUnauthorizedInsteadOfDefaultingARole() {
        when(userRepository.findByUid(anyString())).thenReturn(Optional.empty());

        UnresolvedOperatorException failure = assertThrows(UnresolvedOperatorException.class,
                () -> resolver.resolve(jwt("uid-ghost", "ghost@casatran.ma")));

        assertEquals("No persisted users record exists for verified Firebase uid 'uid-ghost'",
                failure.getMessage());
    }

    @Test
    void rejectsTokenWithoutSubjectClaim() {
        UnresolvedOperatorException failure = assertThrows(UnresolvedOperatorException.class,
                () -> resolver.resolve(jwt(null, "ghost@casatran.ma")));

        assertEquals("Firebase token carries no subject (sub) claim", failure.getMessage());
    }

    @Test
    void rejectsPersistedRecordWithUnrecognizedRole() {
        when(userRepository.findByUid("uid-broken")).thenReturn(
                Optional.of(user("uid-broken", "broken@casatran.ma", "SUPERVISOR")));

        assertThrows(UnresolvedOperatorException.class,
                () -> resolver.resolve(jwt("uid-broken", null)));
    }

    @Test
    void converterProducesRoleAuthorityCarryingAuthentication() {
        when(userRepository.findByUid("uid-admin")).thenReturn(
                Optional.of(user("uid-admin", "admin@casatran.ma", "ADMIN")));

        org.springframework.security.oauth2.jwt.Jwt jwt = jwt("uid-admin", "admin@casatran.ma");
        OperatorAuthToken token = (OperatorAuthToken)
                new FirebaseJwtAuthenticationConverter(resolver).convert(jwt);

        assertEquals(true, token.isAuthenticated());
        assertEquals("ROLE_ADMIN", token.getAuthorities().iterator().next().getAuthority());
        assertEquals("uid-admin", token.getName());
        assertEquals(jwt, token.getCredentials());
    }
}

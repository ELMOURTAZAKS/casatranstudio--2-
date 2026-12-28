package com.casabus.orchestrator.security;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the identity and operator-directory endpoints (Requirement
 * 2.6): GET /api/v1/auth/me serves any authenticated resolved operator its own
 * persisted profile and permission matrix, while GET /api/v1/admin/users and
 * PATCH /api/v1/admin/users/{uid}/role are ADMIN-only with the Preview
 * Runtime's validation, 404 shape, and ADMIN_ROLE_UPDATE audit semantics.
 */
@WebMvcTest(controllers = {
        com.casabus.orchestrator.controller.AuthController.class,
        com.casabus.orchestrator.controller.AdminController.class})
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class AuthAdminRbacSliceTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    // --------------------------------------------------------------- 401 cases

    @Test
    void anonymousAuthMeIsRejectedWith401JsonAndNoSideEffects() throws Exception {
        mockMvc.perform(get("/api/v1/auth/me"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));

        verifyNoInteractions(operatorActionLogRepository);
    }

    @Test
    void anonymousAdminUsersListIsRejectedWith401WithoutDirectoryLeak() throws Exception {
        mockMvc.perform(get("/api/v1/admin/users"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(userRepository);
        verifyNoInteractions(operatorActionLogRepository);
    }

    @Test
    void anonymousAdminRolePatchIsRejectedWith401WithoutSideEffects() throws Exception {
        mockMvc.perform(patchRole("uid-target", "{\"role\":\"ADMIN\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(userRepository);
        verifyNoInteractions(operatorActionLogRepository);
    }

    // --------------------------------------------------------------- 403 cases

    @Test
    void nonAdminAuthMeIsServedBecauseAnyResolvedOperatorMayReadItself() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.uid").value("uid-dispatcher"))
                .andExpect(jsonPath("$.user.role").value("DISPATCHER"))
                .andExpect(jsonPath("$.permissions.canApplyHold").value(true))
                .andExpect(jsonPath("$.permissions.canManageUsers").value(false));

        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void dispatcherAdminUsersListIsDenied403AndAuditLogged() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(get("/api/v1/admin/users").header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.message").value("insufficient_role"))
                .andExpect(jsonPath("$.uid").value("uid-dispatcher"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals("uid-dispatcher", entry.getActorUid());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/admin/users", entry.getDetails().get("endpoint"));
        verify(userRepository, never()).findAllByOrderByLastLoginAtDesc();
    }

    @Test
    void plannerAdminRolePatchIsDenied403AndAuditLoggedWithoutPersistence() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(patchRole("uid-target", "{\"role\":\"PLANNER\"}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.ADMIN_ROLE_UPDATE, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/admin/users/uid-target/role", entry.getDetails().get("endpoint"));
        verify(userRepository, never()).findByUid("uid-target");
        verify(userRepository, never()).save(any());
    }

    // -------------------------------------------------------- ADMIN happy paths

    @Test
    void adminAuthMeReturnsOwnPersistedProfileAndPermissions() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        mockMvc.perform(get("/api/v1/auth/me").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.id").value(7))
                .andExpect(jsonPath("$.user.uid").value("uid-admin"))
                .andExpect(jsonPath("$.user.email").value("uid-admin@casatran.ma"))
                .andExpect(jsonPath("$.user.displayName").value("Admin Operator"))
                .andExpect(jsonPath("$.user.role").value("ADMIN"))
                .andExpect(jsonPath("$.user.assignedDepotId").value("DEPOT-1"))
                .andExpect(jsonPath("$.permissions.canManageUsers").value(true))
                .andExpect(jsonPath("$.permissions.canImportGtfs").value(true))
                .andExpect(jsonPath("$.permissions.canDraftOrPublishPlan").value(true))
                .andExpect(jsonPath("$.permissions.canOperateLiveSim").value(true));

        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void adminUsersListReturnsDirectoryOrderedByMostRecentLogin() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(userRepository.findAllByOrderByLastLoginAtDesc()).thenReturn(List.of(
                mutableUser("uid-planner", "planner@casatran.ma", "PLANNER"),
                mutableUser("uid-dispatcher", "dispatcher@casatran.ma", "DISPATCHER")));

        mockMvc.perform(get("/api/v1/admin/users").header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].uid").value("uid-planner"))
                .andExpect(jsonPath("$[0].role").value("PLANNER"))
                .andExpect(jsonPath("$[1].uid").value("uid-dispatcher"))
                .andExpect(jsonPath("$[1].role").value("DISPATCHER"));

        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void adminRolePatchUpdatesRecordAndWritesAuthorizedAuditEntry() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        UserEntity target = mutableUser("uid-target", "target@casatran.ma", "DISPATCHER");
        when(userRepository.findByUid("uid-target")).thenReturn(Optional.of(target));
        when(userRepository.save(any(UserEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        mockMvc.perform(patchRole("uid-target", "{\"role\":\"PLANNER\"}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.user.uid").value("uid-target"))
                .andExpect(jsonPath("$.user.role").value("PLANNER"));

        assertEquals("PLANNER", target.getRole());
        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.ADMIN_ROLE_UPDATE, entry.getActionType());
        assertEquals("uid-admin", entry.getActorUid());
        assertEquals("uid-admin@casatran.ma", entry.getActorEmail());
        assertEquals("ADMIN", entry.getActorRole());
        assertEquals("uid-target", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/admin/users/uid-target/role", entry.getDetails().get("endpoint"));
        assertEquals("DISPATCHER", entry.getDetails().get("oldRole"));
        assertEquals("PLANNER", entry.getDetails().get("role"));
    }

    @Test
    void adminRolePatchAlsoCarriesDepotAssignmentLikeThePreviewRuntime() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        UserEntity target = mutableUser("uid-target", "target@casatran.ma", "DISPATCHER");
        when(userRepository.findByUid("uid-target")).thenReturn(Optional.of(target));
        when(userRepository.save(any(UserEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        mockMvc.perform(patchRole("uid-target", "{\"role\":\"ADMIN\",\"assignedDepotId\":\"DEPOT-2\"}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.role").value("ADMIN"))
                .andExpect(jsonPath("$.user.assignedDepotId").value("DEPOT-2"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals("DEPOT-2", entry.getDetails().get("assignedDepotId"));
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
    }

    // ------------------------------------------------------- validation failures

    @Test
    void adminRolePatchRejectsUnknownRoleWith400AndNoPersistenceOrAudit() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        mockMvc.perform(patchRole("uid-target", "{\"role\":\"SUPERUSER\"}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isBadRequest())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("Invalid role specified."));

        verify(userRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    @Test
    void adminRolePatchForUnknownOperatorReturns404WithoutSideEffects() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(userRepository.findByUid("uid-missing")).thenReturn(Optional.empty());

        mockMvc.perform(patchRole("uid-missing", "{\"role\":\"PLANNER\"}")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("Operator account not found."));

        verify(userRepository, never()).save(any());
        verify(operatorActionLogRepository, never()).save(any());
    }

    // ------------------------------------------------------------------ helpers

    private static UserEntity mutableUser(String uid, String email, String role) {
        UserEntity user = new UserEntity();
        user.setId(7L);
        user.setUid(uid);
        user.setEmail(email);
        user.setDisplayName("Admin Operator");
        user.setRole(role);
        user.setAssignedDepotId("DEPOT-1");
        user.setLastLoginAt(Instant.now());
        return user;
    }

    private OperatorActionLogDocument capturedAuditEntry() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }

    private void authenticateAs(String uid, String role) {
        UserEntity user = mutableUser(uid, uid + "@casatran.ma", role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(firebaseJwt(uid));
    }

    private static Jwt firebaseJwt(String uid) {
        return Jwt.withTokenValue("test-token-value")
                .header("alg", "RS256")
                .subject(uid)
                .claim("email", uid + "@casatran.ma")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .build();
    }

    private static MockHttpServletRequestBuilder patchRole(String uid, String body) {
        return patch("/api/v1/admin/users/" + uid + "/role")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body);
    }
}

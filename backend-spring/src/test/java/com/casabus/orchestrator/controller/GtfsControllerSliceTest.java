package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.casabus.orchestrator.service.GtfsIngestionException;
import com.casabus.orchestrator.service.GtfsIngestionService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the Orchestrator-owned GTFS endpoints (Requirements
 * 10.1–10.5): ADMIN-guarded import, Casablanca reset, and persisted-state
 * export answering the frozen apiContract.ts shapes with AUTHORIZED audit
 * entries, anonymous requests failing 401 without side effects,
 * PLANNER/DISPATCHER requests failing 403 with DENIED audit entries,
 * malformed feeds answering the structured per-record rollback body, and the
 * ADMIN export rendering persisted state as application/zip bytes.
 */
@WebMvcTest(controllers = GtfsController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class GtfsControllerSliceTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private GtfsIngestionService ingestionService;

    // ------------------------------------------------------------- helpers

    private static GtfsIngestionService.ImportResult sampleResult(String source) {
        return new GtfsIngestionService.ImportResult(1, 2, 6, 3, 2, 6, List.of(), source);
    }

    private static byte[] zipBytes(String entryName, String text) throws Exception {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(buffer)) {
            zip.putNextEntry(new ZipEntry(entryName));
            zip.write(text.getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.finish();
        }
        return buffer.toByteArray();
    }

    private static void stubOperator(UserRepository userRepository, String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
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

    private void authenticateAs(String uid, String role) {
        stubOperator(userRepository, uid, role);
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(firebaseJwt(uid));
    }

    private MockHttpServletRequestBuilder multipartImport(byte[] uploadBytes) {
        return multipart("/api/v1/gtfs/import").file(new MockMultipartFile(
                "file", "gtfs.zip", "application/zip", uploadBytes));
    }

    private MockHttpServletRequestBuilder multipartImport() {
        return multipartImport("not-really-a-zip".getBytes(StandardCharsets.UTF_8));
    }

    private OperatorActionLogDocument capturedAuditEntry() {
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        return captor.getValue();
    }

    // --------------------------------------------------------------- 401 cases

    @Test
    void anonymousImportIsRejected401WithoutSideEffects() throws Exception {
        mockMvc.perform(multipartImport())
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));

        verifyNoInteractions(ingestionService, operatorActionLogRepository);
    }

    @Test
    void anonymousResetIsRejected401WithoutSideEffects() throws Exception {
        mockMvc.perform(post("/api/v1/gtfs/reset-casablanca"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(ingestionService, operatorActionLogRepository);
    }

    @Test
    void anonymousExportIsRejected401() throws Exception {
        mockMvc.perform(get("/api/v1/gtfs/export"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(ingestionService);
    }

    // --------------------------------------------------------------- 403 cases

    @Test
    void plannerImportIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        mockMvc.perform(multipartImport().header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.GTFS_IMPORT, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/gtfs/import", entry.getDetails().get("endpoint"));
        verifyNoInteractions(ingestionService);
    }

    @Test
    void dispatcherResetIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/gtfs/reset-casablanca")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.uid").value("uid-dispatcher"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.GTFS_RESET_CASABLANCA, entry.getActionType());
        assertEquals("DISPATCHER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/gtfs/reset-casablanca", entry.getDetails().get("endpoint"));
        verifyNoInteractions(ingestionService);
    }

    // ---------------------------------------------------- ADMIN success cases

    @Test
    void adminImportAnswersContractShapeWithAuthorizedAudit() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        GtfsIngestionService.ImportResult result = sampleResult("gtfs_upload");
        byte[] uploadBytes = zipBytes("routes.txt", "route_id\nR1");
        when(ingestionService.importFeed(any(byte[].class))).thenReturn(result);

        mockMvc.perform(multipartImport(uploadBytes).header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.importedCounts.routes").value(1))
                .andExpect(jsonPath("$.importedCounts.directions").value(2))
                .andExpect(jsonPath("$.importedCounts.stops").value(3))
                .andExpect(jsonPath("$.importedCounts.trips").value(2))
                .andExpect(jsonPath("$.importedCounts.stopTimes").value(6))
                .andExpect(jsonPath("$.source").value("gtfs_upload"))
                .andExpect(jsonPath("$.authoritativeSource").value("RELATIONAL_STORE"));

        ArgumentCaptor<byte[]> uploadCaptor = ArgumentCaptor.forClass(byte[].class);
        verify(ingestionService).importFeed(uploadCaptor.capture());
        assertArrayEquals(uploadBytes, uploadCaptor.getValue());

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.GTFS_IMPORT, entry.getActionType());
        assertEquals("uid-admin", entry.getActorUid());
        assertEquals("ADMIN", entry.getActorRole());
        assertEquals("gtfs_upload", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/gtfs/import", entry.getDetails().get("endpoint"));
        assertEquals(1, entry.getDetails().get("routes"));
        assertEquals(6, entry.getDetails().get("routeStops"));
    }

    @Test
    void adminResetAnswersContractShapeWithAuthorizedAudit() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(ingestionService.resetCasablanca()).thenReturn(sampleResult("casablanca_seed"));

        mockMvc.perform(post("/api/v1/gtfs/reset-casablanca")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.resetCounts.routes").value(1))
                .andExpect(jsonPath("$.resetCounts.directions").value(2))
                .andExpect(jsonPath("$.resetCounts.stops").value(3))
                .andExpect(jsonPath("$.resetCounts.trips").value(2))
                .andExpect(jsonPath("$.resetCounts.stopTimes").value(6))
                .andExpect(jsonPath("$.source").value("casablanca_seed"))
                .andExpect(jsonPath("$.authoritativeSource").value("RELATIONAL_STORE"));

        verify(ingestionService).resetCasablanca();

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.GTFS_RESET_CASABLANCA, entry.getActionType());
        assertEquals("casablanca_seed", entry.getTargetId());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/gtfs/reset-casablanca", entry.getDetails().get("endpoint"));
    }

    // ---------------------------------------------------- structured failure

    @Test
    void malformedFeedAnswers422StructuredBodyWithoutAuditOrPartialWrites() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        when(ingestionService.importFeed(any(byte[].class))).thenThrow(
                new GtfsIngestionException("stops.txt", "S9", "invalid stop coordinates"));

        mockMvc.perform(multipartImport().header("Authorization", "Bearer token"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("gtfs_ingestion_failed"))
                .andExpect(jsonPath("$.status").value(422))
                .andExpect(jsonPath("$.file").value("stops.txt"))
                .andExpect(jsonPath("$.record").value("S9"))
                .andExpect(jsonPath("$.reason").value("invalid stop coordinates"))
                .andExpect(jsonPath("$.rolledBack").value(true));

        verify(operatorActionLogRepository, never()).save(any());
    }

    // ------------------------------------------------------------- export read

    @Test
    void plannerExportIsDenied403WithDeniedAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");
        byte[] persistedZip = zipBytes("routes.txt", "route_id\nR1");
        when(ingestionService.exportZip()).thenReturn(persistedZip);

        mockMvc.perform(get("/api/v1/gtfs/export")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("forbidden"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.uid").value("uid-planner"));

        OperatorActionLogDocument entry = capturedAuditEntry();
        assertEquals(OperatorActionNames.GTFS_EXPORT, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("PLANNER", entry.getActorRole());
        assertEquals("DENIED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/gtfs/export", entry.getDetails().get("endpoint"));
        // The guarded read never reaches the ingestion service.
        verifyNoInteractions(ingestionService);
    }

    @Test
    void adminExportStreamsPersistedGtfsZipBytes() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        byte[] persistedZip = zipBytes("routes.txt", "route_id\nR1");
        when(ingestionService.exportZip()).thenReturn(persistedZip);

        byte[] body = mockMvc.perform(get("/api/v1/gtfs/export")
                        .header("Authorization", "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentType("application/zip"))
                .andExpect(header().string("Content-Disposition",
                        "attachment; filename=\"casatran-gtfs-export.zip\""))
                .andReturn().getResponse().getContentAsByteArray();

        assertArrayEquals(persistedZip, body);
        verify(ingestionService).exportZip();
        verify(operatorActionLogRepository, never()).save(any());
    }
}

package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.domain.mongo.OperatorActionLogDocument;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.FirebaseUserResolver;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.SecurityConfig;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.time.Instant;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the canonical ML endpoints (Requirements 11.1, 11.2,
 * 11.3): GET /api/v1/ml/status and POST /api/v1/ml/retrain forward the ML
 * Service documents — provenance block, engine identity, training-source
 * kind/label, sample counts, fallback labels — unmodified to the console,
 * the authorized retrain keeps writing its audit entry, and anonymous or
 * under-privileged calls stay rejected (401/403).
 */
@WebMvcTest(controllers = MlController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class MlEndpointProvenanceSliceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private FastApiOptimizationClient optimizationClient;

    private ObjectNode statusDocument;
    private ObjectNode trainDocument;

    @BeforeEach
    void setUp() {
        statusDocument = MAPPER.createObjectNode();
        statusDocument.put("ok", true);
        statusDocument.put("engine", "FASTAPI_XGBOOST");
        statusDocument.put("fallback", false);
        statusDocument.put("trainingSource", "MONGODB");
        statusDocument.put("sourceKind", "MONGODB");
        statusDocument.putObject("modelMeta")
                .put("eta_trees", 48)
                .put("bunch_trees", 36)
                .put("training_samples", 16000);
        statusDocument.putObject("mongodb")
                .put("configured", true)
                .put("connected", false)
                .put("error", "connection refused");
        ObjectNode provenance = statusDocument.putObject("provenance");
        provenance.putObject("prediction")
                .put("engine", "FASTAPI_XGBOOST")
                .put("fallback", false)
                .put("training_source", "MONGODB");
        provenance.putObject("training")
                .put("engine", "FASTAPI_XGBOOST_TRAINER")
                .put("source_kind", "MONGODB")
                .put("fallback", false)
                .put("training_samples", 16000);
        provenance.putObject("solver")
                .put("solver", "OR_TOOLS_CP_SAT")
                .put("fallback", false);

        trainDocument = MAPPER.createObjectNode();
        trainDocument.put("ok", true);
        trainDocument.put("training_source", "Casabus Kinematic Rollouts (Synthetic Fallback)");
        trainDocument.put("source_kind", "SYNTHETIC_FALLBACK");
        trainDocument.put("training_samples", 16000);
        trainDocument.putObject("provenance")
                .put("engine", "FASTAPI_XGBOOST_TRAINER")
                .put("training_source", "SYNTHETIC_FALLBACK")
                .put("fallback", true)
                .put("reason", "trained on synthetic kinematic fallback data");

        when(optimizationClient.fetchMlStatus()).thenReturn(statusDocument);
        when(optimizationClient.triggerMlRetrain(anyBoolean())).thenReturn(trainDocument);
    }

    private static void stubOperator(UserRepository userRepository, String uid, String role) {
        UserEntity user = new UserEntity();
        user.setUid(uid);
        user.setEmail(uid + "@casatran.ma");
        user.setRole(role);
        when(userRepository.findByUid(uid)).thenReturn(Optional.of(user));
    }

    private void authenticateAs(String uid, String role) {
        stubOperator(userRepository, uid, role);
        when(firebaseJwtDecoder.decode(anyString())).thenReturn(Jwt.withTokenValue("test-token-value")
                .header("alg", "RS256")
                .subject(uid)
                .claim("email", uid + "@casatran.ma")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .build());
    }

    // --------------------------------------------------------------- guards

    @Test
    void anonymousMlStatusIsRejectedWith401Json() throws Exception {
        mockMvc.perform(get("/api/v1/ml/status"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"));

        verifyNoInteractions(optimizationClient);
    }

    @Test
    void dispatcherMlRetrainIsDenied403() throws Exception {
        authenticateAs("uid-dispatcher", "DISPATCHER");

        mockMvc.perform(post("/api/v1/ml/retrain").header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("forbidden"));

        verify(optimizationClient, org.mockito.Mockito.never()).triggerMlRetrain(anyBoolean());
    }

    // ----------------------------------------------------- passthrough fidelity

    @Test
    void adminMlStatusForwardsTheServiceDocumentVerbatim() throws Exception {
        authenticateAs("uid-admin", "ADMIN");

        MvcResult result = mockMvc.perform(
                        get("/api/v1/ml/status").header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.engine").value("FASTAPI_XGBOOST"))
                .andExpect(jsonPath("$.trainingSource").value("MONGODB"))
                .andExpect(jsonPath("$.sourceKind").value("MONGODB"))
                .andExpect(jsonPath("$.provenance.prediction.engine").value("FASTAPI_XGBOOST"))
                .andExpect(jsonPath("$.provenance.training.engine").value("FASTAPI_XGBOOST_TRAINER"))
                .andExpect(jsonPath("$.provenance.training.source_kind").value("MONGODB"))
                .andExpect(jsonPath("$.provenance.solver.solver").value("OR_TOOLS_CP_SAT"))
                .andExpect(jsonPath("$.modelMeta.training_samples").value(16000))
                .andExpect(jsonPath("$.mongodb.connected").value(false))
                .andExpect(jsonPath("$.mongodb.error").value("connection refused"))
                .andReturn();

        // Exact-document equality: no Orchestrator-side rebuild drops or adds
        // provenance, model-metadata, or Mongo connectivity fields.
        JsonNode forwarded = MAPPER.readTree(result.getResponse().getContentAsString());
        assertEquals(statusDocument, forwarded);
    }

    @Test
    void plannerMlRetrainForwardsTrainingProvenanceAndKeepsTheAuditEntry() throws Exception {
        authenticateAs("uid-planner", "PLANNER");

        MvcResult result = mockMvc.perform(
                        post("/api/v1/ml/retrain")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"useMongoDb\":false}")
                                .header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.source_kind").value("SYNTHETIC_FALLBACK"))
                .andExpect(jsonPath("$.training_samples").value(16000))
                .andExpect(jsonPath("$.provenance.engine").value("FASTAPI_XGBOOST_TRAINER"))
                .andExpect(jsonPath("$.provenance.training_source").value("SYNTHETIC_FALLBACK"))
                .andExpect(jsonPath("$.provenance.fallback").value(true))
                .andExpect(jsonPath("$.provenance.reason").value(
                        "trained on synthetic kinematic fallback data"))
                .andReturn();

        JsonNode forwarded = MAPPER.readTree(result.getResponse().getContentAsString());
        assertEquals(trainDocument, forwarded);

        verify(optimizationClient).triggerMlRetrain(false);
        ArgumentCaptor<OperatorActionLogDocument> captor =
                ArgumentCaptor.forClass(OperatorActionLogDocument.class);
        verify(operatorActionLogRepository).save(captor.capture());
        OperatorActionLogDocument entry = captor.getValue();
        assertEquals(OperatorActionNames.ML_RETRAIN, entry.getActionType());
        assertEquals("uid-planner", entry.getActorUid());
        assertEquals("AUTHORIZED", entry.getDetails().get("outcome"));
        assertEquals("/api/v1/ml/retrain", entry.getDetails().get("endpoint"));
    }

    @Test
    void degradedClientDocumentsPassThroughUnmodifiedAsWell() throws Exception {
        authenticateAs("uid-admin", "ADMIN");
        ObjectNode degradedStatus = MAPPER.createObjectNode()
                .put("ok", false)
                .put("fastapiConnected", false)
                .put("engine", "ML_SERVICE_UNAVAILABLE")
                .put("fallback", true)
                .put("reason", "ml_service unreachable");
        when(optimizationClient.fetchMlStatus()).thenReturn(degradedStatus);

        MvcResult statusResult = mockMvc.perform(
                        get("/api/v1/ml/status").header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.engine").value("ML_SERVICE_UNAVAILABLE"))
                .andExpect(jsonPath("$.fallback").value(true))
                .andReturn();
        assertEquals(degradedStatus,
                MAPPER.readTree(statusResult.getResponse().getContentAsString()));

        ObjectNode degradedRetrain = MAPPER.createObjectNode()
                .put("ok", false)
                .put("mode", "ML_SERVICE_OFFLINE")
                .put("message", "FastAPI ML service is unreachable.");
        when(optimizationClient.triggerMlRetrain(anyBoolean())).thenReturn(degradedRetrain);

        MvcResult retrainResult = mockMvc.perform(
                        post("/api/v1/ml/retrain").header(HttpHeaders.AUTHORIZATION, "Bearer token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mode").value("ML_SERVICE_OFFLINE"))
                .andReturn();
        assertEquals(degradedRetrain,
                MAPPER.readTree(retrainResult.getResponse().getContentAsString()));

        // The degraded retrain is still an authorized, audited mutation.
        verify(operatorActionLogRepository).save(any(OperatorActionLogDocument.class));
    }
}

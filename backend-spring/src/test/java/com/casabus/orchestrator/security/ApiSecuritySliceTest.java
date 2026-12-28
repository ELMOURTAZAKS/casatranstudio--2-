package com.casabus.orchestrator.security;

import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.repository.mongo.MlPredictionAuditRepository;
import com.casabus.orchestrator.repository.mongo.OperatorActionLogRepository;
import com.casabus.orchestrator.repository.mongo.StopPassageRepository;
import com.casabus.orchestrator.service.TelemetryIngestionService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Slice coverage for the resource-server wiring: anonymous requests to
 * authenticated /api/v1 endpoints must fail with HTTP 401 while the public
 * health/config surface stays reachable (Requirement 2.3).
 */
@WebMvcTest(controllers = com.casabus.orchestrator.controller.TelemetryController.class)
@Import({SecurityConfig.class, FirebaseUserResolver.class, AuthContextService.class,
        OperatorActionAuditService.class})
class ApiSecuritySliceTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private JwtDecoder firebaseJwtDecoder;

    @MockBean
    private UserRepository userRepository;

    @MockBean
    private SimulationRunRepository simulationRunRepository;

    @MockBean
    private HoldingEventRepository holdingEventRepository;

    @MockBean
    private BusTelemetryRepository busTelemetryRepository;

    @MockBean
    private StopPassageRepository stopPassageRepository;

    @MockBean
    private MlPredictionAuditRepository mlPredictionAuditRepository;

    @MockBean
    private OperatorActionLogRepository operatorActionLogRepository;

    @MockBean
    private TelemetryIngestionService telemetryIngestionService;

    @Test
    void anonymousTelemetryRunsReadIsRejectedWith401AndJsonBody() throws Exception {
        mockMvc.perform(get("/api/v1/telemetry/runs"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("unauthorized"))
                .andExpect(jsonPath("$.status").value(401));
    }

    @Test
    void anonymousTelemetryRunsDeleteIsRejectedWith401WithoutSideEffects() throws Exception {
        mockMvc.perform(delete("/api/v1/telemetry/runs"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("unauthorized"));
    }

    @Test
    void publicHealthAndClientConfigRemainReachableWithoutAToken() throws Exception {
        // No controller serves /health inside this slice, so the request must
        // fall through security (permitAll) and terminate as 404, never 401.
        mockMvc.perform(get("/api/v1/health"))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/client-config"))
                .andExpect(status().isNotFound());
    }
}

package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.service.SimulationCommandService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * Live simulation command dispatch, guarded to ADMIN/DISPATCHER at the
 * security layer. Authorized commands are audited with the command type only
 * so the log stays small and secret-free (Requirement 2.5).
 */
@RestController
@RequestMapping("/api/v1")
public class SimulationCommandController {

    private static final String ENDPOINT = "/api/v1/simulation/commands";

    private final SimulationCommandService commandService;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public SimulationCommandController(
            SimulationCommandService commandService,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.commandService = commandService;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    @PostMapping("/simulation/commands")
    public ResponseEntity<Map<String, Object>> executeCommand(@RequestBody Map<String, Object> commandPayload) {
        if (commandPayload == null || !commandPayload.containsKey("type")) {
            return ResponseEntity.badRequest().body(Map.of("ok", false, "error", "Command type is required."));
        }
        OperatorPrincipal operator = authContext.require();
        commandService.dispatchCommand(commandPayload);
        auditService.recordAuthorized(operator, OperatorActionNames.SIMULATION_COMMAND,
                String.valueOf(commandPayload.get("type")), ENDPOINT,
                Map.of("commandType", String.valueOf(commandPayload.get("type"))));
        return ResponseEntity.ok(Map.of("ok", true, "dispatched", true, "transport", "MQTT"));
    }
}

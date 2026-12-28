package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorActionAuditService;
import com.casabus.orchestrator.security.OperatorActionNames;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.security.OperatorRole;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * ADMIN-only operator directory and role management (Requirement 2.6),
 * mirroring the Preview Runtime's /api/v1/admin/users handlers: the listing
 * shape, the ordered directory (most recent login first), the ADMIN/
 * PLANNER/DISPATCHER-only role validation, the 404 shape for unknown
 * operators, and the ADMIN_ROLE_UPDATE operator action audit entry.
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminController {
    private final UserRepository userRepository;
    private final OperatorActionAuditService auditService;
    private final AuthContextService authContext;

    public AdminController(
            UserRepository userRepository,
            OperatorActionAuditService auditService,
            AuthContextService authContext) {
        this.userRepository = userRepository;
        this.auditService = auditService;
        this.authContext = authContext;
    }

    @GetMapping("/users")
    public List<Map<String, Object>> listUsers() {
        authContext.require();
        return userRepository.findAllByOrderByLastLoginAtDesc().stream()
                .map(UserResponseViews::profile)
                .toList();
    }

    @PatchMapping("/users/{uid}/role")
    public ResponseEntity<Map<String, Object>> updateUserRole(
            @PathVariable("uid") String targetUid,
            @RequestBody(required = false) Map<String, Object> body) {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> payload = body == null ? Map.of() : body;
        OperatorRole requestedRole = OperatorRole.from(text(payload.get("role")))
                .orElse(null);
        if (requestedRole == null) {
            return ResponseEntity.badRequest().body(Map.of("error", "Invalid role specified."));
        }
        UserEntity target = userRepository.findByUid(targetUid).orElse(null);
        if (target == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("error", "Operator account not found."));
        }
        String oldRole = target.getRole();
        target.setRole(requestedRole.name());
        if (payload.containsKey("assignedDepotId")) {
            target.setAssignedDepotId(text(payload.get("assignedDepotId")));
            if (target.getAssignedDepotId() != null && target.getAssignedDepotId().isBlank()) {
                target.setAssignedDepotId(null);
            }
        }
        UserEntity updated = userRepository.save(target);
        Map<String, Object> auditDetails = new HashMap<>();
        auditDetails.put("oldRole", oldRole);
        auditDetails.put("role", updated.getRole());
        auditDetails.put("assignedDepotId", updated.getAssignedDepotId());
        auditService.recordAuthorized(operator, OperatorActionNames.ADMIN_ROLE_UPDATE,
                updated.getUid(), roleEndpoint(targetUid), auditDetails);
        return ResponseEntity.ok(Map.of(
                "ok", true,
                "user", UserResponseViews.profile(updated)));
    }

    private static String roleEndpoint(String targetUid) {
        return "/api/v1/admin/users/" + targetUid + "/role";
    }

    private static String text(Object value) {
        return value == null ? null : String.valueOf(value);
    }
}

package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.security.OperatorPrincipal;
import com.casabus.orchestrator.security.OperatorRole;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * JSON view helpers shared by {@link AuthController} and {@link AdminController}
 * so the user profile and permission payloads mirror the Preview Runtime's
 * AuthUserProfile / getPermissionsForRole contract exactly (Requirement 2.6).
 */
final class UserResponseViews {
    private UserResponseViews() {
    }

    /** Renders a persisted users record as the console's AuthUserProfile shape. */
    static Map<String, Object> profile(UserEntity user) {
        Map<String, Object> profile = new LinkedHashMap<>();
        profile.put("id", user.getId());
        profile.put("uid", user.getUid());
        profile.put("email", user.getEmail());
        profile.put("displayName", user.getDisplayName());
        profile.put("role", user.getRole());
        profile.put("assignedDepotId", user.getAssignedDepotId());
        return profile;
    }

    /** Renders the resolved principal when the persisted row is no longer readable. */
    static Map<String, Object> profile(OperatorPrincipal operator) {
        Map<String, Object> profile = new LinkedHashMap<>();
        profile.put("id", null);
        profile.put("uid", operator.getUid());
        profile.put("email", operator.getEmail());
        profile.put("displayName", "");
        profile.put("role", operator.getRole().name());
        profile.put("assignedDepotId", null);
        return profile;
    }

    /** Mirrors src/shared/rbacPolicy.ts getPermissionsForRole for the three roles. */
    static Map<String, Object> permissions(OperatorRole role) {
        boolean admin = role == OperatorRole.ADMIN;
        boolean planner = role == OperatorRole.PLANNER;
        boolean dispatcher = role == OperatorRole.DISPATCHER;
        Map<String, Object> permissions = new LinkedHashMap<>();
        permissions.put("canManageUsers", admin);
        permissions.put("canImportGtfs", admin);
        permissions.put("canDraftOrPublishPlan", admin || planner);
        // Planners may assign blocks and request depot reserves during planning.
        permissions.put("canManageFleet", admin || planner || dispatcher);
        permissions.put("canOperateLiveSim", admin || dispatcher);
        permissions.put("canTriggerIncident", admin || dispatcher);
        permissions.put("canApplyHold", admin || dispatcher);
        permissions.put("canAuditCompliance", admin || planner || dispatcher);
        return permissions;
    }
}

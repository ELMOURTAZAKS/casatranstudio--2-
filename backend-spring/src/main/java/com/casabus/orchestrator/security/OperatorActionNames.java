package com.casabus.orchestrator.security;

import java.util.Locale;

/**
 * Canonical operator action names written to operator_action_logs, mirroring
 * the Preview Runtime's actionType vocabulary so audit trails remain readable
 * across runtimes (Requirement 2.5). The resolver is path-based because the
 * audit service also runs for guarded endpoints whose controllers are not
 * implemented yet (GTFS, fleet mutations), where no handler exists to name
 * the action.
 */
public final class OperatorActionNames {

    public static final String FLEET_COMMISSION_BUS = "FLEET_COMMISSION_BUS";
    public static final String FLEET_REASSIGN_BUS = "FLEET_REASSIGN_BUS";
    public static final String PLANNING_SAVE_DRAFT = "PLANNING_SAVE_DRAFT";
    public static final String PLANNING_VALIDATE_DRAFT = "PLANNING_VALIDATE_DRAFT";
    public static final String PLANNING_ASSIGN_BLOCKS = "PLANNING_ASSIGN_BLOCKS";
    public static final String PLANNING_PUBLISH_PLAN = "PLANNING_PUBLISH_PLAN";
    public static final String PLANNING_OPTIMIZE = "PLANNING_OPTIMIZE";
    public static final String INCIDENT_TRIGGER = "INCIDENT_TRIGGER";
    public static final String INCIDENT_RESOLVE = "INCIDENT_RESOLVE";
    public static final String SIMULATION_COMMAND = "SIMULATION_COMMAND";
    public static final String CPSAT_OPTIMIZE_APPLY = "CPSAT_OPTIMIZE_APPLY";
    public static final String ML_RETRAIN = "ML_RETRAIN";
    public static final String TELEMETRY_CLEAR_RUNS = "TELEMETRY_CLEAR_RUNS";
    public static final String GTFS_IMPORT = "GTFS_IMPORT";
    public static final String GTFS_RESET_CASABLANCA = "GTFS_RESET_CASABLANCA";
    public static final String GTFS_EXPORT = "GTFS_EXPORT";
    public static final String SUMO_START = "SUMO_START";
    public static final String SUMO_STOP = "SUMO_STOP";
    public static final String ADMIN_ROLE_UPDATE = "ADMIN_ROLE_UPDATE";

    private OperatorActionNames() {
    }

    /** Maps a mutating request to its canonical action name. */
    public static String actionFor(String method, String path) {
        String verb = method == null ? "" : method.trim().toUpperCase(Locale.ROOT);
        String target = path == null ? "" : path;
        if ("POST".equals(verb)) {
            switch (target) {
                case "/api/v1/fleet/buses": return FLEET_COMMISSION_BUS;
                case "/api/v1/fleet/assign": return FLEET_REASSIGN_BUS;
                case "/api/v1/incidents": return INCIDENT_TRIGGER;
                case "/api/v1/simulation/commands": return SIMULATION_COMMAND;
                case "/api/v1/dispatch/optimize": return CPSAT_OPTIMIZE_APPLY;
                case "/api/v1/ml/retrain": return ML_RETRAIN;
                case "/api/v1/gtfs/import": return GTFS_IMPORT;
                case "/api/v1/gtfs/reset-casablanca": return GTFS_RESET_CASABLANCA;
                case "/api/v1/sumo/start": return SUMO_START;
                case "/api/v1/sumo/stop": return SUMO_STOP;
                default:
                    if (target.startsWith("/api/v1/planning/routes/") && target.endsWith("/draft")) {
                        return PLANNING_SAVE_DRAFT;
                    }
                    if (target.startsWith("/api/v1/planning/routes/") && target.endsWith("/optimize")) {
                        return PLANNING_OPTIMIZE;
                    }
                    if (target.startsWith("/api/v1/planning/plans/") && target.endsWith("/validate")) {
                        return PLANNING_VALIDATE_DRAFT;
                    }
                    if (target.startsWith("/api/v1/planning/plans/") && target.endsWith("/publish")) {
                        return PLANNING_PUBLISH_PLAN;
                    }
                    if (target.startsWith("/api/v1/incidents/") && target.endsWith("/resolve")) {
                        return INCIDENT_RESOLVE;
                    }
            }
        } else if ("GET".equals(verb) && target.equals("/api/v1/gtfs/export")) {
            return GTFS_EXPORT;
        } else if ("PUT".equals(verb)
                && target.startsWith("/api/v1/planning/plans/")
                && target.endsWith("/blocks")) {
            return PLANNING_ASSIGN_BLOCKS;
        } else if ("DELETE".equals(verb) && target.equals("/api/v1/telemetry/runs")) {
            return TELEMETRY_CLEAR_RUNS;
        } else if ("PATCH".equals(verb)
                && target.startsWith("/api/v1/admin/users/")
                && target.endsWith("/role")) {
            return ADMIN_ROLE_UPDATE;
        }
        return verb + " " + target;
    }
}

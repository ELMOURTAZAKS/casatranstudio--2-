package com.casabus.orchestrator.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.io.IOException;
import java.util.Arrays;

/**
 * Resource-server security for the canonical /api/v1 contract. Public surface:
 * GET /api/v1/health and GET /api/v1/client-config plus the /ws handshake and
 * the MVC /error dispatch. Every other /api/** request requires a verified
 * Firebase bearer token (Requirements 2.1, 2.3), and every mutating endpoint
 * additionally carries a path-level role rule mirroring the Preview Runtime's
 * requireRole matrix (Requirement 2.7):
 *
 * <ul>
 *   <li>fleet mutations (POST /api/v1/fleet/buses, POST /api/v1/fleet/assign):
 *       ADMIN, DISPATCHER — the canonical contract table and the frozen
 *       apiContract.ts matrix pin fleet mutations to ADMIN/DISPATCHER, so a
 *       PLANNER token is denied 403 with a DENIED audit entry;</li>
 *   <li>planning workflow and optimize (draft, validate, blocks, publish,
 *       route optimize): ADMIN, PLANNER;</li>
 *   <li>dispatch holding POST /api/v1/dispatch/optimize: authenticated for
 *       preview mode; apply mode is re-checked against ADMIN/DISPATCHER inside
 *       DispatchController because the role depends on the request body;</li>
 *   <li>incident mutations, simulation commands, simulator start/stop:
 *       ADMIN, DISPATCHER;</li>
 *   <li>GTFS import/reset and the persisted-state export read: ADMIN (the
 *       frozen apiContract.ts matrix pins gtfs-export to an ADMIN guard);</li>
 *   <li>ML retrain: ADMIN, PLANNER;</li>
 *   <li>telemetry run deletion: ADMIN.</li>
 * </ul>
 *
 * The planning workflow, GTFS, and simulator-control path rules are live even
 * though several of those controllers arrive with later tasks: authorization
 * runs before dispatch, so a wrong-role request already fails as 403 and an
 * anonymous request as 401 today.
 */
@Configuration
@EnableWebSecurity
public class SecurityConfig {

    private final String[] allowedOrigins;
    private final OperatorActionAuditService auditService;

    public SecurityConfig(
            @Value("${casabus.cors.allowed-origins:http://localhost:3000,http://127.0.0.1:3000}") String originsCsv,
            OperatorActionAuditService auditService) {
        this.allowedOrigins = Arrays.stream(originsCsv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toArray(String[]::new);
        this.auditService = auditService;
    }

    @Bean
    public SecurityFilterChain securityFilterChain(
            HttpSecurity http, JwtDecoder firebaseJwtDecoder, FirebaseUserResolver userResolver) throws Exception {
        http
                .csrf(AbstractHttpConfigurer::disable)
                .cors(cors -> cors.configurationSource(apiCorsConfigurationSource()))
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers(HttpMethod.GET, "/api/v1/health", "/api/v1/client-config").permitAll()
                        // Batch prediction is a read-only ML endpoint — no PII, public
                        .requestMatchers(HttpMethod.POST, "/api/v1/predict/batch").permitAll()
                        // Live telemetry reads are public — the snapshot and status endpoints
                        // carry no sensitive operator or PII data, only simulation state.
                        // Keeping them unauthenticated lets the Console render the live map
                        // before the user signs in, so the login button is always visible.
                        .requestMatchers(HttpMethod.GET,
                                "/api/v1/simulation/snapshot",
                                "/api/v1/telemetry/status",
                                "/api/v1/sumo/status",
                                "/api/v1/ml/status").permitAll()
                        .requestMatchers("/ws/**").permitAll()
                        .requestMatchers("/error").permitAll()
                        // Fleet mutations: ADMIN, DISPATCHER (canonical
                        // contract table + apiContract.ts guard fixture).
                        // Identity read: any authenticated resolved operator (Node parity).
                        .requestMatchers(HttpMethod.GET, "/api/v1/auth/me").authenticated()
                        // Fleet history listing: authenticated read
                        // (Requirement 7.3 role-appropriate read access).
                        .requestMatchers(HttpMethod.GET, "/api/v1/fleet/history/*").authenticated()
                        .requestMatchers(HttpMethod.POST, "/api/v1/fleet/buses", "/api/v1/fleet/assign")
                        .hasAnyRole("ADMIN", "DISPATCHER")
                        // Planning workflow and planning suggestion: ADMIN, PLANNER.
                        .requestMatchers(HttpMethod.POST,
                                "/api/v1/planning/routes/*/draft",
                                "/api/v1/planning/routes/*/optimize",
                                "/api/v1/planning/plans/*/validate",
                                "/api/v1/planning/plans/*/publish")
                        .hasAnyRole("ADMIN", "PLANNER")
                        .requestMatchers(HttpMethod.PUT, "/api/v1/planning/plans/*/blocks")
                        .hasAnyRole("ADMIN", "PLANNER")
                        // Incident mutations, simulation commands, simulator control: ADMIN, DISPATCHER.
                        .requestMatchers(HttpMethod.POST,
                                "/api/v1/incidents",
                                "/api/v1/incidents/*/resolve",
                                "/api/v1/simulation/commands",
                                "/api/v1/sumo/start",
                                "/api/v1/sumo/stop")
                        .hasAnyRole("ADMIN", "DISPATCHER")
                        // Holding dispatch: authenticated preview, apply-mode role checked in DispatchController.
                        .requestMatchers(HttpMethod.POST, "/api/v1/dispatch/optimize").authenticated()
                        // GTFS ingestion is ADMIN-only, and so is the export
                        // read rendering persisted master data (frozen
                        // apiContract.ts matrix: gtfs-export guard ADMIN).
                        .requestMatchers(HttpMethod.POST,
                                "/api/v1/gtfs/import",
                                "/api/v1/gtfs/reset-casablanca")
                        .hasRole("ADMIN")
                        .requestMatchers(HttpMethod.GET, "/api/v1/gtfs/export").hasRole("ADMIN")
                        // Model retraining: ADMIN, PLANNER.
                        .requestMatchers(HttpMethod.POST, "/api/v1/ml/retrain")
                        .hasAnyRole("ADMIN", "PLANNER")
                        // Operator directory and role management: ADMIN-only
                        // (Node parity, Requirement 2.6).
                        .requestMatchers(HttpMethod.GET, "/api/v1/admin/users").hasRole("ADMIN")
                        .requestMatchers(HttpMethod.PATCH, "/api/v1/admin/users/*/role").hasRole("ADMIN")
                        // Destructive telemetry history delete: ADMIN-only.
                        .requestMatchers(HttpMethod.DELETE, "/api/v1/telemetry/runs").hasRole("ADMIN")
                        // Every remaining /api/** call (reads included) stays authenticated.
                        .requestMatchers("/api/**").authenticated()
                        .anyRequest().denyAll())
                .oauth2ResourceServer(oauth2 -> oauth2
                        .jwt(jwt -> jwt
                                .decoder(firebaseJwtDecoder)
                                .jwtAuthenticationConverter(new FirebaseJwtAuthenticationConverter(userResolver))))
                .exceptionHandling(handling -> handling
                        .authenticationEntryPoint(new JsonUnauthorizedEntryPoint())
                        .accessDeniedHandler(new JsonAccessDeniedHandler()));
        return http.build();
    }

    /**
     * Mirrors CorsConfig / WebSocketConfig so authenticated cross-origin calls
     * carry explicit origins with credentials instead of wildcards.
     */
    @Bean
    public CorsConfigurationSource apiCorsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOrigins(Arrays.asList(allowedOrigins));
        configuration.setAllowedMethods(Arrays.asList(
                HttpMethod.GET.name(), HttpMethod.POST.name(), HttpMethod.PUT.name(),
                HttpMethod.PATCH.name(), HttpMethod.DELETE.name(), HttpMethod.OPTIONS.name()));
        configuration.setAllowedHeaders(Arrays.asList(
                "Authorization", "Content-Type", "Accept", "X-Requested-With"));
        configuration.setAllowCredentials(true);
        configuration.setMaxAge(3600L);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", configuration);
        return source;
    }

    private static final class JsonUnauthorizedEntryPoint implements AuthenticationEntryPoint {
        @Override
        public void commence(HttpServletRequest request, HttpServletResponse response,
                AuthenticationException authException) throws IOException {
            writeJson(response, HttpServletResponse.SC_UNAUTHORIZED,
                    "{\"error\":\"unauthorized\",\"status\":401,\"message\":\""
                            + escape(authException.getMessage()) + "\"}");
        }
    }

    /**
     * Writes the JSON 403 body and records the denial in the Telemetry Store
     * with the resolved operator identity and the canonical action name
     * (Requirement 2.4). The handler runs on the request thread, so the
     * resolved principal is still bound to the security context here.
     */
    private final class JsonAccessDeniedHandler implements AccessDeniedHandler {
        @Override
        public void handle(HttpServletRequest request, HttpServletResponse response,
                org.springframework.security.access.AccessDeniedException accessDeniedException)
                throws IOException {
            String endpoint = request.getRequestURI();
            String action = OperatorActionNames.actionFor(request.getMethod(), endpoint);
            OperatorPrincipal operator = null;
            Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
            if (authentication instanceof OperatorAuthToken token) {
                operator = token.getOperator();
            }
            auditService.recordDenied(operator, action, endpoint, "insufficient_role");
            String uid = operator != null ? operator.getUid() : "";
            writeJson(response, HttpServletResponse.SC_FORBIDDEN,
                    "{\"error\":\"forbidden\",\"status\":403,\"message\":\"insufficient_role\",\"uid\":\""
                            + escape(uid) + "\"}");
        }
    }

    private static void writeJson(HttpServletResponse response, int status, String body) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write(body);
    }

    private static String escape(String message) {
        if (message == null) {
            return "";
        }
        return message.replace("\\", "\\\\").replace("\"", "'");
    }
}

package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import com.casabus.orchestrator.security.AuthContextService;
import com.casabus.orchestrator.security.OperatorPrincipal;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import java.util.Map;

/**
 * Identity endpoint for the canonical contract (Requirement 2.6). The path is
 * guarded as authenticated by SecurityConfig, so any resolved operator role may
 * read its own persisted profile plus the console permission matrix, matching
 * the Preview Runtime's GET /api/v1/auth/me handler in server.ts.
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {
    private final AuthContextService authContext;
    private final UserRepository userRepository;

    public AuthController(AuthContextService authContext, UserRepository userRepository) {
        this.authContext = authContext;
        this.userRepository = userRepository;
    }

    @GetMapping("/me")
    public ResponseEntity<Map<String, Object>> me() {
        OperatorPrincipal operator = authContext.require();
        Map<String, Object> profile = userRepository.findByUid(operator.getUid())
                .map(UserResponseViews::profile)
                .orElseGet(() -> UserResponseViews.profile(operator));
        Map<String, Object> body = Map.of(
                "user", profile,
                "permissions", UserResponseViews.permissions(operator.getRole()));
        return ResponseEntity.ok(body);
    }
}

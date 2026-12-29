package com.casabus.orchestrator.security;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Component;

import java.time.Instant;

/**
 * Resolves a verified Firebase ID token to the persisted users record.
 *
 * First-time login: auto-provisions with DISPATCHER role. Uses a
 * find-after-conflict pattern to handle the race where two concurrent
 * requests both attempt to insert the same uid.
 */
@Component
public class FirebaseUserResolver {

    private final UserRepository userRepository;

    public FirebaseUserResolver(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    public OperatorPrincipal resolve(Jwt jwt) {
        String uid = jwt.getSubject();
        if (uid == null || uid.isBlank()) {
            throw new UnresolvedOperatorException("Firebase token carries no subject (sub) claim");
        }

        String tokenEmail = jwt.getClaimAsString("email");
        String tokenName  = jwt.getClaimAsString("name");

        UserEntity user = findOrCreate(uid, tokenEmail, tokenName);

        // Keep email / display name in sync with Firebase on each login.
        boolean dirty = false;
        if (tokenEmail != null && !tokenEmail.isBlank() && !tokenEmail.equals(user.getEmail())) {
            user.setEmail(tokenEmail);
            dirty = true;
        }
        if (tokenName != null && !tokenName.isBlank() && !tokenName.equals(user.getDisplayName())) {
            user.setDisplayName(tokenName);
            dirty = true;
        }
        user.setLastLoginAt(Instant.now());
        if (dirty) {
            try {
                userRepository.save(user);
            } catch (DataIntegrityViolationException ignored) {
                // Another thread updated concurrently — not a problem.
            }
        }

        String roleStr = user.getRole();
        if (roleStr == null || roleStr.isBlank()) {
            throw new UnresolvedOperatorException(
                    "Persisted record for uid '" + uid + "' has no role assigned");
        }
        OperatorRole role = OperatorRole.from(roleStr)
                .orElseThrow(() -> new UnresolvedOperatorException(
                        "Persisted record for uid '" + uid + "' has unrecognized role '" + roleStr + "'"));

        String email = tokenEmail != null && !tokenEmail.isBlank()
                ? tokenEmail : nullToEmpty(user.getEmail());
        return new OperatorPrincipal(uid, email, role);
    }

    private UserEntity findOrCreate(String uid, String email, String name) {
        return userRepository.findByUid(uid).orElseGet(() -> {
            UserEntity fresh = new UserEntity();
            fresh.setUid(uid);
            fresh.setEmail(email != null ? email : "");
            fresh.setDisplayName(name != null ? name : "");
            fresh.setRole("DISPATCHER");
            fresh.setLastLoginAt(Instant.now());
            try {
                UserEntity saved = userRepository.save(fresh);
                if (saved == null) {
                    throw new UnresolvedOperatorException(
                            "No persisted users record exists for verified Firebase uid '" + uid + "'");
                }
                return saved;
            } catch (UnresolvedOperatorException e) {
                throw e;
            } catch (DataIntegrityViolationException e) {
                // Race condition: another request inserted first — just load it.
                return userRepository.findByUid(uid)
                        .orElseThrow(() -> new UnresolvedOperatorException(
                                "Cannot resolve uid '" + uid + "' after insert conflict"));
            }
        });
    }

    private static String nullToEmpty(String value) {
        return value == null ? "" : value;
    }
}

package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.jpa.UserEntity;
import com.casabus.orchestrator.repository.jpa.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.time.Instant;

@Component
public class AdminUserSeedingService implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(AdminUserSeedingService.class);

    private final UserRepository userRepository;

    public AdminUserSeedingService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    @Override
    public void run(ApplicationArguments args) {
        try {
            if (userRepository.existsByRole("ADMIN")) {
                log.info("Admin user already exists — skipping seed");
                return;
            }
            UserEntity admin = new UserEntity();
            admin.setUid("ADMIN_SEED_001");
            admin.setEmail("admin@casabus.ma");
            admin.setDisplayName("Admin User");
            admin.setRole("ADMIN");
            admin.setAssignedDepotId(null);
            admin.setCreatedAt(Instant.now());
            admin.setLastLoginAt(Instant.now());
            userRepository.save(admin);
            log.info("Seeded admin user admin@casabus.ma (uid=ADMIN_SEED_001)");
        } catch (Exception e) {
            log.warn("AdminUserSeedingService failed — application startup continues: {}", e.getMessage());
        }
    }
}

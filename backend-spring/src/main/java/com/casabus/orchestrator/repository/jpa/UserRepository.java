package com.casabus.orchestrator.repository.jpa;
import com.casabus.orchestrator.domain.jpa.UserEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;
import java.util.List;
import java.util.Optional;
@Repository
public interface UserRepository extends JpaRepository<UserEntity, Long> {
    Optional<UserEntity> findByUid(String uid);
    /** Operator directory ordering used by the Preview Runtime (lastLoginAt desc). */
    List<UserEntity> findAllByOrderByLastLoginAtDesc();
    boolean existsByRole(String role);
}

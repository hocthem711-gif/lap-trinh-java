package com.smartfarm.backend.repository;

import com.smartfarm.backend.entity.SyncLog;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface SyncLogRepository extends JpaRepository<SyncLog, Long> {
    List<SyncLog> findByUavCodeOrderBySyncTimeDesc(String uavCode);
    List<SyncLog> findAllByOrderBySyncTimeDesc();
    List<SyncLog> findTop50ByOrderBySyncTimeDesc();
    List<SyncLog> findTop50ByUavCodeOrderBySyncTimeDesc(String uavCode);
    Optional<SyncLog> findFirstBySessionIdOrderBySyncTimeDesc(String sessionId);
}

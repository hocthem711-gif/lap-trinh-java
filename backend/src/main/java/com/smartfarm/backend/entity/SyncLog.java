package com.smartfarm.backend.entity;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import jakarta.persistence.*;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

@Entity
@Table(name = "sync_logs", indexes = {
        @Index(name = "idx_synclog_time", columnList = "sync_time"),
        @Index(name = "idx_synclog_uav_time", columnList = "uav_code, sync_time"),
        @Index(name = "idx_synclog_session", columnList = "session_id")
})
@Data
@EqualsAndHashCode(callSuper = true)
@NoArgsConstructor
@JsonIgnoreProperties({"hibernateLazyInitializer", "handler"})
public class SyncLog extends BaseEntity {

    @Column(name = "uav_code", nullable = false)
    private String uavCode;

    @Column(name = "sync_time", nullable = false)
    private LocalDateTime syncTime;

    @Column(length = 30)
    private String status; // HANDSHAKE_OK, SUCCESS, FAILED, COMPLETED

    @Column(length = 500)
    private String message;

    @Column(name = "session_id")
    private String sessionId;

    @Column(name = "zone_id")
    private Long zoneId;

    @Column(name = "total_records")
    private Integer totalRecords = 0;

    @Column(name = "synced_records")
    private Integer syncedRecords = 0;

    @Column(name = "duplicates_skipped")
    private Integer duplicatesSkipped = 0;

    public SyncLog(String uavCode, LocalDateTime syncTime, String status, String message, String sessionId) {
        this.uavCode = uavCode;
        this.syncTime = syncTime;
        this.status = status;
        this.message = message;
        this.sessionId = sessionId;
    }

    public String getUavId() {
        return uavCode;
    }

    public String getSyncSessionId() {
        return sessionId != null ? sessionId :
                ("SYNC-" + uavCode + "-" + (syncTime != null ? syncTime.toEpochSecond(java.time.ZoneOffset.UTC) : System.currentTimeMillis() / 1000));
    }
}

package com.smartfarm.backend.service;

import com.smartfarm.backend.dto.request.AlertCreateRequest;
import com.smartfarm.backend.entity.*;
import com.smartfarm.backend.repository.SensorDataRepository;
import com.smartfarm.backend.repository.SensorRepository;
import com.smartfarm.backend.repository.ThresholdRepository;
import com.smartfarm.backend.repository.UavRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

/**
 * Bộ giám sát kết nối thiết bị định kỳ (F09 - Data Timeout Detection).
 * Tự động phát hiện cảm biến hoặc UAV mất tín hiệu quá thời gian chờ cấu hình,
 * chuyển trạng thái thiết bị sang ngoại tuyến và phát cảnh báo cho quản trị viên.
 */
@Service
public class DeviceConnectivityMonitor {

    private static final Logger log = LoggerFactory.getLogger(DeviceConnectivityMonitor.class);
    private static final int DEFAULT_TIMEOUT_SECONDS = 300;

    private final SensorRepository sensorRepository;
    private final SensorDataRepository sensorDataRepository;
    private final ThresholdRepository thresholdRepository;
    private final UavRepository uavRepository;
    private final AlertService alertService;

    public DeviceConnectivityMonitor(SensorRepository sensorRepository,
                                     SensorDataRepository sensorDataRepository,
                                     ThresholdRepository thresholdRepository,
                                     UavRepository uavRepository,
                                     AlertService alertService) {
        this.sensorRepository = sensorRepository;
        this.sensorDataRepository = sensorDataRepository;
        this.thresholdRepository = thresholdRepository;
        this.uavRepository = uavRepository;
        this.alertService = alertService;
    }

    @Scheduled(
            fixedDelayString = "${app.monitor.check-interval-ms:60000}",
            initialDelayString = "${app.monitor.initial-delay-ms:45000}"
    )
    @Transactional
    public int checkDeviceTimeouts() {
        LocalDateTime now = LocalDateTime.now();
        int offlineDetected = 0;

        List<Sensor> sensors = sensorRepository.findAll();
        for (Sensor sensor : sensors) {
            if (sensor.getStatus() != SensorStatus.ACTIVE) {
                continue;
            }

            int timeoutSeconds = resolveTimeoutSeconds(sensor);
            Optional<SensorData> latestOpt = sensorDataRepository.findFirstBySensorIdOrderByRecordedAtDesc(sensor.getId());

            boolean timedOut;
            if (latestOpt.isEmpty()) {
                LocalDateTime installedAt = sensor.getInstalledAt() != null ? sensor.getInstalledAt() : sensor.getCreatedAt();
                timedOut = installedAt == null || installedAt.plusSeconds(timeoutSeconds).isBefore(now);
            } else {
                LocalDateTime lastRecorded = latestOpt.get().getRecordedAt();
                timedOut = lastRecorded != null && lastRecorded.plusSeconds(timeoutSeconds).isBefore(now);
            }

            if (timedOut) {
                sensor.setStatus(SensorStatus.INACTIVE);
                sensorRepository.save(sensor);
                offlineDetected++;

                if (sensor.getZone() != null && sensor.getZone().getId() != null) {
                    String msg = String.format(
                            "[MẤT TÍN HIỆU] Cảm biến %s (%s) không gửi dữ liệu quá %d giây — đã chuyển sang trạng thái INACTIVE",
                            sensor.getSensorCode(), sensor.getSensorType(), timeoutSeconds);
                    try {
                        alertService.createAlert(new AlertCreateRequest(
                                msg, AlertLevel.WARNING, sensor.getZone().getId(), sensor.getId()));
                    } catch (Exception ex) {
                        log.warn("Không thể tạo cảnh báo mất tín hiệu cho sensor {}: {}", sensor.getSensorCode(), ex.getMessage());
                    }
                }
            }
        }

        List<Uav> uavs = uavRepository.findAll();
        for (Uav uav : uavs) {
            if (Boolean.TRUE.equals(uav.getIsConnected())) {
                LocalDateTime lastSeen = uav.getLastSeenAt();
                if (lastSeen == null || lastSeen.plusSeconds(DEFAULT_TIMEOUT_SECONDS).isBefore(now)) {
                    uav.setIsConnected(false);
                    uavRepository.save(uav);
                    log.info("[TIMEOUT-MONITOR] UAV {} quá hạn heartbeat, đã chuyển isConnected=false", uav.getCode());
                }
            }
        }

        return offlineDetected;
    }

    private int resolveTimeoutSeconds(Sensor sensor) {
        if (sensor.getZone() == null || sensor.getZone().getId() == null) {
            return DEFAULT_TIMEOUT_SECONDS;
        }
        return thresholdRepository.findByZoneIdAndSensorType(sensor.getZone().getId(), sensor.getSensorType())
                .map(Threshold::getTimeoutSeconds)
                .filter(t -> t != null && t >= 10)
                .orElse(DEFAULT_TIMEOUT_SECONDS);
    }
}

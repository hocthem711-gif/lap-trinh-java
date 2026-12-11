package com.smartfarm.backend.service;

import com.smartfarm.backend.dto.request.AlertCreateRequest;
import com.smartfarm.backend.entity.AlertLevel;
import com.smartfarm.backend.entity.Sensor;
import com.smartfarm.backend.entity.SensorType;
import com.smartfarm.backend.entity.Threshold;
import com.smartfarm.backend.entity.Zone;
import com.smartfarm.backend.repository.ThresholdRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Bộ đánh giá ngưỡng cảnh báo tự động (F08, F09, F10).
 * Đối chiếu dữ liệu cảm biến thu nạp theo thời gian thực với cấu hình Threshold của từng Zone,
 * kiểm tra pin yếu và tự động kích hoạt Alert + Email + WebSocket kèm cơ chế chống lặp (cooldown).
 */
@Service
public class ThresholdEvaluationService {

    private static final Logger log = LoggerFactory.getLogger(ThresholdEvaluationService.class);

    private final ThresholdRepository thresholdRepository;
    private final AlertService alertService;
    private final long cooldownSeconds;
    private final ConcurrentHashMap<String, LocalDateTime> lastAlertSentMap = new ConcurrentHashMap<>();

    public ThresholdEvaluationService(ThresholdRepository thresholdRepository,
                                      AlertService alertService,
                                      @Value("${app.alert.cooldown-seconds:180}") long cooldownSeconds) {
        this.thresholdRepository = thresholdRepository;
        this.alertService = alertService;
        this.cooldownSeconds = cooldownSeconds;
    }

    /**
     * Đánh giá một số đo cảm biến mới, tự động phát sinh Alert nếu vi phạm ngưỡng giá trị hoặc pin yếu.
     *
     * @return Chuỗi trạng thái chuẩn hóa của bản ghi: "CRITICAL", "WARNING", hoặc "NORMAL".
     */
    public String evaluateReading(Sensor sensor, Double value, String unit, Double batteryLevel) {
        return evaluateMetric(sensor, sensor != null ? sensor.getSensorType() : null, value, unit, batteryLevel);
    }

    /**
     * Đánh giá một chỉ số cụ thể trong gói tin thu thập từ trạm cảm biến theo ngưỡng Zone tương ứng.
     *
     * @return Chuỗi trạng thái chuẩn hóa của bản ghi: "CRITICAL", "WARNING", hoặc "NORMAL".
     */
    public String evaluateMetric(Sensor sensor, SensorType metricType, Double value, String unit, Double batteryLevel) {
        if (sensor == null || value == null || metricType == null) {
            return "NORMAL";
        }

        Zone zone = sensor.getZone();
        if (zone == null || zone.getId() == null) {
            return "NORMAL";
        }

        Optional<Threshold> thresholdOpt = thresholdRepository.findByZoneIdAndSensorType(zone.getId(), metricType);
        Double batteryThreshold = 20.0;
        AlertLevel valueViolationLevel = null;
        String valueViolationMessage = null;

        if (thresholdOpt.isPresent()) {
            Threshold threshold = thresholdOpt.get();
            if (threshold.getBatteryLowThreshold() != null) {
                batteryThreshold = threshold.getBatteryLowThreshold();
            }

            if (Boolean.TRUE.equals(threshold.getEnabled())) {
                // Cảnh báo ánh sáng theo thời gian trong ngày:
                // Ban đêm & bình minh/hoàng hôn không cảnh báo thiếu sáng (chỉ giám sát thiếu sáng vào ban ngày 07:00 - 17:00)
                boolean checkLowThreshold = metricType != SensorType.LIGHT || isDaylightWindow(LocalTime.now());

                if (checkLowThreshold && threshold.getCriticalMin() != null && value < threshold.getCriticalMin()) {
                    valueViolationLevel = AlertLevel.CRITICAL;
                    valueViolationMessage = String.format(
                            "[NGUY CẤP] %s (%s - %s) giảm xuống %.2f%s — thấp hơn ngưỡng nguy cấp dưới (%.2f%s)",
                            sensor.getName() != null ? sensor.getName() : sensor.getSensorCode(),
                            sensor.getSensorCode(), metricType.name(), value, unit, threshold.getCriticalMin(), unit);
                } else if (threshold.getCriticalMax() != null && value > threshold.getCriticalMax()) {
                    valueViolationLevel = AlertLevel.CRITICAL;
                    valueViolationMessage = String.format(
                            "[NGUY CẤP] %s (%s - %s) tăng vọt lên %.2f%s — vượt ngưỡng nguy cấp trên (%.2f%s)",
                            sensor.getName() != null ? sensor.getName() : sensor.getSensorCode(),
                            sensor.getSensorCode(), metricType.name(), value, unit, threshold.getCriticalMax(), unit);
                } else if (checkLowThreshold && threshold.getMinValue() != null && value < threshold.getMinValue()) {
                    valueViolationLevel = AlertLevel.WARNING;
                    valueViolationMessage = String.format(
                            "[CẢNH BÁO] %s (%s - %s) đạt %.2f%s — thấp hơn ngưỡng an toàn tối thiểu (%.2f%s)",
                            sensor.getName() != null ? sensor.getName() : sensor.getSensorCode(),
                            sensor.getSensorCode(), metricType.name(), value, unit, threshold.getMinValue(), unit);
                } else if (threshold.getMaxValue() != null && value > threshold.getMaxValue()) {
                    valueViolationLevel = AlertLevel.WARNING;
                    valueViolationMessage = String.format(
                            "[CẢNH BÁO] %s (%s - %s) đạt %.2f%s — vượt ngưỡng an toàn tối đa (%.2f%s)",
                            sensor.getName() != null ? sensor.getName() : sensor.getSensorCode(),
                            sensor.getSensorCode(), metricType.name(), value, unit, threshold.getMaxValue(), unit);
                }
            }
        }

        if (valueViolationLevel != null) {
            dispatchWithCooldown("VAL:" + sensor.getId() + ":" + metricType.name() + ":" + valueViolationLevel,
                    valueViolationMessage, valueViolationLevel, zone.getId(), sensor.getId());
        }

        AlertLevel batteryViolationLevel = null;
        if (batteryLevel != null && batteryLevel <= batteryThreshold) {
            batteryViolationLevel = batteryLevel <= 10.0 ? AlertLevel.CRITICAL : AlertLevel.WARNING;
            String batMsg = String.format(
                    "[PIN YẾU] Cảm biến %s tại %s còn %.1f%% pin (ngưỡng cảnh báo %.1f%%)",
                    sensor.getSensorCode(), zone.getName(), batteryLevel, batteryThreshold);
            dispatchWithCooldown("BAT:" + sensor.getId() + ":" + batteryViolationLevel,
                    batMsg, batteryViolationLevel, zone.getId(), sensor.getId());
        }

        if (valueViolationLevel == AlertLevel.CRITICAL || batteryViolationLevel == AlertLevel.CRITICAL) {
            return "CRITICAL";
        }
        if (valueViolationLevel == AlertLevel.WARNING || batteryViolationLevel == AlertLevel.WARNING) {
            return "WARNING";
        }
        return "NORMAL";
    }

    private void dispatchWithCooldown(String key, String message, AlertLevel level, Long zoneId, Long sensorId) {
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime lastSent = lastAlertSentMap.get(key);
        if (lastSent != null && lastSent.plusSeconds(cooldownSeconds).isAfter(now)) {
            return;
        }
        lastAlertSentMap.put(key, now);
        try {
            alertService.createAlert(new AlertCreateRequest(message, level, zoneId, sensorId));
        } catch (Exception ex) {
            log.warn("Không thể tạo cảnh báo tự động [{}]: {}", key, ex.getMessage());
        }
    }

    private boolean isDaylightWindow(LocalTime time) {
        int hour = time.getHour();
        return hour >= 7 && hour < 17;
    }

    public void clearCooldownCache() {
        lastAlertSentMap.clear();
    }
}

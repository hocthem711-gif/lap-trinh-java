package com.smartfarm.backend.service.impl;

import com.smartfarm.backend.dto.request.ThresholdRequest;
import com.smartfarm.backend.dto.response.ThresholdResponse;
import com.smartfarm.backend.entity.SensorType;
import com.smartfarm.backend.entity.Threshold;
import com.smartfarm.backend.entity.Zone;
import com.smartfarm.backend.exception.ResourceNotFoundException;
import com.smartfarm.backend.repository.ThresholdRepository;
import com.smartfarm.backend.repository.ZoneRepository;
import com.smartfarm.backend.service.ThresholdService;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

@Service
public class ThresholdServiceImpl implements ThresholdService {

    private final ThresholdRepository thresholdRepository;
    private final ZoneRepository zoneRepository;

    public ThresholdServiceImpl(ThresholdRepository thresholdRepository, ZoneRepository zoneRepository) {
        this.thresholdRepository = thresholdRepository;
        this.zoneRepository = zoneRepository;
    }

    @Override
    @Transactional
    public ThresholdResponse createThreshold(ThresholdRequest request) {
        validateThresholdBands(request.getCriticalMin(), request.getMinValue(), request.getMaxValue(), request.getCriticalMax());
        validateTimeoutAndBattery(request.getTimeoutSeconds(), request.getBatteryLowThreshold());

        Zone zone = zoneRepository.findById(request.getZoneId())
                .orElseThrow(() -> new ResourceNotFoundException("Zone", "id", request.getZoneId()));

        thresholdRepository.findByZoneIdAndSensorType(request.getZoneId(), request.getSensorType())
                .ifPresent(existing -> {
                    throw new IllegalArgumentException(
                            "Ngưỡng cho " + request.getSensorType() + " tại Zone '" + zone.getName() + "' đã tồn tại (ID: " + existing.getId() + ")");
                });

        Threshold threshold = new Threshold(
                request.getSensorType(),
                request.getMinValue(),
                request.getMaxValue(),
                zone
        );
        if (request.getCriticalMin() != null) threshold.setCriticalMin(request.getCriticalMin());
        if (request.getCriticalMax() != null) threshold.setCriticalMax(request.getCriticalMax());
        if (request.getTimeoutSeconds() != null) threshold.setTimeoutSeconds(request.getTimeoutSeconds());
        if (request.getBatteryLowThreshold() != null) threshold.setBatteryLowThreshold(request.getBatteryLowThreshold());
        if (request.getEnabled() != null) threshold.setEnabled(request.getEnabled());

        Threshold saved = thresholdRepository.save(threshold);
        return toResponse(saved);
    }

    @Override
    @Transactional(readOnly = true)
    public List<ThresholdResponse> getAllThresholds() {
        return thresholdRepository.findAll().stream()
                .map(this::toResponse)
                .collect(Collectors.toList());
    }

    @Override
    @Transactional(readOnly = true)
    public ThresholdResponse getThresholdById(Long id) {
        Threshold threshold = thresholdRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Threshold", "id", id));
        return toResponse(threshold);
    }

    @Override
    @Transactional(readOnly = true)
    public List<ThresholdResponse> getThresholdsByZoneId(Long zoneId) {
        return thresholdRepository.findByZoneId(zoneId).stream()
                .map(this::toResponse)
                .collect(Collectors.toList());
    }

    @Override
    @Transactional
    public ThresholdResponse updateThreshold(Long id, ThresholdRequest request) {
        Threshold threshold = thresholdRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Threshold", "id", id));

        Double newMin = request.getMinValue() != null ? request.getMinValue() : threshold.getMinValue();
        Double newMax = request.getMaxValue() != null ? request.getMaxValue() : threshold.getMaxValue();
        Double newCritMin = request.getCriticalMin() != null ? request.getCriticalMin() : threshold.getCriticalMin();
        Double newCritMax = request.getCriticalMax() != null ? request.getCriticalMax() : threshold.getCriticalMax();
        validateThresholdBands(newCritMin, newMin, newMax, newCritMax);
        validateTimeoutAndBattery(request.getTimeoutSeconds(), request.getBatteryLowThreshold());

        if (request.getMinValue() != null) threshold.setMinValue(request.getMinValue());
        if (request.getMaxValue() != null) threshold.setMaxValue(request.getMaxValue());
        if (request.getCriticalMin() != null) threshold.setCriticalMin(request.getCriticalMin());
        if (request.getCriticalMax() != null) threshold.setCriticalMax(request.getCriticalMax());
        if (request.getTimeoutSeconds() != null) threshold.setTimeoutSeconds(request.getTimeoutSeconds());
        if (request.getBatteryLowThreshold() != null) threshold.setBatteryLowThreshold(request.getBatteryLowThreshold());
        if (request.getEnabled() != null) threshold.setEnabled(request.getEnabled());

        Threshold updated = thresholdRepository.save(threshold);
        return toResponse(updated);
    }

    @Override
    @Transactional
    public void deleteThreshold(Long id) {
        Threshold threshold = thresholdRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Threshold", "id", id));
        thresholdRepository.delete(threshold);
    }

    @Override
    @Transactional
    public List<ThresholdResponse> resetZoneThresholds(Long zoneId) {
        Zone zone = zoneRepository.findById(zoneId)
                .orElseThrow(() -> new ResourceNotFoundException("Zone", "id", zoneId));

        List<Threshold> existingThresholds = thresholdRepository.findByZoneId(zoneId);
        if (!existingThresholds.isEmpty()) {
            thresholdRepository.deleteAll(existingThresholds);
        }

        Object[][] defaults = {
                { SensorType.TEMPERATURE,   10.0, 18.0, 32.0, 40.0 },
                { SensorType.HUMIDITY,      30.0, 50.0, 85.0, 95.0 },
                { SensorType.SOIL_MOISTURE, 20.0, 40.0, 80.0, 95.0 },
                { SensorType.LIGHT,          0.0, 200.0, 80000.0, 100000.0 },
                { SensorType.PH,             4.5, 5.5, 7.0, 8.0 }
        };

        List<Threshold> newThresholds = new ArrayList<>();
        for (Object[] d : defaults) {
            Threshold t = new Threshold((SensorType) d[0], (Double) d[2], (Double) d[3], zone);
            t.setCriticalMin((Double) d[1]);
            t.setCriticalMax((Double) d[4]);
            t.setTimeoutSeconds(300);
            t.setBatteryLowThreshold(20.0);
            t.setEnabled(true);
            newThresholds.add(t);
        }

        List<Threshold> saved = thresholdRepository.saveAll(newThresholds);
        return saved.stream().map(this::toResponse).collect(Collectors.toList());
    }

    private void validateThresholdBands(Double critMin, Double minVal, Double maxVal, Double critMax) {
        if (minVal != null && maxVal != null && minVal > maxVal) {
            throw new IllegalArgumentException(String.format(
                    "Ngưỡng cảnh báo không hợp lệ: minValue (%.1f) không được lớn hơn maxValue (%.1f)", minVal, maxVal));
        }
        if (critMin != null && minVal != null && critMin > minVal) {
            throw new IllegalArgumentException(String.format(
                    "Ngưỡng nguy cấp dưới (criticalMin = %.1f) không được lớn hơn ngưỡng cảnh báo dưới (minValue = %.1f)", critMin, minVal));
        }
        if (critMax != null && maxVal != null && critMax < maxVal) {
            throw new IllegalArgumentException(String.format(
                    "Ngưỡng nguy cấp trên (criticalMax = %.1f) không được nhỏ hơn ngưỡng cảnh báo trên (maxValue = %.1f)", critMax, maxVal));
        }
    }

    private void validateTimeoutAndBattery(Integer timeoutSeconds, Double batteryLowThreshold) {
        if (timeoutSeconds != null && (timeoutSeconds < 10 || timeoutSeconds > 86400)) {
            throw new IllegalArgumentException("Thời gian chờ dữ liệu (timeoutSeconds) phải từ 10 đến 86400 giây");
        }
        if (batteryLowThreshold != null && (batteryLowThreshold < 1.0 || batteryLowThreshold > 95.0)) {
            throw new IllegalArgumentException("Ngưỡng pin yếu (batteryLowThreshold) phải từ 1% đến 95%");
        }
    }

    private ThresholdResponse toResponse(Threshold threshold) {
        Zone zone = threshold.getZone();
        ThresholdResponse resp = new ThresholdResponse(
                threshold.getId(),
                threshold.getSensorType(),
                threshold.getMinValue(),
                threshold.getMaxValue(),
                zone != null ? zone.getId() : null,
                zone != null ? zone.getName() : null,
                threshold.getCreatedAt(),
                threshold.getUpdatedAt()
        );
        resp.setCriticalMin(threshold.getCriticalMin());
        resp.setCriticalMax(threshold.getCriticalMax());
        resp.setTimeoutSeconds(threshold.getTimeoutSeconds());
        resp.setBatteryLowThreshold(threshold.getBatteryLowThreshold());
        resp.setEnabled(threshold.getEnabled() != null ? threshold.getEnabled() : true);
        return resp;
    }
}

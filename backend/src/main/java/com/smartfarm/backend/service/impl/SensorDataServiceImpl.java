package com.smartfarm.backend.service.impl;

import com.smartfarm.backend.dto.request.BulkSyncPayload;
import com.smartfarm.backend.dto.request.IoTSimulatorPayload;
import com.smartfarm.backend.dto.request.SensorDataIngestRequest;
import com.smartfarm.backend.dto.response.*;
import com.smartfarm.backend.entity.Sensor;
import com.smartfarm.backend.entity.SensorData;
import com.smartfarm.backend.entity.SensorStatus;
import com.smartfarm.backend.entity.SensorType;
import com.smartfarm.backend.entity.SyncLog;
import com.smartfarm.backend.entity.Zone;
import com.smartfarm.backend.exception.ResourceNotFoundException;
import com.smartfarm.backend.repository.AlertRepository;
import com.smartfarm.backend.repository.SensorDataRepository;
import com.smartfarm.backend.repository.SensorRepository;
import com.smartfarm.backend.repository.SyncLogRepository;
import com.smartfarm.backend.repository.ZoneRepository;
import com.smartfarm.backend.service.SensorDataService;
import com.smartfarm.backend.service.TelemetryRealtimeService;
import com.smartfarm.backend.service.ThresholdEvaluationService;
import com.smartfarm.backend.validation.SensorDataValidator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.stream.Collectors;

@Service
public class SensorDataServiceImpl implements SensorDataService {

    private static final Logger log = LoggerFactory.getLogger(SensorDataServiceImpl.class);

    private final SensorRepository sensorRepository;
    private final SensorDataRepository sensorDataRepository;
    private final ZoneRepository zoneRepository;
    private final AlertRepository alertRepository;
    private final SensorDataValidator sensorDataValidator;
    private final TelemetryRealtimeService telemetryRealtimeService;
    private final ThresholdEvaluationService thresholdEvaluationService;
    private final SyncLogRepository syncLogRepository;

    public SensorDataServiceImpl(SensorRepository sensorRepository,
                                 SensorDataRepository sensorDataRepository,
                                 ZoneRepository zoneRepository,
                                 AlertRepository alertRepository,
                                 SensorDataValidator sensorDataValidator) {
        this(sensorRepository, sensorDataRepository, zoneRepository, alertRepository, sensorDataValidator, null, null, null);
    }

    public SensorDataServiceImpl(SensorRepository sensorRepository,
                                 SensorDataRepository sensorDataRepository,
                                 ZoneRepository zoneRepository,
                                 AlertRepository alertRepository,
                                 SensorDataValidator sensorDataValidator,
                                 @Nullable TelemetryRealtimeService telemetryRealtimeService) {
        this(sensorRepository, sensorDataRepository, zoneRepository, alertRepository, sensorDataValidator, telemetryRealtimeService, null, null);
    }

    @Autowired
    public SensorDataServiceImpl(SensorRepository sensorRepository,
                                 SensorDataRepository sensorDataRepository,
                                 ZoneRepository zoneRepository,
                                 AlertRepository alertRepository,
                                 SensorDataValidator sensorDataValidator,
                                 @Nullable TelemetryRealtimeService telemetryRealtimeService,
                                 @Nullable ThresholdEvaluationService thresholdEvaluationService,
                                 @Nullable SyncLogRepository syncLogRepository) {
        this.sensorRepository = sensorRepository;
        this.sensorDataRepository = sensorDataRepository;
        this.zoneRepository = zoneRepository;
        this.alertRepository = alertRepository;
        this.sensorDataValidator = sensorDataValidator;
        this.telemetryRealtimeService = telemetryRealtimeService;
        this.thresholdEvaluationService = thresholdEvaluationService;
        this.syncLogRepository = syncLogRepository;
    }

    @Override
    @Transactional
    public SensorDataResponse ingestData(SensorDataIngestRequest request) {
        Sensor sensor = sensorRepository.findBySensorCode(request.getSensorCode())
                .orElseThrow(() -> new ResourceNotFoundException("Sensor", "sensorCode", request.getSensorCode()));

        if (sensor.getStatus() == SensorStatus.MAINTENANCE) {
            throw new IllegalArgumentException("Cảm biến " + sensor.getSensorCode() + " đang ở chế độ bảo trì (MAINTENANCE)");
        }

        LocalDateTime recordedAt = request.getRecordedAt() != null ? request.getRecordedAt() : LocalDateTime.now();

        // 1. Kiểm định tính hợp lệ theo dải vật lý (F19)
        SensorDataValidator.ValidationResult validation = sensorDataValidator.validateReading(
                sensor.getSensorType(),
                request.getValue(),
                request.getBatteryLevel(),
                recordedAt
        );
        if (!validation.isValid()) {
            log.warn("Dữ liệu cảm biến không hợp lệ [{}]: {}", sensor.getSensorCode(), validation.getMessage());
            throw new IllegalArgumentException(validation.getMessage());
        }

        // 2. Chống ghi trùng mốc thời gian (Duplicate detection)
        if (sensorDataRepository.existsBySensorIdAndRecordedAt(sensor.getId(), recordedAt)) {
            log.warn("Bỏ qua bản ghi trùng mốc thời gian cho sensor [{}] tại {}", sensor.getSensorCode(), recordedAt);
            Optional<SensorData> existing = sensorDataRepository.findFirstBySensorIdOrderByRecordedAtDesc(sensor.getId());
            return existing.map(this::toResponse).orElse(null);
        }

        // 3. Kích hoạt trạng thái ACTIVE khi cảm biến thực tế phát dữ liệu
        markSensorActiveIfInactive(sensor);

        // 4. Chuẩn hóa đơn vị đo
        String unit = request.getUnit();
        if (unit == null || unit.trim().isEmpty()) {
            unit = getDefaultUnit(sensor.getSensorType());
        }

        // 5. Tự động kiểm tra ngưỡng cảnh báo & pin yếu (F08, F09, F10)
        String evaluatedStatus = evaluateThresholdStatus(
                sensor, request.getValue(), unit, request.getBatteryLevel(), request.getStatus());

        SensorData sensorData = new SensorData(
                request.getValue(),
                unit,
                request.getBatteryLevel(),
                evaluatedStatus,
                recordedAt,
                sensor
        );
        applySingleMetricColumn(sensorData, sensor.getSensorType(), request.getValue());

        SensorData savedData = sensorDataRepository.save(sensorData);
        log.info("Thu nạp thành công: {} = {}{} ({})",
                sensor.getSensorCode(), savedData.getValue(), savedData.getUnit(), savedData.getStatus());

        SensorDataResponse response = toResponse(savedData);
        if (telemetryRealtimeService != null) {
            try {
                telemetryRealtimeService.broadcastTelemetry(response);
            } catch (Exception ex) {
                log.debug("Không thể broadcast telemetry qua WebSocket/SSE: {}", ex.getMessage());
            }
        }
        return response;
    }

    @Override
    @Transactional
    public List<SensorDataResponse> ingestSimulatorPayload(IoTSimulatorPayload payload) {
        List<SensorDataResponse> responses = new ArrayList<>();

        LocalDateTime recordedAt = payload.getTimestamp() > 0
                ? LocalDateTime.ofInstant(Instant.ofEpochSecond(payload.getTimestamp()), ZoneId.systemDefault())
                : LocalDateTime.now();

        String deviceId = payload.getDeviceId();
        Long zoneId = payload.getZoneId();
        String fallbackStatus = payload.getStatus() != null ? payload.getStatus() : "NORMAL";
        Double batteryLevel = payload.getBatteryLevel() != null ? payload.getBatteryLevel() : 100.0;

        Zone zone = zoneId != null ? zoneRepository.findById(zoneId).orElse(null) : null;

        Double validTemp = validateMetricOrNull(SensorType.TEMPERATURE, payload.getTemperature(), batteryLevel, recordedAt);
        Double validHum = validateMetricOrNull(SensorType.HUMIDITY, payload.getHumidity(), batteryLevel, recordedAt);
        Double validSoil = validateMetricOrNull(SensorType.SOIL_MOISTURE, payload.getSoilMoisture(), batteryLevel, recordedAt);
        Double validLight = validateMetricOrNull(SensorType.LIGHT, payload.getLight(), batteryLevel, recordedAt);
        Double validPh = validateMetricOrNull(SensorType.PH, payload.getPh(), batteryLevel, recordedAt);

        ingestSingleMetric(deviceId + "-TEMP", SensorType.TEMPERATURE, validTemp, "°C", batteryLevel, fallbackStatus, recordedAt, zone,
                validTemp, validHum, validSoil, validLight, validPh).ifPresent(responses::add);
        ingestSingleMetric(deviceId + "-HUM", SensorType.HUMIDITY, validHum, "%", batteryLevel, fallbackStatus, recordedAt, zone,
                validTemp, validHum, validSoil, validLight, validPh).ifPresent(responses::add);
        ingestSingleMetric(deviceId + "-SOIL", SensorType.SOIL_MOISTURE, validSoil, "%", batteryLevel, fallbackStatus, recordedAt, zone,
                validTemp, validHum, validSoil, validLight, validPh).ifPresent(responses::add);
        ingestSingleMetric(deviceId + "-LIGHT", SensorType.LIGHT, validLight, "lux", batteryLevel, fallbackStatus, recordedAt, zone,
                validTemp, validHum, validSoil, validLight, validPh).ifPresent(responses::add);
        ingestSingleMetric(deviceId + "-PH", SensorType.PH, validPh, "pH", batteryLevel, fallbackStatus, recordedAt, zone,
                validTemp, validHum, validSoil, validLight, validPh).ifPresent(responses::add);

        if (responses.isEmpty() && deviceId != null) {
            sensorRepository.findBySensorCode(deviceId).ifPresent(directSensor -> {
                Double primaryVal = resolvePrimaryValueByType(directSensor.getSensorType(), validTemp, validHum, validSoil, validLight, validPh);
                if (primaryVal != null && directSensor.getStatus() != SensorStatus.MAINTENANCE
                        && !sensorDataRepository.existsBySensorIdAndRecordedAt(directSensor.getId(), recordedAt)) {
                    markSensorActiveIfInactive(directSensor);
                    String evaluatedStatus = evaluateFullPacketStatus(directSensor, validTemp, validHum, validSoil, validLight, validPh, batteryLevel, fallbackStatus);
                    SensorData sd = new SensorData(primaryVal, getDefaultUnit(directSensor.getSensorType()), batteryLevel, evaluatedStatus, recordedAt, directSensor);
                    applyPacketMetrics(sd, validTemp, validHum, validSoil, validLight, validPh);
                    responses.add(toResponse(sensorDataRepository.save(sd)));
                }
            });
        }

        log.info("Đã xử lý telemetry từ nút cảm biến '{}' ({} chỉ số hợp lệ)", deviceId, responses.size());

        if (telemetryRealtimeService != null) {
            for (SensorDataResponse resp : responses) {
                try {
                    telemetryRealtimeService.broadcastTelemetry(resp);
                } catch (Exception ex) {
                    log.debug("Không thể broadcast telemetry qua WebSocket/SSE: {}", ex.getMessage());
                }
            }
        }

        return responses;
    }

    @Override
    @Transactional
    public BulkSyncResponse syncBulkData(BulkSyncPayload payload) {
        if (payload == null || payload.getRecords() == null || payload.getRecords().isEmpty()) {
            return new BulkSyncResponse(payload != null ? payload.getSyncSessionId() : null, 0, 0, 0, "Dữ liệu trống");
        }

        List<IoTSimulatorPayload> records = payload.getRecords();
        int totalReceived = records.size();
        int totalDuplicatesSkipped = 0;
        List<SensorData> toSave = new ArrayList<>();
        Set<String> seenKeys = new HashSet<>();
        Map<String, Sensor> sensorCache = new HashMap<>();
        Map<Long, Zone> zoneCache = new HashMap<>();

        for (IoTSimulatorPayload item : records) {
            LocalDateTime recordedAt = item.getTimestamp() > 0
                    ? LocalDateTime.ofInstant(Instant.ofEpochSecond(item.getTimestamp()), ZoneId.systemDefault())
                    : LocalDateTime.now();

            Zone zone = item.getZoneId() != null
                    ? zoneCache.computeIfAbsent(item.getZoneId(), id -> zoneRepository.findById(id).orElse(null))
                    : null;
            String fallbackStatus = item.getStatus() != null ? item.getStatus() : "NORMAL";
            Double batteryLevel = item.getBatteryLevel() != null ? item.getBatteryLevel() : 100.0;

            Double validTemp = validateMetricOrNull(SensorType.TEMPERATURE, item.getTemperature(), batteryLevel, recordedAt);
            Double validHum = validateMetricOrNull(SensorType.HUMIDITY, item.getHumidity(), batteryLevel, recordedAt);
            Double validSoil = validateMetricOrNull(SensorType.SOIL_MOISTURE, item.getSoilMoisture(), batteryLevel, recordedAt);
            Double validLight = validateMetricOrNull(SensorType.LIGHT, item.getLight(), batteryLevel, recordedAt);
            Double validPh = validateMetricOrNull(SensorType.PH, item.getPh(), batteryLevel, recordedAt);

            Object[][] metrics = {
                    { item.getDeviceId() + "-TEMP",  SensorType.TEMPERATURE,   validTemp,  "°C" },
                    { item.getDeviceId() + "-HUM",   SensorType.HUMIDITY,      validHum,   "%" },
                    { item.getDeviceId() + "-SOIL",  SensorType.SOIL_MOISTURE, validSoil,  "%" },
                    { item.getDeviceId() + "-LIGHT", SensorType.LIGHT,         validLight, "lux" },
                    { item.getDeviceId() + "-PH",    SensorType.PH,            validPh,    "pH" }
            };

            boolean matchedAnySuffixed = false;
            for (Object[] m : metrics) {
                String code = (String) m[0];
                SensorType type = (SensorType) m[1];
                Double val = (Double) m[2];
                String unit = (String) m[3];

                if (val == null) continue;

                Sensor sensor = sensorCache.computeIfAbsent(code, c -> findRegisteredSensor(c, type, zone));
                if (sensor == null || sensor.getStatus() == SensorStatus.MAINTENANCE) continue;
                matchedAnySuffixed = true;

                String dedupKey = sensor.getId() + "_" + recordedAt;
                if (seenKeys.contains(dedupKey) || sensorDataRepository.existsBySensorIdAndRecordedAt(sensor.getId(), recordedAt)) {
                    totalDuplicatesSkipped++;
                    continue;
                }

                markSensorActiveIfInactive(sensor);
                String evaluatedStatus = evaluateFullPacketStatus(sensor, validTemp, validHum, validSoil, validLight, validPh, batteryLevel, fallbackStatus);

                seenKeys.add(dedupKey);
                SensorData packetData = new SensorData(val, unit, batteryLevel, evaluatedStatus, recordedAt, sensor);
                applyPacketMetrics(packetData, validTemp, validHum, validSoil, validLight, validPh);
                toSave.add(packetData);
            }

            if (!matchedAnySuffixed && item.getDeviceId() != null) {
                Sensor directSensor = sensorCache.computeIfAbsent(item.getDeviceId(),
                        c -> sensorRepository.findBySensorCode(c).orElse(null));
                if (directSensor != null && directSensor.getStatus() != SensorStatus.MAINTENANCE) {
                    Double primaryVal = resolvePrimaryValueByType(directSensor.getSensorType(), validTemp, validHum, validSoil, validLight, validPh);
                    if (primaryVal != null) {
                        String dedupKey = directSensor.getId() + "_" + recordedAt;
                        if (seenKeys.contains(dedupKey) || sensorDataRepository.existsBySensorIdAndRecordedAt(directSensor.getId(), recordedAt)) {
                            totalDuplicatesSkipped++;
                        } else {
                            markSensorActiveIfInactive(directSensor);
                            String evaluatedStatus = evaluateFullPacketStatus(directSensor, validTemp, validHum, validSoil, validLight, validPh, batteryLevel, fallbackStatus);
                            seenKeys.add(dedupKey);
                            SensorData packetData = new SensorData(primaryVal, getDefaultUnit(directSensor.getSensorType()), batteryLevel, evaluatedStatus, recordedAt, directSensor);
                            applyPacketMetrics(packetData, validTemp, validHum, validSoil, validLight, validPh);
                            toSave.add(packetData);
                        }
                    }
                }
            }
        }

        List<SensorData> savedList = toSave.isEmpty()
                ? Collections.emptyList()
                : sensorDataRepository.saveAll(toSave);

        if (telemetryRealtimeService != null && !savedList.isEmpty()) {
            Map<Long, SensorData> latestPerSensor = new LinkedHashMap<>();
            for (SensorData sd : savedList) {
                if (sd.getSensor() == null || sd.getSensor().getId() == null) continue;
                SensorData prev = latestPerSensor.get(sd.getSensor().getId());
                if (prev == null || (sd.getRecordedAt() != null && prev.getRecordedAt() != null
                        && !sd.getRecordedAt().isBefore(prev.getRecordedAt()))) {
                    latestPerSensor.put(sd.getSensor().getId(), sd);
                }
            }
            for (SensorData latestSd : latestPerSensor.values()) {
                try {
                    telemetryRealtimeService.broadcastTelemetry(toResponse(latestSd));
                } catch (Exception ex) {
                    log.debug("Không thể broadcast bản ghi Bulk Sync qua WebSocket/SSE: {}", ex.getMessage());
                }
            }
        }

        if (syncLogRepository != null) {
            Long detectedZoneId = records.stream()
                    .map(IoTSimulatorPayload::getZoneId)
                    .filter(Objects::nonNull)
                    .findFirst()
                    .orElse(null);
            recordSyncSessionMetrics(payload.getSyncSessionId(), payload.getUavId(),
                    detectedZoneId, totalReceived, toSave.size(), totalDuplicatesSkipped);
        }

        log.info("Bulk Sync [{}]: Nhận {} records, Lưu {} chỉ số, Bỏ qua {} trùng lặp",
                payload.getSyncSessionId(), totalReceived, toSave.size(), totalDuplicatesSkipped);

        return new BulkSyncResponse(
                payload.getSyncSessionId(),
                totalReceived,
                toSave.size(),
                totalDuplicatesSkipped,
                "Đồng bộ hàng loạt thành công!"
        );
    }

    private void recordSyncSessionMetrics(String sessionId, String uavId, Long zoneId,
                                          int totalReceived, int totalSaved, int totalDuplicatesSkipped) {
        try {
            SyncLog syncLog = (sessionId != null && !sessionId.isBlank())
                    ? syncLogRepository.findFirstBySessionIdOrderBySyncTimeDesc(sessionId).orElse(null)
                    : null;
            if (syncLog == null) {
                syncLog = new SyncLog();
                syncLog.setUavCode(uavId != null && !uavId.isBlank() ? uavId.trim().toUpperCase() : "UAV-UNKNOWN");
                syncLog.setSessionId(sessionId);
                syncLog.setSyncTime(LocalDateTime.now());
            }
            int effectiveTotal = syncLog.getTotalRecords() != null
                    ? Math.max(syncLog.getTotalRecords(), totalReceived)
                    : totalReceived;
            int effectiveSaved = syncLog.getSyncedRecords() != null
                    ? Math.max(syncLog.getSyncedRecords(), totalSaved)
                    : totalSaved;
            syncLog.setZoneId(zoneId != null ? zoneId : syncLog.getZoneId());
            syncLog.setTotalRecords(effectiveTotal);
            syncLog.setSyncedRecords(effectiveSaved);
            syncLog.setDuplicatesSkipped(totalDuplicatesSkipped);
            syncLog.setStatus("COMPLETED");
            syncLog.setMessage(String.format("Đồng bộ hoàn tất: nhận %d khung dữ liệu, lưu %d chỉ số, bỏ qua %d trùng lặp.",
                    effectiveTotal, effectiveSaved, totalDuplicatesSkipped));
            syncLogRepository.save(syncLog);
        } catch (Exception ex) {
            log.warn("Không thể cập nhật nhật ký đồng bộ SyncLog [{}]: {}", sessionId, ex.getMessage());
        }
    }

    /**
     * Chỉ chấp nhận cảm biến đã đăng ký trong hệ thống (F18 - Sensor Authentication & Registration).
     * Tuyệt đối không tự ý khởi tạo cảm biến lạ chưa qua đăng ký của Operator/Admin.
     */
    private Sensor findRegisteredSensor(String sensorCode, SensorType sensorType, Zone zone) {
        Optional<Sensor> exact = sensorRepository.findBySensorCode(sensorCode);
        if (exact.isPresent()) {
            return exact.get();
        }
        // Chỉ chấp nhận cảm biến thuộc đúng trạm gửi tin (cùng tiền tố mã trạm, ví dụ DEV-Z1-001-*),
        // không gán chéo chỉ số sang trạm khác trong cùng Zone
        int lastDash = sensorCode != null ? sensorCode.lastIndexOf('-') : -1;
        if (zone != null && zone.getId() != null && lastDash > 0) {
            String stationPrefix = sensorCode.substring(0, lastDash + 1);
            return sensorRepository.findByZoneId(zone.getId()).stream()
                    .filter(s -> s.getSensorType() == sensorType)
                    .filter(s -> s.getSensorCode() != null && s.getSensorCode().startsWith(stationPrefix))
                    .findFirst()
                    .orElse(null);
        }
        log.warn("[F18-AUTH] Từ chối thu nạp dữ liệu từ mã cảm biến chưa đăng ký: {}", sensorCode);
        return null;
    }

    private Optional<SensorDataResponse> ingestSingleMetric(String sensorCode,
                                                           SensorType sensorType,
                                                           Double value,
                                                           String unit,
                                                           Double batteryLevel,
                                                           String fallbackStatus,
                                                           LocalDateTime recordedAt,
                                                           Zone zone,
                                                           Double packetTemp,
                                                           Double packetHum,
                                                           Double packetSoil,
                                                           Double packetLight,
                                                           Double packetPh) {
        if (value == null) return Optional.empty();

        Sensor sensor = findRegisteredSensor(sensorCode, sensorType, zone);
        if (sensor == null || sensor.getStatus() == SensorStatus.MAINTENANCE) return Optional.empty();

        SensorDataValidator.ValidationResult validation = sensorDataValidator.validateReading(
                sensorType, value, batteryLevel, recordedAt);
        if (!validation.isValid()) return Optional.empty();

        if (sensorDataRepository.existsBySensorIdAndRecordedAt(sensor.getId(), recordedAt)) {
            return Optional.empty();
        }

        markSensorActiveIfInactive(sensor);
        String evaluatedStatus = evaluateFullPacketStatus(sensor, packetTemp, packetHum, packetSoil, packetLight, packetPh, batteryLevel, fallbackStatus);

        SensorData data = new SensorData(value, unit, batteryLevel, evaluatedStatus, recordedAt, sensor);
        applyPacketMetrics(data, packetTemp, packetHum, packetSoil, packetLight, packetPh);
        SensorData saved = sensorDataRepository.save(data);
        return Optional.of(toResponse(saved));
    }

    private Double validateMetricOrNull(SensorType type, Double value, Double batteryLevel, LocalDateTime recordedAt) {
        if (value == null) return null;
        return sensorDataValidator.validateReading(type, value, batteryLevel, recordedAt).isValid() ? value : null;
    }

    private void applyPacketMetrics(SensorData data, Double temp, Double hum, Double soil, Double light, Double ph) {
        data.setTemperature(temp);
        data.setHumidity(hum);
        data.setSoilMoisture(soil);
        data.setLight(light);
        data.setPh(ph);
    }

    private void applySingleMetricColumn(SensorData data, SensorType type, Double value) {
        if (type == null || value == null) return;
        switch (type) {
            case TEMPERATURE -> data.setTemperature(value);
            case HUMIDITY -> data.setHumidity(value);
            case SOIL_MOISTURE -> data.setSoilMoisture(value);
            case LIGHT -> data.setLight(value);
            case PH -> data.setPh(value);
        }
    }

    private Double resolvePrimaryValueByType(SensorType type, Double temp, Double hum, Double soil, Double light, Double ph) {
        if (type == null) return temp;
        return switch (type) {
            case TEMPERATURE -> temp;
            case HUMIDITY -> hum;
            case SOIL_MOISTURE -> soil;
            case LIGHT -> light;
            case PH -> ph;
        };
    }

    private String evaluateFullPacketStatus(Sensor sensor,
                                            Double temp,
                                            Double hum,
                                            Double soil,
                                            Double light,
                                            Double ph,
                                            Double batteryLevel,
                                            String fallbackStatus) {
        if (thresholdEvaluationService != null) {
            String highest = "NORMAL";
            Object[][] checks = {
                    { SensorType.TEMPERATURE, temp, "°C" },
                    { SensorType.HUMIDITY, hum, "%" },
                    { SensorType.SOIL_MOISTURE, soil, "%" },
                    { SensorType.LIGHT, light, "lux" },
                    { SensorType.PH, ph, "pH" }
            };
            for (Object[] c : checks) {
                SensorType mType = (SensorType) c[0];
                Double mVal = (Double) c[1];
                String mUnit = (String) c[2];
                if (mVal == null) continue;
                String res = thresholdEvaluationService.evaluateMetric(sensor, mType, mVal, mUnit, batteryLevel);
                if ("CRITICAL".equals(res)) {
                    return "CRITICAL";
                }
                if ("WARNING".equals(res)) {
                    highest = "WARNING";
                }
            }
            if (!"NORMAL".equals(highest)) {
                return highest;
            }
        }
        return (fallbackStatus != null && !fallbackStatus.trim().isEmpty()) ? fallbackStatus : "NORMAL";
    }

    private void markSensorActiveIfInactive(Sensor sensor) {
        if (sensor != null && sensor.getStatus() == SensorStatus.INACTIVE) {
            sensor.setStatus(SensorStatus.ACTIVE);
            sensorRepository.save(sensor);
        }
    }

    private String evaluateThresholdStatus(Sensor sensor, Double value, String unit, Double batteryLevel, String fallbackStatus) {
        if (thresholdEvaluationService != null) {
            String evaluated = thresholdEvaluationService.evaluateReading(sensor, value, unit, batteryLevel);
            if (!"NORMAL".equals(evaluated)) {
                return evaluated;
            }
        }
        return (fallbackStatus != null && !fallbackStatus.trim().isEmpty()) ? fallbackStatus : "NORMAL";
    }

    @Override
    @Transactional(readOnly = true)
    public List<LatestSensorTelemetryResponse> getLatestTelemetryAll() {
        return sensorRepository.findAll().stream()
                .map(this::toLatestTelemetryResponse)
                .collect(Collectors.toList());
    }

    @Override
    @Transactional(readOnly = true)
    public List<LatestSensorTelemetryResponse> getLatestTelemetryByZone(Long zoneId) {
        if (!zoneRepository.existsById(zoneId)) {
            throw new ResourceNotFoundException("Zone", "id", zoneId);
        }
        return sensorRepository.findByZoneId(zoneId).stream()
                .map(this::toLatestTelemetryResponse)
                .collect(Collectors.toList());
    }

    @Override
    @Transactional(readOnly = true)
    public List<SensorDataResponse> getHistoricalData(Long sensorId, LocalDateTime start, LocalDateTime end) {
        if (!sensorRepository.existsById(sensorId)) {
            throw new ResourceNotFoundException("Sensor", "id", sensorId);
        }

        LocalDateTime effectiveStart = start != null ? start : LocalDateTime.now().minusDays(1);
        LocalDateTime effectiveEnd = end != null ? end : LocalDateTime.now();

        return sensorDataRepository.findBySensorIdAndRecordedAtBetween(sensorId, effectiveStart, effectiveEnd)
                .stream().map(this::toResponse).collect(Collectors.toList());
    }

    @Override
    @Transactional(readOnly = true)
    public PagedResponse<SensorDataResponse> getHistoricalDataPaged(
            Long sensorId, Long zoneId, LocalDateTime start, LocalDateTime end, int page, int size) {
        LocalDateTime effectiveStart = start != null ? start : LocalDateTime.now().minusDays(7);
        LocalDateTime effectiveEnd = end != null ? end : LocalDateTime.now();

        Pageable pageable = PageRequest.of(Math.max(0, page), Math.min(1000, Math.max(1, size)), Sort.by(Sort.Direction.DESC, "recordedAt"));

        Page<SensorData> dataPage;
        if (sensorId != null) {
            if (!sensorRepository.existsById(sensorId)) throw new ResourceNotFoundException("Sensor", "id", sensorId);
            dataPage = sensorDataRepository.findBySensorIdAndRecordedAtBetween(sensorId, effectiveStart, effectiveEnd, pageable);
        } else if (zoneId != null) {
            if (!zoneRepository.existsById(zoneId)) throw new ResourceNotFoundException("Zone", "id", zoneId);
            dataPage = sensorDataRepository.findBySensorZoneIdAndRecordedAtBetween(zoneId, effectiveStart, effectiveEnd, pageable);
        } else {
            dataPage = sensorDataRepository.findByRecordedAtBetween(effectiveStart, effectiveEnd, pageable);
        }

        List<SensorDataResponse> content = dataPage.getContent().stream()
                .map(this::toResponse).collect(Collectors.toList());

        return new PagedResponse<>(content, dataPage.getNumber(), dataPage.getSize(), dataPage.getTotalElements(), dataPage.getTotalPages(), dataPage.isLast());
    }

    @Override
    @Transactional(readOnly = true)
    public TimeSeriesResponse getTimeSeriesData(Long sensorId, String interval, LocalDateTime start, LocalDateTime end) {
        Sensor sensor = sensorRepository.findById(sensorId)
                .orElseThrow(() -> new ResourceNotFoundException("Sensor", "id", sensorId));

        String intervalType = (interval != null && interval.equalsIgnoreCase("DAILY")) ? "DAILY" : "HOURLY";
        LocalDateTime effectiveStart = start != null ? start :
                (intervalType.equals("DAILY") ? LocalDateTime.now().minusDays(30) : LocalDateTime.now().minusHours(24));
        LocalDateTime effectiveEnd = end != null ? end : LocalDateTime.now();

        List<SensorData> rawData = sensorDataRepository
                .findBySensorIdAndRecordedAtBetweenOrderByRecordedAtAsc(sensorId, effectiveStart, effectiveEnd);

        DateTimeFormatter formatter = intervalType.equals("DAILY") ?
                DateTimeFormatter.ofPattern("yyyy-MM-dd") :
                DateTimeFormatter.ofPattern("yyyy-MM-dd HH:00");

        Map<String, List<Double>> grouped = new LinkedHashMap<>();
        for (SensorData data : rawData) {
            if (data.getValue() != null && data.getRecordedAt() != null) {
                grouped.computeIfAbsent(data.getRecordedAt().format(formatter), k -> new ArrayList<>()).add(data.getValue());
            }
        }

        List<TimeSeriesPointDTO> points = new ArrayList<>();
        for (Map.Entry<String, List<Double>> entry : grouped.entrySet()) {
            List<Double> vals = entry.getValue();
            double avg = vals.stream().mapToDouble(Double::doubleValue).average().orElse(0.0);
            double min = vals.stream().mapToDouble(Double::doubleValue).min().orElse(0.0);
            double max = vals.stream().mapToDouble(Double::doubleValue).max().orElse(0.0);
            points.add(new TimeSeriesPointDTO(entry.getKey(), avg, min, max, vals.size()));
        }

        return new TimeSeriesResponse(sensor.getId(), sensor.getSensorCode(), sensor.getSensorType().name(),
                getDefaultUnit(sensor.getSensorType()), intervalType, points);
    }

    @Override
    @Transactional(readOnly = true)
    public DashboardSummaryResponse getDashboardSummary() {
        long totalSensors = sensorRepository.count();
        long activeSensors = sensorRepository.countByStatus(SensorStatus.ACTIVE);
        long inactiveSensors = totalSensors - activeSensors;

        LocalDateTime startOfDay = LocalDate.now().atStartOfDay();
        long totalTelemetryToday = sensorDataRepository.countByRecordedAtGreaterThanEqual(startOfDay);
        long unreadAlerts = alertRepository.countByIsReadFalse();

        LocalDateTime since24h = LocalDateTime.now().minusHours(24);
        Double avgBattery = sensorDataRepository.getAverageBatteryLevelSince(since24h);
        Double avgTemp = sensorDataRepository.getAverageBySensorTypeSince(SensorType.TEMPERATURE, since24h);
        Double avgHum = sensorDataRepository.getAverageBySensorTypeSince(SensorType.HUMIDITY, since24h);

        return new DashboardSummaryResponse(
                totalSensors,
                activeSensors,
                inactiveSensors,
                avgBattery,
                avgTemp,
                avgHum,
                totalTelemetryToday,
                unreadAlerts
        );
    }

    @Override
    @Transactional(readOnly = true)
    public DashboardSummaryResponse getDashboardSummaryByZone(Long zoneId) {
        if (!zoneRepository.existsById(zoneId)) {
            throw new ResourceNotFoundException("Zone", "id", zoneId);
        }

        long totalSensors = sensorRepository.countByZoneId(zoneId);
        long activeSensors = sensorRepository.countByZoneIdAndStatus(zoneId, SensorStatus.ACTIVE);
        long inactiveSensors = totalSensors - activeSensors;

        LocalDateTime startOfDay = LocalDate.now().atStartOfDay();
        long totalTelemetryToday = sensorDataRepository.countBySensorZoneIdAndRecordedAtGreaterThanEqual(zoneId, startOfDay);
        long unreadAlerts = alertRepository.countByZoneIdAndIsReadFalse(zoneId);

        LocalDateTime since24h = LocalDateTime.now().minusHours(24);
        Double avgBattery = sensorDataRepository.getAverageBatteryLevelByZoneSince(zoneId, since24h);
        Double avgTemp = sensorDataRepository.getAverageByZoneAndSensorTypeSince(zoneId, SensorType.TEMPERATURE, since24h);
        Double avgHum = sensorDataRepository.getAverageByZoneAndSensorTypeSince(zoneId, SensorType.HUMIDITY, since24h);

        return new DashboardSummaryResponse(
                totalSensors,
                activeSensors,
                inactiveSensors,
                avgBattery,
                avgTemp,
                avgHum,
                totalTelemetryToday,
                unreadAlerts
        );
    }

    private LatestSensorTelemetryResponse toLatestTelemetryResponse(Sensor sensor) {
        Optional<SensorData> latestDataOpt = sensorDataRepository.findFirstBySensorIdOrderByRecordedAtDesc(sensor.getId());

        Long zoneId = sensor.getZone() != null ? sensor.getZone().getId() : null;
        String zoneName = sensor.getZone() != null ? sensor.getZone().getName() : null;
        Long farmId = (sensor.getZone() != null && sensor.getZone().getFarm() != null) ? sensor.getZone().getFarm().getId() : null;
        String farmName = (sensor.getZone() != null && sensor.getZone().getFarm() != null) ? sensor.getZone().getFarm().getName() : null;

        Double latestValue = null;
        String unit = getDefaultUnit(sensor.getSensorType());
        Double batteryLevel = null;
        String dataStatus = "NO_DATA";
        LocalDateTime lastUpdated = null;
        Double temperature = null;
        Double humidity = null;
        Double soilMoisture = null;
        Double light = null;
        Double ph = null;

        if (latestDataOpt.isPresent()) {
            SensorData latest = latestDataOpt.get();
            latestValue = latest.getValue();
            if (latest.getUnit() != null) unit = latest.getUnit();
            batteryLevel = latest.getBatteryLevel();
            dataStatus = latest.getStatus();
            lastUpdated = latest.getRecordedAt();
            temperature = latest.getTemperature();
            humidity = latest.getHumidity();
            soilMoisture = latest.getSoilMoisture();
            light = latest.getLight();
            ph = latest.getPh();
            if (latestValue != null && sensor.getSensorType() != null) {
                switch (sensor.getSensorType()) {
                    case TEMPERATURE -> { if (temperature == null) temperature = latestValue; }
                    case HUMIDITY -> { if (humidity == null) humidity = latestValue; }
                    case SOIL_MOISTURE -> { if (soilMoisture == null) soilMoisture = latestValue; }
                    case LIGHT -> { if (light == null) light = latestValue; }
                    case PH -> { if (ph == null) ph = latestValue; }
                }
            }
        }

        LatestSensorTelemetryResponse resp = new LatestSensorTelemetryResponse(
                sensor.getId(), sensor.getSensorCode(), sensor.getName(), sensor.getSensorType(), sensor.getStatus(),
                zoneId, zoneName, farmId, farmName, sensor.getLatitude(), sensor.getLongitude(),
                latestValue, unit, batteryLevel, dataStatus, lastUpdated
        );
        resp.setTemperature(temperature);
        resp.setHumidity(humidity);
        resp.setSoilMoisture(soilMoisture);
        resp.setLight(light);
        resp.setPh(ph);
        return resp;
    }

    private SensorDataResponse toResponse(SensorData data) {
        Sensor sensor = data.getSensor();
        Long sensorId = sensor != null ? sensor.getId() : null;
        String sensorCode = sensor != null ? sensor.getSensorCode() : null;
        SensorType sensorType = sensor != null ? sensor.getSensorType() : null;
        Long zoneId = (sensor != null && sensor.getZone() != null) ? sensor.getZone().getId() : null;
        String zoneName = (sensor != null && sensor.getZone() != null) ? sensor.getZone().getName() : null;

        SensorDataResponse resp = new SensorDataResponse(
                data.getId(), sensorId, sensorCode, sensorType, zoneId, zoneName,
                data.getValue(), data.getUnit(), data.getBatteryLevel(), data.getStatus(), data.getRecordedAt()
        );
        Double temperature = data.getTemperature();
        Double humidity = data.getHumidity();
        Double soilMoisture = data.getSoilMoisture();
        Double light = data.getLight();
        Double ph = data.getPh();
        if (data.getValue() != null && sensorType != null) {
            switch (sensorType) {
                case TEMPERATURE -> { if (temperature == null) temperature = data.getValue(); }
                case HUMIDITY -> { if (humidity == null) humidity = data.getValue(); }
                case SOIL_MOISTURE -> { if (soilMoisture == null) soilMoisture = data.getValue(); }
                case LIGHT -> { if (light == null) light = data.getValue(); }
                case PH -> { if (ph == null) ph = data.getValue(); }
            }
        }
        resp.setTemperature(temperature);
        resp.setHumidity(humidity);
        resp.setSoilMoisture(soilMoisture);
        resp.setLight(light);
        resp.setPh(ph);
        return resp;
    }

    private String getDefaultUnit(SensorType type) {
        if (type == null) return "";
        switch (type) {
            case TEMPERATURE: return "°C";
            case HUMIDITY:
            case SOIL_MOISTURE: return "%";
            case LIGHT: return "lux";
            case PH: return "pH";
            default: return "";
        }
    }
}

package com.smartfarm.backend.service;

import com.smartfarm.backend.dto.request.HandshakeRequestDTO;
import com.smartfarm.backend.dto.request.UavTelemetryPayload;
import com.smartfarm.backend.dto.response.HandshakeResponseDTO;
import com.smartfarm.backend.dto.response.MissionProgressResponse;
import com.smartfarm.backend.dto.response.UavSyncSessionDTO;
import com.smartfarm.backend.entity.SensorData;
import com.smartfarm.backend.entity.SensorType;
import com.smartfarm.backend.entity.SyncLog;
import com.smartfarm.backend.entity.Uav;
import com.smartfarm.backend.entity.Zone;
import com.smartfarm.backend.exception.ResourceNotFoundException;
import com.smartfarm.backend.repository.SensorDataRepository;
import com.smartfarm.backend.repository.SyncLogRepository;
import com.smartfarm.backend.repository.UavRepository;
import com.smartfarm.backend.repository.ZoneRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.*;

@Service
@Slf4j
public class UavService {
    private static final double CHARGE_STEP_PERCENT = 5.0;

    private final UavRepository uavRepository;
    private final SyncLogRepository syncLogRepository;
    private final MissionService missionService;
    private final TelemetryRealtimeService telemetryRealtimeService;
    private final SensorDataRepository sensorDataRepository;
    private final ZoneRepository zoneRepository;

    public UavService(UavRepository uavRepository,
                      SyncLogRepository syncLogRepository,
                      MissionService missionService,
                      TelemetryRealtimeService telemetryRealtimeService) {
        this(uavRepository, syncLogRepository, missionService, telemetryRealtimeService, null, null);
    }

    @Autowired
    public UavService(UavRepository uavRepository,
                      SyncLogRepository syncLogRepository,
                      MissionService missionService,
                      TelemetryRealtimeService telemetryRealtimeService,
                      @Nullable SensorDataRepository sensorDataRepository,
                      @Nullable ZoneRepository zoneRepository) {
        this.uavRepository = uavRepository;
        this.syncLogRepository = syncLogRepository;
        this.missionService = missionService;
        this.telemetryRealtimeService = telemetryRealtimeService;
        this.sensorDataRepository = sensorDataRepository;
        this.zoneRepository = zoneRepository;
    }

    public List<Uav> getAllUavs() {
        return uavRepository.findAll();
    }

    public Uav getUavByCode(String code) {
        return uavRepository.findByCode(code)
                .orElseThrow(() -> new ResourceNotFoundException("Uav", "code", code));
    }

    public Uav createUav(Uav uav) {
        if (uav == null || uav.getCode() == null || uav.getCode().isBlank()) {
            throw new IllegalArgumentException("Mã định danh UAV không được để trống");
        }
        String normalizedCode = uav.getCode().trim().toUpperCase();
        if (uavRepository.findByCode(normalizedCode).isPresent()) {
            throw new IllegalArgumentException("UAV với mã " + normalizedCode + " đã tồn tại");
        }
        uav.setCode(normalizedCode);
        if (uav.getStatus() == null || uav.getStatus().isBlank()) {
            uav.setStatus("IDLE");
        }
        if (uav.getIsConnected() == null) {
            uav.setIsConnected(false);
        }
        if (uav.getToken() == null || uav.getToken().isBlank()) {
            uav.setToken("UAV-SEC-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase());
        }
        return uavRepository.save(uav);
    }

    @Transactional
    public Uav updateUav(String code, Uav updates) {
        Uav uav = uavRepository.findByCode(code.trim().toUpperCase())
                .orElseThrow(() -> new ResourceNotFoundException("Uav", "code", code));
        if (updates != null) {
            if (updates.getName() != null && !updates.getName().isBlank()) {
                uav.setName(updates.getName().trim());
            }
            if (updates.getModel() != null && !updates.getModel().isBlank()) {
                uav.setModel(updates.getModel().trim());
            }
            if (updates.getStatus() != null && !updates.getStatus().isBlank()) {
                String normalizedStatus = updates.getStatus().trim().toUpperCase();
                uav.setStatus(normalizedStatus);
                if ("OFFLINE".equals(normalizedStatus) || "MAINTENANCE".equals(normalizedStatus)) {
                    uav.setIsConnected(false);
                }
            }
            if (updates.getBatteryLevel() != null) {
                double clamped = Math.max(0.0, Math.min(100.0, updates.getBatteryLevel()));
                uav.setBatteryLevel(clamped);
            }
            if (updates.getIsConnected() != null) {
                uav.setIsConnected(updates.getIsConnected());
            }
            if (updates.getLatitude() != null) {
                uav.setLatitude(updates.getLatitude());
            }
            if (updates.getLongitude() != null) {
                uav.setLongitude(updates.getLongitude());
            }
        }
        return uavRepository.save(uav);
    }

    @Transactional
    public void deleteUavByCode(String code) {
        Uav uav = uavRepository.findByCode(code)
                .orElseThrow(() -> new ResourceNotFoundException("Uav", "code", code));
        uavRepository.delete(uav);
    }

    /**
     * Xác thực thiết bị UAV Gateway theo chuẩn F18.
     * Chỉ chấp nhận các UAV đã được đăng ký trước trên hệ thống và có Token định danh khớp.
     */
    @Transactional
    public HandshakeResponseDTO processHandshake(HandshakeRequestDTO request) {
        if (request == null || request.getEffectiveCode() == null || request.getEffectiveCode().isBlank()) {
            return new HandshakeResponseDTO(false, "Mã UAV không hợp lệ", null);
        }

        String normalizedCode = request.getEffectiveCode().trim().toUpperCase();
        boolean isHeartbeat = "HEARTBEAT".equalsIgnoreCase(request.getAction());
        Optional<Uav> uavOpt = uavRepository.findByCode(normalizedCode);

        if (uavOpt.isEmpty()) {
            if (!isHeartbeat) {
                SyncLog syncLog = new SyncLog();
                syncLog.setUavCode(normalizedCode);
                syncLog.setSyncTime(LocalDateTime.now());
                syncLog.setStatus("FAILED");
                syncLog.setMessage("Từ chối kết nối: Thiết bị UAV '" + normalizedCode + "' chưa được đăng ký trong hệ thống (F18).");
                syncLogRepository.save(syncLog);
            }
            log.warn("[F18-HANDSHAKE] Từ chối UAV chưa đăng ký: {}", normalizedCode);
            return new HandshakeResponseDTO(false, "Unregistered UAV rejected", null);
        }

        Uav uav = uavOpt.get();
        String expectedToken = uav.getToken();
        String providedToken = request.getToken() != null ? request.getToken().trim() : "";

        boolean tokenValid = (expectedToken != null && !expectedToken.isBlank())
                ? expectedToken.equals(providedToken)
                : !providedToken.isBlank();

        if (!tokenValid) {
            if (!isHeartbeat) {
                SyncLog syncLog = new SyncLog();
                syncLog.setUavCode(normalizedCode);
                syncLog.setSyncTime(LocalDateTime.now());
                syncLog.setStatus("FAILED");
                syncLog.setMessage("Xác thực thất bại: Token của UAV '" + normalizedCode + "' không hợp lệ.");
                syncLogRepository.save(syncLog);
            }
            log.warn("[F18-HANDSHAKE] Sai token xác thực từ UAV: {}", normalizedCode);
            return new HandshakeResponseDTO(false, "Authentication failed", null);
        }

        if ("MAINTENANCE".equalsIgnoreCase(uav.getStatus())) {
            if (!isHeartbeat) {
                SyncLog syncLog = new SyncLog();
                syncLog.setUavCode(normalizedCode);
                syncLog.setSyncTime(LocalDateTime.now());
                syncLog.setStatus("FAILED");
                syncLog.setMessage("UAV '" + normalizedCode + "' đang trong chế độ bảo trì (MAINTENANCE).");
                syncLogRepository.save(syncLog);
            }
            return new HandshakeResponseDTO(false, "UAV is under maintenance", null);
        }

        uav.setIsConnected(true);
        if ("OFFLINE".equalsIgnoreCase(uav.getStatus()) || "INACTIVE".equalsIgnoreCase(uav.getStatus()) || uav.getStatus() == null) {
            uav.setStatus("ACTIVE");
        }
        if (expectedToken == null || expectedToken.isBlank()) {
            uav.setToken(providedToken);
        }
        uav.setLastSeenAt(LocalDateTime.now());
        uavRepository.save(uav);

        // Heartbeat định kỳ từ trạm trực chỉ cập nhật trạng thái trực tuyến, không tạo bản ghi SyncLog gây phình DB
        if (isHeartbeat) {
            return new HandshakeResponseDTO(true, "Heartbeat acknowledged", null);
        }

        String sessionId = UUID.randomUUID().toString();
        SyncLog syncLog = new SyncLog();
        syncLog.setUavCode(normalizedCode);
        syncLog.setSyncTime(LocalDateTime.now());
        syncLog.setStatus("SUCCESS");
        syncLog.setSessionId(sessionId);
        syncLog.setMessage("Xác thực bắt tay thành công. UAV đã sẵn sàng đồng bộ dữ liệu cảm biến.");
        syncLogRepository.save(syncLog);

        log.info("[F18-HANDSHAKE] UAV {} xác thực thành công. Session: {}", normalizedCode, sessionId);
        return new HandshakeResponseDTO(true, "Handshake successful", sessionId);
    }

    public List<SyncLog> getSyncSessions() {
        return syncLogRepository.findAllByOrderBySyncTimeDesc();
    }

    public List<SyncLog> getSyncSessionsByUavCode(String uavCode) {
        if (uavCode == null || uavCode.isBlank()) {
            return getSyncSessions();
        }
        return syncLogRepository.findByUavCodeOrderBySyncTimeDesc(uavCode.trim().toUpperCase());
    }

    /**
     * Truy xuất lịch sử các phiên đồng bộ thực tế từ bảng SyncLog & SensorData trong DB
     * (giới hạn 50 phiên gần nhất, cache metadata và chỉ tải chi tiết bản ghi cho phiên có dữ liệu).
     */
    @Transactional(readOnly = true)
    public List<UavSyncSessionDTO> getEnrichedSyncSessions(String uavCode) {
        List<SyncLog> logs = (uavCode == null || uavCode.isBlank())
                ? syncLogRepository.findTop50ByOrderBySyncTimeDesc()
                : syncLogRepository.findTop50ByUavCodeOrderBySyncTimeDesc(uavCode.trim().toUpperCase());
        if (logs == null) {
            logs = Collections.emptyList();
        }

        List<UavSyncSessionDTO> dtos = new ArrayList<>(logs.size());
        Map<String, Uav> uavCache = new HashMap<>();
        Map<Long, String> zoneNameCache = new HashMap<>();
        int snapshotQueries = 0;

        for (SyncLog logItem : logs) {
            boolean isSuccess = "SUCCESS".equalsIgnoreCase(logItem.getStatus())
                    || "COMPLETED".equalsIgnoreCase(logItem.getStatus());
            LocalDateTime syncTime = logItem.getSyncTime() != null ? logItem.getSyncTime() : LocalDateTime.now();

            String logUavCode = logItem.getUavCode();
            Uav uav = uavCache.computeIfAbsent(logUavCode,
                    code -> code != null ? uavRepository.findByCode(code).orElse(null) : null);
            String uavName = uav != null && uav.getName() != null ? uav.getName() : logUavCode;

            Long zoneId = logItem.getZoneId();
            String zoneName = resolveCachedZoneName(zoneId, zoneNameCache);

            int totalRec = logItem.getTotalRecords() != null ? logItem.getTotalRecords() : 0;
            int syncedRec = logItem.getSyncedRecords() != null ? logItem.getSyncedRecords() : 0;
            int batchSize = 50;
            int batchCount = totalRec > 0 ? (int) Math.ceil((double) totalRec / batchSize) : 0;

            List<UavSyncSessionDTO.SyncRecordItemDTO> realRecords = Collections.emptyList();
            if ((totalRec > 0 || syncedRec > 0) && snapshotQueries < 20) {
                realRecords = loadSyncedRecordsSnapshot(zoneId, syncTime);
                snapshotQueries++;
            }
            if (zoneId == null && !realRecords.isEmpty() && realRecords.get(0).getZoneId() != null) {
                zoneId = realRecords.get(0).getZoneId();
                zoneName = resolveCachedZoneName(zoneId, zoneNameCache);
            }

            dtos.add(UavSyncSessionDTO.builder()
                    .id(logItem.getId())
                    .syncSessionId(logItem.getSyncSessionId())
                    .uavId(logUavCode)
                    .uavName(uavName)
                    .zoneId(zoneId)
                    .zoneName(zoneName)
                    .flightStartTime(syncTime.minusMinutes(15).toString())
                    .flightEndTime(syncTime.toString())
                    .flightDurationSeconds(900)
                    .totalRecords(totalRec)
                    .syncedRecords(syncedRec)
                    .batchSize(batchSize)
                    .batchCount(batchCount)
                    .status(isSuccess ? "COMPLETED" : "FAILED")
                    .handshakeAt(syncTime.toString())
                    .lastBatchAt(isSuccess ? syncTime.toString() : null)
                    .completedAt(isSuccess ? syncTime.toString() : null)
                    .failedStep(isSuccess ? null : "AUTHENTICATION")
                    .errorMessage(isSuccess ? null : logItem.getMessage())
                    .records(realRecords)
                    .build());
        }

        return dtos;
    }

    private String resolveCachedZoneName(Long zoneId, Map<Long, String> zoneNameCache) {
        if (zoneId == null || zoneRepository == null) {
            return "Chưa xác định khu vực";
        }
        return zoneNameCache.computeIfAbsent(zoneId,
                id -> zoneRepository.findById(id).map(Zone::getName).orElse("Khu vực #" + id));
    }

    private List<UavSyncSessionDTO.SyncRecordItemDTO> loadSyncedRecordsSnapshot(Long zoneId, LocalDateTime syncTime) {
        if (sensorDataRepository == null) {
            return Collections.emptyList();
        }
        LocalDateTime windowStart = syncTime.minusHours(2);
        LocalDateTime windowEnd = syncTime.plusMinutes(10);
        PageRequest pageReq = PageRequest.of(0, 60, Sort.by(Sort.Direction.DESC, "recordedAt"));

        List<SensorData> rawList = (zoneId != null)
                ? sensorDataRepository.findBySensorZoneIdAndRecordedAtBetween(zoneId, windowStart, windowEnd, pageReq).getContent()
                : sensorDataRepository.findByRecordedAtBetween(windowStart, windowEnd, pageReq).getContent();

        Map<String, UavSyncSessionDTO.SyncRecordItemDTO> groupedByNodeAndTime = new LinkedHashMap<>();
        for (SensorData sd : rawList) {
            if (sd.getSensor() == null || sd.getRecordedAt() == null) continue;
            String code = sd.getSensor().getSensorCode();
            String nodePrefix = extractDevicePrefix(code);
            long epochSec = sd.getRecordedAt().atZone(ZoneId.systemDefault()).toEpochSecond();
            String key = nodePrefix + "@" + epochSec;

            Long zId = sd.getSensor().getZone() != null ? sd.getSensor().getZone().getId() : zoneId;
            Long fId = (sd.getSensor().getZone() != null && sd.getSensor().getZone().getFarm() != null)
                    ? sd.getSensor().getZone().getFarm().getId() : 1L;

            UavSyncSessionDTO.SyncRecordItemDTO item = groupedByNodeAndTime.computeIfAbsent(key, k ->
                    UavSyncSessionDTO.SyncRecordItemDTO.builder()
                            .deviceId(nodePrefix)
                            .farmId(fId)
                            .zoneId(zId)
                            .status(sd.getStatus())
                            .timestamp(epochSec)
                            .build());

            SensorType type = sd.getSensor().getSensorType();
            if (sd.getTemperature() != null) item.setTemperature(sd.getTemperature());
            else if (type == SensorType.TEMPERATURE) item.setTemperature(sd.getValue());

            if (sd.getHumidity() != null) item.setHumidity(sd.getHumidity());
            else if (type == SensorType.HUMIDITY) item.setHumidity(sd.getValue());

            if (sd.getSoilMoisture() != null) item.setSoilMoisture(sd.getSoilMoisture());
            else if (type == SensorType.SOIL_MOISTURE) item.setSoilMoisture(sd.getValue());

            if (sd.getLight() != null) item.setLight(sd.getLight());
            else if (type == SensorType.LIGHT) item.setLight(sd.getValue());

            if (sd.getPh() != null) item.setPh(sd.getPh());
            else if (type == SensorType.PH) item.setPh(sd.getValue());
        }
        return new ArrayList<>(groupedByNodeAndTime.values());
    }

    private String extractDevicePrefix(String sensorCode) {
        if (sensorCode == null) return "UNKNOWN";
        for (String suffix : new String[]{"-TEMP", "-HUM", "-SOIL", "-LIGHT", "-PH"}) {
            if (sensorCode.endsWith(suffix)) {
                return sensorCode.substring(0, sensorCode.length() - suffix.length());
            }
        }
        return sensorCode;
    }

    @Transactional
    public MissionProgressResponse ingestRealtimeTelemetry(UavTelemetryPayload payload) {
        if (payload == null || payload.getUavId() == null || payload.getUavId().isBlank()) {
            return null;
        }

        String uavCode = payload.getUavId().trim().toUpperCase();
        Optional<Uav> uavOpt = uavRepository.findByCode(uavCode);
        if (uavOpt.isEmpty()) {
            log.warn("[F18-AUTH] Từ chối telemetry từ UAV chưa đăng ký: {}", uavCode);
            return null;
        }

        Uav uav = uavOpt.get();
        if (payload.getLatitude() != null) {
            uav.setLatitude(payload.getLatitude());
        }
        if (payload.getLongitude() != null) {
            uav.setLongitude(payload.getLongitude());
        }
        uav.setAltitude(payload.getEffectiveAltitude());
        uav.setSpeed(payload.getEffectiveSpeed());
        Double previousBattery = uav.getBatteryLevel();
        uav.setBatteryLevel(payload.getEffectiveBattery());
        uav.setIsConnected(true);
        uav.setLastSeenAt(LocalDateTime.now());

        if (payload.getFlightStatus() != null && !payload.getFlightStatus().isBlank()) {
            uav.setStatus(normalizeTelemetryFlightStatus(payload.getFlightStatus()));
        }
        // UAV đang chờ tại trạm: sạc dần (+CHARGE_STEP_PERCENT mỗi lần nhận telemetry) đến 100%
        String reportedStatus = payload.getFlightStatus() != null ? payload.getFlightStatus().trim().toUpperCase() : "";
        boolean dockedAtStation = reportedStatus.equals("LANDED") || reportedStatus.equals("COMPLETED") || reportedStatus.equals("IDLE");
        if (dockedAtStation && uav.getBatteryLevel() != null && uav.getBatteryLevel() < 100.0) {
            double base = Math.max(uav.getBatteryLevel(), previousBattery != null ? previousBattery : 0.0);
            uav.setBatteryLevel(Math.min(100.0, base + CHARGE_STEP_PERCENT));
        }
        uavRepository.save(uav);

        MissionProgressResponse progress = missionService.updateMissionProgressFromTelemetry(payload);

        try {
            telemetryRealtimeService.broadcastCustomTelemetry(progress != null ? progress : payload);
        } catch (Exception e) {
            log.debug("Không thể broadcast telemetry qua WebSocket/SSE: {}", e.getMessage());
        }

        return progress;
    }

    /**
     * Xử lý sự kiện UAV thu thập thành công dữ liệu từ trạm cảm biến thực địa qua sóng RF (nhận từ MQTT Broker)
     * và phát tín hiệu thời gian thực xuống giao diện giám sát SSE/WebSocket.
     */
    @Transactional
    public void handleSensorCollectionEvent(Map<String, Object> eventPayload) {
        if (eventPayload == null || eventPayload.isEmpty()) {
            return;
        }
        Object rawUavId = eventPayload.get("uavId");
        if (rawUavId instanceof String uavIdStr && !uavIdStr.isBlank()) {
            String normalizedCode = uavIdStr.trim().toUpperCase();
            uavRepository.findByCode(normalizedCode).ifPresent(uav -> {
                uav.setIsConnected(true);
                uav.setLastSeenAt(LocalDateTime.now());
                uavRepository.save(uav);
            });
        }
        eventPayload.putIfAbsent("eventType", "UAV_SENSOR_COLLECTED");
        if (telemetryRealtimeService != null) {
            try {
                telemetryRealtimeService.broadcastCustomTelemetry(eventPayload);
            } catch (Exception e) {
                log.debug("Không thể broadcast sự kiện UAV_SENSOR_COLLECTED qua SSE: {}", e.getMessage());
            }
        }
    }

    /**
     * Ghi nhận trạm nông trại đang có người trực đăng nhập trên Web (operator / operator2 / operator3).
     * Giúp trạng thái trạm/UAV hiển thị Trực tuyến để nhận lệnh kiểm tra thực địa.
     */
    @Transactional
    public Uav markStationOnline(String uavCode) {
        String normalized = uavCode != null ? uavCode.trim().toUpperCase() : "";
        Uav uav = uavRepository.findByCode(normalized)
                .orElseThrow(() -> new ResourceNotFoundException("UAV", "code", normalized));
        uav.setIsConnected(true);
        if ("OFFLINE".equalsIgnoreCase(uav.getStatus()) || "INACTIVE".equalsIgnoreCase(uav.getStatus()) || uav.getStatus() == null) {
            uav.setStatus("ACTIVE");
        }
        uav.setLastSeenAt(LocalDateTime.now());
        return uavRepository.save(uav);
    }

    private String normalizeTelemetryFlightStatus(String flightStatus) {
        String normalized = flightStatus.trim().toUpperCase();
        return switch (normalized) {
            case "TAKEOFF", "IN_FLIGHT", "LANDING", "FLYING" -> "FLYING";
            case "RETURNING" -> "RETURNING";
            case "LANDED", "COMPLETED", "IDLE", "ACTIVE" -> "ACTIVE";
            case "OFFLINE", "INACTIVE" -> normalized;
            default -> normalized;
        };
    }
}


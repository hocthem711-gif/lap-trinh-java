package com.smartfarm.backend.service;

import com.smartfarm.backend.dto.request.MissionRequestDTO;
import com.smartfarm.backend.dto.request.SubmitMissionReviewPayload;
import com.smartfarm.backend.dto.request.UavTelemetryPayload;
import com.smartfarm.backend.dto.request.WaypointDTO;
import com.smartfarm.backend.dto.response.MissionProgressResponse;
import com.smartfarm.backend.entity.Mission;
import com.smartfarm.backend.entity.MissionNote;
import com.smartfarm.backend.entity.Uav;
import com.smartfarm.backend.entity.Waypoint;
import com.smartfarm.backend.exception.ResourceNotFoundException;
import com.smartfarm.backend.repository.MissionNoteRepository;
import com.smartfarm.backend.repository.MissionRepository;
import com.smartfarm.backend.repository.UavRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;

@Service
@Slf4j
public class MissionService {

    private static final Set<String> ALLOWED_MISSION_STATUSES = Set.of(
            "CREATED", "PENDING", "STANDBY", "READY", "QUEUED", "DISPATCHED", "ACTIVE", "IN_PROGRESS",
            "FLYING", "PAUSED", "RETURNING", "COMPLETED", "ABORTED", "EXPIRED", "CANCELLED", "FAILED", "COLLECTION_ERROR"
    );

    private final MissionRepository missionRepository;
    private final UavRepository uavRepository;
    private final MissionNoteRepository missionNoteRepository;

    public MissionService(MissionRepository missionRepository, UavRepository uavRepository) {
        this(missionRepository, uavRepository, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public MissionService(MissionRepository missionRepository,
                          UavRepository uavRepository,
                          @org.springframework.lang.Nullable MissionNoteRepository missionNoteRepository) {
        this.missionRepository = missionRepository;
        this.uavRepository = uavRepository;
        this.missionNoteRepository = missionNoteRepository;
    }

    @Transactional
    public Mission createMission(MissionRequestDTO request) {
        Mission mission = new Mission();
        mission.setName(request.getEffectiveName());
        mission.setStatus("CREATED");
        mission.setCurrentWaypointOrder(1);
        mission.setCompletedWaypoints(0);
        mission.setProgressPercent(0.0);
        mission.setZoneId(request.getZoneId());
        String requestedUavId = request.getUavId();
        if (requestedUavId != null && !requestedUavId.isBlank()) {
            String normalizedCode = switch (requestedUavId.trim().toUpperCase()) {
                case "UAV-001", "UAV-004" -> "UAV-ALPHA-01";
                case "UAV-002" -> "UAV-BETA-02";
                case "UAV-003" -> "UAV-GAMMA-03";
                default -> requestedUavId.trim();
            };
            mission.setUavId(normalizedCode);
            uavRepository.findByCode(normalizedCode).ifPresent(mission::setUav);
            if (mission.getUav() == null) {
                try {
                    Long id = Long.parseLong(normalizedCode);
                    uavRepository.findById(id).ifPresent(mission::setUav);
                } catch (NumberFormatException ignored) {
                }
            }
            if (mission.getUav() != null) {
                mission.setUavId(mission.getUav().getCode());
            }
        } else {
            mission.setUavId(null);
        }

        // Lưu kế hoạch nhiệm vụ (CREATED) luôn được phép ngay cả khi UAV đang bay nhiệm vụ trước đó;
        // điều kiện sẵn sàng bay (pin >= 25%, không xung đột FLYING) được kiểm tra khi phát lệnh xuất kích (dispatch/FLYING).

        if (request.getWaypoints() != null && !request.getWaypoints().isEmpty()) {
            List<Waypoint> waypoints = new ArrayList<>();
            int order = 1;
            for (WaypointDTO wpDto : request.getWaypoints()) {
                validateWaypointSafety(wpDto);
                Waypoint wp = new Waypoint();
                wp.setOrderIndex(wpDto.getEffectiveOrder() != null ? wpDto.getEffectiveOrder() : order++);
                wp.setLatitude(wpDto.getLatitude());
                wp.setLongitude(wpDto.getLongitude());
                wp.setAltitude(wpDto.getAltitude() != null ? wpDto.getAltitude() : 30.0);
                wp.setSpeed(wpDto.getSpeed() != null ? wpDto.getSpeed() : 8.0);
                wp.setActionType(wpDto.getEffectiveType());
                wp.setLabel(wpDto.getLabel());
                wp.setVisitState("PENDING");
                wp.setMission(mission);
                waypoints.add(wp);
            }
            waypoints.sort(Comparator.comparingInt(wp -> wp.getOrderIndex() != null ? wp.getOrderIndex() : Integer.MAX_VALUE));
            mission.setWaypoints(waypoints);
            mission.setTotalWaypoints(waypoints.size());
        } else {
            mission.setTotalWaypoints(0);
        }

        return missionRepository.save(mission);
    }

    @Transactional
    public List<Mission> getAllMissions() {
        expireOverdueDispatchedMissions();
        return missionRepository.findAll();
    }

    public Mission getMissionById(Long id) {
        return missionRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Mission", "id", id));
    }

    @Transactional
    public Mission updateMissionStatus(Long id, String newStatus) {
        Mission mission = getMissionById(id);
        String normalized = (newStatus == null || newStatus.isBlank())
                ? "CREATED"
                : newStatus.trim().toUpperCase();
        if (!ALLOWED_MISSION_STATUSES.contains(normalized)) {
            throw new IllegalArgumentException("Trạng thái nhiệm vụ không hợp lệ: " + newStatus);
        }
        String currentStatus = mission.getStatus() != null ? mission.getStatus().trim().toUpperCase() : "CREATED";
        if ("COMPLETED".equals(normalized)
                && ("DISPATCHED".equals(currentStatus) || "QUEUED".equals(currentStatus))) {
            throw new IllegalArgumentException(
                    "Không thể chuyển thẳng nhiệm vụ đang chờ cất cánh (" + currentStatus + ") sang COMPLETED khi UAV chưa bay");
        }
        if (("FLYING".equals(normalized) || "IN_PROGRESS".equals(normalized)) && mission.getUav() != null) {
            validateUavReadinessForMission(mission.getUav(), mission.getId());
        }
        LocalDateTime now = LocalDateTime.now();
        if (("FLYING".equals(normalized) || "IN_PROGRESS".equals(normalized))
                && !"FLYING".equals(currentStatus)
                && !"IN_PROGRESS".equals(currentStatus)
                && !"RETURNING".equals(currentStatus)) {
            mission.setStartedAt(now.minusSeconds(1));
            mission.setCurrentWaypointOrder(1);
            mission.setCompletedWaypoints(0);
            mission.setProgressPercent(0.0);
            if (mission.getWaypoints() != null) {
                for (Waypoint wp : mission.getWaypoints()) {
                    wp.setVisitState("PENDING");
                    wp.setReachedAt(null);
                }
            }
        }
        mission.setStatus(normalized);
        if ("RETURNING".equals(normalized) || "COMPLETED".equals(normalized)) {
            int totalWp = (mission.getWaypoints() != null && !mission.getWaypoints().isEmpty())
                    ? mission.getWaypoints().size()
                    : (mission.getTotalWaypoints() != null ? mission.getTotalWaypoints() : 0);
            if ("COMPLETED".equals(normalized)) {
                if (totalWp > 0) {
                    mission.setTotalWaypoints(totalWp);
                    mission.setCurrentWaypointOrder(totalWp);
                    mission.setCompletedWaypoints(totalWp);
                }
                mission.setProgressPercent(100.0);
            }
            if (mission.getWaypoints() != null) {
                for (Waypoint wp : mission.getWaypoints()) {
                    wp.setVisitState("COMPLETED");
                    if (wp.getReachedAt() == null) {
                        wp.setReachedAt(now);
                    }
                }
            }
        }
        return missionRepository.save(mission);
    }

    /**
     * Phát lệnh xuất kích nhiệm vụ bay xuống trạm UAV (Phương án 2).
     * Chỉ phát lệnh trực tiếp khi UAV thực sự đang kết nối trực tuyến (heartbeat < 120s).
     * Nếu UAV đang ngoại tuyến, xếp lệnh vào hàng đợi QUEUED và tuyệt đối không cho bay giả.
     */
    @Transactional
    public java.util.Map<String, Object> dispatchMission(Long missionId) {
        return dispatchMission(missionId, false, null);
    }

    /**
     * Phát lệnh xuất kích nhiệm vụ bay xuống trạm UAV:
     * - fieldConfirmed = false (người ở xa gửi yêu cầu): chờ người trực trạm kiểm tra thực địa & nhấn Y/Duyệt.
     * - fieldConfirmed = true  (người trực tại hiện trường bấm): xác nhận đã kiểm tra an toàn -> UAV cất cánh ngay.
     */
    @Transactional
    public java.util.Map<String, Object> dispatchMission(Long missionId, boolean fieldConfirmed, String requestedByRole) {
        Mission mission = getMissionById(missionId);
        if (mission.getWaypoints() == null || mission.getWaypoints().size() < 2) {
            throw new IllegalArgumentException("Nhiệm vụ bay phải có ít nhất 2 điểm Waypoint để xuất kích");
        }

        Uav uav = mission.getUav();
        if (uav == null && mission.getUavId() != null && !mission.getUavId().isBlank()) {
            uav = uavRepository.findByCode(mission.getUavId().trim().toUpperCase()).orElse(null);
            if (uav != null) {
                mission.setUav(uav);
            }
        }

        if (uav == null) {
            throw new IllegalArgumentException("Nhiệm vụ chưa được gán thiết bị UAV hợp lệ");
        }

        boolean uavOnline = Boolean.TRUE.equals(uav.getIsConnected())
                && uav.getLastSeenAt() != null
                && uav.getLastSeenAt().isAfter(LocalDateTime.now().minusSeconds(120));

        java.util.Map<String, Object> result = new java.util.HashMap<>();
        result.put("missionId", mission.getId());
        result.put("missionName", mission.getName());
        result.put("uavCode", uav.getCode());
        result.put("fieldConfirmed", fieldConfirmed);

        LocalDateTime now = LocalDateTime.now();
        LocalDateTime expiresAt = fieldConfirmed ? now.plusMinutes(45) : now.plusMinutes(10);

        if (!uavOnline) {
            mission.setStatus("QUEUED");
            mission.setFieldConfirmed(fieldConfirmed);
            if (requestedByRole != null && !requestedByRole.isBlank()) {
                mission.setRequestedByRole(requestedByRole.trim());
            }
            mission.setAbortReason(null);
            mission.setEstimatedFixMinutes(null);
            mission.setAbortedAt(null);
            mission.setDispatchedAt(now);
            mission.setFieldAckAt(null);
            mission.setDispatchExpiresAt(expiresAt);
            mission.setExpireReason(null);
            missionRepository.save(mission);
            result.put("status", "QUEUED");
            result.put("dispatched", false);
            result.put("uavOnline", false);
            result.put("dispatchedAt", now.toString());
            result.put("dispatchExpiresAt", expiresAt.toString());
            result.put("message", "Lệnh đã xếp hàng (QUEUED) — UAV " + uav.getCode() + " hiện đang ngoại tuyến, chưa thể cất cánh.");
            log.info("[DISPATCH] Mission #{} xếp hàng QUEUED vì UAV {} đang offline", mission.getId(), uav.getCode());
            return result;
        }

        validateUavReadinessForMission(uav, mission.getId());

        mission.setStatus("DISPATCHED");
        mission.setFieldConfirmed(fieldConfirmed);
        if (requestedByRole != null && !requestedByRole.isBlank()) {
            mission.setRequestedByRole(requestedByRole.trim());
        }
        mission.setAbortReason(null);
        mission.setEstimatedFixMinutes(null);
        mission.setAbortedAt(null);
        mission.setDispatchedAt(now);
        mission.setFieldAckAt(fieldConfirmed ? now : null);
        mission.setDispatchExpiresAt(expiresAt);
        mission.setExpireReason(null);
        mission.setStartedAt(null);
        mission.setCurrentWaypointOrder(1);
        mission.setCompletedWaypoints(0);
        mission.setProgressPercent(0.0);
        for (Waypoint wp : mission.getWaypoints()) {
            wp.setVisitState("PENDING");
            wp.setReachedAt(null);
        }
        Waypoint firstWp = mission.getWaypoints().get(0);
        if (firstWp.getLatitude() != null && firstWp.getLongitude() != null) {
            uav.setLatitude(firstWp.getLatitude());
            uav.setLongitude(firstWp.getLongitude());
            uavRepository.save(uav);
        }
        missionRepository.save(mission);

        result.put("status", "DISPATCHED");
        result.put("dispatched", true);
        result.put("uavOnline", true);
        result.put("dispatchedAt", now.toString());
        result.put("dispatchExpiresAt", expiresAt.toString());
        result.put("message", fieldConfirmed
                ? "Người trực hiện trường đã xác nhận an toàn — " + uav.getCode() + " đang chuẩn bị cất cánh ngay!"
                : "Đã gửi lệnh xuất kích xuống trạm " + uav.getCode() + " — Chờ trạm nhận lệnh trong 10 phút.");
        log.info("[DISPATCH] Mission #{} ({}) -> UAV {} (fieldConfirmed={})", mission.getId(), mission.getName(), uav.getCode(), fieldConfirmed);
        return result;
    }

    /**
     * Người trực trạm từ chối / tạm hoãn chuyến bay kèm lý do thực địa & thời gian dự kiến khắc phục.
     */
    @Transactional
    public java.util.Map<String, Object> abortMission(Long missionId, String reason, Integer estimatedFixMinutes, String operatorName) {
        Mission mission = getMissionById(missionId);
        String cleanReason = (reason != null && !reason.isBlank())
                ? reason.trim()
                : "Phát hiện trở ngại an toàn thực địa tại trạm bay";
        LocalDateTime now = LocalDateTime.now();
        mission.setStatus("ABORTED");
        mission.setFieldConfirmed(false);
        mission.setAbortReason(cleanReason);
        mission.setEstimatedFixMinutes(estimatedFixMinutes != null && estimatedFixMinutes > 0 ? estimatedFixMinutes : null);
        mission.setAbortedAt(now);
        Mission saved = missionRepository.save(mission);

        if (missionNoteRepository != null) {
            try {
                String uavCode = mission.getUav() != null ? mission.getUav().getCode() : mission.getUavId();
                String fixText = mission.getEstimatedFixMinutes() != null
                        ? " (Dự kiến khắc phục: " + mission.getEstimatedFixMinutes() + " phút)"
                        : "";
                MissionNote note = MissionNote.builder()
                        .missionId(mission.getId())
                        .missionCode("MSN-" + mission.getId())
                        .missionName(mission.getName())
                        .uavId(uavCode)
                        .uavName(mission.getUav() != null ? mission.getUav().getName() : uavCode)
                        .zoneId(mission.getZoneId())
                        .category("INCIDENT")
                        .priority("HIGH")
                        .title("Tạm hoãn xuất kích: " + cleanReason)
                        .content("Người trực trạm đã kiểm tra hiện trường và tạm hoãn lệnh bay. Lý do: " + cleanReason + fixText)
                        .author(operatorName != null && !operatorName.isBlank() ? operatorName : "Kỹ thuật viên hiện trường")
                        .flightStatusAtNote("STANDBY")
                        .isPinned(true)
                        .build();
                missionNoteRepository.save(note);
            } catch (Exception ex) {
                log.warn("Không thể lưu MissionNote khi abort mission #{}: {}", missionId, ex.getMessage());
            }
        }

        java.util.Map<String, Object> res = new java.util.HashMap<>();
        res.put("missionId", saved.getId());
        res.put("status", saved.getStatus());
        res.put("abortReason", saved.getAbortReason());
        res.put("estimatedFixMinutes", saved.getEstimatedFixMinutes());
        res.put("abortedAt", now.toString());
        return res;
    }

    /**
     * Người trực trạm xác nhận đã giải quyết xong sự cố ngoài hiện trường, đưa UAV về sẵn sàng nhận lệnh mới.
     */
    @Transactional
    public java.util.Map<String, Object> resolveMissionIssue(Long missionId, String resolutionNote, String operatorName) {
        Mission mission = getMissionById(missionId);
        String prevReason = mission.getAbortReason();
        mission.setStatus("CREATED");
        mission.setFieldConfirmed(false);
        mission.setAbortReason(null);
        mission.setEstimatedFixMinutes(null);
        mission.setAbortedAt(null);
        mission.setDispatchedAt(null);
        mission.setFieldAckAt(null);
        mission.setDispatchExpiresAt(null);
        mission.setExpireReason(null);
        Mission saved = missionRepository.save(mission);

        if (missionNoteRepository != null) {
            try {
                String uavCode = mission.getUav() != null ? mission.getUav().getCode() : mission.getUavId();
                String detail = (resolutionNote != null && !resolutionNote.isBlank())
                        ? resolutionNote.trim()
                        : "Đã xử lý xong sự cố thực địa" + (prevReason != null ? " (" + prevReason + ")" : "") + ". UAV sẵn sàng nhận lệnh xuất kích mới.";
                MissionNote note = MissionNote.builder()
                        .missionId(mission.getId())
                        .missionCode("MSN-" + mission.getId())
                        .missionName(mission.getName())
                        .uavId(uavCode)
                        .uavName(mission.getUav() != null ? mission.getUav().getName() : uavCode)
                        .zoneId(mission.getZoneId())
                        .category("GENERAL")
                        .priority("NORMAL")
                        .title("Đã khắc phục sự cố hiện trường")
                        .content(detail)
                        .author(operatorName != null && !operatorName.isBlank() ? operatorName : "Kỹ thuật viên hiện trường")
                        .flightStatusAtNote("STANDBY")
                        .isPinned(false)
                        .build();
                missionNoteRepository.save(note);
            } catch (Exception ex) {
                log.warn("Không thể lưu MissionNote khi resolve mission #{}: {}", missionId, ex.getMessage());
            }
        }

        java.util.Map<String, Object> res = new java.util.HashMap<>();
        res.put("missionId", saved.getId());
        res.put("status", saved.getStatus());
        res.put("abortReason", saved.getAbortReason());
        return res;
    }

    /**
     * Người trực trạm bấm "Nhận lệnh đi kiểm tra thực địa" (chưa đồng ý bay).
     * Chuyển hạn xử lý từ 10 phút (nhận lệnh) sang 45 phút (kiểm tra & chốt bay/hủy).
     */
    @Transactional
    public java.util.Map<String, Object> acknowledgeMission(Long missionId, String operatorName) {
        Mission mission = getMissionById(missionId);
        if (!"DISPATCHED".equalsIgnoreCase(mission.getStatus()) && !"QUEUED".equalsIgnoreCase(mission.getStatus())) {
            throw new IllegalArgumentException("Nhiệm vụ không ở trạng thái chờ nhận lệnh (hiện tại: " + mission.getStatus() + ")");
        }
        LocalDateTime now = LocalDateTime.now();
        if (mission.getDispatchExpiresAt() != null && mission.getDispatchExpiresAt().isBefore(now)) {
            expireOverdueDispatchedMissions();
            throw new IllegalArgumentException("Lệnh xuất kích đã quá hạn 10 phút không nhận lệnh và đã tự động hết hiệu lực.");
        }
        LocalDateTime baseStart = mission.getDispatchedAt() != null ? mission.getDispatchedAt() : now;
        LocalDateTime newExpires = baseStart.plusMinutes(45);
        mission.setFieldAckAt(now);
        mission.setDispatchExpiresAt(newExpires);
        Mission saved = missionRepository.save(mission);

        if (missionNoteRepository != null) {
            try {
                String uavCode = mission.getUav() != null ? mission.getUav().getCode() : mission.getUavId();
                MissionNote note = MissionNote.builder()
                        .missionId(mission.getId())
                        .missionCode("MSN-" + mission.getId())
                        .missionName(mission.getName())
                        .uavId(uavCode)
                        .uavName(mission.getUav() != null ? mission.getUav().getName() : uavCode)
                        .zoneId(mission.getZoneId())
                        .category("OBSERVATION")
                        .priority("NORMAL")
                        .title("Đã nhận lệnh đi kiểm tra thực địa")
                        .content("Người trực trạm đã tiếp nhận lệnh xuất kích và đang ra đồng kiểm tra an toàn đường bay (hạn xử lý tối đa 45 phút).")
                        .author(operatorName != null && !operatorName.isBlank() ? operatorName : "Kỹ thuật viên hiện trường")
                        .flightStatusAtNote("STANDBY")
                        .isPinned(false)
                        .build();
                missionNoteRepository.save(note);
            } catch (Exception ex) {
                log.warn("Không thể lưu MissionNote khi acknowledge mission #{}: {}", missionId, ex.getMessage());
            }
        }

        java.util.Map<String, Object> res = new java.util.HashMap<>();
        res.put("missionId", saved.getId());
        res.put("status", saved.getStatus());
        res.put("fieldAckAt", now.toString());
        res.put("dispatchExpiresAt", newExpires.toString());
        return res;
    }

    /**
     * Tự động thu hồi các lệnh DISPATCHED/QUEUED quá hạn 10 phút không nhận lệnh hoặc 45 phút chưa chốt bay/hủy.
     */
    @org.springframework.scheduling.annotation.Scheduled(fixedRate = 15000)
    @Transactional
    public void expireOverdueDispatchedMissions() {
        List<Mission> candidates = missionRepository.findByStatusIn(List.of("DISPATCHED", "QUEUED"));
        if (candidates == null || candidates.isEmpty()) {
            return;
        }
        LocalDateTime now = LocalDateTime.now();
        for (Mission m : candidates) {
            expireMissionIfOverdue(m, now);
        }
    }

    private boolean expireMissionIfOverdue(Mission m, LocalDateTime now) {
        if ((!"DISPATCHED".equalsIgnoreCase(m.getStatus()) && !"QUEUED".equalsIgnoreCase(m.getStatus()))
                || Boolean.TRUE.equals(m.getFieldConfirmed())) {
            return false;
        }
        LocalDateTime effectiveExpires = m.getDispatchExpiresAt();
        if (effectiveExpires == null && m.getCreatedAt() != null) {
            effectiveExpires = m.getCreatedAt().plusMinutes(45);
        }
        if (effectiveExpires == null || !effectiveExpires.isBefore(now)) {
            return false;
        }
        boolean noAck = m.getFieldAckAt() == null;
        String reasonCode = noAck ? "NO_ACK_10M" : "EXECUTION_TIMEOUT_45M";
        String msg = noAck
                ? "Bên nông trại không nhận lệnh sau 10 phút — Lệnh đã tự động thu hồi để tránh treo."
                : "Đã quá 45 phút kiểm tra thực địa — Lệnh tự động hết hạn để giải phóng UAV.";
        m.setStatus("EXPIRED");
        m.setExpireReason(reasonCode);
        m.setAbortReason(msg);
        m.setAbortedAt(now);
        missionRepository.save(m);

        if (missionNoteRepository != null) {
            String uavCode = m.getUav() != null ? m.getUav().getCode() : m.getUavId();
            MissionNote note = MissionNote.builder()
                    .missionId(m.getId())
                    .missionCode("MSN-" + m.getId())
                    .missionName(m.getName())
                    .uavId(uavCode)
                    .uavName(m.getUav() != null ? m.getUav().getName() : uavCode)
                    .zoneId(m.getZoneId())
                    .category("INCIDENT")
                    .priority("HIGH")
                    .title(noAck ? "Hết hạn 10 phút không nhận lệnh" : "Hết hạn 45 phút xử lý lệnh")
                    .content(msg)
                    .author("Hệ thống SLA Điều phối")
                    .flightStatusAtNote("STANDBY")
                    .isPinned(true)
                    .build();
            missionNoteRepository.save(note);
        }
        log.warn("[SLA-TIMEOUT] Mission #{} ({}) hết hạn: {}", m.getId(), m.getName(), reasonCode);
        return true;
    }

    /**
     * Lấy nhiệm vụ đang chờ xuất kích (DISPATCHED hoặc QUEUED) cho một UAV ở chế độ trực trạm.
     */
    @Transactional
    public Mission getPendingMissionForUav(String uavCode) {
        if (uavCode == null || uavCode.isBlank()) {
            return null;
        }
        String normalized = uavCode.trim().toUpperCase();
        LocalDateTime now = LocalDateTime.now();

        List<Mission> candidates = missionRepository.findByUavCodeAndStatusIn(normalized, Set.of("DISPATCHED", "QUEUED"));
        if (candidates == null || candidates.isEmpty()) {
            return null;
        }

        Mission latestDispatched = null;
        Mission latestQueued = null;
        for (Mission m : candidates) {
            if (expireMissionIfOverdue(m, now)) {
                continue;
            }
            if ("DISPATCHED".equalsIgnoreCase(m.getStatus())) {
                latestDispatched = m;
            } else if ("QUEUED".equalsIgnoreCase(m.getStatus())) {
                latestQueued = m;
            }
        }
        Mission selected = latestDispatched != null ? latestDispatched : latestQueued;
        if (selected != null && selected.getWaypoints() != null) {
            selected.getWaypoints().size();
        }
        return selected;
    }

    private void validateUavReadinessForMission(Uav uav, Long currentMissionId) {
        if ("MAINTENANCE".equalsIgnoreCase(uav.getStatus())) {
            throw new IllegalArgumentException("UAV " + uav.getCode() + " đang trong chế độ bảo trì (MAINTENANCE), không thể thực hiện nhiệm vụ bay");
        }
        if (uav.getBatteryLevel() != null && uav.getBatteryLevel() < 25.0) {
            throw new IllegalArgumentException(String.format(
                    "Mức pin của UAV %s quá thấp (%.1f%% < 25%%), không đủ điều kiện an toàn để bay",
                    uav.getCode(), uav.getBatteryLevel()));
        }
        if (uav.getCode() != null && !uav.getCode().isBlank()) {
            List<Mission> activeMissions = missionRepository.findByUavCodeAndStatusIn(
                    uav.getCode(), Set.of("FLYING", "IN_PROGRESS"));
            boolean hasConflict = activeMissions != null && activeMissions.stream()
                    .anyMatch(m -> currentMissionId == null || !currentMissionId.equals(m.getId()));
            if (hasConflict) {
                throw new IllegalArgumentException("UAV " + uav.getCode() + " đang thực hiện một nhiệm vụ bay khác chưa hoàn tất");
            }
        }
    }

    private void validateWaypointSafety(WaypointDTO wp) {
        if (wp == null || wp.getLatitude() == null || wp.getLongitude() == null) {
            throw new IllegalArgumentException("Mỗi điểm bay (Waypoint) bắt buộc phải có tọa độ GPS (latitude, longitude)");
        }
        if (wp.getLatitude() < -90.0 || wp.getLatitude() > 90.0 || wp.getLongitude() < -180.0 || wp.getLongitude() > 180.0) {
            throw new IllegalArgumentException("Tọa độ GPS của điểm bay nằm ngoài phạm vi hợp lệ");
        }
        if (wp.getAltitude() != null && (wp.getAltitude() < 5.0 || wp.getAltitude() > 500.0)) {
            throw new IllegalArgumentException(String.format(
                    "Độ cao bay %.1fm vượt giới hạn an toàn không phận nông nghiệp (5m - 500m)", wp.getAltitude()));
        }
        if (wp.getSpeed() != null && (wp.getSpeed() < 0.5 || wp.getSpeed() > 30.0)) {
            throw new IllegalArgumentException(String.format(
                    "Tốc độ bay %.1f m/s nằm ngoài dải vận hành an toàn (0.5 - 30.0 m/s)", wp.getSpeed()));
        }
    }

    @Transactional(readOnly = true)
    public MissionProgressResponse getMissionProgress(Long id) {
        Mission mission = getMissionById(id);
        return buildProgressResponse(mission, null);
    }

    @Transactional
    public MissionProgressResponse updateMissionProgressFromTelemetry(UavTelemetryPayload payload) {
        if (payload == null) {
            return null;
        }

        // Ưu tiên tìm theo missionId -> nhiệm vụ đang active/dispatched của UAV -> theo tên nhiệm vụ
        Mission mission = null;
        if (payload.getMissionId() != null && payload.getMissionId() > 0) {
            mission = missionRepository.findById(payload.getMissionId()).orElse(null);
        }

        if (mission == null && payload.getUavId() != null && !payload.getUavId().isBlank()) {
            String normalizedUav = payload.getUavId().trim().toUpperCase();
            List<Mission> activeForUav = missionRepository.findByUavCodeAndStatusIn(
                    normalizedUav, Set.of("FLYING", "IN_PROGRESS", "RETURNING"));
            if (activeForUav != null && !activeForUav.isEmpty()) {
                mission = activeForUav.get(activeForUav.size() - 1);
            } else {
                List<Mission> pendingForUav = missionRepository.findByUavCodeAndStatusIn(
                        normalizedUav, Set.of("DISPATCHED", "QUEUED"));
                if (pendingForUav != null && !pendingForUav.isEmpty()) {
                    mission = pendingForUav.get(pendingForUav.size() - 1);
                }
            }
        }

        if (mission == null && payload.getMissionName() != null && !payload.getMissionName().isBlank()) {
            mission = missionRepository.findFirstByNameOrderByIdDesc(payload.getMissionName()).orElse(null);
        }

        if (mission == null) {
            List<Mission> all = missionRepository.findAll();
            if (!all.isEmpty()) {
                mission = all.get(all.size() - 1);
            }
        }

        if (mission == null) {
            log.warn("[MISSION-PROGRESS] Không tìm thấy Mission phù hợp cho telemetry: {}", payload.getMissionName());
            return null;
        }

        int wpIdx = payload.getWaypointIndex() != null ? payload.getWaypointIndex() : 1;
        int missionWpSize = (mission.getWaypoints() != null && !mission.getWaypoints().isEmpty())
                ? mission.getWaypoints().size()
                : 0;
        int totalWp;
        if (payload.getTotalWaypoints() != null && payload.getTotalWaypoints() > 0) {
            totalWp = payload.getTotalWaypoints();
        } else if (missionWpSize > 0) {
            totalWp = missionWpSize;
        } else if (mission.getTotalWaypoints() != null && mission.getTotalWaypoints() > 0) {
            totalWp = mission.getTotalWaypoints();
        } else {
            totalWp = 4;
        }
        if (missionWpSize > 0 && totalWp > missionWpSize) {
            totalWp = missionWpSize;
        }

        int clampedWpOrder = Math.max(1, Math.min(wpIdx, totalWp));
        int completedWp = payload.getCompletedWaypoints() != null
                ? Math.max(0, Math.min(payload.getCompletedWaypoints(), totalWp))
                : Math.min(wpIdx, totalWp);

        double progressPct = payload.getProgressPercent() != null
                ? Math.max(0.0, Math.min(100.0, Math.round(payload.getProgressPercent() * 10.0) / 10.0))
                : (totalWp > 0 ? Math.min(100.0, Math.round((((double) completedWp * 100.0) / totalWp) * 10.0) / 10.0) : 0.0);

        LocalDateTime eventTime = (payload.getTimestamp() != null && payload.getTimestamp() > 1_000_000_000L)
                ? LocalDateTime.ofInstant(Instant.ofEpochSecond(payload.getTimestamp()), ZoneId.systemDefault())
                : LocalDateTime.now();
        String prevMissionStatus = mission.getStatus() != null ? mission.getStatus().trim().toUpperCase() : "";
        String rawFlightStatus = payload.getFlightStatus() != null
                ? payload.getFlightStatus().trim().toUpperCase()
                : "";

        boolean startingNewFlightFromIdle = ("COMPLETED".equals(prevMissionStatus)
                || "CREATED".equals(prevMissionStatus)
                || "DISPATCHED".equals(prevMissionStatus)
                || "QUEUED".equals(prevMissionStatus)
                || "STANDBY".equals(prevMissionStatus))
                && !"COMPLETED".equals(rawFlightStatus);
        if (mission.getStartedAt() == null || startingNewFlightFromIdle) {
            mission.setStartedAt(eventTime.minusSeconds(1));
            if (startingNewFlightFromIdle && mission.getWaypoints() != null) {
                for (Waypoint wp : mission.getWaypoints()) {
                    wp.setReachedAt(null);
                    wp.setVisitState("PENDING");
                }
            }
        }

        mission.setCurrentWaypointOrder(clampedWpOrder);
        mission.setCompletedWaypoints(completedWp);
        mission.setTotalWaypoints(totalWp);
        mission.setProgressPercent(progressPct);
        mission.setLastTelemetryAt(eventTime);

        // Kiểm tra an toàn pin & trạng thái bay
        Double battery = payload.getEffectiveBattery();
        if (battery != null && battery <= 20.0) {
            mission.setStatus("RETURNING");
            log.warn("[MISSION-PROGRESS] Pin UAV thấp ({}%), chuyển trạng thái RETURNING", battery);
        } else if ("RETURNING".equals(rawFlightStatus)) {
            mission.setStatus("RETURNING");
        } else if ("COMPLETED".equals(rawFlightStatus)) {
            mission.setStatus("COMPLETED");
            mission.setCompletedWaypoints(totalWp);
            mission.setProgressPercent(100.0);
            log.info("[MISSION-PROGRESS] Hoàn thành toàn bộ lộ trình {} điểm! Status -> COMPLETED", totalWp);
        } else if ("TAKEOFF".equals(rawFlightStatus)
                || "IN_FLIGHT".equals(rawFlightStatus)
                || "LANDING".equals(rawFlightStatus)
                || "FLYING".equals(rawFlightStatus)) {
            if (!"COMPLETED".equalsIgnoreCase(mission.getStatus())) {
                mission.setStatus("FLYING");
            }
        } else if (wpIdx >= totalWp) {
            mission.setStatus("COMPLETED");
            log.info("[MISSION-PROGRESS] Hoàn thành toàn bộ lộ trình {} điểm! Status -> COMPLETED", totalWp);
        } else if (!"COMPLETED".equalsIgnoreCase(mission.getStatus())) {
            mission.setStatus("FLYING");
        }

        // Cập nhật trạng thái từng Waypoint và ghi nhận mốc giờ thực tế (năm-tháng-ngày giờ:phút:giây) lúc UAV vừa chạm điểm bay
        if (mission.getWaypoints() != null) {
            boolean allDone = "COMPLETED".equalsIgnoreCase(mission.getStatus())
                    || "RETURNING".equalsIgnoreCase(mission.getStatus());
            boolean hasExplicitCompleted = payload.getCompletedWaypoints() != null && completedWp < clampedWpOrder;
            for (Waypoint wp : mission.getWaypoints()) {
                int order = wp.getOrderIndex() != null ? wp.getOrderIndex() : 0;
                if (allDone) {
                    wp.setVisitState("COMPLETED");
                    if (wp.getReachedAt() == null) {
                        wp.setReachedAt(eventTime);
                    }
                } else if (hasExplicitCompleted) {
                    if (order <= completedWp) {
                        wp.setVisitState("COMPLETED");
                        if (wp.getReachedAt() == null) {
                            wp.setReachedAt(eventTime);
                        }
                    } else if (order == clampedWpOrder) {
                        wp.setVisitState("ACTIVE");
                    } else {
                        wp.setVisitState("PENDING");
                        wp.setReachedAt(null);
                    }
                } else {
                    if (order < clampedWpOrder) {
                        wp.setVisitState("COMPLETED");
                        if (wp.getReachedAt() == null) {
                            wp.setReachedAt(eventTime);
                        }
                    } else if (order == clampedWpOrder) {
                        wp.setVisitState("ACTIVE");
                        if (order == 1 && wp.getReachedAt() == null) {
                            wp.setReachedAt(eventTime);
                        }
                    } else {
                        wp.setVisitState("PENDING");
                        wp.setReachedAt(null);
                    }
                }
            }
        }

        Mission saved = missionRepository.save(mission);
        return buildProgressResponse(saved, payload);
    }

    private MissionProgressResponse buildProgressResponse(Mission mission, UavTelemetryPayload payload) {
        MissionProgressResponse resp = new MissionProgressResponse();
        resp.setMissionId(mission.getId());
        resp.setMissionName(mission.getName());
        String uavId = mission.getUav() != null ? mission.getUav().getCode() :
                (mission.getUavId() != null ? mission.getUavId() :
                        (payload != null && payload.getUavId() != null ? payload.getUavId() : "UAV-ALPHA-01"));
        resp.setUavId(uavId);
        resp.setUavCode(uavId);
        resp.setStatus(mission.getStatus());
        resp.setCurrentWaypointOrder(mission.getCurrentWaypointOrder());
        resp.setCompletedWaypoints(mission.getCompletedWaypoints());
        resp.setTotalWaypoints(mission.getTotalWaypoints());
        resp.setProgressPercent(mission.getProgressPercent());
        resp.setLastTelemetryAt(mission.getLastTelemetryAt() != null ? mission.getLastTelemetryAt() : LocalDateTime.now());

        double lat = 0.0, lng = 0.0, alt = 30.0, spd = 8.0, bat = 100.0, heading = 0.0;
        if (payload != null) {
            lat = payload.getLatitude() != null ? payload.getLatitude() : 0.0;
            lng = payload.getLongitude() != null ? payload.getLongitude() : 0.0;
            alt = payload.getEffectiveAltitude();
            spd = payload.getEffectiveSpeed();
            bat = payload.getEffectiveBattery();
            heading = payload.getHeadingDeg() != null ? payload.getHeadingDeg() : 0.0;
        } else if (mission.getUav() != null) {
            lat = mission.getUav().getLatitude() != null ? mission.getUav().getLatitude() : 0.0;
            lng = mission.getUav().getLongitude() != null ? mission.getUav().getLongitude() : 0.0;
            alt = mission.getUav().getAltitude() != null ? mission.getUav().getAltitude() : 30.0;
            spd = mission.getUav().getSpeed() != null ? mission.getUav().getSpeed() : 8.0;
            bat = mission.getUav().getBatteryLevel() != null ? mission.getUav().getBatteryLevel() : 100.0;
        }

        resp.setLatitude(lat);
        resp.setLongitude(lng);
        resp.setAltitudeM(alt);
        resp.setSpeedMs(spd);
        resp.setBatteryPercent(bat);
        resp.setHeadingDeg(heading);

        resp.setCurrentLatitude(lat);
        resp.setCurrentLongitude(lng);
        resp.setCurrentAltitude(alt);
        resp.setCurrentSpeed(spd);
        resp.setCurrentBattery(bat);

        return resp;
    }

    // ==================== QUẢN LÝ MISSION NOTES (Dev 4 - LTJ-34) ====================

    public List<MissionNote> getAllMissionNotes() {
        return missionNoteRepository != null ? missionNoteRepository.findAllByOrderByCreatedAtDesc() : new ArrayList<>();
    }

    public List<MissionNote> getNotesByMissionId(Long missionId) {
        return missionNoteRepository != null ? missionNoteRepository.findByMissionIdOrderByCreatedAtDesc(missionId) : new ArrayList<>();
    }

    @Transactional
    public MissionNote createMissionNote(Long missionId, MissionNote note) {
        if (note == null) {
            throw new IllegalArgumentException("Dữ liệu ghi chú không được để trống");
        }
        if (missionId != null) {
            note.setMissionId(missionId);
            missionRepository.findById(missionId).ifPresent(m -> {
                if (note.getMissionName() == null || note.getMissionName().isBlank()) {
                    note.setMissionName(m.getName());
                }
                if (note.getZoneId() == null) {
                    note.setZoneId(m.getZoneId());
                }
            });
        }
        return missionNoteRepository != null ? missionNoteRepository.save(note) : note;
    }

    @Transactional
    public MissionNote updateMissionNote(Long noteId, MissionNote updates) {
        if (missionNoteRepository == null) return updates;
        MissionNote note = missionNoteRepository.findById(noteId)
                .orElseThrow(() -> new ResourceNotFoundException("MissionNote", "id", noteId));

        if (updates.getTitle() != null && !updates.getTitle().isBlank()) {
            note.setTitle(updates.getTitle().trim());
        }
        if (updates.getContent() != null && !updates.getContent().isBlank()) {
            note.setContent(updates.getContent().trim());
        }
        if (updates.getCategory() != null) {
            note.setCategory(updates.getCategory());
        }
        if (updates.getPriority() != null) {
            note.setPriority(updates.getPriority());
        }
        if (updates.getWaypointOrder() != null) {
            note.setWaypointOrder(updates.getWaypointOrder());
        }
        if (updates.getAuthor() != null) {
            note.setAuthor(updates.getAuthor());
        }
        if (updates.getIsPinned() != null) {
            note.setIsPinned(updates.getIsPinned());
        }
        return missionNoteRepository.save(note);
    }

    @Transactional
    public void deleteMissionNote(Long noteId) {
        if (missionNoteRepository != null && missionNoteRepository.existsById(noteId)) {
            missionNoteRepository.deleteById(noteId);
        }
    }

    // ==================== PHÊ DUYỆT NGHIỆM THU MISSION (Dev 4 - LTJ-39) ====================

    @Transactional
    public java.util.Map<String, Object> submitMissionReview(String missionCodeOrId, SubmitMissionReviewPayload payload) {
        java.util.Map<String, Object> result = new java.util.HashMap<>();
        result.put("missionId", missionCodeOrId);
        result.put("reviewDecision", payload != null ? payload.getReviewDecision() : "APPROVED");
        result.put("reviewerName", payload != null && payload.getReviewerName() != null ? payload.getReviewerName() : "Nguyễn Trường An (Dev 4)");
        result.put("reviewerRole", payload != null && payload.getReviewerRole() != null ? payload.getReviewerRole() : "QA & Flight Reviewer");
        result.put("reviewSummaryNote", payload != null ? payload.getReviewSummaryNote() : "Nhiệm vụ bay đạt chuẩn chất lượng");
        result.put("correctiveActionPlan", payload != null ? payload.getCorrectiveActionPlan() : "");
        result.put("reviewedAt", LocalDateTime.now().toString());
        result.put("rubricScores", payload != null ? payload.getRubricScores() : java.util.Map.of());
        result.put("status", "SUCCESS");
        return result;
    }
}

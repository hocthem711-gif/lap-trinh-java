package com.smartfarm.backend.controller;

import com.smartfarm.backend.common.ApiResponse;
import com.smartfarm.backend.dto.request.MissionRequestDTO;
import com.smartfarm.backend.dto.request.StatusUpdateRequestDTO;
import com.smartfarm.backend.dto.request.SubmitMissionReviewPayload;
import com.smartfarm.backend.dto.request.UavTelemetryPayload;
import com.smartfarm.backend.dto.response.MissionProgressResponse;
import com.smartfarm.backend.entity.Mission;
import com.smartfarm.backend.entity.MissionNote;
import com.smartfarm.backend.service.MissionService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequiredArgsConstructor
@Tag(name = "Mission & Waypoint Management", description = "APIs quản lý nhiệm vụ bay, lộ trình Waypoint và giám sát tiến độ (LTJ-17, LTJ-32)")
public class MissionController {

    private final MissionService missionService;

    @GetMapping("/missions")
    @Operation(summary = "Lấy danh sách tất cả nhiệm vụ bay")
    public ResponseEntity<ApiResponse<List<Mission>>> getAllMissions() {
        List<Mission> list = missionService.getAllMissions();
        return ResponseEntity.ok(ApiResponse.success("Lấy danh sách nhiệm vụ thành công", list));
    }

    @GetMapping("/missions/{id}")
    @Operation(summary = "Lấy chi tiết nhiệm vụ và danh sách Waypoints")
    public ResponseEntity<ApiResponse<Mission>> getMissionById(@PathVariable Long id) {
        Mission mission = missionService.getMissionById(id);
        return ResponseEntity.ok(ApiResponse.success("Lấy chi tiết nhiệm vụ thành công", mission));
    }

    @PostMapping("/missions")
    @Operation(summary = "Tạo mới nhiệm vụ bay kèm danh sách Waypoints (LTJ-17)")
    public ResponseEntity<ApiResponse<Mission>> createMission(@RequestBody MissionRequestDTO request) {
        Mission created = missionService.createMission(request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Tạo nhiệm vụ bay thành công", created));
    }

    @PatchMapping("/missions/{id}/status")
    @Operation(summary = "Cập nhật trạng thái nhiệm vụ (CREATED, FLYING, RETURNING, COMPLETED)")
    public ResponseEntity<ApiResponse<Mission>> updateStatus(
            @PathVariable Long id,
            @RequestBody StatusUpdateRequestDTO request) {
        String status = (request != null) ? request.getStatus() : "CREATED";
        Mission updated = missionService.updateMissionStatus(id, status);
        return ResponseEntity.ok(ApiResponse.success("Cập nhật trạng thái nhiệm vụ thành công", updated));
    }

    @PostMapping("/missions/{id}/dispatch")
    @Operation(summary = "Phát lệnh xuất kích nhiệm vụ bay xuống trạm UAV (hỗ trợ phân quyền từ xa vs xác nhận tại hiện trường)")
    public ResponseEntity<ApiResponse<java.util.Map<String, Object>>> dispatchMission(
            @PathVariable Long id,
            @RequestBody(required = false) java.util.Map<String, Object> body) {
        boolean fieldConfirmed = body != null && Boolean.TRUE.equals(body.get("fieldConfirmed"));
        String requestedByRole = body != null && body.get("requestedByRole") != null
                ? String.valueOf(body.get("requestedByRole"))
                : null;
        java.util.Map<String, Object> result = missionService.dispatchMission(id, fieldConfirmed, requestedByRole);
        String msg = String.valueOf(result.getOrDefault("message", "Đã xử lý lệnh xuất kích"));
        return ResponseEntity.ok(ApiResponse.success(msg, result));
    }

    @PostMapping("/missions/{id}/abort")
    @Operation(summary = "Người trực trạm hủy/tạm hoãn chuyến bay kèm lý do thực địa & thời gian dự kiến khắc phục")
    public ResponseEntity<ApiResponse<java.util.Map<String, Object>>> abortMission(
            @PathVariable Long id,
            @RequestBody(required = false) java.util.Map<String, Object> body) {
        String reason = body != null && body.get("reason") != null ? String.valueOf(body.get("reason")) : null;
        Integer estimatedFixMinutes = null;
        if (body != null && body.get("estimatedFixMinutes") instanceof Number n) {
            estimatedFixMinutes = n.intValue();
        }
        String operatorName = body != null && body.get("operatorName") != null ? String.valueOf(body.get("operatorName")) : null;
        java.util.Map<String, Object> updated = missionService.abortMission(id, reason, estimatedFixMinutes, operatorName);
        return ResponseEntity.ok(ApiResponse.success("Đã ghi nhận tạm hoãn chuyến bay do sự cố thực địa", updated));
    }

    @PostMapping("/missions/{id}/resolve")
    @Operation(summary = "Người trực trạm xác nhận đã khắc phục xong sự cố, đưa UAV về sẵn sàng nhận lệnh")
    public ResponseEntity<ApiResponse<java.util.Map<String, Object>>> resolveMissionIssue(
            @PathVariable Long id,
            @RequestBody(required = false) java.util.Map<String, Object> body) {
        String resolutionNote = body != null && body.get("resolutionNote") != null ? String.valueOf(body.get("resolutionNote")) : null;
        String operatorName = body != null && body.get("operatorName") != null ? String.valueOf(body.get("operatorName")) : null;
        java.util.Map<String, Object> updated = missionService.resolveMissionIssue(id, resolutionNote, operatorName);
        return ResponseEntity.ok(ApiResponse.success("Đã xác nhận khắc phục xong sự cố — UAV sẵn sàng nhận lệnh mới", updated));
    }

    @PostMapping("/missions/{id}/acknowledge")
    @Operation(summary = "Người trực trạm xác nhận đã nhận lệnh đi kiểm tra thực địa (chuyển từ SLA 10 phút sang 45 phút)")
    public ResponseEntity<ApiResponse<java.util.Map<String, Object>>> acknowledgeMission(
            @PathVariable Long id,
            @RequestBody(required = false) java.util.Map<String, Object> body) {
        String operatorName = body != null && body.get("operatorName") != null ? String.valueOf(body.get("operatorName")) : null;
        java.util.Map<String, Object> updated = missionService.acknowledgeMission(id, operatorName);
        return ResponseEntity.ok(ApiResponse.success("Đã nhận lệnh đi kiểm tra thực địa (tối đa 45 phút)", updated));
    }

    @GetMapping("/missions/pending/{uavCode}")
    @Operation(summary = "Truy vấn nhiệm vụ đang chờ xuất kích của UAV ở chế độ trực trạm")
    public ResponseEntity<ApiResponse<Mission>> getPendingMissionForUav(@PathVariable String uavCode) {
        Mission pending = missionService.getPendingMissionForUav(uavCode);
        return ResponseEntity.ok(ApiResponse.success(
                pending != null ? "Có nhiệm vụ đang chờ thực thi" : "Chưa có nhiệm vụ chờ", pending));
    }

    @GetMapping("/missions/{id}/progress")
    @Operation(summary = "Lấy tiến độ chi tiết chuyến bay theo Mission ID (LTJ-32)")
    public ResponseEntity<ApiResponse<MissionProgressResponse>> getProgress(@PathVariable Long id) {
        MissionProgressResponse progress = missionService.getMissionProgress(id);
        return ResponseEntity.ok(ApiResponse.success("Lấy tiến độ chuyến bay thành công", progress));
    }

    @PostMapping("/missions/{id}/telemetry")
    @Operation(summary = "Nhận telemetry theo ID nhiệm vụ và cập nhật tiến độ (LTJ-32)")
    public ResponseEntity<ApiResponse<MissionProgressResponse>> updateProgressByMissionId(
            @PathVariable Long id,
            @RequestBody UavTelemetryPayload payload) {
        Mission mission = missionService.getMissionById(id);
        if (payload != null) {
            payload.setMissionId(id);
            if (payload.getMissionName() == null || payload.getMissionName().isBlank()) {
                payload.setMissionName(mission.getName());
            }
        }
        MissionProgressResponse response = missionService.updateMissionProgressFromTelemetry(payload);
        return ResponseEntity.ok(ApiResponse.success("Cập nhật viễn trắc nhiệm vụ thành công", response));
    }

    // ==================== MISSION NOTES ENDPOINTS (Dev 4 - LTJ-34) ====================

    @GetMapping("/missions/notes")
    @Operation(summary = "Lấy toàn bộ ghi chú nhật ký nhiệm vụ bay (F16)")
    public ResponseEntity<ApiResponse<List<MissionNote>>> getAllMissionNotes() {
        List<MissionNote> list = missionService.getAllMissionNotes();
        return ResponseEntity.ok(ApiResponse.success("Lấy danh sách ghi chú thành công", list));
    }

    @PostMapping("/missions/{id}/notes")
    @Operation(summary = "Tạo ghi chú nhiệm vụ bay theo Mission ID (F16)")
    public ResponseEntity<ApiResponse<MissionNote>> createMissionNote(
            @PathVariable Long id,
            @RequestBody MissionNote note) {
        MissionNote created = missionService.createMissionNote(id, note);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Tạo ghi chú thành công", created));
    }

    @PutMapping("/missions/notes/{noteId}")
    @Operation(summary = "Cập nhật ghi chú nhiệm vụ bay (F16)")
    public ResponseEntity<ApiResponse<MissionNote>> updateMissionNote(
            @PathVariable Long noteId,
            @RequestBody MissionNote note) {
        MissionNote updated = missionService.updateMissionNote(noteId, note);
        return ResponseEntity.ok(ApiResponse.success("Cập nhật ghi chú thành công", updated));
    }

    @DeleteMapping("/missions/notes/{noteId}")
    @Operation(summary = "Xóa ghi chú nhiệm vụ bay (F16)")
    public ResponseEntity<ApiResponse<Long>> deleteMissionNote(@PathVariable Long noteId) {
        missionService.deleteMissionNote(noteId);
        return ResponseEntity.ok(ApiResponse.success("Đã xóa ghi chú thành công", noteId));
    }

    // ==================== MISSION REVIEW ENDPOINT (Dev 4 - LTJ-39) ====================

    @PutMapping({"/uav/missions/{missionId}/review", "/missions/{missionId}/review"})
    @Operation(summary = "Phê duyệt và chấm điểm nghiệm thu nhiệm vụ bay (F17)")
    public ResponseEntity<ApiResponse<java.util.Map<String, Object>>> submitReview(
            @PathVariable String missionId,
            @RequestBody SubmitMissionReviewPayload payload) {
        java.util.Map<String, Object> result = missionService.submitMissionReview(missionId, payload);
        return ResponseEntity.ok(ApiResponse.success("Phê duyệt nghiệm thu nhiệm vụ thành công", result));
    }
}

package com.smartfarm.backend.controller;

import com.smartfarm.backend.common.ApiResponse;
import com.smartfarm.backend.dto.request.HandshakeRequestDTO;
import com.smartfarm.backend.dto.request.UavTelemetryPayload;
import com.smartfarm.backend.dto.response.HandshakeResponseDTO;
import com.smartfarm.backend.dto.response.MissionProgressResponse;
import com.smartfarm.backend.dto.response.UavSyncSessionDTO;
import com.smartfarm.backend.entity.SyncLog;
import com.smartfarm.backend.entity.Uav;
import com.smartfarm.backend.service.UavService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequiredArgsConstructor
@Tag(name = "UAV Management", description = "APIs quản lý máy bay nông nghiệp UAV, bắt tay đồng bộ và telemetry")
public class UavController {

    private final UavService uavService;

    @GetMapping("/uavs")
    @Operation(summary = "Lấy danh sách tất cả UAV")
    public ResponseEntity<ApiResponse<List<Uav>>> getAllUavs() {
        List<Uav> list = uavService.getAllUavs();
        return ResponseEntity.ok(ApiResponse.success("Lấy danh sách UAV thành công", list));
    }

    @PostMapping("/uavs")
    @Operation(summary = "Thêm mới một UAV vào hệ thống")
    public ResponseEntity<ApiResponse<Uav>> createUav(@RequestBody Uav uav) {
        Uav saved = uavService.createUav(uav);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Thêm mới UAV thành công", saved));
    }

    @PutMapping("/uavs/{code}")
    @Operation(summary = "Cập nhật thông tin thiết bị UAV (F13)")
    public ResponseEntity<ApiResponse<Uav>> updateUav(
            @PathVariable String code,
            @RequestBody Uav uav) {
        Uav updated = uavService.updateUav(code, uav);
        return ResponseEntity.ok(ApiResponse.success("Cập nhật UAV thành công", updated));
    }

    @DeleteMapping("/uavs/{code}")
    @Operation(summary = "Xóa UAV theo mã code")
    public ResponseEntity<ApiResponse<String>> deleteUav(@PathVariable String code) {
        uavService.deleteUavByCode(code);
        return ResponseEntity.ok(ApiResponse.success("Đã xóa UAV mã: " + code, code));
    }

    @PostMapping("/uavs/handshake")
    @Operation(summary = "Xác thực bắt tay và cấp Session ID cho UAV (LTJ-22)")
    public ResponseEntity<ApiResponse<HandshakeResponseDTO>> handshake(@RequestBody HandshakeRequestDTO request) {
        HandshakeResponseDTO response = uavService.processHandshake(request);
        return ResponseEntity.ok(ApiResponse.success("Bắt tay xác thực UAV thành công", response));
    }

    @PostMapping("/uavs/{code}/station-heartbeat")
    @Operation(summary = "Ghi nhận trạm trực nông trại đang trực tuyến (operator/operator2/operator3)")
    public ResponseEntity<ApiResponse<Uav>> stationHeartbeat(@PathVariable String code) {
        Uav updated = uavService.markStationOnline(code);
        return ResponseEntity.ok(ApiResponse.success("Đã cập nhật trạng thái trực trạm trực tuyến", updated));
    }

    @PostMapping("/uavs/telemetry")
    @Operation(summary = "Nhận tọa độ viễn trắc UAV và cập nhật tiến độ Mission (LTJ-32)")
    public ResponseEntity<ApiResponse<MissionProgressResponse>> receiveTelemetry(@RequestBody UavTelemetryPayload payload) {
        MissionProgressResponse response = uavService.ingestRealtimeTelemetry(payload);
        return ResponseEntity.ok(ApiResponse.success("Tiếp nhận viễn trắc UAV thành công", response));
    }

    @GetMapping("/uav-sync/sessions")
    @Operation(summary = "Lấy danh sách các phiên đồng bộ UAV sắp giảm dần theo thời gian (LTJ-22, khớp analyticsService.ts)")
    public ResponseEntity<ApiResponse<List<UavSyncSessionDTO>>> getSyncSessions(
            @RequestParam(required = false) String uavCode) {
        List<UavSyncSessionDTO> sessions = uavService.getEnrichedSyncSessions(uavCode);
        return ResponseEntity.ok(ApiResponse.success("Lấy danh sách phiên đồng bộ thành công", sessions));
    }
}

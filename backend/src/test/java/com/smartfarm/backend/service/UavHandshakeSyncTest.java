package com.smartfarm.backend.service;

import com.smartfarm.backend.dto.request.HandshakeRequestDTO;
import com.smartfarm.backend.dto.response.HandshakeResponseDTO;
import com.smartfarm.backend.entity.SyncLog;
import com.smartfarm.backend.entity.Uav;
import com.smartfarm.backend.repository.SyncLogRepository;
import com.smartfarm.backend.repository.UavRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("Unit Tests - UAV Handshake Device Authentication & Sync Session Filtering (F18)")
class UavHandshakeSyncTest {

    @Mock
    private UavRepository uavRepository;

    @Mock
    private SyncLogRepository syncLogRepository;

    @Mock
    private MissionService missionService;

    @Mock
    private TelemetryRealtimeService telemetryRealtimeService;

    private UavService uavService;

    @BeforeEach
    void setUp() {
        uavService = new UavService(uavRepository, syncLogRepository, missionService, telemetryRealtimeService);
    }

    @Test
    @DisplayName("F18: Reject blank or null UAV code during handshake without touching repository")
    void testHandshake_BlankCodeRejected() {
        HandshakeResponseDTO blankResp = uavService.processHandshake(new HandshakeRequestDTO("   ", "TOKEN-1"));
        assertFalse(blankResp.isSuccess());
        assertNull(blankResp.getSessionId());
        verifyNoInteractions(uavRepository, syncLogRepository);
    }

    @Test
    @DisplayName("F18: Reject unregistered UAV during handshake and record FAILED SyncLog")
    void testHandshake_RejectsUnregisteredUav() {
        HandshakeRequestDTO request = new HandshakeRequestDTO(" UAV-UNKNOWN-99 ", "INIT-TOKEN-99");
        when(uavRepository.findByCode("UAV-UNKNOWN-99")).thenReturn(Optional.empty());
        when(syncLogRepository.save(any(SyncLog.class))).thenAnswer(inv -> inv.getArgument(0));

        HandshakeResponseDTO response = uavService.processHandshake(request);

        assertFalse(response.isSuccess());
        assertNull(response.getSessionId());
        verify(uavRepository, never()).save(any(Uav.class));
        verify(syncLogRepository, times(1)).save(argThat(log ->
                "UAV-UNKNOWN-99".equals(log.getUavCode()) && "FAILED".equals(log.getStatus())
        ));
    }

    @Test
    @DisplayName("F18: Reject registered UAV when token mismatches and accept when token matches")
    void testHandshake_ValidatesRegisteredUavToken() {
        Uav registered = new Uav();
        registered.setCode("UAV-ALPHA-01");
        registered.setToken("UAV-TOKEN-ALPHA-01");
        registered.setStatus("IDLE");
        registered.setIsConnected(false);

        when(uavRepository.findByCode("UAV-ALPHA-01")).thenReturn(Optional.of(registered));
        when(uavRepository.save(any(Uav.class))).thenAnswer(inv -> inv.getArgument(0));
        when(syncLogRepository.save(any(SyncLog.class))).thenAnswer(inv -> inv.getArgument(0));

        HandshakeResponseDTO badTokenResp = uavService.processHandshake(
                new HandshakeRequestDTO("UAV-ALPHA-01", "WRONG-TOKEN"));
        assertFalse(badTokenResp.isSuccess());
        assertNull(badTokenResp.getSessionId());

        HandshakeResponseDTO validResp = uavService.processHandshake(
                new HandshakeRequestDTO(" uav-alpha-01 ", "UAV-TOKEN-ALPHA-01"));
        assertTrue(validResp.isSuccess());
        assertNotNull(validResp.getSessionId());
        assertTrue(registered.getIsConnected());
    }

    @Test
    @DisplayName("LTJ-22: Filter SyncLog sessions by UAV code or fall back to full timeline when blank")
    void testGetSyncSessionsByUavCode() {
        SyncLog gammaLog = new SyncLog("UAV-GAMMA-03", LocalDateTime.now(), "SUCCESS", "Synced", "S-100");
        when(syncLogRepository.findByUavCodeOrderBySyncTimeDesc("UAV-GAMMA-03")).thenReturn(List.of(gammaLog));
        when(syncLogRepository.findAllByOrderBySyncTimeDesc()).thenReturn(List.of(gammaLog));

        List<SyncLog> filtered = uavService.getSyncSessionsByUavCode(" uav-gamma-03 ");
        assertEquals(1, filtered.size());
        assertEquals("S-100", filtered.get(0).getSessionId());
        verify(syncLogRepository, times(1)).findByUavCodeOrderBySyncTimeDesc("UAV-GAMMA-03");

        List<SyncLog> all = uavService.getSyncSessionsByUavCode("  ");
        assertEquals(1, all.size());
        verify(syncLogRepository, times(1)).findAllByOrderBySyncTimeDesc();
    }

    @Test
    @DisplayName("F18: HEARTBEAT updates UAV online status without inserting SyncLog rows")
    void testHeartbeat_DoesNotCreateSyncLog() {
        Uav registered = new Uav();
        registered.setCode("UAV-BETA-02");
        registered.setToken("UAV-TOKEN-BETA-02");
        registered.setStatus("OFFLINE");
        registered.setIsConnected(false);

        when(uavRepository.findByCode("UAV-BETA-02")).thenReturn(Optional.of(registered));
        when(uavRepository.save(any(Uav.class))).thenAnswer(inv -> inv.getArgument(0));

        HandshakeRequestDTO hb = new HandshakeRequestDTO("UAV-BETA-02", "UAV-TOKEN-BETA-02");
        hb.setAction("HEARTBEAT");

        HandshakeResponseDTO resp = uavService.processHandshake(hb);

        assertTrue(resp.isSuccess());
        assertNull(resp.getSessionId());
        assertTrue(registered.getIsConnected());
        assertEquals("ACTIVE", registered.getStatus());
        verify(syncLogRepository, never()).save(any(SyncLog.class));
    }
}

package com.smartfarm.backend.service;

import com.smartfarm.backend.dto.request.AlertCreateRequest;
import com.smartfarm.backend.entity.*;
import com.smartfarm.backend.repository.SensorDataRepository;
import com.smartfarm.backend.repository.SensorRepository;
import com.smartfarm.backend.repository.ThresholdRepository;
import com.smartfarm.backend.repository.UavRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.Collections;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("Unit Tests - Automated Threshold Alert Engine & Device Timeout Monitor (F08, F09, F10)")
class ThresholdEvaluationAndMonitorTest {

    @Mock
    private ThresholdRepository thresholdRepository;

    @Mock
    private AlertService alertService;

    @Mock
    private SensorRepository sensorRepository;

    @Mock
    private SensorDataRepository sensorDataRepository;

    @Mock
    private UavRepository uavRepository;

    private Zone zone;
    private Sensor tempSensor;
    private Threshold tempThreshold;

    @BeforeEach
    void setUp() {
        Farm farm = new Farm("Farm Da Lat", "Da Lat", 50000.0, null);
        farm.setId(1L);
        zone = new Zone("Zone A", "Dau Tay", farm);
        zone.setId(1L);

        tempSensor = new Sensor("DEV-Z1-001-TEMP", "Cam bien nhiet Zone A", SensorType.TEMPERATURE, zone, 11.94, 108.46);
        tempSensor.setId(10L);

        tempThreshold = new Threshold(SensorType.TEMPERATURE, 18.0, 32.0, zone);
        tempThreshold.setCriticalMin(10.0);
        tempThreshold.setCriticalMax(40.0);
        tempThreshold.setTimeoutSeconds(120);
        tempThreshold.setBatteryLowThreshold(20.0);
        tempThreshold.setEnabled(true);
    }

    @Test
    @DisplayName("Tự động phát cảnh báo CRITICAL khi nhiệt độ vượt ngưỡng nguy cấp và chặn spam trong thời gian cooldown")
    void testEvaluateReading_CriticalAlertWithCooldown() {
        ThresholdEvaluationService engine = new ThresholdEvaluationService(thresholdRepository, alertService, 300);
        when(thresholdRepository.findByZoneIdAndSensorType(1L, SensorType.TEMPERATURE))
                .thenReturn(Optional.of(tempThreshold));

        String firstStatus = engine.evaluateReading(tempSensor, 58.0, "°C", 90.0);
        String secondStatus = engine.evaluateReading(tempSensor, 59.0, "°C", 90.0);

        assertEquals("CRITICAL", firstStatus);
        assertEquals("CRITICAL", secondStatus);
        verify(alertService, times(1)).createAlert(argThat((AlertCreateRequest r) ->
                r.getAlertLevel() == AlertLevel.CRITICAL && r.getZoneId().equals(1L) && r.getSensorId().equals(10L)
        ));
    }

    @Test
    @DisplayName("Tự động phát cảnh báo pin yếu khi mức pin thấp hơn ngưỡng cấu hình")
    void testEvaluateReading_LowBatteryWarning() {
        ThresholdEvaluationService engine = new ThresholdEvaluationService(thresholdRepository, alertService, 0);
        when(thresholdRepository.findByZoneIdAndSensorType(1L, SensorType.TEMPERATURE))
                .thenReturn(Optional.of(tempThreshold));

        String status = engine.evaluateReading(tempSensor, 24.5, "°C", 15.0);

        assertEquals("WARNING", status);
        verify(alertService, times(1)).createAlert(argThat((AlertCreateRequest r) ->
                r.getAlertLevel() == AlertLevel.WARNING && r.getMessage().contains("PIN YẾU")
        ));
    }

    @Test
    @DisplayName("Tự động chuyển cảm biến sang INACTIVE và phát cảnh báo khi mất tín hiệu quá timeoutSeconds")
    void testDeviceConnectivityMonitor_DetectsSensorTimeout() {
        DeviceConnectivityMonitor monitor = new DeviceConnectivityMonitor(
                sensorRepository, sensorDataRepository, thresholdRepository, uavRepository, alertService);

        tempSensor.setStatus(SensorStatus.ACTIVE);
        SensorData staleData = new SensorData(24.0, "°C", 88.0, "NORMAL", LocalDateTime.now().minusSeconds(300), tempSensor);

        when(sensorRepository.findAll()).thenReturn(List.of(tempSensor));
        when(thresholdRepository.findByZoneIdAndSensorType(1L, SensorType.TEMPERATURE))
                .thenReturn(Optional.of(tempThreshold));
        when(sensorDataRepository.findFirstBySensorIdOrderByRecordedAtDesc(10L))
                .thenReturn(Optional.of(staleData));
        when(uavRepository.findAll()).thenReturn(Collections.emptyList());

        int offlineCount = monitor.checkDeviceTimeouts();

        assertEquals(1, offlineCount);
        assertEquals(SensorStatus.INACTIVE, tempSensor.getStatus());
        verify(sensorRepository, times(1)).save(tempSensor);
        verify(alertService, times(1)).createAlert(argThat((AlertCreateRequest r) ->
                r.getAlertLevel() == AlertLevel.WARNING && r.getMessage().contains("MẤT TÍN HIỆU")
        ));
    }
}

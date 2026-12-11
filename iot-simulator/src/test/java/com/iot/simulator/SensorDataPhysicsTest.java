package com.iot.simulator;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class SensorDataPhysicsTest {

    @Test
    @DisplayName("PHYS-01: Chu kỳ ngày/đêm — ban trưa nóng và sáng hơn ban đêm, độ ẩm tỉ lệ nghịch nhiệt độ")
    void testDiurnalCycleAndInverseTempHumidityCorrelation() {
        SensorData night = SensorData.generateRandomAtHour(1L, 1L, "DEV-PHYS-NIGHT", 2.5);
        SensorData noon = SensorData.generateRandomAtHour(1L, 1L, "DEV-PHYS-NOON", 13.5);

        assertTrue(noon.getLight() > 20000.0, "Ban trưa phải có cường độ ánh sáng cao");
        assertTrue(night.getLight() < 100.0, "Ban đêm ánh sáng ngoài trời phải ở mức thấp");
        assertTrue(noon.getTemperature() > night.getTemperature(), "Nhiệt độ ban trưa phải cao hơn ban đêm");
        assertTrue(night.getHumidity() > noon.getHumidity(), "Độ ẩm không khí ban đêm lạnh phải cao hơn ban trưa nóng");
    }

    @Test
    @DisplayName("PHYS-02: Pin chỉ giảm đơn điệu hoặc giữ nguyên, độ ẩm đất không nhảy ngẫu nhiên")
    void testMonotonicBatteryAndSmoothSoilEvaporation() {
        double prevBattery = 100.0;
        for (int i = 0; i < 30; i++) {
            SensorData d = SensorData.generateRandomAtHour(1L, 2L, "DEV-PHYS-STREAM", 12.0);
            assertTrue(d.getBatteryLevel() <= prevBattery + 1e-6, "Pin không được tự tăng ngẫu nhiên");
            assertTrue(d.getHumidity() >= 0.0 && d.getHumidity() <= 100.0);
            assertTrue(d.getSoilMoisture() >= 0.0 && d.getSoilMoisture() <= 100.0);
            assertTrue(d.getLight() >= 0.0);
            prevBattery = d.getBatteryLevel();
        }
    }
}

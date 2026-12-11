package com.smartfarm.backend.dto.request;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import jakarta.validation.constraints.NotBlank;

@JsonIgnoreProperties(ignoreUnknown = true)
public class IoTSimulatorPayload {

    @NotBlank(message = "deviceId không được để trống")
    private String deviceId;

    private Long farmId;
    private Long zoneId;
    private Double temperature;
    private Double humidity;
    private Double soilMoisture;
    private Double light;
    private Double ph;
    private Double batteryLevel;
    private String deviceToken;
    private String status;
    private long timestamp; // Unix epoch seconds

    public IoTSimulatorPayload() {}

    public IoTSimulatorPayload(String deviceId, Long farmId, Long zoneId,
                               double temperature, double humidity, double soilMoisture, double light,
                               String status, long timestamp) {
        this.deviceId = deviceId;
        this.farmId = farmId;
        this.zoneId = zoneId;
        this.temperature = temperature;
        this.humidity = humidity;
        this.soilMoisture = soilMoisture;
        this.light = light;
        this.status = status;
        this.timestamp = timestamp;
    }

    public IoTSimulatorPayload(String deviceId, Long farmId, Long zoneId,
                               Double temperature, Double humidity, Double soilMoisture, Double light,
                               Double ph, Double batteryLevel,
                               String status, long timestamp) {
        this.deviceId = deviceId;
        this.farmId = farmId;
        this.zoneId = zoneId;
        this.temperature = temperature;
        this.humidity = humidity;
        this.soilMoisture = soilMoisture;
        this.light = light;
        this.ph = ph;
        this.batteryLevel = batteryLevel;
        this.status = status;
        this.timestamp = timestamp;
    }

    public String getDeviceId() { return deviceId; }
    public void setDeviceId(String deviceId) { this.deviceId = deviceId; }

    public Long getFarmId() { return farmId; }
    public void setFarmId(Long farmId) { this.farmId = farmId; }

    public Long getZoneId() { return zoneId; }
    public void setZoneId(Long zoneId) { this.zoneId = zoneId; }

    public Double getTemperature() { return temperature; }
    public void setTemperature(Double temperature) { this.temperature = temperature; }

    public Double getHumidity() { return humidity; }
    public void setHumidity(Double humidity) { this.humidity = humidity; }

    public Double getSoilMoisture() { return soilMoisture; }
    public void setSoilMoisture(Double soilMoisture) { this.soilMoisture = soilMoisture; }

    public Double getLight() { return light; }
    public void setLight(Double light) { this.light = light; }

    public Double getPh() { return ph; }
    public void setPh(Double ph) { this.ph = ph; }

    public Double getBatteryLevel() { return batteryLevel; }
    public void setBatteryLevel(Double batteryLevel) { this.batteryLevel = batteryLevel; }

    public String getDeviceToken() { return deviceToken; }
    public void setDeviceToken(String deviceToken) { this.deviceToken = deviceToken; }

    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }

    public long getTimestamp() { return timestamp; }
    public void setTimestamp(long timestamp) { this.timestamp = timestamp; }
}

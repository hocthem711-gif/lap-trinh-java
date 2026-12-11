package com.iot.simulator;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;

import java.time.Instant;
import java.time.LocalTime;
import java.util.Random;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Mô hình dữ liệu viễn trắc cảm biến IoT Smart Farm (5 chỉ số nông nghiệp thực tế).
 * Bao gồm: Nhiệt độ không khí, Độ ẩm không khí, Độ ẩm đất, Cường độ ánh sáng và Độ pH.
 */
public class SensorData {

    private String deviceId;
    private Long farmId;
    private Long zoneId;
    private double temperature;
    private double humidity;
    private double soilMoisture;
    private double light;
    private Double ph;
    private Double batteryLevel;
    private String deviceToken;
    private String status;
    private long timestamp;

    private static final Random random = new Random();
    private static final Gson gson = new GsonBuilder().setPrettyPrinting().create();
    private static final Gson compactGson = new Gson();
    private static final ConcurrentHashMap<String, double[]> lastDeviceState = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, double[]> lastZoneState = new ConcurrentHashMap<>();

    public SensorData() {}

    public SensorData(String deviceId, Long farmId, Long zoneId, double temperature, double humidity,
                      double soilMoisture, double light, Double ph,
                      Double batteryLevel, String status) {
        this.deviceId = deviceId;
        this.farmId = farmId;
        this.zoneId = zoneId;
        this.temperature = temperature;
        this.humidity = humidity;
        this.soilMoisture = soilMoisture;
        this.light = light;
        this.ph = ph;
        this.batteryLevel = (batteryLevel != null) ? batteryLevel : 100.0;
        this.status = status;
        this.timestamp = Instant.now().getEpochSecond();
    }

    public SensorData(String deviceId, Long farmId, Long zoneId, double temperature, double humidity,
                      double soilMoisture, double light, Double batteryLevel, String status) {
        this(deviceId, farmId, zoneId, temperature, humidity, soilMoisture, light, 6.2, batteryLevel, status);
    }

    public SensorData(String deviceId, Long farmId, Long zoneId, double temperature, double humidity,
                      double soilMoisture, double light, String status) {
        this(deviceId, farmId, zoneId, temperature, humidity, soilMoisture, light, 6.2, 100.0, status);
    }

    public SensorData(String deviceId, double temperature, double humidity, double light) {
        this(deviceId, 1L, 1L, temperature, humidity, 60.0, light, 6.2, 100.0, "NORMAL");
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }

    private static double round2(double value) {
        return Math.round(value * 100.0) / 100.0;
    }

    private static double clamp(double value, double min, double max) {
        return Math.max(min, Math.min(max, value));
    }

    private static double stepMeanReverting(double current, double target, double alpha, double maxNoise, double min, double max) {
        double noise = (random.nextDouble() * 2.0 - 1.0) * maxNoise;
        double next = current + alpha * (target - current) + noise;
        return round1(clamp(next, min, max));
    }

    private static double currentHourOfDay() {
        LocalTime now = LocalTime.now();
        return now.getHour() + now.getMinute() / 60.0;
    }

    private static double[] computeTargets(long zoneId, double hourOfDay, double deviceOffset) {
        double daylight = (hourOfDay >= 6.0 && hourOfDay <= 18.0)
                ? Math.max(0.0, Math.sin(Math.PI * (hourOfDay - 6.0) / 12.0))
                : 0.0;
        double diurnalTemp = Math.sin(2.0 * Math.PI * (hourOfDay - 8.5) / 24.0);

        double baseTemp;
        double tempAmp;
        double baseHum;
        double peakLux;
        double nightLux;
        double targetPh;

        if (zoneId == 2L) {
            // Zone 2: Đồng Nai (Đông Nam Bộ) — nắng nóng, độ ẩm thấp hơn, cường độ sáng cao
            baseTemp = 33.5;
            tempAmp = 3.5;
            baseHum = 56.0;
            peakLux = 75000.0;
            nightLux = 25.0;
            targetPh = 6.35;
        } else if (zoneId == 3L) {
            // Zone 3: Mộc Châu (Sơn La - Phía Bắc) — se lạnh, sương ẩm cao, ánh sáng dịu
            baseTemp = 15.0;
            tempAmp = 3.2;
            baseHum = 88.0;
            peakLux = 25000.0;
            nightLux = 8.0;
            targetPh = 6.55;
        } else {
            // Zone 1: Đà Lạt (Lâm Đồng) — ôn đới mát mẻ quanh năm
            baseTemp = 19.5;
            tempAmp = 4.0;
            baseHum = 80.0;
            peakLux = 42000.0;
            nightLux = 12.0;
            targetPh = 5.85;
        }

        double targetLux = nightLux + daylight * peakLux + deviceOffset * 80.0 * daylight;
        double targetTemp = baseTemp + diurnalTemp * tempAmp + deviceOffset * 0.15;
        double targetHum = clamp(baseHum - (targetTemp - baseTemp) * 2.6 + deviceOffset * 0.4, 35.0, 95.0);

        return new double[]{
                round1(targetTemp),
                round1(targetHum),
                Math.round(Math.max(0.0, targetLux)),
                baseTemp,
                baseHum,
                round2(targetPh + deviceOffset * 0.05)
        };
    }

    public static SensorData generateRandom(Long farmId, Long zoneId, String deviceId) {
        return generateRandomAtHour(farmId, zoneId, deviceId, currentHourOfDay());
    }

    public static SensorData generateRandomAtHour(Long farmId, Long zoneId, String deviceId, double hourOfDay) {
        String key = (deviceId != null && !deviceId.isBlank()) ? deviceId : ("ZONE-" + zoneId);
        long f = (farmId != null) ? farmId : 1L;
        long z = (zoneId != null) ? zoneId : 1L;
        String zoneKey = f + ":" + z;
        int hashOffset = Math.abs(key.hashCode() % 5) - 2;

        double[] zoneTargets = computeTargets(z, hourOfDay, 0.0);
        double targetTemp = zoneTargets[0];
        double baseTemp = zoneTargets[3];
        double baseHum = zoneTargets[4];
        double targetPh = zoneTargets[5];

        // 1. Cập nhật trạng thái vi khí hậu chung cho cả khu vực (Zone) để các cảm biến cùng nông trại/khu vực luôn đồng bộ thực tế
        double[] zoneState = lastZoneState.compute(zoneKey, (k, prev) -> {
            if (prev == null || (prev.length > 6 && Math.abs(hourOfDay - prev[6]) > 1.0 && Math.abs(hourOfDay - prev[6]) < 23.0)) {
                double initSoil = (z == 2L ? 72.0 : (z == 3L ? 65.0 : 68.0));
                return new double[]{targetTemp, zoneTargets[1], round1(initSoil), zoneTargets[2], 0.0, targetPh, hourOfDay};
            }

            double luxNoise = zoneTargets[2] > 200.0 ? zoneTargets[2] * 0.03 : 2.0;
            double nextLux = Math.round(stepMeanReverting(prev[3], zoneTargets[2], 0.25, luxNoise, 0.0, 120000.0));

            double luxBoost = (nextLux - zoneTargets[2]) / 25000.0;
            double nextTemp = stepMeanReverting(prev[0], targetTemp + luxBoost, 0.18, 0.12, 10.0, 42.0);

            double correlatedHumTarget = clamp(baseHum - (nextTemp - baseTemp) * 2.6, 30.0, 96.0);
            double nextHum = stepMeanReverting(prev[1], correlatedHumTarget, 0.20, 0.30, 25.0, 98.0);

            boolean isIrrigating = prev[4] > 0.5;
            double soil = prev[2];
            if (!isIrrigating && soil < 54.0) {
                isIrrigating = true;
            } else if (isIrrigating && soil >= 73.0) {
                isIrrigating = false;
            }

            double nextSoil;
            if (isIrrigating) {
                nextSoil = round1(clamp(soil + 0.6 + random.nextDouble() * 0.3, 15.0, 95.0));
                nextTemp = round1(clamp(nextTemp - 0.1, 10.0, 42.0));
                nextHum = round1(clamp(nextHum + 0.2, 25.0, 98.0));
            } else {
                double evapRate = Math.max(0.01,
                        0.01 + Math.max(0.0, nextTemp - 12.0) * 0.0015 + (nextLux / 60000.0) * 0.02);
                nextSoil = round1(clamp(soil - evapRate, 15.0, 95.0));
            }

            double prevPh = prev.length > 5 ? prev[5] : targetPh;
            double phNoise = (random.nextDouble() * 2.0 - 1.0) * 0.02;
            double nextPh = round2(clamp(prevPh + 0.12 * (targetPh - prevPh) + phNoise, 4.0, 8.5));

            return new double[]{nextTemp, nextHum, nextSoil, nextLux, isIrrigating ? 1.0 : 0.0, nextPh, hourOfDay};
        });

        // 2. Pin riêng từng thiết bị + sai lệch vi mô nhỏ theo vị trí lắp đặt trong cùng khu vực
        double[] devState = lastDeviceState.compute(key, (k, prev) -> {
            double initBat = prev == null
                    ? 94.0 - Math.abs(hashOffset) * 1.5
                    : round1(Math.max(5.0, prev[0] - (random.nextDouble() < (zoneState[3] > 15000.0 ? 0.08 : 0.18) ? 0.1 : 0.0)));
            return new double[]{initBat};
        });

        double devTemp = round1(clamp(zoneState[0] + hashOffset * 0.1, 10.0, 42.0));
        double devHum = round1(clamp(zoneState[1] - hashOffset * 0.25, 25.0, 98.0));
        double devSoil = round1(clamp(zoneState[2] + hashOffset * 0.35, 15.0, 95.0));
        double devLux = Math.round(Math.max(0.0, zoneState[3] + (zoneState[3] > 200.0 ? hashOffset * 40.0 : 0.0)));
        double devPh = round2(clamp(zoneState[5] + hashOffset * 0.02, 4.0, 8.5));
        double devBat = devState[0];

        String status = (devTemp > 34.0 || devSoil < 50.0 || devBat <= 25.0 || devPh < 5.0 || devPh > 7.5)
                ? "WARNING" : "NORMAL";
        return new SensorData(deviceId, farmId, zoneId, devTemp, devHum, devSoil, devLux, devPh, devBat, status);
    }

    public static SensorData generateRandom(String deviceId) {
        return generateRandom(1L, 1L, deviceId);
    }

    public static SensorData generateWithAnomalyOption(Long farmId, Long zoneId, String deviceId, double anomalyProbability) {
        SensorData data = generateRandom(farmId, zoneId, deviceId);
        if (anomalyProbability > 0 && random.nextDouble() < anomalyProbability) {
            switch (random.nextInt(4)) {
                case 0 -> data.setTemperature(85.5);
                case 1 -> data.setHumidity(135.0);
                case 2 -> data.setSoilMoisture(-12.0);
                default -> data.setPh(16.5);
            }
            data.setStatus("ANOMALY");
        }
        return data;
    }

    public static SensorData generateExtremeAlertData(Long farmId, Long zoneId, String deviceId, String extremeType) {
        String mode = (extremeType != null) ? extremeType.toUpperCase() : "";
        return switch (mode) {
            case "TEMP_60C" -> new SensorData(deviceId, farmId, zoneId, 60.0, 18.0, 28.0, 85000.0, 6.2, 80.0, "CRITICAL");
            case "BATTERY_5PCT" -> new SensorData(deviceId, farmId, zoneId, 24.5, 68.0, 65.0, 18000.0, 6.2, 5.0, "CRITICAL");
            case "PH_ACIDIC" -> new SensorData(deviceId, farmId, zoneId, 24.0, 70.0, 65.0, 20000.0, 3.8, 85.0, "CRITICAL");
            case "DUAL_CRITICAL" -> new SensorData(deviceId, farmId, zoneId, 60.0, 15.0, 25.0, 88000.0, 3.8, 5.0, "CRITICAL");
            default -> new SensorData(deviceId, farmId, zoneId, 24.0, 70.0, 65.0, 15000.0, 6.2, 85.0, "CRITICAL");
        };
    }

    public String toJson() { return gson.toJson(this); }
    public String toCompactJson() { return compactGson.toJson(this); }

    public String getDeviceId() { return deviceId; }
    public void setDeviceId(String deviceId) { this.deviceId = deviceId; }
    public Long getFarmId() { return farmId; }
    public void setFarmId(Long farmId) { this.farmId = farmId; }
    public Long getZoneId() { return zoneId; }
    public void setZoneId(Long zoneId) { this.zoneId = zoneId; }
    public double getTemperature() { return temperature; }
    public void setTemperature(double temperature) { this.temperature = temperature; }
    public double getHumidity() { return humidity; }
    public void setHumidity(double humidity) { this.humidity = humidity; }
    public double getSoilMoisture() { return soilMoisture; }
    public void setSoilMoisture(double soilMoisture) { this.soilMoisture = soilMoisture; }
    public double getLight() { return light; }
    public void setLight(double light) { this.light = light; }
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

    @Override
    public String toString() {
        return String.format("[Farm: %d | Zone: %d | Device: %s] Temp: %.1f C | Hum: %.1f%% | Soil: %.1f%% | Lux: %.0f | pH: %.2f | Pin: %.1f%% | Status: %s",
                farmId, zoneId, deviceId, temperature, humidity, soilMoisture, light,
                (ph != null ? ph : 6.2),
                (batteryLevel != null ? batteryLevel : 100.0), status);
    }
}

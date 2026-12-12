/**
 * Realtime Sensor Stream Service — SmartFarm Frontend
 * Task: LTJ-14 - Sprint 3
 * Author: Quatrungvoon (Nguyễn Trường An)
 *
 * Mô phỏng dữ liệu cảm biến thời gian thực (realtime).
 * - Tạo dữ liệu ban đầu cho 10 nút cảm biến trên 5 Zone
 * - Cung cấp hàm tạo dao động (fluctuation) giả lập MQTT stream
 * - Sẵn sàng thay thế bằng WebSocket / MQTT thật khi Backend Dev hoàn thành
 */

import type {
  RealtimeSensorNode,
  SensorReading,
  RealtimeStatus,
  ThresholdConfig,
  SensorAlert,
  AlertLevel,
  RealtimeStats,
} from '../types/realtime';
import { DEFAULT_THRESHOLDS } from '../types/realtime';
import type { SensorType, SensorNode } from '../types';
import { apiRequest } from './api';

// ==================== Dữ liệu cảm biến Realtime (Đặt chuẩn vào các thung lũng/đồi canh tác Đà Lạt, tránh Quốc lộ) ====================

const ZONE_LOCATIONS: Record<number, { name: string; center: { lat: number; lng: number } }> = {
  1: { name: 'Khu Vực 1 - Đà Lạt (Lâm Đồng)', center: { lat: 11.9396, lng: 108.4666 } },
  2: { name: 'Khu Vực 2 - Đồng Nai (Đông Nam Bộ)', center: { lat: 10.9355, lng: 107.2323 } },
  3: { name: 'Khu Vực 3 - Sơn La (Mộc Châu)', center: { lat: 20.8290, lng: 104.6445 } },
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function randomOffset(base: number, range: number): number {
  return base + (Math.random() - 0.5) * range * 2;
}

interface ZoneClimateProfile {
  baseTemp: number;
  tempAmp: number;
  baseHum: number;
  baseSoil: number;
  peakLux: number;
  nightLux: number;
  basePh: number;
}

const ZONE_CLIMATE: Record<number, ZoneClimateProfile> = {
  // Zone 1: Đà Lạt (Lâm Đồng) — ôn đới mát mẻ quanh năm
  1: { baseTemp: 19.5, tempAmp: 4.0, baseHum: 80, baseSoil: 68, peakLux: 42000, nightLux: 12, basePh: 5.85 },
  // Zone 2: Đồng Nai (Đông Nam Bộ) — nắng nóng, độ ẩm thấp hơn, cường độ sáng cao
  2: { baseTemp: 33.5, tempAmp: 3.5, baseHum: 56, baseSoil: 72, peakLux: 75000, nightLux: 25, basePh: 6.35 },
  // Zone 3: Sơn La (Mộc Châu) — se lạnh, sương ẩm cao, ánh sáng dịu
  3: { baseTemp: 15.0, tempAmp: 3.2, baseHum: 88, baseSoil: 65, peakLux: 25000, nightLux: 8, basePh: 6.55 },
};

function getZoneClimate(zoneId: number): ZoneClimateProfile {
  return ZONE_CLIMATE[zoneId] ?? ZONE_CLIMATE[1];
}

function computeZoneTargets(zoneId: number, now: Date = new Date()): SensorReading & { baseTemp: number; baseHum: number } {
  const climate = getZoneClimate(zoneId);
  const hour = now.getHours() + now.getMinutes() / 60;
  const daylight = hour >= 6 && hour <= 18 ? Math.max(0, Math.sin((Math.PI * (hour - 6)) / 12)) : 0;
  // Quán tính nhiệt: đỉnh lúc 14:30, đáy lúc 02:30
  const diurnalTemp = Math.sin((2 * Math.PI * (hour - 8.5)) / 24);

  const temperature = roundTo(climate.baseTemp + diurnalTemp * climate.tempAmp, 1);
  // Tương quan nghịch: nhiệt độ tăng 1°C -> độ ẩm tương đối giảm ~2.6%
  const airHumidity = roundTo(clamp(climate.baseHum - (temperature - climate.baseTemp) * 2.6, 35, 95), 1);
  const light = Math.round(climate.nightLux + daylight * climate.peakLux);

  return {
    temperature,
    airHumidity,
    soilMoisture: climate.baseSoil,
    light,
    ph: climate.basePh,
    baseTemp: climate.baseTemp,
    baseHum: climate.baseHum,
  };
}

function stepMeanReverting(
  current: number,
  target: number,
  alpha: number,
  maxNoise: number,
  min: number,
  max: number,
  decimals = 1,
): number {
  const noise = (Math.random() - 0.5) * 2 * maxNoise;
  return roundTo(clamp(current + alpha * (target - current) + noise, min, max), decimals);
}

/**
 * Khởi tạo chỉ số đồng bộ theo nền vi khí hậu của Zone và giờ hiện tại,
 * chỉ sai lệch nhỏ theo vị trí lắp đặt giữa các cảm biến cùng Zone.
 */
function generateInitialReadings(
  _sensorType: SensorType,
  zoneId = 1,
  now: Date = new Date(),
  zoneBaseline?: SensorReading,
): SensorReading {
  const base = zoneBaseline ?? computeZoneTargets(zoneId, now);
  return {
    temperature: roundTo(clamp(base.temperature + (Math.random() - 0.5) * 0.3, 10, 42), 1),
    airHumidity: roundTo(clamp(base.airHumidity + (Math.random() - 0.5) * 1.0, 25, 98), 1),
    soilMoisture: roundTo(clamp(base.soilMoisture + (Math.random() - 0.5) * 1.4, 15, 95), 1),
    light: Math.round(Math.max(0, base.light * (1 + (Math.random() - 0.5) * 0.04))),
    ph: roundTo(clamp(base.ph + (Math.random() - 0.5) * 0.06, 5.0, 8.0), 2),
  };
}

function generateStatus(battery: number, signal: number): RealtimeStatus {
  if (battery <= 10 || signal <= 15) return 'OFFLINE';
  if (battery <= 25 || signal <= 35) return 'WARNING';
  return 'ONLINE';
}

/**
 * Tạo danh sách 10 nút cảm biến ban đầu
 * Dùng để khởi tạo Redux Store, tương tự MOCK_SENSORS nhưng có thêm
 * chỉ số đo realtime, pin, tín hiệu, và tọa độ trên bản đồ.
 */
export const IOT_VALLEY_SENSOR_COORDS: Record<string, { lat: number; lng: number; zoneId: number }> = {
  // Zone 1: Đà Lạt (4 trạm trải dài ~60-90m/trạm)
  'DEV-Z1-001-TEMP': { lat: 11.9386, lng: 108.4650, zoneId: 1 },
  'DEV-Z1-002-HUM': { lat: 11.9391, lng: 108.4658, zoneId: 1 },
  'DEV-Z1-003-SOIL': { lat: 11.9396, lng: 108.4666, zoneId: 1 },
  'DEV-Z1-004-LIGHT': { lat: 11.9401, lng: 108.4674, zoneId: 1 },

  // Zone 2: Đồng Nai (4 trạm trải dọc chính giữa bãi đất xanh)
  'DEV-Z2-001-TEMP': { lat: 10.9334, lng: 107.2323, zoneId: 2 },
  'DEV-Z2-002-HUM': { lat: 10.9348, lng: 107.2323, zoneId: 2 },
  'DEV-Z2-003-SOIL': { lat: 10.9362, lng: 107.2323, zoneId: 2 },
  'DEV-Z2-004-LIGHT': { lat: 10.9376, lng: 107.2323, zoneId: 2 },

  // Zone 3: Sơn La (4 trạm trải dọc vùng đất canh tác theo vị trí đánh dấu)
  'DEV-Z3-001-TEMP': { lat: 20.8300, lng: 104.6441, zoneId: 3 },
  'DEV-Z3-002-HUM': { lat: 20.8293, lng: 104.6444, zoneId: 3 },
  'DEV-Z3-003-SOIL': { lat: 20.8286, lng: 104.6447, zoneId: 3 },
  'DEV-Z3-004-LIGHT': { lat: 20.8279, lng: 104.6450, zoneId: 3 },
};

export function generateInitialSensors(): RealtimeSensorNode[] {
  const sensorConfigs: {
    code: string;
    type: SensorType;
    zoneId: number;
    lat: number;
    lng: number;
  }[] = [
    { code: 'DEV-Z1-001-TEMP', type: 'TEMPERATURE', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z1-001-TEMP'] },
    { code: 'DEV-Z1-002-HUM', type: 'HUMIDITY', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z1-002-HUM'] },
    { code: 'DEV-Z1-003-SOIL', type: 'SOIL_MOISTURE', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z1-003-SOIL'] },
    { code: 'DEV-Z1-004-LIGHT', type: 'LIGHT', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z1-004-LIGHT'] },

    { code: 'DEV-Z2-001-TEMP', type: 'TEMPERATURE', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z2-001-TEMP'] },
    { code: 'DEV-Z2-002-HUM', type: 'HUMIDITY', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z2-002-HUM'] },
    { code: 'DEV-Z2-003-SOIL', type: 'SOIL_MOISTURE', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z2-003-SOIL'] },
    { code: 'DEV-Z2-004-LIGHT', type: 'LIGHT', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z2-004-LIGHT'] },

    { code: 'DEV-Z3-001-TEMP', type: 'TEMPERATURE', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z3-001-TEMP'] },
    { code: 'DEV-Z3-002-HUM', type: 'HUMIDITY', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z3-002-HUM'] },
    { code: 'DEV-Z3-003-SOIL', type: 'SOIL_MOISTURE', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z3-003-SOIL'] },
    { code: 'DEV-Z3-004-LIGHT', type: 'LIGHT', ...IOT_VALLEY_SENSOR_COORDS['DEV-Z3-004-LIGHT'] },
  ];

  const now = new Date();
  const zoneBaselines = new Map<number, SensorReading>();

  return sensorConfigs.map((config, index) => {
    const zone = ZONE_LOCATIONS[config.zoneId];
    const battery = 45 + ((index * 11) % 52);
    const signal = 68 + ((index * 7) % 30);
    let baseline = zoneBaselines.get(config.zoneId);
    if (!baseline) {
      baseline = computeZoneTargets(config.zoneId, now);
      zoneBaselines.set(config.zoneId, baseline);
    }

    return {
      id: index + 1,
      sensorCode: config.code,
      sensorType: config.type,
      status: generateStatus(battery, signal),
      zoneName: zone.name,
      zoneId: config.zoneId,
      location: {
        lat: config.lat,
        lng: config.lng,
      },
      battery,
      signal,
      readings: generateInitialReadings(config.type, config.zoneId, now, baseline),
      lastUpdated: now.toISOString(),
    };
  });
}

// ==================== Cập nhật dao động Realtime ====================

/**
 * Mô phỏng dao động vật lý theo chu kỳ ngày/đêm, hồi quy về mục tiêu Zone
 * và tương quan nhân–quả giữa các chỉ số (Nhiệt độ <-> Độ ẩm, bốc hơi đất, quang hợp CO2).
 */
export function fluctuateReadings(
  current: SensorReading,
  zoneId = 1,
  now: Date = new Date(),
): SensorReading {
  const targets = computeZoneTargets(zoneId, now);
  const luxNoise = targets.light > 200 ? targets.light * 0.04 : 3;
  const nextLight = Math.round(stepMeanReverting(current.light, targets.light, 0.25, luxNoise, 0, 120000, 0));

  const luxBoost = (nextLight - targets.light) / 25000;
  let nextTemp = stepMeanReverting(current.temperature, targets.temperature + luxBoost, 0.18, 0.15, 10, 42, 1);

  const correlatedHumTarget = clamp(targets.baseHum - (nextTemp - targets.baseTemp) * 2.6, 30, 96);
  let nextHum = stepMeanReverting(current.airHumidity, correlatedHumTarget, 0.2, 0.35, 25, 98, 1);

  // Độ ẩm đất giảm chậm theo tốc độ bốc hơi (nhiệt độ & ánh sáng), chỉ tăng khi tưới nhỏ giọt dưới ngưỡng
  let nextSoil: number;
  if (current.soilMoisture < 52) {
    nextSoil = roundTo(clamp(current.soilMoisture + 0.6 + Math.random() * 0.3, 15, 95), 1);
    nextTemp = roundTo(clamp(nextTemp - 0.1, 10, 42), 1);
    nextHum = roundTo(clamp(nextHum + 0.2, 25, 98), 1);
  } else {
    const evapRate = Math.max(0.01, 0.01 + Math.max(0, nextTemp - 12) * 0.0015 + (nextLight / 60000) * 0.02);
    nextSoil = roundTo(clamp(current.soilMoisture - evapRate, 15, 95), 1);
  }

  const nextPh = stepMeanReverting(current.ph, targets.ph, 0.1, 0.02, 5.0, 8.0, 2);

  return {
    temperature: nextTemp,
    airHumidity: nextHum,
    soilMoisture: nextSoil,
    light: nextLight,
    ph: nextPh,
  };
}

/**
 * Mô phỏng pin (chỉ giảm đơn điệu rất chậm theo thời gian) & tín hiệu RSSI dao động nhẹ.
 */
export function fluctuateBatterySignal(battery: number, signal: number): { battery: number; signal: number } {
  const drain = Math.random() < 0.2 ? 0.1 : 0;
  return {
    battery: roundTo(clamp(battery - drain, 0, 100), 1),
    signal: Math.round(stepMeanReverting(signal, 84, 0.15, 1.5, 0, 100, 0)),
  };
}

/**
 * Cập nhật toàn bộ danh sách cảm biến (1 tick của realtime stream).
 * Trả về danh sách sensor đã cập nhật + danh sách cảnh báo mới.
 */
export function tickRealtimeUpdate(sensors: RealtimeSensorNode[]): {
  updatedSensors: RealtimeSensorNode[];
  newAlerts: SensorAlert[];
} {
  const newAlerts: SensorAlert[] = [];
  const now = new Date();

  // Tiến hóa một nhịp vi khí hậu chung cho từng Zone để các cảm biến cùng khu vực đồng bộ thực tế
  const zoneNextBase = new Map<number, SensorReading>();
  for (const sensor of sensors) {
    if (!zoneNextBase.has(sensor.zoneId)) {
      zoneNextBase.set(sensor.zoneId, fluctuateReadings(sensor.readings, sensor.zoneId, now));
    }
  }

  const updatedSensors = sensors.map(sensor => {
    const zoneBase = zoneNextBase.get(sensor.zoneId)!;
    const newReadings = generateInitialReadings(sensor.sensorType, sensor.zoneId, now, zoneBase);
    const { battery, signal } = fluctuateBatterySignal(sensor.battery, sensor.signal);
    const baseStatus = generateStatus(battery, signal);

    // Kiểm tra ngưỡng cảnh báo
    const alerts = checkThresholds(sensor.id, sensor.sensorCode, newReadings, DEFAULT_THRESHOLDS);
    newAlerts.push(...alerts);

    const hasDisplayedAlert = alerts.length > 0;
    const newStatus: RealtimeStatus =
      baseStatus === 'OFFLINE'
        ? 'OFFLINE'
        : hasDisplayedAlert
          ? 'WARNING'
          : baseStatus;

    return {
      ...sensor,
      readings: newReadings,
      battery: Math.round(battery),
      signal: Math.round(signal),
      status: newStatus,
      lastUpdated: now.toISOString(),
    };
  });

  return { updatedSensors, newAlerts };
}

// ==================== Kiểm tra ngưỡng cảnh báo ====================

export function isDaylightMonitoringHour(date: Date = new Date()): boolean {
  const hour = date.getHours();
  return hour >= 7 && hour < 17;
}

function checkThresholds(
  sensorId: number,
  sensorCode: string,
  readings: SensorReading,
  thresholds: ThresholdConfig,
  activeMetrics?: Set<keyof SensorReading>,
): SensorAlert[] {
  const alerts: SensorAlert[] = [];
  const metrics = Object.keys(readings) as (keyof SensorReading)[];
  const isDaylight = isDaylightMonitoringHour();

  for (const metric of metrics) {
    if (activeMetrics && !activeMetrics.has(metric)) {
      continue;
    }
    const value = readings[metric];
    if (metric === 'ph' && value === 0) {
      continue;
    }
    const threshold = thresholds[metric];
    const checkMin = metric !== 'light' || isDaylight;
    let level: AlertLevel = 'NORMAL';

    if ((checkMin && value < threshold.min * 0.8) || value > threshold.max * 1.2) {
      level = 'CRITICAL';
    } else if ((checkMin && value < threshold.min) || value > threshold.max) {
      level = 'WARNING';
    }

    if (level !== 'NORMAL') {
      alerts.push({
        sensorId,
        sensorCode,
        metric,
        value: Math.round(value * 100) / 100,
        threshold,
        level,
        timestamp: new Date().toISOString(),
      });
    }
  }

  return alerts;
}

// ==================== Tính toán thống kê ====================

export function computeRealtimeStats(sensors: RealtimeSensorNode[]): RealtimeStats {
  const onlineCount = sensors.filter(s => s.status === 'ONLINE').length;
  const warningCount = sensors.filter(s => s.status === 'WARNING').length;
  const offlineCount = sensors.filter(s => s.status === 'OFFLINE').length;

  const measuredSensors = sensors.filter(
    s => s.hasCollectedData ?? (s.status !== 'OFFLINE' || Boolean(s.lastUpdated)),
  );
  const avgTemperature = measuredSensors.length > 0
    ? measuredSensors.reduce((sum, s) => sum + s.readings.temperature, 0) / measuredSensors.length
    : 0;
  const avgHumidity = measuredSensors.length > 0
    ? measuredSensors.reduce((sum, s) => sum + s.readings.airHumidity, 0) / measuredSensors.length
    : 0;

  return {
    totalSensors: sensors.length,
    onlineCount,
    warningCount,
    offlineCount,
    avgTemperature: Math.round(avgTemperature * 10) / 10,
    avgHumidity: Math.round(avgHumidity * 10) / 10,
  };
}

export function createRealtimeSensorFromNode(node: SensorNode): RealtimeSensorNode {
  const fallbackZone = ZONE_LOCATIONS[node.zoneId] ?? ZONE_LOCATIONS[1];
  const isOffline = node.status === 'INACTIVE' || node.status === 'ERROR';
  return {
    id: node.id,
    sensorCode: node.sensorCode,
    sensorType: node.sensorType,
    status: isOffline ? 'OFFLINE' : 'ONLINE',
    zoneName: node.zoneName || fallbackZone.name,
    zoneId: node.zoneId,
    location: {
      lat: randomOffset(fallbackZone.center.lat, 0.0008),
      lng: randomOffset(fallbackZone.center.lng, 0.0008),
    },
    battery: isOffline ? 0 : 100,
    signal: isOffline ? 0 : 90,
    readings: {
      temperature: 0,
      airHumidity: 0,
      soilMoisture: 0,
      light: 0,
      ph: 0,
    },
    lastUpdated: node.installedAt || new Date().toISOString(),
    hasCollectedData: false,
  };
}

interface BackendLatestTelemetryDto {
  sensorId: number;
  sensorCode: string;
  name?: string;
  sensorType: SensorType;
  sensorStatus?: string;
  zoneId: number;
  zoneName: string;
  latitude?: number | null;
  longitude?: number | null;
  latestValue?: number | null;
  unit?: string;
  batteryLevel?: number | null;
  dataStatus?: string | null;
  lastUpdated?: string | null;
  temperature?: number | null;
  humidity?: number | null;
  soilMoisture?: number | null;
  light?: number | null;
  ph?: number | null;
}

const ZERO_READINGS: SensorReading = {
  temperature: 0,
  airHumidity: 0,
  soilMoisture: 0,
  light: 0,
  ph: 0,
};

/**
 * Đồng bộ trực tiếp dữ liệu thật từ Backend (/api/v1/sensor-data/latest).
 * - Mỗi trạm cảm biến giữ nguyên đúng gói tin gần nhất thu được từ chuyến bay UAV mới nhất (đủ 5 chỉ số),
 *   không thay đổi số liệu nếu chưa có chuyến bay thu thập mới.
 * - Không sinh dữ liệu giả khi cảm biến chưa có dữ liệu (NO_DATA -> OFFLINE, chỉ số = 0).
 */
export async function fetchBackendOrSimulateTick(
  currentSensors: RealtimeSensorNode[],
): Promise<{
  updatedSensors: RealtimeSensorNode[];
  newAlerts: SensorAlert[];
}> {
  try {
    const res = await apiRequest<BackendLatestTelemetryDto[]>('/sensor-data/latest');
    const list = Array.isArray(res.data) ? res.data : [];
    const prevByCode = new Map(currentSensors.map((s) => [s.sensorCode, s]));

    const newAlerts: SensorAlert[] = [];
    const updatedSensors: RealtimeSensorNode[] = list.map((item, idx) => {
      const prev = prevByCode.get(item.sensorCode);
      const valley = IOT_VALLEY_SENSOR_COORDS[item.sensorCode];
      const fallbackZone = ZONE_LOCATIONS[item.zoneId] ?? ZONE_LOCATIONS[1];
      const hasRealReading =
        typeof item.latestValue === 'number' ||
        typeof item.temperature === 'number' ||
        typeof item.humidity === 'number' ||
        typeof item.soilMoisture === 'number' ||
        typeof item.light === 'number' ||
        typeof item.ph === 'number';
      const rawDataStatus = String(item.dataStatus ?? 'NO_DATA').toUpperCase();
      const rawSensorStatus = String(item.sensorStatus ?? 'INACTIVE').toUpperCase();

      const nextReadings: SensorReading = hasRealReading
        ? {
            temperature: typeof item.temperature === 'number' ? item.temperature : ZERO_READINGS.temperature,
            airHumidity: typeof item.humidity === 'number' ? item.humidity : ZERO_READINGS.airHumidity,
            soilMoisture: typeof item.soilMoisture === 'number' ? item.soilMoisture : ZERO_READINGS.soilMoisture,
            light: typeof item.light === 'number' ? item.light : ZERO_READINGS.light,
            ph: typeof item.ph === 'number' ? item.ph : ZERO_READINGS.ph,
          }
        : { ...ZERO_READINGS };

      if (hasRealReading && item.latestValue !== null && item.latestValue !== undefined) {
        if (item.sensorType === 'TEMPERATURE' && typeof item.temperature !== 'number') nextReadings.temperature = item.latestValue;
        else if (item.sensorType === 'HUMIDITY' && typeof item.humidity !== 'number') nextReadings.airHumidity = item.latestValue;
        else if (item.sensorType === 'SOIL_MOISTURE' && typeof item.soilMoisture !== 'number') nextReadings.soilMoisture = item.latestValue;
        else if (item.sensorType === 'LIGHT' && typeof item.light !== 'number') nextReadings.light = item.latestValue;
        else if (item.sensorType === 'PH' && typeof item.ph !== 'number') nextReadings.ph = item.latestValue;
      }

      const isOffline =
        !hasRealReading ||
        rawDataStatus === 'NO_DATA' ||
        rawSensorStatus === 'INACTIVE' ||
        rawSensorStatus === 'ERROR' ||
        rawSensorStatus === 'MAINTENANCE' ||
        (typeof item.batteryLevel === 'number' && item.batteryLevel <= 10);

      const battery = typeof item.batteryLevel === 'number' ? Math.round(item.batteryLevel) : 0;
      const signal = isOffline ? 0 : 92 - (idx % 8);

      const activeMetrics = new Set<keyof SensorReading>(
        hasRealReading ? (['temperature', 'airHumidity', 'soilMoisture', 'light', 'ph'] as (keyof SensorReading)[]) : [],
      );
      const alerts = !isOffline
        ? checkThresholds(
            item.sensorId ?? idx + 1,
            item.sensorCode,
            nextReadings,
            DEFAULT_THRESHOLDS,
            activeMetrics,
          )
        : [];
      newAlerts.push(...alerts);

      const hasDisplayedAlert = alerts.length > 0;

      let status: RealtimeStatus = 'ONLINE';
      if (isOffline) {
        status = 'OFFLINE';
      } else if (
        hasDisplayedAlert ||
        rawDataStatus === 'WARNING' ||
        rawDataStatus === 'CRITICAL' ||
        rawDataStatus === 'ANOMALY' ||
        battery <= 25
      ) {
        status = 'WARNING';
      }

      const lat =
        typeof item.latitude === 'number'
          ? item.latitude
          : (valley?.lat ?? prev?.location.lat ?? fallbackZone.center.lat);
      const lng =
        typeof item.longitude === 'number'
          ? item.longitude
          : (valley?.lng ?? prev?.location.lng ?? fallbackZone.center.lng);

      return {
        id: item.sensorId ?? prev?.id ?? idx + 1,
        sensorCode: item.sensorCode,
        sensorType: item.sensorType,
        status,
        zoneName: item.zoneName || fallbackZone.name,
        zoneId: item.zoneId,
        location: { lat, lng },
        battery,
        signal,
        readings: nextReadings,
        lastUpdated: item.lastUpdated || prev?.lastUpdated || '',
        hasCollectedData: hasRealReading,
      };
    });

    return { updatedSensors, newAlerts };
  } catch {
    // Mất kết nối với Backend -> giữ nguyên số đo chuyến bay gần nhất, chuyển trạng thái sang OFFLINE
    return {
      updatedSensors: currentSensors.map((s) => ({
        ...s,
        status: 'OFFLINE',
        signal: 0,
      })),
      newAlerts: [],
    };
  }
}

// ==================== Export Zone Locations cho Map ====================
export { ZONE_LOCATIONS };

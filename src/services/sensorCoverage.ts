import { IOT_VALLEY_SENSOR_COORDS } from './realtimeStream';

/** Bán kính vùng thu gói tin vô tuyến quanh mỗi trạm cảm biến (mét) */
export const SENSOR_COLLECTION_RADIUS_M = 75;

export interface ZoneSensorPoint {
  code: string;
  lat: number;
  lng: number;
  zoneId: number;
}

export interface SensorCoverageItem {
  code: string;
  minDistanceM: number;
  isCovered: boolean;
}

export interface RouteSensorCoverageResult {
  zoneId: number;
  radiusM: number;
  totalSensors: number;
  coveredSensors: string[];
  missedSensors: SensorCoverageItem[];
  allCovered: boolean;
  byCode: Record<string, SensorCoverageItem>;
}

/** Tính khoảng cách Haversine (mét) giữa 2 tọa độ GPS */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const rawA =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const a = Math.min(1, Math.max(0, rawA));
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Tính khoảng cách ngắn nhất (mét) từ điểm P tới đoạn thẳng [A, B] trên bản đồ */
export function pointToSegmentDistanceMeters(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
): number {
  const midLatRad = (((aLat + bLat) / 2) * Math.PI) / 180;
  const kx = 111320 * Math.cos(midLatRad);
  const ky = 111320;
  const px = (pLng - aLng) * kx;
  const py = (pLat - aLat) * ky;
  const bx = (bLng - aLng) * kx;
  const by = (bLat - aLat) * ky;
  const lenSq = bx * bx + by * by;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
  const closestLat = aLat + t * (bLat - aLat);
  const closestLng = aLng + t * (bLng - aLng);
  return haversineMeters(pLat, pLng, closestLat, closestLng);
}

/** Lấy danh sách trạm cảm biến thuộc phân khu */
export function getZoneSensors(zoneId: number): ZoneSensorPoint[] {
  return Object.entries(IOT_VALLEY_SENSOR_COORDS)
    .filter(([, coord]) => coord.zoneId === zoneId)
    .map(([code, coord]) => ({
      code,
      lat: coord.lat,
      lng: coord.lng,
      zoneId: coord.zoneId,
    }));
}

/** Kiểm tra những cảm biến nào đang nằm trong bán kính thu gói tin quanh vị trí UAV */
export function getSensorsInUavRange(
  uavLat: number,
  uavLng: number,
  zoneId: number,
  radiusM = SENSOR_COLLECTION_RADIUS_M,
): Array<{ code: string; distanceM: number }> {
  return getZoneSensors(zoneId)
    .map((sensor) => ({
      code: sensor.code,
      distanceM: haversineMeters(uavLat, uavLng, sensor.lat, sensor.lng),
    }))
    .filter((item) => item.distanceM <= radiusM)
    .sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * Đánh giá lộ trình bay có đi qua tất cả vòng tròn cảm biến của Zone hay không.
 * Nếu còn cảm biến nào có khoảng cách tối thiểu > radiusM thì coi như mất gói tin.
 */
export function analyzeRouteSensorCoverage(
  waypoints: Array<{ latitude: number; longitude: number }>,
  zoneId: number,
  radiusM = SENSOR_COLLECTION_RADIUS_M,
): RouteSensorCoverageResult {
  const sensors = getZoneSensors(zoneId);
  const coveredSensors: string[] = [];
  const missedSensors: SensorCoverageItem[] = [];
  const byCode: Record<string, SensorCoverageItem> = {};

  for (const sensor of sensors) {
    let minDistanceM = Infinity;
    if (waypoints.length === 1) {
      minDistanceM = haversineMeters(
        sensor.lat,
        sensor.lng,
        waypoints[0].latitude,
        waypoints[0].longitude,
      );
    } else if (waypoints.length >= 2) {
      for (let i = 0; i < waypoints.length - 1; i++) {
        const dist = pointToSegmentDistanceMeters(
          sensor.lat,
          sensor.lng,
          waypoints[i].latitude,
          waypoints[i].longitude,
          waypoints[i + 1].latitude,
          waypoints[i + 1].longitude,
        );
        if (dist < minDistanceM) minDistanceM = dist;
      }
    }

    const isCovered = waypoints.length > 0 && minDistanceM <= radiusM;
    const item: SensorCoverageItem = {
      code: sensor.code,
      minDistanceM: Number.isFinite(minDistanceM) ? Math.round(minDistanceM) : Infinity,
      isCovered,
    };
    byCode[sensor.code] = item;
    if (isCovered) {
      coveredSensors.push(sensor.code);
    } else {
      missedSensors.push(item);
    }
  }

  return {
    zoneId,
    radiusM,
    totalSensors: sensors.length,
    coveredSensors,
    missedSensors,
    allCovered: sensors.length === 0 || missedSensors.length === 0,
    byCode,
  };
}

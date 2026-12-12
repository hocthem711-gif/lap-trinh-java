import { createAsyncThunk, createSelector, createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import { apiRequest } from '../../services/api';

/**
 * Waypoint Slice - Quản lý danh sách các điểm bay (Waypoints) trên bản đồ
 * Task: LTJ-4 (Sprint 1) → Nâng cấp LTJ-19 (Sprint 4)
 * Author: Quatrungvoon
 *
 * Sprint 4 Enhancements:
 * - Haversine formula for real GPS distance calculation
 * - Per-waypoint altitude, speed & type configuration
 * - Undo last waypoint / Clear all route / Load Preset Demo route
 * - Drag-and-drop GPS coordinate update
 * - Geofence boundary validation
 * - Estimated flight time & battery consumption
 * - Export JSON payload for backend REST API (Dev 2 - LTJ-17)
 */

// ==================== Constants ====================

export const WaypointType = {
  NORMAL: 'NORMAL',
  TAKEOFF: 'TAKEOFF',
  LANDING: 'LANDING',
  HOVER: 'HOVER',
  RETURN_HOME: 'RETURN_HOME',
} as const;
export type WaypointType = (typeof WaypointType)[keyof typeof WaypointType];

/** Default flight parameters */
export const DEFAULT_ALTITUDE = 50;   // meters
export const DEFAULT_SPEED = 8;       // m/s
export const BATTERY_DRAIN_RATE = 0.35; // % per minute of flight

/** Geofence boundary tổng khu vực nông trại Đà Lạt */
export const GEOFENCE_BOUNDS = {
  minLat: 11.9340,
  maxLat: 11.9415,
  minLng: 108.4605,
  maxLng: 108.4692,
};

/** Khung bay an toàn (Geofence) mặc định cho 3 Phân khu chuẩn Backend (Đà Lạt, Đồng Nai, Sơn La) */
export interface ZoneGeofenceBound {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  code: string;
  label: string;
}

export const ZONE_GEOFENCE_BOUNDS: Record<number, ZoneGeofenceBound> = {
  1: {
    minLat: 11.9382,
    maxLat: 11.9406,
    minLng: 108.4646,
    maxLng: 108.4680,
    code: 'Zone A1',
    label: 'Khu Vực 1 - Đà Lạt (Lâm Đồng)',
  },
  2: {
    minLat: 10.9328,
    maxLat: 10.9382,
    minLng: 107.2312,
    maxLng: 107.2336,
    code: 'Zone B1',
    label: 'Khu Vực 2 - Đồng Nai (Đông Nam Bộ)',
  },
  3: {
    minLat: 20.8273,
    maxLat: 20.8306,
    minLng: 104.6433,
    maxLng: 104.6458,
    code: 'Zone C1',
    label: 'Khu Vực 3 - Sơn La (Mộc Châu)',
  },
};

const ZONE_BOUNDS_STORAGE_KEY = 'smartfarm_zone_bounds_v1';
const MIN_ZONE_SPAN_DEG = 0.0005; // ~55m minimum width/height
const MAX_ZONE_SPAN_DEG = 0.35;   // ~38km maximum width/height

function cloneDefaultZoneBounds(): Record<number, ZoneGeofenceBound> {
  return {
    1: { ...ZONE_GEOFENCE_BOUNDS[1] },
    2: { ...ZONE_GEOFENCE_BOUNDS[2] },
    3: { ...ZONE_GEOFENCE_BOUNDS[3] },
  };
}

function sanitizeZoneBound(
  candidate: Partial<ZoneGeofenceBound> | undefined,
  fallback: ZoneGeofenceBound,
): ZoneGeofenceBound {
  if (!candidate) return { ...fallback };
  const rawMinLat = Number(candidate.minLat);
  const rawMaxLat = Number(candidate.maxLat);
  const rawMinLng = Number(candidate.minLng);
  const rawMaxLng = Number(candidate.maxLng);
  if (
    !Number.isFinite(rawMinLat) ||
    !Number.isFinite(rawMaxLat) ||
    !Number.isFinite(rawMinLng) ||
    !Number.isFinite(rawMaxLng)
  ) {
    return { ...fallback };
  }
  let minLat = Math.min(rawMinLat, rawMaxLat);
  let maxLat = Math.max(rawMinLat, rawMaxLat);
  let minLng = Math.min(rawMinLng, rawMaxLng);
  let maxLng = Math.max(rawMinLng, rawMaxLng);

  if (maxLat - minLat < MIN_ZONE_SPAN_DEG) {
    const mid = (minLat + maxLat) / 2;
    minLat = mid - MIN_ZONE_SPAN_DEG / 2;
    maxLat = mid + MIN_ZONE_SPAN_DEG / 2;
  } else if (maxLat - minLat > MAX_ZONE_SPAN_DEG) {
    const mid = (minLat + maxLat) / 2;
    minLat = mid - MAX_ZONE_SPAN_DEG / 2;
    maxLat = mid + MAX_ZONE_SPAN_DEG / 2;
  }

  if (maxLng - minLng < MIN_ZONE_SPAN_DEG) {
    const mid = (minLng + maxLng) / 2;
    minLng = mid - MIN_ZONE_SPAN_DEG / 2;
    maxLng = mid + MIN_ZONE_SPAN_DEG / 2;
  } else if (maxLng - minLng > MAX_ZONE_SPAN_DEG) {
    const mid = (minLng + maxLng) / 2;
    minLng = mid - MAX_ZONE_SPAN_DEG / 2;
    maxLng = mid + MAX_ZONE_SPAN_DEG / 2;
  }

  return {
    minLat: Number(minLat.toFixed(6)),
    maxLat: Number(maxLat.toFixed(6)),
    minLng: Number(minLng.toFixed(6)),
    maxLng: Number(maxLng.toFixed(6)),
    code: fallback.code,
    label: fallback.label,
  };
}

function loadStoredZoneBounds(): Record<number, ZoneGeofenceBound> {
  const defaults = cloneDefaultZoneBounds();
  if (typeof window === 'undefined' || !window.localStorage) return defaults;
  try {
    const raw = window.localStorage.getItem(ZONE_BOUNDS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, Partial<ZoneGeofenceBound>>;
    return {
      1: sanitizeZoneBound(parsed['1'], defaults[1]),
      2: sanitizeZoneBound(parsed['2'], defaults[2]),
      3: sanitizeZoneBound(parsed['3'], defaults[3]),
    };
  } catch {
    return defaults;
  }
}

function persistZoneBounds(boundsMap: Record<number, ZoneGeofenceBound>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(ZONE_BOUNDS_STORAGE_KEY, JSON.stringify(boundsMap));
  } catch {
    // Ignore storage quota errors
  }
}

/** Preset Demo Waypoints (Khu A Đà Lạt — Thung lũng canh tác trống trải Đông Nam Đà Lạt) */
export const PRESET_DEMO_WAYPOINTS: Omit<Waypoint, 'id' | 'isOutOfBounds'>[] = [
  { order: 1, latitude: 11.9389, longitude: 108.4654, altitude: 30, speed: 8, type: WaypointType.TAKEOFF },
  { order: 2, latitude: 11.9402, longitude: 108.4658, altitude: 50, speed: 10, type: WaypointType.NORMAL },
  { order: 3, latitude: 11.9401, longitude: 108.4676, altitude: 50, speed: 8, type: WaypointType.HOVER },
  { order: 4, latitude: 11.9390, longitude: 108.4672, altitude: 20, speed: 5, type: WaypointType.LANDING },
];

// ==================== Interfaces ====================

export interface Waypoint {
  id: number;
  latitude: number;
  longitude: number;
  altitude: number;
  speed: number;
  type: WaypointType;
  order: number;
  isOutOfBounds: boolean;
}

export interface FlightTelemetry {
  totalDistanceM: number;       // meters
  totalDistanceKm: number;      // kilometers
  estimatedTimeSeconds: number; // seconds
  estimatedTimeFormatted: string; // "mm:ss"
  estimatedBatteryDrain: number;  // percentage
}

interface WaypointState {
  missionName: string;
  uavId: string;
  zoneId: number;
  zoneBounds: Record<number, ZoneGeofenceBound>;
  waypoints: Waypoint[];
  selectedWaypointId: number | null;
  isDrawingMode: boolean;
  defaultAltitude: number;
  defaultSpeed: number;
  telemetry: FlightTelemetry;
}

// ==================== Haversine Distance ====================

/**
 * Calculate the great-circle distance between two GPS coordinates
 * using the Haversine formula. Returns distance in METERS.
 */
const haversineDistance = (
  lat1: number, lng1: number,
  lat2: number, lng2: number,
): number => {
  const R = 6371000; // Earth's radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const rawA =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);

  // Kẹp a vào [0, 1] để sai số dấu phẩy động không làm Math.sqrt(1 - a) trả về NaN
  const a = Math.min(1, Math.max(0, rawA));
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

/** Kiểm tra tọa độ điểm bay có nằm gọn trong Khung bay an toàn của Zone đang chọn hay không */
export const isWithinZoneGeofence = (
  lat: number,
  lng: number,
  zoneId = 1,
  boundsMap: Record<number, ZoneGeofenceBound> = ZONE_GEOFENCE_BOUNDS,
): boolean => {
  const box = boundsMap[zoneId] ?? boundsMap[1] ?? ZONE_GEOFENCE_BOUNDS[1];
  return (
    lat >= box.minLat &&
    lat <= box.maxLat &&
    lng >= box.minLng &&
    lng <= box.maxLng
  );
};

/** Recalculate all flight telemetry from waypoints array */
const recalcTelemetry = (waypoints: Waypoint[]): FlightTelemetry => {
  if (waypoints.length < 2) {
    return {
      totalDistanceM: 0,
      totalDistanceKm: 0,
      estimatedTimeSeconds: 0,
      estimatedTimeFormatted: '00:00',
      estimatedBatteryDrain: 0,
    };
  }

  let totalDistanceM = 0;
  let totalTimeSeconds = 0;

  for (let i = 1; i < waypoints.length; i++) {
    const prev = waypoints[i - 1];
    const curr = waypoints[i];

    // Horizontal distance via Haversine
    const hDist = haversineDistance(
      prev.latitude, prev.longitude,
      curr.latitude, curr.longitude,
    );

    // Vertical difference (altitude change)
    const vDist = Math.abs(curr.altitude - prev.altitude);

    // 3D distance (hypotenuse)
    const segDist = Math.sqrt(hDist * hDist + vDist * vDist);
    totalDistanceM += segDist;

    // Time for this segment based on the destination waypoint's speed
    const speed = curr.speed > 0 ? curr.speed : DEFAULT_SPEED;
    totalTimeSeconds += segDist / speed;
  }

  const totalMinutes = totalTimeSeconds / 60;
  const mins = Math.floor(totalMinutes);
  const secs = Math.floor(totalTimeSeconds % 60);

  return {
    totalDistanceM: Math.round(totalDistanceM * 100) / 100,
    totalDistanceKm: Math.round((totalDistanceM / 1000) * 1000) / 1000,
    estimatedTimeSeconds: Math.round(totalTimeSeconds),
    estimatedTimeFormatted: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
    estimatedBatteryDrain: Math.round(totalMinutes * BATTERY_DRAIN_RATE * 100) / 100,
  };
};

// ==================== Slice ====================

let nextWaypointId = 1;

const initialState: WaypointState = {
  missionName: 'Tuần tra Khu A - Sáng',
  uavId: 'UAV-ALPHA-01',
  zoneId: 1,
  zoneBounds: loadStoredZoneBounds(),
  waypoints: [],
  selectedWaypointId: null,
  isDrawingMode: false,
  defaultAltitude: DEFAULT_ALTITUDE,
  defaultSpeed: DEFAULT_SPEED,
  telemetry: {
    totalDistanceM: 0,
    totalDistanceKm: 0,
    estimatedTimeSeconds: 0,
    estimatedTimeFormatted: '00:00',
    estimatedBatteryDrain: 0,
  },
};

const refreshWaypointOutOfBounds = (state: WaypointState) => {
  state.waypoints = state.waypoints.map((wp) => ({
    ...wp,
    isOutOfBounds: !isWithinZoneGeofence(wp.latitude, wp.longitude, state.zoneId, state.zoneBounds),
  }));
};

interface BackendZoneDto {
  id: number;
  name?: string;
  minLat?: number | null;
  maxLat?: number | null;
  minLng?: number | null;
  maxLng?: number | null;
}

function resolveFrontendZoneId(z: BackendZoneDto): number | null {
  if (z.id === 1 || z.id === 2 || z.id === 3) return z.id;
  const lower = (z.name ?? '').toLowerCase();
  if (lower.includes('đà lạt') || lower.includes('khu vực 1')) return 1;
  if (lower.includes('đồng nai') || lower.includes('khu vực 2')) return 2;
  if (lower.includes('sơn la') || lower.includes('mộc châu') || lower.includes('khu vực 3')) return 3;
  return null;
}

/** Đồng bộ kích thước 3 vùng bay từ Spring Boot Backend (GET /api/v1/zones) */
export const fetchZoneBoundsFromBackend = createAsyncThunk<
  Record<number, ZoneGeofenceBound> | null
>('waypoint/fetchZoneBoundsFromBackend', async () => {
  try {
    const res = await apiRequest<BackendZoneDto[]>('/zones');
    if (!Array.isArray(res.data)) return null;
    const synced: Record<number, ZoneGeofenceBound> = {};
    for (const z of res.data) {
      const zId = resolveFrontendZoneId(z);
      if (
        zId &&
        typeof z.minLat === 'number' &&
        typeof z.maxLat === 'number' &&
        typeof z.minLng === 'number' &&
        typeof z.maxLng === 'number'
      ) {
        const fallback = ZONE_GEOFENCE_BOUNDS[zId];
        synced[zId] = sanitizeZoneBound(
          {
            minLat: z.minLat,
            maxLat: z.maxLat,
            minLng: z.minLng,
            maxLng: z.maxLng,
          },
          fallback,
        );
      }
    }
    return Object.keys(synced).length > 0 ? synced : null;
  } catch {
    return null;
  }
});

/** Lưu kích thước vùng bay lên Spring Boot Backend (PUT /api/v1/zones/{id}/geofence) */
export const saveZoneBoundsToBackend = createAsyncThunk<
  ZoneGeofenceBound | null,
  number,
  { state: { waypoint: WaypointState } }
>('waypoint/saveZoneBoundsToBackend', async (zoneId, { getState }) => {
  const bound = getState().waypoint.zoneBounds[zoneId];
  if (!bound) return null;
  try {
    const res = await apiRequest<BackendZoneDto>(`/zones/${zoneId}/geofence`, {
      method: 'PUT',
      body: JSON.stringify({
        minLat: bound.minLat,
        maxLat: bound.maxLat,
        minLng: bound.minLng,
        maxLng: bound.maxLng,
      }),
    });
    const z = res.data;
    if (
      z &&
      typeof z.minLat === 'number' &&
      typeof z.maxLat === 'number' &&
      typeof z.minLng === 'number' &&
      typeof z.maxLng === 'number'
    ) {
      return sanitizeZoneBound(
        { minLat: z.minLat, maxLat: z.maxLat, minLng: z.minLng, maxLng: z.maxLng },
        ZONE_GEOFENCE_BOUNDS[zoneId] ?? bound,
      );
    }
  } catch {
    // Giữ trạng thái local khi backend chưa sẵn sàng
  }
  return null;
});

const waypointSlice = createSlice({
  name: 'waypoint',
  initialState,
  reducers: {
    /** Update mission metadata (missionName, uavId, zoneId) */
    setMissionMetadata: (state, action: PayloadAction<{
      missionName?: string;
      uavId?: string;
      zoneId?: number;
    }>) => {
      if (action.payload.missionName !== undefined) state.missionName = action.payload.missionName;
      if (action.payload.uavId !== undefined) state.uavId = action.payload.uavId;
      if (action.payload.zoneId !== undefined) {
        state.zoneId = action.payload.zoneId;
        refreshWaypointOutOfBounds(state);
      }
    },

    /** Load the 4-waypoint Preset Demo route in Khu A (preserving selected UAV) */
    loadPresetWaypoints: (state) => {
      nextWaypointId = 1;
      state.missionName = `Tuần tra Khu A (${state.uavId})`;
      state.zoneId = 1;
      state.waypoints = PRESET_DEMO_WAYPOINTS.map(wp => ({
        ...wp,
        id: nextWaypointId++,
        isOutOfBounds: !isWithinZoneGeofence(wp.latitude, wp.longitude, 1, state.zoneBounds),
      }));
      state.selectedWaypointId = state.waypoints[0]?.id ?? null;
      state.isDrawingMode = false;
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Load the active route of a specific UAV session into the planner */
    loadRouteForUav: (
      state,
      action: PayloadAction<{
        uavId: string;
        missionName: string;
        zoneId: number;
        waypoints: Array<{
          latitude: number;
          longitude: number;
          altitude: number;
          speed: number;
          type: WaypointType;
        }>;
      }>,
    ) => {
      nextWaypointId = 1;
      state.uavId = action.payload.uavId;
      state.missionName = action.payload.missionName;
      state.zoneId = action.payload.zoneId;
      state.waypoints = action.payload.waypoints.map((wp, idx) => ({
        id: nextWaypointId++,
        order: idx + 1,
        latitude: wp.latitude,
        longitude: wp.longitude,
        altitude: wp.altitude,
        speed: wp.speed,
        type: wp.type,
        isOutOfBounds: !isWithinZoneGeofence(
          wp.latitude,
          wp.longitude,
          action.payload.zoneId,
          state.zoneBounds,
        ),
      }));
      state.selectedWaypointId = state.waypoints[0]?.id ?? null;
      state.isDrawingMode = false;
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Add a new waypoint from map click */
    addWaypoint: (state, action: PayloadAction<{
      latitude: number;
      longitude: number;
      altitude?: number;
      speed?: number;
      type?: WaypointType;
    }>) => {
      const { latitude, longitude } = action.payload;
      const defaultType = state.waypoints.length === 0 ? WaypointType.TAKEOFF : WaypointType.NORMAL;
      const newWaypoint: Waypoint = {
        id: nextWaypointId++,
        latitude,
        longitude,
        altitude: action.payload.altitude ?? state.defaultAltitude,
        speed: action.payload.speed ?? state.defaultSpeed,
        type: action.payload.type ?? defaultType,
        order: state.waypoints.length + 1,
        isOutOfBounds: !isWithinZoneGeofence(latitude, longitude, state.zoneId, state.zoneBounds),
      };
      state.waypoints.push(newWaypoint);
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Insert a new waypoint right after an existing waypoint ID */
    insertWaypointAfter: (state, action: PayloadAction<number>) => {
      const idx = state.waypoints.findIndex((wp) => wp.id === action.payload);
      if (idx === -1) return;
      const curr = state.waypoints[idx];
      const next = state.waypoints[idx + 1];
      const latitude = next ? (curr.latitude + next.latitude) / 2 : curr.latitude + 0.00025;
      const longitude = next ? (curr.longitude + next.longitude) / 2 : curr.longitude + 0.00025;
      const inserted: Waypoint = {
        id: nextWaypointId++,
        latitude,
        longitude,
        altitude: curr.altitude ?? state.defaultAltitude,
        speed: curr.speed ?? state.defaultSpeed,
        type: WaypointType.NORMAL,
        order: idx + 2,
        isOutOfBounds: !isWithinZoneGeofence(latitude, longitude, state.zoneId, state.zoneBounds),
      };
      state.waypoints.splice(idx + 1, 0, inserted);
      state.waypoints = state.waypoints.map((wp, i) => ({ ...wp, order: i + 1 }));
      state.selectedWaypointId = inserted.id;
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Remove a specific waypoint by ID */
    removeWaypoint: (state, action: PayloadAction<number>) => {
      state.waypoints = state.waypoints
        .filter(wp => wp.id !== action.payload)
        .map((wp, index) => ({ ...wp, order: index + 1 }));
      if (state.selectedWaypointId === action.payload) {
        state.selectedWaypointId = null;
      }
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Undo: remove the last waypoint added */
    undoLastWaypoint: (state) => {
      if (state.waypoints.length > 0) {
        const removed = state.waypoints.pop();
        if (removed && state.selectedWaypointId === removed.id) {
          state.selectedWaypointId = null;
        }
        state.telemetry = recalcTelemetry(state.waypoints);
      }
    },

    /** Update waypoint properties (e.g. after drag, edit altitude/speed/type) */
    updateWaypoint: (state, action: PayloadAction<Partial<Waypoint> & { id: number }>) => {
      const index = state.waypoints.findIndex(wp => wp.id === action.payload.id);
      if (index !== -1) {
        const sanitizedPayload = { ...action.payload };
        if (sanitizedPayload.altitude !== undefined) {
          sanitizedPayload.altitude = Number.isFinite(sanitizedPayload.altitude)
            ? Math.max(5, Math.min(500, sanitizedPayload.altitude))
            : state.waypoints[index].altitude;
        }
        if (sanitizedPayload.speed !== undefined) {
          sanitizedPayload.speed = Number.isFinite(sanitizedPayload.speed)
            ? Math.max(1, Math.min(30, sanitizedPayload.speed))
            : state.waypoints[index].speed;
        }
        const updated = { ...state.waypoints[index], ...sanitizedPayload };
        // Re-check geofence if coordinates changed
        if (action.payload.latitude !== undefined || action.payload.longitude !== undefined) {
          updated.isOutOfBounds = !isWithinZoneGeofence(
            updated.latitude,
            updated.longitude,
            state.zoneId,
            state.zoneBounds,
          );
        }
        state.waypoints[index] = updated;
        state.telemetry = recalcTelemetry(state.waypoints);
      }
    },

    /** Select/deselect a waypoint */
    selectWaypoint: (state, action: PayloadAction<number | null>) => {
      state.selectedWaypointId = action.payload;
    },

    /** Clear all waypoints and reset */
    clearWaypoints: (state) => {
      state.waypoints = [];
      state.selectedWaypointId = null;
      state.isDrawingMode = false;
      state.telemetry = recalcTelemetry([]);
      nextWaypointId = 1;
    },

    /** Reorder waypoints (drag in list) */
    reorderWaypoints: (state, action: PayloadAction<{ fromIndex: number; toIndex: number }>) => {
      const { fromIndex, toIndex } = action.payload;
      const [moved] = state.waypoints.splice(fromIndex, 1);
      state.waypoints.splice(toIndex, 0, moved);
      state.waypoints = state.waypoints.map((wp, index) => ({
        ...wp,
        order: index + 1,
      }));
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Toggle drawing mode on/off */
    setDrawingMode: (state, action: PayloadAction<boolean>) => {
      state.isDrawingMode = action.payload;
    },

    /** Update default altitude for new waypoints */
    setDefaultAltitude: (state, action: PayloadAction<number>) => {
      if (!Number.isFinite(action.payload)) return;
      state.defaultAltitude = Math.max(5, Math.min(500, action.payload));
    },

    /** Update default speed for new waypoints */
    setDefaultSpeed: (state, action: PayloadAction<number>) => {
      if (!Number.isFinite(action.payload)) return;
      state.defaultSpeed = Math.max(1, Math.min(30, action.payload));
    },

    /** Batch update altitude for all waypoints */
    setAllAltitude: (state, action: PayloadAction<number>) => {
      if (!Number.isFinite(action.payload)) return;
      const alt = Math.max(5, Math.min(500, action.payload));
      state.waypoints = state.waypoints.map(wp => ({ ...wp, altitude: alt }));
      state.defaultAltitude = alt;
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Batch update speed for all waypoints */
    setAllSpeed: (state, action: PayloadAction<number>) => {
      if (!Number.isFinite(action.payload)) return;
      const spd = Math.max(1, Math.min(30, action.payload));
      state.waypoints = state.waypoints.map(wp => ({ ...wp, speed: spd }));
      state.defaultSpeed = spd;
      state.telemetry = recalcTelemetry(state.waypoints);
    },

    /** Update geofence bounds of a specific zone (resize / move) */
    updateZoneBounds: (
      state,
      action: PayloadAction<{
        zoneId: number;
        minLat: number;
        maxLat: number;
        minLng: number;
        maxLng: number;
      }>,
    ) => {
      const { zoneId, minLat, maxLat, minLng, maxLng } = action.payload;
      const fallback = ZONE_GEOFENCE_BOUNDS[zoneId];
      if (!fallback) return;
      state.zoneBounds[zoneId] = sanitizeZoneBound(
        { minLat, maxLat, minLng, maxLng },
        fallback,
      );
      persistZoneBounds(state.zoneBounds);
      refreshWaypointOutOfBounds(state);
    },

    /** Scale (expand or shrink) a zone around its center by factor (e.g. 1.25 or 0.8) */
    scaleZoneBounds: (
      state,
      action: PayloadAction<{ zoneId: number; factor: number }>,
    ) => {
      const { zoneId, factor } = action.payload;
      if (!Number.isFinite(factor) || factor <= 0) return;
      const fallback = ZONE_GEOFENCE_BOUNDS[zoneId];
      const current = state.zoneBounds[zoneId] ?? fallback;
      if (!fallback || !current) return;

      const centerLat = (current.minLat + current.maxLat) / 2;
      const centerLng = (current.minLng + current.maxLng) / 2;
      const halfLat = ((current.maxLat - current.minLat) / 2) * factor;
      const halfLng = ((current.maxLng - current.minLng) / 2) * factor;

      state.zoneBounds[zoneId] = sanitizeZoneBound(
        {
          minLat: centerLat - halfLat,
          maxLat: centerLat + halfLat,
          minLng: centerLng - halfLng,
          maxLng: centerLng + halfLng,
        },
        fallback,
      );
      persistZoneBounds(state.zoneBounds);
      refreshWaypointOutOfBounds(state);
    },

    /** Reset a zone's geofence bounds back to default */
    resetZoneBounds: (state, action: PayloadAction<number>) => {
      const fallback = ZONE_GEOFENCE_BOUNDS[action.payload];
      if (!fallback) return;
      state.zoneBounds[action.payload] = { ...fallback };
      persistZoneBounds(state.zoneBounds);
      refreshWaypointOutOfBounds(state);
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchZoneBoundsFromBackend.fulfilled, (state, action) => {
      if (!action.payload) return;
      state.zoneBounds = {
        ...state.zoneBounds,
        ...action.payload,
      };
      persistZoneBounds(state.zoneBounds);
      refreshWaypointOutOfBounds(state);
    });
    builder.addCase(saveZoneBoundsToBackend.fulfilled, (state, action) => {
      if (!action.payload) return;
      const zoneId = action.meta.arg;
      state.zoneBounds[zoneId] = action.payload;
      persistZoneBounds(state.zoneBounds);
      refreshWaypointOutOfBounds(state);
    });
  },
});

export const {
  setMissionMetadata,
  loadPresetWaypoints,
  loadRouteForUav,
  addWaypoint,
  insertWaypointAfter,
  removeWaypoint,
  undoLastWaypoint,
  updateWaypoint,
  selectWaypoint,
  clearWaypoints,
  reorderWaypoints,
  setDrawingMode,
  setDefaultAltitude,
  setDefaultSpeed,
  setAllAltitude,
  setAllSpeed,
  updateZoneBounds,
  scaleZoneBounds,
  resetZoneBounds,
} = waypointSlice.actions;

// ==================== Selectors ====================

export const selectWaypoints = (state: { waypoint: WaypointState }) => state.waypoint.waypoints;
export const selectTelemetry = (state: { waypoint: WaypointState }) => state.waypoint.telemetry;
export const selectIsDrawingMode = (state: { waypoint: WaypointState }) => state.waypoint.isDrawingMode;
export const selectSelectedWaypointId = (state: { waypoint: WaypointState }) => state.waypoint.selectedWaypointId;
export const selectDefaultAltitude = (state: { waypoint: WaypointState }) => state.waypoint.defaultAltitude;
export const selectDefaultSpeed = (state: { waypoint: WaypointState }) => state.waypoint.defaultSpeed;
export const selectZoneBounds = (state: { waypoint: WaypointState }) => state.waypoint.zoneBounds;
export const selectHasOutOfBoundsWaypoints = (state: { waypoint: WaypointState }) =>
  state.waypoint.waypoints.some(wp => wp.isOutOfBounds);

/**
 * Generate JSON payload for backend REST API (Dev 2 - Task LTJ-17)
 * POST /api/v1/missions
 */
export const selectMissionPayload = createSelector(
  [
    (state: { waypoint: WaypointState }) => state.waypoint.missionName,
    (state: { waypoint: WaypointState }) => state.waypoint.uavId,
    (state: { waypoint: WaypointState }) => state.waypoint.zoneId,
    selectWaypoints,
    selectTelemetry,
  ],
  (missionName, uavId, zoneId, waypoints, telemetry) => ({
    missionName,
    uavId,
    zoneId,
    waypoints: waypoints.map((wp) => ({
      order: wp.order,
      latitude: wp.latitude,
      longitude: wp.longitude,
      altitude: wp.altitude,
      speed: wp.speed,
      type: wp.type,
    })),
    totalDistanceM: telemetry.totalDistanceM,
    estimatedTimeSeconds: telemetry.estimatedTimeSeconds,
    estimatedBatteryDrain: telemetry.estimatedBatteryDrain,
  }),
);

export default waypointSlice.reducer;

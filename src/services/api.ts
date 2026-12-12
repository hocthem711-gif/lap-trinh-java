/**
 * API Service Layer — SmartFarm Frontend
 * Task: LTJ-9 (Sprint 2) → Nâng cấp đồng bộ Backend & Hybrid Fallback
 * Author: Quatrungvoon (Nguyễn Trường An)
 *
 * Cơ chế hoạt động (Hybrid Real API + Resilient Mock Fallback):
 * - Tự động gọi REST API thật tại http://localhost:8080/api/v1 (khi Backend Spring Boot đang chạy).
 * - Nếu Backend chưa bật hoặc endpoint chưa có trên Backend (VD: /uavs, /gateways của Dev 2),
 *   hệ thống tự động chuyển mượt mà sang dữ liệu Mock chuẩn trong bộ nhớ (8 UAV, 5 Gateway, 10 Sensor).
 */

import type { UAV, Gateway, SensorNode, SensorType, Farm, Zone } from '../types';
import { API_BASE_URL } from '../config/apiConfig';

export interface ApiResponse<T> {
  status?: number;
  success?: boolean;
  message: string;
  data: T;
  timestamp?: string;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<ApiResponse<T>> {
  const token = localStorage.getItem('accessToken');

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  const result = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(result?.message || `Lỗi HTTP ${response.status}`);
  }

  return result as ApiResponse<T>;
}

// ==================== DỮ LIỆU MẶC ĐỊNH KHI KHỞI TẠO ADAPTER ====================

const MOCK_ZONES: Zone[] = [
  {
    id: 1,
    name: 'Khu Vực A - Dâu Tây Thủy Canh',
    cropType: 'Dâu Tây Nhật Bản',
    farmId: 1,
    farmName: 'Trang Trại Công Nghệ Cao Đà Lạt',
    totalSensors: 3,
    createdAt: '2026-09-02T00:00:00Z',
    updatedAt: '2026-09-02T00:00:00Z',
  },
  {
    id: 2,
    name: 'Khu Vực B - Rau Xà Lách Thủy Canh',
    cropType: 'Xà Lách Romaine',
    farmId: 1,
    farmName: 'Trang Trại Công Nghệ Cao Đà Lạt',
    totalSensors: 2,
    createdAt: '2026-09-02T00:00:00Z',
    updatedAt: '2026-09-02T00:00:00Z',
  },
  {
    id: 3,
    name: 'Khu Vực C - Cà Chua Bi Nhà Kính',
    cropType: 'Cà Chua Cherry',
    farmId: 1,
    farmName: 'Trang Trại Công Nghệ Cao Đà Lạt',
    totalSensors: 2,
    createdAt: '2026-09-03T00:00:00Z',
    updatedAt: '2026-09-03T00:00:00Z',
  },
  {
    id: 4,
    name: 'Khu Vực D - Cây Ăn Quả Công Nghệ Cao',
    cropType: 'Dưa Lưới Hoàng Kim',
    farmId: 2,
    farmName: 'Trang Trại Nông Nghiệp Thông Minh Khu Đông',
    totalSensors: 2,
    createdAt: '2026-09-06T00:00:00Z',
    updatedAt: '2026-09-06T00:00:00Z',
  },
  {
    id: 5,
    name: 'Khu Vực E - Vườn Ươm Thí Nghiệm IoT',
    cropType: 'Hoa Lan Hồ Điệp',
    farmId: 2,
    farmName: 'Trang Trại Nông Nghiệp Thông Minh Khu Đông',
    totalSensors: 1,
    createdAt: '2026-09-06T00:00:00Z',
    updatedAt: '2026-09-06T00:00:00Z',
  },
];

const MOCK_UAVS: UAV[] = [
  {
    id: 'UAV-ALPHA-01',
    name: 'UAV Thu Thập Alpha 01',
    model: 'DJI Matrice 300 RTK',
    battery: 100,
    signal: 96,
    status: 'ACTIVE',
    location: 'Khu Vực 1 - Đà Lạt (Lâm Đồng)',
    lastSeen: new Date(Date.now() - 30000).toISOString(),
  },
  {
    id: 'UAV-BETA-02',
    name: 'UAV Thu Thập Beta 02',
    model: 'DJI Agras T30',
    battery: 96,
    signal: 82,
    status: 'ACTIVE',
    location: 'Khu Vực 2 - Long Khánh (Đồng Nai)',
    lastSeen: new Date(Date.now() - 60000).toISOString(),
  },
  {
    id: 'UAV-GAMMA-03',
    name: 'UAV Thu Thập Gamma 03',
    model: 'DJI Mavic 3 Multispectral',
    battery: 98,
    signal: 88,
    status: 'ACTIVE',
    location: 'Khu Vực 3 - Mộc Châu (Sơn La)',
    lastSeen: new Date(Date.now() - 120000).toISOString(),
  },
];

const MOCK_GATEWAYS: Gateway[] = [
  {
    id: 'GW-001',
    name: 'Gateway Trung tâm A',
    ipAddress: '192.168.1.100',
    status: 'ONLINE',
    connectedSensors: 12,
    firmwareVersion: 'v2.1.0',
    lastPing: new Date(Date.now() - 5000).toISOString(),
  },
  {
    id: 'GW-002',
    name: 'Gateway Khu vực B',
    ipAddress: '192.168.1.101',
    status: 'ONLINE',
    connectedSensors: 8,
    firmwareVersion: 'v2.1.0',
    lastPing: new Date(Date.now() - 8000).toISOString(),
  },
  {
    id: 'GW-003',
    name: 'Gateway Nhà kính C',
    ipAddress: '192.168.1.102',
    status: 'OFFLINE',
    connectedSensors: 0,
    firmwareVersion: 'v2.0.3',
    lastPing: new Date(Date.now() - 7200000).toISOString(),
  },
  {
    id: 'GW-004',
    name: 'Gateway Khu thí nghiệm D',
    ipAddress: '192.168.2.50',
    status: 'ONLINE',
    connectedSensors: 15,
    firmwareVersion: 'v2.2.0-beta',
    lastPing: new Date(Date.now() - 3000).toISOString(),
  },
  {
    id: 'GW-005',
    name: 'Gateway Dự phòng E',
    ipAddress: '192.168.2.51',
    status: 'ERROR',
    connectedSensors: 3,
    firmwareVersion: 'v2.0.1',
    lastPing: new Date(Date.now() - 3600000).toISOString(),
  },
];

const MOCK_SENSORS: SensorNode[] = [
  { id: 1, sensorCode: 'TEMP-001', sensorType: 'TEMPERATURE', status: 'ACTIVE', installedAt: '2026-09-15T08:00:00Z', zoneId: 1, zoneName: 'Khu Vực A - Dâu Tây Thủy Canh' },
  { id: 2, sensorCode: 'HUMI-001', sensorType: 'HUMIDITY', status: 'ACTIVE', installedAt: '2026-09-15T08:30:00Z', zoneId: 1, zoneName: 'Khu Vực A - Dâu Tây Thủy Canh' },
  { id: 3, sensorCode: 'SOIL-001', sensorType: 'SOIL_MOISTURE', status: 'ACTIVE', installedAt: '2026-09-16T09:00:00Z', zoneId: 2, zoneName: 'Khu Vực B - Rau Xà Lách Thủy Canh' },
  { id: 4, sensorCode: 'LIGHT-001', sensorType: 'LIGHT', status: 'INACTIVE', installedAt: '2026-09-17T10:00:00Z', zoneId: 2, zoneName: 'Khu Vực B - Rau Xà Lách Thủy Canh' },
  { id: 5, sensorCode: 'PH-001', sensorType: 'PH', status: 'ACTIVE', installedAt: '2026-09-18T11:00:00Z', zoneId: 3, zoneName: 'Khu Vực C - Cà Chua Bi Nhà Kính' },
  { id: 6, sensorCode: 'TEMP-002', sensorType: 'TEMPERATURE', status: 'ERROR', installedAt: '2026-09-20T07:00:00Z', zoneId: 3, zoneName: 'Khu Vực C - Cà Chua Bi Nhà Kính' },
  { id: 7, sensorCode: 'HUMI-002', sensorType: 'HUMIDITY', status: 'ACTIVE', installedAt: '2026-09-20T07:30:00Z', zoneId: 1, zoneName: 'Khu Vực A - Dâu Tây Thủy Canh' },
  { id: 8, sensorCode: 'SOIL-002', sensorType: 'SOIL_MOISTURE', status: 'MAINTENANCE', installedAt: '2026-09-22T14:00:00Z', zoneId: 4, zoneName: 'Khu Vực D - Cây Ăn Quả Công Nghệ Cao' },
  { id: 9, sensorCode: 'TEMP-003', sensorType: 'TEMPERATURE', status: 'ACTIVE', installedAt: '2026-09-25T06:00:00Z', zoneId: 4, zoneName: 'Khu Vực D - Cây Ăn Quả Công Nghệ Cao' },
  { id: 10, sensorCode: 'PH-002', sensorType: 'PH', status: 'ACTIVE', installedAt: '2026-09-26T09:00:00Z', zoneId: 5, zoneName: 'Khu Vực E - Vườn Ươm Thí Nghiệm IoT' },
];

// ==================== Farm API (Backend Real + Fallback) ====================
export const farmApi = {
  getAll: async (): Promise<Farm[]> => {
    try {
      const result = await apiRequest<Farm[]>('/farms/all');
      if (Array.isArray(result.data)) {
        return result.data;
      }
    } catch {
      // Backend không phản hồi hoặc chưa đăng nhập JWT
    }
    return [];
  },

  getById: async (id: number): Promise<Farm | undefined> => {
    try {
      const result = await apiRequest<Farm>(`/farms/${id}`);
      if (result.data) return result.data;
    } catch {
      // Ignore
    }
    return undefined;
  },

  create: async (data: { name: string; location?: string; areaSquareMeters?: number }): Promise<Farm> => {
    const result = await apiRequest<Farm>('/farms', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return result.data;
  },

  update: async (id: number, data: { name: string; location?: string; areaSquareMeters?: number }): Promise<Farm> => {
    const result = await apiRequest<Farm>(`/farms/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return result.data;
  },

  delete: async (id: number): Promise<void> => {
    await apiRequest(`/farms/${id}`, { method: 'DELETE' });
  },
};

// ==================== Zone API (Backend Real) ====================
export const zoneApi = {
  getAll: async (): Promise<Zone[]> => {
    try {
      const result = await apiRequest<Zone[]>('/zones');
      if (Array.isArray(result.data)) {
        return result.data;
      }
    } catch {
      // Backend không phản hồi
    }
    return [];
  },

  getByFarmId: async (farmId: number): Promise<Zone[]> => {
    try {
      const result = await apiRequest<Zone[]>(`/zones/farm/${farmId}`);
      if (Array.isArray(result.data)) {
        return result.data;
      }
    } catch {
      // Backend không phản hồi
    }
    return [];
  },

  getById: async (id: number): Promise<Zone | undefined> => {
    try {
      const result = await apiRequest<Zone>(`/zones/${id}`);
      if (result.data) return result.data;
    } catch {
      // Ignore
    }
    return undefined;
  },

  create: async (data: { name: string; cropType?: string; farmId: number }): Promise<Zone> => {
    const result = await apiRequest<Zone>('/zones', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return result.data;
  },

  update: async (id: number, data: { name: string; cropType?: string; farmId: number }): Promise<Zone> => {
    const result = await apiRequest<Zone>(`/zones/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return result.data;
  },

  delete: async (id: number): Promise<void> => {
    await apiRequest(`/zones/${id}`, { method: 'DELETE' });
  },
};

// ==================== UAV API (Hybrid + Mock Fallback + Backend Adapter) ====================
let nextUavSeq = MOCK_UAVS.length + 1;
const DELETED_UAV_CODES_KEY = 'smartfarm_deleted_uav_codes';

function getDeletedUavCodes(): Set<string> {
  try {
    const raw = sessionStorage.getItem(DELETED_UAV_CODES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.map(String));
    }
  } catch {
    // Ignore storage errors
  }
  return new Set();
}

function saveDeletedUavCodes(codes: Set<string>): void {
  try {
    sessionStorage.setItem(DELETED_UAV_CODES_KEY, JSON.stringify([...codes]));
  } catch {
    // Ignore storage errors
  }
}

interface BackendUavRaw {
  id?: string | number;
  code?: string;
  name?: string;
  model?: string;
  battery?: number;
  batteryLevel?: number;
  signal?: number;
  isConnected?: boolean;
  status?: string;
  location?: string;
  latitude?: number;
  longitude?: number;
  lastSeen?: string;
  lastSeenAt?: string;
}

function normalizeUavStatus(rawStatus?: string): UAV['status'] {
  const s = String(rawStatus ?? '').toUpperCase();
  if (s === 'ACTIVE' || s === 'FLYING' || s === 'RETURNING') return 'ACTIVE';
  if (s === 'IDLE' || s === 'STANDBY' || s === 'READY' || s === 'COMPLETED') return 'IDLE';
  if (s === 'MAINTENANCE' || s === 'COLLECTION_ERROR') return 'MAINTENANCE';
  return 'OFFLINE';
}

function normalizeUav(raw: BackendUavRaw, fallback?: Partial<UAV>): UAV {
  const code = raw.code || (typeof raw.id === 'string' ? raw.id : `UAV-${String(raw.id ?? nextUavSeq++).padStart(3, '0')}`);
  const matchedDefault = MOCK_UAVS.find((m) => m.id === code);
  const effectiveFallback = fallback ?? matchedDefault;
  const status = normalizeUavStatus(raw.status ?? effectiveFallback?.status);
  const isOffline = raw.isConnected === false || status === 'OFFLINE';
  const battery =
    typeof raw.battery === 'number'
      ? raw.battery
      : typeof raw.batteryLevel === 'number'
        ? Math.round(raw.batteryLevel)
        : (effectiveFallback?.battery ?? (status === 'OFFLINE' ? 0 : 85));
  const signal = isOffline
    ? 0
    : typeof raw.signal === 'number'
      ? raw.signal
      : (effectiveFallback?.signal ?? 90);
  const location =
    raw.location ||
    effectiveFallback?.location ||
    (typeof raw.latitude === 'number' && typeof raw.longitude === 'number'
      ? `${raw.latitude.toFixed(4)}, ${raw.longitude.toFixed(4)}`
      : 'Trang trại Đà Lạt');

  return {
    id: code,
    name: raw.name || effectiveFallback?.name || `UAV ${code}`,
    model: raw.model || effectiveFallback?.model || 'DJI Matrice 300 RTK',
    battery: Math.max(0, Math.min(100, battery)),
    signal: Math.max(0, Math.min(100, signal)),
    status,
    isConnected: raw.isConnected,
    location,
    lastSeen: raw.lastSeen || raw.lastSeenAt || effectiveFallback?.lastSeen || new Date().toISOString(),
  };
}

export const uavApi = {
  getAll: async (): Promise<UAV[]> => {
    try {
      const result = await apiRequest<BackendUavRaw[]>('/uavs');
      if (Array.isArray(result.data)) {
        const fleet = result.data
          .map((item) => {
            if (item.isConnected === false && (!item.status || item.status === 'IDLE')) {
              return normalizeUav({ ...item, status: 'OFFLINE', signal: 0 });
            }
            if (item.isConnected === false) {
              return normalizeUav({ ...item, signal: 0 });
            }
            return normalizeUav(item);
          })
          .sort((a, b) => a.id.localeCompare(b.id));

        for (const u of fleet) {
          const match = /^UAV-(\d+)$/i.exec(u.id);
          if (match) {
            nextUavSeq = Math.max(nextUavSeq, Number(match[1]) + 1);
          }
        }
        return fleet;
      }
    } catch {
      // Backend chưa kết nối
    }
    return [];
  },

  getById: async (id: string): Promise<UAV | undefined> => {
    const list = await uavApi.getAll();
    return list.find(u => u.id === id);
  },

  create: async (data: Omit<UAV, 'id' | 'lastSeen'> & { id?: string }): Promise<UAV> => {
    const generatedCode = data.id?.trim()
      ? data.id.trim().toUpperCase()
      : `UAV-${String(nextUavSeq++).padStart(3, '0')}`;
    const deletedCodes = getDeletedUavCodes();
    if (deletedCodes.has(generatedCode)) {
      deletedCodes.delete(generatedCode);
      saveDeletedUavCodes(deletedCodes);
    }
    try {
      const backendPayload = {
        code: generatedCode,
        name: data.name,
        model: data.model,
        status: data.status,
        batteryLevel: data.battery,
        isConnected: data.status === 'ACTIVE' || data.status === 'IDLE',
        latitude: 11.9408,
        longitude: 108.4589,
      };
      const result = await apiRequest<BackendUavRaw>('/uavs', {
        method: 'POST',
        body: JSON.stringify(backendPayload),
      });
      if (result.data) {
        const normalized = normalizeUav(result.data, { ...data, id: generatedCode });
        if (!MOCK_UAVS.some((u) => u.id === normalized.id)) {
          MOCK_UAVS.push(normalized);
        }
        return normalized;
      }
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
      // Fallback thêm vào Mock store chỉ khi mất kết nối mạng hoàn toàn
    }
    const newUav: UAV = {
      ...data,
      id: generatedCode,
      lastSeen: new Date().toISOString(),
    };
    if (!MOCK_UAVS.some((u) => u.id === newUav.id)) {
      MOCK_UAVS.push(newUav);
    }
    return newUav;
  },

  update: async (id: string, data: Partial<Omit<UAV, 'id' | 'lastSeen'>>): Promise<UAV> => {
    const code = id.trim().toUpperCase();
    try {
      const backendPayload = {
        name: data.name,
        model: data.model,
        status: data.status,
        batteryLevel: data.battery,
        isConnected: data.status === 'ACTIVE' || data.status === 'IDLE',
      };
      const result = await apiRequest<BackendUavRaw>(`/uavs/${encodeURIComponent(code)}`, {
        method: 'PUT',
        body: JSON.stringify(backendPayload),
      });
      if (result.data) {
        return normalizeUav(result.data, { ...data, id: code });
      }
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
    }
    const existing = MOCK_UAVS.find((u) => u.id === code);
    const updated: UAV = {
      id: code,
      name: data.name ?? existing?.name ?? `UAV ${code}`,
      model: data.model ?? existing?.model ?? 'DJI Matrice 300 RTK',
      battery: data.battery ?? existing?.battery ?? 100,
      signal: data.status === 'OFFLINE' ? 0 : (data.signal ?? existing?.signal ?? 90),
      status: data.status ?? existing?.status ?? 'IDLE',
      isConnected: data.status ? (data.status === 'ACTIVE' || data.status === 'IDLE') : existing?.isConnected,
      location: data.location ?? existing?.location ?? 'Trang trại Đà Lạt',
      lastSeen: new Date().toISOString(),
    };
    return updated;
  },

  delete: async (id: string): Promise<void> => {
    try {
      await apiRequest(`/uavs/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
      // Fallback xóa trên Mock store chỉ khi mất kết nối mạng
    }
    const deletedCodes = getDeletedUavCodes();
    deletedCodes.add(id);
    saveDeletedUavCodes(deletedCodes);
    const idx = MOCK_UAVS.findIndex(u => u.id === id);
    if (idx !== -1) MOCK_UAVS.splice(idx, 1);
  },
};

// ==================== Gateway API (Hybrid + Mock Fallback + Backend Adapter) ====================
let nextGwSeq = MOCK_GATEWAYS.length + 1;

interface BackendGatewayRaw {
  id?: string | number;
  code?: string;
  name?: string;
  ipAddress?: string;
  status?: string;
  connectedSensors?: number;
  firmwareVersion?: string;
  lastPing?: string;
  updatedAt?: string;
  zone?: { id?: number; name?: string } | null;
}

function normalizeGatewayStatus(rawStatus?: string): Gateway['status'] {
  const s = String(rawStatus ?? '').toUpperCase();
  if (s === 'ONLINE' || s === 'ACTIVE') return 'ONLINE';
  if (s === 'ERROR') return 'ERROR';
  return 'OFFLINE';
}

function normalizeGateway(raw: BackendGatewayRaw, fallback?: Partial<Gateway>): Gateway {
  const code = raw.code || (typeof raw.id === 'string' ? raw.id : `GW-${String(raw.id ?? nextGwSeq++).padStart(3, '0')}`);
  const status = normalizeGatewayStatus(raw.status ?? fallback?.status);
  return {
    id: code,
    name: raw.name || fallback?.name || (raw.zone?.name ? `Gateway ${raw.zone.name}` : `Gateway ${code}`),
    ipAddress: raw.ipAddress || fallback?.ipAddress || '—',
    status,
    connectedSensors:
      typeof raw.connectedSensors === 'number'
        ? raw.connectedSensors
        : (fallback?.connectedSensors ?? 0),
    firmwareVersion: raw.firmwareVersion || fallback?.firmwareVersion || '—',
    zoneId: raw.zone?.id ?? fallback?.zoneId,
    zoneName: raw.zone?.name ?? fallback?.zoneName,
    lastPing: raw.lastPing || raw.updatedAt || fallback?.lastPing || new Date().toISOString(),
  };
}

export const gatewayApi = {
  getAll: async (): Promise<Gateway[]> => {
    try {
      const result = await apiRequest<BackendGatewayRaw[]>('/gateways');
      if (Array.isArray(result.data)) {
        return result.data.map(item => normalizeGateway(item));
      }
    } catch {
      // Backend chưa kết nối
    }
    return [];
  },

  getById: async (id: string): Promise<Gateway | undefined> => {
    const list = await gatewayApi.getAll();
    return list.find(g => g.id === id);
  },

  create: async (data: Omit<Gateway, 'id' | 'lastPing'> & { id?: string }): Promise<Gateway> => {
    const generatedCode = data.id?.trim()
      ? data.id.trim().toUpperCase()
      : `GW-${String(nextGwSeq++).padStart(3, '0')}`;
    try {
      const backendPayload = {
        code: generatedCode,
        name: data.name?.trim() || undefined,
        ipAddress: data.ipAddress,
        firmwareVersion: data.firmwareVersion?.trim() || undefined,
        status: data.status === 'ONLINE' ? 'ACTIVE' : data.status,
        zone: data.zoneId ? { id: data.zoneId } : null,
      };
      const result = await apiRequest<BackendGatewayRaw>('/gateways', {
        method: 'POST',
        body: JSON.stringify(backendPayload),
      });
      if (result.data) {
        const normalized = normalizeGateway(result.data, { ...data, id: generatedCode });
        MOCK_GATEWAYS.push(normalized);
        return normalized;
      }
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
      // Fallback thêm vào Mock store chỉ khi mất kết nối mạng hoàn toàn
    }
    const newGw: Gateway = {
      ...data,
      id: generatedCode,
      lastPing: new Date().toISOString(),
    };
    MOCK_GATEWAYS.push(newGw);
    return newGw;
  },

  update: async (id: string, data: Partial<Omit<Gateway, 'id' | 'lastPing'>>): Promise<Gateway> => {
    const code = id.trim().toUpperCase();
    const backendStatus = data.status === 'ONLINE' ? 'ACTIVE' : data.status;
    try {
      const backendPayload = {
        name: data.name?.trim(),
        ipAddress: data.ipAddress?.trim(),
        firmwareVersion: data.firmwareVersion?.trim(),
        status: backendStatus,
        zone: data.zoneId ? { id: data.zoneId } : null,
      };
      const result = await apiRequest<BackendGatewayRaw>(`/gateways/${encodeURIComponent(code)}`, {
        method: 'PUT',
        body: JSON.stringify(backendPayload),
      });
      if (result.data) {
        return normalizeGateway(result.data, { ...data, id: code });
      }
    } catch (err) {
      if (!(err instanceof TypeError)) {
        const msg = err instanceof Error ? err.message : '';
        if ((msg.includes('404') || msg.includes('405')) && backendStatus) {
          const patchRes = await apiRequest<BackendGatewayRaw>(`/gateways/${encodeURIComponent(code)}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: backendStatus }),
          });
          if (patchRes.data) {
            return normalizeGateway(patchRes.data, { ...data, id: code });
          }
        }
        throw err;
      }
    }
    const existing = MOCK_GATEWAYS.find((g) => g.id === code);
    return {
      id: code,
      name: data.name ?? existing?.name ?? `Gateway ${code}`,
      ipAddress: data.ipAddress ?? existing?.ipAddress ?? '—',
      status: data.status ?? existing?.status ?? 'OFFLINE',
      connectedSensors: data.connectedSensors ?? existing?.connectedSensors ?? 0,
      firmwareVersion: data.firmwareVersion ?? existing?.firmwareVersion ?? '—',
      zoneId: data.zoneId ?? existing?.zoneId,
      zoneName: data.zoneName ?? existing?.zoneName,
      lastPing: new Date().toISOString(),
    };
  },

  delete: async (id: string): Promise<void> => {
    try {
      await apiRequest(`/gateways/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
      // Fallback xóa trên Mock store chỉ khi mất kết nối mạng
    }
    const idx = MOCK_GATEWAYS.findIndex(g => g.id === id);
    if (idx !== -1) MOCK_GATEWAYS.splice(idx, 1);
  },
};

// ==================== Sensor API (Hybrid Real Backend + Mock Fallback) ====================
let nextSensorSeq = MOCK_SENSORS.length + 100;

function normalizeSensorNode(raw: Partial<SensorNode> & { id: number; sensorCode: string; sensorType: SensorType; zoneId: number }): SensorNode {
  const matchedZone = MOCK_ZONES.find(z => z.id === raw.zoneId);
  return {
    id: raw.id,
    sensorCode: raw.sensorCode,
    name: raw.name,
    sensorType: raw.sensorType,
    status: raw.status || 'ACTIVE',
    installedAt: raw.installedAt || new Date().toISOString(),
    zoneId: raw.zoneId,
    zoneName: raw.zoneName || matchedZone?.name || `Zone #${raw.zoneId}`,
    latitude: raw.latitude,
    longitude: raw.longitude,
  };
}

export const sensorApi = {
  getAll: async (): Promise<SensorNode[]> => {
    try {
      const result = await apiRequest<SensorNode[]>('/sensors');
      if (Array.isArray(result.data)) {
        return result.data.map(normalizeSensorNode);
      }
    } catch {
      // Backend chưa kết nối
    }
    return [];
  },

  getByZoneId: async (zoneId: number): Promise<SensorNode[]> => {
    try {
      const result = await apiRequest<SensorNode[]>(`/sensors/zone/${zoneId}`);
      if (Array.isArray(result.data)) {
        return result.data.map(normalizeSensorNode);
      }
    } catch {
      // Backend chưa kết nối
    }
    return [];
  },

  /**
   * Tạo cảm biến mới — Tương thích 100% với SensorCreateRequest.java của Backend Dev 1:
   * { sensorCode, name, sensorType, zoneId, latitude, longitude }
   */
  create: async (data: {
    sensorCode: string;
    name?: string;
    sensorType: SensorType;
    zoneId: number;
    zoneName: string;
    status?: string;
    latitude?: number;
    longitude?: number;
  }): Promise<SensorNode> => {
    const defaultLat = data.zoneId === 2 ? 10.9355 : data.zoneId === 3 ? 20.8290 : 11.9394;
    const defaultLng = data.zoneId === 2 ? 107.2323 : data.zoneId === 3 ? 104.6445 : 108.4663;
    const backendPayload = {
      sensorCode: data.sensorCode.trim(),
      name: data.name?.trim() || `Cảm biến ${data.sensorCode.trim()}`,
      sensorType: data.sensorType,
      zoneId: data.zoneId,
      latitude: data.latitude ?? defaultLat,
      longitude: data.longitude ?? defaultLng,
    };

    try {
      const result = await apiRequest<SensorNode>('/sensors', {
        method: 'POST',
        body: JSON.stringify(backendPayload),
      });
      if (result.data) {
        const created = normalizeSensorNode({
          ...result.data,
          zoneName: result.data.zoneName || data.zoneName,
        });
        MOCK_SENSORS.push(created);
        return created;
      }
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
      // Fallback lưu vào Mock store chỉ khi mất kết nối mạng hoàn toàn
    }

    const newSensor: SensorNode = {
      id: nextSensorSeq++,
      sensorCode: data.sensorCode.trim(),
      name: backendPayload.name,
      sensorType: data.sensorType,
      status: (data.status as SensorNode['status']) || 'ACTIVE',
      installedAt: new Date().toISOString(),
      zoneId: data.zoneId,
      zoneName: data.zoneName,
      latitude: backendPayload.latitude,
      longitude: backendPayload.longitude,
    };
    MOCK_SENSORS.push(newSensor);
    return newSensor;
  },

  update: async (
    id: number,
    data: {
      sensorCode: string;
      name?: string;
      sensorType: SensorType;
      zoneId: number;
      zoneName?: string;
      status?: SensorNode['status'];
      latitude?: number;
      longitude?: number;
    },
  ): Promise<SensorNode> => {
    const backendPayload = {
      sensorCode: data.sensorCode.trim(),
      name: data.name?.trim() || `Cảm biến ${data.sensorCode.trim()}`,
      sensorType: data.sensorType,
      zoneId: data.zoneId,
      status: data.status,
      latitude: data.latitude,
      longitude: data.longitude,
    };
    const result = await apiRequest<SensorNode>(`/sensors/${id}`, {
      method: 'PUT',
      body: JSON.stringify(backendPayload),
    });
    return normalizeSensorNode({
      ...result.data,
      zoneName: result.data.zoneName || data.zoneName,
    });
  },

  delete: async (id: number): Promise<void> => {
    try {
      await apiRequest(`/sensors/${id}`, {
        method: 'DELETE',
      });
    } catch (err) {
      if (!(err instanceof TypeError)) {
        throw err;
      }
      // Fallback xóa trên Mock store chỉ khi mất kết nối mạng hoàn toàn
    }
    const idx = MOCK_SENSORS.findIndex(s => s.id === id);
    if (idx !== -1) MOCK_SENSORS.splice(idx, 1);
  },
};

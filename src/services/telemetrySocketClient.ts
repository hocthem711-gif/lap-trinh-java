// Dev 3 - Sprint 7 - Task LTJ-33: WebSocket / SSE Client nhận Telemetry UAV thời gian thực

export interface LiveUavTelemetryEvent {
  missionId?: number;
  uavId: string;
  latitude: number;
  longitude: number;
  altitudeM: number;
  speedMs: number;
  batteryPercent: number;
  headingDeg: number;
  progressPercent?: number;
  currentWaypointOrder?: number;
  completedWaypoints?: number;
  totalWaypoints?: number;
  status?: string;
  timestamp?: number;
}

export interface LiveSensorPacketEvent {
  missionId?: number;
  uavId?: string;
  sensorCode: string;
  stationCode: string;
  zoneId?: number;
  sensorType?: string;
  value?: number;
  unit?: string;
  recordedAt?: string;
  receivedAt?: string;
  timestamp?: number;
  temperature?: number;
  humidity?: number;
  soilMoisture?: number;
  light?: number;
  ph?: number;
  batteryLevel?: number;
  status?: string;
  sensorLat?: number;
  sensorLng?: number;
  fromDirectSensor?: boolean;
}

type TelemetryCallback = (data: LiveUavTelemetryEvent) => void;
type SensorPacketCallback = (data: LiveSensorPacketEvent) => void;
type AlertSignalCallback = () => void;

const SSE_URL = 'http://localhost:8080/api/v1/realtime/stream';

function extractStationCode(sensorCode: string): string {
  return sensorCode
    .trim()
    .toUpperCase()
    .replace(/-(TEMP|HUM|SOIL|LIGHT|PH|WATER)$/i, '');
}

function resolveFrontendUavId(rawUavId?: string, missionName?: string): string {
  const id = (rawUavId || '').trim().toUpperCase();
  if (id === 'UAV-ALPHA-01' || id === 'UAV-001' || id === 'UAV-004') {
    return 'UAV-ALPHA-01';
  }
  if (id === 'UAV-BETA-02' || id === 'UAV-002') {
    return 'UAV-BETA-02';
  }
  if (id === 'UAV-GAMMA-03' || id === 'UAV-003') {
    return 'UAV-GAMMA-03';
  }
  if (id) {
    return id;
  }
  const upperMission = (missionName || '').toUpperCase();
  if (upperMission.includes('UAV-002') || upperMission.includes('DONGNAI')) {
    return 'UAV-BETA-02';
  }
  if (upperMission.includes('UAV-003') || upperMission.includes('SONLA')) {
    return 'UAV-GAMMA-03';
  }
  return 'UAV-ALPHA-01';
}

class TelemetrySocketClient {
  private eventSource: EventSource | null = null;
  private listeners: TelemetryCallback[] = [];
  private sensorPacketListeners: SensorPacketCallback[] = [];
  private alertListeners: AlertSignalCallback[] = [];

  // Mở kết nối SSE / WebSocket tới Backend (LTJ-31 & LTJ-32)
  connect() {
    if (this.eventSource) return;

    try {
      this.eventSource = new EventSource(SSE_URL);

      this.eventSource.addEventListener('telemetry', (event: MessageEvent) => {
        try {
          const raw = JSON.parse(event.data);
          const isSensorCollectionEvent =
            raw.eventType === 'UAV_SENSOR_COLLECTED' &&
            (typeof raw.sensorCode === 'string' || typeof raw.deviceId === 'string');
          const isDirectSensorTelemetry =
            !isSensorCollectionEvent &&
            typeof raw.sensorCode === 'string' &&
            raw.uavId === undefined &&
            raw.uavCode === undefined &&
            (typeof raw.temperature === 'number' ||
              typeof raw.humidity === 'number' ||
              typeof raw.soilMoisture === 'number' ||
              typeof raw.light === 'number' ||
              typeof raw.ph === 'number' ||
              typeof raw.value === 'number');

          if (isSensorCollectionEvent || isDirectSensorTelemetry) {
            const rawCode = String(raw.sensorCode || raw.deviceId).trim().toUpperCase();
            const packet: LiveSensorPacketEvent = {
              missionId: typeof raw.missionId === 'number' ? raw.missionId : undefined,
              uavId: raw.uavId ? resolveFrontendUavId(raw.uavId) : undefined,
              sensorCode: rawCode,
              stationCode: extractStationCode(rawCode),
              zoneId: typeof raw.zoneId === 'number' ? raw.zoneId : undefined,
              sensorType: typeof raw.sensorType === 'string' ? raw.sensorType : undefined,
              value: typeof raw.value === 'number' ? raw.value : undefined,
              unit: typeof raw.unit === 'string' ? raw.unit : undefined,
              recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : undefined,
              receivedAt:
                typeof raw.receivedAt === 'string'
                  ? raw.receivedAt
                  : typeof raw.recordedAt === 'string'
                    ? raw.recordedAt
                    : undefined,
              timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : undefined,
              temperature: typeof raw.temperature === 'number' ? raw.temperature : undefined,
              humidity: typeof raw.humidity === 'number' ? raw.humidity : undefined,
              soilMoisture: typeof raw.soilMoisture === 'number' ? raw.soilMoisture : undefined,
              light: typeof raw.light === 'number' ? raw.light : undefined,
              ph: typeof raw.ph === 'number' ? raw.ph : undefined,
              batteryLevel: typeof raw.batteryLevel === 'number' ? raw.batteryLevel : undefined,
              status: typeof raw.status === 'string' ? raw.status : undefined,
              sensorLat: typeof raw.sensorLat === 'number' ? raw.sensorLat : undefined,
              sensorLng: typeof raw.sensorLng === 'number' ? raw.sensorLng : undefined,
              fromDirectSensor: isDirectSensorTelemetry,
            };
            this.sensorPacketListeners.forEach((cb) => cb(packet));
          } else if (typeof raw.latitude === 'number' && typeof raw.longitude === 'number') {
            const payload: LiveUavTelemetryEvent = {
              missionId: typeof raw.missionId === 'number' ? raw.missionId : undefined,
              uavId: resolveFrontendUavId(raw.uavId || raw.uavCode, raw.missionName),
              latitude: raw.latitude,
              longitude: raw.longitude,
              altitudeM: raw.altitudeM ?? raw.altitude ?? 48,
              speedMs: raw.speedMs ?? raw.speed ?? 8.5,
              batteryPercent: raw.batteryPercent ?? raw.battery ?? 85,
              headingDeg: raw.headingDeg ?? 58,
              progressPercent: raw.progressPercent,
              currentWaypointOrder: raw.currentWaypointOrder ?? raw.waypointIndex,
              completedWaypoints: raw.completedWaypoints,
              totalWaypoints: raw.totalWaypoints,
              status: raw.status ?? raw.flightStatus,
              timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : undefined,
            };
            this.listeners.forEach((cb) => cb(payload));
          }
        } catch {
          // Bỏ qua nếu gói tin không đúng định dạng JSON
        }
      });

      this.eventSource.addEventListener('alert', () => {
        this.alertListeners.forEach((cb) => cb());
      });

      this.eventSource.onerror = () => {
        this.eventSource?.close();
        this.eventSource = null;
      };
    } catch {
      // Nếu Backend chưa bật thì dùng dữ liệu mô phỏng trên Redux
    }
  }

  // Đăng ký hàm lắng nghe tọa độ UAV mới
  subscribeTelemetry(callback: TelemetryCallback) {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter((cb) => cb !== callback);
    };
  }

  // Đăng ký lắng nghe gói tin cảm biến mới qua SSE
  subscribeSensorPacket(callback: SensorPacketCallback) {
    this.sensorPacketListeners.push(callback);
    return () => {
      this.sensorPacketListeners = this.sensorPacketListeners.filter((cb) => cb !== callback);
    };
  }

  // Đăng ký lắng nghe tín hiệu Cảnh báo Đỏ mới từ Backend
  subscribeAlerts(callback: AlertSignalCallback) {
    this.alertListeners.push(callback);
    return () => {
      this.alertListeners = this.alertListeners.filter((cb) => cb !== callback);
    };
  }
}

export const telemetrySocketClient = new TelemetrySocketClient();

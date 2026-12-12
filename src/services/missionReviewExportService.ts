// ============================================================================
// SPRINT 8 - LTJ-39: DỊCH VỤ XUẤT BÁO CÁO EXCEL (F11) & REVIEW MISSION (F17)
// Dev 4: Nguyễn Trường An (Quatrungvoon)
// ============================================================================

import { apiRequest } from './api';
import {
  EXPORT_DATASET_CATALOG,
  MISSION_REVIEW_DECISION_META,
  type ExcelExportFilterConfig,
  type ExportColumnDefinition,
  type ExportDatasetType,
  type ExportExecutionHistoryItem,
  type MissionQualityGrade,
  type MissionReviewRecord,
  type MissionReviewRubricScores,
  type NormalizedExportRow,
  type SubmitMissionReviewPayload,
} from '../types/missionReviewExport';
import { fetchFlightSessions, fetchMissionNotes } from './flightMonitorService';
import { alertApi } from './alertService';
import { fetchUavSyncHistory } from './analyticsService';
import {
  generateInitialSensors,
  IOT_VALLEY_SENSOR_COORDS,
  isDaylightMonitoringHour,
} from './realtimeStream';
import { DEFAULT_THRESHOLDS, type RealtimeSensorNode } from '../types/realtime';
import type {
  FlightReceivedPacketEntry,
  FlightWaypointNode,
  MissionNote,
  UavFlightSession,
} from '../types/flightMonitor';
import { API_BASE_URL } from '../config/apiConfig';

const STORAGE_KEY_MISSION_REVIEWS = 'smartfarm_mission_reviews_v1';
const STORAGE_KEY_EXPORT_HISTORY = 'smartfarm_excel_export_history_v1';

/**
 * Định dạng mốc thời gian sang chuẩn Giờ Địa Phương Việt Nam (YYYY-MM-DD HH:mm:ss).
 * Khắc phục lỗi toISOString() bị lệch lùi 7 tiếng về múi giờ UTC (VD: 21:00 -> 14:00).
 */
function formatLocalDateTimeStr(input?: string | Date | null, fallbackOffsetSec = 0): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const formatObj = (d: Date) =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
      d.getMinutes()
    )}:${pad(d.getSeconds())}`;

  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return formatObj(new Date(input.getTime() + fallbackOffsetSec * 1000));
  }

  if (typeof input === 'string' && input.trim().length > 0) {
    const raw = input.trim();
    // Dạng "HH:mm:ss" (VD: wp.reachedAt = "21:04:18")
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
      const now = new Date();
      const timeFull = raw.length === 5 ? `${raw}:00` : raw;
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${timeFull}`;
    }
    // Backend Spring Boot LocalDateTime không có 'Z' hay offset (VD: "2026-11-27T21:06:28.515") -> đã là giờ VN!
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(raw) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(raw)) {
      return raw.replace('T', ' ').slice(0, 19);
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return formatObj(new Date(parsed.getTime() + fallbackOffsetSec * 1000));
    }
  }

  return formatObj(new Date(Date.now() + fallbackOffsetSec * 1000));
}

// ============================================================================
// 1. CÔNG THỨC TOÁN HỌC: HAVERSINE GPS DRIFT & CHẤM ĐIỂM NGHIỆM THU MISSION
// ============================================================================

/**
 * Tính khoảng cách trắc địa Haversine giữa 2 tọa độ GPS (đơn vị: mét)
 * Dùng để tính sai số lệch quỹ đạo Waypoint (GPS Drift Δd) và quãng đường bay
 */
export function calculateHaversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000; // Bán kính Trái Đất (m)
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const rawA =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  // Kẹp a vào [0, 1]: sai số dấu phẩy động có thể làm a > 1 => Math.sqrt(1 - a) = NaN
  const a = Math.min(1, Math.max(0, rawA));
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const distance = R * c;
  return Number.isFinite(distance) ? Number(distance.toFixed(2)) : 0;
}

/**
 * Công thức chấm điểm chất lượng tổng hợp của nhiệm vụ bay (Overall Mission Score 0 - 100):
 * S = clamp(0.28*PathAcc + 0.25*DataComp + 0.18*BatEff + 0.15*CommLink + 0.14*Safety - 4*ErrorWP)
 */
export function calculateOverallMissionScore(
  rubric: MissionReviewRubricScores,
  errorWaypoints: number = 0
): number {
  const weighted =
    0.28 * rubric.flightPathAccuracy +
    0.25 * rubric.sensorDataCompleteness +
    0.18 * rubric.batteryEfficiencyRating +
    0.15 * rubric.commLinkStability +
    0.14 * rubric.safetyCompliance -
    4 * Math.max(0, errorWaypoints);

  return Math.max(0, Math.min(100, Math.round(weighted)));
}

/**
 * Xếp hạng chữ cái (S / A / B / C / D) từ điểm tổng hợp
 */
export function determineQualityGrade(score: number): MissionQualityGrade {
  if (score >= 90) return 'S';
  if (score >= 80) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  return 'D';
}

// ============================================================================
// 2. DỮ LIỆU KHỞI TẠO CHUẨN CHO MÀN HÌNH REVIEW MISSION (F17)
// ============================================================================

const INITIAL_MISSION_REVIEWS: MissionReviewRecord[] = [
  {
    missionId: 'MSN-2026-071',
    missionCode: 'MSN-2026-071',
    missionTitle: 'Bay Khảo sát Đa phổ & Đo Vi Khí hậu Nhà kính Khu A',
    farmName: 'Nông trại Công nghệ cao Đà Lạt',
    zoneId: 'ZONE-A',
    zoneName: 'Khu A - Nhà kính Dâu tây Công nghệ cao',
    uavId: 'UAV-001',
    uavName: 'UAV Trinh sát 01',
    uavModel: 'DJI Matrice 300 RTK',
    pilotName: 'Nguyễn Trường An (Dev 4)',
    operationalState: 'FLYING',
    reviewDecision: 'APPROVED',
    overallScore: 93,
    qualityGrade: 'S',
    startedAt: '2026-11-18T08:15:00.000Z',
    completedAt: '2026-11-18T08:33:30.000Z',
    plannedDurationMin: 18,
    actualDurationMin: 18.5,
    plannedDistanceM: 1420,
    actualDistanceM: 1436,
    avgSpeedMS: 8.4,
    maxAltitudeM: 46.2,
    startBatteryPercent: 98,
    endBatteryPercent: 74,
    batteryConsumedPercent: 24,
    energyEfficiencyWhPerKm: 118.4,
    totalWaypoints: 6,
    completedWaypoints: 6,
    errorWaypoints: 0,
    totalSensorPackets: 360,
    averageLatencyMs: 36,
    averageRssiDbm: -61,
    maxGpsDriftMeters: 0.68,
    avgGpsDriftMeters: 0.42,
    weatherCondition: 'Nắng nhẹ, quang mây (23.5°C)',
    windSpeedKmh: 11.2,
    rubricScores: {
      flightPathAccuracy: 95,
      sensorDataCompleteness: 96,
      batteryEfficiencyRating: 91,
      commLinkStability: 90,
      safetyCompliance: 94,
    },
    reviewerName: 'Nguyễn Trường An',
    reviewerRole: 'Kỹ thuật viên Trưởng Giám sát UAV (Dev 4)',
    reviewedAt: '2026-11-18T09:10:00.000Z',
    reviewSummaryNote:
      'Chuyến bay MSN-2026-071 bám sát quỹ đạo 6 Waypoints với sai số RTK trung bình chỉ 0.42m. Thu thập đủ 360/360 gói tin đa phổ NDVI và đồng bộ thành công cảnh báo lá dâu tây khô mép tại phía Bắc WP-3.',
    correctiveActionPlan:
      'Duy trì cấu hình độ cao 45m AGL cho Khu A; thông báo bộ phận tưới nhỏ giọt tăng 12% lưu lượng tại luống B4-B6 theo ghi chú Note Mission.',
    waypointAudits: [
      {
        waypointId: 101,
        sequenceNumber: 1,
        label: 'WP-1: Trạm Cất cánh Trung tâm Khu A',
        plannedLat: 11.9404,
        plannedLng: 108.4583,
        actualLat: 11.940402,
        actualLng: 108.458301,
        gpsDriftMeters: 0.25,
        plannedAltitudeM: 25,
        actualAltitudeM: 25.1,
        plannedSpeedMS: 6.5,
        actualSpeedMS: 6.4,
        hoverDurationSec: 5,
        actionRequired: 'Khởi động cảm biến & Hiệu chuẩn La bàn RTK',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 45,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 98,
        signalRssiDbm: -56,
        reachedTimestamp: '2026-11-18T08:15:10.000Z',
        auditRemark: 'Hiệu chuẩn RTK Fix 18 vệ tinh, cất cánh ổn định.',
      },
      {
        waypointId: 102,
        sequenceNumber: 2,
        label: 'WP-2: Hành lang Đông Bắc Nhà kính A1',
        plannedLat: 11.9416,
        plannedLng: 108.4595,
        actualLat: 11.941603,
        actualLng: 108.459497,
        gpsDriftMeters: 0.47,
        plannedAltitudeM: 40,
        actualAltitudeM: 40.3,
        plannedSpeedMS: 8.0,
        actualSpeedMS: 8.1,
        hoverDurationSec: 12,
        actionRequired: 'Quét ảnh nhiệt Hồng ngoại & Bắt gói tin Lora Node A1',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 68,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 93,
        signalRssiDbm: -59,
        reachedTimestamp: '2026-11-18T08:18:40.000Z',
        auditRemark: 'Ảnh nhiệt rõ nét, nhiệt độ mái vòm 25.2°C.',
      },
      {
        waypointId: 103,
        sequenceNumber: 3,
        label: 'WP-3: Phân khu Dâu tây Thủy canh A2',
        plannedLat: 11.9428,
        plannedLng: 108.4608,
        actualLat: 11.942805,
        actualLng: 108.460796,
        gpsDriftMeters: 0.68,
        plannedAltitudeM: 45,
        actualAltitudeM: 44.8,
        plannedSpeedMS: 8.5,
        actualSpeedMS: 8.3,
        hoverDurationSec: 15,
        actionRequired: 'Chụp ảnh Đa phổ NDVI & Đo bức xạ PAR',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 74,
        packetLossPercent: 0.4,
        batteryAtWaypointPercent: 87,
        signalRssiDbm: -62,
        reachedTimestamp: '2026-11-18T08:22:15.000Z',
        auditRemark: 'Phát hiện 3 luống dâu tây phía Bắc giảm độ ẩm đất xuống 41.5%.',
      },
      {
        waypointId: 104,
        sequenceNumber: 4,
        label: 'WP-4: Trạm Bơm Dinh dưỡng & Hồ chứa A3',
        plannedLat: 11.9435,
        plannedLng: 108.4599,
        actualLat: 11.943503,
        actualLng: 108.459903,
        gpsDriftMeters: 0.46,
        plannedAltitudeM: 42,
        actualAltitudeM: 42.1,
        plannedSpeedMS: 7.5,
        actualSpeedMS: 7.6,
        hoverDurationSec: 10,
        actionRequired: 'Đồng bộ Gateway GW-DALAT-01 & Kiểm tra pH/EC',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 65,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 82,
        signalRssiDbm: -63,
        reachedTimestamp: '2026-11-18T08:26:05.000Z',
        auditRemark: 'Gateway GW-DALAT-01 phản hồi 100% gói tin.',
      },
      {
        waypointId: 105,
        sequenceNumber: 5,
        label: 'WP-5: Vành đai Chắn gió Tây Nam Khu A',
        plannedLat: 11.9421,
        plannedLng: 108.4586,
        actualLat: 11.942097,
        actualLng: 108.458602,
        gpsDriftMeters: 0.39,
        plannedAltitudeM: 35,
        actualAltitudeM: 35.2,
        plannedSpeedMS: 7.0,
        actualSpeedMS: 7.1,
        hoverDurationSec: 8,
        actionRequired: 'Đo tốc độ gió & Kiểm tra hàng rào an ninh',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 58,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 78,
        signalRssiDbm: -60,
        reachedTimestamp: '2026-11-18T08:29:50.000Z',
        auditRemark: 'Gió Tây Nam ổn định 11.2 km/h, không có vật cản.',
      },
      {
        waypointId: 106,
        sequenceNumber: 6,
        label: 'WP-6: Điểm Hạ cánh & Trạm Sạc Tự động Khu A',
        plannedLat: 11.9406,
        plannedLng: 108.4582,
        actualLat: 11.940601,
        actualLng: 108.458202,
        gpsDriftMeters: 0.24,
        plannedAltitudeM: 15,
        actualAltitudeM: 15.0,
        plannedSpeedMS: 4.5,
        actualSpeedMS: 4.4,
        hoverDurationSec: 6,
        actionRequired: 'Đóng gói SQLite Telemetry & Hạ cánh chính xác',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 50,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 74,
        signalRssiDbm: -55,
        reachedTimestamp: '2026-11-18T08:33:30.000Z',
        auditRemark: 'Hạ cánh chuẩn tâm đế sạc từ tính, hoàn tất đồng bộ.',
      },
    ],
    fieldNotesSummary: [
      {
        id: 'NOTE-701',
        title: 'Phát hiện lá dâu tây khô nhẹ tại luống B4-B6 gần WP-3',
        category: 'OBSERVATION',
        severity: 'IMPORTANT',
        content:
          'Camera đa phổ ghi nhận chỉ số NDVI tại luống B4-B6 đạt 0.61 (thấp hơn mức trung bình 0.78 của toàn Khu A). Đề xuất tăng chu kỳ phun sương thêm 10 phút vào khung 11h30.',
        waypointLabel: 'WP-3: Phân khu Dâu tây Thủy canh A2',
        createdAt: '2026-11-18T08:23:10.000Z',
        authorName: 'Nguyễn Trường An (Dev 4)',
        gpsSnapshot: '11.942800, 108.460800 (45.0m AGL)',
        batterySnapshotPercent: 87,
      },
      {
        id: 'NOTE-702',
        title: 'Tín hiệu Lora Gateway GW-DALAT-01 đạt ngưỡng rất tốt',
        category: 'MAINTENANCE',
        severity: 'NORMAL',
        content:
          'Đã kiểm tra kết nối từ độ cao 44m AGL, RSSI ổn định ở mức -61 dBm, độ trễ trung bình 36ms, không rớt gói tin nào khi bay qua mái vòm kim loại.',
        waypointLabel: 'WP-2: Hành lang Đông Bắc Nhà kính A1',
        createdAt: '2026-11-18T08:19:00.000Z',
        authorName: 'Đào Thiện Hiếu (Dev 2)',
        gpsSnapshot: '11.941600, 108.459500 (40.3m AGL)',
        batterySnapshotPercent: 93,
      },
    ],
  },
  {
    missionId: 'MSN-2026-072',
    missionCode: 'MSN-2026-072',
    missionTitle: 'Tuần tra Nhiệt độ Cực đoan & Đồng bộ Offline Khu B',
    farmName: 'Nông trại Công nghệ cao Đà Lạt',
    zoneId: 'ZONE-B',
    zoneName: 'Khu B - Cánh đồng Rau Thủy canh & Trạm Khí tượng',
    uavId: 'UAV-002',
    uavName: 'UAV Giám sát 02',
    uavModel: 'DJI Matrice 30T Thermal',
    pilotName: 'Nguyễn Trường An (Dev 4)',
    operationalState: 'RETURNING',
    reviewDecision: 'PENDING_REVIEW',
    overallScore: 84,
    qualityGrade: 'A',
    startedAt: '2026-11-18T14:00:00.000Z',
    completedAt: '2026-11-18T14:21:15.000Z',
    plannedDurationMin: 20,
    actualDurationMin: 21.2,
    plannedDistanceM: 1680,
    actualDistanceM: 1715,
    avgSpeedMS: 6.2,
    maxAltitudeM: 50.4,
    startBatteryPercent: 94,
    endBatteryPercent: 21,
    batteryConsumedPercent: 73,
    energyEfficiencyWhPerKm: 154.6,
    totalWaypoints: 5,
    completedWaypoints: 4,
    errorWaypoints: 0,
    totalSensorPackets: 295,
    averageLatencyMs: 52,
    averageRssiDbm: -70,
    maxGpsDriftMeters: 1.15,
    avgGpsDriftMeters: 0.78,
    weatherCondition: 'Gió Tây Bắc mạnh từng cơn (26.4°C)',
    windSpeedKmh: 24.5,
    rubricScores: {
      flightPathAccuracy: 85,
      sensorDataCompleteness: 86,
      batteryEfficiencyRating: 78,
      commLinkStability: 82,
      safetyCompliance: 90,
    },
    reviewerName: 'Nguyễn Trường An',
    reviewerRole: 'Kỹ thuật viên Trưởng Giám sát UAV (Dev 4)',
    reviewedAt: null,
    reviewSummaryNote:
      'UAV-002 hoàn thành 4/5 Waypoint chính và kích hoạt chế độ Về trạm tự động (RTH) khi Pin đạt 21% do ngược gió Tây Bắc 24.5 km/h. Dữ liệu ảnh nhiệt tại WP-3 đã được bảo toàn nguyên vẹn trong bộ nhớ đệm.',
    correctiveActionPlan:
      'Kiểm tra tình trạng nội trở bộ Pin TB30 số #02 trước ca bay chiều mai và hoàn tất ký duyệt hồ sơ.',
    waypointAudits: [
      {
        waypointId: 201,
        sequenceNumber: 1,
        label: 'WP-1: Bệ phóng Khu B - Trạm Khí tượng',
        plannedLat: 11.9365,
        plannedLng: 108.4521,
        actualLat: 11.936503,
        actualLng: 108.452102,
        gpsDriftMeters: 0.4,
        plannedAltitudeM: 28,
        actualAltitudeM: 28.2,
        plannedSpeedMS: 7.0,
        actualSpeedMS: 6.8,
        hoverDurationSec: 5,
        actionRequired: 'Cất cánh & Kết nối cảm biến gió Khu B',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 62,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 94,
        signalRssiDbm: -62,
        reachedTimestamp: '2026-11-18T14:01:00.000Z',
        auditRemark: 'Cất cánh an toàn.',
      },
      {
        waypointId: 202,
        sequenceNumber: 2,
        label: 'WP-2: Dãy Máng Thủy canh Rau Xà lách B1',
        plannedLat: 11.9378,
        plannedLng: 108.4534,
        actualLat: 11.937806,
        actualLng: 108.453394,
        gpsDriftMeters: 0.94,
        plannedAltitudeM: 48,
        actualAltitudeM: 48.5,
        plannedSpeedMS: 8.5,
        actualSpeedMS: 7.4,
        hoverDurationSec: 12,
        actionRequired: 'Quét nhiệt độ mặt nước máng thủy canh',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 78,
        packetLossPercent: 0.8,
        batteryAtWaypointPercent: 74,
        signalRssiDbm: -68,
        reachedTimestamp: '2026-11-18T14:06:15.000Z',
        auditRemark: 'Nhiệt độ dung dịch thủy canh ổn định 21.8°C.',
      },
      {
        waypointId: 203,
        sequenceNumber: 3,
        label: 'WP-3: Khu vực Cảm biến CO₂ & Ánh sáng B2',
        plannedLat: 11.9389,
        plannedLng: 108.4548,
        actualLat: 11.938908,
        actualLng: 108.454793,
        gpsDriftMeters: 1.15,
        plannedAltitudeM: 50,
        actualAltitudeM: 50.4,
        plannedSpeedMS: 8.5,
        actualSpeedMS: 6.9,
        hoverDurationSec: 15,
        actionRequired: 'Thu thập Bulk SQLite từ Node Offline B2',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 85,
        packetLossPercent: 1.2,
        batteryAtWaypointPercent: 48,
        signalRssiDbm: -73,
        reachedTimestamp: '2026-11-18T14:12:40.000Z',
        auditRemark: 'Đã hút 120 bản ghi SQLite từ Node Offline B2.',
      },
      {
        waypointId: 204,
        sequenceNumber: 4,
        label: 'WP-4: Hành lang Điện mặt trời Khu B3',
        plannedLat: 11.9374,
        plannedLng: 108.4555,
        actualLat: 11.937405,
        actualLng: 108.455504,
        gpsDriftMeters: 0.71,
        plannedAltitudeM: 40,
        actualAltitudeM: 38.6,
        plannedSpeedMS: 7.5,
        actualSpeedMS: 6.2,
        hoverDurationSec: 10,
        actionRequired: 'Kiểm tra tấm Pin năng lượng mặt trời',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 70,
        packetLossPercent: 0.5,
        batteryAtWaypointPercent: 26,
        signalRssiDbm: -71,
        reachedTimestamp: '2026-11-18T14:17:20.000Z',
        auditRemark: 'Kích hoạt cảnh báo Pin yếu, chuẩn bị RTH.',
      },
      {
        waypointId: 205,
        sequenceNumber: 5,
        label: 'WP-5: Trạm Thu hồi & Đế sạc Khu B',
        plannedLat: 11.9365,
        plannedLng: 108.4521,
        actualLat: 11.936504,
        actualLng: 108.452105,
        gpsDriftMeters: 0.69,
        plannedAltitudeM: 12,
        actualAltitudeM: 12.0,
        plannedSpeedMS: 5.0,
        actualSpeedMS: 5.5,
        hoverDurationSec: 5,
        actionRequired: 'Hạ cánh an toàn & Xả bộ nhớ đệm',
        executionStatus: 'ACTIVE',
        sensorPacketsCollected: 0,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 21,
        signalRssiDbm: -64,
        reachedTimestamp: '2026-11-18T14:21:15.000Z',
        auditRemark: 'Đang hạ cánh RTH tự động ở mức pin 21%.',
      },
    ],
    fieldNotesSummary: [
      {
        id: 'NOTE-703',
        title: 'Kích hoạt chế độ Về trạm (RETURNING) do gió ngược làm hao pin nhanh',
        category: 'BATTERY_LOG',
        severity: 'URGENT',
        content:
          'Gió Tây Bắc giật 24.5 km/h tại Khu B làm dòng xả tăng lên 16.8A. Đã chuyển trạng thái UAV-002 sang Về trạm (RETURNING) tại mốc pin 21% để bảo vệ tuổi thọ cell LiPo.',
        waypointLabel: 'WP-4: Hành lang Điện mặt trời Khu B3',
        createdAt: '2026-11-18T14:17:45.000Z',
        authorName: 'Nguyễn Trường An (Dev 4)',
        gpsSnapshot: '11.937400, 108.455500 (38.6m AGL)',
        batterySnapshotPercent: 21,
      },
    ],
  },
  {
    missionId: 'MSN-2026-073',
    missionCode: 'MSN-2026-073',
    missionTitle: 'Bay Kiểm tra Sự cố Mất Gói tin Cảm biến Đất Khu C',
    farmName: 'Nông trại Công nghệ cao Đà Lạt',
    zoneId: 'ZONE-C',
    zoneName: 'Khu C - Vườn Ươm Giống & Cảm biến Đất sâu',
    uavId: 'UAV-003',
    uavName: 'UAV Tuần tra 03',
    uavModel: 'Autel EVO II Dual 640T',
    pilotName: 'Nguyễn Trường An (Dev 4)',
    operationalState: 'COLLECTION_ERROR',
    reviewDecision: 'NEEDS_REFLIGHT',
    overallScore: 54,
    qualityGrade: 'D',
    startedAt: '2026-11-18T16:10:00.000Z',
    completedAt: '2026-11-18T16:28:40.000Z',
    plannedDurationMin: 22,
    actualDurationMin: 18.6,
    plannedDistanceM: 1850,
    actualDistanceM: 1120,
    avgSpeedMS: 3.1,
    maxAltitudeM: 36.0,
    startBatteryPercent: 85,
    endBatteryPercent: 16,
    batteryConsumedPercent: 69,
    energyEfficiencyWhPerKm: 210.5,
    totalWaypoints: 5,
    completedWaypoints: 2,
    errorWaypoints: 2,
    totalSensorPackets: 94,
    averageLatencyMs: 390,
    averageRssiDbm: -89,
    maxGpsDriftMeters: 3.45,
    avgGpsDriftMeters: 2.12,
    weatherCondition: 'Sương mù dày & Nhiễu từ trường cục bộ (18.2°C)',
    windSpeedKmh: 19.8,
    rubricScores: {
      flightPathAccuracy: 62,
      sensorDataCompleteness: 45,
      batteryEfficiencyRating: 52,
      commLinkStability: 48,
      safetyCompliance: 82,
    },
    reviewerName: 'Nguyễn Trường An',
    reviewerRole: 'Kỹ thuật viên Trưởng Giám sát UAV (Dev 4)',
    reviewedAt: '2026-11-18T17:00:00.000Z',
    reviewSummaryNote:
      'Phát hiện lỗi COLLECTION_ERROR (ERR_LORA_PACKET_LOSS_88) tại WP-3 Khu C do nhiễu sóng từ máy biến áp trạm bơm. Tỷ lệ mất gói tin vượt 38%, sai số quỹ đạo GPS lên tới 3.45m. Không đủ dữ liệu nghiệm thu Khu C.',
    correctiveActionPlan:
      'Yêu cầu đổi tần số kênh Lora Gateway GW-DALAT-03 sang 923.4 MHz, thay pin mới cho UAV-003 và thực hiện chuyến bay bù (Reflight) vào 08:00 sáng mai.',
    waypointAudits: [
      {
        waypointId: 301,
        sequenceNumber: 1,
        label: 'WP-1: Điểm Xuất phát Vườn Ươm Khu C',
        plannedLat: 11.9321,
        plannedLng: 108.4612,
        actualLat: 11.932104,
        actualLng: 108.461205,
        gpsDriftMeters: 0.7,
        plannedAltitudeM: 22,
        actualAltitudeM: 22.3,
        plannedSpeedMS: 6.0,
        actualSpeedMS: 5.9,
        hoverDurationSec: 5,
        actionRequired: 'Khởi tạo kết nối Gateway Khu C',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 48,
        packetLossPercent: 2.1,
        batteryAtWaypointPercent: 85,
        signalRssiDbm: -74,
        reachedTimestamp: '2026-11-18T16:10:15.000Z',
        auditRemark: 'Khởi hành bình thường.',
      },
      {
        waypointId: 302,
        sequenceNumber: 2,
        label: 'WP-2: Khu Đất Ươm Hạt giống C1',
        plannedLat: 11.9334,
        plannedLng: 108.4625,
        actualLat: 11.933412,
        actualLng: 108.462489,
        gpsDriftMeters: 1.79,
        plannedAltitudeM: 32,
        actualAltitudeM: 31.4,
        plannedSpeedMS: 7.0,
        actualSpeedMS: 6.1,
        hoverDurationSec: 10,
        actionRequired: 'Đọc cảm biến độ ẩm đất tầng sâu 30cm',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 34,
        packetLossPercent: 14.5,
        batteryAtWaypointPercent: 61,
        signalRssiDbm: -82,
        reachedTimestamp: '2026-11-18T16:15:30.000Z',
        auditRemark: 'Tín hiệu RSSI suy giảm mạnh xuống -82 dBm.',
      },
      {
        waypointId: 303,
        sequenceNumber: 3,
        label: 'WP-3: Trạm Cảm biến pH & Độ dẫn điện EC Đất C2',
        plannedLat: 11.9346,
        plannedLng: 108.4639,
        actualLat: 11.934625,
        actualLng: 108.463881,
        gpsDriftMeters: 3.45,
        plannedAltitudeM: 35,
        actualAltitudeM: 35.8,
        plannedSpeedMS: 7.0,
        actualSpeedMS: 2.4,
        hoverDurationSec: 25,
        actionRequired: 'Thu thập gói tin pH/EC & Chụp quang phổ lá non',
        executionStatus: 'SKIPPED_ERROR',
        sensorPacketsCollected: 12,
        packetLossPercent: 68.4,
        batteryAtWaypointPercent: 24,
        signalRssiDbm: -91,
        reachedTimestamp: '2026-11-18T16:22:10.000Z',
        auditRemark: 'LỖI ERR_LORA_PACKET_LOSS_88: Timeout kết nối Node SOIL-C2-09.',
      },
      {
        waypointId: 304,
        sequenceNumber: 4,
        label: 'WP-4: Khu Nhà Lưới Cách ly C3',
        plannedLat: 11.9338,
        plannedLng: 108.4648,
        actualLat: 11.9338,
        actualLng: 108.4648,
        gpsDriftMeters: 0,
        plannedAltitudeM: 35,
        actualAltitudeM: 0,
        plannedSpeedMS: 7.0,
        actualSpeedMS: 0,
        hoverDurationSec: 12,
        actionRequired: 'Quét vi khí hậu nhà lưới C3',
        executionStatus: 'SKIPPED_ERROR',
        sensorPacketsCollected: 0,
        packetLossPercent: 100,
        batteryAtWaypointPercent: 19,
        signalRssiDbm: -93,
        reachedTimestamp: null,
        auditRemark: 'Hủy điểm bay do lỗi thu thập & dung lượng pin chạm ngưỡng nguy hiểm.',
      },
      {
        waypointId: 305,
        sequenceNumber: 5,
        label: 'WP-5: Bãi Đáp Dự phòng Khu C',
        plannedLat: 11.9322,
        plannedLng: 108.4614,
        actualLat: 11.932215,
        actualLng: 108.461388,
        gpsDriftMeters: 2.12,
        plannedAltitudeM: 10,
        actualAltitudeM: 10.2,
        plannedSpeedMS: 4.5,
        actualSpeedMS: 4.8,
        hoverDurationSec: 5,
        actionRequired: 'Hạ cánh khẩn cấp & Trích xuất Log lỗi',
        executionStatus: 'REACHED',
        sensorPacketsCollected: 0,
        packetLossPercent: 0,
        batteryAtWaypointPercent: 16,
        signalRssiDbm: -78,
        reachedTimestamp: '2026-11-18T16:28:40.000Z',
        auditRemark: 'Đã hạ cánh khẩn cấp an toàn tại bãi đáp dự phòng.',
      },
    ],
    fieldNotesSummary: [
      {
        id: 'NOTE-704',
        title: 'Báo động Thu thập lỗi (COLLECTION_ERROR) tại Node SOIL-C2-09',
        category: 'INCIDENT',
        severity: 'URGENT',
        content:
          'UAV-003 treo tại WP-3 quá 20 giây nhưng không nhận được phản hồi ACK từ cảm biến pH đất SOIL-C2-09. RSSI tụt xuống -91 dBm. Yêu cầu cử kỹ thuật viên kiểm tra ăng-ten Node SOIL-C2-09 và lập lịch bay bù.',
        waypointLabel: 'WP-3: Trạm Cảm biến pH & Độ dẫn điện EC Đất C2',
        createdAt: '2026-11-18T16:23:00.000Z',
        authorName: 'Nguyễn Trường An (Dev 4)',
        gpsSnapshot: '11.934625, 108.463881 (35.8m AGL)',
        batterySnapshotPercent: 24,
      },
    ],
  },
];

// ============================================================================
// 3. QUẢN LÝ LƯU TRỮ LOCALSTORAGE & ĐỒNG BỘ DỮ LIỆU LIÊN SPRINT
// ============================================================================

function deduplicateMissionReviews(records: MissionReviewRecord[]): MissionReviewRecord[] {
  const byUav = new Map<string, MissionReviewRecord>();
  for (const r of records) {
    const uavKey = (r.uavId || r.missionId || '').toUpperCase();
    const existing = byUav.get(uavKey);
    if (!existing) {
      byUav.set(uavKey, r);
      continue;
    }
    const rSigned = r.reviewedAt !== null;
    const existingSigned = existing.reviewedAt !== null;
    if (rSigned && !existingSigned) {
      byUav.set(uavKey, r);
    } else if (rSigned === existingSigned) {
      byUav.set(uavKey, r);
    }
  }
  return Array.from(byUav.values());
}

function loadStoredMissionReviews(): MissionReviewRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_MISSION_REVIEWS);
    if (!raw) {
      localStorage.setItem(
        STORAGE_KEY_MISSION_REVIEWS,
        JSON.stringify(INITIAL_MISSION_REVIEWS)
      );
      return INITIAL_MISSION_REVIEWS;
    }
    const parsed = JSON.parse(raw) as MissionReviewRecord[];
    const cleaned = Array.isArray(parsed)
      ? deduplicateMissionReviews(
          parsed.filter((r) => r.uavId !== 'UAV-004' && r.missionCode !== 'MSN-2026-074')
        )
      : [];
    return cleaned.length > 0 ? cleaned : INITIAL_MISSION_REVIEWS;
  } catch {
    return INITIAL_MISSION_REVIEWS;
  }
}

/** Ánh xạ zoneId số của Sprint 7 sang mã Zone dùng trong bộ lọc Sprint 8 */
const ZONE_CODE_BY_ID: Record<number, string> = {
  1: 'ZONE-A',
  2: 'ZONE-B',
  3: 'ZONE-C',
};

/** Dung lượng 2 pin TB60 của DJI Matrice 300 RTK (2 x 274 Wh) dùng để tính Wh/km */
const UAV_BATTERY_CAPACITY_WH = 548;

/**
 * Chuyển 1 Note Mission (Sprint 7) sang định dạng Ghi chú hiện trường của hồ sơ nghiệm thu (Sprint 8)
 */
function mapLiveNoteToFieldNote(
  n: MissionNote
): MissionReviewRecord['fieldNotesSummary'][number] {
  return {
    id: `NOTE-${n.id}`,
    title: n.title,
    category: n.category,
    severity: n.priority,
    content: n.content,
    waypointLabel: `WP-${n.waypointOrder}`,
    createdAt: n.createdAt,
    authorName: n.author,
    gpsSnapshot: `${n.latitude.toFixed(6)}, ${n.longitude.toFixed(6)}`,
    batterySnapshotPercent: n.batteryAtNote,
  };
}

function mapVisitStateToAuditStatus(
  state: FlightWaypointNode['visitState']
): MissionReviewRecord['waypointAudits'][number]['executionStatus'] {
  if (state === 'COMPLETED') return 'REACHED';
  if (state === 'ERROR') return 'SKIPPED_ERROR';
  return state;
}

/**
 * Tạo hồ sơ nghiệm thu "Chờ duyệt" cho phiên bay Sprint 7 chưa có hồ sơ ở Sprint 8
 * (VD: UAV-004 / MSN-2026-074). Mọi chỉ số đều tạm tính từ Telemetry thực tế của phiên bay,
 * điểm rubric chỉ là gợi ý ban đầu để Kỹ thuật viên trưởng chấm lại khi ký duyệt.
 */
function buildPendingReviewFromSession(
  s: UavFlightSession,
  collectedPacketsOverride = 0
): MissionReviewRecord {
  const totalWp = Math.max(1, s.totalWaypoints);
  const effectiveCollected = Math.max(s.packetsCollected, collectedPacketsOverride);
  const totalPackets = effectiveCollected + s.packetErrors;
  const consumedBattery = Math.max(0, Math.round((100 - s.batteryPercent) * 10) / 10);
  const distanceKm = s.distanceTraveledM / 1000;
  const rssiDbm = Math.round(s.signalStrength / 2 - 100);

  const rubricScores: MissionReviewRubricScores = {
    flightPathAccuracy: Math.round((s.completedWaypoints / totalWp) * 100),
    sensorDataCompleteness:
      totalPackets > 0
        ? Math.round((effectiveCollected / totalPackets) * 100)
        : (s.status === 'COMPLETED' || s.status === 'RETURNING') &&
            s.completedWaypoints >= totalWp
          ? 100
          : 0,
    batteryEfficiencyRating: Math.round(Math.max(0, Math.min(100, s.batteryPercent))),
    commLinkStability: Math.round(Math.max(0, Math.min(100, s.signalStrength))),
    safetyCompliance: Math.max(50, 100 - s.packetErrors),
  };
  const errorWaypoints = s.waypoints.filter((wp) => wp.visitState === 'ERROR').length;
  const overallScore = calculateOverallMissionScore(rubricScores, errorWaypoints);

  return {
    missionId: s.missionCode,
    missionCode: s.missionCode,
    missionTitle: s.missionName,
    farmName: 'Nông trại Công nghệ cao Đà Lạt',
    zoneId: ZONE_CODE_BY_ID[s.zoneId] ?? `ZONE-${s.zoneId}`,
    zoneName: s.zoneName,
    uavId: s.uavId,
    uavName: s.uavName,
    uavModel: s.uavModel,
    pilotName: 'Nguyễn Trường An (Dev 4)',
    operationalState: s.status,
    reviewDecision: 'PENDING_REVIEW',
    overallScore,
    qualityGrade: determineQualityGrade(overallScore),
    startedAt: s.startedAt,
    completedAt: s.lastTelemetryAt,
    plannedDurationMin: Number(((s.elapsedSeconds + s.estimatedRemainingSeconds) / 60).toFixed(1)),
    actualDurationMin: Number((s.elapsedSeconds / 60).toFixed(1)),
    plannedDistanceM: s.totalRouteDistanceM,
    actualDistanceM: Math.round(s.distanceTraveledM),
    avgSpeedMS:
      s.elapsedSeconds > 0 ? Number((s.distanceTraveledM / s.elapsedSeconds).toFixed(1)) : 0,
    maxAltitudeM: Math.max(0, ...s.waypoints.map((wp) => wp.altitudeM)),
    startBatteryPercent: 100,
    endBatteryPercent: s.batteryPercent,
    batteryConsumedPercent: consumedBattery,
    energyEfficiencyWhPerKm:
      distanceKm > 0
        ? Number((((consumedBattery / 100) * UAV_BATTERY_CAPACITY_WH) / distanceKm).toFixed(1))
        : 0,
    totalWaypoints: s.totalWaypoints,
    completedWaypoints: s.completedWaypoints,
    errorWaypoints,
    totalSensorPackets: effectiveCollected,
    averageLatencyMs: 0,
    averageRssiDbm: rssiDbm,
    maxGpsDriftMeters: 0,
    avgGpsDriftMeters: 0,
    waypointAudits: s.waypoints.map((wp) => {
      const wpTotal = wp.collectedPackets + wp.errorPackets;
      return {
        waypointId: s.missionId * 100 + wp.order,
        sequenceNumber: wp.order,
        label: wp.label,
        plannedLat: wp.latitude,
        plannedLng: wp.longitude,
        actualLat: wp.latitude,
        actualLng: wp.longitude,
        gpsDriftMeters: 0,
        plannedAltitudeM: wp.altitudeM,
        actualAltitudeM: wp.altitudeM,
        plannedSpeedMS: wp.targetSpeedMs,
        actualSpeedMS: wp.targetSpeedMs,
        hoverDurationSec: 0,
        actionRequired: 'Thu thập dữ liệu cảm biến theo lộ trình đã lập (Sprint 4)',
        executionStatus: mapVisitStateToAuditStatus(wp.visitState),
        sensorPacketsCollected: wp.collectedPackets,
        packetLossPercent: wpTotal > 0 ? Math.round((wp.errorPackets / wpTotal) * 1000) / 10 : 0,
        batteryAtWaypointPercent: s.batteryPercent,
        signalRssiDbm: rssiDbm,
        reachedTimestamp: wp.reachedAt || null,
        auditRemark: 'Tự động tạo từ Telemetry phiên bay Sprint 7 — chờ đối soát thực địa.',
      };
    }),
    fieldNotesSummary: [],
    rubricScores,
    reviewerName: '',
    reviewerRole: '',
    reviewedAt: null,
    reviewSummaryNote:
      'Hồ sơ tự động tạo từ phiên bay Sprint 7 (Giám sát bay & Note Mission). Điểm hiện tại được tạm tính từ Telemetry, chờ Kỹ thuật viên trưởng đối soát và ký duyệt.',
    correctiveActionPlan: '',
    weatherCondition: 'Chưa ghi nhận',
    windSpeedKmh: 0,
  };
}

function saveStoredMissionReviews(records: MissionReviewRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_MISSION_REVIEWS, JSON.stringify(records));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadStoredExportHistory(): ExportExecutionHistoryItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_EXPORT_HISTORY);
    if (!raw) {
      const seedHistory: ExportExecutionHistoryItem[] = [
        {
          id: 'EXP-2026-001',
          fileName: 'SmartFarm_TongHop_Master_20261118.xls',
          datasetType: 'FULL_WORKBOOK',
          datasetLabel: 'Tổng hợp Đa Sheet (All-in-One)',
          fileFormat: 'XLSX',
          rowCount: 48,
          sheetCount: 5,
          fileSizeKb: 64.8,
          zoneFilter: 'ALL',
          timeRange: '7D',
          exportedBy: 'Nguyễn Trường An (Dev 4)',
          exportedAt: '2026-11-18T17:30:00.000Z',
          executionSource: 'HYBRID_CLIENT_ENGINE',
        },
        {
          id: 'EXP-2026-002',
          fileName: 'SmartFarm_CanhBao_Alert_F08_20261118.csv',
          datasetType: 'ALERT_REPORT',
          datasetLabel: 'Cảnh báo & Ngưỡng (Alert)',
          fileFormat: 'CSV',
          rowCount: 14,
          sheetCount: 1,
          fileSizeKb: 18.2,
          zoneFilter: 'ZONE-A',
          timeRange: '24H',
          exportedBy: 'Nguyễn Trường An (Dev 4)',
          exportedAt: '2026-11-18T15:10:00.000Z',
          executionSource: 'HYBRID_CLIENT_ENGINE',
        },
      ];
      localStorage.setItem(STORAGE_KEY_EXPORT_HISTORY, JSON.stringify(seedHistory));
      return seedHistory;
    }
    return JSON.parse(raw) as ExportExecutionHistoryItem[];
  } catch {
    return [];
  }
}

function appendExportHistoryItem(item: ExportExecutionHistoryItem): ExportExecutionHistoryItem[] {
  const current = loadStoredExportHistory();
  const updated = [item, ...current].slice(0, 25);
  try {
    localStorage.setItem(STORAGE_KEY_EXPORT_HISTORY, JSON.stringify(updated));
  } catch {
    // Ignore quota error
  }
  return updated;
}

// ============================================================================
// 4. TỔNG HỢP DỮ LIỆU BẢNG PREVIEW & XUẤT EXCEL ĐA PHÂN HỆ (F11)
// ============================================================================

/**
 * Sinh danh sách dòng dữ liệu chuẩn hóa cho bảng Preview & Xuất Excel (F11)
 * Tự động kết hợp dữ liệu thực tế từ Sprint 5 (Sync), Sprint 6 (Alert), Sprint 7 (Note Mission)
 */
interface BackendLatestSensorItem {
  sensorId: number;
  sensorCode: string;
  name?: string;
  sensorType: 'TEMPERATURE' | 'HUMIDITY' | 'SOIL_MOISTURE' | 'LIGHT' | 'PH';
  sensorStatus?: string;
  zoneId: number;
  zoneName: string;
  latitude?: number;
  longitude?: number;
  latestValue: number | null;
  unit: string;
  batteryLevel?: number;
  dataStatus?: string;
  lastUpdated: string | null;
  temperature?: number | null;
  humidity?: number | null;
  soilMoisture?: number | null;
  light?: number | null;
  ph?: number | null;
}

function stripStationMetricSuffix(code: string): string {
  return code.replace(/-(TEMP|HUM|SOIL|LIGHT|PH)$/i, '');
}

function evaluatePacketMetrics(
  temp: number | null,
  hum: number | null,
  soil: number | null,
  light: number | null,
  ph: number | null,
  timestampStr: string,
): { severity: 'NORMAL' | 'WARNING' | 'CRITICAL'; label: string } {
  const parsedDate = new Date(timestampStr.replace(' ', 'T'));
  const checkLightMin = !Number.isNaN(parsedDate.getTime())
    ? isDaylightMonitoringHour(parsedDate)
    : isDaylightMonitoringHour();

  let critical = false;
  let warning = false;

  if (temp !== null) {
    if (temp < DEFAULT_THRESHOLDS.temperature.min * 0.8 || temp > DEFAULT_THRESHOLDS.temperature.max * 1.2) critical = true;
    else if (temp < DEFAULT_THRESHOLDS.temperature.min || temp > DEFAULT_THRESHOLDS.temperature.max) warning = true;
  }
  if (hum !== null) {
    if (hum < DEFAULT_THRESHOLDS.airHumidity.min * 0.8 || hum > DEFAULT_THRESHOLDS.airHumidity.max * 1.1) critical = true;
    else if (hum < DEFAULT_THRESHOLDS.airHumidity.min || hum > DEFAULT_THRESHOLDS.airHumidity.max) warning = true;
  }
  if (soil !== null) {
    if (soil < DEFAULT_THRESHOLDS.soilMoisture.min * 0.8 || soil > DEFAULT_THRESHOLDS.soilMoisture.max * 1.15) critical = true;
    else if (soil < DEFAULT_THRESHOLDS.soilMoisture.min || soil > DEFAULT_THRESHOLDS.soilMoisture.max) warning = true;
  }
  if (light !== null) {
    if ((checkLightMin && light < 100) || light > DEFAULT_THRESHOLDS.light.max * 1.2) critical = true;
    else if ((checkLightMin && light < DEFAULT_THRESHOLDS.light.min) || light > DEFAULT_THRESHOLDS.light.max) warning = true;
  }
  if (ph !== null) {
    if (ph < 4.5 || ph > 8.0) critical = true;
    else if (ph < DEFAULT_THRESHOLDS.ph.min || ph > DEFAULT_THRESHOLDS.ph.max) warning = true;
  }

  if (critical) return { severity: 'CRITICAL', label: 'Vượt ngưỡng Nguy hiểm (CRITICAL)' };
  if (warning) return { severity: 'WARNING', label: 'Cảnh báo Ngưỡng (WARNING)' };
  return { severity: 'NORMAL', label: 'An toàn (NORMAL)' };
}

function mapSensorZoneDisplay(zoneId: number): { zoneTag: string; zoneTitle: string; uavCode: string } {
  if (zoneId === 1) {
    return {
      zoneTag: 'ZONE-A',
      zoneTitle: 'Khu Vực 1 - Đà Lạt (Lâm Đồng)',
      uavCode: 'UAV-ALPHA-01',
    };
  }
  if (zoneId === 2) {
    return {
      zoneTag: 'ZONE-B',
      zoneTitle: 'Khu Vực 2 - Đồng Nai (Đông Nam Bộ)',
      uavCode: 'UAV-BETA-02',
    };
  }
  return {
    zoneTag: 'ZONE-C',
    zoneTitle: 'Khu Vực 3 - Sơn La (Mộc Châu)',
    uavCode: 'UAV-GAMMA-03',
  };
}

function buildSensorRowsFromNodes(activeSensors: RealtimeSensorNode[]): NormalizedExportRow[] {
  return activeSensors.map((s, idx) => {
    const r = s.readings;
    const { zoneTag, zoneTitle, uavCode } = mapSensorZoneDisplay(s.zoneId);
    const stationCode = stripStationMetricSuffix(s.sensorCode);
    const hasData = s.hasCollectedData ?? true;
    const ts = s.lastUpdated ? formatLocalDateTimeStr(s.lastUpdated) : formatLocalDateTimeStr(new Date(), -idx * 3);
    const evalMeta = hasData
      ? evaluatePacketMetrics(r.temperature, r.airHumidity, r.soilMoisture, r.light, r.ph, ts)
      : { severity: 'NORMAL' as const, label: 'Chưa có dữ liệu' };

    return {
      id: `IOT-LOCAL-${stationCode}`,
      datasetType: 'SENSOR_TELEMETRY' as const,
      timestamp: ts,
      zoneName: s.zoneName || zoneTitle,
      sourceCode: stationCode,
      categoryLabel: 'Gói tin 5 chỉ số',
      primaryMetric: hasData
        ? `${r.temperature.toFixed(1)}°C | Ẩm KK ${r.airHumidity.toFixed(1)}% | Ẩm đất ${r.soilMoisture.toFixed(1)}% | ${Math.round(r.light).toLocaleString('vi-VN')} lux | pH ${r.ph.toFixed(2)}`
        : 'Chưa có dữ liệu',
      secondaryMetric: `Pin ${Math.round(s.battery)}%`,
      statusLabel: evalMeta.label,
      severityLevel: evalMeta.severity,
      gpsCoordinates: `${s.location.lat.toFixed(5)}, ${s.location.lng.toFixed(5)}`,
      operatorOrNote: `Thu thập qua ${uavCode} | Pin cảm biến: ${Math.round(s.battery)}%`,
      rawValues: {
        zoneTag,
        zoneId: s.zoneId,
        uavCode,
        stationCode,
        sensorCode: s.sensorCode,
        hasData: hasData ? 1 : 0,
        battery: Math.round(s.battery),
        temperature: Number(r.temperature.toFixed(1)),
        humidity: Number(r.airHumidity.toFixed(1)),
        soilMoisture: Number(r.soilMoisture.toFixed(1)),
        light: Math.round(r.light),
        ph: Number(r.ph.toFixed(2)),
      },
    };
  });
}

function buildMissionFlightNoteRows(reviews: MissionReviewRecord[]): NormalizedExportRow[] {
  const rows: NormalizedExportRow[] = [];
  for (const rev of reviews) {
    const totalWps = rev.waypointAudits.length;
    rev.waypointAudits.forEach((wp, wpIdx) => {
      const fallbackSecOffset = -(totalWps - 1 - wpIdx) * 6;
      const wpTimestamp = wp.reachedTimestamp
        ? formatLocalDateTimeStr(wp.reachedTimestamp)
        : formatLocalDateTimeStr(rev.completedAt || rev.startedAt, fallbackSecOffset);
      rows.push({
        id: `${rev.uavId}-WP${wp.sequenceNumber}`,
        datasetType: 'MISSION_FLIGHT_NOTES',
        timestamp: wpTimestamp,
        zoneName: `${rev.missionCode} · ${rev.zoneName}`,
        sourceCode: `${rev.uavId} (Điểm #${wp.sequenceNumber})`,
        categoryLabel: `Điểm bay #${wp.sequenceNumber}: ${wp.label}`,
        primaryMetric: `Cao ${wp.actualAltitudeM}m · Tốc độ ${wp.actualSpeedMS}m/s`,
        secondaryMetric: `Pin cuối ${rev.endBatteryPercent}%`,
        statusLabel:
          wp.executionStatus === 'REACHED'
            ? 'Đã bay qua (COMPLETED)'
            : wp.executionStatus === 'SKIPPED_ERROR'
              ? 'Lỗi thu thập (ERROR)'
              : 'Đang chờ (PENDING)',
        severityLevel: wp.executionStatus === 'SKIPPED_ERROR' ? 'CRITICAL' : 'NORMAL',
        gpsCoordinates: `${wp.actualLat.toFixed(5)}, ${wp.actualLng.toFixed(5)}`,
        operatorOrNote: `Nhiệm vụ: ${rev.missionTitle} (${rev.completedWaypoints}/${rev.totalWaypoints} điểm)`,
        rawValues: {
          missionId: rev.missionId,
          uavId: rev.uavId,
          seq: wp.sequenceNumber,
          wpLabel: wp.label,
          altitudeM: wp.actualAltitudeM,
          speedMS: wp.actualSpeedMS,
          score: rev.overallScore,
          battery: rev.endBatteryPercent,
        },
      });
    });

    for (const note of rev.fieldNotesSummary) {
      rows.push({
        id: note.id,
        datasetType: 'MISSION_FLIGHT_NOTES',
        timestamp: formatLocalDateTimeStr(note.createdAt),
        zoneName: `${rev.missionCode} · ${rev.zoneName}`,
        sourceCode: `${rev.uavId} (${note.waypointLabel ? note.waypointLabel.split(':')[0] : 'Toàn tuyến'})`,
        categoryLabel: `Ghi chú: ${note.title}`,
        primaryMetric: `Pin lúc ghi ${note.batterySnapshotPercent ?? rev.endBatteryPercent}% · Điểm ${rev.overallScore}/100`,
        secondaryMetric: `Sai số GPS: ±${rev.avgGpsDriftMeters}m`,
        statusLabel: MISSION_REVIEW_DECISION_META[rev.reviewDecision].shortLabel,
        severityLevel:
          note.severity === 'URGENT'
            ? 'CRITICAL'
            : note.severity === 'IMPORTANT'
              ? 'WARNING'
              : 'NORMAL',
        gpsCoordinates: note.gpsSnapshot,
        operatorOrNote: `[${note.authorName}] ${note.content}`,
        rawValues: {
          missionId: rev.missionId,
          uavId: rev.uavId,
          score: rev.overallScore,
          battery: note.batterySnapshotPercent ?? rev.endBatteryPercent,
        },
      });
    }
  }
  return rows;
}

function parseExportRowTimestampMs(ts: string): number {
  if (!ts || ts === 'Chưa có dữ liệu') return 0;
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

function getLatestCollectedTimestampMs(rows: NormalizedExportRow[]): number {
  let maxMs = 0;
  for (const r of rows) {
    if (r.rawValues?.hasData !== 1) continue;
    const ms = parseExportRowTimestampMs(r.timestamp);
    if (ms > maxMs) maxMs = ms;
  }
  return maxMs;
}

export function selectNewestZoneSensorRows(candidates: NormalizedExportRow[][]): NormalizedExportRow[] {
  let best: NormalizedExportRow[] = [];
  let bestTs = -1;
  for (const list of candidates) {
    if (list.length === 0) continue;
    const maxTs = getLatestCollectedTimestampMs(list);
    if (best.length === 0 || maxTs > bestTs) {
      best = list;
      bestTs = maxTs;
    }
  }
  return best;
}

interface BackendHistoricalSensorItem {
  id: number;
  sensorId?: number;
  sensorCode: string;
  sensorType?: 'TEMPERATURE' | 'HUMIDITY' | 'SOIL_MOISTURE' | 'LIGHT' | 'PH';
  zoneId?: number;
  zoneName?: string;
  value?: number | null;
  unit?: string;
  batteryLevel?: number | null;
  status?: string | null;
  recordedAt?: string | null;
  temperature?: number | null;
  humidity?: number | null;
  soilMoisture?: number | null;
  light?: number | null;
  ph?: number | null;
}

export function buildPacketRowsFromReceivedLog(
  entries: FlightReceivedPacketEntry[],
): NormalizedExportRow[] {
  const sorted = [...entries].sort((a, b) =>
    formatLocalDateTimeStr(a.receivedAt).localeCompare(formatLocalDateTimeStr(b.receivedAt)),
  );
  return sorted.map((entry, idx) => {
    const { zoneTag, zoneTitle, uavCode } = mapSensorZoneDisplay(entry.zoneId);
    const stationCode = stripStationMetricSuffix(entry.stationCode || entry.sensorCode);
    const ts = formatLocalDateTimeStr(entry.receivedAt);
    const temp = typeof entry.temperature === 'number' ? Number(entry.temperature.toFixed(1)) : null;
    const hum = typeof entry.humidity === 'number' ? Number(entry.humidity.toFixed(1)) : null;
    const soil = typeof entry.soilMoisture === 'number' ? Number(entry.soilMoisture.toFixed(1)) : null;
    const light = typeof entry.light === 'number' ? Math.round(entry.light) : null;
    const ph = typeof entry.ph === 'number' ? Number(entry.ph.toFixed(2)) : null;
    const bat = typeof entry.batteryLevel === 'number' ? Math.round(entry.batteryLevel) : 100;
    const hasData =
      temp !== null || hum !== null || soil !== null || light !== null || ph !== null;

    const evalMeta = hasData
      ? evaluatePacketMetrics(temp, hum, soil, light, ph, ts)
      : { severity: 'NORMAL' as const, label: 'Đã ghi nhận gói tin' };

    const summaryMetric = hasData
      ? `${temp !== null ? `${temp.toFixed(1)}°C` : '—'} | Ẩm KK ${hum !== null ? `${hum.toFixed(1)}%` : '—'} | Ẩm đất ${soil !== null ? `${soil.toFixed(1)}%` : '—'} | ${light !== null ? `${light.toLocaleString('vi-VN')} lux` : '—'} | pH ${ph !== null ? ph.toFixed(2) : '—'}`
      : 'Gói tin nhận trực tiếp từ UAV';

    const rawValues: Record<string, string | number> = {
      zoneTag,
      zoneId: entry.zoneId,
      uavCode: entry.uavId || uavCode,
      stationCode,
      sensorCode: entry.sensorCode,
      hasData: hasData ? 1 : 0,
      battery: bat,
    };
    if (temp !== null) rawValues.temperature = temp;
    if (hum !== null) rawValues.humidity = hum;
    if (soil !== null) rawValues.soilMoisture = soil;
    if (light !== null) rawValues.light = light;
    if (ph !== null) rawValues.ph = ph;

    return {
      id: entry.packetId || `PKT-Z${entry.zoneId}-${String(idx + 1).padStart(2, '0')}`,
      datasetType: 'SENSOR_TELEMETRY',
      timestamp: ts,
      zoneName: entry.zoneName || zoneTitle,
      sourceCode: stationCode,
      categoryLabel: 'Gói tin 5 chỉ số',
      primaryMetric: summaryMetric,
      secondaryMetric: `Pin ${bat}%`,
      statusLabel: evalMeta.label,
      severityLevel: evalMeta.severity,
      gpsCoordinates: `${entry.latitude.toFixed(5)}, ${entry.longitude.toFixed(5)}`,
      operatorOrNote: `Nhận lúc ${ts} qua ${entry.uavId || uavCode} | Pin cảm biến: ${bat}%`,
      rawValues,
    };
  });
}

/**
 * Truy vấn và tổng hợp toàn bộ gói tin cảm biến nhận được trong đúng khung thời gian chuyến bay hiện tại,
 * kết hợp nhật ký gói tin thời gian thực (SSE) và lịch sử lưu DB (/sensor-data/history/paged),
 * sắp xếp tăng dần theo đúng thứ tự năm-tháng-ngày giờ:phút:giây nhận được.
 */
export async function fetchFlightWindowSensorPacketRows(
  zoneId: number,
  flightStartedAt?: string | null,
  livePackets: FlightReceivedPacketEntry[] = [],
): Promise<NormalizedExportRow[]> {
  const liveForZone = livePackets.filter((p) => p.zoneId === zoneId);
  const liveRows = buildPacketRowsFromReceivedLog(liveForZone);

  let effectiveStartMs = flightStartedAt ? parseExportRowTimestampMs(formatLocalDateTimeStr(flightStartedAt)) : 0;
  const nowMs = Date.now();
  // Nếu mốc startedAt quá cũ (> 2 giờ trước, ví dụ mission tạo từ hôm trước), giới hạn cửa sổ theo livePackets hoặc 20 phút gần nhất
  if (effectiveStartMs <= 0 || nowMs - effectiveStartMs > 2 * 60 * 60 * 1000) {
    if (liveRows.length > 0) {
      const earliestLiveMs = Math.min(...liveRows.map((r) => parseExportRowTimestampMs(r.timestamp)).filter((m) => m > 0));
      effectiveStartMs = earliestLiveMs > 0 ? earliestLiveMs - 5000 : nowMs - 20 * 60 * 1000;
    } else {
      effectiveStartMs = nowMs - 20 * 60 * 1000;
    }
  } else {
    effectiveStartMs -= 3000;
  }

  const startLocalIso = formatLocalDateTimeStr(new Date(effectiveStartMs)).replace(' ', 'T');
  const endLocalIso = formatLocalDateTimeStr(new Date(nowMs + 10_000)).replace(' ', 'T');

  const historyRows: NormalizedExportRow[] = [];
  try {
    const params = new URLSearchParams({
      zoneId: String(zoneId),
      start: startLocalIso,
      end: endLocalIso,
      page: '0',
      size: '100',
    });
    const pagedRes = await apiRequest<{ content?: BackendHistoricalSensorItem[] }>(
      `/sensor-data/history/paged?${params.toString()}`,
      { signal: AbortSignal.timeout(2500) },
    ).catch(() => null);

    const items = Array.isArray(pagedRes?.data?.content) ? pagedRes!.data!.content! : [];
    const grouped = new Map<
      string,
      {
        stationCode: string;
        sensorCode: string;
        zoneId: number;
        zoneName: string;
        timestamp: string;
        temperature: number | null;
        humidity: number | null;
        soilMoisture: number | null;
        light: number | null;
        ph: number | null;
        battery: number;
      }
    >();

    for (const item of items) {
      if (!item.sensorCode || !item.recordedAt) continue;
      const stationCode = stripStationMetricSuffix(item.sensorCode);
      const ts = formatLocalDateTimeStr(item.recordedAt);
      const key = `${stationCode}@${ts}`;
      const { zoneTitle } = mapSensorZoneDisplay(item.zoneId ?? zoneId);
      const existing = grouped.get(key) ?? {
        stationCode,
        sensorCode: item.sensorCode,
        zoneId: item.zoneId ?? zoneId,
        zoneName: item.zoneName || zoneTitle,
        timestamp: ts,
        temperature: null,
        humidity: null,
        soilMoisture: null,
        light: null,
        ph: null,
        battery: typeof item.batteryLevel === 'number' ? Math.round(item.batteryLevel) : 100,
      };

      if (typeof item.temperature === 'number') existing.temperature = Number(item.temperature.toFixed(1));
      else if (item.sensorType === 'TEMPERATURE' && typeof item.value === 'number') existing.temperature = Number(item.value.toFixed(1));

      if (typeof item.humidity === 'number') existing.humidity = Number(item.humidity.toFixed(1));
      else if (item.sensorType === 'HUMIDITY' && typeof item.value === 'number') existing.humidity = Number(item.value.toFixed(1));

      if (typeof item.soilMoisture === 'number') existing.soilMoisture = Number(item.soilMoisture.toFixed(1));
      else if (item.sensorType === 'SOIL_MOISTURE' && typeof item.value === 'number') existing.soilMoisture = Number(item.value.toFixed(1));

      if (typeof item.light === 'number') existing.light = Math.round(item.light);
      else if (item.sensorType === 'LIGHT' && typeof item.value === 'number') existing.light = Math.round(item.value);

      if (typeof item.ph === 'number') existing.ph = Number(item.ph.toFixed(2));
      else if (item.sensorType === 'PH' && typeof item.value === 'number') existing.ph = Number(item.value.toFixed(2));

      if (typeof item.batteryLevel === 'number') existing.battery = Math.round(item.batteryLevel);
      grouped.set(key, existing);
    }

    let seq = 0;
    for (const g of grouped.values()) {
      seq++;
      const { zoneTag, uavCode } = mapSensorZoneDisplay(g.zoneId);
      const valleyCoord =
        IOT_VALLEY_SENSOR_COORDS[g.sensorCode] ??
        Object.entries(IOT_VALLEY_SENSOR_COORDS).find(
          ([code, c]) => c.zoneId === g.zoneId && code.startsWith(g.stationCode),
        )?.[1];
      const lat = valleyCoord ? valleyCoord.lat : 11.9396;
      const lng = valleyCoord ? valleyCoord.lng : 108.4662;
      const evalMeta = evaluatePacketMetrics(
        g.temperature,
        g.humidity,
        g.soilMoisture,
        g.light,
        g.ph,
        g.timestamp,
      );
      const rawValues: Record<string, string | number> = {
        zoneTag,
        zoneId: g.zoneId,
        uavCode,
        stationCode: g.stationCode,
        sensorCode: g.sensorCode,
        hasData: 1,
        battery: g.battery,
      };
      if (g.temperature !== null) rawValues.temperature = g.temperature;
      if (g.humidity !== null) rawValues.humidity = g.humidity;
      if (g.soilMoisture !== null) rawValues.soilMoisture = g.soilMoisture;
      if (g.light !== null) rawValues.light = g.light;
      if (g.ph !== null) rawValues.ph = g.ph;

      historyRows.push({
        id: `HIST-Z${g.zoneId}-${String(seq).padStart(2, '0')}`,
        datasetType: 'SENSOR_TELEMETRY',
        timestamp: g.timestamp,
        zoneName: g.zoneName,
        sourceCode: g.stationCode,
        categoryLabel: 'Gói tin 5 chỉ số',
        primaryMetric: `${g.temperature !== null ? `${g.temperature.toFixed(1)}°C` : '—'} | Ẩm KK ${g.humidity !== null ? `${g.humidity.toFixed(1)}%` : '—'} | Ẩm đất ${g.soilMoisture !== null ? `${g.soilMoisture.toFixed(1)}%` : '—'} | ${g.light !== null ? `${g.light.toLocaleString('vi-VN')} lux` : '—'} | pH ${g.ph !== null ? g.ph.toFixed(2) : '—'}`,
        secondaryMetric: `Pin ${g.battery}%`,
        statusLabel: evalMeta.label,
        severityLevel: evalMeta.severity,
        gpsCoordinates: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
        operatorOrNote: `Nhận lúc ${g.timestamp} qua ${uavCode} | Pin cảm biến: ${g.battery}%`,
        rawValues,
      });
    }
  } catch {
    // Fallback to liveRows or latest telemetry below
  }

  // Hợp nhất nhật ký gói tin trực tiếp (liveRows) và lịch sử trong khung chuyến bay (historyRows)
  const mergedMap = new Map<string, NormalizedExportRow>();
  for (const r of historyRows) {
    mergedMap.set(`${r.sourceCode}@${r.timestamp}`, r);
  }
  for (const r of liveRows) {
    const key = `${r.sourceCode}@${r.timestamp}`;
    const existing = mergedMap.get(key);
    if (!existing) {
      mergedMap.set(key, r);
    } else if (existing.rawValues?.hasData !== 1 && r.rawValues?.hasData === 1) {
      mergedMap.set(key, r);
    }
  }

  const mergedRows = Array.from(mergedMap.values()).sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp),
  );
  if (mergedRows.length > 0) {
    return mergedRows;
  }

  const latestFallback = await fetchLatestSensorTelemetryRows(zoneId);
  return [...latestFallback].sort((a, b) => {
    if (a.timestamp === 'Chưa có dữ liệu') return 1;
    if (b.timestamp === 'Chưa có dữ liệu') return -1;
    return a.timestamp.localeCompare(b.timestamp);
  });
}

export async function fetchLatestSensorTelemetryRows(
  zoneIdFilter?: number
): Promise<NormalizedExportRow[]> {
  try {
    const latestRes = await apiRequest<BackendLatestSensorItem[]>('/sensor-data/latest', {
      signal: AbortSignal.timeout(2500),
    }).catch(() => null);
    const rawItems = Array.isArray(latestRes?.data) ? latestRes.data : [];
    const latestItems =
      typeof zoneIdFilter === 'number'
        ? rawItems.filter((item) => item.zoneId === zoneIdFilter)
        : rawItems;

    if (latestItems.length === 0) return [];

    const rows: NormalizedExportRow[] = [];
    const sortedItems = [...latestItems].sort((a, b) => {
      if (a.zoneId !== b.zoneId) return a.zoneId - b.zoneId;
      return a.sensorCode.localeCompare(b.sensorCode);
    });

    const seqByZone: Record<number, number> = {};
    for (const item of sortedItems) {
      const zSeq = (seqByZone[item.zoneId] ?? 0) + 1;
      seqByZone[item.zoneId] = zSeq;

      const { zoneTag, zoneTitle, uavCode } = mapSensorZoneDisplay(item.zoneId);
      const stationCode = stripStationMetricSuffix(item.sensorCode);
      const valleyCoord = IOT_VALLEY_SENSOR_COORDS[item.sensorCode];
      const lat = valleyCoord ? valleyCoord.lat : (item.latitude ?? 11.9396);
      const lng = valleyCoord ? valleyCoord.lng : (item.longitude ?? 108.4662);

      const hasRealData =
        typeof item.latestValue === 'number' ||
        typeof item.temperature === 'number' ||
        typeof item.humidity === 'number' ||
        typeof item.soilMoisture === 'number' ||
        typeof item.light === 'number' ||
        typeof item.ph === 'number';

      const temp = hasRealData
        ? typeof item.temperature === 'number'
          ? item.temperature
          : item.sensorType === 'TEMPERATURE' && typeof item.latestValue === 'number'
            ? item.latestValue
            : null
        : null;
      const hum = hasRealData
        ? typeof item.humidity === 'number'
          ? item.humidity
          : item.sensorType === 'HUMIDITY' && typeof item.latestValue === 'number'
            ? item.latestValue
            : null
        : null;
      const soil = hasRealData
        ? typeof item.soilMoisture === 'number'
          ? item.soilMoisture
          : item.sensorType === 'SOIL_MOISTURE' && typeof item.latestValue === 'number'
            ? item.latestValue
            : null
        : null;
      const light = hasRealData
        ? typeof item.light === 'number'
          ? item.light
          : item.sensorType === 'LIGHT' && typeof item.latestValue === 'number'
            ? item.latestValue
            : null
        : null;
      const ph = hasRealData
        ? typeof item.ph === 'number'
          ? item.ph
          : item.sensorType === 'PH' && typeof item.latestValue === 'number'
            ? item.latestValue
            : null
        : null;
      const bat = typeof item.batteryLevel === 'number' ? Math.round(item.batteryLevel) : 0;
      const ts = item.lastUpdated ? formatLocalDateTimeStr(item.lastUpdated) : 'Chưa có dữ liệu';

      const evalMeta = hasRealData
        ? evaluatePacketMetrics(temp, hum, soil, light, ph, ts)
        : { severity: 'NORMAL' as const, label: 'Chưa có dữ liệu' };

      const summaryMetric = hasRealData
        ? `${temp !== null ? `${temp.toFixed(1)}°C` : '—'} | Ẩm KK ${hum !== null ? `${hum.toFixed(1)}%` : '—'} | Ẩm đất ${soil !== null ? `${soil.toFixed(1)}%` : '—'} | ${light !== null ? `${Math.round(light).toLocaleString('vi-VN')} lux` : '—'} | pH ${ph !== null ? ph.toFixed(2) : '—'}`
        : 'Chưa thu thập gói tin từ chuyến bay UAV';

      const rawValues: Record<string, string | number> = {
        zoneTag,
        zoneId: item.zoneId,
        uavCode,
        stationCode,
        sensorCode: item.sensorCode,
        hasData: hasRealData ? 1 : 0,
        battery: bat,
      };
      if (temp !== null) rawValues.temperature = Number(temp.toFixed(1));
      if (hum !== null) rawValues.humidity = Number(hum.toFixed(1));
      if (soil !== null) rawValues.soilMoisture = Number(soil.toFixed(1));
      if (light !== null) rawValues.light = Math.round(light);
      if (ph !== null) rawValues.ph = Number(ph.toFixed(2));

      rows.push({
        id: `IOT-Z${item.zoneId}-${String(zSeq).padStart(2, '0')}`,
        datasetType: 'SENSOR_TELEMETRY',
        timestamp: ts,
        zoneName: item.zoneName || zoneTitle,
        sourceCode: stationCode,
        categoryLabel: 'Gói tin 5 chỉ số',
        primaryMetric: summaryMetric,
        secondaryMetric: hasRealData ? `Pin ${bat}%` : 'Chờ UAV bay thu thập',
        statusLabel: evalMeta.label,
        severityLevel: evalMeta.severity,
        gpsCoordinates: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
        operatorOrNote: hasRealData
          ? `Thu thập qua ${uavCode} | Pin cảm biến: ${bat}%`
          : `Chưa có dữ liệu từ ${uavCode}`,
        rawValues,
      });
    }
    return rows;
  } catch {
    return [];
  }
}

export async function buildExportPreviewDataset(
  reviews: MissionReviewRecord[],
  liveSensors?: RealtimeSensorNode[]
): Promise<NormalizedExportRow[]> {
  const rows: NormalizedExportRow[] = [];

  // 4.1. Lấy DỮ LIỆU GÓI TIN CẢM BIẾN MỚI NHẤT TỪ BACKEND (/sensor-data/latest)
  // Mỗi trạm (4 trạm/khu vực) = 1 gói tin hoàn chỉnh gồm đủ 5 chỉ số: Nhiệt độ, Độ ẩm KK, Độ ẩm đất, Ánh sáng, Độ pH
  const backendSensorRows = await fetchLatestSensorTelemetryRows();
  const loadedRealBackendIoT = backendSensorRows.length > 0;
  if (loadedRealBackendIoT) {
    rows.push(...backendSensorRows);
  }

  // Fallback nếu Backend đang tắt: lấy từ Redux sensorRealtime
  if (!loadedRealBackendIoT) {
    const activeSensors =
      liveSensors && liveSensors.length > 0 ? liveSensors : generateInitialSensors();
    rows.push(...buildSensorRowsFromNodes(activeSensors));
  }

  // 4.2. Dữ liệu Cảnh báo Vượt ngưỡng từ Sprint 6 (ALERT_REPORT - LTJ-29 / LTJ-37)
  try {
    const alerts = await alertApi.getAll();
    for (const al of alerts) {
      rows.push({
        id: al.alertCode || `ALT-${al.id}`,
        datasetType: 'ALERT_REPORT',
        timestamp: al.createdAt.replace('T', ' ').slice(0, 19),
        zoneName: al.zoneName,
        sourceCode: al.sensorCode,
        categoryLabel: `${al.sensorType} (${al.alertLevel})`,
        primaryMetric: `${al.measuredValue} ${al.unit}`,
        secondaryMetric: `${al.thresholdMin} - ${al.thresholdMax} ${al.unit}`,
        statusLabel:
          al.status === 'RESOLVED'
            ? 'Đã đóng (RESOLVED)'
            : al.status === 'ACKNOWLEDGED'
              ? 'Đã tiếp nhận (ACK)'
              : 'Đang mở (OPEN)',
        severityLevel:
          al.alertLevel === 'CRITICAL'
            ? 'CRITICAL'
            : al.alertLevel === 'WARNING'
              ? 'WARNING'
              : 'INFO',
        gpsCoordinates: '11.9415, 108.4592',
        operatorOrNote:
          al.resolvedNote ||
          al.message ||
          'Chờ kỹ thuật viên trực ca kiểm tra và đóng cảnh báo.',
        rawValues: {
          recordedValue: al.measuredValue,
          status: al.status,
          level: al.alertLevel,
        },
      });
    }
  } catch {
    // Fallback static alert rows if needed
  }

  // 4.3. Dữ liệu Lịch sử Đồng bộ Offline UAV thực tế từ Backend (/uav-sync/sessions)
  try {
    const { sessions: realSyncSessions } = await fetchUavSyncHistory([], []);
    for (const s of realSyncSessions) {
      const syncTs = s.completedAt || s.lastBatchAt || s.handshakeAt || s.flightEndTime;
      rows.push({
        id: s.syncSessionId || `SYNC-${s.id}`,
        datasetType: 'UAV_OFFLINE_SYNC',
        timestamp: formatLocalDateTimeStr(syncTs),
        zoneName: s.zoneName || mapSensorZoneDisplay(s.zoneId || 1).zoneTitle,
        sourceCode: s.uavId,
        categoryLabel: 'iot/ltj/sync/bulk',
        primaryMetric: `${s.syncedRecords} / ${s.totalRecords} gói tin`,
        secondaryMetric: `${s.batchCount} lô`,
        statusLabel:
          s.status === 'COMPLETED'
            ? 'Thành công (COMPLETED)'
            : s.status === 'PARTIAL'
              ? 'Cần đồng bộ lại (PARTIAL)'
              : s.status,
        severityLevel: s.status === 'COMPLETED' ? 'NORMAL' : 'CRITICAL',
        gpsCoordinates: '—',
        operatorOrNote: s.errorMessage || `Đồng bộ từ bộ nhớ đệm UAV ${s.uavId} qua MQTT Broker.`,
        rawValues: { totalRecords: s.totalRecords, syncedRecords: s.syncedRecords, batches: s.batchCount },
      });
    }
  } catch {
    // Bỏ qua nếu Backend chưa có lịch sử sync
  }

  // 4.4. Dữ liệu Chi tiết Điểm bay Waypoints & Note Mission của từng chuyến bay (MISSION_FLIGHT_NOTES)
  rows.push(...buildMissionFlightNoteRows(reviews));

  return rows;
}

// ============================================================================
// 5. BỘ SINH FILE EXCEL ĐA SHEET (.XLS/.XLSX), CSV UTF-8 BOM, JSON & HTML PDF
// ============================================================================

const MAX_CLIENT_EXPORT_ROWS = 10000;
const FORMULA_INJECTION_PREFIX_REGEX = /^[=+\-@\t\r]/;

/**
 * Chống CSV/Excel Formula Injection (CWE-1236):
 * Thêm dấu nháy đơn (') trước các ô bắt đầu bằng =, +, -, @, tab hoặc CR.
 */
export function sanitizeSpreadsheetCell(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  return FORMULA_INJECTION_PREFIX_REGEX.test(str) ? `'${str}` : str;
}

export function escapeXml(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Tạo nội dung SpreadsheetML (Office Open XML Spreadsheet 2003/2007+) hỗ trợ Đa Sheet (Multi-Sheet)
 * Mở trực tiếp trong Microsoft Excel, LibreOffice Calc & Google Sheets với đầy đủ màu sắc, font tiếng Việt UTF-8
 */
function generateMultiSheetExcelXml(
  config: ExcelExportFilterConfig,
  filteredRows: NormalizedExportRow[],
  reviews: MissionReviewRecord[],
  singleFlightSensorRows: NormalizedExportRow[] = []
): { xmlContent: string; sheetCount: number } {
  const nowStr = formatLocalDateTimeStr(new Date());
  const resolveColumnsForDataset = (
    datasetType: ExportDatasetType,
    applySelectedKeys: boolean
  ): ExportColumnDefinition[] => {
    const defaultCols = EXPORT_DATASET_CATALOG[datasetType].defaultColumns;
    if (!applySelectedKeys || config.selectedColumnKeys.length === 0) {
      return defaultCols;
    }
    const matched = defaultCols.filter((col) =>
      config.selectedColumnKeys.includes(col.key)
    );
    return matched.length > 0 ? matched : defaultCols;
  };

  const buildDataWorksheetXml = (
    sheetName: string,
    bannerTitle: string,
    rowsForSheet: NormalizedExportRow[],
    sheetCols: ExportColumnDefinition[]
  ): string => {
    const colElements = sheetCols
      .map(
        (col) =>
          `<Column ss:AutoFitWidth="1" ss:Width="${Math.max(85, Math.round(col.widthPx * 0.85))}"/>`
      )
      .join('');

    const headerCells = sheetCols
      .map(
        (col) =>
          `<Cell ss:StyleID="sTableHeader"><Data ss:Type="String">${escapeXml(col.header)}</Data></Cell>`
      )
      .join('');

    const dataRowsXml = rowsForSheet
      .map((row) => {
        const styleId =
          row.severityLevel === 'CRITICAL'
            ? 'sCellCritical'
            : row.severityLevel === 'WARNING'
              ? 'sCellWarning'
              : 'sCellNormal';

        const cells = sheetCols
          .map((col) => {
            const val = (row as unknown as Record<string, unknown>)[col.key] ?? '';
            const safeText = sanitizeSpreadsheetCell(String(val));
            return `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(safeText)}</Data></Cell>`;
          })
          .join('');
        return `<Row ss:Height="22">${cells}</Row>`;
      })
      .join('\n');

    return `
  <Worksheet ss:Name="${escapeXml(sheetName.slice(0, 31))}">
    <Table ss:DefaultRowHeight="20">
      ${colElements}
      <Row ss:Height="28">
        <Cell ss:MergeAcross="${Math.max(1, sheetCols.length - 1)}" ss:StyleID="sTitleBanner">
          <Data ss:Type="String">${escapeXml(bannerTitle)}</Data>
        </Cell>
      </Row>
      <Row ss:Height="20">
        <Cell ss:MergeAcross="${Math.max(1, sheetCols.length - 1)}" ss:StyleID="sMetaRow">
          <Data ss:Type="String">Ngày xuất: ${escapeXml(nowStr)} | Khu vực: ${escapeXml(config.zoneFilter)} | Khung thời gian: ${escapeXml(config.timeRange)} | Tổng số dòng: ${rowsForSheet.length}</Data>
        </Cell>
      </Row>
      <Row ss:Height="24">${headerCells}</Row>
      ${dataRowsXml}
    </Table>
  </Worksheet>`;
  };

  // Sheet gọn gàng cho 4 gói tin cảm biến (đủ 5 chỉ số mỗi gói) - Dễ nhìn & tra cứu ngay
  const buildSensorPacketWorksheetXml = (
    sheetName: string,
    bannerTitle: string,
    metaLine: string,
    packetRows: NormalizedExportRow[]
  ): string => {
    const colWidths = [48, 125, 165, 95, 95, 95, 105, 80, 70, 155, 140];
    const colElements = colWidths
      .map((w) => `<Column ss:AutoFitWidth="1" ss:Width="${w}"/>`)
      .join('');

    const headers = [
      'STT',
      'Mã Cảm biến',
      'Thời gian nhận gói tin',
      'Nhiệt độ (°C)',
      'Độ ẩm KK (%)',
      'Độ ẩm đất (%)',
      'Ánh sáng (lux)',
      'Độ pH',
      'Pin (%)',
      'Đánh giá',
      'Tọa độ GPS',
    ];
    const headerCells = headers
      .map((h) => `<Cell ss:StyleID="sTableHeader"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
      .join('');

    const numOrDashCell = (val: unknown, styleId: string, numStyleId: string): string => {
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<Cell ss:StyleID="${numStyleId}"><Data ss:Type="Number">${val}</Data></Cell>`;
      }
      return `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">—</Data></Cell>`;
    };

    let sumTemp = 0, cntTemp = 0;
    let sumHum = 0, cntHum = 0;
    let sumSoil = 0, cntSoil = 0;
    let sumLight = 0, cntLight = 0;
    let sumPh = 0, cntPh = 0;
    let sumBat = 0, cntBat = 0;
    let collectedPackets = 0;

    const dataRowsXml = packetRows
      .map((row, idx) => {
        const rv = row.rawValues ?? {};
        const hasData = rv.hasData === 1;
        if (hasData) collectedPackets++;

        const styleId =
          row.severityLevel === 'CRITICAL'
            ? 'sCellCritical'
            : row.severityLevel === 'WARNING'
              ? 'sCellWarning'
              : 'sCellNormal';
        const intStyleId =
          row.severityLevel === 'CRITICAL'
            ? 'sNumCritical'
            : row.severityLevel === 'WARNING'
              ? 'sNumWarning'
              : 'sNumNormal';
        const dec1StyleId =
          row.severityLevel === 'CRITICAL'
            ? 'sDec1Critical'
            : row.severityLevel === 'WARNING'
              ? 'sDec1Warning'
              : 'sDec1Normal';
        const dec2StyleId =
          row.severityLevel === 'CRITICAL'
            ? 'sDec2Critical'
            : row.severityLevel === 'WARNING'
              ? 'sDec2Warning'
              : 'sDec2Normal';

        const temp = typeof rv.temperature === 'number' ? rv.temperature : null;
        const hum = typeof rv.humidity === 'number' ? rv.humidity : null;
        const soil = typeof rv.soilMoisture === 'number' ? rv.soilMoisture : null;
        const light = typeof rv.light === 'number' ? rv.light : null;
        const ph = typeof rv.ph === 'number' ? rv.ph : null;
        const bat = typeof rv.battery === 'number' ? rv.battery : null;

        if (temp !== null) { sumTemp += temp; cntTemp++; }
        if (hum !== null) { sumHum += hum; cntHum++; }
        if (soil !== null) { sumSoil += soil; cntSoil++; }
        if (light !== null) { sumLight += light; cntLight++; }
        if (ph !== null) { sumPh += ph; cntPh++; }
        if (hasData && bat !== null) { sumBat += bat; cntBat++; }

        const cells = [
          `<Cell ss:StyleID="${intStyleId}"><Data ss:Type="Number">${idx + 1}</Data></Cell>`,
          `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(row.sourceCode))}</Data></Cell>`,
          `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(row.timestamp))}</Data></Cell>`,
          numOrDashCell(temp, styleId, dec1StyleId),
          numOrDashCell(hum, styleId, dec1StyleId),
          numOrDashCell(soil, styleId, dec1StyleId),
          numOrDashCell(light, styleId, intStyleId),
          numOrDashCell(ph, styleId, dec2StyleId),
          hasData ? numOrDashCell(bat, styleId, intStyleId) : `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">—</Data></Cell>`,
          `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(row.statusLabel))}</Data></Cell>`,
          `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(row.gpsCoordinates))}</Data></Cell>`,
        ].join('');
        return `<Row ss:Height="24">${cells}</Row>`;
      })
      .join('\n');

    const avgRowXml =
      packetRows.length > 0
        ? `<Row ss:Height="24">
        <Cell ss:MergeAcross="2" ss:StyleID="sSummaryRow"><Data ss:Type="String">Tổng hợp trung bình (${collectedPackets}/${packetRows.length} gói tin đã nhận)</Data></Cell>
        ${numOrDashCell(cntTemp > 0 ? Number((sumTemp / cntTemp).toFixed(1)) : null, 'sSummaryRow', 'sSummaryDec1')}
        ${numOrDashCell(cntHum > 0 ? Number((sumHum / cntHum).toFixed(1)) : null, 'sSummaryRow', 'sSummaryDec1')}
        ${numOrDashCell(cntSoil > 0 ? Number((sumSoil / cntSoil).toFixed(1)) : null, 'sSummaryRow', 'sSummaryDec1')}
        ${numOrDashCell(cntLight > 0 ? Math.round(sumLight / cntLight) : null, 'sSummaryRow', 'sSummaryNum')}
        ${numOrDashCell(cntPh > 0 ? Number((sumPh / cntPh).toFixed(2)) : null, 'sSummaryRow', 'sSummaryDec2')}
        ${numOrDashCell(cntBat > 0 ? Math.round(sumBat / cntBat) : null, 'sSummaryRow', 'sSummaryNum')}
        <Cell ss:MergeAcross="1" ss:StyleID="sSummaryRow"><Data ss:Type="String">${escapeXml(packetRows[0]?.zoneName ?? '')}</Data></Cell>
      </Row>`
        : '';

    return `
  <Worksheet ss:Name="${escapeXml(sheetName.slice(0, 31))}">
    <Table ss:DefaultRowHeight="22">
      ${colElements}
      <Row ss:Height="28">
        <Cell ss:MergeAcross="10" ss:StyleID="sTitleBanner">
          <Data ss:Type="String">${escapeXml(bannerTitle)}</Data>
        </Cell>
      </Row>
      <Row ss:Height="22">
        <Cell ss:MergeAcross="10" ss:StyleID="sMetaRow">
          <Data ss:Type="String">${escapeXml(metaLine)}</Data>
        </Cell>
      </Row>
      <Row ss:Height="26">${headerCells}</Row>
      ${dataRowsXml}
      ${avgRowXml}
    </Table>
  </Worksheet>`;
  };

  // Sheet 2 gọn cho Chuyến bay đơn lẻ (Thông tin chuyến bay + Điểm bay Waypoints)
  const buildCompactMissionWorksheetXml = (
    targetRev: MissionReviewRecord,
    waypointRows: NormalizedExportRow[]
  ): string => {
    const summaryHeaders = [
      'Mã Mission',
      'Tên Nhiệm vụ',
      'Khu vực (Zone)',
      'UAV',
      'Trạng thái',
      'Waypoints',
      'Pin cuối (%)',
      'Điểm chất lượng',
    ];
    const summaryHeaderCells = summaryHeaders
      .map((h) => `<Cell ss:StyleID="sTableHeader"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
      .join('');
    const summaryValues = [
      targetRev.missionCode,
      targetRev.missionTitle,
      targetRev.zoneName,
      targetRev.uavId,
      targetRev.operationalState,
      `${targetRev.completedWaypoints}/${targetRev.totalWaypoints}`,
      `${targetRev.endBatteryPercent}%`,
      `${targetRev.overallScore}/100 (${targetRev.qualityGrade})`,
    ]
      .map((v) => `<Cell ss:StyleID="sCellNormal"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(v))}</Data></Cell>`)
      .join('');

    const wpHeaders = ['Điểm #', 'Thời gian', 'Tọa độ GPS', 'Độ cao (m)', 'Tốc độ (m/s)', 'Trạng thái', 'Ghi chú', 'Mã'];
    const wpHeaderCells = wpHeaders
      .map((h) => `<Cell ss:StyleID="sTableHeader"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
      .join('');

    const wpRowsXml = waypointRows
      .filter((r) => String(r.id).includes('-WP'))
      .map((r, idx) => {
        const rv = r.rawValues ?? {};
        const styleId = r.severityLevel === 'CRITICAL' ? 'sCellCritical' : 'sCellNormal';
        const intStyleId = r.severityLevel === 'CRITICAL' ? 'sNumCritical' : 'sNumNormal';
        const decStyleId = r.severityLevel === 'CRITICAL' ? 'sDec1Critical' : 'sDec1Normal';
        const seqNum = typeof rv.seq === 'number' ? rv.seq : idx + 1;
        const altCell =
          typeof rv.altitudeM === 'number'
            ? `<Cell ss:StyleID="${decStyleId}"><Data ss:Type="Number">${rv.altitudeM}</Data></Cell>`
            : `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">—</Data></Cell>`;
        const spdCell =
          typeof rv.speedMS === 'number'
            ? `<Cell ss:StyleID="${decStyleId}"><Data ss:Type="Number">${rv.speedMS}</Data></Cell>`
            : `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">—</Data></Cell>`;
        return `<Row ss:Height="22">
          <Cell ss:StyleID="${intStyleId}"><Data ss:Type="Number">${seqNum}</Data></Cell>
          <Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(r.timestamp)}</Data></Cell>
          <Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(r.gpsCoordinates)}</Data></Cell>
          ${altCell}
          ${spdCell}
          <Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(r.statusLabel)}</Data></Cell>
          <Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(r.categoryLabel))}</Data></Cell>
          <Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(r.id)}</Data></Cell>
        </Row>`;
      })
      .join('\n');

    return `
  <Worksheet ss:Name="2_TomTatChuyenBay">
    <Table ss:DefaultRowHeight="22">
      <Column ss:Width="95"/><Column ss:Width="200"/><Column ss:Width="180"/><Column ss:Width="115"/>
      <Column ss:Width="115"/><Column ss:Width="95"/><Column ss:Width="150"/><Column ss:Width="115"/>
      <Row ss:Height="28">
        <Cell ss:MergeAcross="7" ss:StyleID="sTitleBanner">
          <Data ss:Type="String">TÓM TẮT CHUYẾN BAY &amp; LỘ TRÌNH WAYPOINTS — ${escapeXml(targetRev.uavId)}</Data>
        </Cell>
      </Row>
      <Row ss:Height="22">
        <Cell ss:MergeAcross="7" ss:StyleID="sMetaRow">
          <Data ss:Type="String">Nhiệm vụ: ${escapeXml(targetRev.missionTitle)} | Ngày trích xuất: ${escapeXml(nowStr)}</Data>
        </Cell>
      </Row>
      <Row ss:Height="24">${summaryHeaderCells}</Row>
      <Row ss:Height="24">${summaryValues}</Row>
      <Row ss:Height="14"/>
      <Row ss:Height="24">${wpHeaderCells}</Row>
      ${wpRowsXml}
    </Table>
  </Worksheet>`;
  };

  // Sheet đặc biệt tổng kết Nghiệm thu Mission (F17)
  const buildMissionReviewWorksheetXml = (): string => {
    const headers = [
      'Mã Mission',
      'Tên Nhiệm vụ Bay',
      'Phân khu (Zone)',
      'Thiết bị UAV',
      'Trạng thái Bay',
      'Kết quả Nghiệm thu (F17)',
      'Điểm Chất lượng',
      'Hạng',
      'Waypoints',
      'Pin cuối (%)',
      'Nhận xét Nghiệm thu',
    ];

    const headerCells = headers
      .map(
        (h) =>
          `<Cell ss:StyleID="sTableHeader"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`
      )
      .join('');

    const reviewRowsXml = reviews
      .map((rev) => {
        const styleId =
          rev.reviewDecision === 'NEEDS_REFLIGHT'
            ? 'sCellCritical'
            : rev.reviewDecision === 'PENDING_REVIEW'
              ? 'sCellWarning'
              : 'sCellNormal';
        const cells = [
          rev.missionCode,
          rev.missionTitle,
          rev.zoneName,
          rev.uavId,
          rev.operationalState,
          MISSION_REVIEW_DECISION_META[rev.reviewDecision].label,
          `${rev.overallScore}/100`,
          rev.qualityGrade,
          `${rev.completedWaypoints}/${rev.totalWaypoints}`,
          `${rev.endBatteryPercent}%`,
          rev.reviewSummaryNote,
        ]
          .map(
            (val) =>
              `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(sanitizeSpreadsheetCell(val))}</Data></Cell>`
          )
          .join('');
        return `<Row ss:Height="23">${cells}</Row>`;
      })
      .join('\n');

    return `
  <Worksheet ss:Name="2_TongQuanChuyenBay">
    <Table ss:DefaultRowHeight="20">
      <Column ss:Width="105"/><Column ss:Width="210"/><Column ss:Width="185"/><Column ss:Width="120"/>
      <Column ss:Width="110"/><Column ss:Width="160"/><Column ss:Width="105"/><Column ss:Width="60"/>
      <Column ss:Width="95"/><Column ss:Width="90"/><Column ss:Width="280"/>
      <Row ss:Height="28">
        <Cell ss:MergeAcross="10" ss:StyleID="sTitleBanner">
          <Data ss:Type="String">TỔNG KẾT &amp; NGHIỆM THU NHIỆM VỤ BAY UAV (F17)</Data>
        </Cell>
      </Row>
      <Row ss:Height="20">
        <Cell ss:MergeAcross="10" ss:StyleID="sMetaRow">
          <Data ss:Type="String">SmartFarm IoT &amp; UAV Platform | Ngày trích xuất: ${escapeXml(nowStr)}</Data>
        </Cell>
      </Row>
      <Row ss:Height="24">${headerCells}</Row>
      ${reviewRowsXml}
    </Table>
  </Worksheet>`;
  };

  let worksheetsXml = '';
  let sheetCount = 1;

  if (config.datasetType === 'FULL_WORKBOOK') {
    const sensorRows = filteredRows.filter((r) => r.datasetType === 'SENSOR_TELEMETRY');
    const collectedCount = sensorRows.filter((r) => r.rawValues?.hasData === 1).length;
    sheetCount = 4;
    worksheetsXml = [
      buildSensorPacketWorksheetXml(
        '1_GoiTinCamBien_UAV',
        'DỮ LIỆU GÓI TIN CẢM BIẾN UAV THU THẬP (4 GÓI / KHU VỰC · 5 CHỈ SỐ)',
        `Ngày xuất: ${nowStr} | Khu vực: ${config.zoneFilter} | Đã thu: ${collectedCount}/${sensorRows.length} gói tin cảm biến`,
        sensorRows
      ),
      buildMissionReviewWorksheetXml(),
      buildDataWorksheetXml(
        '3_CanhBao_F08',
        'BẢNG TỔNG HỢP CẢNH BÁO VƯỢT NGƯỠNG (F08)',
        filteredRows.filter((r) => r.datasetType === 'ALERT_REPORT'),
        resolveColumnsForDataset('ALERT_REPORT', false)
      ),
      buildDataWorksheetXml(
        '4_LichSuSyncUAV',
        'LỊCH SỬ ĐỒNG BỘ DỮ LIỆU UAV → BROKER',
        filteredRows.filter((r) => r.datasetType === 'UAV_OFFLINE_SYNC'),
        resolveColumnsForDataset('UAV_OFFLINE_SYNC', false)
      ),
    ].join('\n');
  } else if (
    config.datasetType === 'MISSION_FLIGHT_NOTES' &&
    config.missionIdFilter &&
    config.missionIdFilter !== 'ALL' &&
    reviews.length > 0
  ) {
    const targetRev = reviews[0];
    const collectedCount = singleFlightSensorRows.filter((r) => r.rawValues?.hasData === 1).length;
    const sheets: string[] = [];
    if (singleFlightSensorRows.length > 0) {
      sheets.push(
        buildSensorPacketWorksheetXml(
          '1_GoiTinCamBien_UAV',
          `GÓI TIN CẢM BIẾN THU ĐƯỢC — ${targetRev.uavId} (${targetRev.zoneName.toUpperCase()})`,
          `Nhiệm vụ: ${targetRev.missionTitle} | Trạng thái: ${targetRev.operationalState} | Pin cuối: ${targetRev.endBatteryPercent}% | Đã thu: ${collectedCount}/${singleFlightSensorRows.length} gói tin | Ngày xuất: ${nowStr}`,
          singleFlightSensorRows
        )
      );
    }
    sheets.push(buildCompactMissionWorksheetXml(targetRev, filteredRows));
    sheetCount = sheets.length;
    worksheetsXml = sheets.join('\n');
  } else if (config.datasetType === 'SENSOR_TELEMETRY') {
    const collectedCount = filteredRows.filter((r) => r.rawValues?.hasData === 1).length;
    sheetCount = 1;
    worksheetsXml = buildSensorPacketWorksheetXml(
      '1_GoiTinCamBien_UAV',
      'BẢNG GÓI TIN CẢM BIẾN 5 CHỈ SỐ (NHIỆT ĐỘ · ẨM KK · ẨM ĐẤT · ÁNH SÁNG · ĐỘ PH)',
      `Ngày xuất: ${nowStr} | Khu vực: ${config.zoneFilter} | Đã thu: ${collectedCount}/${filteredRows.length} gói tin`,
      filteredRows
    );
  } else {
    const meta = EXPORT_DATASET_CATALOG[config.datasetType];
    worksheetsXml = buildDataWorksheetXml(
      meta.sheetName,
      `BÁO CÁO SMARTFARM IOT & UAV — ${meta.label.toUpperCase()}`,
      filteredRows,
      resolveColumnsForDataset(config.datasetType, true)
    );
  }

  const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <DocumentProperties xmlns="urn:schemas-microsoft-com:office:office">
  <Author>SmartFarm IoT &amp; UAV Platform</Author>
  <Company>SmartFarm IoT &amp; UAV Platform</Company>
  <Created>${new Date().toISOString()}</Created>
 </DocumentProperties>
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal">
   <Alignment ss:Vertical="Center"/>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Color="#0F172A"/>
  </Style>
  <Style ss:ID="sTitleBanner">
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Font ss:FontName="Segoe UI" ss:Size="12" ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#0F172A" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sMetaRow">
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Font ss:FontName="Segoe UI" ss:Size="9.5" ss:Italic="1" ss:Color="#1E293B"/>
   <Interior ss:Color="#E0F2FE" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sTableHeader">
   <Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#0284C7"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#0284C7"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#0284C7"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#0284C7"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#0369A1" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sCellNormal">
   <Alignment ss:Vertical="Center" ss:WrapText="1"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Color="#0F172A"/>
  </Style>
  <Style ss:ID="sCellWarning">
   <Alignment ss:Vertical="Center" ss:WrapText="1"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Color="#92400E"/>
   <Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sCellCritical">
   <Alignment ss:Vertical="Center" ss:WrapText="1"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCA5A5"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCA5A5"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCA5A5"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Bold="1" ss:Color="#991B1B"/>
   <Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sNumNormal">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Color="#0F172A"/>
  </Style>
  <Style ss:ID="sNumWarning">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCD34D"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Color="#92400E"/>
   <Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sNumCritical">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCA5A5"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCA5A5"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#FCA5A5"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Bold="1" ss:Color="#991B1B"/>
   <Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sSummaryRow">
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#0284C7"/>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#0284C7"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#BAE6FD"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#BAE6FD"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Bold="1" ss:Color="#0C4A6E"/>
   <Interior ss:Color="#E0F2FE" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="sSummaryNum">
   <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#0284C7"/>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#0284C7"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#BAE6FD"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#BAE6FD"/>
   </Borders>
   <Font ss:FontName="Segoe UI" ss:Size="10" ss:Bold="1" ss:Color="#0C4A6E"/>
   <Interior ss:Color="#E0F2FE" ss:Pattern="Solid"/>
   <NumberFormat ss:Format="0"/>
  </Style>
  <Style ss:ID="sDec1Normal" ss:Parent="sNumNormal">
   <NumberFormat ss:Format="0.0"/>
  </Style>
  <Style ss:ID="sDec1Warning" ss:Parent="sNumWarning">
   <NumberFormat ss:Format="0.0"/>
  </Style>
  <Style ss:ID="sDec1Critical" ss:Parent="sNumCritical">
   <NumberFormat ss:Format="0.0"/>
  </Style>
  <Style ss:ID="sDec2Normal" ss:Parent="sNumNormal">
   <NumberFormat ss:Format="0.00"/>
  </Style>
  <Style ss:ID="sDec2Warning" ss:Parent="sNumWarning">
   <NumberFormat ss:Format="0.00"/>
  </Style>
  <Style ss:ID="sDec2Critical" ss:Parent="sNumCritical">
   <NumberFormat ss:Format="0.00"/>
  </Style>
  <Style ss:ID="sSummaryDec1" ss:Parent="sSummaryNum">
   <NumberFormat ss:Format="0.0"/>
  </Style>
  <Style ss:ID="sSummaryDec2" ss:Parent="sSummaryNum">
   <NumberFormat ss:Format="0.00"/>
  </Style>
 </Styles>
 ${worksheetsXml}
</Workbook>`;

  return { xmlContent, sheetCount };
}

/**
 * Tạo nội dung CSV chuẩn RFC-4180 kèm UTF-8 BOM (\uFEFF) để mở trong Excel không lỗi dấu tiếng Việt
 */
function generateUtf8BomCsv(
  config: ExcelExportFilterConfig,
  filteredRows: NormalizedExportRow[]
): string {
  const activeCols = EXPORT_DATASET_CATALOG[config.datasetType].defaultColumns.filter(
    (col) =>
      config.selectedColumnKeys.length === 0 ||
      config.selectedColumnKeys.includes(col.key)
  );

  const escapeCsvCell = (val: unknown): string => {
    const safeVal = sanitizeSpreadsheetCell(
      val as string | number | null | undefined
    );
    const str = safeVal.replace(/"/g, '""');
    return `"${str}"`;
  };

  const lines: string[] = [];
  if (config.includeSummaryHeader) {
    lines.push(
      escapeCsvCell(
        `SMARTFARM IOT & UAV PLATFORM - ${EXPORT_DATASET_CATALOG[config.datasetType].label}`
      )
    );
    lines.push(
      escapeCsvCell(
        `Khu vực: ${config.zoneFilter} | Khung giờ: ${config.timeRange} | Số bản ghi: ${filteredRows.length}`
      )
    );
  }

  lines.push(activeCols.map((col) => escapeCsvCell(col.header)).join(','));

  for (const row of filteredRows) {
    const rowCells = activeCols.map((col) => {
      const value = (row as unknown as Record<string, unknown>)[col.key] ?? '';
      return escapeCsvCell(value);
    });
    lines.push(rowCells.join(','));
  }

  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Tạo báo cáo HTML chuẩn in PDF cho chức năng Xuất Báo cáo In / PDF
 */
function generatePrintableHtmlReport(
  config: ExcelExportFilterConfig,
  filteredRows: NormalizedExportRow[],
  reviews: MissionReviewRecord[]
): string {
  const meta = EXPORT_DATASET_CATALOG[config.datasetType];
  const activeCols = meta.defaultColumns.filter(
    (col) =>
      config.selectedColumnKeys.length === 0 ||
      config.selectedColumnKeys.includes(col.key)
  );

  const thHtml = activeCols
    .map((c) => `<th>${escapeXml(c.header)}</th>`)
    .join('');

  const trHtml = filteredRows
    .map((r) => {
      const rowClass =
        r.severityLevel === 'CRITICAL'
          ? 'row-critical'
          : r.severityLevel === 'WARNING'
            ? 'row-warning'
            : '';
      const tds = activeCols
        .map((c) => {
          const val = (r as unknown as Record<string, unknown>)[c.key] ?? '';
          return `<td>${escapeXml(String(val))}</td>`;
        })
        .join('');
      return `<tr class="${rowClass}">${tds}</tr>`;
    })
    .join('\n');

  const reviewCardsHtml = reviews
    .map(
      (rev) => `
      <div class="rev-card">
        <div><strong>${escapeXml(rev.missionCode)} — ${escapeXml(rev.missionTitle)}</strong></div>
        <div>UAV: ${escapeXml(rev.uavId)} | Khu vực: ${escapeXml(rev.zoneName)} | Điểm chất lượng: <strong>${rev.overallScore}/100 (Hạng ${rev.qualityGrade})</strong> | Trạng thái: <strong>${escapeXml(MISSION_REVIEW_DECISION_META[rev.reviewDecision].label)}</strong></div>
        <div>Nhận xét: ${escapeXml(rev.reviewSummaryNote)}</div>
      </div>`
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>Báo Cáo SmartFarm - ${escapeXml(meta.shortLabel)}</title>
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; margin: 28px; }
    .banner { background: #0f172a; color: #fff; padding: 18px 22px; border-radius: 10px; margin-bottom: 18px; }
    .banner h1 { margin: 0 0 6px 0; font-size: 20px; color: #38bdf8; }
    .banner p { margin: 0; font-size: 12.5px; color: #cbd5e1; }
    h2 { font-size: 15px; color: #0369a1; border-bottom: 2px solid #0284c7; padding-bottom: 6px; margin-top: 20px; }
    .rev-card { border: 1px solid #cbd5e1; border-left: 4px solid #0284c7; border-radius: 6px; padding: 10px 14px; margin-bottom: 10px; font-size: 12.5px; line-height: 1.5; background: #f8fafc; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; margin-top: 10px; }
    th { background: #0369a1; color: #fff; padding: 8px 10px; text-align: left; border: 1px solid #0284c7; }
    td { padding: 7px 10px; border: 1px solid #cbd5e1; vertical-align: top; }
    .row-critical { background: #fee2e2; color: #991b1b; font-weight: 600; }
    .row-warning { background: #fef3c7; color: #92400e; }
  </style>
</head>
<body>
  <div class="banner">
    <h1>HỆ THỐNG SMARTFARM IOT &amp; UAV PLATFORM — BÁO CÁO NGHIỆM THU &amp; TRÍCH XUẤT DỮ LIỆU (F11 / F17)</h1>
    <p>Phân hệ: ${escapeXml(meta.label)} | Thời gian: ${escapeXml(new Date().toLocaleString('vi-VN'))}</p>
  </div>
  <h2>1. Tổng kết Nghiệm thu Nhiệm vụ Bay UAV (Mission Review Summary - F17)</h2>
  ${reviewCardsHtml}
  <h2>2. Bảng Dữ liệu Chi tiết (${filteredRows.length} bản ghi)</h2>
  <table>
    <thead><tr>${thHtml}</tr></thead>
    <tbody>${trHtml}</tbody>
  </table>
</body>
</html>`;
}

// ============================================================================
// 6. ĐỐI TƯỢNG DỊCH VỤ HYBRID REST API + CLIENT FALLBACK
// ============================================================================

export const missionReviewExportApi = {
  /**
   * Tải danh sách hồ sơ Nghiệm thu Nhiệm vụ Bay (F17)
   * Đồng bộ tự động các Note Mission mới nhất từ Sprint 7 (flightMonitorService)
   */
  async getMissionReviews(): Promise<MissionReviewRecord[]> {
    const storedReviews = loadStoredMissionReviews();

    // Đồng bộ Note Mission & trạng thái mới nhất từ Sprint 7 (LTJ-34) nếu có
    try {
      const [liveSessions, liveNotes] = await Promise.all([
        fetchFlightSessions(),
        fetchMissionNotes(),
      ]);

      const matchNotesForMission = (missionCode: string, missionIdStr: string) =>
        liveNotes
          .filter(
            (n) =>
              n.missionCode === missionCode ||
              n.missionCode === missionIdStr ||
              String(n.missionId) === missionIdStr
          )
          .map(mapLiveNoteToFieldNote);

      if (liveSessions && liveSessions.length > 0) {
        const mergedFromLive = liveSessions.map((session) => {
          const rev =
            storedReviews.find(
              (r) =>
                r.missionCode === session.missionCode ||
                r.missionId === String(session.missionId) ||
                r.missionId === session.missionCode
            ) ??
            storedReviews.find(
              (r) => r.uavId.toUpperCase() === session.uavId.toUpperCase()
            );

          const liveSynced = buildPendingReviewFromSession(session);
          const mappedNotes = matchNotesForMission(
            session.missionCode,
            String(session.missionId)
          );

          const preserveSignedReview =
            Boolean(rev) &&
            rev!.reviewedAt !== null &&
            session.missionName === rev!.missionTitle &&
            session.totalWaypoints === rev!.totalWaypoints;

          return {
            ...liveSynced,
            missionId: session.missionCode,
            missionCode: session.missionCode,
            endBatteryPercent: Math.round(session.batteryPercent),
            reviewDecision: preserveSignedReview ? rev!.reviewDecision : liveSynced.reviewDecision,
            rubricScores: preserveSignedReview ? rev!.rubricScores : liveSynced.rubricScores,
            overallScore: preserveSignedReview ? rev!.overallScore : liveSynced.overallScore,
            qualityGrade: preserveSignedReview ? rev!.qualityGrade : liveSynced.qualityGrade,
            reviewerName: preserveSignedReview ? rev!.reviewerName : liveSynced.reviewerName,
            reviewerRole: preserveSignedReview ? rev!.reviewerRole : liveSynced.reviewerRole,
            reviewedAt: preserveSignedReview ? rev!.reviewedAt : liveSynced.reviewedAt,
            reviewSummaryNote: preserveSignedReview
              ? rev!.reviewSummaryNote
              : liveSynced.reviewSummaryNote,
            correctiveActionPlan: preserveSignedReview
              ? rev!.correctiveActionPlan
              : liveSynced.correctiveActionPlan,
            fieldNotesSummary: mappedNotes,
          };
        });

        saveStoredMissionReviews(mergedFromLive);
        return mergedFromLive;
      }

      const fallback = deduplicateMissionReviews(storedReviews).map((rev) => {
        const normalizedCode = rev.missionCode.startsWith('MSN-DALAT-')
          ? rev.missionId
          : rev.missionCode;
        return {
          ...rev,
          missionCode: normalizedCode,
          fieldNotesSummary: matchNotesForMission(normalizedCode, rev.missionId),
        };
      });

      saveStoredMissionReviews(fallback);
      return fallback;
    } catch {
      return storedReviews;
    }
  },

  /**
   * Cập nhật chấm điểm 5 tiêu chí và phê duyệt kết quả Nghiệm thu Mission (F17)
   * Đồng bộ lên Backend Dev 2 (PUT /uav/missions/{id}/review) rồi merge an toàn vào bản ghi đầy đủ
   */
  async submitMissionReview(
    payload: SubmitMissionReviewPayload
  ): Promise<MissionReviewRecord> {
    let backendReviewedAt: string | null = null;
    try {
      const response = await apiRequest<{ reviewedAt?: string }>(
        `/uav/missions/${encodeURIComponent(payload.missionId)}/review`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        }
      );
      if (response.data && typeof response.data.reviewedAt === 'string') {
        backendReviewedAt = response.data.reviewedAt;
      }
    } catch {
      // Fallback sang Hybrid LocalStorage khi Backend offline
    }

    const allReviews = loadStoredMissionReviews();
    const updatedList = allReviews.map((rev) => {
      if (rev.missionId !== payload.missionId) return rev;
      const newScore = calculateOverallMissionScore(
        payload.rubricScores,
        rev.errorWaypoints
      );
      const newGrade = determineQualityGrade(newScore);

      return {
        ...rev,
        reviewDecision: payload.reviewDecision,
        rubricScores: { ...payload.rubricScores },
        overallScore: newScore,
        qualityGrade: newGrade,
        reviewerName: payload.reviewerName.trim() || rev.reviewerName,
        reviewerRole: payload.reviewerRole.trim() || rev.reviewerRole,
        reviewSummaryNote: payload.reviewSummaryNote.trim() || rev.reviewSummaryNote,
        correctiveActionPlan:
          payload.correctiveActionPlan.trim() || rev.correctiveActionPlan,
        reviewedAt: backendReviewedAt || new Date().toISOString(),
      };
    });

    saveStoredMissionReviews(updatedList);
    const updated = updatedList.find((r) => r.missionId === payload.missionId);
    if (!updated) {
      throw new Error('Không tìm thấy hồ sơ nhiệm vụ bay cần nghiệm thu.');
    }
    return updated;
  },

  /**
   * Thực thi Xuất file Excel (.xls / .xlsx), CSV, JSON hoặc Báo cáo In (F11)
   * Kết nối Backend Apache POI endpoint trước, tự động fallback sang Hybrid Multi-Sheet Engine
   */
  async executeFileExport(
    config: ExcelExportFilterConfig,
    filteredRows: NormalizedExportRow[],
    reviews: MissionReviewRecord[],
    singleFlightSensorRows: NormalizedExportRow[] = []
  ): Promise<{
    historyItem: ExportExecutionHistoryItem;
    updatedHistory: ExportExecutionHistoryItem[];
  }> {
    if (filteredRows.length === 0) {
      throw new Error('Không có bản ghi nào khớp bộ lọc để xuất báo cáo.');
    }

    const rowsToExport =
      filteredRows.length > MAX_CLIENT_EXPORT_ROWS
        ? filteredRows.slice(0, MAX_CLIENT_EXPORT_ROWS)
        : filteredRows;

    const meta = EXPORT_DATASET_CATALOG[config.datasetType];
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const safePrefix = (config.customFileNamePrefix || 'SmartFarm_BaoCao')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_');

    let executionSource: 'BACKEND_POI_API' | 'HYBRID_CLIENT_ENGINE' =
      'HYBRID_CLIENT_ENGINE';
    let blob: Blob | null = null;
    let sheetCount = config.datasetType === 'FULL_WORKBOOK' ? 5 : 1;
    let extension = 'xls';

    // Thử gọi Backend Apache POI Excel / OpenPDF API (LTJ-37) nếu Backend đang chạy
    let openedPrintDialog = false;
    try {
      const token = localStorage.getItem('accessToken');
      const zoneIdMap: Record<string, string> = {
        'ZONE-A': '1',
        'ZONE-B': '2',
        'ZONE-C': '3',
      };
      const mappedZoneId = zoneIdMap[config.zoneFilter];

      let backendUrl: string | null = null;
      if (config.fileFormat === 'XLSX') {
        if (config.datasetType === 'FULL_WORKBOOK') {
          backendUrl = `${API_BASE_URL}/reports/export/full-workbook`;
        } else if (config.datasetType === 'SENSOR_TELEMETRY') {
          const params = new URLSearchParams({ type: 'sensors' });
          if (mappedZoneId) params.set('zoneId', mappedZoneId);
          backendUrl = `${API_BASE_URL}/reports/export/excel?${params.toString()}`;
        } else if (config.datasetType === 'ALERT_REPORT') {
          const params = new URLSearchParams({ type: 'alerts' });
          if (mappedZoneId) params.set('zoneId', mappedZoneId);
          backendUrl = `${API_BASE_URL}/reports/export/excel?${params.toString()}`;
        } else if (config.datasetType === 'UAV_OFFLINE_SYNC') {
          backendUrl = `${API_BASE_URL}/reports/export/uav-sync?format=xlsx`;
        } else if (
          config.datasetType === 'MISSION_FLIGHT_NOTES' &&
          (!config.missionIdFilter || config.missionIdFilter === 'ALL')
        ) {
          const params = new URLSearchParams({ format: 'xlsx' });
          backendUrl = `${API_BASE_URL}/reports/export/missions?${params.toString()}`;
        }
      } else if (
        config.fileFormat === 'HTML_PRINT' &&
        (config.datasetType === 'SENSOR_TELEMETRY' ||
          config.datasetType === 'ALERT_REPORT')
      ) {
        const typeParam =
          config.datasetType === 'ALERT_REPORT' ? 'alerts' : 'sensors';
        const params = new URLSearchParams({ type: typeParam });
        if (mappedZoneId) params.set('zoneId', mappedZoneId);
        backendUrl = `${API_BASE_URL}/reports/export/pdf?${params.toString()}`;
      }

      if (backendUrl) {
        const response = await fetch(backendUrl, {
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok) {
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          const isValidExcel =
            config.fileFormat === 'XLSX' &&
            (contentType.includes('spreadsheetml') ||
              contentType.includes('ms-excel') ||
              contentType.includes('application/octet-stream'));
          const isValidPdf =
            config.fileFormat === 'HTML_PRINT' &&
            contentType.includes('application/pdf');

          if (isValidExcel || isValidPdf) {
            const fetchedBlob = await response.blob();
            if (fetchedBlob.size > 100) {
              blob = fetchedBlob;
              executionSource = 'BACKEND_POI_API';
              extension = isValidPdf ? 'pdf' : 'xlsx';
            }
          }
        }
      }
    } catch {
      // Sử dụng Hybrid Client Multi-Sheet Engine
    }

    if (!blob) {
      if (config.fileFormat === 'XLSX') {
        const { xmlContent, sheetCount: sc } = generateMultiSheetExcelXml(
          config,
          rowsToExport,
          reviews,
          singleFlightSensorRows
        );
        sheetCount = sc;
        extension = 'xls';
        // Không chèn \uFEFF (BOM) trước <?xml ...?> để Excel không cảnh báo sai định dạng
        blob = new Blob([xmlContent], {
          type: 'application/vnd.ms-excel;charset=utf-8',
        });
      } else if (config.fileFormat === 'CSV') {
        const csvContent = generateUtf8BomCsv(config, rowsToExport);
        extension = 'csv';
        blob = new Blob([csvContent], {
          type: 'text/csv;charset=utf-8',
        });
      } else if (config.fileFormat === 'JSON') {
        const jsonPayload = {
          exportMetadata: {
            project: 'SmartFarm IoT & UAV Platform',
            sprintTask: 'Sprint 8 - LTJ-39 (F11 & F17)',
            exportedAt: new Date().toISOString(),
            datasetType: config.datasetType,
            datasetLabel: meta.label,
            zoneFilter: config.zoneFilter,
            timeRange: config.timeRange,
            missionIdFilter: config.missionIdFilter,
            totalRecords: rowsToExport.length,
          },
          missionReviewsSummary:
            config.datasetType === 'FULL_WORKBOOK' ||
            config.datasetType === 'MISSION_FLIGHT_NOTES'
              ? reviews
              : undefined,
          records: rowsToExport,
        };
        extension = 'json';
        blob = new Blob([JSON.stringify(jsonPayload, null, 2)], {
          type: 'application/json;charset=utf-8',
        });
      } else {
        const htmlContent = generatePrintableHtmlReport(
          config,
          rowsToExport,
          reviews
        );
        extension = 'html';
        blob = new Blob([htmlContent], {
          type: 'text/html;charset=utf-8',
        });
        // Mở cửa sổ xem trước & kích hoạt hộp thoại In / Lưu PDF của trình duyệt
        if (typeof window !== 'undefined') {
          const printWindow = window.open('', '_blank', 'width=1024,height=768');
          if (printWindow) {
            printWindow.document.open();
            printWindow.document.write(htmlContent);
            printWindow.document.close();
            printWindow.focus();
            window.setTimeout(() => {
              try {
                printWindow.print();
              } catch {
                // Ignore print dialog cancellation
              }
            }, 350);
            openedPrintDialog = true;
          }
        }
      }
    }

    const fileName = `${safePrefix}_${meta.sheetName}_${dateStamp}.${extension}`;
    const fileSizeKb = Number(Math.max(1.2, blob.size / 1024).toFixed(1));

    // Kích hoạt tải xuống trình duyệt (bỏ qua nếu đã mở cửa sổ In/PDF thành công)
    if (typeof window !== 'undefined' && !openedPrintDialog) {
      const downloadUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 2500);
    }

    const historyItem: ExportExecutionHistoryItem = {
      id: `EXP-${Date.now().toString().slice(-6)}`,
      fileName,
      datasetType: config.datasetType,
      datasetLabel: meta.shortLabel,
      fileFormat: config.fileFormat,
      rowCount:
        config.datasetType === 'FULL_WORKBOOK'
          ? rowsToExport.length + reviews.length
          : rowsToExport.length,
      sheetCount,
      fileSizeKb,
      zoneFilter: config.zoneFilter,
      timeRange: config.timeRange,
      exportedBy: 'Nguyễn Trường An (Dev 4)',
      exportedAt: new Date().toISOString(),
      executionSource,
    };

    const updatedHistory = appendExportHistoryItem(historyItem);
    return { historyItem, updatedHistory };
  },

  /**
   * Xuất nhanh ngay lập tức file Excel (.xls) cho 1 chuyến bay vừa hoàn tất từ dữ liệu
   * đã có sẵn trong Redux/bộ nhớ (không gọi lại API mạng lúc người dùng bấm nút).
   */
  exportCompletedFlightInstant(
    session: UavFlightSession,
    notes: MissionNote[],
    liveSensors: RealtimeSensorNode[],
    cachedReviews: MissionReviewRecord[],
    cachedPreviewRows: NormalizedExportRow[],
    selectedColumnKeys: string[],
    freshZoneSensors: NormalizedExportRow[] = []
  ): {
    historyItem: ExportExecutionHistoryItem;
    updatedHistory: ExportExecutionHistoryItem[];
  } {
    const matchedCached = cachedReviews.find(
      (r) =>
        r.missionCode === session.missionCode ||
        r.missionId === session.missionCode ||
        r.uavId.toUpperCase() === session.uavId.toUpperCase()
    );
    const collectedFromFresh = freshZoneSensors.filter(
      (r) => r.rawValues?.hasData === 1
    ).length;
    const liveReview = buildPendingReviewFromSession(session, collectedFromFresh);
    const mappedNotes = notes
      .filter(
        (n) =>
          n.missionCode === session.missionCode ||
          n.missionCode === String(session.missionId) ||
          String(n.missionId) === String(session.missionId)
      )
      .map(mapLiveNoteToFieldNote);

    const preserveSigned =
      Boolean(matchedCached) &&
      matchedCached!.reviewedAt !== null &&
      session.missionName === matchedCached!.missionTitle &&
      session.totalWaypoints === matchedCached!.totalWaypoints;

    const review: MissionReviewRecord = preserveSigned
      ? { ...matchedCached!, fieldNotesSummary: mappedNotes }
      : { ...liveReview, fieldNotesSummary: mappedNotes };

    const { zoneTag } = mapSensorZoneDisplay(session.zoneId);
    const cachedZoneSensors = cachedPreviewRows.filter(
      (r) =>
        r.datasetType === 'SENSOR_TELEMETRY' &&
        (String(r.rawValues?.zoneTag ?? '') === zoneTag ||
          Number(r.rawValues?.zoneId ?? -1) === session.zoneId)
    );
    const liveZoneSensors = buildSensorRowsFromNodes(
      liveSensors.filter((s) => s.zoneId === session.zoneId)
    );

    const singleFlightSensorRows =
      freshZoneSensors.length > 0
        ? freshZoneSensors
        : selectNewestZoneSensorRows([
            liveZoneSensors,
            cachedZoneSensors,
          ]);

    const flightRows = buildMissionFlightNoteRows([review]);
    const rowsToExport =
      flightRows.length > 0
        ? flightRows
        : singleFlightSensorRows;

    const config: ExcelExportFilterConfig = {
      datasetType: 'MISSION_FLIGHT_NOTES',
      fileFormat: 'XLSX',
      timeRange: 'ALL',
      zoneFilter: 'ALL',
      missionIdFilter: review.missionId,
      alertSeverityFilter: 'ALL',
      searchKeyword: '',
      includeSummaryHeader: true,
      includeTelemetrySnapshot: true,
      selectedColumnKeys,
      customFileNamePrefix: `BaoCao_ChuyenBay_${session.uavId}`,
    };

    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const safePrefix = config.customFileNamePrefix.replace(/[^a-zA-Z0-9_-]/g, '_');
    const meta = EXPORT_DATASET_CATALOG.MISSION_FLIGHT_NOTES;
    const { xmlContent, sheetCount } = generateMultiSheetExcelXml(
      config,
      rowsToExport,
      [review],
      singleFlightSensorRows
    );
    const blob = new Blob([xmlContent], {
      type: 'application/vnd.ms-excel;charset=utf-8',
    });

    const fileName = `${safePrefix}_${meta.sheetName}_${dateStamp}.xls`;
    const fileSizeKb = Number(Math.max(1.2, blob.size / 1024).toFixed(1));

    if (typeof window !== 'undefined') {
      const downloadUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 2500);
    }

    const historyItem: ExportExecutionHistoryItem = {
      id: `EXP-${Date.now().toString().slice(-6)}`,
      fileName,
      datasetType: 'MISSION_FLIGHT_NOTES',
      datasetLabel: meta.shortLabel,
      fileFormat: 'XLSX',
      rowCount: rowsToExport.length,
      sheetCount,
      fileSizeKb,
      zoneFilter: 'ALL',
      timeRange: 'ALL',
      exportedBy: 'Kỹ thuật viên trực trạm',
      exportedAt: new Date().toISOString(),
      executionSource: 'HYBRID_CLIENT_ENGINE',
    };

    const updatedHistory = appendExportHistoryItem(historyItem);
    return { historyItem, updatedHistory };
  },

  /**
   * Khôi phục dữ liệu mẫu mặc định cho Sprint 8
   */
  async resetMissionReviewsToDefault(): Promise<MissionReviewRecord[]> {
    saveStoredMissionReviews(INITIAL_MISSION_REVIEWS);
    return await this.getMissionReviews();
  },
};

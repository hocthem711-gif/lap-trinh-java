/**
 * Unit Test — So sánh 2 Zone (F07) & Lịch sử Sync UAV (LTJ-24) + Cấu hình API
 * Author: Quatrungvoon (Nguyễn Trường An - Dev 4)
 */
import { describe, expect, it } from 'vitest';
import {
  bucketizeRows,
  buildBucketPlan,
  buildSyncSessionId,
  computeSeriesStats,
  computeUavZonePacketComparison,
  createSeededRandom,
  evaluateZoneAnomaly,
  formatDuration,
  normalizeUavSyncSessions,
  roundTo,
} from '../analyticsService';
import type { UavSyncSession } from '../../types/analytics';
import { DEFAULT_API_BASE_URL, normalizeApiBaseUrl } from '../../config/apiConfig';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

describe('createSeededRandom — Mulberry32', () => {
  it('cùng seed sinh cùng dãy số và giá trị nằm trong [0, 1)', () => {
    const a = createSeededRandom(2026);
    const b = createSeededRandom(2026);
    for (let i = 0; i < 50; i++) {
      const va = a();
      expect(va).toBe(b());
      expect(va).toBeGreaterThanOrEqual(0);
      expect(va).toBeLessThan(1);
    }
  });
});

describe('roundTo', () => {
  it('làm tròn theo số chữ số thập phân', () => {
    expect(roundTo(3.14159, 2)).toBe(3.14);
    expect(roundTo(2.5, 0)).toBe(3);
  });
});

describe('buildBucketPlan — chia khung thời gian', () => {
  const now = new Date(2026, 10, 28, 10, 30, 0);

  it('24H → 24 khung 1 giờ, khung cuối là giờ hiện tại', () => {
    const plan = buildBucketPlan('24H', now);
    expect(plan.count).toBe(24);
    expect(plan.hourly).toBe(true);
    expect(plan.bucketMs).toBe(HOUR_MS);
    expect(plan.start.getTime()).toBe(new Date(2026, 10, 28, 10, 0, 0).getTime() - 23 * HOUR_MS);
  });

  it('7D và 30D → khung theo ngày', () => {
    expect(buildBucketPlan('7D', now)).toMatchObject({ count: 7, bucketMs: DAY_MS, hourly: false });
    expect(buildBucketPlan('30D', now)).toMatchObject({ count: 30, bucketMs: DAY_MS, hourly: false });
  });

  it('1H → 12 khung 5 phút', () => {
    const plan = buildBucketPlan('1H', now);
    expect(plan.count).toBe(12);
    expect(plan.bucketMs).toBe(5 * 60_000);
    expect(plan.showMinutes).toBe(true);
  });
});

describe('computeSeriesStats — bỏ qua điểm null', () => {
  it('tính đúng avg / min / max / latest / count', () => {
    const points = [10, null, 20, 30].map((value, i) => ({
      timestamp: String(i),
      label: String(i),
      value,
    }));
    expect(computeSeriesStats(points, 1)).toEqual({ avg: 20, min: 10, max: 30, latest: 30, count: 3 });
  });

  it('trả về toàn 0 khi không có dữ liệu', () => {
    expect(computeSeriesStats([], 1)).toEqual({ avg: 0, min: 0, max: 0, latest: 0, count: 0 });
  });
});

describe('bucketizeRows — gom bản ghi Backend theo khung', () => {
  it('lấy trung bình trong khung và bỏ qua bản ghi ngoài phạm vi', () => {
    const plan = buildBucketPlan('24H', new Date(2026, 10, 28, 10, 30, 0));
    const inFirst = new Date(plan.start.getTime() + 30 * 60_000).toISOString();
    const outside = new Date(plan.start.getTime() - HOUR_MS).toISOString();
    const rows = [
      { sensorType: 'TEMPERATURE', zoneId: 1, value: 10, recordedAt: inFirst },
      { sensorType: 'TEMPERATURE', zoneId: 1, value: 20, recordedAt: inFirst },
      { sensorType: 'TEMPERATURE', zoneId: 1, value: 99, recordedAt: outside },
    ];
    const points = bucketizeRows(rows, plan, 1);
    expect(points).toHaveLength(24);
    expect(points[0].value).toBe(15);
    expect(points.slice(1).every((p) => p.value === null)).toBe(true);
  });
});

describe('Định dạng hiển thị Sync UAV', () => {
  it('formatDuration → "phút giây"', () => {
    expect(formatDuration(1508)).toBe('25 phút 08 giây');
  });

  it('buildSyncSessionId theo quy tắc SYNC-{uavId}-{epochSeconds}', () => {
    expect(buildSyncSessionId('UAV-001', new Date(1_700_000_000_000))).toBe('SYNC-UAV-001-1700000000');
  });
});

describe('normalizeApiBaseUrl — cấu hình VITE_API_BASE_URL', () => {
  it('dùng mặc định khi không khai báo hoặc rỗng', () => {
    expect(normalizeApiBaseUrl(undefined)).toBe(DEFAULT_API_BASE_URL);
    expect(normalizeApiBaseUrl('   ')).toBe(DEFAULT_API_BASE_URL);
  });

  it('bỏ khoảng trắng và dấu "/" thừa ở cuối', () => {
    expect(normalizeApiBaseUrl(' http://10.0.0.5:8080/api/v1/ ')).toBe('http://10.0.0.5:8080/api/v1');
  });
});

describe('computeUavZonePacketComparison — so sánh gói tin UAV theo Zone', () => {
  const mkSession = (id: number, zoneId: number, status: UavSyncSession['status'], total: number, synced: number): UavSyncSession => ({
    id,
    syncSessionId: `SYNC-UAV-00${id}-1700000000`,
    uavId: `UAV-00${id}`,
    uavName: `UAV ${id}`,
    zoneId,
    zoneName: `Zone ${zoneId}`,
    flightStartTime: '2026-12-08T10:00:00Z',
    flightEndTime: '2026-12-08T10:15:00Z',
    flightDurationSeconds: 900,
    totalRecords: total,
    syncedRecords: synced,
    batchSize: 10,
    batchCount: Math.ceil(total / 10),
    status,
    handshakeAt: '2026-12-08T10:16:00Z',
    lastBatchAt: '2026-12-08T10:16:30Z',
    completedAt: status === 'COMPLETED' ? '2026-12-08T10:17:00Z' : null,
    failedStep: null,
    errorMessage: null,
    records: [],
  });

  it('tổng hợp đúng số phiên, bản ghi, lô và tỷ lệ thành công theo zoneId', () => {
    const sessions = [
      mkSession(1, 1, 'COMPLETED', 30, 30),
      mkSession(2, 1, 'PARTIAL', 20, 10),
      mkSession(3, 2, 'COMPLETED', 40, 40),
    ];
    const z1 = computeUavZonePacketComparison(sessions, 1, 'Zone 1');
    expect(z1.totalSessions).toBe(2);
    expect(z1.completedSessions).toBe(1);
    expect(z1.partialSessions).toBe(1);
    expect(z1.totalRecords).toBe(50);
    expect(z1.syncedRecords).toBe(40);
    expect(z1.pendingRecords).toBe(10);
    expect(z1.totalBatches).toBe(5);
    expect(z1.successRate).toBe(80);
  });

  it('trả về toàn 0 khi zone chưa có phiên sync nào', () => {
    const empty = computeUavZonePacketComparison([], 99, 'Zone 99');
    expect(empty.totalSessions).toBe(0);
    expect(empty.successRate).toBe(0);
    expect(empty.latestSyncAt).toBeNull();
  });
});

describe('evaluateZoneAnomaly — phát hiện chênh lệch bất thường giữa các Zone (F07)', () => {
  it('cảnh báo bất thường khi chênh lệch nhiệt độ >= 3.0°C', () => {
    const res = evaluateZoneAnomaly('temperature', [
      { zoneName: 'Zone A', stats: { avg: 26.2, min: 24, max: 28, latest: 26, count: 10 } },
      { zoneName: 'Zone B', stats: { avg: 30.1, min: 28, max: 32, latest: 30, count: 10 } },
    ]);
    expect(res.isAnomaly).toBe(true);
    expect(res.spread).toBe(3.9);
  });

  it('báo ổn định khi chênh lệch nằm dưới ngưỡng', () => {
    const res = evaluateZoneAnomaly('temperature', [
      { zoneName: 'Zone A', stats: { avg: 26.5, min: 25, max: 28, latest: 26.5, count: 10 } },
      { zoneName: 'Zone B', stats: { avg: 27.8, min: 26, max: 29, latest: 27.8, count: 10 } },
    ]);
    expect(res.isAnomaly).toBe(false);
    expect(res.spread).toBe(1.3);
  });
});

describe('normalizeUavSyncSessions — lọc handshake rỗng & bản ghi xác nhận trùng', () => {
  it('loại bỏ handshake rỗng và dòng xác nhận 0/N ngay sau phiên đã đồng bộ đủ', () => {
    const base: Omit<UavSyncSession, 'id' | 'syncSessionId' | 'totalRecords' | 'syncedRecords' | 'status' | 'zoneId' | 'completedAt'> = {
      uavId: 'UAV-GAMMA-03',
      uavName: 'UAV Gamma 03',
      zoneName: 'Khu Vực 3 - Sơn La',
      flightStartTime: '2026-12-12T17:38:00Z',
      flightEndTime: '2026-12-12T17:53:00Z',
      flightDurationSeconds: 900,
      batchSize: 50,
      batchCount: 1,
      handshakeAt: '2026-12-12T17:53:00Z',
      lastBatchAt: '2026-12-12T17:53:00Z',
      failedStep: null,
      errorMessage: null,
      records: [],
    };
    const raw: UavSyncSession[] = [
      { ...base, id: 1, syncSessionId: 'uuid-handshake', zoneId: 0, totalRecords: 0, syncedRecords: 0, status: 'COMPLETED', completedAt: '2026-12-12T17:53:00Z' },
      { ...base, id: 2, syncSessionId: 'SYNC-UAV-GAMMA-03-1797072821', zoneId: 3, totalRecords: 4, syncedRecords: 0, status: 'COMPLETED', completedAt: '2026-12-12T17:53:01Z' },
      { ...base, id: 3, syncSessionId: 'SYNC-UAV-GAMMA-03-1797072820', zoneId: 3, totalRecords: 4, syncedRecords: 4, status: 'COMPLETED', completedAt: '2026-12-12T17:53:00Z' },
    ];
    const result = normalizeUavSyncSessions(raw, [{ id: 'UAV-GAMMA-03', name: 'UAV Thu Thập Gamma 03' }]);
    expect(result).toHaveLength(1);
    expect(result[0].syncSessionId).toBe('SYNC-UAV-GAMMA-03-1797072820');
    expect(result[0].syncedRecords).toBe(4);
  });
});

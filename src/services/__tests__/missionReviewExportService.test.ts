/**
 * Unit Test — Chấm điểm Nghiệm thu Mission (F17) & Bảo mật Xuất Excel (F11, CWE-1236)
 * Author: Quatrungvoon (Nguyễn Trường An - Dev 4)
 */
import { describe, expect, it } from 'vitest';
import {
  buildPacketRowsFromReceivedLog,
  calculateHaversineDistanceMeters,
  calculateOverallMissionScore,
  determineQualityGrade,
  escapeXml,
  sanitizeSpreadsheetCell,
  selectNewestZoneSensorRows,
} from '../missionReviewExportService';
import type {
  MissionReviewRubricScores,
  NormalizedExportRow,
} from '../../types/missionReviewExport';

const rubric = (score: number): MissionReviewRubricScores => ({
  flightPathAccuracy: score,
  sensorDataCompleteness: score,
  batteryEfficiencyRating: score,
  commLinkStability: score,
  safetyCompliance: score,
});

describe('calculateHaversineDistanceMeters — sai số GPS Drift', () => {
  it('trả về 0 khi trùng điểm và ~111,194.93 m cho 1 độ vĩ', () => {
    expect(calculateHaversineDistanceMeters(11.94, 108.46, 11.94, 108.46)).toBe(0);
    expect(calculateHaversineDistanceMeters(0, 0, 1, 0)).toBeCloseTo(111194.93, 1);
  });
});

describe('calculateOverallMissionScore — tổng trọng số 5 tiêu chí = 100%', () => {
  it('đạt 100 điểm khi mọi tiêu chí 100 và không có Waypoint lỗi', () => {
    expect(calculateOverallMissionScore(rubric(100), 0)).toBe(100);
  });

  it('trừ 4 điểm cho mỗi Waypoint lỗi', () => {
    expect(calculateOverallMissionScore(rubric(100), 2)).toBe(92);
  });

  it('kẹp kết quả trong khoảng [0, 100]', () => {
    expect(calculateOverallMissionScore(rubric(0), 5)).toBe(0);
    expect(calculateOverallMissionScore(rubric(150), 0)).toBe(100);
  });
});

describe('determineQualityGrade — xếp hạng S / A / B / C / D', () => {
  it.each([
    [90, 'S'],
    [89, 'A'],
    [80, 'A'],
    [79, 'B'],
    [70, 'B'],
    [69, 'C'],
    [55, 'C'],
    [54, 'D'],
  ])('%d điểm → hạng %s', (score, grade) => {
    expect(determineQualityGrade(score)).toBe(grade);
  });
});

describe('sanitizeSpreadsheetCell — chống CSV/Excel Formula Injection (CWE-1236)', () => {
  it.each(['=SUM(A1:A9)', '+1+1', '-2+3', '@cmd', '\tTAB', '\rCR'])(
    'thêm dấu nháy đơn trước ô nguy hiểm: %j',
    (payload) => {
      expect(sanitizeSpreadsheetCell(payload)).toBe(`'${payload}`);
    }
  );

  it('giữ nguyên dữ liệu an toàn và xử lý null/undefined', () => {
    expect(sanitizeSpreadsheetCell('Khu A - Nhiệt độ 25°C')).toBe('Khu A - Nhiệt độ 25°C');
    expect(sanitizeSpreadsheetCell(42)).toBe('42');
    expect(sanitizeSpreadsheetCell(null)).toBe('');
    expect(sanitizeSpreadsheetCell(undefined)).toBe('');
  });
});

describe('escapeXml — mã hóa ký tự đặc biệt cho SpreadsheetML', () => {
  it('mã hóa đủ 5 ký tự & < > " \'', () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;'
    );
  });
});

describe('selectNewestZoneSensorRows — ưu tiên dữ liệu cảm biến mới nhất thay vì cache cũ', () => {
  const makeSensorRow = (
    id: string,
    timestamp: string,
    hasData: number = 1
  ): NormalizedExportRow => ({
    id,
    datasetType: 'SENSOR_TELEMETRY',
    timestamp,
    zoneName: 'Khu Vực 1 - Đà Lạt (Lâm Đồng)',
    sourceCode: 'DEV-Z1-001',
    categoryLabel: 'Gói tin 5 chỉ số',
    primaryMetric: '20.0°C',
    secondaryMetric: 'Pin 92%',
    statusLabel: 'An toàn (NORMAL)',
    severityLevel: 'NORMAL',
    gpsCoordinates: '11.93860, 108.46500',
    operatorOrNote: 'Thu thập qua UAV-ALPHA-01',
    rawValues: {
      zoneTag: 'ZONE-A',
      zoneId: 1,
      hasData,
    },
  });

  it('chọn dữ liệu live/fresh 23:09 thay vì dữ liệu cache cũ 20:17', () => {
    const staleCached = [makeSensorRow('OLD-1', '2026-12-10 20:17:17', 1)];
    const liveSensors = [makeSensorRow('LIVE-1', '2026-12-10 23:09:19', 1)];
    const freshBackend: NormalizedExportRow[] = [];

    const selected = selectNewestZoneSensorRows([
      freshBackend,
      liveSensors,
      staleCached,
    ]);
    expect(selected).toHaveLength(1);
    expect(selected[0].id).toBe('LIVE-1');
    expect(selected[0].timestamp).toBe('2026-12-10 23:09:19');
  });

  it('ưu tiên dữ liệu đã thu thập (hasData=1) hơn dữ liệu rỗng (hasData=0)', () => {
    const emptyLive = [makeSensorRow('EMPTY-1', '2026-12-10 23:10:00', 0)];
    const freshBackend = [makeSensorRow('REAL-1', '2026-12-10 23:09:19', 1)];

    const selected = selectNewestZoneSensorRows([emptyLive, freshBackend]);
    expect(selected[0].id).toBe('REAL-1');
  });
});

describe('buildPacketRowsFromReceivedLog — ghi nhận đúng giờ YYYY-MM-DD HH:mm:ss & đủ 5 chỉ số từng gói tin', () => {
  it('sắp xếp gói tin theo đúng thứ tự thời gian nhận và giữ nguyên 5 chỉ số riêng biệt của từng trạm', () => {
    const rows = buildPacketRowsFromReceivedLog([
      {
        packetId: 'PKT-2',
        uavId: 'UAV-BETA-02',
        zoneId: 2,
        zoneName: 'Khu Vực 2 - Đồng Nai (Đông Nam Bộ)',
        stationCode: 'DEV-Z2-002',
        sensorCode: 'DEV-Z2-002',
        receivedAt: '2026-12-10 23:50:18',
        temperature: 31.2,
        humidity: 62.1,
        soilMoisture: 72.7,
        light: 25,
        ph: 6.41,
        batteryLevel: 90,
        status: 'NORMAL',
        latitude: 10.9348,
        longitude: 107.2323,
      },
      {
        packetId: 'PKT-1',
        uavId: 'UAV-BETA-02',
        zoneId: 2,
        zoneName: 'Khu Vực 2 - Đồng Nai (Đông Nam Bộ)',
        stationCode: 'DEV-Z2-001',
        sensorCode: 'DEV-Z2-001',
        receivedAt: '2026-12-10 23:50:05',
        temperature: 30.8,
        humidity: 62.6,
        soilMoisture: 71.3,
        light: 23,
        ph: 6.32,
        batteryLevel: 91,
        status: 'NORMAL',
        latitude: 10.9334,
        longitude: 107.2323,
      },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0].sourceCode).toBe('DEV-Z2-001');
    expect(rows[0].timestamp).toBe('2026-12-10 23:50:05');
    expect(rows[0].rawValues?.temperature).toBe(30.8);
    expect(rows[0].rawValues?.ph).toBe(6.32);

    expect(rows[1].sourceCode).toBe('DEV-Z2-002');
    expect(rows[1].timestamp).toBe('2026-12-10 23:50:18');
    expect(rows[1].rawValues?.temperature).toBe(31.2);
    expect(rows[1].rawValues?.ph).toBe(6.41);
  });
});

/**
 * ZoneComparisonSync — Giao diện So sánh Dữ liệu giữa các Zone (F07) & Lịch sử Đồng bộ UAV
 * Task: LTJ-24 - Sprint 5
 * Author: Quatrungvoon (Nguyễn Trường An)
 *
 * Gồm 2 phân hệ theo Tab:
 * 1. So sánh Chỉ số Môi trường giữa các Zone (F07):
 *    - Đối chiếu 5 chỉ số (Nhiệt độ, Độ ẩm KK, Độ ẩm đất, Ánh sáng, Độ pH)
 *    - Hỗ trợ so sánh 2 hoặc 3 Zone cùng lúc, 4 khung thời gian (1H, 24H, 7D, 30D)
 *    - Chuyển đổi Biểu đồ Đường (Line) & Biểu đồ Cột (Bar), phát hiện chênh lệch bất thường
 *    - Bảng đối chiếu nhanh đa chỉ số giữa các Zone
 * 2. So sánh Gói tin UAV & Lịch sử Đồng bộ Offline (SQLite Local → MQTT Bulk):
 *    - Khớp luồng 3 topic MQTT của Dev 5 (LTJ-25): Handshake → Bulk (10 bản ghi/lô) → Complete
 *    - Cho phép lọc, tìm kiếm, giả lập phiên đồng bộ mới, đồng bộ lại phiên gián đoạn (Retry)
 *    - Modal xem chi tiết từng lô dữ liệu cảm biến & JSON Bulk Payload
 */

import { useEffect, useState, useMemo, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import { Line, Bar } from 'react-chartjs-2';
import {
  ChartColumn,
  ChartLine,
  ArrowLeftRight,
  CloudUpload,
  Database,
  RefreshCw,
  Eye,
  X,
  Copy,
  CircleCheck,
  TriangleAlert,
  Clock,
  Plane,
  Search,
  Layers,
  RotateCcw,
  TrendingUp,
  TrendingDown,
  Minus,
  WifiOff,
  Thermometer,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import type { RootState, AppDispatch } from '../store';
import {
  initAnalyticsMetadata,
  loadComparisonSeries,
  loadUavSyncSessions,
  setZoneAId,
  setZoneBId,
  setZoneCId,
  swapZones,
  setComparisonMetric,
  setTimeRange,
  setChartMode,
  setUavZoneAId,
  setUavZoneBId,
  swapUavZones,
  setSyncFilterUav,
  setSyncFilterStatus,
  setSyncFilterSearch,
  resetSyncFilter,
  selectSyncSession,
  retrySyncSession,
  selectFilteredSyncSessions,
  selectSyncStats,
  selectSelectedSyncSession,
} from '../store/slices/analyticsSlice';
import {
  METRIC_CONFIG,
  TIME_RANGE_LABELS,
  SYNC_STATUS_LABELS,
  SYNC_TOPICS,
  type ComparisonMetric,
  type ComparisonTab,
  type TimeRangePreset,
  type SyncStatus,
  type UavSyncSession,
} from '../types/analytics';
import {
  buildBulkPayload,
  computeUavZonePacketComparison,
  evaluateZoneAnomaly,
  fetchZoneLatestSnapshot,
  formatDuration,
  roundTo,
  type ZoneLatestSnapshot,
} from '../services/analyticsService';
import './ZoneComparisonSync.css';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Tooltip,
  Legend,
  Filler,
);

function formatPacketTime(iso?: string | null): string {
  if (!iso) return 'Chưa có gói tin';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Chưa rõ thời gian';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())} · ${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function formatPacketTimeShort(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())} ${p(d.getDate())}/${p(d.getMonth() + 1)}`;
}

function computePacketTimeGap(
  isoA?: string | null,
  isoB?: string | null,
): { label: string; isLargeGap: boolean } {
  if (!isoA || !isoB) {
    return { label: 'Chưa đủ 2 mốc giờ', isLargeGap: false };
  }
  const msA = new Date(isoA).getTime();
  const msB = new Date(isoB).getTime();
  if (Number.isNaN(msA) || Number.isNaN(msB)) {
    return { label: 'Không xác định', isLargeGap: false };
  }
  const diffMs = Math.abs(msA - msB);
  const totalMinutes = Math.floor(diffMs / 60_000);
  const isLargeGap = diffMs >= 3_600_000; // >= 1 giờ

  if (totalMinutes < 1) {
    return { label: 'Cùng lúc (< 1 phút)', isLargeGap: false };
  }
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const mins = totalMinutes % 60;

  if (days > 0) {
    return {
      label: hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`,
      isLargeGap: true,
    };
  }
  if (hours > 0) {
    return {
      label: mins > 0 ? `${hours} giờ ${mins} phút` : `${hours} giờ`,
      isLargeGap,
    };
  }
  return { label: `${mins} phút`, isLargeGap: false };
}

export default function ZoneComparisonSync() {
  const dispatch = useDispatch<AppDispatch>();
  const {
    zones,
    uavs,
    zoneAId,
    zoneBId,
    zoneCId,
    uavZoneAId,
    uavZoneBId,
    metric,
    timeRange,
    chartMode,
    seriesA,
    seriesB,
    seriesC,
    loadingSeries,
    syncSessions,
    syncFilter,
  } = useSelector((state: RootState) => state.analytics);

  const filteredSessions = useSelector(selectFilteredSyncSessions);
  const syncStats = useSelector(selectSyncStats);
  const selectedSession = useSelector(selectSelectedSyncSession);

  const [activeTab, setActiveTab] = useState<ComparisonTab>('sensors');
  const [enableZoneC, setEnableZoneC] = useState(false);
  const [snapshots, setSnapshots] = useState<Record<number, ZoneLatestSnapshot>>({});
  const [simToast, setSimToast] = useState<string | null>(null);
  const simToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (simToastTimerRef.current) clearTimeout(simToastTimerRef.current);
    };
  }, []);

  // Khởi tạo danh sách Zone/UAV, tải dữ liệu F07 & lịch sử Sync lần đầu, tự động đồng bộ mỗi 5 giây
  useEffect(() => {
    dispatch(initAnalyticsMetadata()).then(() => {
      dispatch(loadComparisonSeries());
      dispatch(loadUavSyncSessions());
    });
    const pollTimer = window.setInterval(() => {
      dispatch(loadUavSyncSessions());
    }, 5000);
    return () => window.clearInterval(pollTimer);
  }, [dispatch]);

  // Tải lại chuỗi dữ liệu F07 khi đổi Zone, Chỉ số hoặc Khung thời gian
  useEffect(() => {
    dispatch(loadComparisonSeries());
  }, [dispatch, zoneAId, zoneBId, zoneCId, metric, timeRange]);

  // Tải ảnh chụp 7 chỉ số mới nhất cho các Zone đang chọn (Bảng đối chiếu nhanh F07)
  useEffect(() => {
    let cancelled = false;
    const ids = enableZoneC ? [zoneAId, zoneBId, zoneCId] : [zoneAId, zoneBId];
    const uniqueIds = Array.from(new Set(ids));
    const targetZones = uniqueIds
      .map(id => zones.find(z => z.id === id) ?? { id, name: `Khu vực ${id}`, cropType: '' });

    Promise.all(targetZones.map(z => fetchZoneLatestSnapshot(z))).then(results => {
      if (cancelled) return;
      const next: Record<number, ZoneLatestSnapshot> = {};
      for (const item of results) {
        next[item.zoneId] = item;
      }
      setSnapshots(next);
    });

    return () => {
      cancelled = true;
    };
  }, [zones, zoneAId, zoneBId, zoneCId, enableZoneC]);

  // Thông tin các Zone cho F07
  const metricCfg = METRIC_CONFIG[metric];
  const zoneAName = zones.find(z => z.id === zoneAId)?.name ?? seriesA.zoneName;
  const zoneBName = zones.find(z => z.id === zoneBId)?.name ?? seriesB.zoneName;
  const zoneCName = zones.find(z => z.id === zoneCId)?.name ?? seriesC.zoneName;

  const zoneAPacketAt = seriesA.stats.latestRecordedAt ?? snapshots[zoneAId]?.timestamps[metric] ?? null;
  const zoneBPacketAt = seriesB.stats.latestRecordedAt ?? snapshots[zoneBId]?.timestamps[metric] ?? null;
  const zoneCPacketAt = seriesC.stats.latestRecordedAt ?? snapshots[zoneCId]?.timestamps[metric] ?? null;
  const packetTimeGap = computePacketTimeGap(zoneAPacketAt, zoneBPacketAt);

  const hasBothZoneData = seriesA.stats.count > 0 && seriesB.stats.count > 0;
  const deltaAvg = hasBothZoneData
    ? roundTo(seriesA.stats.avg - seriesB.stats.avg, metricCfg.decimals)
    : 0;
  const deltaMax = hasBothZoneData
    ? roundTo(seriesA.stats.max - seriesB.stats.max, metricCfg.decimals)
    : 0;
  const deltaMin = hasBothZoneData
    ? roundTo(seriesA.stats.min - seriesB.stats.min, metricCfg.decimals)
    : 0;
  const deltaPct = hasBothZoneData && seriesB.stats.avg !== 0
    ? roundTo(((seriesA.stats.avg - seriesB.stats.avg) / Math.abs(seriesB.stats.avg)) * 100, 1)
    : 0;

  const anomalyEval = useMemo(() => {
    const list = [
      { zoneName: zoneAName, stats: seriesA.stats },
      { zoneName: zoneBName, stats: seriesB.stats },
    ];
    if (enableZoneC) {
      list.push({ zoneName: zoneCName, stats: seriesC.stats });
    }
    return evaluateZoneAnomaly(metric, list);
  }, [metric, zoneAName, zoneBName, zoneCName, seriesA.stats, seriesB.stats, seriesC.stats, enableZoneC]);

  const sensorChartData = useMemo(() => {
    const labels = seriesA.points.map(p => p.label);
    const datasets = [
      {
        label: zoneAName,
        data: seriesA.points.map(p => p.value),
        borderColor: '#6366f1',
        backgroundColor: chartMode === 'bar' ? 'rgba(99, 102, 241, 0.78)' : 'rgba(99, 102, 241, 0.14)',
        borderWidth: 2.5,
        fill: chartMode === 'line',
        tension: 0.35,
        spanGaps: true,
        pointRadius: timeRange === '30D' ? 2.5 : 3.5,
        pointHoverRadius: 6,
        borderRadius: chartMode === 'bar' ? 6 : 0,
      },
      {
        label: zoneBName,
        data: seriesB.points.map(p => p.value),
        borderColor: '#10b981',
        backgroundColor: chartMode === 'bar' ? 'rgba(16, 185, 129, 0.78)' : 'rgba(16, 185, 129, 0.12)',
        borderWidth: 2.5,
        fill: chartMode === 'line',
        tension: 0.35,
        spanGaps: true,
        pointRadius: timeRange === '30D' ? 2.5 : 3.5,
        pointHoverRadius: 6,
        borderRadius: chartMode === 'bar' ? 6 : 0,
      },
    ];

    if (enableZoneC) {
      datasets.push({
        label: zoneCName,
        data: seriesC.points.map(p => p.value),
        borderColor: '#f59e0b',
        backgroundColor: chartMode === 'bar' ? 'rgba(245, 158, 11, 0.78)' : 'rgba(245, 158, 11, 0.12)',
        borderWidth: 2.5,
        fill: chartMode === 'line',
        tension: 0.35,
        spanGaps: true,
        pointRadius: timeRange === '30D' ? 2.5 : 3.5,
        pointHoverRadius: 6,
        borderRadius: chartMode === 'bar' ? 6 : 0,
      });
    }

    return { labels, datasets };
  }, [seriesA, seriesB, seriesC, zoneAName, zoneBName, zoneCName, chartMode, timeRange, enableZoneC]);

  const sensorChartOptions = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      mode: 'index' as const,
      intersect: false,
    },
    plugins: {
      legend: {
        display: true,
        position: 'top' as const,
        labels: {
          color: '#334155',
          usePointStyle: true,
          padding: 18,
          font: { size: 12, weight: 600 as const },
        },
      },
      tooltip: {
        backgroundColor: 'rgba(15, 23, 42, 0.94)',
        titleColor: '#f8fafc',
        bodyColor: '#e2e8f0',
        borderColor: 'rgba(99, 102, 241, 0.35)',
        borderWidth: 1,
        padding: 12,
        callbacks: {
          label: (ctx: { dataset: { label?: string }; parsed: { y: number | null } }) => {
            const val = ctx.parsed.y;
            if (val === null || val === undefined) return `${ctx.dataset.label}: Không có số đo`;
            return `${ctx.dataset.label}: ${val.toLocaleString('vi-VN')} ${metricCfg.unit}`;
          },
        },
      },
    },
    scales: {
      x: {
        grid: { color: 'rgba(15, 23, 42, 0.06)' },
        ticks: { color: '#475569', font: { size: 11 } },
      },
      y: {
        grid: { color: 'rgba(15, 23, 42, 0.08)' },
        ticks: {
          color: '#475569',
          font: { size: 11 },
          callback: (value: string | number) => `${value} ${metricCfg.unit}`,
        },
      },
    },
  }), [metricCfg.unit]);

  // So sánh gói tin UAV giữa 2 khu vực
  const uavZoneAName = zones.find(z => z.id === uavZoneAId)?.name ?? `Khu vực ${uavZoneAId}`;
  const uavZoneBName = zones.find(z => z.id === uavZoneBId)?.name ?? `Khu vực ${uavZoneBId}`;

  const uavStatsA = useMemo(
    () => computeUavZonePacketComparison(syncSessions, uavZoneAId, uavZoneAName),
    [syncSessions, uavZoneAId, uavZoneAName],
  );
  const uavStatsB = useMemo(
    () => computeUavZonePacketComparison(syncSessions, uavZoneBId, uavZoneBName),
    [syncSessions, uavZoneBId, uavZoneBName],
  );

  const uavPacketChartData = useMemo(() => ({
    labels: [
      'Tổng phiên Sync',
      'Phiên hoàn tất',
      'Bản ghi đã đồng bộ',
      'Bản ghi tồn SQLite',
      'Số lô Bulk (10 rec/lô)',
    ],
    datasets: [
      {
        label: uavZoneAName,
        data: [
          uavStatsA.totalSessions,
          uavStatsA.completedSessions,
          uavStatsA.syncedRecords,
          uavStatsA.pendingRecords,
          uavStatsA.totalBatches,
        ],
        backgroundColor: 'rgba(99, 102, 241, 0.78)',
        borderColor: '#6366f1',
        borderWidth: 1.5,
        borderRadius: 6,
      },
      {
        label: uavZoneBName,
        data: [
          uavStatsB.totalSessions,
          uavStatsB.completedSessions,
          uavStatsB.syncedRecords,
          uavStatsB.pendingRecords,
          uavStatsB.totalBatches,
        ],
        backgroundColor: 'rgba(14, 165, 233, 0.78)',
        borderColor: '#0ea5e9',
        borderWidth: 1.5,
        borderRadius: 6,
      },
    ],
  }), [uavZoneAName, uavZoneBName, uavStatsA, uavStatsB]);

  const uavPacketChartOptions = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      mode: 'index' as const,
      intersect: false,
    },
    plugins: {
      legend: {
        display: true,
        position: 'top' as const,
        labels: {
          color: '#334155',
          usePointStyle: true,
          padding: 18,
          font: { size: 12, weight: 600 as const },
        },
      },
      tooltip: {
        backgroundColor: 'rgba(15, 23, 42, 0.94)',
        titleColor: '#f8fafc',
        bodyColor: '#e2e8f0',
        padding: 12,
      },
    },
    scales: {
      x: {
        grid: { color: 'rgba(15, 23, 42, 0.06)' },
        ticks: { color: '#475569', font: { size: 11 } },
      },
      y: {
        beginAtZero: true,
        grid: { color: 'rgba(15, 23, 42, 0.08)' },
        ticks: { color: '#475569', font: { size: 11 } },
      },
    },
  }), []);

  const showSimToast = (message: string, durationMs: number) => {
    setSimToast(message);
    if (simToastTimerRef.current) clearTimeout(simToastTimerRef.current);
    simToastTimerRef.current = setTimeout(() => setSimToast(null), durationMs);
  };

  // Xử lý đồng bộ lại phiên gián đoạn
  const handleRetrySync = (session: UavSyncSession, e: React.MouseEvent) => {
    e.stopPropagation();
    const remaining = session.totalRecords - session.syncedRecords;
    dispatch(retrySyncSession(session.id));
    showSimToast(
      `Đã đồng bộ bù thành công ${remaining} bản ghi tồn trong SQLite của phiên ${session.syncSessionId}!`,
      4000,
    );
  };

  const hasSyncFilter =
    syncFilter.uavId !== 'ALL' || syncFilter.status !== 'ALL' || syncFilter.search.trim() !== '';

  const formatDateTime = (iso: string) => {
    return new Date(iso).toLocaleString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatSigned = (val: number, suffix = '') => {
    const formatted = val.toLocaleString('vi-VN');
    return val > 0 ? `+${formatted}${suffix}` : `${formatted}${suffix}`;
  };

  return (
    <div className="zcs-page">
      {/* Thông báo nhanh khi giả lập / đồng bộ bù */}
      {simToast && (
        <div className="zcs-toast">
          <CircleCheck size={16} />
          <span>{simToast}</span>
          <button type="button" onClick={() => setSimToast(null)}><X size={14} /></button>
        </div>
      )}

      {/* Thanh chuyển Tab giữa F07 (So sánh Môi trường) & So sánh Gói tin / Đồng bộ UAV */}
      <div className="zcs-main-tabs" role="tablist" aria-label="Chế độ so sánh">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'sensors'}
          className={`zcs-main-tab ${activeTab === 'sensors' ? 'active' : ''}`}
          onClick={() => setActiveTab('sensors')}
        >
          <Thermometer size={16} />
          <span>So sánh Chỉ số Môi trường (F07)</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'uav-packets'}
          className={`zcs-main-tab ${activeTab === 'uav-packets' ? 'active' : ''}`}
          onClick={() => setActiveTab('uav-packets')}
        >
          <Plane size={16} />
          <span>So sánh Gói tin &amp; Đồng bộ UAV</span>
        </button>
      </div>

      {activeTab === 'sensors' ? (
        <>
          {/* ====================================================================
              PHẦN 1: SO SÁNH CHỈ SỐ MÔI TRƯỜNG GIỮA CÁC ZONE (F07)
             ==================================================================== */}
          <section className="zcs-section">
            <div className="zcs-section-header">
              <div>
                <div className="zcs-badge-row">
                  <span className="zcs-feature-tag">F07 · ZONE COMPARISON</span>
                  <span className="zcs-source-badge">
                    {seriesA.source === 'API' ? '🟢 Dữ liệu Backend API' : '⚡ Dữ liệu Mô phỏng (Offline)'}
                  </span>
                </div>
                <h2>So sánh Chỉ số Môi trường &amp; Thời tiết giữa các Khu vực</h2>
                <p>
                  Đối chiếu biến thiên nhiệt độ, độ ẩm không khí, độ ẩm đất, ánh sáng và độ pH giữa nhiều khu vực canh tác để phát hiện chênh lệch bất thường.
                </p>
              </div>

              <div className="zcs-chart-mode-group">
                <button
                  type="button"
                  className={`zcs-mode-btn ${chartMode === 'line' ? 'active' : ''}`}
                  onClick={() => dispatch(setChartMode('line'))}
                >
                  <ChartLine size={15} />
                  Biểu đồ Đường
                </button>
                <button
                  type="button"
                  className={`zcs-mode-btn ${chartMode === 'bar' ? 'active' : ''}`}
                  onClick={() => dispatch(setChartMode('bar'))}
                >
                  <ChartColumn size={15} />
                  Biểu đồ Cột
                </button>
              </div>
            </div>

            {/* Bộ chọn Khu vực (2 hoặc 3 Zone) + Chỉ số + Khung thời gian */}
            <div className="zcs-controls-bar">
              <div className="zcs-zone-pickers">
                <div className="zcs-control-field zone-a">
                  <label>
                    <span className="zone-dot-indicator indigo" />
                    Khu vực 1 (Zone A)
                  </label>
                  <select
                    value={zoneAId}
                    onChange={e => dispatch(setZoneAId(Number(e.target.value)))}
                  >
                    {zones.map(z => (
                      <option key={z.id} value={z.id}>
                        {z.name} ({z.cropType})
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  className="zcs-swap-btn"
                  onClick={() => dispatch(swapZones())}
                  title="Đảo vị trí Zone A và Zone B"
                >
                  <ArrowLeftRight size={16} />
                </button>

                <div className="zcs-control-field zone-b">
                  <label>
                    <span className="zone-dot-indicator emerald" />
                    Khu vực 2 (Zone B)
                  </label>
                  <select
                    value={zoneBId}
                    onChange={e => dispatch(setZoneBId(Number(e.target.value)))}
                  >
                    {zones.map(z => (
                      <option key={z.id} value={z.id}>
                        {z.name} ({z.cropType})
                      </option>
                    ))}
                  </select>
                </div>

                {enableZoneC ? (
                  <div className="zcs-control-field zone-c">
                    <label>
                      <span className="zone-dot-indicator amber" />
                      Khu vực 3 (Zone C)
                      <button
                        type="button"
                        className="zcs-remove-zone-btn"
                        onClick={() => setEnableZoneC(false)}
                        title="Ẩn Khu vực 3"
                      >
                        <X size={13} />
                      </button>
                    </label>
                    <select
                      value={zoneCId}
                      onChange={e => dispatch(setZoneCId(Number(e.target.value)))}
                    >
                      {zones.map(z => (
                        <option key={z.id} value={z.id}>
                          {z.name} ({z.cropType})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="zcs-add-zone-btn"
                    onClick={() => setEnableZoneC(true)}
                    title="Thêm khu vực thứ 3 để đối chiếu nhiều Zone cùng lúc"
                  >
                    <Plus size={15} />
                    Thêm Zone 3
                  </button>
                )}
              </div>

              <div className="zcs-metric-time-pickers">
                <div className="zcs-control-field">
                  <label>Khung thời gian ({TIME_RANGE_LABELS[timeRange]})</label>
                  <div className="zcs-time-pills">
                    {(['1H', '24H', '7D', '30D'] as TimeRangePreset[]).map(range => (
                      <button
                        key={range}
                        type="button"
                        className={`zcs-time-pill ${timeRange === range ? 'active' : ''}`}
                        onClick={() => dispatch(setTimeRange(range))}
                      >
                        {range}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Thanh chọn 7 chỉ số môi trường (F07) */}
            <div className="zcs-metric-pills">
              {(Object.keys(METRIC_CONFIG) as ComparisonMetric[]).map(m => {
                const cfg = METRIC_CONFIG[m];
                return (
                  <button
                    key={m}
                    type="button"
                    className={`zcs-metric-pill ${metric === m ? 'active' : ''}`}
                    onClick={() => dispatch(setComparisonMetric(m))}
                  >
                    <span>{cfg.icon}</span>
                    <span>{cfg.label}</span>
                    <small>{cfg.unit}</small>
                  </button>
                );
              })}
            </div>

            {/* Banner đánh giá chênh lệch bất thường (F07) */}
            <div className={`zcs-anomaly-banner ${anomalyEval.isAnomaly ? 'warning' : 'normal'}`}>
              {anomalyEval.isAnomaly ? <TriangleAlert size={18} /> : <ShieldCheck size={18} />}
              <div>
                <strong>
                  {anomalyEval.isAnomaly ? 'Cảnh báo chênh lệch bất thường' : 'Chênh lệch trong ngưỡng bình thường'}
                </strong>
                <span>{anomalyEval.summary}</span>
              </div>
            </div>

            {/* Thẻ thống kê đối chiếu từng Zone & Độ lệch Delta */}
            <div className={`zcs-compare-cards ${enableZoneC ? 'four-cols' : ''}`}>
              <div className="zcs-compare-card zone-a-card">
                <div className="card-head">
                  <span className="zone-pill indigo">ZONE A</span>
                  <h4>{zoneAName}</h4>
                </div>
                <div className="card-main-val">
                  <strong>
                    {seriesA.stats.count > 0 ? seriesA.stats.avg.toLocaleString('vi-VN') : '—'}
                  </strong>
                  <span>{metricCfg.unit} (Trung bình · {seriesA.stats.count} điểm)</span>
                </div>
                <div className="card-sub-stats">
                  <div>
                    <span>Mới nhất</span>
                    <strong>{seriesA.stats.count > 0 ? `${seriesA.stats.latest.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                  </div>
                  <div>
                    <span>Thấp nhất</span>
                    <strong>{seriesA.stats.count > 0 ? `${seriesA.stats.min.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                  </div>
                  <div>
                    <span>Cao nhất</span>
                    <strong>{seriesA.stats.count > 0 ? `${seriesA.stats.max.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                  </div>
                </div>
                <div className="card-packet-time">
                  <Clock size={12} />
                  <span>Gói tin lúc: <strong>{formatPacketTime(zoneAPacketAt)}</strong></span>
                </div>
              </div>

              <div className="zcs-compare-card zone-b-card">
                <div className="card-head">
                  <span className="zone-pill emerald">ZONE B</span>
                  <h4>{zoneBName}</h4>
                </div>
                <div className="card-main-val">
                  <strong>
                    {seriesB.stats.count > 0 ? seriesB.stats.avg.toLocaleString('vi-VN') : '—'}
                  </strong>
                  <span>{metricCfg.unit} (Trung bình · {seriesB.stats.count} điểm)</span>
                </div>
                <div className="card-sub-stats">
                  <div>
                    <span>Mới nhất</span>
                    <strong>{seriesB.stats.count > 0 ? `${seriesB.stats.latest.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                  </div>
                  <div>
                    <span>Thấp nhất</span>
                    <strong>{seriesB.stats.count > 0 ? `${seriesB.stats.min.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                  </div>
                  <div>
                    <span>Cao nhất</span>
                    <strong>{seriesB.stats.count > 0 ? `${seriesB.stats.max.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                  </div>
                </div>
                <div className="card-packet-time">
                  <Clock size={12} />
                  <span>Gói tin lúc: <strong>{formatPacketTime(zoneBPacketAt)}</strong></span>
                </div>
              </div>

              {enableZoneC && (
                <div className="zcs-compare-card zone-c-card">
                  <div className="card-head">
                    <span className="zone-pill amber">ZONE C</span>
                    <h4>{zoneCName}</h4>
                  </div>
                  <div className="card-main-val">
                    <strong>
                      {seriesC.stats.count > 0 ? seriesC.stats.avg.toLocaleString('vi-VN') : '—'}
                    </strong>
                    <span>{metricCfg.unit} (Trung bình · {seriesC.stats.count} điểm)</span>
                  </div>
                  <div className="card-sub-stats">
                    <div>
                      <span>Mới nhất</span>
                      <strong>{seriesC.stats.count > 0 ? `${seriesC.stats.latest.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                    </div>
                    <div>
                      <span>Thấp nhất</span>
                      <strong>{seriesC.stats.count > 0 ? `${seriesC.stats.min.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                    </div>
                    <div>
                      <span>Cao nhất</span>
                      <strong>{seriesC.stats.count > 0 ? `${seriesC.stats.max.toLocaleString('vi-VN')} ${metricCfg.unit}` : '—'}</strong>
                    </div>
                  </div>
                  <div className="card-packet-time">
                    <Clock size={12} />
                    <span>Gói tin lúc: <strong>{formatPacketTime(zoneCPacketAt)}</strong></span>
                  </div>
                </div>
              )}

              <div className="zcs-compare-card delta-card">
                <div className="card-head">
                  <span className="zone-pill amber">CHÊNH LỆCH (ZONE A − ZONE B)</span>
                  <h4>{metricCfg.icon} {metricCfg.label}</h4>
                </div>
                <div className="card-main-val">
                  {hasBothZoneData ? (
                    <>
                      <strong className={deltaAvg >= 0 ? 'pos' : 'neg'}>
                        {formatSigned(deltaAvg)}
                      </strong>
                      <span>{metricCfg.unit} ({formatSigned(deltaPct, '%')})</span>
                    </>
                  ) : (
                    <>
                      <strong>—</strong>
                      <span>{metricCfg.unit} (Chưa đủ 2 khu vực)</span>
                    </>
                  )}
                </div>
                <div className="card-sub-stats">
                  <div>
                    <span>Δ Đỉnh (Max)</span>
                    <strong>{hasBothZoneData ? formatSigned(deltaMax, ` ${metricCfg.unit}`) : '—'}</strong>
                  </div>
                  <div>
                    <span>Δ Đáy (Min)</span>
                    <strong>{hasBothZoneData ? formatSigned(deltaMin, ` ${metricCfg.unit}`) : '—'}</strong>
                  </div>
                  <div>
                    <span>Khu cao hơn</span>
                    <strong className="trend-label">
                      {!hasBothZoneData ? (
                        <><Minus size={13} /> Chưa đủ dữ liệu</>
                      ) : deltaAvg > 0 ? (
                        <><TrendingUp size={13} /> Zone A</>
                      ) : deltaAvg < 0 ? (
                        <><TrendingDown size={13} /> Zone B</>
                      ) : (
                        <><Minus size={13} /> Tương đương</>
                      )}
                    </strong>
                  </div>
                </div>
                <div className={`card-packet-time ${packetTimeGap.isLargeGap ? 'warn' : ''}`}>
                  <Clock size={12} />
                  <span>
                    Lệch giờ 2 gói tin: <strong>{packetTimeGap.label}</strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Biểu đồ Đường / Cột đối chiếu theo thời gian */}
            <div className="zcs-chart-box">
              {loadingSeries && (
                <div className="zcs-chart-loading">
                  <RefreshCw size={18} className="spin" />
                  <span>Đang tổng hợp dữ liệu so sánh...</span>
                </div>
              )}
              {chartMode === 'line' ? (
                <Line data={sensorChartData} options={sensorChartOptions} />
              ) : (
                <Bar data={sensorChartData} options={sensorChartOptions} />
              )}
            </div>
          </section>

          {/* ====================================================================
              BẢNG ĐỐI CHIẾU NHANH ĐA CHỈ SỐ (7 CHỈ SỐ MÔI TRƯỜNG)
             ==================================================================== */}
          <section className="zcs-section">
            <div className="zcs-section-header">
              <div>
                <div className="zcs-badge-row">
                  <span className="zcs-feature-tag">MULTI-METRIC SNAPSHOT</span>
                </div>
                <h2>Bảng Đối chiếu nhanh Toàn bộ Chỉ số Môi trường</h2>
                <p>
                  Nhấn vào từng dòng chỉ số để xem biểu đồ diễn biến chi tiết ở trên. Hệ thống tự động đánh dấu chỉ số có mức chênh lệch vượt ngưỡng.
                </p>
              </div>
            </div>

            <div className="zcs-table-wrap">
              <table className="zcs-table">
                <thead>
                  <tr>
                    <th>Chỉ số môi trường</th>
                    <th>{zoneAName}</th>
                    <th>{zoneBName}</th>
                    {enableZoneC && <th>{zoneCName}</th>}
                    <th>Biên độ chênh lệch</th>
                    <th>Đánh giá F07</th>
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(METRIC_CONFIG) as ComparisonMetric[]).map(m => {
                    const cfg = METRIC_CONFIG[m];
                    const valA = snapshots[zoneAId]?.values[m] ?? null;
                    const valB = snapshots[zoneBId]?.values[m] ?? null;
                    const valC = enableZoneC ? (snapshots[zoneCId]?.values[m] ?? null) : null;
                    const validVals = [valA, valB, ...(enableZoneC ? [valC] : [])].filter(
                      (v): v is number => v !== null,
                    );
                    const spread = validVals.length >= 2
                      ? roundTo(Math.max(...validVals) - Math.min(...validVals), cfg.decimals)
                      : null;
                    const rowEval = evaluateZoneAnomaly(m, [
                      {
                        zoneName: zoneAName,
                        stats: { avg: valA ?? 0, min: valA ?? 0, max: valA ?? 0, latest: valA ?? 0, count: valA !== null ? 1 : 0 },
                      },
                      {
                        zoneName: zoneBName,
                        stats: { avg: valB ?? 0, min: valB ?? 0, max: valB ?? 0, latest: valB ?? 0, count: valB !== null ? 1 : 0 },
                      },
                      ...(enableZoneC
                        ? [{
                            zoneName: zoneCName,
                            stats: { avg: valC ?? 0, min: valC ?? 0, max: valC ?? 0, latest: valC ?? 0, count: valC !== null ? 1 : 0 },
                          }]
                        : []),
                    ]);

                    return (
                      <tr
                        key={m}
                        className={`zcs-clickable-row ${metric === m ? 'zcs-selected-metric-row' : ''}`}
                        onClick={() => dispatch(setComparisonMetric(m))}
                      >
                        <td>
                          <strong>{cfg.icon} {cfg.label}</strong>
                        </td>
                        <td>
                          <div>{valA !== null ? `${valA.toLocaleString('vi-VN')} ${cfg.unit}` : '—'}</div>
                          {formatPacketTimeShort(snapshots[zoneAId]?.timestamps?.[m]) && (
                            <div className="zcs-cell-time">{formatPacketTimeShort(snapshots[zoneAId]?.timestamps?.[m])}</div>
                          )}
                        </td>
                        <td>
                          <div>{valB !== null ? `${valB.toLocaleString('vi-VN')} ${cfg.unit}` : '—'}</div>
                          {formatPacketTimeShort(snapshots[zoneBId]?.timestamps?.[m]) && (
                            <div className="zcs-cell-time">{formatPacketTimeShort(snapshots[zoneBId]?.timestamps?.[m])}</div>
                          )}
                        </td>
                        {enableZoneC && (
                          <td>
                            <div>{valC !== null ? `${valC.toLocaleString('vi-VN')} ${cfg.unit}` : '—'}</div>
                            {formatPacketTimeShort(snapshots[zoneCId]?.timestamps?.[m]) && (
                              <div className="zcs-cell-time">{formatPacketTimeShort(snapshots[zoneCId]?.timestamps?.[m])}</div>
                            )}
                          </td>
                        )}
                        <td>
                          {spread !== null ? (
                            <strong>{spread.toLocaleString('vi-VN')} {cfg.unit}</strong>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          {validVals.length < 2 ? (
                            <span className="zcs-zone-chip">Chưa đủ dữ liệu</span>
                          ) : rowEval.isAnomaly ? (
                            <span className="zcs-status-badge partial">
                              <TriangleAlert size={13} /> Chênh lệch bất thường
                            </span>
                          ) : (
                            <span className="zcs-status-badge completed">
                              <CircleCheck size={13} /> Ổn định
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          {/* ====================================================================
              PHẦN 2: SO SÁNH GÓI TIN UAV TỪ 2 KHU VỰC & LỊCH SỬ SYNC
             ==================================================================== */}
          <section className="zcs-section">
        <div className="zcs-section-header">
          <div>
            <div className="zcs-badge-row">
              <span className="zcs-feature-tag">UAV PACKET COMPARISON · 2 ZONES</span>
              <span className="zcs-mqtt-badge">MQTT Topic: {SYNC_TOPICS.BULK}</span>
            </div>
            <h2>So sánh Gói tin UAV gửi về từ 2 Khu vực</h2>
            <p>
              Đối chiếu số lượng phiên đồng bộ, số gói tin/bản ghi đã truyền, tỷ lệ thành công và độ ổn định đường truyền UAV giữa 2 khu vực bay.
            </p>
          </div>
        </div>

        {/* Bộ chọn 2 Khu vực UAV */}
        <div className="zcs-controls-bar">
          <div className="zcs-zone-pickers">
            <div className="zcs-control-field zone-a">
              <label>
                <span className="zone-dot-indicator indigo" />
                Khu vực UAV 1
              </label>
              <select
                value={uavZoneAId}
                onChange={e => dispatch(setUavZoneAId(Number(e.target.value)))}
              >
                {zones.map(z => (
                  <option key={z.id} value={z.id}>
                    {z.name} ({z.cropType})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              className="zcs-swap-btn"
              onClick={() => dispatch(swapUavZones())}
              title="Đảo vị trí 2 Khu vực UAV"
            >
              <ArrowLeftRight size={16} />
            </button>

            <div className="zcs-control-field zone-b">
              <label>
                <span className="zone-dot-indicator sky" />
                Khu vực UAV 2
              </label>
              <select
                value={uavZoneBId}
                onChange={e => dispatch(setUavZoneBId(Number(e.target.value)))}
              >
                {zones.map(z => (
                  <option key={z.id} value={z.id}>
                    {z.name} ({z.cropType})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* 3 Thẻ Đối chiếu Gói tin UAV giữa 2 Khu */}
        <div className="zcs-compare-cards">
          <div className="zcs-compare-card zone-a-card">
            <div className="card-head">
              <span className="zone-pill indigo">UAV KHU 1</span>
              <h4>{uavZoneAName}</h4>
            </div>
            <div className="card-main-val">
              <strong>{uavStatsA.syncedRecords.toLocaleString('vi-VN')}</strong>
              <span>/ {uavStatsA.totalRecords.toLocaleString('vi-VN')} bản ghi ({uavStatsA.successRate}%)</span>
            </div>
            <div className="card-sub-stats">
              <div>
                <span>Số phiên Sync</span>
                <strong>{uavStatsA.totalSessions} phiên ({uavStatsA.completedSessions} đạt)</strong>
              </div>
              <div>
                <span>Số lô Bulk</span>
                <strong>{uavStatsA.totalBatches} lô</strong>
              </div>
              <div>
                <span>Thời gian bay TB</span>
                <strong>{formatDuration(uavStatsA.avgFlightSeconds)}</strong>
              </div>
            </div>
          </div>

          <div className="zcs-compare-card zone-sky-card">
            <div className="card-head">
              <span className="zone-pill sky">UAV KHU 2</span>
              <h4>{uavZoneBName}</h4>
            </div>
            <div className="card-main-val">
              <strong>{uavStatsB.syncedRecords.toLocaleString('vi-VN')}</strong>
              <span>/ {uavStatsB.totalRecords.toLocaleString('vi-VN')} bản ghi ({uavStatsB.successRate}%)</span>
            </div>
            <div className="card-sub-stats">
              <div>
                <span>Số phiên Sync</span>
                <strong>{uavStatsB.totalSessions} phiên ({uavStatsB.completedSessions} đạt)</strong>
              </div>
              <div>
                <span>Số lô Bulk</span>
                <strong>{uavStatsB.totalBatches} lô</strong>
              </div>
              <div>
                <span>Thời gian bay TB</span>
                <strong>{formatDuration(uavStatsB.avgFlightSeconds)}</strong>
              </div>
            </div>
          </div>

          <div className="zcs-compare-card delta-card">
            <div className="card-head">
              <span className="zone-pill amber">CHÊNH LỆCH GÓI TIN (KHU 1 − KHU 2)</span>
              <h4>Hiệu suất Truyền tải</h4>
            </div>
            <div className="card-main-val">
              <strong className={uavStatsA.syncedRecords - uavStatsB.syncedRecords >= 0 ? 'pos' : 'neg'}>
                {uavStatsA.syncedRecords - uavStatsB.syncedRecords > 0
                  ? `+${(uavStatsA.syncedRecords - uavStatsB.syncedRecords).toLocaleString('vi-VN')}`
                  : (uavStatsA.syncedRecords - uavStatsB.syncedRecords).toLocaleString('vi-VN')}
              </strong>
              <span>bản ghi đã đồng bộ</span>
            </div>
            <div className="card-sub-stats">
              <div>
                <span>Δ Phiên Sync</span>
                <strong>{uavStatsA.totalSessions - uavStatsB.totalSessions > 0 ? `+${uavStatsA.totalSessions - uavStatsB.totalSessions}` : uavStatsA.totalSessions - uavStatsB.totalSessions} phiên</strong>
              </div>
              <div>
                <span>Δ Tỷ lệ thành công</span>
                <strong>{roundTo(uavStatsA.successRate - uavStatsB.successRate, 1) > 0 ? `+${roundTo(uavStatsA.successRate - uavStatsB.successRate, 1)}%` : `${roundTo(uavStatsA.successRate - uavStatsB.successRate, 1)}%`}</strong>
              </div>
              <div>
                <span>Khu ổn định hơn</span>
                <strong className="trend-label">
                  {uavStatsA.successRate > uavStatsB.successRate ? (
                    <><TrendingUp size={13} /> UAV Khu 1</>
                  ) : uavStatsB.successRate > uavStatsA.successRate ? (
                    <><TrendingDown size={13} /> UAV Khu 2</>
                  ) : (
                    <><Minus size={13} /> Tương đương</>
                  )}
                </strong>
              </div>
            </div>
          </div>
        </div>

        {/* Biểu đồ cột nhóm so sánh gói tin UAV giữa 2 khu */}
        <div className="zcs-chart-box zcs-chart-box-compact">
          <Bar data={uavPacketChartData} options={uavPacketChartOptions} />
        </div>
      </section>

      <section className="zcs-section">
        <div className="zcs-section-header">
          <div>
            <div className="zcs-badge-row">
              <span className="zcs-feature-tag">UAV OFFLINE SYNC HISTORY</span>
              <span className="zcs-mqtt-badge">MQTT Topic: {SYNC_TOPICS.BULK}</span>
            </div>
            <h2>Lịch sử Đồng bộ Dữ liệu từ UAV (SQLite Local → MQTT Bulk)</h2>
            <p>
              Theo dõi các phiên UAV thu gom dữ liệu cảm biến vào bộ nhớ đệm <code>iot_offline.db</code> khi bay qua vùng mất sóng và tự động đồng bộ theo lô (10 bản ghi/lô) khi có mạng trở lại.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="zcs-btn-refresh"
              onClick={() => dispatch(loadUavSyncSessions())}
              title="Làm mới danh sách phiên đồng bộ từ Backend"
            >
              <RefreshCw size={15} />
              Làm mới
            </button>
          </div>
        </div>

        {/* 4 Thẻ KPI Tổng hợp Lịch sử Đồng bộ */}
        <div className="zcs-sync-kpis">
          <div className="zcs-sync-kpi">
            <div className="kpi-icon blue"><CloudUpload size={20} /></div>
            <div>
              <strong>{syncStats.totalSessions} phiên</strong>
              <span>Tổng số phiên đồng bộ</span>
            </div>
          </div>
          <div className="zcs-sync-kpi">
            <div className="kpi-icon green"><Database size={20} /></div>
            <div>
              <strong>
                {syncStats.syncedRecords.toLocaleString('vi-VN')} / {syncStats.totalRecords.toLocaleString('vi-VN')}
              </strong>
              <span>Điểm dữ liệu đã đồng bộ ({syncStats.pendingRecords} tồn SQLite)</span>
            </div>
          </div>
          <div className="zcs-sync-kpi">
            <div className="kpi-icon purple"><CircleCheck size={20} /></div>
            <div>
              <strong>{syncStats.successRate}%</strong>
              <span>Tỷ lệ đồng bộ thành công</span>
            </div>
          </div>
          <div className="zcs-sync-kpi">
            <div className="kpi-icon amber"><Clock size={20} /></div>
            <div>
              <strong>{formatDuration(syncStats.avgFlightSeconds)}</strong>
              <span>Thời gian bay thu thập TB</span>
            </div>
          </div>
        </div>

        {/* Thanh lọc & tìm kiếm bảng Sync */}
        <div className="zcs-sync-toolbar">
          <div className="zcs-sync-filters">
            <select
              value={syncFilter.uavId}
              onChange={e => dispatch(setSyncFilterUav(e.target.value))}
            >
              <option value="ALL">Tất cả thiết bị UAV</option>
              {uavs.map(u => (
                <option key={u.id} value={u.id}>{u.id} — {u.name}</option>
              ))}
            </select>

            <select
              value={syncFilter.status}
              onChange={e => dispatch(setSyncFilterStatus(e.target.value as SyncStatus | 'ALL'))}
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="COMPLETED">🟢 Hoàn tất (100%)</option>
              <option value="PARTIAL">🟡 Gián đoạn (Còn tồn SQLite)</option>
              <option value="FAILED">🔴 Thất bại Handshake</option>
            </select>

            {hasSyncFilter && (
              <button
                type="button"
                className="zcs-btn-reset"
                onClick={() => dispatch(resetSyncFilter())}
              >
                <X size={14} /> Xóa lọc
              </button>
            )}
          </div>

          <div className="zcs-sync-search">
            <Search size={15} />
            <input
              type="text"
              placeholder="Tìm mã phiên SYNC-..., mã UAV hoặc Zone..."
              value={syncFilter.search}
              onChange={e => dispatch(setSyncFilterSearch(e.target.value))}
            />
          </div>
        </div>

        {/* Bảng Lịch sử Đồng bộ UAV */}
        <div className="zcs-table-wrap">
          <table className="zcs-table">
            <thead>
              <tr>
                <th>Mã phiên (Session ID)</th>
                <th>Thiết bị UAV</th>
                <th>Khu vực bay</th>
                <th>Thời gian bay thu thập</th>
                <th>Điểm dữ liệu gom được</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filteredSessions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="zcs-empty-row">
                    Không tìm thấy phiên đồng bộ UAV nào phù hợp với bộ lọc.
                  </td>
                </tr>
              ) : (
                filteredSessions.map(session => {
                  const pct = session.totalRecords > 0
                    ? Math.round((session.syncedRecords / session.totalRecords) * 100)
                    : 0;
                  const sentBatches = Math.ceil(session.syncedRecords / session.batchSize);

                  return (
                    <tr
                      key={session.id}
                      onClick={() => dispatch(selectSyncSession(session.id))}
                      className="zcs-clickable-row"
                    >
                      <td>
                        <span className="zcs-session-code">{session.syncSessionId}</span>
                      </td>
                      <td>
                        <div className="zcs-uav-cell">
                          <strong><Plane size={13} /> {session.uavId}</strong>
                          <span>{session.uavName}</span>
                        </div>
                      </td>
                      <td>
                        <span className="zcs-zone-chip">
                          <Layers size={12} /> {session.zoneName}
                        </span>
                      </td>
                      <td>
                        <div className="zcs-flight-time-cell">
                          <strong>{formatDuration(session.flightDurationSeconds)}</strong>
                          <span>
                            {formatDateTime(session.flightStartTime)} → {formatDateTime(session.flightEndTime)}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="zcs-progress-cell">
                          <div className="zcs-progress-top">
                            <strong>{session.syncedRecords}/{session.totalRecords} điểm</strong>
                            <span>({sentBatches}/{session.batchCount} lô · {pct}%)</span>
                          </div>
                          <div className="zcs-progress-bar">
                            <div
                              className={`zcs-progress-fill ${session.status.toLowerCase()}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className={`zcs-status-badge ${session.status.toLowerCase()}`}>
                          {session.status === 'COMPLETED' && <CircleCheck size={12} />}
                          {session.status === 'PARTIAL' && <TriangleAlert size={12} />}
                          {session.status === 'FAILED' && <WifiOff size={12} />}
                          {session.status === 'SYNCING' && <RefreshCw size={12} />}
                          {SYNC_STATUS_LABELS[session.status]}
                        </span>
                      </td>
                      <td onClick={e => e.stopPropagation()}>
                        <div className="zcs-row-actions">
                          <button
                            type="button"
                            className="zcs-action-btn"
                            onClick={() => dispatch(selectSyncSession(session.id))}
                            title="Xem chi tiết luồng Handshake & gói JSON Bulk"
                          >
                            <Eye size={14} /> Chi tiết
                          </button>
                          {session.status !== 'COMPLETED' && (
                            <button
                              type="button"
                              className="zcs-action-btn retry"
                              onClick={e => handleRetrySync(session, e)}
                              title="Đồng bộ bù các bản ghi còn tồn trong SQLite (is_synced = 0)"
                            >
                              <RotateCcw size={14} /> Đồng bộ bù
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
        </>
      )}

      {/* ====================================================================
          MODAL CHI TIẾT PHIÊN ĐỒNG BỘ & GÓI BULK JSON (LTJ-25 COMPATIBLE)
         ==================================================================== */}
      {selectedSession && (
        <SyncSessionDetailModal
          session={selectedSession}
          onClose={() => dispatch(selectSyncSession(null))}
          onRetry={e => handleRetrySync(selectedSession, e)}
        />
      )}
    </div>
  );
}

// ==================== MODAL CHI TIẾT PHIÊN ĐỒNG BỘ ====================

function SyncSessionDetailModal({
  session,
  onClose,
  onRetry,
}: {
  session: UavSyncSession;
  onClose: () => void;
  onRetry: (e: React.MouseEvent) => void;
}) {
  const [batchIdx, setBatchIdx] = useState(0);
  const [viewTab, setViewTab] = useState<'table' | 'json'>('table');
  const [copied, setCopied] = useState(false);

  const bulkPayload = useMemo(
    () => buildBulkPayload(session, batchIdx),
    [session, batchIdx],
  );

  const handleCopy = () => {
    navigator.clipboard.writeText(JSON.stringify(bulkPayload, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const sentBatches = Math.ceil(session.syncedRecords / session.batchSize);

  return (
    <div className="zcs-modal-overlay" onClick={onClose}>
      <div className="zcs-modal" onClick={e => e.stopPropagation()}>
        <div className="zcs-modal-header">
          <div>
            <span className="zcs-feature-tag">CHI TIẾT PHIÊN ĐỒNG BỘ UAV</span>
            <h3>{session.syncSessionId}</h3>
          </div>
          <button type="button" className="zcs-modal-close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {/* Luồng 3 bước MQTT Handshake -> Bulk -> Complete */}
        <div className="zcs-mqtt-pipeline">
          <div className={`pipeline-step ${session.handshakeAt ? 'done' : 'err'}`}>
            <div className="step-num">Bước 1 · Handshake</div>
            <code>{SYNC_TOPICS.HANDSHAKE_REQUEST}</code>
            <span>
              {session.handshakeAt
                ? `Đã bắt tay lúc ${new Date(session.handshakeAt).toLocaleTimeString('vi-VN')}`
                : 'Timeout kết nối Broker'}
            </span>
          </div>

          <div className={`pipeline-step ${sentBatches === session.batchCount ? 'done' : sentBatches > 0 ? 'warn' : 'err'}`}>
            <div className="step-num">Bước 2 · Gửi theo lô ({session.batchSize} bản ghi/lô)</div>
            <code>{SYNC_TOPICS.BULK}</code>
            <span>
              Đã đẩy {sentBatches}/{session.batchCount} lô ({session.syncedRecords}/{session.totalRecords} bản ghi)
            </span>
          </div>

          <div className={`pipeline-step ${session.completedAt ? 'done' : 'pending'}`}>
            <div className="step-num">Bước 3 · Hoàn tất phiên</div>
            <code>{SYNC_TOPICS.HANDSHAKE_COMPLETE}</code>
            <span>
              {session.completedAt
                ? `Hoàn tất lúc ${new Date(session.completedAt).toLocaleTimeString('vi-VN')}`
                : 'Chưa hoàn tất (còn bản ghi is_synced = 0)'}
            </span>
          </div>
        </div>

        {/* Cảnh báo lỗi nếu phiên bị gián đoạn */}
        {session.errorMessage && (
          <div className="zcs-modal-alert">
            <TriangleAlert size={16} />
            <span>{session.errorMessage}</span>
            <button type="button" className="zcs-action-btn retry" onClick={onRetry}>
              <RotateCcw size={14} /> Đồng bộ bù ngay
            </button>
          </div>
        )}

        {/* Thanh chọn Lô (Batch 1, Batch 2...) và chế độ xem Bảng / JSON */}
        <div className="zcs-modal-toolbar">
          <div className="zcs-batch-tabs">
            {Array.from({ length: session.batchCount }, (_, i) => {
              const isSent = i < sentBatches;
              return (
                <button
                  type="button"
                  key={i}
                  className={`zcs-batch-btn ${batchIdx === i ? 'active' : ''} ${isSent ? 'sent' : 'unsent'}`}
                  onClick={() => setBatchIdx(i)}
                >
                  Lô #{i + 1} ({isSent ? 'Đã gửi' : 'Tồn SQLite'})
                </button>
              );
            })}
          </div>

          <div className="zcs-view-switch">
            <button
              type="button"
              className={viewTab === 'table' ? 'active' : ''}
              onClick={() => setViewTab('table')}
            >
              Bảng điểm dữ liệu ({bulkPayload.records.length})
            </button>
            <button
              type="button"
              className={viewTab === 'json' ? 'active' : ''}
              onClick={() => setViewTab('json')}
            >
              Gói JSON Bulk
            </button>
          </div>
        </div>

        {/* Nội dung Lô đang chọn */}
        {viewTab === 'table' ? (
          <div className="zcs-modal-table-wrap">
            <table className="zcs-table compact">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Mã thiết bị (Device ID)</th>
                  <th>Nhiệt độ</th>
                  <th>Độ ẩm KK</th>
                  <th>Độ ẩm đất</th>
                  <th>Ánh sáng</th>
                  <th>Độ pH</th>
                  <th>Trạng thái</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {bulkPayload.records.map((rec, idx) => (
                  <tr key={`${rec.deviceId}-${rec.timestamp}-${idx}`}>
                    <td>{batchIdx * session.batchSize + idx + 1}</td>
                    <td><code>{rec.deviceId}</code></td>
                    <td>{typeof rec.temperature === 'number' ? `${rec.temperature.toFixed(1)}°C` : '—'}</td>
                    <td>{typeof rec.humidity === 'number' ? `${rec.humidity.toFixed(1)}%` : '—'}</td>
                    <td>{typeof rec.soilMoisture === 'number' ? `${rec.soilMoisture.toFixed(1)}%` : '—'}</td>
                    <td>{typeof rec.light === 'number' ? `${Math.round(rec.light)} lux` : '—'}</td>
                    <td>{typeof rec.ph === 'number' ? `${rec.ph.toFixed(2)} pH` : '—'}</td>
                    <td>
                      <span className={`zcs-rec-status ${rec.status.toLowerCase()}`}>
                        {rec.status}
                      </span>
                    </td>
                    <td>{new Date(rec.timestamp * 1000).toLocaleTimeString('vi-VN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="zcs-json-box">
            <div className="zcs-json-head">
              <span>Topic: <code>{SYNC_TOPICS.BULK}</code> — Lô #{batchIdx + 1}</span>
              <button type="button" className="zcs-copy-btn" onClick={handleCopy}>
                <Copy size={13} />
                {copied ? 'Đã sao chép!' : 'Sao chép JSON'}
              </button>
            </div>
            <pre>{JSON.stringify(bulkPayload, null, 2)}</pre>
          </div>
        )}
      </div>
    </div>
  );
}

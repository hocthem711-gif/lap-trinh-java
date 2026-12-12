import { useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  ShieldAlert,
  SlidersHorizontal,
  BellRing,
  CircleCheck,
  TriangleAlert,
  Info,
  Thermometer,
  Droplets,
  Sprout,
  Sun,
  FlaskConical,
  Battery,
  RotateCcw,
  Search,
  Save,
  Check,
  X,
  Trash2,
  Eye,
  Mail,
  Clock,
  FlaskRound,
} from 'lucide-react';
import type { AppDispatch, RootState } from '../store';
import {
  initThresholdAlertModule,
  loadThresholdsForZone,
  saveZoneThresholdRule,
  resetZoneThresholds,
  acknowledgeAlertById,
  closeAlertById,
  closeAllOpenAlerts,
  deleteAlertById,
  deleteAllAlerts,
  triggerExtremeTelemetryBurst,
  setSelectedThresholdFarmId,
  setSelectedThresholdZoneId,
  setAlertFilterLevel,
  setAlertFilterStatus,
  setAlertFilterSearch,
  resetAlertFilters,
  selectAlertForModal,
  clearActionBanner,
  selectFilteredAlerts,
  selectAlertSummaryStats,
  selectSelectedAlertItem,
} from '../store/slices/alertSlice';
import {
  SENSOR_THRESHOLD_PRESETS,
  ALERT_LEVEL_LABELS,
  ALERT_STATUS_LABELS,
  ALERT_SOURCE_LABELS,
  type AlertItem,
  type AlertSourceType,
  type AlertStatus,
  type BackendAlertLevel,
  type ThresholdRule,
} from '../types/alert';
import './ThresholdAlertManagement.css';

const SENSOR_ICONS: Record<AlertSourceType, typeof Thermometer> = {
  TEMPERATURE: Thermometer,
  HUMIDITY: Droplets,
  SOIL_MOISTURE: Sprout,
  LIGHT: Sun,
  PH: FlaskConical,
  UAV_BATTERY: Battery,
};

const SYSTEM_CONFIG_STORAGE_KEY = 'smartfarm_alert_system_config';
const PAGE_SIZE = 15;

interface SystemAlertConfig {
  timeoutSeconds: number;
  lowBatteryPercent: number;
  webNotify: boolean;
  emailNotify: boolean;
  notifyEmail: string;
}

const DEFAULT_SYSTEM_CONFIG: SystemAlertConfig = {
  timeoutSeconds: 300,
  lowBatteryPercent: 20,
  webNotify: true,
  emailNotify: true,
  notifyEmail: 'admin@smartfarm.vn',
};

function loadSystemConfig(): SystemAlertConfig {
  try {
    const raw = localStorage.getItem(SYSTEM_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_SYSTEM_CONFIG;
    return { ...DEFAULT_SYSTEM_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SYSTEM_CONFIG;
  }
}

type SimpleThresholdPatch = Partial<
  Pick<ThresholdRule, 'minValue' | 'maxValue' | 'enabled'>
>;

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

export default function ThresholdAlertManagement() {
  const dispatch = useDispatch<AppDispatch>();
  const {
    farms,
    zones,
    alerts,
    selectedFarmId,
    selectedZoneId,
    zoneThresholds,
    filter,
    loadingThresholds,
    savingThresholdSensor,
    simulatingExtreme,
    lastActionBanner,
  } = useSelector((state: RootState) => state.alert);

  const filteredAlerts = useSelector(selectFilteredAlerts);
  const summaryStats = useSelector(selectAlertSummaryStats);
  const selectedAlert = useSelector(selectSelectedAlertItem);

  const [activeTab, setActiveTab] = useState<'ALERTS' | 'THRESHOLDS'>('ALERTS');
  const [hideTimeoutNoise, setHideTimeoutNoise] = useState<boolean>(false);
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);

  const [draftEdits, setDraftEdits] = useState<Record<number, SimpleThresholdPatch>>({});
  const [ruleError, setRuleError] = useState<Record<number, string>>({});
  const [resolveNoteInput, setResolveNoteInput] = useState<string>('');

  const [sysConfig, setSysConfig] = useState<SystemAlertConfig>(loadSystemConfig);
  const [sysConfigSavedMsg, setSysConfigSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    dispatch(initThresholdAlertModule());
    dispatch(setAlertFilterStatus('OPEN'));
  }, [dispatch]);

  const displayedAlerts = useMemo(() => {
    if (!hideTimeoutNoise) return filteredAlerts;
    return filteredAlerts.filter((item) => !item.message.includes('[MẤT TÍN HIỆU]'));
  }, [filteredAlerts, hideTimeoutNoise]);

  const pagedAlerts = useMemo(
    () => displayedAlerts.slice(0, visibleCount),
    [displayedAlerts, visibleCount],
  );

  const farmZones = zones.filter((z) => z.farmId === selectedFarmId);
  const activeZone =
    zones.find((z) => z.id === selectedZoneId) ?? farmZones[0] ?? zones[0];

  const handleFarmChange = (farmId: number) => {
    dispatch(setSelectedThresholdFarmId(farmId));
    const nextZones = zones.filter((z) => z.farmId === farmId);
    if (nextZones.length > 0) {
      setDraftEdits({});
      setRuleError({});
      dispatch(loadThresholdsForZone(nextZones[0].id));
    }
  };

  const handleZoneChange = (zoneId: number) => {
    setDraftEdits({});
    setRuleError({});
    dispatch(setSelectedThresholdZoneId(zoneId));
    dispatch(loadThresholdsForZone(zoneId));
  };

  const getEffectiveRule = (rule: ThresholdRule): ThresholdRule => {
    const patch = draftEdits[rule.id];
    if (!patch) return rule;
    return { ...rule, ...patch };
  };

  const handleFieldChange = (
    rule: ThresholdRule,
    field: keyof SimpleThresholdPatch,
    value: number | boolean,
  ) => {
    setDraftEdits((prev) => ({
      ...prev,
      [rule.id]: {
        ...prev[rule.id],
        [field]: value,
      },
    }));
    setRuleError((prev) => {
      const next = { ...prev };
      delete next[rule.id];
      return next;
    });
  };

  const handleSaveRule = async (rule: ThresholdRule) => {
    const effective = getEffectiveRule(rule);
    if (effective.minValue >= effective.maxValue) {
      setRuleError((prev) => ({
        ...prev,
        [rule.id]: 'Min phải nhỏ hơn Max.',
      }));
      return;
    }

    const span = Math.max(2, Math.round((effective.maxValue - effective.minValue) * 0.25));
    const safeCritMin = Math.min(effective.criticalMin, effective.minValue - span);
    const safeCritMax = Math.max(effective.criticalMax, effective.maxValue + span);

    await dispatch(
      saveZoneThresholdRule({
        id: effective.id,
        zoneId: effective.zoneId,
        sensorType: effective.sensorType,
        minValue: effective.minValue,
        maxValue: effective.maxValue,
        criticalMin: safeCritMin,
        criticalMax: safeCritMax,
        timeoutSeconds: sysConfig.timeoutSeconds,
        batteryLowThreshold: sysConfig.lowBatteryPercent,
        enabled: effective.enabled,
      }),
    );

    setDraftEdits((prev) => {
      const next = { ...prev };
      delete next[rule.id];
      return next;
    });
  };

  const handleResetZoneDefaults = async () => {
    if (!activeZone) return;
    setDraftEdits({});
    setRuleError({});
    await dispatch(resetZoneThresholds(activeZone.id));
  };

  const handleSaveSystemConfig = () => {
    localStorage.setItem(SYSTEM_CONFIG_STORAGE_KEY, JSON.stringify(sysConfig));
    setSysConfigSavedMsg(
      `Đã lưu cấu hình: Timeout ${sysConfig.timeoutSeconds}s, Pin yếu ${sysConfig.lowBatteryPercent}%, Thông báo ${sysConfig.emailNotify ? sysConfig.notifyEmail : 'chỉ Web'}.`,
    );
    setTimeout(() => setSysConfigSavedMsg(null), 4000);
  };

  const handleOpenCloseModal = (alertItem: AlertItem) => {
    setResolveNoteInput(
      alertItem.resolvedNote ||
        `Đã kiểm tra ${alertItem.sensorCode} tại ${alertItem.zoneName} và xử lý ổn định.`,
    );
    dispatch(selectAlertForModal(alertItem.id));
  };

  const handleConfirmCloseAlert = async () => {
    if (!selectedAlert) return;
    await dispatch(
      closeAlertById({
        alertId: selectedAlert.id,
        note: resolveNoteInput,
      }),
    );
    setResolveNoteInput('');
  };

  return (
    <div className="ta-clean-page">
      {/* 1. THANH CHUYỂN TAB GỌN GÀNG */}
      <div className="ta-clean-topbar">
        <div className="ta-tab-pills">
          <button
            type="button"
            className={`ta-clean-tab ${activeTab === 'ALERTS' ? 'active' : ''}`}
            onClick={() => setActiveTab('ALERTS')}
          >
            <BellRing size={16} />
            <span>
              Danh sách Cảnh báo
              {summaryStats.openCount > 0 ? ` (${summaryStats.openCount} đang mở)` : ''}
            </span>
          </button>

          <button
            type="button"
            className={`ta-clean-tab ${activeTab === 'THRESHOLDS' ? 'active' : ''}`}
            onClick={() => setActiveTab('THRESHOLDS')}
          >
            <SlidersHorizontal size={16} />
            <span>Cài đặt Ngưỡng &amp; Thông báo</span>
          </button>
        </div>

        {activeTab === 'ALERTS' && (summaryStats.openCount > 0 || alerts.length > 0) && (
          <div className="ta-top-actions">
            {summaryStats.openCount > 0 && (
              <button
                type="button"
                className="ta-clean-btn btn-outline"
                onClick={() => dispatch(closeAllOpenAlerts(filter.zoneId))}
              >
                <Check size={15} />
                <span>Đóng tất cả đang mở ({summaryStats.openCount})</span>
              </button>
            )}

            {alerts.length > 0 && (
              <button
                type="button"
                className="ta-clean-btn btn-red"
                onClick={() => {
                  if (window.confirm(`Bạn có chắc muốn xóa tất cả ${alerts.length} thông báo?`)) {
                    dispatch(deleteAllAlerts());
                  }
                }}
              >
                <Trash2 size={15} />
                <span>Xóa tất cả ({alerts.length})</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* THÔNG BÁO THAO TÁC */}
      {(lastActionBanner || sysConfigSavedMsg) && (
        <div className="ta-clean-toast">
          <span>{sysConfigSavedMsg || lastActionBanner}</span>
          <button
            type="button"
            onClick={() => {
              setSysConfigSavedMsg(null);
              dispatch(clearActionBanner());
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* ==================== TAB 1: DANH SÁCH CẢNH BÁO (F08) ==================== */}
      {activeTab === 'ALERTS' ? (
        <section className="ta-clean-card">
          <div className="ta-simple-filters">
            <div className="ta-search-input">
              <Search size={15} />
              <input
                type="search"
                value={filter.searchQuery}
                onChange={(e) => {
                  setVisibleCount(PAGE_SIZE);
                  dispatch(setAlertFilterSearch(e.target.value));
                }}
                placeholder="Tìm mã cảm biến, khu vực, nội dung..."
              />
            </div>

            <select
              value={filter.level}
              onChange={(e) => {
                setVisibleCount(PAGE_SIZE);
                dispatch(setAlertFilterLevel(e.target.value as BackendAlertLevel | 'ALL'));
              }}
            >
              <option value="ALL">Mọi mức độ</option>
              <option value="CRITICAL">Nguy hiểm</option>
              <option value="WARNING">Cảnh báo</option>
              <option value="INFO">Thông tin</option>
            </select>

            <select
              value={filter.status}
              onChange={(e) => {
                setVisibleCount(PAGE_SIZE);
                dispatch(setAlertFilterStatus(e.target.value as AlertStatus | 'ALL'));
              }}
            >
              <option value="OPEN">Đang mở</option>
              <option value="ACKNOWLEDGED">Đã tiếp nhận</option>
              <option value="RESOLVED">Đã đóng</option>
              <option value="ALL">Tất cả trạng thái</option>
            </select>

            <label className="ta-noise-toggle">
              <input
                type="checkbox"
                checked={hideTimeoutNoise}
                onChange={(e) => {
                  setVisibleCount(PAGE_SIZE);
                  setHideTimeoutNoise(e.target.checked);
                }}
              />
              <span>Ẩn tin mất tín hiệu</span>
            </label>

            {(filter.searchQuery || filter.level !== 'ALL' || filter.status !== 'OPEN' || hideTimeoutNoise) && (
              <button
                type="button"
                className="ta-clean-btn btn-outline"
                onClick={() => {
                  setHideTimeoutNoise(false);
                  setVisibleCount(PAGE_SIZE);
                  dispatch(resetAlertFilters());
                  dispatch(setAlertFilterStatus('OPEN'));
                }}
              >
                <RotateCcw size={14} /> Đặt lại
              </button>
            )}
          </div>

          <div className="ta-clean-table-wrap">
            <table className="ta-clean-table">
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Mức độ</th>
                  <th>Khu vực &amp; Thiết bị</th>
                  <th>Số đo &amp; Nội dung</th>
                  <th>Trạng thái &amp; Xử lý</th>
                </tr>
              </thead>
              <tbody>
                {pagedAlerts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="ta-clean-empty">
                      Không có cảnh báo nào khớp bộ lọc hiện tại.
                    </td>
                  </tr>
                ) : (
                  pagedAlerts.map((item) => {
                    const SourceIcon = SENSOR_ICONS[item.sensorType] || Info;
                    const sourceLabel = ALERT_SOURCE_LABELS[item.sensorType];
                    const showSourceLabel =
                      Boolean(sourceLabel) && !item.sensorCode.includes(`(${sourceLabel})`);
                    return (
                      <tr key={item.id} className={!item.isRead ? 'row-unread' : ''}>
                        <td className="ta-col-time">
                          <strong>{item.alertCode}</strong>
                          <div className="ta-sub-txt">{formatShortTime(item.createdAt)}</div>
                        </td>

                        <td>
                          <span className={`ta-pill lvl-${item.alertLevel.toLowerCase()}`}>
                            {item.alertLevel === 'CRITICAL' ? (
                              <ShieldAlert size={12} />
                            ) : (
                              <TriangleAlert size={12} />
                            )}
                            {ALERT_LEVEL_LABELS[item.alertLevel]}
                          </span>
                        </td>

                        <td>
                          <strong>{item.zoneName}</strong>
                          <div className="ta-sub-txt">
                            <SourceIcon size={12} /> {item.sensorCode}
                            {showSourceLabel ? ` (${sourceLabel})` : ''}
                          </div>
                        </td>

                        <td className="ta-col-msg">
                          <div className="ta-measure-line">
                            <strong className="txt-red">
                              {item.measuredValue} {item.unit}
                            </strong>
                            <span className="ta-safe-range">
                              (An toàn: {item.thresholdMin}–{item.thresholdMax} {item.unit})
                            </span>
                          </div>
                          <div>{item.message}</div>
                          {item.resolvedNote && (
                            <div className="ta-note-done">
                              ✓ {item.resolvedNote}
                            </div>
                          )}
                        </td>

                        <td>
                          <div className="ta-status-actions">
                            <span className={`ta-pill st-${item.status.toLowerCase()}`}>
                              {ALERT_STATUS_LABELS[item.status]}
                            </span>

                            <div className="ta-btn-group">
                              {!item.isRead && item.status === 'OPEN' && (
                                <button
                                  type="button"
                                  className="ta-mini-btn blue"
                                  onClick={() => dispatch(acknowledgeAlertById(item.id))}
                                >
                                  <Eye size={13} /> Tiếp nhận
                                </button>
                              )}

                              {item.status !== 'RESOLVED' ? (
                                <button
                                  type="button"
                                  className="ta-mini-btn green"
                                  onClick={() => handleOpenCloseModal(item)}
                                >
                                  <Check size={13} /> Đóng
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="ta-mini-btn slate"
                                  onClick={() => handleOpenCloseModal(item)}
                                >
                                  Xem
                                </button>
                              )}

                              <button
                                type="button"
                                className="ta-mini-btn danger"
                                onClick={() => dispatch(deleteAlertById(item.id))}
                                title="Xóa"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {displayedAlerts.length > visibleCount && (
            <div className="ta-load-more">
              <span>
                Đang hiển thị {pagedAlerts.length} / {displayedAlerts.length} cảnh báo
              </span>
              <button
                type="button"
                className="ta-clean-btn btn-outline"
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
              >
                Xem thêm
              </button>
            </div>
          )}
        </section>
      ) : (
        /* ==================== TAB 2: CÀI ĐẶT NGƯỠNG & THÔNG BÁO (F09 + F10) ==================== */
        <div className="ta-settings-stack">
          <section className="ta-clean-card">
            <div className="ta-card-head">
              <div>
                <h3>Ngưỡng an toàn cảm biến theo Khu vực (F09)</h3>
                <p>Hệ thống tự động cảnh báo khi giá trị đo vượt ngoài khoảng Tối thiểu – Tối đa.</p>
              </div>

              <button
                type="button"
                className="ta-clean-btn btn-outline"
                onClick={handleResetZoneDefaults}
              >
                <RotateCcw size={14} /> Khôi phục mặc định
              </button>
            </div>

            <div className="ta-zone-bar">
              <div className="ta-field-inline">
                <label htmlFor="ta-farm-sel">Trang trại:</label>
                <select
                  id="ta-farm-sel"
                  value={selectedFarmId}
                  onChange={(e) => handleFarmChange(Number(e.target.value))}
                >
                  {farms.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ta-field-inline">
                <label htmlFor="ta-zone-sel">Khu vực:</label>
                <select
                  id="ta-zone-sel"
                  value={activeZone?.id ?? selectedZoneId}
                  onChange={(e) => handleZoneChange(Number(e.target.value))}
                >
                  {farmZones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {loadingThresholds ? (
              <div className="ta-clean-empty">Đang tải cấu hình ngưỡng...</div>
            ) : (
              <div className="ta-clean-table-wrap">
                <table className="ta-clean-table ta-threshold-table">
                  <thead>
                    <tr>
                      <th>Loại cảm biến</th>
                      <th>Tối thiểu (Min)</th>
                      <th>Tối đa (Max)</th>
                      <th>Trạng thái</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {zoneThresholds.map((rule) => {
                      const eff = getEffectiveRule(rule);
                      const preset = SENSOR_THRESHOLD_PRESETS[rule.sensorType];
                      const Icon = SENSOR_ICONS[rule.sensorType] || Thermometer;
                      const isSaving = savingThresholdSensor === rule.sensorType;
                      const isDirty = Boolean(draftEdits[rule.id]);
                      const errText = ruleError[rule.id];

                      return (
                        <tr key={rule.id} className={!eff.enabled ? 'row-disabled' : ''}>
                          <td>
                            <div className="ta-sensor-cell">
                              <Icon size={16} />
                              <div>
                                <strong>{preset?.label || rule.sensorType}</strong>
                                {preset?.unit && (
                                  <span className="ta-unit-tag"> ({preset.unit})</span>
                                )}
                              </div>
                            </div>
                            {errText && <div className="ta-rule-err">{errText}</div>}
                          </td>

                          <td>
                            <input
                              type="number"
                              className="ta-compact-num"
                              step={preset?.step ?? 1}
                              value={eff.minValue}
                              disabled={!eff.enabled}
                              onChange={(e) =>
                                handleFieldChange(rule, 'minValue', Number(e.target.value))
                              }
                            />
                          </td>

                          <td>
                            <input
                              type="number"
                              className="ta-compact-num"
                              step={preset?.step ?? 1}
                              value={eff.maxValue}
                              disabled={!eff.enabled}
                              onChange={(e) =>
                                handleFieldChange(rule, 'maxValue', Number(e.target.value))
                              }
                            />
                          </td>

                          <td>
                            <label className="ta-switch">
                              <input
                                type="checkbox"
                                checked={eff.enabled}
                                onChange={(e) =>
                                  handleFieldChange(rule, 'enabled', e.target.checked)
                                }
                              />
                              <span>{eff.enabled ? 'Bật' : 'Tắt'}</span>
                            </label>
                          </td>

                          <td>
                            <button
                              type="button"
                              className={`ta-mini-btn ${isDirty ? 'blue' : 'slate'}`}
                              disabled={isSaving}
                              onClick={() => handleSaveRule(rule)}
                            >
                              <Save size={13} />
                              <span>{isSaving ? 'Đang lưu...' : 'Lưu'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* CẤU HÌNH TIMEOUT, PIN YẾU (F09) & KÊNH THÔNG BÁO (F10) */}
          <section className="ta-clean-card">
            <div className="ta-card-head">
              <div>
                <h3>Cảnh báo Thiết bị &amp; Kênh Thông báo (F09 &amp; F10)</h3>
                <p>Thiết lập thời gian chờ mất tín hiệu, mức pin yếu UAV và địa chỉ nhận thông báo.</p>
              </div>

              <button
                type="button"
                className="ta-clean-btn btn-outline"
                disabled={simulatingExtreme}
                onClick={() => {
                  setActiveTab('ALERTS');
                  dispatch(triggerExtremeTelemetryBurst());
                }}
              >
                <FlaskRound size={14} />
                <span>{simulatingExtreme ? 'Đang tạo...' : 'Tạo cảnh báo mẫu (Demo)'}</span>
              </button>
            </div>

            <div className="ta-sys-grid">
              <div className="ta-sys-field">
                <label htmlFor="cfg-timeout">
                  <Clock size={14} /> Thời gian chờ mất dữ liệu (giây)
                </label>
                <input
                  id="cfg-timeout"
                  type="number"
                  min={30}
                  step={30}
                  value={sysConfig.timeoutSeconds}
                  onChange={(e) =>
                    setSysConfig((prev) => ({
                      ...prev,
                      timeoutSeconds: Math.max(30, Number(e.target.value)),
                    }))
                  }
                />
              </div>

              <div className="ta-sys-field">
                <label htmlFor="cfg-battery">
                  <Battery size={14} /> Ngưỡng pin yếu UAV (%)
                </label>
                <input
                  id="cfg-battery"
                  type="number"
                  min={5}
                  max={50}
                  value={sysConfig.lowBatteryPercent}
                  onChange={(e) =>
                    setSysConfig((prev) => ({
                      ...prev,
                      lowBatteryPercent: Math.min(50, Math.max(5, Number(e.target.value))),
                    }))
                  }
                />
              </div>

              <div className="ta-sys-field">
                <label htmlFor="cfg-email">
                  <Mail size={14} /> Email nhận cảnh báo (F10)
                </label>
                <input
                  id="cfg-email"
                  type="email"
                  disabled={!sysConfig.emailNotify}
                  value={sysConfig.notifyEmail}
                  onChange={(e) =>
                    setSysConfig((prev) => ({ ...prev, notifyEmail: e.target.value }))
                  }
                  placeholder="admin@smartfarm.vn"
                />
              </div>
            </div>

            <div className="ta-sys-footer">
              <div className="ta-notify-checks">
                <label className="ta-noise-toggle">
                  <input
                    type="checkbox"
                    checked={sysConfig.webNotify}
                    onChange={(e) =>
                      setSysConfig((prev) => ({ ...prev, webNotify: e.target.checked }))
                    }
                  />
                  <span>Thông báo trên Web</span>
                </label>

                <label className="ta-noise-toggle">
                  <input
                    type="checkbox"
                    checked={sysConfig.emailNotify}
                    onChange={(e) =>
                      setSysConfig((prev) => ({ ...prev, emailNotify: e.target.checked }))
                    }
                  />
                  <span>Gửi Email khi có cảnh báo</span>
                </label>
              </div>

              <button
                type="button"
                className="ta-clean-btn btn-green"
                onClick={handleSaveSystemConfig}
              >
                <Save size={14} />
                <span>Lưu cấu hình</span>
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ==================== MODAL ĐÓNG SỰ CỐ GỌN GÀNG ==================== */}
      {selectedAlert && (
        <div
          className="ta-clean-backdrop"
          onClick={() => dispatch(selectAlertForModal(null))}
        >
          <div className="ta-clean-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ta-modal-top">
              <h3>
                {selectedAlert.status === 'RESOLVED'
                  ? `Chi tiết Cảnh báo ${selectedAlert.alertCode}`
                  : `Xác nhận Đóng Cảnh báo ${selectedAlert.alertCode}`}
              </h3>
              <button
                type="button"
                onClick={() => dispatch(selectAlertForModal(null))}
              >
                <X size={18} />
              </button>
            </div>

            <div className="ta-modal-summary">
              <div>
                <strong>Thiết bị:</strong> {selectedAlert.sensorCode} — {selectedAlert.zoneName}
              </div>
              <div>
                <strong>Số đo vi phạm:</strong>{' '}
                <span className="txt-red">
                  {selectedAlert.measuredValue} {selectedAlert.unit}
                </span>{' '}
                (An toàn: {selectedAlert.thresholdMin}–{selectedAlert.thresholdMax}{' '}
                {selectedAlert.unit})
              </div>
              <p>{selectedAlert.message}</p>
            </div>

            <div className="ta-modal-field">
              <label>Ghi chú cách xử lý:</label>
              <textarea
                rows={3}
                value={resolveNoteInput}
                onChange={(e) => setResolveNoteInput(e.target.value)}
                placeholder="Nhập hành động xử lý..."
              />
            </div>

            <div className="ta-modal-actions">
              <button
                type="button"
                className="ta-clean-btn btn-outline"
                onClick={() => dispatch(selectAlertForModal(null))}
              >
                Hủy
              </button>
              <button
                type="button"
                className="ta-clean-btn btn-green"
                onClick={handleConfirmCloseAlert}
              >
                <CircleCheck size={15} />
                <span>
                  {selectedAlert.status === 'RESOLVED'
                    ? 'Lưu ghi chú'
                    : 'Xác nhận Đã xử lý'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

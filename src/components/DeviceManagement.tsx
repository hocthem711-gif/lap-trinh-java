import { useState, useEffect, useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  Plane, Radio, Search, Plus, Trash2, Eye, Signal, Pencil, Lock, AlertCircle,
  Activity, WifiOff, Wrench, X, Server, MapPin, Clock, Battery, Cpu
} from 'lucide-react';
import type { RootState, AppDispatch } from '../store';
import type { UAV, Gateway, UAVStatus, GatewayStatus, Zone } from '../types';
import {
  fetchUAVs, fetchGateways, createUAV, updateUAV, createGateway, updateGateway, deleteUAV, deleteGateway,
  setActiveTab, setSearchQuery, setStatusFilter, clearError,
  type DeviceTab,
} from '../store/slices/deviceSlice';
import { fetchAllSensors } from '../store/slices/sensorSlice';
import { initFlightMonitorData } from '../store/slices/flightMonitorSlice';
import { getSavedRoles } from '../services/authService';
import { zoneApi } from '../services/api';
import './DeviceManagement.css';

/**
 * DeviceManagement — Trang quản lý UAV/Gateway
 * Task: LTJ-9 - Sprint 2
 * Author: Quatrungvoon (Nguyễn Trường An)
 */

// ==================== Status Helpers ====================
const UAV_STATUS_LABELS: Record<UAVStatus, string> = {
  ACTIVE: 'Đang hoạt động', IDLE: 'Chờ lệnh', MAINTENANCE: 'Bảo trì', OFFLINE: 'Mất kết nối',
};

const GW_STATUS_LABELS: Record<GatewayStatus, string> = {
  ONLINE: 'Trực tuyến', OFFLINE: 'Ngoại tuyến', ERROR: 'Lỗi',
};

function getStatusClass(status: string): string {
  return status.toLowerCase();
}

function getBatteryLevel(battery: number): string {
  if (battery >= 60) return 'high';
  if (battery >= 25) return 'medium';
  return 'low';
}

function getSignalLevel(signal: number): { level: string; bars: number } {
  if (signal >= 80) return { level: 'strong', bars: 4 };
  if (signal >= 50) return { level: 'medium', bars: 3 };
  if (signal >= 20) return { level: 'weak', bars: 2 };
  return { level: 'weak', bars: 1 };
}

function formatTimeAgo(isoString: string): string {
  const diff = Date.now() - new Date(isoString).getTime();
  if (diff < 60000) return 'Vừa xong';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} phút trước`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} giờ trước`;
  return `${Math.floor(diff / 86400000)} ngày trước`;
}

// ==================== Main Component ====================
export default function DeviceManagement() {
  const dispatch = useDispatch<AppDispatch>();
  const { activeTab, searchQuery, statusFilter, loading, error, uavs: rawUavs, gateways: rawGateways } = useSelector((s: RootState) => s.device);
  const monitorSessions = useSelector((s: RootState) => s.flightMonitor.sessions);
  const sensors = useSelector((s: RootState) => s.sensor.sensors);

  const roles = getSavedRoles();
  const canManageDevices = roles.includes('ROLE_ADMIN') || roles.includes('ROLE_OPERATOR');

  const [zones, setZones] = useState<Zone[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingUAV, setEditingUAV] = useState<UAV | null>(null);
  const [editingGateway, setEditingGateway] = useState<Gateway | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [selectedUAV, setSelectedUAV] = useState<UAV | null>(null);
  const [selectedGateway, setSelectedGateway] = useState<Gateway | null>(null);

  useEffect(() => {
    dispatch(fetchUAVs());
    dispatch(fetchGateways());
    dispatch(fetchAllSensors());
    zoneApi.getAll().then(setZones).catch(() => setZones([]));
    if (monitorSessions.length === 0) {
      dispatch(initFlightMonitorData());
    }
  }, [dispatch, monitorSessions.length]);

  // Chỉ đồng bộ thông số telemetry trực tiếp khi UAV thực sự đang bay hoặc có telemetry mới hơn
  const uavs = useMemo<UAV[]>(() => {
    if (monitorSessions.length === 0) return rawUavs;
    return rawUavs.map((u) => {
      if (u.status === 'OFFLINE' || u.isConnected === false) {
        return u;
      }
      const live = monitorSessions.find((s) => s.uavId === u.id);
      if (!live) return u;
      const isLiveFlying = live.status === 'FLYING' || live.status === 'RETURNING';
      const liveTs = live.lastTelemetryAt ? new Date(live.lastTelemetryAt).getTime() : 0;
      const rawTs = u.lastSeen ? new Date(u.lastSeen).getTime() : 0;
      if (!isLiveFlying && liveTs <= rawTs) {
        return u;
      }
      const mappedStatus: UAVStatus = isLiveFlying
        ? 'ACTIVE'
        : live.status === 'COLLECTION_ERROR'
          ? 'MAINTENANCE'
          : u.status;
      return {
        ...u,
        name: live.uavName || u.name,
        model: live.uavModel || u.model,
        battery: Math.round(live.batteryPercent),
        signal: Math.round(live.signalStrength),
        status: mappedStatus,
        location: live.zoneName || u.location,
        lastSeen: live.lastTelemetryAt || u.lastSeen,
      };
    });
  }, [rawUavs, monitorSessions]);

  const gateways = useMemo<Gateway[]>(() => {
    return rawGateways.map((gw) => {
      if (gw.zoneId && sensors.length > 0 && gw.connectedSensors === 0) {
        const count = sensors.filter((s) => s.zoneId === gw.zoneId).length;
        return { ...gw, connectedSensors: count };
      }
      return gw;
    });
  }, [rawGateways, sensors]);

  const filteredUAVs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return uavs.filter((u) => {
      const matchesSearch =
        !q ||
        u.name.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q) ||
        u.model.toLowerCase().includes(q);
      const matchesStatus = statusFilter === 'ALL' || u.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [uavs, searchQuery, statusFilter]);

  const filteredGateways = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return gateways.filter((g) => {
      const matchesSearch =
        !q ||
        g.name.toLowerCase().includes(q) ||
        g.id.toLowerCase().includes(q) ||
        g.ipAddress.toLowerCase().includes(q) ||
        (g.zoneName ?? '').toLowerCase().includes(q);
      const matchesStatus = statusFilter === 'ALL' || g.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [gateways, searchQuery, statusFilter]);

  // UAV Stats
  const uavActive = uavs.filter(u => u.status === 'ACTIVE').length;
  const uavIdle = uavs.filter(u => u.status === 'IDLE').length;
  const uavMaintenance = uavs.filter(u => u.status === 'MAINTENANCE').length;
  const uavOffline = uavs.filter(u => u.status === 'OFFLINE').length;

  // Gateway Stats
  const gwOnline = gateways.filter(g => g.status === 'ONLINE').length;
  const gwOffline = gateways.filter(g => g.status === 'OFFLINE').length;
  const gwError = gateways.filter(g => g.status === 'ERROR').length;
  const totalConnectedSensors = gateways.reduce((sum, g) => sum + g.connectedSensors, 0);

  const handleDelete = async (id: string) => {
    setDeleteError(null);
    try {
      if (activeTab === 'uav') {
        await dispatch(deleteUAV(id)).unwrap();
      } else {
        await dispatch(deleteGateway(id)).unwrap();
      }
      setDeleteConfirm(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Không thể xóa thiết bị');
    }
  };

  return (
    <div className="device-management">
      {error && (
        <div className="device-error-banner" role="alert">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <AlertCircle size={16} />
            {error}
          </span>
          <button type="button" onClick={() => dispatch(clearError())} aria-label="Đóng thông báo lỗi">
            <X size={16} />
          </button>
        </div>
      )}

      {/* Tab Navigation */}
      <div className="device-tabs">
        <button
          className={`device-tab-btn ${activeTab === 'uav' ? 'active' : ''}`}
          onClick={() => dispatch(setActiveTab('uav'))}
        >
          <Plane size={18} />
          Thiết bị UAV
          <span className="tab-count">{uavs.length}</span>
        </button>
        <button
          className={`device-tab-btn ${activeTab === 'gateway' ? 'active' : ''}`}
          onClick={() => dispatch(setActiveTab('gateway'))}
        >
          <Server size={18} />
          Gateway
          <span className="tab-count">{gateways.length}</span>
        </button>
      </div>

      {/* Stats Bar */}
      {activeTab === 'uav' ? (
        <div className="device-stats-bar">
          <div className="device-stat-card">
            <div className="stat-icon-box blue"><Plane size={20} /></div>
            <div className="stat-info"><h4>{uavs.length}</h4><span>Tổng UAV</span></div>
          </div>
          <div className="device-stat-card">
            <div className="stat-icon-box green"><Activity size={20} /></div>
            <div className="stat-info"><h4>{uavActive}</h4><span>Đang hoạt động</span></div>
          </div>
          <div className="device-stat-card">
            <div className="stat-icon-box amber"><Wrench size={20} /></div>
            <div className="stat-info"><h4>{uavMaintenance + uavIdle}</h4><span>Bảo trì / Chờ</span></div>
          </div>
          <div className="device-stat-card">
            <div className="stat-icon-box red"><WifiOff size={20} /></div>
            <div className="stat-info"><h4>{uavOffline}</h4><span>Mất kết nối</span></div>
          </div>
        </div>
      ) : (
        <div className="device-stats-bar">
          <div className="device-stat-card">
            <div className="stat-icon-box blue"><Server size={20} /></div>
            <div className="stat-info"><h4>{gateways.length}</h4><span>Tổng Gateway</span></div>
          </div>
          <div className="device-stat-card">
            <div className="stat-icon-box green"><Radio size={20} /></div>
            <div className="stat-info"><h4>{gwOnline}</h4><span>Trực tuyến</span></div>
          </div>
          <div className="device-stat-card">
            <div className="stat-icon-box red"><WifiOff size={20} /></div>
            <div className="stat-info"><h4>{gwOffline + gwError}</h4><span>Lỗi / Ngoại tuyến</span></div>
          </div>
          <div className="device-stat-card">
            <div className="stat-icon-box purple"><Signal size={20} /></div>
            <div className="stat-info"><h4>{totalConnectedSensors}</h4><span>Cảm biến kết nối</span></div>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="device-toolbar">
        <div className="device-toolbar-left">
          <div className="device-search-wrapper">
            <Search size={16} />
            <input
              className="device-search-input"
              type="text"
              placeholder={activeTab === 'uav' ? 'Tìm theo tên, mã UAV hoặc model...' : 'Tìm theo tên, mã Gateway hoặc IP...'}
              value={searchQuery}
              onChange={e => dispatch(setSearchQuery(e.target.value))}
            />
          </div>
          <select
            className="device-filter-select"
            value={statusFilter}
            onChange={e => dispatch(setStatusFilter(e.target.value))}
          >
            <option value="ALL">Tất cả trạng thái</option>
            {activeTab === 'uav' ? (
              <>
                <option value="ACTIVE">Đang hoạt động</option>
                <option value="IDLE">Chờ lệnh</option>
                <option value="MAINTENANCE">Bảo trì</option>
                <option value="OFFLINE">Mất kết nối</option>
              </>
            ) : (
              <>
                <option value="ONLINE">Trực tuyến</option>
                <option value="OFFLINE">Ngoại tuyến</option>
                <option value="ERROR">Lỗi</option>
              </>
            )}
          </select>
        </div>
        {canManageDevices ? (
          <button className="btn-add-device" onClick={() => setShowAddModal(true)}>
            <Plus size={16} />
            Thêm {activeTab === 'uav' ? 'UAV' : 'Gateway'}
          </button>
        ) : (
          <span className="device-readonly-pill" title="Chỉ Quản trị viên hoặc Người vận hành UAV mới được thêm/sửa/xóa thiết bị">
            <Lock size={14} /> Chế độ chỉ xem
          </span>
        )}
      </div>

      {/* Data Table */}
      <div className="device-table-container">
        <div className="device-table-scroll">
          {activeTab === 'uav' ? (
            <table className="device-table">
              <thead>
                <tr>
                  <th>Mã UAV</th>
                  <th>Thiết bị</th>
                  <th>Pin</th>
                  <th>Tín hiệu</th>
                  <th>Trạng thái</th>
                  <th>Vị trí</th>
                  <th>Hoạt động</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={8} style={{ textAlign: 'center', padding: '40px' }}>Đang tải...</td></tr>
                ) : filteredUAVs.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <div className="device-empty">
                        <Plane size={40} />
                        <p>Không tìm thấy UAV phù hợp</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredUAVs.map(uav => {
                    const batLevel = getBatteryLevel(uav.battery);
                    const sig = getSignalLevel(uav.signal);
                    return (
                      <tr key={uav.id}>
                        <td><span className="device-id">{uav.id}</span></td>
                        <td>
                          <div className="device-name-cell">
                            <span className="device-name">{uav.name}</span>
                            <span className="device-model">{uav.model}</span>
                          </div>
                        </td>
                        <td>
                          <div className="battery-bar-wrapper">
                            <div className="battery-bar">
                              <div
                                className={`battery-bar-fill ${batLevel}`}
                                style={{ width: `${uav.battery}%` }}
                              />
                            </div>
                            <span className={`battery-text ${batLevel}`}>{uav.battery}%</span>
                          </div>
                        </td>
                        <td>
                          <div className="signal-indicator">
                            <div className="signal-bars">
                              {[1, 2, 3, 4].map(i => (
                                <div
                                  key={i}
                                  className={`signal-bar ${i <= sig.bars ? `filled ${sig.level}` : ''}`}
                                />
                              ))}
                            </div>
                            <span className="signal-text">{uav.signal}%</span>
                          </div>
                        </td>
                        <td>
                          <span className={`status-badge ${getStatusClass(uav.status)}`}>
                            <span className="status-dot" />
                            {UAV_STATUS_LABELS[uav.status]}
                          </span>
                        </td>
                        <td><span className="location-text">{uav.location}</span></td>
                        <td><span className="location-text">{formatTimeAgo(uav.lastSeen)}</span></td>
                        <td>
                          <div className="action-btns">
                            <button
                              className="action-btn"
                              title="Chi tiết UAV"
                              onClick={() => setSelectedUAV(uav)}
                            >
                              <Eye size={16} />
                            </button>
                            {canManageDevices && (
                              <>
                                <button
                                  className="action-btn"
                                  title="Chỉnh sửa UAV"
                                  onClick={() => setEditingUAV(uav)}
                                >
                                  <Pencil size={16} />
                                </button>
                                <button
                                  className="action-btn danger"
                                  title="Xóa"
                                  onClick={() => {
                                    setDeleteError(null);
                                    setDeleteConfirm(uav.id);
                                  }}
                                >
                                  <Trash2 size={16} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="device-table">
              <thead>
                <tr>
                  <th>Mã Gateway</th>
                  <th>Tên</th>
                  <th>Địa chỉ IP</th>
                  <th>Trạng thái</th>
                  <th>Cảm biến</th>
                  <th>Firmware</th>
                  <th>Ping cuối</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={8} style={{ textAlign: 'center', padding: '40px' }}>Đang tải...</td></tr>
                ) : filteredGateways.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <div className="device-empty">
                        <Server size={40} />
                        <p>Không tìm thấy Gateway phù hợp</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredGateways.map(gw => (
                    <tr key={gw.id}>
                      <td><span className="device-id">{gw.id}</span></td>
                      <td><span className="device-name">{gw.name}</span></td>
                      <td><span className="ip-address">{gw.ipAddress}</span></td>
                      <td>
                        <span className={`status-badge ${getStatusClass(gw.status)}`}>
                          <span className="status-dot" />
                          {GW_STATUS_LABELS[gw.status]}
                        </span>
                      </td>
                      <td><span className="sensor-count">{gw.connectedSensors}</span></td>
                      <td><span className="firmware-tag">{gw.firmwareVersion}</span></td>
                      <td><span className="location-text">{formatTimeAgo(gw.lastPing)}</span></td>
                      <td>
                        <div className="action-btns">
                          <button
                            className="action-btn"
                            title="Chi tiết Gateway"
                            onClick={() => setSelectedGateway(gw)}
                          >
                            <Eye size={16} />
                          </button>
                          {canManageDevices && (
                            <>
                              <button
                                className="action-btn"
                                title="Chỉnh sửa Gateway"
                                onClick={() => setEditingGateway(gw)}
                              >
                                <Pencil size={16} />
                              </button>
                              <button
                                className="action-btn danger"
                                title="Xóa"
                                onClick={() => {
                                  setDeleteError(null);
                                  setDeleteConfirm(gw.id);
                                }}
                              >
                                <Trash2 size={16} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* UAV Detail Modal */}
      {selectedUAV && (
        <div className="modal-overlay" onClick={() => setSelectedUAV(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Chi tiết thiết bị UAV — {selectedUAV.id}</h3>
              <button className="modal-close" onClick={() => setSelectedUAV(null)}><X size={16} /></button>
            </div>
            <div className="device-detail-grid">
              <div className="device-detail-item">
                <span className="detail-label"><Plane size={14} /> Tên thiết bị</span>
                <span className="detail-value">{selectedUAV.name}</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Cpu size={14} /> Dòng máy (Model)</span>
                <span className="detail-value">{selectedUAV.model}</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Activity size={14} /> Trạng thái</span>
                <span className={`status-badge ${getStatusClass(selectedUAV.status)}`}>
                  <span className="status-dot" />
                  {UAV_STATUS_LABELS[selectedUAV.status]}
                </span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Battery size={14} /> Dung lượng Pin</span>
                <span className={`detail-value battery-text ${getBatteryLevel(selectedUAV.battery)}`}>
                  {selectedUAV.battery}%
                </span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Signal size={14} /> Cường độ tín hiệu</span>
                <span className="detail-value">{selectedUAV.signal}%</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><MapPin size={14} /> Vị trí hiện tại</span>
                <span className="detail-value">{selectedUAV.location}</span>
              </div>
              <div className="device-detail-item full-width">
                <span className="detail-label"><Clock size={14} /> Lần kết nối cuối</span>
                <span className="detail-value">
                  {new Date(selectedUAV.lastSeen).toLocaleString('vi-VN')} ({formatTimeAgo(selectedUAV.lastSeen)})
                </span>
              </div>
            </div>
            <div className="modal-actions">
              <button className="btn-submit" onClick={() => setSelectedUAV(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}

      {/* Gateway Detail Modal */}
      {selectedGateway && (
        <div className="modal-overlay" onClick={() => setSelectedGateway(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Chi tiết Gateway — {selectedGateway.id}</h3>
              <button className="modal-close" onClick={() => setSelectedGateway(null)}><X size={16} /></button>
            </div>
            <div className="device-detail-grid">
              <div className="device-detail-item">
                <span className="detail-label"><Server size={14} /> Tên Gateway</span>
                <span className="detail-value">{selectedGateway.name}</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Radio size={14} /> Địa chỉ IP</span>
                <span className="detail-value ip-address">{selectedGateway.ipAddress}</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Activity size={14} /> Trạng thái</span>
                <span className={`status-badge ${getStatusClass(selectedGateway.status)}`}>
                  <span className="status-dot" />
                  {GW_STATUS_LABELS[selectedGateway.status]}
                </span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Signal size={14} /> Cảm biến kết nối</span>
                <span className="detail-value sensor-count">{selectedGateway.connectedSensors} node</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><Cpu size={14} /> Phiên bản Firmware</span>
                <span className="detail-value firmware-tag">{selectedGateway.firmwareVersion}</span>
              </div>
              <div className="device-detail-item">
                <span className="detail-label"><MapPin size={14} /> Khu vực (Zone)</span>
                <span className="detail-value">{selectedGateway.zoneName || 'Chưa gán khu vực'}</span>
              </div>
              <div className="device-detail-item full-width">
                <span className="detail-label"><Clock size={14} /> Ping gần nhất</span>
                <span className="detail-value">{formatTimeAgo(selectedGateway.lastPing)}</span>
              </div>
            </div>
            <div className="modal-actions">
              <button className="btn-submit" onClick={() => setSelectedGateway(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirm && (
        <div className="modal-overlay" onClick={() => setDeleteConfirm(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Xác nhận xóa</h3>
              <button className="modal-close" onClick={() => setDeleteConfirm(null)}><X size={16} /></button>
            </div>
            <p className="device-delete-msg">
              Bạn có chắc muốn xóa thiết bị <strong style={{ color: '#dc2626' }}>{deleteConfirm}</strong> khỏi hệ thống?
            </p>
            <p className="device-delete-sub">
              Hành động này không thể hoàn tác.
            </p>
            {deleteError && (
              <div className="device-error-banner" style={{ marginTop: 12, marginBottom: 0 }}>
                <span>{deleteError}</span>
              </div>
            )}
            <div className="modal-actions">
              <button className="btn-cancel" onClick={() => setDeleteConfirm(null)}>Hủy</button>
              <button
                className="btn-submit"
                style={{ background: 'linear-gradient(135deg, #ef4444, #dc2626)' }}
                onClick={() => handleDelete(deleteConfirm)}
              >
                Xóa thiết bị
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Device Modal */}
      {showAddModal && (
        <DeviceFormModal
          mode="add"
          type={activeTab}
          zones={zones}
          onClose={() => setShowAddModal(false)}
          onSaved={() => setShowAddModal(false)}
        />
      )}
      {editingUAV && (
        <DeviceFormModal
          mode="edit"
          type="uav"
          initialUav={editingUAV}
          zones={zones}
          onClose={() => setEditingUAV(null)}
          onSaved={() => setEditingUAV(null)}
        />
      )}
      {editingGateway && (
        <DeviceFormModal
          mode="edit"
          type="gateway"
          initialGateway={editingGateway}
          zones={zones}
          onClose={() => setEditingGateway(null)}
          onSaved={() => setEditingGateway(null)}
        />
      )}
    </div>
  );
}

// ==================== Add / Edit Device Modal ====================
function DeviceFormModal({
  mode,
  type,
  initialUav,
  initialGateway,
  zones,
  onClose,
  onSaved,
}: {
  mode: 'add' | 'edit';
  type: DeviceTab;
  initialUav?: UAV;
  initialGateway?: Gateway;
  zones: Zone[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const dispatch = useDispatch<AppDispatch>();
  const [formData, setFormData] = useState<Record<string, string>>((): Record<string, string> => {
    if (mode === 'edit' && type === 'uav' && initialUav) {
      return {
        code: initialUav.id,
        name: initialUav.name,
        model: initialUav.model,
        battery: String(initialUav.battery),
        status: initialUav.status,
      };
    }
    if (mode === 'edit' && type === 'gateway' && initialGateway) {
      return {
        code: initialGateway.id,
        name: initialGateway.name,
        ipAddress: initialGateway.ipAddress === '—' ? '' : initialGateway.ipAddress,
        firmwareVersion: initialGateway.firmwareVersion === '—' ? '' : initialGateway.firmwareVersion,
        status: initialGateway.status,
        zoneId: initialGateway.zoneId ? String(initialGateway.zoneId) : '',
      };
    }
    return {
      status: type === 'uav' ? 'IDLE' : 'ONLINE',
      battery: '100',
    };
  });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      if (type === 'uav') {
        const parsedBattery = Math.max(0, Math.min(100, Number(formData.battery || '100') || 0));
        if (mode === 'add') {
          await dispatch(createUAV({
            id: formData.code?.trim() || undefined,
            name: formData.name.trim(),
            model: formData.model?.trim() || 'DJI Agras T30',
            battery: parsedBattery,
            signal: formData.status === 'OFFLINE' ? 0 : 95,
            status: (formData.status as UAVStatus) || 'IDLE',
            location: 'Trang trại Đà Lạt',
          })).unwrap();
        } else if (initialUav) {
          await dispatch(updateUAV({
            id: initialUav.id,
            data: {
              name: formData.name.trim(),
              model: formData.model?.trim() || initialUav.model,
              battery: parsedBattery,
              status: (formData.status as UAVStatus) || initialUav.status,
            },
          })).unwrap();
        }
      } else {
        const selectedZoneId = formData.zoneId ? Number(formData.zoneId) : undefined;
        const selectedZone = zones.find((z) => z.id === selectedZoneId);
        if (mode === 'add') {
          await dispatch(createGateway({
            id: formData.code?.trim() || undefined,
            name: formData.name.trim(),
            ipAddress: formData.ipAddress.trim(),
            status: (formData.status as GatewayStatus) || 'ONLINE',
            connectedSensors: 0,
            firmwareVersion: formData.firmwareVersion?.trim() || 'v2.4.1',
            zoneId: selectedZoneId,
            zoneName: selectedZone?.name,
          })).unwrap();
        } else if (initialGateway) {
          await dispatch(updateGateway({
            id: initialGateway.id,
            data: {
              name: formData.name.trim(),
              ipAddress: formData.ipAddress.trim(),
              status: (formData.status as GatewayStatus) || initialGateway.status,
              firmwareVersion: formData.firmwareVersion?.trim() || 'v2.4.1',
              zoneId: selectedZoneId,
              zoneName: selectedZone?.name,
            },
          })).unwrap();
        }
      }
      onSaved();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Thao tác thất bại, vui lòng kiểm tra lại');
    } finally {
      setSubmitting(false);
    }
  };

  const titlePrefix = mode === 'add' ? 'Thêm' : 'Cập nhật';

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{titlePrefix} {type === 'uav' ? 'UAV' : 'Gateway'}</h3>
          <button className="modal-close" onClick={onClose}><X size={16} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          {formError && (
            <div className="device-error-banner" role="alert">
              <span>{formError}</span>
            </div>
          )}
          <div className="form-group">
            <label>Mã {type === 'uav' ? 'UAV' : 'Gateway'} {mode === 'add' ? '(tùy chọn)' : ''}</label>
            <input
              type="text"
              readOnly={mode === 'edit'}
              disabled={mode === 'edit'}
              placeholder={type === 'uav' ? 'VD: UAV-DELTA-04 (để trống tự sinh)' : 'VD: GW-02 (để trống tự sinh)'}
              value={formData.code || ''}
              onChange={e => setFormData({ ...formData, code: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label>Tên thiết bị *</label>
            <input
              type="text"
              required
              placeholder={type === 'uav' ? 'VD: UAV Trinh sát 04' : 'VD: Gateway Khu F'}
              value={formData.name || ''}
              onChange={e => setFormData({ ...formData, name: e.target.value })}
            />
          </div>
          {type === 'uav' ? (
            <>
              <div className="form-group">
                <label>Model thiết bị</label>
                <input
                  type="text"
                  placeholder="VD: DJI Matrice 300 RTK"
                  value={formData.model || ''}
                  onChange={e => setFormData({ ...formData, model: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Dung lượng Pin (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={formData.battery ?? '100'}
                  onChange={e => setFormData({ ...formData, battery: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Trạng thái</label>
                <select
                  value={formData.status || 'IDLE'}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                >
                  <option value="IDLE">Chờ lệnh</option>
                  <option value="ACTIVE">Đang hoạt động</option>
                  <option value="MAINTENANCE">Bảo trì</option>
                  <option value="OFFLINE">Mất kết nối</option>
                </select>
              </div>
            </>
          ) : (
            <>
              <div className="form-group">
                <label>Địa chỉ IP *</label>
                <input
                  type="text"
                  required
                  placeholder="VD: 192.168.1.200"
                  value={formData.ipAddress || ''}
                  onChange={e => setFormData({ ...formData, ipAddress: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Phiên bản Firmware</label>
                <input
                  type="text"
                  placeholder="VD: v2.4.1"
                  value={formData.firmwareVersion || ''}
                  onChange={e => setFormData({ ...formData, firmwareVersion: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Khu vực phụ trách (Zone)</label>
                <select
                  value={formData.zoneId || ''}
                  onChange={e => setFormData({ ...formData, zoneId: e.target.value })}
                >
                  <option value="">-- Chưa gán khu vực --</option>
                  {zones.map((z) => (
                    <option key={z.id} value={String(z.id)}>
                      {z.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>Trạng thái</label>
                <select
                  value={formData.status || 'ONLINE'}
                  onChange={e => setFormData({ ...formData, status: e.target.value })}
                >
                  <option value="ONLINE">Trực tuyến</option>
                  <option value="OFFLINE">Ngoại tuyến</option>
                  <option value="ERROR">Lỗi</option>
                </select>
              </div>
            </>
          )}
          <div className="modal-actions">
            <button type="button" className="btn-cancel" onClick={onClose}>Hủy</button>
            <button type="submit" className="btn-submit" disabled={submitting}>
              {mode === 'add' ? <Plus size={16} /> : <Pencil size={16} />}{' '}
              {submitting ? 'Đang lưu...' : mode === 'add' ? 'Thêm thiết bị' : 'Lưu thay đổi'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

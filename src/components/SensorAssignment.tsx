import { useState, useEffect, useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  Thermometer, Droplets, Sun, Sprout, FlaskConical,
  Plus, Trash2, MapPin, Info, Layers, Pencil, X, AlertCircle
} from 'lucide-react';
import type { RootState, AppDispatch } from '../store';
import type { SensorType, SensorStatus, SensorNode, Farm, Zone } from '../types';
import { SENSOR_TYPE_LABELS } from '../types';
import { farmApi, zoneApi } from '../services/api';
import { getSavedRoles } from '../services/authService';
import {
  fetchAllSensors, addSensor, updateSensor, removeSensor,
  setSelectedFarmId, setSelectedZoneId, setTypeFilter, clearSensorError,
  selectFilteredSensors,
} from '../store/slices/sensorSlice';
import './SensorAssignment.css';

/**
 * SensorAssignment — Trang quản lý Cảm biến & Zone (F03, F12)
 * Task: LTJ-9 - Sprint 2
 * Author: Quatrungvoon (Nguyễn Trường An)
 */

const ALL_SENSOR_TYPES: SensorType[] = [
  'TEMPERATURE',
  'HUMIDITY',
  'SOIL_MOISTURE',
  'LIGHT',
  'PH',
];

const SENSOR_TYPE_ICONS: Record<SensorType, typeof Thermometer> = {
  TEMPERATURE: Thermometer,
  HUMIDITY: Droplets,
  SOIL_MOISTURE: Sprout,
  LIGHT: Sun,
  PH: FlaskConical,
};

const SENSOR_TYPE_CSS: Record<SensorType, string> = {
  TEMPERATURE: 'temperature',
  HUMIDITY: 'humidity',
  SOIL_MOISTURE: 'soil_moisture',
  LIGHT: 'light',
  PH: 'ph',
};

const SENSOR_STAT_CLASS: Record<SensorType, string> = {
  TEMPERATURE: 'temp',
  HUMIDITY: 'humi',
  SOIL_MOISTURE: 'soil',
  LIGHT: 'light',
  PH: 'ph',
};

const isMultiSensorStation = (sensorCode: string): boolean =>
  /^DEV-Z\d+-\d+/i.test(sensorCode);

function formatDate(iso: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('vi-VN', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

function getStatusClass(status: string): string {
  return status.toLowerCase();
}

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Hoạt động',
  INACTIVE: 'Ngừng',
  ERROR: 'Lỗi',
  MAINTENANCE: 'Bảo trì',
};

function getZoneDefaultCoords(zone?: Zone | null): { lat: number; lng: number } {
  if (zone && zone.minLat != null && zone.maxLat != null && zone.minLng != null && zone.maxLng != null) {
    return {
      lat: Number(((zone.minLat + zone.maxLat) / 2).toFixed(4)),
      lng: Number(((zone.minLng + zone.maxLng) / 2).toFixed(4)),
    };
  }
  const name = (zone?.name || '').toLowerCase();
  if (zone?.id === 2 || name.includes('đồng nai') || name.includes('long khánh')) {
    return { lat: 10.9289, lng: 107.2392 };
  }
  if (zone?.id === 3 || name.includes('sơn la') || name.includes('mộc châu')) {
    return { lat: 20.8449, lng: 104.6423 };
  }
  if (zone?.id === 1 || name.includes('đà lạt') || name.includes('lâm đồng')) {
    return { lat: 11.9418, lng: 108.4596 };
  }
  return { lat: 10.8505, lng: 106.7730 };
}

export default function SensorAssignment() {
  const dispatch = useDispatch<AppDispatch>();
  const { selectedFarmId, selectedZoneId, typeFilter, loading, error, sensors } = useSelector((s: RootState) => s.sensor);
  const filteredSensors = useSelector(selectFilteredSensors);

  const roles = getSavedRoles();
  const canManageFarmZone = roles.includes('ROLE_ADMIN') || roles.includes('ROLE_FARMER');
  const canDeleteFarmZone = roles.includes('ROLE_ADMIN');
  const canManageSensor =
    roles.includes('ROLE_ADMIN') || roles.includes('ROLE_OPERATOR') || roles.includes('ROLE_FARMER');

  const [farms, setFarms] = useState<Farm[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);

  // Add sensor form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newSensorCode, setNewSensorCode] = useState('');
  const [newSensorName, setNewSensorName] = useState('');
  const [newSensorType, setNewSensorType] = useState<SensorType>('TEMPERATURE');
  const [newSensorZoneId, setNewSensorZoneId] = useState<number | ''>('');
  const [newLatitude, setNewLatitude] = useState<string>('11.9418');
  const [newLongitude, setNewLongitude] = useState<string>('108.4596');

  // Edit sensor modal state
  const [editingSensor, setEditingSensor] = useState<SensorNode | null>(null);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<SensorType>('TEMPERATURE');
  const [editZoneId, setEditZoneId] = useState<number>(1);
  const [editStatus, setEditStatus] = useState<SensorStatus>('ACTIVE');
  const [editLatitude, setEditLatitude] = useState('');
  const [editLongitude, setEditLongitude] = useState('');
  const [savingSensor, setSavingSensor] = useState(false);

  // Farm modal state
  const [farmModalMode, setFarmModalMode] = useState<'create' | 'edit' | null>(null);
  const [farmName, setFarmName] = useState('');
  const [farmLocation, setFarmLocation] = useState('');
  const [farmArea, setFarmArea] = useState('');
  const [savingFarm, setSavingFarm] = useState(false);

  // Zone modal state
  const [zoneModalMode, setZoneModalMode] = useState<'create' | 'edit' | null>(null);
  const [zoneName, setZoneName] = useState('');
  const [zoneCropType, setZoneCropType] = useState('');
  const [zoneMinLat, setZoneMinLat] = useState('11.9300');
  const [zoneMaxLat, setZoneMaxLat] = useState('11.9500');
  const [zoneMinLng, setZoneMinLng] = useState('108.4400');
  const [zoneMaxLng, setZoneMaxLng] = useState('108.4700');
  const [savingZone, setSavingZone] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'farm'; id: number; label: string }
    | { kind: 'zone'; id: number; label: string }
    | { kind: 'sensor'; id: number; label: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const loadFarms = async () => {
    try {
      const data = await farmApi.getAll();
      setFarms(data);
      return data;
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể tải danh sách trang trại');
      return [];
    }
  };

  const loadZones = async (farmId: number) => {
    try {
      const data = await zoneApi.getByFarmId(farmId);
      setZones(data);
      return data;
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể tải danh sách Zone');
      return [];
    }
  };

  useEffect(() => {
    dispatch(fetchAllSensors());
    loadFarms();
  }, [dispatch]);

  useEffect(() => {
    if (!selectedFarmId) {
      setZones([]);
      return;
    }
    loadZones(selectedFarmId);
  }, [selectedFarmId]);

  const selectedFarm = farms.find(f => f.id === selectedFarmId) || null;
  const selectedZone = zones.find(z => z.id === selectedZoneId) || null;

  // Sync add-sensor target Zone & coordinates when selectedZoneId / zones change
  useEffect(() => {
    const targetZone = selectedZone || zones[0] || null;
    if (targetZone) {
      setNewSensorZoneId(targetZone.id);
      const coords = getZoneDefaultCoords(targetZone);
      setNewLatitude(String(coords.lat));
      setNewLongitude(String(coords.lng));
    }
  }, [selectedZoneId, zones, selectedZone]);

  // Sensors displayed in table:
  // - If selectedZoneId is set -> selectFilteredSensors already filters by selectedZoneId
  // - If selectedZoneId is null ("Tất cả Zone trong trang trại") -> filter to zones belonging to selectedFarmId
  const displayedSensors = useMemo(() => {
    if (!selectedFarmId) return [];
    if (selectedZoneId) return filteredSensors;
    const farmZoneIds = new Set(zones.map(z => z.id));
    return filteredSensors.filter(s => farmZoneIds.has(s.zoneId));
  }, [selectedFarmId, selectedZoneId, filteredSensors, zones]);

  // Accurate count per sensor type (no multi-sensor inflation)
  const sensorsByType = (type: SensorType) =>
    sensors.filter(s => s.sensorType === type).length;

  const handleAddSensor = async () => {
    const targetZoneId = selectedZoneId || (typeof newSensorZoneId === 'number' ? newSensorZoneId : null);
    const targetZone = zones.find(z => z.id === targetZoneId);
    if (!newSensorCode.trim() || !targetZoneId || !targetZone) return;

    setLocalError(null);
    const fallbackCoords = getZoneDefaultCoords(targetZone);
    const parsedLat = Number(newLatitude);
    const parsedLng = Number(newLongitude);

    try {
      await dispatch(addSensor({
        sensorCode: newSensorCode.trim().toUpperCase(),
        name: newSensorName.trim() || `Cảm biến ${newSensorCode.trim().toUpperCase()}`,
        sensorType: newSensorType,
        zoneId: targetZoneId,
        zoneName: targetZone.name,
        latitude: Number.isFinite(parsedLat) ? parsedLat : fallbackCoords.lat,
        longitude: Number.isFinite(parsedLng) ? parsedLng : fallbackCoords.lng,
      })).unwrap();
      setNewSensorCode('');
      setNewSensorName('');
      setShowAddForm(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể thêm cảm biến');
    }
  };

  const openEditSensorModal = (sensor: SensorNode) => {
    const zone = zones.find(z => z.id === sensor.zoneId);
    const fallback = getZoneDefaultCoords(zone);
    setEditingSensor(sensor);
    setEditName(sensor.name || sensor.sensorCode);
    setEditType(sensor.sensorType);
    setEditZoneId(sensor.zoneId);
    setEditStatus(sensor.status);
    setEditLatitude(String(sensor.latitude ?? fallback.lat));
    setEditLongitude(String(sensor.longitude ?? fallback.lng));
  };

  const handleSaveEditSensor = async () => {
    if (!editingSensor) return;
    const targetZone = zones.find(z => z.id === editZoneId);
    setSavingSensor(true);
    setLocalError(null);
    try {
      await dispatch(updateSensor({
        id: editingSensor.id,
        data: {
          sensorCode: editingSensor.sensorCode,
          name: editName.trim() || editingSensor.sensorCode,
          sensorType: editType,
          zoneId: editZoneId,
          zoneName: targetZone?.name || editingSensor.zoneName,
          status: editStatus,
          latitude: Number.isFinite(Number(editLatitude)) ? Number(editLatitude) : undefined,
          longitude: Number.isFinite(Number(editLongitude)) ? Number(editLongitude) : undefined,
        },
      })).unwrap();
      setEditingSensor(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể cập nhật cảm biến');
    } finally {
      setSavingSensor(false);
    }
  };

  // Farm CRUD handlers
  const openCreateFarmModal = () => {
    setFarmName('');
    setFarmLocation('');
    setFarmArea('10000');
    setFarmModalMode('create');
  };

  const openEditFarmModal = () => {
    if (!selectedFarm) return;
    setFarmName(selectedFarm.name);
    setFarmLocation(selectedFarm.location || '');
    setFarmArea(selectedFarm.areaSquareMeters ? String(selectedFarm.areaSquareMeters) : '');
    setFarmModalMode('edit');
  };

  const handleSaveFarm = async () => {
    if (!farmName.trim()) return;
    setSavingFarm(true);
    setLocalError(null);
    const parsedArea = Number(farmArea);
    const payload = {
      name: farmName.trim(),
      location: farmLocation.trim() || undefined,
      areaSquareMeters: Number.isFinite(parsedArea) && parsedArea > 0 ? parsedArea : undefined,
    };
    try {
      if (farmModalMode === 'create') {
        const created = await farmApi.create(payload);
        await loadFarms();
        dispatch(setSelectedFarmId(created.id));
      } else if (farmModalMode === 'edit' && selectedFarm) {
        await farmApi.update(selectedFarm.id, payload);
        await loadFarms();
      }
      setFarmModalMode(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể lưu trang trại');
    } finally {
      setSavingFarm(false);
    }
  };

  // Zone CRUD handlers
  const openCreateZoneModal = () => {
    setZoneName('');
    setZoneCropType('');
    setZoneMinLat('11.9300');
    setZoneMaxLat('11.9500');
    setZoneMinLng('108.4400');
    setZoneMaxLng('108.4700');
    setZoneModalMode('create');
  };

  const openEditZoneModal = () => {
    if (!selectedZone) return;
    setZoneName(selectedZone.name);
    setZoneCropType(selectedZone.cropType || '');
    setZoneMinLat(String(selectedZone.minLat ?? 11.93));
    setZoneMaxLat(String(selectedZone.maxLat ?? 11.95));
    setZoneMinLng(String(selectedZone.minLng ?? 108.44));
    setZoneMaxLng(String(selectedZone.maxLng ?? 108.47));
    setZoneModalMode('edit');
  };

  const handleSaveZone = async () => {
    if (!zoneName.trim() || !selectedFarmId) return;
    setSavingZone(true);
    setLocalError(null);
    const payload = {
      name: zoneName.trim(),
      cropType: zoneCropType.trim() || undefined,
      farmId: selectedFarmId,
      minLat: Number.isFinite(Number(zoneMinLat)) ? Number(zoneMinLat) : undefined,
      maxLat: Number.isFinite(Number(zoneMaxLat)) ? Number(zoneMaxLat) : undefined,
      minLng: Number.isFinite(Number(zoneMinLng)) ? Number(zoneMinLng) : undefined,
      maxLng: Number.isFinite(Number(zoneMaxLng)) ? Number(zoneMaxLng) : undefined,
    };
    try {
      if (zoneModalMode === 'create') {
        const created = await zoneApi.create(payload);
        await loadZones(selectedFarmId);
        dispatch(setSelectedZoneId(created.id));
      } else if (zoneModalMode === 'edit' && selectedZone) {
        await zoneApi.update(selectedZone.id, payload);
        await loadZones(selectedFarmId);
        dispatch(fetchAllSensors());
      }
      setZoneModalMode(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể lưu Zone');
    } finally {
      setSavingZone(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setLocalError(null);
    try {
      if (deleteTarget.kind === 'sensor') {
        await dispatch(removeSensor(deleteTarget.id)).unwrap();
      } else if (deleteTarget.kind === 'zone') {
        await zoneApi.delete(deleteTarget.id);
        if (selectedFarmId) {
          await loadZones(selectedFarmId);
        }
        if (selectedZoneId === deleteTarget.id) {
          dispatch(setSelectedZoneId(null));
        }
        dispatch(fetchAllSensors());
      } else if (deleteTarget.kind === 'farm') {
        await farmApi.delete(deleteTarget.id);
        const remaining = await loadFarms();
        dispatch(setSelectedFarmId(remaining[0]?.id ?? null));
        dispatch(fetchAllSensors());
      }
      setDeleteTarget(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Không thể xóa mục đã chọn');
    } finally {
      setDeleting(false);
    }
  };

  const activeError = localError || error;

  return (
    <div className="sensor-assignment">
      {/* Error Banner */}
      {activeError && (
        <div className="device-error-banner" role="alert">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertCircle size={16} />
            <span>{activeError}</span>
          </div>
          <button
            type="button"
            aria-label="Đóng thông báo lỗi"
            onClick={() => {
              setLocalError(null);
              dispatch(clearSensorError());
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Stats Row (6 thông số) */}
      <div className="sensor-stats-row">
        {ALL_SENSOR_TYPES.map(type => {
          const Icon = SENSOR_TYPE_ICONS[type];
          return (
            <div className="sensor-stat-mini" key={type}>
              <div className={`mini-icon ${SENSOR_STAT_CLASS[type]}`}>
                <Icon size={18} />
              </div>
              <div className="mini-info">
                <h5>{sensorsByType(type)}</h5>
                <span>{SENSOR_TYPE_LABELS[type]}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Farm & Zone Selection */}
      <div className="sensor-selection-panel">
        <div className="selector-card">
          <div className="selector-header">
            <label>Chọn trang trại</label>
            {canManageFarmZone && (
              <div className="selector-actions">
                <button type="button" className="btn-mini-action" onClick={openCreateFarmModal}>
                  <Plus size={12} /> Thêm
                </button>
                <button
                  type="button"
                  className="btn-mini-action"
                  disabled={!selectedFarm}
                  onClick={openEditFarmModal}
                >
                  <Pencil size={12} /> Sửa
                </button>
                {canDeleteFarmZone && (
                  <button
                    type="button"
                    className="btn-mini-action danger"
                    disabled={!selectedFarm}
                    onClick={() => selectedFarm && setDeleteTarget({ kind: 'farm', id: selectedFarm.id, label: selectedFarm.name })}
                  >
                    <Trash2 size={12} /> Xóa
                  </button>
                )}
              </div>
            )}
          </div>
          <select
            value={selectedFarmId ?? ''}
            onChange={e => {
              const val = e.target.value ? Number(e.target.value) : null;
              dispatch(setSelectedFarmId(val));
            }}
          >
            <option value="">-- Chọn trang trại --</option>
            {farms.map(f => (
              <option key={f.id} value={f.id}>{f.name} ({f.location})</option>
            ))}
          </select>
          {selectedFarm && (
            <div className="selected-info">
              <MapPin size={14} />
              {selectedFarm.location || 'Chưa cập nhật vị trí'}
            </div>
          )}
        </div>

        <div className="selector-card">
          <div className="selector-header">
            <label>Chọn vùng canh tác (Zone)</label>
            {canManageFarmZone && (
              <div className="selector-actions">
                <button
                  type="button"
                  className="btn-mini-action"
                  disabled={!selectedFarmId}
                  onClick={openCreateZoneModal}
                >
                  <Plus size={12} /> Thêm
                </button>
                <button
                  type="button"
                  className="btn-mini-action"
                  disabled={!selectedZone}
                  onClick={openEditZoneModal}
                >
                  <Pencil size={12} /> Sửa
                </button>
                {canDeleteFarmZone && (
                  <button
                    type="button"
                    className="btn-mini-action danger"
                    disabled={!selectedZone}
                    onClick={() => selectedZone && setDeleteTarget({ kind: 'zone', id: selectedZone.id, label: selectedZone.name })}
                  >
                    <Trash2 size={12} /> Xóa
                  </button>
                )}
              </div>
            )}
          </div>
          <select
            value={selectedZoneId ?? ''}
            onChange={e => {
              const val = e.target.value ? Number(e.target.value) : null;
              dispatch(setSelectedZoneId(val));
            }}
            disabled={!selectedFarmId}
          >
            <option value="">-- Tất cả Zone trong trang trại --</option>
            {zones.map(z => (
              <option key={z.id} value={z.id}>{z.name}{z.cropType ? ` — ${z.cropType}` : ''}</option>
            ))}
          </select>
          {selectedZone ? (
            <div className="selected-info">
              <Layers size={14} />
              Loại cây trồng: {selectedZone.cropType || 'Chưa xác định'} · {displayedSensors.length} cảm biến đang gán
            </div>
          ) : selectedFarmId ? (
            <div className="selected-info">
              <Layers size={14} />
              Đang xem tất cả {zones.length} Zone · {displayedSensors.length} cảm biến
            </div>
          ) : null}
        </div>
      </div>

      {/* Sensor Table Section */}
      {!selectedFarmId ? (
        <div className="no-zone-selected">
          <Info size={48} />
          <h4>Chưa chọn Trang trại</h4>
          <p>Vui lòng chọn Trang trại phía trên để xem danh sách Zone và cảm biến</p>
        </div>
      ) : (
        <>
          {/* Section Header */}
          <div className="sensor-section-header">
            <div className="sensor-section-title">
              <h3>
                {selectedZone
                  ? `Cảm biến trong ${selectedZone.name}`
                  : `Tất cả cảm biến trong ${selectedFarm?.name || 'trang trại'}`}
              </h3>
              <span>{displayedSensors.length} cảm biến được gán</span>
            </div>
            <div className="sensor-toolbar">
              <select
                className="device-filter-select"
                value={typeFilter}
                onChange={e => dispatch(setTypeFilter(e.target.value))}
              >
                <option value="ALL">Tất cả loại</option>
                {ALL_SENSOR_TYPES.map(t => (
                  <option key={t} value={t}>{SENSOR_TYPE_LABELS[t]}</option>
                ))}
              </select>
              {canManageSensor && zones.length > 0 && (
                <button
                  type="button"
                  className="btn-add-device"
                  onClick={() => setShowAddForm(!showAddForm)}
                >
                  <Plus size={16} />
                  Thêm cảm biến
                </button>
              )}
            </div>
          </div>

          {/* Add Sensor Form */}
          {showAddForm && canManageSensor && (
            <div className="add-sensor-form">
              {!selectedZoneId && (
                <div className="form-group">
                  <label>Zone gán *</label>
                  <select
                    value={newSensorZoneId}
                    onChange={e => {
                      const zId = Number(e.target.value);
                      setNewSensorZoneId(zId);
                      const z = zones.find(item => item.id === zId);
                      const coords = getZoneDefaultCoords(z);
                      setNewLatitude(String(coords.lat));
                      setNewLongitude(String(coords.lng));
                    }}
                  >
                    {zones.map(z => (
                      <option key={z.id} value={z.id}>{z.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="form-group">
                <label>Mã cảm biến *</label>
                <input
                  type="text"
                  placeholder="VD: DEV-Z1-005-PH"
                  value={newSensorCode}
                  onChange={e => setNewSensorCode(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Tên hiển thị</label>
                <input
                  type="text"
                  placeholder="VD: Cảm biến Độ pH Khu A"
                  value={newSensorName}
                  onChange={e => setNewSensorName(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Loại cảm biến</label>
                <select
                  value={newSensorType}
                  onChange={e => setNewSensorType(e.target.value as SensorType)}
                >
                  {ALL_SENSOR_TYPES.map(t => (
                    <option key={t} value={t}>{SENSOR_TYPE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ minWidth: 115, maxWidth: 140 }}>
                <label>Vĩ độ (Lat)</label>
                <input
                  type="number"
                  step="0.0001"
                  value={newLatitude}
                  onChange={e => setNewLatitude(e.target.value)}
                />
              </div>
              <div className="form-group" style={{ minWidth: 115, maxWidth: 140 }}>
                <label>Kinh độ (Lng)</label>
                <input
                  type="number"
                  step="0.0001"
                  value={newLongitude}
                  onChange={e => setNewLongitude(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn-add-sensor"
                disabled={!newSensorCode.trim() || (!selectedZoneId && !newSensorZoneId)}
                onClick={handleAddSensor}
              >
                <Plus size={14} />
                Gán vào Zone
              </button>
            </div>
          )}

          {/* Sensor Table */}
          <div className="device-table-container">
            <div className="device-table-scroll">
              <table className="device-table">
                <thead>
                  <tr>
                    <th>Mã cảm biến</th>
                    <th>Loại chính</th>
                    <th>Chỉ số đo (5 thông số)</th>
                    <th>Trạng thái</th>
                    <th>Zone</th>
                    <th>Ngày lắp đặt</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr><td colSpan={7} style={{ textAlign: 'center', padding: '40px' }}>Đang tải...</td></tr>
                  ) : displayedSensors.length === 0 ? (
                    <tr>
                      <td colSpan={7}>
                        <div className="device-empty">
                          <Thermometer size={40} />
                          <p>Chưa có cảm biến nào trong phạm vi đã chọn</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    displayedSensors.map(sensor => {
                      const Icon = SENSOR_TYPE_ICONS[sensor.sensorType] || FlaskConical;
                      const multiMetric = isMultiSensorStation(sensor.sensorCode);
                      return (
                        <tr key={sensor.id}>
                          <td>
                            <span className="sensor-code">{sensor.sensorCode}</span>
                            {sensor.name && sensor.name !== sensor.sensorCode && (
                              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{sensor.name}</div>
                            )}
                          </td>
                          <td>
                            <span className={`sensor-type-badge ${SENSOR_TYPE_CSS[sensor.sensorType] || 'ph'}`}>
                              <Icon size={14} />
                              {SENSOR_TYPE_LABELS[sensor.sensorType] || sensor.sensorType}
                            </span>
                          </td>
                          <td>
                            <span style={{ fontSize: 12, color: '#334155', fontWeight: 500 }}>
                              {multiMetric
                                ? 'Nhiệt độ · Ẩm KK · Ẩm đất · Ánh sáng · Độ pH'
                                : (SENSOR_TYPE_LABELS[sensor.sensorType] || sensor.sensorType)}
                            </span>
                          </td>
                          <td>
                            <span className={`status-badge ${getStatusClass(sensor.status)}`}>
                              <span className="status-dot" />
                              {STATUS_LABELS[sensor.status] || sensor.status}
                            </span>
                          </td>
                          <td>
                            <div className="zone-name-cell">
                              <span className="zone-dot" />
                              {sensor.zoneName}
                            </div>
                          </td>
                          <td><span className="install-date">{formatDate(sensor.installedAt)}</span></td>
                          <td>
                            {canManageSensor && (
                              <div className="sensor-actions-cell">
                                <button
                                  type="button"
                                  className="btn-edit-sensor"
                                  onClick={() => openEditSensorModal(sensor)}
                                >
                                  <Pencil size={13} />
                                  Sửa
                                </button>
                                <button
                                  type="button"
                                  className="btn-remove-sensor"
                                  onClick={() => setDeleteTarget({ kind: 'sensor', id: sensor.id, label: sensor.sensorCode })}
                                >
                                  <Trash2 size={13} />
                                  Gỡ
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Edit Sensor Modal */}
      {editingSensor && (
        <div className="modal-overlay" onClick={() => setEditingSensor(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Cập nhật cảm biến {editingSensor.sensorCode}</h3>
              <button type="button" className="modal-close" onClick={() => setEditingSensor(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="sensor-modal-grid">
              <div className="form-group full-width">
                <label>Tên hiển thị</label>
                <input
                  type="text"
                  value={editName}
                  onChange={e => setEditName(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Loại cảm biến</label>
                <select value={editType} onChange={e => setEditType(e.target.value as SensorType)}>
                  {ALL_SENSOR_TYPES.map(t => (
                    <option key={t} value={t}>{SENSOR_TYPE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>Trạng thái</label>
                <select value={editStatus} onChange={e => setEditStatus(e.target.value as SensorStatus)}>
                  <option value="ACTIVE">Hoạt động</option>
                  <option value="INACTIVE">Ngừng</option>
                  <option value="MAINTENANCE">Bảo trì</option>
                  <option value="ERROR">Lỗi</option>
                </select>
              </div>
              <div className="form-group full-width">
                <label>Vùng canh tác (Zone)</label>
                <select
                  value={editZoneId}
                  onChange={e => {
                    const zId = Number(e.target.value);
                    setEditZoneId(zId);
                    const z = zones.find(item => item.id === zId);
                    if (z) {
                      const coords = getZoneDefaultCoords(z);
                      setEditLatitude(String(coords.lat));
                      setEditLongitude(String(coords.lng));
                    }
                  }}
                >
                  {zones.map(z => (
                    <option key={z.id} value={z.id}>{z.name}</option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>Vĩ độ (Latitude)</label>
                <input
                  type="number"
                  step="0.0001"
                  value={editLatitude}
                  onChange={e => setEditLatitude(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Kinh độ (Longitude)</label>
                <input
                  type="number"
                  step="0.0001"
                  value={editLongitude}
                  onChange={e => setEditLongitude(e.target.value)}
                />
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setEditingSensor(null)}>
                Hủy
              </button>
              <button
                type="button"
                className="btn-submit"
                disabled={savingSensor}
                onClick={handleSaveEditSensor}
              >
                {savingSensor ? 'Đang lưu...' : 'Lưu thay đổi'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Farm Create/Edit Modal */}
      {farmModalMode && (
        <div className="modal-overlay" onClick={() => setFarmModalMode(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{farmModalMode === 'create' ? 'Thêm trang trại mới' : 'Cập nhật trang trại'}</h3>
              <button type="button" className="modal-close" onClick={() => setFarmModalMode(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="form-group">
              <label>Tên trang trại *</label>
              <input
                type="text"
                placeholder="VD: Trang trại Công nghệ cao Đà Lạt"
                value={farmName}
                onChange={e => setFarmName(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>Địa điểm</label>
              <input
                type="text"
                placeholder="VD: Đà Lạt, Lâm Đồng"
                value={farmLocation}
                onChange={e => setFarmLocation(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>Diện tích (m²)</label>
              <input
                type="number"
                min="0"
                placeholder="VD: 10000"
                value={farmArea}
                onChange={e => setFarmArea(e.target.value)}
              />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setFarmModalMode(null)}>
                Hủy
              </button>
              <button
                type="button"
                className="btn-submit"
                disabled={!farmName.trim() || savingFarm}
                onClick={handleSaveFarm}
              >
                {savingFarm ? 'Đang lưu...' : 'Lưu trang trại'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Zone Create/Edit Modal */}
      {zoneModalMode && (
        <div className="modal-overlay" onClick={() => setZoneModalMode(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{zoneModalMode === 'create' ? 'Thêm Zone mới' : 'Cập nhật Zone'}</h3>
              <button type="button" className="modal-close" onClick={() => setZoneModalMode(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="sensor-modal-grid">
              <div className="form-group full-width">
                <label>Tên Zone *</label>
                <input
                  type="text"
                  placeholder="VD: Khu Vực 4 - Nhà kính Thủy canh"
                  value={zoneName}
                  onChange={e => setZoneName(e.target.value)}
                />
              </div>
              <div className="form-group full-width">
                <label>Loại cây trồng</label>
                <input
                  type="text"
                  placeholder="VD: Xà lách thủy canh"
                  value={zoneCropType}
                  onChange={e => setZoneCropType(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Min Lat</label>
                <input type="number" step="0.0001" value={zoneMinLat} onChange={e => setZoneMinLat(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Max Lat</label>
                <input type="number" step="0.0001" value={zoneMaxLat} onChange={e => setZoneMaxLat(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Min Lng</label>
                <input type="number" step="0.0001" value={zoneMinLng} onChange={e => setZoneMinLng(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Max Lng</label>
                <input type="number" step="0.0001" value={zoneMaxLng} onChange={e => setZoneMaxLng(e.target.value)} />
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setZoneModalMode(null)}>
                Hủy
              </button>
              <button
                type="button"
                className="btn-submit"
                disabled={!zoneName.trim() || savingZone}
                onClick={handleSaveZone}
              >
                {savingZone ? 'Đang lưu...' : 'Lưu Zone'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="modal-overlay" onClick={() => setDeleteTarget(null)}>
          <div className="modal-content" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Xác nhận xóa</h3>
              <button type="button" className="modal-close" onClick={() => setDeleteTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <p className="device-delete-msg">
              Bạn có chắc chắn muốn xóa{' '}
              <strong>{deleteTarget.label}</strong>?
            </p>
            <p className="device-delete-sub">Hành động này sẽ cập nhật trực tiếp lên máy chủ.</p>
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setDeleteTarget(null)}>
                Hủy
              </button>
              <button
                type="button"
                className="btn-submit"
                style={{ background: 'linear-gradient(135deg, #ef4444, #dc2626)' }}
                disabled={deleting}
                onClick={handleConfirmDelete}
              >
                {deleting ? 'Đang xóa...' : 'Xác nhận xóa'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

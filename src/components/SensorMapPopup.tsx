/**
 * SensorMapPopup — Bản đồ Cảm biến & Popup Chi tiết
 * Task: LTJ-14 - Sprint 3
 * Author: Quatrungvoon (Nguyễn Trường An)
 *
 * Hiển thị bản đồ Leaflet với Marker cảm biến theo Zone.
 * Click Marker → Bung Popup glassmorphism hiện chi tiết chỉ số realtime.
 * Component đóng gói độc lập, nhận dữ liệu từ Redux Store.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  MapContainer, Marker, Popup, useMap,
} from 'react-leaflet';
import SmartMapTileLayers from './SmartMapTileLayers';
import L from 'leaflet';
import {
  Thermometer, Droplets, Sun, FlaskConical, Zap,
  BatteryMedium, Signal, X, Wifi, WifiOff, AlertTriangle, LocateFixed,
} from 'lucide-react';
import type { RootState, AppDispatch } from '../store';
import {
  updateSensors,
  addAlerts,
  selectSensorForPopup,
  selectSelectedSensor,
} from '../store/slices/sensorRealtimeSlice';
import { fetchBackendOrSimulateTick, isDaylightMonitoringHour } from '../services/realtimeStream';
import { DEFAULT_THRESHOLDS, READING_LABELS } from '../types/realtime';
import type { RealtimeSensorNode, RealtimeStatus, SensorReading } from '../types/realtime';
import { SENSOR_TYPE_LABELS } from '../types';
import 'leaflet/dist/leaflet.css';
import './SensorMapPopup.css';

// ===== Custom Marker Icons (Cached to avoid recreating L.divIcon every render) =====

const sensorMarkerIconCache = new Map<RealtimeStatus, L.DivIcon>();

function createMarkerIcon(status: RealtimeStatus): L.DivIcon {
  const cached = sensorMarkerIconCache.get(status);
  if (cached) return cached;

  const colorMap: Record<RealtimeStatus, string> = {
    ONLINE: '#22c55e',
    WARNING: '#f59e0b',
    OFFLINE: '#ef4444',
  };
  const color = colorMap[status];
  const pulseClass = status === 'ONLINE' ? 'map-marker-pulse' : '';

  const icon = L.divIcon({
    className: 'map-custom-marker',
    html: `
      <div class="map-marker-wrapper ${pulseClass}">
        <div class="map-marker-pin" style="background: ${color}; box-shadow: 0 0 10px ${color}66;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5">
            <circle cx="12" cy="12" r="3"/>
            <path d="M12 1v6M12 17v6M1 12h6M17 12h6"/>
          </svg>
        </div>
      </div>
    `,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
  sensorMarkerIconCache.set(status, icon);
  return icon;
}

// ===== FlyTo Component (điều hướng bản đồ khi chọn sensor) =====

function FlyToSensor({ sensor }: { sensor: RealtimeSensorNode | undefined }) {
  const map = useMap();
  useEffect(() => {
    if (sensor) {
      map.flyTo([sensor.location.lat, sensor.location.lng], 17, { duration: 1.2 });
    }
  }, [sensor, map]);
  return null;
}

// ===== Popup Content Component =====

function SensorPopupContent({ sensor }: { sensor: RealtimeSensorNode }) {
  const getStatusConfig = (status: RealtimeStatus) => {
    switch (status) {
      case 'ONLINE': return { label: 'Online', className: 'popup-status-online', Icon: Wifi };
      case 'WARNING': return { label: 'Cảnh báo', className: 'popup-status-warning', Icon: AlertTriangle };
      case 'OFFLINE': return { label: 'Offline', className: 'popup-status-offline', Icon: WifiOff };
    }
  };

  const statusCfg = getStatusConfig(sensor.status);
  const StatusIcon = statusCfg.Icon;

  const getBatteryClass = (b: number) => b <= 20 ? 'popup-bat-critical' : b <= 40 ? 'popup-bat-low' : 'popup-bat-good';

  const formatTime = (iso: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const readingIcons: Record<string, typeof Thermometer> = {
    temperature: Thermometer,
    airHumidity: Droplets,
    soilMoisture: Droplets,
    light: Sun,
    ph: FlaskConical,
  };

  const hasCollected = sensor.hasCollectedData ?? Boolean(sensor.lastUpdated);

  const getMetricAlertLevel = (
    key: keyof SensorReading,
    value: number,
  ): 'NORMAL' | 'WARNING' | 'CRITICAL' | 'UNINSTALLED' => {
    if (!hasCollected) return 'UNINSTALLED';
    if (key === 'ph' && value <= 0) {
      return 'UNINSTALLED';
    }
    if (sensor.status === 'OFFLINE') return 'NORMAL';
    const th = DEFAULT_THRESHOLDS[key];
    if (!th) return 'NORMAL';
    const checkMin = key !== 'light' || isDaylightMonitoringHour();
    if ((checkMin && value < th.min * 0.8) || value > th.max * 1.2) {
      return 'CRITICAL';
    }
    if ((checkMin && value < th.min) || value > th.max) {
      return 'WARNING';
    }
    return 'NORMAL';
  };

  return (
    <div className="popup-glass">
      {/* Header */}
      <div className="popup-header">
        <div className="popup-title-group">
          <h4>{sensor.sensorCode}</h4>
          <span className="popup-type-tag">{SENSOR_TYPE_LABELS[sensor.sensorType]}</span>
        </div>
        <span className={`popup-status-pill ${statusCfg.className}`}>
          <StatusIcon size={11} />
          {statusCfg.label}
        </span>
      </div>

      {/* Zone & Coords */}
      <div className="popup-meta">
        <span>📍 {sensor.zoneName}</span>
        <span className="popup-coords">
          {sensor.location.lat.toFixed(4)}, {sensor.location.lng.toFixed(4)}
        </span>
      </div>

      {/* Readings Grid */}
      <div className="popup-readings-grid">
        {(Object.keys(sensor.readings) as (keyof typeof sensor.readings)[])
          .map(key => {
          const info = READING_LABELS[key];
          const ReadingIcon = readingIcons[key] || Zap;
          const value = sensor.readings[key];
          const level = getMetricAlertLevel(key, value);
          const itemClass =
            level === 'CRITICAL'
              ? 'popup-reading-item reading-critical'
              : level === 'WARNING'
                ? 'popup-reading-item reading-warning'
                : 'popup-reading-item';

          return (
            <div key={key} className={itemClass}>
              <div className="popup-reading-icon">
                <ReadingIcon size={13} />
              </div>
              <div className="popup-reading-data">
                <span className="popup-reading-value">
                  {level === 'UNINSTALLED'
                    ? '—'
                    : typeof value === 'number'
                      ? (key === 'light' ? Math.round(value) : key === 'ph' ? value.toFixed(2) : value.toFixed(1))
                      : value}
                  {level !== 'UNINSTALLED' && <small>{info.unit}</small>}
                </span>
                <span className="popup-reading-label">
                  {info.label}
                  {level === 'CRITICAL' && ' • Nguy cấp'}
                  {level === 'WARNING' && ' • Bất thường'}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Battery & Signal */}
      <div className="popup-hw-row">
        <div className="popup-hw-item">
          <BatteryMedium size={14} />
          {hasCollected ? (
            <>
              <div className="popup-bat-bar">
                <div className={`popup-bat-fill ${getBatteryClass(sensor.battery)}`} style={{ width: `${sensor.battery}%` }} />
              </div>
              <span className={getBatteryClass(sensor.battery)}>{sensor.battery}%</span>
            </>
          ) : (
            <span>—</span>
          )}
        </div>
        <div className="popup-hw-item">
          <Signal size={14} />
          <span>{hasCollected ? `${sensor.signal}%` : '—'}</span>
        </div>
        <div className="popup-hw-item popup-time">
          🕐 {formatTime(sensor.lastUpdated)}
        </div>
      </div>
    </div>
  );
}

// ===== Main Map Component =====

// Trung tâm bản đồ đặt ngay tại khu thung lũng canh tác trống trải Đà Lạt
const DEFAULT_FARM_CENTER: [number, number] = [11.9378, 108.4652];
const DEFAULT_FARM_ZOOM = 15;

function SensorMapPopup() {
  const dispatch = useDispatch<AppDispatch>();
  const sensors = useSelector((state: RootState) => state.sensorRealtime.sensors);
  const isStreaming = useSelector((state: RootState) => state.sensorRealtime.isStreaming);
  const streamInterval = useSelector((state: RootState) => state.sensorRealtime.streamIntervalMs);
  const selectedSensor = useSelector(selectSelectedSensor);
  const mapRef = useRef<L.Map | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const sensorsRef = useRef(sensors);
  useEffect(() => {
    sensorsRef.current = sensors;
  }, [sensors]);

  // Giữ luồng cập nhật realtime từ Backend ngay cả khi đang mở trang Bản đồ & Popup
  const doTick = useCallback(async () => {
    const { updatedSensors, newAlerts } = await fetchBackendOrSimulateTick(sensorsRef.current);
    dispatch(updateSensors(updatedSensors));
    if (newAlerts.length > 0) {
      dispatch(addAlerts(newAlerts));
    }
  }, [dispatch]);

  useEffect(() => {
    void doTick();
  }, [doTick]);

  useEffect(() => {
    if (isStreaming) {
      intervalRef.current = setInterval(doTick, streamInterval);
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [isStreaming, streamInterval, doTick]);

  const handleRecenterFarm = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (sensorsRef.current.length > 0) {
      const bounds = L.latLngBounds(
        sensorsRef.current.map((s) => [s.location.lat, s.location.lng] as [number, number]),
      );
      map.flyToBounds(bounds, { padding: [50, 50], maxZoom: 16, duration: 0.9 });
    } else {
      map.flyTo(DEFAULT_FARM_CENTER, DEFAULT_FARM_ZOOM, { duration: 0.9 });
    }
  }, []);

  return (
    <div className="map-container">
      {/* Legend */}
      <div className="map-legend">
        <div className="map-legend-title">Chú thích</div>
        <div className="map-legend-item">
          <span className="map-legend-dot map-dot-online" />Online
        </div>
        <div className="map-legend-item">
          <span className="map-legend-dot map-dot-warning" />Cảnh báo
        </div>
        <div className="map-legend-item">
          <span className="map-legend-dot map-dot-offline" />Offline
        </div>
        <div className="map-legend-count">{sensors.length} cảm biến</div>
      </div>

      {/* Nút quay nhanh về trang trại đang theo dõi */}
      <button
        type="button"
        className="map-recenter-btn"
        onClick={handleRecenterFarm}
        title="Quay về vị trí trang trại Đà Lạt đang theo dõi"
      >
        <LocateFixed size={16} />
        <span>Về trang trại</span>
      </button>

      {/* Selected Sensor Sidebar */}
      {selectedSensor && (
        <div className="map-detail-sidebar">
          <button
            className="map-detail-close"
            onClick={() => dispatch(selectSensorForPopup(null))}
          >
            <X size={16} />
          </button>
          <SensorPopupContent sensor={selectedSensor} />
        </div>
      )}

      {/* Leaflet Map */}
      <MapContainer
        center={DEFAULT_FARM_CENTER}
        zoom={DEFAULT_FARM_ZOOM}
        className="map-leaflet"
        ref={mapRef}
        scrollWheelZoom={true}
        zoomControl={true}
      >
        <SmartMapTileLayers />

        <FlyToSensor sensor={selectedSensor} />

        {sensors.map(sensor => (
          <Marker
            key={sensor.id}
            position={[sensor.location.lat, sensor.location.lng]}
            icon={createMarkerIcon(sensor.status)}
            eventHandlers={{
              click: () => dispatch(selectSensorForPopup(sensor.id)),
            }}
          >
            <Popup className="map-leaflet-popup" maxWidth={320} minWidth={280}>
              <SensorPopupContent sensor={sensor} />
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}

export default SensorMapPopup;

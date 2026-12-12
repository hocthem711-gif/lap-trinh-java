import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  MapContainer,
  Polyline,
  Marker,
  Popup,
  Rectangle,
  Circle,
  CircleMarker,
  Tooltip,
  useMap,
} from 'react-leaflet';
import SmartMapTileLayers from './SmartMapTileLayers';
import L from 'leaflet';
import {
  Plane,
  Battery,
  AlertTriangle,
  RotateCcw,
  Home,
  Plus,
  Pencil,
  Trash2,
  Sparkles,
  X,
  Download,
  ExternalLink,
  LocateFixed,
  Send,
  ShieldCheck,
  Wrench,
  Ban,
  ClipboardCheck,
  Clock,
} from 'lucide-react';
import { getSavedRoles } from '../services/authService';
import { calculateHaversineMeters, sendStationHeartbeatApi } from '../services/flightMonitorService';
import type { AppDispatch, RootState } from '../store';
import {
  exportCompletedFlightFast,
  initializeMissionReviewExportData,
  setSelectedMissionId,
} from '../store/slices/missionReviewExportSlice';
import {
  initFlightMonitorData,
  selectFlightUav,
  applyLiveUavTelemetry,
  recordLiveFlightPacket,
  dispatchUavMission,
  acknowledgeUavMission,
  abortUavMission,
  resolveUavMissionIssue,
  changeUavFlightStatus,
  addManualMissionNote,
  editManualMissionNote,
  removeManualMissionNote,
  setEditingNoteId,
  clearFlightActionMessage,
  selectAllFlightSessions,
  selectActiveFlightSession,
} from '../store/slices/flightMonitorSlice';
import { fetchFlightWindowSensorPacketRows } from '../services/missionReviewExportService';
import type { NormalizedExportRow } from '../types/missionReviewExport';
import { telemetrySocketClient } from '../services/telemetrySocketClient';
import {
  updateDroneDetails,
  SignalLevel,
} from '../store/slices/missionSlice';
import { ZONE_GEOFENCE_BOUNDS, fetchZoneBoundsFromBackend, selectZoneBounds } from '../store/slices/waypointSlice';
import { IOT_VALLEY_SENSOR_COORDS } from '../services/realtimeStream';
import {
  SENSOR_COLLECTION_RADIUS_M,
  analyzeRouteSensorCoverage,
  getSensorsInUavRange,
  haversineMeters,
} from '../services/sensorCoverage';
import {
  FLIGHT_STATUS_CONFIG,
  MISSION_NOTE_PRIORITY_LABELS,
  QUICK_NOTE_TEMPLATES,
  type FlightMonitorStatus,
  type MissionNote,
  type MissionNoteCategory,
  type MissionNotePriority,
  type QuickNoteTemplate,
  type WaypointVisitState,
} from '../types/flightMonitor';
import 'leaflet/dist/leaflet.css';
import './FlightMonitoringNote.css';

// ==================== LEAFLET ICONS ====================

const uavIconCache = new Map<string, L.DivIcon>();

function getUavLiveIcon(status: FlightMonitorStatus, headingDeg: number): L.DivIcon {
  const bucketHeading = Math.round(headingDeg / 5) * 5;
  const key = `${status}:${bucketHeading}`;
  const cached = uavIconCache.get(key);
  if (cached) return cached;

  const color = (FLIGHT_STATUS_CONFIG[status] ?? FLIGHT_STATUS_CONFIG.STANDBY).color;
  const iconRotateDeg = bucketHeading - 90;
  const icon = L.divIcon({
    className: 'fm-uav-leaflet-icon',
    html: `
      <div class="fm-uav-marker" style="--uav-color: ${color};">
        <div class="fm-uav-plane" style="transform: rotate(${iconRotateDeg}deg);">✈</div>
      </div>
    `,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -16],
  });
  uavIconCache.set(key, icon);
  return icon;
}

const waypointIconCache = new Map<string, L.DivIcon>();

function getWaypointNodeIcon(order: number, visitState: WaypointVisitState): L.DivIcon {
  const key = `${order}:${visitState}`;
  const cached = waypointIconCache.get(key);
  if (cached) return cached;

  const icon = L.divIcon({
    className: 'fm-wp-leaflet-icon',
    html: `<div class="fm-wp-marker wp-${visitState.toLowerCase()}">${order}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
  waypointIconCache.set(key, icon);
  return icon;
}

function formatNoteDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface FlyingEnvelopeItem {
  id: string;
  stationCode: string;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
}

function toStationCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/-(TEMP|HUM|SOIL|LIGHT|PH|WATER)$/i, '');
}

function findSensorCoordByStation(stationCode: string, zoneId?: number) {
  const norm = toStationCode(stationCode);
  for (const [code, coord] of Object.entries(IOT_VALLEY_SENSOR_COORDS)) {
    if (zoneId !== undefined && coord.zoneId !== zoneId) continue;
    if (code === stationCode || toStationCode(code) === norm) {
      return { code, ...coord };
    }
  }
  return null;
}

function FlyingEnvelopeMarker({ item }: { item: FlyingEnvelopeItem }) {
  const map = useMap();

  useEffect(() => {
    const icon = L.divIcon({
      className: 'fm-envelope-leaflet-icon',
      html: `
        <div class="fm-flying-envelope">
          <span class="fm-envelope-emoji">✉️</span>
          <span class="fm-envelope-tag">${item.stationCode}</span>
        </div>
      `,
      iconSize: [44, 34],
      iconAnchor: [22, 17],
    });

    const marker = L.marker([item.fromLat, item.fromLng], {
      icon,
      interactive: false,
      zIndexOffset: 1200,
    }).addTo(map);

    const durationMs = 1100;
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const rawT = Math.min(1, (now - start) / durationMs);
      const ease = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
      const lat = item.fromLat + (item.toLat - item.fromLat) * ease;
      const lng = item.fromLng + (item.toLng - item.fromLng) * ease;
      marker.setLatLng([lat, lng]);

      const el = marker.getElement()?.querySelector('.fm-flying-envelope') as HTMLElement | null;
      if (el) {
        const arcLift = Math.sin(rawT * Math.PI) * 34;
        const scale = 0.85 + Math.sin(rawT * Math.PI) * 0.35;
        const opacity = rawT < 0.12 ? rawT / 0.12 : rawT > 0.82 ? (1 - rawT) / 0.18 : 1;
        el.style.transform = `translateY(${-arcLift.toFixed(1)}px) scale(${scale.toFixed(2)})`;
        el.style.opacity = `${Math.max(0, Math.min(1, opacity)).toFixed(2)}`;
      }

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        marker.remove();
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      marker.remove();
    };
  }, [map, item]);

  return null;
}

function FitSessionRouteBounds({
  uavId,
  zoneId,
  waypoints,
}: {
  uavId: string;
  zoneId: number;
  waypoints: Array<{ latitude: number; longitude: number }>;
}) {
  const map = useMap();
  const zoneBounds = useSelector(selectZoneBounds);
  const lastFittedSigRef = useRef('');

  const zBox = zoneBounds[zoneId] ?? ZONE_GEOFENCE_BOUNDS[zoneId] ?? ZONE_GEOFENCE_BOUNDS[1];
  const routeCoordsKey = waypoints
    .map((w) => `${w.latitude.toFixed(5)},${w.longitude.toFixed(5)}`)
    .join('|');
  const zoneSig = `${zBox.minLat.toFixed(6)},${zBox.maxLat.toFixed(6)},${zBox.minLng.toFixed(6)},${zBox.maxLng.toFixed(6)}`;
  const routeSignature = `${uavId}:${zoneId}:${zoneSig}:${routeCoordsKey}`;

  useEffect(() => {
    if (lastFittedSigRef.current === routeSignature) return;
    lastFittedSigRef.current = routeSignature;

    const bounds = L.latLngBounds([
      [zBox.minLat, zBox.minLng],
      [zBox.maxLat, zBox.maxLng],
    ]);
    if (routeCoordsKey) {
      for (const pair of routeCoordsKey.split('|')) {
        const [latStr, lngStr] = pair.split(',');
        const lat = Number(latStr);
        const lng = Number(lngStr);
        if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
          bounds.extend([lat, lng]);
        }
      }
    }
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
  }, [map, routeSignature, routeCoordsKey, zBox.minLat, zBox.minLng, zBox.maxLat, zBox.maxLng]);

  return null;
}

function SmoothUavMarker({
  latitude,
  longitude,
  status,
  headingDeg,
  uavId,
  uavName,
  batteryPercent,
  statusLabel,
}: {
  latitude: number;
  longitude: number;
  status: FlightMonitorStatus;
  headingDeg: number;
  uavId: string;
  uavName: string;
  batteryPercent: number;
  statusLabel: string;
}) {
  const markerRef = useRef<L.Marker | null>(null);
  const [initialPosition] = useState<[number, number]>([latitude, longitude]);
  const currentPosRef = useRef<{ lat: number; lng: number }>({ lat: latitude, lng: longitude });
  const hasMountedRef = useRef(false);

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      currentPosRef.current = { lat: latitude, lng: longitude };
      marker.setLatLng([latitude, longitude]);
      return;
    }

    const from = currentPosRef.current;
    const distM = calculateHaversineMeters(from.lat, from.lng, latitude, longitude);
    if (distM > 1000 || (Math.abs(from.lat - latitude) < 1e-7 && Math.abs(from.lng - longitude) < 1e-7)) {
      currentPosRef.current = { lat: latitude, lng: longitude };
      marker.setLatLng([latitude, longitude]);
      return;
    }

    const durationMs = 900;
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const lat = from.lat + (latitude - from.lat) * t;
      const lng = from.lng + (longitude - from.lng) * t;
      currentPosRef.current = { lat, lng };
      marker.setLatLng([lat, lng]);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [latitude, longitude]);

  return (
    <Marker
      ref={markerRef}
      position={initialPosition}
      icon={getUavLiveIcon(status, headingDeg)}
    >
      <Popup>
        <strong>
          {uavId} — {uavName}
        </strong>
        <div>
          Pin: {batteryPercent}% • {statusLabel}
        </div>
      </Popup>
    </Marker>
  );
}

// ==================== MAIN COMPONENT ====================

interface FlightMonitoringNoteProps {
  onNavigateExportReview?: (uavId: string) => void;
}

const ABORT_REASON_PRESETS = [
  'Vướng dây điện / vật cản trên đường bay',
  'Thời tiết xấu (mưa lớn / gió mạnh)',
  'Pin hoặc cánh quạt chưa đạt an toàn',
  'Có người hoặc phương tiện trong vùng cất cánh',
];

export default function FlightMonitoringNote({
  onNavigateExportReview,
}: FlightMonitoringNoteProps) {
  const dispatch = useDispatch<AppDispatch>();
  const [downloadingExcel, setDownloadingExcel] = useState(false);
  const [showAbortModal, setShowAbortModal] = useState(false);
  const [abortReasonPreset, setAbortReasonPreset] = useState(ABORT_REASON_PRESETS[0]);
  const [abortReasonCustom, setAbortReasonCustom] = useState('');
  const [estimatedFixMinutes, setEstimatedFixMinutes] = useState<number>(15);
  const [submittingAbort, setSubmittingAbort] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [aggregatedFlightRows, setAggregatedFlightRows] = useState<NormalizedExportRow[]>([]);
  const monitorMapRef = useRef<L.Map | null>(null);

  const userRoles = getSavedRoles();
  const savedLoginUsername = (localStorage.getItem('savedLoginUsername') || '').trim().toLowerCase();
  const savedDisplayName = (localStorage.getItem('savedUsername') || '').trim().toLowerCase();
  const isAdminUser = userRoles.includes('ROLE_ADMIN');
  const isFieldOperator = userRoles.includes('ROLE_OPERATOR') && !isAdminUser;
  const canFieldApprove = userRoles.includes('ROLE_OPERATOR') || isAdminUser;
  const operatorDisplayName = localStorage.getItem('savedFullName') || localStorage.getItem('savedUsername') || 'Kỹ thuật viên trực trạm';

  const assignedZoneId: number | null = isFieldOperator
    ? savedLoginUsername === 'operator2' || savedDisplayName.includes('khu 2')
      ? 2
      : savedLoginUsername === 'operator3' || savedDisplayName.includes('khu 3')
        ? 3
        : 1
    : null;

  const handleDownloadCompletedFlightExcel = async () => {
    if (!activeSession || downloadingExcel) return;
    setDownloadingExcel(true);
    try {
      dispatch(setSelectedMissionId(activeSession.missionCode));
      await dispatch(exportCompletedFlightFast(activeSession)).unwrap();
    } finally {
      setDownloadingExcel(false);
    }
  };

  const allSessions = useSelector(selectAllFlightSessions);
  const storeActiveSession = useSelector(selectActiveFlightSession);
  const zoneBounds = useSelector(selectZoneBounds);
  const sessions = useMemo(() => {
    if (assignedZoneId === null) return allSessions;
    const zoneMatches = allSessions.filter((s) => s.zoneId === assignedZoneId);
    return zoneMatches.length > 0 ? zoneMatches : allSessions;
  }, [allSessions, assignedZoneId]);

  const activeSession = useMemo(() => {
    if (storeActiveSession && sessions.some((s) => s.uavId === storeActiveSession.uavId)) {
      return storeActiveSession;
    }
    return sessions[0];
  }, [sessions, storeActiveSession]);

  const receivedPacketsByUav = useSelector(
    (state: RootState) => state.flightMonitor.receivedPacketsByUav,
  );
  const liveUavPackets = useMemo(
    () => (activeSession ? (receivedPacketsByUav[activeSession.uavId] ?? []) : []),
    [receivedPacketsByUav, activeSession],
  );

  // Ngay khi máy bay chuyển sang trạng thái BAY VỀ (RETURNING) hoặc COMPLETED:
  // tự động gom & tổng hợp toàn bộ gói tin đã nhận trong chuyến bay để hiện khung Excel sẵn sàng tải ngay
  useEffect(() => {
    if (
      (activeSession?.status === 'RETURNING' || activeSession?.status === 'COMPLETED') &&
      (activeSession.completedWaypoints > 0 ||
        activeSession.progressPercent > 0 ||
        liveUavPackets.length > 0)
    ) {
      void dispatch(initializeMissionReviewExportData());
      let cancelled = false;
      fetchFlightWindowSensorPacketRows(
        activeSession.zoneId,
        activeSession.startedAt,
        liveUavPackets,
      )
        .then((rows) => {
          if (!cancelled) {
            setAggregatedFlightRows(rows.filter((r) => r.rawValues?.hasData === 1));
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    if (activeSession?.status === 'FLYING' || activeSession?.status === 'STANDBY') {
      setAggregatedFlightRows([]);
    }
  }, [
    activeSession?.uavId,
    activeSession?.zoneId,
    activeSession?.startedAt,
    activeSession?.missionCode,
    activeSession?.status,
    activeSession?.completedWaypoints,
    activeSession?.progressPercent,
    liveUavPackets,
    dispatch,
  ]);

  useEffect(() => {
    if (
      assignedZoneId !== null &&
      sessions.length > 0 &&
      storeActiveSession &&
      !sessions.some((s) => s.uavId === storeActiveSession.uavId)
    ) {
      dispatch(selectFlightUav(sessions[0].uavId));
    }
  }, [assignedZoneId, sessions, storeActiveSession, dispatch]);
  const allNotes = useSelector((state: RootState) => state.flightMonitor.notes);
  const editingNoteId = useSelector((state: RootState) => state.flightMonitor.editingNoteId);
  const lastActionMessage = useSelector(
    (state: RootState) => state.flightMonitor.lastActionMessage,
  );

  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteCategory, setNoteCategory] = useState<MissionNoteCategory>('OBSERVATION');
  const [notePriority, setNotePriority] = useState<MissionNotePriority>('NORMAL');
  const [showAllUavNotes, setShowAllUavNotes] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [flyingEnvelopes, setFlyingEnvelopes] = useState<FlyingEnvelopeItem[]>([]);
  const [pulsingStations, setPulsingStations] = useState<Record<string, boolean>>({});
  const activeSessionRef = useRef(activeSession);
  const lastEnvelopeAtRef = useRef<Record<string, number>>({});
  const collectedStationsInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  // Gửi station heartbeat khi tài khoản trực trạm (operator / operator2 / operator3) đang mở trang
  useEffect(() => {
    if (!isFieldOperator || !activeSession?.uavId) return;
    const uavCode = activeSession.uavId;
    sendStationHeartbeatApi(uavCode).catch(() => {});
    const hbTimer = window.setInterval(() => {
      sendStationHeartbeatApi(uavCode).catch(() => {});
    }, 30000);
    return () => window.clearInterval(hbTimer);
  }, [isFieldOperator, activeSession?.uavId]);

  // Đồng hồ đếm ngược 1s khi có lệnh đang chờ nhận (10p) hoặc chờ kiểm tra thực địa (45p)
  useEffect(() => {
    const hasPendingSla =
      (activeSession?.backendStatus === 'DISPATCHED' ||
        activeSession?.backendStatus === 'QUEUED') &&
      !activeSession?.fieldConfirmed &&
      Boolean(activeSession?.dispatchExpiresAt);
    if (!hasPendingSla) return;
    setNowMs(Date.now());
    const secTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(secTimer);
  }, [
    activeSession?.backendStatus,
    activeSession?.fieldConfirmed,
    activeSession?.dispatchExpiresAt,
  ]);

  const flightKey = activeSession
    ? `${activeSession.uavId}:${activeSession.missionId}:${activeSession.startedAt ?? ''}`
    : '';
  const activeSessionStatus = activeSession?.status;
  useEffect(() => {
    if (!flightKey || activeSessionStatus === 'STANDBY' || activeSessionStatus === 'COMPLETED') {
      collectedStationsInFlightRef.current.clear();
    }
  }, [flightKey, activeSessionStatus]);
  useEffect(() => {
    collectedStationsInFlightRef.current.clear();
  }, [flightKey]);

  const activeSessionZoneId = activeSession?.zoneId;
  const activeSessionLat = activeSession?.latitude;
  const activeSessionLng = activeSession?.longitude;

  // Ngay khi UAV chạm/bay vào vòng tròn 75m quanh bất kỳ cảm biến nào -> kích hoạt hiệu ứng lá thư bay lên từ cảm biến đó
  useEffect(() => {
    if (
      activeSessionStatus === undefined ||
      activeSessionZoneId === undefined ||
      activeSessionLat === undefined ||
      activeSessionLng === undefined
    ) {
      return;
    }
    if (activeSessionStatus !== 'FLYING' && activeSessionStatus !== 'RETURNING') return;
    const inRange = getSensorsInUavRange(
      activeSessionLat,
      activeSessionLng,
      activeSessionZoneId,
      SENSOR_COLLECTION_RADIUS_M,
    );
    for (const hit of inRange) {
      const stationCode = toStationCode(hit.code);
      if (collectedStationsInFlightRef.current.has(stationCode)) continue;
      const coord = IOT_VALLEY_SENSOR_COORDS[hit.code];
      if (!coord) continue;
      collectedStationsInFlightRef.current.add(stationCode);
      spawnFlyingEnvelope(
        stationCode,
        coord.lat,
        coord.lng,
        activeSessionLat,
        activeSessionLng,
      );
    }
  }, [
    activeSessionStatus,
    activeSessionZoneId,
    activeSessionLat,
    activeSessionLng,
  ]);

  const spawnFlyingEnvelope = (stationCode: string, fromLat: number, fromLng: number, toLat: number, toLng: number) => {
    const now = Date.now();
    const lastAt = lastEnvelopeAtRef.current[stationCode] ?? 0;
    if (now - lastAt < 2500) return;
    lastEnvelopeAtRef.current[stationCode] = now;

    const id = `${stationCode}-${now}-${Math.random().toString(36).slice(2, 6)}`;
    setFlyingEnvelopes((prev) => [...prev.slice(-8), { id, stationCode, fromLat, fromLng, toLat, toLng }]);
    setPulsingStations((prev) => ({ ...prev, [stationCode]: true }));

    window.setTimeout(() => {
      setFlyingEnvelopes((prev) => prev.filter((item) => item.id !== id));
    }, 1200);
    window.setTimeout(() => {
      setPulsingStations((prev) => {
        const next = { ...prev };
        delete next[stationCode];
        return next;
      });
    }, 1100);
  };

  useEffect(() => {
    if (sessions.length === 0) {
      dispatch(initFlightMonitorData());
    }
    dispatch(fetchZoneBoundsFromBackend());
    telemetrySocketClient.connect();
    const unsubscribeTelemetry = telemetrySocketClient.subscribeTelemetry((data) => {
      dispatch(applyLiveUavTelemetry(data));
    });
    const unsubscribeSensor = telemetrySocketClient.subscribeSensorPacket((pkt) => {
      dispatch(recordLiveFlightPacket(pkt));
      const current = activeSessionRef.current;
      if (!current) return;
      if (current.status !== 'FLYING' && current.status !== 'RETURNING') return;
      if (pkt.uavId && pkt.uavId !== current.uavId) return;
      if (pkt.zoneId !== undefined && pkt.zoneId !== current.zoneId) return;
      const coord = findSensorCoordByStation(pkt.stationCode, current.zoneId);
      if (!coord) return;
      // Chỉ hiển thị nhận gói tin mới khi UAV bay vào trong vòng tròn cảm biến
      const distM = haversineMeters(current.latitude, current.longitude, coord.lat, coord.lng);
      if (distM > SENSOR_COLLECTION_RADIUS_M) return;
      if (collectedStationsInFlightRef.current.has(pkt.stationCode)) return;
      collectedStationsInFlightRef.current.add(pkt.stationCode);
      spawnFlyingEnvelope(pkt.stationCode, coord.lat, coord.lng, current.latitude, current.longitude);
    });
    return () => {
      unsubscribeTelemetry();
      unsubscribeSensor();
    };
  }, [dispatch, sessions.length]);

  // Lắng nghe WebSocket Telemetry thật + đồng bộ định kỳ từ Backend (không chạy hoạt hình giả)
  useEffect(() => {
    const timer = window.setInterval(() => {
      dispatch(initFlightMonitorData());
      dispatch(fetchZoneBoundsFromBackend());
    }, 5000);
    return () => window.clearInterval(timer);
  }, [dispatch]);

  useEffect(() => {
    if (!activeSession) return;
    const sigLevel =
      activeSession.signalStrength >= 80
        ? SignalLevel.STRONG
        : activeSession.signalStrength >= 50
          ? SignalLevel.MEDIUM
          : activeSession.signalStrength > 0
            ? SignalLevel.WEAK
            : SignalLevel.LOST;

    dispatch(
      updateDroneDetails({
        altitude: activeSession.altitudeM,
        speed: activeSession.speedMs,
        battery: activeSession.batteryPercent,
        signal: sigLevel,
        satellites: activeSession.satellites,
        latitude: activeSession.latitude,
        longitude: activeSession.longitude,
      }),
    );
  }, [activeSession, dispatch]);

  const routePositions = useMemo<[number, number][]>(() => {
    if (!activeSession) return [];
    return activeSession.waypoints.map((wp) => [wp.latitude, wp.longitude]);
  }, [activeSession]);

  const visibleNotes = useMemo(() => {
    if (!activeSession || showAllUavNotes) return allNotes;
    return allNotes.filter((n) => n.uavId === activeSession.uavId);
  }, [allNotes, activeSession, showAllUavNotes]);

  const getBatteryClass = (pct: number): string => {
    if (pct > 40) return 'bat-good';
    if (pct > 20) return 'bat-warn';
    return 'bat-critical';
  };

  const handleApplyQuickTemplate = (tpl: QuickNoteTemplate) => {
    setNoteCategory(tpl.category);
    setNotePriority(tpl.priority);
    setNoteTitle(tpl.title);
    setNoteContent(tpl.content);
    setFormError(null);
  };

  const handleStartEditNote = (note: MissionNote) => {
    dispatch(setEditingNoteId(note.id));
    setNoteTitle(note.title);
    setNoteContent(note.content);
    setNoteCategory(note.category);
    setNotePriority(note.priority);
    setFormError(null);
  };

  const handleCancelEditNote = () => {
    dispatch(setEditingNoteId(null));
    setNoteTitle('');
    setNoteContent('');
    setNoteCategory('OBSERVATION');
    setNotePriority('NORMAL');
    setFormError(null);
  };

  const handleSubmitNoteForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;

    const cleanTitle = noteTitle.trim();
    const cleanContent = noteContent.trim();

    if (!cleanTitle) {
      setFormError('Vui lòng nhập tiêu đề ghi chú.');
      return;
    }
    if (cleanContent.length < 10) {
      setFormError('Nội dung cần tối thiểu 10 ký tự (bạn có thể bấm Mẫu điền nhanh ở trên).');
      return;
    }

    if (editingNoteId !== null) {
      dispatch(
        editManualMissionNote({
          noteId: editingNoteId,
          updates: {
            title: cleanTitle,
            content: cleanContent,
            category: noteCategory,
            priority: notePriority,
            waypointOrder: activeSession.currentWaypointOrder,
          },
        }),
      );
    } else {
      dispatch(
        addManualMissionNote({
          draft: {
            missionId: activeSession.missionId,
            uavId: activeSession.uavId,
            category: noteCategory,
            priority: notePriority,
            title: cleanTitle,
            content: cleanContent,
            author: 'Người vận hành trực ca',
            waypointOrder: activeSession.currentWaypointOrder,
            attachLiveTelemetry: true,
          },
          session: activeSession,
        }),
      );
    }

    setNoteTitle('');
    setNoteContent('');
    setFormError(null);
  };

  if (!activeSession) {
    return (
      <div className="fm-simple-loading">
        Chưa có nhiệm vụ bay nào trên máy chủ. Hãy tạo nhiệm vụ ở mục <strong>Lộ trình bay</strong> hoặc kiểm tra kết nối Backend.
      </div>
    );
  }

  const activeStatusCfg = FLIGHT_STATUS_CONFIG[activeSession.status] ?? FLIGHT_STATUS_CONFIG.STANDBY;
  const roundedBat = Math.round(activeSession.batteryPercent);

  return (
    <div className="fm-clean-page">
      {/* 1. THANH CHỌN MÁY BAY & NÚT ĐIỀU KHIỂN CHUNG */}
      <div className="fm-clean-topbar">
        <div className="fm-uav-selector-row">
          {sessions.map((s) => {
            const isSelected = s.uavId === activeSession.uavId;
            const st = FLIGHT_STATUS_CONFIG[s.status] ?? FLIGHT_STATUS_CONFIG.STANDBY;
            const bat = Math.round(s.batteryPercent);
            return (
              <button
                key={s.uavId}
                type="button"
                className={`fm-uav-pill-card ${isSelected ? 'active' : ''}`}
                onClick={() => dispatch(selectFlightUav(s.uavId))}
              >
                <div className="fm-uav-pill-top">
                  <strong>{s.uavId}</strong>
                  <span className={`fm-mini-status ${st.badgeClass}`}>{st.label}</span>
                </div>
                <div className="fm-uav-pill-sub">
                  <span>{s.uavName}</span>
                  <span className={getBatteryClass(bat)}>🔋 {bat}%</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="fm-top-controls">
          {assignedZoneId !== null && (
            <span className="fm-code-tag" title="Tài khoản trực trạm gắn theo khu vực">
              Trạm trực: Khu vực {assignedZoneId}
            </span>
          )}
          <button
            type="button"
            className="fm-clean-btn btn-outline-blue"
            onClick={() => {
              dispatch(initFlightMonitorData());
              dispatch(fetchZoneBoundsFromBackend());
            }}
          >
            <RotateCcw size={15} />
            <span>Đồng bộ từ Backend</span>
          </button>
        </div>
      </div>

      {/* THÔNG BÁO THAO TÁC (NẾU CÓ) */}
      {lastActionMessage &&
        (!lastActionMessage.startsWith('[IoT Simulator Live]') ||
          lastActionMessage.includes(activeSession.uavId)) && (
        <div className="fm-clean-toast">
          <span>{lastActionMessage}</span>
          <button
            type="button"
            onClick={() => dispatch(clearFlightActionMessage())}
            aria-label="Đóng"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* 2. KHU VỰC GIÁM SÁT CHÍNH: CỘT TRÁI ĐIỀU KHIỂN GỌN - CỘT PHẢI BẢN ĐỒ RỘNG */}
      <div className="fm-clean-main-grid">
        {/* Cột trái: Điều khiển trạng thái & Pin */}
        <aside className="fm-clean-card fm-control-card">
          <div className="fm-card-title-row">
            <div>
              <h3>{activeSession.uavName}</h3>
              <p>{activeSession.missionName}</p>
            </div>
            <span className="fm-code-tag">{activeSession.uavId}</span>
          </div>

          {/* Trạng thái, Phát lệnh xuất kích (Phương án 2) & Ghi nhận thủ công (F16) */}
          <div className="fm-section-box">
            <div className="fm-box-header-inline">
              <span className="fm-box-label">Trạng thái chuyến bay</span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  color: activeSession.signalStrength > 0 ? '#16a34a' : '#dc2626',
                }}
              >
                {activeSession.signalStrength > 0 ? '● UAV Trực tuyến' : '● UAV Ngoại tuyến'}
              </span>
            </div>
            <div className={`fm-status-banner-clean ${activeStatusCfg.badgeClass}`}>
              <strong>{activeStatusCfg.label}</strong>
              <span>
                {activeSession.errorReason ? activeSession.errorReason : activeStatusCfg.shortDesc}
              </span>
            </div>

            {/* Lệnh xuất kích từ xa đang chờ người trực hiện trường nhận lệnh (10p) & kiểm tra thực địa (45p) */}
            {(activeSession.backendStatus === 'DISPATCHED' ||
              activeSession.backendStatus === 'QUEUED') &&
              !activeSession.fieldConfirmed && (() => {
                const expMs = activeSession.dispatchExpiresAt
                  ? new Date(activeSession.dispatchExpiresAt).getTime()
                  : 0;
                const remainingSec = expMs > 0 ? Math.max(0, Math.floor((expMs - nowMs) / 1000)) : null;
                const mins = remainingSec !== null ? Math.floor(remainingSec / 60) : 0;
                const secs = remainingSec !== null ? remainingSec % 60 : 0;
                const countdownText =
                  remainingSec !== null
                    ? `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
                    : null;
                const isAcked = Boolean(activeSession.fieldAckAt);

                return (
                  <div className="fm-field-approval-box">
                    <div className="fm-field-approval-head">
                      <AlertTriangle size={15} />
                      <span>
                        {isAcked
                          ? canFieldApprove
                            ? 'Đang kiểm tra thực địa (tối đa 45 phút)'
                            : 'Trạm đã nhận lệnh & đang đi kiểm tra thực địa'
                          : canFieldApprove
                            ? 'Có lệnh xuất kích từ xa — Cần nhận lệnh kiểm tra!'
                            : 'Đã gửi lệnh — Đang chờ trạm nhận lệnh đi kiểm tra'}
                      </span>
                    </div>

                    <div className="fm-sla-countdown">
                      <Clock size={13} />
                      <span>
                        {countdownText
                          ? isAcked
                            ? `Thời hạn xử lý lệnh (45p): còn ${countdownText}`
                            : `Hạn nhận lệnh (10p): còn ${countdownText}`
                          : isAcked
                            ? 'Thời hạn xử lý lệnh: tối đa 45 phút'
                            : 'Hạn nhận lệnh: 10 phút (gửi lại lệnh mới để chạy đếm ngược)'}
                      </span>
                    </div>

                    <div className="fm-field-route-summary">
                      <div>
                        Khu vực: <strong>{activeSession.zoneName}</strong> ({activeSession.waypoints.length} điểm bay)
                      </div>
                      {activeSession.waypoints.length > 0 && (
                        <div>
                          Độ cao lộ trình:{' '}
                          <strong>
                            {Math.min(...activeSession.waypoints.map((w) => w.altitudeM))}m –{' '}
                            {Math.max(...activeSession.waypoints.map((w) => w.altitudeM))}m
                          </strong>{' '}
                          (kiểm tra dây điện / vật cản)
                        </div>
                      )}
                      {activeSession.backendStatus === 'QUEUED' && (
                        <div style={{ color: '#b45309', fontWeight: 600 }}>
                          Lưu ý: Thiết bị UAV chưa bật trực trạm (--uav-standby).
                        </div>
                      )}
                    </div>

                    {canFieldApprove && (
                      <div className="fm-field-approval-actions">
                        {!isAcked ? (
                          <button
                            type="button"
                            className="fm-clean-btn btn-solid-blue"
                            onClick={() =>
                              dispatch(
                                acknowledgeUavMission({
                                  missionId: activeSession.missionId,
                                  operatorName: operatorDisplayName,
                                }),
                              )
                            }
                          >
                            <ClipboardCheck size={14} />
                            <span>Nhận lệnh &amp; Đi kiểm tra thực địa</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="fm-clean-btn btn-solid-green"
                            onClick={() =>
                              dispatch(
                                dispatchUavMission({
                                  missionId: activeSession.missionId,
                                  fieldConfirmed: true,
                                  requestedByRole: userRoles[0] || 'ROLE_OPERATOR',
                                }),
                              )
                            }
                          >
                            <ShieldCheck size={14} />
                            <span>Đã kiểm tra an toàn — Duyệt &amp; Bay ngay</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="fm-clean-btn btn-outline-danger"
                          onClick={() => {
                            setAbortReasonPreset(ABORT_REASON_PRESETS[0]);
                            setAbortReasonCustom('');
                            setEstimatedFixMinutes(15);
                            setShowAbortModal(true);
                          }}
                        >
                          <Ban size={14} />
                          <span>Hủy / Tạm hoãn (Sự cố)</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

            {/* Khung thông báo Hết hạn lệnh (Quá 10p không nhận hoặc quá 45p xử lý) */}
            {activeSession.status === 'EXPIRED' && (
              <div className="fm-expired-box">
                <div className="fm-expired-title">
                  <Clock size={15} />
                  <span>
                    {activeSession.expireReason === 'NO_ACK_10M'
                      ? canFieldApprove
                        ? 'Đã quá 10 phút bạn không nhận lệnh kiểm tra'
                        : 'Bên nông trại không nhận lệnh sau 10 phút'
                      : 'Lệnh xuất kích đã quá hạn 45 phút'}
                  </span>
                </div>
                <div className="fm-expired-detail">
                  {activeSession.abortReason ||
                    'Lệnh xuất kích đã tự động hết hiệu lực để tránh treo hệ thống.'}
                </div>
              </div>
            )}

            {/* Khung thông báo Tạm hoãn & Nút Đã giải quyết xong sự cố */}
            {activeSession.status === 'ABORTED' && (
              <div className="fm-aborted-box">
                <div className="fm-aborted-title">
                  <Ban size={15} />
                  <span>Chuyến bay đang tạm hoãn để khắc phục sự cố</span>
                </div>
                <div className="fm-aborted-detail">
                  <div>
                    <strong>Lý do:</strong>{' '}
                    {activeSession.abortReason || activeSession.errorReason || 'Trở ngại an toàn thực địa'}
                  </div>
                  {activeSession.estimatedFixMinutes && (
                    <div>
                      <strong>Dự kiến khắc phục:</strong> ~{activeSession.estimatedFixMinutes} phút
                    </div>
                  )}
                </div>
                {canFieldApprove ? (
                  <button
                    type="button"
                    className="fm-clean-btn btn-solid-green"
                    style={{ width: '100%', justifyContent: 'center', marginTop: '8px' }}
                    onClick={async () => {
                      await dispatch(
                        resolveUavMissionIssue({
                          missionId: activeSession.missionId,
                          operatorName: operatorDisplayName,
                        }),
                      );
                      dispatch(initFlightMonitorData());
                    }}
                  >
                    <Wrench size={14} />
                    <span>Đã giải quyết xong sự cố — Chờ lệnh xuất kích</span>
                  </button>
                ) : (
                  <div className="fm-aborted-wait-note">
                    Đang chờ người trực tại nông trại xử lý xong sự cố để mở lại lệnh bay.
                  </div>
                )}
              </div>
            )}

            {/* Nút phát lệnh chính theo vai trò: Hiện trường bay ngay vs Từ xa gửi chờ duyệt */}
            {activeSession.status !== 'ABORTED' &&
              activeSession.status !== 'FLYING' &&
              activeSession.status !== 'RETURNING' &&
              !((activeSession.backendStatus === 'DISPATCHED' ||
                activeSession.backendStatus === 'QUEUED') &&
                !activeSession.fieldConfirmed) && (
                <button
                  type="button"
                  className={`fm-clean-btn ${isFieldOperator ? 'btn-solid-green' : 'btn-solid-blue'}`}
                  style={{ width: '100%', marginTop: '10px', justifyContent: 'center' }}
                  onClick={() =>
                    dispatch(
                      dispatchUavMission({
                        missionId: activeSession.missionId,
                        fieldConfirmed: isFieldOperator,
                        requestedByRole: userRoles[0] || 'ROLE_ADMIN',
                      }),
                    )
                  }
                >
                  <Send size={14} />
                  <span>
                    {isFieldOperator
                      ? 'Cất cánh ngay (Tại hiện trường)'
                      : 'Gửi lệnh xuất kích (Chờ trạm duyệt)'}
                  </span>
                </button>
              )}

            {/* Nhật ký trực tiếp từng gói tin đang nhận khi máy bay đang bay (FLYING) */}
            {activeSession.status === 'FLYING' && liveUavPackets.length > 0 && (
              <div
                style={{
                  marginTop: '10px',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  fontSize: '12px',
                  color: '#166534',
                }}
              >
                <strong>
                  📡 Đã ghi nhận {liveUavPackets.length} gói tin (kèm năm-tháng-ngày giờ:phút:giây):
                </strong>
                <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  {liveUavPackets.map((pkt) => (
                    <div key={pkt.packetId} style={{ fontSize: '11.5px' }}>
                      • <strong>{pkt.stationCode}</strong> — {pkt.receivedAt}
                      {pkt.temperature !== null ? ` (${pkt.temperature.toFixed(1)}°C)` : ''}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Ngay khi máy bay chuyển sang BAY VỀ (RETURNING) hoặc COMPLETED -> Hiện bảng tổng hợp Excel để bấm tải ngay */}
            {(activeSession.status === 'RETURNING' || activeSession.status === 'COMPLETED') &&
              (activeSession.completedWaypoints > 0 ||
                activeSession.progressPercent > 0 ||
                liveUavPackets.length > 0 ||
                aggregatedFlightRows.length > 0) && (
              <div className="fm-completed-export-box">
                <div className="fm-completed-title">
                  {activeSession.status === 'RETURNING'
                    ? `✈ Máy bay đang bay về trạm — Đã tổng hợp xong ${
                        aggregatedFlightRows.length || liveUavPackets.length || activeSession.packetsCollected
                      } gói tin ra Excel!`
                    : `✓ Chuyến bay hoàn tất — Bản tổng hợp ${
                        aggregatedFlightRows.length || liveUavPackets.length || activeSession.packetsCollected
                      } gói tin Excel đã sẵn sàng:`}
                </div>
                {(aggregatedFlightRows.length > 0 || liveUavPackets.length > 0) && (
                  <div
                    style={{
                      fontSize: '11.5px',
                      color: '#0f172a',
                      background: '#ffffff',
                      border: '1px solid #bbf7d0',
                      borderRadius: '6px',
                      padding: '6px 8px',
                      marginBottom: '8px',
                      maxHeight: '115px',
                      overflowY: 'auto',
                    }}
                  >
                    {aggregatedFlightRows.length > 0
                      ? aggregatedFlightRows.map((row, idx) => (
                          <div key={row.id} style={{ padding: '2px 0' }}>
                            {idx + 1}. <strong>{row.sourceCode}</strong> — {row.timestamp}
                            {typeof row.rawValues?.temperature === 'number'
                              ? ` • ${Number(row.rawValues.temperature).toFixed(1)}°C`
                              : ''}
                          </div>
                        ))
                      : liveUavPackets.map((pkt, idx) => (
                          <div key={pkt.packetId} style={{ padding: '2px 0' }}>
                            {idx + 1}. <strong>{pkt.stationCode}</strong> — {pkt.receivedAt}
                            {pkt.temperature !== null ? ` • ${pkt.temperature.toFixed(1)}°C` : ''}
                          </div>
                        ))}
                  </div>
                )}
                <button
                  type="button"
                  className="fm-clean-btn btn-solid-green"
                  disabled={downloadingExcel}
                  onClick={handleDownloadCompletedFlightExcel}
                >
                  <Download size={14} />
                  <span>
                    {downloadingExcel
                      ? 'Đang tạo file Excel...'
                      : `Tải Excel tổng hợp ${activeSession.uavId} (.xls)`}
                  </span>
                </button>
                {onNavigateExportReview && (
                  <button
                    type="button"
                    className="fm-clean-btn btn-outline-slate"
                    style={{ width: '100%' }}
                    onClick={() => onNavigateExportReview(activeSession.uavId)}
                  >
                    <ExternalLink size={14} />
                    <span>Xem chi tiết bên trang Xuất Excel</span>
                  </button>
                )}
              </div>
            )}

            <div className="fm-hint-text" style={{ marginTop: '10px' }}>
              Ghi nhận trạng thái thủ công khi mất sóng hiện trường (F16):
            </div>
            <div className="fm-status-btn-row">
              <button
                type="button"
                className={`fm-state-btn ${activeSession.status === 'FLYING' ? 'active-fly' : ''}`}
                onClick={() =>
                  dispatch(
                    changeUavFlightStatus({
                      missionId: activeSession.missionId,
                      newStatus: 'FLYING',
                    }),
                  )
                }
              >
                <Plane size={14} /> Đang bay
              </button>

              <button
                type="button"
                className={`fm-state-btn ${activeSession.status === 'RETURNING' ? 'active-rth' : ''}`}
                onClick={() =>
                  dispatch(
                    changeUavFlightStatus({
                      missionId: activeSession.missionId,
                      newStatus: 'RETURNING',
                    }),
                  )
                }
              >
                <Home size={14} /> Về trạm
              </button>

              <button
                type="button"
                className={`fm-state-btn ${
                  activeSession.status === 'COLLECTION_ERROR' ? 'active-err' : ''
                }`}
                onClick={() =>
                  dispatch(
                    changeUavFlightStatus({
                      missionId: activeSession.missionId,
                      newStatus: 'COLLECTION_ERROR',
                    }),
                  )
                }
              >
                <AlertTriangle size={14} /> Báo lỗi
              </button>
            </div>
          </div>

          {/* Dung lượng Pin thực tế từ Telemetry */}
          <div className="fm-section-box">
            <div className="fm-box-header-inline">
              <span className="fm-box-label">
                <Battery size={14} /> Dung lượng Pin (Telemetry)
              </span>
              <strong className={`fm-bat-big ${getBatteryClass(roundedBat)}`}>
                {roundedBat}%
              </strong>
            </div>

            <div className="fm-bar-track">
              <div
                className={`fm-bar-fill ${getBatteryClass(roundedBat)}`}
                style={{ width: `${roundedBat}%` }}
              />
            </div>

            <div className="fm-hint-text">
              Dưới 20% khi đang bay, UAV tự động kích hoạt chế độ quay về trạm (RTH).
            </div>
          </div>

          {/* Tiến độ & 3 thông số cốt lõi */}
          <div className="fm-section-box">
            <div className="fm-box-header-inline">
              <span className="fm-box-label">Tiến độ điểm bay</span>
              <strong>
                {activeSession.completedWaypoints}/{activeSession.totalWaypoints} điểm (
                {activeSession.progressPercent}%)
              </strong>
            </div>
            <div className="fm-bar-track">
              <div
                className="fm-bar-fill progress-blue"
                style={{ width: `${activeSession.progressPercent}%` }}
              />
            </div>

            <div className="fm-mini-metrics">
              <div>
                <span>Độ cao</span>
                <strong>{activeSession.altitudeM} m</strong>
              </div>
              <div>
                <span>Tốc độ</span>
                <strong>{activeSession.speedMs} m/s</strong>
              </div>
              <div>
                <span>Vị trí</span>
                <strong>
                  {activeSession.latitude.toFixed(4)}, {activeSession.longitude.toFixed(4)}
                </strong>
              </div>
            </div>
          </div>
        </aside>

        {/* Cột phải: Bản đồ trực tiếp */}
        <section className="fm-clean-card fm-map-section">
          <div className="fm-card-title-row">
            <div>
              <h3>
                Bản đồ Đường bay Trực tiếp —{' '}
                {(zoneBounds[activeSession.zoneId] ?? ZONE_GEOFENCE_BOUNDS[activeSession.zoneId])?.label ?? activeSession.zoneName}
              </h3>
              <p>
                {(() => {
                  const inRange = getSensorsInUavRange(
                    activeSession.latitude,
                    activeSession.longitude,
                    activeSession.zoneId,
                    SENSOR_COLLECTION_RADIUS_M,
                  );
                  if (inRange.length > 0 && (activeSession.status === 'FLYING' || activeSession.status === 'RETURNING')) {
                    return `Đang trong vùng thu (${SENSOR_COLLECTION_RADIUS_M}m): ${inRange.map((s) => s.code).join(', ')} — UAV đang nhận gói tin mới`;
                  }
                  const cov = analyzeRouteSensorCoverage(
                    activeSession.waypoints,
                    activeSession.zoneId,
                    SENSOR_COLLECTION_RADIUS_M,
                  );
                  if (!cov.allCovered && activeSession.waypoints.length >= 2) {
                    return `⚠ Cảnh báo: Đường bay bỏ sót ${cov.missedSensors.length}/${cov.totalSensors} vòng cảm biến (${SENSOR_COLLECTION_RADIUS_M}m) — Có nguy cơ mất gói tin`;
                  }
                  return `UAV chỉ thu được gói tin mới khi bay vào vòng tròn ${SENSOR_COLLECTION_RADIUS_M}m quanh cảm biến`;
                })()}
              </p>
            </div>
            <span className={`fm-mini-status ${activeStatusCfg.badgeClass}`}>
              ● {activeStatusCfg.label}
            </span>
          </div>

          <div className="fm-clean-map-box">
            <MapContainer
              key={`${activeSession.uavId}-${activeSession.missionId}`}
              ref={monitorMapRef}
              center={[activeSession.latitude, activeSession.longitude]}
              zoom={15}
              scrollWheelZoom={true}
              style={{ height: '100%', width: '100%' }}
            >
              <SmartMapTileLayers />

              <FitSessionRouteBounds
                uavId={activeSession.uavId}
                zoneId={activeSession.zoneId}
                waypoints={activeSession.waypoints}
              />

              {Object.entries(zoneBounds).map(([idStr, zBox]) => {
                const zNum = Number(idStr);
                const isActive = zNum === activeSession.zoneId;
                const zoneColor = zNum === 1 ? '#10b981' : zNum === 2 ? '#0ea5e9' : '#f59e0b';
                return (
                  <Rectangle
                    key={zNum}
                    bounds={[
                      [zBox.minLat, zBox.minLng],
                      [zBox.maxLat, zBox.maxLng],
                    ]}
                    pathOptions={{
                      color: zoneColor,
                      weight: isActive ? 2.5 : 1.5,
                      dashArray: '6 5',
                      fillColor: zoneColor,
                      fillOpacity: isActive ? 0.12 : 0.04,
                    }}
                  >
                    <Popup>
                      <strong>Khung bay an toàn — {zBox.code}</strong>
                      <div>{zBox.label}</div>
                    </Popup>
                  </Rectangle>
                );
              })}

              {Object.entries(IOT_VALLEY_SENSOR_COORDS).map(([code, coord]) => {
                const zoneColor = coord.zoneId === 1 ? '#10b981' : coord.zoneId === 2 ? '#0ea5e9' : '#f59e0b';
                const isActiveSensorZone = coord.zoneId === activeSession.zoneId;
                const isPulsing = Boolean(pulsingStations[toStationCode(code)]);
                const distFromUav = isActiveSensorZone
                  ? haversineMeters(activeSession.latitude, activeSession.longitude, coord.lat, coord.lng)
                  : Infinity;
                const uavInCircle =
                  isActiveSensorZone &&
                  (activeSession.status === 'FLYING' || activeSession.status === 'RETURNING') &&
                  distFromUav <= SENSOR_COLLECTION_RADIUS_M;
                const routeCov = isActiveSensorZone
                  ? analyzeRouteSensorCoverage(
                      activeSession.waypoints,
                      activeSession.zoneId,
                      SENSOR_COLLECTION_RADIUS_M,
                    ).byCode[code]
                  : undefined;
                const isMissedByRoute = Boolean(
                  isActiveSensorZone && activeSession.waypoints.length >= 2 && routeCov && !routeCov.isCovered,
                );
                const circleColor = uavInCircle
                  ? '#10b981'
                  : isMissedByRoute
                    ? '#ef4444'
                    : isActiveSensorZone
                      ? zoneColor
                      : '#94a3b8';

                return (
                  <Fragment key={code}>
                    <Circle
                      center={[coord.lat, coord.lng]}
                      radius={SENSOR_COLLECTION_RADIUS_M}
                      interactive={false}
                      pathOptions={{
                        color: circleColor,
                        weight: uavInCircle ? 2.5 : isActiveSensorZone ? 1.5 : 1,
                        opacity: isActiveSensorZone ? 0.85 : 0.25,
                        dashArray: uavInCircle ? undefined : '5 4',
                        fillColor: circleColor,
                        fillOpacity: uavInCircle ? 0.22 : isMissedByRoute ? 0.14 : isActiveSensorZone ? 0.08 : 0.03,
                      }}
                    />
                    <CircleMarker
                      center={[coord.lat, coord.lng]}
                      radius={isPulsing ? 9 : isActiveSensorZone ? 5.5 : 4.5}
                      pathOptions={{
                        color: isPulsing ? '#fef08a' : '#ffffff',
                        weight: isPulsing ? 3 : 1.5,
                        fillColor: isPulsing ? '#f59e0b' : isMissedByRoute ? '#ef4444' : zoneColor,
                        fillOpacity: isPulsing ? 1 : isActiveSensorZone ? 0.95 : 0.75,
                      }}
                    >
                      <Tooltip direction="top" offset={[0, -5]}>
                        <span>
                          <strong>{code}</strong> · Vùng thu {SENSOR_COLLECTION_RADIUS_M}m
                          {uavInCircle
                            ? ' — ✓ UAV đang trong vùng thu'
                            : isMissedByRoute
                              ? ` — ⚠ Ngoài đường bay (cách ${routeCov?.minDistanceM}m)`
                              : ''}
                        </span>
                      </Tooltip>
                    </CircleMarker>
                  </Fragment>
                );
              })}

              {flyingEnvelopes.map((env) => (
                <FlyingEnvelopeMarker key={env.id} item={env} />
              ))}

              {routePositions.length > 1 && (
                <Polyline
                  positions={routePositions}
                  pathOptions={{
                    color: activeStatusCfg.color,
                    weight: 4,
                    dashArray: activeSession.status === 'RETURNING' ? '8, 8' : undefined,
                  }}
                />
              )}

              {activeSession.waypoints.map((wp) => (
                <Marker
                  key={wp.order}
                  position={[wp.latitude, wp.longitude]}
                  icon={getWaypointNodeIcon(wp.order, wp.visitState)}
                >
                  <Popup>
                    <strong>{wp.label}</strong>
                    <div>Độ cao: {wp.altitudeM}m • Tốc độ: {wp.targetSpeedMs}m/s</div>
                  </Popup>
                </Marker>
              ))}

              <SmoothUavMarker
                key={activeSession.uavId}
                latitude={activeSession.latitude}
                longitude={activeSession.longitude}
                status={activeSession.status}
                headingDeg={activeSession.headingDeg}
                uavId={activeSession.uavId}
                uavName={activeSession.uavName}
                batteryPercent={roundedBat}
                statusLabel={activeStatusCfg.label}
              />
            </MapContainer>

            {/* Nút quay nhanh về vùng trang trại & UAV đang giám sát */}
            <button
              type="button"
              className="fm-recenter-btn"
              onClick={() => {
                const map = monitorMapRef.current;
                if (!map) return;
                const zBox =
                  zoneBounds[activeSession.zoneId] ??
                  ZONE_GEOFENCE_BOUNDS[activeSession.zoneId] ??
                  ZONE_GEOFENCE_BOUNDS[1];
                const bounds = L.latLngBounds([
                  [zBox.minLat, zBox.minLng],
                  [zBox.maxLat, zBox.maxLng],
                ]);
                activeSession.waypoints.forEach((w) =>
                  bounds.extend([w.latitude, w.longitude]),
                );
                bounds.extend([activeSession.latitude, activeSession.longitude]);
                map.flyToBounds(bounds, { padding: [36, 36], maxZoom: 16, duration: 0.9 });
              }}
              title={`Quay về vị trí ${activeSession.uavId} & ${activeSession.zoneName}`}
            >
              <LocateFixed size={16} />
              <span>Về trang trại</span>
            </button>
          </div>
        </section>
      </div>

      {/* 3. KHU VỰC GHI CHÚ NHIỆM VỤ (NOTE MISSION - F16): GỌN 2 CỘT CẠNH NHAU */}
      <div className="fm-clean-notes-grid">
        {/* Nửa trái: Viết ghi chú mới */}
        <section className="fm-clean-card">
          <div className="fm-card-title-row">
            <div>
              <h3>
                {editingNoteId !== null
                  ? `Sửa Ghi chú #${editingNoteId}`
                  : `Thêm Ghi chú Chuyến bay (${activeSession.uavId})`}
              </h3>
              <p>Ghi lại sự cố thời tiết, sâu bệnh hoặc tín hiệu tại điểm đang bay</p>
            </div>
            {editingNoteId !== null && (
              <button
                type="button"
                className="fm-clean-btn btn-outline-slate"
                onClick={handleCancelEditNote}
              >
                Hủy sửa
              </button>
            )}
          </div>

          <div className="fm-quick-chips">
            <span className="fm-chip-title">
              <Sparkles size={13} /> Điền nhanh:
            </span>
            {QUICK_NOTE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="fm-quick-chip-btn"
                onClick={() => handleApplyQuickTemplate(tpl)}
              >
                {tpl.label}
              </button>
            ))}
          </div>

          <form className="fm-simple-form" onSubmit={handleSubmitNoteForm}>
            <div className="fm-simple-row">
              <div className="fm-field" style={{ flex: 1 }}>
                <label htmlFor="fm-title">Tiêu đề ghi chú</label>
                <input
                  id="fm-title"
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="VD: Phát hiện khô hạn cục bộ tại điểm #2..."
                />
              </div>

              <div className="fm-field" style={{ width: 150 }}>
                <label htmlFor="fm-prio">Mức ưu tiên</label>
                <select
                  id="fm-prio"
                  value={notePriority}
                  onChange={(e) => setNotePriority(e.target.value as MissionNotePriority)}
                >
                  {(Object.keys(MISSION_NOTE_PRIORITY_LABELS) as MissionNotePriority[]).map(
                    (p) => (
                      <option key={p} value={p}>
                        {MISSION_NOTE_PRIORITY_LABELS[p].label}
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>

            <div className="fm-field">
              <label htmlFor="fm-content">Nội dung chi tiết</label>
              <textarea
                id="fm-content"
                rows={3}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Nhập mô tả tình trạng thực địa hoặc bấm nút Điền nhanh ở trên..."
              />
            </div>

            {formError && <div className="fm-clean-error">{formError}</div>}

            <button type="submit" className="fm-clean-btn btn-solid-blue">
              {editingNoteId !== null ? <Pencil size={15} /> : <Plus size={16} />}
              <span>{editingNoteId !== null ? 'Cập nhật ghi chú' : 'Lưu ghi chú'}</span>
            </button>
          </form>
        </section>

        {/* Nửa phải: Danh sách ghi chú */}
        <section className="fm-clean-card">
          <div className="fm-card-title-row">
            <div>
              <h3>Nhật ký Ghi chú ({visibleNotes.length})</h3>
              <p>
                {showAllUavNotes
                  ? 'Đang hiển thị ghi chú của tất cả UAV'
                  : `Đang lọc ghi chú của ${activeSession.uavId}`}
              </p>
            </div>

            <button
              type="button"
              className="fm-clean-btn btn-outline-slate"
              onClick={() => setShowAllUavNotes((v) => !v)}
            >
              {showAllUavNotes ? `Chỉ xem ${activeSession.uavId}` : `Xem tất cả (${allNotes.length})`}
            </button>
          </div>

          <div className="fm-clean-note-list">
            {visibleNotes.length === 0 ? (
              <div className="fm-clean-empty">
                Chưa có ghi chú nào cho {activeSession.uavId}. Bạn hãy bấm thử một nút{' '}
                <strong>Điền nhanh</strong> bên trái rồi nhấn <strong>Lưu ghi chú</strong>!
              </div>
            ) : (
              visibleNotes.map((note) => {
                const prioInfo =
                  MISSION_NOTE_PRIORITY_LABELS[note.priority] ??
                  MISSION_NOTE_PRIORITY_LABELS.NORMAL;
                return (
                  <article key={note.id} className="fm-clean-note-item">
                    <div className="fm-clean-note-head">
                      <div className="fm-clean-note-badges">
                        <span className="fm-code-tag">{note.uavId}</span>
                        <span className={`fm-prio-pill ${prioInfo.badgeClass}`}>
                          {prioInfo.label}
                        </span>
                        <span className="fm-wp-meta">Điểm #{note.waypointOrder}</span>
                        <span className="fm-wp-meta">• {formatNoteDateTime(note.createdAt)}</span>
                      </div>

                      <div className="fm-clean-note-btns">
                        <button
                          type="button"
                          onClick={() => handleStartEditNote(note)}
                          title="Sửa ghi chú"
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => dispatch(removeManualMissionNote(note.id))}
                          title="Xóa ghi chú"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <h4>{note.title}</h4>
                    <p>{note.content}</p>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>
      {/* MODAL NHẬP LÝ DO TẠM HOÃN / HỦY CHUYẾN BAY TẠI TRẠM */}
      {showAbortModal && activeSession && (
        <div className="fm-modal-backdrop" onClick={() => !submittingAbort && setShowAbortModal(false)}>
          <div className="fm-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="fm-modal-head">
              <div>
                <h3>Tạm hoãn xuất kích — Báo cáo sự cố thực địa</h3>
                <p>
                  Nhiệm vụ: <strong>{activeSession.missionName}</strong> ({activeSession.uavId})
                </p>
              </div>
              <button
                type="button"
                className="fm-modal-close"
                onClick={() => !submittingAbort && setShowAbortModal(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="fm-modal-body">
              <label className="fm-modal-label">Chọn nhanh nguyên nhân thực địa:</label>
              <div className="fm-abort-presets">
                {ABORT_REASON_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`fm-abort-preset-btn ${abortReasonPreset === preset ? 'active' : ''}`}
                    onClick={() => setAbortReasonPreset(preset)}
                  >
                    {preset}
                  </button>
                ))}
                <button
                  type="button"
                  className={`fm-abort-preset-btn ${abortReasonPreset === 'OTHER' ? 'active' : ''}`}
                  onClick={() => setAbortReasonPreset('OTHER')}
                >
                  Lý do khác (tự nhập bên dưới)
                </button>
              </div>

              <label className="fm-modal-label" style={{ marginTop: '12px' }}>
                Chi tiết sự cố {abortReasonPreset === 'OTHER' ? '(bắt buộc)' : '(tùy chọn bổ sung)'}:
              </label>
              <textarea
                rows={2}
                className="fm-modal-textarea"
                placeholder="Ví dụ: Phát hiện dây điện sà thấp gần Waypoint #2, đang nhờ kỹ thuật nâng cao hoặc đổi lộ trình..."
                value={abortReasonCustom}
                onChange={(e) => setAbortReasonCustom(e.target.value)}
              />

              <label className="fm-modal-label" style={{ marginTop: '12px' }}>
                Thời gian dự kiến khắc phục:
              </label>
              <div className="fm-fix-time-pills">
                {[15, 30, 60, 120].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    className={`fm-fix-pill ${estimatedFixMinutes === mins ? 'active' : ''}`}
                    onClick={() => setEstimatedFixMinutes(mins)}
                  >
                    {mins} phút
                  </button>
                ))}
              </div>
            </div>

            <div className="fm-modal-foot">
              <button
                type="button"
                className="fm-clean-btn btn-outline-slate"
                disabled={submittingAbort}
                onClick={() => setShowAbortModal(false)}
              >
                Đóng
              </button>
              <button
                type="button"
                className="fm-clean-btn btn-solid-danger"
                disabled={submittingAbort || (abortReasonPreset === 'OTHER' && !abortReasonCustom.trim())}
                onClick={async () => {
                  const reasonText =
                    abortReasonPreset === 'OTHER'
                      ? abortReasonCustom.trim()
                      : abortReasonCustom.trim()
                        ? `${abortReasonPreset} — ${abortReasonCustom.trim()}`
                        : abortReasonPreset;
                  setSubmittingAbort(true);
                  try {
                    const result = await dispatch(
                      abortUavMission({
                        missionId: activeSession.missionId,
                        reason: reasonText,
                        estimatedFixMinutes,
                        operatorName: operatorDisplayName,
                      }),
                    );
                    if (abortUavMission.fulfilled.match(result)) {
                      dispatch(initFlightMonitorData());
                      setShowAbortModal(false);
                    }
                  } finally {
                    setSubmittingAbort(false);
                  }
                }}
              >
                <Ban size={14} />
                <span>{submittingAbort ? 'Đang gửi báo cáo...' : 'Xác nhận tạm hoãn chuyến bay'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

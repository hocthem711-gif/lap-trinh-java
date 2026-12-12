import { Fragment, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  MapContainer,
  Polyline,
  Marker,
  Popup,
  Rectangle,
  Circle,
  CircleMarker,
  Tooltip,
  useMapEvents,
} from 'react-leaflet';
import SmartMapTileLayers from './SmartMapTileLayers';
import L from 'leaflet';
import {
  MousePointerClick,
  Undo2,
  Trash2,
  Maximize2,
  Route,
  Clock,
  Battery,
  MapPinPlus,
  ArrowUpFromLine,
  Gauge,
  AlertTriangle,
  Save,
  FileJson,
  X,
  Copy,
  MapPin,
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  CheckCircle2,
  Plane,
  LocateFixed,
  Scaling,
  ZoomIn,
  ZoomOut,
  Plus,
  Check,
  Move,
} from 'lucide-react';
import type { RootState, AppDispatch } from '../store';
import { apiRequest } from '../services/api';
import { loadStoredSessions } from '../services/flightMonitorService';
import { IOT_VALLEY_SENSOR_COORDS } from '../services/realtimeStream';
import {
  SENSOR_COLLECTION_RADIUS_M,
  analyzeRouteSensorCoverage,
} from '../services/sensorCoverage';
import { fetchUAVs } from '../store/slices/deviceSlice';
import {
  initFlightMonitorData,
  syncPlannedMissionToMonitor,
} from '../store/slices/flightMonitorSlice';
import {
  setMissionMetadata,
  loadPresetWaypoints,
  loadRouteForUav,
  addWaypoint,
  insertWaypointAfter,
  removeWaypoint,
  undoLastWaypoint,
  updateWaypoint,
  selectWaypoint,
  clearWaypoints,
  setDrawingMode,
  setDefaultAltitude,
  setDefaultSpeed,
  setAllAltitude,
  setAllSpeed,
  updateZoneBounds,
  scaleZoneBounds,
  resetZoneBounds,
  fetchZoneBoundsFromBackend,
  saveZoneBoundsToBackend,
  selectWaypoints,
  selectTelemetry,
  selectIsDrawingMode,
  selectSelectedWaypointId,
  selectHasOutOfBoundsWaypoints,
  selectMissionPayload,
  selectZoneBounds,
  WaypointType,
  ZONE_GEOFENCE_BOUNDS,
  PRESET_DEMO_WAYPOINTS,
  type ZoneGeofenceBound,
} from '../store/slices/waypointSlice';
import {
  saveMissionRoute,
  setStatus,
  abortMission,
  completeMission,
  MissionStatus,
} from '../store/slices/missionSlice';
import 'leaflet/dist/leaflet.css';
import './FlightPathPlanner.css';

/**
 * FlightPathPlanner — Giao diện Vẽ Waypoints Đường bay UAV trên Bản đồ
 * Task: LTJ-19 - Sprint 4
 * Author: Quatrungvoon (Nguyễn Trường An)
 *
 * Chức năng:
 * 1. Click trên Map thêm Waypoint → Polyline nối lộ trình bay
 * 2. Nạp lộ trình bay mẫu (Preset Demo) khớp kịch bản kiểm thử Khu A
 * 3. Drag & drop Marker chỉnh tọa độ GPS + chỉnh từng điểm (Cao độ, Tốc độ, Loại điểm)
 * 4. Tính toán khoảng cách 3D (Haversine), thời gian bay, pin tiêu hao
 * 5. Geofence validation (cảnh báo nếu điểm ra ngoài ranh giới Farm)
 * 6. Quản lý trạng thái Mission (Start / Pause / RTH Abort) & Export JSON payload (LTJ-17)
 */

// ==================== Map Center & Sub-Zone Areas (SmartFarm Đà Lạt) ====================
const MAP_CENTER: [number, number] = [11.9378, 108.4652];
const MAP_ZOOM = 15;

const ZONE_FLIGHT_META: Record<
  number,
  {
    name: string;
    color: string;
    presetWaypoints: Array<{
      latitude: number;
      longitude: number;
      altitude: number;
      speed: number;
      type: WaypointType;
    }>;
  }
> = {
  1: {
    name: 'Zone A1 — Khu Vực 1 - Đà Lạt (Lâm Đồng)',
    color: '#10b981',
    presetWaypoints: [
      { latitude: 11.9389, longitude: 108.4654, altitude: 30, speed: 8, type: WaypointType.TAKEOFF },
      { latitude: 11.9402, longitude: 108.4658, altitude: 50, speed: 10, type: WaypointType.NORMAL },
      { latitude: 11.9401, longitude: 108.4676, altitude: 50, speed: 8, type: WaypointType.HOVER },
      { latitude: 11.9390, longitude: 108.4672, altitude: 20, speed: 5, type: WaypointType.LANDING },
    ],
  },
  2: {
    name: 'Zone B1 — Khu Vực 2 - Đồng Nai (Đông Nam Bộ)',
    color: '#0ea5e9',
    presetWaypoints: [
      { latitude: 10.9334, longitude: 107.2319, altitude: 35, speed: 9, type: WaypointType.TAKEOFF },
      { latitude: 10.9376, longitude: 107.2319, altitude: 50, speed: 9.5, type: WaypointType.NORMAL },
      { latitude: 10.9376, longitude: 107.2328, altitude: 50, speed: 9, type: WaypointType.HOVER },
      { latitude: 10.9334, longitude: 107.2328, altitude: 25, speed: 6, type: WaypointType.LANDING },
    ],
  },
  3: {
    name: 'Zone C1 — Khu Vực 3 - Sơn La (Mộc Châu)',
    color: '#f59e0b',
    presetWaypoints: [
      { latitude: 20.8300, longitude: 104.6437, altitude: 30, speed: 7.5, type: WaypointType.TAKEOFF },
      { latitude: 20.8279, longitude: 104.6444, altitude: 45, speed: 8, type: WaypointType.NORMAL },
      { latitude: 20.8282, longitude: 104.6454, altitude: 50, speed: 8, type: WaypointType.HOVER },
      { latitude: 20.8302, longitude: 104.6448, altitude: 25, speed: 5, type: WaypointType.LANDING },
    ],
  },
};

type ZoneBoundsBox = Pick<ZoneGeofenceBound, 'minLat' | 'maxLat' | 'minLng' | 'maxLng'>;
type ZoneHandleKey = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'center';

const MIN_RESIZE_SPAN_DEG = 0.0005;

function toLeafletBounds(box: ZoneBoundsBox): [[number, number], [number, number]] {
  return [
    [box.minLat, box.minLng],
    [box.maxLat, box.maxLng],
  ];
}

function computeZoneDimensions(box: ZoneBoundsBox) {
  const midLatRad = (((box.minLat + box.maxLat) / 2) * Math.PI) / 180;
  const heightM = Math.max(0, (box.maxLat - box.minLat) * 111320);
  const widthM = Math.max(0, (box.maxLng - box.minLng) * 111320 * Math.cos(midLatRad));
  const areaHa = (widthM * heightM) / 10000;
  return {
    widthM: Math.round(widthM),
    heightM: Math.round(heightM),
    areaHa,
  };
}

const zoneHandleIconCache = new Map<string, L.DivIcon>();

function getZoneHandleIcon(key: ZoneHandleKey, color: string): L.DivIcon {
  const cacheKey = `${key}-${color}`;
  const cached = zoneHandleIconCache.get(cacheKey);
  if (cached) return cached;

  const isCorner = key === 'nw' || key === 'ne' || key === 'se' || key === 'sw';
  const isCenter = key === 'center';
  const cursorMap: Record<ZoneHandleKey, string> = {
    nw: 'nwse-resize',
    se: 'nwse-resize',
    ne: 'nesw-resize',
    sw: 'nesw-resize',
    n: 'ns-resize',
    s: 'ns-resize',
    e: 'ew-resize',
    w: 'ew-resize',
    center: 'move',
  };
  const size = isCenter ? 26 : isCorner ? 16 : 13;
  const html = isCenter
    ? `<div class="zone-handle zone-handle-center" style="border-color:${color};color:${color};cursor:${cursorMap[key]}" title="Kéo để di chuyển toàn bộ vùng bay">✥</div>`
    : `<div class="zone-handle ${isCorner ? 'zone-handle-corner' : 'zone-handle-edge'}" style="border-color:${color};cursor:${cursorMap[key]}" title="Kéo để mở rộng / thu nhỏ vùng bay"></div>`;

  const icon = L.divIcon({
    className: '',
    html,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
  zoneHandleIconCache.set(cacheKey, icon);
  return icon;
}

function applyZoneHandleDrag(
  base: ZoneBoundsBox,
  handle: ZoneHandleKey,
  lat: number,
  lng: number,
): ZoneBoundsBox {
  let { minLat, maxLat, minLng, maxLng } = base;
  if (handle === 'center') {
    const halfLat = (maxLat - minLat) / 2;
    const halfLng = (maxLng - minLng) / 2;
    return {
      minLat: lat - halfLat,
      maxLat: lat + halfLat,
      minLng: lng - halfLng,
      maxLng: lng + halfLng,
    };
  }
  if (handle.includes('n')) {
    maxLat = Math.max(lat, minLat + MIN_RESIZE_SPAN_DEG);
  }
  if (handle.includes('s')) {
    minLat = Math.min(lat, maxLat - MIN_RESIZE_SPAN_DEG);
  }
  if (handle.includes('e')) {
    maxLng = Math.max(lng, minLng + MIN_RESIZE_SPAN_DEG);
  }
  if (handle.includes('w')) {
    minLng = Math.min(lng, maxLng - MIN_RESIZE_SPAN_DEG);
  }
  return { minLat, maxLat, minLng, maxLng };
}

const WAYPOINT_TYPE_LABELS: Record<WaypointType, string> = {
  TAKEOFF: '🛫 Cất cánh (TAKEOFF)',
  NORMAL: '✈️ Bay thường (NORMAL)',
  HOVER: '🚁 Bay treo (HOVER)',
  LANDING: '🛬 Hạ cánh (LANDING)',
  RETURN_HOME: '🏠 Quay về (RTH)',
};

const MISSION_STATUS_LABELS: Record<MissionStatus, string> = {
  STANDBY: 'Chờ lệnh',
  PLANNING: 'Đã lập kế hoạch',
  ACTIVE: 'Đang bay',
  PAUSED: 'Tạm dừng',
  COMPLETED: 'Hoàn thành',
  ABORTED: 'Khẩn cấp (RTH)',
};

function inferWaypointType(label: string, idx: number, total: number): WaypointType {
  const upper = label.toUpperCase();
  if (upper.includes('TAKEOFF')) return WaypointType.TAKEOFF;
  if (upper.includes('HOVER')) return WaypointType.HOVER;
  if (upper.includes('RETURN_HOME') || upper.includes('RTH')) return WaypointType.RETURN_HOME;
  if (upper.includes('LANDING')) return WaypointType.LANDING;
  if (upper.includes('NORMAL')) return WaypointType.NORMAL;
  if (idx === 0) return WaypointType.TAKEOFF;
  if (idx === total - 1) return WaypointType.LANDING;
  return WaypointType.NORMAL;
}

// ==================== Custom Marker Icon (Cached) ====================
const waypointIconCache = new Map<string, L.DivIcon>();

function createWaypointIcon(order: number, isSelected: boolean, isOutOfBounds: boolean): L.DivIcon {
  const key = `${order}-${isSelected ? 1 : 0}-${isOutOfBounds ? 1 : 0}`;
  const cached = waypointIconCache.get(key);
  if (cached) return cached;

  let extraClass = '';
  if (isOutOfBounds) extraClass = ' out-of-bounds';
  else if (isSelected) extraClass = ' selected';

  const icon = L.divIcon({
    className: '',
    html: `<div class="wp-marker-icon${extraClass}">${order}</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
  waypointIconCache.set(key, icon);
  return icon;
}

// ==================== Map Click Handler Sub-component ====================
function MapClickHandler() {
  const dispatch = useDispatch();
  const isDrawing = useSelector(selectIsDrawingMode);

  useMapEvents({
    click(e) {
      if (isDrawing) {
        dispatch(addWaypoint({
          latitude: e.latlng.lat,
          longitude: e.latlng.lng,
        }));
      }
    },
  });

  return null;
}

// ==================== Main Component ====================
export default function FlightPathPlanner() {
  const dispatch = useDispatch<AppDispatch>();
  const waypoints = useSelector(selectWaypoints);
  const telemetry = useSelector(selectTelemetry);
  const isDrawing = useSelector(selectIsDrawingMode);
  const selectedId = useSelector(selectSelectedWaypointId);
  const hasOOB = useSelector(selectHasOutOfBoundsWaypoints);
  const missionPayload = useSelector(selectMissionPayload);
  const defaultAltitude = useSelector((state: RootState) => state.waypoint.defaultAltitude);
  const defaultSpeed = useSelector((state: RootState) => state.waypoint.defaultSpeed);
  const missionName = useSelector((state: RootState) => state.waypoint.missionName);
  const uavId = useSelector((state: RootState) => state.waypoint.uavId);
  const zoneId = useSelector((state: RootState) => state.waypoint.zoneId);
  const zoneBounds = useSelector(selectZoneBounds);
  const missionStatus = useSelector((state: RootState) => state.mission.status);
  const deviceUavs = useSelector((state: RootState) => state.device.uavs);
  const monitorSessions = useSelector((state: RootState) => state.flightMonitor.sessions);

  const getZoneBoundBox = useCallback(
    (zId: number): ZoneGeofenceBound =>
      zoneBounds[zId] ?? ZONE_GEOFENCE_BOUNDS[zId] ?? ZONE_GEOFENCE_BOUNDS[1],
    [zoneBounds],
  );

  const uavOptions = useMemo(() => {
    const baseFleet = [
      { id: 'UAV-ALPHA-01', name: 'UAV Thu Thập Alpha 01', model: 'DJI Matrice 300 RTK' },
      { id: 'UAV-BETA-02', name: 'UAV Thu Thập Beta 02', model: 'DJI Agras T30' },
      { id: 'UAV-GAMMA-03', name: 'UAV Thu Thập Gamma 03', model: 'DJI Mavic 3 Multispectral' },
    ];
    if (deviceUavs.length > 0) {
      return deviceUavs.map((u) => ({ id: u.id, name: u.name, model: u.model }));
    }
    return baseFleet;
  }, [deviceUavs]);

  const loadUavCurrentRoute = useCallback(
    (rawTargetUavId: string, mapInstance: L.Map | null) => {
      const legacyAliasMap: Record<string, string> = {
        'UAV-001': 'UAV-ALPHA-01',
        'UAV-004': 'UAV-ALPHA-01',
        'UAV-002': 'UAV-BETA-02',
        'UAV-003': 'UAV-GAMMA-03',
      };
      const targetUavId = legacyAliasMap[rawTargetUavId.toUpperCase()] ?? rawTargetUavId;
      const hasStaleSession = monitorSessions.some(
        (s) =>
          s.uavId === 'UAV-004' ||
          s.zoneId > 3 ||
          (s.zoneId === 2 && s.latitude > 11.5) ||
          (s.zoneId === 3 && s.latitude < 15.0),
      );
      if (hasStaleSession) {
        dispatch(initFlightMonitorData());
      }
      const sessions =
        monitorSessions.length > 0 && !hasStaleSession
          ? monitorSessions
          : loadStoredSessions();
      const matched = sessions.find((s) => s.uavId === targetUavId);

      if (matched && matched.waypoints.length > 0) {
        const mappedWaypoints = matched.waypoints.map((wp, idx, arr) => ({
          latitude: wp.latitude,
          longitude: wp.longitude,
          altitude: wp.altitudeM,
          speed: wp.targetSpeedMs,
          type: inferWaypointType(wp.label, idx, arr.length),
        }));

        dispatch(
          loadRouteForUav({
            uavId: targetUavId,
            missionName: matched.missionName,
            zoneId: matched.zoneId,
            waypoints: mappedWaypoints,
          }),
        );

        const mappedStatus =
          matched.status === 'FLYING'
            ? MissionStatus.ACTIVE
            : matched.status === 'RETURNING'
              ? MissionStatus.ABORTED
              : matched.status === 'COMPLETED'
                ? MissionStatus.COMPLETED
                : MissionStatus.STANDBY;
        dispatch(setStatus(mappedStatus));

        if (mapInstance && mappedWaypoints.length >= 1) {
          const zBox = getZoneBoundBox(matched.zoneId);
          const bounds = L.latLngBounds(toLeafletBounds(zBox));
          mappedWaypoints.forEach((w) => bounds.extend([w.latitude, w.longitude]));
          mapInstance.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
        }
      } else {
        dispatch(
          loadRouteForUav({
            uavId: targetUavId,
            missionName: `Tuần tra định kỳ (${targetUavId})`,
            zoneId: 1,
            waypoints: [],
          }),
        );
        dispatch(setStatus(MissionStatus.STANDBY));
      }
    },
    [dispatch, monitorSessions, getZoneBoundBox],
  );

  useEffect(() => {
    if (deviceUavs.length === 0) {
      dispatch(fetchUAVs());
    }
    dispatch(fetchZoneBoundsFromBackend());
  }, [dispatch, deviceUavs.length]);

  const [showJsonModal, setShowJsonModal] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveTone, setSaveTone] = useState<'success' | 'warning' | 'error'>('success');
  const [saveBtnState, setSaveBtnState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [mapRef, setMapRef] = useState<L.Map | null>(null);
  const [isEditingZone, setIsEditingZone] = useState(false);
  const [draftZoneBounds, setDraftZoneBounds] = useState<ZoneBoundsBox | null>(null);
  const dragOriginBoundsRef = useRef<ZoneBoundsBox | null>(null);
  const [defaultAltDraft, setDefaultAltDraft] = useState<string | null>(null);
  const [defaultSpeedDraft, setDefaultSpeedDraft] = useState<string | null>(null);
  const [wpEditDraft, setWpEditDraft] = useState<{
    wpId: number;
    alt?: string;
    speed?: string;
  } | null>(null);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveBtnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didInitialRouteLoadRef = useRef(false);

  // Tự động nạp lộ trình bay hiện tại của UAV đang chọn ngay khi mở trang Lộ trình bay (nếu chưa có lộ trình đang soạn)
  useEffect(() => {
    if (!mapRef || didInitialRouteLoadRef.current) return;
    didInitialRouteLoadRef.current = true;
    if (!isDrawing && waypoints.length === 0) {
      loadUavCurrentRoute(uavId, mapRef);
    } else if (waypoints.length > 0) {
      const zBox = getZoneBoundBox(zoneId);
      const bounds = L.latLngBounds(toLeafletBounds(zBox));
      waypoints.forEach((w) => bounds.extend([w.latitude, w.longitude]));
      mapRef.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
    }
  }, [mapRef, isDrawing, uavId, zoneId, waypoints, loadUavCurrentRoute, getZoneBoundBox]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (saveBtnTimerRef.current) clearTimeout(saveBtnTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const commitDefaultAltitude = useCallback(() => {
    if (defaultAltDraft === null) return;
    const parsed = Number(defaultAltDraft);
    const clamped = Number.isFinite(parsed)
      ? Math.max(5, Math.min(500, parsed))
      : defaultAltitude;
    dispatch(setDefaultAltitude(clamped));
    setDefaultAltDraft(null);
  }, [defaultAltDraft, defaultAltitude, dispatch]);

  const commitDefaultSpeed = useCallback(() => {
    if (defaultSpeedDraft === null) return;
    const parsed = Number(defaultSpeedDraft);
    const clamped = Number.isFinite(parsed)
      ? Math.max(1, Math.min(30, parsed))
      : defaultSpeed;
    dispatch(setDefaultSpeed(clamped));
    setDefaultSpeedDraft(null);
  }, [defaultSpeedDraft, defaultSpeed, dispatch]);

  const commitWaypointAltitude = useCallback(
    (wpId: number, fallbackAlt: number) => {
      if (!wpEditDraft || wpEditDraft.wpId !== wpId || wpEditDraft.alt === undefined) return;
      const parsed = Number(wpEditDraft.alt);
      const clamped = Number.isFinite(parsed)
        ? Math.max(5, Math.min(500, parsed))
        : fallbackAlt;
      dispatch(updateWaypoint({ id: wpId, altitude: clamped }));
      setWpEditDraft((prev) =>
        prev && prev.wpId === wpId ? { ...prev, alt: undefined } : null,
      );
    },
    [wpEditDraft, dispatch],
  );

  const commitWaypointSpeed = useCallback(
    (wpId: number, fallbackSpeed: number) => {
      if (!wpEditDraft || wpEditDraft.wpId !== wpId || wpEditDraft.speed === undefined) return;
      const parsed = Number(wpEditDraft.speed);
      const clamped = Number.isFinite(parsed)
        ? Math.max(1, Math.min(30, parsed))
        : fallbackSpeed;
      dispatch(updateWaypoint({ id: wpId, speed: clamped }));
      setWpEditDraft((prev) =>
        prev && prev.wpId === wpId ? { ...prev, speed: undefined } : null,
      );
    },
    [wpEditDraft, dispatch],
  );

  // Polyline positions
  const polylinePositions: [number, number][] = useMemo(
    () => waypoints.map(wp => [wp.latitude, wp.longitude]),
    [waypoints],
  );

  const activeZoneLabel = zoneBounds[zoneId]?.code ?? ZONE_GEOFENCE_BOUNDS[zoneId]?.code ?? 'Zone A1';
  const activeZoneMeta = ZONE_FLIGHT_META[zoneId] ?? ZONE_FLIGHT_META[1];
  const activeZoneBound = draftZoneBounds ?? getZoneBoundBox(zoneId);
  const activeZoneDimensions = useMemo(
    () => computeZoneDimensions(activeZoneBound),
    [activeZoneBound],
  );
  const oobPointLabels = useMemo(
    () => waypoints.filter((w) => w.isOutOfBounds).map((w) => `#${w.order}`).join(', '),
    [waypoints],
  );
  const sensorCoverage = useMemo(
    () => analyzeRouteSensorCoverage(waypoints, zoneId, SENSOR_COLLECTION_RADIUS_M),
    [waypoints, zoneId],
  );
  const missedSensorSummary = useMemo(
    () =>
      sensorCoverage.missedSensors
        .map((s) => (Number.isFinite(s.minDistanceM) ? `${s.code} (cách ${s.minDistanceM}m)` : s.code))
        .join(', '),
    [sensorCoverage],
  );

  // Fit all waypoints & active flight zone frame in view
  const fitBounds = useCallback(() => {
    if (!mapRef) return;
    const zBox = getZoneBoundBox(zoneId);
    const bounds = L.latLngBounds(toLeafletBounds(zBox));
    waypoints.forEach((wp) => bounds.extend([wp.latitude, wp.longitude]));
    mapRef.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
  }, [mapRef, zoneId, waypoints, getZoneBoundBox]);

  // Quay nhanh bản đồ về vùng trang trại Đà Lạt đang theo dõi (kể cả khi chưa vẽ waypoint)
  const handleRecenterFarm = useCallback(() => {
    if (!mapRef) return;
    const zBox = getZoneBoundBox(zoneId);
    const bounds = L.latLngBounds(toLeafletBounds(zBox));
    waypoints.forEach((wp) => bounds.extend([wp.latitude, wp.longitude]));
    mapRef.flyToBounds(bounds, { padding: [45, 45], maxZoom: 16, duration: 0.9 });
  }, [mapRef, zoneId, waypoints, getZoneBoundBox]);

  const applyZonePresetToMap = useCallback(
    (targetZoneId: number) => {
      const zoneCfg = ZONE_FLIGHT_META[targetZoneId] ?? ZONE_FLIGHT_META[1];
      const zBox = getZoneBoundBox(targetZoneId);
      setDraftZoneBounds(null);
      dispatch(
        loadRouteForUav({
          uavId,
          missionName: `Tuần tra ${zoneCfg.name} (${uavId})`,
          zoneId: targetZoneId,
          waypoints: zoneCfg.presetWaypoints,
        }),
      );
      if (mapRef) {
        const bounds = L.latLngBounds(toLeafletBounds(zBox));
        mapRef.fitBounds(bounds, { padding: [45, 45], maxZoom: 16 });
      }
    },
    [dispatch, uavId, mapRef, getZoneBoundBox],
  );

  // Load Preset Demo Route theo đúng Zone đang chọn
  const handleLoadPreset = useCallback(() => {
    const zoneCfg = ZONE_FLIGHT_META[zoneId];
    if (zoneCfg) {
      applyZonePresetToMap(zoneId);
      return;
    }
    dispatch(loadPresetWaypoints());
    if (mapRef && PRESET_DEMO_WAYPOINTS.length > 0) {
      const bounds = L.latLngBounds(
        PRESET_DEMO_WAYPOINTS.map((wp) => [wp.latitude, wp.longitude] as [number, number]),
      );
      mapRef.fitBounds(bounds, { padding: [60, 60] });
    }
  }, [zoneId, applyZonePresetToMap, dispatch, mapRef]);

  const toggleDrawingMode = useCallback(() => {
    const next = !isDrawing;
    if (next) {
      setIsEditingZone(false);
      setDraftZoneBounds(null);
      mapRef?.closePopup();
    }
    dispatch(setDrawingMode(next));
  }, [dispatch, isDrawing, mapRef]);

  const toggleZoneEditingMode = useCallback(() => {
    setIsEditingZone((prev) => {
      const next = !prev;
      if (next) {
        if (isDrawing) dispatch(setDrawingMode(false));
        mapRef?.closePopup();
      } else {
        setDraftZoneBounds(null);
      }
      return next;
    });
  }, [dispatch, isDrawing, mapRef]);

  const zoneHandles = useMemo(() => {
    if (!isEditingZone) return [];
    const { minLat, maxLat, minLng, maxLng } = activeZoneBound;
    const midLat = (minLat + maxLat) / 2;
    const midLng = (minLng + maxLng) / 2;
    return [
      { key: 'nw' as ZoneHandleKey, pos: [maxLat, minLng] as [number, number] },
      { key: 'n' as ZoneHandleKey, pos: [maxLat, midLng] as [number, number] },
      { key: 'ne' as ZoneHandleKey, pos: [maxLat, maxLng] as [number, number] },
      { key: 'e' as ZoneHandleKey, pos: [midLat, maxLng] as [number, number] },
      { key: 'se' as ZoneHandleKey, pos: [minLat, maxLng] as [number, number] },
      { key: 's' as ZoneHandleKey, pos: [minLat, midLng] as [number, number] },
      { key: 'sw' as ZoneHandleKey, pos: [minLat, minLng] as [number, number] },
      { key: 'w' as ZoneHandleKey, pos: [midLat, minLng] as [number, number] },
      { key: 'center' as ZoneHandleKey, pos: [midLat, midLng] as [number, number] },
    ];
  }, [isEditingZone, activeZoneBound]);

  // Handle marker drag end
  const handleDragEnd = useCallback((waypointId: number, e: L.DragEndEvent) => {
    const marker = e.target;
    const pos = marker.getLatLng();
    dispatch(updateWaypoint({
      id: waypointId,
      latitude: pos.lat,
      longitude: pos.lng,
    }));
  }, [dispatch]);

  // Select waypoint in list and fly to it on map
  const handleSelectWaypoint = useCallback((wp: { id: number; latitude: number; longitude: number }) => {
    dispatch(selectWaypoint(wp.id));
    if (mapRef) {
      mapRef.flyTo([wp.latitude, wp.longitude], 16, { duration: 0.7 });
    }
  }, [dispatch, mapRef]);

  const pushRouteToFlightMonitor = useCallback(
    (resolvedName: string, backendMissionId?: number) => {
      if (waypoints.length < 2) return;
      const chosenUav = uavOptions.find((u) => u.id === uavId);
      dispatch(
        syncPlannedMissionToMonitor({
          uavId,
          uavName: chosenUav?.name,
          uavModel: chosenUav?.model,
          missionName: resolvedName,
          zoneId,
          totalDistanceM: telemetry.totalDistanceM,
          estimatedTimeSeconds: telemetry.estimatedTimeSeconds,
          backendMissionId,
          waypoints: waypoints.map((wp) => ({
            order: wp.order,
            latitude: wp.latitude,
            longitude: wp.longitude,
            altitude: wp.altitude,
            speed: wp.speed,
            type: wp.type,
          })),
        }),
      );
    },
    [dispatch, uavId, uavOptions, waypoints, zoneId, telemetry],
  );

  const showFeedbackBanner = useCallback(
    (msg: string, tone: 'success' | 'warning' | 'error' = 'success', durationMs = 5500) => {
      setSaveTone(tone);
      setSaveMessage(msg);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveMessage(null), durationMs);
    },
    [],
  );

  // Save mission (Hybrid: lưu tức thì Local/Redux + gửi POST /api/v1/missions lên Backend với timeout nhanh)
  const handleSaveMission = useCallback(async () => {
    if (waypoints.length < 2) {
      showFeedbackBanner(
        '⚠ Cần ít nhất 2 điểm Waypoint trên bản đồ để lưu lộ trình bay!',
        'error',
      );
      return;
    }
    if (hasOOB) {
      showFeedbackBanner(
        `⚠ Không thể lưu lộ trình: Điểm ${oobPointLabels} đang nằm ngoài khung bay an toàn của ${activeZoneLabel}! Hãy kéo điểm đỏ vào lại trong khung màu.`,
        'error',
      );
      return;
    }
    if (!sensorCoverage.allCovered) {
      showFeedbackBanner(
        `⚠ Lỗi lộ trình: Lộ trình hiện tại nếu bay sẽ bị mất gói tin! UAV phải bay vào tất cả ${sensorCoverage.totalSensors} vòng tròn cảm biến (${SENSOR_COLLECTION_RADIUS_M}m). Còn thiếu: ${missedSensorSummary}`,
        'error',
        7500,
      );
      return;
    }

    commitDefaultAltitude();
    commitDefaultSpeed();
    if (isDrawing) {
      dispatch(setDrawingMode(false));
    }

    setSaveBtnState('saving');
    const resolvedName = (missionName || '').trim() || `Mission ${new Date().toLocaleDateString('vi-VN')}`;

    // 1. Lưu ngay lập tức vào Redux + Giám sát Chuyến bay + localStorage (không chờ mạng)
    dispatch(saveMissionRoute({
      missionName: resolvedName,
      waypointCount: waypoints.length,
      totalDistanceM: telemetry.totalDistanceM,
      estimatedTimeSeconds: telemetry.estimatedTimeSeconds,
      estimatedBatteryDrain: telemetry.estimatedBatteryDrain,
      createdAt: new Date().toISOString(),
      waypointsJson: JSON.stringify(missionPayload),
    }));
    pushRouteToFlightMonitor(resolvedName);

      // 2. Đồng bộ lên Backend Spring Boot (timeout 2.2s để không bị đơ nút khi Backend tắt)
    dispatch(saveZoneBoundsToBackend(zoneId));
    let syncedBackend = false;
    let backendRejectReason: string | null = null;
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 2200);
      try {
        const res = await apiRequest<{ id?: number }>('/missions', {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            ...missionPayload,
            name: resolvedName,
            missionName: resolvedName,
          }),
        });
        syncedBackend = true;
        if (typeof res.data?.id === 'number') {
          pushRouteToFlightMonitor(resolvedName, res.data.id);
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      // Phân biệt lỗi nghiệp vụ HTTP từ Backend với lỗi mất mạng / Backend tắt
      if (msg && !msg.includes('Failed to fetch') && !msg.includes('aborted') && !msg.includes('NetworkError')) {
        backendRejectReason = msg;
      }
    }

    setSaveBtnState('saved');
    if (saveBtnTimerRef.current) clearTimeout(saveBtnTimerRef.current);
    saveBtnTimerRef.current = setTimeout(() => setSaveBtnState('idle'), 3000);

    if (syncedBackend) {
      showFeedbackBanner(
        `Đã lưu Mission "${resolvedName}" lên Máy chủ & Giám sát Chuyến bay (${uavId} · ${waypoints.length} WP · ${Math.round(telemetry.totalDistanceM)}m)`,
        'success',
      );
    } else if (backendRejectReason) {
      showFeedbackBanner(
        `Đã lưu cục bộ sang Giám sát (${waypoints.length} WP), nhưng Backend từ chối: ${backendRejectReason}`,
        'warning',
      );
    } else {
      showFeedbackBanner(
        `Đã lưu Mission "${resolvedName}" cục bộ & đồng bộ sang Giám sát Chuyến bay (${uavId} · ${waypoints.length} WP · Chế độ Offline khi Backend chưa bật)`,
        'success',
      );
    }
  }, [
    dispatch,
    waypoints.length,
    hasOOB,
    oobPointLabels,
    activeZoneLabel,
    sensorCoverage.allCovered,
    sensorCoverage.totalSensors,
    missedSensorSummary,
    commitDefaultAltitude,
    commitDefaultSpeed,
    isDrawing,
    telemetry,
    missionPayload,
    missionName,
    uavId,
    pushRouteToFlightMonitor,
    showFeedbackBanner,
  ]);

  // Copy JSON (an toàn với try/catch & cleanup timer)
  const handleCopyJson = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(missionPayload, null, 2));
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setSaveMessage('Không thể tự động sao chép vào Clipboard trên trình duyệt này.');
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [missionPayload]);

  return (
    <div className="flight-planner">
      {/* ==================== MAP ==================== */}
      <div className={`flight-map-container${isDrawing ? ' is-drawing' : ''}${isEditingZone ? ' is-editing-zone' : ''}`}>
        <MapContainer
          center={MAP_CENTER}
          zoom={MAP_ZOOM}
          scrollWheelZoom={true}
          ref={setMapRef}
          style={{ height: '100%', width: '100%' }}
        >
          <SmartMapTileLayers />

          <MapClickHandler />

          {/* Ranh giới 3 khung bay phân khu canh tác (interactive=false để không chặn thao tác vẽ điểm bên trong khung) */}
          {Object.entries(ZONE_FLIGHT_META).map(([idStr, meta]) => {
            const zNum = Number(idStr);
            const isActiveZone = zNum === zoneId;
            const zBox = isActiveZone ? activeZoneBound : getZoneBoundBox(zNum);
            const zoneBorderColor = isActiveZone && hasOOB ? '#ef4444' : meta.color;
            return (
              <Rectangle
                key={zNum}
                bounds={toLeafletBounds(zBox)}
                interactive={false}
                pathOptions={{
                  color: zoneBorderColor,
                  weight: isActiveZone ? (isEditingZone ? 3.5 : 3) : 1.5,
                  dashArray: isActiveZone
                    ? hasOOB || isEditingZone
                      ? '8 5'
                      : undefined
                    : '5 5',
                  fillColor: zoneBorderColor,
                  fillOpacity: isActiveZone ? (isEditingZone ? 0.22 : 0.16) : 0.05,
                }}
              />
            );
          })}

          {/* 9 điểm nắm kéo mở rộng / thu nhỏ / dời vùng bay khi bật chế độ chỉnh vùng */}
          {isEditingZone &&
            zoneHandles.map((handle) => (
              <Marker
                key={`zone-handle-${zoneId}-${handle.key}`}
                position={handle.pos}
                icon={getZoneHandleIcon(handle.key, activeZoneMeta.color)}
                draggable={true}
                zIndexOffset={900}
                eventHandlers={{
                  dragstart: () => {
                    dragOriginBoundsRef.current = { ...activeZoneBound };
                  },
                  drag: (e) => {
                    const base = dragOriginBoundsRef.current ?? activeZoneBound;
                    const pos = e.target.getLatLng();
                    const nextBox = applyZoneHandleDrag(base, handle.key, pos.lat, pos.lng);
                    setDraftZoneBounds(nextBox);
                  },
                  dragend: (e) => {
                    const base = dragOriginBoundsRef.current ?? activeZoneBound;
                    const pos = e.target.getLatLng();
                    const nextBox = applyZoneHandleDrag(base, handle.key, pos.lat, pos.lng);
                    dragOriginBoundsRef.current = null;
                    setDraftZoneBounds(null);
                    dispatch(
                      updateZoneBounds({
                        zoneId,
                        ...nextBox,
                      }),
                    );
                    dispatch(saveZoneBoundsToBackend(zoneId));
                  },
                }}
              />
            ))}

          {/* Vòng tròn vùng thu gói tin vô tuyến quanh từng cảm biến + điểm cảm biến IoT */}
          {Object.entries(IOT_VALLEY_SENSOR_COORDS).map(([code, coord]) => {
            const zoneColor = ZONE_FLIGHT_META[coord.zoneId]?.color ?? '#10b981';
            const isActiveSensorZone = coord.zoneId === zoneId;
            const cov = isActiveSensorZone ? sensorCoverage.byCode[code] : undefined;
            const hasRoute = waypoints.length >= 1;
            const isMissed = Boolean(isActiveSensorZone && hasRoute && cov && !cov.isCovered);
            const isCovered = Boolean(isActiveSensorZone && hasRoute && cov?.isCovered);
            const circleColor = isMissed
              ? '#ef4444'
              : isCovered
                ? '#10b981'
                : isActiveSensorZone
                  ? zoneColor
                  : '#94a3b8';
            const markerFill = isMissed ? '#ef4444' : isCovered ? '#10b981' : zoneColor;
            return (
              <Fragment key={code}>
                <Circle
                  center={[coord.lat, coord.lng]}
                  radius={SENSOR_COLLECTION_RADIUS_M}
                  interactive={false}
                  pathOptions={{
                    color: circleColor,
                    weight: isActiveSensorZone ? (isMissed ? 2 : 1.75) : 1,
                    opacity: isActiveSensorZone ? 0.85 : 0.28,
                    dashArray: isCovered ? undefined : '5 4',
                    fillColor: circleColor,
                    fillOpacity: isActiveSensorZone ? (isMissed ? 0.16 : isCovered ? 0.12 : 0.08) : 0.03,
                  }}
                />
                <CircleMarker
                  center={[coord.lat, coord.lng]}
                  radius={isActiveSensorZone ? 6 : 5}
                  interactive={!isDrawing && !isEditingZone}
                  pathOptions={{
                    color: '#ffffff',
                    weight: 1.5,
                    fillColor: markerFill,
                    fillOpacity: isActiveSensorZone ? 0.95 : 0.75,
                  }}
                >
                  <Tooltip direction="top" offset={[0, -6]}>
                    <span>
                      <strong>{code}</strong> · Vùng thu {SENSOR_COLLECTION_RADIUS_M}m
                      {isActiveSensorZone && hasRoute && cov && (
                        <>
                          {' — '}
                          {cov.isCovered
                            ? `✓ Đã phủ (${cov.minDistanceM}m)`
                            : `⚠ Chưa bay vào (cách ${cov.minDistanceM}m · mất gói tin)`}
                        </>
                      )}
                    </span>
                  </Tooltip>
                </CircleMarker>
              </Fragment>
            );
          })}

          {/* Flight path polyline */}
          {polylinePositions.length >= 2 && (
            <Polyline
              positions={polylinePositions}
              interactive={false}
              pathOptions={{
                color: '#3b82f6',
                weight: 3,
                opacity: 0.85,
                dashArray: '10 6',
              }}
            />
          )}

          {/* Waypoint markers */}
          {waypoints.map(wp => (
            <Marker
              key={wp.id}
              position={[wp.latitude, wp.longitude]}
              icon={createWaypointIcon(wp.order, wp.id === selectedId, wp.isOutOfBounds)}
              draggable={true}
              eventHandlers={{
                click: () => dispatch(selectWaypoint(wp.id)),
                contextmenu: (e) => {
                  L.DomEvent.stopPropagation(e);
                  e.originalEvent.preventDefault();
                  dispatch(removeWaypoint(wp.id));
                },
                dragend: (e) => handleDragEnd(wp.id, e),
              }}
            >
              <Popup className="wp-popup">
                <div className="wp-popup-card" onClick={(e) => e.stopPropagation()}>
                  <div className="wp-popup-header">
                    <strong>Điểm bay #{wp.order}</strong>
                    <span className="wp-popup-type">{wp.type}</span>
                  </div>
                  <div className="wp-popup-meta">
                    <div>
                      {wp.latitude.toFixed(5)}, {wp.longitude.toFixed(5)}
                    </div>
                    <div>
                      Cao độ: <strong>{wp.altitude}m</strong> · Tốc độ: <strong>{wp.speed}m/s</strong>
                    </div>
                  </div>
                  {wp.isOutOfBounds && (
                    <div className="wp-popup-oob">
                      ⚠ Ngoài khung bay {activeZoneLabel} — kéo vào trong hoặc mở rộng vùng bay!
                    </div>
                  )}
                  <div className="wp-popup-actions">
                    <button
                      type="button"
                      className="wp-popup-btn insert"
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch(insertWaypointAfter(wp.id));
                      }}
                    >
                      <Plus size={13} /> Chèn điểm sau
                    </button>
                    <button
                      type="button"
                      className="wp-popup-btn delete"
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch(removeWaypoint(wp.id));
                      }}
                    >
                      <Trash2 size={13} /> Xóa #{wp.order}
                    </button>
                  </div>
                </div>
              </Popup>
            </Marker>
          ))}
        </MapContainer>

        {/* Map overlay toolbar */}
        <div className="map-toolbar">
          <button
            type="button"
            className={isDrawing ? 'active-draw' : ''}
            onClick={toggleDrawingMode}
          >
            <MousePointerClick size={15} />
            {isDrawing ? 'Đang vẽ...' : 'Vẽ điểm'}
          </button>

          <button
            type="button"
            className={isEditingZone ? 'active-zone-edit' : 'zone-edit-btn'}
            onClick={toggleZoneEditingMode}
            title="Mở rộng, thu nhỏ hoặc di chuyển khung vùng bay"
          >
            <Scaling size={15} />
            {isEditingZone ? 'Đang chỉnh vùng' : 'Mở rộng / Thu nhỏ vùng'}
          </button>

          <button
            type="button"
            className="preset-btn"
            onClick={handleLoadPreset}
            title="Nạp lộ trình bay mẫu tại phân khu đang chọn"
          >
            <Sparkles size={15} />
            Nạp lộ trình mẫu
          </button>

          <button
            type="button"
            onClick={() => dispatch(undoLastWaypoint())}
            disabled={waypoints.length === 0}
          >
            <Undo2 size={15} />
            Hoàn tác
          </button>

          <button
            type="button"
            className="danger-btn"
            onClick={() => dispatch(clearWaypoints())}
            disabled={waypoints.length === 0}
          >
            <Trash2 size={15} />
            Xóa tất cả
          </button>

          <button
            type="button"
            onClick={fitBounds}
          >
            <Maximize2 size={15} />
            Fit View
          </button>
        </div>

        {/* Drawing mode helper pill */}
        {isDrawing && (
          <div className="map-mode-banner draw-banner">
            <MousePointerClick size={15} />
            <span>
              Đang vẽ: Click lên bản đồ để thêm điểm <strong>#{waypoints.length + 1}</strong> · Click điểm để sửa/xóa · Chuột phải vào điểm để xóa nhanh
            </span>
            <button type="button" className="mode-done-btn" onClick={toggleDrawingMode}>
              <Check size={13} /> Xong
            </button>
          </div>
        )}

        {/* Zone resize helper bar */}
        {isEditingZone && (
          <div className="map-mode-banner zone-banner">
            <div className="zone-banner-info">
              <Move size={15} />
              <span>
                <strong>{activeZoneLabel}</strong> · {activeZoneDimensions.widthM}m × {activeZoneDimensions.heightM}m (~{activeZoneDimensions.areaHa.toFixed(1)} ha) — Kéo 8 điểm trên viền hoặc tâm (✥)
              </span>
            </div>
            <div className="zone-banner-actions">
              <button
                type="button"
                onClick={() => {
                  dispatch(scaleZoneBounds({ zoneId, factor: 0.8 }));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Thu nhỏ vùng bay -20%"
              >
                <ZoomOut size={13} /> Thu nhỏ -20%
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch(scaleZoneBounds({ zoneId, factor: 1.25 }));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Mở rộng vùng bay +25%"
              >
                <ZoomIn size={13} /> Mở rộng +25%
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch(scaleZoneBounds({ zoneId, factor: 1.5 }));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Mở rộng vùng bay +50%"
              >
                <Maximize2 size={13} /> +50%
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch(resetZoneBounds(zoneId));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Khôi phục kích thước mặc định"
              >
                <RotateCcw size={13} /> Mặc định
              </button>
              <button type="button" className="mode-done-btn" onClick={toggleZoneEditingMode}>
                <Check size={13} /> Xong
              </button>
            </div>
          </div>
        )}

        {/* Thanh chuyển nhanh giữa 3 khu vực bay (Đà Lạt, Đồng Nai, Sơn La) */}
        <div className="planner-zone-switcher">
          {[
            { id: 1, shortLabel: 'Zone A1 · Đà Lạt', color: '#10b981' },
            { id: 2, shortLabel: 'Zone B1 · Đồng Nai', color: '#0ea5e9' },
            { id: 3, shortLabel: 'Zone C1 · Sơn La', color: '#f59e0b' },
          ].map((item) => {
            const active = zoneId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`planner-zone-pill${active ? ' active' : ''}`}
                style={active ? { borderColor: item.color, boxShadow: `0 0 0 1px ${item.color}55` } : undefined}
                onClick={() => applyZonePresetToMap(item.id)}
              >
                <span className="zone-dot" style={{ background: item.color }} />
                <span>{item.shortLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Nút quay nhanh về trang trại đang theo dõi */}
        <button
          type="button"
          className="planner-recenter-btn"
          onClick={handleRecenterFarm}
          title={`Quay về vùng trang trại ${activeZoneLabel} đang theo dõi`}
        >
          <LocateFixed size={16} />
          <span>Về trang trại</span>
        </button>

        {/* Save confirmation banner */}
        {saveMessage && (
          <div className={`mission-save-banner ${saveTone}`}>
            {saveTone === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{saveMessage}</span>
          </div>
        )}

        {/* Geofence & Packet-loss warning */}
        {(hasOOB || (waypoints.length >= 2 && !sensorCoverage.allCovered)) && (
          <div className="geofence-warning">
            <AlertTriangle size={17} />
            <span>
              {hasOOB ? (
                <>
                  Cảnh báo vượt khung bay: Điểm <strong>{oobPointLabels}</strong> đang nằm ngoài khung cho phép của{' '}
                  <strong>{activeZoneLabel}</strong>! Hãy kéo điểm đỏ vào lại trong khung màu.
                </>
              ) : (
                <>
                  Lộ trình hiện tại nếu bay sẽ bị <strong>mất gói tin</strong> ({sensorCoverage.coveredSensors.length}/{sensorCoverage.totalSensors} vòng cảm biến {SENSOR_COLLECTION_RADIUS_M}m). Còn thiếu:{' '}
                  <strong>{missedSensorSummary}</strong>.
                </>
              )}
            </span>
          </div>
        )}
      </div>

      {/* ==================== SIDEBAR ==================== */}
      <div className="flight-sidebar">
        {/* Telemetry summary */}
        <div className="telemetry-grid">
          <div className="telemetry-card">
            <div className="label"><Route size={13} /> Khoảng cách</div>
            <div className="value">
              {telemetry.totalDistanceM >= 1000
                ? telemetry.totalDistanceKm.toFixed(2)
                : Math.round(telemetry.totalDistanceM)}
              <span className="unit">
                {telemetry.totalDistanceM >= 1000 ? 'km' : 'm'}
              </span>
            </div>
          </div>

          <div className="telemetry-card">
            <div className="label"><Clock size={13} /> Thời gian bay</div>
            <div className="value">
              {telemetry.estimatedTimeFormatted}
              <span className="unit">phút</span>
            </div>
          </div>

          <div className={`telemetry-card${telemetry.estimatedBatteryDrain > 80 ? ' danger' : telemetry.estimatedBatteryDrain > 50 ? ' warning' : ''}`}>
            <div className="label"><Battery size={13} /> Pin tiêu hao</div>
            <div className="value">
              {telemetry.estimatedBatteryDrain.toFixed(2)}
              <span className="unit">%</span>
            </div>
          </div>

          <div className="telemetry-card">
            <div className="label"><MapPinPlus size={13} /> Số điểm</div>
            <div className="value">
              {waypoints.length}
              <span className="unit">WP</span>
            </div>
          </div>
        </div>

        {/* Mission Info & Flight Control Panel */}
        <div className="config-panel">
          <h3>
            <Plane size={16} /> Thông tin & Điều khiển Mission
            <span className={`mission-status-pill ${missionStatus.toLowerCase()}`}>
              {MISSION_STATUS_LABELS[missionStatus]}
            </span>
          </h3>

          <div className="config-row">
            <label>Tên nhiệm vụ</label>
            <input
              type="text"
              className="config-text-input"
              value={missionName}
              onChange={(e) => dispatch(setMissionMetadata({ missionName: e.target.value }))}
              placeholder="VD: Tuần tra Khu A"
            />
          </div>

          <div className="config-row">
            <label>Thiết bị / Zone</label>
            <div style={{ display: 'flex', gap: 6, flex: 1, minWidth: 0, justifyContent: 'flex-end' }}>
              <select
                className="config-select-input"
                style={{ flex: 1, minWidth: 0, textOverflow: 'ellipsis' }}
                value={uavId}
                onChange={(e) => loadUavCurrentRoute(e.target.value, mapRef)}
              >
                {uavOptions.map((uav) => (
                  <option key={uav.id} value={uav.id}>
                    {uav.id} ({uav.model})
                  </option>
                ))}
              </select>
              <select
                className="config-select-input"
                style={{ flexShrink: 0, width: 132 }}
                value={zoneId}
                onChange={(e) => applyZonePresetToMap(Number(e.target.value))}
              >
                <option value={1}>Zone A1 - Đà Lạt</option>
                <option value={2}>Zone B1 - Đồng Nai</option>
                <option value={3}>Zone C1 - Sơn La</option>
              </select>
            </div>
          </div>

          <div className="zone-size-panel">
            <div className="zone-size-header">
              <span>Khung vùng bay ({activeZoneLabel})</span>
              <strong>
                {activeZoneDimensions.widthM}m × {activeZoneDimensions.heightM}m · {activeZoneDimensions.areaHa.toFixed(1)} ha
              </strong>
            </div>
            <div className="zone-size-btns">
              <button
                type="button"
                className="zone-size-btn"
                onClick={() => {
                  dispatch(scaleZoneBounds({ zoneId, factor: 0.8 }));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Thu nhỏ vùng bay -20%"
              >
                <ZoomOut size={12} /> -20%
              </button>
              <button
                type="button"
                className="zone-size-btn"
                onClick={() => {
                  dispatch(scaleZoneBounds({ zoneId, factor: 1.25 }));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Mở rộng vùng bay +25%"
              >
                <ZoomIn size={12} /> +25%
              </button>
              <button
                type="button"
                className={`zone-size-btn${isEditingZone ? ' active' : ''}`}
                onClick={toggleZoneEditingMode}
                title="Kéo viền/góc vùng bay trên bản đồ"
              >
                <Scaling size={12} /> {isEditingZone ? 'Đang chỉnh' : 'Kéo trên map'}
              </button>
              <button
                type="button"
                className="zone-size-btn"
                onClick={() => {
                  dispatch(resetZoneBounds(zoneId));
                  dispatch(saveZoneBoundsToBackend(zoneId));
                }}
                title="Khôi phục kích thước mặc định"
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </div>

          <div className="mission-control-btns">
            <button
              type="button"
              className="mc-btn start"
              disabled={waypoints.length < 2 || missionStatus === MissionStatus.ACTIVE}
              onClick={async () => {
                if (hasOOB) {
                  showFeedbackBanner(
                    `⚠ Khóa an toàn Geofence: Không thể cất cánh khi điểm ${oobPointLabels} nằm ngoài khung ${activeZoneLabel}!`,
                    'error',
                  );
                  return;
                }
                if (!sensorCoverage.allCovered) {
                  showFeedbackBanner(
                    `⚠ Lộ trình hiện tại nếu bay sẽ bị mất gói tin! UAV chưa đi vào tất cả vòng tròn cảm biến (${SENSOR_COLLECTION_RADIUS_M}m): ${missedSensorSummary}`,
                    'error',
                    7000,
                  );
                  return;
                }
                dispatch(setStatus(MissionStatus.ACTIVE));
                const resolvedName =
                  missionName || `Mission ${new Date().toLocaleDateString('vi-VN')}`;
                let createdMissionId: number | undefined;
                try {
                  const res = await apiRequest<{ id?: number }>('/missions', {
                    method: 'POST',
                    body: JSON.stringify({
                      ...missionPayload,
                      name: resolvedName,
                      missionName: resolvedName,
                    }),
                  });
                  if (typeof res.data?.id === 'number') {
                    createdMissionId = res.data.id;
                  }
                } catch {
                  // Fallback local
                }
                pushRouteToFlightMonitor(resolvedName, createdMissionId);
              }}
            >
              <Play size={13} /> Bay
            </button>
            <button
              type="button"
              className="mc-btn pause"
              disabled={missionStatus !== MissionStatus.ACTIVE}
              onClick={() => dispatch(setStatus(MissionStatus.PAUSED))}
            >
              <Pause size={13} /> Tạm dừng
            </button>
            <button
              type="button"
              className="mc-btn complete"
              disabled={missionStatus !== MissionStatus.ACTIVE && missionStatus !== MissionStatus.PAUSED}
              onClick={() => dispatch(completeMission())}
            >
              <CheckCircle2 size={13} /> Hoàn tất
            </button>
            <button
              type="button"
              className="mc-btn abort"
              disabled={waypoints.length === 0}
              onClick={() => dispatch(abortMission())}
              title="Hủy khẩn cấp & Quay về (Return To Home)"
            >
              <RotateCcw size={13} /> RTH
            </button>
          </div>
        </div>

        {/* Flight default config */}
        <div className="config-panel">
          <h3><Gauge size={16} /> Cấu hình bay mặc định</h3>

          <div className="config-row">
            <label><ArrowUpFromLine size={13} /> Cao độ</label>
            <input
              type="number"
              value={defaultAltDraft ?? String(defaultAltitude)}
              onChange={(e) => setDefaultAltDraft(e.target.value)}
              onBlur={commitDefaultAltitude}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitDefaultAltitude();
              }}
              min={5}
              max={500}
            />
            <span className="unit-label">m</span>
          </div>

          <div className="config-row">
            <label><Gauge size={13} /> Tốc độ</label>
            <input
              type="number"
              value={defaultSpeedDraft ?? String(defaultSpeed)}
              onChange={(e) => setDefaultSpeedDraft(e.target.value)}
              onBlur={commitDefaultSpeed}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitDefaultSpeed();
              }}
              min={1}
              max={30}
            />
            <span className="unit-label">m/s</span>
          </div>

          <button
            type="button"
            className="apply-all-btn"
            onClick={() => {
              dispatch(setAllAltitude(defaultAltitude));
              dispatch(setAllSpeed(defaultSpeed));
            }}
            disabled={waypoints.length === 0}
          >
            Áp dụng cho tất cả điểm bay
          </button>
        </div>

        {/* Waypoint list */}
        <div className="waypoint-list-panel">
          <h3>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <MapPin size={15} /> Danh sách Waypoints
            </span>
            <span>{waypoints.length} điểm</span>
          </h3>

          {waypoints.length === 0 ? (
            <div className="wp-list-empty">
              <div className="empty-icon">📍</div>
              Nhấn nút <strong>"Vẽ điểm"</strong> rồi click lên bản đồ
              <br />
              hoặc chọn <strong>"Nạp lộ trình mẫu"</strong> để bắt đầu.
            </div>
          ) : (
            waypoints.map(wp => {
              const isSelected = wp.id === selectedId;
              return (
                <div
                  key={wp.id}
                  className={`wp-list-item${isSelected ? ' selected' : ''}${wp.isOutOfBounds ? ' out-of-bounds' : ''}`}
                  onClick={() => handleSelectWaypoint(wp)}
                >
                  <div className="wp-item-main">
                    <div className="wp-order-badge">{wp.order}</div>
                    <div className="wp-list-info">
                      <div className="coords">
                        {wp.latitude.toFixed(5)}, {wp.longitude.toFixed(5)}
                      </div>
                      <div className="meta">
                        Alt: {wp.altitude}m · Spd: {wp.speed}m/s · {wp.type}
                        {wp.isOutOfBounds && (
                          <strong style={{ color: '#dc2626' }}> · ⚠ Ngoài khung bay</strong>
                        )}
                      </div>
                    </div>
                    <div className="wp-item-actions">
                      <button
                        type="button"
                        className="wp-insert-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          dispatch(insertWaypointAfter(wp.id));
                        }}
                        title={`Chèn thêm điểm ngay sau #${wp.order}`}
                      >
                        <Plus size={13} />
                      </button>
                      <button
                        type="button"
                        className="wp-delete-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          dispatch(removeWaypoint(wp.id));
                        }}
                        title={`Xóa điểm #${wp.order}`}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Inline editor when waypoint is selected */}
                  {isSelected && (
                    <div className="wp-inline-editor" onClick={e => e.stopPropagation()}>
                      <div className="wp-inline-field">
                        <label>Loại điểm</label>
                        <select
                          value={wp.type}
                          onChange={e => dispatch(updateWaypoint({ id: wp.id, type: e.target.value as WaypointType }))}
                        >
                          {Object.entries(WAYPOINT_TYPE_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>{label}</option>
                          ))}
                        </select>
                      </div>
                      <div className="wp-inline-row">
                        <div className="wp-inline-field">
                          <label>Cao độ (m)</label>
                          <input
                            type="number"
                            min={5}
                            max={500}
                            value={
                              wpEditDraft?.wpId === wp.id && wpEditDraft.alt !== undefined
                                ? wpEditDraft.alt
                                : String(wp.altitude)
                            }
                            onChange={e =>
                              setWpEditDraft((prev) => ({
                                wpId: wp.id,
                                speed: prev?.wpId === wp.id ? prev.speed : undefined,
                                alt: e.target.value,
                              }))
                            }
                            onBlur={() => commitWaypointAltitude(wp.id, wp.altitude)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') commitWaypointAltitude(wp.id, wp.altitude);
                            }}
                          />
                        </div>
                        <div className="wp-inline-field">
                          <label>Tốc độ (m/s)</label>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={
                              wpEditDraft?.wpId === wp.id && wpEditDraft.speed !== undefined
                                ? wpEditDraft.speed
                                : String(wp.speed)
                            }
                            onChange={e =>
                              setWpEditDraft((prev) => ({
                                wpId: wp.id,
                                alt: prev?.wpId === wp.id ? prev.alt : undefined,
                                speed: e.target.value,
                              }))
                            }
                            onBlur={() => commitWaypointSpeed(wp.id, wp.speed)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') commitWaypointSpeed(wp.id, wp.speed);
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Trạng thái phủ sóng vòng tròn thu gói tin cảm biến */}
        {waypoints.length >= 2 && (
          <div className={`sensor-coverage-banner ${sensorCoverage.allCovered ? 'ok' : 'loss'}`}>
            {sensorCoverage.allCovered ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
            <span>
              {sensorCoverage.allCovered
                ? `Đã phủ ${sensorCoverage.totalSensors}/${sensorCoverage.totalSensors} vòng cảm biến (${SENSOR_COLLECTION_RADIUS_M}m) — Đảm bảo thu đủ gói tin.`
                : `Nếu bay lộ trình này sẽ mất gói tin! Chưa đi qua ${sensorCoverage.missedSensors.length}/${sensorCoverage.totalSensors} vòng cảm biến: ${missedSensorSummary}`}
            </span>
          </div>
        )}

        {/* Phản hồi trực tiếp ngay trên nút Lưu Mission */}
        {saveMessage && (
          <div className={`sidebar-save-feedback ${saveTone}`}>
            {saveTone === 'success' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
            <span>{saveMessage}</span>
          </div>
        )}

        {/* Action buttons */}
        <button
          type="button"
          className="save-mission-btn secondary-btn"
          onClick={() => setShowJsonModal(true)}
          disabled={waypoints.length < 2}
        >
          <FileJson size={17} />
          Xem JSON API Payload
        </button>

        <button
          type="button"
          className={`save-mission-btn${saveBtnState === 'saved' ? ' saved' : ''}`}
          onClick={handleSaveMission}
          disabled={waypoints.length < 2 || saveBtnState === 'saving'}
        >
          {saveBtnState === 'saved' ? <CheckCircle2 size={17} /> : <Save size={17} />}
          {saveBtnState === 'saving'
            ? 'Đang lưu Mission...'
            : saveBtnState === 'saved'
              ? 'Đã lưu Mission thành công!'
              : 'Lưu Mission'}
        </button>
      </div>

      {/* ==================== JSON Export Modal ==================== */}
      {showJsonModal && (
        <div className="json-modal-overlay" onClick={() => setShowJsonModal(false)}>
          <div className="json-modal" onClick={e => e.stopPropagation()}>
            <h3>📡 API Payload — POST /api/v1/missions</h3>
            <p>JSON Waypoints chuẩn bị gửi cho Backend Dev 2 (Task LTJ-17)</p>
            <pre>{JSON.stringify(missionPayload, null, 2)}</pre>
            <div className="json-modal-actions">
              <button type="button" className="copy-btn" onClick={handleCopyJson}>
                <Copy size={14} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                {copied ? 'Đã sao chép!' : 'Sao chép JSON'}
              </button>
              <button type="button" className="close-btn" onClick={() => setShowJsonModal(false)}>
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

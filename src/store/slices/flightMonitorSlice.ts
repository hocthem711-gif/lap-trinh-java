/**
 * Redux Toolkit Slice — Sidebar Giám sát Chuyến bay & Note Mission (F16)
 * Task: LTJ-34 - Sprint 7
 * Author: Quatrungvoon (Nguyễn Trường An - Dev 4)
 */

import { createSlice, createAsyncThunk, createSelector } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type {
  FlightMonitorStatus,
  FlightReceivedPacketEntry,
  MissionNote,
  MissionNoteCategory,
  MissionNoteDraft,
  MissionNoteFilter,
  MissionNotePriority,
  UavFlightSession,
} from '../../types/flightMonitor';
import {
  FLIGHT_STATUS_CONFIG,
} from '../../types/flightMonitor';
import {
  abortMissionApi,
  acknowledgeMissionApi,
  advanceFlightSessionTick,
  calculateBearingDeg,
  createMissionNoteApi,
  deleteMissionNoteApi,
  dispatchMissionApi,
  fetchFlightSessions,
  fetchMissionNotes,
  formatLocalYmdHms,
  loadStoredReceivedPackets,
  resetFlightMonitorDemoData,
  resolveMissionIssueApi,
  saveStoredNotes,
  saveStoredReceivedPackets,
  saveStoredSessions,
  updateMissionFlightStatusApi,
  updateMissionNoteApi,
  upsertPlannedRouteIntoSessions,
  loadStoredSessions,
  type PlannedMissionSyncPayload,
} from '../../services/flightMonitorService';
import type {
  LiveSensorPacketEvent,
  LiveUavTelemetryEvent,
} from '../../services/telemetrySocketClient';
import { IOT_VALLEY_SENSOR_COORDS } from '../../services/realtimeStream';
import { SENSOR_COLLECTION_RADIUS_M, haversineMeters } from '../../services/sensorCoverage';
import { createUAV, deleteUAV } from './deviceSlice';

const liveControlLockUntil: Record<string, number> = {};

// ==================== STATE INTERFACE ====================

export interface FlightMonitorState {
  sessions: UavFlightSession[];
  selectedUavId: string;
  isStreaming: boolean;
  completedExportByUav: Record<string, boolean>;
  receivedPacketsByUav: Record<string, FlightReceivedPacketEntry[]>;
  notes: MissionNote[];
  noteFilter: MissionNoteFilter;
  editingNoteId: number | null;
  loading: boolean;
  lastActionMessage: string | null;
}

const initialState: FlightMonitorState = {
  sessions: [],
  selectedUavId: 'UAV-ALPHA-01',
  isStreaming: true,
  completedExportByUav: {},
  receivedPacketsByUav: loadStoredReceivedPackets(),
  notes: [],
  noteFilter: {
    uavId: 'ALL',
    category: 'ALL',
    priority: 'ALL',
    flightStatus: 'ALL',
    onlyPinned: false,
    searchQuery: '',
  },
  editingNoteId: null,
  loading: false,
  lastActionMessage: null,
};

// ==================== ASYNC THUNKS ====================

export const initFlightMonitorData = createAsyncThunk(
  'flightMonitor/initData',
  async () => {
    const [sessions, notes] = await Promise.all([
      fetchFlightSessions(),
      fetchMissionNotes(),
    ]);
    return { sessions, notes };
  },
);

export const dispatchUavMission = createAsyncThunk(
  'flightMonitor/dispatchMission',
  async (
    arg: number | { missionId: number; fieldConfirmed?: boolean; requestedByRole?: string },
  ) => {
    const payload = typeof arg === 'number' ? { missionId: arg } : arg;
    return await dispatchMissionApi(payload.missionId, {
      fieldConfirmed: payload.fieldConfirmed,
      requestedByRole: payload.requestedByRole,
    });
  },
);

export const abortUavMission = createAsyncThunk(
  'flightMonitor/abortMission',
  async ({
    missionId,
    reason,
    estimatedFixMinutes,
    operatorName,
  }: {
    missionId: number;
    reason: string;
    estimatedFixMinutes?: number | null;
    operatorName?: string;
  }) => {
    await abortMissionApi(missionId, reason, estimatedFixMinutes, operatorName);
    return { missionId, reason, estimatedFixMinutes: estimatedFixMinutes ?? null };
  },
);

export const resolveUavMissionIssue = createAsyncThunk(
  'flightMonitor/resolveIssue',
  async ({
    missionId,
    resolutionNote,
    operatorName,
  }: {
    missionId: number;
    resolutionNote?: string;
    operatorName?: string;
  }) => {
    await resolveMissionIssueApi(missionId, resolutionNote, operatorName);
    return { missionId };
  },
);

export const acknowledgeUavMission = createAsyncThunk(
  'flightMonitor/acknowledgeMission',
  async ({
    missionId,
    operatorName,
  }: {
    missionId: number;
    operatorName?: string;
  }) => {
    const res = await acknowledgeMissionApi(missionId, operatorName);
    return {
      missionId,
      fieldAckAt: res.fieldAckAt ?? new Date().toISOString(),
      dispatchExpiresAt:
        res.dispatchExpiresAt ?? new Date(Date.now() + 45 * 60_000).toISOString(),
    };
  },
);

export const changeUavFlightStatus = createAsyncThunk(
  'flightMonitor/changeStatus',
  async ({
    missionId,
    newStatus,
    customErrorReason,
  }: {
    missionId: number;
    newStatus: FlightMonitorStatus;
    customErrorReason?: string;
  }) => {
    await updateMissionFlightStatusApi(missionId, newStatus);
    return { missionId, newStatus, customErrorReason };
  },
);

export const addManualMissionNote = createAsyncThunk(
  'flightMonitor/addNote',
  async ({
    draft,
    session,
  }: {
    draft: MissionNoteDraft;
    session: UavFlightSession;
  }) => {
    return await createMissionNoteApi(draft, session);
  },
);

export const editManualMissionNote = createAsyncThunk(
  'flightMonitor/editNote',
  async ({
    noteId,
    updates,
  }: {
    noteId: number;
    updates: Partial<
      Pick<
        MissionNote,
        | 'title'
        | 'content'
        | 'category'
        | 'priority'
        | 'waypointOrder'
        | 'author'
        | 'isPinned'
      >
    >;
  }) => {
    return await updateMissionNoteApi(noteId, updates);
  },
);

export const removeManualMissionNote = createAsyncThunk(
  'flightMonitor/removeNote',
  async (noteId: number) => {
    return await deleteMissionNoteApi(noteId);
  },
);

// ==================== SLICE ====================

const flightMonitorSlice = createSlice({
  name: 'flightMonitor',
  initialState,
  reducers: {
    selectFlightUav: (state, action: PayloadAction<string>) => {
      state.selectedUavId = action.payload;
      if (state.lastActionMessage?.startsWith('[IoT Simulator Live]')) {
        state.lastActionMessage = null;
      }
    },

    toggleTelemetryStream: (state) => {
      state.isStreaming = !state.isStreaming;
      state.lastActionMessage = state.isStreaming
        ? 'Đã bật luồng nội suy Telemetry chuyến bay thời gian thực (2s/nhịp).'
        : 'Đã tạm dừng luồng Telemetry trực tiếp.';
    },

    tickAllFlightSessions: (state) => {
      const now = Date.now();
      state.sessions = state.sessions.map((s) =>
        (liveControlLockUntil[s.uavId] ?? 0) > now ? s : advanceFlightSessionTick(s),
      );
      for (const s of state.sessions) {
        if (s.status === 'COMPLETED') {
          state.completedExportByUav[s.uavId] = true;
        }
      }
      saveStoredSessions(state.sessions);
    },

    applyLiveUavTelemetry: (
      state,
      action: PayloadAction<LiveUavTelemetryEvent>,
    ) => {
      const live = action.payload;
      if (state.sessions.length === 0) {
        state.sessions = loadStoredSessions();
      }
      liveControlLockUntil[live.uavId] = Date.now() + 8000;
      if (!state.selectedUavId) {
        state.selectedUavId = live.uavId;
      }

      const timeStr = formatLocalYmdHms(live.timestamp ?? new Date());
      state.sessions = state.sessions.map((s) => {
        if (s.uavId !== live.uavId) return s;

        const heading =
          live.headingDeg && live.headingDeg > 0
            ? live.headingDeg
            : Math.abs(live.latitude - s.latitude) > 1e-6 ||
                Math.abs(live.longitude - s.longitude) > 1e-6
              ? calculateBearingDeg(
                  s.latitude,
                  s.longitude,
                  live.latitude,
                  live.longitude,
                )
              : s.headingDeg;

        const totalWps =
          s.waypoints.length > 0
            ? s.waypoints.length
            : (live.totalWaypoints ?? s.totalWaypoints ?? 4);
        const rawWpOrder = live.currentWaypointOrder ?? s.currentWaypointOrder;
        const rawSt = (live.status || '').toUpperCase();
        const isReturningHomeLeg =
          rawSt === 'RETURNING' ||
          (rawWpOrder > totalWps && rawSt !== 'COMPLETED');
        const wpOrder = Math.max(1, Math.min(totalWps, rawWpOrder));

        const nextStatus: FlightMonitorStatus =
          rawSt === 'COMPLETED'
            ? 'COMPLETED'
            : rawSt === 'STANDBY' || rawSt === 'IDLE'
              ? 'STANDBY'
              : isReturningHomeLeg
                ? 'RETURNING'
                : rawSt === 'COLLECTION_ERROR'
                  ? 'COLLECTION_ERROR'
                  : 'FLYING';

        const wasTerminalOrIdle =
          s.status === 'COMPLETED' ||
          s.status === 'STANDBY' ||
          s.status === 'ABORTED' ||
          s.status === 'EXPIRED';

        if (nextStatus === 'COMPLETED' || nextStatus === 'RETURNING') {
          state.completedExportByUav[live.uavId] = true;
        } else if (nextStatus === 'FLYING') {
          state.completedExportByUav[live.uavId] = false;
        }

        const rawCompleted =
          nextStatus === 'COMPLETED' || isReturningHomeLeg
            ? totalWps
            : typeof live.completedWaypoints === 'number'
              ? Math.max(0, Math.min(totalWps, Math.round(live.completedWaypoints)))
              : Math.max(0, Math.min(totalWps, wpOrder - 1));

        const rawPct =
          nextStatus === 'COMPLETED'
            ? 100
            : isReturningHomeLeg
              ? typeof live.progressPercent === 'number'
                ? Math.max(95, Math.min(99, Math.round(live.progressPercent)))
                : 99
              : typeof live.progressPercent === 'number'
                ? Math.max(0, Math.min(99, Math.round(live.progressPercent)))
                : Math.max(0, Math.min(99, Math.round((rawCompleted / Math.max(1, totalWps)) * 100)));

        const sameMission = live.missionId === undefined || live.missionId === s.missionId;
        const isFreshFlightStart =
          (wasTerminalOrIdle && nextStatus === 'FLYING') ||
          (wpOrder <= 2 && rawCompleted <= 1 && rawPct <= 15 && s.progressPercent >= 80);

        if (isFreshFlightStart) {
          const liveRefMs =
            typeof live.timestamp === 'number' && Number.isFinite(live.timestamp) && live.timestamp > 0
              ? live.timestamp < 1e12
                ? live.timestamp * 1000
                : live.timestamp
              : Date.now();
          const existingPackets = state.receivedPacketsByUav[live.uavId] ?? [];
          // Giữ lại gói tin vừa thu được ở điểm WP1 nếu sự kiện UAV_SENSOR_COLLECTED đến trước gói telemetry cất cánh vài ms
          const preservedOpeningPackets = existingPackets.filter((pkt) => {
            if (
              live.missionId !== undefined &&
              pkt.missionId !== undefined &&
              pkt.missionId !== live.missionId
            ) {
              return false;
            }
            const pktMs = Date.parse(pkt.receivedAt.replace(' ', 'T'));
            return !Number.isNaN(pktMs) && Math.abs(liveRefMs - pktMs) <= 5000;
          });
          state.receivedPacketsByUav[live.uavId] = preservedOpeningPackets;
          saveStoredReceivedPackets(state.receivedPacketsByUav);
        }

        const keepMonotonic =
          sameMission &&
          s.status === 'FLYING' &&
          nextStatus === 'FLYING' &&
          !isFreshFlightStart;

        const completedCount = keepMonotonic
          ? Math.max(s.completedWaypoints, rawCompleted)
          : rawCompleted;
        const pct = keepMonotonic
          ? Math.max(s.progressPercent, rawPct)
          : rawPct;
        const effectiveWpOrder = keepMonotonic
          ? Math.max(s.currentWaypointOrder, wpOrder)
          : wpOrder;

        const baseWaypoints = isFreshFlightStart
          ? s.waypoints.map((w) => ({
              ...w,
              visitState: 'PENDING' as const,
              reachedAt: null,
            }))
          : s.waypoints;

        const updatedWaypoints = baseWaypoints.map((w) => {
          if (nextStatus === 'COMPLETED' || isReturningHomeLeg) {
            return {
              ...w,
              visitState: 'COMPLETED' as const,
              reachedAt: w.reachedAt || timeStr,
            };
          }
          if (completedCount < effectiveWpOrder) {
            if (w.order <= completedCount) {
              return {
                ...w,
                visitState: 'COMPLETED' as const,
                reachedAt: w.reachedAt || timeStr,
              };
            }
            if (w.order === effectiveWpOrder) {
              return {
                ...w,
                visitState: 'ACTIVE' as const,
                reachedAt: w.order === 1 ? w.reachedAt || timeStr : w.reachedAt,
              };
            }
          } else {
            if (w.order < effectiveWpOrder) {
              return {
                ...w,
                visitState: 'COMPLETED' as const,
                reachedAt: w.reachedAt || timeStr,
              };
            }
            if (w.order === effectiveWpOrder) {
              return {
                ...w,
                visitState: 'ACTIVE' as const,
                reachedAt: w.order === 1 ? w.reachedAt || timeStr : w.reachedAt,
              };
            }
          }
          return {
            ...w,
            visitState: 'PENDING' as const,
            reachedAt: null,
          };
        });

        const bat = Math.max(
          0,
          Math.min(100, Number((live.batteryPercent ?? s.batteryPercent).toFixed(1))),
        );
        const loggedCount = (state.receivedPacketsByUav[live.uavId] ?? []).length;

        return {
          ...s,
          status: nextStatus,
          startedAt: isFreshFlightStart ? new Date().toISOString() : s.startedAt,
          latitude: live.latitude,
          longitude: live.longitude,
          altitudeM: Number((live.altitudeM ?? s.altitudeM).toFixed(1)),
          speedMs: Number((live.speedMs ?? s.speedMs).toFixed(1)),
          headingDeg: heading,
          batteryPercent: bat,
          batteryVoltageV: Number((42 + (bat / 100) * 10.4).toFixed(1)),
          currentWaypointOrder: effectiveWpOrder,
          completedWaypoints: completedCount,
          totalWaypoints: totalWps,
          progressPercent: pct,
          distanceTraveledM: Math.round((pct / 100) * s.totalRouteDistanceM),
          packetsCollected: loggedCount > 0 ? loggedCount : s.packetsCollected,
          lastTelemetryAt: new Date().toISOString(),
          waypoints: updatedWaypoints,
        };
      });
      saveStoredSessions(state.sessions);
      if (
        live.uavId === state.selectedUavId &&
        (!state.lastActionMessage || state.lastActionMessage.startsWith('[IoT Simulator Live]'))
      ) {
        state.lastActionMessage = `[IoT Simulator Live] Đang nhận tọa độ trực tiếp của ${live.uavId}: (${live.latitude.toFixed(5)}, ${live.longitude.toFixed(5)}) • Cao độ ${live.altitudeM}m • Pin ${live.batteryPercent}%`;
      }
    },

    recordLiveFlightPacket: (
      state,
      action: PayloadAction<LiveSensorPacketEvent>,
    ) => {
      const pkt = action.payload;
      if (state.sessions.length === 0) {
        state.sessions = loadStoredSessions();
      }
      const targetSession =
        state.sessions.find((s) => pkt.uavId && s.uavId === pkt.uavId) ??
        state.sessions.find(
          (s) =>
            pkt.zoneId !== undefined &&
            s.zoneId === pkt.zoneId &&
            (s.status === 'FLYING' || s.status === 'RETURNING'),
        );
      if (!targetSession) return;

      const uavKey = targetSession.uavId;
      const receivedAt = formatLocalYmdHms(
        pkt.receivedAt ?? pkt.timestamp ?? pkt.recordedAt ?? new Date(),
      );
      const stationCode = pkt.stationCode || pkt.sensorCode;
      const valleyCoord =
        IOT_VALLEY_SENSOR_COORDS[pkt.sensorCode] ??
        Object.entries(IOT_VALLEY_SENSOR_COORDS).find(([code, c]) =>
          c.zoneId === targetSession.zoneId && code.startsWith(stationCode),
        )?.[1];

      const lat =
        typeof pkt.sensorLat === 'number'
          ? pkt.sensorLat
          : valleyCoord?.lat ?? targetSession.latitude;
      const lng =
        typeof pkt.sensorLng === 'number'
          ? pkt.sensorLng
          : valleyCoord?.lng ?? targetSession.longitude;

      // Chỉ cho phép UAV thu gói tin mới khi đang bay và thực sự nằm trong vòng tròn bán kính cảm biến
      if (pkt.fromDirectSensor) {
        if (targetSession.status !== 'FLYING' && targetSession.status !== 'RETURNING') {
          return;
        }
        const distM = haversineMeters(targetSession.latitude, targetSession.longitude, lat, lng);
        if (distM > SENSOR_COLLECTION_RADIUS_M) {
          return;
        }
      }

      const existingList = state.receivedPacketsByUav[uavKey] ?? [];
      const dupIdx = existingList.findIndex(
        (item) => item.stationCode === stationCode && item.receivedAt === receivedAt,
      );

      const entry: FlightReceivedPacketEntry = {
        packetId: `${uavKey}-${stationCode}-${receivedAt.replace(/[^0-9]/g, '')}-${existingList.length + 1}`,
        missionId: pkt.missionId ?? targetSession.missionId,
        uavId: uavKey,
        zoneId: pkt.zoneId ?? targetSession.zoneId,
        zoneName: targetSession.zoneName,
        stationCode,
        sensorCode: pkt.sensorCode,
        receivedAt,
        temperature:
          typeof pkt.temperature === 'number'
            ? Number(pkt.temperature.toFixed(1))
            : pkt.sensorType === 'TEMPERATURE' && typeof pkt.value === 'number'
              ? Number(pkt.value.toFixed(1))
              : null,
        humidity:
          typeof pkt.humidity === 'number'
            ? Number(pkt.humidity.toFixed(1))
            : pkt.sensorType === 'HUMIDITY' && typeof pkt.value === 'number'
              ? Number(pkt.value.toFixed(1))
              : null,
        soilMoisture:
          typeof pkt.soilMoisture === 'number'
            ? Number(pkt.soilMoisture.toFixed(1))
            : pkt.sensorType === 'SOIL_MOISTURE' && typeof pkt.value === 'number'
              ? Number(pkt.value.toFixed(1))
              : null,
        light:
          typeof pkt.light === 'number'
            ? Math.round(pkt.light)
            : pkt.sensorType === 'LIGHT' && typeof pkt.value === 'number'
              ? Math.round(pkt.value)
              : null,
        ph:
          typeof pkt.ph === 'number'
            ? Number(pkt.ph.toFixed(2))
            : pkt.sensorType === 'PH' && typeof pkt.value === 'number'
              ? Number(pkt.value.toFixed(2))
              : null,
        batteryLevel:
          typeof pkt.batteryLevel === 'number' ? Math.round(pkt.batteryLevel) : null,
        status: pkt.status || 'NORMAL',
        latitude: lat,
        longitude: lng,
      };

      if (dupIdx !== -1) {
        const prev = existingList[dupIdx];
        const merged: FlightReceivedPacketEntry = {
          ...prev,
          temperature: entry.temperature ?? prev.temperature,
          humidity: entry.humidity ?? prev.humidity,
          soilMoisture: entry.soilMoisture ?? prev.soilMoisture,
          light: entry.light ?? prev.light,
          ph: entry.ph ?? prev.ph,
          batteryLevel: entry.batteryLevel ?? prev.batteryLevel,
          status: entry.status !== 'NORMAL' ? entry.status : prev.status,
        };
        const updatedList = [...existingList];
        updatedList[dupIdx] = merged;
        state.receivedPacketsByUav[uavKey] = updatedList;
      } else {
        state.receivedPacketsByUav[uavKey] = [...existingList, entry];
      }

      const totalLogged = state.receivedPacketsByUav[uavKey].length;
      state.sessions = state.sessions.map((s) =>
        s.uavId === uavKey ? { ...s, packetsCollected: totalLogged } : s,
      );
      saveStoredReceivedPackets(state.receivedPacketsByUav);
      saveStoredSessions(state.sessions);
    },

    clearFlightPacketsForUav: (state, action: PayloadAction<string>) => {
      state.receivedPacketsByUav[action.payload] = [];
      saveStoredReceivedPackets(state.receivedPacketsByUav);
    },

    adjustUavBatteryManual: (
      state,
      action: PayloadAction<{ uavId: string; batteryPercent: number }>,
    ) => {
      const { uavId, batteryPercent } = action.payload;
      const clamped = Math.max(5, Math.min(100, Math.round(batteryPercent)));
      state.sessions = state.sessions.map((s) => {
        if (s.uavId !== uavId) return s;
        const nextStatus: FlightMonitorStatus =
          clamped <= 20 && s.status === 'FLYING' ? 'RETURNING' : s.status;
        return {
          ...s,
          batteryPercent: clamped,
          batteryVoltageV: Number((42 + (clamped / 100) * 10.4).toFixed(1)),
          status: nextStatus,
          segmentProgress:
            nextStatus === 'RETURNING' && s.status !== 'RETURNING' ? 0 : s.segmentProgress,
          lastTelemetryAt: new Date().toISOString(),
        };
      });
      saveStoredSessions(state.sessions);
      state.lastActionMessage = `Đã cập nhật mức pin của ${uavId} thành ${clamped}%${
        clamped <= 20 ? ' (Tự động kích hoạt chế độ Về trạm RTH do pin yếu!)' : ''
      }.`;
    },

    jumpToWaypoint: (
      state,
      action: PayloadAction<{ uavId: string; waypointOrder: number }>,
    ) => {
      const { uavId, waypointOrder } = action.payload;
      const timeStr = formatLocalYmdHms(new Date());
      state.sessions = state.sessions.map((s) => {
        if (s.uavId !== uavId) return s;
        const targetWp = s.waypoints.find((w) => w.order === waypointOrder);
        if (!targetWp) return s;

        const updatedWps = s.waypoints.map((w) => {
          if (w.order < waypointOrder) {
            return {
              ...w,
              visitState: 'COMPLETED' as const,
              reachedAt: w.reachedAt || timeStr,
            };
          }
          if (w.order === waypointOrder) {
            return {
              ...w,
              visitState:
                s.status === 'COLLECTION_ERROR'
                  ? ('ERROR' as const)
                  : ('ACTIVE' as const),
              reachedAt: timeStr,
            };
          }
          return {
            ...w,
            visitState: 'PENDING' as const,
            reachedAt: null,
          };
        });

        const completedCount = Math.max(0, waypointOrder - 1);
        const pct = Math.round((completedCount / Math.max(1, s.totalWaypoints)) * 100);

        return {
          ...s,
          latitude: targetWp.latitude,
          longitude: targetWp.longitude,
          altitudeM: targetWp.altitudeM,
          speedMs: targetWp.targetSpeedMs,
          currentWaypointOrder: waypointOrder,
          completedWaypoints: completedCount,
          segmentProgress: 0,
          progressPercent: pct,
          lastTelemetryAt: new Date().toISOString(),
          waypoints: updatedWps,
        };
      });
      saveStoredSessions(state.sessions);
      state.lastActionMessage = `Đã di chuyển ${uavId} tới Waypoint #${waypointOrder}.`;
    },

    setNoteFilterUav: (state, action: PayloadAction<string | 'ALL'>) => {
      state.noteFilter.uavId = action.payload;
    },

    setNoteFilterCategory: (
      state,
      action: PayloadAction<MissionNoteCategory | 'ALL'>,
    ) => {
      state.noteFilter.category = action.payload;
    },

    setNoteFilterPriority: (
      state,
      action: PayloadAction<MissionNotePriority | 'ALL'>,
    ) => {
      state.noteFilter.priority = action.payload;
    },

    setNoteFilterStatus: (
      state,
      action: PayloadAction<FlightMonitorStatus | 'ALL'>,
    ) => {
      state.noteFilter.flightStatus = action.payload;
    },

    toggleNoteFilterPinned: (state) => {
      state.noteFilter.onlyPinned = !state.noteFilter.onlyPinned;
    },

    setNoteSearchQuery: (state, action: PayloadAction<string>) => {
      state.noteFilter.searchQuery = action.payload;
    },

    resetNoteFilters: (state) => {
      state.noteFilter = {
        uavId: 'ALL',
        category: 'ALL',
        priority: 'ALL',
        flightStatus: 'ALL',
        onlyPinned: false,
        searchQuery: '',
      };
    },

    setEditingNoteId: (state, action: PayloadAction<number | null>) => {
      state.editingNoteId = action.payload;
    },

    togglePinNoteLocal: (state, action: PayloadAction<number>) => {
      state.notes = state.notes.map((n) =>
        n.id === action.payload
          ? { ...n, isPinned: !n.isPinned, updatedAt: new Date().toISOString() }
          : n,
      );
      saveStoredNotes(state.notes);
    },

    restoreFlightMonitorDefaults: (state) => {
      const { sessions, notes } = resetFlightMonitorDemoData();
      state.sessions = sessions;
      state.notes = notes;
      state.completedExportByUav = {};
      state.selectedUavId = 'UAV-ALPHA-01';
      state.editingNoteId = null;
      state.lastActionMessage =
        'Đã khôi phục toàn bộ dữ liệu mẫu cho 3 chuyến bay UAV và danh sách Note Mission (F16).';
    },

    syncPlannedMissionToMonitor: (
      state,
      action: PayloadAction<PlannedMissionSyncPayload>,
    ) => {
      state.sessions = upsertPlannedRouteIntoSessions(
        state.sessions,
        action.payload,
      );
      state.completedExportByUav[action.payload.uavId] = false;
      state.receivedPacketsByUav[action.payload.uavId] = [];
      saveStoredReceivedPackets(state.receivedPacketsByUav);
      state.selectedUavId = action.payload.uavId;
      state.isStreaming = true;
      state.lastActionMessage = `Đã đồng bộ lộ trình "${action.payload.missionName}" (${action.payload.waypoints.length} Waypoints) cho ${action.payload.uavId}.`;
    },

    clearFlightActionMessage: (state) => {
      state.lastActionMessage = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(initFlightMonitorData.pending, (state) => {
        state.loading = true;
      })
      .addCase(initFlightMonitorData.fulfilled, (state, action) => {
        state.loading = false;
        if (action.payload.sessions !== null) {
          const now = Date.now();
          const prevByUav = new Map(state.sessions.map((s) => [s.uavId, s]));
          const mergedSessions = action.payload.sessions.map((incoming) => {
            const existing = prevByUav.get(incoming.uavId);
            const isLiveLocked = (liveControlLockUntil[incoming.uavId] ?? 0) > now;
            const isTerminalOrControl =
              incoming.status === 'COMPLETED' ||
              incoming.status === 'ABORTED' ||
              incoming.status === 'EXPIRED' ||
              incoming.status === 'COLLECTION_ERROR';

            if (
              existing &&
              isLiveLocked &&
              existing.missionId === incoming.missionId &&
              !isTerminalOrControl &&
              (existing.status === 'FLYING' || existing.status === 'RETURNING')
            ) {
              return {
                ...incoming,
                status: existing.status,
                latitude: existing.latitude,
                longitude: existing.longitude,
                altitudeM: existing.altitudeM,
                speedMs: existing.speedMs,
                headingDeg: existing.headingDeg,
                batteryPercent: existing.batteryPercent,
                batteryVoltageV: existing.batteryVoltageV,
                currentWaypointOrder: existing.currentWaypointOrder,
                completedWaypoints: existing.completedWaypoints,
                totalWaypoints: existing.totalWaypoints,
                progressPercent: existing.progressPercent,
                distanceTraveledM: existing.distanceTraveledM,
                packetsCollected: existing.packetsCollected,
                lastTelemetryAt: existing.lastTelemetryAt,
                waypoints: existing.waypoints,
              };
            }

            return {
              ...incoming,
              headingDeg: incoming.headingDeg || existing?.headingDeg || 0,
            };
          });

          for (const s of mergedSessions) {
            state.completedExportByUav[s.uavId] =
              s.status === 'COMPLETED' || s.status === 'RETURNING';
            const loggedCount = (state.receivedPacketsByUav[s.uavId] ?? []).length;
            if (loggedCount > 0) {
              s.packetsCollected = loggedCount;
            }
          }
          state.sessions = mergedSessions;
        }
        state.notes = action.payload.notes;
      })
      .addCase(initFlightMonitorData.rejected, (state) => {
        state.loading = false;
      })
      .addCase(dispatchUavMission.fulfilled, (state, action) => {
        const res = action.payload;
        const nowIso = new Date().toISOString();
        const defaultExpIso = new Date(
          Date.now() + (res.fieldConfirmed ? 45 : 10) * 60_000,
        ).toISOString();
        state.sessions = state.sessions.map((s) => {
          if (s.missionId === res.missionId) {
            delete liveControlLockUntil[s.uavId];
            state.completedExportByUav[s.uavId] = false;
            state.receivedPacketsByUav[s.uavId] = [];
            saveStoredReceivedPackets(state.receivedPacketsByUav);
            return {
              ...s,
              status: 'STANDBY',
              backendStatus: res.status,
              fieldConfirmed: Boolean(res.fieldConfirmed),
              currentWaypointOrder: 1,
              completedWaypoints: 0,
              progressPercent: 0,
              waypoints: s.waypoints.map((wp) => ({
                ...wp,
                visitState: 'PENDING' as const,
                reachedAt: null,
              })),
              abortReason: null,
              estimatedFixMinutes: null,
              abortedAt: null,
              dispatchedAt: res.dispatchedAt ?? nowIso,
              fieldAckAt: res.fieldConfirmed ? nowIso : null,
              dispatchExpiresAt: res.dispatchExpiresAt ?? defaultExpIso,
              expireReason: null,
              errorReason: res.message,
            };
          }
          return s;
        });
        state.lastActionMessage = res.message;
      })
      .addCase(dispatchUavMission.rejected, (state, action) => {
        state.lastActionMessage =
          action.error.message || 'Không thể phát lệnh xuất kích xuống UAV.';
      })
      .addCase(abortUavMission.fulfilled, (state, action) => {
        const { missionId, reason, estimatedFixMinutes } = action.payload;
        const nowIso = new Date().toISOString();
        state.sessions = state.sessions.map((s) => {
          if (s.missionId !== missionId) return s;
          state.completedExportByUav[s.uavId] = false;
          return {
            ...s,
            status: 'ABORTED',
            backendStatus: 'ABORTED',
            fieldConfirmed: false,
            abortReason: reason,
            estimatedFixMinutes,
            abortedAt: nowIso,
            errorReason: reason,
          };
        });
        state.lastActionMessage = `Đã tạm hoãn chuyến bay #${missionId}: ${reason}`;
      })
      .addCase(abortUavMission.rejected, (state, action) => {
        state.lastActionMessage =
          action.error.message || 'Không thể ghi nhận tạm hoãn chuyến bay.';
      })
      .addCase(resolveUavMissionIssue.fulfilled, (state, action) => {
        const { missionId } = action.payload;
        state.sessions = state.sessions.map((s) => {
          if (s.missionId !== missionId) return s;
          state.completedExportByUav[s.uavId] = false;
          return {
            ...s,
            status: 'STANDBY',
            backendStatus: 'CREATED',
            fieldConfirmed: false,
            abortReason: null,
            estimatedFixMinutes: null,
            abortedAt: null,
            errorReason: null,
          };
        });
        state.lastActionMessage = `Đã xác nhận khắc phục xong sự cố cho nhiệm vụ #${missionId} — UAV sẵn sàng nhận lệnh mới.`;
      })
      .addCase(resolveUavMissionIssue.rejected, (state, action) => {
        state.lastActionMessage =
          action.error.message || 'Không thể cập nhật trạng thái khắc phục sự cố.';
      })
      .addCase(acknowledgeUavMission.fulfilled, (state, action) => {
        const { missionId, fieldAckAt, dispatchExpiresAt } = action.payload;
        state.sessions = state.sessions.map((s) =>
          s.missionId === missionId
            ? {
                ...s,
                fieldAckAt,
                dispatchExpiresAt,
                errorReason: 'Người trực trạm đã nhận lệnh & đang đi kiểm tra thực địa (tối đa 45 phút)',
              }
            : s,
        );
        state.lastActionMessage =
          'Đã nhận lệnh đi kiểm tra thực địa — Bạn có tối đa 45 phút để kiểm tra an toàn và chốt bay/hủy.';
      })
      .addCase(acknowledgeUavMission.rejected, (state, action) => {
        state.lastActionMessage =
          action.error.message || 'Không thể nhận lệnh kiểm tra thực địa (có thể lệnh đã hết hạn).';
      })
      .addCase(changeUavFlightStatus.fulfilled, (state, action) => {
        const { missionId, newStatus, customErrorReason } = action.payload;
        let restartedNote = '';
        state.sessions = state.sessions.map((s) => {
          if (s.missionId !== missionId) return s;
          if (newStatus === 'COMPLETED' || newStatus === 'RETURNING') {
            state.completedExportByUav[s.uavId] = true;
          } else if (newStatus === 'FLYING') {
            state.completedExportByUav[s.uavId] = false;
          }

          // Khi bấm "Đang bay" (FLYING) trên chuyến bay đã COMPLETED hoặc đã chạm WP cuối,
          // tự động reset lộ trình về Waypoint #1 -> #2 để không bị advanceFlightSessionTick giật ngược về RETURNING sau 2s.
          const isRouteFinished =
            s.status === 'COMPLETED' ||
            s.status === 'STANDBY' ||
            s.completedWaypoints >= s.totalWaypoints ||
            (s.currentWaypointOrder >= s.totalWaypoints && s.segmentProgress >= 1);
          const shouldRestartRoute = newStatus === 'FLYING' && isRouteFinished;
          const needsSafeBattery = newStatus === 'FLYING' && s.batteryPercent < 45;

          if (shouldRestartRoute || needsSafeBattery) {
            restartedNote = needsSafeBattery
              ? ' (Đã sạc pin an toàn 92% & xuất phát từ điểm #1)'
              : ' (Đã xuất phát lại từ điểm #1)';
          }

          if (shouldRestartRoute) {
            state.receivedPacketsByUav[s.uavId] = [];
            saveStoredReceivedPackets(state.receivedPacketsByUav);
            const firstWp = s.waypoints[0];
            const nextOrder = s.waypoints.length > 1 ? 2 : 1;
            const nextBattery = needsSafeBattery ? 92 : s.batteryPercent;
            const resetWaypoints = s.waypoints.map((wp, idx) => ({
              ...wp,
              visitState:
                idx === 0
                  ? ('COMPLETED' as const)
                  : idx === 1
                    ? ('ACTIVE' as const)
                    : ('PENDING' as const),
              reachedAt: idx === 0 ? formatLocalYmdHms(new Date()) : null,
            }));

            return {
              ...s,
              status: 'FLYING',
              latitude: firstWp ? firstWp.latitude : s.homeLatitude,
              longitude: firstWp ? firstWp.longitude : s.homeLongitude,
              altitudeM: firstWp ? firstWp.altitudeM : 30,
              speedMs: firstWp ? firstWp.targetSpeedMs : 8.5,
              batteryPercent: nextBattery,
              batteryVoltageV: Number((42 + (nextBattery / 100) * 10.4).toFixed(1)),
              currentWaypointOrder: nextOrder,
              completedWaypoints: 1,
              segmentProgress: 0,
              progressPercent: 0,
              distanceTraveledM: 0,
              errorReason: null,
              lastTelemetryAt: new Date().toISOString(),
              waypoints: resetWaypoints,
            };
          }

          const nextBattery = needsSafeBattery ? 92 : s.batteryPercent;
          const updatedWaypoints = s.waypoints.map((wp) => {
            if (wp.order === s.currentWaypointOrder) {
              return {
                ...wp,
                visitState:
                  newStatus === 'COLLECTION_ERROR'
                    ? ('ERROR' as const)
                    : ('ACTIVE' as const),
                errorPackets:
                  newStatus === 'COLLECTION_ERROR'
                    ? Math.max(5, wp.errorPackets + 4)
                    : wp.errorPackets,
              };
            }
            return wp;
          });

          return {
            ...s,
            status: newStatus,
            batteryPercent: nextBattery,
            batteryVoltageV: Number((42 + (nextBattery / 100) * 10.4).toFixed(1)),
            // Bắt đầu chặng RTH mới luôn từ alpha = 0 tại vị trí hiện tại (tránh teleport về Home)
            segmentProgress:
              newStatus === 'RETURNING' && s.status !== 'RETURNING'
                ? 0
                : s.segmentProgress,
            speedMs:
              newStatus === 'FLYING'
                ? 8.5
                : newStatus === 'RETURNING'
                  ? 10.2
                  : newStatus === 'COLLECTION_ERROR'
                    ? 0.3
                    : 0,
            packetErrors:
              newStatus === 'COLLECTION_ERROR'
                ? Math.max(8, s.packetErrors + 5)
                : s.packetErrors,
            errorReason:
              newStatus === 'COLLECTION_ERROR'
                ? customErrorReason ||
                  `Lỗi thu thập gói tin cảm biến tại Waypoint #${s.currentWaypointOrder} (Mất kết nối MQTT nút dưới đất & CRC Timeout)`
                : null,
            lastTelemetryAt: new Date().toISOString(),
            waypoints: updatedWaypoints,
          };
        });
        saveStoredSessions(state.sessions);
        const label = (FLIGHT_STATUS_CONFIG[newStatus] ?? FLIGHT_STATUS_CONFIG.STANDBY).label;
        state.lastActionMessage = `Đã chuyển trạng thái nhiệm vụ #${missionId} sang "${label}"${restartedNote}.`;
      })
      .addCase(addManualMissionNote.fulfilled, (state, action) => {
        state.notes = [action.payload, ...state.notes];
        state.lastActionMessage = `Đã lưu ghi chú thủ công (F16): "${action.payload.title}" kèm tọa độ GPS & trạng thái bay.`;
      })
      .addCase(editManualMissionNote.fulfilled, (state, action) => {
        const { noteId, updates } = action.payload;
        state.notes = state.notes.map((n) =>
          n.id === noteId ? { ...n, ...updates } : n,
        );
        state.editingNoteId = null;
        state.lastActionMessage = `Đã cập nhật thành công ghi chú #${noteId}.`;
      })
      .addCase(removeManualMissionNote.fulfilled, (state, action) => {
        state.notes = state.notes.filter((n) => n.id !== action.payload);
        if (state.editingNoteId === action.payload) {
          state.editingNoteId = null;
        }
        state.lastActionMessage = `Đã xóa ghi chú #${action.payload} khỏi nhật ký nhiệm vụ.`;
      })
      .addCase(createUAV.fulfilled, (state, action) => {
        const base = state.sessions.length > 0 ? state.sessions : loadStoredSessions();
        if (!base.some((s) => s.uavId === action.payload.id)) {
          const uav = action.payload;
          const seq = 70 + base.length + 1;
          const nowIso = new Date().toISOString();
          const newSession: UavFlightSession = {
            missionId: 700 + base.length + 1,
            missionCode: `MSN-2026-${String(seq).padStart(3, '0')}`,
            missionName: `Nhiệm vụ khảo sát định kỳ (${uav.id})`,
            uavId: uav.id,
            uavName: uav.name,
            uavModel: uav.model,
            zoneId: 1,
            zoneName: uav.location || 'Khu A - Trang Trại Công Nghệ Cao Đà Lạt',
            status: uav.status === 'ACTIVE' ? 'FLYING' : 'STANDBY',
            batteryPercent: uav.battery,
            batteryVoltageV: Number((42 + (uav.battery / 100) * 10.4).toFixed(1)),
            batteryTempC: 30.5,
            signalStrength: uav.signal || 95,
            altitudeM: uav.status === 'ACTIVE' ? 35 : 0,
            speedMs: uav.status === 'ACTIVE' ? 8 : 0,
            headingDeg: 45,
            satellites: 18,
            latitude: 11.9408,
            longitude: 108.4589,
            homeLatitude: 11.9408,
            homeLongitude: 108.4589,
            currentWaypointOrder: uav.status === 'ACTIVE' ? 2 : 1,
            completedWaypoints: uav.status === 'ACTIVE' ? 1 : 0,
            totalWaypoints: 3,
            segmentProgress: 0,
            progressPercent: 0,
            distanceTraveledM: 0,
            totalRouteDistanceM: 420,
            elapsedSeconds: 0,
            estimatedRemainingSeconds: 120,
            packetsCollected: 0,
            packetErrors: 0,
            errorReason: null,
            startedAt: nowIso,
            lastTelemetryAt: nowIso,
            waypoints: [
              {
                order: 1,
                label: 'WP-01 • Điểm xuất phát (TAKEOFF)',
                latitude: 11.9408,
                longitude: 108.4589,
                altitudeM: 35,
                targetSpeedMs: 8,
                visitState: uav.status === 'ACTIVE' ? 'COMPLETED' : 'PENDING',
                reachedAt: uav.status === 'ACTIVE' ? nowIso.slice(11, 19) : null,
                collectedPackets: 0,
                errorPackets: 0,
              },
              {
                order: 2,
                label: 'WP-02 • Điểm tuần tra trung tâm (NORMAL)',
                latitude: 11.9422,
                longitude: 108.4602,
                altitudeM: 45,
                targetSpeedMs: 8,
                visitState: uav.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING',
                reachedAt: null,
                collectedPackets: 0,
                errorPackets: 0,
              },
              {
                order: 3,
                label: 'WP-03 • Trạm thu hồi (LANDING)',
                latitude: 11.9431,
                longitude: 108.4594,
                altitudeM: 25,
                targetSpeedMs: 5,
                visitState: 'PENDING',
                reachedAt: null,
                collectedPackets: 0,
                errorPackets: 0,
              },
            ],
          };
          state.sessions = [...base, newSession];
          saveStoredSessions(state.sessions);
        }
      })
      .addCase(deleteUAV.fulfilled, (state, action) => {
        const base = state.sessions.length > 0 ? state.sessions : loadStoredSessions();
        const filtered = base.filter((s) => s.uavId !== action.payload);
        state.sessions = filtered;
        if (state.selectedUavId === action.payload) {
          state.selectedUavId = filtered[0]?.uavId ?? '';
        }
        saveStoredSessions(filtered);
      });
  },
});

export const {
  selectFlightUav,
  toggleTelemetryStream,
  tickAllFlightSessions,
  applyLiveUavTelemetry,
  recordLiveFlightPacket,
  clearFlightPacketsForUav,
  adjustUavBatteryManual,
  jumpToWaypoint,
  setNoteFilterUav,
  setNoteFilterCategory,
  setNoteFilterPriority,
  setNoteFilterStatus,
  toggleNoteFilterPinned,
  setNoteSearchQuery,
  resetNoteFilters,
  setEditingNoteId,
  togglePinNoteLocal,
  restoreFlightMonitorDefaults,
  syncPlannedMissionToMonitor,
  clearFlightActionMessage,
} = flightMonitorSlice.actions;

// ==================== SELECTORS ====================

const selectFlightMonitorRoot = (state: RootState) => state.flightMonitor;

export const selectAllFlightSessions = createSelector(
  [selectFlightMonitorRoot],
  (fm) => fm.sessions,
);

export const selectActiveFlightSession = createSelector(
  [selectFlightMonitorRoot],
  (fm): UavFlightSession | null => {
    if (fm.sessions.length === 0) return null;
    return (
      fm.sessions.find((s) => s.uavId === fm.selectedUavId) || fm.sessions[0]
    );
  },
);

export const selectFilteredMissionNotes = createSelector(
  [selectFlightMonitorRoot],
  (fm): MissionNote[] => {
    const { uavId, category, priority, flightStatus, onlyPinned, searchQuery } =
      fm.noteFilter;
    const q = searchQuery.trim().toLowerCase();

    return fm.notes
      .filter((note) => {
        if (uavId !== 'ALL' && note.uavId !== uavId) return false;
        if (category !== 'ALL' && note.category !== category) return false;
        if (priority !== 'ALL' && note.priority !== priority) return false;
        if (
          flightStatus !== 'ALL' &&
          note.flightStatusAtNote !== flightStatus
        ) {
          return false;
        }
        if (onlyPinned && !note.isPinned) return false;
        if (q) {
          const haystack =
            `${note.title} ${note.content} ${note.uavId} ${note.uavName} ${note.missionCode} ${note.zoneName} ${note.author}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return (
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      });
  },
);

export const selectFlightMonitorKpis = createSelector(
  [selectFlightMonitorRoot],
  (fm) => {
    const flyingCount = fm.sessions.filter((s) => s.status === 'FLYING').length;
    const returningCount = fm.sessions.filter(
      (s) => s.status === 'RETURNING',
    ).length;
    const errorCount = fm.sessions.filter(
      (s) => s.status === 'COLLECTION_ERROR',
    ).length;
    const avgBattery =
      fm.sessions.length > 0
        ? Math.round(
            fm.sessions.reduce((acc, s) => acc + s.batteryPercent, 0) /
              fm.sessions.length,
          )
        : 0;
    const totalNotes = fm.notes.length;
    const urgentNotes = fm.notes.filter((n) => n.priority === 'URGENT').length;

    return {
      flyingCount,
      returningCount,
      errorCount,
      avgBattery,
      totalNotes,
      urgentNotes,
    };
  },
);

export default flightMonitorSlice.reducer;

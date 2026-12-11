import { describe, expect, it } from 'vitest';
import flightMonitorReducer, {
  applyLiveUavTelemetry,
  initFlightMonitorData,
  recordLiveFlightPacket,
  selectFlightUav,
  type FlightMonitorState,
} from '../flightMonitorSlice';
import type { UavFlightSession } from '../../../types/flightMonitor';

function createSession(overrides: Partial<UavFlightSession> = {}): UavFlightSession {
  return {
    missionId: 101,
    missionCode: 'MSN-101',
    missionName: 'Mission-DaLat-Survey',
    uavId: 'UAV-ALPHA-01',
    uavName: 'UAV Thu Thập Alpha 01',
    uavModel: 'DJI Matrice 300 RTK',
    zoneId: 1,
    zoneName: 'Khu Vực 1 - Đà Lạt',
    status: 'FLYING',
    batteryPercent: 99.5,
    batteryVoltageV: 52.3,
    batteryTempC: 30,
    signalStrength: 92,
    altitudeM: 33.9,
    speedMs: 6.7,
    headingDeg: 112,
    satellites: 18,
    latitude: 11.93942,
    longitude: 108.46724,
    homeLatitude: 11.9389,
    homeLongitude: 108.4654,
    currentWaypointOrder: 4,
    completedWaypoints: 3,
    totalWaypoints: 6,
    segmentProgress: 0,
    progressPercent: 72,
    distanceTraveledM: 320,
    totalRouteDistanceM: 450,
    elapsedSeconds: 45,
    estimatedRemainingSeconds: 40,
    packetsCollected: 40,
    packetErrors: 0,
    errorReason: null,
    startedAt: '2026-12-10T12:00:00.000Z',
    lastTelemetryAt: '2026-12-10T12:01:00.000Z',
    waypoints: [1, 2, 3, 4, 5, 6].map((order) => ({
      order,
      label: `WP-0${order}`,
      latitude: 11.9389 + order * 0.0002,
      longitude: 108.4654 + order * 0.0002,
      altitudeM: 35,
      targetSpeedMs: 8,
      visitState: order <= 3 ? 'COMPLETED' : order === 4 ? 'ACTIVE' : 'PENDING',
      reachedAt: null,
      collectedPackets: 0,
      errorPackets: 0,
    })),
    ...overrides,
  };
}

describe('flightMonitorSlice telemetry stability', () => {
  it('giữ tiến độ đơn điệu khi nhận SSE telemetry trong cùng chuyến bay', () => {
    const initialSession = createSession({
      completedWaypoints: 4,
      currentWaypointOrder: 5,
      progressPercent: 80,
    });
    const initialState: FlightMonitorState = {
      sessions: [initialSession],
      selectedUavId: 'UAV-ALPHA-01',
      isStreaming: true,
      completedExportByUav: {},
      receivedPacketsByUav: {},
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

    const regressedPacketState = flightMonitorReducer(
      initialState,
      applyLiveUavTelemetry({
        missionId: 101,
        uavId: 'UAV-ALPHA-01',
        latitude: 11.9399,
        longitude: 108.4675,
        altitudeM: 35,
        speedMs: 7.2,
        batteryPercent: 99.1,
        headingDeg: 115,
        currentWaypointOrder: 4,
        completedWaypoints: 3,
        totalWaypoints: 6,
        progressPercent: 72,
        status: 'FLYING',
      }),
    );

    const updated = regressedPacketState.sessions[0];
    expect(updated.completedWaypoints).toBe(4);
    expect(updated.currentWaypointOrder).toBe(5);
    expect(updated.progressPercent).toBe(80);
  });

  it('không ghi đè dữ liệu telemetry live hoặc reset headingDeg khi polling initFlightMonitorData chạy định kỳ', () => {
    const baseState: FlightMonitorState = {
      sessions: [createSession({ progressPercent: 60 })],
      selectedUavId: 'UAV-ALPHA-01',
      isStreaming: true,
      completedExportByUav: {},
      receivedPacketsByUav: {},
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

    // Kích hoạt live lock thông qua SSE telemetry
    const liveState = flightMonitorReducer(
      baseState,
      applyLiveUavTelemetry({
        missionId: 101,
        uavId: 'UAV-ALPHA-01',
        latitude: 11.9401,
        longitude: 108.4676,
        altitudeM: 36.2,
        speedMs: 8.1,
        batteryPercent: 99.2,
        headingDeg: 128,
        currentWaypointOrder: 4,
        completedWaypoints: 3,
        totalWaypoints: 6,
        progressPercent: 68,
        status: 'FLYING',
      }),
    );

    // Polling REST trả về snapshot lệch (completedWaypoints = 4, headingDeg = 0, tọa độ cũ hơn)
    const staleSnapshot = createSession({
      latitude: 11.9389,
      longitude: 108.4654,
      headingDeg: 0,
      completedWaypoints: 4,
      progressPercent: 83,
      batteryPercent: 99,
    });

    const afterPollState = flightMonitorReducer(
      liveState,
      initFlightMonitorData.fulfilled(
        { sessions: [staleSnapshot], notes: [] },
        'req-1',
        undefined,
      ),
    );

    const session = afterPollState.sessions[0];
    expect(session.completedWaypoints).toBe(3);
    expect(session.progressPercent).toBe(68);
    expect(session.headingDeg).toBe(128);
    expect(session.latitude).toBe(11.9401);
    expect(session.longitude).toBe(108.4676);
  });

  it('ghi nhận từng gói tin theo năm-tháng-ngày giờ:phút:giây và bật cờ xuất Excel ngay khi chuyển sang RETURNING', () => {
    const baseState: FlightMonitorState = {
      sessions: [createSession({ uavId: 'UAV-BETA-02', zoneId: 2, zoneName: 'Khu Vực 2 - Đồng Nai' })],
      selectedUavId: 'UAV-BETA-02',
      isStreaming: true,
      completedExportByUav: {},
      receivedPacketsByUav: {},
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

    const afterPkt1 = flightMonitorReducer(
      baseState,
      recordLiveFlightPacket({
        uavId: 'UAV-BETA-02',
        sensorCode: 'DEV-Z2-001',
        stationCode: 'DEV-Z2-001',
        zoneId: 2,
        receivedAt: '2026-12-10 23:45:02',
        temperature: 30.8,
        humidity: 62.6,
        soilMoisture: 71.3,
        light: 23,
        ph: 6.32,
        batteryLevel: 91,
        status: 'NORMAL',
      }),
    );

    const afterPkt2 = flightMonitorReducer(
      afterPkt1,
      recordLiveFlightPacket({
        uavId: 'UAV-BETA-02',
        sensorCode: 'DEV-Z2-002',
        stationCode: 'DEV-Z2-002',
        zoneId: 2,
        receivedAt: '2026-12-10 23:45:14',
        temperature: 31.2,
        humidity: 62.1,
        soilMoisture: 72.7,
        light: 25,
        ph: 6.41,
        batteryLevel: 90,
        status: 'NORMAL',
      }),
    );

    expect(afterPkt2.receivedPacketsByUav['UAV-BETA-02']).toHaveLength(2);
    expect(afterPkt2.receivedPacketsByUav['UAV-BETA-02'][0].receivedAt).toBe('2026-12-10 23:45:02');
    expect(afterPkt2.receivedPacketsByUav['UAV-BETA-02'][1].receivedAt).toBe('2026-12-10 23:45:14');
    expect(afterPkt2.sessions[0].packetsCollected).toBe(2);

    const returningState = flightMonitorReducer(
      afterPkt2,
      applyLiveUavTelemetry({
        missionId: 101,
        uavId: 'UAV-BETA-02',
        latitude: 10.9334,
        longitude: 107.2328,
        altitudeM: 25,
        speedMs: 8.5,
        batteryPercent: 98.9,
        headingDeg: 270,
        currentWaypointOrder: 4,
        completedWaypoints: 4,
        totalWaypoints: 4,
        progressPercent: 96,
        status: 'RETURNING',
      }),
    );

    expect(returningState.sessions[0].status).toBe('RETURNING');
    expect(returningState.completedExportByUav['UAV-BETA-02']).toBe(true);
    expect(returningState.sessions[0].waypoints[3].reachedAt).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
  });

  it('cho phép 3 UAV bay đồng thời tại 3 khu vực mà không cướp selectedUavId hay làm nhiễu thông báo giữa các khu vực', () => {
    const initialState: FlightMonitorState = {
      sessions: [
        createSession({ missionId: 101, uavId: 'UAV-ALPHA-01', zoneId: 1, status: 'STANDBY', progressPercent: 0 }),
        createSession({ missionId: 102, uavId: 'UAV-BETA-02', zoneId: 2, status: 'STANDBY', progressPercent: 0 }),
        createSession({ missionId: 103, uavId: 'UAV-GAMMA-03', zoneId: 3, status: 'STANDBY', progressPercent: 0 }),
      ],
      selectedUavId: 'UAV-ALPHA-01',
      isStreaming: true,
      completedExportByUav: {},
      receivedPacketsByUav: {},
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

    // UAV-BETA-02 và UAV-GAMMA-03 phát telemetry trực tiếp trong khi người dùng đang xem UAV-ALPHA-01
    let state = flightMonitorReducer(
      initialState,
      applyLiveUavTelemetry({
        missionId: 102,
        uavId: 'UAV-BETA-02',
        latitude: 10.9355,
        longitude: 107.2319,
        altitudeM: 42.7,
        speedMs: 9.3,
        batteryPercent: 99.8,
        headingDeg: 0,
        currentWaypointOrder: 2,
        completedWaypoints: 1,
        totalWaypoints: 4,
        progressPercent: 16,
        status: 'FLYING',
      }),
    );

    state = flightMonitorReducer(
      state,
      applyLiveUavTelemetry({
        missionId: 103,
        uavId: 'UAV-GAMMA-03',
        latitude: 20.829,
        longitude: 104.6442,
        altitudeM: 38.0,
        speedMs: 8.0,
        batteryPercent: 99.7,
        headingDeg: 180,
        currentWaypointOrder: 2,
        completedWaypoints: 1,
        totalWaypoints: 4,
        progressPercent: 20,
        status: 'FLYING',
      }),
    );

    expect(state.selectedUavId).toBe('UAV-ALPHA-01');
    expect(state.lastActionMessage).toBeNull();
    expect(state.sessions.find((s) => s.uavId === 'UAV-BETA-02')?.status).toBe('FLYING');
    expect(state.sessions.find((s) => s.uavId === 'UAV-GAMMA-03')?.status).toBe('FLYING');

    // Khi UAV-ALPHA-01 cũng cất cánh cùng lúc, cả 3 UAV đều ở trạng thái FLYING và banner chỉ hiện của UAV đang chọn
    state = flightMonitorReducer(
      state,
      applyLiveUavTelemetry({
        missionId: 101,
        uavId: 'UAV-ALPHA-01',
        latitude: 11.9395,
        longitude: 108.4656,
        altitudeM: 35.0,
        speedMs: 8.5,
        batteryPercent: 99.9,
        headingDeg: 45,
        currentWaypointOrder: 2,
        completedWaypoints: 1,
        totalWaypoints: 4,
        progressPercent: 25,
        status: 'FLYING',
      }),
    );

    expect(state.selectedUavId).toBe('UAV-ALPHA-01');
    expect(state.lastActionMessage).toContain('UAV-ALPHA-01');
    expect(state.sessions.every((s) => s.status === 'FLYING')).toBe(true);

    // Chuyển sang tab UAV-BETA-02 sẽ dọn banner live cũ của UAV-ALPHA-01
    state = flightMonitorReducer(state, selectFlightUav('UAV-BETA-02'));
    expect(state.selectedUavId).toBe('UAV-BETA-02');
    expect(state.lastActionMessage).toBeNull();
  });

  it('không xóa gói tin cảm biến đầu tiên (DEV-Z2-001) nếu UAV_SENSOR_COLLECTED đến trước gói telemetry cất cánh từ STANDBY', () => {
    const startSec = Math.floor(new Date('2026-12-11T01:19:12').getTime() / 1000);
    const initialState: FlightMonitorState = {
      sessions: [
        createSession({
          missionId: 202,
          uavId: 'UAV-BETA-02',
          zoneId: 2,
          zoneName: 'Khu Vực 2 - Đồng Nai',
          status: 'STANDBY',
          progressPercent: 0,
        }),
      ],
      selectedUavId: 'UAV-BETA-02',
      isStreaming: true,
      completedExportByUav: {},
      receivedPacketsByUav: {
        'UAV-BETA-02': [
          {
            packetId: 'old-flight-pkt',
            missionId: 202,
            uavId: 'UAV-BETA-02',
            zoneId: 2,
            zoneName: 'Khu Vực 2 - Đồng Nai',
            stationCode: 'DEV-Z2-004',
            sensorCode: 'DEV-Z2-004',
            receivedAt: '2026-12-11 01:10:00',
            temperature: 29.5,
            humidity: 64.0,
            soilMoisture: 70.0,
            light: 20,
            ph: 6.3,
            batteryLevel: 92,
            status: 'NORMAL',
            latitude: 10.9376,
            longitude: 107.2323,
          },
        ],
      },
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

    // 1. Gói tin DEV-Z2-001 tại WP1 đến ngay lúc 01:19:12 trước khi gói telemetry TAKEOFF tới
    const afterFirstPacket = flightMonitorReducer(
      initialState,
      recordLiveFlightPacket({
        missionId: 202,
        uavId: 'UAV-BETA-02',
        sensorCode: 'DEV-Z2-001',
        stationCode: 'DEV-Z2-001',
        zoneId: 2,
        receivedAt: '2026-12-11 01:19:12',
        temperature: 30.0,
        humidity: 65.0,
        soilMoisture: 71.3,
        light: 28,
        ph: 6.27,
        batteryLevel: 90,
        status: 'NORMAL',
      }),
    );

    // 2. Gói telemetry Frame #1 (TAKEOFF -> FLYING) đến sau vài ms
    const afterTakeoffTelemetry = flightMonitorReducer(
      afterFirstPacket,
      applyLiveUavTelemetry({
        missionId: 202,
        uavId: 'UAV-BETA-02',
        latitude: 10.9334,
        longitude: 107.2319,
        altitudeM: 35,
        speedMs: 9.0,
        batteryPercent: 100,
        headingDeg: 0,
        currentWaypointOrder: 2,
        completedWaypoints: 1,
        totalWaypoints: 4,
        progressPercent: 0,
        status: 'FLYING',
        timestamp: startSec,
      }),
    );

    const packets = afterTakeoffTelemetry.receivedPacketsByUav['UAV-BETA-02'];
    expect(packets).toHaveLength(1);
    expect(packets[0].stationCode).toBe('DEV-Z2-001');
    expect(packets[0].receivedAt).toBe('2026-12-11 01:19:12');
    expect(afterTakeoffTelemetry.sessions[0].packetsCollected).toBe(1);
  });
});

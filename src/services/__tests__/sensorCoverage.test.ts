import { describe, expect, it } from 'vitest';
import {
  SENSOR_COLLECTION_RADIUS_M,
  analyzeRouteSensorCoverage,
  getSensorsInUavRange,
  pointToSegmentDistanceMeters,
} from '../sensorCoverage';
import { PRESET_DEMO_WAYPOINTS } from '../../store/slices/waypointSlice';
import flightMonitorReducer, {
  recordLiveFlightPacket,
  type FlightMonitorState,
} from '../../store/slices/flightMonitorSlice';
import type { UavFlightSession } from '../../types/flightMonitor';

function makeSession(overrides: Partial<UavFlightSession> = {}): UavFlightSession {
  return {
    missionId: 10,
    missionCode: 'MSN-10',
    missionName: 'Test Zone 1',
    uavId: 'UAV-ALPHA-01',
    uavName: 'Alpha 01',
    uavModel: 'DJI M300',
    zoneId: 1,
    zoneName: 'Zone A1',
    status: 'FLYING',
    batteryPercent: 90,
    batteryVoltageV: 50,
    batteryTempC: 30,
    signalStrength: 95,
    altitudeM: 35,
    speedMs: 8,
    headingDeg: 90,
    satellites: 16,
    latitude: 11.9386,
    longitude: 108.4650,
    homeLatitude: 11.9389,
    homeLongitude: 108.4654,
    currentWaypointOrder: 2,
    completedWaypoints: 1,
    totalWaypoints: 4,
    segmentProgress: 0.2,
    progressPercent: 25,
    distanceTraveledM: 80,
    totalRouteDistanceM: 320,
    elapsedSeconds: 10,
    estimatedRemainingSeconds: 30,
    packetsCollected: 0,
    lastTelemetryAt: '2026-12-11T00:00:00Z',
    waypoints: [],
    ...overrides,
  };
}

describe('sensorCoverage — bán kính thu gói tin cảm biến', () => {
  it('tính đúng khoảng cách từ cảm biến tới đoạn đường bay', () => {
    const d = pointToSegmentDistanceMeters(
      11.9391,
      108.4658,
      11.9386,
      108.4650,
      11.9396,
      108.4666,
    );
    expect(d).toBeLessThan(2);
  });

  it('lộ trình mẫu Preset Zone 1 đi qua tất cả 4 vòng tròn cảm biến', () => {
    const result = analyzeRouteSensorCoverage(PRESET_DEMO_WAYPOINTS, 1, SENSOR_COLLECTION_RADIUS_M);
    expect(result.totalSensors).toBe(4);
    expect(result.allCovered).toBe(true);
    expect(result.missedSensors).toHaveLength(0);
  });

  it('báo thiếu cảm biến (mất gói tin) nếu lộ trình không đi vào tất cả vòng tròn', () => {
    const partialRoute = [
      { latitude: 11.9386, longitude: 108.4650 },
      { latitude: 11.9388, longitude: 108.4652 },
    ];
    const result = analyzeRouteSensorCoverage(partialRoute, 1, SENSOR_COLLECTION_RADIUS_M);
    expect(result.allCovered).toBe(false);
    expect(result.coveredSensors).toContain('DEV-Z1-001-TEMP');
    expect(result.missedSensors.map((m) => m.code)).toContain('DEV-Z1-004-LIGHT');
  });

  it('getSensorsInUavRange chỉ trả về cảm biến khi UAV ở trong bán kính', () => {
    const inside = getSensorsInUavRange(11.9386, 108.4650, 1, SENSOR_COLLECTION_RADIUS_M);
    expect(inside.map((s) => s.code)).toContain('DEV-Z1-001-TEMP');

    const outside = getSensorsInUavRange(11.9450, 108.4750, 1, SENSOR_COLLECTION_RADIUS_M);
    expect(outside).toHaveLength(0);
  });

  it('chỉ thu gói tin mới khi UAV bay vào trong vòng tròn cảm biến', () => {
    const baseState = (session: UavFlightSession): FlightMonitorState => ({
      sessions: [session],
      selectedUavId: session.uavId,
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
    });

    // UAV ở xa cảm biến (> 75m) -> từ chối nhận gói tin từ cảm biến
    const farState = flightMonitorReducer(
      baseState(makeSession({ latitude: 11.9430, longitude: 108.4720 })),
      recordLiveFlightPacket({
        uavId: 'UAV-ALPHA-01',
        sensorCode: 'DEV-Z1-001-TEMP',
        stationCode: 'DEV-Z1-001',
        zoneId: 1,
        temperature: 26.5,
        fromDirectSensor: true,
      }),
    );
    expect(farState.receivedPacketsByUav['UAV-ALPHA-01'] ?? []).toHaveLength(0);

    // UAV bay vào đúng tâm cảm biến DEV-Z1-001-TEMP (<= 75m) -> thu được gói tin mới
    const nearState = flightMonitorReducer(
      baseState(makeSession({ latitude: 11.9386, longitude: 108.4650 })),
      recordLiveFlightPacket({
        uavId: 'UAV-ALPHA-01',
        sensorCode: 'DEV-Z1-001-TEMP',
        stationCode: 'DEV-Z1-001',
        zoneId: 1,
        temperature: 26.5,
        fromDirectSensor: true,
      }),
    );
    expect(nearState.receivedPacketsByUav['UAV-ALPHA-01']).toHaveLength(1);
    expect(nearState.sessions[0].packetsCollected).toBe(1);
  });
});

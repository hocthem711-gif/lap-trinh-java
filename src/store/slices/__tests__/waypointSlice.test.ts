import { beforeEach, describe, expect, it } from 'vitest';
import waypointReducer, {
  addWaypoint,
  clearWaypoints,
  fetchZoneBoundsFromBackend,
  insertWaypointAfter,
  removeWaypoint,
  resetZoneBounds,
  saveZoneBoundsToBackend,
  scaleZoneBounds,
  updateZoneBounds,
  ZONE_GEOFENCE_BOUNDS,
} from '../waypointSlice';

describe('waypointSlice — dynamic zone resizing & waypoint editing', () => {
  beforeEach(() => {
    // Reset to clean initial state before each test
    let state = waypointReducer(undefined, { type: '@@INIT' });
    state = waypointReducer(state, clearWaypoints());
    waypointReducer(state, resetZoneBounds(1));
  });

  it('expands zone bounds and clears out-of-bounds flags on covered waypoints', () => {
    let state = waypointReducer(undefined, { type: '@@INIT' });
    state = waypointReducer(state, clearWaypoints());
    state = waypointReducer(state, resetZoneBounds(1));

    // Place a waypoint slightly outside default Zone 1 maxLat (11.9406)
    state = waypointReducer(
      state,
      addWaypoint({ latitude: 11.9415, longitude: 108.4663 }),
    );
    expect(state.waypoints).toHaveLength(1);
    expect(state.waypoints[0].isOutOfBounds).toBe(true);

    // Expand Zone 1 by +100% (factor = 2.0) -> now covers 11.9415
    state = waypointReducer(state, scaleZoneBounds({ zoneId: 1, factor: 2 }));
    expect(state.zoneBounds[1].maxLat).toBeGreaterThan(11.9415);
    expect(state.waypoints[0].isOutOfBounds).toBe(false);
  });

  it('shrinks zone bounds and flags waypoints that fall outside', () => {
    let state = waypointReducer(undefined, { type: '@@INIT' });
    state = waypointReducer(state, clearWaypoints());
    state = waypointReducer(state, resetZoneBounds(1));

    // Near top edge of default Zone 1
    state = waypointReducer(
      state,
      addWaypoint({ latitude: 11.9405, longitude: 108.4663 }),
    );
    expect(state.waypoints[0].isOutOfBounds).toBe(false);

    // Shrink Zone 1 by 50%
    state = waypointReducer(state, scaleZoneBounds({ zoneId: 1, factor: 0.5 }));
    expect(state.waypoints[0].isOutOfBounds).toBe(true);

    // Reset back to default
    state = waypointReducer(state, resetZoneBounds(1));
    expect(state.zoneBounds[1]).toEqual(ZONE_GEOFENCE_BOUNDS[1]);
    expect(state.waypoints[0].isOutOfBounds).toBe(false);
  });

  it('sanitizes inverted or collapsed bounds in updateZoneBounds', () => {
    let state = waypointReducer(undefined, { type: '@@INIT' });
    state = waypointReducer(
      state,
      updateZoneBounds({
        zoneId: 1,
        minLat: 11.9400,
        maxLat: 11.9400,
        minLng: 108.4680,
        maxLng: 108.4650, // intentionally inverted
      }),
    );

    expect(state.zoneBounds[1].maxLat).toBeGreaterThan(state.zoneBounds[1].minLat);
    expect(state.zoneBounds[1].maxLng).toBeGreaterThan(state.zoneBounds[1].minLng);
  });

  it('inserts a waypoint after a given ID and removes waypoints while renumbering 1..N', () => {
    let state = waypointReducer(undefined, { type: '@@INIT' });
    state = waypointReducer(state, clearWaypoints());

    state = waypointReducer(state, addWaypoint({ latitude: 11.9388, longitude: 108.4652 }));
    state = waypointReducer(state, addWaypoint({ latitude: 11.9400, longitude: 108.4670 }));
    expect(state.waypoints.map((w) => w.order)).toEqual([1, 2]);

    const firstId = state.waypoints[0].id;
    state = waypointReducer(state, insertWaypointAfter(firstId));
    expect(state.waypoints).toHaveLength(3);
    expect(state.waypoints.map((w) => w.order)).toEqual([1, 2, 3]);
    // Midpoint latitude between 11.9388 and 11.9400
    expect(state.waypoints[1].latitude).toBeCloseTo(11.9394, 5);

    const middleId = state.waypoints[1].id;
    state = waypointReducer(state, removeWaypoint(middleId));
    expect(state.waypoints).toHaveLength(2);
    expect(state.waypoints.map((w) => w.order)).toEqual([1, 2]);
  });

  it('syncs zoneBounds from backend fetchZoneBoundsFromBackend and saveZoneBoundsToBackend', () => {
    let state = waypointReducer(undefined, { type: '@@INIT' });
    state = waypointReducer(state, clearWaypoints());
    state = waypointReducer(state, addWaypoint({ latitude: 11.9420, longitude: 108.4690 }));
    expect(state.waypoints[0].isOutOfBounds).toBe(true);

    state = waypointReducer(state, {
      type: fetchZoneBoundsFromBackend.fulfilled.type,
      payload: {
        1: {
          ...ZONE_GEOFENCE_BOUNDS[1],
          minLat: 11.9370,
          maxLat: 11.9430,
          minLng: 108.4630,
          maxLng: 108.4700,
        },
      },
    });
    expect(state.zoneBounds[1].maxLat).toBe(11.943);
    expect(state.waypoints[0].isOutOfBounds).toBe(false);

    state = waypointReducer(state, {
      type: saveZoneBoundsToBackend.fulfilled.type,
      meta: { arg: 1 },
      payload: {
        ...ZONE_GEOFENCE_BOUNDS[1],
        minLat: 11.9380,
        maxLat: 11.9410,
        minLng: 108.4640,
        maxLng: 108.4685,
      },
    });
    expect(state.zoneBounds[1].maxLat).toBe(11.941);
    expect(state.waypoints[0].isOutOfBounds).toBe(true);
  });
});

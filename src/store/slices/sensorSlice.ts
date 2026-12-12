import { createSlice, createAsyncThunk, createSelector } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { SensorNode, SensorStatus, SensorType } from '../../types';
import { sensorApi } from '../../services/api';

/**
 * Sensor Slice — Quản lý cảm biến & gán vào Zone
 * Task: LTJ-9 - Sprint 2
 * Author: Quatrungvoon (Nguyễn Trường An)
 */

interface SensorState {
  sensors: SensorNode[];
  selectedFarmId: number | null;
  selectedZoneId: number | null;
  typeFilter: string;
  loading: boolean;
  error: string | null;
}

const initialState: SensorState = {
  sensors: [],
  selectedFarmId: 1,
  selectedZoneId: 1,
  typeFilter: 'ALL',
  loading: false,
  error: null,
};

// Async Thunks
export const fetchAllSensors = createAsyncThunk('sensor/fetchAll', async () => {
  return await sensorApi.getAll();
});

export const fetchSensorsByZone = createAsyncThunk(
  'sensor/fetchByZone',
  async (zoneId: number) => {
    return await sensorApi.getByZoneId(zoneId);
  }
);

export const addSensor = createAsyncThunk(
  'sensor/add',
  async (sensor: {
    sensorCode: string;
    name?: string;
    sensorType: SensorType;
    zoneId: number;
    zoneName: string;
    latitude?: number;
    longitude?: number;
  }) => {
    return await sensorApi.create({
      ...sensor,
      status: 'ACTIVE',
    });
  }
);

export const updateSensor = createAsyncThunk(
  'sensor/update',
  async ({
    id,
    data,
  }: {
    id: number;
    data: {
      sensorCode: string;
      name?: string;
      sensorType: SensorType;
      zoneId: number;
      zoneName?: string;
      status?: SensorStatus;
      latitude?: number;
      longitude?: number;
    };
  }) => {
    return await sensorApi.update(id, data);
  }
);

export const removeSensor = createAsyncThunk('sensor/remove', async (id: number) => {
  await sensorApi.delete(id);
  return id;
});

const sensorSlice = createSlice({
  name: 'sensor',
  initialState,
  reducers: {
    setSelectedFarmId: (state, action: PayloadAction<number | null>) => {
      state.selectedFarmId = action.payload;
      state.selectedZoneId = null;
    },
    setSelectedZoneId: (state, action: PayloadAction<number | null>) => {
      state.selectedZoneId = action.payload;
    },
    setTypeFilter: (state, action: PayloadAction<string>) => {
      state.typeFilter = action.payload;
    },
    clearSensorError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchAllSensors.pending, (state) => { state.loading = true; state.error = null; })
      .addCase(fetchAllSensors.fulfilled, (state, action) => { state.loading = false; state.sensors = action.payload; })
      .addCase(fetchAllSensors.rejected, (state, action) => { state.loading = false; state.error = action.error.message || 'Lỗi tải danh sách cảm biến'; });
    builder
      .addCase(fetchSensorsByZone.pending, (state) => { state.loading = true; })
      .addCase(fetchSensorsByZone.fulfilled, (state, action) => { state.loading = false; state.sensors = action.payload; })
      .addCase(fetchSensorsByZone.rejected, (state, action) => { state.loading = false; state.error = action.error.message || 'Lỗi tải cảm biến theo Zone'; });
    builder
      .addCase(addSensor.fulfilled, (state, action) => {
        state.error = null;
        state.sensors.push(action.payload);
      })
      .addCase(addSensor.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể thêm cảm biến';
      });
    builder
      .addCase(updateSensor.fulfilled, (state, action) => {
        state.error = null;
        const idx = state.sensors.findIndex((s) => s.id === action.payload.id);
        if (idx !== -1) state.sensors[idx] = action.payload;
      })
      .addCase(updateSensor.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể cập nhật cảm biến';
      });
    builder
      .addCase(removeSensor.fulfilled, (state, action) => {
        state.error = null;
        state.sensors = state.sensors.filter(s => s.id !== action.payload);
      })
      .addCase(removeSensor.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể xóa cảm biến';
      });
  },
});

export const { setSelectedFarmId, setSelectedZoneId, setTypeFilter, clearSensorError } = sensorSlice.actions;

// Memoized Selectors (createSelector)
const selectSensorState = (state: { sensor: SensorState }) => state.sensor;

export const selectFilteredSensors = createSelector(
  [selectSensorState],
  ({ sensors, selectedZoneId, typeFilter }) =>
    sensors.filter(s => {
      const matchesZone = !selectedZoneId || s.zoneId === selectedZoneId;
      const isMultiSensorStation = /^DEV-Z\d+-\d+/i.test(s.sensorCode);
      const matchesType =
        typeFilter === 'ALL' ||
        s.sensorType === typeFilter ||
        (typeFilter === 'PH' && isMultiSensorStation);
      return matchesZone && matchesType;
    }),
);

export default sensorSlice.reducer;

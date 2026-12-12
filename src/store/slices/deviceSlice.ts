import { createSlice, createAsyncThunk, createSelector } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { UAV, Gateway } from '../../types';
import { uavApi, gatewayApi } from '../../services/api';

/**
 * Device Slice — Quản lý danh sách UAV & Gateway
 * Task: LTJ-9 - Sprint 2
 * Author: Quatrungvoon (Nguyễn Trường An)
 */

export type DeviceTab = 'uav' | 'gateway';

interface DeviceState {
  uavs: UAV[];
  gateways: Gateway[];
  activeTab: DeviceTab;
  searchQuery: string;
  statusFilter: string;
  loading: boolean;
  error: string | null;
}

const initialState: DeviceState = {
  uavs: [],
  gateways: [],
  activeTab: 'uav',
  searchQuery: '',
  statusFilter: 'ALL',
  loading: false,
  error: null,
};

// Async Thunks
export const fetchUAVs = createAsyncThunk('device/fetchUAVs', async () => {
  return await uavApi.getAll();
});

export const fetchGateways = createAsyncThunk('device/fetchGateways', async () => {
  return await gatewayApi.getAll();
});

export const createUAV = createAsyncThunk(
  'device/createUAV',
  async (uav: Omit<UAV, 'id' | 'lastSeen'> & { id?: string }) => {
    return await uavApi.create(uav);
  }
);

export const updateUAV = createAsyncThunk(
  'device/updateUAV',
  async ({ id, data }: { id: string; data: Partial<Omit<UAV, 'id' | 'lastSeen'>> }) => {
    return await uavApi.update(id, data);
  }
);

export const createGateway = createAsyncThunk(
  'device/createGateway',
  async (gw: Omit<Gateway, 'id' | 'lastPing'> & { id?: string }) => {
    return await gatewayApi.create(gw);
  }
);

export const updateGateway = createAsyncThunk(
  'device/updateGateway',
  async ({ id, data }: { id: string; data: Partial<Omit<Gateway, 'id' | 'lastPing'>> }) => {
    return await gatewayApi.update(id, data);
  }
);

export const deleteUAV = createAsyncThunk('device/deleteUAV', async (id: string) => {
  await uavApi.delete(id);
  return id;
});

export const deleteGateway = createAsyncThunk('device/deleteGateway', async (id: string) => {
  await gatewayApi.delete(id);
  return id;
});

const deviceSlice = createSlice({
  name: 'device',
  initialState,
  reducers: {
    setActiveTab: (state, action: PayloadAction<DeviceTab>) => {
      state.activeTab = action.payload;
      state.searchQuery = '';
      state.statusFilter = 'ALL';
    },
    setSearchQuery: (state, action: PayloadAction<string>) => {
      state.searchQuery = action.payload;
    },
    setStatusFilter: (state, action: PayloadAction<string>) => {
      state.statusFilter = action.payload;
    },
    clearError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    // Fetch UAVs
    builder
      .addCase(fetchUAVs.pending, (state) => { state.loading = true; state.error = null; })
      .addCase(fetchUAVs.fulfilled, (state, action) => { state.loading = false; state.uavs = action.payload; })
      .addCase(fetchUAVs.rejected, (state, action) => { state.loading = false; state.error = action.error.message || 'Lỗi tải danh sách UAV'; });
    // Fetch Gateways
    builder
      .addCase(fetchGateways.pending, (state) => { state.loading = true; state.error = null; })
      .addCase(fetchGateways.fulfilled, (state, action) => { state.loading = false; state.gateways = action.payload; })
      .addCase(fetchGateways.rejected, (state, action) => { state.loading = false; state.error = action.error.message || 'Lỗi tải danh sách Gateway'; });
    // Create UAV
    builder
      .addCase(createUAV.fulfilled, (state, action) => {
        state.error = null;
        state.uavs.push(action.payload);
      })
      .addCase(createUAV.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể thêm UAV mới';
      });
    // Update UAV
    builder
      .addCase(updateUAV.fulfilled, (state, action) => {
        state.error = null;
        const idx = state.uavs.findIndex((u) => u.id === action.payload.id);
        if (idx !== -1) state.uavs[idx] = action.payload;
      })
      .addCase(updateUAV.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể cập nhật UAV';
      });
    // Create Gateway
    builder
      .addCase(createGateway.fulfilled, (state, action) => {
        state.error = null;
        state.gateways.push(action.payload);
      })
      .addCase(createGateway.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể thêm Gateway mới';
      });
    // Update Gateway
    builder
      .addCase(updateGateway.fulfilled, (state, action) => {
        state.error = null;
        const idx = state.gateways.findIndex((g) => g.id === action.payload.id);
        if (idx !== -1) state.gateways[idx] = action.payload;
      })
      .addCase(updateGateway.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể cập nhật Gateway';
      });
    // Delete UAV
    builder
      .addCase(deleteUAV.fulfilled, (state, action) => {
        state.error = null;
        state.uavs = state.uavs.filter(u => u.id !== action.payload);
      })
      .addCase(deleteUAV.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể xóa UAV';
      });
    // Delete Gateway
    builder
      .addCase(deleteGateway.fulfilled, (state, action) => {
        state.error = null;
        state.gateways = state.gateways.filter(g => g.id !== action.payload);
      })
      .addCase(deleteGateway.rejected, (state, action) => {
        state.error = action.error.message || 'Không thể xóa Gateway';
      });
  },
});

export const { setActiveTab, setSearchQuery, setStatusFilter, clearError } = deviceSlice.actions;

// Memoized Selectors (createSelector)
const selectDeviceState = (state: { device: DeviceState }) => state.device;

export const selectFilteredUAVs = createSelector(
  [selectDeviceState],
  ({ uavs, searchQuery, statusFilter }) => {
    const q = searchQuery.trim().toLowerCase();
    return uavs.filter(u => {
      const matchesSearch = !q ||
        String(u.name ?? '').toLowerCase().includes(q) ||
        String(u.id ?? '').toLowerCase().includes(q) ||
        String(u.model ?? '').toLowerCase().includes(q);
      const matchesStatus = statusFilter === 'ALL' || u.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  },
);

export const selectFilteredGateways = createSelector(
  [selectDeviceState],
  ({ gateways, searchQuery, statusFilter }) => {
    const q = searchQuery.trim().toLowerCase();
    return gateways.filter(g => {
      const matchesSearch = !q ||
        String(g.name ?? '').toLowerCase().includes(q) ||
        String(g.id ?? '').toLowerCase().includes(q) ||
        String(g.ipAddress ?? '').toLowerCase().includes(q);
      const matchesStatus = statusFilter === 'ALL' || g.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  },
);

export default deviceSlice.reducer;

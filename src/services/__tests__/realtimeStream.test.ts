import { describe, expect, it } from 'vitest';
import {
  fluctuateBatterySignal,
  fluctuateReadings,
  generateInitialSensors,
} from '../realtimeStream';

describe('realtimeStream physical realism', () => {
  it('keeps sensors in the same zone aligned to a consistent microclimate', () => {
    const sensors = generateInitialSensors();
    const zone1 = sensors.filter((s) => s.zoneId === 1);
    const temps = zone1.map((s) => s.readings.temperature);
    const spread = Math.max(...temps) - Math.min(...temps);

    expect(zone1.length).toBeGreaterThan(1);
    expect(spread).toBeLessThanOrEqual(1.0);
  });

  it('produces realistic day vs night readings and inverse temp-humidity relationship', () => {
    const base = generateInitialSensors()[0].readings;
    let night = { ...base };
    let noon = { ...base };

    const nightDate = new Date(2026, 5, 1, 2, 30, 0);
    const noonDate = new Date(2026, 5, 1, 13, 30, 0);

    for (let i = 0; i < 20; i++) {
      night = fluctuateReadings(night, 1, nightDate);
      noon = fluctuateReadings(noon, 1, noonDate);
    }

    expect(noon.light).toBeGreaterThan(20000);
    expect(night.light).toBeLessThan(100);
    expect(noon.temperature).toBeGreaterThan(night.temperature);
    expect(night.airHumidity).toBeGreaterThan(noon.airHumidity);
    expect(noon.ph).toBeGreaterThanOrEqual(4.5);
    expect(noon.ph).toBeLessThanOrEqual(8.5);
  });

  it('never increases battery level randomly during fluctuation', () => {
    let battery = 80;
    let signal = 85;
    for (let i = 0; i < 50; i++) {
      const next = fluctuateBatterySignal(battery, signal);
      expect(next.battery).toBeLessThanOrEqual(battery);
      expect(next.battery).toBeGreaterThanOrEqual(0);
      expect(next.signal).toBeGreaterThanOrEqual(0);
      expect(next.signal).toBeLessThanOrEqual(100);
      battery = next.battery;
      signal = next.signal;
    }
  });
});

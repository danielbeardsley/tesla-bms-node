import { describe, expect, it } from 'vitest';
import { PowerFlowAverager, readInverterValues } from './inverter-values';
import { RegisterCache } from './registers';
import { loadCapture } from './test-helpers';

function cacheWith(regs: Record<number, number>) {
   const cache = new RegisterCache();
   // Fill everything with 0 so only the overrides matter
   cache.update(0, new Array(254).fill(0));
   for (const [reg, value] of Object.entries(regs)) cache.update(Number(reg), [value]);
   return cache;
}

describe('readInverterValues', () => {
   it('maps live registers from the 12000XP', () => {
      const { inputs } = loadCapture();
      expect(readInverterValues(inputs, 1234)).toEqual({
         pv1Watts: 0,
         pv2Watts: 0,
         batteryChargeWatts: 0,
         gridImportWatts: 1501,
         acChargeWatts: 0,
         inverterOutputWatts: 0,
         loadWatts: 1501,
         gridL1Volts: 119.5,
         gridL2Volts: 121.8,
         updatedAt: 1234,
      });
   });

   it('collapses charge/discharge and import/export into signed values', () => {
      const charging = readInverterValues(cacheWith({ 10: 2000, 11: 0, 27: 300, 26: 0 }), 0);
      expect(charging).toMatchObject({ batteryChargeWatts: 2000, gridImportWatts: 300 });
      const discharging = readInverterValues(cacheWith({ 10: 0, 11: 1500, 27: 0, 26: 700 }), 0);
      expect(discharging).toMatchObject({ batteryChargeWatts: -1500, gridImportWatts: -700 });
   });

   it('maps PV, AC charge, inverter output and load', () => {
      const values = readInverterValues(
         cacheWith({ 7: 1200, 8: 800, 17: 900, 24: 1750, 170: 2100, 9: 5555 }),
         0
      );
      expect(values).toMatchObject({
         pv1Watts: 1200,
         pv2Watts: 800,
         acChargeWatts: 900,
         inverterOutputWatts: 1750,
         loadWatts: 2100,
      });
      // PV3 isn't wired on this model and isn't exposed
      expect(values).not.toHaveProperty('pv3Watts');
   });

   it('returns undefined until the needed registers have been read', () => {
      const cache = new RegisterCache();
      cache.update(0, new Array(127).fill(0)); // no 170/193/194 yet
      expect(readInverterValues(cache, 0)).toBeUndefined();
   });
});

describe('PowerFlowAverager', () => {
   const sample = (batteryChargeWatts: number, loadWatts: number) => ({
      pv1Watts: 0,
      pv2Watts: 0,
      batteryChargeWatts,
      gridImportWatts: 0,
      acChargeWatts: 0,
      inverterOutputWatts: 0,
      loadWatts,
   });

   it('averages samples and resets', () => {
      const avg = new PowerFlowAverager();
      avg.add(sample(1000, 500));
      avg.add(sample(-500, 600));
      avg.add(sample(0, 701));
      expect(avg.getAverageAndReset()).toMatchObject({ batteryChargeWatts: 167, loadWatts: 600 });
      expect(avg.getAverageAndReset()).toBeUndefined();
   });
});

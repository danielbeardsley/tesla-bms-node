import { describe, expect, it } from 'vitest';
import { decodeHolding, decodeInputs } from './registers';
import { loadCapture } from './test-helpers';

describe('12000XP registers', () => {
   const { inputs, holding } = loadCapture();

   it('decodes holding identity and clock', () => {
      expect(decodeHolding(holding)).toMatchObject({
         serial: '44830P0474',
         firmware: 'ceaa-0709',
         deviceType: 54,
         clock: '2026-11-30 23:52:34',
      });
   });

   it('decodes live input values', () => {
      expect(decodeInputs(inputs)).toMatchObject({
         serial: '44830P0474',
         batteryV: 44,
         soc: 50,
         gridV: 242,
         gridHz: 60.06,
         gridL1V: 119.5,
         gridL2V: 121.8,
         fromGridW: 1501,
         fromGridL1W: 1293,
         fromGridL2W: 204,
         loadW: 1501,
         epsTotalKWh: 9873,
         epsL1TotalKWh: 5067,
         epsL2TotalKWh: 4808.8,
         runtimeS: 46641987,
      });
   });

   it('reports the limits our BMS sends (config.json: 280A / 49.5V / 39V)', () => {
      expect(decodeInputs(inputs)).toMatchObject({
         bmsMaxChargeA: 280,
         bmsMaxDischargeA: 280,
         bmsChargeV: 49.5,
         bmsDischargeCutoffV: 39,
      });
   });
});

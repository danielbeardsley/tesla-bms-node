import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DeviceFunction, FrameReader, parseTranslatedData } from './frame';
import { decodeHolding, decodeInputs, RegisterCache } from './registers';

function loadCapture() {
   const reader = new FrameReader();
   const inputs = new RegisterCache();
   const holding = new RegisterCache();
   const lines = fs
      .readFileSync(path.join(__dirname, 'fixtures/capture-2026-11-30.txt'), 'utf8')
      .trim()
      .split('\n');
   for (const line of lines) {
      for (const frame of reader.push(Buffer.from(line.split(' ')[1], 'hex'))) {
         const block = parseTranslatedData(frame.payload);
         const cache = block.deviceFunction === DeviceFunction.ReadInput ? inputs : holding;
         cache.update(block.startRegister, block.values);
      }
   }
   return { inputs, holding };
}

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

import { describe, it, expect } from 'vitest';
import { History } from './history';
import { MAX_HISTORY_POINTS, parseHistoryQuery, parseLimit } from './history-server';

describe('History module', () => {
   it('Should take in samples and return them in the same order', () => {
      const samples = 3;
      const history = new History(100);
      addSamples(history, samples);
      const values = history.getValues();
      expect(values.batteryVolts).toEqual([1, 2, 3]);
      expect(values.stateOfCharge).toEqual([0.01, 0.02, 0.03]);
   });

   it('Should write samples in a circular buffer', () => {
      const samples = 7;
      const history = new History(5);
      addSamples(history, samples);
      const values = history.getValues();
      expect(values.batteryVolts).toEqual([3, 4, 5, 6, 7]);
      expect(values.stateOfCharge).toEqual([0.03, 0.04, 0.05, 0.06, 0.07]);
   });

   it('Should store inverter power flow, with null when missing', () => {
      const history = new History(5);
      addSamples(history, 1);
      history.add(10, {
         ...sampleRecord(1),
         inverter: {
            pv1Watts: 1,
            pv2Watts: 2,
            batteryChargeWatts: -3,
            gridImportWatts: 4,
            acChargeWatts: 5,
            inverterOutputWatts: 6,
            loadWatts: 7,
         },
      });
      const values = history.getValues();
      expect(values.inverter.batteryChargeWatts).toEqual([null, -3]);
      expect(values.inverter.loadWatts).toEqual([null, 7]);
      expect(values.inverter.pv1Watts).toEqual([null, 1]);
   });

   it('Should return only the most recent N samples', () => {
      const samples = 7;
      const history = new History(5);
      addSamples(history, samples);
      const values3 = history.getValues(3);
      const values2 = history.getValues(2);
      const values1 = history.getValues(1);
      expect(values3.batteryVolts).toEqual([5, 6, 7]);
      expect(values2.batteryVolts).toEqual([6, 7]);
      expect(values1.batteryVolts).toEqual([7]);

      expect(values2.tesla.total).toEqual([12, 13]);
      expect(values2.dongle.total).toEqual([20, 21]);
      expect(values2.dongle.bad).toEqual([21, 22]);

      expect(values3.stateOfCharge).toEqual([0.05, 0.06, 0.07]);
      expect(values1.stateOfCharge).toEqual([0.07]);
   });
});

describe('History.getRange', () => {
   it('Should filter by inclusive from/to without downsampling under the limit', () => {
      const history = new History(100);
      addSamples(history, 10);
      const values = history.getRange({ from: 3, to: 6, limit: 10 });
      expect(values.timestamps).toEqual([3, 4, 5, 6]);
      expect(values.batteryVolts).toEqual([4, 5, 6, 7]);
      expect(values.tesla.total).toEqual([10, 11, 12, 13]);
   });

   it('Should allow an open-ended range', () => {
      const history = new History(100);
      addSamples(history, 10);
      expect(history.getRange({ from: 7 }).timestamps).toEqual([7, 8, 9]);
      expect(history.getRange({ to: 2 }).timestamps).toEqual([0, 1, 2]);
   });

   it('Should combine runs of a fixed number of samples', () => {
      const history = new History(100);
      // 10 samples a second apart into 5 points: two samples each
      for (let i = 0; i < 10; i++) history.add(i * 1000, sampleRecord(i));
      const values = history.getRange({ from: 0, to: 9000, limit: 5 });
      expect(values.timestamps).toEqual([500, 2500, 4500, 6500, 8500]);
      // Gauges average
      expect(values.batteryVolts).toEqual([1.5, 3.5, 5.5, 7.5, 9.5]);
      expect(values.stateOfCharge).toEqual([0.015, 0.035, 0.055, 0.075, 0.095]);
      // Min/max columns keep the extremes
      expect(values.batteryCellVoltsMin).toEqual([2, 4, 6, 8, 10]);
      expect(values.batteryTempMax).toEqual([6, 8, 10, 12, 14]);
      // Per-record packet counts add up
      expect(values.tesla.total).toEqual([15, 19, 23, 27, 31]);
      expect(values.dongle.bad).toEqual([33, 37, 41, 45, 49]);
   });

   it('Should space points evenly when the limit does not divide evenly', () => {
      const history = new History(100);
      for (let i = 0; i < 10; i++) history.add(i * 1000, sampleRecord(i));
      // 10 samples, at most 7 points: every point combines two samples
      const values = history.getRange({ limit: 7 });
      expect(values.timestamps).toEqual([500, 2500, 4500, 6500, 8500]);
      expect(values.batteryVolts).toEqual([1.5, 3.5, 5.5, 7.5, 9.5]);
   });

   it('Should not combine samples across a gap in recording', () => {
      const history = new History(100);
      for (const t of [0, 1, 2, 100, 101, 102]) history.add(t, sampleRecord(t));
      // Runs of 2 ignoring the gap would pair 2 with 100
      const values = history.getRange({ limit: 4 });
      expect(values.timestamps).toEqual([1, 2, 101, 102]);
      expect(values.batteryVolts).toEqual([1.5, 3, 101.5, 103]);
   });

   it('Should grow runs when short runs before gaps would exceed the limit', () => {
      const history = new History(100);
      for (const t of [0, 1, 2, 100, 101, 102]) history.add(t, sampleRecord(t));
      // Runs of 2 would be [0, 1] [2] [100, 101] [102]: too many for 3
      const values = history.getRange({ limit: 3 });
      expect(values.timestamps).toEqual([1, 101]);
      expect(values.batteryVolts).toEqual([2, 102]);
   });

   it('Should group across gaps when there are more gaps than points allowed', () => {
      const history = new History(100);
      for (const t of [0, 1, 10, 11, 20, 21]) history.add(t, sampleRecord(t));
      const values = history.getRange({ limit: 2 });
      expect(values.timestamps).toEqual([4, 17]);
   });

   it('Should average inverter values, ignoring missing ones', () => {
      const history = new History(100);
      const flow = (watts: number) => ({
         pv1Watts: watts,
         pv2Watts: watts,
         batteryChargeWatts: watts,
         gridImportWatts: watts,
         acChargeWatts: watts,
         inverterOutputWatts: watts,
         loadWatts: watts,
      });
      history.add(0, { ...sampleRecord(0), inverter: flow(100) });
      history.add(1, sampleRecord(1));
      history.add(2, { ...sampleRecord(2), inverter: flow(201) });
      history.add(3, sampleRecord(3));
      history.add(4, sampleRecord(4));
      history.add(5, sampleRecord(5));
      const values = history.getRange({ limit: 2 });
      expect(values.inverter.loadWatts).toEqual([150.5, null]);
   });

   it('Should work across the wrap of the circular buffer', () => {
      const history = new History(5);
      addSamples(history, 9);
      const values = history.getRange({ from: 5, limit: 2 });
      // Buffer holds 4..8; 5..8 splits into [5, 6] and [7, 8]
      expect(values.timestamps).toEqual([6, 8]);
      expect(values.batteryVolts).toEqual([6.5, 8.5]);
   });

   it('Should combine very long runs with exact timestamps', () => {
      const count = 200_000;
      const start = Date.UTC(2026, 0, 1);
      const history = new History(count);
      for (let i = 0; i < count; i++) history.add(start + i * 1000, sampleRecord(i));
      const values = history.getRange({ limit: 1 });
      expect(values.timestamps).toEqual([start + (count - 1) * 500]);
      expect(values.batteryCellVoltsMin).toEqual([2]);
      expect(values.batteryCellVoltsMax).toEqual([count + 2]);
   });

   it('Should return empty columns when nothing is in range', () => {
      const history = new History(5);
      expect(history.getRange({ limit: 2 }).timestamps).toEqual([]);
      addSamples(history, 5);
      expect(history.getRange({ from: 100, limit: 2 }).timestamps).toEqual([]);
      expect(history.getRange({ from: 3, to: 1 }).batteryVolts).toEqual([]);
   });
});

describe('parseLimit', () => {
   it('Should cap large limits', () => {
      expect(parseLimit('50', 30)).toBe(50);
      expect(parseLimit('1000000', 30)).toBe(MAX_HISTORY_POINTS);
   });

   it('Should use the fallback for missing or invalid limits', () => {
      for (const value of [undefined, '', 'abc', '0', '-5']) {
         expect(parseLimit(value, 30)).toBe(30);
      }
      expect(parseLimit(undefined)).toBe(MAX_HISTORY_POINTS);
   });
});

describe('parseHistoryQuery', () => {
   it('Should read epoch millis and date strings', () => {
      expect(parseHistoryQuery({ from: '1000', to: '2026-01-01T00:00:00Z', limit: '50' })).toEqual({
         from: 1000,
         to: Date.UTC(2026, 0, 1),
         limit: 50,
      });
   });

   it('Should leave a missing range undefined and cap the limit', () => {
      const capped = { from: undefined, to: undefined, limit: MAX_HISTORY_POINTS };
      expect(parseHistoryQuery({})).toEqual(capped);
      expect(parseHistoryQuery({ limit: '0' })).toEqual(capped);
      expect(parseHistoryQuery({ limit: 'abc' })).toEqual(capped);
      expect(parseHistoryQuery({ limit: '1000000' })).toEqual(capped);
   });

   it('Should reject unparseable dates', () => {
      expect(parseHistoryQuery({ from: 'yesterday' })).toHaveProperty('error');
      expect(parseHistoryQuery({ to: 'nope' })).toHaveProperty('error');
   });
});

function addSamples(history: History, samples: number) {
   for (let i = 0; i < samples; i++) {
      history.add(i, sampleRecord(i));
   }
}

function sampleRecord(i: number) {
   return {
         stateOfCharge: (i+1) / 100,
         batteryVolts: i+1,
         batteryAmps: i+20,
         batteryWatts: i+21,
         batteryCellVoltsMin: i+2,
         batteryCellVoltsMax: i+3,
         batteryTempMin: i+4,
         batteryTempMax: i+5,
         tesla: packetStats(i+7, i+8),
         rs485: packetStats(i+9, i+10),
         shunt: packetStats(i+11, i+12),
         canbus: packetStats(i+13, i+14),
         dongle: packetStats(i+15, i+16),
   };
}

function packetStats(total: number, bad: number) {
   return {
      total,
      bad,
   };
}


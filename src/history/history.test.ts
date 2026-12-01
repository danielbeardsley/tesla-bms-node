import { describe, it, expect } from 'vitest';
import { History } from './history';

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


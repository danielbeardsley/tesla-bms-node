import { vi, describe, it, expect, onTestFinished } from 'vitest';
import { Latterby } from './latterby';
import { getTestConfig } from '../../test-config'
import { FakeBattery } from '../fake-battery';
import { Config } from "../../config";
import { sleep } from '../../utils';
import { StorageInterface, type StorageValues } from '../../storage';

describe('Latterby Charging', () => {
   it('Should enable chaging based on SOc', async () => {
      const {latterby, config, battery} = initialize();
      battery.stateOfCharge = 0.5;
      let charge = latterby.getChargeDischargeInfo();
      expect(charge.chargingEnabled).toBe(true);
      expect(charge.chargeCurrentLimit).toBe(config.battery.charging.maxAmps);

      battery.stateOfCharge = 0.1;
      charge = latterby.getChargeDischargeInfo();
      expect(charge.chargingEnabled).toBe(true);
      expect(charge.chargeCurrentLimit).toBe(config.battery.charging.maxAmps);
      expect(charge.dischargingEnabled).toBe(false);
      expect(charge.dischargeCurrentLimit).toBe(config.battery.discharging.maxAmps);

      battery.stateOfCharge = 0.9;
      charge = latterby.getChargeDischargeInfo();
      expect(charge.chargingEnabled).toBe(false);
      expect(charge.chargeCurrentLimit).toBe(0);
   });

   it('Should disable charging when full until dropping below resumeChargeAtPct', async () => {
      const {latterby, battery} = initialize({rechargeDelaySec: 0});
      battery.stateOfCharge = 0.5;
      let charge = latterby.getChargeDischargeInfo();

      // We're full (80% is full)
      battery.stateOfCharge = 0.8;
      charge = latterby.getChargeDischargeInfo();
      expect(charge.chargingEnabled).toBe(false);

      // Back to not full
      battery.stateOfCharge = 0.78;
      charge = latterby.getChargeDischargeInfo();
      // Since we were recently full, charging should be disabled
      expect(charge.chargingEnabled).toBe(false);

      // Back to below resumeChargeAtPct
      battery.stateOfCharge = 0.68;
      charge = latterby.getChargeDischargeInfo();
      // Since we're just below resumeChargeAtPct charging should be enabled
      expect(charge.chargingEnabled).toBe(true);
   });
 
   it('Should disable discharging when recently empty', async () => {
      const {latterby, battery} = initialize({rechargeDelaySec: 0});
      battery.stateOfCharge = 0.5;
      let charge = latterby.getChargeDischargeInfo();

      // We're full (20% is empty)
      battery.stateOfCharge = 0.2;
      charge = latterby.getChargeDischargeInfo();
      expect(charge.dischargingEnabled).toBe(false);

      // Back to not empty
      battery.stateOfCharge = 0.21;
      charge = latterby.getChargeDischargeInfo();
      // Since we were recently empty, charging should be disabled
      expect(charge.dischargingEnabled).toBe(false);

      // Back to above resumeDischargeAtPct
      battery.stateOfCharge = 0.31;
      charge = latterby.getChargeDischargeInfo();
      // Since we're just above resumeDischargeAtPct charging should be enabled
      expect(charge.dischargingEnabled).toBe(true);
   });

   it('Should resume discharging past a certain time when configured', async () => {
      vi.useFakeTimers();
      onTestFinished(() => {vi.useRealTimers()});
      const {latterby, battery} = initialize({
         rechargeDelaySec: 0,
         disableDischargeTimeRange: {
            from: "08:00",
            to: "15:00",
         },
         stopDischargeAtPct: 30,
         resumeDischargeAtPct: 35,
      });
      function assertDischargeAllowed(expected: boolean) {
         const charge = latterby.getChargeDischargeInfo();
         expect(charge.dischargingEnabled).toBe(expected);
      }

      function setTime(time: string) {
         vi.setSystemTime(new Date(`2024-01-01T${time}:00`));
      }

      setTime('05:00');
      battery.stateOfCharge = 0.2;
      assertDischargeAllowed(false);

      // Above resumeDischargeAtPct
      battery.stateOfCharge = 0.40;
      assertDischargeAllowed(true);
      // Time when discharge disallowed
      setTime('10:00');
      assertDischargeAllowed(false);

      // After disallowed time
      setTime('16:00');
      assertDischargeAllowed(true);
   });

   it('Should disable charging when recently full', async () => {
      const {latterby, battery} = initialize({resumeChargeAtPct: 80, rechargeDelaySec: 0.05});
      battery.stateOfCharge = 0.5;

      // We're full (80% is full)
      battery.stateOfCharge = 0.8;
      let charge = latterby.getChargeDischargeInfo();
      expect(charge.chargingEnabled).toBe(false);

      // Back to not full
      battery.stateOfCharge = 0.79;
      charge = latterby.getChargeDischargeInfo();
      // Since we were recently full, charging should be disabled
      expect(charge.chargingEnabled).toBe(false);

      // After waiting the recharge delay, charging should be enabled again
      await sleep(100);
      charge = latterby.getChargeDischargeInfo();
      // Since we're just below resumeChargeAtPct charging should be enabled
      expect(charge.chargingEnabled).toBe(true);
   });

   it('Should charge to 100% if been longer than configured since a full charge', async () => {
      // Turn off the recharge delay so we can see effects immediately
      const {latterby, latterbyConfig, battery} = initialize(
         {rechargeDelaySec: 0, daysBetweenSynchronizations: 4},
         {lastFullCharge: Date.now() - (3 * 24 * 60 * 60 * 1000)} // 3 days ago
      );

      const chargeInfo = () => latterby.getChargeDischargeInfo();

      battery.stateOfCharge = 0.5;
      // 50% < 80% and this should enable charging
      expect(chargeInfo().chargingEnabled).toBe(true);

      battery.stateOfCharge = 0.9;
      // We're above the stopChargeAtPct, so charging should be disabled
      expect(chargeInfo().chargingEnabled).toBe(false);
      // Change this to be less than the time since last full charge
      latterbyConfig.daysBetweenSynchronizations = 2
      // Now we should be doing a synchronization charge, so charging should be
      // enabled despote the SOC
      expect(chargeInfo().chargingEnabled).toBe(true);

      // Change this to be greater than the time since last full charge
      latterbyConfig.daysBetweenSynchronizations = 10
      // We should now disable charging again
      expect(chargeInfo().chargingEnabled).toBe(false);
   });

   it('Should charge to 100% via grid when configured to', async () => {
      // Turn off the recharge delay so we can see effects immediately
      const {latterby, latterbyConfig, battery} = initialize(
         {rechargeDelaySec: 0, daysBetweenSynchronizations: 5, chargeFromGridDelayDays: 2},
         {lastFullCharge: Date.now() - (3 * 24 * 60 * 60 * 1000)} // 4 days ago
      );

      const chargeInfo = () => latterby.getChargeDischargeInfo();

      battery.stateOfCharge = 0.9;
      // We're above the stopChargeAtPct, so charging should be disabled
      expect(chargeInfo().chargingEnabled).toBe(false);
      // Change this to be less than the time since last full charge
      latterbyConfig.daysBetweenSynchronizations = 2
      // Now we should be doing a synchronization charge, so charging should be
      // enabled despite the SOC, but not from the grid yet.
      expect(chargeInfo().chargingEnabled).toBe(true);
      expect(chargeInfo().chargeFromGrid).toBe(false);

      // Change this so that we're past the grid charge delay
      latterbyConfig.daysBetweenSynchronizations = 0
      // Now we should be doing a synchronization charge from the grid
      expect(chargeInfo().chargingEnabled).toBe(true);
      expect(chargeInfo().chargeFromGrid).toBe(true);
      // Change this to be greater than the time since last full charge
      latterbyConfig.daysBetweenSynchronizations = 10
      // We should now disable charging again
      expect(chargeInfo().chargingEnabled).toBe(false);
      expect(chargeInfo().chargeFromGrid).toBe(false);
   });

   it('Should detect full charge and report to storage', async () => {
      // Turn off the recharge delay so we can see effects immediately
      // Old enough not to be skipped by the limit on how often we update it
      const anHourAgo = Date.now() - 60 * 60 * 1000;
      const {latterby, latterbyConfig, battery, storage} = initialize({
         synchronizationVoltage: 49,
      }, {lastFullCharge: anHourAgo});
      battery.voltage = 48;

      const chargeInfo = () => latterby.getChargeDischargeInfo();
      const prevLastFullCharge = Number(storage.get().lastFullCharge);

      battery.stateOfCharge = 0.5;
      await sleep(10);
      chargeInfo();
      // Assert is isn't updated yet
      expect(storage.get().lastFullCharge).toBe(prevLastFullCharge);

      // SOC: 100% but voltage is still below sync voltage, so shouldn't be
      // considered full
      battery.stateOfCharge = 1;
      await sleep(10);
      chargeInfo();
      expect(storage.get().lastFullCharge).toBe(prevLastFullCharge);

      // SOC: 100% and voltage is now at sync voltage, so it should be
      // considered full, and thus lastFullCharge should be updated
      battery.stateOfCharge = 1;
      battery.voltage = latterbyConfig.synchronizationVoltage;
      await sleep(10);
      chargeInfo();
      expect(storage.get().lastFullCharge).toBeGreaterThan(prevLastFullCharge);
      void storage.update({lastFullCharge: anHourAgo});

      // SOC below 100% while voltage is still at sync voltage, so shouldn't be
      // considered full, and thus lastFullCharge shouldn't be updated
      battery.stateOfCharge = 0.99;
      battery.voltage = latterbyConfig.synchronizationVoltage;
      await sleep(10);
      chargeInfo();
      expect(storage.get().lastFullCharge).toBe(prevLastFullCharge);
   });


   it('Should update lastFullCharge at most every 10 minutes while full', async () => {
      vi.useFakeTimers();
      onTestFinished(() => { vi.useRealTimers(); });
      const start = new Date('2026-01-01T00:00:00').getTime();
      vi.setSystemTime(start);
      const {latterby, battery, storage} = initialize({}, {lastFullCharge: start - 24 * 60 * 60 * 1000});
      const update = vi.spyOn(storage, 'update');
      battery.stateOfCharge = 1;
      battery.voltage = 49;

      latterby.getChargeDischargeInfo();
      expect(storage.get().lastFullCharge).toBe(start);

      vi.setSystemTime(start + 10 * 60 * 1000 - 1);
      latterby.getChargeDischargeInfo();
      expect(update).toHaveBeenCalledTimes(1);

      vi.setSystemTime(start + 10 * 60 * 1000);
      latterby.getChargeDischargeInfo();
      expect(update).toHaveBeenCalledTimes(2);
      expect(storage.get().lastFullCharge).toBe(start + 10 * 60 * 1000);

      // The clock was set back
      vi.setSystemTime(start);
      latterby.getChargeDischargeInfo();
      expect(storage.get().lastFullCharge).toBe(start);
   });

   it('Should use the high-capacity SOC window when active', async () => {
      const {latterby, battery} = initialize(
         {
            rechargeDelaySec: 0,
            highCapacity: {
               stopChargeAtPct: 98,
               resumeChargeAtPct: 95,
               stopDischargeAtPct: 5,
               resumeDischargeAtPct: 10,
            },
         },
         {highCapacityModeValidUntil: Date.now() + 60_000},
      );

      // Above the normal 80% stopChargeAtPct, but below the high-capacity 98%.
      battery.stateOfCharge = 0.9;
      const charge = latterby.getChargeDischargeInfo();
      expect(charge.chargingEnabled).toBe(true);
      expect(charge._meta?.highCapacityActive).toBe(true);
      expect(charge._meta?.activeStopChargeAtPct).toBe(98);
      expect(charge._meta?.activeStopDischargeAtPct).toBe(5);

      // Below the normal 20% stopDischargeAtPct, but above the high-capacity 5%.
      battery.stateOfCharge = 0.08;
      const charge2 = latterby.getChargeDischargeInfo();
      expect(charge2.dischargingEnabled).toBe(true);
   });

   it('Should snap back to the normal SOC window when validUntil expires', async () => {
      vi.useFakeTimers();
      onTestFinished(() => {vi.useRealTimers()});
      vi.setSystemTime(new Date('2026-01-01T00:00:00'));

      const {latterby, battery} = initialize(
         {
            rechargeDelaySec: 0,
            highCapacity: {
               stopChargeAtPct: 98,
               resumeChargeAtPct: 95,
               stopDischargeAtPct: 5,
               resumeDischargeAtPct: 10,
            },
         },
         {highCapacityModeValidUntil: Date.now() + 60_000},
      );

      battery.stateOfCharge = 0.9;
      expect(latterby.getChargeDischargeInfo()._meta?.highCapacityActive).toBe(true);
      expect(latterby.getChargeDischargeInfo().chargingEnabled).toBe(true);

      // Advance past the expiry.
      vi.setSystemTime(new Date('2026-01-01T00:02:00'));
      const charge = latterby.getChargeDischargeInfo();
      expect(charge._meta?.highCapacityActive).toBe(false);
      expect(charge._meta?.activeStopChargeAtPct).toBe(80);
      // 90% > normal 80% stopChargeAtPct → charging disabled
      expect(charge.chargingEnabled).toBe(false);
   });

   it('Should fall back to normal values for any high-capacity key not overridden', async () => {
      // Override only the upper bound; lower bound should fall through to the normal 20%.
      const {latterby, battery} = initialize(
         {
            rechargeDelaySec: 0,
            highCapacity: { stopChargeAtPct: 98 },
         },
         {highCapacityModeValidUntil: Date.now() + 60_000},
      );

      battery.stateOfCharge = 0.9;
      const charge = latterby.getChargeDischargeInfo();
      expect(charge._meta?.highCapacityActive).toBe(true);
      expect(charge._meta?.activeStopChargeAtPct).toBe(98);
      expect(charge._meta?.activeStopDischargeAtPct).toBe(20); // unchanged from normal
      expect(charge.chargingEnabled).toBe(true);

      // Below the normal 20% stopDischargeAtPct — discharge should still be blocked,
      // since we did not override the lower bound.
      battery.stateOfCharge = 0.15;
      expect(latterby.getChargeDischargeInfo().dischargingEnabled).toBe(false);
   });

   it('Should ignore highCapacityModeValidUntil when no highCapacity config is set', async () => {
      const {latterby, battery} = initialize(
         {rechargeDelaySec: 0},
         {highCapacityModeValidUntil: Date.now() + 60_000},
      );

      battery.stateOfCharge = 0.9;
      const charge = latterby.getChargeDischargeInfo();
      expect(charge._meta?.highCapacityActive).toBe(false);
      expect(charge._meta?.activeStopChargeAtPct).toBe(80);
      expect(charge.chargingEnabled).toBe(false);
   });

   it('Should cap the SOC if a full charge is requested', async () => {
      // Turn off the recharge delay so we can see effects immediately
      const {latterby, latterbyConfig, battery} = initialize(
         {rechargeDelaySec: 0, daysBetweenSynchronizations: 4},
         {lastFullCharge: Date.now() - (3 * 24 * 60 * 60 * 1000)} // 3 days ago
      );

      battery.stateOfCharge = 1;
      expect(latterby.getStateOfCharge()).toBe(1);

      // Change this config so a full charge is requested
      latterbyConfig.daysBetweenSynchronizations = 2
      battery.stateOfCharge = 1;
      expect(latterby.getStateOfCharge()).toBe(0.99);

      // Set a super-high SOC to prove we ignore it
      battery.stateOfCharge = 1.5;
      expect(latterby.getStateOfCharge()).toBe(0.99);

      // Charging should be disabled when we reach the sync voltage
      battery.stateOfCharge = 0.5;
      expect(latterby.getStateOfCharge()).toBe(0.5);
   });
});

function initialize(
   latterbyConfigOverride: Partial<Config['bms']['chargingStrategy']['latterby']> = {},
   storageOverride: Partial<StorageValues> = {},
) {
   let storageValues = {
      lastFullCharge: Date.now(),
      ...storageOverride
   } as StorageValues;
   const storage = {
      get: () => ({
         ...storageValues,
      }),
      update: (values: Partial<StorageValues>) => {
         storageValues = values
      }
   } as StorageInterface;
   const battery = new FakeBattery();
   battery.stateOfCharge = 0.5
   const config = getTestConfig();
   config.bms.chargingStrategy.latterby = {
         stopDischargeAtPct: 20,
         resumeDischargeAtPct: 30,
         stopChargeAtPct: 80,
         resumeChargeAtPct: 70,
         rechargeDelaySec: 600,
         daysBetweenSynchronizations: 10,
         synchronizationVoltage: 49,
         ...latterbyConfigOverride
   };
   const latterby = new Latterby(config, battery, storage);
   return {latterby, config, latterbyConfig: config.bms.chargingStrategy.latterby, battery, storage};
}

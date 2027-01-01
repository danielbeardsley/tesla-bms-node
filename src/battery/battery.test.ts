import { describe, it, expect } from 'vitest';
import { FakeModule, getFakeShunt } from '../bms/fake-battery';
import { getTestConfig } from '../test-config'
import { Battery } from './battery';
import { TeslaComms } from './tesla-comms';

describe('Battery', () => {
   describe('.getVoltage', () => {
      it('should use the cell volts', async () => {
         const modules = [
            new FakeModule([1, 2], [21], 5),
            new FakeModule([2, 3], [21], 10)
         ];
         const config = getTestConfig();
         const battery = new Battery(modules, getFakeShunt(), config, {} as TeslaComms);
         // Should be average of sums of modules, not moduleVolts
         expect(battery.getVoltage()).toBe(8);
      });
   });

   describe('saved readings', () => {
      function getBattery(lastUpdate: number) {
         const modules = [new FakeModule([4, 4], [20], 8), new FakeModule([3, 3], [30], 6)];
         modules.forEach(m => { m.lastUpdate = lastUpdate; });
         return new Battery(modules, getFakeShunt(), getTestConfig(), {} as TeslaComms);
      }

      it('should restore into a battery that has not been read, keeping timestamps', () => {
         const timestamp = Date.now() - 5_000;
         const saved = getBattery(timestamp).getReadings();
         const battery = getBattery(0);
         battery.modules[0].cellVoltages = [0, 0];
         battery.restoreReadings(saved);
         expect(battery.modules[0].cellVoltages).toEqual([4, 4]);
         expect(battery.modules[1].temperatures).toEqual([30]);
         expect(battery.getLastUpdateDate()).toBe(timestamp);
      });

      it('should not save modules that were never read', () => {
         expect(getBattery(0).getReadings().modules).toEqual({});
      });

      it('should not count as recently updated if a module is missing from the saved readings', () => {
         const saved = getBattery(Date.now()).getReadings();
         delete saved.modules[1];
         const battery = getBattery(0);
         battery.restoreReadings(saved);
         expect(battery.getLastUpdateDate()).toBe(0);
      });

      it('should not replace live readings or accept timestamps from the future', () => {
         const live = getBattery(Date.now());
         live.modules[0].cellVoltages = [3.5, 3.5];
         live.restoreReadings(getBattery(1).getReadings());
         expect(live.modules[0].cellVoltages).toEqual([3.5, 3.5]);

         const unread = getBattery(0);
         unread.restoreReadings(getBattery(Date.now() + 60_000).getReadings());
         expect(unread.getLastUpdateDate()).toBe(0);
      });
   });
});


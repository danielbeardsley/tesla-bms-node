import AsyncLock from 'async-lock';
import { BatteryModuleI } from './tesla-module';
import { clamp } from '../utils';
import type { Config } from '../config';
import { logger } from '../logger';
import { Shunt } from './shunt';
import { TeslaComms } from './tesla-comms';
import { Downtime } from '../history/downtime';
import type { BatteryReadings } from '../storage';

export interface BatteryI {
   modules: { [key: number]: BatteryModuleI };
   readAll(): Promise<void>;
   balance(forSeconds: number): Promise<number>;
   stopBalancing(): Promise<void>;
   getVoltage() : number;
   getCurrent() : number | undefined;
   getAverageCurrentAndReset(): number | undefined;
   getCapacityAh(): number;
   getStateOfCharge(): number;
   getStateOfHealth(): number;
   getCellVoltageRange(): { min: number, max: number, spread: number };
   getTemperatureRange(): { min: number, max: number, spread: number };
   getLastUpdateDate(): number;
   isTemperatureSafe(): boolean;
   getReadings(): BatteryReadings;
   restoreReadings(readings: BatteryReadings): void;
   close(): void;
   readonly isConnected: boolean;
   readonly downtime: Downtime;
   shunt: Shunt;
}

export class Battery implements BatteryI {
   public modules: { [key: number]: BatteryModuleI };
   public readonly shunt: Shunt;
   private config: Config;
   private lock: AsyncLock;
   public readonly downtime: Downtime;
   private teslaComms: TeslaComms;

   constructor(modules: BatteryModuleI[], shunt: Shunt, config: Config, teslaComms: TeslaComms) {
      this.modules = {};
      this.shunt = shunt;
      this.teslaComms = teslaComms;
      this.lock = new AsyncLock();
      this.config = config;
      // Only keep around the modules listed in `modulesInSeries`
      for (const series of this.config.battery.modulesInSeries) {
         for (const moduleIndex of series) {
            this.modules[moduleIndex] = modules[moduleIndex];
         }
      }
      this.downtime = new Downtime(config.battery.serialPort.deviceName, 'battery', this.config.bms.intervalS * 1_000 * 1.3);
   }

   get isConnected(): boolean {
      return this.teslaComms.isConnected;
   }

   close() {
      this.teslaComms.close();
      this.shunt.close();
   }

   async sleep() {
      logger.info("Sleeping all modules");
      // puts all boards to slee
      return Object.values(this.modules).forEach(async module => await module.sleep());
   }

   /**
    * Calculates the whole battery voltage from the voltage of each module
    */
   getVoltage() {
      const moduleVolts = Object.values(this.modules).map(module => module.getCellVoltageSum());
      const sum = moduleVolts.reduce((acc, v) => acc + v, 0);
      return sum / (moduleVolts.length / 2);
   }

   getCurrent() {
      return this.shunt.getCurrent();
   }

   getAverageCurrentAndReset() {
      return this.shunt.getAverageCurrentAndReset();
   }

   getCapacityAh() {
      return this.config.battery.capacityPerModuleAh * this.config.battery.moduleCount / 2
   }

   getStateOfCharge() {
      const bat = this.config.battery;
      const voltageBasedChargeLevel =
       (this.getVoltage() - bat.voltsEmpty) /
       (bat.voltsFull - bat.voltsEmpty);
      const shuntSOC = this.shunt.getSOC();
      const unclampedSOC = shuntSOC !== undefined ? shuntSOC : voltageBasedChargeLevel;
      const soc = clamp(unclampedSOC , 0, 1);
      return soc;
   }

   getStateOfHealth() {
      return 1;
   }

   getCellVoltageRange() {
      const modules = Object.values(this.modules);
      const min = Math.min(...modules.map((m) => m.getMinVoltage()));
      const max = Math.max(...modules.map((m) => m.getMaxVoltage()));
      return {
         min,
         max,
         spread: max - min,
      };
   }

   getTemperatureRange() {
      const modules = Object.values(this.modules);
      const temps = modules.flatMap((m) => m.temperatures);
      const min = Math.min(...temps);
      const max = Math.max(...temps);
      return {
         min,
         max,
         spread: max - min,
      };
   }

   isTemperatureSafe() {
      const tempRange = this.getTemperatureRange();
      return tempRange.min >= this.config.battery.safety.lowTempCutoffC &&
             tempRange.max <= this.config.battery.safety.highTempCutoffC;
   }

   /**
    * Returns the unix timestamp of the oldest last update of all the modules.
    * Effectively the date of the oldest data we have.
    */
   getLastUpdateDate() {
      return Math.min(...Object.values(this.modules).map((m) => m.lastUpdate));
   }

   /**
    * The latest readings, to save for the next run
    */
   getReadings(): BatteryReadings {
      const soc = this.shunt.getSOC();
      const modules: BatteryReadings['modules'] = {};
      for (const [id, module] of Object.entries(this.modules)) {
         // Zero means it was never read
         if (module.lastUpdate) {
            modules[id] = {
               cellVoltages: [...module.cellVoltages],
               temperatures: [...module.temperatures],
               timestamp: module.lastUpdate,
            };
         }
      }
      return {
         shunt: soc === undefined ? undefined : { soc, timestamp: this.shunt.getLastUpdate() },
         modules,
      };
   }

   /**
    * Use readings from before a restart until live ones replace them. They keep
    * their original timestamps, so they expire like any other reading.
    */
   restoreReadings(readings: BatteryReadings) {
      if (readings.shunt) {
         this.shunt.restoreSOC(readings.shunt.soc, readings.shunt.timestamp);
      }
      const now = Date.now();
      for (const [id, module] of Object.entries(this.modules)) {
         const saved = readings.modules[id];
         // A timestamp in the future (the clock changed) would never expire
         if (saved && module.lastUpdate === 0 && saved.timestamp <= now) {
            module.cellVoltages = [...saved.cellVoltages];
            module.temperatures = [...saved.temperatures];
            module.lastUpdate = saved.timestamp;
         }
      }
   }

   /**
    * Note: Caller should stop balancing and read all values first
    */
   async balance(forSeconds: number): Promise<number> {
      let cellsAbove = 0;
      for (const series of this.config.battery.modulesInSeries) {
         const modulesInSeries = series.map((index) => this.modules[index]);
         const min = Math.min(...modulesInSeries.map((m) => m.getMinVoltage()));
         const maxDiff = this.config.battery.balance.cellVDiffMax;
         const balanceAboveV = Math.max(min + maxDiff, this.config.battery.balance.onlyAbove);
         logger.debug("Balancing all cells above %sV (min:%sV + %sV) for %d sec", balanceAboveV.toFixed(3), min.toFixed(3), maxDiff.toFixed(3), forSeconds);
         for (const module of modulesInSeries) {
            await this.lock.acquire('key', async () => {
               cellsAbove += await module.balanceCellsAbove(balanceAboveV, forSeconds);
            });
         }
      }
      if (cellsAbove > 0) {
         logger.info("Balancing initiated on %d cells", cellsAbove);
      } else {
         logger.debug("Balancing skipped, no cells to balance");
      }
      return cellsAbove;
   }

   async stopBalancing() {
      for (const index in this.modules) {
         await this.lock.acquire('key', () => this.modules[index].stopBalancing());
      }
   }

   async readAll() {
      const beforeUpdate = Date.now();
      logger.info("Reading all battery modules");
      for (const module of this.getStaleModules()) {
         await this.lock.acquire('key', () =>
            module.readValues()
         ); // this reads temperatures and voltages
      }
      const lastUpdate = this.getLastUpdateDate();
      if (lastUpdate > beforeUpdate) {
         this.downtime.up();
      } else {
         logger.warn("Not all modules updated, %ds since last update", Math.round((beforeUpdate - lastUpdate) / 1000));
      }
   }

   /**
    * Returns an array of modules that need updating (stalest first)
    */
   private getStaleModules() {
      return Object.values(this.modules).sort((a, b) =>
         a.lastUpdate - b.lastUpdate
      );
   }
}

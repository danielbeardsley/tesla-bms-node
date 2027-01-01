import { BatteryI } from "../battery/battery";
import { BatteryModuleI } from "../battery/tesla-module";
import { Downtime } from "../history/downtime";
import { PacketStats } from "../comms/packet-stats";
import type { BatteryReadings } from "../storage";

export class FakeModule implements BatteryModuleI {
   public cellVoltages: number[];
   public temperatures: number[];
   public balancing: boolean[] = new Array(6).fill(false);
   public moduleVolts: number;
   public lastUpdate: number;

   public voltage: number = 0;
   public capacity: number = 0;
   public id: number = 0;

   async sleep() {}
   async readStatus() {}
   async readValues() {}
   async balance(_cells: boolean[]) {}
   async balanceCellsAbove(_balanceAboveV: number, _balanceTimeSec: number): Promise<number> {
      return 0;
   }
   async stopBalancing() {}
   getCellVoltageSum() { return this.cellVoltages.reduce((acc, v) => acc + v, 0) }
   getMinVoltage() { return 0 }
   getMaxVoltage() { return 0 }
   getId() { return this.id }

   constructor(volts: number[], temps: number[], moduleV: number, id: number = 0) {
      this.cellVoltages = volts;
      this.temperatures = temps;
      this.moduleVolts = moduleV;
      this.id = id;
   }
}

export class FakeBattery implements BatteryI {
   public modules: { [key: number]: FakeModule } = {};
   public voltage: number = 0;
   public capacity: number = 0;
   public current: number = 0;
   public remainingCapacity: number = 0;
   public voltageRange: { min: number, max: number, spread: number } = { min: 0, max: 0, spread: 0 };
   public temperatureRange: { min: number, max: number, spread: number } = { min: 0, max: 0, spread: 0 };
   public balanceForSeconds: number = 0;
   public stateOfCharge: number = 0;
   public temperatureIsSafe: boolean = true;
   public lastUpdateDate: number = 0;
   public readonly downtime: Downtime = new Downtime('/fake/path', 'battery', 1000);
   public readonly shunt = getFakeShunt();

   constructor() {
      // const c = cellVolt * (Math.random()
      this.modules = {
         1: new FakeModule(
            [3.7, 3.7, 3.7, 3.7, 3.7, 3.7],
            [21, 21, 21, 21, 21, 21, 21],
            24,
            1
         ),
         2: new FakeModule(
            [3.7, 3.7, 3.7, 3.7, 3.7, 3.7],
            [21, 21, 21, 21, 21, 21, 21],
            24,
            2
         ),
      };
   }

   getVoltage() {
      return this.voltage;
   }

   getCapacityAh() {
      return this.capacity;
   }

   getRemainingAh() {
      return this.remainingCapacity;
   }

   getCurrent() {
      return this.current;
   }

   getAverageCurrentAndReset(): number | undefined {
      return undefined;
   }

   getCellVoltageRange() {
      return this.voltageRange;
   }

   getTemperatureRange() {
      return this.temperatureRange;
   }

   getStateOfCharge(): number {
      return this.stateOfCharge;
   }

   getStateOfHealth(): number {
      return 1;
   }

   getLastUpdateDate(): number {
      return this.lastUpdateDate;
   }

   isTemperatureSafe(): boolean {
      return this.temperatureIsSafe;
   }

   get isConnected(): boolean {
      return true;
   }

   close() {
   }

   async balance(forSeconds: number): Promise<number> {
      this.balanceForSeconds = forSeconds;
      return 0;
   }

   async stopBalancing() {
   }

   async readAll() {
   }

   getReadings(): BatteryReadings {
      return { modules: {} };
   }

   restoreReadings(_readings: BatteryReadings) {
   }
}

export function getFakeShunt() {
    return {
       getSOC: () => 0.5,
       getLastUpdate: () => 0,
       restoreSOC: () => {},
       close: () => {},
       getCurrent: () => 10,
       getAverageCurrentAndReset: () => undefined,
       isConnected: true,
       downtime: new Downtime('/fake/path', 'shunt', 1000),
       packetStats: new PacketStats(),
       ready: Promise.resolve(),
       getAllData: () => ({}),
    };
}


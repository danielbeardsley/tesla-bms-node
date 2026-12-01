import { type ChargeParameters } from '../bms/charging/charging-module';
import { type ChargeInfo } from '../inverter/commands/get-charge-discharge-info';
import { PowerFlowKeys, type InverterPowerFlow } from '../inverter/luxpower/inverter-values';

// Missing inverter samples are stored as null so graphs show a gap
type InverterColumns = { [K in keyof InverterPowerFlow]: (number | null)[] };

export type HistoryColumns = {
   stateOfCharge: number[];
   batteryVolts: number[];
   batteryAmps: number[];
   batteryWatts: number[];
   batteryCellVoltsMin: number[];
   batteryCellVoltsMax: number[];
   batteryTempMin: number[];
   batteryTempMax: number[];
   tesla: {
      total: number[];
      bad: number[];
   };
   rs485: {
      total: number[];
      bad: number[];
   };
   shunt: {
      total: number[];
      bad: number[];
   };
   canbus: {
      total: number[];
      bad: number[];
   };
   dongle: {
      total: number[];
      bad: number[];
   };
   inverter: InverterColumns;
}

type HistoryRecord = {
   stateOfCharge: number;
   batteryVolts: number;
   batteryAmps: number;
   batteryWatts: number;
   batteryCellVoltsMin: number;
   batteryCellVoltsMax: number;
   batteryTempMin: number;
   batteryTempMax: number;
   tesla: {
      total: number;
      bad: number;
   };
   rs485: {
      total: number;
      bad: number;
   };
   shunt: {
      total: number;
      bad: number;
   };
   canbus: {
      total: number;
      bad: number;
   };
   dongle: {
      total: number;
      bad: number;
   };
   // Averaged since the last record; undefined if no inverter readings
   inverter?: InverterPowerFlow;
}

type SnapshotData = {
   chargeSafety?: ChargeParameters;
   chargeModule?: ChargeParameters;
   chargeResult?: ChargeInfo;
}

export class History {
   public timestamps: number[];
   public values: HistoryColumns;
   public snapshotState: SnapshotData;
   private samplesCollected: number = 0;
   private index: number;
   private samplesToKeep: number;

   constructor(samplesToKeep: number) {
      const empty = () => new Array(samplesToKeep).fill(0);
      this.samplesToKeep = samplesToKeep;
      this.timestamps = empty();
      this.values = {
         stateOfCharge: empty(),
         batteryVolts: empty(),
         batteryAmps: empty(),
         batteryWatts: empty(),
         batteryCellVoltsMin: empty(),
         batteryCellVoltsMax: empty(),
         batteryTempMin: empty(),
         batteryTempMax: empty(),
         tesla: {
            total: empty(),
            bad: empty(),
         },
         rs485: {
            total: empty(),
            bad: empty(),
         },
         shunt: {
            total: empty(),
            bad: empty(),
         },
         canbus: {
            total: empty(),
            bad: empty(),
         },
         dongle: {
            total: empty(),
            bad: empty(),
         },
         inverter: mapPowerFlow(() => new Array(samplesToKeep).fill(null)),
      };
      this.snapshotState = {};
      this.index = 0;
   }

   public add(timestamp: number, values: HistoryRecord) {
      const round = (x: number) => Number(x.toFixed(3));
      this.samplesCollected++;
      this.timestamps[this.index] = timestamp;
      this.values.stateOfCharge[this.index] = round(values.stateOfCharge);
      this.values.batteryVolts[this.index] = round(values.batteryVolts);
      this.values.batteryAmps[this.index] = round(values.batteryAmps);
      this.values.batteryWatts[this.index] = round(values.batteryWatts);
      this.values.batteryCellVoltsMin[this.index] = round(values.batteryCellVoltsMin);
      this.values.batteryCellVoltsMax[this.index] = round(values.batteryCellVoltsMax);
      this.values.batteryTempMin[this.index] = round(values.batteryTempMin);
      this.values.batteryTempMax[this.index] = round(values.batteryTempMax);
      this.values.tesla.total[this.index] = values.tesla.total;
      this.values.tesla.bad[this.index] = values.tesla.bad;
      this.values.rs485.total[this.index] = values.rs485.total;
      this.values.rs485.bad[this.index] = values.rs485.bad;
      this.values.shunt.total[this.index] = values.shunt.total;
      this.values.shunt.bad[this.index] = values.shunt.bad;
      this.values.canbus.total[this.index] = values.canbus.total;
      this.values.canbus.bad[this.index] = values.canbus.bad;
      this.values.dongle.total[this.index] = values.dongle.total;
      this.values.dongle.bad[this.index] = values.dongle.bad;
      for (const key of PowerFlowKeys) {
         this.values.inverter[key][this.index] = values.inverter?.[key] ?? null;
      }
      this.index = (this.index + 1) % this.samplesToKeep;
   }

   public updateSnapshotState(data: SnapshotData) {
      this.snapshotState = data;
   }

   public getValues(count?: number) {
      const values = {
         timestamps: this.linearize(this.timestamps, count),
         stateOfCharge: this.linearize(this.values.stateOfCharge, count),
         batteryVolts: this.linearize(this.values.batteryVolts, count),
         batteryAmps: this.linearize(this.values.batteryAmps, count),
         batteryWatts: this.linearize(this.values.batteryWatts, count),
         batteryCellVoltsMin: this.linearize(this.values.batteryCellVoltsMin, count),
         batteryCellVoltsMax: this.linearize(this.values.batteryCellVoltsMax, count),
         batteryTempMin: this.linearize(this.values.batteryTempMin, count),
         batteryTempMax: this.linearize(this.values.batteryTempMax, count),
         tesla: {
            total: this.linearize(this.values.tesla.total, count),
            bad: this.linearize(this.values.tesla.bad, count),
         },
         rs485: {
            total: this.linearize(this.values.rs485.total, count),
            bad: this.linearize(this.values.rs485.bad, count),
         },
         shunt: {
            total: this.linearize(this.values.shunt.total, count),
            bad: this.linearize(this.values.shunt.bad, count),
         },
         canbus: {
            total: this.linearize(this.values.canbus.total, count),
            bad: this.linearize(this.values.canbus.bad, count),
         },
         dongle: {
            total: this.linearize(this.values.dongle.total, count),
            bad: this.linearize(this.values.dongle.bad, count),
         },
         inverter: mapPowerFlow(key => this.linearize(this.values.inverter[key], count)),
      };
      return values;
   }

   private linearize<T>(arr: T[], count?: number) {
      const beforeIndexStart = count ? Math.max(0, this.index - count) : 0;
      const leftHalf = arr.slice(beforeIndexStart, this.index);
      if (this.samplesCollected < this.samplesToKeep) {
         return leftHalf;
      }
      const afterIndexStart = count ? this.index + this.samplesToKeep - count : this.index;
      return arr.slice(Math.max(0, afterIndexStart)).concat(leftHalf);
   }
}

function mapPowerFlow<T>(fn: (key: keyof InverterPowerFlow) => T): { [K in keyof InverterPowerFlow]: T } {
   return Object.fromEntries(PowerFlowKeys.map(key => [key, fn(key)])) as {
      [K in keyof InverterPowerFlow]: T;
   };
}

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

export type HistoryValues = HistoryColumns & { timestamps: number[] };

export type HistoryRange = {
   // Inclusive bounds, in ms since the epoch
   from?: number;
   to?: number;
   // Downsample to at most this many points
   limit?: number;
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

   /**
    * Samples with timestamps in [from, to], downsampled to at most `limit`
    * points by combining runs of a fixed number of consecutive samples, so
    * evenly recorded samples give evenly spaced points. Runs stop at gaps in
    * recording rather than blending readings from either side of one.
    */
   public getRange({ from = -Infinity, to = Infinity, limit }: HistoryRange): HistoryValues {
      const all = this.getValues();
      const indices = all.timestamps.flatMap((t, i) => (t >= from && t <= to ? [i] : []));
      const buckets = limit && limit > 0 && indices.length > limit
         ? bucketByCount(indices, all.timestamps, limit)
         : indices.map(i => [i]);

      const combine = <T, R>(column: T[], fn: (values: T[]) => R) =>
         buckets.map(bucket => fn(bucket.map(i => column[i])));
      // Packet counts are per-record (reset each tick), so they add up
      const stats = (s: { total: number[]; bad: number[] }) => ({
         total: combine(s.total, sum),
         bad: combine(s.bad, sum),
      });

      return {
         timestamps: combine(all.timestamps, ts => Math.round(mean(ts))),
         stateOfCharge: combine(all.stateOfCharge, mean),
         batteryVolts: combine(all.batteryVolts, mean),
         batteryAmps: combine(all.batteryAmps, mean),
         batteryWatts: combine(all.batteryWatts, mean),
         batteryCellVoltsMin: combine(all.batteryCellVoltsMin, values => Math.min(...values)),
         batteryCellVoltsMax: combine(all.batteryCellVoltsMax, values => Math.max(...values)),
         batteryTempMin: combine(all.batteryTempMin, values => Math.min(...values)),
         batteryTempMax: combine(all.batteryTempMax, values => Math.max(...values)),
         tesla: stats(all.tesla),
         rs485: stats(all.rs485),
         shunt: stats(all.shunt),
         canbus: stats(all.canbus),
         dongle: stats(all.dongle),
         inverter: mapPowerFlow(key => combine(all.inverter[key], nullableMean)),
      };
   }

   public getValues(count?: number): HistoryValues {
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

// A step this many times the usual sample spacing is a gap in recording
const GAP_FACTOR = 3;

/**
 * Groups chronologically ordered sample indices into at most `limit` runs of
 * `ceil(n / limit)` consecutive samples, starting a new run at each gap in
 * recording. The run before a gap may be short; if that pushes the count past
 * `limit`, runs grow until they fit.
 */
function bucketByCount(indices: number[], timestamps: number[], limit: number): number[][] {
   const times = indices.map(i => timestamps[i]);
   const isGap = gapDetector(times);
   for (let size = Math.ceil(indices.length / limit); size <= indices.length; size++) {
      const buckets = groupRuns(indices, size, isGap);
      if (buckets.length <= limit) return buckets;
   }
   // More gaps than points allowed: group straight across them
   return groupRuns(indices, Math.ceil(indices.length / limit), () => false);
}

function groupRuns(indices: number[], size: number, isGap: (pos: number) => boolean): number[][] {
   const runs: number[][] = [];
   let run: number[] = [];
   indices.forEach((index, pos) => {
      if (run.length === size || (run.length > 0 && isGap(pos))) {
         runs.push(run);
         run = [];
      }
      run.push(index);
   });
   if (run.length) runs.push(run);
   return runs;
}

/** Whether the step into position `pos` is much longer than the median step. */
function gapDetector(times: number[]): (pos: number) => boolean {
   const steps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
   const threshold = (steps[Math.floor(steps.length / 2)] ?? 0) * GAP_FACTOR;
   return pos => pos > 0 && times[pos] - times[pos - 1] > threshold;
}

const round = (x: number) => Number(x.toFixed(3));
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => round(sum(values) / values.length);

// Missing inverter samples are null; average the rest, null if all missing
function nullableMean(values: (number | null)[]): number | null {
   const present = values.filter((v): v is number => v !== null);
   return present.length ? mean(present) : null;
}

function mapPowerFlow<T>(fn: (key: keyof InverterPowerFlow) => T): { [K in keyof InverterPowerFlow]: T } {
   return Object.fromEntries(PowerFlowKeys.map(key => [key, fn(key)])) as {
      [K in keyof InverterPowerFlow]: T;
   };
}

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
    *
    * Reads the circular buffers in place: copying them would double our memory
    * use on every request when a lot of history is kept.
    */
   public getRange({ from = -Infinity, to = Infinity, limit }: HistoryRange): HistoryValues {
      const { samplesToKeep, timestamps, values } = this;
      const stored = Math.min(this.samplesCollected, samplesToKeep);
      const oldest = this.samplesCollected < samplesToKeep ? 0 : this.index;
      // Positions count from the oldest sample; slots index the raw buffers
      const slot = (pos: number) => (oldest + pos) % samplesToKeep;
      const timeAt = (pos: number) => timestamps[slot(pos)];

      let start = 0;
      let end = stored;
      while (start < end && !(timeAt(start) >= from)) start++;
      while (end > start && !(timeAt(end - 1) <= to)) end--;

      const starts = runStarts(timeAt, start, end, limit && limit > 0 ? limit : Infinity);
      const combine = <T, R>(column: T[], fn: (run: Run<T>) => R) =>
         starts.map((runStart, i) => fn({
            length: (starts[i + 1] ?? end) - runStart,
            at: offset => column[slot(runStart + offset)],
         }));
      // Packet counts are per-record (reset each tick), so they add up
      const stats = (s: { total: number[]; bad: number[] }) => ({
         total: combine(s.total, sum),
         bad: combine(s.bad, sum),
      });

      return {
         timestamps: combine(timestamps, meanTime),
         stateOfCharge: combine(values.stateOfCharge, mean),
         batteryVolts: combine(values.batteryVolts, mean),
         batteryAmps: combine(values.batteryAmps, mean),
         batteryWatts: combine(values.batteryWatts, mean),
         batteryCellVoltsMin: combine(values.batteryCellVoltsMin, min),
         batteryCellVoltsMax: combine(values.batteryCellVoltsMax, max),
         batteryTempMin: combine(values.batteryTempMin, min),
         batteryTempMax: combine(values.batteryTempMax, max),
         tesla: stats(values.tesla),
         rs485: stats(values.rs485),
         shunt: stats(values.shunt),
         canbus: stats(values.canbus),
         dongle: stats(values.dongle),
         inverter: mapPowerFlow(key => combine(values.inverter[key], nullableMean)),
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
// How many steps to look at when working out the usual sample spacing
const MAX_STEPS_SAMPLED = 1000;

/** Consecutive samples of one column, read straight from its buffer */
type Run<T> = { length: number; at: (offset: number) => T };

/**
 * Splits positions [start, end) into at most `limit` runs of `ceil(n / limit)`
 * consecutive samples and returns where each run starts. A new run starts at
 * each gap in recording, so the run before a gap may be short; if that pushes
 * the count past `limit`, runs grow until they fit.
 */
function runStarts(timeAt: (pos: number) => number, start: number, end: number, limit: number): number[] {
   const count = end - start;
   if (count <= limit) return Array.from({ length: count }, (_, i) => start + i);

   const minSize = Math.ceil(count / limit);
   // More gaps than points allowed: group straight across them
   const segments = splitAtGaps(timeAt, start, end, limit) ?? [start];
   const lengths = segments.map((s, i) => (segments[i + 1] ?? end) - s);
   const runsOfSize = (size: number) => lengths.reduce((runs, length) => runs + Math.ceil(length / size), 0);

   // Bigger runs never mean more of them, so binary search for the smallest fit
   let size = minSize;
   let fits = count;
   while (size < fits) {
      const middle = Math.floor((size + fits) / 2);
      if (runsOfSize(middle) <= limit) fits = middle;
      else size = middle + 1;
   }

   return segments.flatMap((s, i) =>
      Array.from({ length: Math.ceil(lengths[i] / size) }, (_, run) => s + run * size));
}

/** Where each stretch of gapless recording starts; undefined if over `limit` */
function splitAtGaps(timeAt: (pos: number) => number, start: number, end: number, limit: number): number[] | undefined {
   const threshold = usualStep(timeAt, start, end) * GAP_FACTOR;
   const segments = [start];
   for (let pos = start + 1; pos < end; pos++) {
      if (timeAt(pos) - timeAt(pos - 1) <= threshold) continue;
      if (segments.length >= limit) return undefined;
      segments.push(pos);
   }
   return segments;
}

/** Median time between samples, estimated from evenly spread steps */
function usualStep(timeAt: (pos: number) => number, start: number, end: number): number {
   const stride = Math.ceil((end - start - 1) / MAX_STEPS_SAMPLED);
   const steps: number[] = [];
   for (let pos = start + 1; pos < end; pos += stride) steps.push(timeAt(pos) - timeAt(pos - 1));
   steps.sort((a, b) => a - b);
   return steps[Math.floor(steps.length / 2)] ?? 0;
}

const round = (x: number) => Number(x.toFixed(3));

function fold(run: Run<number>, fn: (a: number, b: number) => number): number {
   let result = run.at(0);
   for (let i = 1; i < run.length; i++) result = fn(result, run.at(i));
   return result;
}

const sum = (run: Run<number>) => fold(run, (a, b) => a + b);
const min = (run: Run<number>) => fold(run, (a, b) => Math.min(a, b));
const max = (run: Run<number>) => fold(run, (a, b) => Math.max(a, b));
const mean = (run: Run<number>) => round(sum(run) / run.length);

// Averages offsets from the first time; summing whole epoch times loses precision
function meanTime(run: Run<number>): number {
   const first = run.at(0);
   return first + Math.round(sum({ length: run.length, at: i => run.at(i) - first }) / run.length);
}

// Missing inverter samples are null; average the rest, null if all missing
function nullableMean(run: Run<number | null>): number | null {
   let total = 0;
   let present = 0;
   for (let i = 0; i < run.length; i++) {
      const value = run.at(i);
      if (value === null) continue;
      total += value;
      present++;
   }
   return present ? round(total / present) : null;
}

function mapPowerFlow<T>(fn: (key: keyof InverterPowerFlow) => T): { [K in keyof InverterPowerFlow]: T } {
   return Object.fromEntries(PowerFlowKeys.map(key => [key, fn(key)])) as {
      [K in keyof InverterPowerFlow]: T;
   };
}

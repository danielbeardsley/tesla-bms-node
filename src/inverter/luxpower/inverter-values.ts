import type { RegisterCache } from './registers';

/**
 * The registers needed to work out where power is flowing, renamed and with
 * split +/- pairs collapsed into one signed value. All in watts.
 */
export type InverterPowerFlow = {
   pv1Watts: number;
   pv2Watts: number;
   // + charging, - discharging (input reg 10 - reg 11)
   batteryChargeWatts: number;
   // + importing from grid, - exporting to grid (input reg 27 - reg 26)
   gridImportWatts: number;
   // Grid -> battery through the AC-charge rectifier (input reg 17)
   acChargeWatts: number;
   // DC (PV/battery) -> AC loads. On the 12000XP all inverter output is
   // counted as EPS (reg 24); the "inverter power" reg 16 stays 0.
   inverterOutputWatts: number;
   // Total house load (input reg 170)
   loadWatts: number;
};

export type InverterCurrent = InverterPowerFlow & {
   gridL1Volts: number;
   gridL2Volts: number;
   // When these values were read (ms since epoch)
   updatedAt: number;
};

export const PowerFlowKeys: (keyof InverterPowerFlow)[] = [
   'pv1Watts',
   'pv2Watts',
   'batteryChargeWatts',
   'gridImportWatts',
   'acChargeWatts',
   'inverterOutputWatts',
   'loadWatts',
];

const NeededRegisters = [7, 8, 10, 11, 17, 24, 26, 27, 170, 193, 194];

/** Returns undefined unless every register we need has been read. */
export function readInverterValues(
   inputs: RegisterCache,
   updatedAt: number
): InverterCurrent | undefined {
   const r = (reg: number) => inputs.get(reg) as number;
   if (NeededRegisters.some(reg => inputs.get(reg) === undefined)) {
      return undefined;
   }
   const signed = (v: number) => (v >= 0x8000 ? v - 0x10000 : v);
   return {
      pv1Watts: r(7),
      pv2Watts: r(8),
      batteryChargeWatts: r(10) - r(11),
      gridImportWatts: r(27) - r(26),
      acChargeWatts: r(17),
      inverterOutputWatts: r(24),
      loadWatts: signed(r(170)),
      gridL1Volts: r(193) / 10,
      gridL2Volts: r(194) / 10,
      updatedAt,
   };
}

/** Averages power-flow samples between history recordings. */
export class PowerFlowAverager {
   private sums = emptyFlow();
   private count = 0;

   add(sample: InverterPowerFlow) {
      for (const key of PowerFlowKeys) this.sums[key] += sample[key];
      this.count++;
   }

   getAverageAndReset(): InverterPowerFlow | undefined {
      if (this.count === 0) return undefined;
      const avg = emptyFlow();
      for (const key of PowerFlowKeys) avg[key] = Math.round(this.sums[key] / this.count);
      this.sums = emptyFlow();
      this.count = 0;
      return avg;
   }
}

function emptyFlow(): InverterPowerFlow {
   return {
      pv1Watts: 0,
      pv2Watts: 0,
      batteryChargeWatts: 0,
      gridImportWatts: 0,
      acChargeWatts: 0,
      inverterOutputWatts: 0,
      loadWatts: 0,
   };
}

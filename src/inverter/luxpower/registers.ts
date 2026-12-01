/**
 * Register maps for the EG4 12000XP (Luxpower "SNA" firmware, FW ceaa-0709,
 * holding reg 19 device type 54).
 *
 * Primary source: EG4-18kPV-12LV Modbus RTU Protocol V58, cross-checked with
 * celsworth/lxp-bridge, joyfulhouse/pylxpweb and eg4_web_monitor (which has
 * 12000XP-specific firmware notes). Entries marked `verified` were checked
 * against live values from this inverter (e.g. BMS limits matching
 * config.json, per-leg powers summing to totals, clock matching wall time).
 *
 * Deliberately omitted because they're invalid on 12000XP firmware:
 * input 21/22 (EPS S/T volts), 123-126 (gen power/energy).
 */

export class RegisterCache {
   private values = new Map<number, number>();

   update(start: number, values: number[]) {
      values.forEach((v, i) => this.values.set(start + i, v));
   }

   get(register: number): number | undefined {
      return this.values.get(register);
   }
}

type Def = {
   name: string;
   reg: number;
   scale?: number; // divide raw by this
   signed?: boolean;
   u32?: boolean; // low word at reg, high word at reg+1
   byte?: 'low' | 'high';
   verified?: boolean;
};

const Inputs: Def[] = [
   { name: 'state', reg: 0 },
   { name: 'pv1V', reg: 1, scale: 10 },
   { name: 'pv2V', reg: 2, scale: 10 },
   { name: 'pv3V', reg: 3, scale: 10 },
   { name: 'batteryV', reg: 4, scale: 10, verified: true },
   { name: 'soc', reg: 5, byte: 'low', verified: true },
   { name: 'soh', reg: 5, byte: 'high' },
   { name: 'pv1W', reg: 7 },
   { name: 'pv2W', reg: 8 },
   { name: 'pv3W', reg: 9 },
   { name: 'batteryChargeW', reg: 10 },
   { name: 'batteryDischargeW', reg: 11 },
   { name: 'gridV', reg: 12, scale: 10, verified: true },
   { name: 'gridHz', reg: 15, scale: 100, verified: true },
   { name: 'inverterW', reg: 16 },
   { name: 'rectifierW', reg: 17 },
   { name: 'epsV', reg: 20, scale: 10, verified: true },
   { name: 'epsHz', reg: 23, scale: 100, verified: true },
   { name: 'epsW', reg: 24 },
   { name: 'epsVA', reg: 25 },
   { name: 'toGridW', reg: 26 },
   { name: 'fromGridW', reg: 27, verified: true },
   { name: 'pv1TodayKWh', reg: 28, scale: 10 },
   { name: 'pv2TodayKWh', reg: 29, scale: 10 },
   { name: 'pv3TodayKWh', reg: 30, scale: 10 },
   { name: 'inverterTodayKWh', reg: 31, scale: 10 },
   { name: 'rectifierTodayKWh', reg: 32, scale: 10 },
   { name: 'chargeTodayKWh', reg: 33, scale: 10 },
   { name: 'dischargeTodayKWh', reg: 34, scale: 10 },
   { name: 'epsTodayKWh', reg: 35, scale: 10 },
   { name: 'toGridTodayKWh', reg: 36, scale: 10 },
   { name: 'fromGridTodayKWh', reg: 37, scale: 10 },
   { name: 'bus1V', reg: 38, scale: 10 },
   { name: 'bus2V', reg: 39, scale: 10 },
   { name: 'pv1TotalKWh', reg: 40, u32: true, scale: 10 },
   { name: 'pv2TotalKWh', reg: 42, u32: true, scale: 10 },
   { name: 'pv3TotalKWh', reg: 44, u32: true, scale: 10 },
   { name: 'inverterTotalKWh', reg: 46, u32: true, scale: 10 },
   { name: 'rectifierTotalKWh', reg: 48, u32: true, scale: 10 },
   { name: 'chargeTotalKWh', reg: 50, u32: true, scale: 10 },
   { name: 'dischargeTotalKWh', reg: 52, u32: true, scale: 10 },
   { name: 'epsTotalKWh', reg: 54, u32: true, scale: 10, verified: true },
   { name: 'toGridTotalKWh', reg: 56, u32: true, scale: 10 },
   { name: 'fromGridTotalKWh', reg: 58, u32: true, scale: 10 },
   { name: 'faultCode', reg: 60, u32: true },
   { name: 'warningCode', reg: 62, u32: true },
   { name: 'tempInternalC', reg: 64, signed: true },
   { name: 'tempRadiator1C', reg: 65 },
   { name: 'tempRadiator2C', reg: 66 },
   { name: 'tempBatteryC', reg: 67 },
   { name: 'runtimeS', reg: 69, u32: true },
   // What the BMS (this project) reports to the inverter
   { name: 'bmsMaxChargeA', reg: 81, scale: 10, verified: true },
   { name: 'bmsMaxDischargeA', reg: 82, scale: 10, verified: true },
   { name: 'bmsChargeV', reg: 83, scale: 10, verified: true },
   { name: 'bmsDischargeCutoffV', reg: 84, scale: 10, verified: true },
   { name: 'bmsParallelCount', reg: 96 },
   { name: 'bmsCapacityAh', reg: 97 },
   { name: 'bmsCurrentA', reg: 98, scale: 10, signed: true },
   // 99-104 (BMS fault/warn, max/min cell V and temp) and 106 (cycle count)
   // read a constant 0x6659 sentinel when the BMS talks Pylontech RS485, so
   // they're left out.
   { name: 'inverterBatteryV', reg: 107, scale: 10, verified: true },
   { name: 'epsL1V', reg: 127, scale: 10, verified: true },
   { name: 'epsL2V', reg: 128, scale: 10, verified: true },
   { name: 'epsL1W', reg: 129 },
   { name: 'epsL2W', reg: 130 },
   { name: 'epsL1VA', reg: 131 },
   { name: 'epsL2VA', reg: 132 },
   { name: 'epsL1TodayKWh', reg: 133, scale: 10 },
   { name: 'epsL2TodayKWh', reg: 134, scale: 10 },
   { name: 'epsL1TotalKWh', reg: 135, u32: true, scale: 10, verified: true },
   { name: 'epsL2TotalKWh', reg: 137, u32: true, scale: 10, verified: true },
   { name: 'acCoupleW', reg: 153 },
   { name: 'loadW', reg: 170, signed: true, verified: true },
   { name: 'loadTodayKWh', reg: 171, scale: 10 },
   { name: 'loadTotalKWh', reg: 172, u32: true, scale: 10 },
   { name: 'gridL1V', reg: 193, scale: 10, verified: true },
   { name: 'gridL2V', reg: 194, scale: 10, verified: true },
   { name: 'inverterL1W', reg: 197 },
   { name: 'inverterL2W', reg: 198 },
   { name: 'rectifierL1W', reg: 199 },
   { name: 'rectifierL2W', reg: 200 },
   { name: 'toGridL1W', reg: 201 },
   { name: 'toGridL2W', reg: 202 },
   { name: 'fromGridL1W', reg: 203, verified: true },
   { name: 'fromGridL2W', reg: 204, verified: true },
];

const Holding: Def[] = [
   { name: 'deviceType', reg: 19, verified: true },
   { name: 'funcEnable', reg: 21 },
   { name: 'chargePowerPct', reg: 64 },
   { name: 'dischargePowerPct', reg: 65 },
   { name: 'acChargePower', reg: 66 },
   { name: 'acChargeSocLimit', reg: 67 },
];

function readDef(cache: RegisterCache, def: Def): number | undefined {
   const lo = cache.get(def.reg);
   if (lo === undefined) return undefined;
   let raw: number;
   if (def.u32) {
      const hi = cache.get(def.reg + 1);
      if (hi === undefined) return undefined;
      raw = hi * 0x10000 + lo;
   } else if (def.byte === 'low') {
      raw = lo & 0xff;
   } else if (def.byte === 'high') {
      raw = lo >> 8;
   } else {
      raw = def.signed && lo >= 0x8000 ? lo - 0x10000 : lo;
   }
   return def.scale ? raw / def.scale : raw;
}

function decode(cache: RegisterCache, defs: Def[]): Record<string, number> {
   const out: Record<string, number> = {};
   for (const def of defs) {
      const value = readDef(cache, def);
      if (value !== undefined) out[def.name] = value;
   }
   return out;
}

export function decodeInputs(cache: RegisterCache): Record<string, number | string> {
   const out: Record<string, number | string> = decode(cache, Inputs);
   const serial = ascii(cache, 115, 5);
   if (serial) out.serial = serial;
   return out;
}

export function decodeHolding(cache: RegisterCache): Record<string, number | string> {
   const out: Record<string, number | string> = decode(cache, Holding);
   const serial = ascii(cache, 2, 5);
   if (serial) out.serial = serial;
   const fwCode = ascii(cache, 7, 2);
   const r9 = cache.get(9);
   const r10 = cache.get(10);
   if (fwCode && r9 !== undefined && r10 !== undefined) {
      out.firmware = `${fwCode}-${hex2(r9 >> 8)}${hex2(r10 & 0xff)}`;
   }
   const [ym, dh, ms] = [cache.get(12), cache.get(13), cache.get(14)];
   if (ym !== undefined && dh !== undefined && ms !== undefined) {
      const pad = (n: number) => String(n).padStart(2, '0');
      out.clock =
         `20${pad(ym & 0xff)}-${pad(ym >> 8)}-${pad(dh & 0xff)} ` +
         `${pad(dh >> 8)}:${pad(ms & 0xff)}:${pad(ms >> 8)}`;
   }
   return out;
}

function ascii(cache: RegisterCache, start: number, count: number): string | undefined {
   const bytes: number[] = [];
   for (let i = 0; i < count; i++) {
      const v = cache.get(start + i);
      if (v === undefined) return undefined;
      bytes.push(v & 0xff, v >> 8);
   }
   return Buffer.from(bytes).toString('ascii');
}

function hex2(n: number) {
   return n.toString(16).padStart(2, '0');
}

import { BatteryI } from "../../battery/battery";
import { Config } from "../../config";
import { ChargingModule, ChargeParameters } from "./charging-module";
import { ProtectedBool, StickyBool } from "../../utils";
import { inverterLogger } from '../../logger';
import { StorageInterface } from "../../storage";

// We hover at full for hours, and each update is a write to disk. This is only
// compared to durations in days, so it doesn't need to be exact.
const FULL_CHARGE_UPDATE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The name means nothing
 *
 * Charge based on the shunt's state of charge, occasionally fully charging
 * to the so the shunt has a reference point.
 **/
export class Latterby implements ChargingModule {
   private battery: BatteryI;
   private config: Config;
   private socChargeAllowed: ProtectedBool = new ProtectedBool(true);
   private socDischargeAllowed: ProtectedBool = new ProtectedBool(true);
   private timeChargeAllowed: StickyBool;
   private timeDischargeAllowed: StickyBool;
   private storage: StorageInterface;

   constructor(config: Config, battery: BatteryI, storage: StorageInterface) {
      this.storage = storage;
      this.battery = battery;
      this.config = config;
      const rechargeDelaySec = this.myConfig().rechargeDelaySec;
      // minTrueDurationS = 0 to allow immediate disabling when needed
      // It's the disabling that we should make sticky.
      this.timeChargeAllowed = new StickyBool(true, 0, rechargeDelaySec);
      this.timeDischargeAllowed = new StickyBool(true, 0, rechargeDelaySec);
   }

   myConfig() {
      const conf = this.config.bms.chargingStrategy.latterby;
      if (!conf) {
         throw new Error("Latterby config not found");
      }
      return conf;
   }

   getChargeDischargeInfo(): ChargeParameters {
      const socWindow = this.activeSocWindow();
      const highCapacityActive = this.highCapacityActive();
      const validUntil = this.storage.get().highCapacityModeValidUntil;
      const socPct = this.getStateOfCharge() * 100;

      const isFull = socPct >= socWindow.stopChargeAtPct;
      const isEmpty = socPct <= socWindow.stopDischargeAtPct;

      this.socChargeAllowed.update(!isFull, socPct <= socWindow.resumeChargeAtPct);
      this.socDischargeAllowed.update(!isEmpty, socPct >= socWindow.resumeDischargeAtPct);

      this.timeChargeAllowed.set(this.socChargeAllowed.get());
      this.timeDischargeAllowed.set(this.socDischargeAllowed.get());
      const chargingEnabled = this.needsFullCharge() || (this.socChargeAllowed.get() && this.timeChargeAllowed.get());
      const dischargingEnabled = this.socDischargeAllowed.get() && this.timeDischargeAllowed.get() && this.dischargeAllowedByTime();

      inverterLogger.info(
         "Latterby: SOC:%d% highCap:%s needsFullCharge:%s timeCharge:%s socCharge:%s => charge:%s | timeDelayDischarge:%s socDischarge:%s timeOfDayDischarge:%s => discharge:%s",
         socPct.toFixed(1),
         highCapacityActive,
         this.needsFullCharge(), this.timeChargeAllowed.get(), this.socChargeAllowed.get(), chargingEnabled,
         this.timeDischargeAllowed.get(), this.socDischargeAllowed.get(), this.dischargeAllowedByTime(), dischargingEnabled,
      );

      this.detectFullCharge();

      return {
         chargeCurrentLimit: chargingEnabled ? this.config.battery.charging.maxAmps : 0,
         dischargeCurrentLimit: this.config.battery.discharging.maxAmps,
         chargingEnabled,
         dischargingEnabled,
         chargeFromGrid: this.needsGridCharge(),
         _meta: {
            socPct,
            isFull,
            isEmpty,
            socChargeAllowed: this.socChargeAllowed.get(),
            socDischargeAllowed: this.socDischargeAllowed.get(),
            timeChargeAllowed: this.timeChargeAllowed.get(),
            timeChargeAllowedBufferS: this.timeChargeAllowed.getRemainingS(),
            timeDischargeAllowed: this.timeDischargeAllowed.get(),
            timeDischargeAllowedBufferS: this.timeDischargeAllowed.getRemainingS(),
            needsFullCharge: this.needsFullCharge(),
            needsGridCharge: this.needsGridCharge(),
            dischargeAllowedByTime: this.dischargeAllowedByTime(),
            highCapacityActive,
            highCapacityModeValidUntil: validUntil,
            activeStopChargeAtPct: socWindow.stopChargeAtPct,
            activeResumeChargeAtPct: socWindow.resumeChargeAtPct,
            activeStopDischargeAtPct: socWindow.stopDischargeAtPct,
            activeResumeDischargeAtPct: socWindow.resumeDischargeAtPct,
         },
      };
   }

   highCapacityActive(): boolean {
      const conf = this.myConfig();
      const validUntil = this.storage.get().highCapacityModeValidUntil;
      return !!(conf.highCapacity && validUntil && Date.now() < validUntil);
   }

   activeSocWindow() {
      const conf = this.myConfig();
      const normal = {
         stopChargeAtPct: conf.stopChargeAtPct,
         resumeChargeAtPct: conf.resumeChargeAtPct,
         stopDischargeAtPct: conf.stopDischargeAtPct,
         resumeDischargeAtPct: conf.resumeDischargeAtPct,
      };
      if (this.highCapacityActive() && conf.highCapacity) {
         return { ...normal, ...stripUndefined(conf.highCapacity) };
      }
      return normal;
   }

   needsFullCharge(): boolean {
      const sinceLastFullCharge = Date.now() - (this.storage.get().lastFullCharge || 0);
      return sinceLastFullCharge >= this.myConfig().daysBetweenSynchronizations * 24 * 60 * 60 * 1000;
   }

   needsGridCharge(): boolean {
      const sinceLastFullCharge = Date.now() - (this.storage.get().lastFullCharge || 0);
      const config = this.myConfig();
      const gridDelayDays = config.chargeFromGridDelayDays;
      if (gridDelayDays === undefined) {
         return false;
      }
      const daysBeforeGridCharge = gridDelayDays + config.daysBetweenSynchronizations;
      return sinceLastFullCharge >= daysBeforeGridCharge * 24 * 60 * 60 * 1000;
   }

   dischargeAllowedByTime(): boolean {
      const range = this.myConfig().disableDischargeTimeRange;
      if (!range) {
         return true;
      }
      const pad = (n: number) => String(n).padStart(2, '0');
      const t = new Date();
      const current = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
      return current < range.from || current > range.to;
   }

   getStateOfCharge(): number {
      const soc = this.battery.getStateOfCharge();
      return this.needsFullCharge() ?
         // On a sync day, never report full and hover at 0.99.
         // This lets us charge till we hit the max cell volts
         Math.min(0.99, soc) :
         soc;
   }

   detectFullCharge() {
      const isFullyCharged =
         this.battery.getStateOfCharge() >= 1 &&
         this.battery.getVoltage() >= this.myConfig().synchronizationVoltage;

      const sinceLastUpdate = Date.now() - (this.storage.get().lastFullCharge || 0);
      // Negative if the clock was set back, in which case replace it
      const updatedRecently = sinceLastUpdate >= 0 && sinceLastUpdate < FULL_CHARGE_UPDATE_INTERVAL_MS;

      if (isFullyCharged && !updatedRecently) {
         inverterLogger.info("Latterby: Battery 100% charged at %dV, updating lastFullCharge timestamp", this.battery.getVoltage());
         this.storage.update({lastFullCharge: Date.now()});
      }
   }
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
   const out: Partial<T> = {};
   for (const k of Object.keys(obj) as Array<keyof T>) {
      if (obj[k] !== undefined) out[k] = obj[k];
   }
   return out;
}

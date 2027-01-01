import { Config } from "../config";
import { History, type HistoryRange } from "./history";
import { Request, Response, Application } from 'express';
import { BatteryI } from "../battery/battery";
import { BMS } from "../bms/bms";
import { StorageInterface } from "../storage";
import { localIpAddress } from "../utils";
import type { InverterMonitorI } from "../inverter/luxpower/dongle-client";

// Most history points a request can get, so none can copy the whole history
export const MAX_HISTORY_POINTS = 2000;

export class HistoryServer {
   private history: History;
   private battery: BatteryI;
   private config: Config;
   private bms: BMS;
   private storage: StorageInterface;
   private inverterMonitor?: InverterMonitorI;

   constructor(app: Application, history: History, battery: BatteryI, config: Config, bms: BMS, storage: StorageInterface, inverterMonitor?: InverterMonitorI) {
      this.inverterMonitor = inverterMonitor;
      this.history = history;
      this.battery = battery;
      this.config = config;
      this.bms = bms;
      this.storage = storage;
      this.init(app);
   }

   private init(app: Application) {
      app.get('/history', (req: Request, res: Response) => {
         const query = parseHistoryQuery(req.query);
         if ('error' in query) {
            res.status(400).json(query);
            return;
         }
         const { from, to, limit } = query;
         // Without a range, limit means "the most recent N samples"
         const values = from === undefined && to === undefined
            ? this.history.getValues(limit)
            : this.history.getRange({ from, to, limit });
         res.json(values);
      });
      app.get('/current', (req: Request, res: Response) => {
         const historyLimit = parseLimit(req.query.history, 30);
         const response = {
            cellVoltageRange: this.battery.getCellVoltageRange(),
            tempRange: this.battery.getTemperatureRange(),
            stateOfCharge: this.battery.getStateOfCharge(),
            voltage: this.battery.getVoltage(),
            amps: this.battery.getCurrent(),
            watts: (this.battery.getCurrent() || 0) * this.battery.getVoltage(),
            modules: Object.values(this.battery.modules).map(module => ({
               id: module.getId(),
               cellVoltages: module.cellVoltages,
               temperatures: module.temperatures,
               balancing: module.balancing,
            })),
            modulesInSeries: this.config.battery.modulesInSeries,
            // Seconds since this process started
            uptimeS: Math.round(process.uptime()),
            timeSinceInverterComms: Math.round(this.bms.getTimeSinceInverterComms()),
            serialConnected: this.bms.getSerialConnected(),
            downtime: {
                rs485: this.bms.inverterRs485Downtime.getDowntime(),
                // don't include canbus while we're not using it
                // canbus: this.bms.canbusInverter.downtime.getDowntime(),
                battery: this.battery.downtime.getDowntime(),
                shunt: this.battery.shunt.downtime.getDowntime(),
                ...(this.inverterMonitor ? { dongle: this.inverterMonitor.downtime.getDowntime() } : {}),
            },
            history: this.history.getValues(historyLimit),
            shunt: this.battery.shunt.getAllData(),
            inverter: this.inverterMonitor?.getCurrent() ?? null,
            // lastReadings is only for restarts, and old by now
            storage: { ...this.storage.get(), lastReadings: undefined },
            localApiUrl: this.localApiUrl(),
            config: this.config,
            ...this.history.snapshotState,
         };
         res.json(response);
      });
   }

   /**
    * Where a browser on our network can reach this server directly. Reads are
    * usually proxied in from outside, but writes have to come straight here.
    */
   private localApiUrl(): string | undefined {
      const ip = localIpAddress();
      const port = this.config.history.httpPort;
      return ip && port ? `http://${ip}:${port}` : undefined;
   }
}

/**
 * Reads `from`, `to` (ms since the epoch, or any date string Date.parse
 * accepts) and `limit` from a /history query string. `limit` defaults to, and
 * can't exceed, MAX_HISTORY_POINTS.
 */
export function parseHistoryQuery(query: Request['query']): HistoryRange | { error: string } {
   const from = parseTime(query.from);
   const to = parseTime(query.to);
   if (Number.isNaN(from)) return { error: `Invalid 'from': ${query.from}` };
   if (Number.isNaN(to)) return { error: `Invalid 'to': ${query.to}` };
   return { from, to, limit: parseLimit(query.limit) };
}

/** A sample count from a query string, at most MAX_HISTORY_POINTS */
export function parseLimit(value: unknown, fallback = MAX_HISTORY_POINTS): number {
   const limit = parseInt(String(value));
   return limit > 0 ? Math.min(limit, MAX_HISTORY_POINTS) : fallback;
}

function parseTime(value: unknown): number | undefined {
   if (value === undefined || value === '') return undefined;
   const str = String(value);
   return /^\d+$/.test(str) ? Number(str) : Date.parse(str);
}

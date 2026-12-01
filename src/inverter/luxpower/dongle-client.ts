import net from 'node:net';
import { inverterLogger as logger } from '../../logger';
import { Downtime } from '../../history/downtime';
import { PacketStats } from '../../comms/packet-stats';
import {
   buildReadRequest,
   DeviceFunction,
   FrameReader,
   parseTranslatedData,
   TcpFunction,
   type Frame,
} from './frame';
import { RegisterCache } from './registers';
import {
   PowerFlowAverager,
   readInverterValues,
   type InverterCurrent,
   type InverterPowerFlow,
} from './inverter-values';

export interface InverterMonitorI {
   getCurrent(): InverterCurrent | undefined;
   getAveragePowerFlowAndReset(): InverterPowerFlow | undefined;
   stop(): void;
   // TCP connection to the dongle is open
   readonly isConnected: boolean;
   // Up whenever a valid reply arrives from the inverter
   readonly downtime: Downtime;
   // total = requests sent, bad = requests with no valid reply
   readonly packetStats: PacketStats;
}

export type DongleOptions = {
   host: string;
   port: number;
   pollIntervalMs: number;
   downtimeS: number;
   holdingRefreshMs?: number;
   requestTimeoutMs?: number;
   reconnectDelayMs?: number;
};

type ReadFunction = typeof DeviceFunction.ReadInput | typeof DeviceFunction.ReadHold;

const INPUT_BLOCKS = [0, 127, 254];
const HOLDING_BLOCKS = [0, 127, 254, 381];
const BLOCK_SIZE = 127;

/**
 * Polls an EG4 / Luxpower inverter through its WiFi dongle (TCP 8000).
 *
 * Only ever sends READ requests (buildReadRequest refuses anything else).
 * Requests go one at a time, each waiting for its reply: the dongle
 * processes them serially (~240ms each) and drops requests sent too fast.
 */
export class LuxpowerDongle implements InverterMonitorI {
   readonly inputs = new RegisterCache();
   readonly holding = new RegisterCache();
   readonly downtime: Downtime;
   readonly packetStats = new PacketStats();
   private connected = false;
   private readonly opts: Required<DongleOptions>;
   private socket?: net.Socket;
   private reader = new FrameReader();
   private serials?: { datalogSerial: string; inverterSerial: string };
   private pending?: { fn: number; start: number; done: (ok: boolean) => void };
   private current?: InverterCurrent;
   private averager = new PowerFlowAverager();
   private lastHoldingRefresh = 0;
   private polling = false;
   private stopped = false;
   private timers = new Set<NodeJS.Timeout>();

   constructor(opts: DongleOptions) {
      this.opts = {
         holdingRefreshMs: 60_000,
         requestTimeoutMs: 2_000,
         reconnectDelayMs: 5_000,
         ...opts,
      };
      this.downtime = new Downtime(`${opts.host}:${opts.port}`, 'dongle', opts.downtimeS * 1000);
   }

   get isConnected(): boolean {
      return this.connected;
   }

   start() {
      this.connect();
   }

   stop() {
      this.stopped = true;
      this.timers.forEach(t => clearTimeout(t));
      this.timers.clear();
      this.pending?.done(false);
      this.socket?.destroy();
   }

   getCurrent(): InverterCurrent | undefined {
      return this.current;
   }

   getAveragePowerFlowAndReset(): InverterPowerFlow | undefined {
      return this.averager.getAverageAndReset();
   }

   private connect() {
      if (this.stopped) return;
      const { host, port } = this.opts;
      logger.info('Connecting to inverter dongle at %s:%d', host, port);
      this.reader = new FrameReader();
      const socket = net.connect(port, host);
      this.socket = socket;
      // Polling keeps the link busy; silence means the dongle is gone
      socket.setTimeout(Math.max(15_000, this.opts.pollIntervalMs * 5));
      socket.on('connect', () => {
         this.connected = true;
         logger.info('Connected to inverter dongle');
         // The dongle sends a holding-register dump on connect, which
         // tells us the serials we need to make requests.
      });
      socket.on('data', chunk => this.onData(chunk));
      socket.on('timeout', () => {
         logger.warn('Inverter dongle went quiet, reconnecting');
         socket.destroy();
      });
      socket.on('error', err => logger.warn('Inverter dongle socket error: %s', err.message));
      socket.on('close', () => {
         if (this.socket === socket) {
            this.socket = undefined;
            this.connected = false;
         }
         this.pending?.done(false);
         if (!this.stopped) {
            logger.info('Inverter dongle connection closed, retrying');
            this.later(() => this.connect(), this.opts.reconnectDelayMs);
         }
      });
   }

   private onData(chunk: Buffer) {
      let frames: Frame[];
      try {
         frames = this.reader.push(chunk);
      } catch (e) {
         logger.warn('Bad frame from inverter dongle: %s', (e as Error).message);
         this.reader = new FrameReader();
         return;
      }
      for (const frame of frames) {
         if (frame.tcpFunction !== TcpFunction.TranslatedData) continue;
         let block;
         try {
            block = parseTranslatedData(frame.payload, frame.protocol);
         } catch (e) {
            logger.warn('Bad payload from inverter dongle: %s', (e as Error).message);
            continue;
         }
         const fromInverter = frame.payload.readUInt8(2) === 1;
         if (!fromInverter || !block.crcOk || !block.values.length) continue;
         this.downtime.up();

         if (block.deviceFunction === DeviceFunction.ReadInput) {
            this.inputs.update(block.startRegister, block.values);
         } else if (block.deviceFunction === DeviceFunction.ReadHold) {
            this.holding.update(block.startRegister, block.values);
         }
         if (!this.serials) {
            this.serials = {
               datalogSerial: frame.datalogSerial,
               inverterSerial: block.inverterSerial,
            };
            logger.info('Inverter dongle %s, inverter %s', frame.datalogSerial, block.inverterSerial);
         }
         if (
            this.pending &&
            this.pending.fn === block.deviceFunction &&
            this.pending.start === block.startRegister
         ) {
            this.pending.done(true);
         }
      }
      if (this.serials && !this.polling) {
         this.polling = true;
         void this.pollLoop();
      }
   }

   private async pollLoop() {
      while (!this.stopped) {
         const started = Date.now();
         if (this.socket && this.serials) {
            await this.pollOnce();
         }
         if (this.stopped) break;
         const wait = Math.max(0, this.opts.pollIntervalMs - (Date.now() - started));
         await new Promise<void>(resolve => this.later(resolve, wait));
      }
   }

   private async pollOnce() {
      const results = [];
      for (const start of INPUT_BLOCKS) {
         results.push(await this.request(DeviceFunction.ReadInput, start));
      }
      // Blocks 0 and 127 hold everything the power flow needs
      if (results[0] && results[1]) {
         const values = readInverterValues(this.inputs, Date.now());
         if (values) {
            this.current = values;
            this.averager.add(values);
         }
      } else {
         logger.verbose('Inverter poll incomplete: %j', results);
      }

      if (Date.now() - this.lastHoldingRefresh > this.opts.holdingRefreshMs) {
         this.lastHoldingRefresh = Date.now();
         for (const start of HOLDING_BLOCKS) {
            await this.request(DeviceFunction.ReadHold, start);
         }
      }
   }

   private request(fn: ReadFunction, start: number): Promise<boolean> {
      const socket = this.socket;
      if (!socket || !this.serials || this.stopped) return Promise.resolve(false);
      return new Promise(resolve => {
         const timer = this.later(() => finish(false), this.opts.requestTimeoutMs);
         const finish = (ok: boolean) => {
            if (this.pending?.done !== finish) return;
            this.pending = undefined;
            // Replies with a bad CRC are ignored, so they end up here too
            if (!ok && !this.stopped) this.packetStats.incrementBad();
            clearTimeout(timer);
            this.timers.delete(timer);
            resolve(ok);
         };
         this.pending = { fn, start, done: finish };
         this.packetStats.incrementTotal();
         socket.write(
            buildReadRequest({
               ...this.serials!,
               deviceFunction: fn,
               startRegister: start,
               count: BLOCK_SIZE,
            })
         );
      });
   }

   private later(fn: () => void, ms: number) {
      const timer = setTimeout(() => {
         this.timers.delete(timer);
         fn();
      }, ms);
      this.timers.add(timer);
      return timer;
   }
}

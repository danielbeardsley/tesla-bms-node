import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { FrameReader, parseTranslatedData } from './frame';
import { LuxpowerDongle } from './dongle-client';
import { RegisterCache } from './registers';
import { buildReadResponse, loadCapture, loadCaptureChunks } from './test-helpers';
import { sleep } from '../../utils';

type Request = { fn: number; start: number; count: number; action: number };

/**
 * Pretends to be the WiFi dongle: sends a holding dump on connect (like the
 * real one) and answers read requests from captured register values.
 */
class FakeDongle {
   server: net.Server;
   requests: Request[] = [];
   overlapping = 0;
   connections = 0;
   ignoreNext = 0;
   corruptNext = 0;
   sockets: net.Socket[] = [];
   private inFlight = 0;
   private regs = loadCapture();
   readonly ready: Promise<number>;

   constructor(private replyDelayMs = 10) {
      this.server = net.createServer(socket => this.onConnection(socket));
      this.ready = new Promise(resolve =>
         this.server.listen(0, '127.0.0.1', () => {
            resolve((this.server.address() as net.AddressInfo).port);
         })
      );
   }

   private onConnection(socket: net.Socket) {
      this.connections++;
      this.sockets.push(socket);
      socket.on('error', () => {});
      socket.write(loadCaptureChunks()[0]); // holding 0-79 dump
      const reader = new FrameReader();
      socket.on('data', chunk => {
         for (const frame of reader.push(chunk)) {
            const block = parseTranslatedData(frame.payload, frame.protocol);
            const req = {
               fn: block.deviceFunction,
               start: block.startRegister,
               count: frame.payload.readUInt16LE(16),
               action: frame.payload.readUInt8(2),
            };
            this.requests.push(req);
            if (this.inFlight > 0) this.overlapping++;
            if (this.ignoreNext > 0) {
               this.ignoreNext--;
               continue;
            }
            this.inFlight++;
            const corrupt = this.corruptNext > 0;
            if (corrupt) this.corruptNext--;
            setTimeout(() => {
               this.inFlight--;
               const reply = this.respond(req);
               if (corrupt) reply[40] ^= 0xff; // breaks the CRC
               if (!socket.destroyed) socket.write(reply);
            }, this.replyDelayMs);
         }
      });
   }

   setInput(reg: number, value: number) {
      this.regs.inputs.update(reg, [value]);
   }

   private respond(req: Request) {
      const cache: RegisterCache = req.fn === 4 ? this.regs.inputs : this.regs.holding;
      const values = Array.from({ length: req.count }, (_, i) => cache.get(req.start + i) ?? 0);
      return buildReadResponse({
         datalogSerial: 'BJ44300884',
         inverterSerial: '44830P0474',
         deviceFunction: req.fn,
         startRegister: req.start,
         values,
      });
   }

   dropConnections() {
      this.sockets.forEach(s => s.destroy());
      this.sockets = [];
   }

   close() {
      this.dropConnections();
      this.server.close();
   }
}

async function waitFor(check: () => boolean, timeoutMs = 3000) {
   const start = Date.now();
   while (!check()) {
      if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting');
      await sleep(10);
   }
}

describe('LuxpowerDongle', () => {
   let fake: FakeDongle;
   let dongle: LuxpowerDongle;

   async function startDongle(fakeDongle = new FakeDongle()) {
      fake = fakeDongle;
      const port = await fake.ready;
      dongle = new LuxpowerDongle({
         host: '127.0.0.1',
         port,
         pollIntervalMs: 50,
         downtimeS: 0.3,
         requestTimeoutMs: 200,
         reconnectDelayMs: 50,
      });
      dongle.start();
   }

   afterEach(() => {
      dongle?.stop();
      fake?.close();
   });

   it('polls input registers and exposes current values', async () => {
      await startDongle();
      await waitFor(() => dongle.holding.get(381) !== undefined);
      expect(dongle.getCurrent()).toMatchObject({
         gridImportWatts: 1501,
         loadWatts: 1501,
         gridL1Volts: 119.5,
         gridL2Volts: 121.8,
      });
      // Polled all input blocks and refreshed holdings
      expect(fake.requests).toEqual(
         expect.arrayContaining([
            { fn: 4, start: 0, count: 127, action: 0 },
            { fn: 4, start: 127, count: 127, action: 0 },
            { fn: 4, start: 254, count: 127, action: 0 },
            { fn: 3, start: 381, count: 127, action: 0 },
         ])
      );
      expect(dongle.inputs.get(380)).toBe(0);
      expect(dongle.holding.get(19)).toBe(54);
   });

   it('only sends read requests, one at a time', async () => {
      await startDongle();
      await waitFor(() => fake.requests.length >= 15);
      expect(fake.requests.every(r => (r.fn === 3 || r.fn === 4) && r.action === 0)).toBe(true);
      expect(fake.overlapping).toBe(0);
   });

   it('tracks changes and averages samples between history records', async () => {
      await startDongle();
      await waitFor(() => dongle.getCurrent() !== undefined);
      dongle.getAveragePowerFlowAndReset();
      fake.setInput(10, 0);
      fake.setInput(11, 2000); // discharging
      await waitFor(() => dongle.getCurrent()?.batteryChargeWatts === -2000);
      const avg = dongle.getAveragePowerFlowAndReset();
      expect(avg?.batteryChargeWatts).toBeLessThan(0);
      expect(avg?.batteryChargeWatts).toBeGreaterThanOrEqual(-2000);
   });

   it('moves on when a reply never arrives', async () => {
      const fakeDongle = new FakeDongle();
      fakeDongle.ignoreNext = 1;
      await startDongle(fakeDongle);
      await waitFor(() => dongle.getCurrent() !== undefined);
      expect(fake.requests[0]).toMatchObject({ fn: 4, start: 0 });
   });

   it('reconnects when the connection drops', async () => {
      await startDongle();
      await waitFor(() => dongle.getCurrent() !== undefined);
      fake.dropConnections();
      await waitFor(() => fake.connections === 2);
      const before = fake.requests.length;
      await waitFor(() => fake.requests.length > before + 3);
   });

   it('stays quiet until it knows the serials', async () => {
      const fakeDongle = new FakeDongle();
      // Swallow the connect-time dump so no serials are learned
      fakeDongle.server.removeAllListeners('connection');
      fakeDongle.server.on('connection', socket => socket.on('data', () => fakeDongle.requests.push({} as Request)));
      await startDongle(fakeDongle);
      await sleep(200);
      expect(fake.requests).toHaveLength(0);
      expect(dongle.getCurrent()).toBeUndefined();
   });

   describe('health', () => {
      it('counts requests, and requests without a valid reply as bad', async () => {
         const fakeDongle = new FakeDongle();
         fakeDongle.ignoreNext = 1;
         fakeDongle.corruptNext = 0;
         await startDongle(fakeDongle);
         await waitFor(() => fake.requests.length >= 2);
         fake.corruptNext = 1;
         await waitFor(() => fake.requests.length >= 10);
         const stats = dongle.packetStats.getStatsAndReset();
         // One dropped reply, one bad CRC
         expect(stats.bad).toBe(2);
         expect(stats.total).toBeGreaterThanOrEqual(9);
         expect(dongle.packetStats.getStatsAndReset()).toEqual({ total: expect.any(Number), bad: 0 });
      });

      it('reports up while replies arrive, and down after they stop', async () => {
         await startDongle();
         await waitFor(() => dongle.getCurrent() !== undefined);
         expect(dongle.downtime.getDowntime().isUp).toBe(true);
         fake.ignoreNext = Infinity;
         await waitFor(() => !dongle.downtime.getDowntime().isUp);
         expect(dongle.isConnected).toBe(true); // connected, but no answers
         fake.ignoreNext = 0;
         await waitFor(() => dongle.downtime.getDowntime().isUp);
         expect(dongle.downtime.getDowntime().eventCount).toBe(1);
      });

      it('tracks the connection state', async () => {
         await startDongle();
         expect(dongle.isConnected).toBe(false);
         await waitFor(() => dongle.isConnected);
         fake.dropConnections();
         await waitFor(() => !dongle.isConnected);
         await waitFor(() => dongle.isConnected);
      });
   });
});

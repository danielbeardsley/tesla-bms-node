/**
 * Passive listener for the EG4 / Luxpower WiFi dongle (TCP port 8000).
 * Never writes to the socket: it only decodes what the dongle broadcasts.
 *
 *   npx vite-node src/inverter/luxpower/listen.ts -- <host> [--raw file] [--json]
 */
import fs from 'node:fs';
import net from 'node:net';
import { DeviceFunction, FrameReader, parseTranslatedData, TcpFunction } from './frame';
import { decodeInputs, decodeHolding, RegisterCache } from './registers';

const args = process.argv.slice(2).filter(a => a !== '--');
const host = args[0] && !args[0].startsWith('--') ? args[0] : '192.168.1.135';
const rawIndex = args.indexOf('--raw');
const rawOut = rawIndex >= 0 ? fs.createWriteStream(args[rawIndex + 1]) : null;
const json = args.includes('--json');
const portIndex = args.indexOf('--port');
const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 8000;

const reader = new FrameReader();
const inputs = new RegisterCache();
const holding = new RegisterCache();
const t0 = Date.now();
let printInputsTimer: NodeJS.Timeout | undefined;
let printHoldingTimer: NodeJS.Timeout | undefined;

const socket = net.connect(port, host, () => console.error(`connected to ${host}:${port}`));
socket.on('data', chunk => {
   rawOut?.write(`${Date.now() - t0} ${chunk.toString('hex')}\n`);
   for (const frame of reader.push(chunk)) {
      if (frame.tcpFunction === TcpFunction.Heartbeat) {
         console.error('heartbeat');
         continue;
      }
      if (frame.tcpFunction !== TcpFunction.TranslatedData) {
         console.error(`tcp function 0x${frame.tcpFunction.toString(16)}, ${frame.payload.length}B`);
         continue;
      }
      const block = parseTranslatedData(frame.payload);
      const label = `fn=${block.deviceFunction} regs ${block.startRegister}..${block.startRegister + block.values.length - 1}`;
      if (!block.crcOk) {
         console.error(`${label}: bad CRC, ignoring`);
         continue;
      }
      console.error(`${new Date().toISOString()} ${label}`);
      if (block.deviceFunction === DeviceFunction.ReadInput) {
         inputs.update(block.startRegister, block.values);
         // A dump arrives as several consecutive blocks; print once it settles
         clearTimeout(printInputsTimer);
         printInputsTimer = setTimeout(() => print(decodeInputs(inputs)), 1500);
      } else if (block.deviceFunction === DeviceFunction.ReadHold) {
         holding.update(block.startRegister, block.values);
         clearTimeout(printHoldingTimer);
         printHoldingTimer = setTimeout(() => print(decodeHolding(holding)), 1500);
      }
   }
});
socket.on('close', () => {
   console.error('connection closed');
   process.exit(1);
});
socket.on('error', err => console.error('socket error:', err.message));

function print(values: Record<string, unknown>) {
   if (json) {
      console.log(JSON.stringify(values));
   } else {
      console.table(values);
   }
}

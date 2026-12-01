import fs from 'node:fs';
import path from 'node:path';
import { crc16Modbus, DeviceFunction, FrameReader, parseTranslatedData } from './frame';
import { RegisterCache } from './registers';

/** Raw chunks from a real 12000XP capture: holding 0-79 then inputs 0-380. */
export function loadCaptureChunks(): Buffer[] {
   return fs
      .readFileSync(path.join(__dirname, 'fixtures/capture-2026-11-30.txt'), 'utf8')
      .trim()
      .split('\n')
      .map(line => Buffer.from(line.split(' ')[1], 'hex'));
}

export function loadCapture() {
   const reader = new FrameReader();
   const inputs = new RegisterCache();
   const holding = new RegisterCache();
   for (const chunk of loadCaptureChunks()) {
      for (const frame of reader.push(chunk)) {
         const block = parseTranslatedData(frame.payload);
         const cache = block.deviceFunction === DeviceFunction.ReadInput ? inputs : holding;
         cache.update(block.startRegister, block.values);
      }
   }
   return { inputs, holding };
}

/** Builds a protocol-5 read response like the dongle sends. For tests. */
export function buildReadResponse(opts: {
   datalogSerial: string;
   inverterSerial: string;
   deviceFunction: number;
   startRegister: number;
   values: number[];
}): Buffer {
   const data = Buffer.alloc(15 + opts.values.length * 2);
   data.writeUInt8(1, 0); // action: from inverter
   data.writeUInt8(opts.deviceFunction, 1);
   data.write(opts.inverterSerial, 2, 10, 'ascii');
   data.writeUInt16LE(opts.startRegister, 12);
   data.writeUInt8(opts.values.length * 2, 14);
   opts.values.forEach((v, i) => data.writeUInt16LE(v, 15 + i * 2));

   const payload = Buffer.alloc(2 + data.length + 2);
   payload.writeUInt16LE(data.length + 2, 0);
   data.copy(payload, 2);
   payload.writeUInt16LE(crc16Modbus(data), 2 + data.length);

   const frame = Buffer.alloc(18 + payload.length);
   frame.writeUInt16LE(0x1aa1, 0);
   frame.writeUInt16LE(5, 2);
   frame.writeUInt16LE(frame.length - 6, 4);
   frame.writeUInt8(1, 6);
   frame.writeUInt8(0xc2, 7);
   frame.write(opts.datalogSerial, 8, 10, 'ascii');
   payload.copy(frame, 18);
   return frame;
}

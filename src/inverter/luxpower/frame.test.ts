import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
   buildReadRequest,
   crc16Modbus,
   FrameReader,
   parseFrame,
   parseTranslatedData,
   TcpFunction,
} from './frame';

// Real frames captured from an EG4 12000XP dongle. Each line: "<ms> <hex>"
const capture = fs
   .readFileSync(path.join(__dirname, 'fixtures/capture-2026-11-30.txt'), 'utf8')
   .trim()
   .split('\n')
   .map(line => Buffer.from(line.split(' ')[1], 'hex'));

describe('crc16Modbus', () => {
   it('matches the standard check value', () => {
      expect(crc16Modbus(Buffer.from('123456789', 'ascii'))).toBe(0x4b37);
   });
});

describe('FrameReader', () => {
   it('decodes captured frames', () => {
      const reader = new FrameReader();
      const frames = capture.flatMap(chunk => reader.push(chunk));
      expect(frames).toHaveLength(4);
      for (const frame of frames) {
         expect(frame.protocol).toBe(5);
         expect(frame.tcpFunction).toBe(TcpFunction.TranslatedData);
         expect(frame.datalogSerial).toBe('BJ44300884');
      }
      const blocks = frames.map(f => parseTranslatedData(f.payload));
      expect(blocks.map(b => [b.deviceFunction, b.startRegister, b.values.length])).toEqual([
         [3, 0, 80],
         [4, 0, 127],
         [4, 127, 127],
         [4, 254, 127],
      ]);
      expect(blocks.every(b => b.crcOk)).toBe(true);
      expect(blocks.every(b => b.inverterSerial === '44830P0474')).toBe(true);
   });

   it('reassembles frames split at arbitrary points and coalesced together', () => {
      const all = Buffer.concat(capture);
      const reader = new FrameReader();
      const frames = [];
      for (let i = 0; i < all.length; i += 7) {
         frames.push(...reader.push(all.subarray(i, i + 7)));
      }
      expect(frames).toHaveLength(4);
      expect(frames.map(f => parseTranslatedData(f.payload).crcOk)).toEqual([true, true, true, true]);
   });

   it('skips leading garbage', () => {
      const reader = new FrameReader();
      const frames = reader.push(Buffer.concat([Buffer.from([0x00, 0xa1, 0x99]), capture[0]]));
      expect(frames).toHaveLength(1);
   });

   it('flags a corrupted CRC', () => {
      const bad = Buffer.from(capture[1]);
      bad[40] ^= 0xff;
      const [frame] = new FrameReader().push(bad);
      expect(parseTranslatedData(frame.payload).crcOk).toBe(false);
   });
});

describe('buildReadRequest', () => {
   const base = { datalogSerial: 'BJ44300884', inverterSerial: '44830P0474' };

   it('builds a frame the parser accepts with a valid CRC', () => {
      const req = buildReadRequest({ ...base, deviceFunction: 4, startRegister: 127, count: 40 });
      expect(req.length).toBe(38);
      const frame = parseFrame(req);
      expect(frame.tcpFunction).toBe(TcpFunction.TranslatedData);
      expect(frame.datalogSerial).toBe('BJ44300884');
      const block = parseTranslatedData(frame.payload);
      expect(block).toMatchObject({ deviceFunction: 4, startRegister: 127, crcOk: true, values: [] });
      expect(frame.payload.readUInt8(2)).toBe(0); // action: request
      expect(frame.payload.readUInt16LE(16)).toBe(40); // register count
   });

   it('refuses to build anything but reads', () => {
      for (const fn of [6, 16]) {
         expect(() =>
            // @ts-expect-error writes are intentionally not representable
            buildReadRequest({ ...base, deviceFunction: fn, startRegister: 0, count: 1 })
         ).toThrow(/Refusing/);
      }
   });
});

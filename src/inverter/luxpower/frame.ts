/**
 * Decoder for the Luxpower / EG4 WiFi dongle TCP protocol (port 8000).
 *
 * The dongle forwards every reply the inverter sends (to the cloud or to any
 * connected client) to all TCP clients, so simply connecting and listening is
 * enough to see register dumps. This module only decodes; it never builds
 * requests.
 *
 * Frame layout (all integers little-endian):
 *   0  u16  prefix 0x1AA1 (bytes a1 1a)
 *   2  u16  protocol (1, 2 or 5 seen in the wild)
 *   4  u16  length of everything after byte 6
 *   6  u8   address (always 1)
 *   7  u8   tcp function (0xC1 heartbeat, 0xC2 translated data, ...)
 *   8  10B  datalogger serial (ascii)
 *  18  ...  payload (for translated data, see below)
 *
 * Translated data payload:
 *   0  u16  length of the rest of the payload (excludes these 2 bytes)
 *   2  u8   address (1 = response from inverter, 0 = request)
 *   3  u8   device function (3 read holding, 4 read input, 6/16 write)
 *   4  10B  inverter serial (ascii)
 *  14  u16  first register
 *  16  u8   byte count (read responses only)
 *  17  ...  register values, u16 each
 *  end u16  CRC16/MODBUS over payload[2 .. end-2]
 */

export const PREFIX = 0x1aa1;
export const HEADER_LENGTH = 18;

export const TcpFunction = {
   Heartbeat: 0xc1,
   TranslatedData: 0xc2,
   ReadParam: 0xc3,
   WriteParam: 0xc4,
} as const;

export const DeviceFunction = {
   ReadHold: 3,
   ReadInput: 4,
   WriteSingle: 6,
   WriteMulti: 16,
} as const;

export type Frame = {
   protocol: number;
   address: number;
   tcpFunction: number;
   datalogSerial: string;
   payload: Buffer;
};

export type RegisterBlock = {
   deviceFunction: number;
   inverterSerial: string;
   startRegister: number;
   values: number[];
   crcOk: boolean;
};

export function crc16Modbus(data: Buffer): number {
   let crc = 0xffff;
   for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) {
         crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
      }
   }
   return crc;
}

export function parseFrame(buf: Buffer): Frame {
   if (buf.length < HEADER_LENGTH) throw new Error(`Frame too short: ${buf.length}`);
   if (buf.readUInt16LE(0) !== PREFIX) throw new Error('Bad frame prefix');
   const length = buf.readUInt16LE(4);
   if (buf.length !== length + 6) {
      throw new Error(`Frame length mismatch: header says ${length + 6}, got ${buf.length}`);
   }
   return {
      protocol: buf.readUInt16LE(2),
      address: buf.readUInt8(6),
      tcpFunction: buf.readUInt8(7),
      datalogSerial: buf.toString('ascii', 8, 18),
      payload: buf.subarray(HEADER_LENGTH),
   };
}

/**
 * Builds a READ request (function 3 holding or 4 input). Deliberately
 * cannot build anything else: this module must never write to the inverter.
 */
export function buildReadRequest(opts: {
   datalogSerial: string;
   inverterSerial: string;
   deviceFunction: typeof DeviceFunction.ReadHold | typeof DeviceFunction.ReadInput;
   startRegister: number;
   count: number;
   protocol?: number;
}): Buffer {
   const { deviceFunction, startRegister, count } = opts;
   if (deviceFunction !== DeviceFunction.ReadHold && deviceFunction !== DeviceFunction.ReadInput) {
      throw new Error(`Refusing to build non-read function ${deviceFunction}`);
   }
   if (count < 1 || count > 127) throw new Error(`Bad register count ${count}`);
   assertSerial(opts.datalogSerial);
   assertSerial(opts.inverterSerial);

   const data = Buffer.alloc(16);
   data.writeUInt8(0, 0); // action: 0 = to inverter
   data.writeUInt8(deviceFunction, 1);
   data.write(opts.inverterSerial, 2, 10, 'ascii');
   data.writeUInt16LE(startRegister, 12);
   data.writeUInt16LE(count, 14);

   const payload = Buffer.alloc(2 + data.length + 2);
   payload.writeUInt16LE(data.length + 2, 0);
   data.copy(payload, 2);
   payload.writeUInt16LE(crc16Modbus(data), 2 + data.length);

   const frame = Buffer.alloc(HEADER_LENGTH + payload.length);
   frame.writeUInt16LE(PREFIX, 0);
   frame.writeUInt16LE(opts.protocol ?? 2, 2);
   frame.writeUInt16LE(frame.length - 6, 4);
   frame.writeUInt8(1, 6);
   frame.writeUInt8(TcpFunction.TranslatedData, 7);
   frame.write(opts.datalogSerial, 8, 10, 'ascii');
   payload.copy(frame, HEADER_LENGTH);
   return frame;
}

function assertSerial(serial: string) {
   if (!/^[\x20-\x7e]{10}$/.test(serial)) throw new Error(`Bad serial "${serial}"`);
}

export function parseTranslatedData(payload: Buffer, protocol = 2): RegisterBlock {
   const dataLength = payload.readUInt16LE(0);
   if (payload.length !== dataLength + 2) {
      throw new Error(`Payload length mismatch: says ${dataLength + 2}, got ${payload.length}`);
   }
   const deviceFunction = payload.readUInt8(3);
   const startRegister = payload.readUInt16LE(14);
   const crcExpected = payload.readUInt16LE(payload.length - 2);
   const crcOk = crc16Modbus(payload.subarray(2, payload.length - 2)) === crcExpected;
   const values: number[] = [];
   const isReadResponse =
      payload.readUInt8(2) === 1 &&
      (deviceFunction === DeviceFunction.ReadHold || deviceFunction === DeviceFunction.ReadInput);
   if (isReadResponse) {
      // Protocol 1 responses have no byte-count byte; values run up to the CRC
      const valuesStart = protocol === 1 ? 16 : 17;
      const byteCount = protocol === 1 ? payload.length - 2 - valuesStart : payload.readUInt8(16);
      for (let i = 0; i + 1 < byteCount; i += 2) {
         values.push(payload.readUInt16LE(valuesStart + i));
      }
   }
   return {
      deviceFunction,
      inverterSerial: payload.toString('ascii', 4, 14),
      startRegister,
      values,
      crcOk,
   };
}

/**
 * Reassembles frames from a TCP byte stream (frames can be split across or
 * coalesced into `data` events). Garbage before a prefix is skipped.
 */
export class FrameReader {
   private buffer = Buffer.alloc(0);

   push(chunk: Buffer): Frame[] {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      const frames: Frame[] = [];
      for (;;) {
         const start = this.buffer.indexOf(Buffer.from([0xa1, 0x1a]));
         if (start < 0) {
            // keep a trailing 0xa1 in case the prefix is split
            this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - 1));
            break;
         }
         if (start > 0) this.buffer = this.buffer.subarray(start);
         if (this.buffer.length < 6) break;
         const total = this.buffer.readUInt16LE(4) + 6;
         if (this.buffer.length < total) break;
         frames.push(parseFrame(this.buffer.subarray(0, total)));
         this.buffer = this.buffer.subarray(total);
      }
      return frames;
   }
}

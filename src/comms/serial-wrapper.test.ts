import { describe, it, expect } from 'vitest';
import { SerialWrapper } from './serial-wrapper';

const CR = 0x0d;

function getWrapper(pending: string) {
   const serial = new SerialWrapper('/dev/example', 9600, 'test');
   const internals = serial as unknown as { buffer: number[] };
   internals.buffer = [...Buffer.from(pending)];
   return serial;
}

const text = (bytes: number[]) => Buffer.from(bytes).toString();

describe('SerialWrapper', () => {
   it('should return packets that arrived before the read', async () => {
      const serial = getWrapper('one\rtwo\r');
      expect(text(await serial.readTillDelimiter(CR))).toBe('one\r');
      expect(text(await serial.readTillDelimiter(CR))).toBe('two\r');
   });

   it('should discard complete packets but keep a partial one', () => {
      const serial = getWrapper('one\rtwo\rthr');
      serial.discardThroughLast(CR);
      expect(text((serial as unknown as { buffer: number[] }).buffer)).toBe('thr');
   });
});

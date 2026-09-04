import * as os from 'os';

export function sleep(ms: number) {
   return new Promise(resolve => setTimeout(resolve, ms));
}

export function crc(data: number[]): number {
   const generator = 0x07;
   const finalCRC = data.reduce((crc, byte) => {
      crc = crc ^ byte;
      for (let i = 0; i < 8; i++) {
         if ((crc & 0x80) !== 0) crc = ((crc << 1) & 0xff) ^ generator;
         else crc = (crc << 1) & 0xff;
      }
      return crc;
   }, 0x00);

   return finalCRC;
}

export function bytesToUint16s(bytes: number[]) {
   return bytes.reduce((acc, byte, index) => {
      if (index % 2 === 0) {
         acc.push((byte << 8) + bytes[index + 1]);
      }
      return acc;
   }, [] as number[]);
}


export function clamp(value: number, min: number, max: number) {
   return Math.min(Math.max(value, min), max);
}

export function ramp(value: number, zeroVal: number, oneVal: number): number {
   return clamp((value - zeroVal) / (oneVal - zeroVal), 0, 1);
}

// Interfaces that exist on this machine but don't carry LAN traffic.
const VIRTUAL_INTERFACE = /^(lo|docker|br-|veth|virbr|tun|tap|zt|tailscale)/;

/**
 * The address other machines on our network use to reach us, if we have one.
 * Only private IPv4 counts: browsers restrict requests to the local network,
 * and they classify a globally-routable address as public no matter which
 * network it happens to sit on.
 */
export function localIpAddress(
   interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string | undefined {
   for (const [name, addresses] of Object.entries(interfaces)) {
      if (VIRTUAL_INTERFACE.test(name)) continue;
      for (const address of addresses ?? []) {
         if (address.internal || address.family !== 'IPv4') continue;
         if (isPrivateIPv4(address.address)) return address.address;
      }
   }
   return undefined;
}

function isPrivateIPv4(address: string): boolean {
   const [a, b] = address.split('.').map(Number);
   return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function orThrow<T>(arg: T|undefined): T {
   if (typeof arg === 'undefined') {
      throw new Error('Argument is undefined');
   }
   return arg;
}

/**
 * A boolean who's state will remain true or false for a minimum
 * amount of time. Useful for debouncing noisy signals.
 */
export class StickyBool {
   private value: boolean;
   private lastChange: number;
   private minTrueDurationS: number;
   private minFalseDurationS: number;

   constructor(initial: boolean, minTrueDurationS: number, minFalseDurationS: number) {
      this.value = initial;
      this.lastChange = Date.now();
      this.minTrueDurationS = minTrueDurationS;
      this.minFalseDurationS = minFalseDurationS;
   }

   set(newValue: boolean) {
      const different = newValue !== this.value;
      if (different) {
         const now = Date.now();
         const elapsedS = (now - this.lastChange) / 1000;
         const minDuration = this.value ? this.minTrueDurationS : this.minFalseDurationS;
         if (elapsedS >= minDuration) {
            this.value = newValue;
            this.lastChange = now;
         }
      }
   }

   get() {
      return this.value;
   }

   /** Seconds remaining before the current value is allowed to change. */
   getRemainingS(): number {
      const elapsedS = (Date.now() - this.lastChange) / 1000;
      const minDuration = this.value ? this.minTrueDurationS : this.minFalseDurationS;
      return Math.max(0, minDuration - elapsedS);
   }
}

export class ProtectedBool {
   private value: boolean = false;

   constructor(initial: boolean) {
      this.value = initial;
   }

   update(newValue: boolean, trueAllowed: boolean) {
      if (!newValue) {
         this.value = false;
      } else if (trueAllowed) {
         this.value = true;
      }
   }

   get() {
      return this.value;
   }
}

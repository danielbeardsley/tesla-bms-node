import { Packet } from './pylontech-packet';
import { PacketStats } from '../comms/packet-stats';

export interface Inverter {
   readPacket(timeout?: number): Promise<Packet>;
   writePacket(packet: Buffer): Promise<void>;
   /** Drop requests that arrived before we were ready to answer them */
   discardPendingPackets(): void;
   close(): void;
   readonly isConnected: boolean;
   packetStats: PacketStats;
}

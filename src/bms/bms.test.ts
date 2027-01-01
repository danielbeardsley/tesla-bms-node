import { describe, it, expect, vi } from 'vitest';
import { Packet } from '../inverter/pylontech-packet';
import { BMS } from './bms';
import { BatteryI } from '../battery/battery';
import { FakeBattery } from './fake-battery';
import { getTestConfig } from '../test-config';
import { localIpAddress, orThrow, sleep } from '../utils';
import { Command } from 'src/inverter/pylontech-command';
import type { ChargeInfo } from '../inverter/commands/get-charge-discharge-info';
import { HistoryColumns } from '../history/history';
import { Downtime } from '../history/downtime';
import { PacketStats } from '../comms/packet-stats';
import { StorageInterface, type StorageValues } from '../storage';
import { createApp } from '../server/server';
import type { InverterMonitorI } from '../inverter/luxpower/dongle-client';
import type { InverterPowerFlow } from '../inverter/luxpower/inverter-values';

describe('BMS', () => {
    it('Should read from the battery immediately', async () => {
        const battery = new FakeBattery();
        const readAllSpy = vi.spyOn(battery, 'readAll');
        const inverter = getInverter();
        const bms = new BMS(battery, inverter, getCanbusInverter(battery), getTestConfig(), fakeStorage());
        await bms.init();
        expect(readAllSpy).toHaveBeenCalled();
    });

    it('Should read from the battery in a loop', async () => {
        const battery = new FakeBattery();
        const readAll = vi.spyOn(battery, 'readAll');
        const balance = vi.spyOn(battery, 'balance');
        const stopBalancing = vi.spyOn(battery, 'stopBalancing');
        const config = getTestConfig();
        const inverter = getInverter();
        config.bms.intervalS = 0;

        const bms = new BMS(battery, inverter, getCanbusInverter(battery), config, fakeStorage());
        await bms.init();
        readAll.mockClear();
        bms.start();
        await sleep(0);
        await sleep(0);
        expect(readAll).toHaveBeenCalledTimes(2);
        // Once when the service starts and once for each loop
        expect(stopBalancing).toHaveBeenCalledTimes(3);
        expect(balance).toHaveBeenCalledTimes(2);
        bms.stop();
    });

    it('Should respond to inverter GetBatteryValues requests', async () => {
        const inverterRequest = getRequestPacket(Command.GetBatteryValues, 2);
        const responses = await getBmsResponse(inverterRequest);
        expect(responses[0][0].toString()).toMatchInlineSnapshot(`"20024600806211020C0E740E740E740E740E740E740E740E740E740E740E740E74050B7D0B7D0B7D0B7D0B7D00000000000002EA600000"`);
    });
    
    it('Should respond to inverter GetAlarmInfo requests', async () => {
        const inverterRequest = getRequestPacket(Command.GetAlarmInfo, 2);
        const responses = await getBmsResponse(inverterRequest);
        expect(responses[0][0].toString()).toMatchInlineSnapshot(`"20024600303A11010C0000000000000000000000000500000000000000000000000000"`);
    });

    it('Should respond to inverter GetChargeDischargeInfo requests', async () => {
        const inverterRequest = getRequestPacket(Command.GetChargeDischargeInfo, 2);
        const responses = await getBmsResponse(inverterRequest);
        expect(responses[0][0].toString()).toMatchInlineSnapshot(`"20024600B01402D5489C400000000000"`);
    });

    it('Should not respond to requests to a different battery', async () => {
        const inverterRequest = getRequestPacket(Command.GetBatteryValues, 3);
        const responses = await getBmsResponse(inverterRequest);
        expect(responses).toEqual([]);
    });

    it('Should answer the inverter before live shunt data when it has a saved state of charge', async () => {
        const battery = new FakeBattery();
        battery.shunt.ready = new Promise<void>(() => {});
        const inverter = getInverter();
        const writePacket = vi.spyOn(inverter, 'writePacket');
        const discard = vi.spyOn(inverter, 'discardPendingPackets');
        const bms = new BMS(battery, inverter, getCanbusInverter(battery), getTestConfig(), fakeStorage());
        await bms.init();
        bms.start();
        expect(discard).toHaveBeenCalledTimes(1);
        inverter.mockPacketFromInverter(getRequestPacket(Command.GetChargeDischargeInfo, 2));
        await sleep(0);
        expect(writePacket).toHaveBeenCalledTimes(1);
        bms.stop();
    });

    it('Should wait for the shunt when there is no state of charge', async () => {
        const battery = new FakeBattery();
        let ready = () => {};
        battery.shunt.ready = new Promise<void>(resolve => { ready = resolve; });
        vi.spyOn(battery.shunt, 'getSOC').mockReturnValue(undefined as unknown as number);
        const bms = new BMS(battery, getInverter(), getCanbusInverter(battery), getTestConfig(), fakeStorage());
        let initialized = false;
        const init = bms.init().then(() => { initialized = true; });
        await sleep(5);
        expect(initialized).toBe(false);
        ready();
        await init;
    });

    it('Should wait for a charge info reply, not other replies, before shutdown', async () => {
        const battery = new FakeBattery();
        const inverter = getInverter();
        const bms = new BMS(battery, inverter, getCanbusInverter(battery), getTestConfig(), fakeStorage());
        await bms.init();
        bms.start();
        await sleep(0);
        let done = false;
        const wait = bms.waitForChargeInfoReply(5_000).then(() => { done = true; });
        inverter.mockPacketFromInverter(getRequestPacket(Command.GetAlarmInfo, 2));
        await sleep(100);
        expect(done).toBe(false);
        inverter.mockPacketFromInverter(getRequestPacket(Command.GetChargeDischargeInfo, 2));
        await wait;
        bms.stop();
    });

    it('Should give up waiting for a reply after the time limit', async () => {
        const battery = new FakeBattery();
        const bms = new BMS(battery, getInverter(), getCanbusInverter(battery), getTestConfig(), fakeStorage());
        await bms.waitForChargeInfoReply(10);
    });

    it.each([
        { name: 'recent', ageMs: 1_000, replies: 1 },
        { name: 'too old', ageMs: 6_000, replies: 0 },
    ])('Should answer before init only if saved readings are recent: $name', async ({ ageMs, replies }) => {
        const battery = new FakeBattery();
        vi.spyOn(battery, 'restoreReadings').mockImplementation(() => { battery.lastUpdateDate = Date.now() - ageMs; });
        const storage = fakeStorage();
        storage.get = () => ({ lastFullCharge: Date.now(), lastReadings: { modules: {} } });
        const inverter = getInverter();
        const writePacket = vi.spyOn(inverter, 'writePacket');
        const readPacket = vi.spyOn(inverter, 'readPacket');
        const bms = new BMS(battery, inverter, getCanbusInverter(battery), getTestConfig(), storage);
        bms.resumeFromSavedReadings();
        inverter.mockPacketFromInverter(getRequestPacket(Command.GetChargeDischargeInfo, 2));
        await sleep(5);
        expect(writePacket).toHaveBeenCalledTimes(replies);
        // start() must not add a second reader
        const reads = readPacket.mock.calls.length;
        await bms.init();
        bms.start();
        expect(readPacket.mock.calls.length).toBe(replies ? reads : 1);
        bms.stop();
    });

    it('Should save the battery readings when stopping', async () => {
        const battery = new FakeBattery();
        const readings = { shunt: { soc: 0.5, timestamp: 1234 }, modules: {} };
        vi.spyOn(battery, 'getReadings').mockReturnValue(readings);
        const storage = fakeStorage();
        const update = vi.spyOn(storage, 'update');
        const bms = new BMS(battery, getInverter(), getCanbusInverter(battery), getTestConfig(), storage);
        bms.stop();
        expect(update).toHaveBeenCalledWith({ lastReadings: readings });
    });

    it('Should call canbus.open()', async () => {
        const {bms, open} = await getBmsWithCanbus();
        expect(open).toHaveBeenCalled();
        bms.stop();
    });

    it('Should call canbus.sendBatteryInfoToInverter()', async () => {
        const {bms, sendBatteryInfoToInverter} = await getBmsWithCanbus();
        await sleep(0);
        expect(sendBatteryInfoToInverter.mock.calls).toMatchInlineSnapshot(`
          [
            [
              {
                "_meta": {
                  "batteryInfoRecent": false,
                  "safeChargeInfo": {
                    "chargeCurrentLimit": 0,
                    "chargingEnabled": true,
                    "dischargeCurrentLimit": 100,
                    "dischargingEnabled": false,
                  },
                  "safeTemp": true,
                },
                "chargeCurrentLimit": 0,
                "chargeFromGrid": false,
                "chargeVoltLimit": 54.6,
                "chargingEnabled": false,
                "dischargeCurrentLimit": 100,
                "dischargeVoltLimit": 40,
                "dischargingEnabled": false,
              },
            ],
          ]
        `);
        bms.stop();
    });
});

describe('BMS inverter readings', () => {
    const flow: InverterPowerFlow = {
        pv1Watts: 1200,
        pv2Watts: 800,
        batteryChargeWatts: -500,
        gridImportWatts: 300,
        acChargeWatts: 0,
        inverterOutputWatts: 2400,
        loadWatts: 2700,
    };

    function fakeMonitor(): InverterMonitorI & { stopped: boolean } {
        let averaged = false;
        const packetStats = new PacketStats();
        packetStats.incrementTotal();
        packetStats.incrementTotal();
        packetStats.incrementBad();
        return {
            stopped: false,
            isConnected: true,
            downtime: new Downtime('127.0.0.1:8000', 'dongle', 10_000),
            packetStats,
            getCurrent: () => ({ ...flow, gridL1Volts: 120.1, gridL2Volts: 121.2, updatedAt: 1000 }),
            // One average, then nothing (no new samples)
            getAveragePowerFlowAndReset() {
                if (averaged) return undefined;
                averaged = true;
                return flow;
            },
            stop() { this.stopped = true; },
        };
    }

    it('Should expose current inverter values and power-flow history', async () => {
        const config = getTestConfig();
        const port = config.history.httpPort = 8091;
        const battery = new FakeBattery();
        const app = createApp();
        const server = app.listen(port);
        const monitor = fakeMonitor();
        config.bms.intervalS = 0;
        const bms = new BMS(battery, getInverter(), getCanbusInverter(battery), config, fakeStorage(), app, monitor);
        await bms.init();
        bms.start();
        await sleep(5);

        const current = await (await fetch(`http://127.0.0.1:${port}/current`)).json() as { inverter: object };
        expect(current.inverter).toEqual({
            ...flow,
            gridL1Volts: 120.1,
            gridL2Volts: 121.2,
            updatedAt: 1000,
        });

        const history = await (await fetch(`http://127.0.0.1:${port}/history`)).json() as { inverter: Record<string, (number|null)[]> };
        // First record has the averaged sample, later ones had no new readings
        expect(Object.keys(history.inverter)).toEqual(Object.keys(flow));
        for (const [key, value] of Object.entries(flow)) {
            expect(history.inverter[key][0]).toBe(value);
            expect(history.inverter[key].slice(1).every(v => v === null)).toBe(true);
        }
        // Grid volts are only on /current
        expect(history.inverter).not.toHaveProperty('gridL1Volts');

        // Dongle health, alongside RS485's
        const health = current as unknown as {
            serialConnected: Record<string, boolean>,
            downtime: Record<string, { name: string, isUp: boolean }>,
        };
        expect(health.serialConnected.dongle).toBe(true);
        expect(health.downtime.dongle).toMatchObject({ name: 'dongle', isUp: true });
        const stats = (history as unknown as { dongle: { total: number[], bad: number[] } }).dongle;
        expect(stats.total[0]).toBe(2);
        expect(stats.bad[0]).toBe(1);
        expect(stats.total.slice(1).every(v => v === 0)).toBe(true);

        bms.stop();
        expect(monitor.stopped).toBe(true);
        server.close();
    });
});

describe('BMS History', () => {
    it('Should expose module balancing state in /current', async () => {
        const config = getTestConfig();
        const port = config.history.httpPort = 8090;
        const inverter = getInverter();
        const battery = new FakeBattery();
        battery.modules[1].balancing = [false, false, true, true, false, false];
        const app = createApp();
        const server = app.listen(port);
        const bms = new BMS(battery, inverter, getCanbusInverter(battery), config, fakeStorage(), app);
        await bms.init();
        bms.start();
        await sleep(0);
        const result = await fetch(`http://127.0.0.1:${port}/current`);
        const current = await result.json() as { modules: { id: number, balancing: boolean[] }[] };
        const module1 = current.modules.find(m => m.id === 1)!;
        const module2 = current.modules.find(m => m.id === 2)!;
        expect(module1.balancing).toEqual([false, false, true, true, false, false]);
        expect(module2.balancing).toEqual([false, false, false, false, false, false]);
        bms.stop();
        server.close();
    });

    it('Should expose app uptime in whole seconds in /current', async () => {
        const config = getTestConfig();
        const port = config.history.httpPort = 8092;
        const battery = new FakeBattery();
        const app = createApp();
        const server = app.listen(port);
        const uptime = vi.spyOn(process, 'uptime').mockReturnValue(3723.6);
        const bms = new BMS(battery, getInverter(), getCanbusInverter(battery), config, fakeStorage(), app);
        try {
            await bms.init();
            const result = await fetch(`http://127.0.0.1:${port}/current`);
            const current = await result.json() as { uptimeS: number };
            expect(current.uptimeS).toBe(3724);
        } finally {
            uptime.mockRestore();
            bms.stop();
            server.close();
        }
    });

    it('Should serve history recordings', async () => {
        const config = getTestConfig();
        const port = config.history.httpPort = 8089;
        const inverter = getInverter();
        const battery = new FakeBattery();
        battery.temperatureRange = {min: 18, max: 21, spread: 3};
        battery.voltageRange = {min: 3.6, max: 3.7, spread: 0.1};
        battery.voltage = 48;
        battery.current = 2;
        const app = createApp();
        const server = app.listen(port);
        const bms = new BMS(battery, inverter, getCanbusInverter(battery), config, fakeStorage(), app);
        await bms.init();
        bms.start();
        // Let the BMs read the battery and store the history
        await sleep(0);
        const result = await fetch(`http://127.0.0.1:${port}/history`);
        const json = await result.json() as HistoryColumns & { timestamps?: number[] };
        delete json.timestamps;
        expect(json).toEqual({
            stateOfCharge: [0],
            batteryVolts: [48],
            batteryAmps: [2],
            batteryWatts: [96],
            batteryCellVoltsMin: [3.6],
            batteryCellVoltsMax: [3.7],
            batteryTempMin: [18],
            batteryTempMax: [21],
            tesla: packetStats(0,0),
            rs485: packetStats(0,0),
            shunt: packetStats(0,0),
            canbus: packetStats(0,0),
            dongle: packetStats(0,0),
            // No inverter dongle configured
            inverter: {
                pv1Watts: [null],
                pv2Watts: [null],
                batteryChargeWatts: [null],
                gridImportWatts: [null],
                acChargeWatts: [null],
                inverterOutputWatts: [null],
                loadWatts: [null],
            },
        });
        // Let the BMs read the battery and store the history
        const localIp = localIpAddress();
        const resultCurrent = await fetch(`http://127.0.0.1:${port}/current`);
        const current = await resultCurrent.json();
        const { serialConnected, downtime } = current as { serialConnected: object, downtime: object };
        // No dongle configured, so no dongle keys
        expect(serialConnected).not.toHaveProperty('dongle');
        expect(downtime).not.toHaveProperty('dongle');
        (current as ({timeSinceInverterComms: number|null})).timeSinceInverterComms = null; // we don't test this
        (current as ({uptimeS: number|null})).uptimeS = null; // tested separately
        (current as ({serialConnected: object|null})).serialConnected = null; // we don't test this
        (current as ({downtime: object|null})).downtime = null; // we don't test this
        (current as ({history: object|null})).history = null; // we don't test this
        (current as ({config: object|null})).config = null; // we don't test this
        expect(current).toEqual({
            cellVoltageRange: {
                min: 3.6,
                max: 3.7,
                spread: 0.1,
            },
            tempRange: {
                min: 18,
                max: 21,
                spread: 3,
            },
            voltage: 48,
            amps: 2,
            watts: 96,
            modules: [
                {
                    cellVoltages: [3.7, 3.7, 3.7, 3.7, 3.7, 3.7],
                    temperatures: [21, 21, 21, 21, 21, 21, 21],
                    balancing: [false, false, false, false, false, false],
                    id: 1,
                },
                {
                    cellVoltages: [3.7, 3.7, 3.7, 3.7, 3.7, 3.7],
                    temperatures: [21, 21, 21, 21, 21, 21, 21],
                    balancing: [false, false, false, false, false, false],
                    id: 2,
                }
            ],
            stateOfCharge: 0,
            modulesInSeries: [[0,1]],
            uptimeS: null,
            timeSinceInverterComms: null,
            serialConnected: null,
            storage: {
               lastFullCharge: expect.any(Number),
            },
            localApiUrl: localIp ? `http://${localIp}:${port}` : undefined,
            downtime: null,
            history: null,
            config: null,
            shunt: {},
            inverter: null,
        });
        bms.stop();
        server.close();
    });
});

function getInverter() {
    const packets = [] as Array<Packet | Promise<Packet>>;
    const packetSenders = [] as Array<(packet: Packet) => void>;
    function stagePacket() {
        const packetPromise = new Promise((resolve) => packetSenders.push(resolve));
        packets.push(packetPromise as Promise<Packet>);
    }
    stagePacket();
    return {
        mockPacketFromInverter: async (packet: Packet) => {
            orThrow(packetSenders.pop())(packet);
            stagePacket();
        },
        readPacket: async (_timeout?: number): Promise<Packet> => {
            return orThrow(packets.pop());
        },
        writePacket: async (_packet: Buffer) => {
        },
        discardPendingPackets() { },
        close() { },
        isConnected: true,
        packetStats: new PacketStats(),
    };
}

// ===============
function getCanbusInverter(_battery: BatteryI) {
   return {
     async open(): Promise<void> { },
     close(): void { },
     sendBatteryInfoToInverter(_chargeData: ChargeInfo) { },
     getTsOflastInverterMessage() { return 0 },
     isConnected: true,
     downtime: new Downtime('/p', 'canbus', 1000),
     packetStats: new PacketStats(),
   }
}

function getRequestPacket(command: Command, address: number) {
    return {
        version: 0x20,
        address,
        command,
        data: Buffer.alloc(0),
        datalength: 0,
        lengthChecksum: 0,
    }
}

async function getBmsWithCanbus() {
    const battery = new FakeBattery();
    const config = getTestConfig();
    const inverter = getInverter();
    const canbusInverter = getCanbusInverter(battery);
    const open = vi.spyOn(canbusInverter, 'open');
    const sendBatteryInfoToInverter = vi.spyOn(canbusInverter, 'sendBatteryInfoToInverter');
    config.inverter.canbusSerialPort.transmitIntervalMs = 0;
    const bms = new BMS(battery, inverter, canbusInverter, config, fakeStorage());
    await bms.init();
    bms.start();
    return { bms, battery, inverter, canbusInverter, open, sendBatteryInfoToInverter };
}

async function getBmsResponse(inverterRequest: Packet) {
    const battery = new FakeBattery();
    const config = getTestConfig();
    const inverter = getInverter();
    const writePacket = vi.spyOn(inverter, 'writePacket');
    config.bms.intervalS = 0;
    const bms = new BMS(battery, inverter, getCanbusInverter(battery), config, fakeStorage());
    await bms.init();
    bms.start();
    // Let the BMs read the battery
    await sleep(0);
    inverter.mockPacketFromInverter(inverterRequest);
    // let the BMS process the packet and respond
    await sleep(0);
    bms.stop();
    return writePacket.mock.calls;
}

function packetStats(total: number, bad: number) {
   return {
      total: [total],
      bad: [bad],
   };
}

function fakeStorage() {
   return {
      get: () => ({
         lastFullCharge: Date.now(),
      } as StorageValues),
      update: (_values: Partial<StorageValues>) => {}
   } as StorageInterface;
}


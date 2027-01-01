import { logger, inverterLogger, batteryLogger } from '../logger';
import { BatteryI } from '../battery/battery';
import { Config } from '../config';
import { Inverter } from '../inverter/inverter';
import { Command, commandToMessage } from '../inverter/pylontech-command';
import type { Packet } from '../inverter/pylontech-packet';
import { History } from '../history/history';
import type { CanbusSerialPortI } from '../inverter/canbus';
import { packetStats as batteryPacketStats } from '../battery/tesla-comms';
import { sleep } from '../utils';
// =========
import GetChargeDischargeInfo, { ChargeInfo } from '../inverter/commands/get-charge-discharge-info';
import GetBatteryValues from '../inverter/commands/get-battery-values';
import GetAlarmInfo, { AlarmState } from '../inverter/commands/get-alarm-info';
import { ChargingModule } from './charging/charging-module';
import { VoltageA } from './charging/voltage-a';
import { Latterby } from './charging/latterby';
import { BatterySafety } from './battery-safety';
import { HistoryServer } from '../history/history-server';
import { Downtime } from '../history/downtime';
import { type StorageInterface } from '../storage';
import { Application } from 'express';
import { registerChargingRoutes } from '../server/charging-routes';
import type { InverterMonitorI } from '../inverter/luxpower/dongle-client';

const BATTERY_ADDRESS = 2;
const SHUNT_READY_TIMEOUT_MS = 10_000;
// Closing a port can drop bytes that are still in the USB adapter
const REPLY_TRANSMIT_MS = 50;

class BMS {
    private battery: BatteryI;
    private batteryTimer: NodeJS.Timeout;
    private inverterTimer: NodeJS.Timeout;
    private config: Config;
    private inverter: Inverter;
    public readonly canbusInverter: CanbusSerialPortI;
    private history: History;
    private batterySafety: BatterySafety;
    private stopping = false;
    private chargingModules: {
        voltageA: ChargingModule;
        latterby: ChargingModule;
    }
    public readonly inverterRs485Downtime: Downtime;
    private inverterMonitor?: InverterMonitorI;
    private storage: StorageInterface;
    private onChargeInfoReply?: () => void;
    private answeringInverter = false;

    constructor(battery: BatteryI, inverter: Inverter, canbusInverter: CanbusSerialPortI, config: Config, storage: StorageInterface, app?: Application, inverterMonitor?: InverterMonitorI) {
        this.battery = battery;
        this.inverterMonitor = inverterMonitor;
        this.config = config;
        this.storage = storage;
        this.inverter = inverter;
        this.canbusInverter = canbusInverter;
        inverterLogger.info("Using config %j", config.inverter);
        batteryLogger.info("Using config %j", config.battery);
        logger.info("Using history config %j", config.history);
        this.history = new History(config.history.samplesToKeep);
        if (app) {
            new HistoryServer(app, this.history, battery, config, this, storage, inverterMonitor);
            registerChargingRoutes(app, storage);
        }
        this.chargingModules = {
            voltageA: new VoltageA(config, battery),
            latterby: new Latterby(config, battery, storage),
        };
        this.batterySafety = new BatterySafety(config, battery, 0.99);
        this.inverterRs485Downtime = new Downtime(
           config.inverter.serialPort.deviceName,
           'inverter',
           config.inverter.serialPort.downtimeS * 1_000
        );
    }

    /**
     * Start answering the inverter from the readings the last run saved, if
     * they're recent enough. Otherwise start() does it, after live readings.
     */
    public resumeFromSavedReadings() {
        const readings = this.storage.get().lastReadings;
        if (!readings) {
            return;
        }
        this.battery.restoreReadings(readings);
        if (this.isBatteryInfoRecent() && this.battery.shunt.getSOC() !== undefined) {
            logger.info("Answering the inverter from saved battery readings");
            this.answerInverter();
        }
    }

    private answerInverter() {
        if (this.answeringInverter) {
            return;
        }
        this.answeringInverter = true;
        this.inverter.discardPendingPackets();
        void this.listenForInverterPacket();
    }

    private isBatteryInfoRecent() {
        return Date.now() - this.battery.getLastUpdateDate() < this.config.bms.batteryRecencyLimitS * 1000;
    }

    async init() {
        await this.battery.stopBalancing();
        await this.battery.readAll();
        // Without a state of charge we'd fall back to guessing it from voltage.
        // After a quick restart we already have one, saved by the last run.
        if (this.battery.shunt.getSOC() === undefined) {
            await this.waitForShunt();
        }
    }

    // Wait up to 10 seconds for shunt to be ready, otherwise, move on.
    private async waitForShunt() {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
           this.battery.shunt.ready,
           new Promise(resolve => { timer = setTimeout(resolve, SHUNT_READY_TIMEOUT_MS); })
        ]);
        // A pending timer would keep the process from exiting
        clearTimeout(timer);
    }

    private async listenForInverterPacket() {
        try {
            const packet = await this.inverter.readPacket();
            try {
                await this.handlePacket(packet);
            } catch (e) {
                // TODO actually log this 'e', logger.error doesn't
                logger.error("Failed when creating inverter response packet", e)
            }
        } catch (e) {
            // TODO actually log this 'e', logger.error doesn't
            logger.error("Failed when reading inverter packet", e)
        } finally {
            if (!this.stopping) {
                setTimeout(this.listenForInverterPacket.bind(this), 0);
            }
        }
    }

    private async handlePacket(packet: Packet) {
        const commandText = commandToMessage(packet.command);
        if (packet.address !== BATTERY_ADDRESS) {
            inverterLogger.silly('Packet not for us (%s): %j', commandText, packet);
            return;
        }

        this.inverterRs485Downtime.up();

        inverterLogger.verbose('Received packet (%s): %j', commandText, packet);
        let responsePacket: Buffer|null = null;
        const modules = Object.values(this.battery.modules);

        if (packet.command === Command.GetBatteryValues) {
            const chargingStrategyName = this.config.bms.chargingStrategy.name;
            const strategy = this.chargingModules[chargingStrategyName];
            const stateOfCharge = strategy.getStateOfCharge();

            responsePacket = GetBatteryValues.Response.generate(packet.address, {
                infoFlag: 0x11, // 0x11 = things have changed since last time
                batteryNumber: packet.address,
                battery: {
                    cellVolts: modules.flatMap(module => module.cellVoltages),
                    temperaturesC: modules.flatMap(module => module.temperatures),
                    currentA: 0,
                    voltage: this.battery.getVoltage(),
                    cycleCount: 0,
                    stateOfCharge,
                    totalCapacityAh: this.battery.getCapacityAh(),
                }
            });

        } else if (packet.command === Command.GetAlarmInfo) {
            const cellVolts = modules.flatMap(module => module.cellVoltages);
            const temps = modules.flatMap(module => module.temperatures);
            responsePacket = GetAlarmInfo.Response.generate(packet.address, {
                infoFlag: 0x11, // 0x11 = things have changed since last time
                cellVolts: cellVolts.map(() => AlarmState.Normal),
                temperatures: temps.map(() => AlarmState.Normal),
                chargeCurrent: AlarmState.Normal,
                batteryVolts: AlarmState.Normal,
                dischargeCurrent: AlarmState.Normal,
            });

        } else if (packet.command === Command.GetChargeDischargeInfo) {
            const chargeInfo = this.getChargeDischargeInfo();
            responsePacket = GetChargeDischargeInfo.Response.generate(packet.address, chargeInfo);
        }

        if (responsePacket) {
            await this.inverter.writePacket(responsePacket);
            if (packet.command === Command.GetChargeDischargeInfo) {
                this.onChargeInfoReply?.();
            }
        }
    }

    public start() {
        batteryLogger.info(`Starting Battery monitoring every %ds`, this.config.bms.intervalS);
        if (this.batteryTimer) {
            throw new Error("BMS already running");
        }
        // Every pass records history, so wait for a live current reading
        void this.waitForShunt().then(() => this.monitorBattery());
        this.answerInverter();
        void this.canbusInverter.open().then(() => this.startCanbusTransmission());
    }

    private startCanbusTransmission() {
        if (!this.config.inverter.canbusSerialPort.deviceName) {
            inverterLogger.warn("Canbus serial port not configured, skipping canbus transmission");
            return;
        }
        const intervalMs = this.config.inverter.canbusSerialPort.transmitIntervalMs;
        logger.info("Starting canbus transmission");
        this.inverterTimer = setInterval(() => {
            const chargeData = this.getChargeDischargeInfo();
            this.canbusInverter.sendBatteryInfoToInverter(chargeData);
        }, intervalMs);
    }

    /**
     * Resolves just after we next answer a charge info request, or after
     * maxWaitMs. Stopping then gives the next process the most time to start
     * before the inverter asks again.
     */
    public async waitForChargeInfoReply(maxWaitMs: number) {
        if (!this.inverterRs485Downtime.getDowntime().isUp) {
            return;
        }
        let timer: NodeJS.Timeout | undefined;
        const replied = await new Promise<boolean>(resolve => {
            this.onChargeInfoReply = () => resolve(true);
            timer = setTimeout(() => resolve(false), maxWaitMs);
        });
        clearTimeout(timer);
        this.onChargeInfoReply = undefined;
        if (replied) {
            await sleep(REPLY_TRANSMIT_MS);
        }
    }

    /**
     * Closes everything right away. Resolves once our state is saved.
     */
    public stop(): Promise<void> {
        logger.info('Stopping BMS...');
        this.stopping = true;
        clearTimeout(this.batteryTimer);
        clearInterval(this.inverterTimer);
        const saved = this.saveReadings();
        this.battery.close();
        this.inverter.close();
        this.canbusInverter.close();
        this.inverterMonitor?.stop();
        logger.info('BMS stopped');
        return saved;
    }

    private async saveReadings() {
        try {
            await this.storage.update({ lastReadings: this.battery.getReadings() });
        } catch (err) {
            logger.error("Failed to save the battery readings", err);
        }
    }

    public getSerialConnected() {
        return {
            battery: this.battery.isConnected,
            shunt: this.battery.shunt.isConnected,
            rs485: this.inverter.isConnected,
            canbus: this.canbusInverter.isConnected,
            ...(this.inverterMonitor ? { dongle: this.inverterMonitor.isConnected } : {}),
        };
    }

    public getTimeSinceInverterComms() {
        const rs485 = this.inverterRs485Downtime.getDowntime();
        const canbus = this.canbusInverter.downtime.getDowntime();
        return Math.min(rs485.timeSinceLastUpS, canbus.timeSinceLastUpS);
    }

    private getChargeDischargeInfo(): ChargeInfo {
        const batteryInfoRecent = this.isBatteryInfoRecent();
        const safeTemp = this.battery.isTemperatureSafe();
        const tempRange = this.battery.getTemperatureRange();

        inverterLogger.silly("Battery temp range: %d - %d", tempRange.min, tempRange.max);
        if (!safeTemp) {
           inverterLogger.warn("Battery temperature out of range (%d - %d), battery disabled", this.config.battery.safety.lowTempCutoffC, this.config.battery.safety.highTempCutoffC);
        }

        const safeChargeInfo = this.batterySafety.getChargeDischargeInfo();

        const chargingStrategyName = this.config.bms.chargingStrategy.name;
        const strategy = this.chargingModules[chargingStrategyName];
        const chargeInfo = strategy.getChargeDischargeInfo();

        const chargingEnabled    = safeTemp && batteryInfoRecent && safeChargeInfo.chargingEnabled    && chargeInfo.chargingEnabled;
        const dischargingEnabled = safeTemp && batteryInfoRecent && safeChargeInfo.dischargingEnabled && chargeInfo.dischargingEnabled;

        const result = {
            chargeVoltLimit: this.config.battery.charging.maxVolts,
            dischargeVoltLimit: this.config.battery.discharging.minVolts,
            chargeCurrentLimit: Math.min(safeChargeInfo.chargeCurrentLimit, chargeInfo.chargeCurrentLimit),
            dischargeCurrentLimit: Math.min(safeChargeInfo.dischargeCurrentLimit, chargeInfo.dischargeCurrentLimit),
            chargingEnabled,
            dischargingEnabled,
            chargeFromGrid: Boolean(chargeInfo.chargeFromGrid) && chargingEnabled,
            _meta: {
                safeTemp,
                batteryInfoRecent,
                safeChargeInfo,
            }
        };

        this.history.updateSnapshotState({
           chargeSafety: safeChargeInfo,
           chargeModule: chargeInfo,
           chargeResult: result,
        });

        return result;
    }


    private async monitorBattery() {
        if (this.stopping) {
            return;
        }
        const now = Date.now();
        try {
            batteryLogger.debug("Starting work loop");
            await this.work();
        } catch (err) {
            logger.error(err)
        }
        batteryLogger.verbose("Finished work loop in %d ms", Date.now() - now);
        // We may have been stopped during the work above
        if (this.stopping) {
            return;
        }
        const refreshDelay = this.config.bms.intervalS * 1000
        this.batteryTimer = setTimeout(
            this.monitorBattery.bind(this),
            refreshDelay
        );
    }

    private async work() {
        const beforeUpdate = Date.now();
        try {
            await this.battery.stopBalancing();
            await this.battery.readAll();
            const range = this.battery.getCellVoltageRange();
            // Set this to slightly less than the measurement interval
            // so balancing ends a bit before the next measurement,
            // giving the cells a chance to settle so we get a truer voltage
            const secondsToBalance = this.config.bms.intervalS * 0.9;
            await this.battery.balance(secondsToBalance);
            batteryLogger.verbose(`Cell voltage spread:${(range.spread*1000).toFixed(0)}mV range: ${range.min.toFixed(3)}V - ${range.max.toFixed(3)}V`);
        } finally {
            this.recordHistory();
        }
        // Return true if all batteries were updated
        return this.battery.getLastUpdateDate() > beforeUpdate;
    }

    private recordHistory() {
        const bat = batteryPacketStats.getStatsAndReset();
        const batRatio = bat.total > 0 ? bat.bad / bat.total : 0;
        if (bat.bad) {
            batteryLogger.warn("Tesla Packets: total: %d, bad: %d%", bat.total, (batRatio * 100).toFixed(2));
        }

        const cellVoltageRange = this.battery.getCellVoltageRange();
        const tempRange = this.battery.getTemperatureRange();
        const voltage = this.battery.getVoltage();
        const amps = this.battery.getAverageCurrentAndReset() ?? this.battery.getCurrent() ?? 0;
        this.history.add(Date.now(), {
            stateOfCharge: this.battery.getStateOfCharge(),
            batteryVolts: voltage,
            batteryAmps: amps,
            batteryWatts: amps * voltage,
            batteryCellVoltsMin: cellVoltageRange.min,
            batteryCellVoltsMax: cellVoltageRange.max,
            batteryTempMin: tempRange.min,
            batteryTempMax: tempRange.max,
            tesla: bat,
            rs485: this.inverter.packetStats.getStatsAndReset(),
            shunt: this.battery.shunt.packetStats.getStatsAndReset(),
            canbus: this.canbusInverter.packetStats.getStatsAndReset(),
            dongle: this.inverterMonitor?.packetStats.getStatsAndReset() ?? { total: 0, bad: 0 },
            inverter: this.inverterMonitor?.getAveragePowerFlowAndReset(),
        });
    }
}

export { 
    BMS
};

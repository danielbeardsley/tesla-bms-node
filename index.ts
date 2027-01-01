import './src/compile-cache'; // must be first
import { Battery } from './src/battery/battery';
import { TeslaComms } from './src/battery/tesla-comms';
import { SerialWrapper } from './src/comms/serial-wrapper';
import { getConfig } from './src/config';
import { Downtime } from './src/history/downtime';
import { BMS } from './src/bms/bms';
import { Pylontech } from './src/inverter/pylontech';
import { CanbusSerialPort } from './src/inverter/canbus';
import { SerialPort } from 'serialport';
import { VictronSmartShunt } from './src/battery/shunt';
import { batteryLogger, inverterLogger, logger } from './src/logger';
import { createModules, verifyModules } from './src/battery/tesla-module-factory';
import { Storage } from './src/storage';
import { LuxpowerDongle } from './src/inverter/luxpower/dongle-client';

function getTeslaComms() {
   const config = getConfig();
   const serialConfig = config.battery.serialPort;
   const serial = new SerialWrapper(serialConfig.deviceName, TeslaComms.BAUD, "tesla bms ttl");
   void serial.open();
   return new TeslaComms(serial);
}

function getShunt() {
   const config = getConfig();
   const path = config.battery.shunt.deviceName;
   const port = new SerialPort({
      path,
      baudRate: 19200,
      dataBits: 8,
      parity: 'none',
   });
   const downtime = new Downtime(path, 'shunt', config.battery.shunt.downtimeS * 1_000);
   return new VictronSmartShunt(port, downtime);
}

function getInverter() {
   const config = getConfig();
   inverterLogger.info('Starting inverter communications');
   const inverterConfig = config.inverter.serialPort;
   const serial = new SerialWrapper(
      inverterConfig.deviceName,
      inverterConfig.baudRate,
      'pylontech RS485 inverter',
   );
   void serial.open();
   return new Pylontech(serial);
}

async function getCanbusInverter(battery: Battery) {
   const config = getConfig();
   const canbusConfig = config.inverter.canbusSerialPort;
   const serial = new CanbusSerialPort(
      canbusConfig.deviceName,
      canbusConfig.baudRate,
      "canbus",
      battery,
   );
   return serial;
}

function getInverterMonitor() {
   const dongleConfig = getConfig().inverter.dongle;
   if (!dongleConfig) {
      inverterLogger.info('No inverter dongle configured, skipping register polling');
      return undefined;
   }
   const dongle = new LuxpowerDongle(dongleConfig);
   dongle.start();
   return dongle;
}

// The inverter asks for charge info about every 6.5s
const MAX_SHUTDOWN_WAIT_MS = 8_000;

async function main() {
   const config = getConfig();
   const storage = new Storage('./storage.json');
   await storage.load();

   // Start opening all the ports first: it happens in the background, while
   // the HTTP server code (slow to load) blocks this thread.
   batteryLogger.info('Starting battery communications');
   const teslaComms = getTeslaComms();
   const shunt = getShunt();
   const inverter = getInverter();

   // Start HTTP server early so the config UI is available even if
   // hardware initialization blocks or fails.
   const appServer = config.history.httpPort
      ? (await import('./src/server/server')).startServer(config.history.httpPort)
      : undefined;

   const battery = new Battery(createModules(teslaComms, config), shunt, config, teslaComms);
   const canbusInverter = await getCanbusInverter(battery);
   const inverterMonitor = getInverterMonitor();
   const bms = new BMS(battery, inverter, canbusInverter, config, storage, appServer?.app, inverterMonitor);
   bms.resumeFromSavedReadings();
   batteryLogger.info('Discovering battery modules');
   await verifyModules(teslaComms, config, true);
   await bms.init();
   await bms.start();

   let shutdownRequested = false;
   let stopped = false;

   async function shutdown() {
      // A second signal means stop right now
      if (!shutdownRequested) {
         shutdownRequested = true;
         logger.info('Shutting down after the next inverter reply...');
         await bms.waitForChargeInfoReply(MAX_SHUTDOWN_WAIT_MS);
      }
      if (stopped) {
         return;
      }
      stopped = true;
      logger.info('Shutting down...');
      const saved = bms.stop();
      if (appServer) {
         appServer.server.close();
      }
      await saved;
      logger.info('Shutdown complete');
      // Don't wait on open HTTP connections or timers, every second counts
      process.exit(0);
   }

   process.on('SIGTERM', shutdown);
   process.on('SIGINT', shutdown);
}

main().catch((e)=> {
   logger.error('Failed to start', e);
   process.exit(1);
})

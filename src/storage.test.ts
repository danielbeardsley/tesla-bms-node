import { describe, it, expect, afterEach } from 'vitest';
import { Storage } from './storage';
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function createTempDir() {
  const ostmpdir = os.tmpdir();
  const tmpdir = path.join(ostmpdir, "unit-test-");
  return await fs.mkdtemp(tmpdir);
}

const tmpdir: string[] = [];

afterEach(async () => {
   while (tmpdir.length) {
      await fs.rm(tmpdir.pop() ?? '', { recursive: true });
   }
});

describe("storage", () => {
   it("should save and load the data", async () => {
      const dir = await createTempDir();
      const filename = path.join(dir, "save-load.json");
      const storageSave = new Storage(filename);
      await storageSave.update({lastFullCharge: 1234});

      const storageLoad = new Storage(filename);
      await storageLoad.load();
      expect(storageLoad.get()).toStrictEqual({lastFullCharge: 1234});
   });

   it("should write overlapping updates in order", async () => {
      const dir = await createTempDir();
      const filename = path.join(dir, "overlap.json");
      const storage = new Storage(filename);
      const lastReadings = {
         shunt: {soc: 0.5, timestamp: 99},
         modules: {1: {cellVoltages: [4, 4, 4, 4, 4, 4], temperatures: [20, 21], timestamp: 98}},
      };
      await Promise.all([
         storage.update({lastFullCharge: 1}),
         storage.update({lastReadings}),
         storage.update({lastFullCharge: 2}),
      ]);
      const storageLoad = new Storage(filename);
      await storageLoad.load();
      expect(storageLoad.get()).toStrictEqual({lastFullCharge: 2, lastReadings});
   });

   const goodModule = {cellVoltages: [4, 4, 4, 4, 4, 4], temperatures: [20, 21], timestamp: 98};
   it.each([
      ["wrong type", "nope"],
      ["missing modules", {shunt: {soc: 0.5, timestamp: 99}}],
      ["null cell voltage", {modules: {1: {...goodModule, cellVoltages: [4, 4, 4, 4, 4, null]}}}],
      ["wrong cell count", {modules: {1: {...goodModule, cellVoltages: [4]}}}],
      ["impossible cell voltage", {modules: {1: {...goodModule, cellVoltages: [4, 4, 4, 4, 4, 0]}}}],
      ["missing timestamp", {modules: {1: {...goodModule, timestamp: undefined}}}],
      ["impossible state of charge", {shunt: {soc: 50, timestamp: 99}, modules: {1: goodModule}}],
   ])("should ignore invalid saved readings but keep everything else: %s", async (_name, lastReadings) => {
      const dir = await createTempDir();
      const filename = path.join(dir, "bad-readings.json");
      await fs.writeFile(filename, JSON.stringify({lastFullCharge: 5, lastReadings}));
      const storage = new Storage(filename);
      await storage.load();
      expect(storage.get().lastFullCharge).toBe(5);
      expect(storage.get().lastReadings).toBe(undefined);
   });

   it("should use defaults when the file is truncated", async () => {
      const dir = await createTempDir();
      const filename = path.join(dir, "truncated.json");
      await fs.writeFile(filename, '{"lastReadings": {"modules": {"1"');
      const storage = new Storage(filename);
      await storage.load();
      expect(storage.get().lastReadings).toBe(undefined);
   });

   it("should throw when reading a file it can't write", async () => {
      const storageNotWritable = new Storage('/root.json');
      await expect(storageNotWritable.load()).rejects.toBeInstanceOf(Error);
   });

   it("should not throw when reading a file that doesn't exist", async () => {
      const dir = await createTempDir();
      const filename = path.join(dir, "missing.json");
      const storageMissing = new Storage(filename);
      await expect(storageMissing.load()).resolves.toBeUndefined();
   });
});

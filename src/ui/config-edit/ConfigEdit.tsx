import { useState, useEffect, useCallback } from "preact/hooks";
import { ConfigField } from "./ConfigField";
import { ConfigChangelog, type ChangeEntry } from "./ConfigChangelog";

type FieldType = "number" | "string" | "boolean";

interface FieldDef {
  label: string;
  path: string;
  // Required when the value may be missing (undefined) so ConfigField can
  // pick the right input type. If omitted, the type is inferred from the
  // existing value.
  type?: FieldType;
  unit?: string;
  requiresRestart?: boolean;
}

interface Section {
  group: string;
  title: string;
  fields: FieldDef[];
}

const SECTIONS: Section[] = [
  {
    group: "Battery",
    title: "Charging",
    fields: [
      { label: "Max Amps", path: "battery.charging.maxAmps", unit: "A" },
      { label: "Max Volts", path: "battery.charging.maxVolts", unit: "V" },
    ],
  },
  {
    group: "Battery",
    title: "Discharging",
    fields: [
      { label: "Max Amps", path: "battery.discharging.maxAmps", unit: "A" },
      { label: "Min Volts", path: "battery.discharging.minVolts", unit: "V" },
    ],
  },
  {
    group: "Battery",
    title: "Safety",
    fields: [
      { label: "Min Cell Volt", path: "battery.safety.minCellVolt", unit: "V" },
      { label: "Max Cell Volt", path: "battery.safety.maxCellVolt", unit: "V" },
      { label: "Max Cell Volt Buffer", path: "battery.safety.maxCellVoltBuffer", unit: "V" },
      { label: "Cell Volt Limit SoC Recovery", path: "battery.safety.cellVoltLimitSocRecovery", unit: "%" },
      { label: "High Temp Cutoff", path: "battery.safety.highTempCutoffC", unit: "°C" },
      { label: "Low Temp Cutoff", path: "battery.safety.lowTempCutoffC", unit: "°C" },
    ],
  },
  {
    group: "Battery",
    title: "Balancing",
    fields: [
      { label: "Cell V Diff Max", path: "battery.balance.cellVDiffMax", unit: "V" },
      { label: "Only Above", path: "battery.balance.onlyAbove", unit: "V" },
    ],
  },
  {
    group: "Battery",
    title: "General",
    fields: [
      { label: "Module Count", path: "battery.moduleCount", requiresRestart: true },
      { label: "Capacity Per Module", path: "battery.capacityPerModuleAh", unit: "Ah" },
      { label: "Volts Empty", path: "battery.voltsEmpty", unit: "V" },
      { label: "Volts Full", path: "battery.voltsFull", unit: "V" },
    ],
  },
  {
    group: "BMS",
    title: "General",
    fields: [
      { label: "Interval", path: "bms.intervalS", unit: "s" },
      { label: "Battery Recency Limit", path: "bms.batteryRecencyLimitS", unit: "s" },
      { label: "Charging Strategy", path: "bms.chargingStrategy.name" },
    ],
  },
  {
    group: "BMS",
    title: "Latterby Strategy",
    fields: [
      { label: "Stop Charge At", path: "bms.chargingStrategy.latterby.stopChargeAtPct", unit: "%" },
      { label: "Resume Charge At", path: "bms.chargingStrategy.latterby.resumeChargeAtPct", unit: "%" },
      { label: "Stop Discharge At", path: "bms.chargingStrategy.latterby.stopDischargeAtPct", unit: "%" },
      { label: "Resume Discharge At", path: "bms.chargingStrategy.latterby.resumeDischargeAtPct", unit: "%" },
      { label: "Recharge Delay", path: "bms.chargingStrategy.latterby.rechargeDelaySec", unit: "s" },
      { label: "Time Between Syncs", path: "bms.chargingStrategy.latterby.daysBetweenSynchronizations", unit: "days" },
      { label: "Sync Voltage", path: "bms.chargingStrategy.latterby.synchronizationVoltage", unit: "V" },
      { label: "Charge From Grid Delay", path: "bms.chargingStrategy.latterby.chargeFromGridDelayDays", unit: "days" },
    ],
  },
  {
    group: "BMS",
    title: "Latterby High-Capacity Mode",
    fields: [
      { label: "Stop Charge At", path: "bms.chargingStrategy.latterby.highCapacity.stopChargeAtPct", unit: "%", type: "number" },
      { label: "Resume Charge At", path: "bms.chargingStrategy.latterby.highCapacity.resumeChargeAtPct", unit: "%", type: "number" },
      { label: "Stop Discharge At", path: "bms.chargingStrategy.latterby.highCapacity.stopDischargeAtPct", unit: "%", type: "number" },
      { label: "Resume Discharge At", path: "bms.chargingStrategy.latterby.highCapacity.resumeDischargeAtPct", unit: "%", type: "number" },
    ],
  },
  {
    group: "History",
    title: "Storage",
    fields: [
      { label: "Samples To Keep", path: "history.samplesToKeep", requiresRestart: true },
    ],
  },
];

const GROUPS = [...new Set(SECTIONS.map((section) => section.group))];

function getByPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], obj);
}

function buildPatch(path: string, value: string | number | boolean): Record<string, unknown> {
  const keys = path.split(".");
  const result: Record<string, unknown> = {};
  let current: Record<string, unknown> = result;
  for (let i = 0; i < keys.length - 1; i++) {
    const next: Record<string, unknown> = {};
    current[keys[i]] = next;
    current = next;
  }
  current[keys[keys.length - 1]] = value;
  return result;
}

export function ConfigEdit() {
  const [config, setConfig] = useState<Record<string, unknown> | null>(null);
  const [loadError, setLoadError] = useState("");
  // Newest first
  const [changes, setChanges] = useState<ChangeEntry[]>([]);

  const loadChanges = useCallback(() => {
    fetch("/config/changelog")
      .then((r) => r.json())
      .then((data: ChangeEntry[]) => setChanges(data.reverse()))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/config")
      .then((r) => r.json())
      .then(setConfig)
      .catch((e) => setLoadError(String(e)));
    loadChanges();
  }, []);

  const handleSave = useCallback(async (path: string, value: string | number | boolean): Promise<string | null> => {
    const patch = buildPatch(path, value);
    const res = await fetch("/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      if (body?.error) {
        const errors = Array.isArray(body.error)
          ? body.error.map((e: { message: string }) => e.message).join(", ")
          : String(body.error);
        return errors;
      }
      return `HTTP ${res.status}`;
    }
    const updated = await res.json();
    setConfig(updated);
    loadChanges();
    return null;
  }, []);

  if (loadError) return <p class="message failed" role="alert">Failed to load config: {loadError}</p>;
  if (!config) return <p class="message">Loading config...</p>;

  return (
    <>
      {GROUPS.map((group) => (
        <section key={group}>
          <h2>{group}</h2>
          {SECTIONS.filter((section) => section.group === group).map((section) => (
            <div key={section.title} class="section">
              <h3>{section.title}</h3>
              <div class="panel">
                {section.fields.map((field) => {
                  const val = getByPath(config, field.path);
                  // Without a type hint and no current value, ConfigField has no
                  // way to pick the right input — skip it.
                  if (val === undefined && !field.type) return null;
                  return (
                    <ConfigField
                      key={field.path}
                      label={field.label}
                      path={field.path}
                      value={val as string | number | boolean | undefined}
                      type={field.type}
                      unit={field.unit}
                      changes={changes.filter((change) => change.path === field.path)}
                      onSave={handleSave}
                      requiresRestart={field.requiresRestart}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      ))}
      <ConfigChangelog entries={changes} />
    </>
  );
}

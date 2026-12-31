import { useState, useRef, useEffect } from "preact/hooks";
import { formatValue, type ChangeEntry } from "./ConfigChangelog";

type FieldType = "number" | "string" | "boolean";

const MAX_CHANGES_SHOWN = 5;

interface ConfigFieldProps {
  label: string;
  path: string;
  value: string | number | boolean | undefined;
  // Explicit type hint. Required when value can be undefined; otherwise
  // inferred from the value at runtime.
  type?: FieldType;
  unit?: string;
  // Past changes to this field, newest first
  changes: ChangeEntry[];
  onSave: (path: string, value: string | number | boolean) => Promise<string | null>;
  requiresRestart?: boolean;
}

function asString(v: string | number | boolean | undefined): string {
  return v === undefined ? "" : String(v);
}

function formatShortTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function ConfigField({ label, path, value, type, unit, changes, onSave, requiresRestart }: ConfigFieldProps) {
  const fieldType: FieldType = type ?? (typeof value as FieldType);
  const [localValue, setLocalValue] = useState(asString(value));
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const timeoutRef = useRef<number | null>(null);

  // Reset local value when upstream value changes (e.g. after another field saves)
  useEffect(() => {
    setLocalValue(asString(value));
  }, [value]);

  const isDirty = localValue !== asString(value);

  async function handleSave(e: Event) {
    e.preventDefault();
    if (!isDirty || status === "saving") return;
    setStatus("saving");
    let parsed: string | number | boolean;
    if (fieldType === "number") {
      if (localValue.trim() === "") {
        setStatus("error");
        setErrorMsg("Value required");
        return;
      }
      parsed = Number(localValue);
      if (isNaN(parsed)) {
        setStatus("error");
        setErrorMsg("Not a valid number");
        return;
      }
    } else if (fieldType === "boolean") {
      parsed = localValue === "true";
    } else {
      parsed = localValue;
    }

    const err = await onSave(path, parsed);
    if (err) {
      setStatus("error");
      setErrorMsg(err);
    } else {
      setStatus("saved");
      setErrorMsg("");
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => setStatus("idle"), 2000);
    }
  }

  return (
    <form class={isDirty ? "field edited" : "field"} onSubmit={handleSave} noValidate>
      <label for={path}>
        {label}
        {requiresRestart && <span class="field-note">Takes effect after a restart</span>}
      </label>
      <div class="control">
        {fieldType === "boolean" ? (
          <select
            id={path}
            aria-describedby={`${path}-changes`}
            value={localValue}
            onChange={(e) => setLocalValue((e.target as HTMLSelectElement).value)}
          >
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : (
          <input
            id={path}
            aria-describedby={`${path}-changes`}
            type={fieldType === "number" ? "number" : "text"}
            value={localValue}
            onInput={(e) => setLocalValue((e.target as HTMLInputElement).value)}
            step={fieldType === "number" ? "any" : undefined}
          />
        )}
        {unit && <span class="unit">{unit}</span>}
      </div>
      <div aria-live="polite">
        {isDirty ? (
          <button type="submit" disabled={status === "saving"}>
            {status === "saving" ? "..." : "Save"}
          </button>
        ) : (
          status === "saved" && <span class="saved">Saved</span>
        )}
      </div>
      {status === "error" && isDirty && <p class="field-error" role="alert">{errorMsg}</p>}
      <div id={`${path}-changes`} class="field-changes">
        {changes.length === 0 ? (
          "No changes recorded"
        ) : (
          <>
            <strong>Recent changes</strong>
            <ul>
              {changes.slice(0, MAX_CHANGES_SHOWN).map((change, i) => (
                <li key={i}>
                  <span>
                    {formatValue(change.oldValue)} → <b>{formatValue(change.newValue)}</b> {unit}
                  </span>
                  <time dateTime={change.timestamp}>{formatShortTime(change.timestamp)}</time>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </form>
  );
}

import { useState, useEffect } from "preact/hooks";

interface ChangeEntry {
  timestamp: string;
  path: string;
  oldValue: unknown;
  newValue: unknown;
}

interface ConfigChangelogProps {
  refreshKey: number;
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString();
}

/** Lets a long config path wrap after its dots instead of mid-word */
function breakableAtDots(path: string) {
  return path.split(".").map((key, i) => (i === 0 ? key : <>.<wbr />{key}</>));
}

export function ConfigChangelog({ refreshKey }: ConfigChangelogProps) {
  const [entries, setEntries] = useState<ChangeEntry[]>([]);

  useEffect(() => {
    fetch("/config/changelog")
      .then((r) => r.json())
      .then((data: ChangeEntry[]) => setEntries(data.reverse()))
      .catch(() => {});
  }, [refreshKey]);

  return (
    <section>
      <h2>Change Log</h2>
      <div class="panel changelog" tabIndex={0} role="region" aria-label="Change Log">
        {entries.length === 0 ? (
          <p class="message">No changes recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Field</th>
                <th>Old</th>
                <th>New</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={i}>
                  <td class="time">{formatTime(e.timestamp)}</td>
                  <td><code>{breakableAtDots(e.path)}</code></td>
                  <td class="old">{formatValue(e.oldValue)}</td>
                  <td class="new">{formatValue(e.newValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

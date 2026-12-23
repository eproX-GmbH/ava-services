import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { paths } from "../../core/platform";
import type { AlertPrefs, AlertSeverity } from "../../shared/types";

// AlertPrefsStore (Phase 8.f3).
//
// Persists user preferences for native OS push to
// `userData/agent/alert-prefs.json`. Mirrors `ProviderConfigStore`'s
// atomic write-temp + rename pattern so a crash mid-write can't strand
// a zero-byte file.
//
// Defaults reflect the §8.f spec: push off (user has to opt in once — D7
// privacy stance), warn-and-up threshold, quiet hours 19:00–07:00 +
// weekends silenced.
//
// B26 (2026-12-23): Der Prueftakt (15 Minuten, Standard des Heartbeats) und
// die automatische Wiederholung sind fest. `cadenceMinutes` und
// `autoRetryEnabled` aus aelteren Dateien liest `normalise` nicht mehr und
// der naechste Schreibvorgang laesst sie weg.

const DEFAULT_PREFS: AlertPrefs = {
  pushEnabled: false,
  pushSeverityThreshold: "warn",
  quietHours: {
    enabled: true,
    startMinute: 19 * 60, // 19:00
    endMinute: 7 * 60, // 07:00 (next day)
    silenceWeekends: true,
  },
};

export interface AlertPrefsStoreEvents {
  changed: (prefs: AlertPrefs) => void;
}

export declare interface AlertPrefsStore {
  on<K extends keyof AlertPrefsStoreEvents>(
    event: K,
    listener: AlertPrefsStoreEvents[K],
  ): this;
  emit<K extends keyof AlertPrefsStoreEvents>(
    event: K,
    ...args: Parameters<AlertPrefsStoreEvents[K]>
  ): boolean;
}

export class AlertPrefsStore extends EventEmitter {
  readonly path: string;
  private readonly dir: string;
  private cache: AlertPrefs | null = null;

  constructor(dir?: string) {
    super();
    this.dir = dir ?? join(paths().get("userData"), "agent");
    this.path = join(this.dir, "alert-prefs.json");
  }

  /** Returns the current prefs (cached after first read). */
  get(): AlertPrefs {
    if (this.cache !== null) return this.cache;
    if (!existsSync(this.path)) {
      this.cache = { ...DEFAULT_PREFS, quietHours: { ...DEFAULT_PREFS.quietHours } };
      return this.cache;
    }
    try {
      const raw = readFileSync(this.path, "utf8");
      const parsed = JSON.parse(raw) as Partial<AlertPrefs>;
      this.cache = this.normalise(parsed);
    } catch (err) {
      console.warn("[alert-prefs] read failed; falling back to defaults:", err);
      this.cache = { ...DEFAULT_PREFS, quietHours: { ...DEFAULT_PREFS.quietHours } };
    }
    return this.cache;
  }

  /**
   * Patch and persist. Unspecified fields keep their prior value.
   * Emits `changed` with the merged prefs on success.
   */
  set(patch: Partial<AlertPrefs>): AlertPrefs {
    const current = this.get();
    const merged: AlertPrefs = this.normalise({
      pushEnabled: patch.pushEnabled ?? current.pushEnabled,
      pushSeverityThreshold:
        patch.pushSeverityThreshold ?? current.pushSeverityThreshold,
      quietHours: { ...current.quietHours, ...(patch.quietHours ?? {}) },
    });
    this.cache = merged;
    try {
      if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(merged, null, 2), { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (err) {
      console.warn("[alert-prefs] write failed:", err);
    }
    this.emit("changed", merged);
    return merged;
  }

  // ---- Internal -----------------------------------------------------------

  private normalise(input: Partial<AlertPrefs>): AlertPrefs {
    const severity = sanitiseSeverity(input.pushSeverityThreshold);
    const qhIn: Partial<AlertPrefs["quietHours"]> = input.quietHours ?? {};
    const startMinute = clampMinute(
      typeof qhIn.startMinute === "number"
        ? qhIn.startMinute
        : DEFAULT_PREFS.quietHours.startMinute,
    );
    const endMinute = clampMinute(
      typeof qhIn.endMinute === "number"
        ? qhIn.endMinute
        : DEFAULT_PREFS.quietHours.endMinute,
    );
    return {
      pushEnabled: input.pushEnabled === true,
      pushSeverityThreshold: severity,
      quietHours: {
        enabled: qhIn.enabled !== false, // default on
        startMinute,
        endMinute,
        silenceWeekends: qhIn.silenceWeekends !== false,
      },
    };
  }
}

function sanitiseSeverity(v: unknown): AlertSeverity {
  if (v === "info" || v === "warn" || v === "urgent") return v;
  return DEFAULT_PREFS.pushSeverityThreshold;
}

function clampMinute(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const n = Math.round(v);
  if (n < 0) return 0;
  if (n > 24 * 60 - 1) return 24 * 60 - 1;
  return n;
}

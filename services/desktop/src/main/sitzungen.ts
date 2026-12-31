// Wann lief AVA, und wie endete es? (Befund 2026-12-31, PM-2026-0119)
//
// AVA war nachts einfach weg, und nichts verriet, warum: Das Protokoll der App bricht dann mitten im
// Satz ab, und eine Problemmeldung vom naechsten Morgen enthielt nur die neue Sitzung. Deshalb:
//   * Beim Start kommt eine Zeile in ava-sitzungen.log: wann die letzte Sitzung endete und wie.
//   * Die Problemmeldung nimmt diese Liste, das Protokoll des Waechters und das Wesentliche aus den
//     Absturzberichten von macOS mit.
//
// Ohne Electron, damit sich das pruefen laesst.

import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DATEI = "ava-sitzungen.log";
const HOECHSTENS_ZEILEN = 300;

export type Sitzungsende = "beendet" | "im Ruhezustand" | "unerwartet";

/** Letzte Zeile der Lebenszeichen-Datei: "<Zeit> pid=<n> v<Version>[ quit| suspend]". */
export function letzteSitzung(lebenszeichen: string): { zuletzt: string; pid: number | null; version: string | null; ende: Sitzungsende } | null {
  const m = /^(\S+)(?: pid=(\d+))?(?: v(\S+))?(.*)$/.exec(lebenszeichen.trim());
  if (!m || Number.isNaN(Date.parse(m[1]!))) return null;
  const rest = m[4] ?? "";
  return { zuletzt: m[1]!, pid: m[2] ? Number(m[2]) : null, version: m[3] ?? null, ende: / quit\b/.test(rest) ? "beendet" : / suspend\b/.test(rest) ? "im Ruhezustand" : "unerwartet" };
}

/** Start dieser Sitzung und Ende der vorigen festhalten. Wirft nie. */
export function sitzungNotieren(ordner: string, s: { version: string; pid: number; lebenszeichen: string | null }, jetzt: Date = new Date()): void {
  try {
    const vorher = s.lebenszeichen ? letzteSitzung(s.lebenszeichen) : null;
    const pfad = join(ordner, DATEI);
    appendFileSync(pfad, `${jetzt.toISOString()} Start v${s.version} pid=${s.pid}${vorher ? `; davor v${vorher.version ?? "?"} pid=${vorher.pid ?? "?"}, zuletzt aktiv ${vorher.zuletzt}, Ende: ${vorher.ende}` : ""}\n`);
    const zeilen = readFileSync(pfad, "utf8").split("\n").filter(Boolean);
    if (zeilen.length > HOECHSTENS_ZEILEN) writeFileSync(pfad, zeilen.slice(-HOECHSTENS_ZEILEN).join("\n") + "\n");
  } catch {
    /* nur Komfort */
  }
}

export function sitzungenLesen(ordner: string): string {
  const pfad = join(ordner, DATEI);
  return existsSync(pfad) ? readFileSync(pfad, "utf8") : "";
}

/** Ordner, in die macOS Absturzberichte legt: eigene Programme und das System (Speichermangel). */
export const BERICHT_ORDNER: readonly string[] = [join(homedir(), "Library", "Logs", "DiagnosticReports"), "/Library/Logs/DiagnosticReports"];

/**
 * Das Wesentliche aus den Absturzberichten der letzten Tage: Art, Grund und Zeiten, keine Pfade und
 * keine Speicherinhalte. JetsamEvent = macOS hat wegen Speichermangel Programme beendet; genannt wird
 * nur, ob AVA dabei war. Nur macOS; sonst leer.
 */
export function absturzberichte(seitMs: number, ordner: readonly string[] = BERICHT_ORDNER, name = "AVA", hoechstens = 10): string[] {
  const dateien: Array<{ pfad: string; datei: string; am: number }> = [];
  for (const o of ordner) {
    let liste: string[] = [];
    try {
      liste = readdirSync(o);
    } catch {
      continue; // gibt es nicht oder nicht lesbar
    }
    for (const datei of liste) {
      if (!datei.endsWith(".ips") || !(datei.startsWith(`${name}-`) || datei.startsWith(`${name} Helper`) || datei.startsWith("JetsamEvent-"))) continue;
      try {
        const am = statSync(join(o, datei)).mtimeMs;
        if (am >= seitMs) dateien.push({ pfad: join(o, datei), datei, am });
      } catch {
        /* eben verschwunden */
      }
    }
  }
  return dateien
    .sort((a, b) => b.am - a.am)
    .slice(0, hoechstens)
    .map((d) => `${new Date(d.am).toISOString()} ${d.datei}: ${kurzfassung(d.pfad, name)}`);
}

function kurzfassung(pfad: string, name: string): string {
  try {
    const text = readFileSync(pfad, "utf8");
    // Erste Zeile: Kopf als JSON, danach der Bericht als JSON.
    const b = JSON.parse(text.slice(text.indexOf("\n") + 1)) as Record<string, unknown>;
    if (Array.isArray(b["processes"])) {
      const eigene = (b["processes"] as Array<{ name?: unknown; reason?: unknown; rpages?: unknown }>).filter((p) => typeof p.name === "string" && p.name.startsWith(name));
      const beendet = eigene.filter((p) => typeof p.reason === "string");
      return beendet.length > 0 ? `Speichermangel, macOS beendete ${beendet.map((p) => `${String(p.name)} (${String(p.reason)})`).join(", ")}` : `Speichermangel im System, ${name} nicht beendet`;
    }
    const e = (b["exception"] ?? {}) as Record<string, unknown>;
    const t = (b["termination"] ?? {}) as Record<string, unknown>;
    const teile = [
      [e["type"], e["signal"]].filter(Boolean).join(" "),
      [t["namespace"], t["code"], t["indicator"]].filter((x) => x !== undefined && x !== "").join(" "),
      b["procLaunch"] ? `gestartet ${String(b["procLaunch"])}` : "",
      b["captureTime"] ? `Bericht ${String(b["captureTime"])}` : "",
    ].filter(Boolean);
    return teile.join("; ").slice(0, 400) || "ohne Angaben";
  } catch {
    return "nicht lesbar";
  }
}

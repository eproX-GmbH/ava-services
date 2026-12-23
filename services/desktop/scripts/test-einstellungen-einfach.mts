// Vereinfachte Einstellungen (Katalog B26, 2026-12-23): feste Werte statt Schalter und die dabei
// gefundenen Speicherfehler.
//   ../../node_modules/.bin/tsx scripts/test-einstellungen-einfach.mts
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const daten = mkdtempSync(join(tmpdir(), "ava-einst-"));
process.env.AVA_DATA_DIR = daten;
const { setPlatform, paths } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const userData: string = paths().get("userData");
if (!userData.startsWith(tmpdir()) && !userData.startsWith(daten)) throw new Error(`Test liefe in echten Daten: ${userData}`);

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

console.log("Meldungen: alter Takt und altes „Aus“ zählen nicht mehr");
{
  const { AlertPrefsStore } = await load("../src/main/agent/alert-prefs-store.ts");
  const dir = mkdtempSync(join(tmpdir(), "ava-alerts-"));
  writeFileSync(join(dir, "alert-prefs.json"), JSON.stringify({ pushEnabled: true, pushSeverityThreshold: "urgent", cadenceMinutes: 0, autoRetryEnabled: false, quietHours: { enabled: false, startMinute: 60, endMinute: 120, silenceWeekends: false } }));
  const s = new AlertPrefsStore(dir);
  const p = s.get();
  check(!("cadenceMinutes" in p) && !("autoRetryEnabled" in p), "Takt und Wiederholung werden nicht mehr gelesen");
  check(p.pushEnabled === true && p.pushSeverityThreshold === "urgent" && p.quietHours.enabled === false && p.quietHours.startMinute === 60, "eigene Werte bleiben erhalten");
  s.set({ pushEnabled: false });
  const datei = JSON.parse(readFileSync(join(dir, "alert-prefs.json"), "utf8"));
  check(!("cadenceMinutes" in datei) && datei.pushSeverityThreshold === "urgent", "der nächste Schreibvorgang räumt die alten Felder weg");
}

console.log("Wiederholung fehlgeschlagener Schritte läuft immer");
{
  const { RetryTicker } = await load("../src/main/agent/retry-tick.ts");
  const t = new RetryTicker({ gateway: {} as any, intervalMs: 60_000, log: () => {} });
  t.start();
  check((t as any).timer !== null, "der Zeitgeber startet ohne Einstellung");
  t.stop();
  check((t as any).timer === null, "und lässt sich beim Beenden anhalten");
}

console.log("Telegram: „immer per Sprachnachricht“ wird gespeichert");
{
  const { TelegramStore } = await load("../src/main/telegram/store.ts");
  const a = new TelegramStore();
  check(a.getConfig().antwortModus !== "sprache", "Standard ist Text");
  a.setConfig({ antwortModus: "sprache" });
  check(a.getConfig().antwortModus === "sprache", "sofort wirksam");
  check(new TelegramStore().getConfig().antwortModus === "sprache", "gilt auch nach einem Neustart");
  a.setConfig({ antwortModus: "text" });
  check(new TelegramStore().getConfig().antwortModus === "text", "zurück auf Text");
}

console.log("Postfach: Bearbeiten ohne neues Passwort behält das alte");
{
  const { zugangErgaenzen } = await load("../src/main/mail/credentials.ts");
  const z = (imapPassword: string, smtpPassword: string) => ({ imapPassword, smtpPassword });
  const gleich = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
  check(gleich(zugangErgaenzen(z("", ""), z("alt", "alt")), z("alt", "alt")), "beide Felder leer: nichts ändert sich");
  check(gleich(zugangErgaenzen(z("", ""), z("alt", "eigen")), z("alt", "eigen")), "eigenes Versand-Passwort bleibt");
  check(gleich(zugangErgaenzen(z("neu", ""), z("alt", "alt")), z("neu", "neu")), "neues Passwort gilt für Empfang und Versand");
  check(gleich(zugangErgaenzen(z("neu", ""), z("alt", "eigen")), z("neu", "eigen")), "neues Empfangs-Passwort, eigenes Versand-Passwort bleibt");
  check(gleich(zugangErgaenzen(z("", "neu"), z("alt", "alt")), z("alt", "neu")), "nur der Versand wird geändert");
  check(gleich(zugangErgaenzen(z("neu", ""), null), z("neu", "neu")) && gleich(zugangErgaenzen(z("", ""), null), z("", "")), "Ersteinrichtung wie bisher");
}

console.log("LinkedIn: Abstand und Vorsichtsmodus per Chat");
{
  const { buildLinkedInSelfserviceTools } = await load("../src/main/agent/tools/linkedin-selfservice.ts");
  const { read: readLinkedInSettings } = await load("../src/main/linkedin/store.ts");
  const deps = new Proxy({}, { get: () => () => ({ running: false }) });
  const tools: any[] = buildLinkedInSelfserviceTools(deps);
  const tool = tools.find((t) => t.name === "linkedin_beobachter");
  let gefragt = "";
  const ctx = (antwort: string) => ({ ui: { confirmAction: async (o: any) => { gefragt = o.prompt; return antwort; } }, signal: new AbortController().signal }) as any;
  const vorher = readLinkedInSettings();
  await tool.run({ action: "einstellen", intervallStunden: 8, vorsichtsmodus: true }, ctx("cancel"));
  check(/alle 8 Stunden/.test(gefragt) && /Vorsichtsmodus → an/.test(gefragt), "fragt vorher und nennt die Änderung");
  check(readLinkedInSettings().scanIntervalHours === vorher.scanIntervalHours, "Abbrechen ändert nichts");
  const r = await tool.run({ action: "einstellen", intervallStunden: 8, vorsichtsmodus: true }, ctx("ja"));
  const n = readLinkedInSettings();
  check(n.scanIntervalHours === 8 && n.aggressiveMode === true && n.automaticScans === vorher.automaticScans, "nur die genannten Werte ändern sich");
  check(n.enabled === vorher.enabled && r.aktiv === false, "der Beobachter wird dabei nicht eingeschaltet");
  check("error" in (await tool.run({ action: "einstellen" }, ctx("ja"))), "ohne Angabe: Rückfrage statt Änderung");
}

console.log("Sprungziele der Hilfekarten");
{
  const quelle = readFileSync(new URL("../src/main/agent/tools/app-oeffnen.ts", import.meta.url), "utf8");
  const wurzel = new URL("../src/main/wissen/karten/", import.meta.url).pathname;
  const fehlend: string[] = [];
  for (const o of readdirSync(wurzel)) {
    let namen: string[] = [];
    try { namen = readdirSync(join(wurzel, o)); } catch { continue; }
    for (const f of namen.filter((x) => x.endsWith(".md"))) {
      for (const m of readFileSync(join(wurzel, o, f), "utf8").matchAll(/art: app_oeffnen, ziel: ([a-z_]+)/g)) {
        if (!new RegExp(`\\b${m[1]}\\b`).test(quelle)) fehlend.push(`${o}/${f}: ${m[1]}`);
      }
    }
  }
  check(fehlend.length === 0, `jede Karte öffnet eine Seite, die es gibt${fehlend.length ? ` (${fehlend.join(", ")})` : ""}`);
}
console.log(fails === 0 ? "\nAlles grün." : `\n${fails} Fehler`);
process.exit(fails === 0 ? 0 : 1);

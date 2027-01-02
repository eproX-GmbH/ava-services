// Register-Delta S6 — Desktop-Worker "Mithelfen" (docs/PLAN_STAMMDATEN_DELTA.md).
//
// Startet das vendierte Paket @ava/register-delta (resources/p/rd/dist/cli.js)
// als Kindprozess, so wie die Producer: eigener Chrome per Selenium, eigene IP
// des Nutzers, hoechstens 45 Abfragen je Stunde (portal-buch.ts). Bearer-Token kommt aus einer
// Datei (0600) im userData-Verzeichnis, die bei jeder Erneuerung neu
// geschrieben wird; der Kindprozess liest sie vor jedem Gateway-Aufruf.
// Pausen: Einstellung aus, Organisation sperrt, abgemeldet, Akku (wenn
// gewuenscht). Logs landen im Producer-Log-Puffer unter "register-delta".
// Vorrang der Importe (PM-2026-0101): Producer, Mithelfen und Live-Suche zaehlen ihre Abfragen in
// einem gemeinsamen Abfragebuch je Rechner. Brauchen Importe das Portal, pausiert der Kindprozess
// von selbst (pausenGrund "import"); er wird dafuer nicht beendet.

import { EventEmitter } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter as pathDelimiter, join } from "node:path";
import type { MithelfenSettings, MithelfenStatus, MithelfenVerlauf, MithelfenVerlaufEintrag } from "../../shared/register-delta-types";
import { producerLogBuffer } from "../producer-log-buffer";
import { featureEnabled, onOrgPolicyChange } from "../org-policy";
import { resolveProducerDirUnder } from "../producer-dirs";
import { power, spawner } from "../../core/platform";
import type { PortalVerbrauch } from "../../shared/portal-verbrauch";
import { portalStandAus, type PortalStand } from "../kontaktstrecke/portal-stand";
import { PORTAL_JE_STUNDE, PortalBuch } from "./portal-buch";
import { MithelfenSettingsStore, type MithelfenQuelle } from "./settings-store";

export { MithelfenSettingsStore };

const LOG_NAME = "register-delta";
const STATUS_MARKER = "__AVA_RD_STATUS__";
const JOB_MARKER = "__AVA_RD_JOB__";
const SUCHE_MARKER = "__AVA_RD_SUCHE__";
export interface LiveSucheTreffer {
  gericht: string;
  art: string;
  nummer: number;
  zusatz: string;
  frueher: string;
  bundesland: string;
  name: string;
  sitz: string;
  status: "ACTIVE" | "CLOSED" | "LOESCHUNG_ANGEKUENDIGT";
  statusText: string;
  historie: Array<{ name: string; sitz: string; order: number }>;
  ortTreffer: boolean | null;
}
export type LiveSucheAntwort =
  | { fehler: string }
  | { gesperrt: boolean; trefferRoh: number | null; dauerMs: number; treffer: LiveSucheTreffer[] };
const VERLAUF_MAX = 300;

function beschreibeJob(art: string, payload: Record<string, unknown>): string {
  if (art === "front") return `${String(payload.gericht ?? "?")} ${String(payload.art ?? "")} ab ${String(payload.abNummer ?? "?")}`;
  if (art === "bekanntmachungen") return `Tag ${String(payload.tag ?? "?")}`;
  if (art === "at_front") return `Gericht ${String(payload.gerichtId ?? "?")} Begriff „${String(payload.begriff ?? "?")}“${payload.abSeite ? ` ab Seite ${String(payload.abSeite)}` : ""}`;
  if (art === "uk_bulk") return `Abzug ${String(payload.datum ?? "?")} Teil ${String(payload.teil ?? "?")}/${String(payload.teile ?? "?")}`;
  const firmen = Array.isArray(payload.firmen) ? payload.firmen.length : 0;
  return `${firmen} ${art.startsWith("at_") || art.startsWith("uk_") || art === "insolvenz" ? "Firmen" : "Blätter"}${payload.grund ? ` (${String(payload.grund)})` : ""}`;
}
const TOKEN_INTERVAL_MS = 5 * 60_000;
/** So oft wird der Verbrauch am Registerportal fuer die Anzeige nachgesehen. */
const VERBRAUCH_BLICK_MS = 20_000;
/** Gruende, aus denen der Kindprozess von selbst wartet; er bleibt dabei am Leben. */
const WARTET_SELBST: ReadonlySet<MithelfenStatus["pausenGrund"]> = new Set(["gesperrt", "import", "platz"] as const);

export interface MithelfenSupervisorOptions {
  userDataDir: string;
  resourcesRoot: string;
  gatewayUrl: string;
  /** Ordner des gemeinsamen Abfragebuchs; ohne Angabe zaehlt jeder Prozess fuer sich. */
  portalBuchOrdner?: string;
  getAccessToken: () => Promise<string | null>;
  getActorId: () => string | null;
  settings: MithelfenSettingsStore;
  /** Eigener Browser (Chrome for Testing), wenn eine Fassung bereitliegt. */
  browserPfad?: () => string | null;
  /** Verzeichnis des passenden Treibers fuer den Suchpfad des Kindprozesses. */
  treiberVerzeichnis?: () => string | null;
  /** Burggraben 4: Einstellung ans Gateway melden (Opt-out-Quote fuer den Betreiber). */
  meldeStand?: (stand: { workerId: string; aktiv: boolean; quelle: MithelfenQuelle }) => Promise<void>;
}

type KindZustand = {
  laeuft: boolean;
  aktuellerJob: { id: string; art: string; schluessel: string } | null;
  jobsErledigt: number;
  abfragenLetzteStunde: number;
  gesperrtBis: string | null;
  letzterFehler: string | null;
  wartetAuf: "import" | "platz" | null;
};

export class MithelfenSupervisor extends EventEmitter {
  private child: ChildProcess | null = null;
  private tokenTimer: NodeJS.Timeout | null = null;
  private signedIn = false;
  private zustand: KindZustand = { laeuft: false, aktuellerJob: null, jobsErledigt: 0, abfragenLetzteStunde: 0, gesperrtBis: null, letzterFehler: null, wartetAuf: null };
  private readonly tokenFile: string;
  private readonly verlaufFile: string;
  private verlaufCache: MithelfenVerlauf | null = null;
  private stopping = false;
  private standGemeldet: string | null = null;
  private readonly buch: PortalBuch | null;

  constructor(private readonly o: MithelfenSupervisorOptions) {
    super();
    const dir = join(o.userDataDir, "register-delta");
    mkdirSync(dir, { recursive: true });
    this.tokenFile = join(dir, "worker.token");
    this.verlaufFile = join(dir, "verlauf.json");
    this.buch = o.portalBuchOrdner ? new PortalBuch(o.portalBuchOrdner) : null;
    if (this.buch) {
      let zuletzt = JSON.stringify(this.portal());
      const t = setInterval(() => {
        const jetzt = JSON.stringify(this.portal());
        if (jetzt === zuletzt) return;
        zuletzt = jetzt;
        this.emit("status", this.status());
      }, VERBRAUCH_BLICK_MS);
      t.unref?.();
    }
    onOrgPolicyChange(() => void this.abgleichen("policy"));
    power().on("on-battery", () => void this.abgleichen("akku"));
    power().on("on-ac", () => void this.abgleichen("netz"));
  }

  private log(line: string): void {
    producerLogBuffer.push(LOG_NAME, "stdout", `[mithelfen] ${line}\n`);
  }

  private entry(): string | null {
    const dir = resolveProducerDirUnder(this.o.resourcesRoot, LOG_NAME);
    if (!dir) return null;
    const e = join(dir, "dist", "cli.js");
    return existsSync(e) ? e : null;
  }

  private workerId(): string | null {
    const actor = this.o.getActorId();
    if (!actor) return null;
    return `desktop-${actor.slice(0, 8)}-${hostname().replace(/[^A-Za-z0-9.-]/g, "").slice(0, 40)}`;
  }

  /** Grund, warum gerade nicht gearbeitet werden soll (null = arbeiten). */
  private pausenGrund(): MithelfenStatus["pausenGrund"] {
    const s = this.o.settings.get();
    if (!s.aktiv) return "aus";
    if (!featureEnabled("stammdaten.mithelfen")) return "organisation";
    if (!this.signedIn) return "abgemeldet";
    if (!this.entry()) return "nicht_installiert";
    if (s.nurNetzbetrieb && power().isOnBatteryPower()) return "akku";
    if (this.zustand.gesperrtBis && Date.parse(this.zustand.gesperrtBis) > Date.now()) return "gesperrt";
    // "platz" betrifft nur das Registerportal; an anderen Quellen arbeitet der Worker weiter.
    if (this.zustand.wartetAuf && !this.zustand.aktuellerJob) return this.zustand.wartetAuf;
    return null;
  }

  /** Verbrauch dieses Rechners am Registerportal, aus dem gemeinsamen Abfragebuch. */
  private portal(): PortalVerbrauch | null {
    const eintraege = this.buch?.eintraege() ?? null;
    if (!eintraege) return null;
    const jeZweck: PortalVerbrauch["jeZweck"] = { register: 0, liste: 0, suche: 0, pflege: 0 };
    for (const e of eintraege) jeZweck[e.zweck]++;
    const anspruch = this.buch?.anspruch() ?? null;
    return { gesamt: eintraege.length, grenze: PORTAL_JE_STUNDE, jeZweck, listenWarten: anspruch?.listen ?? 0, importAktiv: anspruch !== null };
  }

  /** Spielraum am Registerportal fuer die Lead-Pruefung; null ohne Abfragebuch. */
  portalStand(): PortalStand | null {
    const eintraege = this.buch?.eintraege() ?? null;
    if (!eintraege) return null;
    const anspruch = this.buch?.anspruch() ?? null;
    return portalStandAus({ gesamt: eintraege.length, grenze: PORTAL_JE_STUNDE, laeufe: anspruch?.laeufe ?? 0, listen: anspruch?.listen ?? 0 });
  }

  verlauf(): MithelfenVerlauf {
    if (this.verlaufCache) return this.verlaufCache;
    let eintraege: MithelfenVerlaufEintrag[] = [];
    let summe: MithelfenVerlauf["summe"] = { jobs: 0, abfragen: 0, treffer: 0, neu: 0, geaendert: 0, seit: null };
    try {
      const raw = JSON.parse(readFileSync(this.verlaufFile, "utf8")) as Partial<MithelfenVerlauf>;
      eintraege = Array.isArray(raw.eintraege) ? raw.eintraege : [];
      summe = { ...summe, ...(raw.summe ?? {}) };
    } catch {
      /* noch kein Verlauf */
    }
    this.verlaufCache = { eintraege, summe };
    return this.verlaufCache;
  }

  private merkeJob(roh: { id: string; art: string; payload: Record<string, unknown>; antwort: Record<string, unknown>; at: string }): void {
    const v = this.verlauf();
    const a = roh.antwort ?? {};
    const n = (k: string) => Number(a[k] ?? 0) || 0;
    const e: MithelfenVerlaufEintrag = {
      at: roh.at,
      id: String(roh.id),
      art: roh.art,
      was: beschreibeJob(roh.art, roh.payload ?? {}),
      abfragen: n("abfragen"),
      treffer: n("treffer"),
      neu: n("neu"),
      geaendert: n("geaendert"),
      unveraendert: n("unveraendert"),
      bekanntmachungen: n("bekanntmachungen"),
      status: String(a.status ?? "erledigt"),
    };
    v.eintraege = [e, ...v.eintraege].slice(0, VERLAUF_MAX);
    v.summe = {
      jobs: v.summe.jobs + 1,
      abfragen: v.summe.abfragen + e.abfragen,
      treffer: v.summe.treffer + e.treffer,
      neu: v.summe.neu + e.neu,
      geaendert: v.summe.geaendert + e.geaendert,
      seit: v.summe.seit ?? roh.at,
    };
    try {
      writeFileSync(this.verlaufFile, JSON.stringify(v), "utf8");
    } catch {
      /* Verlauf ist Komfort */
    }
    this.emit("verlauf", v);
  }

  status(): MithelfenStatus {
    const s = this.o.settings.get();
    return {
      aktiv: s.aktiv,
      nurNetzbetrieb: s.nurNetzbetrieb,
      nurRegister: s.nurRegister,
      quelle: this.o.settings.quelle(),
      standardAktiv: this.o.settings.standardWert(),
      orgErlaubt: featureEnabled("stammdaten.mithelfen"),
      laeuft: this.child !== null,
      pausenGrund: this.pausenGrund(),
      aktuellerJob: this.zustand.aktuellerJob,
      jobsErledigt: this.zustand.jobsErledigt,
      abfragenLetzteStunde: this.zustand.abfragenLetzteStunde,
      portal: this.portal(),
      gesperrtBis: this.zustand.gesperrtBis,
      letzterFehler: this.zustand.letzterFehler,
      workerId: this.workerId(),
    };
  }

  setSignedIn(signedIn: boolean): void {
    this.signedIn = signedIn;
    void this.abgleichen(signedIn ? "angemeldet" : "abgemeldet");
  }

  setSettings(patch: Partial<MithelfenSettings>): MithelfenStatus {
    // Ohne Mithelfen bliebe im Worker-Modus gar keine Verarbeitung uebrig:
    // alles andere ruht, und Register-Jobs laufen auch nicht. Deshalb faellt
    // der Worker-Modus mit dem Mithelfen zusammen weg.
    const bereinigt: Partial<MithelfenSettings> = patch.aktiv === false ? { ...patch, nurRegister: false } : patch;
    this.o.settings.set(bereinigt);
    void this.abgleichen("einstellung");
    return this.status();
  }

  /** Soll-Zustand herstellen: starten oder stoppen. */
  async abgleichen(grund: string): Promise<void> {
    const pause = this.pausenGrund();
    if (pause === null && !this.child) {
      this.log(`start (${grund})`);
      await this.start();
    } else if (pause !== null && !WARTET_SELBST.has(pause) && this.child) {
      this.log(`stop (${grund}: ${pause})`);
      await this.stop();
    }
    this.emit("status", this.status());
    void this.standMelden();
  }

  /** Einstellung einmal je Aenderung ans Gateway melden; still bei Fehlern, naechster Abgleich versucht es erneut. */
  private async standMelden(): Promise<void> {
    if (!this.o.meldeStand || !this.signedIn) return;
    const workerId = this.workerId();
    if (!workerId) return;
    const s = this.o.settings.get();
    const quelle = this.o.settings.quelle();
    const key = `${workerId}:${s.aktiv}:${quelle}`;
    if (key === this.standGemeldet) return;
    try {
      await this.o.meldeStand({ workerId, aktiv: s.aktiv, quelle });
      this.standGemeldet = key;
    } catch (err) {
      this.log(`Einstellung nicht gemeldet: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`);
    }
  }

  private async schreibeToken(): Promise<boolean> {
    const token = await this.o.getAccessToken();
    if (!token) return false;
    writeFileSync(this.tokenFile, token, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(this.tokenFile, 0o600);
    } catch {
      /* Windows */
    }
    return true;
  }

  private buchEnv(): Record<string, string> {
    return this.o.portalBuchOrdner ? { AVA_PORTAL_BUCH: this.o.portalBuchOrdner } : {};
  }

  private async start(): Promise<void> {
    const entry = this.entry();
    const workerId = this.workerId();
    if (!entry || !workerId) return;
    if (!(await this.schreibeToken())) return;
    this.stopping = false;
    const nodeCmd = spawner().nodeCommand();
    const child = spawn(nodeCmd.command, [entry], {
      cwd: join(entry, "..", ".."),
      env: {
        ...process.env,
        ...nodeCmd.env,
        GATEWAY_URL: this.o.gatewayUrl,
        WORKER_ID: workerId,
        WORKER_ART: "desktop",
        WORKER_TOKEN_FILE: this.tokenFile,
        ABFRAGEN_JE_STUNDE: "60",
        ...this.buchEnv(),
        // Eigener Browser statt der Chrome-Installation der Person; der Worker
        // bevorzugt CHROME_BIN (findeChrome in portal.ts).
        ...(this.o.browserPfad?.() ? { CHROME_BIN: this.o.browserPfad()! } : {}),
        ...(this.o.treiberVerzeichnis?.() ? { PATH: `${this.o.treiberVerzeichnis()}${pathDelimiter}${process.env.PATH ?? ""}` } : {}),
        REGISTER_DELTA_STATUS: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    this.zustand.letzterFehler = null;
    const verarbeite = (kanal: "stdout" | "stderr", chunk: Buffer) => {
      const text = chunk.toString("utf8");
      for (const line of text.split("\n")) {
        const j = line.indexOf(JOB_MARKER);
        if (j >= 0) {
          try {
            this.merkeJob(JSON.parse(line.slice(j + JOB_MARKER.length)));
          } catch {
            /* unvollstaendige Zeile */
          }
          continue;
        }
        const i = line.indexOf(STATUS_MARKER);
        if (i >= 0) {
          try {
            const z = JSON.parse(line.slice(i + STATUS_MARKER.length)) as Partial<KindZustand>;
            this.zustand = { ...this.zustand, ...z, aktuellerJob: z.aktuellerJob ? { id: String(z.aktuellerJob.id), art: z.aktuellerJob.art, schluessel: z.aktuellerJob.schluessel } : null };
            this.emit("status", this.status());
          } catch {
            /* unvollstaendige Zeile */
          }
        }
      }
      producerLogBuffer.push(LOG_NAME, kanal, text.replace(new RegExp(`(${STATUS_MARKER}|${JOB_MARKER}).*\\n?`, "g"), ""));
    };
    child.stdout?.on("data", (c: Buffer) => verarbeite("stdout", c));
    child.stderr?.on("data", (c: Buffer) => verarbeite("stderr", c));
    child.on("exit", (code, signal) => {
      this.log(`beendet (code ${code ?? "-"}, signal ${signal ?? "-"})`);
      this.child = null;
      this.zustand.aktuellerJob = null;
      this.zustand.wartetAuf = null;
      if (this.tokenTimer) clearInterval(this.tokenTimer);
      this.tokenTimer = null;
      if (!this.stopping) {
        this.zustand.letzterFehler = `Worker unerwartet beendet (code ${code ?? "-"})`;
        setTimeout(() => void this.abgleichen("neustart"), 60_000);
      }
      this.emit("status", this.status());
    });
    this.tokenTimer = setInterval(() => void this.schreibeToken(), TOKEN_INTERVAL_MS);
  }

  /**
   * Live-Namenssuche im Registerportal (docs/PLAN_FIRMEN_OHNE_REGISTER.md, F2):
   * eigener Kindprozess `cli.js suche`, unabhaengig vom Job-Worker (eigenes
   * Browser-Profil), ohne Gateway-Token. Laeuft auch, wenn Mithelfen aus ist —
   * es ist die Anfrage des Nutzers, kein Dienst fuer die Organisation.
   */
  async sucheLive(name: string, ort?: string | null, exakt = false): Promise<LiveSucheAntwort> {
    const entry = this.entry();
    if (!entry) return { fehler: "Register-Worker nicht installiert." };
    const nodeCmd = spawner().nodeCommand();
    const args = [entry, "suche", "--name", name, ...(ort ? ["--ort", ort] : []), ...(exakt ? ["--exakt"] : [])];
    return new Promise<LiveSucheAntwort>((resolve) => {
      let ergebnis: LiveSucheAntwort | null = null;
      let rest = "";
      const child = spawn(nodeCmd.command, args, {
        cwd: join(entry, "..", ".."),
        env: {
          ...process.env,
          ...nodeCmd.env,
          ...this.buchEnv(),
          ...(this.o.browserPfad?.() ? { CHROME_BIN: this.o.browserPfad()! } : {}),
          ...(this.o.treiberVerzeichnis?.() ? { PATH: `${this.o.treiberVerzeichnis()}${pathDelimiter}${process.env.PATH ?? ""}` } : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const t = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* weg */ }
      }, 150_000);
      child.stdout?.on("data", (c: Buffer) => {
        rest += c.toString("utf8");
        let i: number;
        while ((i = rest.indexOf("\n")) >= 0) {
          const line = rest.slice(0, i);
          rest = rest.slice(i + 1);
          const j = line.indexOf(SUCHE_MARKER);
          if (j >= 0) {
            try { ergebnis = JSON.parse(line.slice(j + SUCHE_MARKER.length)) as LiveSucheAntwort; } catch { /* unvollstaendig */ }
          } else producerLogBuffer.push(LOG_NAME, "stdout", `[suche] ${line}\n`);
        }
      });
      child.stderr?.on("data", (c: Buffer) => producerLogBuffer.push(LOG_NAME, "stderr", `[suche] ${c.toString("utf8")}`));
      child.on("exit", (code) => {
        clearTimeout(t);
        resolve(ergebnis ?? { fehler: `Suche ohne Ergebnis beendet (code ${code ?? "-"})` });
      });
      child.on("error", (err) => {
        clearTimeout(t);
        resolve({ fehler: err.message });
      });
    });
  }
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    if (this.tokenTimer) clearInterval(this.tokenTimer);
    this.tokenTimer = null;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* weg */
        }
        resolve();
      }, 10_000);
      child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
      try {
        child.kill("SIGTERM");
      } catch {
        clearTimeout(t);
        resolve();
      }
    });
    this.child = null;
  }
}

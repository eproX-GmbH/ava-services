// Phase 4 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Automatik.
//
// Radar-Lauf: Scan → Mini-Profile → ICP-Match → Alerts fuer NEUE heisse
// Kandidaten (Score >= 70, noch nie alarmiert, offen). Alerts laufen ueber
// den bestehenden Fanout (Alerts-Glocke + Desktop-Notification + Telegram,
// falls verbunden).
//
// Seit 2026-12-25 (B28) folgt Lauf auf Lauf, bis das Ziel erreicht ist; die
// festen Bremsen stehen in shared/radar-ziel.ts (radarPause). Bevor er neu
// sucht, bewertet der Radar erst, was schon da ist: das kostet keine Suche.
//
// A10 bleibt unberuehrt: Die Automatik ENTDECKT und MELDET nur —
// importiert wird ausschliesslich durch explizite Nutzer-Entscheidung.
//
// Konfig: userData/discovery/radar-config.json — enabled (Default AUS,
// Opt-in!) und ziel (suchen, bis so viele passende Firmen offen sind; 0 =
// ohne Ende). Mehr Einstellungen gibt es bewusst nicht (2026-12-22, siehe
// shared/radar-ziel.ts). Ort, Radius und Branchen kommen aus dem ICP.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../../core/platform";
import type { GatewayClient } from "../agent/gateway-client";
import type { LlmProviderManager } from "../agent/providers";
import type { IcpStore } from "../agent/icp-store";
import type { MatchStore } from "./match-store";
import type { CustomerProfileStore } from "./customer-profiles";
import type { RadarAlertEmitter } from "./radar-alerts";
import { runDiscoveryScan } from "./scan";
import { ortMitLand } from "./land";
import { hashText, punkteKennung, runMatch } from "./matcher";
import type { ProfileWorker } from "./profile-worker";
import { radarActivity } from "./activity";
import { arbeitAbbrechen } from "../worker-modus";
import { kandidatenRangliste, RANGLISTE_ABRUF_MAX } from "./list";
import { istPassend, RADAR_PASSEND_AB, RADAR_ZIEL_STANDARD, radarPause, radarPausiert, radarTag, radarZiel, zielAusDatei, type RadarHeute, type RadarStand } from "../../shared/radar-ziel";

/** Grundtakt fuer alles, was der Radar nicht selbst anstoesst (Pause vorbei, Nutzer hat entschieden). */
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** Zwischen zwei Laeufen kurz Luft lassen. */
const WEITER_NACH_MS = 15_000;
/** Nach einer Aenderung am Idealkundenprofil: nur so lange, dass zwei schnelle Aenderungen ein Anstoss sind. */
const NACH_AENDERUNG_MS = 1_000;

// v0.1.466 — Hinweis, wenn die Automatik am Free-Plan haengt (landet in
// lastOutcome und ist damit im Radar-UI-Status sichtbar).
const FREE_AUTOMATIK_HINT =
  "Im kostenlosen Plan sucht der Radar nicht von selbst: eine Suche pro Woche, von Hand gestartet. Mehr im Plan Pro (Einstellungen → Abo).";

export interface RadarConfig {
  enabled: boolean;
  /** Suchen, bis so viele passende Firmen offen sind; 0 = ohne Ende (shared/radar-ziel.ts). */
  ziel: number;
  lastRunAt: string | null;
  lastOutcome: string | null;
  /** Die letzte Suche ist gescheitert (Oberflaeche sagt es in einem Satz). */
  letzteFehlgeschlagen: boolean;
  /** Suchen des heutigen Tages (radarPause). */
  heute: RadarHeute | null;
  /** v0.1.582 — Details des letzten Laufs (Chat, Protokoll). */
  lastRunDetails: RadarRunDetails | null;
  /** v0.1.582 — zuletzt verwendete SERP-Anfragen (Rotation). */
  serpHistory: string[];
  runCount: number;
}

export interface RadarRunDetails {
  quellen: { osm: number; serp: number; register: number };
  neu: number;
  bereitsBekannt: number;
  serpQueries: string[];
  hinweise: string[];
}

/** Zehn Suchen am Tag mit je bis zu 15 Anfragen: der ganze Tag soll sich nicht wiederholen. */
const SERP_VERLAUF = 200;

const DEFAULT_CONFIG: RadarConfig = {
  enabled: false,
  ziel: RADAR_ZIEL_STANDARD,
  lastRunAt: null,
  lastOutcome: null,
  letzteFehlgeschlagen: false,
  heute: null,
  lastRunDetails: null,
  serpHistory: [],
  runCount: 0,
};

export interface RadarSupervisorDeps {
  gateway: GatewayClient;
  providers: LlmProviderManager;
  icp: IcpStore;
  matchStore: MatchStore;
  customerStore: CustomerProfileStore;
  /** Zentraler Alert-Emitter — geteilt mit dem manuellen Match. */
  radarAlerts: RadarAlertEmitter;
  /** v0.1.474 — kontinuierlicher Profil-Worker (Paket a): der
   *  Supervisor stoesst nach dem Scan einen vollen Drain an, statt
   *  selbst in 15er-Happen zu profilieren. */
  profileWorker: ProfileWorker;
  isSignedIn: () => boolean;
  /** v0.1.466 — Plan-Staffelung: aktueller Tier (aus dem Cache in
   *  index.ts; null = noch unbekannt → keine Einschraenkung). */
  getTier?: () => string | null;
  onAudit: (entry: {
    action: string;
    severity: "info" | "warning" | "error";
    summary: string;
    metadata?: Record<string, unknown>;
  }) => void;
}

export class RadarSupervisor {
  private readonly deps: RadarSupervisorDeps;
  private readonly dir: string;
  private readonly configPath: string;
  private config: RadarConfig | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(deps: RadarSupervisorDeps, dir?: string) {
    this.deps = deps;
    this.dir = dir ?? join(paths().get("userData"), "discovery");
    this.configPath = join(this.dir, "radar-config.json");
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, CHECK_INTERVAL_MS);
    // Erster Check kurz nach Boot (nicht sofort — Provider/Auth brauchen
    // einen Moment). Gemerkt, damit stop() ihn mit abraeumt: vorher lief
    // dieser erste Lauf im Worker-Modus trotzdem (2026-09-25).
    this.ersterLauf = setTimeout(() => void this.tick(), 90_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.ersterLauf) clearTimeout(this.ersterLauf);
    this.ersterLauf = null;
    if (this.folgelauf) clearTimeout(this.folgelauf);
    this.folgelauf = null;
  }
  private ersterLauf: ReturnType<typeof setTimeout> | null = null;
  private folgelauf: ReturnType<typeof setTimeout> | null = null;

  /** Gleich den naechsten Schritt anstossen, statt auf den Grundtakt zu warten. */
  private weiter(nachMs = WEITER_NACH_MS): void {
    if (!this.timer || !this.getConfig().enabled) return;
    if (this.folgelauf) {
      if (nachMs >= WEITER_NACH_MS) return;
      clearTimeout(this.folgelauf);
    }
    this.folgelauf = setTimeout(() => {
      this.folgelauf = null;
      void this.tick();
    }, nachMs);
  }

  /**
   * Das Idealkundenprofil wurde geaendert: gleich danach suchen. PM-2026-0084: Der Radar merkte es erst
   * beim naechsten Grundtakt (bis zu zehn Minuten), und Tagesgrenze, Fehlerpause und „nichts mehr zu
   * bewerten“ galten weiter, obwohl sie zum alten Profil gehoerten. Laeuft gerade etwas, setzt es
   * danach selbst neu an (runNow, vorratBewerten).
   */
  profilGeaendert(): void {
    this.vorratLeerSeit = 0;
    if (this.getConfig().letzteFehlgeschlagen) this.setConfigInternal({ letzteFehlgeschlagen: false });
    if (!this.running) this.weiter(NACH_AENDERUNG_MS);
  }

  /** Der Nutzer hat Firmen entschieden oder es wurde neu bewertet: Fehlen jetzt passende, geht die Suche
   *  gleich weiter, nicht erst beim naechsten Grundtakt. */
  anstossen(): void {
    if (!this.running) this.weiter();
  }

  /** Kennung von allem, wonach und wo gesucht wird. */
  private profilId(): string {
    return hashText(this.deps.icp.suchKennung());
  }

  getConfig(): RadarConfig {
    if (this.config) return this.config;
    if (!existsSync(this.configPath)) {
      this.config = { ...DEFAULT_CONFIG };
      return this.config;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<RadarConfig> & { maxOffeneKandidaten?: unknown };
      // Stand vor der Vereinfachung, dessen letzter "Lauf" nur am Deckel gescheitert ist: Gesucht
      // wurde da nicht. Meldung und Zeitpunkt verwerfen, sonst wartet das Radar noch einen Tag.
      const amDeckel = parsed.ziel === undefined && typeof parsed.lastOutcome === "string" && parsed.lastOutcome.startsWith("Kein Radar-Scan:");
      this.config = {
        enabled: parsed.enabled === true,
        ziel: zielAusDatei(parsed),
        lastRunDetails: parsed.lastRunDetails && typeof parsed.lastRunDetails === "object" ? parsed.lastRunDetails : null,
        serpHistory: Array.isArray(parsed.serpHistory) ? parsed.serpHistory.filter((q): q is string => typeof q === "string").slice(-SERP_VERLAUF) : [],
        runCount: typeof parsed.runCount === "number" ? parsed.runCount : 0,
        lastRunAt: typeof parsed.lastRunAt === "string" && !amDeckel ? parsed.lastRunAt : null,
        lastOutcome: typeof parsed.lastOutcome === "string" && !amDeckel ? parsed.lastOutcome : null,
        letzteFehlgeschlagen: parsed.letzteFehlgeschlagen === true,
        heute: heuteAusDatei(parsed.heute),
      };
    } catch {
      this.config = { ...DEFAULT_CONFIG };
    }
    return this.config;
  }

  setConfig(patch: Partial<Pick<RadarConfig, "enabled" | "ziel">>): RadarConfig {
    const vorher = this.getConfig();
    const next: RadarConfig = {
      ...vorher,
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(patch.ziel !== undefined ? { ziel: radarZiel(patch.ziel) } : {}),
    };
    this.config = next;
    this.persistConfig();
    // Eingeschaltet heisst: es geht los, nicht erst beim naechsten Takt.
    if (next.enabled) void this.tick();
    return next;
  }

  private persistConfig(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.configPath, JSON.stringify(this.config), "utf8");
    } catch (err) {
      console.warn("[radar] config persist failed:", err);
    }
  }

  /** Einstellung und was der Radar gerade tut (Oberflaeche und Chat). */
  stand(): RadarStand {
    const { enabled, ziel, lastRunAt, lastOutcome, letzteFehlgeschlagen } = this.getConfig();
    return { enabled, ziel, lastRunAt, lastOutcome, letzteFehlgeschlagen, laeuft: this.running, bewertet: this.running && this.bewertetGerade, pause: this.pause(), hindernis: this.hindernis() };
  }

  /** Warum der Radar gerade gar nicht suchen kann; null = nichts im Weg. */
  private hindernis(): string | null {
    if (arbeitAbbrechen()) return "Der Radar wartet: Die Hintergrundarbeit ist gerade angehalten.";
    if (!this.deps.isSignedIn()) return "Der Radar wartet: Du bist nicht angemeldet.";
    if (!this.deps.providers.getStatus().ready) return "Der Radar wartet: Es ist kein KI-Modell bereit.";
    // Ohne Kriterium oder ohne Ort kaemen beliebige Firmen (icp-store.ts, fehlendeFelder).
    const fehlt = this.deps.icp.fehlendeFelder();
    if (fehlt.length > 0) return `Der Radar wartet: Im Idealkundenprofil fehlt noch ${fehlt.join("; ")}.`;
    // v0.1.466 — Plan-Staffelung: Free hat keine Automatik (nur den manuellen Wochen-Scan). Das
    // Gateway erzwingt die Scan-Quota ohnehin; das hier spart die sinnlosen 429-Laeufe.
    return this.deps.getTier?.() === "free" ? FREE_AUTOMATIK_HINT : null;
  }

  private pause(): ReturnType<typeof radarPause> {
    const cfg = this.getConfig();
    return radarPause({ heute: this.heute(), orte: this.deps.icp.suchOrte().length, letzteFehlgeschlagen: cfg.letzteFehlgeschlagen, lastRunAt: cfg.lastRunAt });
  }

  /** Zaehler des heutigen Tages. Ein geaendertes Idealkundenprofil faengt bei null an: Die Suchen fuer das
   *  alte sagen nichts ueber das neue. Das Kontingent im Gateway bleibt die harte Grenze. */
  private heute(): RadarHeute {
    const tag = radarTag(new Date());
    const profil = this.profilId();
    const h = this.getConfig().heute;
    return h && h.tag === tag && h.profil === profil ? h : { tag, suchen: 0, leer: 0, profil };
  }

  private async tick(): Promise<void> {
    if (!this.getConfig().enabled || this.running) return;
    try {
      await this.schritt();
    } catch (err) {
      // Ohne das verschwand ein Fehler spurlos, und die Seite sagte weiter „startet gleich“.
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[radar] abgebrochen:", err);
      this.finishRun(new Date().toISOString(), `Fehler: ${msg}`, "automatik", "error");
    }
  }

  private async schritt(): Promise<void> {
    if (this.deps.isSignedIn()) await this.deps.icp.sitzKlaeren();
    // Der Grund steht in stand(); hier nur nicht loslaufen.
    const hindernis = this.hindernis();
    if (hindernis) return this.wartet(hindernis);
    // Fuer heute genug gesucht heisst nicht, dass Gefundenes unbewertet bleibt: stuendlich nachsehen.
    const pause = this.pause();
    if (pause && (pause.grund === "fehler" || Date.now() - this.vorratLeerSeit < 3600_000)) return this.wartet(`Pause (${pause.grund}) bis ${pause.bis}`);
    // Genug passende Firmen offen: warten, bis der Nutzer entschieden hat.
    if (await this.zielErreicht()) return this.wartet(`Ziel erreicht (${this.getConfig().ziel} passende offen)`);
    // Erst bewerten, was schon da ist. Kam etwas dazu, kann das Ziel jetzt erreicht sein: neu pruefen.
    if (await this.vorratBewerten()) return this.weiter();
    const danach = this.pause();
    if (danach) return this.wartet(`Pause (${danach.grund}) bis ${danach.bis}`);
    this.wartetWeil = null;
    console.log("[radar] Suche startet");
    await this.runNow("automatik");
  }

  /** Ins Protokoll, warum gerade nicht gesucht wird, je Grund einmal. In PM-2026-0084 stand dort nichts. */
  private wartet(grund: string): void {
    if (this.wartetWeil === grund) return;
    this.wartetWeil = grund;
    console.log(`[radar] keine Suche: ${grund}`);
  }
  private wartetWeil: string | null = null;
  private bewertetGerade = false;

  /** Wann zuletzt nichts mehr zu bewerten war (ms); 0 = noch nicht nachgesehen. */
  private vorratLeerSeit = 0;

  /** Offene Firmen ohne Punkte bewerten; true = es wurde etwas bewertet oder ist neu zu bewerten. */
  async vorratBewerten(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    this.bewertetGerade = true;
    const profil = this.profilId();
    try {
      const match = await runMatch(this.deps.gateway, this.deps.providers, this.deps.icp, this.deps.matchStore, this.deps.customerStore);
      if (this.profilId() !== profil) return true;
      if ("error" in match) {
        // Ohne Bewertung braucht es auch keine neue Suche: spaeter erneut.
        this.finishRun(new Date().toISOString(), `Bewertung: ${match.error}`, "automatik", "warning");
        return false;
      }
      this.deps.radarAlerts.emit(match.ergebnisse);
      if (match.bewertet === 0) this.vorratLeerSeit = Date.now();
      return match.bewertet > 0;
    } finally {
      this.running = false;
      this.bewertetGerade = false;
    }
  }

  /** Interner Patch inkl. lastOutcome (setConfig ist auf die
   *  UI-Felder beschraenkt). */
  private setConfigInternal(patch: Partial<RadarConfig>): void {
    this.config = { ...this.getConfig(), ...patch };
    this.persistConfig();
  }

  /**
   * Sind schon so viele passende Firmen offen wie gewuenscht? Die Scores liegen lokal; das Gateway
   * wird nur gefragt (welche davon sind noch offen?), wenn ueberhaupt genug bewertet sind. Laesst
   * es sich gerade nicht zaehlen, wird gesucht.
   */
  async zielErreicht(): Promise<boolean> {
    const { ziel } = this.getConfig();
    if (ziel <= 0) return false;
    // Punkte aus einem frueheren Idealkundenprofil sagen nichts ueber das jetzige.
    if (this.deps.matchStore.getIcpHash() !== punkteKennung(this.deps.icp)) return false;
    const bewertet = Object.values(this.deps.matchStore.getAll()).filter((m) => m.score >= RADAR_PASSEND_AB).length;
    if (bewertet < ziel) return false;
    try {
      const { rows } = await kandidatenRangliste(this.deps.gateway, this.deps.matchStore, { limit: RANGLISTE_ABRUF_MAX, vorgabe: this.deps.icp.rechtsformvorgabe() });
      return radarPausiert(ziel, rows.filter(istPassend).length);
    } catch {
      return false;
    }
  }

  /** Ein voller Radar-Lauf. `trigger` nur fuers Audit. */
  async runNow(trigger: "automatik" | "manuell"): Promise<string> {
    if (this.running) return "Der Radar sucht gerade schon.";
    this.running = true;
    const startedAt = new Date().toISOString();
    let profil: string | null = null;
    const profilNeu = (): boolean => profil !== null && this.profilId() !== profil;
    try {
      await this.deps.icp.sitzKlaeren();
      profil = this.profilId();
      const icp = this.deps.icp.get();
      const fehlt = this.deps.icp.fehlendeFelder();
      if (fehlt.length > 0) {
        const msg = `Keine Suche: Im Idealkundenprofil fehlt noch ${fehlt.join("; ")}. Ergänzen unter Firmen → Radar → Idealkundenprofil bearbeiten.`;
        this.finishRun(startedAt, msg, trigger, "warning");
        return msg;
      }
      // docs/PLAN_RADAR_LAENDER.md: Land haengt am Ort ("Wien (AT)"); Gebiete
      // rotieren ueber die Laeufe, damit mehrere Standorte drankommen.
      const gebiete = this.deps.icp.suchOrte().map(ortMitLand);
      const { ort, land } = gebiete[this.getConfig().runCount % gebiete.length]!;

      const cfgVorLauf = this.getConfig();
      radarActivity.scanStart();
      radarActivity.schritt(`Ort auflösen: ${ort}`);
      const scan = await runDiscoveryScan(this.deps.gateway, this.deps.providers, {
        ort,
        land,
        radiusKm: icp.radiusKm,
        branchen: icp.branchen,
        icpText: this.deps.icp.bewertungsText(),
        rechtsformen: icp.rechtsformen,
        recentQueries: cfgVorLauf.serpHistory,
        runIndex: cfgVorLauf.runCount,
      });
      if ("error" in scan) {
        radarActivity.fehler(`Scan: ${scan.error}`);
        radarActivity.scanEnde("Scan abgebrochen");
        this.finishRun(startedAt, `Scan: ${scan.error}`, trigger, "warning");
        return scan.error;
      }
      radarActivity.scanEnde(`Scan fertig: ${scan.kandidatenGesamt} Kandidaten, ${scan.added} neu`);
      // v0.1.582 — Verlauf fuer die Rotation + Details fuer die UI.
      this.setConfigInternal({
        serpHistory: [...cfgVorLauf.serpHistory, ...scan.serpQueries].slice(-SERP_VERLAUF),
        runCount: cfgVorLauf.runCount + 1,
        // Wurde das Profil waehrend der Suche geaendert, zaehlt sie nicht fuer das neue.
        heute: profilNeu() ? this.heute() : this.gesucht(scan.added),
        lastRunDetails: {
          quellen: scan.quellen,
          neu: scan.added,
          bereitsBekannt: scan.bereitsBekannt,
          serpQueries: scan.serpQueries,
          hinweise: scan.hinweise,
        },
      });
      // Bewertet wird schon waehrend des Lesens: Der Ergebnissatz zaehlt alles aus dieser Suche.
      const vorherBewertet = new Set(Object.keys(this.deps.matchStore.getAll()));
      const prof = await this.deps.profileWorker.drain();
      const profNote =
        "error" in prof
          ? `Profile: ${prof.error}`
          : `${prof.profiliert} Profile`;
      if (profilNeu()) {
        const msg = `${scan.added} neue ${scan.added === 1 ? "Firma" : "Firmen"} gefunden. Inzwischen gilt ein geändertes Idealkundenprofil, danach geht es gleich weiter.`;
        this.finishRun(startedAt, msg, trigger, "info");
        return msg;
      }
      const match = await runMatch(
        this.deps.gateway,
        this.deps.providers,
        this.deps.icp,
        this.deps.matchStore,
        this.deps.customerStore,
      );
      if ("error" in match) {
        this.finishRun(
          startedAt,
          `${scan.kandidatenGesamt} Kandidaten, ${profNote}, Match: ${match.error}`,
          trigger,
          "warning",
        );
        return match.error;
      }

      // Alerts fuer NEUE heisse Kandidaten (zentraler Emitter — Dedup
      // ueber alle Match-Pfade hinweg).
      this.deps.radarAlerts.emit(match.ergebnisse);
      const neuBewertet = Object.entries(this.deps.matchStore.getAll()).filter(([id]) => !vorherBewertet.has(id));
      const hoch = neuBewertet.filter(([, e]) => e.score >= RADAR_PASSEND_AB).map(([id]) => id);
      const passend = hoch.length > 0 && icp.rechtsformen.length > 0 ? await this.davonPassend(new Set(hoch)) : hoch.length;

      const outcome =
        scan.added === 0
          ? "Keine neuen Firmen gefunden. Mehr Zulauf bringen weitere Orte oder Branchen im Idealkundenprofil oder ein größerer Umkreis."
          : `${scan.added} neue ${scan.added === 1 ? "Firma" : "Firmen"} gefunden, ${neuBewertet.length} bewertet, davon ${passend} passend.`;
      // Auditierbarkeit: die geplanten SERP-Recherchen gesammelt in die
      // Metadaten des Lauf-Eintrags.
      this.finishRun(startedAt, outcome, trigger, "info", {
        scanId: scan.scanId,
        queryPlanung: scan.queryPlanung,
        serpQueries: scan.serpQueries,
        quellen: scan.quellen,
        hinweise: scan.hinweise,
        bereitsBekannt: scan.bereitsBekannt,
        profile: profNote,
        bewertet: neuBewertet.length,
        wartend: match.wartend,
        passend,
      });
      return outcome;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      radarActivity.fehler(msg);
      radarActivity.scanEnde("Radar-Lauf abgebrochen");
      this.finishRun(startedAt, `Fehler: ${msg}`, trigger, "error");
      return msg;
    } finally {
      this.running = false;
      const neu = profilNeu();
      // Ein Fehler mit dem alten Profil haelt das neue nicht auf.
      if (neu) this.setConfigInternal({ letzteFehlgeschlagen: false });
      this.weiter(neu ? NACH_AENDERUNG_MS : undefined);
    }
  }

  /** Mit einer Vorgabe zur Rechtsform sagen die Punkte allein noch nicht, ob eine Firma passt. */
  private async davonPassend(ids: ReadonlySet<string>): Promise<number> {
    try {
      const { rows } = await kandidatenRangliste(this.deps.gateway, this.deps.matchStore, { limit: RANGLISTE_ABRUF_MAX, vorgabe: this.deps.icp.rechtsformvorgabe() });
      return rows.filter((r) => ids.has(r.discoveryId) && istPassend(r)).length;
    } catch {
      return ids.size;
    }
  }

  private gesucht(neu: number): RadarHeute {
    const h = this.heute();
    return { ...h, suchen: h.suchen + 1, leer: neu === 0 ? h.leer + 1 : 0 };
  }

  private finishRun(
    startedAt: string,
    outcome: string,
    trigger: string,
    severity: "info" | "warning" | "error",
    extraMetadata: Record<string, unknown> = {},
  ): void {
    this.config = { ...this.getConfig(), lastRunAt: startedAt, lastOutcome: outcome, letzteFehlgeschlagen: severity !== "info" };
    this.persistConfig();
    radarActivity.letzterLauf(startedAt, outcome);
    this.deps.onAudit({
      action: "discovery.radar-run",
      severity,
      summary: `Radar-Lauf (${trigger}): ${outcome}`,
      metadata: { trigger, ...extraMetadata },
    });
  }
}

function heuteAusDatei(h: unknown): RadarHeute | null {
  const x = h as Partial<RadarHeute> | null | undefined;
  return x && typeof x.tag === "string" && typeof x.suchen === "number" && typeof x.leer === "number" && typeof x.profil === "string"
    ? { tag: x.tag, suchen: x.suchen, leer: x.leer, profil: x.profil }
    : null;
}

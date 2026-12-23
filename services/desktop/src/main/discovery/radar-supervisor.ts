// Phase 4 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Automatik.
//
// Periodischer Radar-Lauf (Muster link-monitor/supervisor): Scan →
// Mini-Profile → ICP-Match → Alerts fuer NEUE heisse Kandidaten
// (Score >= 70, noch nie alarmiert, offen). Alerts laufen ueber den
// bestehenden Fanout (Alerts-Glocke + Desktop-Notification + Telegram,
// falls verbunden).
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
import { runMatch } from "./matcher";
import type { ProfileWorker } from "./profile-worker";
import { radarActivity } from "./activity";
import { arbeitAbbrechen } from "../worker-modus";
import { kandidatenRangliste, RANGLISTE_ABRUF_MAX } from "./list";
import { istPassend, RADAR_PASSEND_AB, RADAR_ZIEL_STANDARD, radarAbstandStunden, radarPausiert, radarZiel, zielAusDatei } from "../../shared/radar-ziel";

const CHECK_INTERVAL_MS = 30 * 60 * 1000;

// v0.1.466 — Hinweis, wenn die Automatik am Free-Plan haengt (landet in
// lastOutcome und ist damit im Radar-UI-Status sichtbar).
const FREE_AUTOMATIK_HINT =
  "Im kostenlosen Plan sucht der Radar nicht von selbst: eine Suche pro Woche, von Hand gestartet. Mehr im Plan Pro (Einstellungen → Abo).";

/** Nach dem Einschalten gleich suchen, aber nicht bei jedem Hin- und Herschalten. */
const EINSCHALTEN_ABSTAND_STUNDEN = 1;

export interface RadarConfig {
  enabled: boolean;
  /** Suchen, bis so viele passende Firmen offen sind; 0 = ohne Ende (shared/radar-ziel.ts). */
  ziel: number;
  lastRunAt: string | null;
  lastOutcome: string | null;
  /** Die letzte Suche ist gescheitert (Oberflaeche sagt es in einem Satz). */
  letzteFehlgeschlagen: boolean;
  /** v0.1.582 — Details des letzten Laufs (Suchabstand, Chat). */
  lastRunDetails: RadarRunDetails | null;
  /** v0.1.582 — zuletzt verwendete SERP-Anfragen (Rotation, max 60). */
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

const DEFAULT_CONFIG: RadarConfig = {
  enabled: false,
  ziel: RADAR_ZIEL_STANDARD,
  lastRunAt: null,
  lastOutcome: null,
  letzteFehlgeschlagen: false,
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
  }
  private ersterLauf: ReturnType<typeof setTimeout> | null = null;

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
        serpHistory: Array.isArray(parsed.serpHistory) ? parsed.serpHistory.filter((q): q is string => typeof q === "string").slice(-60) : [],
        runCount: typeof parsed.runCount === "number" ? parsed.runCount : 0,
        lastRunAt: typeof parsed.lastRunAt === "string" && !amDeckel ? parsed.lastRunAt : null,
        lastOutcome: typeof parsed.lastOutcome === "string" && !amDeckel ? parsed.lastOutcome : null,
        letzteFehlgeschlagen: parsed.letzteFehlgeschlagen === true,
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
    if (next.enabled) void this.tick(!vorher.enabled);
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

  private async tick(geradeEingeschaltet = false): Promise<void> {
    const cfg = this.getConfig();
    if (!cfg.enabled || this.running) return;
    if (arbeitAbbrechen()) return;
    if (!this.deps.isSignedIn()) return;
    if (!this.deps.providers.getStatus().ready) return;
    // v0.1.574 — Automatik nur mit vollstaendigem ICP (Ort, Branchen,
    // Beschreibung/Angebot); Grund sichtbar machen statt still zu warten.
    const fehlt = this.deps.icp.fehlendeFelder();
    if (fehlt.length > 0) {
      const hinweis = `Der Radar wartet: Im Idealkundenprofil fehlt noch ${fehlt.join("; ")}.`;
      if (this.getConfig().lastOutcome !== hinweis) this.setConfigInternal({ lastOutcome: hinweis });
      return;
    }

    // v0.1.466 — Plan-Staffelung: Free hat keine Automatik (nur den manuellen Wochen-Scan). Das
    // Gateway erzwingt die Scan-Quota ohnehin; das hier spart die sinnlosen 429-Laeufe.
    const tier = this.deps.getTier?.() ?? null;
    if (tier === "free") {
      if (this.getConfig().lastOutcome !== FREE_AUTOMATIK_HINT) {
        this.setConfigInternal({ lastOutcome: FREE_AUTOMATIK_HINT });
      }
      return;
    }
    const abstand = geradeEingeschaltet ? EINSCHALTEN_ABSTAND_STUNDEN : radarAbstandStunden(cfg.ziel, cfg.lastRunDetails?.neu ?? null);
    const last = cfg.lastRunAt ? Date.parse(cfg.lastRunAt) : 0;
    if (Date.now() - last < abstand * 3600 * 1000) return;
    // Genug passende Firmen offen: Pause, bis der Nutzer entschieden hat. Kein Lauf, also bleibt
    // lastRunAt stehen; sobald Platz ist, geht es beim naechsten Takt weiter.
    if (await this.zielErreicht()) return;
    await this.runNow("automatik");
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
    const bewertet = Object.values(this.deps.matchStore.getAll()).filter((m) => m.score >= RADAR_PASSEND_AB).length;
    if (bewertet < ziel) return false;
    try {
      const { rows } = await kandidatenRangliste(this.deps.gateway, this.deps.matchStore, { limit: RANGLISTE_ABRUF_MAX });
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
    try {
      const icp = this.deps.icp.get();
      const fehlt = this.deps.icp.fehlendeFelder();
      if (fehlt.length > 0) {
        const msg = `Keine Suche: Im Idealkundenprofil fehlt noch ${fehlt.join("; ")}. Ergänzen unter Firmen → Radar → Idealkundenprofil bearbeiten.`;
        this.finishRun(startedAt, msg, trigger, "warning");
        return msg;
      }
      // docs/PLAN_RADAR_LAENDER.md: Land haengt am Ort ("Wien (AT)"); Gebiete
      // rotieren ueber die Laeufe, damit mehrere Standorte drankommen.
      const gebiete = icp.orte.map(ortMitLand);
      const { ort, land } = gebiete[this.getConfig().runCount % gebiete.length]!;

      const cfgVorLauf = this.getConfig();
      radarActivity.scanStart();
      radarActivity.schritt(`Ort auflösen: ${ort}`);
      const scan = await runDiscoveryScan(this.deps.gateway, this.deps.providers, {
        ort,
        land,
        radiusKm: icp.radiusKm,
        branchen: icp.branchen,
        icpText: this.deps.icp.renderText(),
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
        serpHistory: [...cfgVorLauf.serpHistory, ...scan.serpQueries].slice(-60),
        runCount: cfgVorLauf.runCount + 1,
        lastRunDetails: {
          quellen: scan.quellen,
          neu: scan.added,
          bereitsBekannt: scan.bereitsBekannt,
          serpQueries: scan.serpQueries,
          hinweise: scan.hinweise,
        },
      });
      const prof = await this.deps.profileWorker.drain();
      const profNote =
        "error" in prof
          ? `Profile: ${prof.error}`
          : `${prof.profiliert} Profile`;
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
      const emitted = this.deps.radarAlerts.emit(match.ergebnisse);

      const outcome =
        scan.added === 0
          ? "Keine neuen Firmen gefunden. Mehr Zulauf bringen weitere Orte oder Branchen im Idealkundenprofil oder ein größerer Umkreis."
          : `${scan.added} neue ${scan.added === 1 ? "Firma" : "Firmen"} gefunden, ${emitted.neu} passende Treffer gemeldet.`;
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
        bewertet: match.bewertet,
        bereitsGemeldet: emitted.bereitsGemeldet,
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
    }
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

// v0.1.474 — Kontinuierlicher Mini-Profil-Worker (Radar-Paket a).
//
// Vorher entstanden Profile nur in 15er- (Automatik) bzw. 25er-Happen
// (Button) — ein 300er-Backlog aus einem Pro-Scan brauchte Wochen.
// Profile sind lokales Compute und fuettern den GETEILTEN Pool, also
// gilt: gar nicht drosseln, nur ruecksichtsvoll sein.
//
// Der Worker laeuft als Hintergrund-Schleife:
//   * Tick alle 10 Minuten (+ Kick nach jedem Scan/Button-Klick).
//   * Pro Drain mehrere Runden a 100 Kandidaten, bis nichts mehr
//     faellig ist — ICP-Branchen zuerst (prioritizeTerms).
//   * Pausiert zwischen Kandidaten, solange der Nutzer aktiv chattet
//     (shouldPause → Orchestrator-inFlight): der Chat hat Vorrang
//     vor Hintergrund-Compute.
//   * Fehl-Kandidaten (Crawl/LLM kaputt) bekommen 24 h Backoff, damit
//     tote Websites die Schleife nicht heisslaufen lassen.
//   * Nach jedem Drain mit neuen Profilen: onDrained(count) — der
//     Aufrufer haengt dort das inkrementelle Matching an (Paket c).

import type { GatewayClient } from "../agent/gateway-client";
import type { LlmProviderManager } from "../agent/providers";
import { runProfiler, type ProfilerSummary } from "./profiler";
import { radarActivity } from "./activity";
import { arbeitAbbrechen } from "../worker-modus";
import { aktuellerTier } from "./list";
import { FREE_PROFIL_HINWEIS, profilBudget } from "./profil-budget";

const TICK_MS = 10 * 60_000;
const FIRST_TICK_DELAY_MS = 2 * 60_000;
// 2026-12-22 (Patrick, Joyce): Die „sofortige Mini-Profil-Verarbeitung“ ist keine Einstellung mehr,
// sondern der Normalfall. Sie aendert nur das Tempo, nicht die Zahl der KI-Aufrufe. Mit einem
// lokalen Modell bleibt es bei drei Firmen gleichzeitig, sonst waere der Rechner ausgelastet.
// Laufende Chat-Turns haben immer Vorrang (Entscheidung 2026-09-08).
const PARALLEL = 6;
const PARALLEL_LOKALES_MODELL = 3;
const ROUND_LIMIT = 100;
const MAX_ROUNDS_PER_DRAIN = 20;
const FAIL_BACKOFF_MS = 24 * 3600_000;

export interface ProfileWorkerDeps {
  gateway: GatewayClient;
  providers: LlmProviderManager;
  getPrioritizeTerms: () => string[];
  /** Rechtsformen aus dem Idealkundenprofil: andere werden nicht gelesen. */
  getRechtsformen: () => readonly string[];
  isSignedIn: () => boolean;
  /** true = LLM gerade fuer einen interaktiven Turn gebraucht. */
  isLlmBusy: () => boolean;
  /** Neue Profile sind da → inkrementelles Matching anstossen. */
  onDrained: (profiliert: number) => void;
  /** Eine Runde ist gelesen, weitere folgen: schon bewerten, damit die Liste nicht bis zum Schluss ohne
   *  Punkte bleibt. Ein Durchgang mit mehreren hundert Websites dauert eine halbe Stunde und mehr. */
  zwischenBewerten?: () => Promise<void>;
  /** Impressum nachholen, wo eine verlangte Rechtsform noch offen ist (impressum-nachlesen.ts). */
  nachlesen?: (halt: { shouldStop: () => boolean; shouldPause: () => boolean }) => Promise<number>;
  /** Plan (Cache); im kostenlosen Plan gilt das Wochenkontingent aus profil-budget.ts,
   *  unbekannt zaehlt wie kostenlos. Fehlt der Hook: unbegrenzt. */
  getTier?: () => string | null;
  onAudit?: (entry: {
    severity: "info" | "warning" | "error";
    summary: string;
    metadata: Record<string, unknown>;
  }) => void;
}

export class ProfileWorker {
  private readonly deps: ProfileWorkerDeps;
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<ProfilerSummary | { error: string }> | null = null;
  private readonly failedAt = new Map<string, number>();
  private lastSummary: ProfilerSummary | null = null;
  private lastDrainAt: string | null = null;

  constructor(deps: ProfileWorkerDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.drain(), TICK_MS);
    this.ersterLauf = setTimeout(() => void this.drain(), FIRST_TICK_DELAY_MS);
  }
  private ersterLauf: ReturnType<typeof setTimeout> | null = null;

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.ersterLauf) clearTimeout(this.ersterLauf);
    this.ersterLauf = null;
  }

  getStatus(): {
    running: boolean;
    lastDrainAt: string | null;
    lastSummary: ProfilerSummary | null;
  } {
    return {
      running: this.current !== null,
      lastDrainAt: this.lastDrainAt,
      lastSummary: this.lastSummary,
    };
  }

  /** Sofort loslegen (nach Scan / Button-Klick). Laeuft schon einer,
   *  wird DER zurueckgegeben statt ein zweiter gestartet. */
  drain(): Promise<ProfilerSummary | { error: string }> {
    if (this.current) return this.current;
    this.current = this.drainInner()
      .catch((err) => {
        // Sonst bliebe die Anzeige fuer immer auf "liest gerade".
        const error = `Mini-Profile abgebrochen: ${err instanceof Error ? err.message : String(err)}`;
        console.warn("[profile-worker]", err);
        radarActivity.fehler(error);
        radarActivity.profileEnde(error);
        return { error };
      })
      .finally(() => {
        this.current = null;
      });
    return this.current;
  }

  /**
   * Das Idealkundenprofil wurde geaendert. Ein laufender Durchgang liest noch nach dem alten, mit mehreren
   * hundert Websites eine halbe Stunde und mehr, und der Radar wartet darauf (PM-2026-0084): Er hoert nach
   * den Firmen in Arbeit auf, dann beginnt einer nach dem neuen.
   */
  neuAnsetzen(): Promise<ProfilerSummary | { error: string }> {
    if (!this.current) return this.drain();
    this.abbruch = true;
    return this.current.then(() => this.drain());
  }
  private abbruch = false;

  private exclude(): Set<string> {
    const now = Date.now();
    for (const [id, at] of this.failedAt) {
      if (now - at > FAIL_BACKOFF_MS) this.failedAt.delete(id);
    }
    return new Set(this.failedAt.keys());
  }

  private async drainInner(): Promise<ProfilerSummary | { error: string }> {
    this.abbruch = false;
    // Worker-Modus: gar nicht erst anfangen (auch nicht der erste Lauf).
    if (arbeitAbbrechen()) return { error: "Worker-Modus aktiv." };
    if (!this.deps.isSignedIn()) return { error: "Nicht angemeldet." };
    if (!this.deps.providers.getStatus().ready) {
      radarActivity.fehler("Mini-Profile: kein KI-Modell bereit");
      return { error: "Kein KI-Modell bereit." };
    }
    // Frisch vom Gateway: Kurz nach dem Start ist der Plan im Zwischenspeicher noch unbekannt. Er galt
    // dann als kostenlos, und auch bezahlte Plaene lasen nur 30 Firmen (echte Suche 2026-12-25).
    const tier = this.deps.getTier ? await aktuellerTier(this.deps.gateway, this.deps.getTier()) : "pro";
    const budget = profilBudget();
    if (budget.rest(tier) === 0) {
      radarActivity.profileEnde(FREE_PROFIL_HINWEIS);
      return { error: FREE_PROFIL_HINWEIS };
    }
    radarActivity.profileStart(0);
    const total: ProfilerSummary = {
      betrachtet: 0,
      profiliert: 0,
      uebersprungenFrisch: 0,
      crawlFehler: 0,
      llmFehler: 0,
      ohneEmbedding: 0,
      dauerSek: 0,
      beispiele: [],
      fehlgeschlagenIds: [],
    };
    const t0 = Date.now();
    let zwischen: Promise<void> | null = null;
    for (let round = 0; round < MAX_ROUNDS_PER_DRAIN; round++) {
      // Worker-Modus: keine weitere Runde anfangen.
      if (arbeitAbbrechen() || this.abbruch) break;
      const rest = budget.rest(tier);
      if (rest === 0) break;
      const r = await runProfiler(this.deps.gateway, this.deps.providers, {
        limit: rest === null ? ROUND_LIMIT : Math.min(ROUND_LIMIT, rest),
        prioritizeTerms: this.deps.getPrioritizeTerms(),
        rechtsformen: this.deps.getRechtsformen(),
        exclude: this.exclude(),
        // Chat-Turns haben immer Vorrang.
        shouldPause: this.deps.isLlmBusy,
        // Der Zeitgeber allein reicht nicht: eine schon laufende Runde muss
        // selbst merken, dass sie aufhoeren soll.
        shouldStop: () => arbeitAbbrechen() || this.abbruch,
        concurrency: this.deps.providers.getStatus().kind === "ollama" ? PARALLEL_LOKALES_MODELL : PARALLEL,
      });
      if ("error" in r) {
        radarActivity.fehler(`Mini-Profile: ${r.error}`);
        if (total.betrachtet === 0) {
          radarActivity.profileEnde("Mini-Profile abgebrochen");
          return r;
        }
        break;
      }
      budget.verbuchen(tier, r.profiliert + r.crawlFehler + r.llmFehler);
      total.betrachtet += r.betrachtet;
      total.profiliert += r.profiliert;
      total.uebersprungenFrisch += r.uebersprungenFrisch;
      total.crawlFehler += r.crawlFehler;
      total.llmFehler += r.llmFehler;
      total.ohneEmbedding += r.ohneEmbedding;
      for (const b of r.beispiele) {
        if (total.beispiele.length < 5) total.beispiele.push(b);
      }
      const now = Date.now();
      for (const id of r.fehlgeschlagenIds) {
        total.fehlgeschlagenIds.push(id);
        this.failedAt.set(id, now);
      }
      // Nichts mehr faellig (oder nur noch Fehl-Kandidaten): fertig.
      if (r.betrachtet === 0) break;
      // Lauter unerreichbare Websites sind kein Grund aufzuhoeren: dahinter warten frische Funde.
      // Kommt vom KI-Modell oder vom Gateway nichts zurueck, hilft Weitermachen dagegen nicht.
      if (r.profiliert === 0 && r.uebersprungenFrisch === 0 && (r.llmFehler > 0 || r.crawlFehler === 0)) break;
      if (r.profiliert > 0 && !arbeitAbbrechen()) {
        zwischen ??= (this.deps.zwischenBewerten?.() ?? Promise.resolve()).catch(() => {}).finally(() => (zwischen = null));
      }
    }
    if (!arbeitAbbrechen() && !this.abbruch) {
      await this.deps.nachlesen?.({ shouldStop: () => arbeitAbbrechen() || this.abbruch, shouldPause: this.deps.isLlmBusy }).catch((err) => console.warn("[profile-worker] Impressum nachlesen:", err));
    }
    // Eine laufende Bewertung kennt die zuletzt gelesenen Firmen nicht; erst danach folgt die abschliessende.
    if (zwischen) await zwischen;
    total.dauerSek = Math.round((Date.now() - t0) / 1000);
    this.lastSummary = total;
    this.lastDrainAt = new Date().toISOString();
    radarActivity.profileEnde(
      total.betrachtet === 0
        ? "Mini-Profile: nichts offen"
        : `Mini-Profile: ${total.profiliert} erstellt, ${total.crawlFehler + total.llmFehler} fehlgeschlagen (${total.dauerSek} s)`,
    );
    // v0.1.636 — Matching auch ohne neue Profile anstossen: ein offener
    // Bewertungs-Backlog (Match bewertet je Lauf nur eine Charge) darf
    // nicht liegen bleiben, bis zufaellig wieder ein Profil entsteht.
    if (total.profiliert === 0 && !arbeitAbbrechen()) {
      try {
        this.deps.onDrained(0);
      } catch (err) {
        console.warn("[profile-worker] onDrained failed:", err);
      }
    }
    if (total.profiliert > 0) {
      this.deps.onAudit?.({
        severity: "info",
        summary: `Profil-Worker: ${total.profiliert} Mini-Profile erstellt (${total.dauerSek}s)`,
        metadata: {
          profiliert: total.profiliert,
          crawlFehler: total.crawlFehler,
          llmFehler: total.llmFehler,
        },
      });
      // Im Worker-Modus nicht mehr: das anschliessende Matching kostet
      // erneut Modellzeit und schickt Radar-Treffer per Telegram raus.
      if (!arbeitAbbrechen()) {
        try {
          this.deps.onDrained(total.profiliert);
        } catch (err) {
          console.warn("[profile-worker] onDrained failed:", err);
        }
      }
    }
    return total;
  }
}

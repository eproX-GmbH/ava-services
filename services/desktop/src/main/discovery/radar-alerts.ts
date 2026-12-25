// Radar-Alerts — zentraler Emitter fuer heisse ICP-Treffer.
//
// Vorher feuerte NUR der Automatik-Lauf Alerts; der manuelle
// "ICP-Match aktualisieren"-Button und das Chat-Match taten es nicht —
// Nutzer sahen heisse Kandidaten in der Tabelle, aber weder Glocke
// noch Telegram meldeten sich. Jetzt laufen ALLE drei Match-Pfade
// durch diesen Emitter.
//
// Dedup: radar-alerted.json (eine Firma alarmiert nur EINMAL, egal wie
// oft sie neu gescored wird) + der sourceRef-Dedup des AlertsStore als
// zweite Verteidigungslinie.
//
// Seit 2026-12-25 (B28/B29) sucht der Radar ohne Pause und bewertet auch, was
// liegen geblieben war: Mehr als SAMMELN_AB neue Treffer auf einmal kommen
// deshalb als EINE Meldung mit Liste statt als Serie von Nachrichten.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../../core/platform";
import type { Alert } from "../../shared/types";
import type { AlertsStore } from "../agent/alerts-store";
import type { MatchResultRow } from "./matcher";
import { arbeitAbbrechen } from "../worker-modus";

const HOT_SCORE = 70;
const MAX_ALERTS_PER_EMIT = 5;
/** Mehr neue Treffer in einem Ergebnis kommen als eine Sammelmeldung. */
const SAMMELN_AB = 3;
/** So viele Firmen nennt die Sammelmeldung einzeln. */
const SAMMEL_ZEILEN = 10;

// ---- Plan-Politik (v0.1.466) -----------------------------------------------
//
// "Alle Tiers sehen dieselbe Rangliste, aber unterschiedlich viel und
// unterschiedlich schnell": Free bekommt die Top-Treffer eines
// Wochen-Budgets, Starter ein Tages-Budget, Pro alles ab niedrigerer
// Schwelle sofort. Die Schwelle wird fuer niedrigere Plaene NICHT
// gesenkt — Free-Treffer sind per Konstruktion die relevantesten.

export interface RadarAlertPolicy {
  threshold: number;
  maxPerEmit: number;
  /** Alert-Budget je Zeitfenster; null = unbegrenzt. */
  budget: { max: number; windowDays: number } | null;
}

export function policyForTier(tier: string | null): RadarAlertPolicy {
  switch (tier) {
    case "free":
      return { threshold: 75, maxPerEmit: 3, budget: { max: 3, windowDays: 7 } };
    case "starter":
    case "pro":
    case "enterprise":
      return { threshold: 65, maxPerEmit: 10, budget: null };
    default:
      // Tier (noch) unbekannt → bisheriges Verhalten.
      return { threshold: HOT_SCORE, maxPerEmit: MAX_ALERTS_PER_EMIT, budget: null };
  }
}

export interface RadarAlertEmitterDeps {
  alerts: AlertsStore;
  notify: (alert: Alert) => void;
  onAlertsChanged: () => void;
  /** v0.1.466 — Plan-Politik (synchron aus dem Tier-Cache in index.ts).
   *  Fehlt der Hook: Legacy-Verhalten. */
  getPolicy?: () => RadarAlertPolicy;
  /** W4 — neue heisse Treffer als Workflow-Ereignis (radar.newHot). */
  onNeueHeisse?: (rows: MatchResultRow[]) => void;
  /** Onboarding O3 — jedes Match-Ergebnis (fuer das einmalige radar.erstlauf). */
  onMatch?: (rows: MatchResultRow[]) => void;
}

export interface EmitResult {
  /** Jetzt neu alarmiert. */
  neu: number;
  /** Heiss, aber frueher schon gemeldet (Dedup). */
  bereitsGemeldet: number;
}

export class RadarAlertEmitter {
  private readonly deps: RadarAlertEmitterDeps;
  private readonly path: string;
  private readonly dir: string;
  private alerted: Set<string> | null = null;

  constructor(deps: RadarAlertEmitterDeps, dir?: string) {
    this.deps = deps;
    this.dir = dir ?? join(paths().get("userData"), "discovery");
    // Gleicher Dateiname wie der fruehere Supervisor-interne Store —
    // bestehende Dedup-Historie bleibt gueltig.
    this.path = join(this.dir, "radar-alerted.json");
  }

  private getAlerted(): Set<string> {
    if (this.alerted) return this.alerted;
    try {
      this.alerted = existsSync(this.path)
        ? new Set(JSON.parse(readFileSync(this.path, "utf8")) as string[])
        : new Set();
    } catch {
      this.alerted = new Set();
    }
    return this.alerted;
  }

  private persist(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(
        this.path,
        JSON.stringify([...this.getAlerted()].slice(-10_000)),
        "utf8",
      );
    } catch (err) {
      console.warn("[radar-alerts] persist failed:", err);
    }
  }

  // Alert-Budget-Fenster (Plan-Politik): {windowStart, count}.
  private budgetState: { windowStart: number; count: number } | null = null;

  private budgetPath(): string {
    return join(this.dir, "radar-alert-budget.json");
  }

  private loadBudget(): { windowStart: number; count: number } {
    if (this.budgetState) return this.budgetState;
    try {
      const raw = JSON.parse(
        readFileSync(this.budgetPath(), "utf8"),
      ) as { windowStart?: number; count?: number };
      this.budgetState = {
        windowStart: typeof raw.windowStart === "number" ? raw.windowStart : Date.now(),
        count: typeof raw.count === "number" ? raw.count : 0,
      };
    } catch {
      this.budgetState = { windowStart: Date.now(), count: 0 };
    }
    return this.budgetState;
  }

  private persistBudget(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.budgetPath(), JSON.stringify(this.budgetState), "utf8");
    } catch {
      /* best-effort */
    }
  }

  /** Wieviele Alerts das Plan-Budget JETZT noch zulaesst. */
  private budgetRoom(policy: RadarAlertPolicy): number {
    if (!policy.budget) return Number.MAX_SAFE_INTEGER;
    const st = this.loadBudget();
    const windowMs = policy.budget.windowDays * 86_400_000;
    if (Date.now() - st.windowStart >= windowMs) {
      st.windowStart = Date.now();
      st.count = 0;
    }
    return Math.max(0, policy.budget.max - st.count);
  }

  private readonly erledigt = new WeakSet<MatchResultRow[]>();

  private vormerkPath(): string {
    return join(this.dir, "radar-vorgemerkt.json");
  }

  private vorgemerkt(): MatchResultRow[] {
    try {
      const x: unknown = JSON.parse(readFileSync(this.vormerkPath(), "utf8"));
      return Array.isArray(x) ? (x as MatchResultRow[]) : [];
    } catch {
      return [];
    }
  }

  /** Bewertet, waehrend noch Websites gelesen werden: kommt mit der naechsten Meldung, damit ein langer
   *  Durchgang eine Nachricht ergibt statt einer je Runde. Auf Platte, falls AVA vorher geschlossen wird. */
  vormerken(ergebnisse: MatchResultRow[]): void {
    if (ergebnisse.length === 0) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.vormerkPath(), JSON.stringify([...this.vorgemerkt(), ...ergebnisse]), "utf8");
    } catch (err) {
      console.warn("[radar-alerts] vormerken:", err);
    }
  }

  // "warn", nicht "info": Radar-Treffer sind bewusst aktivierte Meldungen — der
  // Telegram-Kanal filtert per Default alles unter "warn" weg, und genau dort
  // sollen sie ankommen.
  private melde(m: { companyName: string; headline: string; rationale: string; sourceRef: string }): void {
    const alert = this.deps.alerts.add({ tenantId: null, companyId: "", kind: "radar-match", severity: "warn", ...m });
    if (!alert) return;
    try {
      this.deps.notify(alert);
    } catch {
      /* best-effort */
    }
  }

  private meldeEinzeln(h: MatchResultRow): void {
    this.melde({
      companyName: h.name,
      headline: `Radar: ${h.name} passt zu deinem ICP (Score ${h.score})`,
      rationale: `${h.begruendung} — Entscheiden unter Firmen → Radar.`,
      sourceRef: `radar:${h.discoveryId}`,
    });
  }

  private meldeGesammelt(treffer: MatchResultRow[]): void {
    const rest = treffer.length - SAMMEL_ZEILEN;
    this.melde({
      companyName: "",
      headline: `Radar: ${treffer.length} neue passende Firmen`,
      rationale: [
        "Diese Firmen passen zu deinem Idealkundenprofil:",
        "",
        ...treffer.slice(0, SAMMEL_ZEILEN).map((h) => `- ${h.name}${h.ort ? `, ${h.ort}` : ""} (${h.score} Punkte)`),
        ...(rest > 0 ? ["", `Dazu ${rest} weitere.`] : []),
        "",
        "Entscheiden unter Firmen → Radar.",
      ].join("\n"),
      sourceRef: `radar-sammlung:${createHash("sha1").update(treffer.map((h) => h.discoveryId).sort().join("|")).digest("hex").slice(0, 16)}`,
    });
  }

  /** Heisse Treffer aus einem Match-Lauf melden (Schwelle + Budget
   *  nach Plan-Politik; beste Scores zuerst). */
  emit(ergebnisse: MatchResultRow[]): EmitResult {
    // Letzter Riegel vor dem Versand. Im Worker-Modus soll ausser der
    // Registerverarbeitung nichts nach aussen gehen; am 2026-09-18 kamen
    // ueber diesen Weg noch Radar-Treffer per Telegram an, weil ein vor dem
    // Einschalten begonnener Profil-Lauf weiterlief und nachgelagert das
    // Matching anstiess. Der Treffer geht nicht verloren: er ist weiterhin
    // faellig und wird nach dem Ausschalten gemeldet.
    if (arbeitAbbrechen()) return { neu: 0, bereitsGemeldet: 0 };
    const vorher = this.vorgemerkt();
    const alle = vorher.length > 0 ? [...vorher, ...ergebnisse] : ergebnisse;
    if (vorher.length > 0) rmSync(this.vormerkPath(), { force: true });
    try { this.deps.onMatch?.(alle); } catch (err) { console.warn("[radar-alerts] onMatch:", err); }
    const policy = this.deps.getPolicy?.() ?? policyForTier(null);
    // Radar-Suche und Profil-Worker teilen sich ein Bewertungsergebnis (runMatch): nur einmal melden.
    if (vorher.length === 0 && this.erledigt.has(ergebnisse)) return { neu: 0, bereitsGemeldet: 0 };
    this.erledigt.add(ergebnisse);
    const alerted = this.getAlerted();
    const hot = alle.filter((r) => r.score >= policy.threshold);
    const bereitsGemeldet = hot.filter((r) => alerted.has(r.discoveryId)).length;
    const frisch = hot.filter((r) => !alerted.has(r.discoveryId)).sort((a, b) => b.score - a.score);
    // Mit Budget (kostenloser Plan) nur die besten, der Rest gilt nicht als gemeldet.
    const treffer = policy.budget ? frisch.slice(0, Math.min(policy.maxPerEmit, this.budgetRoom(policy))) : frisch;
    if (treffer.length > SAMMELN_AB) this.meldeGesammelt(treffer);
    else for (const h of treffer) this.meldeEinzeln(h);
    for (const h of treffer) alerted.add(h.discoveryId);
    // Ereignisse fuer Workflows bleiben je Lauf begrenzt: Jedes startet einen eigenen Lauf.
    const neu = treffer.slice(0, policy.maxPerEmit);
    if (neu.length > 0) {
      if (policy.budget) {
        const st = this.loadBudget();
        st.count += treffer.length;
        this.persistBudget();
      }
      this.persist();
      this.deps.onAlertsChanged();
      try {
        this.deps.onNeueHeisse?.(neu);
      } catch {
        /* best-effort */
      }
    }
    return { neu: treffer.length, bereitsGemeldet };
  }
}

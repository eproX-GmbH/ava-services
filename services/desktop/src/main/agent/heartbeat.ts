import { EventEmitter } from "node:events";
import type { AlertsStore, AlertCreateInput } from "./alerts-store";
import * as relevanz from "../relevanz";
import { reihenfolge } from "../relevanz/reihenfolge";
import { alarmweg, wegBegruendung } from "../relevanz/alarmweg";
import * as sammlung from "../relevanz/sammlung";
import { JudgeProviderUnavailable } from "./alert-judge";
import type { HeartbeatUrteile } from "./heartbeat-urteile";
import { bezugAusKandidat } from "../heute/bezug";
import type {
  Alert,
  AlertCandidateDecision,
  AlertDecisionOutcome,
  AlertTickInfo,
} from "../../shared/types";

// Heartbeat scheduler (Phase 8.f1).
//
// Runs every `intervalMs` (default 15 min, ±20 % jitter), pulls fresh
// "candidate" signals from the gateway, asks a per-tick judge whether
// each candidate is alert-worthy, and persists the survivors via the
// AlertsStore.
//
// 8.f1 ships the wiring with stub collaborators:
//   - `defaultStubCandidates()` returns a tiny demo list of plausible
//     candidates ONCE per process so a fresh-install user can see the
//     `/alerts` UI populate without a populated gateway. This goes away
//     in 8.f2 in favour of `GET /v1/alerts/candidates?since=…`.
//   - `defaultJudge()` is "always alert" — the LLM-driven judge with the
//     tight German prompt + yup-validated structured output lands in
//     8.f2.
//
// What is real in 8.f1:
//   - The interval / jitter / single-flight / sleep-wake catch-up logic
//     (so once we drop in real collaborators, the timing is already
//     solid).
//   - Append-only persistence with `sourceRef` dedup.
//   - The `triggerNow()` hook — both as a dev-affordance for the
//     forthcoming "Jetzt auslösen" button and as the easy seam tests
//     can call to drive the system without waiting on wall-clock time.
//
// Single-flight: while a tick is running, additional ticks are dropped
// (not queued). 15 min is the natural debounce window; if it stretches
// past that we'd rather skip than pile up.
//
// Sleep/wake: on wake, the next interval fires immediately (because the
// timer was paused). We DON'T fire one-per-missed-window — a single
// catch-up tick is the right amount. JavaScript's `setInterval` already
// behaves this way on macOS/Windows event loops, but we don't lean on
// it; `lastTickAt` is the source of truth.

/** Kandidatenarten, bei denen die Fluktuation der Leitung den Judge interessiert. */
const PERSONAL_ARTEN = new Set<string>(["contact-change", "profile-change", "linkedin-signal"]);

export interface HeartbeatCandidate {
  /** Maps onto `Alert.kind`; the same taxonomy. */
  kind: AlertCreateInput["kind"];
  companyId: string;
  companyName: string;
  /** Stable across runs — used as the dedup key. */
  sourceRef: string;
  /** ISO-8601 of the underlying event ("when did this happen?"). */
  occurredAt: string;
  /** Free-form payload for the judge to summarise. */
  payload: Record<string, unknown>;
  /** Pre-formatted one-liner, used by the stub judge in 8.f1. */
  summary: string;
}

export interface JudgeVerdict {
  worthAlerting: boolean;
  severity: AlertCreateInput["severity"];
  headline: string;
  rationale: string;
}

export type CandidateSource = (since: Date | null) => Promise<HeartbeatCandidate[]>;
export type Judge = (
  candidate: HeartbeatCandidate,
  now: Date,
) => Promise<JudgeVerdict>;

export interface HeartbeatOptions {
  store: AlertsStore;
  /** Polling cadence in ms; default 15 min. Set to 0 to disable the timer
   *  (callers can still drive ticks with `triggerNow`). */
  intervalMs?: number;
  /** Source of new candidates. Defaults to a one-shot demo source. */
  source?: CandidateSource;
  /** Judge that maps a candidate → alert-worthiness. Defaults to
   *  "always alert" — the real LLM judge lands in 8.f2. */
  judge?: Judge;
  /** Cap LLM calls per tick. Excess candidates roll over to the next tick
   *  as Rueckstand (seit 2026-11-02; vorher fiel der Rest weg, weil der
   *  naechste Takt nur das 15-Minuten-Fenster abfragt). Default 20. */
  maxPerTick?: number;
  /** Urteilsgedaechtnis: Fundstellen, zu denen schon ein Urteil gefallen
   *  ist (nicht meldenswert, gesammelt), laufen nach einem Neustart nicht
   *  erneut durch den Judge. Ohne Store gilt das Gedaechtnis nur je Takt. */
  urteile?: HeartbeatUrteile;
  /** Hook for telemetry / dev logging — fires on every tick boundary. */
  onTick?: (info: TickInfo) => void;
  /** Phase 8.t2 — fires AFTER the primary alert judge has run, with
   *  the same candidate set. Used by `WatchExecutor` to evaluate
   *  user-registered rubrics against fresh data without scheduling a
   *  separate timer. Errors here are logged but never abort the tick. */
  postCandidateHook?: (
    candidates: HeartbeatCandidate[],
    now: Date,
  ) => Promise<void>;
  /** BC5 — Firmen mit eigenem aktiven Buying Center: Positivliste im Alarmweg. */
  fokusFirmen?: () => Promise<Set<string>>;
  /** Firmenhistorie H4 — auffaellige Fluktuation der Leitung je Firma
   *  (Hinweissaetze), nur fuer Personal-Kandidaten an den Judge. */
  fluktuation?: (companyId: string) => Promise<string[]>;
  /** BC5 — Buying Center, die seit einem Monat unveraendert sind; einmal
   *  taeglich abgefragt, je Treffer eine Erinnerung. Der Aufruf gilt als
   *  "gefragt" — was zurueckkommt, wird gemeldet. */
  faelligeNachfragen?: (now: Date) => Promise<Array<{ buyingCenterId: string; companyId: string; companyName: string; tage: number }>>;
}

// `DecisionOutcome`, `CandidateDecision`, and `TickInfo` live in
// `src/shared/types.ts` (8.f3 transparency add-on) so the preload
// bridge and renderer can consume them. We re-export here as the
// names main-side modules use historically.
export type DecisionOutcome = AlertDecisionOutcome;
export type CandidateDecision = AlertCandidateDecision;
export type TickInfo = AlertTickInfo;

const DEFAULT_INTERVAL_MS = 15 * 60_000;
const JITTER = 0.2; // ±20 %
/** v0.1.160 — delay before the FIRST tick after `start()`. Short enough
 *  that the user sees activity within seconds of opening the app,
 *  long enough that the LLM provider + producers + AMQP have settled
 *  past their own cold-start. Without this, the next tick was 15 min
 *  out from app boot — users frequently restarted (OTAs etc.) and
 *  never saw a sweep before quitting. */
const INITIAL_TICK_DELAY_MS = 10_000;
/** Cap on the per-tick decision history kept in memory. ~10 ticks worth
 *  of context is plenty for the user to inspect why nothing came
 *  through; older ticks fall off. */
const MAX_HISTORY = 10;
/** Cap on rationale length stored in the decision log. The judge can
 *  return up to 500 chars; for the diagnostic surface a tighter cap
 *  keeps the IPC payload + UI lines reasonable. */
const RATIONALE_TRUNC = 280;

/** Fundstellen-Liste aus einem Kandidaten-Payload: nur http(s)-URLs, ohne Doppelte, max. 10. */
export function quellenAusPayload(payload: Record<string, unknown> | undefined): Array<{ url: string; titel: string }> {
  const roh = payload?.quellen;
  if (!Array.isArray(roh)) return [];
  const out: Array<{ url: string; titel: string }> = [];
  const gesehen = new Set<string>();
  for (const q of roh) {
    if (!q || typeof q !== "object") continue;
    const url = (q as { url?: unknown }).url;
    const titel = (q as { titel?: unknown }).titel;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || gesehen.has(url)) continue;
    gesehen.add(url);
    out.push({ url, titel: typeof titel === "string" && titel.trim() ? titel.trim().slice(0, 120) : "Quelle" });
    if (out.length >= 10) break;
  }
  return out;
}

export class Heartbeat extends EventEmitter {
  private readonly store: AlertsStore;
  private intervalMs: number;
  private readonly source: CandidateSource;
  private readonly judge: Judge;
  private readonly maxPerTick: number;
  private readonly urteile: HeartbeatUrteile | null;
  /** Fundstellen, die geholt, aber noch nicht beurteilt wurden (ueber
   *  maxPerTick hinaus oder weil kein Modell bereit war). Werden in den
   *  Folgetakten vor den neuen Fundstellen abgearbeitet; neue Fundstellen
   *  mit derselben Kennung ersetzen sie nicht, sondern fallen zusammen. */
  private rueckstand: HeartbeatCandidate[] = [];
  private readonly onTick?: (info: TickInfo) => void;
  private readonly fokusFirmen?: () => Promise<Set<string>>;
  private readonly fluktuation?: (companyId: string) => Promise<string[]>;
  private readonly faelligeNachfragen?: HeartbeatOptions["faelligeNachfragen"];
  /** Datum (JJJJ-MM-TT) der letzten Nachfrage-Pruefung — einmal am Tag reicht. */
  private nachfrageGeprueftAm: string | null = null;
  private readonly postCandidateHook:
    | ((candidates: HeartbeatCandidate[], now: Date) => Promise<void>)
    | null;
  private timer: NodeJS.Timeout | null = null;
  private inflight = false;
  private lastTickAt: Date | null = null;
  private stopped = false;
  /** v0.1.160 — wallclock at which the currently-scheduled timer is set
   *  to fire. Exposed via getStatus() so the UI can render
   *  "nächster Sweep planmäßig HH:MM" even when no history exists yet
   *  (e.g. immediately after app start, before the first tick). null
   *  while paused (intervalMs=0) or stopped. */
  private nextScheduledAt: Date | null = null;
  /** Most-recent ticks with full per-candidate decisions, newest first.
   *  Capped at MAX_HISTORY so a long-running session doesn't grow this
   *  array unbounded. Lives in memory only — restart-loss is fine
   *  because this is purely a diagnostic surface. */
  private history: TickInfo[] = [];

  constructor(options: HeartbeatOptions) {
    super();
    this.store = options.store;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.source = options.source ?? defaultStubSource();
    this.judge = options.judge ?? defaultStubJudge;
    this.maxPerTick = options.maxPerTick ?? 20;
    this.urteile = options.urteile ?? null;
    this.postCandidateHook = options.postCandidateHook ?? null;
    this.fokusFirmen = options.fokusFirmen;
    this.fluktuation = options.fluktuation;
    this.faelligeNachfragen = options.faelligeNachfragen;
    this.onTick = options.onTick;
  }

  /** Begin the periodic loop. Idempotent.
   *  v0.1.160: fires an initial tick after INITIAL_TICK_DELAY_MS
   *  (10 s) instead of waiting a full interval. Without this, a user
   *  who restarts AVA never sees a sweep before quitting again. */
  start(): void {
    this.stopped = false;
    if (this.timer || this.intervalMs === 0) return;
    this.scheduleInitialTick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextScheduledAt = null;
  }

  /**
   * Swap the cadence at runtime. Cancels any in-flight timer and
   * reschedules with the new interval. Pass `0` to pause the timer
   * (manual `triggerNow()` still works).
   */
  setIntervalMs(intervalMs: number): void {
    this.intervalMs = intervalMs;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextScheduledAt = null;
    if (!this.stopped && intervalMs > 0) this.scheduleNext();
  }

  /**
   * Force a tick now, regardless of cadence. Returns the tick info for
   * UI ("17 Kandidaten · 3 neue Meldungen"). If a tick is already in
   * flight, waits for it instead of doubling up.
   */
  async triggerNow(): Promise<TickInfo> {
    if (this.inflight) {
      // Wait for the current tick to finish — caller gets the in-flight
      // tick's outcome instead of a parallel race.
      return new Promise((resolve) => {
        this.once("tick", resolve);
      });
    }
    return this.runTick();
  }

  // ---- Internal -----------------------------------------------------------

  private scheduleNext(): void {
    if (this.stopped || this.intervalMs === 0) {
      this.nextScheduledAt = null;
      return;
    }
    const jitter = 1 + (Math.random() * 2 - 1) * JITTER;
    const delay = Math.max(1_000, Math.round(this.intervalMs * jitter));
    this.nextScheduledAt = new Date(Date.now() + delay);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.nextScheduledAt = null;
      void this.runTick().finally(() => this.scheduleNext());
    }, delay);
  }

  /** v0.1.160 — short-delay first tick so the UI shows activity within
   *  seconds of app start. After the initial tick lands, the normal
   *  cadence kicks in via `scheduleNext()` in the .finally below. */
  private scheduleInitialTick(): void {
    if (this.stopped || this.intervalMs === 0) {
      this.nextScheduledAt = null;
      return;
    }
    this.nextScheduledAt = new Date(Date.now() + INITIAL_TICK_DELAY_MS);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.nextScheduledAt = null;
      void this.runTick().finally(() => this.scheduleNext());
    }, INITIAL_TICK_DELAY_MS);
  }

  private async runTick(): Promise<TickInfo> {
    if (this.inflight) {
      const skipped: TickInfo = {
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        candidatesSeen: 0,
        beurteilt: 0,
        bereitsBeurteilt: 0,
        rueckstand: this.rueckstand.length,
        alertsCreated: 0,
        duplicates: 0,
        skipped: true,
        reason: "voriger Lauf läuft noch",
        decisions: [],
      };
      this.emit("tick", skipped);
      this.onTick?.(skipped);
      return skipped;
    }
    this.inflight = true;
    const startedAt = new Date();
    let candidatesSeen = 0;
    let beurteilt = 0;
    let bereitsBeurteilt = 0;
    let alertsCreated = 0;
    let duplicates = 0;
    const created: Alert[] = [];
    const decisions: CandidateDecision[] = [];
    let providerUnavailable = false;
    let candidatesForHook: HeartbeatCandidate[] = [];
    try {
      const roh = await this.source(this.lastTickAt);
      candidatesForHook = roh;
      candidatesSeen = roh.length;
      // Rueckstand (2026-11-02): Was im letzten Takt nicht mehr drankam,
      // steht vor den neuen Fundstellen an. Dieselbe Kennung zweimal (der
      // erste Takt nach einem Neustart holt das 30-Tage-Fenster erneut)
      // zaehlt einmal.
      const offen = new Map<string, HeartbeatCandidate>();
      for (const c of [...this.rueckstand, ...roh]) {
        if (!offen.has(c.sourceRef)) offen.set(c.sourceRef, c);
      }
      this.rueckstand = [];
      // Was schon entschieden ist, kostet keinen Platz im Takt: bereits
      // gemeldet (alerts.jsonl) oder bereits beurteilt (Urteilsgedaechtnis).
      const zuBeurteilen: HeartbeatCandidate[] = [];
      for (const c of offen.values()) {
        if (this.store.hasSourceRef(c.sourceRef)) {
          duplicates += 1;
          decisions.push(decisionFor(c, "duplicate", "Bereits gemeldet."));
          continue;
        }
        if (this.urteile?.hat(c.sourceRef)) {
          bereitsBeurteilt += 1;
          continue;
        }
        zuBeurteilen.push(c);
      }
      // Relevanz (docs/PLAN_RELEVANZ.md, 5.3): Der knappe Stoff ist die
      // Zahl der Urteile je Durchgang. Also erst sortieren, dann kappen;
      // der Rest wartet als Rueckstand auf den naechsten Takt. Jeder
      // vierte Platz gehoert Firmen mit hohem Gewicht und niedriger
      // Naehe, sonst wird AVA blind fuer alles, was noch niemand
      // angesehen hat.
      const candidates = await this.sortiereNachRelevanz(zuBeurteilen);
      // BC5: Fokuskunden einmal je Durchgang lesen; ohne Netz eine leere
      // Menge, und dann gilt der normale Weg.
      let fokus = new Set<string>();
      if (this.fokusFirmen && candidates.length > 0) {
        try { fokus = await this.fokusFirmen(); } catch { /* normaler Weg */ }
      }
      const jetzt = candidates.slice(0, this.maxPerTick);
      let rest = candidates.slice(this.maxPerTick);
      // Fluktuation je Firma einmal je Durchgang; nur fuer Personalthemen,
      // ohne Netz oder Route einfach ohne (Bewertung wie bisher).
      const fluktuationJeFirma = new Map<string, string[]>();
      const fluktuationFuer = async (c: HeartbeatCandidate): Promise<string[] | null> => {
        if (!this.fluktuation || !PERSONAL_ARTEN.has(c.kind) || !c.companyId) return null;
        if (!fluktuationJeFirma.has(c.companyId)) {
          let h: string[] = [];
          try { h = await this.fluktuation(c.companyId); } catch { /* ohne */ }
          fluktuationJeFirma.set(c.companyId, h);
        }
        const h = fluktuationJeFirma.get(c.companyId) ?? [];
        return h.length > 0 ? h : null;
      };
      for (let i = 0; i < jetzt.length; i++) {
        const c = jetzt[i]!;
        let verdict;
        try {
          // 2026-10-05: Naehe + Fokuskunde mit in die Bewertung geben,
          // damit der Judge "laufende Beziehung" von "kalte Firma"
          // unterscheiden kann. Der Kandidat selbst bleibt unveraendert.
          const mitBeziehung: HeartbeatCandidate = {
            ...c,
            payload: {
              ...c.payload,
              nutzerNaehe: this.rangImDurchgang.get(c.companyId) ?? null,
              fokuskunde: fokus.has(c.companyId),
              fluktuationLeitung: await fluktuationFuer(c),
            },
          };
          verdict = await this.judge(mitBeziehung, startedAt);
        } catch (err) {
          if (err instanceof JudgeProviderUnavailable) {
            // No LLM ready — abandon the rest of the tick rather than
            // burning the dedup slot for every queued candidate. Alles ab
            // hier wandert in den Rueckstand und kommt im naechsten Takt
            // dran, sobald ein Modell bereit ist.
            providerUnavailable = true;
            rest = [...jetzt.slice(i), ...rest];
            break;
          }
          // Non-recoverable judge failures (network blip, garbled
          // response, …) are recorded so the user can see *which*
          // candidate misbehaved instead of just a tick-level error.
          const message = err instanceof Error ? err.message : String(err);
          beurteilt += 1;
          decisions.push(decisionFor(c, "judge-error", `Fehler: ${message}`));
          continue;
        }
        beurteilt += 1;
        if (!verdict.worthAlerting) {
          this.urteile?.merken(c.sourceRef, "not-worth", startedAt);
          decisions.push(
            decisionFor(
              c,
              "not-worth",
              verdict.rationale || "Kein Grund vom Modell gemeldet.",
            ),
          );
          continue;
        }
        // Relevanz (Abschnitt 6): Der Wert unterdrueckt nichts — er stuft
        // hoch. Bei einer Firma, an der der Nutzer gerade arbeitet, wiegt
        // dieselbe Beobachtung schwerer. Gesammelt wird nur Rauschen aus
        // Feed und Website-Ueberwachung bei ruhenden Firmen, und auch das
        // wird nicht weggeworfen.
        const rang = this.rangImDurchgang.get(c.companyId) ?? null;
        const einstufung = alarmweg({ rang, severity: verdict.severity, kind: c.kind, fokus: fokus.has(c.companyId) });
        if (einstufung.weg === "sammeln") {
          sammlung.sammle({
            companyId: c.companyId,
            companyName: c.companyName,
            kind: c.kind,
            severity: einstufung.severity,
            headline: verdict.headline,
            sourceRef: c.sourceRef,
            occurredAt: c.occurredAt,
          });
          this.urteile?.merken(c.sourceRef, "gesammelt", startedAt);
          decisions.push(
            decisionFor(c, "gesammelt", wegBegruendung(einstufung, rang) || verdict.rationale),
          );
          continue;
        }
        const row = this.store.add({
          tenantId: null,
          companyId: c.companyId,
          companyName: c.companyName,
          kind: c.kind,
          severity: einstufung.severity,
          headline: verdict.headline,
          // Die Hochstufung gehoert in die Begruendung: Sonst steht da eine
          // dringende Meldung, deren Text nach einer Nebensaechlichkeit
          // klingt, und niemand versteht, warum sie nachts kam.
          rationale: einstufung.hochgestuft
            ? `${verdict.rationale} ${wegBegruendung(einstufung, rang)}`.trim()
            : verdict.rationale,
          sourceRef: c.sourceRef,
          // v0.1.369 — externe Quell-URL durchreichen (z. B. der
          // LinkedIn-Permalink aus dem Kandidaten-Payload), damit die
          // Meldung „Beitrag öffnen" verlinken kann — wichtig für Firmen
          // ohne interne Detailseite.
          url:
            typeof c.payload?.permalink === "string"
              ? (c.payload.permalink as string)
              : typeof c.payload?.url === "string"
                ? (c.payload.url as string)
                : null,
          // Fundstellen aus dem Kandidaten (Gateway-Neuheiten): nur http(s), dedupliziert.
          quellen: quellenAusPayload(c.payload),
          // Heute-Liste: wen das Signal meint (neu, Rollenwechsel, gegangen).
          bezug: bezugAusKandidat(c.payload ?? {}),
        });
        if (row) {
          alertsCreated += 1;
          created.push(row);
          decisions.push({
            ...decisionFor(c, "alerted", verdict.rationale),
            severity: einstufung.severity,
          });
        } else {
          // Add returned null because of a sourceRef collision detected
          // *after* the cache check (race-y at worst, but worth surfacing
          // separately from a clean "duplicate" outcome).
          duplicates += 1;
          decisions.push(
            decisionFor(c, "duplicate", "Bereits in alerts.jsonl vorhanden."),
          );
        }
      }
      this.rueckstand = rest;
    } catch (err) {
      console.warn("[heartbeat] tick failed:", err);
    } finally {
      this.inflight = false;
      // On provider-unavailable we DON'T advance lastTickAt — next tick
      // re-asks the source for the same window so nothing gets lost.
      if (!providerUnavailable) this.lastTickAt = startedAt;
    }

    // Relevanz (docs/PLAN_RELEVANZ.md, 6): Was zu lauwarmen Firmen
    // gesammelt wurde, geht einmal taeglich als EINE Meldung raus. Der
    // Unterschied zum Wegwerfen ist der ganze Punkt: Wer eine Firma
    // lauwarm hat, will nicht bei jedem Fund aufschrecken, aber am Abend
    // sehen, dass es ihn gab.
    //
    // Bewusst hier und nicht in einem eigenen Zeitgeber: Der Heartbeat
    // laeuft ohnehin alle 15 Minuten, und ein zweiter Wecker waere eine
    // weitere Stelle, die nach einem Ruhezustand nachholen muesste.
    try {
      if (sammlung.faelligkeit(startedAt)) {
        const z = sammlung.zusammenfassen(startedAt);
        if (z) {
          const row = this.store.add({
            tenantId: null,
            companyId: "",
            companyName: "",
            kind: "reminder",
            severity: z.severity,
            headline: z.headline,
            rationale: z.rationale,
            sourceRef: z.sourceRef,
            url: null,
          });
          if (row) {
            alertsCreated += 1;
            created.push(row);
          }
        }
      }
    } catch (err) {
      // Eine misslungene Zusammenfassung darf den Durchgang nicht kippen;
      // die Sammlung bleibt dann bis morgen liegen.
      console.warn("[heartbeat] Tageszusammenfassung fehlgeschlagen:", err);
    }

    // BC5 (docs/PLAN_BUYING_CENTER.md, 9): Ein Buying Center veraltet nicht
    // leise. Ist eines seit einem Monat unveraendert, fragt AVA einmal nach
    // — als Erinnerung, nicht als Alarm. Einmal am Tag pruefen reicht; das
    // Gateway merkt sich, wann gefragt wurde.
    const heute = startedAt.toISOString().slice(0, 10);
    if (this.faelligeNachfragen && !providerUnavailable && this.nachfrageGeprueftAm !== heute) {
      this.nachfrageGeprueftAm = heute;
      try {
        for (const n of await this.faelligeNachfragen(startedAt)) {
          const firma = n.companyName || "dieser Firma";
          const row = this.store.add({
            tenantId: null,
            companyId: n.companyId,
            companyName: n.companyName,
            kind: "reminder",
            severity: "info",
            headline: `Stimmt dein Buying Center bei ${firma} noch? Seit ${n.tage} Tagen unveraendert.`,
            rationale:
              "Ein Buying Center ist eine Hypothese und veraltet: Personen wechseln, Einstellungen aendern sich, " +
              "Kontakte schlafen ein. Sag im Chat, was sich getan hat — oder dass alles stimmt.",
            sourceRef: `buying-center:nachfrage:${n.buyingCenterId}:${heute.slice(0, 7)}`,
            url: null,
          });
          if (row) {
            alertsCreated += 1;
            created.push(row);
          }
        }
      } catch (err) {
        // Naechster Tag, naechster Versuch — das Gateway hat nichts vermerkt,
        // wenn der Aufruf selbst scheiterte.
        this.nachfrageGeprueftAm = null;
        console.warn("[heartbeat] Buying-Center-Nachfrage fehlgeschlagen:", err);
      }
    }

    // 8.t2 — post-candidate hook (WatchExecutor). Runs AFTER the
    // primary alert judge so any alerts the judge created are already
    // in the store; the watch executor's own dedup uses
    // `watch:{id}:{sourceRef}` keys which won't collide with the
    // judge's. Errors here are swallowed — they shouldn't abort the
    // tick info / event emission below.
    if (
      this.postCandidateHook &&
      !providerUnavailable &&
      candidatesForHook.length > 0
    ) {
      try {
        await this.postCandidateHook(candidatesForHook, startedAt);
      } catch (err) {
        console.warn("[heartbeat] postCandidateHook failed:", err);
      }
    }
    const info: TickInfo = {
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      candidatesSeen,
      beurteilt,
      bereitsBeurteilt,
      rueckstand: this.rueckstand.length,
      alertsCreated,
      duplicates,
      skipped: providerUnavailable,
      ...(providerUnavailable
        ? { reason: "kein Sprachmodell bereit" }
        : {}),
      decisions,
    };
    this.history.unshift(info);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }
    if (created.length > 0) this.emit("alerts", created);
    this.emit("tick", info);
    this.onTick?.(info);
    return info;
  }

  /**
   * Kandidaten in Arbeitsreihenfolge bringen (docs/PLAN_RELEVANZ.md, 5.3).
   *
   * Faellt aus irgendeinem Grund kein Wert an — Funktion abgeschaltet, kein
   * Netz, noch nichts erfasst —, bleibt die bisherige Reihenfolge. Die
   * Priorisierung ist eine Verbesserung, keine Voraussetzung: Ein
   * Durchgang darf daran nicht scheitern.
   */
  /** Rang je Firma, gefuellt beim Sortieren, gelesen beim Alarmweg. */
  private readonly rangImDurchgang = new Map<string, number>();

  private async sortiereNachRelevanz(
    kandidaten: HeartbeatCandidate[],
  ): Promise<HeartbeatCandidate[]> {
    if (kandidaten.length < 2) return kandidaten;
    try {
      const ids = Array.from(new Set(kandidaten.map((c) => c.companyId).filter(Boolean)));
      if (ids.length === 0) return kandidaten;
      const werte = await relevanz.werte("firma", ids);
      // Fuer den Alarmweg weiter oben merken: Der Rang entscheidet, ob eine
      // Meldung sofort kommt oder in die Tageszusammenfassung geht.
      this.rangImDurchgang.clear();
      for (const [id, w] of werte) this.rangImDurchgang.set(id, w.rang);
      if (werte.size === 0) return kandidaten;
      return reihenfolge(
        kandidaten,
        (c) => {
          const w = werte.get(c.companyId);
          return w ? { rang: w.rang, naehe: w.naehe, gewicht: w.gewicht } : undefined;
        },
        (c) => {
          const w = werte.get(c.companyId);
          if (!w?.letztesSignal) return null;
          return (Date.now() - new Date(w.letztesSignal).getTime()) / 86_400_000;
        },
      );
    } catch {
      return kandidaten;
    }
  }

  /**
   * Most-recent ticks (newest first), capped at MAX_HISTORY. Used by
   * the Settings → Meldungen panel to show recent transparency rows
   * without forcing the user to manually trigger a tick to see why
   * nothing came through.
   */
  getRecentTicks(): TickInfo[] {
    return this.history.slice();
  }

  /** v0.1.160 — scheduling snapshot for the Settings panel. Lets the
   *  UI render "nächster Sweep planmäßig 14:32 · Sweep läuft alle 15 min"
   *  even when the history is empty (fresh app boot before the first
   *  tick has fired). Restart-loss of history is intentional; this
   *  status restores enough context for the user to know the scheduler
   *  IS running. */
  getStatus(): {
    running: boolean;
    intervalMs: number;
    nextScheduledAt: string | null;
    lastTickAt: string | null;
    inflight: boolean;
    historyCount: number;
    /** Fundstellen, die auf den naechsten Takt warten. */
    rueckstand: number;
  } {
    return {
      running: !this.stopped && this.intervalMs > 0,
      intervalMs: this.intervalMs,
      nextScheduledAt: this.nextScheduledAt
        ? this.nextScheduledAt.toISOString()
        : null,
      lastTickAt: this.lastTickAt ? this.lastTickAt.toISOString() : null,
      inflight: this.inflight,
      historyCount: this.history.length,
      rueckstand: this.rueckstand.length,
    };
  }
}

function decisionFor(
  c: HeartbeatCandidate,
  outcome: DecisionOutcome,
  rationale: string,
): CandidateDecision {
  const trimmed = rationale.trim();
  return {
    kind: c.kind,
    companyId: c.companyId,
    companyName: c.companyName,
    sourceRef: c.sourceRef,
    occurredAt: c.occurredAt,
    summary: c.summary,
    outcome,
    rationale:
      trimmed.length > RATIONALE_TRUNC
        ? trimmed.slice(0, RATIONALE_TRUNC - 1) + "…"
        : trimmed,
  };
}

// ---- Stubs (8.f1) ----------------------------------------------------------
//
// Ohne eingespeiste Quelle gibt es keine Kandidaten. Die frueheren
// Demo-Kandidaten (erfundene Meldungen) sind seit 2026-11-08 entfernt.

function defaultStubSource(): CandidateSource {
  return async () => [];
}

const defaultStubJudge: Judge = async (candidate) => {
  // 8.f1 placeholder: every demo candidate is alert-worthy, with a
  // severity heuristic just plausible enough to exercise the
  // info / warn / urgent rendering paths.
  const severity: AlertCreateInput["severity"] =
    candidate.kind === "financial-delta"
      ? "warn"
      : candidate.kind === "evaluation-flag"
        ? "urgent"
        : "info";
  return {
    worthAlerting: true,
    severity,
    headline: candidate.summary.slice(0, 120),
    rationale:
      "(Demo-Eintrag, der echte LLM-Judge mit deutschem Prompt landet in 8.f2.)",
  };
};

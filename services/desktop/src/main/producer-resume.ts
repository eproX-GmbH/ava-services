// Resume sweep for stuck producer stages on app start.
//
// Problem: when the desktop app exits mid-pipeline (crash, update, user
// closes the window) any (transactionId, companyId, stage) cell that was
// in `pending` or `in_progress` never restarts on the next launch. The
// renderer renders a yellow status dot forever because no AMQP trigger
// event is ever republished.
//
// Fix: after the producer supervisors are healthy and AMQP creds are
// fetched, walk recent transactions, find every stage cell stuck in
// pending / in_progress, and POST the same `/retry` endpoint the agent's
// `retry_stage` tool and the freshness-scheduler call. The endpoint is
// idempotent — the persist-bus tier-gate protects against bad writes —
// so re-running a stage from the beginning is safe even if it was
// partway done.

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { GatewayClient } from "./agent/gateway-client";

/**
 * Stages we will resume. Mirrors `RetryStage` in the gateway's schemas
 * (`services/db-gateway/src/routes/v1/schemas.ts`). `masterData` is
 * derived from downstream presence (see pipeline route) — it's never
 * directly retryable, so we omit it.
 */
const RESUMABLE_STAGES = [
  "structuredContent",
  "companyPublication",
  "website",
  "companyProfile",
  "companyContact",
  "companyEmail",
  // companyEvaluation bewusst NICHT (2026-10-05): abgeleitete Stufe, ein
  // Nachstoss erzeugt nur "laeuft" ohne Abschluss (siehe freshness-scheduler).
] as const;

type Stage = (typeof RESUMABLE_STAGES)[number];

/**
 * Kurzweg-Vorgaenge: Vorgaenge, in denen je Firma nur das Handelsregister gelesen wird
 * (stuendliche Nachholung der Gesellschafterlisten, Listen der Holdings, Beteiligungsnetz,
 * Lead-Pruefung der Kontaktstrecke). Dieselben Kennungen wie im Gateway
 * (services/db-gateway/src/lib/kurzweg-vorgang.ts).
 *
 * Befund 2026-12-15 (Umsetzungskatalog 2026-12-13, B14): Die Pipeline-Ansicht zeigte dort die
 * uebrigen Stufen als "wartet", dieser Durchlauf hielt sie fuer haengengeblieben und stiess sie
 * an. Ein Retry veroeffentlicht den vollen Ausloeser: Website, Profil, Kontakte, E-Mail und
 * Jahresabschluesse liefen fuer jede Firma, die die Nachholung angefasst hatte, bei jedem
 * App-Start und alle 15 Minuten. Solche Vorgaenge nimmt die Wiederaufnahme nicht mehr auf;
 * wiederholt wird dort ueber die Wege, die den Kurzweg kennen.
 */
const KURZWEG_VORGANG = /^(gesellschafterlisten|entscheider-kette|verflechtungen|vorpruefung|register-kurzabruf):/;
export function istKurzwegVorgang(transactionId: string): boolean {
  return KURZWEG_VORGANG.test(transactionId);
}

const STUCK_STATES = new Set(["pending", "in_progress"]);

/** v0.1.360 — Stage → Producer-Name (= kebab-case der Stage = das
 *  resources/producers/<name>/-Verzeichnis). Wird gebraucht, um den
 *  Producer zu RESTARTEN, der eine festhängende Stage besitzt. */
const STAGE_TO_PRODUCER: Record<Stage, string> = {
  structuredContent: "structured-content",
  companyPublication: "company-publication",
  website: "website",
  companyProfile: "company-profile",
  companyContact: "company-contact",
  companyEmail: "company-email",
};

/**
 * Welche Stufe muss abgeschlossen sein, bevor diese ueberhaupt einen Auftrag bekommt? Eine
 * wartende Website-Stufe ist kein Fehler, solange das Register derselben Firma noch aussteht:
 * Den Ausloeser sendet erst das Register.
 */
const VORGAENGER: Partial<Record<Stage, Stage>> = {
  website: "structuredContent",
  companyProfile: "website",
  companyContact: "website",
  companyEmail: "companyContact",
};
const ENDZUSTAENDE = new Set(["completed", "failed", "skipped"]);

/** Sanity bound: ignore transactions older than this. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Don't double-launch a row that just started transitioning. */
const RECENT_UPDATE_GUARD_MS = 60 * 1000;
/**
 * v0.1.360 — Eine Stage, die SO lange in `in_progress` festhängt, gilt als
 * "verklemmter Producer" (lebt, konsumiert aber kein AMQP mehr / Compute
 * eingefroren). Re-Dispatch allein hilft dann nicht — der Producer muss
 * neu gestartet werden, damit ein frischer AMQP-Consumer das (re-published)
 * Event abholt. Großzügig bemessen, damit ein langsamer, aber echt
 * arbeitender Producer (großer LLM-Call) nicht abgewürgt wird.
 */
const STALE_IN_PROGRESS_RESTART_MS = 15 * 60 * 1000;
/**
 * 2026-10-03 (docs/PLAN_HINTERGRUNDAUFGABEN.md, Stufe 2): Ein laufender
 * Schritt sendet alle 5 Minuten ein Lebenszeichen. Neu angestossen wird er
 * nur, wenn er 15 Minuten (drei verpasste Lebenszeichen) still war, und
 * hoechstens MAX_AUTO_NEUSTARTS-mal. Vorher stiess der Sweep jeden Schritt
 * an, der aelter als 60 s war; das setzte die Uhr des Gateway-Zeitwaechters
 * jedes Mal zurueck, und eine Firma lief endlos ohne Fehler (Patrick,
 * 03.10.: alle 15 Minuten Neustart, eine Stunde lang).
 */
const MAX_AUTO_NEUSTARTS = 2;
/**
 * Warten ist kein Haengen (Befund 2026-12-31, PM-2026-0117: Import mit 30 Firmen).
 *
 * Ein Dienst arbeitet eine Firma nach der anderen ab; die uebrigen Auftraege liegen in seiner
 * Warteschlange beim Broker (bis zu sechs Stunden, auch ueber einen Neustart der App). Bis
 * v0.1.1030 galt jeder wartende Schritt nach 60 Sekunden als haengend: Sieben Minuten nach dem
 * Import startete dieser Durchlauf zwei Dienste neu und stiess 209 Schritte doppelt an, alle
 * 15 Minuten wieder. Jede Firma lief dadurch mehrfach, und wartende Schritte endeten als
 * "Zeitueberschreitung".
 *
 * Neu angestossen wird jetzt nur, wenn der zustaendige Dienst laeuft und nachweislich nichts mehr
 * tut (`producerRuhig`), kein Schritt dieser Stufe ein frisches Lebenszeichen hat und die Stufe
 * davor abgeschlossen ist. Erst dann ist der Auftrag wirklich verloren gegangen.
 */
export const RUHIG_NACH_MS = 10 * 60 * 1000;
/** So lange nach seinem Start gilt ein Dienst nie als ruhig: Er holt erst seine Auftraege ab. */
export const ANLAUF_MS = 5 * 60 * 1000;

/**
 * Zeilen, die ein Dienst auch ohne Auftrag schreibt (Start, Verbindung zum Broker, Beenden).
 * Alles andere entsteht nur bei der Arbeit an einer Firma.
 */
const LEERLAUF_ZEILE =
  /Application running at|Create new client for|Bound queue|\] subscribed|gebunden an|\[di\]|ChromeDriver \S+ matches|\[AMQP\]|AMQP getrennt|SIGTERM|Port \d+: (erreichbar|gesperrt)|\[gateway-token\]/i;

/** Zeigt diese Ausgabe eines Dienstes, dass er gerade an einem Auftrag arbeitet? */
export function zeigtArbeit(ausgabe: string): boolean {
  return ausgabe.split("\n").some((z) => z.trim().length > 0 && !LEERLAUF_ZEILE.test(z));
}

/** Laeuft der Dienst und tut er seit einer Weile nichts mehr? Laeuft er nicht, ist die Antwort nein. */
export function istRuhig(p: { bereit: boolean; bereitSeit: number | null; letzteArbeit: number | null }, jetzt: number = Date.now()): boolean {
  if (!p.bereit || p.bereitSeit === null) return false;
  if (jetzt - p.bereitSeit < ANLAUF_MS) return false;
  return jetzt - Math.max(p.letzteArbeit ?? 0, p.bereitSeit) >= RUHIG_NACH_MS;
}

/** Zaehler je (Transaktion, Firma, Schritt); optional auf Platte. */
export class NeustartZaehler {
  private werte = new Map<string, number>();
  constructor(private readonly datei?: string) {
    if (!datei) return;
    try {
      const roh = JSON.parse(readFileSync(datei, "utf8")) as Record<string, number>;
      for (const [k, v] of Object.entries(roh)) if (typeof v === "number") this.werte.set(k, v);
    } catch {
      /* neu */
    }
  }
  anzahl(k: string): number {
    return this.werte.get(k) ?? 0;
  }
  erhoehen(k: string): void {
    this.werte.set(k, this.anzahl(k) + 1);
    // Auf 2.000 Eintraege begrenzen, aelteste zuerst raus.
    while (this.werte.size > 2000) {
      const erster = this.werte.keys().next().value;
      if (erster === undefined) break;
      this.werte.delete(erster);
    }
    if (this.datei) {
      try {
        writeFileSync(this.datei, JSON.stringify(Object.fromEntries(this.werte)));
      } catch {
        /* nur Komfort */
      }
    }
  }
}
/** Pull a generous window of recent transactions to scan. */
const TRANSACTIONS_PAGE_SIZE = 50;
/** Inter-call pacing so we don't hammer the gateway on a big sweep. */
const RETRY_SPACING_MS = 200;

interface TxRow {
  id?: string;
  transactionId?: string;
  createdAt?: string;
}

interface PipelineCell {
  state?: string;
  updatedAt?: string | null;
}

interface PipelineRow {
  companyId?: string;
  cells?: Partial<Record<Stage | "masterData", PipelineCell>>;
}

interface PipelineResp {
  rows?: PipelineRow[];
}

export interface ResumeStuckStagesDeps {
  gateway: GatewayClient;
  /** Optional logger; defaults to console. */
  logger?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; debug?: (...a: unknown[]) => void };
  /**
   * v0.1.360 — Restartet den lokalen Producer-Subprozess mit diesem Namen
   * (stop+start). Wird aufgerufen, wenn eine Stage zu lange in
   * `in_progress` festhängt (verklemmter Producer). Ohne Restart bringt
   * der Re-Dispatch nichts, weil ein wedged Producer das AMQP-Event nicht
   * konsumiert. Optional — beim Boot weggelassen (Producer starten dort
   * ohnehin frisch).
   */
  restartProducer?: (producerName: string) => Promise<void>;
  /** Begrenzung automatischer Neuanstoesse je Schritt (2026-10-03). */
  neustartZaehler?: NeustartZaehler;
  /**
   * Tut dieser Dienst nachweislich nichts mehr (siehe `istRuhig`)? Nur dann werden seine offenen
   * Schritte neu angestossen; sonst warten sie in seiner Reihe.
   */
  producerRuhig: (producerName: string) => boolean;
}

export interface ResumeStuckStagesResult {
  transactionsScanned: number;
  resumed: number;
  failed: number;
  restartedProducers: string[];
  byStage: Partial<Record<Stage, number>>;
  /** Offene Schritte, deren Dienst noch arbeitet: bleiben in der Reihe. */
  wartend: number;
}

function pickTxId(t: TxRow): string | null {
  return t.id ?? t.transactionId ?? null;
}

function isStuck(cell: PipelineCell | undefined): boolean {
  if (!cell || typeof cell.state !== "string") return false;
  return STUCK_STATES.has(cell.state);
}

function isRecentlyUpdated(cell: PipelineCell, now: number): boolean {
  if (!cell.updatedAt) return false;
  const t = Date.parse(cell.updatedAt);
  if (Number.isNaN(t)) return false;
  return now - t < RECENT_UPDATE_GUARD_MS;
}

/**
 * Walk recent transactions, find stuck (pending / in_progress) stage cells,
 * and re-trigger them via `POST /v1/transactions/:tid/entities/:cid/retry`.
 * Best-effort: a single failure never blocks the rest of the sweep.
 */
export async function resumeStuckStages(
  deps: ResumeStuckStagesDeps,
): Promise<ResumeStuckStagesResult> {
  const log = deps.logger ?? {
    info: (...a: unknown[]) => console.log("[producer-resume]", ...a),
    warn: (...a: unknown[]) => console.warn("[producer-resume]", ...a),
    debug: (...a: unknown[]) => console.log("[producer-resume:debug]", ...a),
  };
  const result: ResumeStuckStagesResult = {
    transactionsScanned: 0,
    resumed: 0,
    failed: 0,
    restartedProducers: [],
    byStage: {},
    wartend: 0,
  };
  /** Producer, die eine zu-lange-in_progress-Stage besitzen → Restart. */
  const staleProducers = new Set<string>();

  // 1. List recent transactions. The gateway list endpoint sorts
  // newest-first and doesn't filter by status, so we pull a window
  // and filter client-side.
  let txList: { items?: TxRow[] };
  try {
    txList = await deps.gateway.request<{ items?: TxRow[] }>(
      "/v1/transactions",
      { query: { page: 1, pageSize: TRANSACTIONS_PAGE_SIZE } },
    );
  } catch (err) {
    log.warn(
      "transaction list fetch failed; skipping resume sweep:",
      err instanceof Error ? err.message : err,
    );
    return result;
  }

  const now = Date.now();
  const txs = (txList.items ?? []).filter((t) => {
    const id = pickTxId(t);
    if (!id) return false;
    if (!t.createdAt) return true; // no timestamp — be permissive
    const created = Date.parse(t.createdAt);
    if (Number.isNaN(created)) return true;
    return now - created <= MAX_AGE_MS;
  });

  if (txs.length === 0) {
    log.info("no recent transactions to scan");
    return result;
  }

  // 2. For each transaction, fetch the per-company × per-stage
  // pipeline matrix. The pipeline endpoint already inlines per-stage
  // state for every company in the transaction so we don't need a
  // second hop.
  interface ResumeJob {
    transactionId: string;
    companyId: string;
    stage: Stage;
    /** Schritt stand auf "laeuft" und schweigt seit mindestens 15 Minuten. */
    stehen: boolean;
  }
  const kandidaten: ResumeJob[] = [];
  /** Stufen mit mindestens einem frischen Lebenszeichen: Der Dienst arbeitet. */
  const lebendig = new Set<Stage>();

  for (const tx of txs) {
    const transactionId = pickTxId(tx);
    if (!transactionId) continue;
    if (istKurzwegVorgang(transactionId)) continue;
    let pipeline: PipelineResp;
    try {
      pipeline = await deps.gateway.request<PipelineResp>(
        `/v1/transactions/${encodeURIComponent(transactionId)}/pipeline`,
      );
    } catch (err) {
      log.warn(
        `pipeline fetch failed for ${transactionId}:`,
        err instanceof Error ? err.message : err,
      );
      continue;
    }
    result.transactionsScanned += 1;
    for (const row of pipeline.rows ?? []) {
      const companyId = row.companyId;
      if (!companyId || !row.cells) continue;
      for (const stage of RESUMABLE_STAGES) {
        const cell = row.cells[stage];
        if (!isStuck(cell)) continue;
        const zuletzt = cell?.updatedAt ? Date.parse(cell.updatedAt) : NaN;
        // Laufender Schritt mit Lebenszeichen innerhalb von 15 Min.: arbeitet,
        // nicht anfassen (sonst doppelter Lauf).
        if (cell?.state === "in_progress" && !Number.isNaN(zuletzt) && now - zuletzt < STALE_IN_PROGRESS_RESTART_MS) {
          lebendig.add(stage);
          continue;
        }
        // 60s guard: if the row is currently transitioning don't
        // double-launch it. Skipped naturally for `pending` cells
        // with no updatedAt.
        if (cell && isRecentlyUpdated(cell, now)) continue;
        // Die Stufe davor steht noch aus: Diese hat noch gar keinen Auftrag bekommen.
        const davor = VORGAENGER[stage];
        if (cell?.state === "pending" && davor && !ENDZUSTAENDE.has(row.cells[davor]?.state ?? "pending")) continue;
        kandidaten.push({ transactionId, companyId, stage, stehen: cell?.state === "in_progress" && !Number.isNaN(zuletzt) });
      }
    }
  }

  // Erst nach dem ganzen Durchgang entscheiden: Ein Lebenszeichen in einem anderen Vorgang zeigt,
  // dass der Dienst arbeitet und die uebrigen Auftraege nur in seiner Reihe stehen.
  const ruhig = new Map<Stage, boolean>();
  const darf = (stage: Stage): boolean => {
    let r = ruhig.get(stage);
    if (r === undefined) ruhig.set(stage, (r = !lebendig.has(stage) && deps.producerRuhig(STAGE_TO_PRODUCER[stage])));
    return r;
  };
  const jobs: ResumeJob[] = [];
  for (const k of kandidaten) {
    if (!darf(k.stage)) {
      result.wartend += 1;
      continue;
    }
    if (deps.neustartZaehler && deps.neustartZaehler.anzahl(`${k.transactionId}:${k.companyId}:${k.stage}`) >= MAX_AUTO_NEUSTARTS) {
      // Genug versucht: der Gateway-Zeitwaechter beendet den Schritt
      // mit Fehler, statt dass er endlos neu startet.
      continue;
    }
    // Steht der Schritt auf "laeuft" und tut der Dienst nichts mehr, ist er verklemmt (lebt,
    // konsumiert aber kein AMQP mehr): vor dem Neuanstoss neu starten, sonst holt niemand das
    // Ereignis ab (v0.1.360).
    if (k.stehen) staleProducers.add(STAGE_TO_PRODUCER[k.stage]);
    jobs.push(k);
  }

  if (jobs.length === 0) {
    log.info(
      `scanned ${result.transactionsScanned} transaction(s); no stuck stages to resume` +
        (result.wartend > 0 ? `, ${result.wartend} Schritt(e) warten in der Reihe` : ""),
    );
    return result;
  }

  // v0.1.360 — Verklemmte Producer ZUERST neu starten, BEVOR wir
  // re-dispatchen. Ein wedged Producer (lebt, konsumiert aber kein AMQP)
  // ignoriert sonst das re-published Event und die Stage bleibt ewig
  // `in_progress` (gemeldeter „Pipeline komplett eingefroren"-Bug). Ein
  // Neustart bringt einen frischen AMQP-Consumer hoch, der das gleich
  // folgende Retry-Event abholt.
  if (deps.restartProducer && staleProducers.size > 0) {
    for (const name of staleProducers) {
      try {
        await deps.restartProducer(name);
        result.restartedProducers.push(name);
        log.info(`restarted wedged producer '${name}' (stale in_progress stage)`);
      } catch (err) {
        log.warn(
          `restart of producer '${name}' failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  // 3. Dispatch retries sequentially with a small inter-call delay.
  // Body shape matches the freshness-scheduler defaultDispatch (and
  // the agent's retry_stage tool) — `{ stage }` plus a fresh
  // idempotency key so the gateway dedupe doesn't collapse this
  // sweep against any concurrent manual retry.
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (!job) continue;
    try {
      await deps.gateway.request(
        `/v1/transactions/${encodeURIComponent(job.transactionId)}/entities/${encodeURIComponent(job.companyId)}/retry`,
        {
          method: "POST",
          body: { stage: job.stage },
          idempotencyKey: randomUUID(),
        },
      );
      result.resumed += 1;
      result.byStage[job.stage] = (result.byStage[job.stage] ?? 0) + 1;
      deps.neustartZaehler?.erhoehen(`${job.transactionId}:${job.companyId}:${job.stage}`);
      log.debug?.(
        `resumed ${job.stage} for ${job.transactionId}/${job.companyId}`,
      );
    } catch (err) {
      result.failed += 1;
      log.warn(
        `retry POST failed for ${job.transactionId}/${job.companyId}/${job.stage}:`,
        err instanceof Error ? err.message : err,
      );
    }
    if (i < jobs.length - 1) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, RETRY_SPACING_MS),
      );
    }
  }

  log.info(
    `resume sweep complete: scanned ${result.transactionsScanned} tx, resumed ${result.resumed} stage(s), failed ${result.failed}; byStage=${JSON.stringify(result.byStage)}`,
  );
  return result;
}

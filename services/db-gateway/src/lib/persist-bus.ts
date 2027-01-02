// §8.v3 — gateway persist consolidation.
//
// After the §8.v3 pivot-2 (see AGENT_PLAN.md): every producer
// except `website` is localized. The cloud db-gateway is the
// single persist service for all five — it subscribes to each
// producer's `tenant.persist.<producer>.v1` event family and
// applies rows to MPG via raw SQL with last-write-wins
// (`ON CONFLICT DO UPDATE WHERE EXCLUDED.updatedAt > existing.updatedAt`).
//
// `website` is also localized as of §8.v3 — its valueserp call
// goes through the gateway proxy (/v1/proxy/valueserp) so the
// operator's API key stays server-side, and the upsert lands here
// like every other producer.
//
// Why this design:
//   - One service to deploy/operate instead of five fly producer apps.
//   - Already always-on (`min_machines_running = 1`) and already on
//     the bus for `transaction.progress` — adding more bindings is
//     near-free.
//   - Per-producer pg.Pool lives in this process; no prisma clients,
//     no generated code, no schema duplication. Migrations stay in
//     each producer's repo (run via `prisma migrate deploy` from CI).
//
// Idempotency: persist events carry `runId` (transactionId × subject)
// and `computedAt`. The SQL upsert's last-write-wins clause means
// duplicate deliveries are no-ops. Cutover-safe to run alongside the
// legacy fly persist-worker temporarily — both consumers can be bound
// to the same routing key (different queue names) and the second
// write detects a stale timestamp and skips.
//
// Schema knowledge: each handler hand-writes its INSERT/UPDATE
// statement against its producer's table. The first one
// (company-profile) mirrors the working SQL from
// company-profile/src/application/integration-events/v1/persist-worker.ts.
// The remaining four are stubbed until the schemas are surveyed in §8.v3.2.

import { RETRYABLE_ERROR_SQL_RE } from "./retry-policy";
import { websiteAusRadar } from "./radar-website";
import { vollstaendigeAdresse } from "./website-adresse";
import { AMQPClient, type CloudEvent } from "@ava/event";
import { busStarten, type StartOptionen } from "./persist-start";
import type pg from "pg";
import { z } from "zod";

// v0.1.106 — runtime schema for the keywords slice carried by the
// company-profile persist event. Gateway is zod-based across its
// route layer (see @hono/zod-openapi usage); the project's
// "yup preferred, zod fallback" rule applies here as zod (yup is
// not a current dep of services/db-gateway and we don't want to
// bolt one on for a single inline validator).
const companyProfileKeywordsSchema = z.object({
  keywords: z.array(z.string()),
});

import { loadEnv } from "./env";
import { logger } from "./logger";
import { PRODUCER_NAMES, type ProducerName } from "./db-urls";
import { getProducerPool, getGatewayPool } from "./producer-pools";
import { karriereBloecke, profilBloecke, stellenBloecke, suchbloeckeErsetzenLeise, themenBloecke } from "./suchblock";
import { laufAbschliessen, researchFeaturesAusSource } from "./research-lauf";
import {
  diffManagingDirectors,
  recordManagingDirectorChange,
  diffStammdaten,
  recordStammdatenAenderungen,
  type FeldAenderung,
  type ManagingDirectorDiff,
} from "./profile-changes";
import { registerAbgleich, registerQuelle, standErgaenzen } from "./register-abgleich";
import { QUELLE_BERICHTIGUNG, registerStandFelder, schreibeRegisterSnapshot, type RegisterStand } from "./register-verlauf";
import { istKeinePerson, personSchluessel, stammdatenEingangBereinigen } from "./stammdaten-vergleich";
import { amtWiderspricht, istRollenArt, rolleBereinigt, rollenArtAus, rollenArtPerson, rollenCodeBereinigt, rollenVerbinden, type RollenArt } from "./register-rolle";
import { registerRollenFuerSpiegel } from "./personen-regel";
import { transactionProgressBus } from "./event-bus";
import { schreibeKonzernAngaben, type KonzernAngabenEingang } from "./konzern-angaben";
import { featureEnabledForEventTenant } from "./policy-guard";
import { masterData } from "./register-jobs";
import { nachListe } from "./verflechtungen";
import { gesellschafterlisteUebernehmen, istFruehereListe } from "./gesellschafterliste-persist";
import { fruehereVermerken } from "./fruehere-listen";
import { recordUsage } from "./billing";
import { tierShouldWrite, type ModelTier } from "./tier";

// ---- Retry backoff schedule (v0.1.118) ------------------------------------
//
// Drives the heartbeat-driven auto-retry loop. The SQL in
// recordEntityProgress hard-codes these arrays inline (so the whole
// transition is one atomic UPDATE); these exported constants exist for:
//   - the producer-pools registry test
//   - operator visibility ("where do I tune the backoff?")
//   - the eventual /v1/retry-queue/pending endpoint if it wants to
//     compute "in N seconds" labels without re-querying the row
//
// Slow producers are the ones gated by an external scrape with strict
// rate limits or that already burn an LLM tier credit per attempt:
// structured-content (handelsregister.de), company-publication
// (bundesanzeiger), website (valueserp + LLM judge). One retry every 5
// minutes is the sane lower bound — anything tighter would risk a
// captcha-storm.
//
// Fast producers piggy-back on already-fetched data and have no
// external rate limit beyond the LLM provider's own throughput.
//
// To tune: edit these arrays AND the matching CASE expressions in the
// SQL UPSERT below (they have to agree because the SQL runs inside the
// gateway-bound DB, not the desktop). Tests assert the two stay in
// sync.
export const MAX_RETRY_ATTEMPTS = 5;

export const RETRY_BACKOFF_SECONDS = {
  slow: [300, 1800, 7200, 28800, 86400] as const,
  fast: [60, 300, 900, 3600, 14400] as const,
};
const SLOW_PRODUCERS: ReadonlySet<ProducerName> = new Set([
  "structured-content",
  "company-publication",
  "website",
]);
/** Seconds until the next retry for (producer, attemptIndex). attemptIndex
 *  is the 1-based count of failures (the first failure uses [0]). Clamped
 *  to the last entry once attempts >= MAX_RETRY_ATTEMPTS. */
export function backoffSecondsFor(
  producer: ProducerName,
  attemptIndex: number,
): number {
  const table = SLOW_PRODUCERS.has(producer)
    ? RETRY_BACKOFF_SECONDS.slow
    : RETRY_BACKOFF_SECONDS.fast;
  const idx = Math.min(Math.max(attemptIndex, 1), table.length) - 1;
  return table[idx];
}

/**
 * Side-effect of every persist event: record per-company processing
 * state in the gateway's audit DB. The chat agent's `import_status`
 * tool reads this back via `/v1/transactions/:id/entities`. See
 * §8.v3 entity-progress note in the schema.
 *
 * Best-effort. If the gateway's own DB is briefly unreachable we
 * still ack the persist event — losing one progress row beats
 * blocking the persist pipeline. The upstream consumer can re-fetch
 * the row state from a future event if it needs to.
 */
async function recordEntityProgress(
  producer: ProducerName,
  transactionId: string,
  companyId: string,
  state: "completed" | "failed" | "skipped",
  errorMessage: string | null,
  log: typeof logger,
): Promise<void> {
  if (!transactionId || !companyId) {
    log.debug(
      { producer, transactionId, companyId, state },
      "skipping entity-progress write (missing tx or company id)",
    );
    return;
  }
  const truncated = errorMessage ? errorMessage.slice(0, 500) : null;
  // Push the SSE progress event regardless of the DB write outcome —
  // the renderer's matrix update path doesn't depend on EntityProgress
  // having landed (the snapshot endpoint reads it on the next mount,
  // but the live patch is purely SSE-driven). Doing the publish first
  // keeps the user's UI responsive even if the audit DB is briefly
  // misbehaving.
  //
  // §8.v3 — producer compute-workers used to publish their own
  // `transaction.progress` events; the localized rewrites dropped that
  // wiring, so the gateway now derives the terminal-state progress
  // event from the persist arrival. `in_progress` is still emitted by
  // each producer at handler entry (so the matrix shows yellow during
  // long captcha-gated runs); this path covers the
  // `pending → completed/failed/skipped` transition.
  try {
    transactionProgressBus.publishLocal({
      transactionId,
      tenantId: "",
      service: producer,
      companyId,
      state,
      errorMessage: truncated ?? undefined,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    // Bus dispatch is in-process — should never throw — but if a
    // handler does, we don't want to block the audit write.
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "progress-bus dispatch failed",
    );
  }
  try {
    const pool = getGatewayPool();
    // v0.1.118 — atomic retry-counter transition.
    //
    // Doing the read-modify-write inside the SQL keeps two concurrent
    // persist events from racing on the attempts counter. The backoff
    // lookup is expressed as a pair of constant arrays indexed by the
    // *new* attempts value (clamped to [1..MAX_RETRY_ATTEMPTS]) so we
    // never need a second round trip to apply the correct delay.
    //
    // The outer last-write-wins guard (EXCLUDED.updatedAt > existing)
    // still applies — an out-of-order replay doesn't move the row
    // backwards.
    //
    // Backoff seconds (see RETRY_BACKOFF_SECONDS in this file):
    //   slow producers: 300, 1800, 7200, 28800, 86400
    //   fast producers:  60,  300,  900,  3600, 14400
    //
    // `giveUpAt` is set only when BOTH conditions hold after the
    // current failure: new attempts >= MAX_RETRY_ATTEMPTS (5), and
    // the run is older than 24 h. Either alone keeps the row
    // retry-eligible — that's what gives a one-off hiccup unlimited
    // retries within an hour, while a persistent failure eventually
    // stops consuming heartbeat slots.
    await pool.query(
      `INSERT INTO "EntityProgress"
         ("transactionId", "companyId", producer, state, "errorMessage",
          "updatedAt", "createdAt",
          "attempts", "firstFailureAt", "lastFailureAt",
          "nextRetryAt", "giveUpAt")
       VALUES (
         $1, $2, $3, $4, $5, NOW(), NOW(),
         CASE WHEN $4 = 'failed' THEN 1 ELSE 0 END,
         CASE WHEN $4 = 'failed' THEN NOW() ELSE NULL END,
         CASE WHEN $4 = 'failed' THEN NOW() ELSE NULL END,
         CASE WHEN $4 = 'failed' THEN
           NOW() + (
             (CASE WHEN $3 IN ('structured-content',
                               'company-publication',
                               'website')
                   THEN (ARRAY[300, 1800, 7200, 28800, 86400])[1]
                   ELSE (ARRAY[60, 300, 900, 3600, 14400])[1]
              END) * INTERVAL '1 second'
           )
           ELSE NULL END,
         CASE WHEN $4 = 'failed' AND NOT (COALESCE($5, '') ~* $6) THEN NOW() ELSE NULL END
       )
       ON CONFLICT ("transactionId", "companyId", producer) DO UPDATE
       SET state = EXCLUDED.state,
           "errorMessage" = EXCLUDED."errorMessage",
           "updatedAt" = EXCLUDED."updatedAt",
           "attempts" = CASE
             WHEN EXCLUDED.state = 'failed'
               THEN "EntityProgress"."attempts" + 1
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN 0
             ELSE "EntityProgress"."attempts"
           END,
           "firstFailureAt" = CASE
             WHEN EXCLUDED.state = 'failed'
               THEN COALESCE("EntityProgress"."firstFailureAt", NOW())
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."firstFailureAt"
           END,
           "lastFailureAt" = CASE
             WHEN EXCLUDED.state = 'failed' THEN NOW()
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."lastFailureAt"
           END,
           "nextRetryAt" = CASE
             WHEN EXCLUDED.state = 'failed' THEN NOW() + (
               (CASE WHEN $3 IN ('structured-content',
                                 'company-publication',
                                 'website')
                     THEN (ARRAY[300, 1800, 7200, 28800, 86400])[
                       LEAST("EntityProgress"."attempts" + 1, 5)]
                     ELSE (ARRAY[60, 300, 900, 3600, 14400])[
                       LEAST("EntityProgress"."attempts" + 1, 5)]
                END) * INTERVAL '1 second'
             )
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."nextRetryAt"
           END,
           "giveUpAt" = CASE
             WHEN EXCLUDED.state = 'failed'
               AND NOT (COALESCE(EXCLUDED."errorMessage", '') ~* $6)
               THEN NOW()
             WHEN EXCLUDED.state = 'failed'
               AND "EntityProgress"."attempts" + 1 >= 5
               AND COALESCE("EntityProgress"."firstFailureAt", NOW())
                   < NOW() - INTERVAL '24 hours'
               THEN NOW()
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."giveUpAt"
           END
       WHERE EXCLUDED."updatedAt" > "EntityProgress"."updatedAt"`,
      [transactionId, companyId, producer, state, truncated, RETRYABLE_ERROR_SQL_RE],
    );
  } catch (err) {
    // Don't propagate — best-effort.
    log.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        producer,
        transactionId,
        companyId,
      },
      "entity-progress write failed",
    );
  }
}

/** Persist-event payload contract — emitted by local compute-workers. */
export interface PersistEvent<TResult = unknown> {
  runId: string;
  tenantId: string;
  dispatchedAt: string;
  computedAt: string;
  result: TResult;
  /**
   * v0.1.62 — tier of the LLM that produced this write. Set on
   * LLM-driven stages (website, company-profile, company-contact);
   * omitted on Selenium-only stages.
   *
   * Optional during the F2-only rollout: producers without F3 wiring
   * still emit persist events without this field, and the persist-bus
   * gate treats them as "untiered" (any tiered write upgrades past).
   *
   * 1..4 = C..S — see /MODEL_TIERS.md.
   */
  llmTier?: ModelTier | null;
  /**
   * v0.1.65 — exact model id that produced this write
   * (e.g. "gpt-4o", "qwen2.5:7b", "claude-sonnet-4-6"). Companion to
   * `llmTier`: tier is the reliability bucket, model is the audit
   * trail surfaced to users + the agent. Optional for the same
   * reason as `llmTier` (legacy producers don't set it).
   */
  llmModel?: string | null;
}

type ApplyFn = (
  pool: pg.Pool,
  event: CloudEvent<PersistEvent<unknown>>,
  log: typeof logger,
) => Promise<void>;

interface ProducerBinding {
  producer: ProducerName;
  /** Topic-exchange routing key the queue binds on. */
  routingKey: string;
  /** Queue name. Distinct from any fly persist-worker queue so both
   *  can coexist during cutover (each queue gets its own copy from
   *  the topic exchange). */
  queue: string;
  apply: ApplyFn;
}

// ---- Tier-aware persist gate (v0.1.62 — F2) --------------------------------
//
// Runs BEFORE every apply* function. Reads ContentFreshness for
// (companyId, stage), compares the incoming event's `data.llmTier`
// against the existing tier + age, and decides write/skip via
// @ava/ai-provider#tierShouldWrite.
//
// Skip semantics: the apply function is NOT called. EntityProgress is
// recorded as `skipped` (instead of `completed`/`failed`) so the
// matrix shows the correct state. Caller still acks the AMQP message —
// nothing to retry, the existing data is canonical.
//
// Stages classified as LLM-tiered (their persists carry an llmTier in
// the payload): website, company-profile, company-contact. Non-LLM stages (structured-content,
// company-publication) pass null and the gate falls into pure
// time-based mode (30-day refresh).

/** Map producer name to whether the stage is LLM-tiered. Determines
 *  whether a missing `llmTier` is "non-LLM stage, time-based" or
 *  "untiered LLM producer (legacy)". For now: SERP-bearing producers
 *  (website, company-contact) AND profile/evaluation are LLM-tiered;
 *  Selenium-only stages are not. */
const STAGE_IS_LLM: Record<ProducerName, boolean> = {
  "structured-content": false,
  "company-publication": false,
  website: true,
  "company-profile": true,
  "company-contact": true,
};

/** Read the existing ContentFreshness row for (companyId, stage).
 *  Returns null when no row exists (treated as "fresh write" / age=Infinity). */
/** Lauf-ID ohne Batch-Suffix (":blocks:N"). */
function basisRunId(runId: string | null): string | null {
  return runId ? runId.replace(/:blocks:\d+$/, "") : null;
}

async function readFreshness(
  companyId: string,
  stage: ProducerName,
): Promise<{ tier: ModelTier | null; updatedAt: Date; runId: string | null } | null> {
  const res = await getGatewayPool().query<{
    llmTier: number | null;
    updatedAt: Date;
    runId: string | null;
  }>(
    `SELECT "llmTier", "updatedAt", "runId" FROM "ContentFreshness"
     WHERE "companyId" = $1 AND stage = $2`,
    [companyId, stage],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    tier: (row.llmTier as ModelTier | null) ?? null,
    updatedAt: row.updatedAt,
    runId: row.runId ?? null,
  };
}

/** Upsert the ContentFreshness row after a successful write.
 *  v0.1.65: also stamps `llmModel` so CompanyDetail + the agent
 *  context can surface "produced by gpt-4o on …". */
export async function recordFreshness(
  companyId: string,
  stage: ProducerName,
  llmTier: ModelTier | null,
  llmModel: string | null,
  runId: string | null,
): Promise<void> {
  await getGatewayPool().query(
    `INSERT INTO "ContentFreshness" ("companyId", stage, "llmTier", "llmModel", "runId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT ("companyId", stage) DO UPDATE SET
       "llmTier" = EXCLUDED."llmTier",
       "llmModel" = EXCLUDED."llmModel",
       "runId" = EXCLUDED."runId",
       "updatedAt" = NOW()`,
    [companyId, stage, llmTier, llmModel, runId],
  );
  // Register-Delta S7 — neuer structured-content-Lauf hebt die Veraltet-Markierung auf.
  if (stage === "structured-content") {
    await getGatewayPool()
      .query(`DELETE FROM "StructuredContentStale" WHERE "companyId" = $1`, [companyId])
      .catch(() => undefined);
  }
}

/**
 * Higher-order wrapper: take an existing applyFn and return a
 * gated version. The gate runs the freshness check first; if write
 * is allowed, runs the inner apply, then upserts ContentFreshness.
 * If write is denied, logs the reason + records a `skipped`
 * EntityProgress row.
 *
 * Each producer's binding now uses `withTierGate(stage, applyX)`
 * instead of `applyX` directly. Same signature so the rest of the
 * persist-bus plumbing is unchanged.
 */
// O3 — Organisationsvorgabe serverseitig: Persist-Ereignisse einer
// abgeschalteten Funktion werden verworfen (Matrix zeigt „uebersprungen").
// tenantId stammt aus AVA_TENANT_ID des Desktops (wirksamer Tenant);
// Alt-Clients ohne die Variable senden "pilot" → keine Vorgabe → erlaubt.
function withFeatureGate(stage: ProducerName, feature: string, inner: ApplyFn): ApplyFn {
  return async (pool, event, log) => {
    const data = event.data as PersistEvent<{ companyId?: string }> | undefined;
    const tenantId = data?.tenantId;
    const companyId = data?.result?.companyId ?? "";
    const transactionId = (event as { transaction?: string }).transaction ?? "";
    if (tenantId) {
      let erlaubt = true;
      try {
        erlaubt = await featureEnabledForEventTenant(getGatewayPool(), tenantId, feature);
      } catch (err) {
        log.warn({ stage, tenantId, err: err instanceof Error ? err.message : String(err) }, "feature-gate: lookup failed; applying");
      }
      if (!erlaubt) {
        log.info({ stage, tenantId, companyId, feature }, "feature-gate: persist verworfen (Organisationsvorgabe)");
        if (companyId) {
          await recordEntityProgress(stage, transactionId, companyId, "skipped", `feature_disabled:${feature}`, log);
        }
        return;
      }
    }
    return inner(pool, event, log);
  };
}

/**
 * Fehlertext der Website-Stufe ohne Treffer (Umsetzungskatalog 2026-12-13, B2). Zwei Faelle sind
 * vorlaeufig und laufen ueber die automatische Wiederholung (Muster RETRYABLE_ERROR_SQL_RE):
 *   - das Modell fuer das Urteil oder die hinterlegte Website war nicht erreichbar (kein echtes
 *     „keine Website“),
 *   - der Firmenradar kennt die Website (die Vorgabe greift beim naechsten Lauf).
 * Sonst bleibt es beim endgueltigen „Keine Unternehmenswebseite gefunden“.
 */
export async function websiteFehlerText(companyId: string, urteil: string | null): Promise<string> {
  // PM-2027-0136: Die Firma hat eine Website, sie antwortet nur gerade nicht.
  if (urteil && /^Hinterlegte Website .+ nicht erreichbar$/.test(urteil)) return `${urteil}, wird wiederholt`;
  if (urteil && /nicht erreichbar/i.test(urteil)) return "Website-Urteil: Modell nicht erreichbar, wird wiederholt";
  try {
    const radar = companyId ? await websiteAusRadar(getGatewayPool(), companyId, null) : null;
    if (radar) return `Keine Unternehmenswebseite gefunden, Firmenradar kennt ${radar.domain} (wird nachgeholt)`;
  } catch {
    /* Radar nicht lesbar: endgueltiger Text */
  }
  return "Keine Unternehmenswebseite gefunden";
}

/** Traegt ein Website-Persist eine gefundene Website (eigene Seite oder Google-Profil-URL)? */
export function websiteGefunden(event: unknown): boolean {
  const r = (event as { data?: { result?: { website?: { url?: string | null }; serp?: { url?: string | null } } } } | undefined)?.data?.result;
  return Boolean(r?.website?.url || r?.serp?.url);
}

/**
 * Zwischenstand (Joyce 2026-12-13, Umsetzungskatalog B13: "der gruene Punkt kommt zu frueh"):
 * Ein Producer, der in einem Lauf mehrere Ergebnisse sendet, kennzeichnet alle bis auf das letzte
 * mit `zwischenstand: true`. Die Stufe bleibt dann offen ("laeuft") und wird erst mit dem letzten
 * Ergebnis des Laufs geschlossen. Regel fuer alle Producer: Gruen erst, wenn der Producer mit der
 * Firma fertig ist. Vorher schloss jedes Ergebnis die Stufe; die Kontakt-Stufe stand nach der
 * ersten ausgewerteten Website-Seite auf "fertig", waehrend Apify, Suche und Profil-Pruefung noch
 * Minuten liefen. Aeltere Producer senden das Merkmal nicht; fuer sie aendert sich nichts.
 */
export function istZwischenstand(event: unknown): boolean {
  return (event as { data?: { zwischenstand?: unknown } } | undefined)?.data?.zwischenstand === true;
}

/**
 * Gesellschafterliste als Teil der Registerstufe (Joyce 2026-12-13, Befund Patrick: "die Listen
 * liegen zum Zeitpunkt des Workflow-Laufs nicht vor"). Traegt ein Register-Persist dieses
 * Merkmal, liest der Producer die Liste in diesem Lauf noch (sofort oder, ohne Platz im
 * Stundenfenster des Portals, aus seiner Warteschlange). Die Stufe gilt erst mit dem Ergebnis der
 * Liste als fertig (tenant.persist.shareholders.v1), damit "Verarbeitung abgeschlossen" fuer
 * Workflows und Chat auch die Gesellschafter einschliesst. Aeltere Producer senden das Merkmal
 * nicht; fuer sie aendert sich nichts.
 */
export function gesellschafterlisteFolgt(event: unknown): boolean {
  return (event as { data?: { gesellschafterlisteFolgt?: unknown } } | undefined)?.data?.gesellschafterlisteFolgt === true;
}

/**
 * Vermerk an einer offenen Registerstufe, die nur noch auf die Gesellschafterliste wartet. Der
 * Producer sendet ihn mit seinen Lebenszeichen ("Gesellschafterliste wartet auf das
 * Registerportal …"). Am Praefix erkennt wartendeRegisterstufenSchliessen, welche offenen Stufen
 * ein Listenergebnis schliessen darf; ein gerade laufender Registerabruf traegt ihn nicht.
 */
export const LISTE_FOLGT_VERMERK = "Gesellschafterliste wird gelesen";
const LISTE_VERMERK_MUSTER = "Gesellschafterliste%";

/** Offene Registerstufe als "wartet auf die Liste" kennzeichnen (nur solange sie offen ist). Wirft nie. */
async function listeFolgtVermerken(transactionId: string, companyId: string, log: typeof logger): Promise<void> {
  if (!transactionId || !companyId) return;
  try {
    await getGatewayPool().query(
      `UPDATE "EntityProgress" SET "errorMessage" = $3
        WHERE "transactionId" = $1 AND "companyId" = $2 AND producer = 'structured-content' AND state = 'in_progress'
          AND ("errorMessage" IS NULL OR "errorMessage" NOT LIKE $4)`,
      [transactionId, companyId, LISTE_FOLGT_VERMERK, LISTE_VERMERK_MUSTER],
    );
  } catch (err) {
    log.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "[verflechtungen] Vermerk an der offenen Registerstufe nicht gesetzt");
  }
}

/** Hinweis an der Registerstufe, wenn die Liste nicht gelesen oder nicht uebernommen wurde (Stufe bleibt gruen). */
export function listenHinweis(event: unknown): string | null {
  const r = (event as { data?: { result?: { ergebnis?: unknown; fehler?: unknown; gruende?: unknown } } } | undefined)?.data?.result;
  if (!r) return null;
  if (r.ergebnis === "FEHLER") {
    const f = typeof r.fehler === "string" && r.fehler.trim() ? r.fehler.trim() : "ohne Angabe eines Grundes";
    return `Gesellschafterliste nicht gelesen: ${f}`.slice(0, 500);
  }
  if (r.ergebnis === "UNSICHER") {
    const g = Array.isArray(r.gruende) ? r.gruende.filter((x): x is string => typeof x === "string").join("; ") : "";
    return `Gesellschafterliste gelesen, aber nicht übernommen${g ? `: ${g}` : ""}`.slice(0, 500);
  }
  return null;
}

/**
 * Ein Listenergebnis schliesst auch Registerstufen ANDERER Vorgaenge, die noch auf die Liste
 * dieser Firma warten (App beendet, bevor die Warteschlange des Producers dran war; die Liste
 * kam spaeter ueber die Nachholung oder "Jetzt lesen"). Nur Stufen mit dem Vermerk "wartet auf die
 * Liste": Ein Registerabruf, der gerade erst laeuft, bleibt offen. Wirft nie.
 */
async function wartendeRegisterstufenSchliessen(companyId: string, ausserTransaktion: string, hinweis: string | null, log: typeof logger): Promise<void> {
  if (!companyId) return;
  try {
    const r = await getGatewayPool().query<{ transactionId: string }>(
      `SELECT "transactionId" FROM "EntityProgress"
        WHERE producer = 'structured-content' AND "companyId" = $1 AND state = 'in_progress' AND "transactionId" <> $2
          AND "errorMessage" LIKE $3
        ORDER BY "updatedAt" DESC LIMIT 20`,
      [companyId, ausserTransaktion, LISTE_VERMERK_MUSTER],
    );
    for (const z of r.rows) await recordEntityProgress("structured-content", z.transactionId, companyId, "completed", hinweis, log);
    if (r.rows.length > 0) log.info({ companyId, vorgaenge: r.rows.length }, "[verflechtungen] wartende Registerstufen mit dem Listenergebnis geschlossen");
  } catch (err) {
    log.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "[verflechtungen] wartende Registerstufen nicht geschlossen");
  }
}

function withTierGate(stage: ProducerName, inner: ApplyFn): ApplyFn {
  return async (pool, event, log) => {
    const data = event.data as PersistEvent<{ companyId: string }> | undefined;
    const companyId = data?.result?.companyId;
    const incomingTier = (data?.llmTier ?? null) as ModelTier | null;
    const incomingModel = (data?.llmModel ?? null) as string | null;
    // Block-Batches tragen die Lauf-ID mit Suffix ":blocks:N" (ein Ereignis je
    // 100 Bloecke). Fuer das Gate zaehlt der Lauf, nicht die Batch — sonst
    // sperrte Batch 1 alle weiteren aus (Befund Strama-MPS 2026-10-09: nur
    // 100 von 893 Bloecken gespeichert).
    // 2026-10-24 (Befund databyte, Joyce): Block-Batches tragen die runId nur in
    // result.runId und in der Ereignis-ID ("…:blocks:N"), nicht in data.runId —
    // damit griff die Gleicher-Lauf-Regel nie, und das Gate verwarf alle Bloecke
    // als "frisch", sobald die Publikationen desselben Laufs geschrieben waren.
    const rohRunId =
      (data?.runId as string | undefined) ??
      ((data?.result as { runId?: string } | undefined)?.runId) ??
      ((event as { id?: string }).id ?? null);
    const incomingRunId = basisRunId((rohRunId ?? null) as string | null);
    const transactionId = (event as { transaction?: string }).transaction ?? "";

    if (!companyId) {
      // Defer to inner handler's own validation; it will throw and
      // the caller's catch records the failure.
      return inner(pool, event, log);
    }

    const decision = await gatePersist(companyId, stage, incomingTier, incomingRunId, log, /:blocks:\d+$/.test(String(rohRunId ?? "")));
    if (!decision.apply) {
      // Bestelldatum bei Bedarf: der frische Stand bleibt stehen, mitgelieferte Bestelldaten
      // (Bestelldatum, Untergrenze, Lesezeitpunkt des chronologischen Abdrucks) werden
      // trotzdem nachgetragen. Sonst gingen sie bei jeder Firma verloren, deren
      // Registerinhalt juenger als 30 Tage ist.
      if (stage === "structured-content") {
        await bestelldatenNebenweg(pool, (data as PersistEvent<StructuredContentResult>).result, log, true);
      }
      log.info(
        {
          stage,
          companyId,
          incomingTier,
          existingTier: decision.existingTier,
          reason: decision.reason,
        },
        "tier-gate: skip",
      );
      // Surface the skip on the matrix the same way the in-process
      // skips do (e.g. structured-content services-gate). The user
      // sees "übersprungen" rather than a confusing red/green flicker.
      //
      // v0.1.65 — note: ContentFreshness is intentionally NOT touched
      // on skip. The existing row (with its original llmTier + llmModel)
      // stays as-is — that's the canonical provenance. F3 cascades from
      // cached data inherit this naturally: a downstream producer's
      // pre-check skip leaves the original model in place.
      if (istZwischenstand(event) || (stage === "structured-content" && gesellschafterlisteFolgt(event))) {
        // Die Stufe bleibt offen, bis das letzte Ergebnis des Laufs (bzw. das der
        // Gesellschafterliste) da ist.
        return;
      }
      await recordEntityProgress(
        stage,
        transactionId,
        companyId,
        "skipped",
        decision.reason,
        log,
      );
      // Z8: uebersprungen (frisch) kostet nichts und wird nicht verbucht (Joyce, 2026-10-13).
      return;
    }

    // Apply the write, then update ContentFreshness. Order matters: we
    // only update freshness AFTER the apply succeeds, so a failed
    // apply doesn't leave an orphan freshness row claiming the write
    // happened.
    await inner(pool, event, log);
    if (VERBUCHTE_STUFEN.has(stage)) await aufnahmeNachProfil(event, stage, log);
    // Umsetzungskatalog 2026-12-13 (B2): Ein Website-Lauf OHNE gefundene Website (auch wenn
    // das Modell fuer das Urteil nicht erreichbar war) ist kein frischer Stand. Mit Stempel
    // war die Firma 7 Tage gesperrt; Neustart, Heartbeat und Auffrischung liefen ins Leere,
    // selbst wenn inzwischen die Radar-Website als Vorgabe bereitlag.
    if (stage === "website" && !websiteGefunden(event)) {
      log.info({ companyId }, "website persist: keine Website, kein Frische-Stempel (naechster Lauf darf neu suchen)");
      return;
    }
    try {
      // Non-LLM stages (structured-content, company-publication) clear
      // both tier and model so the row is unambiguously "scrape-only".
      const isLlm = STAGE_IS_LLM[stage];
      await recordFreshness(
        companyId,
        stage,
        isLlm ? incomingTier : null,
        isLlm ? incomingModel : null,
        incomingRunId,
      );
    } catch (err) {
      // Best-effort: a freshness-write failure should never roll back
      // the actual data. Log + move on. Worst case the next event
      // sees stale freshness and writes anyway.
      log.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          companyId,
          stage,
        },
        "ContentFreshness write failed (best-effort)",
      );
    }
  };
}

/**
 * Pre-apply gate. Returns `{ apply: true }` if the persist should
 * proceed, `{ apply: false, reason }` if it should skip.
 *
 * Best-effort wrt the freshness DB read: a read failure is logged + we
 * fall through to "apply" — losing one tier-skip beats blocking the
 * whole pipeline on a brief audit-DB hiccup.
 */
async function gatePersist(
  companyId: string,
  stage: ProducerName,
  incomingTier: ModelTier | null,
  incomingRunId: string | null,
  log: typeof logger,
  istBlockBatch = false,
): Promise<{ apply: boolean; reason: string; existingTier: ModelTier | null }> {
  // Sanity: if the stage is non-LLM, force incomingTier null to avoid
  // accidental tier comparisons on Selenium-scraped content. Also
  // catches a misconfigured producer that bolts on a tier where it
  // shouldn't.
  const effectiveIncomingTier = STAGE_IS_LLM[stage] ? incomingTier : null;

  let existing: {
    tier: ModelTier | null;
    updatedAt: Date;
    runId: string | null;
  } | null;
  try {
    existing = await readFreshness(companyId, stage);
  } catch (err) {
    log.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        companyId,
        stage,
      },
      "ContentFreshness read failed — defaulting to apply (best-effort)",
    );
    return {
      apply: true,
      reason: "freshness read failed; defaulting to apply",
      existingTier: null,
    };
  }

  const existingAgeMs = existing
    ? Date.now() - existing.updatedAt.getTime()
    : Infinity;
  const existingTier = existing?.tier ?? null;

  // v0.1.486 — Multi-Event-Laeufe: Events mit der runId, die die
  // Freshness-Zeile selbst geschrieben hat, duerfen IMMER weiter
  // schreiben. Ohne das sperrte das erste Event eines Laufs alle
  // folgenden desselben Laufs aus ("same tier, fresh") — bei
  // company-contact (pro Seite + SERP + Cleanup je ein Event) kamen
  // dadurch nur die Personen des ersten Events an.
  if (incomingRunId && existing?.runId && basisRunId(existing.runId) === basisRunId(incomingRunId)) {
    return {
      apply: true,
      reason: "same run (runId match)",
      existingTier,
    };
  }
  // 2026-10-24 (Befund databyte, Joyce): Block-Batches gehoeren immer zum Lauf,
  // der gerade die Publikationen geschrieben hat. Traegt die Frische-Zeile
  // (noch) keine runId oder eine andere, aber ist sie Minuten jung, sind die
  // Bloecke der Nachschlag desselben Laufs — sonst blieben sie weg und die
  // Kennzahlen auf Abruf hatten nichts zum Lesen.
  if (incomingRunId && istBlockBatch && existingAgeMs <= 15 * 60_000) {
    return { apply: true, reason: "block batch of a run persisted within 15 min", existingTier };
  }

  const decision = tierShouldWrite({
    incomingTier: effectiveIncomingTier,
    existingTier,
    existingAgeMs,
  });
  return { apply: decision.write, reason: decision.reason, existingTier };
}

// ---- Per-producer apply functions ------------------------------------------

/**
 * `tenant.persist.company-profile.v1` payload shape — emitted by the
 * local company-profile compute-worker. Mirrors the legacy
 * `companyProfilesRepository.upsert` shape.
 */
interface CompanyProfileResult {
  companyId: string;
  profile: string;
  url: string;
  businessPurpose?: string;
  /** v0.1.106 — keywords extracted by the local compute-worker. When
   *  non-empty, the apply rebuilds the CompanyKeyword table for this
   *  company (delete existing + insert new) inside the same
   *  transaction as the CompanyProfile upsert so a partial failure
   *  can't leave half a keyword set behind. */
  keywords?: string[];
}

/** Apply a company-profile persist event with last-write-wins.
 *
 *  v0.1.106 — also persists the keywords slice into CompanyKeyword.
 *  Validated with yup before touching the DB. The profile upsert and
 *  the keywords rebuild run in a single transaction; on any error
 *  inside this block the whole apply throws and the persist-bus's
 *  outer catch records the failure (no partial writes). */
const applyCompanyProfile: ApplyFn = async (pool, event, log) => {
  const data = event.data as PersistEvent<CompanyProfileResult> | undefined;
  if (!data) throw new Error("empty payload");
  const { result, computedAt, tenantId, runId } = data;
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!computedAt) throw new Error("missing computedAt");

  // v0.1.106 — validate keywords payload shape before touching SQL.
  if (result.keywords !== undefined) {
    const parsed = companyProfileKeywordsSchema.safeParse({
      keywords: result.keywords,
    });
    if (!parsed.success) {
      throw new Error(
        `invalid keywords payload: ${parsed.error.message}`,
      );
    }
  }

  const updatedAt = new Date(computedAt);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const res = await client.query(
      `INSERT INTO "CompanyProfile" (id, profile, url, "updatedAt")
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE
       SET profile = EXCLUDED.profile,
           url = EXCLUDED.url,
           "updatedAt" = EXCLUDED."updatedAt"
       WHERE EXCLUDED."updatedAt" > "CompanyProfile"."updatedAt"`,
      [result.companyId, result.profile, result.url, updatedAt],
    );

    // Only rebuild keywords when the profile write actually landed.
    // If the existing CompanyProfile row was newer (rowCount === 0)
    // the canonical keywords are whichever set was written alongside
    // it — we mustn't clobber them with our stale extraction.
    const wroteProfile = (res.rowCount ?? 0) > 0;
    let keywordsWritten = 0;
    if (
      wroteProfile &&
      Array.isArray(result.keywords) &&
      result.keywords.length > 0
    ) {
      await client.query(
        `DELETE FROM "CompanyKeyword" WHERE "companyId" = $1`,
        [result.companyId],
      );
      // Deduplicate within the incoming set; the producer's LLM
      // occasionally repeats a keyword and we don't want a UNIQUE
      // constraint surprise. Dedupe is keyed on the *normalized*
      // form so "Stahlbetonbau" and "stahlbetonbau " collapse.
      // normalizedKeyword is a NOT-NULL column on CompanyKeyword
      // (the schema was created with the constraint; v0.1.106's
      // keyword-persist path forgot to populate it). Normalization:
      // NFKD → strip combining marks → lowercase → collapse
      // whitespace → trim.
      const normalize = (s: string): string =>
        s
          .normalize("NFKD")
          .replace(/\p{M}+/gu, "")
          .toLowerCase()
          .replace(/\s+/g, " ")
          .trim();
      const seen = new Set<string>();
      for (const raw of result.keywords) {
        const k = typeof raw === "string" ? raw.trim() : "";
        if (!k) continue;
        const normalized = normalize(k);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        await client.query(
          `INSERT INTO "CompanyKeyword"
             ("companyId", keyword, "normalizedKeyword", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, NOW(), NOW())`,
          [result.companyId, k, normalized],
        );
        keywordsWritten++;
      }
    }

    await client.query("COMMIT");
    // Bestandssuche S2: Profiltext als Beleg spiegeln (nur wenn der Stand neuer war).
    if (wroteProfile) await suchbloeckeErsetzenLeise(result.companyId, "profil", profilBloecke({ profile: result.profile, url: result.url, updatedAt }), (m) => log.warn({ companyId: result.companyId }, m));
    log.info(
      {
        runId,
        tenantId,
        companyId: result.companyId,
        rowCount: res.rowCount,
        keywordsWritten,
      },
      res.rowCount === 0
        ? "company-profile persist skipped (existing row newer)"
        : "company-profile persist ✓",
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

/** `tenant.persist.structured-content.v1` payload — emitted by the
 *  local structured-content compute-worker. Mirrors the legacy
 *  `structuredContentsRepository.upsert` shape plus a normalized
 *  managingDirectors child list. */
export interface StructuredContentResult {
  companyId: string;
  name: string;
  legalForm: string;
  street: string;
  houseNumber: string;
  zipCode: string;
  city: string;
  foundingYear?: number | null;
  corporatePurpose?: string | null;
  shareCapital?: number | null;
  lastRegisterEntry?: string | null;
  lastRegisterModification?: string | null;
  managingDirectors: Array<{
    firstName: string;
    lastName: string;
    birthDay?: string | null;
    city?: string | null;
    /** Bestelldatum (ISO) aus dem chronologischen Abdruck, sonst null. */
    bestelltAm?: string | null;
    /**
     * Untergrenze (ISO-Tag) aus dem chronologischen Abdruck: fruehester Registerbeleg, an dem
     * die Person in diesem Amt genannt ist; die Bestellung kann frueher liegen. Der Producer
     * setzt sie nur, wenn bestelltAm nicht belegt ist.
     */
    bestelltSpaetestens?: string | null;
    /**
     * Amt laut chronologischem Abdruck (organ, prokura, sonstige), zu dem bestelltAm und
     * bestelltSpaetestens gehoeren. Ein Datum aus der Prokura ist so nie das einer Organstellung.
     */
    bestelltAmt?: string | null;
    /**
     * Rolle laut strukturiertem Registerinhalt: Klartext der XJustiz-Codeliste
     * gds.rollenbezeichnung ("Geschäftsführer(in)"), mehrere mit "; " verbunden. Fehlt sie
     * (aelterer Producer, Stand aus dem Abdruck), bleibt eine gespeicherte Rolle stehen.
     */
    rolle?: string | null;
    /** Code der (ersten) Rolle, nur Ziffern ("086"). */
    rollenCode?: string | null;
  }>;
  /** Wann der Producer den chronologischen Abdruck fuer die Bestelldaten gelesen hat (ISO), auch ohne Treffer. */
  abdruckGelesenAm?: string | null;
  /** Woraus der Stand gelesen wurde: strukturierter Inhalt (si) oder chronologischer Abdruck (cd). Fehlt bei aelteren Apps (register-abgleich.ts). */
  quelle?: string | null;
  /** Nur beim Abdruck: Der Leser konnte jede Person und jede Eintragung zuordnen. */
  vollstaendig?: boolean | null;
}

/**
 * Zusatzspalten an ManagingDirector sicherstellen (structured-content-DB wird nicht vom
 * Gateway migriert; der Producer laeuft beim Nutzer). Nur additiv, kein Index.
 *   bestelltAm          belegter Tag der Eintragung der Bestellung (chronologischer Abdruck)
 *   bestelltSpaetestens Untergrenze: fruehester Registerbeleg, an dem die Person in diesem Amt
 *                       genannt ist; die Bestellung kann frueher liegen. KEIN Bestelldatum:
 *                       Meldungen ("bestellt am … laut Registerabdruck") lesen nur bestelltAm.
 *                       Wer "seit mindestens N Jahren" prueft, liest bestelltAm und sonst
 *                       bestelltSpaetestens.
 *   bestelltAmt         Amt laut Abdruck (organ, prokura, sonstige), zu dem die beiden Daten
 *                       gehoeren. Wer ein Datum fuer eine Organstellung braucht, prueft es.
 *   rolle               Rolle laut strukturiertem Registerinhalt, Klartext ("Geschäftsführer(in)",
 *                       "Prokurist(in)"; mehrere mit "; "). Die grobe Klasse leitet
 *                       rollenArtAus (lib/register-rolle.ts) beim Lesen ab.
 *   rollenCode          Code der (ersten) Rolle aus der XJustiz-Codeliste gds.rollenbezeichnung.
 */
let gfSchemaBereit = false;
export async function ensureGfSchema(client: { query: (q: string, p?: unknown[]) => Promise<unknown> }): Promise<void> {
  if (gfSchemaBereit) return;
  await client.query(`ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "bestelltAm" DATE`);
  await client.query(`ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "bestelltSpaetestens" DATE`);
  await client.query(`ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "bestelltAmt" TEXT`);
  await client.query(`ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "rolle" TEXT`);
  await client.query(`ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "rollenCode" TEXT`);
  gfSchemaBereit = true;
}

/**
 * Merkhilfen gegen wiederholte Abrufe, als Spalten an StructuredContent:
 *   abdruckGelesenAm    wann der Gateway zuletzt einen fuer die Bestelldaten gelesenen
 *                       chronologischen Abdruck verbucht hat, auch wenn er nichts ergab
 *   rolleAngefordertAm  wann der Gateway den Stand zuletzt freigegeben hat, damit der
 *                       strukturierte Inhalt wegen fehlender Rollen neu geholt wird
 * Gleiche Lage wie oben: die Tabelle wird nicht vom Gateway migriert. Anders als
 * ensureGfSchema NIE in der Schreib-Transaktion rufen (die haelt dann schon eine Sperre auf
 * StructuredContent); eine Spalte entsteht nur, wenn sie fehlt, und mit kurzer Sperrfrist,
 * damit ein lang laufender Leser die Tabelle nicht fuer alle anhaelt.
 */
let merkhilfeSchemaBereit = false;
export async function ensureMerkhilfeSchema(q: { query: (q: string, p?: unknown[]) => Promise<unknown> }): Promise<void> {
  if (merkhilfeSchemaBereit) return;
  for (const spalte of ["abdruckGelesenAm", "rolleAngefordertAm"]) {
    await q.query(
      `DO $$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                         WHERE table_schema = current_schema() AND table_name = 'StructuredContent' AND column_name = '${spalte}') THEN
           SET LOCAL lock_timeout = '3s';
           ALTER TABLE "StructuredContent" ADD COLUMN IF NOT EXISTS "${spalte}" TIMESTAMPTZ;
         END IF;
       END $$`,
    );
  }
  merkhilfeSchemaBereit = true;
}

/**
 * Feld "Stammkapital" auf 18 Stellen erweitern (PM-2026-0117). DECIMAL(10,2) endet bei
 * 99.999.999,99: Der Registerinhalt von Firmen ab 100 Mio. EUR (T-Systems International) liess sich
 * nicht speichern, die Registerstufe endete mit "numeric field overflow". Mehr Stellen bei gleichen
 * Nachkommastellen aendern nur den Katalog, die Zeilen bleiben unberuehrt. Kurze Sperrfrist wie oben;
 * gelingt es nicht, wird weiter gespeichert und beim naechsten Ereignis erneut versucht.
 */
let stammkapitalFeldBereit = false;
export async function ensureStammkapitalFeld(q: { query: (q: string, p?: unknown[]) => Promise<unknown> }, log: Pick<typeof logger, "warn"> = logger): Promise<boolean> {
  if (stammkapitalFeldBereit) return true;
  try {
    await q.query(
      `DO $$ BEGIN
         IF EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'StructuredContent' AND column_name = 'shareCapital' AND numeric_precision < 18) THEN
           SET LOCAL lock_timeout = '3s';
           ALTER TABLE "StructuredContent" ALTER COLUMN "shareCapital" TYPE DECIMAL(18,2);
         END IF;
       END $$`,
    );
    stammkapitalFeldBereit = true;
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, "structured-content: Feld Stammkapital noch nicht erweitert");
  }
  return stammkapitalFeldBereit;
}

/** ISO-Tag (JJJJ-MM-TT) aus einem Ereignis, nur wenn plausibel (1900 bis morgen); sonst null. */
export function plausiblerTag(v: unknown, jetzt: number = Date.now()): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const tag = v.slice(0, 10);
  const t = Date.parse(tag);
  return Number.isFinite(t) && t <= jetzt + 86_400_000 && t >= Date.UTC(1900, 0, 1) ? tag : null;
}

/**
 * Untergrenze zusammenfuehren: eine Untergrenze kann ueber mehrere Laeufe nur frueher werden.
 * Liefert das fruehere der beiden Daten; ein fehlendes oder unplausibles neues loescht nichts.
 */
export function fruehereUntergrenze(neu: unknown, alt: string | null | undefined, jetzt: number = Date.now()): string | null {
  const n = plausiblerTag(neu, jetzt);
  const a = typeof alt === "string" && /^\d{4}-\d{2}-\d{2}/.test(alt) ? alt.slice(0, 10) : null;
  if (n && a) return n < a ? n : a;
  return n ?? a;
}

/** Was je Person ueber die Bestellung gespeichert ist. Die beiden Daten gehoeren zum Amt. */
export type Bestellstand = { bestelltAm: string | null; bestelltSpaetestens: string | null; bestelltAmt: RollenArt | null };
const OHNE_BESTELLSTAND: Bestellstand = { bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null };

/**
 * Gespeicherte und gelieferte Bestelldaten einer Person zusammenfuehren. Regeln:
 *   1. Ein Ergebnis ohne Datum und ohne Amt loescht nichts.
 *   2. Gleiches Amt: ein geliefertes bestelltAm ersetzt das gespeicherte, die Untergrenze wird
 *      nur frueher.
 *   3. Anderes Amt (oder das gespeicherte ist unbekannt): die gelieferten Werte ersetzen die
 *      gespeicherten ganz. Ein Datum aus der Prokura wird so nie zum Datum der Organstellung,
 *      und ein ungeprueftes Altdatum bleibt nicht unter dem neuen Amt stehen.
 *   4. Daten ohne Amt (aelterer Producer) gelten nur, solange nichts Zugeordnetes gespeichert ist.
 *   5. Widerspricht das Amt der Rolle aus dem strukturierten Inhalt (Organ gegen Prokura),
 *      wird nichts gespeichert: lieber kein Datum als das eines anderen Amts.
 */
export function bestelldatenZusammenfuehren(
  alt: Partial<Bestellstand> | null | undefined,
  neu: { bestelltAm?: unknown; bestelltSpaetestens?: unknown; bestelltAmt?: unknown } | null | undefined,
  rollenArt: RollenArt | null,
  jetzt: number = Date.now(),
): Bestellstand {
  const tag = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  const a: Bestellstand = { bestelltAm: tag(alt?.bestelltAm), bestelltSpaetestens: tag(alt?.bestelltSpaetestens), bestelltAmt: istRollenArt(alt?.bestelltAmt) ? alt!.bestelltAmt! : null };
  const am = plausiblerTag(neu?.bestelltAm, jetzt);
  const spaetestens = plausiblerTag(neu?.bestelltSpaetestens, jetzt);
  const amt = istRollenArt(neu?.bestelltAmt) ? neu!.bestelltAmt : null;
  let stand = a;
  if (amt) {
    stand = a.bestelltAmt === amt
      ? { bestelltAm: am ?? a.bestelltAm, bestelltSpaetestens: fruehereUntergrenze(spaetestens, a.bestelltSpaetestens, jetzt), bestelltAmt: amt }
      : { bestelltAm: am, bestelltSpaetestens: spaetestens, bestelltAmt: amt };
  } else if ((am || spaetestens) && !a.bestelltAmt) {
    stand = { bestelltAm: am ?? a.bestelltAm, bestelltSpaetestens: fruehereUntergrenze(spaetestens, a.bestelltSpaetestens, jetzt), bestelltAmt: null };
  }
  return amtWiderspricht(rollenArt, stand.bestelltAmt) ? OHNE_BESTELLSTAND : stand;
}

/**
 * Gespeicherte und gelieferte Rolle einer Person zusammenfuehren: Eine gelieferte Rolle
 * ersetzt die gespeicherte; ein Ergebnis ohne Rolle (aelterer Producer, Stand aus dem
 * Abdruck) laesst sie stehen. Kommt nur ein Code ohne Klartext, bleibt der gespeicherte
 * Klartext, wenn er zu demselben Code gehoert.
 */
export function rolleZusammenfuehren(
  alt: { rolle?: string | null; rollenCode?: string | null } | null | undefined,
  neu: { rolle?: unknown; rollenCode?: unknown } | null | undefined,
): { rolle: string | null; rollenCode: string | null } {
  const rolle = rolleBereinigt(neu?.rolle);
  const code = rollenCodeBereinigt(neu?.rollenCode);
  if (!rolle && !code) return { rolle: alt?.rolle ?? null, rollenCode: alt?.rollenCode ?? null };
  return { rolle: rolle ?? (code && alt?.rollenCode === code ? (alt?.rolle ?? null) : null), rollenCode: code };
}

/** Rolle und Bestelldaten einer Person, wie sie nach diesem Ergebnis gespeichert werden. */
export function personStand(
  alt: (Partial<Bestellstand> & { rolle?: string | null; rollenCode?: string | null }) | null | undefined,
  neu: StructuredContentResult["managingDirectors"][number],
  jetzt: number = Date.now(),
): Bestellstand & { rolle: string | null; rollenCode: string | null } {
  const rolle = rolleZusammenfuehren(alt, neu);
  return { ...rolle, ...bestelldatenZusammenfuehren(alt, neu, rollenArtAus(rolle.rolle), jetzt) };
}

/**
 * Bestelldatum bei Bedarf (docs/PLAN_KONTAKTSTRECKE.md KS3 Nr. 3): Der Producer laedt den
 * chronologischen Abdruck auf Wunsch auch dann, wenn der Registerinhalt noch frisch ist. Das
 * Tier-Gate laesst den frischen Stand stehen (kein Schreiben, keine neue Frische); aus dem
 * Ereignis werden dann NUR die Angaben je Person nachgetragen, die einen uebersprungenen Lauf
 * ueberleben sollen: `bestelltAm`, die Untergrenze `bestelltSpaetestens`, deren Amt und die
 * Rolle. Zuordnung ueber den Personen-Schluessel, nur bei genau einer Zeile und ohne
 * Widerspruch im Geburtsdatum. Regeln wie beim Schreiben des Stands (personStand). Liefert
 * die Zahl der geaenderten Zeilen.
 */
export async function trageBestelldatumNach(
  pool: { query: (q: string, p?: unknown[]) => Promise<unknown> },
  result: Pick<StructuredContentResult, "companyId" | "managingDirectors"> | undefined,
  log: Pick<typeof logger, "info">,
): Promise<number> {
  const tag = (d: unknown): string | null => {
    if (typeof d !== "string" && !(d instanceof Date)) return null;
    const t = new Date(d);
    return Number.isNaN(t.getTime()) ? null : t.toISOString().slice(0, 10);
  };
  const jetzt = Date.now();
  const mit = (Array.isArray(result?.managingDirectors) ? result!.managingDirectors : []).filter(
    (m) =>
      m &&
      !istKeinePerson(m) &&
      (plausiblerTag(m.bestelltAm, jetzt) || plausiblerTag(m.bestelltSpaetestens, jetzt) || istRollenArt(m.bestelltAmt) || rolleBereinigt(m.rolle) || rollenCodeBereinigt(m.rollenCode)),
  );
  if (!result?.companyId || mit.length === 0) return 0;
  await ensureGfSchema(pool);
  // Tage als Text lesen: so haengt der Vergleich nicht an der Zeitzone des Lesers.
  const bestand = (await pool.query(
    `SELECT id, "firstName", "lastName", to_char("birthDay", 'YYYY-MM-DD') AS "birthDay",
            to_char("bestelltAm", 'YYYY-MM-DD') AS "bestelltAm", to_char("bestelltSpaetestens", 'YYYY-MM-DD') AS "bestelltSpaetestens",
            "bestelltAmt", "rolle", "rollenCode"
       FROM "ManagingDirector" WHERE "companyId" = $1`,
    [result.companyId],
  )) as {
    rows: Array<{ id: number; firstName: string; lastName: string; birthDay: string | null; bestelltAm: string | null; bestelltSpaetestens: string | null; bestelltAmt: string | null; rolle: string | null; rollenCode: string | null }>;
  };
  const jeSchluessel = new Map<string, typeof bestand.rows>();
  for (const r of bestand.rows) {
    const k = personSchluessel(r);
    jeSchluessel.set(k, [...(jeSchluessel.get(k) ?? []), r]);
  }
  // Derselbe Schluessel mehrfach im Ereignis: Entweder steht dieselbe Person in zwei
  // Beteiligungen des Auszugs (etwa als Prokuristin und als Geschaeftsfuehrerin): dann werden
  // die Rollen verbunden. Oder es sind zwei Personen gleichen Namens (anderes Geburtsdatum,
  // andere Bestelldaten): dann ist nichts zuordenbar.
  const imEreignis = new Map<string, typeof mit>();
  for (const m of mit) imEreignis.set(personSchluessel(m), [...(imEreignis.get(personSchluessel(m)) ?? []), m]);
  let geaendert = 0;
  for (const [k, gleiche] of imEreignis) {
    let m = gleiche[0]!;
    if (gleiche.length > 1) {
      const geburt = new Set(gleiche.map((x) => tag(x.birthDay)).filter(Boolean));
      const daten = new Set(
        gleiche.map((x) => [plausiblerTag(x.bestelltAm, jetzt), plausiblerTag(x.bestelltSpaetestens, jetzt), istRollenArt(x.bestelltAmt) ? x.bestelltAmt : null].join("|")).filter((d) => d !== "||"),
      );
      if (geburt.size > 1 || daten.size > 1) continue;
      const mitDaten = gleiche.find((x) => plausiblerTag(x.bestelltAm, jetzt) || plausiblerTag(x.bestelltSpaetestens, jetzt) || istRollenArt(x.bestelltAmt)) ?? m;
      m = {
        ...mitDaten,
        rolle: gleiche.reduce<string | null>((r, x) => rollenVerbinden(r, rolleBereinigt(x.rolle)), null),
        rollenCode: gleiche.map((x) => rollenCodeBereinigt(x.rollenCode)).find(Boolean) ?? null,
      };
    }
    const zeilen = jeSchluessel.get(k) ?? [];
    if (!k || zeilen.length !== 1) continue;
    const z = zeilen[0]!;
    // Widerspruch im Geburtsdatum (mehr als ein Tag; Altzeilen tragen teils die Ortszeit des Schreibers): andere Person.
    const gebAlt = tag(z.birthDay);
    const gebNeu = tag(m.birthDay);
    if (gebAlt && gebNeu && Math.abs(Date.parse(gebAlt) - Date.parse(gebNeu)) > 86_400_000) continue;
    const alt = { bestelltAm: z.bestelltAm, bestelltSpaetestens: z.bestelltSpaetestens, bestelltAmt: istRollenArt(z.bestelltAmt) ? z.bestelltAmt : null, rolle: z.rolle, rollenCode: z.rollenCode };
    const neu = personStand(alt, m, jetzt);
    if (neu.bestelltAm === alt.bestelltAm && neu.bestelltSpaetestens === alt.bestelltSpaetestens && neu.bestelltAmt === alt.bestelltAmt && neu.rolle === (alt.rolle ?? null) && neu.rollenCode === (alt.rollenCode ?? null)) continue;
    // Alle fuenf Werte gehen als Text hinaus (so gelesen, so geschrieben: keine Zeitzonen-Drift).
    await pool.query(
      `UPDATE "ManagingDirector"
          SET "bestelltAm" = $2::date, "bestelltSpaetestens" = $3::date, "bestelltAmt" = $4, "rolle" = $5, "rollenCode" = $6, "updatedAt" = NOW()
        WHERE id = $1`,
      [z.id, neu.bestelltAm, neu.bestelltSpaetestens, neu.bestelltAmt, neu.rolle, neu.rollenCode],
    );
    geaendert++;
  }
  if (geaendert > 0) log.info({ companyId: result.companyId, personen: geaendert }, "structured-content: Bestelldaten nachgetragen (Stand unveraendert)");
  return geaendert;
}

/** Ereignisse, deren Lesezeitpunkt aelter ist, gelten als nachgespielt und behalten ihn. */
const ABDRUCK_FRISCH_MS = 7 * 86_400_000;

/**
 * Merkhilfe (docs/PLAN_KONTAKTSTRECKE.md KS3 Nr. 3): Hat der Producer den chronologischen
 * Abdruck fuer die Bestelldaten gelesen (`abdruckGelesenAm` im Ereignis, auch ohne Treffer),
 * merkt sich der Gateway das an der Firma. registerKurzabrufAnstossen verlangt den Abdruck
 * dann 30 Tage lang nicht erneut. Gespeichert wird die Verbuchungszeit der Datenbank: sie
 * liegt nach dem Schreiben der Personen desselben Laufs, sodass nur spaeter hinzugekommene
 * Personen als "seit dem Lesen neu" gelten. Ein nachgespieltes altes Ereignis behaelt seinen
 * eigenen Zeitpunkt. Fasst `updatedAt` nicht an (das steuert last-write-wins).
 */
export async function merkeAbdruckGelesen(
  pool: { query: (q: string, p?: unknown[]) => Promise<unknown> },
  result: Pick<StructuredContentResult, "companyId" | "abdruckGelesenAm"> | undefined,
  jetzt: number = Date.now(),
): Promise<boolean> {
  const gelesen = typeof result?.abdruckGelesenAm === "string" ? Date.parse(result.abdruckGelesenAm) : NaN;
  if (!result?.companyId || !Number.isFinite(gelesen) || gelesen > jetzt + 86_400_000 || gelesen < Date.UTC(2026, 0, 1)) return false;
  await ensureMerkhilfeSchema(pool);
  const frisch = jetzt - gelesen <= ABDRUCK_FRISCH_MS;
  const r = (await pool.query(
    `UPDATE "StructuredContent" s
        SET "abdruckGelesenAm" = GREATEST(COALESCE(s."abdruckGelesenAm", w.t), w.t)
       FROM (SELECT CASE WHEN $3::boolean THEN NOW() ELSE $2::timestamptz END AS t) w
      WHERE s."companyId" = $1`,
    [result.companyId, new Date(gelesen).toISOString(), frisch],
  )) as { rowCount?: number | null };
  return (r.rowCount ?? 0) > 0;
}

/**
 * Nebenweg fuer Bestelldaten, wenn der Stand selbst nicht geschrieben wird (frisch oder
 * Bestand neuer), und Merkhilfe in jedem Fall. Wirft nie: ein Fehler hier darf den Persist
 * nicht anfassen.
 */
async function bestelldatenNebenweg(
  pool: { query: (q: string, p?: unknown[]) => Promise<unknown> },
  result: StructuredContentResult | undefined,
  log: typeof logger,
  datenNachtragen: boolean,
): Promise<void> {
  try {
    const geaendert = datenNachtragen ? await trageBestelldatumNach(pool, result, log) : 0;
    await merkeAbdruckGelesen(pool, result);
    // Die Rolle kam nach, ohne dass der Stand neu geschrieben wurde: im Geflecht gleich mitziehen.
    if (geaendert > 0 && result) await spiegleRegisterrollen(result.companyId, new Date().toISOString(), "structured-content");
  } catch (err) {
    log.warn({ companyId: result?.companyId, err: err instanceof Error ? err.message : String(err) }, "structured-content: Bestelldaten nachtragen fehlgeschlagen");
  }
}

/**
 * Apply a structured-content persist event with last-write-wins on
 * the parent row + replace-all on the managingDirectors children.
 *
 * The two tables are kept in sync inside a single transaction so a
 * partial failure can't leave the parent newer than its children.
 * If the parent row is older than the existing one (someone else
 * persisted a fresher copy first) we skip the children replace too.
 */
/**
 * Schreibt StructuredContent + ManagingDirector (last-write-wins ueber updatedAt,
 * Geschaeftsfuehrer-Diff → ProfileChangeEvent). Gemeinsamer Kern fuer das
 * Persist-Ereignis des Producers und den SI-Abruf im Register-Delta
 * (lib/register-si.ts). Liefert den Stand, der nach diesem Lauf gilt, oder null, wenn der Bestand
 * neuer war. Der geltende Stand ist nicht immer das Ergebnis des Laufs: Was ersetzt, was nur ergaenzt
 * und was gemeldet wird, entscheidet register-abgleich.ts am Tag der letzten Eintragung.
 */
export async function schreibeStructuredContent(
  pool: pg.Pool,
  result: StructuredContentResult,
  updatedAt: Date,
  log: typeof logger,
  ctx: { runId: string | null; tenantId: string | null },
): Promise<StructuredContentResult | null> {
  const { runId, tenantId } = ctx;
  // Vor der Transaktion: sie haelt sonst schon eine Sperre auf StructuredContent.
  await ensureStammkapitalFeld(pool, log);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // 2026-10-05: Stammdaten-Diff (Name, Rechtsform, Adresse, Kapital,
    // Gegenstand) gegen den Bestand, damit der Heartbeat auch Umzuege
    // und Umfirmierungen sieht. Nur mit Bestand; Erstbefuellung ist
    // kein Wechsel. Geschrieben wird erst nach dem COMMIT.
    let stammdatenDiff: FeldAenderung[] = [];
    // Wann der alte Stand zuletzt bestaetigt wurde: Zeitfenster des Wechsels.
    let bestandVon: Date | null = null;
    // Burggraben 1 (docs/PLAN_BURGGRABEN.md): der ganze alte Stand, damit er
    // nach dem COMMIT als RegisterSnapshot liegen bleibt, wenn sich etwas aendert.
    type AltRegisterZeile = {
      name: string | null; legalForm: string | null; street: string | null; houseNumber: string | null;
      zipCode: string | null; city: string | null; shareCapital: string | null; corporatePurpose: string | null;
      foundingYear: number | null; lastRegisterEntry: Date | null; lastRegisterModification: Date | null; updatedAt: Date | null;
    };
    let altZeile: AltRegisterZeile | null = null;
    try {
      const bestand = await client.query<AltRegisterZeile>(
        `SELECT name, "legalForm", street, "houseNumber", "zipCode", city,
                "shareCapital"::text AS "shareCapital", "corporatePurpose",
                "foundingYear", "lastRegisterEntry", "lastRegisterModification", "updatedAt"
           FROM "StructuredContent" WHERE "companyId" = $1 FOR UPDATE`,
        [result.companyId],
      );
      if (bestand.rows[0]) {
        altZeile = bestand.rows[0];
        bestandVon = bestand.rows[0].updatedAt ? new Date(bestand.rows[0].updatedAt) : null;
      }
    } catch (err) {
      log.warn({ err, companyId: result.companyId }, "stammdaten diff skipped");
    }
    // 2026-11-24: Eingang bereinigen, bevor er verglichen und geschrieben wird
    // (Mojibake, Rechtsform-Codes und Satzreste, Gericht als GF, Dubletten,
    // unmoegliche Daten). Gilt fuer alle Producer-Versionen und das Register-Delta.
    const bereinigt = stammdatenEingangBereinigen(result, altZeile);
    if (bereinigt.korrekturen.length > 0) {
      log.info({ companyId: result.companyId, korrekturen: bereinigt.korrekturen }, "structured-content eingang bereinigt");
    }
    result = bereinigt.wert;

    // Alte Geschaeftsfuehrung immer lesen: fuer den Abgleich, den Diff und den Register-Snapshot.
    await ensureGfSchema(client);
    const existing = await client.query<{
      firstName: string;
      lastName: string;
      birthDay: Date | null;
      city: string | null;
      createdAt: Date;
      /** Beide Tage als Text (JJJJ-MM-TT), damit der Vergleich nicht an der Zeitzone haengt. */
      bestelltAm: string | null;
      bestelltSpaetestens: string | null;
      bestelltAmt: string | null;
      rolle: string | null;
      rollenCode: string | null;
    }>(
      `SELECT "firstName", "lastName", "birthDay", city, "createdAt",
              to_char("bestelltAm", 'YYYY-MM-DD') AS "bestelltAm",
              to_char("bestelltSpaetestens", 'YYYY-MM-DD') AS "bestelltSpaetestens",
              "bestelltAmt", "rolle", "rollenCode"
         FROM "ManagingDirector"
        WHERE "companyId" = $1`,
      [result.companyId],
    );

    // 2027-01-02: Ohne neuere Eintragung im Blatt hat sich im Register nichts geaendert. Dann wird
    // nichts gemeldet, und ein Abdruck ersetzt keinen vorhandenen Stand (register-abgleich.ts).
    const quelle = registerQuelle(result);
    const abgleich = registerAbgleich({
      companyId: result.companyId,
      alt: altZeile ? { letzteEintragung: altZeile.lastRegisterEntry, gelesenAm: bestandVon, rollenBekannt: existing.rows.some((m) => !!m.rolle || !!m.rollenCode) } : null,
      neu: { letzteEintragung: result.lastRegisterEntry ?? null, quelle, vollstaendig: result.vollstaendig === true },
    });
    /** Personen des Laufs, die den gespeicherten Stand nicht ersetzen; nur ihre Bestelldaten zaehlen. */
    let nurBestelldaten: StructuredContentResult["managingDirectors"] = [];
    if (altZeile && abgleich.stammdaten === "ergaenzen") result = standErgaenzen(result, altZeile);
    if (abgleich.personen === "behalten" && existing.rows.length > 0) {
      nurBestelldaten = result.managingDirectors ?? [];
      result = { ...result, managingDirectors: [] };
    }
    if (altZeile && (quelle === "cd" || !abgleich.melden)) {
      log.info({ companyId: result.companyId, quelle, vollstaendig: result.vollstaendig ?? null, ...abgleich }, "structured-content: Abgleich mit dem gespeicherten Registerstand");
    }
    if (altZeile && abgleich.melden) stammdatenDiff = diffStammdaten(altZeile, result);

    const upsertRes = await client.query(
      `INSERT INTO "StructuredContent" (
         "companyId", name, "corporatePurpose", "shareCapital",
         "legalForm", street, "houseNumber", "zipCode", city,
         "foundingYear", "lastRegisterEntry", "lastRegisterModification",
         "createdAt", "updatedAt"
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, NOW(), $13)
       ON CONFLICT ("companyId") DO UPDATE SET
         name = EXCLUDED.name,
         "corporatePurpose" = EXCLUDED."corporatePurpose",
         "shareCapital" = EXCLUDED."shareCapital",
         "legalForm" = EXCLUDED."legalForm",
         street = EXCLUDED.street,
         "houseNumber" = EXCLUDED."houseNumber",
         "zipCode" = EXCLUDED."zipCode",
         city = EXCLUDED.city,
         "foundingYear" = EXCLUDED."foundingYear",
         "lastRegisterEntry" = EXCLUDED."lastRegisterEntry",
         "lastRegisterModification" = EXCLUDED."lastRegisterModification",
         "updatedAt" = EXCLUDED."updatedAt"
       WHERE EXCLUDED."updatedAt" > "StructuredContent"."updatedAt"`,
      [
        result.companyId,
        result.name,
        result.corporatePurpose ?? null,
        result.shareCapital ?? null,
        result.legalForm,
        result.street,
        result.houseNumber,
        result.zipCode,
        result.city,
        result.foundingYear ?? null,
        result.lastRegisterEntry ? new Date(result.lastRegisterEntry) : null,
        result.lastRegisterModification
          ? new Date(result.lastRegisterModification)
          : null,
        updatedAt,
      ],
    );

    if (upsertRes.rowCount === 0) {
      await client.query("ROLLBACK");
      log.info(
        { runId, tenantId, companyId: result.companyId },
        "structured-content persist skipped (existing row newer)",
      );
      return null;
    }

    // Replace-all children: simpler than computing the diff, and
    // the legacy producer did the same (ManagingDirector has no
    // stable per-row key beyond the autoincrement id).
    //
    // Data-loss guard: only wipe-and-reinsert when this run actually
    // carries directors. A successful re-scrape that returns an empty
    // list (e.g. a KG/OHG without natural-person Geschäftsführer, or a
    // transient parsing miss) must NOT clear directors stored by an
    // earlier run — otherwise we'd silently drop existing data. The next
    // non-empty scrape still overwrites authoritatively.
    //
    // v0.1.460 — Geschäftsführer-Wechsel: Bevor der Bestand ersetzt
    // wird, die alte Namensmenge sichern und gegen die neue diffen.
    // Nur wenn es VORHER Daten gab UND die Menge abweicht, entsteht
    // nach dem COMMIT ein ProfileChangeEvent (best-effort). Der
    // Desktop-Heartbeat macht daraus einen "profile-change"-Alert.
    let directorDiff: ManagingDirectorDiff | null = null;
    if (Array.isArray(result.managingDirectors) && result.managingDirectors.length > 0) {
      // "Seit wann kennt AVA die Person als Geschaeftsfuehrer?" ueberlebt den
      // Replace-all: createdAt, frueher gelesene Bestelldaten (mit ihrem Amt) und die Rolle je Name bewahren.
      const bisher = new Map<string, (typeof existing.rows)[number]>();
      // Schluessel wie im Diff: „Gunter“ (Altbestand) und „Günter“ behalten ihr Datum.
      for (const r of existing.rows) bisher.set(personSchluessel(r), r);
      if (existing.rows.length > 0 && abgleich.melden) {
        const diff = diffManagingDirectors(
          existing.rows,
          result.managingDirectors,
          result.companyId,
        );
        if (diff.added.length > 0 || diff.removed.length > 0) {
          directorDiff = diff;
        }
      }
      await client.query(
        `DELETE FROM "ManagingDirector" WHERE "companyId" = $1`,
        [result.companyId],
      );
      for (const md of result.managingDirectors) {
        const alt = bisher.get(personSchluessel(md));
        // Rolle und Bestelldaten ueberleben einen Lauf, der sie nicht mitbringt (personStand):
        // nie mit NULL ueberschreiben, Untergrenze nur frueher, Daten nur zu ihrem Amt.
        const stand = personStand(alt ? { ...alt, bestelltAmt: istRollenArt(alt.bestelltAmt) ? alt.bestelltAmt : null } : null, md);
        await client.query(
          `INSERT INTO "ManagingDirector"
             ("firstName", "lastName", "birthDay", city, "companyId",
              "createdAt", "updatedAt", "bestelltAm", "bestelltSpaetestens", "bestelltAmt", "rolle", "rollenCode")
           VALUES ($1, $2, $3, $4, $5, COALESCE($6, NOW()), NOW(), $7::date, $8::date, $9, $10, $11)`,
          [
            md.firstName,
            md.lastName,
            md.birthDay ? new Date(md.birthDay) : null,
            md.city ?? null,
            result.companyId,
            alt?.createdAt ?? null,
            stand.bestelltAm,
            stand.bestelltSpaetestens,
            stand.bestelltAmt,
            stand.rolle,
            stand.rollenCode,
          ],
        );
      }
    }
    if (nurBestelldaten.length > 0) await trageBestelldatumNach(client, { companyId: result.companyId, managingDirectors: nurBestelldaten }, log);

    await client.query("COMMIT");
    log.info(
      {
        runId,
        tenantId,
        companyId: result.companyId,
        managingDirectors: (result.managingDirectors ?? []).length,
      },
      "structured-content persist ✓",
    );

    // Nach dem COMMIT, damit ein Fehler hier den Persist nie anfasst.
    if (directorDiff) {
      await recordManagingDirectorChange(log, result.companyId, directorDiff, bestandVon);
    }
    if (stammdatenDiff.length > 0) {
      await recordStammdatenAenderungen(log, result.companyId, stammdatenDiff, bestandVon);
    }
    // Burggraben 1: alten Stand vollstaendig ablegen, wenn irgendein Feld abweicht.
    if (altZeile) {
      const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString().slice(0, 10) : null);
      const altStand: RegisterStand = {
        name: altZeile.name, legalForm: altZeile.legalForm, street: altZeile.street, houseNumber: altZeile.houseNumber,
        zipCode: altZeile.zipCode, city: altZeile.city, foundingYear: altZeile.foundingYear ?? null,
        corporatePurpose: altZeile.corporatePurpose, shareCapital: altZeile.shareCapital,
        lastRegisterEntry: iso(altZeile.lastRegisterEntry), lastRegisterModification: iso(altZeile.lastRegisterModification),
        geschaeftsfuehrung: existing.rows.map((m) => ({ firstName: m.firstName, lastName: m.lastName, birthDay: iso(m.birthDay), city: m.city, bestelltAm: iso(m.bestelltAm), rollenArt: rollenArtPerson(m, result.companyId) })),
      };
      // Ohne Geschaeftsfuehrer im Lauf bleibt die alte Liste stehen (Data-loss guard oben).
      const neueGf = Array.isArray(result.managingDirectors) && result.managingDirectors.length > 0 ? result.managingDirectors : existing.rows;
      const neuStand: RegisterStand = {
        name: result.name ?? null, legalForm: result.legalForm ?? null, street: result.street ?? null, houseNumber: result.houseNumber ?? null,
        zipCode: result.zipCode ?? null, city: result.city ?? null, foundingYear: result.foundingYear ?? null,
        corporatePurpose: result.corporatePurpose ?? null, shareCapital: result.shareCapital == null ? null : String(result.shareCapital),
        lastRegisterEntry: iso(result.lastRegisterEntry), lastRegisterModification: iso(result.lastRegisterModification),
        geschaeftsfuehrung: neueGf.map((m) => ({ firstName: m.firstName, lastName: m.lastName, birthDay: iso(m.birthDay), city: m.city ?? null, bestelltAm: iso(m.bestelltAm), rollenArt: rollenArtPerson(m, result.companyId) })),
      };
      await schreibeRegisterSnapshot(log, {
        companyId: result.companyId,
        // Berichtigung: Der alte Stand war falsch gelesen. Er bleibt liegen, ist aber kein frueherer Registerstand.
        quelle: abgleich.melden ? "structured-content" : QUELLE_BERICHTIGUNG,
        stand: altStand,
        felder: registerStandFelder(altStand, neuStand),
        bestandVon,
        ersetztAm: updatedAt,
        runId,
      });
    }
    // Der geltende Stand: ohne uebernommene Personen sind es die gespeicherten.
    if ((result.managingDirectors ?? []).length > 0 || existing.rows.length === 0) return result;
    return {
      ...result,
      managingDirectors: existing.rows.map((m) => ({ firstName: m.firstName, lastName: m.lastName, birthDay: m.birthDay ? new Date(m.birthDay).toISOString() : null, city: m.city, rolle: m.rolle, rollenCode: m.rollenCode, bestelltAmt: m.bestelltAmt })),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Registerpersonen einer Firma mit ihrer Rolle in master-data spiegeln. Gespiegelt wird der
 * GESPEICHERTE Stand, nicht das Ergebnis eines Laufs: Rolle und Amt ueberleben dort einen Abruf,
 * der sie nicht mitbringt (personStand). Eine unbekannte Rolle bleibt unbekannt
 * (REGISTERPERSON), nie Geschaeftsfuehrer (PM-2027-0132). Wirft bei Fehlern.
 */
async function spiegleRegisterrollen(companyId: string, gesehenAt: string, quelle: string): Promise<void> {
  const gespeichert = await getProducerPool("structured-content").query<{ firstName: string | null; lastName: string | null; birthDay: Date | null; city: string | null; rolle: string | null; bestelltAmt: string | null }>(
    `SELECT "firstName", "lastName", "birthDay", city, "rolle", "bestelltAmt" FROM "ManagingDirector" WHERE "companyId" = $1 ORDER BY id`,
    [companyId],
  );
  const { personen, rollenBekannt } = registerRollenFuerSpiegel(companyId, gespeichert.rows);
  if (personen.length > 0) await masterData("POST", "/internal/companies/register-roles", { companyId, personen, rollenBekannt, quelle, gesehenAt });
}

/**
 * Firmen-Verflechtungen V5 (docs/PLAN_VERFLECHTUNGEN.md §3, §7 V5): Geschaeftsfuehrer
 * als Personen und Rollen sowie die normalisierte Adresse in master-data spiegeln,
 * damit sie im Netz erscheinen. Wirft bei Fehlern; Aufrufer entscheiden.
 */
export async function spiegleStructuredContentNachMasterData(
  result: StructuredContentResult,
  gesehenAt: string,
  quelle: string,
): Promise<void> {
  // Gleiche Bereinigung wie beim Schreiben (kein „Amtsgericht Hamburg“ im Rollen-Netz).
  result = stammdatenEingangBereinigen(result).wert;
  // Ein Ergebnis ohne Personen schliesst keine Rolle.
  if ((result.managingDirectors ?? []).length > 0) await spiegleRegisterrollen(result.companyId, gesehenAt, quelle);
  // Adresse normalisiert ablegen (Kante ADRESSE im Netz): Original bleibt als Anzeige.
  if (result.street || result.zipCode) {
    await masterData("POST", "/internal/companies/address", {
      companyId: result.companyId,
      strasse: result.street ?? null,
      hausnummer: result.houseNumber ?? null,
      plz: result.zipCode ?? null,
      ort: result.city ?? null,
      quelle,
      gesehenAt,
    });
  }
}

const applyStructuredContent: ApplyFn = async (pool, event, log) => {
  const data = event.data as
    | PersistEvent<StructuredContentResult>
    | undefined;
  if (!data) throw new Error("empty payload");
  const { result, computedAt, tenantId, runId } = data;
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!computedAt) throw new Error("missing computedAt");

  const updatedAt = new Date(computedAt);

  const geltend = await schreibeStructuredContent(pool, result, updatedAt, log, { runId: runId ?? null, tenantId: tenantId ?? null });
  // Bestelldatum bei Bedarf: War der Bestand neuer (z. B. SI aus dem Register-Delta), bleiben
  // mitgelieferte Bestelldaten aus dem chronologischen Abdruck trotzdem erhalten. In jedem
  // Fall merkt sich der Gateway, dass der Abdruck gelesen wurde.
  await bestelldatenNebenweg(pool, result, log, !geltend);
  if (!geltend) return;

  // Firmen-Verflechtungen V5: Rollen-/Adress-Spiegel nach master-data, nur bei
  // aktivem Org-Feature; Fehler hier lassen den Persist unberuehrt.
  try {
    if (tenantId && (await featureEnabledForEventTenant(getGatewayPool(), tenantId, "verflechtungen"))) {
      // Der geltende Stand, nicht das Ergebnis des Laufs: Ein nur ergaenzender Abdruck aendert auch im Netz nichts.
      await spiegleStructuredContentNachMasterData(geltend, data.computedAt, "structured-content");
    }
  } catch (err) {
    log.warn({ companyId: result.companyId, err: (err as Error).message }, "[verflechtungen] Rollen-Spiegel fehlgeschlagen");
  }

  // Z8 (2026-10-13): structured-content verbucht nichts mehr — die Verarbeitung
  // haengt am Firmenprofil (siehe withTierGate/company-profile). Register-
  // fehler, fehlende Jahresabschluesse oder Firmen ohne Register (AT/UK/WEB)
  // verhindern damit keine Abrechnung mehr.
};

const VERBUCHTE_STUFEN = new Set<string>(["website", "company-profile", "company-contact", "company-email", "company-publication", "structured-content"]);

/** Z8/Z10 — verarbeitete Firma verbuchen, sobald eine Pool-Stufe fuer den
 *  Tenant tatsaechlich gespeichert wurde (nicht bei uebersprungen). Andere
 *  Stufen als das Profil zaehlen nur, wenn ein Firmenprofil existiert (ohne
 *  erreichbare Website wird nichts berechnet). Best-effort. */
async function aufnahmeNachProfil(event: CloudEvent<PersistEvent<unknown>>, source: string, log: typeof logger): Promise<void> {
  const data = event.data as PersistEvent<{ companyId?: string }> | undefined;
  const tenantId = data?.tenantId;
  const companyId = data?.result?.companyId;
  if (!tenantId || !companyId) return;
  if (source !== "company-profile") {
    try {
      const r = await getProducerPool("company-profile").query(`SELECT 1 FROM "CompanyProfile" WHERE id = $1 LIMIT 1`, [companyId]);
      if ((r.rowCount ?? 0) === 0) return;
    } catch (err) {
      log.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "[aufnahme] Profil-Pruefung fehlgeschlagen");
      return;
    }
  }
  await recordUsage(getGatewayPool(), log, {
    tenantId,
    actorId: (data as { actorId?: string | null } | undefined)?.actorId ?? null,
    companyId,
    source,
  });
}

/** `tenant.persist.website.v1` — emitted by the local website
 *  compute-worker. Carries both rows so this handler does a single
 *  transactional upsert (Website + CompanySerp). */
interface WebsiteResult {
  companyId: string;
  serp?: {
    url?: string | null;
    companyNickname?: string | null;
    category?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    address?: string | null;
    phone?: string | null;
    rating?: number | null;
    reviewCount?: number | null;
  };
  website?: {
    url?: string | null;
    siteName?: string | null;
    description?: string | null;
    tags?: string[];
    socialLinks?: Array<{ platform: string; url: string }>;
    /** Firmenlogos (docs/PLAN_FIRMENLOGOS.md): Zeichen und Wortmarke als Base64; prueft und speichert lib/firmen-logos.ts. */
    logos?: unknown[];
    logoGeprueft?: boolean;
  };
  /** v0.1.60 — LLM-judge audit trail. Persisted to the gateway's
   *  WebsiteJudgment table (NOT the producer's website DB) so the
   *  metadata is available for "why did the LLM pick X" debugging
   *  + future explainable-UI surfaces. Always present from v0.1.60
   *  producers; older producers omit it and we just skip the audit
   *  write. */
  judgment?: {
    matchIndex: number | null;
    confidence: "high" | "medium" | "low" | null;
    reasoning: string;
    candidatesConsidered: number;
  };
}

/**
 * Firmenlogos (docs/PLAN_FIRMENLOGOS.md, LG2) aus dem Website-Ereignis uebernehmen. Laeuft NACH
 * dem Schreiben der Website-Zeile und ausserhalb des Tier-Gates: Ein Logo haengt nicht am
 * KI-Modell, und fuer schon aufbereitete Firmen verwirft das Gate die Zeile als „frisch“, das
 * Logo soll trotzdem ankommen. Ein Fehler hier (Speicher nicht erreichbar) laesst das Ereignis
 * gelten; das Logo kommt mit dem naechsten Lauf.
 */
const LOGOS_ROUTING_KEY = "tenant.persist.website-logos.v1";

function mitLogos(inner: ApplyFn): ApplyFn {
  return async (pool, event, log) => {
    await inner(pool, event, log);
    const data = event.data as PersistEvent<WebsiteResult> | undefined;
    const companyId = data?.result?.companyId;
    const logos = data?.result?.website?.logos;
    if (!companyId || !Array.isArray(logos) || logos.length === 0) return;
    try {
      const { logosUebernehmen } = await import("./firmen-logos");
      const r = await logosUebernehmen(companyId, logos, { pool });
      if (r.ruht) return;
      log.info({ companyId, gespeichert: r.gespeichert, verworfen: r.verworfen }, "logos persist ✓");
    } catch (err) {
      log.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "logos persist fehlgeschlagen (Website-Zeile bleibt gueltig)");
    }
  };
}

/**
 * `tenant.persist.website-logos.v1`: nur Logos, ohne Website-Zeile (Nachlauf der Website-Stufe
 * fuer schon aufbereitete Firmen ohne Logo). Eigener Typ, weil ein website.v1-Ereignis ohne
 * Adresse als „keine Website gefunden“ zaehlt und die Frische der Stufe neu setzt. Wirft nie:
 * Logos haengen an keiner Stufe.
 */
const applyWebsiteLogos: ApplyFn = async (pool, event, log) => {
  const data = event.data as PersistEvent<{ companyId?: string; logos?: unknown[] }> | undefined;
  const companyId = data?.result?.companyId;
  const logos = data?.result?.logos;
  if (!companyId || !Array.isArray(logos) || logos.length === 0) return;
  try {
    const { logosUebernehmen } = await import("./firmen-logos");
    const r = await logosUebernehmen(companyId, logos, { pool });
    if (r.ruht) return;
    log.info({ companyId, gespeichert: r.gespeichert, verworfen: r.verworfen }, "logos persist ✓ (Nachlauf)");
  } catch (err) {
    log.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "logos persist fehlgeschlagen (Nachlauf)");
  }
};

const applyWebsite: ApplyFn = async (pool, event, log) => {
  const data = event.data as PersistEvent<WebsiteResult> | undefined;
  if (!data) throw new Error("empty payload");
  const { result, computedAt, tenantId, runId } = data;
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!computedAt) throw new Error("missing computedAt");

  const updatedAt = new Date(computedAt);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (result.serp) {
      const s = result.serp;
      await client.query(
        `INSERT INTO "CompanySerp" (
           "companyId", url, "companyNickname", category, latitude, longitude,
           address, phone, rating, "reviewCount", "createdAt", "updatedAt"
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, NOW(), $11)
         ON CONFLICT ("companyId") DO UPDATE SET
           url = EXCLUDED.url,
           "companyNickname" = EXCLUDED."companyNickname",
           category = EXCLUDED.category,
           latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude,
           address = EXCLUDED.address,
           phone = EXCLUDED.phone,
           rating = EXCLUDED.rating,
           "reviewCount" = EXCLUDED."reviewCount",
           "updatedAt" = EXCLUDED."updatedAt"
         WHERE EXCLUDED."updatedAt" > "CompanySerp"."updatedAt"`,
        [
          result.companyId,
          vollstaendigeAdresse(s.url) ?? s.url ?? null,
          s.companyNickname ?? null,
          s.category ?? null,
          s.latitude ?? null,
          s.longitude ?? null,
          s.address ?? null,
          s.phone ?? null,
          s.rating ?? null,
          s.reviewCount ?? null,
          updatedAt,
        ],
      );
    }

    if (result.website) {
      const w = result.website;
      await client.query(
        `INSERT INTO "Website" (
           "companyId", url, "siteName", description, tags, "socialLinks",
           "createdAt", "updatedAt"
         )
         VALUES ($1,$2,$3,$4,$5,$6, NOW(), $7)
         ON CONFLICT ("companyId") DO UPDATE SET
           url = EXCLUDED.url,
           "siteName" = EXCLUDED."siteName",
           description = EXCLUDED.description,
           tags = EXCLUDED.tags,
           "socialLinks" = EXCLUDED."socialLinks",
           "updatedAt" = EXCLUDED."updatedAt"
         WHERE EXCLUDED."updatedAt" > "Website"."updatedAt"`,
        [
          result.companyId,
          vollstaendigeAdresse(w.url) ?? w.url ?? null,
          w.siteName ?? null,
          w.description ?? null,
          w.tags ?? [],
          // v0.1.358 — Social-Links als JSONB. Array von { platform, url }.
          w.socialLinks ? JSON.stringify(w.socialLinks) : null,
          updatedAt,
        ],
      );
    }

    await client.query("COMMIT");
    log.info(
      {
        runId,
        tenantId,
        companyId: result.companyId,
        serp: !!result.serp,
        website: !!result.website,
        judgment: !!result.judgment,
      },
      "website persist ✓",
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // v0.1.60 — write the LLM-judge audit row to the gateway's audit DB
  // (separate from the producer's website DB; see WebsiteJudgment
  // schema rationale). Best-effort: a judgment-write failure should
  // never roll back the actual website data we just persisted.
  if (result.judgment) {
    try {
      const j = result.judgment;
      await getGatewayPool().query(
        `INSERT INTO "WebsiteJudgment" (
           "companyId", "matchIndex", confidence, reasoning,
           "candidatesConsidered", "judgedAt", "updatedAt"
         )
         VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
         ON CONFLICT ("companyId") DO UPDATE SET
           "matchIndex" = EXCLUDED."matchIndex",
           confidence = EXCLUDED.confidence,
           reasoning = EXCLUDED.reasoning,
           "candidatesConsidered" = EXCLUDED."candidatesConsidered",
           "judgedAt" = NOW(),
           "updatedAt" = NOW()`,
        [
          result.companyId,
          j.matchIndex,
          j.confidence,
          j.reasoning,
          j.candidatesConsidered,
        ],
      );
    } catch (err) {
      log.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          companyId: result.companyId,
        },
        "WebsiteJudgment write failed (best-effort)",
      );
    }
  }
};

/** `tenant.persist.company-publication.v1` payload — emitted by the
 *  local company-publication compute-worker. One event per company,
 *  carrying every Jahresabschluss publication the scrape produced.
 *
 *  The publication table is keyed `(companyId, name, year)`; child
 *  tables (SalesVolume, RevenueVolume, TotalAssetsVolume,
 *  StateOfAffairsAggregate) are 1:1 against the parent and replaced
 *  whole-cloth on each upsert (legacy producer did the same — no
 *  stable per-row child key beyond the parent). */
interface CompanyPublicationsResult {
  companyId: string;
  publications: Array<{
    name: string;
    year: number;
    begin: string;
    end: string;
    employeeCount?: number;
    /** K1: einzel | konzern. */
    art?: string;
    /** K4: Toechter, Konzernmutter, Geschaeftsfuehrung aus dem Konzernabschluss. */
    konzern?: KonzernAngabenEingang;
    salesVolume?: { value: number; currency: string };
    revenueVolume?: { value: number; currency: string };
    totalAssets?: { value: number; currency: string };
    stateOfAffairs?: {
      topic?: string;
      bullets?: string[];
      guidance?: string[];
      // v0.1.197 — `category` is the LLM-assigned Bilanz-Kategorie
      // (bilanzsumme | aktiva | passiva | guv | sonstiges).
      // Optional on the wire so producers built against the older
      // contract still round-trip cleanly.
      kpis?: Array<{
        name: string;
        value: string;
        period?: string;
        category?: string;
      }>;
      risksOpportunities?: string[];
      isRelevant?: boolean;
    };
  }>;
}

/**
 * Apply a company-publication persist event. Per-publication
 * last-write-wins on the parent row by `(companyId, name, year)`,
 * children replaced when the parent updates. Single transaction
 * per publication (a partial-row failure for one Jahresabschluss
 * doesn't roll back the others).
 *
 * The state-of-affairs payload is stored as JSONB in a single
 * column rather than mapped to a typed schema — the LLM output's
 * inner shape evolves and last-write-wins is the right semantics
 * for the whole blob anyway.
 */
// v0.1.426 — PB2b: Rohbloecke der Jahresabschluesse + lokale Embeddings.
//
// Zentraler Suchkorpus fuer ALLE Nutzer (Bundesanzeiger-Daten sind
// oeffentlich und im Datenmodell geteilt). Der verarbeitende Nutzer
// embeddet lokal (embeddinggemma, 768-dim) und schickt Batches von 100
// Bloecken; Replace-Semantik ueber runId: JEDER Batch loescht zuerst alle
// Zeilen der Firma aus fremden Runs — dadurch ist die Reihenfolge der
// Batches egal und Redelivery idempotent (PK-Upsert je (company,run,ordinal)).
//
// Schema wird lazy angelegt (CREATE TABLE IF NOT EXISTS) — die Producer-
// Migrationskette bleibt unberuehrt. pgvector ist bewusst NICHT noetig:
// Vektoren liegen als REAL[]; das Reranking macht der Suchende clientseitig
// ueber die BM25-Kandidaten (haelt die zentrale DB frei von ANN-Indizes).
let publicationBlocksSchemaReady = false;

const applyPublicationBlocks: ApplyFn = async (pool, event, log) => {
  const data = event.data as
    | PersistEvent<{
        companyId: string;
        runId: string;
        batchIndex: number;
        batchCount: number;
        blocks: Array<{
          year: number | null;
          docName: string | null;
          sourceUrl: string | null;
          ordinal: number;
          type: string;
          text: string;
          embedding: number[] | null;
        }>;
      }>
    | undefined;
  if (!data) throw new Error("empty payload");
  const { result } = data;
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!result.runId) throw new Error("missing result.runId");
  const blocks = result.blocks ?? [];

  const client = await pool.connect();
  try {
    if (!publicationBlocksSchemaReady) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS "PublicationBlock" (
          "companyId"  TEXT NOT NULL,
          "runId"      TEXT NOT NULL,
          ordinal      INT  NOT NULL,
          year         INT,
          "docName"    TEXT,
          "sourceUrl"  TEXT,
          type         TEXT NOT NULL,
          text         TEXT NOT NULL,
          tsv          TSVECTOR,
          embedding    REAL[],
          "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY ("companyId", "runId", ordinal)
        );
      `);
      await client.query(
        `CREATE INDEX IF NOT EXISTS pb_company_idx ON "PublicationBlock"("companyId");`,
      );
      await client.query(
        `CREATE INDEX IF NOT EXISTS pb_tsv_idx ON "PublicationBlock" USING GIN(tsv);`,
      );
      publicationBlocksSchemaReady = true;
    }

    await client.query("BEGIN");
    // Replace: alles von FREMDEN Runs weg — reihenfolge-/redelivery-sicher.
    await client.query(
      `DELETE FROM "PublicationBlock" WHERE "companyId" = $1 AND "runId" <> $2`,
      [result.companyId, result.runId],
    );
    for (const b of blocks) {
      await client.query(
        `INSERT INTO "PublicationBlock"
           ("companyId", "runId", ordinal, year, "docName", "sourceUrl",
            type, text, tsv, embedding, "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
                 to_tsvector('german', $8), $9, NOW())
         ON CONFLICT ("companyId", "runId", ordinal) DO UPDATE SET
           text = EXCLUDED.text,
           tsv = EXCLUDED.tsv,
           embedding = EXCLUDED.embedding,
           "updatedAt" = NOW()`,
        [
          result.companyId,
          result.runId,
          b.ordinal,
          b.year,
          b.docName,
          b.sourceUrl,
          b.type === "table" ? "table" : "text",
          String(b.text ?? "").slice(0, 20000),
          Array.isArray(b.embedding) ? b.embedding : null,
        ],
      );
    }
    await client.query("COMMIT");
    log.info(
      {
        companyId: result.companyId,
        batch: `${result.batchIndex + 1}/${result.batchCount}`,
        blocks: blocks.length,
      },
      "publication blocks applied",
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
};

const applyCompanyPublication: ApplyFn = async (pool, event, log) => {
  const data = event.data as
    | PersistEvent<CompanyPublicationsResult>
    | undefined;
  if (!data) throw new Error("empty payload");
  const { result, computedAt, tenantId, runId } = data;
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!computedAt) throw new Error("missing computedAt");
  const updatedAt = new Date(computedAt);

  let upsertedCount = 0;
  let skippedCount = 0;

  for (const pub of result.publications ?? []) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Parent row. RETURNING id picks up the autoincrement key for
      // children; a no-op `DO UPDATE SET id = id` (instead of `DO
      // NOTHING`) makes RETURNING fire even when the row already
      // exists — we need that id whether we update or skip the
      // children.
      const parentRes = await client.query<{ id: number }>(
        `INSERT INTO "CompanyPublication"
           ("companyId", name, year, "begin", "end",
            "employeeCount", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6, NOW(), $7)
         ON CONFLICT ("companyId", name, year) DO UPDATE
         SET "begin" = EXCLUDED."begin",
             "end" = EXCLUDED."end",
             "employeeCount" = EXCLUDED."employeeCount",
             "updatedAt" = EXCLUDED."updatedAt"
         WHERE EXCLUDED."updatedAt" > "CompanyPublication"."updatedAt"
         RETURNING id`,
        [
          result.companyId,
          pub.name,
          pub.year,
          new Date(pub.begin),
          new Date(pub.end),
          pub.employeeCount ?? null,
          updatedAt,
        ],
      );

      if (parentRes.rowCount === 0) {
        // Existing row newer than our compute. Skip children too.
        await client.query("ROLLBACK");
        skippedCount++;
        continue;
      }

      const publicationId = parentRes.rows[0].id;

      // v0.1.218 — Per-Feld konditionaler Delete-then-Insert. Vorher
      // wurden alle vier Child-Tabellen unconditional gewipt, BEVOR
      // der konditionale Insert lief. Folge: Wenn ein Producer-Re-Run
      // nur die Volumes lieferte (LLM-Lagebericht hat z. B. nichts neues
      // gefunden, `pub.stateOfAffairs === undefined`), wurde der
      // bestehende StateOfAffairsAggregate inklusive KPIs gelöscht und
      // nicht ersetzt → Datenverlust.
      //
      // Neue Semantik: für jedes Feld gilt "Replace-all" NUR wenn das
      // Feld im Event tatsächlich gesetzt ist. Felder, die der Producer
      // diesmal nicht produziert hat, bleiben unangetastet — frühere
      // Werte überleben den Re-Run.
      if (pub.salesVolume) {
        await client.query(
          `DELETE FROM "SalesVolume" WHERE "companyPublicationId" = $1`,
          [publicationId],
        );
        await client.query(
          `INSERT INTO "SalesVolume"
             (value, currency, "companyPublicationId", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, NOW(), NOW())`,
          [pub.salesVolume.value, pub.salesVolume.currency, publicationId],
        );
      }
      if (pub.revenueVolume) {
        await client.query(
          `DELETE FROM "RevenueVolume" WHERE "companyPublicationId" = $1`,
          [publicationId],
        );
        await client.query(
          `INSERT INTO "RevenueVolume"
             (value, currency, "companyPublicationId", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, NOW(), NOW())`,
          [pub.revenueVolume.value, pub.revenueVolume.currency, publicationId],
        );
      }
      if (pub.totalAssets) {
        await client.query(
          `DELETE FROM "TotalAssetsVolume" WHERE "companyPublicationId" = $1`,
          [publicationId],
        );
        await client.query(
          `INSERT INTO "TotalAssetsVolume"
             (value, currency, "companyPublicationId", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, NOW(), NOW())`,
          [pub.totalAssets.value, pub.totalAssets.currency, publicationId],
        );
      }
      if (pub.stateOfAffairs) {
        // StateOfAffairsAggregate + StateOfAffairsKPI (children über
        // FK CASCADE bzw. expliziten DELETE per aggregateId). Wir
        // löschen den Aggregate-Row; je nach Schema wird der KPI-
        // Subtable CASCADE-gelöscht. Falls die FK kein ON DELETE
        // CASCADE hat: defensive expliziter Wipe darunter.
        await client.query(
          `DELETE FROM "StateOfAffairsAggregate" WHERE "companyPublicationId" = $1`,
          [publicationId],
        );
        // StateOfAffairsAggregate has typed columns + a separate
        // StateOfAffairsKPI child table. Topic is a Postgres enum
        // (Topic) — we cast through ::text so the LLM can emit any
        // string and we accept it; if it's not a valid enum value
        // the INSERT throws and the per-publication catch falls
        // through. Fields the LLM omits get DB defaults.
        // The Topic Postgres enum was created with UPPERCASE values
        // (NOTHING/ECONOMIC_STATE/FORECAST/ALL) but the producer +
        // LLM schema emit lowercase variants. Normalize here so the
        // INSERT doesn't throw `invalid input value for enum "Topic"`
        // and roll back the whole publication (which silently swallowed
        // KPIs + Lagebericht on every persist run since v0.1.0).
        const normalisedTopic = String(pub.stateOfAffairs.topic ?? "nothing")
          .toUpperCase();
        const aggRes = await client.query<{ id: number }>(
          `INSERT INTO "StateOfAffairsAggregate"
             ("isRelevant", topic, bullets, guidance, "risksOpportunities",
              "companyPublicationId", "createdAt", "updatedAt")
           VALUES ($1, $2::"Topic", $3, $4, $5, $6, NOW(), NOW())
           RETURNING id`,
          [
            pub.stateOfAffairs.isRelevant ?? false,
            normalisedTopic,
            pub.stateOfAffairs.bullets ?? [],
            pub.stateOfAffairs.guidance ?? [],
            pub.stateOfAffairs.risksOpportunities ?? [],
            publicationId,
          ],
        );
        const aggregateId = aggRes.rows[0].id;
        for (const kpi of pub.stateOfAffairs.kpis ?? []) {
          // v0.1.197 — accept the LLM-assigned `category` if the
          // producer emitted it. Producers pre-v0.1.197 don't include
          // the field; we write NULL and the desktop falls back to its
          // legacy name-heuristic. Future migrations can backfill
          // category from the heuristic if we want a clean DB later.
          await client.query(
            `INSERT INTO "StateOfAffairsKPI"
               (name, value, period, category, "aggregateId", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
            [
              kpi.name,
              kpi.value,
              kpi.period ?? null,
              kpi.category ?? null,
              aggregateId,
            ],
          );
        }
      }

      await client.query("COMMIT");
      upsertedCount++;

      // K4: Angaben aus dem Konzernabschluss (eigene Tabellen, best-effort,
      // nach dem COMMIT — ein Fehler hier laesst die Publikation stehen).
      if (pub.konzern && Array.isArray(pub.konzern.toechter) && Array.isArray(pub.konzern.geschaeftsfuehrung)) {
        try {
          const k = await schreibeKonzernAngaben(
            pool, log, result.companyId, pub.name, pub.year ?? null, pub.konzern,
          );
          log.info(
            { runId, companyId: result.companyId, year: pub.year, toechter: k.toechter, treffer: k.treffer },
            "[konzern] angaben gespeichert",
          );
        } catch (err) {
          log.warn({ runId, companyId: result.companyId, year: pub.year, err: (err as Error).message }, "[konzern] angaben nicht gespeichert (best-effort)");
        }
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      log.error(
        {
          runId,
          tenantId,
          companyId: result.companyId,
          year: pub.year,
          name: pub.name,
          err: err instanceof Error ? err.message : String(err),
        },
        "company-publication: skipping bad publication, continuing batch",
      );
    } finally {
      client.release();
    }
  }

  log.info(
    {
      runId,
      tenantId,
      companyId: result.companyId,
      upserted: upsertedCount,
      skipped: skippedCount,
      total: result.publications?.length ?? 0,
    },
    "company-publication persist ✓",
  );
};

// =============================================================================
// website-research (Stellen, Karriereseite, Expansionen/Ausschreibungen)
// =============================================================================
//
// `tenant.persist.website-research.v1` vom Website-Producer (docs/PLAN_RECHERCHE_PERSIST.md).
// Bis 2026-10-30 kamen diese Daten als `tenant.persist.company-evaluation.v1`
// und landeten in der Evaluation-DB; der Bewertungs-Producer ist seit v0.1.829
// abgeklemmt. Jetzt: Website-DB (JobPosting, DeepResearch, CompanyKarriere).
//
// Semantik je Liste: Array (auch leer) = Pipeline lief erfolgreich, Ergebnis
// ERSETZT den Bestand; fehlt = nicht gelaufen oder gescheitert, Bestand bleibt.
// Kein Tier-Gate: die Laeufe sind ausdruecklich angestossen oder an den
// Website-Lauf gekoppelt (das Gate sperrte sie 30 Tage, Befund Muenstermann).

interface WebsiteResearchResult {
  companyId: string;
  deepResearches?: Array<{
    company?: string;
    type: string;
    title: string;
    country?: string;
    value?: string;
    date?: string;
    url: string;
    citations: string[];
  }>;
  jobPostings?: Array<{
    title: string;
    location?: string;
    workingModel?: string;
    description?: string;
    requirements: string[];
    technologies: string[];
    benefits?: string[];
    sourceUrl: string;
    releaseDate?: Date | string;
  }>;
  /** Karriereseite: Leistungen fuer Beschaeftigte; eine Zeile je Firma. */
  karriere?: { benefits: string[]; quelleUrl: string | null; auszug: string | null };
  /** Website-Themen (docs/PLAN_THEMEN.md): Liste = geprueft (ersetzt), fehlt = nicht gelaufen. */
  themen?: Array<{
    schluessel: string;
    name: string;
    status: "gefunden" | "nicht_gefunden" | "unklar";
    zitat: string | null;
    quelleUrl: string | null;
    ueberschrift: string | null;
    begruendung: string | null;
  }>;
}

/** Spalte benefits und Tabelle CompanyKarriere in der Website-DB sicherstellen
 *  (Prisma-Migration 20261022120000 des Producers; der laeuft beim Nutzer ohne DB
 *  und migriert die Cloud-Datenbank nie). */
let stellenSchemaBereit = false;
async function ensureStellenSchema(client: { query: (q: string, p?: unknown[]) => Promise<unknown> }): Promise<void> {
  if (stellenSchemaBereit) return;
  await client.query(`ALTER TABLE "JobPosting" ADD COLUMN IF NOT EXISTS benefits TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`);
  await client.query(`CREATE TABLE IF NOT EXISTS "CompanyKarriere" (
    "companyId" TEXT PRIMARY KEY, benefits TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], "quelleUrl" TEXT, auszug TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  // Website-Themen (docs/PLAN_THEMEN.md §2): Befund je Firma und Thema.
  await client.query(`CREATE TABLE IF NOT EXISTS "CompanyThema" (
    "companyId" TEXT NOT NULL, schluessel TEXT NOT NULL, name TEXT NOT NULL,
    status TEXT NOT NULL, zitat TEXT, "quelleUrl" TEXT, ueberschrift TEXT, begruendung TEXT,
    "erstgesehenAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("companyId", schluessel))`);
  // 2026-11-06 (Joyce): Befunde gehoeren dem Nutzer, dessen Themen geprueft
  // wurden. Ein Lauf ueberschreibt nie fremde Befunde, gelesen wird nur der
  // eigene Stand. Altbestand ohne Nutzer bleibt mit actorId '' unsichtbar und
  // wird beim naechsten Lauf je Nutzer neu geschrieben.
  await client.query(`ALTER TABLE "CompanyThema" ADD COLUMN IF NOT EXISTS "actorId" TEXT NOT NULL DEFAULT ''`);
  await client.query(`DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
         WHERE c.relname = 'CompanyThema' AND i.indisprimary AND a.attname = 'actorId') THEN
        ALTER TABLE "CompanyThema" DROP CONSTRAINT IF EXISTS "CompanyThema_pkey";
        ALTER TABLE "CompanyThema" ADD PRIMARY KEY ("companyId", "actorId", schluessel);
      END IF;
    END $$`);
  await client.query(`CREATE INDEX IF NOT EXISTS "CompanyThema_actor_idx" ON "CompanyThema" ("actorId", schluessel, status)`);
  stellenSchemaBereit = true;
}

const applyWebsiteResearch: ApplyFn = async (pool, event, log) => {
  const data = event.data as PersistEvent<WebsiteResearchResult> | undefined;
  if (!data) throw new Error("empty payload");
  const { result, computedAt, tenantId, runId } = data;
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!computedAt) throw new Error("missing computedAt");
  const companyId = result.companyId;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await ensureStellenSchema(client);

    if (Array.isArray(result.deepResearches)) {
      await client.query(`DELETE FROM "DeepResearch" WHERE "companyId" = $1`, [companyId]);
      for (const dr of result.deepResearches) {
        if (dr.type === "NONE") continue;
        await client.query(
          `INSERT INTO "DeepResearch"
             (id, company, type, title, country, value, date, url, citations,
              "companyId", "createdAt", "updatedAt")
           VALUES (gen_random_uuid()::text,
                   $1, $2::"DeepResearchType", $3, $4, $5, $6, $7, $8,
                   $9, NOW(), NOW())`,
          [dr.company ?? null, dr.type, dr.title, dr.country ?? null, dr.value ?? null, dr.date ?? null, dr.url, dr.citations ?? [], companyId],
        );
      }
    }

    if (Array.isArray(result.jobPostings)) {
      // Erstsichtung je Stelle erhalten (Titel + Quelle), damit der Neuheiten-Takt
      // nur wirklich neue Anzeigen meldet.
      const vorher = await client.query<{ title: string; sourceUrl: string; createdAt: Date }>(
        `SELECT title, "sourceUrl", "createdAt" FROM "JobPosting" WHERE "companyId" = $1`,
        [companyId],
      );
      const erstgesehen = new Map<string, Date>();
      for (const r of vorher.rows) erstgesehen.set(`${r.title.trim().toLowerCase()}|${r.sourceUrl.trim().toLowerCase()}`, r.createdAt);
      await client.query(`DELETE FROM "JobPosting" WHERE "companyId" = $1`, [companyId]);
      for (const jp of result.jobPostings) {
        const alt = erstgesehen.get(`${jp.title.trim().toLowerCase()}|${jp.sourceUrl.trim().toLowerCase()}`) ?? null;
        await client.query(
          `INSERT INTO "JobPosting"
             (id, title, location, "workingModel", description,
              requirements, technologies, benefits, "sourceUrl", "releaseDate",
              "companyId", "createdAt", "updatedAt")
           VALUES (gen_random_uuid()::text,
                   $1, $2, $3, $4, $5, $6, $7, $8, $9,
                   $10, COALESCE($11, NOW()), NOW())`,
          [
            jp.title, jp.location ?? null, jp.workingModel ?? null, jp.description ?? null,
            jp.requirements ?? [], jp.technologies ?? [], jp.benefits ?? [], jp.sourceUrl,
            jp.releaseDate ? new Date(jp.releaseDate) : null, companyId, alt,
          ],
        );
      }
    }

    // Themen gehoeren dem Nutzer, dessen Producer gelaufen ist (data.actorId,
    // seit website-Producer 2026-11-06). Ohne actorId (aeltere Producer) landen
    // sie im unsichtbaren Topf '' und ueberschreiben niemanden.
    const themenActor = typeof (data as { actorId?: unknown }).actorId === "string" ? String((data as { actorId?: string }).actorId) : "";
    if (Array.isArray(result.themen)) {
      // Erstsichtung je Thema bleibt erhalten (Alarm "neu gefunden"); der Lauf ersetzt nur den Stand DIESES Nutzers.
      const vorher = await client.query<{ schluessel: string; status: string; erstgesehenAt: Date | null; createdAt: Date }>(
        `SELECT schluessel, status, "erstgesehenAt", "createdAt" FROM "CompanyThema" WHERE "companyId" = $1 AND "actorId" = $2`,
        [companyId, themenActor],
      );
      const erst = new Map(vorher.rows.map((r) => [r.schluessel, r.status === "gefunden" ? (r.erstgesehenAt ?? r.createdAt) : null]));
      const angelegt = new Map(vorher.rows.map((r) => [r.schluessel, r.createdAt]));
      await client.query(`DELETE FROM "CompanyThema" WHERE "companyId" = $1 AND "actorId" = $2`, [companyId, themenActor]);
      for (const t of result.themen) {
        if (!t.schluessel || !t.name) continue;
        await client.query(
          `INSERT INTO "CompanyThema" ("companyId", "actorId", schluessel, name, status, zitat, "quelleUrl", ueberschrift, begruendung, "erstgesehenAt", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11, NOW()), NOW())`,
          [
            companyId, themenActor, t.schluessel, t.name, t.status, t.zitat ?? null, t.quelleUrl ?? null, t.ueberschrift ?? null, t.begruendung ?? null,
            t.status === "gefunden" ? (erst.get(t.schluessel) ?? new Date()) : null,
            angelegt.get(t.schluessel) ?? null,
          ],
        );
      }
    }

    if (result.karriere) {
      await client.query(
        `INSERT INTO "CompanyKarriere" ("companyId", benefits, "quelleUrl", auszug, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, NOW(), NOW())
         ON CONFLICT ("companyId") DO UPDATE SET benefits = EXCLUDED.benefits, "quelleUrl" = EXCLUDED."quelleUrl", auszug = EXCLUDED.auszug, "updatedAt" = NOW()`,
        [companyId, result.karriere.benefits ?? [], result.karriere.quelleUrl ?? null, result.karriere.auszug ?? null],
      );
    }

    await client.query("COMMIT");

    // Bestandssuche S2 (docs/PLAN_BESTANDSSUCHE.md): Belege nach SuchBlock spiegeln, best-effort.
    const warn = (m: string) => log.warn({ companyId }, m);
    if (Array.isArray(result.jobPostings)) await suchbloeckeErsetzenLeise(companyId, "stelle", stellenBloecke(result.jobPostings), warn);
    if (Array.isArray(result.themen) && themenActor) await suchbloeckeErsetzenLeise(companyId, "thema", themenBloecke(result.themen.map((t) => ({ ...t, updatedAt: computedAt }))), warn, themenActor);
    if (result.karriere) await suchbloeckeErsetzenLeise(companyId, "karriere", karriereBloecke({ ...result.karriere, updatedAt: computedAt }), warn);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Manueller Recherche-Lauf: Anzahl ins Protokoll; der Website-Producer gilt
  // damit als fertig (er schickt in diesem Modus kein eigenes Website-Persist).
  if (researchFeaturesAusSource(event.source)) {
    await laufAbschliessen(companyId, event.source, {
      jobs: Array.isArray(result.jobPostings) ? result.jobPostings.length : undefined,
      expansion: Array.isArray(result.deepResearches) ? result.deepResearches.length : undefined,
      themen: Array.isArray(result.themen) ? result.themen.filter((t) => t.status === "gefunden").length : undefined,
    });
  }
  log.info(
    {
      runId,
      tenantId,
      companyId,
      jobs: Array.isArray(result.jobPostings) ? result.jobPostings.length : "-",
      expansion: Array.isArray(result.deepResearches) ? result.deepResearches.length : "-",
      karriere: Boolean(result.karriere),
      themen: Array.isArray(result.themen) ? result.themen.length : "-",
    },
    "website-research persist ✓",
  );
};

// =============================================================================
// company-contact
// =============================================================================
//
// §8.v3 Phase 3 — gateway-side reconciliation port. The desktop's
// compute-worker scrapes + LLM-extracts raw observations (no DB), bundles
// them into a single persist event per company per dispatch, and forwards
// here. The reconciliation logic itself (Person identity merge, Employment
// projection, Fact rollup, Signal emission, TTL cleanup) is the original
// company-contact code vendored under `lib/contact-extraction/` with one
// edit: the prisma client now points at the gateway-local
// `ava_company_contact` MPG schema.
//
// Why prisma rather than raw pg: the reconciliation is the most subtle code
// in the codebase (700+ lines of merge/score/dedup logic). A raw-pg port
// would multiply the surface area for behaviour drift. The gateway already
// runs against the same MPG cluster; one extra prisma client is cheap.
//
// Event shape: each event covers one (companyId, source) tuple. Compute can
// emit MULTIPLE events per dispatch (one per agent: website-contact,
// website-people, search) — apply runs independently per event. Order
// doesn't matter because reconciliation is idempotent over observations.

import type { CompanyContactPersistRequest } from "./contact-extraction-apply";

const applyCompanyContact: ApplyFn = async (_pool, event, log) => {
  // Lazy import — pulls in the prisma client + reconciliation graph only
  // when the first contact event arrives, not at every gateway boot.
  const { applyCompanyContactPersist } = await import(
    "./contact-extraction-apply"
  );
  const data = event.data as
    | PersistEvent<CompanyContactPersistRequest["result"]>
    | undefined;
  if (!data) throw new Error("empty payload");
  await applyCompanyContactPersist(data, log);
  // Z3: Das letzte Ereignis der Kontakt-Kette (cleanupTtlMs) schliesst den Lauf
  // ab — danach steht fest, ob ein LinkedIn-Profil zugeordnet war und wie viele
  // Personen es gibt: Stufe fuer die Abrechnung zuordnen.
  if (data.result?.cleanupTtlMs && data.result.companyId) {
    const { stufeZuordnen } = await import("./stufen");
    void stufeZuordnen(getGatewayPool(), data.result.companyId, "kontakt-lauf");
  }
};

/** Stub — for any future producer that lands without an apply yet. */
const stubApply: (producer: ProducerName) => ApplyFn = (producer) =>
  async (_pool, _event, log) => {
    log.warn(
      { producer },
      `${producer} persist handler not yet implemented; event dropped on the floor`,
    );
  };

// ---- Bindings registry ------------------------------------------------------
//
// Each binding is the persist seam for one local producer. `website`
// is absent — it stays on fly with its own prisma client.
//
// Stubs warn-and-drop until the producer's localization lands. They
// stay safe because no compute-worker emits the routing key until the
// producer is registered in the desktop's PRODUCER_REGISTRY.

// v0.1.62 — every binding's apply function is wrapped in withTierGate(stage).
// The gate consults ContentFreshness + tierShouldWrite() before invoking
// the inner apply, and updates ContentFreshness on a successful write.
// Skips emit a "skipped" EntityProgress row (visible on the matrix) and
// ack the AMQP message — nothing to retry, the existing data is canonical.
// Firmen-Verflechtungen (docs/PLAN_VERFLECHTUNGEN.md): structured-content hat
// die Gesellschafterliste mit dem LLM des Nutzers ausgewertet; hier geht das
// Ergebnis (LISTE, UNSICHER, KEINE, FEHLER mit Grund) samt Beleg an master-data,
// wo der Qualitaetsfilter erneut laeuft und Personen zusammengefuehrt werden.
// Ablauf und Fehlerbehandlung: lib/gesellschafterliste-persist.ts.
const applyShareholders: ApplyFn = async (_producerPool, event, log) => {
  // Die Verflechtungen-Tabellen (Kontext, Besuchsliste, Erzwungen) liegen in der Gateway-Datenbank,
  // nicht in der Producer-Datenbank, die der Bus dem Handler uebergibt.
  const pool = getGatewayPool();
  await gesellschafterlisteUebernehmen(event as { transaction?: unknown; data?: unknown }, {
    masterData,
    nachListe: (p) => nachListe(pool, p),
    fruehereGeprueft: (p) => fruehereVermerken(pool, p),
    log,
  });
};

const BINDINGS: ProducerBinding[] = [
  {
    producer: "structured-content",
    routingKey: "tenant.persist.shareholders.v1",
    queue: "db-gateway-persist-shareholders",
    apply: withFeatureGate("structured-content", "verflechtungen", applyShareholders),
  },
  {
    producer: "company-profile",
    routingKey: "tenant.persist.company-profile.v1",
    queue: "db-gateway-persist-company-profile",
    apply: withTierGate("company-profile", applyCompanyProfile),
  },
  {
    producer: "structured-content",
    routingKey: "tenant.persist.structured-content.v1",
    queue: "db-gateway-persist-structured-content",
    apply: withTierGate("structured-content", applyStructuredContent),
  },
  {
    producer: "company-publication",
    routingKey: "tenant.persist.company-publication.v1",
    queue: "db-gateway-persist-company-publication",
    apply: withTierGate("company-publication", applyCompanyPublication),
  },
  {
    producer: "company-publication",
    routingKey: "tenant.persist.company-publication-blocks.v1",
    queue: "db-gateway-persist-company-publication-blocks",
    apply: withTierGate("company-publication", applyPublicationBlocks),
  },
  {
    producer: "website",
    routingKey: "tenant.persist.website-research.v1",
    queue: "db-gateway-persist-website-research",
    apply: applyWebsiteResearch,
  },
  {
    // Uebergang: aeltere Desktop-Versionen schicken Stellen/Expansionen noch
    // unter dem alten Typ. Gleiche Verarbeitung, gleiche Website-DB.
    producer: "website",
    routingKey: "tenant.persist.company-evaluation.v1",
    queue: "db-gateway-persist-company-evaluation",
    apply: applyWebsiteResearch,
  },
  {
    producer: "company-contact",
    routingKey: "tenant.persist.company-contact.v1",
    queue: "db-gateway-persist-company-contact",
    apply: withFeatureGate("company-contact", "kontakte", withTierGate("company-contact", applyCompanyContact)),
  },
  {
    producer: "website",
    routingKey: "tenant.persist.website.v1",
    queue: "db-gateway-persist-website",
    apply: mitLogos(withTierGate("website", applyWebsite)),
  },
  {
    // Firmenlogos ohne Website-Zeile (docs/PLAN_FIRMENLOGOS.md); kein Tier-Gate, kein Fortschritt.
    producer: "website",
    routingKey: LOGOS_ROUTING_KEY,
    queue: "db-gateway-persist-website-logos",
    apply: applyWebsiteLogos,
  },
];

// Sanity: every binding's producer is a known name. (The reverse —
// every producer covered — no longer holds since 3 of them run on
// fly in legacy mode and never emit persist events.)
for (const b of BINDINGS) {
  if (!(PRODUCER_NAMES as readonly string[]).includes(b.producer)) {
    throw new Error(`persist-bus: unknown producer "${b.producer}"`);
  }
}

// ---- Bus ------------------------------------------------------------------

// 2026-10-03 — Ausfall vom 27.09. bis 03.10.: Der AMQPClient aus @ava/event
// verbindet sich nach einem Abbruch selbst neu, haengt dabei aber nur
// Konsumenten wieder an, die ueber SEINE Listener-API registriert sind. Der
// Persist-Bus konsumiert direkt auf dem rohen Kanal (siehe Kommentar unten)
// und war nach dem Wiederverbinden still: Verbindung da, niemand hoert zu.
// Kein Producer-Ergebnis wurde sechs Tage lang gespeichert, /health blieb gruen.
//
// Jetzt: je Bindung ein Zustand mit dem Kanal, auf dem konsumiert wird. Ein
// Waechter prueft alle 15 s, ob der Client einen NEUEN Kanal hat oder der
// Konsument weg ist, und abonniert dann neu. Ist eine Bindung laenger als
// WATCHDOG_EXIT_MS ohne Konsumenten, beendet sich der Prozess; Fly startet die
// Maschine neu (restart on-failure). `status()` speist /health/persist.

type RawChannel = {
  consume: (
    queue: string,
    handler: (msg: { content: Buffer } | null) => void,
  ) => Promise<unknown>;
  ack: (msg: { content: Buffer }) => void;
  assertQueue?: unknown;
};

interface BindungsZustand {
  producer: string;
  queue: string;
  client: AMQPClient;
  kanal: RawChannel | null;
  konsumentAktiv: boolean;
  seit: number;
  letzteNachricht: number | null;
  neuAbonniert: number;
  letzterFehler: string | null;
}

const WAECHTER_MS = 15_000;
const WATCHDOG_EXIT_MS = 5 * 60_000;

class PersistBus {
  private connecting?: Promise<void>;
  private zustaende: BindungsZustand[] = [];
  private waechter?: NodeJS.Timeout;

  /** Idempotent. Connects + binds + subscribes all producer queues. */
  public async ensureConnected(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.zustaende.length === BINDINGS.length) return;

    this.connecting = (async () => {
      const env = loadEnv();
      // Der Waechter laeuft ab dem ersten Versuch: Bleibt eine schon verbundene Bindung ohne
      // Konsument, abonniert er neu oder beendet den Prozess (Neustart durch Fly).
      this.waechterStarten();
      for (const binding of BINDINGS) {
        // Fortsetzbar: Scheitert der Verbindungsaufbau mittendrin, macht der naechste Versuch bei
        // der ersten fehlenden Bindung weiter (keine doppelten Verbindungen).
        if (this.zustaende.some((z) => z.queue === binding.queue)) continue;
        const client = new AMQPClient(binding.queue);
        await client.connect(env.EVENT_BUS_URL);
        const zustand: BindungsZustand = {
          producer: binding.producer,
          queue: binding.queue,
          client,
          kanal: null,
          konsumentAktiv: false,
          seit: Date.now(),
          letzteNachricht: null,
          neuAbonniert: 0,
          letzterFehler: null,
        };
        this.zustaende.push(zustand);
        try {
          await this.abonnieren(binding, zustand);
        } catch (err) {
          // Verbunden, aber ohne Konsument: der Waechter holt das Abonnement nach.
          zustand.letzterFehler = (err as Error).message;
          logger.error({ producer: zustand.producer, err: zustand.letzterFehler }, "persist-bus: abonnieren beim Start fehlgeschlagen, der Waechter versucht es erneut");
        }
      }
    })();

    try {
      await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  /**
   * Start mit Wiederholung. Ausfall 02.–03.12.2026: Nach einem Neustart der Maschine scheiterte der
   * erste Verbindungsaufbau; es gab keinen zweiten Versuch und (ohne Bindungen) auch keinen
   * Waechter. 31 Stunden lang wurde kein Producer-Ergebnis gespeichert, /health blieb gruen.
   * Jetzt: wiederholen, bis alle Bindungen stehen; gelingt das in `fristMs` nicht, endet der Prozess
   * fuer einen sauberen Neustart, und der Betreiber bekommt eine Nachricht.
   */
  public async starten(opts: Partial<StartOptionen> = {}): Promise<"verbunden" | "aufgegeben"> {
    return busStarten({
      verbinden: () => this.ensureConnected(),
      vollstaendig: () => this.zustaende.length === BINDINGS.length,
      ...opts,
    });
  }

  /** Zustand je Bindung fuer /health/persist. */
  public status(): { ok: boolean; bindungen: Array<{ producer: string; aktiv: boolean; seitSek: number; letzteNachricht: string | null; neuAbonniert: number; letzterFehler: string | null }> } {
    const jetzt = Date.now();
    const bindungen = this.zustaende.map((z) => ({
      producer: z.producer,
      aktiv: z.konsumentAktiv && z.client.isConnected,
      seitSek: Math.round((jetzt - z.seit) / 1000),
      letzteNachricht: z.letzteNachricht ? new Date(z.letzteNachricht).toISOString() : null,
      neuAbonniert: z.neuAbonniert,
      letzterFehler: z.letzterFehler,
    }));
    return { ok: bindungen.length === BINDINGS.length && bindungen.every((b) => b.aktiv), bindungen };
  }

  private waechterStarten(): void {
    if (this.waechter) return;
    this.waechter = setInterval(() => {
      void this.pruefen();
    }, WAECHTER_MS);
    this.waechter.unref?.();
  }

  private async pruefen(): Promise<void> {
    const jetzt = Date.now();
    for (const z of this.zustaende) {
      const binding = BINDINGS.find((b) => b.queue === z.queue);
      if (!binding) continue;
      const aktuellerKanal = (z.client as unknown as { _channel?: RawChannel })._channel ?? null;
      const kanalNeu = aktuellerKanal !== null && aktuellerKanal !== z.kanal;
      if (z.konsumentAktiv && !kanalNeu && z.client.isConnected) continue;
      if (z.konsumentAktiv) {
        z.konsumentAktiv = false;
        z.seit = jetzt;
      }
      if (aktuellerKanal && z.client.isConnected) {
        // Client hat sich selbst neu verbunden (oder Konsument wurde
        // beendet): auf dem aktuellen Kanal neu abonnieren.
        try {
          await this.abonnieren(binding, z);
          z.neuAbonniert++;
          logger.warn({ producer: z.producer, queue: z.queue, neuAbonniert: z.neuAbonniert }, "persist-bus: nach Verbindungsverlust neu abonniert");
        } catch (err) {
          z.letzterFehler = (err as Error).message;
          logger.error({ producer: z.producer, err: z.letzterFehler }, "persist-bus: neu abonnieren fehlgeschlagen");
        }
      }
      if (!z.konsumentAktiv && jetzt - z.seit > WATCHDOG_EXIT_MS) {
        logger.fatal(
          { producer: z.producer, queue: z.queue, ohneKonsumentSek: Math.round((jetzt - z.seit) / 1000), letzterFehler: z.letzterFehler },
          "persist-bus: Bindung zu lange ohne Konsument, Prozess endet fuer einen sauberen Neustart",
        );
        // Fly startet die Maschine neu (restart policy on-failure).
        setTimeout(() => process.exit(1), 500);
        return;
      }
    }
  }

  private async abonnieren(binding: (typeof BINDINGS)[number], zustand: BindungsZustand): Promise<void> {
    const env = loadEnv();
    const client = zustand.client;
    await client.assertExchange(env.EVENT_BUS_EXCHANGE);
    await client.assertQueue(binding.queue);
    await client.bindQueue(env.EVENT_BUS_EXCHANGE, binding.routingKey, binding.queue);

        // Use the raw amqplib channel directly. We CANNOT go through
        // @ava/event's getListener/subscribe path: its
        // CloudEventGenerator.fromAny() looks up a typed payload
        // generator by event.type, and our `tenant.persist.<producer>.v1`
        // family isn't registered in @ava/event's catalog → fromAny
        // returns `event.data = undefined`, every apply throws
        // "empty payload", and no EntityProgress rows ever get written.
        // (This was the silent v0.1.39/40 bug.) Reading msg.content
        // directly gives us the unmodified CloudEvent JSON the producer
        // sent. Folge: Der Client haengt diesen Konsumenten beim
        // Wiederverbinden NICHT selbst an; das macht pruefen().
        const channel = (client as unknown as { _channel?: RawChannel })._channel;
        if (!channel) throw new Error("kein AMQP-Kanal");
        await channel.consume(binding.queue, async (msg) => {
          if (!msg) {
            // Broker hat den Konsumenten beendet (Queue geloescht/Failover).
            logger.warn({ producer: binding.producer, queue: binding.queue }, "persist-bus: Konsument vom Broker beendet");
            zustand.konsumentAktiv = false;
            return;
          }
          zustand.letzteNachricht = Date.now();
          let event: CloudEvent<PersistEvent<unknown>>;
          try {
            event = JSON.parse(msg.content.toString()) as CloudEvent<
              PersistEvent<unknown>
            >;
          } catch (err) {
            logger.error(
              { err, producer: binding.producer },
              "persist message: invalid JSON; dropping",
            );
            try { channel.ack(msg); } catch { /* Kanal weg; Broker stellt neu zu */ }
            return;
          }
          const log = logger.child({
            producer: binding.producer,
            runId: event.data?.runId ?? event.id ?? "<no-id>",
          });
          const txId = (event as { transaction?: string }).transaction ?? "";
          const companyId =
            (event as { subject?: string }).subject ??
            (event.data?.result as { companyId?: string } | undefined)?.companyId ??
            "";
          try {
            const pool = this.getPool(binding.producer);
            await binding.apply(pool, event, log);
            // Logos haengen an keiner Stufe: weder Fortschritt noch Fehlerzustand im Vorgang.
            if (binding.routingKey === LOGOS_ROUTING_KEY) return;
            // v0.1.363 — `website`-Sonderfall: der LLM-Judge kann zu dem
            // Schluss kommen, dass es GAR KEINE Unternehmenswebseite gibt
            // (matchIndex=null → weder serp- noch website-Zeile im
            // Payload). apply() persistiert dann nichts ausser dem
            // Judgment-Audit und kehrt normal zurück — die Matrix zeigte
            // bisher fälschlich „fertig" (grün). Schlimmer: ohne URL
            // werden die Folge-Stages company-profile/-contact NIE
            // angestossen (ihr Dispatch ist im Producer an `url` gebunden),
            // sodass sie ewig „gelb" (pending) hängen. Wir markieren die
            // website-Stage daher als `failed` (rot), wenn kein Treffer
            // gefunden wurde — sichtbarer Fehlerzustand + die Folge-Stages
            // werden im Pipeline-Read als `skipped` abgeleitet (siehe
            // transactions.ts / companies-matrix.ts).
            // Zwischenstand eines Laufs: gespeichert, aber die Stufe bleibt offen (siehe istZwischenstand).
            if (istZwischenstand(event)) return;
            // Eine fruehere Gesellschafterliste gehoert zu keiner Stufe; die gueltige Liste schliesst sie.
            if (istFruehereListe(event)) return;
            let progressState: "completed" | "failed" = "completed";
            let progressError: string | null = null;
            if (binding.routingKey === "tenant.persist.website.v1") {
              const r = event.data?.result as
                | {
                    website?: { url?: string | null };
                    serp?: { url?: string | null };
                  }
                | undefined;
              const foundUrl = Boolean(r?.website?.url || r?.serp?.url);
              if (!foundUrl) {
                progressState = "failed";
                progressError = await websiteFehlerText(companyId, (event.data?.result as { judgment?: { reasoning?: string } } | undefined)?.judgment?.reasoning ?? null);
              } else if ((event.data as { rechercheFolgt?: boolean } | undefined)?.rechercheFolgt) {
                // 2026-10-30 (Befund Joyce): Stellen/Expansionen laufen noch —
                // die Stufe bleibt "laeuft" (Lebenszeichen des Producers) und
                // wird erst mit dem website-research-Persist abgeschlossen.
                log.info({ companyId }, "website persist: Recherche folgt, Stufe bleibt offen");
                return;
              }
            } else if (binding.routingKey === "tenant.persist.structured-content.v1") {
              if (gesellschafterlisteFolgt(event)) {
                log.info({ companyId }, "structured-content persist: Gesellschafterliste folgt, Stufe bleibt offen");
                await listeFolgtVermerken(txId, companyId, log);
                return;
              }
            } else if (binding.routingKey === "tenant.persist.shareholders.v1") {
              // Registerinhalt ist gespeichert, die Stufe wird gruen; eine nicht gelesene oder
              // verworfene Liste steht als Hinweis an der Zelle.
              progressError = listenHinweis(event);
              await wartendeRegisterstufenSchliessen(companyId, txId, progressError, log);
            } else if (binding.routingKey === "tenant.persist.website-research.v1") {
              const d = event.data as { fehler?: string[]; result?: { jobPostings?: unknown; deepResearches?: unknown; karriere?: unknown } } | undefined;
              const etwas = Array.isArray(d?.result?.jobPostings) || Array.isArray(d?.result?.deepResearches) || Boolean(d?.result?.karriere) || Array.isArray((d?.result as { themen?: unknown } | undefined)?.themen);
              if (!etwas && d?.fehler?.length) {
                progressState = "failed";
                progressError = d.fehler.join(" | ").slice(0, 500);
              } else if (d?.fehler?.length) {
                // Teilweise gescheitert: Ergebnis gespeichert, Fehler als Hinweis.
                progressError = d.fehler.join(" | ").slice(0, 500);
              }
            }
            await recordEntityProgress(
              binding.producer,
              txId,
              companyId,
              progressState,
              progressError,
              log,
            );
          } catch (err) {
            log.error({ err }, "persist handler failed");
            if (binding.routingKey === "tenant.persist.company-publication-blocks.v1") {
              // Die Textbloecke sind der Suchkorpus zu den Abschluessen. Die Abschluesse selbst sind
              // mit dem Hauptereignis gespeichert: Stufe schliessen, den Fehler als Hinweis zeigen.
              await recordEntityProgress(binding.producer, txId, companyId, "completed", `Textblöcke für die Suche nicht gespeichert: ${err instanceof Error ? err.message : String(err)}`, log);
              return;
            }
            await recordEntityProgress(
              binding.producer,
              txId,
              companyId,
              "failed",
              err instanceof Error ? err.message : String(err),
              log,
            );
            // Swallow + ack: last-write-wins makes this idempotent,
            // and a redelivery loop on a poisoned event would block
            // the queue.
          } finally {
            // Ack auf DEM Kanal, der die Nachricht geliefert hat. Ist er
            // inzwischen zu, stellt der Broker sie neu zu (idempotent).
            try { channel.ack(msg); } catch (err) {
              log.warn({ err: (err as Error).message }, "persist-bus: ack fehlgeschlagen (Kanal geschlossen)");
            }
          }
        });
    zustand.kanal = channel;
    zustand.konsumentAktiv = true;
    zustand.seit = Date.now();
    zustand.letzterFehler = null;
    logger.info(
      { producer: binding.producer, queue: binding.queue },
      "persist-bus subscribed",
    );
  }

  private getPool(producer: ProducerName): pg.Pool {
    return getProducerPool(producer);
  }
}

export const persistBus = new PersistBus();

import { ANKUENDIGUNG, AUFGEGEBEN, naechsterVersuchSql, RETRYABLE_ERROR_SQL_RE, VERSUCHE_MAX } from "./retry-policy";
import {
  AMQPClient,
  EventTypeContext,
  EventTypeOperation,
  type CloudEvent,
  type TransactionProgressPayload,
} from "@ava/event";

import { loadEnv } from "./env";
import { logger } from "./logger";
import { laufFehler } from "./research-lauf";
import { getGatewayPool } from "./producer-pools";

/** Genug versucht: fuenf Fehlversuche, der erste vor mehr als einem Tag (wie in persist-bus.ts). */
const GENUG_VERSUCHT = `("EntityProgress"."attempts" + 1 >= ${VERSUCHE_MAX}
               AND COALESCE("EntityProgress"."firstFailureAt", NOW()) < NOW() - INTERVAL '24 hours')`;

/**
 * Fortschrittsmeldung eines Dienstes in EntityProgress uebernehmen.
 *
 * PM-2026-0123: Gescheiterte Laeufe der Dienste kommen nur hier an, nicht im persist-bus. Bis
 * 2027-01-01 wurden dabei weder Versuche gezaehlt noch ein naechster Termin gesetzt; ein
 * wiederholbarer Fehler lief deshalb alle zehn Minuten neu, ohne Ende. Jetzt gelten hier
 * dieselben Abstaende und dasselbe Ende wie dort (lib/retry-policy.ts).
 */
export const FORTSCHRITT_SQL = `INSERT INTO "EntityProgress"
         ("transactionId", "companyId", producer, state, "errorMessage",
          "updatedAt", "createdAt", "attempts", "lastFailureAt", "nextRetryAt", "giveUpAt", "firstFailureAt")
       VALUES ($1, $2, $3, $4, $5, $7::timestamptz, NOW(),
         CASE WHEN $4 = 'failed' THEN 1 ELSE 0 END,
         CASE WHEN $4 = 'failed' THEN NOW() ELSE NULL END,
         CASE WHEN $4 = 'failed' THEN ${naechsterVersuchSql("$3", "1")} ELSE NULL END,
         /* Operator 2026-09-09: dauerhafte Fehler nicht automatisch wiederholen
          * (nur Zeitueberschreitung/nicht erreichbar/Rate-Limit/5xx). */
         CASE WHEN $4 = 'failed' AND NOT (COALESCE($5, '') ~* $6) THEN NOW() ELSE NULL END,
         CASE WHEN $4 = 'failed' THEN NOW() ELSE NULL END)
       ON CONFLICT ("transactionId", "companyId", producer) DO UPDATE
       SET state = EXCLUDED.state,
           /* Nach dem letzten Versuch kuendigt der Text keinen weiteren mehr an. */
           "errorMessage" = CASE
             WHEN EXCLUDED.state = 'failed' AND ${GENUG_VERSUCHT}
               THEN REPLACE(EXCLUDED."errorMessage", '${ANKUENDIGUNG}', '${AUFGEGEBEN}')
             ELSE EXCLUDED."errorMessage"
           END,
           "updatedAt" = EXCLUDED."updatedAt",
           "attempts" = CASE
             WHEN EXCLUDED.state = 'failed' THEN "EntityProgress"."attempts" + 1
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN 0
             ELSE "EntityProgress"."attempts"
           END,
           "lastFailureAt" = CASE
             WHEN EXCLUDED.state = 'failed' THEN NOW()
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."lastFailureAt"
           END,
           "nextRetryAt" = CASE
             WHEN EXCLUDED.state = 'failed' THEN ${naechsterVersuchSql("EXCLUDED.producer", '"EntityProgress"."attempts" + 1')}
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."nextRetryAt"
           END,
           "giveUpAt" = CASE
             WHEN EXCLUDED.state = 'failed' AND NOT (COALESCE(EXCLUDED."errorMessage", '') ~* $6) THEN NOW()
             WHEN EXCLUDED.state = 'failed' AND ${GENUG_VERSUCHT} THEN NOW()
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."giveUpAt"
           END,
           "firstFailureAt" = CASE
             WHEN EXCLUDED.state = 'failed' THEN COALESCE("EntityProgress"."firstFailureAt", NOW())
             WHEN EXCLUDED.state IN ('completed', 'skipped') THEN NULL
             ELSE "EntityProgress"."firstFailureAt"
           END
       /* 2026-10-15 — die Seed-Zeile (pending) traegt die Zeit des Seedings,
        * nicht eines Ereignisses. Antwortet ein Producer schneller als das
        * Seeding (WEB-Firma: Publikation meldet in 1 ms "uebersprungen"),
        * ist sein Zeitstempel aelter als die Seed-Zeile und wurde als
        * veraltet verworfen — die Stufe blieb ewig "offen" (Classic Car
        * Ranch). Ueber pending darf jedes Ereignis schreiben. */
       WHERE ("EntityProgress".state = 'pending'
              /* Gleicher Wettlauf beim Neustart: die Route setzt optimistisch
               * in_progress mit NOW(), der Producer hat seine Endmeldung
               * schon eine Millisekunde vorher abgesetzt. Ein Endzustand
               * ueber einem offenen Zustand gilt immer. */
              OR (EXCLUDED.state IN ('completed', 'failed', 'skipped')
                  AND "EntityProgress".state NOT IN ('completed', 'failed', 'skipped'))
              OR EXCLUDED."updatedAt" > "EntityProgress"."updatedAt")
         /* v0.1.80 — never regress a terminal state. The
          * company-evaluation producer publishes one in_progress per
          * inbound slice (8 listeners). Both the in_progress event and
          * the matching persist event ride different AMQP queues with
          * different depths; a stale in_progress can land AFTER the
          * sibling persist has already painted the cell completed,
          * locking it on yellow forever. Refusing in_progress writes
          * over an existing completed/failed/skipped row makes the
          * progress channel idempotent regardless of arrival order. */
         AND ("EntityProgress".state NOT IN ('completed', 'failed', 'skipped')
              OR EXCLUDED.state IN ('completed', 'failed', 'skipped'))`;

// EntityProgress write helper, isolated here so the event-bus can
// persist incoming transaction.progress states alongside the SSE
// dispatch. Without this, producer-side failures (state="failed"
// emitted from a compute-worker catch handler) only flow over SSE —
// they never land in the DB. The snapshot endpoint reads the DB on
// every page load, so reloading the app would show those cells as
// `pending` (the seeded value) instead of `failed`. Persist-bus
// already writes the DB on its own apply path; this covers the
// non-persist paths (in_progress, producer-side failed/skipped).
//
// Best-effort: a transient DB hiccup logs but doesn't block SSE
// dispatch. Last-write-wins via the EXCLUDED.updatedAt > existing
// guard, so out-of-order arrivals are safe.
async function writeEntityProgressFromEvent(
  payload: TransactionProgressPayload,
): Promise<void> {
  if (!payload?.transactionId || !payload?.companyId || !payload?.service) {
    return;
  }
  const acceptedStates = new Set(["completed", "failed", "skipped", "in_progress"]);
  const state = payload.state as string;
  if (!acceptedStates.has(state)) return;
  // 2026-09-24 — manueller Recherche-Lauf: ein Fehler des Website-Producers
  // schliesst offene Protokollzeilen der Firma als "fehler" ab.
  if (payload.service === "website" && state === "failed") {
    void laufFehler(payload.companyId, payload.transactionId ?? null, payload.errorMessage ?? null);
  }
  // Z3: Kontakt-Stufe uebersprungen (Frisch-Pfad, keine Website) oder gescheitert —
  // dann gibt es kein Persist-Ereignis; Stufe aus dem vorhandenen Pool-Datensatz.
  if (payload.service === "company-contact" && (state === "skipped" || state === "failed")) {
    void import("./stufen").then(({ stufeZuordnen }) => stufeZuordnen(getGatewayPool(), payload.companyId, `kontakt-${state}`));
  }
  // Z8: Producer meldet das Firmenprofil als nachweislich verarbeitet (completed)
  // → verbuchen. "skipped" (bereits verarbeitet/frisch) zaehlt bewusst nicht.
  if (payload.service === "company-profile" && payload.tenantId && state === "completed") {
    void import("./billing").then(({ recordUsage }) =>
      recordUsage(getGatewayPool(), logger, { tenantId: payload.tenantId, actorId: null, companyId: payload.companyId, source: "company-profile" }),
    );
  }
  // 2026-10-03: Zeitpunkt des Ereignisses statt Eingangszeit. Nach einer
  // Unterbrechung arbeitet der Bus einen Rueckstau ab; mit NOW() bekaemen
  // alte "laeuft"-Meldungen einen frischen Zeitstempel und sahen lebendig aus.
  const truncated = payload.errorMessage
    ? payload.errorMessage.slice(0, 500)
    : null;
  try {
    const pool = getGatewayPool();
    await pool.query(
      FORTSCHRITT_SQL,
      [
        payload.transactionId,
        payload.companyId,
        payload.service,
        state,
        truncated,
        RETRYABLE_ERROR_SQL_RE,
        ereignisZeit(payload.updatedAt),
      ],
    );
  } catch (err) {
    logger.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        transactionId: payload.transactionId,
        companyId: payload.companyId,
        service: payload.service,
        state,
      },
      "event-bus: entity-progress write failed",
    );
  }
}

/** Endzustaende einer Stufe: ein spaeteres "laeuft" aendert sie nicht mehr. */
export function istEndzustand(state: string | null | undefined): boolean {
  return state === "completed" || state === "failed" || state === "skipped";
}

/** Steht die Stufe dieses Vorgangs schon in einem Endzustand? Lesefehler zaehlen als "nein". */
async function istEndzustandGespeichert(payload: TransactionProgressPayload): Promise<boolean> {
  if (!payload?.transactionId || !payload?.companyId || !payload?.service) return false;
  try {
    const r = await getGatewayPool().query<{ state: string }>(
      `SELECT state FROM "EntityProgress" WHERE "transactionId" = $1 AND "companyId" = $2 AND producer = $3`,
      [payload.transactionId, payload.companyId, payload.service],
    );
    return istEndzustand(r.rows[0]?.state);
  } catch {
    return false;
  }
}

/** Ereigniszeit aus der Nutzlast, hoechstens jetzt; sonst jetzt. */
function ereignisZeit(roh: unknown): string {
  const jetzt = Date.now();
  const t = typeof roh === "string" ? Date.parse(roh) : NaN;
  return new Date(Number.isFinite(t) && t <= jetzt ? t : jetzt).toISOString();
}

// In-process fan-out for transaction.progress events.
//
// The gateway maintains a single AMQP connection bound to the shared
// "exchange" topic for `transaction.progress` events. Each SSE handler
// `subscribe()`s for a specific transactionId and gets only matching events.
//
// Tenant gating is the SSE handler's responsibility (it knows the caller's
// auth context). This module trusts whatever the producer puts on the bus.

type ProgressHandler = (payload: TransactionProgressPayload) => void;

class TransactionProgressBus {
  private client?: AMQPClient;
  private connecting?: Promise<void>;
  private handlers: Map<string, Set<ProgressHandler>> = new Map();

  /** Fuer /health/persist: haengt der Konsument fuer transaction.progress? */
  public istVerbunden(): boolean {
    return this.client?.isConnected === true;
  }

    /** Idempotent. First caller triggers connect; subsequent callers wait. */
  public async ensureConnected(): Promise<void> {
    if (this.client?.isConnected) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const env = loadEnv();
      const client = new AMQPClient(env.EVENT_BUS_QUEUE);
      await client.connect(env.EVENT_BUS_URL);
      await client.assertExchange(env.EVENT_BUS_EXCHANGE);
      // Staging-Gateway (docs/PLAN_STAGING.md): eigene Warteschlange (EVENT_BUS_QUEUE im fly.toml),
      // die nach 1 h ohne Verbraucher verschwindet und Meldungen nach 10 Min. verwirft; sonst
      // liefe sie voll, während Staging aus ist.
      // Direkt am Kanal, weil die veröffentlichte @ava/event-Version (1.1.x) keine Queue-Argumente
      // durchreicht; ohne Kanal bleibt es beim bisherigen Verhalten.
      const kanal = (client as unknown as { _channel?: { assertQueue(q: string, o?: { arguments?: Record<string, unknown> }): Promise<unknown> } })._channel;
      if (process.env.GATEWAY_ROLLE === "staging" && kanal) {
        await kanal.assertQueue(env.EVENT_BUS_QUEUE, { arguments: { "x-expires": 3_600_000, "x-message-ttl": 600_000 } });
      } else {
        await client.assertQueue();
      }
      await client.bindQueue(env.EVENT_BUS_EXCHANGE, "transaction.progress");

      const listener = client.getListener<TransactionProgressPayload>({
        context: EventTypeContext.TRANSACTION,
        operation: EventTypeOperation.PROGRESS,
      });
      listener.subscribe((event: CloudEvent<TransactionProgressPayload>, ack: () => void) => {
        try {
          // Dispatch SSE first — keeps the live matrix update path
          // tight even if the DB write below stalls. The persist
          // happens out-of-band; SSE subscribers never wait on it.
          //
          // Ausnahme (Umsetzungskatalog 2026-12-13, B13): Ein "laeuft" nach einem gespeicherten
          // Endzustand wird nicht gespeichert (Waechter unten) und jetzt auch nicht mehr live
          // angezeigt. Sonst sprang die Zelle in der offenen Vorgangsansicht bei jedem
          // Lebenszeichen zurueck auf Gelb und stand erst nach dem Neuladen wieder richtig.
          const p = event.data;
          if (p?.state === ("in_progress" as unknown as typeof p.state)) {
            void istEndzustandGespeichert(p)
              .then((spaet) => {
                if (!spaet) this.dispatch(p);
              })
              .catch(() => this.dispatch(p));
          } else this.dispatch(p);
          // Persist the state so a reload of the matrix shows the
          // same thing the live SSE just showed. Fire-and-forget;
          // the helper logs its own failures.
          // Gespeichert wird nur im Prod-Gateway (Staging zeigt nur live an).
          if (process.env.GATEWAY_ROLLE !== "staging") void writeEntityProgressFromEvent(event.data);
        } catch (err) {
          logger.error({ err }, "transaction.progress dispatch failed");
        } finally {
          ack();
        }
      });

      this.client = client;
      logger.info(
        { exchange: env.EVENT_BUS_EXCHANGE, queue: env.EVENT_BUS_QUEUE },
        "event-bus subscribed to transaction.progress",
      );
    })();

    try {
      await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  private dispatch(payload: TransactionProgressPayload): void {
    if (!payload?.transactionId) return;
    const set = this.handlers.get(payload.transactionId);
    if (!set || set.size === 0) return;
    for (const h of set) {
      try {
        h(payload);
      } catch (err) {
        logger.error({ err, transactionId: payload.transactionId }, "progress handler threw");
      }
    }
  }

  /**
   * Locally inject a progress payload, bypassing AMQP. Used by the gateway
   * itself to synthesize events that don't have an obvious AMQP origin —
   * e.g. flipping a row to `in_progress` the moment the user clicks "Retry"
   * (DESKTOP_DATA_FLOW.md §6.2). Each producer's terminal-state event still
   * comes through AMQP normally; this is purely the immediate optimistic
   * update.
   *
   * In-process only: this stays inside one gateway process. With multiple
   * gateway replicas, the retry-receiver replica would dispatch but a
   * peer replica holding the SSE connection would not. Promote to AMQP if
   * we ever scale horizontally with sticky-less load balancing.
   */
  public publishLocal(payload: TransactionProgressPayload): void {
    this.dispatch(payload);
  }

  /** Returns an unsubscribe function. Caller MUST invoke it on disconnect. */
  public subscribe(transactionId: string, handler: ProgressHandler): () => void {
    let set = this.handlers.get(transactionId);
    if (!set) {
      set = new Set();
      this.handlers.set(transactionId, set);
    }
    set.add(handler);
    return () => {
      const s = this.handlers.get(transactionId);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) this.handlers.delete(transactionId);
    };
  }
}

export const transactionProgressBus = new TransactionProgressBus();

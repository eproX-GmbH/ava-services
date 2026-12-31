import {
  spawn,
  execFile,
  type ChildProcessByStdio,
} from "node:child_process";
import { featureEnabled } from "./org-policy";
import { promisify } from "node:util";
import net from "node:net";
import { producerLogBuffer } from "./producer-log-buffer";
import { screenshotDirForProducer } from "./producer-screenshots";
import { resolveProducerDirUnder } from "./producer-dirs";
import { producerWaechterDatei } from "./producer-waechter";
import { istRuhig, zeigtArbeit } from "./producer-resume";
import type { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { paths, spawner } from "../core/platform";
import type {
  ProducerStatus,
  ProducerSupervisorState,
} from "../shared/types";

// Producer supervisor (Phase 8.v1.1).
//
// Spawns one of the producer Node services (company-profile,
// structured-content, …) as a child process of the desktop's main
// process. Each producer was originally deployed as a fly.io app;
// for the local-tenant pivot we bundle its dist/ + pruned
// node_modules under `resources/producers/<name>/` and run it via
// `process.execPath` with `ELECTRON_RUN_AS_NODE=1` so Electron's
// own binary acts as a plain Node interpreter (no separate Node
// runtime to bundle).
//
// The supervisor pattern mirrors `OllamaSupervisor` and
// `PostgresSupervisor`:
//
//   - Single instance per producer, constructed at boot
//   - State machine: idle → migrating → starting → ready → error
//     (with a separate `stopping` for graceful shutdown)
//   - `getStatus()` returns the snapshot the renderer mirrors via
//     IPC; status changes fire on the `status` event, broadcast to
//     all windows by main/index.ts
//   - Health-check is a TCP probe of the producer's chosen port
//     (each producer reads its port from `PORT` env)
//
// Migrations: before spawning the producer we run
// `prisma migrate deploy` against the same DATABASE_URL the
// producer will use. PGlite is wire-compatible enough that the
// existing producer-shipped migrations apply cleanly. The migrate
// step is idempotent (Prisma tracks applied rows in a
// `_prisma_migrations` table inside the database) so subsequent
// boots are fast.

const HEALTH_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 500;
const STOP_TIMEOUT_MS = 10_000;
/**
 * v0.1.566 — Selbstheilung nach Absturz. Ein Producer, der unerwartet
 * endet (Exit ohne stop()) oder nicht gesund wird, blieb bisher bis zum
 * naechsten Anmelde-/Schluessel-/Vorgabenereignis im Zustand "error"
 * liegen (Real-Fall 2026-09-07: structured-content + company-publication
 * nach Exit-Code 1 fuer den Rest der Sitzung tot). Jetzt: Neustart mit
 * wachsendem Abstand; laeuft ein Producer STABLE_AFTER_MS stabil, setzt
 * sich der Zaehler zurueck. Blocker (kein Schluessel, nicht angemeldet)
 * spawnen gar nicht und laufen NICHT in diese Wiederholung.
 */
const CRASH_BACKOFF_MS = [5_000, 30_000, 120_000, 600_000] as const;
const STABLE_AFTER_MS = 5 * 60_000;
/**
 * v0.1.192 — minimum gap between consecutive `authError` emits from a
 * single producer. A stale Anthropic token surfaces the same 401 on
 * every redelivered AMQP message; without the debounce a packed queue
 * would fire dozens of refresh attempts per second.
 */
const AUTH_ERROR_DEBOUNCE_MS = 30_000;

export interface ProducerConfig {
  /** Stable identifier — also the resources/producers/<name>/ subdir. */
  name: string;
  /** Path to the producer entry inside its dist/ tree. */
  entry: string;
  /** PGlite database name to inject into DATABASE_URL. null = Producer ohne
   *  eigene Datenbank (company-email: Zustand liegt am Gateway) — dann wird
   *  keine DATABASE_URL geholt und nicht gesetzt. */
  databaseName: string | null;
  /** TCP port the producer listens on (each producer reads PORT env). */
  port: number;
  /** true = laeuft auch ohne LLM-Konfiguration (company-email: KI-Urteil ist Zusatz). */
  llmOptional?: boolean;
  /** docs/PLAN_ABRECHNUNG_ZUGANG.md (Z2): Pool-Stufe — das Modell stellt der
   *  Betreiber ueber die Gateway-Spur /v1/llm/betreiber; kein Nutzerschluessel. */
  poolStufe?: boolean;
}

export interface BetreiberSpuren {
  pool: { verfuegbar: boolean; modell: string | null };
  apify: { verfuegbar: boolean };
}

export interface ProducerSupervisorOptions {
  /** Pfad zum eigenen Browser (Chrome for Testing), wenn eine Fassung bereitliegt. */
  browserPfad?: () => string | null;
  /** Verzeichnis des passenden Treibers; kommt dem Suchpfad des Producers voran. */
  treiberVerzeichnis?: () => string | null;

  config: ProducerConfig;
  /** Betreiber-Spuren laut Gateway (/v1/betreiber/spuren); null = unbekannt. */
  betreiberSpuren?: () => BetreiberSpuren | null;
  /**
   * DATABASE_URL for the producer — pulled from the gateway via
   * `/v1/local-credentials`. Each producer hits the cloud-managed
   * Postgres for its own database (ava_company_profile, etc.); no
   * local persistence. Returns null if the user isn't signed in
   * yet, in which case start() bails to `error` with a "wartet"
   * message.
   */
  databaseUrl: () => Promise<string | null>;
  /**
   * AMQP broker URL provider — async because the URL is fetched
   * from the gateway's `/v1/local-amqp-url` endpoint after the
   * user has authenticated. Returns null if the user isn't
   * signed in yet, in which case start() bails to `error` with
   * a helpful message instead of trying to connect to a default
   * unreachable broker.
   */
  amqpUrl: () => Promise<string | null>;
  /**
   * JWKS endpoint the producer uses to verify inbound JWTs on its
   * HTTP API. Same Keycloak realm the desktop authenticates
   * against. Eagerly resolved (not async) — the URL is part of
   * the bundled boot config.
   */
  jwksUri: string;
  /**
   * Provider/LLM config for the producer's AI calls. Pulled from
   * the user's saved provider config; null when no provider is
   * configured yet.
   */
  llmConfig: () => Promise<{
    provider: string;
    model?: string;
    openaiApiKey?: string;
    anthropicApiKey?: string;
    anthropicSubscriptionToken?: string;
    googleApiKey?: string;
    mistralApiKey?: string;
    deepseekApiKey?: string;
    xaiApiKey?: string;
    qwenApiKey?: string;
    ollamaUrl?: string;
    viaGateway?: boolean;
    /** ChatGPT-Abo: Token ueber den Loopback-Dienst (docs/PLAN_CHATGPT_ABO_UEBERALL.md). */
    planToken?: boolean;
  } | null>;
  /**
   * When `llmConfig()` returns null, this returns a German one-liner
   * naming the specific blocker (e.g. "Subscription-Login wird vom
   * lokalen Producer noch nicht unterstützt — wechsle auf API-Key").
   * Optional — falls back to the generic message if unset.
   */
  llmConfigBlockerReason?: () => Promise<string | null>;
  /**
   * Provider for the gateway Bearer token the producer subprocess
   * uses to call gateway-mediated endpoints (today: /v1/proxy/* —
   * operator-paid valueserp for website + company-contact). Same
   * token the desktop main uses for its own gateway calls.
   *
   * Captured at spawn time. If it expires mid-session the producer's
   * gateway calls will 401; supervisor restart-on-error picks up a
   * fresh token from the next call. For the pilot's typical
   * Keycloak access-token TTLs this is acceptable — accept-the-401
   * is simpler than threading a live refresh channel into a Node
   * subprocess.
   */
  getAccessToken: () => Promise<string | null>;
  /**
   * v0.1.53 — JWT subject (auth.actorId) used to scope AMQP queues
   * + routing keys per-user. Each producer:
   *   - Asserts a queue named `<base>-<userId>` instead of `<base>`.
   *   - Binds `<context>.<operation>.<userId>` (master-data publishes
   *     with the same suffix to land messages on this user's queue).
   *   - Cascades downstream publishes with the same suffix so the
   *     next producer in the chain receives them on its per-user
   *     queue too.
   * When null (signed-out / dev / tests) producers fall back to the
   * legacy shared base names.
   */
  getUserId: () => Promise<string | null>;
  /** O3 — wirksamer Tenant (Organisation oder persoenlich) fuer
   *  AVA_TENANT_ID: Persist-Ereignisse tragen ihn, das Gateway setzt
   *  Organisationsvorgaben darueber durch. */
  getTenantId?: () => Promise<string | null>;
  /** ChatGPT-Abo: Loopback-Token-Dienst des Mains (docs/PLAN_CHATGPT_ABO_UEBERALL.md). */
  planTokenEndpunkt?: () => { url: string; secret: string } | null;
  /** Gateway-Token je Anfrage frisch vom Loopback-Dienst (packages/ai-provider gateway-token.ts). */
  gatewayTokenEndpunkt?: () => { url: string; secret: string } | null;
  /** Extra env merged in after the supervisor's defaults. */
  extraEnv?: Record<string, string>;
  /** v0.1.105 — dynamic extra env, evaluated at each spawn. Used for
   *  values that depend on runtime state (e.g. the structured-content
   *  upstream picker, which reads live reachability). */
  extraEnvAsync?: () => Promise<Record<string, string>>;
  /** Letzter Schritt vor dem Start: z. B. Azure OpenAI ueber die lokale Bruecke. */
  envNachbearbeiten?: (env: Record<string, string>) => Promise<Record<string, string>>;
}

export class ProducerSupervisor extends EventEmitter {
  private child: ChildProcessByStdio<null, Readable, Readable> | null = null;
  /**
   * Zaehler der Starts (Befund 2026-12-18): stop() und forceKill() zaehlen hoch und sagen damit einen
   * Start ab, der noch auf buildEnv() oder die Port-Pruefung wartet. Vorher meldete stop() in diesem
   * Fenster sofort „gestoppt“ (es gab noch keinen Prozess), der laufende Start spawnte danach trotzdem,
   * und der naechste Start spawnte ein zweites Mal. Die App kannte nur den zweiten Prozess; der erste
   * blieb beim Beenden uebrig (16.12.: Zugangsdaten-Wechsel waehrend des Hochfahrens).
   */
  private startLauf = 0;
  private state: ProducerSupervisorState = "idle";
  private errorMessage: string | null = null;
  private exitCode: number | null = null;
  /** v0.1.566 — Absturz-Wiederholung. */
  private crashCount = 0;
  private readyAt: number | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private nextRetryAt: number | null = null;
  /**
   * v0.1.170 — last LLM config we applied at spawn time. Captured here
   * so getStatus() can derive `featureWarnings` (e.g. "Deep Research
   * deaktiviert" when website was started without an OpenAI key). Null
   * until the first successful spawn.
   */
  private lastLlmConfig:
    | { openaiApiKey?: string; anthropicSubscriptionToken?: string; anthropicApiKey?: string; googleApiKey?: string; mistralApiKey?: string; deepseekApiKey?: string; xaiApiKey?: string; qwenApiKey?: string }
    | null = null;

  /**
   * v0.1.192 — debounce for the auth-error stderr watcher. We emit at
   * most one `authError` per producer per AUTH_ERROR_DEBOUNCE_MS so a
   * crashloop on a stale token (every redelivered AMQP message logs
   * the same 401) doesn't fire dozens of refresh attempts back-to-back.
   */
  private lastAuthErrorAt = 0;

  /**
   * v0.1.338 — separate debounce for the GATEWAY-token auth-error
   * watcher (distinct from the LLM-provider one above). The website +
   * company-contact producers call the operator-paid gateway proxy
   * (`/v1/proxy/valueserp`) with `PRODUCER_GATEWAY_TOKEN`, a 15-min
   * Keycloak access token captured at spawn. When it expires the
   * gateway returns 401 on every redelivered AMQP message; this
   * debounce caps how often we ask main to force-refresh + cycle.
   */
  private lastGatewayAuthErrorAt = 0;

  constructor(private readonly opts: ProducerSupervisorOptions) {
    super();
  }

  /**
   * v0.1.201 — opt-in audit-event channel from producer subprocesses.
   *
   * Convention: a producer can emit a single line of stdout/stderr
   * matching `__AVA_AUDIT__<json-payload>__/AVA_AUDIT__` and the
   * supervisor forwards the parsed payload as an `auditEvent` event
   * on its own EventEmitter surface. main/index.ts subscribes and
   * writes the entry to the local PGlite-backed audit store.
   *
   * Why a stdout marker and not a new AMQP topic:
   *   - producers already log heavily to stdout; adding a structured
   *     line costs nothing
   *   - no extra AMQP plumbing, no cloud round-trip — fully local
   *   - failure-mode is graceful: a non-AVA developer running the
   *     producer standalone just sees the marker line in their logs
   *
   * Producer-side helper (recommended, not yet shipped to producers):
   *   function auditEmit(event) {
   *     console.log(`__AVA_AUDIT__${JSON.stringify(event)}__/AVA_AUDIT__`);
   *   }
   *
   * The payload must be a single line of JSON matching AuditEventInput
   * (see shared/types.ts). Malformed lines are silently dropped.
   */
  /**
   * ChatGPT-Abo (docs/PLAN_CHATGPT_ABO_UEBERALL.md, E5): Der Plan-Fetch im
   * Producer wartet bei erschoepftem Kontingent und loggt
   * "[chatgpt-plan] limit status=429 versuch=N warte=Ns". Wir melden das
   * nach oben (Status, Audit), die Verarbeitung pausiert von selbst.
   */
  private lastPlanLimitAt = 0;
  private detectPlanLimit(text: string): void {
    if (!text.includes("[chatgpt-plan] limit")) return;
    const m = /\[chatgpt-plan\] limit status=(\d+) versuch=(\d+) warte=(\d+)s/.exec(text);
    const now = Date.now();
    if (now - this.lastPlanLimitAt < 60_000) return;
    this.lastPlanLimitAt = now;
    this.emit("planLimit", {
      producerName: this.opts.config.name,
      status: m ? Number(m[1]) : null,
      versuch: m ? Number(m[2]) : null,
      warteSekunden: m ? Number(m[3]) : null,
    });
  }

  private detectAuditMarker(text: string): void {
    // Cheap pre-check before regex'ing the whole buffer
    if (!text.includes("__AVA_AUDIT__")) return;
    const re = /__AVA_AUDIT__(.+?)__\/AVA_AUDIT__/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const captured = m[1];
      if (!captured) continue;
      try {
        const payload = JSON.parse(captured) as Record<string, unknown>;
        if (
          typeof payload.category !== "string" ||
          typeof payload.action !== "string" ||
          typeof payload.summary !== "string"
        ) {
          continue;
        }
        // Default actor to the producer name so emitters can keep
        // their payload minimal.
        if (!payload.actorType) payload.actorType = "producer";
        if (!payload.actorId) payload.actorId = this.opts.config.name;
        this.emit("auditEvent", payload);
      } catch {
        // Bad JSON — ignore. Producer logs surface the line anyway,
        // so debugging is possible from the Producer-Status panel.
      }
    }
  }

  /**
   * v0.1.192 — scan producer stdio for credential-rejection patterns
   * and emit a single `authError` event per debounce window.
   *
   * Matched patterns (all case-insensitive):
   *   - "Invalid authentication credentials" — Anthropic's literal
   *     401 body for OAuth bearers and API keys.
   *   - "authentication_error"               — Anthropic SDK wrapper
   *     classification.
   *   - "Incorrect API key"                  — OpenAI's wording.
   *
   * The desktop main listens via `supervisor.on("authError")` and
   * forces an immediate token-refresh + cycles all producers when it
   * fires. See main/index.ts.
   */
  private detectAuthErrorPattern(text: string): boolean {
    if (
      !/invalid authentication credentials/i.test(text) &&
      !/authentication_error/i.test(text) &&
      !/incorrect api key/i.test(text) &&
      !/subscription_sharing_invalid_user/i.test(text)
    ) {
      return false;
    }
    const now = Date.now();
    // Even when debounced we still report a match so the caller skips
    // the gateway-401 detector for this chunk (a single line shouldn't
    // route to both recovery paths).
    if (now - this.lastAuthErrorAt < AUTH_ERROR_DEBOUNCE_MS) return true;
    this.lastAuthErrorAt = now;
    // Best-effort provider hint: we don't actually parse the message,
    // but `lastLlmConfig` tells us which provider the producer was
    // spawned with. The main process uses this to refresh the right
    // credential source.
    const provider = this.inferProviderFromConfig();
    console.warn(
      `[producer:${this.opts.config.name}] auth-error pattern detected (provider=${provider ?? "unknown"})`,
    );
    this.emit("authError", {
      producerName: this.opts.config.name,
      provider,
    });
    return true;
  }

  /**
   * v0.1.338 — detect a GATEWAY-token rejection (distinct from the
   * LLM-provider auth errors above).
   *
   * The website + company-contact producers call the operator-paid
   * gateway proxy (`/v1/proxy/valueserp`, `/v1/proxy/*`) carrying
   * `PRODUCER_GATEWAY_TOKEN` — a 15-min Keycloak access token captured
   * at spawn. When it expires the proxy call 401s and axios surfaces
   * the generic `Request failed with status code 401`. None of the
   * LLM-provider patterns match it, so before this hook the producer
   * had ZERO recovery: it 401'd on every redelivered message until the
   * next unrelated credential cycle happened to re-spawn it with a
   * fresh token.
   *
   * We only treat a bare axios 401 as a gateway-token failure — the
   * caller has already ruled out the LLM-provider patterns (which the
   * SDKs surface with their own distinctive strings). main listens via
   * `gatewayAuthError` and decides (gateway-token-ablehnung.ts): refresh the
   * token, which the producer fetches itself, and only as a last resort
   * restart this one producer. `sicher` = the gateway named the reason.
   */
  private detectGatewayAuthError(text: string): void {
    // Drei Schreibweisen, weil die Producer den Gateway unterschiedlich rufen:
    //   1. axios (Suche ueber den Stellvertreter): "Request failed with status code 401"
    //   2. allgemeine Form mit "status 401" / "status code: 401"
    //   3. fetch im Kontakt-Producer: "apify <actor> error 401: {"error":"invalid_token"…}"
    //
    // Fall 3 fehlte bis zum 18.09.2026. Lief das Zugangstoken des Producers ab
    // (15 Minuten), antwortete der Stellvertreter mit 401, der Kontakt-Producer
    // fiel auf die Suche zurueck — und weil die Erkennung hier nicht ansprang,
    // wurde der Producer nie mit frischem Token neu gestartet. Ab da fiel JEDE
    // weitere Firma still auf die Suche zurueck, nicht nur die eine. Im
    // Protokoll des Betreibers viermal belegt ("apify … error 401:
    // {"error":"invalid_token"} — SERP-Fallback").
    if (
      !/request failed with status code 401/i.test(text) &&
      !/\bstatus(?:\s*code)?[:\s]*401\b/i.test(text) &&
      !/\berror[:\s]+401\b/i.test(text) &&
      !/\binvalid_token\b/i.test(text)
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastGatewayAuthErrorAt < AUTH_ERROR_DEBOUNCE_MS) return;
    this.lastGatewayAuthErrorAt = now;
    console.warn(
      `[producer:${this.opts.config.name}] gateway-token 401 detected — requesting forced token refresh`,
    );
    this.emit("gatewayAuthError", {
      producerName: this.opts.config.name,
      sicher: /\binvalid_token\b/i.test(text),
    });
  }

  private inferProviderFromConfig(): string | null {
    const c = this.lastLlmConfig;
    if (!c) return null;
    if (c.anthropicSubscriptionToken || c.anthropicApiKey) return "anthropic";
    if (c.openaiApiKey) return "openai";
    if (c.googleApiKey) return "google";
    if (c.mistralApiKey) return "mistral";
    if (c.deepseekApiKey) return "deepseek";
    if (c.xaiApiKey) return "xai";
    if (c.qwenApiKey) return "qwen";
    return null;
  }

  // ---- Status ---------------------------------------------------------------

  /** Letzte Ausgabe, die Arbeit an einem Auftrag zeigt (producer-resume.ts, `zeigtArbeit`). */
  private letzteArbeitAt: number | null = null;

  /** Laeuft der Dienst und tut er seit einer Weile nichts mehr? Grundlage der Wiederaufnahme. */
  istRuhig(): boolean {
    return istRuhig({ bereit: this.state === "ready", bereitSeit: this.readyAt, letzteArbeit: this.letzteArbeitAt });
  }

  /** Nach dem Aufwachen des Rechners zaehlt die Zeit im Ruhezustand nicht als Stille. */
  nachRuhezustand(): void {
    this.letzteArbeitAt = Date.now();
  }

  getStatus(): ProducerStatus {
    return {
      name: this.opts.config.name,
      state: this.state,
      port: this.state === "ready" ? this.opts.config.port : null,
      databaseName: this.opts.config.databaseName ?? "",
      pid: this.child?.pid ?? null,
      errorMessage: this.errorMessage,
      lastExitCode: this.exitCode,
      featureWarnings: this.computeFeatureWarnings(),
      nextRetryAt: this.nextRetryAt,
      crashCount: this.crashCount,
    };
  }

  /**
   * v0.1.566 — nach unerwartetem Ende einen Neustart mit wachsendem
   * Abstand einplanen. Idempotent: ein bereits laufender Timer bleibt.
   */
  private scheduleCrashRetry(reason: string): void {
    if (this.retryTimer) return;
    if (this.readyAt && Date.now() - this.readyAt > STABLE_AFTER_MS) this.crashCount = 0;
    this.crashCount += 1;
    const delay = CRASH_BACKOFF_MS[Math.min(this.crashCount, CRASH_BACKOFF_MS.length) - 1]!;
    this.nextRetryAt = Date.now() + delay;
    const sek = Math.round(delay / 1000);
    const wann = sek < 60 ? `${sek} s` : `${Math.round(sek / 60)} min`;
    this.setState("error", `${reason} — Neustart in ${wann} (Versuch ${this.crashCount})`);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.nextRetryAt = null;
      if (this.state !== "error") return;
      console.info(`[producer-supervisor] ${this.opts.config.name}: Neustart nach Absturz (Versuch ${this.crashCount})`);
      void this.start().catch((err) => console.warn(`[producer-supervisor] ${this.opts.config.name}: Neustart fehlgeschlagen:`, err));
    }, delay);
    this.retryTimer.unref?.();
  }

  private cancelCrashRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.nextRetryAt = null;
  }

  /**
   * v0.1.170 — translate the active LLM config + producer name into
   * the list of degraded-feature warnings the renderer surfaces.
   *
   * v0.1.172 Phase F update: the old "Deep Research deaktiviert
   * (OpenAI-Key fehlt)"-warning is gone. With per-feature Settings
   * the user has explicit control over both pipelines, and the
   * `expansionTenders=off, jobPostings=off`-state is the documented
   * default — not a degradation. Warnings only fire when something
   * is _wrong_ (e.g. configured but unreachable), not when something
   * is intentionally inactive.
   *
   * The hook stays in place; per-producer warnings can be added
   * here as they emerge without touching the renderer.
   */
  private computeFeatureWarnings(): string[] {
    if (this.state !== "ready") return [];
    return [];
  }

  private setState(next: ProducerSupervisorState, errorMessage?: string): void {
    this.state = next;
    this.errorMessage =
      errorMessage ?? (next === "error" ? this.errorMessage : null);
    this.emit("status", this.getStatus());
  }

  // ---- Lifecycle ------------------------------------------------------------

  async start(): Promise<void> {
    if (
      this.state === "starting" ||
      this.state === "ready" ||
      this.state === "migrating"
    ) {
      return;
    }
    // Flip to `starting` synchronously *before* any await. Two
    // concurrent callers (e.g. postgres.then() in main/index.ts and
    // the auth `signedIn` listener that fires on the same tick) both
    // observe `idle` if we wait until after `buildEnv()` resolves —
    // both pass the guard, both spawn, the second one EADDRINUSEs.
    // The pre-emptive setState narrows the race window to the
    // synchronous prefix, which Node guarantees is uninterruptible.
    this.cancelCrashRetry();
    this.setState("starting");
    const lauf = ++this.startLauf;
    const abgesagt = (): boolean => lauf !== this.startLauf;
    const producerDir = this.resolveProducerDir();
    if (!producerDir) {
      this.setState(
        "error",
        `producer ${this.opts.config.name}: vendored dir not found. Reinstall the app or run \`pnpm fetch:producers\`.`,
      );
      return;
    }

    const roh = await this.buildEnv();
    const env = roh && this.opts.envNachbearbeiten ? ((await this.opts.envNachbearbeiten(roh as Record<string, string>)) as NodeJS.ProcessEnv) : roh;
    if (abgesagt()) return;
    if (!env) {
      // Either AMQP URL, DATABASE URL, or LLM provider config is
      // missing — user not signed in, no LLM key, or the user is on
      // an auth-mode the local producer doesn't yet support (e.g.
      // Anthropic-Subscription-OAuth). Skip producer spawn entirely;
      // main/index.ts restarts the supervisor when auth/config flips.
      const specific = this.opts.llmConfigBlockerReason
        ? await this.opts.llmConfigBlockerReason().catch(() => null)
        : null;
      if (abgesagt()) return;
      const message = specific
        ? `producer ${this.opts.config.name}: ${specific}`
        : `producer ${this.opts.config.name}: nicht angemeldet oder kein LLM-Provider konfiguriert, Producer wartet.`;
      this.setState("error", message);
      return;
    }

    // Migrations are NOT run here — the cloud-managed Postgres
    // schema is owned by each producer's fly deploy (via
    // `prisma migrate deploy` at container start). Local
    // producers connect to the same cloud DB and use the
    // already-migrated schema. See AGENT_PLAN.md §8.v1.5 for the
    // architecture clarification.

    this.setState("starting");
    const entryPath = join(producerDir, this.opts.config.entry);
    if (!existsSync(entryPath)) {
      this.setState(
        "error",
        `producer entry missing: ${entryPath}`,
      );
      return;
    }

    // v0.1.294 — Boot-Port-Cleanup. Real-Run zeigt: nach einem
    // unsauberen AVA-Exit (Crash, kill -9) bleiben Producer-Subprozesse
    // hängen und besetzen ihre Ports (51010-51060). Beim nächsten Boot
    // wirft jedes Producer-child eine fette EADDRINUSE-Trace ins Log.
    // Der Producer überlebt das zwar (siehe uncaughtException-Handler
    // in den Submodulen), aber 6 Stack-Traces auf jedem Boot sind
    // verwirrend für den Operator und maskieren echte Probleme.
    //
    // Strategie: vor spawn die 3 Ports (PORT, +100 Liveness, +101
    // Readiness) auf "listening" prüfen. Wenn belegt → via `lsof`
    // (macOS/Linux) den belegenden Prozess identifizieren und SIGKILLn.
    // Nur stale orphans, niemals andere AVA-Producer (würden bei
    // sauberem Restart eh nicht laufen).
    await this.cleanupStalePorts([
      this.opts.config.port,
      this.opts.config.port + 100,
      this.opts.config.port + 101,
    ]);
    if (abgesagt()) return;
    // Nie zwei Prozesse fuer denselben Producer: ein noch bekannter alter Prozess geht vorher hart.
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      console.warn(`[producer-supervisor:${this.opts.config.name}] alter Prozess ${this.child.pid ?? "?"} lief noch beim Start — beende ihn`);
      this.killChild();
    }
    // Waechter: beendet den Producer, sobald die App weg ist (producer-waechter.ts).
    const waechter = producerWaechterDatei();
    try {
      const nodeCmd = spawner().nodeCommand();
      this.child = spawn(nodeCmd.command, [...(waechter ? ["--require", waechter] : []), entryPath], {
        cwd: producerDir,
        env: { ...env, ...nodeCmd.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      this.setState(
        "error",
        `spawn failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    this.child.on("error", (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.child = null;
      this.setState("error", `failed to launch ${this.opts.config.name}: ${msg}`);
    });

    const tag = `producer:${this.opts.config.name}`;
    // Tee child stdio into:
    //   - the launching console (existing developer affordance — quit
    //     and re-launch the .app from Terminal to see live output)
    //   - the in-process producer log buffer (renderer-visible Logs
    //     tab via IPC, see main/index.ts and producer-log-buffer.ts)
    this.child.stdout.on("data", (b: Buffer) => {
      const text = b.toString().trimEnd();
      if (zeigtArbeit(text)) this.letzteArbeitAt = Date.now();
      console.log(`[${tag}] ${text}`);
      producerLogBuffer.push(this.opts.config.name, "stdout", text);
      // LLM-provider 401 and gateway-token 401 are mutually exclusive
      // per chunk — only run the gateway detector when the LLM patterns
      // didn't match, so a single line never fires both recovery paths.
      if (!this.detectAuthErrorPattern(text)) this.detectGatewayAuthError(text);
      this.detectAuditMarker(text);
      this.detectPlanLimit(text);
    });
    this.child.stderr.on("data", (b: Buffer) => {
      const text = b.toString().trimEnd();
      console.warn(`[${tag}:err] ${text}`);
      producerLogBuffer.push(this.opts.config.name, "stderr", text);
      if (!this.detectAuthErrorPattern(text)) this.detectGatewayAuthError(text);
      this.detectAuditMarker(text);
      this.detectPlanLimit(text);
    });
    this.child.on("exit", (code, signal) => {
      const wasRunning = this.state === "ready" || this.state === "starting";
      this.child = null;
      this.exitCode = code;
      if (this.state === "stopping") {
        this.setState("idle");
      } else if (wasRunning) {
        this.scheduleCrashRetry(
          `${this.opts.config.name} exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`,
        );
      }
    });

    const ok = await this.waitUntilReady();
    // Waehrend des Wartens gestoppt: stop() hat den Prozess schon beendet; kein Neustart planen.
    if (abgesagt()) return;
    if (!ok) {
      this.killChild();
      this.scheduleCrashRetry(
        `${this.opts.config.name} did not become healthy within ${HEALTH_TIMEOUT_MS / 1000}s`,
      );
      return;
    }
    this.readyAt = Date.now();
    this.setState("ready");
  }

  async stop(): Promise<void> {
    // v0.1.566 — ein geplanter Absturz-Neustart wird durch stop() abgesagt
    // (Abmeldung, Beenden, gezielter Zyklus).
    this.cancelCrashRetry();
    // Einen Start absagen, der noch auf buildEnv() oder die Port-Pruefung wartet.
    this.startLauf++;
    if (this.state === "idle" || this.state === "error") return;
    if (!this.child) {
      this.setState("idle");
      return;
    }
    this.setState("stopping");
    return new Promise<void>((resolveStop) => {
      const child = this.child;
      if (!child) {
        this.setState("idle");
        resolveStop();
        return;
      }
      const timer = setTimeout(() => {
        if (this.child) {
          try {
            // v0.1.308 — Auf Windows tree-kill via taskkill /F /T. SIGKILL
            // an einen Electron-Renderer-Helper killt nur ihn selbst,
            // nicht seine Grandchildren (Selenium, Chrome, ffmpeg, …).
            // Folge: Zombie-Prozesse halten .exe-Handles, Installer
            // schlägt mit "Datei in Verwendung" fehl (Real-Run-Bug:
            // "Entpacken: Fehler beim Schreiben der Datei Uninstall
            // AVA.exe").
            if (process.platform === "win32" && this.child.pid) {
              spawn("taskkill", ["/F", "/T", "/PID", String(this.child.pid)], {
                stdio: "ignore",
                detached: true,
              }).on("error", () => undefined);
            } else {
              this.child.kill("SIGKILL");
            }
          } catch {
            /* already gone */
          }
        }
      }, STOP_TIMEOUT_MS);
      child.once("exit", () => {
        clearTimeout(timer);
        this.child = null;
        this.setState("idle");
        resolveStop();
      });
      try {
        // v0.1.308 — Auch hier auf Windows tree-kill, weil SIGTERM
        // dort eh nicht graceful ist (CTRL_BREAK_EVENT würde gehen,
        // aber unsere Producer würden das gar nicht abfangen).
        if (process.platform === "win32" && child.pid) {
          spawn("taskkill", ["/T", "/PID", String(child.pid)], {
            stdio: "ignore",
            detached: true,
          }).on("error", () => undefined);
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        /* exit listener cleans up */
      }
    });
  }

  // ---- Internals ------------------------------------------------------------

  // (8.v1.5: runMigrations() removed — schema is owned by the
  // matching fly producer's deploy. Local producer connects to
  // the already-migrated cloud DB.)

  /**
   * Resolve the runtime env for the producer subprocess. Returns
   * null if the AMQP URL provider couldn't supply one (typically:
   * user signed out, or `/v1/local-amqp-url` is unreachable). The
   * caller treats null as a soft-failure → state="error" with a
   * "wait for login" message → restart on auth-changed event.
   */
  private async buildEnv(): Promise<NodeJS.ProcessEnv | null> {
    const amqpUrl = await this.opts.amqpUrl();
    if (!amqpUrl) return null;
    // Producer ohne eigene Datenbank (databaseName null) brauchen keine URL.
    const databaseUrl = this.opts.config.databaseName === null ? null : await this.opts.databaseUrl();
    if (this.opts.config.databaseName !== null && !databaseUrl) return null;
    const llm = await this.opts.llmConfig();
    // Pool-Stufe (Z2): Betreiber-Modell ueber die Gateway-Spur — unabhaengig von
    // den Schluesseln des Nutzers; private Funktionen bleiben beim Nutzermodell.
    const spur = this.opts.config.poolStufe ? this.opts.betreiberSpuren?.()?.pool : undefined;
    const betreiberSpur = spur?.verfuegbar ? spur : null;
    // Ohne LLM-Konfiguration startet ein Producer nicht ("nicht konfiguriert"),
    // ausser er braucht das Modell nur als Zusatz (llmOptional, company-email)
    // oder laeuft ueber die Betreiber-Spur.
    if (!llm && !this.opts.config.llmOptional && !betreiberSpur) return null;
    // v0.1.170 — remember the active config so getStatus() can compute
    // featureWarnings based on which provider keys are absent.
    this.lastLlmConfig = !llm ? {} : {
      ...(llm.openaiApiKey ? { openaiApiKey: llm.openaiApiKey } : {}),
      ...(llm.anthropicApiKey ? { anthropicApiKey: llm.anthropicApiKey } : {}),
      ...(llm.anthropicSubscriptionToken
        ? { anthropicSubscriptionToken: llm.anthropicSubscriptionToken }
        : {}),
      ...(llm.googleApiKey ? { googleApiKey: llm.googleApiKey } : {}),
      ...(llm.mistralApiKey ? { mistralApiKey: llm.mistralApiKey } : {}),
      ...(llm.deepseekApiKey ? { deepseekApiKey: llm.deepseekApiKey } : {}),
      ...(llm.xaiApiKey ? { xaiApiKey: llm.xaiApiKey } : {}),
      ...(llm.qwenApiKey ? { qwenApiKey: llm.qwenApiKey } : {}),
    };
    // Bearer token for the producer's outbound gateway calls (today
    // only the valueserp proxy). Captured once at spawn — see
    // ProducerSupervisorOptions.getAccessToken docstring for the
    // expiry-handling philosophy. Null token is OK; producers that
    // don't need gateway calls (company-profile) ignore it.
    const accessToken = await this.opts.getAccessToken();
    // v0.1.53 — per-user AMQP routing. Resolved at spawn; if the
    // user signs out and back in as a different identity the
    // supervisor cycles (auth-status branch in main/index.ts), so
    // a new userId is captured fresh.
    const userId = await this.opts.getUserId();
    const tenantId = this.opts.getTenantId ? await this.opts.getTenantId() : null;
    // Eigener Browser (chrome-for-testing.ts): Liegt eine Fassung bereit, geben
    // wir sie samt passendem Treiber an den Producer weiter. Die Producer
    // bevorzugen CHROME_BIN vor der Installation der Person; der Treiber kommt
    // ueber den Suchpfad, seine Version passt immer zum Browser. Fehlt die
    // Fassung, bleibt alles wie bisher.
    const eigenerBrowser = this.opts.browserPfad?.() ?? null;
    const eigenerTreiber = this.opts.treiberVerzeichnis?.() ?? null;
    const llmEnv: Record<string, string> = betreiberSpur
      ? {
          LLM_PROVIDER: "openai",
          LLM_MODEL: betreiberSpur.modell ?? "gpt-6-luna",
          AVA_LLM_VIA_GATEWAY: "1",
          AVA_LLM_LANE: "betreiber",
          AVA_LLM_QUELLE: this.opts.config.name,
        }
      : !llm ? {} : {
      LLM_PROVIDER: llm.provider,
      ...(llm.model ? { LLM_MODEL: llm.model } : {}),
      ...(llm.openaiApiKey ? { OPENAI_API_KEY: llm.openaiApiKey } : {}),
      ...(llm.anthropicApiKey
        ? { ANTHROPIC_API_KEY: llm.anthropicApiKey }
        : {}),
      // v0.1.145 — Anthropic-Subscription-OAuth token. The producer's
      // @ava/ai-provider getLLM() reads this env and applies the
      // shared bearer-fetch wrapper from `anthropic-oauth-fetch.ts`.
      ...(llm.anthropicSubscriptionToken
        ? { ANTHROPIC_AUTH_TOKEN: llm.anthropicSubscriptionToken }
        : {}),
      ...(llm.googleApiKey ? { GOOGLE_API_KEY: llm.googleApiKey } : {}),
      ...(llm.mistralApiKey ? { MISTRAL_API_KEY: llm.mistralApiKey } : {}),
      // v0.1.503 — OpenAI-kompatible Anbieter; die env-Namen entsprechen
      // denen in packages/ai-provider (getLLM/createLLM).
      ...(llm.deepseekApiKey ? { DEEPSEEK_API_KEY: llm.deepseekApiKey } : {}),
      ...(llm.xaiApiKey ? { XAI_API_KEY: llm.xaiApiKey } : {}),
      ...(llm.qwenApiKey ? { DASHSCOPE_API_KEY: llm.qwenApiKey } : {}),
      ...(llm.ollamaUrl ? { OLLAMA_URL: llm.ollamaUrl } : {}),
      // O5 — Organisationsschluessel: LLM-Aufrufe ueber GATEWAY_URL/v1/llm/<anbieter>
      // mit PRODUCER_GATEWAY_TOKEN; kein Anbieterschluessel im Kindprozess.
      ...(llm.viaGateway ? { AVA_LLM_VIA_GATEWAY: "1" } : {}),
      // ChatGPT-Abo: Token je Anfrage vom Loopback-Dienst, nie in der Umgebung.
      ...(llm.planToken && this.opts.planTokenEndpunkt?.()
        ? { OPENAI_PLAN_TOKEN_URL: this.opts.planTokenEndpunkt()!.url, OPENAI_PLAN_TOKEN_SECRET: this.opts.planTokenEndpunkt()!.secret }
        : {}),
    };
    return {
      ...process.env,
      ...(eigenerBrowser ? { CHROME_BIN: eigenerBrowser } : {}),
      ...(eigenerTreiber ? { PATH: `${eigenerTreiber}${delimiter}${process.env.PATH ?? ""}` } : {}),
      // Cloud-managed Postgres URL fetched from gateway. The
      // producer's prisma client connects directly to fly's MPG
      // cluster; schema migrations were applied by the matching
      // fly producer's deploy, not here.
      ...(databaseUrl ? { DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl } : {}),
      AMQP_URL: amqpUrl,
      // 8.v2: split producers into compute (local) + persist (cloud).
      // Local producers do LLM/scraping with the user's API key, emit
      // result events, and DON'T touch a database. Cloud-deployed
      // producers run with PRODUCER_MODE=persist and consume the
      // result events.
      PRODUCER_MODE: "compute",
      PORT: String(this.opts.config.port),
      // 2026-09-12 — nur loopback (HTTP-API + Probes). Ohne das banden die
      // Producer 0.0.0.0 und Windows legte Firewall-Inbound-Regeln fuer
      // ava.exe an ("Backdoor"-Eindruck beim Tester).
      LISTEN_HOST: "127.0.0.1",
      // Nur fuer die Log-Zeile "Application running at" (sonst steht dort 0.0.0.0).
      EXTERNAL_HOST: "127.0.0.1",
      // simple-probe k8s-style health-check ports. Producers
      // refuse to boot without them. Pin to PORT+100/+101 so each
      // producer has a unique liveness/readiness pair without
      // bookkeeping in this file.
      PROBE_LIVENESS_PORT: String(this.opts.config.port + 100),
      PROBE_READINESS_PORT: String(this.opts.config.port + 101),
      LOGLEVEL: process.env.LOGLEVEL ?? "info",
      NODE_ENV: paths().isPackaged ? "production" : "development",
      // JWT verification — producer's HTTP API verifies inbound
      // tokens against the same Keycloak realm the desktop uses.
      JWKS_URI: this.opts.jwksUri,
      // LLM provider config — pulled from the user's saved
      // provider settings via the llmConfig() callback. Producer
      // crashes at boot without these, so we treat null as a
      // soft-skip ("nicht konfiguriert" status), not a try-anyway.
      // Firmen-Verflechtungen (docs/PLAN_VERFLECHTUNGEN.md): structured-content laedt
      // Gesellschafterlisten nur, wenn die Organisation das Feature erlaubt.
      AVA_VERFLECHTUNGEN: featureEnabled("verflechtungen") ? "1" : "0",
      ...llmEnv,
      // v0.1.184 — EMBED_PROVIDER / EMBED_MODEL are set per-producer
      // via the extraEnvAsync hook in index.ts (currently only
      // company-evaluation cares, hardcoded to ollama + embeddinggemma).
      // The user-level LLM choice no longer influences embeddings.
      // Gateway URL + Bearer for /v1/proxy/* calls (operator-paid
      // valueserp etc.). Same gateway the desktop main itself uses.
      GATEWAY_URL: process.env.GATEWAY_URL ?? "https://ava-db-gateway.fly.dev",
      ...(accessToken ? { PRODUCER_GATEWAY_TOKEN: accessToken } : {}),
      // Laeufe laenger als die Token-Laufzeit (15 Min): der Producer holt
      // alle paar Minuten ein frisches Token vom Main (Patrick 2026-11-03).
      ...(this.opts.gatewayTokenEndpunkt?.()
        ? { PRODUCER_GATEWAY_TOKEN_URL: this.opts.gatewayTokenEndpunkt()!.url, PRODUCER_GATEWAY_TOKEN_SECRET: this.opts.gatewayTokenEndpunkt()!.secret }
        : {}),
      // Zwischenspeicher der Producer (z. B. Einbettungen), ueberlebt Neustarts.
      AVA_CACHE_DIR: join(screenshotDirForProducer(this.opts.config.name), "..", "..", "producer-cache", this.opts.config.name),
      // v0.1.53 — per-user AMQP queue + routing-key suffix. See
      // utils/per-user-routing.ts in each producer for the read
      // path. Empty / unset on legacy / dev paths; producer falls
      // back to the shared base queue then.
      ...(userId ? { AVA_USER_ID: userId } : {}),
      // O3 — Tenant fuer Persist-Ereignisse (vorher Default "pilot").
      ...(tenantId ? { AVA_TENANT_ID: tenantId } : {}),
      // Selenium-driven producers (structured-content,
      // company-publication, website) write per-step screenshots
      // here so the renderer can show them in the matrix drill-down.
      // The producer creates per-runId subdirectories itself; we
      // just give it the per-producer root. Producers that don't
      // run Selenium ignore this env var.
      AVA_SCREENSHOT_DIR: screenshotDirForProducer(this.opts.config.name),
      ...(this.opts.extraEnv ?? {}),
      ...(this.opts.extraEnvAsync ? await this.opts.extraEnvAsync() : {}),
    };
  }

  private async waitUntilReady(): Promise<boolean> {
    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await this.probePort()) return true;
      await sleep(HEALTH_POLL_MS);
    }
    return false;
  }

  private async probePort(): Promise<boolean> {
    return new Promise<boolean>((resolveProbe) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const net = require("node:net") as typeof import("node:net");
      const socket = new net.Socket();
      socket.setTimeout(500);
      socket.once("connect", () => {
        socket.destroy();
        resolveProbe(true);
      });
      socket.once("error", () => resolveProbe(false));
      socket.once("timeout", () => {
        socket.destroy();
        resolveProbe(false);
      });
      socket.connect(this.opts.config.port, "127.0.0.1");
    });
  }

  private killChild(): void {
    if (!this.child) return;
    try {
      this.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    this.child = null;
  }

  /**
   * v0.1.314 — Synchroner Hard-Kill für den Update-Install-Pfad.
   * Springt direkt zu `taskkill /F /T` (Windows) bzw. SIGKILL (Unix),
   * ohne SIGTERM-Grace und ohne auf das exit-Event zu warten. Notwendig
   * damit NSIS auf Windows nicht in den "AVA kann nicht geschlossen
   * werden"-Dialog läuft — der reguläre async stop()-Pfad braucht bis
   * zu 10s, während NSIS bereits versucht, die .exe zu überschreiben.
   */
  forceKill(): void {
    this.startLauf++;
    const child = this.child;
    if (!child) {
      // Ein abgesagter Start bliebe sonst auf „starting“ stehen und sperrte jeden weiteren Start.
      if (this.state === "starting" || this.state === "migrating") this.setState("idle");
      return;
    }
    this.child = null;
    try {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
          stdio: "ignore",
          detached: true,
        }).on("error", () => undefined);
      } else {
        child.kill("SIGKILL");
      }
    } catch {
      /* already gone */
    }
    this.setState("idle");
  }

  // ---- Path resolution ------------------------------------------------------

  private resolveProducerDir(): string | null {
    // v0.1.363 — short-dir layout `resources/p/<code>/` (Windows MAX_PATH
    // fix) with legacy `resources/producers/<name>/` fallback. See
    // producer-dirs.ts. Packaged root is process.resourcesPath; dev root
    // is <appPath>/resources (vendored locally by `pnpm fetch:producers`).
    const resourcesRoot = paths().isPackaged
      ? (paths().resources() ?? "")
      : join(paths().appPath(), "resources");
    return resolveProducerDirUnder(resourcesRoot, this.opts.config.name);
  }

  /**
   * v0.1.294 — Boot-Port-Cleanup. Prüft pro Port ob etwas listent;
   * wenn ja, identifiziert via `lsof` den PID und schickt SIGKILL.
   *
   * Best-effort: jede Fehlerquelle (lsof nicht installiert, Berechtigung,
   * unbekanntes OS) ist still — wir wollen den Producer-Start NIEMALS
   * blockieren, nur sauberer machen. Bei Failure spawnen wir normal
   * und der Producer wirft sein EADDRINUSE wie bisher (kept-alive).
   *
   * Windows: aktuell unsupported (lsof gibt's nicht). Auf Windows
   * skippt der Cleanup-Pfad still und wir verhalten uns wie früher.
   * Wenn das Symptom dort auftritt → separater Task mit netstat.
   */
  private async cleanupStalePorts(ports: number[]): Promise<void> {
    if (process.platform === "win32") return; // nur POSIX
    for (const port of ports) {
      try {
        const listening = await isPortListening(port);
        if (!listening) continue;
        const pids = await findPidsOnPort(port);
        // Filtere unseren eigenen Prozess + Parent raus, damit wir uns
        // nicht selbst killen. Sollte nicht passieren (wir sind kein
        // listener auf diesen Ports), aber paranoid ist gut.
        const ownPid = process.pid;
        const safe = pids.filter((p) => p !== ownPid && p > 0);
        if (safe.length === 0) continue;
        console.warn(
          `[producer-supervisor:${this.opts.config.name}] stale process(es) on port ${port}: ${safe.join(",")} — sending SIGKILL`,
        );
        for (const pid of safe) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Schon weg, oder keine Berechtigung — egal, weiter.
          }
        }
        // Kurz warten, damit der TCP-Socket frei wird. Ohne Wait
        // läuft spawn manchmal in TIME_WAIT-Reuse-Probleme.
        await sleep(150);
      } catch {
        // Cleanup ist immer best-effort.
      }
    }
  }
}

// ---- Helpers ----------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Listet etwas auf 127.0.0.1:port? Schneller TCP-connect-Probe. */
function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const finish = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(200);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, "127.0.0.1");
  });
}

/** PIDs die auf `port` listenen (TCP, IPv4+IPv6 zusammen). Best-effort. */
async function findPidsOnPort(port: number): Promise<number[]> {
  try {
    const execFileP = promisify(execFile);
    // -t: terse output (nur PIDs, eine pro Zeile)
    // -i: nur Internet-Sockets
    // -nP: keine DNS-/Service-Lookups (schneller)
    const { stdout } = await execFileP("lsof", [
      "-t",
      "-nP",
      `-iTCP:${port}`,
      "-sTCP:LISTEN",
    ]);
    return stdout
      .split("\n")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

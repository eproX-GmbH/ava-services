import { EventEmitter } from "node:events";
import { streamText, jsonSchema, tool, stepCountIs } from "ai";
import type {
  ModelMessage,
  TextStreamPart,
  ToolSet,
} from "ai";
import { createLLM, type RuntimeProvider } from "@ava/ai-provider";
import {
  createOpenAIPlanModel,
  getCachedPlanModelle,
  listePlanModelle,
  planFehlerText,
  standardPlanModell,
} from "./openai-subscription-model";
import type { OpenAISubscriptionRecord } from "./store";
import { erkenneAboLimit, mitAboRueckfall, type AboLimit } from "./abo-rueckfall";
import type { OllamaSupervisor } from "../../ollama-supervisor";
import type { AgentMessage, LlmProviderKind, OrgQuotaExceeded } from "../../../shared/types";

// O6 — Limit der Organisation erreicht (429 org_quota_exceeded vom
// Stellvertreter-Proxy). index.ts haengt den Renderer-Broadcast ein.
let orgQuotaHandler: ((info: OrgQuotaExceeded) => void) | null = null;
export function setOrgQuotaExceededHandler(fn: (info: OrgQuotaExceeded) => void): void {
  orgQuotaHandler = fn;
}

function erkenneOrgQuota(up: { detail?: string; status?: number }): OrgQuotaExceeded | null {
  if (up.status !== 429 || !up.detail || !up.detail.includes("org_quota_exceeded")) return null;
  try {
    const start = up.detail.indexOf("{");
    const o = JSON.parse(up.detail.slice(start)) as OrgQuotaExceeded;
    return o.error === "org_quota_exceeded" ? o : null;
  } catch {
    return { error: "org_quota_exceeded", scope: "off", limitCents: null, usedCents: 0, resetAt: null, hardStop: true };
  }
}

function orgQuotaText(q: OrgQuotaExceeded): string {
  const limit = q.limitCents != null ? `${(q.limitCents / 100).toFixed(2)} USD` : "das Limit";
  const bis = q.resetAt ? ` (Zurücksetzung ${new Date(q.resetAt).toLocaleString("de-DE")})` : "";
  // O6b — bei getrennten Budgets betrifft ein 429 im Chat nur das Chat-Budget.
  const was = q.channel === "chat" ? " für den Chat" : q.channel === "background" || (q.channel as string | null) === "vorschlaege" ? " für die Hintergrund-Verarbeitung" : " für KI-Aufrufe";
  return q.scope === "org_total"
    ? `Das Monatsbudget deiner Organisation${was} ist aufgebraucht (${limit})${bis}. Ein Admin kann das Limit in der AVA Konsole (https://admin.ava.bi → Limits & Verbrauch) anpassen; mit eigenem Schlüssel läuft der Chat weiter.`
    : `Dein Tagesbudget${was} über den Organisationsschlüssel ist aufgebraucht (${limit})${bis}. Ein Admin kann das Limit anpassen; mit eigenem Schlüssel läuft der Chat weiter.`;
}
import type { OllamaToolSpec } from "../types";
import type {
  LlmProvider,
  LlmProviderStatus,
  LlmStreamFrame,
  LlmStreamRequest,
  LlmStreamToolCall,
  LlmUsageSnapshot,
} from "./types";

// AiSdkProvider (Phase 8.k1).
//
// One generic provider class that wraps Vercel AI SDK's `streamText` for
// every supported vendor (ollama, openai, anthropic, google, mistral).
// Replaces the hand-rolled SSE/NDJSON parsers from 8.j.
//
// Why one class instead of one per kind:
//   - The branching in 8.j was minor (different status sources, different
//     wire formats). Wire format is now AI SDK's `fullStream`, which is
//     identical across vendors. The remaining variance is: "what does
//     'ready' mean for this provider?" — one method, three lines.
//   - New providers (anthropic, google, mistral) drop in by adding a
//     `kind` to the runtime config and a status branch. No new files.
//
// Status semantics:
//   - ollama: ready iff supervisor reports `state==='ready'` AND a model
//     id is known. The supervisor owns the child process, this provider
//     just reads its status.
//   - hosted (openai/anthropic/google/mistral): ready iff a key is
//     present in the safeStorage-backed store. Key validity (does it
//     authenticate against the API?) is verified lazily on first call —
//     reporting "ready" off mere presence keeps the picker responsive
//     and matches what 8.j shipped.
//
// Tool-call shape:
//   - Inputs: orchestrator passes `OllamaToolSpec[]` (a JSON-Schema
//     function descriptor, the legacy name predates the abstraction).
//     We wrap each `parameters` JSON Schema with AI SDK's `jsonSchema()`
//     and feed it to `tool({ inputSchema })`. No `execute` function is
//     supplied — the orchestrator runs tools and feeds results back via
//     the next `streamChat` call, exactly as it did pre-migration.
//   - Outputs: AI SDK's `tool-call` events arrive whole (they coalesce
//     argument fragments internally). We collect them and yield once on
//     the terminal frame so the orchestrator's contract — tool calls
//     visible only on the final `done:true` frame — is preserved.

export interface AiSdkProviderOptions {
  kind: LlmProviderKind;
  /** Resolves the model id for this provider. Re-read each turn so a
   *  picker change mid-session takes effect on the next send. */
  getModel: () => string;
  /**
   * Key resolver. Returns `null` for ollama (keyless) and
   * "key-not-set" / "decrypt-failed" / a plaintext key for the rest.
   * Async so the caller can hit safeStorage on demand without retaining
   * plaintext between turns.
   */
  getApiKey: () => Promise<string | null>;
  /**
   * Sync "is a key file present?" check — drives the status flag so the
   * badge matches what the API-keys panel shows ("stored"). We deliberately
   * do NOT gate status on decrypt success: a keychain that's temporarily
   * locked or rotated would otherwise silently flip the provider to "not
   * set" even though the user just saved a key. Decryption failures
   * surface at streamChat time with an actionable message instead.
   */
  hasStoredKey: () => boolean;
  /**
   * Subscribe to "the upstream key store moved" — fires for any provider
   * key change, the resolver decides if it's relevant. Returns an
   * unsubscribe handle.
   */
  onKeyChanged: (cb: () => void) => () => void;
  /**
   * Ollama-only — supervisor handle for status + base URL. Required
   * iff `kind === "ollama"`. Ignored otherwise.
   */
  supervisor?: OllamaSupervisor;
  /**
   * Phase A1 — Anthropic-only auth-mode resolver. Returns "api-key"
   * (default) or "subscription". When "subscription", the provider
   * pulls the OAuth token via `getAnthropicSubscriptionToken` instead
   * of `getApiKey` and forwards it to `createLLM` as
   * `anthropicSubscriptionToken`. Optional for non-Anthropic kinds.
   */
  getAnthropicAuthMode?: () => "api-key" | "subscription";
  /**
   * Phase A1 — Anthropic-only OAuth token resolver. Mirrors
   * `getApiKey` semantics. Required iff `kind === "anthropic"`
   * and the auth-mode resolver may return "subscription".
   */
  getAnthropicSubscriptionToken?: () => Promise<string | null>;
  /**
   * Phase A1 — sync "is the OAuth token file present?" check.
   * Drives the status flag when the active Anthropic auth mode is
   * "subscription". Optional for non-Anthropic kinds.
   */
  hasStoredAnthropicSubscriptionToken?: () => boolean;
  /**
   * Phase A1 — subscribe to subscription-token store mutations
   * (set / clear). Returns an unsubscribe handle.
   */
  onAnthropicSubscriptionTokenChanged?: (cb: () => void) => () => void;
  getOpenAIAuthMode?: () => "api-key" | "subscription";
  getOpenAISubscriptionToken?: () => Promise<string | null>;
  /** docs/PLAN_SIGN_IN_WITH_CHATGPT.md — ganzer Record (flow, planModel). */
  getOpenAISubscriptionRecord?: () => Promise<OpenAISubscriptionRecord | null>;
  hasStoredOpenAISubscriptionToken?: () => boolean;
  onOpenAISubscriptionTokenChanged?: (cb: () => void) => () => void;
  /** O5 — Stellvertreter-Proxy (Organisationsschluessel): baseURL + JWT,
   *  oder null, wenn der eigene Schluessel/Abo genutzt wird. */
  getGatewayProxy?: () => Promise<{ baseURL: string; token: string } | null>;
  /** Azure OpenAI (eigener Schluessel): lokale Bruecke statt api.openai.com; null = aus. */
  getAzureBruecke?: () => Promise<{ baseURL: string; apiKey: string } | null>;
  /**
   * ChatGPT-Abo (abo-rueckfall.ts): Ein Aufruf ueber das Abo scheiterte am Limit. Der
   * Empfaenger merkt sich die Pause und antwortet, ob es einen anderen Zugang gibt; dann
   * laeuft derselbe Aufruf sofort noch einmal darueber.
   */
  onOpenAIPlanLimit?: (limit: AboLimit) => boolean;
  /** Ein Aufruf ueber das Abo lief durch: eine Pause ist damit vorbei. */
  onOpenAIPlanErfolg?: () => void;
}

export class AiSdkProvider extends EventEmitter implements LlmProvider {
  readonly kind: LlmProviderKind;
  private readonly getModel: () => string;
  private readonly getApiKey: () => Promise<string | null>;
  private readonly hasStoredKey: () => boolean;
  private readonly supervisor?: OllamaSupervisor;
  private readonly unsubscribeKey: () => void;
  private readonly unsubscribeOllama?: () => void;
  private readonly unsubscribeSubscriptionToken?: () => void;
  private readonly unsubscribeOpenAISubscriptionToken?: () => void;
  private readonly getAnthropicAuthMode?: () => "api-key" | "subscription";
  private readonly getGatewayProxy?: () => Promise<{ baseURL: string; token: string } | null>;
  private readonly getAzureBruecke?: () => Promise<{ baseURL: string; apiKey: string } | null>;
  private readonly getAnthropicSubscriptionToken?: () => Promise<string | null>;
  private readonly hasStoredAnthropicSubscriptionToken?: () => boolean;
  private readonly getOpenAIAuthMode?: () => "api-key" | "subscription";
  private readonly getOpenAISubscriptionToken?: () => Promise<string | null>;
  private readonly getOpenAISubscriptionRecord?: () => Promise<OpenAISubscriptionRecord | null>;
  private readonly hasStoredOpenAISubscriptionToken?: () => boolean;
  private readonly onOpenAIPlanLimit?: (limit: AboLimit) => boolean;
  private readonly onOpenAIPlanErfolg?: () => void;

  constructor(opts: AiSdkProviderOptions) {
    super();
    this.kind = opts.kind;
    this.getModel = opts.getModel;
    this.getApiKey = opts.getApiKey;
    this.hasStoredKey = opts.hasStoredKey;
    this.supervisor = opts.supervisor;
    this.getAnthropicAuthMode = opts.getAnthropicAuthMode;
    this.getGatewayProxy = opts.getGatewayProxy;
    this.getAzureBruecke = opts.getAzureBruecke;
    this.getAnthropicSubscriptionToken = opts.getAnthropicSubscriptionToken;
    this.hasStoredAnthropicSubscriptionToken =
      opts.hasStoredAnthropicSubscriptionToken;
    this.getOpenAIAuthMode = opts.getOpenAIAuthMode;
    this.getOpenAISubscriptionToken = opts.getOpenAISubscriptionToken;
    this.getOpenAISubscriptionRecord = opts.getOpenAISubscriptionRecord;
    this.hasStoredOpenAISubscriptionToken =
      opts.hasStoredOpenAISubscriptionToken;
    this.onOpenAIPlanLimit = opts.onOpenAIPlanLimit;
    this.onOpenAIPlanErfolg = opts.onOpenAIPlanErfolg;

    this.unsubscribeKey = opts.onKeyChanged(() => {
      // The flag is recomputed sync each time getStatus() runs, so we
      // just need to fan a status event out to subscribers when the key
      // file appears or disappears.
      this.emit("status", this.getStatus());
    });

    if (opts.onAnthropicSubscriptionTokenChanged) {
      this.unsubscribeSubscriptionToken =
        opts.onAnthropicSubscriptionTokenChanged(() => {
          this.emit("status", this.getStatus());
        });
    }

    if (opts.onOpenAISubscriptionTokenChanged) {
      this.unsubscribeOpenAISubscriptionToken =
        opts.onOpenAISubscriptionTokenChanged(() => {
          this.emit("status", this.getStatus());
        });
    }

    if (this.kind === "ollama" && opts.supervisor) {
      const handler = (): void => {
        this.emit("status", this.getStatus());
      };
      opts.supervisor.on("status", handler);
      this.unsubscribeOllama = () =>
        opts.supervisor?.removeListener("status", handler);
    }
  }

  // ---- Status --------------------------------------------------------------

  getStatus(): LlmProviderStatus {
    if (this.kind === "ollama") return this.ollamaStatus();
    return this.hostedStatus();
  }

  onStatusChanged(listener: (s: LlmProviderStatus) => void): () => void {
    const handler = (s: LlmProviderStatus): void => listener(s);
    this.on("status", handler);
    return () => this.off("status", handler);
  }

  dispose(): void {
    this.unsubscribeKey();
    this.unsubscribeOllama?.();
    this.unsubscribeSubscriptionToken?.();
    this.unsubscribeOpenAISubscriptionToken?.();
    this.removeAllListeners();
  }

  private ollamaStatus(): LlmProviderStatus {
    const oll = this.supervisor?.getStatus();
    if (!oll) {
      return {
        kind: "ollama",
        model: null,
        ready: false,
        errorMessage: "Ollama supervisor not attached.",
      };
    }
    const model = this.getModel() || null;
    const ready = oll.state === "ready" && model !== null;
    return {
      kind: "ollama",
      model,
      ready,
      errorMessage:
        oll.state === "error"
          ? (oll.errorMessage ?? "Ollama is not running.")
          : oll.state !== "ready"
            ? "Ollama is starting."
            : !model
              ? "No LLM-role model configured."
              : null,
    };
  }

  private hostedStatus(): LlmProviderStatus {
    const model = this.getModel() || null;
    // Phase A1 — for anthropic, the credential we need depends on the
    // active auth mode. Subscription mode looks at the OAuth token blob
    // instead of `anthropic.enc`. Other hosted providers behave exactly
    // as before.
    const anthropicSub =
      this.kind === "anthropic" &&
      (this.getAnthropicAuthMode?.() ?? "api-key") === "subscription";
    const openaiSub =
      this.kind === "openai" &&
      (this.getOpenAIAuthMode?.() ?? "api-key") === "subscription";
    const hasCredential = anthropicSub
      ? (this.hasStoredAnthropicSubscriptionToken?.() ?? false)
      : openaiSub
        ? (this.hasStoredOpenAISubscriptionToken?.() ?? false)
        : this.hasStoredKey();
    const credLabel =
      anthropicSub || openaiSub
        ? `${labelFor(this.kind)} subscription token not set.`
        : `${labelFor(this.kind)} API key not set.`;
    return {
      kind: this.kind,
      model,
      ready: hasCredential && model !== null,
      errorMessage: !hasCredential
        ? credLabel
        : !model
          ? `No model selected for ${labelFor(this.kind)}.`
          : null,
    };
  }

  // ---- Streaming -----------------------------------------------------------

  /**
   * Ein Aufruf, bei Bedarf mit Rueckfall: Scheitert er ueber das ChatGPT-Abo am Limit und
   * gibt es einen anderen Zugang, laeuft er sofort noch einmal darueber (abo-rueckfall.ts).
   */
  async *streamChat(
    req: LlmStreamRequest,
  ): AsyncGenerator<LlmStreamFrame, void, void> {
    yield* mitAboRueckfall(
      () => this.versuch(req),
      (limit) => this.onOpenAIPlanLimit?.(limit) ?? false,
    );
  }

  /** Ein Durchlauf mit dem Zugang, der in diesem Moment gilt. */
  private async *versuch(
    req: LlmStreamRequest,
  ): AsyncGenerator<LlmStreamFrame & { aboLimit?: AboLimit }, void, void> {
    const status = this.getStatus();
    if (!status.ready || !status.model) {
      throw new Error(status.errorMessage ?? `${this.kind} provider not ready.`);
    }

    // Build the AI SDK LanguageModel. We construct fresh per call rather
    // than caching: keys can rotate between turns and Ollama's base URL
    // can shift if the supervisor restarts on a different port.
    const authMode =
      this.kind === "anthropic" && this.getAnthropicAuthMode
        ? this.getAnthropicAuthMode()
        : "api-key";
    const openaiAuthMode =
      this.kind === "openai" && this.getOpenAIAuthMode
        ? this.getOpenAIAuthMode()
        : "api-key";
    // v0.1.371 — der tatsächlich genutzte Auth-Modus dieses Providers.
    // Wird an humanizeProviderError gegeben, damit eine Rate-Limit-Meldung
    // im Abo-Modus NICHT die API-Key-Tier-Sprache zeigt (verwirrte Nutzer:
    // „nutzt wieder den API-Key", obwohl es das Abo-Limit war).
    const effectiveAuthMode: "api-key" | "subscription" =
      this.kind === "anthropic"
        ? authMode
        : this.kind === "openai"
          ? openaiAuthMode
          : "api-key";
    let apiKey: string | undefined;
    let anthropicSubscriptionToken: string | undefined;
    let openaiSubscriptionToken: string | undefined;
    let openaiPlanRecord: OpenAISubscriptionRecord | null = null;
    // O5 — Organisationsschluessel: Aufruf ueber das Gateway mit dem
    // Nutzer-JWT; Abo-/Key-Pfade werden dann nicht angefasst.
    const gatewayProxy = this.kind === "ollama" ? null : ((await this.getGatewayProxy?.()) ?? null);
    if (gatewayProxy) {
      apiKey = gatewayProxy.token;
    } else if (this.kind === "anthropic" && authMode === "subscription") {
      anthropicSubscriptionToken =
        (await this.getAnthropicSubscriptionToken?.()) ?? undefined;
      if (
        !anthropicSubscriptionToken &&
        this.hasStoredAnthropicSubscriptionToken?.()
      ) {
        throw new Error(
          `${labelFor(this.kind)} subscription token is unreadable. The OS keychain may have changed since it was saved. Open Whoami → API keys and re-enter the token.`,
        );
      }
    } else if (this.kind === "openai" && openaiAuthMode === "subscription") {
      openaiSubscriptionToken =
        (await this.getOpenAISubscriptionToken?.()) ?? undefined;
      openaiPlanRecord = (await this.getOpenAISubscriptionRecord?.()) ?? null;
      if (
        !openaiSubscriptionToken &&
        this.hasStoredOpenAISubscriptionToken?.()
      ) {
        throw new Error(
          `${labelFor(this.kind)} subscription token is unreadable. The OS keychain may have changed since it was saved. Open Einstellungen → KI & Kosten → Anbieter & Modell and re-connect ChatGPT.`,
        );
      }
    } else {
      apiKey = (await this.getApiKey()) ?? undefined;
      if (this.kind !== "ollama" && !apiKey && this.hasStoredKey()) {
        throw new Error(
          `${labelFor(this.kind)} API key is unreadable. The OS keychain may have changed since it was saved. Open Whoami → API keys and re-enter the key.`,
        );
      }
    }
    let baseURL =
      this.kind === "ollama"
        ? this.ollamaBaseURL()
        : gatewayProxy?.baseURL;
    // Azure OpenAI mit eigenem Schluessel: ueber die lokale Bruecke
    // (Modell → Deployment, Azure-Schluessel), nicht beim ChatGPT-Abo.
    if (!gatewayProxy && !openaiSubscriptionToken && this.getAzureBruecke) {
      const br = await this.getAzureBruecke();
      if (br) {
        baseURL = br.baseURL;
        apiKey = br.apiKey;
      }
    }
    // O6b — Kanal fuer getrennte Limits (Chat vs. Hintergrund) im Gateway.
    const proxyHeaders = gatewayProxy
      ? { authorization: `Bearer ${gatewayProxy.token}`, "x-ava-llm-channel": req.channel ?? "chat", ...(req.quelle ? { "x-ava-llm-quelle": req.quelle.slice(0, 40) } : {}) }
      : undefined;
    // v0.1.7 diagnostic: log key shape (length + masked head/tail) and
    // request shape so we can tell, post-mortem in DevTools, whether
    // the key reached this layer intact and which model the SDK is
    // about to talk to. Never logs the full key.
    if (this.kind !== "ollama") {
      const k =
        anthropicSubscriptionToken ?? openaiSubscriptionToken ?? apiKey ?? "";
      const masked =
        k.length > 8 ? `${k.slice(0, 4)}…${k.slice(-4)}` : `len=${k.length}`;
      const ascii = /^[\x20-\x7E]*$/.test(k);
      const hasWS = /\s/.test(k);
      const credKind = gatewayProxy
        ? "organisation-proxy"
        : anthropicSubscriptionToken || openaiSubscriptionToken
          ? "oauth-bearer"
          : "api-key";
      // eslint-disable-next-line no-console
      console.log(
        `[${this.kind}] outgoing call → model=${status.model} cred=${credKind} key=${masked} keyLen=${k.length} ascii=${ascii} hasWhitespace=${hasWS}`,
      );
    }
    // v0.1.442 — optionale Modell-Override pro Request (Hintergrund-Jobs
    // nutzen das guenstige Producer-Modell). Kind/Credentials unveraendert.
    const effectiveModel = req.modelOverride?.trim() || status.model;
    // docs/PLAN_SIGN_IN_WITH_CHATGPT.md — Plan-Nutzung: oeffentliche Responses
    // API mit dem vom Nutzer gewaehlten Modell (sonst Standard des Kontos).
    let planModellId: string | null = null;
    if (openaiSubscriptionToken && openaiPlanRecord) {
      planModellId = openaiPlanRecord.planModel ?? null;
      if (!planModellId) {
        const liste = getCachedPlanModelle(openaiSubscriptionToken) ?? (await listePlanModelle(openaiSubscriptionToken).catch(() => []));
        planModellId = standardPlanModell(liste);
      }
      if (!planModellId) throw new Error("Dein ChatGPT-Konto gibt fuer AVA kein Modell frei. Pruefe chatgpt.com/settings/usage oder waehle einen API-Schluessel.");
    }
    if (planModellId) {
      // Die Zeile oben nennt das Modell des Schluessels; ueber das Abo rechnet dieses hier.
      // eslint-disable-next-line no-console
      console.log(`[openai] ueber ChatGPT-Abo → model=${planModellId}`);
    }
    if (openaiSubscriptionToken && !openaiPlanRecord) {
      throw new Error("Die ChatGPT-Verbindung ist veraltet. Bitte in den Einstellungen trennen und ueber „Continue with ChatGPT“ neu anmelden.");
    }
    const model = openaiSubscriptionToken && planModellId
      ? createOpenAIPlanModel({ model: planModellId, accessToken: openaiSubscriptionToken })
      : createLLM({
          provider: this.kind as RuntimeProvider,
          model: effectiveModel,
          apiKey,
          baseURL,
          ...(proxyHeaders ? { headers: proxyHeaders } : {}),
          ...(anthropicSubscriptionToken
            ? { anthropicSubscriptionToken }
            : {}),
        });

    const tools = req.tools ? buildToolSet(req.tools) : undefined;

    // v0.1.185 — Anthropic prompt-caching.
    //
    // Without caching, every turn re-bills the full system prompt
    // (~13 k tokens) + tool schemas (~12 k tokens). Tier-1 users hit
    // the 30 k/min input-token rate-limit on the first multi-tool
    // turn, and a 5-turn session costs ~$0.60.
    //
    // We mark the system message and the LAST tool with
    // `cacheControl: { type: "ephemeral" }`. Anthropic caches
    // everything UP TO the marker, so a single marker on the last
    // tool covers the whole tools array; a separate marker on the
    // system message keeps the prompt block cacheable on its own
    // when the tool set changes between turns.
    //
    // Cache TTL is 5 min by default. First request after a stable
    // prefix costs 1.25× (cache write); every subsequent hit within
    // 5 min costs 0.1×. For multi-turn sessions that's a 60–80 %
    // input-token discount, and rate-limit counters drop with it.
    //
    // The `providerOptions.anthropic` namespace is ignored by other
    // providers (OpenAI / Ollama / Google), so leaving the markers
    // in place for those is a no-op. OpenAI does its own automatic
    // caching ≥1024 tokens regardless.
    // v0.1.500 — dritter Breakpoint: die GESPRAECHSHISTORIE. Bisher
    // waren nur System-Prompt und Tools markiert; die mit jeder Runde
    // wachsende Historie (Tool-Ergebnisse sind oft die groessten
    // Bloecke!) wurde bei Anthropic jede Runde voll neu berechnet.
    // OpenAI/Google cachen den kompletten Praefix automatisch — nur
    // Anthropic braucht die explizite Marke. Sie wandert jede Runde
    // ans Ende; Anthropic matcht den laengsten passenden Praefix, der
    // vorherige Cache-Eintrag trifft also weiterhin. Anthropic erlaubt
    // 4 Breakpoints (MAX_CACHE_BREAKPOINTS im SDK), wir nutzen 3.
    const modelMessages = toModelMessages(req.messages);
    const letzterIndex = modelMessages.length - 1;
    const cachedMessages = modelMessages.map((m, i) => {
      if (m.role === "system") {
        return {
          ...m,
          providerOptions: {
            anthropic: { cacheControl: { type: "ephemeral" as const } },
          },
        };
      }
      if (this.kind === "anthropic" && i === letzterIndex) {
        return {
          ...m,
          providerOptions: {
            anthropic: { cacheControl: { type: "ephemeral" as const } },
          },
        };
      }
      return m;
    });
    let cachedTools = tools;
    if (cachedTools && this.kind === "anthropic") {
      const keys = Object.keys(cachedTools);
      const lastKey = keys.length > 0 ? keys[keys.length - 1] : null;
      if (lastKey) {
        const lastTool = cachedTools[lastKey];
        if (lastTool) {
          const withCache = {
            ...lastTool,
            providerOptions: {
              anthropic: { cacheControl: { type: "ephemeral" as const } },
            },
          } as typeof lastTool;
          cachedTools = {
            ...cachedTools,
            [lastKey]: withCache,
          } as ToolSet;
        }
      }
    }

    const result = streamText({
      model,
      messages: cachedMessages,
      ...(cachedTools ? { tools: cachedTools } : {}),
      // Stop after a single assistant turn — we run the ReAct loop
      // ourselves so the orchestrator can interleave UI prompts /
      // user-confirmation flows between tool calls.
      stopWhen: stepCountIs(1),
      // v0.1.364 — AI-SDK-Default ist maxRetries:2 (3 Versuche). Bei
      // Anthropic-`529 Overloaded` (vorübergehende Server-Überlastung
      // auf Anbieterseite) waren das nur ~wenige Sekunden Retry-Fenster,
      // danach kam der harte „Failed after 3 attempts"-Fehler. Das SDK
      // wiederholt 429/5xx (inkl. 529) mit exponentiellem Backoff
      // (~2s,4s,8s,16s); mit 4 Retries (5 Versuche) ≈ 30 s Fenster
      // reiten wir kurze Überlast-Spitzen aus, statt dem Nutzer sofort
      // einen Fehler zu zeigen.
      maxRetries: 4,
      abortSignal: req.signal,
    });

    // Coalesce tool calls until the stream finishes. AI SDK already
    // accumulates argument fragments per tool-call into a single event,
    // so this is effectively just "collect until finish".
    const collected: LlmStreamToolCall[] = [];
    // v0.1.210 — Usage wird vom AI-SDK auf `finish` mitgeliefert
    // (`totalUsage` / `usage`). Wir sammeln es hier und yielden es
    // auf dem terminalen Frame, damit der Orchestrator es in den
    // UsageStore schreiben kann.
    let collectedUsage: LlmUsageSnapshot | undefined;

    try {
      for await (const part of result.fullStream as AsyncIterable<
        TextStreamPart<ToolSet>
      >) {
        switch (part.type) {
          case "text-delta": {
            const delta = (part as { text?: string }).text ?? "";
            if (delta.length > 0) {
              yield { done: false, contentDelta: delta };
            }
            break;
          }
          case "tool-call": {
            const tc = part as {
              toolCallId: string;
              toolName: string;
              input?: unknown;
            };
            collected.push({
              id: tc.toolCallId,
              function: {
                name: tc.toolName,
                arguments:
                  tc.input == null
                    ? {}
                    : (tc.input as Record<string, unknown>),
              },
            });
            break;
          }
          case "error": {
            const err = (part as { error?: unknown }).error;
            // v0.1.7 diagnostic: dump the full error including the
            // cause chain so DevTools shows undici's underlying
            // ECONNRESET / TLS / etc., not just the SDK's wrapper.
            // eslint-disable-next-line no-console
            console.error(`[${this.kind}] stream error part:`, err, {
              cause: err instanceof Error ? (err as { cause?: unknown }).cause : undefined,
              stack: err instanceof Error ? err.stack : undefined,
            });
            // v0.1.852 — der OpenAI-Provider liefert Fehler aus dem
            // Stream als nackte Objekte ({code, message, type}), nicht
            // als Error. Vorher endete das als „ai-sdk stream error“
            // ohne jede Ursache; jetzt lesen wir message/code heraus.
            const rawMsg = streamFehlerText(err);
            const up = extractUpstreamDetail(err);
            const msg = humanizeProviderError(
              this.kind,
              rawMsg,
              effectiveAuthMode,
              up,
            );
            const aboLimit = erkenneAboLimit({ kind: this.kind, authMode: effectiveAuthMode, text: `${rawMsg} ${up.detail ?? ""}`, status: up.status });
            yield { done: true, errorMessage: msg, ...(aboLimit ? { aboLimit } : {}) };
            return;
          }
          case "finish":
          case "abort": {
            // Durchgelaufen ueber das Abo: eine Kontingent-Pause ist damit vorbei.
            if (part.type === "finish" && openaiSubscriptionToken) this.onOpenAIPlanErfolg?.();
            // v0.1.210 — Usage-Snapshot aus dem finish-Frame ziehen.
            // Schema je nach AI-SDK-Version etwas variant; wir lesen
            // defensiv beides (`totalUsage` neu, `usage` alt).
            const finishPart = part as unknown as {
              totalUsage?: Record<string, unknown>;
              usage?: Record<string, unknown>;
              providerMetadata?: Record<string, Record<string, unknown>>;
              response?: { headers?: Record<string, string> };
            };
            collectedUsage = extractUsageFromFinish(
              this.kind,
              finishPart,
            );
            yield {
              done: true,
              ...(collected.length > 0 ? { toolCalls: collected } : {}),
              ...(collectedUsage ? { usage: collectedUsage } : {}),
            };
            return;
          }
          default:
            // Ignore other event kinds (reasoning, sources, step-start,
            // step-finish, tool-input-* deltas) — the orchestrator
            // doesn't surface them yet. Adding visibility is a follow-up.
            break;
        }
      }
    } catch (err) {
      // streamText throws on auth errors / network failures before the
      // first frame. Translate into our terminal error frame so the
      // orchestrator's catch block treats the turn as a sticky error.
      //
      // v0.1.7 diagnostic: dump the full error + cause chain to
      // DevTools console. The wrapped message shown to the user often
      // hides the underlying network reason (e.g. SDK says
      // "Cannot connect to API: read ECONNRESET" but the cause has
      // the actual TLS or DNS detail).
      // eslint-disable-next-line no-console
      console.error(`[${this.kind}] streamText threw before first frame:`, err, {
        cause: err instanceof Error ? (err as { cause?: unknown }).cause : undefined,
        stack: err instanceof Error ? err.stack : undefined,
        name: err instanceof Error ? err.name : typeof err,
      });
      // v0.1.364 — auch den „throw vor dem ersten Frame"-Pfad durch
      // humanizeProviderError schicken (vorher kam hier die rohe
      // englische SDK-Meldung ungefiltert durch). Manche Fehler (u. a.
      // ein nach Retries erschöpftes `529 Overloaded`) werfen synchron,
      // bevor ein Stream-`error`-Part kommt.
      const rawMsg = err instanceof Error ? err.message : String(err);
      const up = extractUpstreamDetail(err);
      const orgQuota = erkenneOrgQuota(up);
      if (orgQuota) {
        orgQuotaHandler?.(orgQuota);
        yield { done: true, errorMessage: orgQuotaText(orgQuota) };
        return;
      }
      const msg = humanizeProviderError(
        this.kind,
        rawMsg,
        effectiveAuthMode,
        up,
      );
      const aboLimit = erkenneAboLimit({ kind: this.kind, authMode: effectiveAuthMode, text: `${rawMsg} ${up.detail ?? ""}`, status: up.status });
      yield { done: true, errorMessage: msg, ...(aboLimit ? { aboLimit } : {}) };
      return;
    }

    // Defensive: if the iterable ended without a `finish`/`abort` part
    // (shouldn't happen, but cheap to guard) emit a terminal anyway.
    yield {
      done: true,
      ...(collected.length > 0 ? { toolCalls: collected } : {}),
      ...(collectedUsage ? { usage: collectedUsage } : {}),
    };
  }

  private ollamaBaseURL(): string {
    const oll = this.supervisor?.getStatus();
    // ollama-ai-provider-v2 expects the `/api` suffix.
    return (oll?.host ?? "http://localhost:11434") + "/api";
  }
}

// ---- Translation helpers ---------------------------------------------------

/**
 * Translate AVA's internal `AgentMessage[]` into AI SDK's `ModelMessage[]`.
 * The shapes diverge in three ways the orchestrator is blind to:
 *  - assistant `tool_calls` become `content: [{ type: "tool-call", … }]`.
 *  - `tool` role messages become `content: [{ type: "tool-result", … }]`.
 *  - tool-call inputs are always objects, never the string-encoded JSON
 *    that some vendors (OpenAI) historically returned.
 */
function toModelMessages(messages: AgentMessage[]): ModelMessage[] {
  // v0.1.277 — Anti-corruption pass. Anthropic ist strikt: jeder text-
  // Content-Block muss non-empty sein, sonst lehnt das API mit
  // "messages: text content blocks must be non-empty" ab und der
  // ganze Turn schlägt fehl. Quellen für leere Texte in unserer History:
  //   - Abort mitten im Stream (assistantContent="" + ggf. toolCalls)
  //   - Tool-Result, dessen run() {} oder null returnt
  //   - Defekte alte Transcripts aus früheren Versionen
  // Strategie: (a) No-Op-Assistant-Turns rauswerfen, (b) für alle anderen
  // einen Platzhalter einsetzen damit Anthropic nicht 400t.
  const PLACEHOLDER = "[leer]";
  const safe = (s: string | null | undefined): string => {
    if (typeof s !== "string") return PLACEHOLDER;
    return s.trim().length > 0 ? s : PLACEHOLDER;
  };

  return messages
    .filter((m) => {
      if (m.role !== "assistant") return true;
      const hasContent =
        typeof m.content === "string" && m.content.trim().length > 0;
      const hasTools = m.toolCalls && m.toolCalls.length > 0;
      // Komplett leere Assistant-Messages (kein Text, keine Tools) sind
      // No-Op-Turns aus abgebrochenen Streams — raus damit.
      return hasContent || hasTools;
    })
    .map((m): ModelMessage => {
      if (m.role === "tool") {
        return {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: m.toolCallId ?? "",
              toolName: extractToolNameFromContent(m.content),
              output: { type: "text", value: safe(m.content) },
            },
          ],
        };
      }
      if (m.role === "system") {
        return { role: "system", content: safe(m.content) };
      }
      if (m.role === "user") {
        // v0.1.257 — wenn der Turn Bilder enthält, Multipart-Content. Die
        // AI-SDK normalisiert das pro-Provider (Anthropic → image_url,
        // OpenAI → image_url, Google → inlineData, …). Provider ohne
        // Vision lassen die Bilder im SDK-Adapter durchrutschen und
        // ignorieren sie — wir gaten zusätzlich im Renderer (D13).
        if (m.images && m.images.length > 0) {
          const parts: Array<
            | { type: "text"; text: string }
            | { type: "image"; image: string; mediaType?: string }
          > = [];
          if (m.content && m.content.trim().length > 0) {
            parts.push({ type: "text", text: m.content });
          }
          for (const img of m.images) {
            parts.push({
              type: "image",
              image: `data:${img.mimeType};base64,${img.base64}`,
              mediaType: img.mimeType,
            });
          }
          // Wenn kein text-Part UND keine Images (theoretisch unmöglich
          // weil images.length > 0 hier), kein leerer Content.
          return { role: "user", content: parts };
        }
        return { role: "user", content: safe(m.content) };
      }
      // assistant
      if (!m.toolCalls || m.toolCalls.length === 0) {
        return { role: "assistant", content: safe(m.content) };
      }
      const parts: Array<
        | { type: "text"; text: string }
        | {
            type: "tool-call";
            toolCallId: string;
            toolName: string;
            input: Record<string, unknown>;
          }
      > = [];
      if (m.content && m.content.trim().length > 0) {
        parts.push({ type: "text", text: m.content });
      }
      for (const tc of m.toolCalls) {
        const input =
          typeof tc.args === "string"
            ? safeJsonParseObject(tc.args)
            : ((tc.args ?? {}) as Record<string, unknown>);
        parts.push({
          type: "tool-call",
          toolCallId: tc.id,
          toolName: tc.name,
          input,
        });
      }
      return { role: "assistant", content: parts };
    });
}

function safeJsonParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Tool-result messages don't carry the original tool name in our
 * AgentMessage shape — orchestrator pairs them by toolCallId. AI SDK's
 * tool-result part requires `toolName`, but it doesn't validate against
 * the tool registry, so an empty string would be accepted. We do the
 * minimal-effort thing: leave it blank when we can't recover it. The
 * orchestrator never reads it back.
 */
function extractToolNameFromContent(_content: string): string {
  return "";
}

/**
 * Wrap our internal `OllamaToolSpec[]` (raw JSON-Schema function
 * descriptors) into AI SDK's `ToolSet` format. Each tool becomes a
 * declaration-only entry — the orchestrator handles execution.
 */
function buildToolSet(specs: OllamaToolSpec[]): ToolSet {
  const out: ToolSet = {};
  for (const spec of specs) {
    out[spec.function.name] = tool({
      description: spec.function.description,
      inputSchema: jsonSchema(spec.function.parameters),
    });
  }
  return out;
}

/**
 * v0.1.186 — translate provider error strings into actionable German
 * for the chat UI. The renderer currently surfaces `errorMessage` as
 * a plain inline error bubble; raw Anthropic / OpenAI messages are
 * English, very long, and bury the actionable bit ("you're rate
 * limited, wait 30 s") under SDK boilerplate.
 *
 * We pattern-match on common cases and leave anything we don't
 * recognise untouched so unknown errors still surface verbatim.
 *
 * Recognised buckets:
 *   - Rate-limit (HTTP 429 / "rate limit" / "exceed your org's …"):
 *     tell the user we hit the per-minute input-token cap and what
 *     to do (warten / Tier upgraden).
 *   - Auth / 401 / invalid key: tell them to re-enter the key in
 *     Settings — we don't echo the key.
 *   - Quota / 402 / "insufficient_quota": tell them billing is the
 *     issue (kein Tier-Wechsel, sondern Guthaben).
 */
// v0.1.384 — Den ECHTEN Upstream-Response-Body + HTTP-Status aus dem
// AI-SDK-Fehlerobjekt ziehen. Das AI-SDK wirft/streamt bei HTTP-Fehlern eine
// APICallError mit `responseBody` (roher HTTP-Body) und `statusCode`; bei
// einem 400 enthält `err.message` aber nur „Bad Request", der konkrete Grund
// steht im Body (z. B. `invalid_request_error: instructions too long`,
// `unsupported tool type`, …). Den heben wir hoch, damit er in der
// Chat-Meldung sichtbar wird — sonst ist der Fehler ohne Konsolen-/Log-Zugriff
// nicht diagnostizierbar. Entpackt rekursiv die `cause`-Kette.
/**
 * Lesbarer Text aus einem Stream-Fehler: Error.message, String oder
 * bei Objekten message / error.message / code / type, sonst JSON.
 */
function streamFehlerText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    const inner =
      e.error && typeof e.error === "object"
        ? (e.error as Record<string, unknown>)
        : undefined;
    const message =
      typeof e.message === "string"
        ? e.message
        : typeof inner?.message === "string"
          ? inner.message
          : undefined;
    const code =
      typeof e.code === "string"
        ? e.code
        : typeof inner?.code === "string"
          ? inner.code
          : typeof e.type === "string"
            ? e.type
            : undefined;
    if (message) return code ? `${message} (${code})` : message;
    if (code) return code;
    try {
      return JSON.stringify(err).slice(0, 400);
    } catch {
      /* nicht serialisierbar */
    }
  }
  return "ai-sdk stream error";
}

function extractUpstreamDetail(err: unknown): {
  detail?: string;
  status?: number;
} {
  if (!err || typeof err !== "object") return {};
  const e = err as Record<string, unknown>;
  const status =
    typeof e.statusCode === "number"
      ? e.statusCode
      : typeof e.status === "number"
        ? e.status
        : undefined;
  let body: string | undefined;
  if (typeof e.responseBody === "string" && e.responseBody.trim().length > 0) {
    body = e.responseBody;
  } else if (e.data != null) {
    try {
      body = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
    } catch {
      /* nicht serialisierbar */
    }
  }
  if (!body && e.cause && typeof e.cause === "object") {
    const inner = extractUpstreamDetail(e.cause);
    return { detail: inner.detail, status: status ?? inner.status };
  }
  if (!body && !(err instanceof Error) && (e.message != null || e.code != null || e.error != null)) {
    try {
      body = JSON.stringify(err);
    } catch {
      /* nicht serialisierbar */
    }
  }
  return {
    detail: body ? body.replace(/\s+/g, " ").trim().slice(0, 800) : undefined,
    status,
  };
}

function humanizeProviderError(
  kind: LlmProviderKind,
  raw: string,
  authMode: "api-key" | "subscription" = "api-key",
  upstream?: { detail?: string; status?: number },
): string {
  const lower = raw.toLowerCase();
  const label = labelFor(kind);
  const detail = upstream?.detail;

  // docs/PLAN_SIGN_IN_WITH_CHATGPT.md — Fehler der Plan-Nutzung tragen
  // code "chatgpt_plan" und einen fertigen deutschen Text (planFehlerText).
  // Der darf nicht in der API-Key-Sprache enden („API-Key pruefen“).
  const planQuelle = `${raw} ${detail ?? ""}`;
  // v0.1.853 — Plan-Fehler, die OpenAI als Ereignis IM Stream schickt
  // (Status 200, also nicht vom Plan-Fetch abgefangen), tragen die
  // subscription_sharing_*-Codes; gleicher deutscher Text wie beim
  // HTTP-Fehler.
  if (authMode === "subscription" && planQuelle.includes("subscription_sharing_")) {
    const t = planFehlerText(0, planQuelle);
    if (t) return `ChatGPT-Abo: ${t}`;
  }
  if (planQuelle.includes("chatgpt_plan")) {
    const m = /"message"\s*:\s*"([^"]{10,400})"/.exec(planQuelle);
    return `ChatGPT-Abo: ${m?.[1] ?? "Die Anfrage ueber dein ChatGPT-Abo wurde abgelehnt. Pruefe chatgpt.com/settings/usage oder verbinde dich in den Einstellungen neu."}`;
  }

  // Rate-limit (both Anthropic "exceed your organization's rate limit"
  // and OpenAI "rate_limit_exceeded" / "429").
  if (
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("429") ||
    lower.includes("too many requests")
  ) {
    // Try to surface the specific numeric limit if Anthropic gave one.
    const tokenLimitMatch = raw.match(
      /rate limit of\s+([\d.,]+)\s+input tokens per minute/i,
    );
    const limitDetail = tokenLimitMatch
      ? ` (Limit: ${tokenLimitMatch[1]} Eingabe-Tokens pro Minute)`
      : "";
    // v0.1.209 — `retry-after`-Wert aus der Fehlermeldung extrahieren,
    // falls vorhanden. Anthropic schreibt das in den Body als
    // `Please retry after 23 seconds` o. Ä.
    const retryMatch = raw.match(/retry[- ]?after[: ]+(\d+)\s*(seconds|s)\b/i);
    const retryDetail = retryMatch
      ? ` Anthropic empfiehlt ${retryMatch[1]} Sekunden Wartezeit.`
      : " Bitte 30–60 Sekunden warten und erneut versuchen.";

    // v0.1.371 — Abo-Modus: das 429 stammt vom NUTZUNGSLIMIT des Pro/Max-
    // Abos, NICHT vom API-Key. Vorher zeigte AVA hier die API-Key-Tier-
    // Sprache („Tier 1, 30 000 Input-Tokens, console.anthropic.com") —
    // dadurch dachten Nutzer fälschlich, AVA sei wieder auf den alten
    // API-Key zurückgefallen. AVA nutzt korrekt das Abo; das Abo selbst
    // hat aber ein Limit pro Zeitfenster (bei langen, werkzeugintensiven
    // Recherchen schnell erreicht).
    if (authMode === "subscription") {
      const aboLabel = kind === "openai" ? "ChatGPT" : "Claude";
      // v0.1.373 — KEIN „ein paar Minuten" mehr: das Sitzungs-Budget der
      // Abos (v. a. Pro) setzt sich erst nach einem festen Fenster zurück
      // (oft mehrere Stunden, vom Nutzer bestätigt: Pro-Sitzung 5 h). Wir
      // verweisen auf die echte Restzeit in der Claude-App und bieten den
      // kostenlosen, limitfreien Ausweg an: lokales Ollama-Modell.
      const retryHint = retryMatch
        ? ` ${aboLabel} nennt eine Wartezeit von ~${retryMatch[1]} Sekunden.`
        : "";
      return (
        `${label}: Nutzungslimit deines ${aboLabel}-Abos erreicht${limitDetail}.${retryHint} ` +
        `Das Abo-Budget setzt sich nicht sofort zurück, sondern erst nach einem ` +
        `festen Zeitfenster (bei Pro oft mehrere Stunden — die genaue Restzeit ` +
        `steht in der ${aboLabel}-App unter „Nutzung"). Für die Zwischenzeit ` +
        `kannst du unter Einstellungen → KI & Kosten auf ein lokales Ollama-Modell ` +
        `umschalten (kostenlos, ohne Limit).`
      );
    }

    // v0.1.209 — Anthropic-spezifisch (API-Key-Pfad): direkter Deeplink zur
    // Console-Limits-Seite + Tier-2-Erklärung. Für andere Provider bleibt
    // der generische Hinweis.
    if (kind === "anthropic") {
      return (
        `Anthropic: Minutenlimit erreicht${limitDetail}.${retryDetail}\n\n` +
        `Anthropics Standard-Tier (Tier 1) liegt bei 30 000 Input-Tokens ` +
        `pro Minute — bei längeren Recherchen knapp. Tier 2 verdoppelt ` +
        `das Limit und schaltet automatisch frei, sobald 5 USD über ` +
        `die API verbraucht oder vorab eingezahlt wurden. ` +
        `Status prüfen: https://console.anthropic.com/settings/limits`
      );
    }
    return (
      `${label}: Anfrage-Limit pro Minute überschritten${limitDetail}.${retryDetail} ` +
      `Falls das häufig passiert, kannst du in deinem ${label}-Konto ` +
      `den Tier (Guthaben aufladen) erhöhen, um das Limit anzuheben.`
    );
  }

  // v0.1.364 — Überlastung des Anbieters (Anthropic `529 Overloaded` /
  // `overloaded_error`, allgemein 503 / „service unavailable"). Das ist
  // ein VORÜBERGEHENDER Engpass auf Anbieterseite, KEIN Konto-/Key-/
  // Guthaben-Problem. Das AI-SDK hat schon mehrfach automatisch
  // wiederholt (siehe maxRetries) — kommt es trotzdem durch, ist der
  // Spike länger. Klare, beruhigende Meldung + Hinweis „gleich erneut
  // senden" statt der rohen „Failed after 3 attempts. Last error:
  // Overloaded"-Zeile.
  if (
    lower.includes("overloaded") ||
    lower.includes("529") ||
    lower.includes("503") ||
    lower.includes("service unavailable") ||
    lower.includes("service_unavailable") ||
    lower.includes("temporarily unavailable")
  ) {
    return (
      `${label}: Die KI-Server von ${label} sind gerade kurzzeitig ` +
      `überlastet — ein vorübergehender Engpass auf ${label}-Seite, ` +
      `nicht bei dir. AVA hat es bereits mehrfach automatisch wiederholt. ` +
      `Bitte in ein paar Sekunden einfach erneut senden.`
    );
  }

  // Auth / invalid key.
  if (
    lower.includes("401") ||
    lower.includes("invalid_api_key") ||
    lower.includes("authentication") ||
    lower.includes("unauthorized") ||
    lower.includes("invalid authentication")
  ) {
    return (
      `${label}: Authentifizierung fehlgeschlagen. ` +
      `Bitte API-Key in den Einstellungen prüfen und ggf. neu eintragen.`
    );
  }

  // Quota / billing.
  if (
    lower.includes("insufficient_quota") ||
    lower.includes("billing") ||
    lower.includes("402") ||
    lower.includes("payment required") ||
    lower.includes("purchase credits")
  ) {
    return (
      `${label}: Kein Guthaben mehr auf dem API-Konto. ` +
      `Bitte im ${label}-Konto Guthaben aufladen, dann erneut versuchen.`
    );
  }

  // Model not found / wrong model id.
  if (
    lower.includes("model_not_found") ||
    lower.includes("does not exist") ||
    (lower.includes("model") && lower.includes("not found"))
  ) {
    return (
      `${label}: Das gewählte Modell ist mit deinem Konto nicht verfügbar. ` +
      `Bitte in den Einstellungen ein anderes Modell wählen.`
    );
  }

  // Fall-through: prefix with the provider label so it's clear who
  // failed. v0.1.384 — den echten Upstream-Body anhängen, falls vorhanden,
  // statt nur die opake SDK-Kurzmeldung.
  return detail ? `${label}: ${raw}\n\n${detail}` : `${label}: ${raw}`;
}

function labelFor(kind: LlmProviderKind): string {
  switch (kind) {
    case "ollama":
      return "Ollama";
    case "openai":
      return "OpenAI";
    case "anthropic":
      return "Anthropic";
    case "google":
      return "Google";
    case "mistral":
      return "Mistral";
    case "deepseek":
      return "DeepSeek";
    case "xai":
      return "xAI (Grok)";
    case "qwen":
      return "Qwen";
  }
}

// ---- v0.1.210 — Usage-Extraktor -------------------------------------------
//
// Liest aus dem AI-SDK-finish-Part:
//   - totalUsage / usage: { inputTokens, outputTokens, ... }
//   - providerMetadata.anthropic: { cacheCreationInputTokens, cacheReadInputTokens }
//   - response.headers: rate-limit-Header pro Provider
//
// Provider-spezifische Header werden in `quotaSnapshot` aggregiert. UI
// rendert nur, was tatsächlich gesetzt wurde.

function extractUsageFromFinish(
  kind: LlmProviderKind,
  part: {
    totalUsage?: Record<string, unknown>;
    usage?: Record<string, unknown>;
    providerMetadata?: Record<string, Record<string, unknown>>;
    response?: { headers?: Record<string, string> };
  },
): LlmUsageSnapshot | undefined {
  const u = (part.totalUsage ?? part.usage ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const inputTokens =
    num(u.inputTokens) ?? num(u.promptTokens) ?? num(u.input_tokens);
  const outputTokens =
    num(u.outputTokens) ?? num(u.completionTokens) ?? num(u.output_tokens);
  // Anthropic-Cache: in providerMetadata.anthropic. AI-SDK 5 mappt das
  // teilweise auch nach totalUsage.cachedInputTokens / nicht-standard.
  const anth = part.providerMetadata?.anthropic ?? {};
  const cacheReadTokens =
    num((anth as Record<string, unknown>).cacheReadInputTokens) ??
    num(u.cachedInputTokens);
  const cacheWriteTokens = num(
    (anth as Record<string, unknown>).cacheCreationInputTokens,
  );
  const quotaSnapshot = headersToQuotaSnapshot(kind, part.response?.headers);

  const empty =
    inputTokens == null &&
    outputTokens == null &&
    cacheReadTokens == null &&
    cacheWriteTokens == null &&
    !quotaSnapshot;
  if (empty) return undefined;
  return {
    ...(inputTokens != null ? { inputTokens } : {}),
    ...(outputTokens != null ? { outputTokens } : {}),
    ...(cacheReadTokens != null ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens != null ? { cacheWriteTokens } : {}),
    ...(quotaSnapshot ? { quotaSnapshot } : {}),
  };
}

/**
 * Pro Provider die Rate-Limit-Header in eine getypte QuotaSnapshot
 * mappen. Was wir kennen, kommt in die strukturierten Felder; den Rest
 * legen wir als `raw` ab — die UI kann selber entscheiden was sie
 * davon rendert.
 */
function headersToQuotaSnapshot(
  kind: LlmProviderKind,
  headers: Record<string, string> | undefined,
): NonNullable<LlmUsageSnapshot["quotaSnapshot"]> | undefined {
  if (!headers || Object.keys(headers).length === 0) return undefined;
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  const out: NonNullable<LlmUsageSnapshot["quotaSnapshot"]> = {};
  const num = (k: string): number | undefined => {
    const v = lower[k];
    if (v == null) return undefined;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : undefined;
  };
  const raw: Record<string, string> = {};

  if (kind === "anthropic") {
    const i = num("anthropic-ratelimit-input-tokens-remaining");
    const o = num("anthropic-ratelimit-output-tokens-remaining");
    const r = num("anthropic-ratelimit-requests-remaining");
    if (i != null) out.inputTokensRemaining = i;
    if (o != null) out.outputTokensRemaining = o;
    if (r != null) out.requestsRemaining = r;
    const reset = lower["anthropic-ratelimit-input-tokens-reset"];
    if (reset) out.resetAt = reset;
    // Anthropic-OAuth-Abo-Priority-Window (falls Anthropic ihn jemals
    // surface't — Stand 2026-05 inkonsistent dokumentiert). Wir
    // legen alle anthropic-Header zusätzlich roh ab.
    for (const [k, v] of Object.entries(lower)) {
      if (k.startsWith("anthropic-ratelimit-")) raw[k] = v;
    }
  } else if (kind === "openai") {
    const i = num("x-ratelimit-remaining-tokens");
    const r = num("x-ratelimit-remaining-requests");
    if (i != null) out.inputTokensRemaining = i;
    if (r != null) out.requestsRemaining = r;
    const reset = lower["x-ratelimit-reset-tokens"];
    if (reset) out.resetAt = reset;
    for (const [k, v] of Object.entries(lower)) {
      if (k.startsWith("x-ratelimit-")) raw[k] = v;
    }
  } else if (kind === "mistral") {
    const i = num("ratelimit-remaining-tokens");
    const r = num("ratelimit-remaining-requests");
    if (i != null) out.inputTokensRemaining = i;
    if (r != null) out.requestsRemaining = r;
    const reset = lower["ratelimit-reset"];
    if (reset) out.resetAt = reset;
    for (const [k, v] of Object.entries(lower)) {
      if (k.startsWith("ratelimit-")) raw[k] = v;
    }
  }
  // Google + Ollama: aktuell keine zuverlässigen Rate-Limit-Header.

  const empty =
    out.inputTokensRemaining == null &&
    out.outputTokensRemaining == null &&
    out.requestsRemaining == null &&
    out.resetAt == null &&
    Object.keys(raw).length === 0;
  if (empty) return undefined;
  if (Object.keys(raw).length > 0) out.raw = raw;
  return out;
}

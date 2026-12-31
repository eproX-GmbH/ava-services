import { AzureBruecke } from "./azure-bruecke";
import type { AzureOpenAIConfig } from "../../../shared/azure-openai";
import { EventEmitter } from "node:events";
import { getCachedPlanModelle, listePlanModelle, standardPlanModell } from "./openai-subscription-model";
import { AboPause, openaiZugangsart, type AboLimit } from "./abo-rueckfall";
import type { OpenAISubscriptionRecord } from "./store";
import type { ChatgptPlanStand } from "../../../shared/types";
import { listCatalog, recommendedFor, gatewayProxyBaseURL } from "@ava/ai-provider";
import { getOrgPolicy } from "../../org-policy";
import type { CatalogEntry, CatalogProvider } from "@ava/ai-provider";
import type { OllamaSupervisor } from "../../ollama-supervisor";
import { AiSdkProvider } from "./ai-sdk-provider";
import { ProviderConfigStore } from "./store";
import {
  probeAnthropicSubscription,
  validateApiKey,
  validateAzureOpenAIKey,
  type KeyValidation,
} from "./validate-key";
// v0.1.216 — detectAnthropicTier wird nicht mehr aufgerufen, seit
// der API-Key-Pfad entfernt ist. Import bleibt für den Moment
// auskommentiert — wenn wir die Entscheidung jemals revertieren,
// einfach wieder einkommentieren und den Tier-Probe-Call in
// setApiKey wieder anhängen.
// import { detectAnthropicTier } from "./anthropic-tier";
import type {
  KeySource,
  AnthropicAuthMode,
  AnthropicTierInfo,
  HostedProviderKind,
  LlmProviderKind,
  ProviderCatalogEntry,
  ProviderConfig,
} from "../../../shared/types";
import type {
  LlmProvider,
  LlmProviderStatus,
  LlmStreamFrame,
  LlmStreamRequest,
} from "./types";
import { nurRegisterVerarbeitung } from "../../worker-modus";

// LlmProviderManager (Phase 8.j, expanded in 8.k1).
//
// Holds one `AiSdkProvider` per supported kind, picks the active one off
// the persisted config, and re-emits a unified status whenever EITHER
// the active provider's inner state OR the config changes.
//
// The orchestrator delegates `streamChat` to the manager rather than
// holding a provider directly — this lets the user flip provider
// mid-conversation (e.g. "switch to Anthropic" from a tool call) without
// the orchestrator caring.
//
// Switching contract:
//   - `setProvider(kind)` only succeeds for hosted providers if the key
//     is set. We surface the failure via thrown Error so the calling
//     tool can report it back to the model.
//   - Switching does NOT abort the in-flight request. The orchestrator
//     captured a reference to the active provider when it started the
//     turn; the new provider only takes over on the next turn.

const ALL_KINDS: readonly LlmProviderKind[] = [
  "ollama",
  "openai",
  "anthropic",
  "google",
  "mistral",
];


/** Hintergrundaufruf im Worker-Modus abgewiesen (kein Fehler des Modells). */
export class WorkerModusSperre extends Error {
  constructor(public readonly quelle: string) {
    super(`Worker-Modus: KI-Hintergrundaufruf unterdrückt (${quelle})`);
    this.name = "WorkerModusSperre";
  }
}

export class LlmProviderManager extends EventEmitter {
  private readonly store: ProviderConfigStore;
  private readonly providers: Record<LlmProviderKind, AiSdkProvider>;
  /** Keeps current status so getStatus() is sync. */
  private status: LlmProviderStatus;
  /** O5 — Organisationskontext: hinterlegte Anbieter (Hinweis), Gateway,
   *  JWT-Getter. Von organisation.ts / index.ts gesetzt. */
  private org: {
    providers: Partial<Record<LlmProviderKind | "apify", string>>;
    gatewayUrl: string;
    getToken: () => Promise<string | null>;
    /** Vorgabe der Organisation; fehlt sie, gilt "erlaubt" (bisheriges Verhalten). */
    apifyEigenerErlaubt?: boolean;
    /** docs/PLAN_SIGN_IN_WITH_CHATGPT.md: persoenliches ChatGPT-Abo erlaubt? Fehlt sie, gilt "ja". */
    chatgptPlanErlaubt?: boolean;
    /** docs/PLAN_CHATGPT_ABO_UEBERALL.md: unter Anbieter-Sperre Producer ueber das Abo erlaubt? Fehlt sie, gilt "nein". */
    chatgptPlanProducer?: boolean;
    /** Der OpenAI-Organisationsschluessel ist ein Azure-OpenAI-Schluessel (Gateway uebersetzt). */
    openaiAzure?: boolean;
  } = { providers: {}, gatewayUrl: "", getToken: async () => null };

  /**
   * Azure OpenAI mit dem eigenen Schluessel (shared/azure-openai.ts): lokale
   * Bruecke, ueber die Chat, Producer, Recherche und Telegram laufen.
   */
  readonly azureBruecke = new AzureBruecke({
    ziel: async () => {
      const cfg = this.store.getConfig().openaiAzure;
      if (!cfg) return null;
      const key = await this.store.getKey("openai");
      return key ? { cfg, key } : null;
    },
    log: (z) => console.warn(z),
  });

  /** ChatGPT-Abo: Pause nach erschoepftem Kontingent (abo-rueckfall.ts). */
  private readonly aboPause = new AboPause();
  private aboPauseWecker: ReturnType<typeof setTimeout> | null = null;

  /** Letzte bekannte Kurzfassung der ChatGPT-Verbindung (sync fuer das Bundle). */
  private planZusammenfassung: { flow: "plan"; email: string | null; modell: string | null; planScope: boolean; token: string | null } | null = null;

  /** Woran sich die ChatGPT-Verbindung erkennen laesst, ohne das wechselnde Token. */
  private planKennung(): string {
    const z = this.planZusammenfassung;
    return z ? JSON.stringify([z.flow, z.email, z.modell, z.planScope]) : "";
  }

  constructor(supervisor: OllamaSupervisor) {
    super();
    this.store = ProviderConfigStore.shared();
    // Die Kurzfassung kommt asynchron; erst danach weiss der Status, ob das Abo der Zugang ist.
    void this.planZusammenfassungLaden().then(() => this.recompute());
    this.store.on("openaiSubscriptionTokenChanged", () => {
      // Der stuendliche Refresh tauscht nur das Token; die Dienste holen es je Anfrage selbst.
      // `configChanged` startet sie neu und gehoert nur zu einer wirklich anderen Verbindung.
      // (Befund 2026-12-31, PM-2026-0117: seit dem 16.12. startete jeder Refresh alle Dienste neu,
      // mitten in laufenden Importen.)
      const vorher = this.planKennung();
      void this.planZusammenfassungLaden().then(() => {
        if (this.planKennung() !== vorher) this.emit("configChanged");
        this.recompute();
      });
    });

    // Build all five providers up-front. They're cheap (no I/O at
    // construction) and pre-wiring lets `setProvider()` flip without
    // touching the network or filesystem.
    const make = (kind: LlmProviderKind): AiSdkProvider =>
      new AiSdkProvider({
        kind,
        getModel: () => this.resolveModel(kind),
        // v0.1.553 — unter Anbieter-Sperre zaehlen eigene Schluessel nicht.
        getApiKey:
          kind === "ollama"
            ? async () => null
            : async () => (this.isProviderLocked() ? null : this.store.getKey(kind as HostedProviderKind)),
        hasStoredKey:
          kind === "ollama"
            ? () => true
            : () =>
                this.isProviderLocked()
                  ? this.keySource(kind) === "organisation"
                  : this.store.hasKey(kind as HostedProviderKind) || this.keySource(kind) === "organisation",
        ...(kind === "openai" ? { getAzureBruecke: () => (this.azureAktiv() ? this.azureBruecke.zugang() : Promise.resolve(null)) } : {}),
        getGatewayProxy: async () => {
          if (kind === "ollama" || this.keySource(kind) !== "organisation") return null;
          const token = await this.org.getToken();
          const baseURL = this.org.gatewayUrl ? gatewayProxyBaseURL(this.org.gatewayUrl, kind) : null;
          if (!token || !baseURL) return null;
          return { baseURL, token };
        },
        onKeyChanged: (cb) => {
          const handler = (changedKind: HostedProviderKind): void => {
            // Only fire the per-provider listener when its own key moved.
            if (kind !== "ollama" && changedKind === kind) cb();
          };
          this.store.on("keyChanged", handler);
          return () => this.store.off("keyChanged", handler);
        },
        ...(kind === "ollama" ? { supervisor } : {}),
        // Phase A1 — Anthropic-only auth-mode resolvers. Other kinds
        // pass them through as undefined and fall back to the legacy
        // api-key path.
        // Claude-Abo-OAuth wurde entfernt — Anthropic läuft NUR per
        // API-Key. Der Auth-Mode-Resolver meldet daher fix "api-key";
        // es werden keine Abo-Token-Getter mehr durchgereicht.
        ...(kind === "anthropic"
          ? { getAnthropicAuthMode: () => "api-key" as const }
          : {}),
        // v0.1.353 — OpenAI „Sign in with ChatGPT"-Resolver.
        ...(kind === "openai"
          ? {
              // v0.1.368 — wie Anthropic: ChatGPT-Abo hat Vorrang vor
              // einem hinterlegten OpenAI-API-Key.
              // Rangfolge: erst das Abo; ist sein Kontingent erschoepft und ein anderer
              // Zugang da, laeuft der Aufruf darueber (abo-rueckfall.ts).
              getOpenAIAuthMode: () =>
                openaiZugangsart({
                  aboVerbunden: this.aboVerbunden(),
                  pausiert: this.aboPause.aktiv(),
                  rueckfall: this.openaiRueckfallVorhanden(),
                  gesperrt: this.isProviderLocked(),
                  planErlaubt: this.chatgptPlanErlaubt(),
                  gespeichert: this.store.getConfig().openaiAuthMode ?? "api-key",
                }),
              onOpenAIPlanLimit: (limit: AboLimit) => this.aboLimitGemeldet(limit),
              onOpenAIPlanErfolg: () => this.aboErfolgGemeldet(),
              getOpenAISubscriptionToken: () =>
                this.chatgptPlanErlaubt() ? this.store.getOpenAISubscriptionToken() : Promise.resolve(null),
              getOpenAISubscriptionRecord: () =>
                this.chatgptPlanErlaubt() ? this.store.getOpenAISubscriptionRecord() : Promise.resolve(null),
              hasStoredOpenAISubscriptionToken: () => this.aboVerbunden(),
              onOpenAISubscriptionTokenChanged: (cb: () => void) => {
                this.store.on("openaiSubscriptionTokenChanged", cb);
                return () =>
                  this.store.off("openaiSubscriptionTokenChanged", cb);
              },
            }
          : {}),
      });

    this.providers = {
      ollama: make("ollama"),
      openai: make("openai"),
      anthropic: make("anthropic"),
      google: make("google"),
      mistral: make("mistral"),
      deepseek: make("deepseek"),
      xai: make("xai"),
      qwen: make("qwen"),
    };

    // v0.1.368 — Stuck-State-Reparatur: Falls ein Abo-Token vorliegt, der
    // gespeicherte Modus aber noch auf "api-key" steht (z. B. weil das Abo
    // mit einem älteren Build verbunden wurde, oder ein alter API-Key den
    // Modus "festhielt"), ziehen wir den Modus EINMALIG auf "subscription".
    // So sind ALLE Konsumenten (UI-Anzeige, Tier-Logik, Producer-Passthrough)
    // konsistent mit dem tatsächlichen Verhalten (Abo hat Vorrang).
    // Stuck-State-Reparatur nur noch für das ChatGPT-Abo (Anthropic-Abo
    // entfernt). Liegt ein OpenAI-Abo-Token vor, der Modus aber auf
    // "api-key", wird er einmalig auf "subscription" gezogen.
    try {
      const cfg = this.store.getConfig();
      if (
        this.store.hasOpenAISubscriptionToken() &&
        (cfg.openaiAuthMode ?? "api-key") !== "subscription"
      ) {
        this.store.setConfig({ openaiAuthMode: "subscription" });
      }
    } catch {
      /* best-effort */
    }

    this.status = this.wirksamerStatus(this.activeProvider().getStatus());

    for (const kind of ALL_KINDS) {
      this.providers[kind].onStatusChanged(() => this.recompute());
    }
    this.store.on("configChanged", () => this.recompute());
    this.store.on("keyChanged", () => this.recompute());
    this.store.on("anthropicSubscriptionTokenChanged", () =>
      this.recompute(),
    );
    this.store.on("openaiSubscriptionTokenChanged", () => this.recompute());
  }

  // ---- Public surface -------------------------------------------------------

  getStatus(): LlmProviderStatus {
    return { ...this.status };
  }

  getConfig(): ProviderConfig {
    const cfg = this.store.getConfig();
    // O5 — Anbieter-Sperre: ist ein Chat-Modell vorgegeben, dessen Anbieter
    // die Organisation mit Schluessel bereitstellt, ist dieser Anbieter aktiv.
    const forced = this.lockedKind();
    if (!forced) return cfg;
    // v0.1.555 — Unter Sperre die VORGABE-Modelle abbilden (Chat + Hintergrund),
    // nicht die lokal gespeicherten: sonst zeigten die Einstellungen bei
    // Mitgliedern „Wie Standard"/ein altes Modell, waehrend die Laufzeit
    // laengst die Vorgabe nutzte (User-Befund).
    const pol = getOrgPolicy();
    return {
      ...cfg,
      kind: forced,
      models: { ...cfg.models, ...(pol.chatModel ? { [forced]: pol.chatModel } : {}) },
      producerModels: { ...(cfg.producerModels ?? {}), ...(pol.producerModel ? { [forced]: pol.producerModel } : {}) },
    };
  }

  // ---- O5 — Organisationsschluessel / Anbieter-Sperre --------------------

  setOrgContext(ctx: {
    providers: Partial<Record<LlmProviderKind | "apify", string>>;
    gatewayUrl: string;
    getToken: () => Promise<string | null>;
    apifyEigenerErlaubt?: boolean;
    chatgptPlanErlaubt?: boolean;
    chatgptPlanProducer?: boolean;
    openaiAzure?: boolean;
  }): void {
    // Die Apify-Vorgabe gehoert zum Vergleich: Wird sie umgestellt, muss die
    // Auswahl neu berechnet werden, auch wenn sich kein Schluessel geaendert hat.
    const vorher = JSON.stringify([this.org.providers, this.org.apifyEigenerErlaubt !== false, this.org.chatgptPlanErlaubt !== false, this.org.chatgptPlanProducer === true, this.org.openaiAzure === true]);
    this.org = ctx;
    if (vorher !== JSON.stringify([ctx.providers, ctx.apifyEigenerErlaubt !== false, ctx.chatgptPlanErlaubt !== false, ctx.chatgptPlanProducer === true, ctx.openaiAzure === true])) {
      this.emit("configChanged");
      this.recompute();
    }
  }

  /**
   * Sprachmodus (2026-09-24): OpenAI-Zugang fuer HTTP-Aufrufe aus dem
   * Hauptprozess, mit demselben Vorrang wie im Chat (eigener Schluessel
   * zuerst, Organisation als Rueckfall, Sperre erzwingt sie). Bei der
   * Organisation ist der Schluessel das Nutzer-Token und die Basis der
   * Gateway-Proxy; der eigentliche Schluessel bleibt im Gateway.
   */
  async openaiZugang(): Promise<{ apiKey: string; baseURL: string; quelle: KeySource } | null> {
    const quelle = this.keySource("openai");
    if (quelle === "organisation") {
      const token = await this.org.getToken();
      const baseURL = this.org.gatewayUrl ? gatewayProxyBaseURL(this.org.gatewayUrl, "openai") : null;
      if (!token || !baseURL) return null;
      return { apiKey: token, baseURL, quelle };
    }
    const key = await this.store.getKey("openai");
    if (!key) return null;
    if (this.azureAktiv()) return { ...(await this.azureBruecke.zugang()), quelle };
    return { apiKey: key, baseURL: "https://api.openai.com/v1", quelle };
  }

  /** Azure OpenAI mit eigenem Schluessel aktiv (Endpunkt gesetzt, Schluessel da, keine Organisationsquelle)? */
  azureAktiv(): boolean {
    return Boolean(this.store.getConfig().openaiAzure) && this.store.hasKey("openai") && !this.isProviderLocked() && this.keySource("openai") === "eigen";
  }

  /** Gespeicherten OpenAI-Schluessel gegen den Azure-Endpunkt pruefen. */
  async azurePruefen(): Promise<KeyValidation> {
    const cfg = this.store.getConfig().openaiAzure;
    if (!cfg) return { ok: false, reason: "Kein Azure-Endpunkt eingetragen." };
    const key = await this.store.getKey("openai");
    if (!key) return { ok: false, reason: "Noch kein Azure-Schlüssel gespeichert." };
    return validateAzureOpenAIKey(cfg.endpoint, key);
  }

  /** Laeuft OpenAI gerade ueber Azure (eigener Schluessel oder Organisationsschluessel)? */
  openaiUeberAzure(): boolean {
    if (this.azureAktiv()) return true;
    return this.keySource("openai") === "organisation" && this.org.openaiAzure === true;
  }

  getAzureConfig(): AzureOpenAIConfig | null {
    return this.store.getConfig().openaiAzure ?? null;
  }

  /** Azure-Endpunkt und Deployments setzen (null = wieder OpenAI direkt). */
  setAzureConfig(cfg: AzureOpenAIConfig | null): AzureOpenAIConfig | null {
    this.sperrePruefen("das Aendern des OpenAI-Endpunkts");
    const neu = this.store.setConfig({ openaiAzure: cfg }).openaiAzure ?? null;
    this.emit("configChanged");
    this.recompute();
    return neu;
  }

  /**
   * Producer-Umgebung fuer Azure: Werte, die der Azure-Schluessel sind
   * (OPENAI_API_KEY, RESEARCH_*_API_KEY), durch das Geheimnis der Bruecke
   * ersetzen und OPENAI_BASE_URL auf die Bruecke setzen. Das AI SDK und das
   * openai-Paket der Producer lesen OPENAI_BASE_URL selbst.
   */
  async azureUmgebung(env: Record<string, string>): Promise<Record<string, string>> {
    if (!this.azureAktiv()) return env;
    const key = await this.store.getKey("openai");
    if (!key) return env;
    const z = await this.azureBruecke.zugang();
    const aus: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) aus[k] = v === key ? z.apiKey : v;
    aus.OPENAI_BASE_URL = z.baseURL;
    return aus;
  }

  /** Anbieter, die die Organisation mit Schluessel bereitstellt (Hinweis). */
  getOrgProviders(): Partial<Record<LlmProviderKind | "apify", string>> {
    return { ...this.org.providers };
  }

  isProviderLocked(): boolean {
    // v0.1.557 — Deadlock-Schutz: Eine Sperre ohne Organisationsschluessel
    // liesse dem Mitglied keinen einzigen Weg (kein eigener Schluessel, kein
    // Abo, kein Ollama). Die Sperre wirkt deshalb nur, wenn die Organisation
    // mindestens einen KI-Anbieter mit Schluessel bereitstellt.
    if (!getOrgPolicy().providerLock) return false;
    return ALL_KINDS.some((k) => k !== "ollama" && Boolean(this.org.providers[k]));
  }

  private lockedKind(): LlmProviderKind | null {
    const pol = getOrgPolicy();
    if (!pol.providerLock || !pol.chatModel) return null;
    const entry = listCatalog({ role: "llm", toolsOnly: false }).find((e) => e.id === pol.chatModel);
    const kind = entry?.provider as LlmProviderKind | undefined;
    if (!kind) return null;
    if (kind === "ollama") return kind;
    return this.org.providers[kind] ? kind : null;
  }

  private sperrePruefen(was: string): void {
    if (this.isProviderLocked()) {
      throw new Error(`Organisationsvorgabe: ${was} ist gesperrt. Anbieter, Schluessel und Modell legt deine Organisation fest.`);
    }
  }

  /** Wirksame Schluesselquelle je Anbieter. */
  keySource(kind: LlmProviderKind): KeySource {
    // Freigegebenes persoenliches ChatGPT-Abo zaehlt auch unter Sperre als eigener Zugang
    // (v0.1.564: eigene Zugaenge haben Vorrang vor dem Organisationsschluessel). Solange es
    // wegen erschoepftem Kontingent pausiert und ein anderer Zugang da ist, zaehlt es nicht.
    if (kind === "openai" && this.aboNutzbar()) return "eigen";
    return this.keySourceOhneAbo(kind);
  }

  /** Schluesselquelle, als gaebe es kein ChatGPT-Abo: eigener Schluessel zuerst, dann die Organisation. */
  private keySourceOhneAbo(kind: LlmProviderKind): KeySource {
    if (kind === "ollama") return "eigen";
    if (!this.org.providers[kind]) return "eigen";
    if (this.isProviderLocked()) return "organisation";
    const explicit = this.store.getConfig().keySource?.[kind];
    if (explicit) return explicit;
    const eigenerZugang =
      this.store.hasKey(kind as HostedProviderKind) || (kind === "anthropic" && this.store.hasAnthropicSubscriptionToken());
    return eigenerZugang ? "eigen" : "organisation";
  }

  /**
   * Gibt es neben dem ChatGPT-Abo einen OpenAI-Zugang, auf den ein Aufruf ausweichen kann?
   * Der eigene Schluessel (nicht unter Anbieter-Sperre) oder der Schluessel der Organisation.
   */
  private openaiRueckfallVorhanden(): boolean {
    if (this.keySourceOhneAbo("openai") === "organisation") return true;
    return !this.isProviderLocked() && this.store.hasKey("openai");
  }

  /**
   * v0.1.564 — Hintergrund-Verarbeitung im ChatGPT-Abo-Modus: das Abo gilt
   * nur im Chat (OAuth-Token, kein API-Zugang fuer Producer). Ohne eigenen
   * API-Schluessel springt der Organisationsschluessel ein, sofern vorhanden.
   */
  producerFaelltAufOrganisationZurueck(kind: LlmProviderKind): boolean {
    if (kind !== "openai") return false;
    if (this.producerUeberAbo()) return false;
    if (this.keySource(kind) !== "eigen") return false;
    if ((this.store.getConfig().openaiAuthMode ?? "api-key") !== "subscription") return false;
    if (this.store.hasKey("openai")) return false;
    return Boolean(this.org.providers.openai);
  }

  keySources(): Record<LlmProviderKind, KeySource> {
    const out = {} as Record<LlmProviderKind, KeySource>;
    for (const k of ALL_KINDS) out[k] = this.keySource(k);
    return out;
  }

  setKeySource(kind: LlmProviderKind, source: KeySource): ProviderConfig {
    this.sperrePruefen("die Schluesselquelle");
    if (kind === "ollama") throw new Error("Ollama braucht keinen Schluessel.");
    if (source === "organisation" && !this.org.providers[kind]) {
      throw new Error(`Deine Organisation hat fuer ${labelFor(kind)} keinen Schluessel hinterlegt.`);
    }
    if (source === "eigen" && !this.store.hasKey(kind as HostedProviderKind) && !this.hatAbo(kind)) {
      throw new Error(`Fuer ${labelFor(kind)} ist kein eigener Schluessel hinterlegt.`);
    }
    const next = this.store.setConfig({ keySource: { ...(this.store.getConfig().keySource ?? {}), [kind]: source } });
    this.recompute();
    return next;
  }

  private hatAbo(kind: LlmProviderKind): boolean {
    if (kind === "anthropic") return this.store.hasAnthropicSubscriptionToken();
    if (kind === "openai") return this.aboVerbunden();
    return false;
  }

  /** v0.1.580 — Gateway-URL + JWT-Getter fuer Stellvertreter-Aufrufe
   *  ausserhalb der LLM-Provider (z. B. Apify-Proxy). */
  getOrgGateway(): { gatewayUrl: string; getToken: () => Promise<string | null> } {
    return { gatewayUrl: this.org.gatewayUrl, getToken: this.org.getToken };
  }

  /**
   * Apify: Wann laeuft der Aufruf ueber den Token der Organisation?
   *
   * Reihenfolge:
   *   1. Kein Token der Organisation hinterlegt → immer der eigene.
   *   2. Vorgabe "eigener Token erlaubt" aus → der Token der Organisation,
   *      auch wenn ein eigener hinterlegt ist.
   *   3. Sonst: der eigene Token zuerst, die Organisation als Rueckfall.
   *
   * Die Anbieter-Sperre zaehlt hier NICHT mit (Korrektur 2026-09-19). Sie
   * schlug die Apify-Vorgabe zunaechst — damit war der Haken "eigener
   * Apify-Token erlaubt" ausgerechnet bei den Organisationen wirkungslos,
   * die ihn setzen: Der Betreiber hakte ihn an, und in der App erschien
   * trotzdem kein Eingabefeld, ohne jeden Hinweis warum. Die Sperre regelt
   * die Anbieter fuer die Sprachmodelle; fuer Apify gibt es seit 2026-09-18
   * diese eigene, genauere Vorgabe, und die gilt.
   */
  apifyUeberOrganisation(_hatEigenen: boolean): boolean {
    // 2026-10-13: Apify laeuft nur noch zentral ueber das Gateway.
    return Boolean(this.org.providers.apify);
  }

  /** Vorgabe der Organisation; ohne Angabe erlaubt (bisheriges Verhalten). */
  apifyEigenerErlaubt(): boolean {
    return this.org.apifyEigenerErlaubt !== false;
  }

  // ---- Sign in with ChatGPT (docs/PLAN_SIGN_IN_WITH_CHATGPT.md) ------------

  /** Organisationsvorgabe: persoenliches ChatGPT-Abo nutzbar? Ohne Angabe ja. */
  chatgptPlanErlaubt(): boolean {
    return this.org.chatgptPlanErlaubt !== false;
  }

  /**
   * docs/PLAN_CHATGPT_ABO_UEBERALL.md (E4): Laufen die Producer ueber das
   * ChatGPT-Abo? Abo nutzbar, Anbieter OpenAI im Abo-Modus, Einstellung des
   * Nutzers an, und unter Anbieter-Sperre nur mit Freigabe der Organisation.
   */
  producerUeberAbo(): boolean {
    const cfg = this.store.getConfig();
    if (cfg.kind !== "openai" || (cfg.openaiAuthMode ?? "api-key") !== "subscription") return false;
    // Bewusst die Verbindung, nicht die Pause: Die Producer warten bei erschoepftem
    // Kontingent selbst (plan-fetch.ts) und sollen nicht wegen einer Pause neu starten.
    if (!this.aboVerbunden()) return false;
    if (cfg.chatgptPlanProducer === false) return false;
    if (this.isProviderLocked() && this.org.chatgptPlanProducer !== true) return false;
    return true;
  }

  /** Token fuer den Loopback-Dienst der Producer; null, wenn kein nutzbares Abo. */
  async planTokenFuerProducer(): Promise<{ accessToken: string; model?: string } | null> {
    if (!this.producerUeberAbo()) return null;
    const r = await this.store.getOpenAISubscriptionRecord().catch(() => null);
    if (!r?.accessToken) return null;
    const modelle = getCachedPlanModelle(r.accessToken);
    const model = r.planModel ?? (modelle && modelle.length > 0 ? standardPlanModell(modelle) : undefined);
    return { accessToken: r.accessToken, ...(model ? { model } : {}) };
  }

  setChatgptPlanProducer(an: boolean): void {
    this.store.setConfig({ chatgptPlanProducer: an });
    this.recompute();
  }

  /**
   * Abo-Verbindung vorhanden UND von der Organisation erlaubt. Die
   * Anbieter-Sperre schliesst das persoenliche Abo NICHT aus, wenn die
   * Organisation es ausdruecklich freigibt (Schalter „Persoenliches
   * ChatGPT-Abo erlaubt“).
   */
  private aboVerbunden(): boolean {
    if (!this.chatgptPlanErlaubt() || !this.store.hasOpenAISubscriptionToken()) return false;
    const z = this.planZusammenfassung;
    // Plan-Verbindung ohne erteilten Plan-Scope (z. B. Team-Konto, Freigabe
    // in ChatGPT verweigert): Anmeldung gueltig, aber keine Plan-Nutzung —
    // dann zaehlt sie nicht, und der bisherige Weg (Schluessel) bleibt aktiv.
    if (!z || !z.planScope) return false;
    return true;
  }

  /**
   * Laeuft der naechste OpenAI-Aufruf ueber das Abo? Verbunden und nicht gerade wegen
   * erschoepftem Kontingent auf einen anderen Zugang ausgewichen. Ohne anderen Zugang
   * bleibt das Abo auch in der Pause der Weg (der Aufruf zeigt dann die Meldung von OpenAI).
   */
  private aboNutzbar(): boolean {
    if (!this.aboVerbunden()) return false;
    return !(this.aboPause.aktiv() && this.openaiRueckfallVorhanden());
  }

  /** Fuer Aufrufer ausserhalb des Managers (LinkedIn-Auswertung): Chat-Anbieter OpenAI ueber das Abo? */
  openaiUeberAbo(): boolean {
    return this.getConfig().kind === "openai" && this.aboNutzbar();
  }

  /** Modell, das zu einem Schluessel-Aufruf dieses Anbieters gehoert (nie das Abo-Modell). */
  schluesselModell(kind: LlmProviderKind): string {
    return this.resolveModel(kind);
  }

  /**
   * Ein Aufruf ueber das Abo scheiterte am Limit: Pause merken, Status neu berechnen.
   * Antwort: Gibt es einen anderen Zugang? Dann wiederholt der Anbieter den Aufruf sofort.
   * Bewusst ohne `configChanged`: Das wuerde die Producer neu starten.
   */
  private aboLimitGemeldet(limit: AboLimit): boolean {
    const schonPausiert = this.aboPause.aktiv();
    const bis = this.aboPause.melden(limit);
    const rueckfall = this.openaiRueckfallVorhanden();
    if (!schonPausiert) {
      console.warn(
        `[chatgpt-plan] ${limit.kontingent ? "Kontingent erschoepft" : "zu viele Anfragen"}: Abo pausiert bis ${new Date(bis).toISOString()}, ` +
          (rueckfall ? "Aufrufe laufen solange ueber den Schluessel" : "kein anderer Zugang hinterlegt"),
      );
      if (this.aboPauseWecker) clearTimeout(this.aboPauseWecker);
      this.aboPauseWecker = setTimeout(() => {
        this.aboPauseWecker = null;
        this.recompute();
      }, Math.max(1000, bis - Date.now() + 500));
      this.aboPauseWecker.unref?.();
      this.recompute();
    }
    return rueckfall;
  }

  /** Ein Aufruf ueber das Abo lief durch: Die Pause ist vorbei, die Stufe faengt wieder vorn an. */
  private aboErfolgGemeldet(): void {
    if (this.aboPause.erfolg() && this.aboPauseWecker) {
      clearTimeout(this.aboPauseWecker);
      this.aboPauseWecker = null;
    }
    this.recompute();
  }

  /**
   * Status des aktiven Anbieters, ergaenzt um den Zugang und um das Modell, mit dem
   * tatsaechlich gerechnet wird. `model` bleibt das eingestellte Modell des Anbieters:
   * Daran haengen Faehigkeiten (Bilder, Kontextfenster) und Aufrufer mit eigenem Schluessel.
   * Befund 2026-12-16: Die Statuszeile im Chat, die Verbrauchsbuchung und AVAs eigene
   * Auskunft nannten beim ChatGPT-Abo das Modell des API-Schluessels.
   */
  private wirksamerStatus(s: LlmProviderStatus): LlmProviderStatus {
    if (s.kind === "ollama") return { ...s, zugang: "lokal" };
    const pauseBis = s.kind === "openai" && this.aboVerbunden() ? this.aboPause.bis() : null;
    const pause = pauseBis ? { aboPausiertBis: new Date(pauseBis).toISOString() } : {};
    if (s.kind === "openai" && this.aboNutzbar()) {
      const z = this.planZusammenfassung;
      const modelle = z ? (getCachedPlanModelle(z.token) ?? []) : [];
      const id = z?.modell ?? (modelle.length > 0 ? standardPlanModell(modelle) : null);
      return {
        ...s,
        zugang: "abo",
        wirksamesModell: id,
        wirksamesModellName: id ? (modelle.find((m) => m.id === id)?.label ?? id) : null,
        ...pause,
      };
    }
    return { ...s, zugang: this.keySource(s.kind) === "organisation" ? "organisation" : "schluessel", ...pause };
  }

  /** Kurzfassung fuer das Bundle nachziehen (nach jeder Token-Aenderung). */
  private async planZusammenfassungLaden(): Promise<void> {
    const r = await this.store.getOpenAISubscriptionRecord().catch(() => null);
    this.planZusammenfassung = r
      ? {
          flow: "plan",
          email: r.email ?? null,
          modell: r.planModel ?? null,
          planScope: (r.scopes ?? []).includes("chatgpt.tokens.use.direct"),
          token: r.accessToken,
        }
      : null;
  }

  async chatgptPlanStand(): Promise<ChatgptPlanStand> {
    await this.planZusammenfassungLaden();
    const z = this.planZusammenfassung;
    const modelle = z ? (getCachedPlanModelle(z.token) ?? []) : [];
    return {
      verbunden: Boolean(z),
      flow: z ? "plan" : null,
      email: z?.email ?? null,
      modell: z?.modell ?? (modelle.length > 0 ? standardPlanModell(modelle) : null),
      modelle,
      planScope: z?.planScope ?? false,
      erlaubt: this.chatgptPlanErlaubt(),
      firmenverarbeitung: this.store.getConfig().chatgptPlanProducer !== false,
      firmenverarbeitungMoeglich: !this.isProviderLocked() || this.org.chatgptPlanProducer === true,
      ...this.aboPauseStand(),
    };
  }

  /** Pause des Abos fuer die Auskunft im Chat: bis wann, und worueber es solange laeuft. */
  private aboPauseStand(): { pausiertBis?: string; ausgewichenAuf?: "schluessel" | "organisation" | null } {
    const bis = this.aboVerbunden() ? this.aboPause.bis() : null;
    if (!bis) return {};
    const ausgewichenAuf = !this.openaiRueckfallVorhanden() ? null : this.keySourceOhneAbo("openai") === "organisation" ? "organisation" : "schluessel";
    return { pausiertBis: new Date(bis).toISOString(), ausgewichenAuf };
  }

  /** Modelle des Kontos laden (GET /v1/models mit dem Plan-Token). */
  async ladeChatgptPlanModelle(): Promise<ChatgptPlanStand> {
    const r = await this.store.getOpenAISubscriptionRecord();
    if (r) await listePlanModelle(r.accessToken);
    this.recompute();
    return this.chatgptPlanStand();
  }

  async setChatgptPlanModell(modell: string | null): Promise<ChatgptPlanStand> {
    const r = await this.store.getOpenAISubscriptionRecord();
    if (!r) throw new Error("Keine ChatGPT-Verbindung vorhanden.");
    const id = (modell ?? "").trim();
    if (id) {
      const liste = getCachedPlanModelle(r.accessToken) ?? (await listePlanModelle(r.accessToken));
      if (!liste.some((m) => m.id === id)) {
        throw new Error(`Das Modell „${id}“ ist fuer dein ChatGPT-Konto nicht freigegeben. Verfuegbar: ${liste.map((m) => m.id).join(", ")}`);
      }
    }
    this.store.setOpenAISubscriptionRecord({ ...r, planModel: id || undefined });
    this.emit("configChanged");
    this.recompute();
    return this.chatgptPlanStand();
  }

  /** v0.1.405 — Tages-Token-Limit (Chat + Agent). `null` = kein Limit. */
  getDailyTokenLimit(): number | null {
    return this.store.getDailyTokenLimit();
  }

  /** v0.1.405 — Limit setzen/entfernen (delegiert an den Store). */
  setDailyTokenLimit(limit: number | null): number | null {
    return this.store.setDailyTokenLimit(limit);
  }

  /**
   * Active provider's key + model — Option D BYO-key passthrough.
   *
   * Returns null when:
   *   - no provider is configured (first-run wizard not done), or
   *   - the active provider is `ollama` (keyless local), or
   *   - the active provider's key is missing/unreadable.
   *
   * Producers fall back to their env-baked LLM in those cases. We
   * decrypt on demand each call so plaintext key material isn't held
   * in memory between dispatches.
   */
  async getActiveUserLlm(): Promise<{
    provider: string;
    key: string;
    model?: string;
  } | null> {
    const config = this.store.getConfig();
    const kind = config.kind;
    if (!kind || kind === "ollama") return null;
    // Phase A1 — BYO-key passthrough to producer subprocesses runs
    // against env-driven @ava/ai-provider. Subscription mode isn't
    // (yet) plumbed through the env shape, so when Anthropic is active
    // in subscription mode we behave as if no key were set — producers
    // fall back to their env-baked LLM. The chat agent (in-process)
    // keeps using the OAuth token correctly via streamChat above.
    if (
      kind === "anthropic" &&
      (this.store.hasAnthropicSubscriptionToken() ||
        (config.anthropicAuthMode ?? "api-key") === "subscription")
    ) {
      return null;
    }
    // v0.1.353 — ChatGPT-Abo-OAuth ist (noch) nicht über die env-Shape
    // an Producer durchgeplumbt. In dem Modus verhalten wir uns wie
    // "kein Key" → Producer nutzen ihren env-LLM. Der Chat-Agent
    // (in-process) nutzt den Token korrekt via streamChat.
    if (
      kind === "openai" &&
      (this.store.hasOpenAISubscriptionToken() ||
        (config.openaiAuthMode ?? "api-key") === "subscription")
    ) {
      return null;
    }
    const key = await this.store.getKey(kind as HostedProviderKind);
    if (!key) return null;
    const model = config.models?.[kind] || undefined;
    return { provider: kind, key, model };
  }

  /**
   * Project the persisted config + per-provider key presence + active
   * status into the IPC-shaped bundle the renderer (and Settings panel)
   * consume. Centralised so all surfaces see the same view.
   */
  getConfigBundle(): {
    config: ProviderConfig;
    status: LlmProviderStatus;
    hasKey: Record<LlmProviderKind, boolean>;
    hasAnthropicSubscriptionToken: boolean;
    hasOpenAISubscriptionToken: boolean;
    encryptionAvailable: boolean;
    /** v0.1.209 — Letzter Tier-Schnappschuss; `null` wenn nie ermittelt
     *  oder Anthropic-Key entfernt. Renderer zeigt einen Hinweis-Banner
     *  bei `tierLabel === "tier-1"`. */
    anthropicTierInfo: AnthropicTierInfo | null;
    orgProviders: Partial<Record<LlmProviderKind | "apify", string>>;
    keySource: Record<LlmProviderKind, KeySource>;
    providerLock: boolean;
    policyModels: { chatModel: string | null; producerModel: string | null };
    /** docs/PLAN_SIGN_IN_WITH_CHATGPT.md — Kurzfassung der Verbindung (sync, letzter Stand). */
    chatgptPlan: { flow: "plan" | null; email: string | null; modell: string | null; planScope: boolean; erlaubt: boolean; firmenverarbeitung: boolean; firmenverarbeitungMoeglich: boolean; modelle: Array<{ id: string; label: string; istStandard: boolean }> };
  } {
    const pol = getOrgPolicy();
    return {
      config: this.getConfig(),
      status: this.getStatus(),
      hasKey: this.hasAllKeys(),
      orgProviders: this.getOrgProviders(),
      keySource: this.keySources(),
      providerLock: pol.providerLock,
      policyModels: { chatModel: pol.chatModel, producerModel: pol.producerModel },
      chatgptPlan: (() => {
        const z = this.planZusammenfassung;
        const modelle = z ? (getCachedPlanModelle(z.token) ?? []) : [];
        return {
          flow: z ? "plan" : null,
          email: z?.email ?? null,
          modell: z?.modell ?? (modelle.length > 0 ? standardPlanModell(modelle) : null),
          planScope: z?.planScope ?? false,
          erlaubt: this.chatgptPlanErlaubt(),
          firmenverarbeitung: this.store.getConfig().chatgptPlanProducer !== false,
          firmenverarbeitungMoeglich: !this.isProviderLocked() || this.org.chatgptPlanProducer === true,
          modelle,
        };
      })(),
      hasAnthropicSubscriptionToken:
        this.store.hasAnthropicSubscriptionToken(),
      hasOpenAISubscriptionToken: this.store.hasOpenAISubscriptionToken(),
      encryptionAvailable: this.store.isEncryptionAvailable(),
      anthropicTierInfo: this.store.getAnthropicTierInfo(),
    };
  }

  onStatusChanged(listener: (s: LlmProviderStatus) => void): () => void {
    const handler = (s: LlmProviderStatus): void => listener(s);
    this.on("status", handler);
    return () => this.off("status", handler);
  }

  /**
   * Flip the active provider. Validates preconditions (key present for
   * hosted providers) and persists. Throws on failure with a
   * model-friendly message.
   */
  setProvider(
    kind: LlmProviderKind,
    overrides?: { model?: string },
  ): ProviderConfig {
    // v0.1.556 — Unter Sperre ist NUR der Wechsel auf einen Anbieter erlaubt,
    // den die Organisation mit Schluessel bereitstellt (Onboarding
    // „Organisationsschluessel verwenden" scheiterte sonst an der Sperre).
    if (
      this.isProviderLocked() &&
      !(kind !== "ollama" && this.org.providers[kind]) &&
      !(kind === "openai" && this.aboVerbunden())
    ) {
      this.sperrePruefen("der Anbieterwechsel");
    }
    if (kind !== "ollama" && this.keySource(kind) === "organisation") {
      const patch: { kind: LlmProviderKind; models?: Partial<Record<LlmProviderKind, string>> } = { kind };
      if (overrides?.model !== undefined) patch.models = { [kind]: overrides.model };
      return this.store.setConfig(patch);
    }
    if (kind === "anthropic") {
      // Phase A1 — either auth mode counts. The active mode is whatever
      // the user last saved (the store flips `anthropicAuthMode` when
      // either credential is set). We pick the available one if the
      // currently-configured mode has no credential yet.
      const hasKey = this.store.hasKey("anthropic");
      const hasToken = this.store.hasAnthropicSubscriptionToken();
      if (!hasKey && !hasToken) {
        throw new Error(
          `Anthropic credential is not set. Save an API key or a subscription token first via Settings → Provider or the chat tool.`,
        );
      }
      const mode = this.store.getConfig().anthropicAuthMode ?? "api-key";
      if (mode === "subscription" && !hasToken) {
        this.store.setConfig({ anthropicAuthMode: "api-key" });
      } else if (mode === "api-key" && !hasKey) {
        this.store.setConfig({ anthropicAuthMode: "subscription" });
      }
    } else if (kind === "openai") {
      // v0.1.353 — wie Anthropic: API-Key ODER ChatGPT-Abo-Token zählt.
      const hasKey = this.store.hasKey("openai");
      const hasToken = this.store.hasOpenAISubscriptionToken();
      if (!hasKey && !hasToken) {
        throw new Error(
          `OpenAI credential is not set. Save an API key or connect ChatGPT first in Einstellungen → KI & Kosten → Anbieter & Modell.`,
        );
      }
      const mode = this.store.getConfig().openaiAuthMode ?? "api-key";
      if (mode === "subscription" && !hasToken) {
        this.store.setConfig({ openaiAuthMode: "api-key" });
      } else if (mode === "api-key" && !hasKey) {
        this.store.setConfig({ openaiAuthMode: "subscription" });
      }
    } else if (kind !== "ollama" && !this.store.hasKey(kind as HostedProviderKind)) {
      throw new Error(
        `${labelFor(kind)} API key is not set. Save it first via the Settings → Provider tab or the chat tool.`,
      );
    }
    const patch: { kind: LlmProviderKind; models?: Partial<Record<LlmProviderKind, string>> } = {
      kind,
    };
    if (overrides?.model !== undefined) {
      patch.models = { [kind]: overrides.model };
    }
    return this.store.setConfig(patch);
  }

  /**
   * Update the model for a specific provider without flipping the active
   * one. Used by the model dropdown in Settings.
   */
  /**
   * v0.1.422 — Modell fuer die Producer-Hintergrundarbeit setzen. Leerer
   * String = wieder das Chat-Modell verwenden.
   */
  setProducerModel(kind: LlmProviderKind, model: string): ProviderConfig {
    if (getOrgPolicy().providerLock && getOrgPolicy().producerModel) this.sperrePruefen("das Hintergrund-Modell");
    return this.store.setConfig({ producerModels: { [kind]: model } });
  }

  /** v0.1.442 — Producer-Modell des AKTIVEN Providers (falls gesetzt).
   *  Desktop-interne Hintergrund-Jobs (Discovery-Profiler) geben das
   *  als `modelOverride` in streamChat, damit Hintergrundarbeit nicht
   *  auf dem teuren Chat-Modell laeuft. */
  getProducerModelOverride(): string | undefined {
    const cfg = this.store.getConfig();
    return (cfg.producerModels ?? {})[cfg.kind]?.trim() || undefined;
  }

  setModel(kind: LlmProviderKind, model: string): ProviderConfig {
    if (getOrgPolicy().providerLock && getOrgPolicy().chatModel) this.sperrePruefen("das Chat-Modell");
    return this.store.setConfig({ models: { [kind]: model } });
  }

  async setApiKey(kind: HostedProviderKind, plaintext: string): Promise<void> {
    this.sperrePruefen("das Hinterlegen eigener Schluessel");
    this.store.setKey(kind, plaintext);
    // B26 (2026-12-23): Die Sperre fuer Anthropic-Schluessel stammte aus der Zeit
    // der Claude-Abo-Anmeldung. Seit deren Wegfall (v0.1.505) ist der Schluessel
    // der einzige eigene Weg; die Karte war da, nur das Speichern schlug fehl.
  }

  /**
   * Validate a hosted-provider API key against the provider's cheapest
   * auth-checked endpoint (usually `GET /v1/models`). Does NOT persist
   * — callers (the FirstRunWizard skip flow, the Settings panel) decide
   * what to do based on the result. See validate-key.ts for the exact
   * probes and rationale.
   */
  validateApiKey(
    kind: HostedProviderKind,
    apiKey: string,
  ): Promise<KeyValidation> {
    const azure = kind === "openai" ? this.store.getConfig().openaiAzure : null;
    if (azure) return validateAzureOpenAIKey(azure.endpoint, apiKey);
    return validateApiKey(kind, apiKey);
  }

  clearApiKey(kind: HostedProviderKind): void {
    this.sperrePruefen("das Entfernen von Schluesseln");
    // If we're clearing the key for the ACTIVE provider, demote to
    // ollama so the agent stays usable. The user/model can prompt for
    // a fresh key later.
    const cfg = this.store.getConfig();
    this.store.clearKey(kind);
    if (cfg.kind === kind) {
      // Phase A1 — for Anthropic, if a subscription token is still
      // around, prefer keeping the user on Anthropic via subscription
      // rather than dropping all the way back to Ollama.
      if (
        kind === "anthropic" &&
        this.store.hasAnthropicSubscriptionToken()
      ) {
        this.store.setConfig({ anthropicAuthMode: "subscription" });
        return;
      }
      this.store.setConfig({ kind: "ollama" });
    }
  }

  // ---- Anthropic subscription token (Phase A1) -----------------------------

  hasAnthropicSubscriptionToken(): boolean {
    return this.store.hasAnthropicSubscriptionToken();
  }

  getAnthropicSubscriptionToken(): Promise<string | null> {
    return this.store.getAnthropicSubscriptionToken();
  }

  /**
   * Validate a candidate Anthropic OAuth subscription token. Same
   * contract as `validateApiKey` but probes the Bearer-auth path. Does
   * NOT persist — callers decide what to do with the result.
   */
  validateAnthropicSubscriptionToken(token: string): Promise<KeyValidation> {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return Promise.resolve({ ok: false, reason: "Token ist leer." });
    }
    if (trimmed.length < 30) {
      return Promise.resolve({
        ok: false,
        reason: "Token wirkt zu kurz (erwartet ≥ 30 Zeichen).",
      });
    }
    if (!/^sk-ant-oat01-/i.test(trimmed)) {
      return Promise.resolve({
        ok: false,
        reason:
          "Token sollte mit 'sk-ant-oat01-' beginnen (vom `claude setup-token`-CLI erzeugt).",
      });
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4_000);
    return probeAnthropicSubscription(trimmed, ctrl.signal)
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") {
          return {
            ok: false as const,
            reason: "Zeitüberschreitung nach 4 s. Netzwerk prüfen.",
          };
        }
        return {
          ok: false as const,
          reason: `Netzwerkfehler: ${err instanceof Error ? err.message : String(err)}`,
        };
      })
      .finally(() => clearTimeout(timer));
  }

  /**
   * Persist a candidate Anthropic subscription token. Mirrors
   * `setApiKey` semantics but writes into the parallel
   * `anthropic-subscription.enc` blob so the API-key entry stays
   * untouched.
   */
  setAnthropicSubscriptionToken(plaintext: string): void {
    this.sperrePruefen("die Abo-Anmeldung");
    const trimmed = plaintext.trim();
    if (trimmed.length === 0) throw new Error("Token ist leer.");
    if (trimmed.length < 30) {
      throw new Error("Token wirkt zu kurz.");
    }
    if (!/^sk-ant-oat01-/i.test(trimmed)) {
      throw new Error(
        "Token sollte mit 'sk-ant-oat01-' beginnen (vom `claude setup-token`-CLI erzeugt).",
      );
    }
    this.store.setAnthropicSubscriptionToken(trimmed);
    // Saving a token also flips the active Anthropic auth mode to
    // "subscription" — matches the "whichever was most recently saved
    // wins" UX contract.
    this.store.setConfig({ anthropicAuthMode: "subscription" });
  }

  /**
   * v0.1.181 — full-record setter used by the In-App-OAuth flow
   * (button "Mit Claude.ai verbinden"). Unlike the plain-string
   * variant above (paste-flow with long-lived `sk-ant-oat01-` token),
   * the In-App-OAuth response carries a short-lived access_token +
   * refresh_token + expires_in. All three need to be persisted so
   * the AnthropicTokenRefresher can later swap a near-expired
   * access_token for a fresh one without user interaction.
   */
  setAnthropicSubscriptionRecord(args: {
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
  }): void {
    this.sperrePruefen("die Abo-Anmeldung");
    const accessToken = args.accessToken.trim();
    if (accessToken.length === 0) {
      throw new Error("Access-Token ist leer.");
    }
    const expiresAt =
      typeof args.expiresIn === "number" && args.expiresIn > 0
        ? Date.now() + args.expiresIn * 1000
        : 0;
    this.store.setAnthropicSubscriptionRecord({
      accessToken,
      refreshToken: args.refreshToken,
      expiresAt,
    });
    this.store.setConfig({ anthropicAuthMode: "subscription" });
  }

  clearAnthropicSubscriptionToken(): void {
    this.store.clearAnthropicSubscriptionToken();
    // If subscription was the active anthropic auth mode, demote to
    // api-key. If the api-key isn't set either, the existing
    // `clearApiKey` demote-to-ollama rule already keeps the agent
    // usable — but we don't touch `kind` here, only the auth mode.
    const cfg = this.store.getConfig();
    if (cfg.anthropicAuthMode === "subscription") {
      this.store.setConfig({ anthropicAuthMode: "api-key" });
    }
  }

  /**
   * Phase A1 — flip between Anthropic API-key and subscription auth
   * without changing keys. Used by the Settings UI when the user wants
   * to deactivate one credential without deleting it. Throws when the
   * requested mode has no credential on disk.
   */
  setAnthropicAuthMode(mode: AnthropicAuthMode): ProviderConfig {
    this.sperrePruefen("die Abo-Anmeldung");
    if (mode === "subscription" && !this.store.hasAnthropicSubscriptionToken()) {
      throw new Error(
        "Subscription-Token ist nicht gespeichert. Erst über Settings → Anbieter speichern.",
      );
    }
    if (mode === "api-key" && !this.store.hasKey("anthropic")) {
      throw new Error(
        "Anthropic-API-Schlüssel ist nicht gespeichert. Erst über Settings → Anbieter speichern.",
      );
    }
    return this.store.setConfig({ anthropicAuthMode: mode });
  }

  // ---- OpenAI/ChatGPT subscription token (v0.1.353) ------------------------

  hasOpenAISubscriptionToken(): boolean {
    return this.store.hasOpenAISubscriptionToken();
  }

  getOpenAISubscriptionToken(): Promise<string | null> {
    return this.store.getOpenAISubscriptionToken();
  }

  /**
   * Persist the full ChatGPT-Abo-Record from the In-App-OAuth flow
   * (button "Mit ChatGPT verbinden") and flip the active OpenAI auth
   * mode to "subscription".
   */
  setOpenAISubscriptionRecord(args: {
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    accountId?: string;
  } & Partial<Pick<OpenAISubscriptionRecord, "flow" | "clientId" | "subject" | "email" | "idToken" | "scopes" | "planModel">>): void {
    if (!this.chatgptPlanErlaubt()) throw new Error("Organisationsvorgabe: Das persoenliche ChatGPT-Abo ist in dieser Organisation nicht erlaubt.");
    const accessToken = args.accessToken.trim();
    if (accessToken.length === 0) throw new Error("Access-Token ist leer.");
    const expiresAt =
      typeof args.expiresIn === "number" && args.expiresIn > 0
        ? Date.now() + args.expiresIn * 1000
        : 0;
    this.store.setOpenAISubscriptionRecord({
      accessToken,
      refreshToken: args.refreshToken,
      expiresAt,
      accountId: args.accountId,
      flow: "plan",
      clientId: args.clientId,
      subject: args.subject,
      email: args.email,
      idToken: args.idToken,
      scopes: args.scopes,
      planModel: args.planModel,
    });
    this.store.setConfig({ openaiAuthMode: "subscription" });
    void this.planZusammenfassungLaden().then(() => this.emit("configChanged"));
  }

  clearOpenAISubscriptionToken(): void {
    this.store.clearOpenAISubscriptionToken();
    const cfg = this.store.getConfig();
    if (cfg.openaiAuthMode === "subscription") {
      this.store.setConfig({ openaiAuthMode: "api-key" });
    }
  }

  isEncryptionAvailable(): boolean {
    return this.store.isEncryptionAvailable();
  }

  hasKey(kind: HostedProviderKind): boolean {
    return this.store.hasKey(kind) || this.keySource(kind) === "organisation";
  }

  hasAllKeys(): Record<LlmProviderKind, boolean> {
    const out = this.store.hasAllKeys();
    for (const k of ALL_KINDS) if (k !== "ollama" && this.keySource(k) === "organisation") out[k] = true;
    return out;
  }

  /**
   * Project the catalog into the IPC shape the renderer's model picker
   * consumes (Phase 8.k2). Always filters to:
   *   - role: "llm" — embeddings are deliberately NOT user-switchable
   *     (vector compatibility across users; see catalog.ts header).
   *   - tools: true — the agent calls tool_use on every turn; a model
   *     that ignores tools[] would silently break the whole flow. We'd
   *     rather hide it than let the user pick a foot-gun. (Override via
   *     `toolsOnly: false` for a future "loose chat" mode.)
   *
   * Order matches the catalog (curated by us — Ollama defaults first,
   * then hosted in cost-tier order). The renderer can group by
   * `provider` to render per-provider sections.
   */
  listModels(opts?: { toolsOnly?: boolean }): ProviderCatalogEntry[] {
    const toolsOnly = opts?.toolsOnly ?? true;
    const entries = listCatalog({ role: "llm", toolsOnly });
    return entries.map(projectCatalogEntry);
  }

  // ---- Streaming ------------------------------------------------------------

  /**
   * Returns the provider that should service the *next* turn. Captured
   * by the orchestrator before it starts streaming so a mid-turn switch
   * can't swap engines underneath an in-flight loop.
   */
  activeProvider(): LlmProvider {
    return this.providers[this.getConfig().kind];
  }

  async *streamChat(
    req: LlmStreamRequest,
  ): AsyncGenerator<LlmStreamFrame, void, void> {
    // Worker-Modus (2026-09-25): Hintergrundaufrufe werden hier abgewiesen,
    // BEVOR etwas ans Netz geht. Vorher liefen Laeufe an der Pause vorbei
    // (erster Radar-Lauf nach dem Start, Neustart durch Orga-Vorgaben) oder
    // wurden erst mitten in der Anfrage abgebrochen. Chat, Telegram und
    // vom Nutzer angestossene Werkzeuge bleiben erlaubt.
    const hintergrund = req.channel === "background" || req.channel === "vorschlaege";
    if (hintergrund && !req.interaktiv && nurRegisterVerarbeitung()) {
      const schluessel = req.quelle ?? "unbekannt";
      const jetzt = Date.now();
      if ((this.workerSperreGemeldet.get(schluessel) ?? 0) < jetzt - 10 * 60_000) {
        this.workerSperreGemeldet.set(schluessel, jetzt);
        console.info(`[worker-modus] KI-Hintergrundaufruf unterdrueckt (Quelle: ${schluessel})`);
      }
      throw new WorkerModusSperre(schluessel);
    }
    yield* this.activeProvider().streamChat(req);
  }
  private readonly workerSperreGemeldet = new Map<string, number>();

  dispose(): void {
    for (const kind of ALL_KINDS) {
      this.providers[kind].dispose();
    }
    this.removeAllListeners();
  }

  // ---- Producer-subprocess env (Phase 8.v1.3) -----------------------------
  //
  // Surface the user's saved LLM config in the env-shape the
  // local producer Node services expect (LLM_PROVIDER, LLM_MODEL,
  // OPENAI_API_KEY, …). The producer's @ava/ai-provider reads
  // these directly. Returns null when no provider is configured
  // yet; the supervisor then leaves the producer in `error`
  // state with a wait-for-config message.
  async getProducerLlmEnv(): Promise<{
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
    /** O5 — Aufrufe ueber den Stellvertreter-Proxy (Organisationsschluessel). */
    viaGateway?: boolean;
    /** ChatGPT-Abo: Producer holen den Token vom Loopback-Dienst (docs/PLAN_CHATGPT_ABO_UEBERALL.md). */
    planToken?: boolean;
  } | null> {
    const cfg = this.getConfig();
    const kind = cfg.kind;
    const pol = getOrgPolicy();
    // v0.1.422 — Producer-Modell hat Vorrang. Die Hintergrund-Verarbeitung
    // laeuft ueber Tausende Textbloecke pro Firma; ein grosses
    // Reasoning-Modell ist dafuer unnoetig teuer und langsam, waehrend es
    // im Chat weiter die beste Wahl sein kann. Nicht gesetzt = Chat-Modell.
    // O5 — Organisationsvorgabe (providerLock + producerModel) schlaegt beides.
    const producerOverride = (cfg.producerModels ?? {})[kind]?.trim();
    const model = (pol.providerLock && pol.producerModel) || producerOverride || this.resolveModel(kind);
    const env: Awaited<ReturnType<typeof this.getProducerLlmEnv>> = {
      provider: kind,
      model: model || undefined,
    };
    // Server mit Ollama-Sidecar (docs/PLAN_AVA_CLOUD.md §12): Embeddings und ein
    // lokales Chat-Modell laufen gegen den externen Ollama; die Producer lesen
    // OLLAMA_URL (mit /api). Ohne die Variable gilt weiter localhost:11434.
    if (process.env.AVA_OLLAMA_HOST) {
      env.ollamaUrl = `http://${process.env.AVA_OLLAMA_HOST}:${process.env.AVA_OLLAMA_PORT ?? "11434"}/api`;
    }
    if (kind !== "ollama" && this.keySource(kind) === "organisation") {
      env.viaGateway = true;
      return env;
    }
    // v0.1.564 — ChatGPT-Abo im Chat, Organisationsschluessel im Hintergrund.
    if (this.producerFaelltAufOrganisationZurueck(kind)) {
      env.model = (producerOverride || pol.producerModel || this.resolveModel(kind)) || undefined;
      env.viaGateway = true;
      return env;
    }
    // v0.1.553 — Sperre ohne Organisationsschluessel: kein Rueckfall auf eigene Schluessel/Abo.
    if (kind !== "ollama" && this.isProviderLocked()) return null;

    // v0.1.184 — the v0.1.183 embed-provider cascade is REMOVED.
    // embeddinggemma is now the single mandatory embedder for
    // company-evaluation across all users (vector-search consistency
    // in the central MPG). The producer-supervisor sets
    // EMBED_PROVIDER=ollama + EMBED_MODEL=embeddinggemma:latest
    // explicitly via its per-producer extraEnvAsync hook for
    // "company-evaluation" -- no longer the manager's job to
    // resolve a per-user embed-provider.

    if (kind === "ollama") {
      // The producer's @ava/ai-provider getLLM defaults Ollama to
      // http://localhost:11434/api which matches the bundled
      // Ollama supervisor's default port. No explicit override
      // needed for the pilot.
      return env;
    }
    // v0.1.145 — Anthropic-Subscription-OAuth: read the OAuth token
    // from the keychain and pass it through. The producer reads it
    // as `ANTHROPIC_AUTH_TOKEN` and applies the shared bearer-fetch
    // wrapper (same code path as the desktop chat agent).
    if (
      kind === "anthropic" &&
      (cfg.anthropicAuthMode ?? "api-key") === "subscription"
    ) {
      const token = await this.store.getAnthropicSubscriptionToken();
      if (!token) return null;
      env.anthropicSubscriptionToken = token;
      return env;
    }
    // docs/PLAN_CHATGPT_ABO_UEBERALL.md: Producer ueber das Abo. Kein Token in
    // der Umgebung; der Supervisor gibt den Loopback-Endpunkt mit. Modell =
    // im Abo gewaehltes (oder Standard des Kontos), nicht LLM_MODEL.
    if (kind === "openai" && this.producerUeberAbo()) {
      const t = await this.planTokenFuerProducer();
      if (!t) return null;
      env.planToken = true;
      env.model = t.model ?? undefined;
      return env;
    }
    if (
      kind === "openai" &&
      (cfg.openaiAuthMode ?? "api-key") === "subscription"
    ) {
      return null;
    }
    const key = await this.store.getKey(kind as HostedProviderKind);
    if (!key) return null;
    if (kind === "openai") env.openaiApiKey = key;
    else if (kind === "anthropic") env.anthropicApiKey = key;
    else if (kind === "google") env.googleApiKey = key;
    else if (kind === "mistral") env.mistralApiKey = key;
    else if (kind === "deepseek") env.deepseekApiKey = key;
    else if (kind === "xai") env.xaiApiKey = key;
    else if (kind === "qwen") env.qwenApiKey = key;
    return env;
  }

  /**
   * If `getProducerLlmEnv()` returns null, this returns a German
   * one-liner explaining why so the producer-supervisor can show a
   * useful status to the user (instead of the generic "nicht
   * angemeldet"-Hinweis that pre-v0.1.144 displayed).
   *
   * Returns null when env IS available (no blocker).
   */
  async getProducerLlmBlockerReason(): Promise<string | null> {
    const cfg = this.getConfig();
    const kind = cfg.kind;
    if (kind === "ollama") return null;
    if (this.keySource(kind) === "organisation") return null;
    if (this.isProviderLocked()) {
      return `Organisationsvorgabe: Fuer ${labelFor(kind)} ist kein Organisationsschluessel hinterlegt; eigene Schluessel und Abos sind gesperrt. Ein Admin kann den Schluessel in der AVA Konsole (https://admin.ava.bi → Schlüssel) hinterlegen.`;
    }
    // v0.1.145 — subscription mode is no longer a blocker (the token
    // now plumbs through as ANTHROPIC_AUTH_TOKEN). Missing token is a
    // blocker for the subscription path, same way a missing API key
    // is for the api-key path.
    if (
      kind === "anthropic" &&
      (cfg.anthropicAuthMode ?? "api-key") === "subscription"
    ) {
      const token = await this.store.getAnthropicSubscriptionToken();
      if (!token) {
        return `Kein Anthropic-Subscription-Token hinterlegt. Token in Einstellungen → KI & Kosten → Anbieter & Modell eintragen oder auf Ollama wechseln.`;
      }
      return null;
    }
    // v0.1.353/v0.1.564 — OpenAI-Abo-Modus: Producer koennen den OAuth-Token
    // nicht nutzen. Mit Organisationsschluessel laufen sie darueber (kein
    // Blocker); ohne bleibt es beim Hinweis.
    if (
      kind === "openai" &&
      (cfg.openaiAuthMode ?? "api-key") === "subscription"
    ) {
      if (this.producerFaelltAufOrganisationZurueck(kind) || this.store.hasKey("openai")) return null;
      return "Das ChatGPT-Abo gilt nur im Chat. Fuer die Hintergrund-Verarbeitung brauchst du einen eigenen OpenAI-API-Schluessel oder einen Organisationsschluessel.";
    }
    const key = await this.store.getKey(kind as HostedProviderKind);
    if (!key) {
      return `Kein API-Schlüssel für „${kind}" hinterlegt. Schlüssel in Einstellungen → KI & Kosten → Anbieter & Modell eintragen oder auf Ollama wechseln.`;
    }
    return null;
  }

  // ---- Internal -------------------------------------------------------------

  /**
   * Resolve "config models[kind]" into a concrete model id, falling back
   * to the catalog's recommended default when the user hasn't picked one
   * for this provider yet.
   */
  private resolveModel(kind: LlmProviderKind): string {
    const pol = getOrgPolicy();
    if (pol.providerLock && pol.chatModel && this.lockedKind() === kind) return pol.chatModel;
    const explicit = this.store.getConfig().models[kind];
    if (explicit && explicit.length > 0) return explicit;
    const rec = recommendedFor(kind as CatalogProvider, "llm");
    return rec?.id ?? "";
  }

  private recompute(): void {
    const next = this.wirksamerStatus(this.activeProvider().getStatus());
    if (statusEqual(this.status, next)) return;
    this.status = next;
    this.emit("status", { ...next });
  }
}

function statusEqual(a: LlmProviderStatus, b: LlmProviderStatus): boolean {
  return (
    a.kind === b.kind &&
    a.model === b.model &&
    a.ready === b.ready &&
    a.errorMessage === b.errorMessage &&
    a.zugang === b.zugang &&
    (a.wirksamesModell ?? null) === (b.wirksamesModell ?? null) &&
    (a.wirksamesModellName ?? null) === (b.wirksamesModellName ?? null) &&
    (a.aboPausiertBis ?? null) === (b.aboPausiertBis ?? null)
  );
}

/**
 * Lossy projection of a CatalogEntry into the IPC shape. Drops embedding
 * dimensions and the role enum (renderer only sees LLM rows). Narrows
 * `provider` from the wider `CatalogProvider` to `LlmProviderKind` —
 * safe because we filter to role="llm" before calling this and every
 * provider in our LLM list is also a LlmProviderKind.
 */
function projectCatalogEntry(e: CatalogEntry): ProviderCatalogEntry {
  return {
    provider: e.provider as LlmProviderKind,
    id: e.id,
    label: e.label,
    tools: e.capabilities.tools,
    vision: e.capabilities.vision,
    contextWindow: e.capabilities.contextWindow,
    costClass: e.costClass,
    recommended: e.recommended ?? false,
    tier: e.tier,
    ...(e.approxBytes !== undefined ? { approxBytes: e.approxBytes } : {}),
  };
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

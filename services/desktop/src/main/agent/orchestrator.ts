import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { ergebnisBegrenzen, verlaufFuerModell } from "./kontext-kuerzung";
import * as relevanz from "../relevanz";
import { ausAufruf, signalArtFuer } from "../relevanz/aus-werkzeugen";
import { hasVision } from "@ava/ai-provider";
import type {
  AgentMessage,
  AgentPendingPrompt,
  AgentSendInput,
  AgentSendResult,
  AgentStatus,
  AgentStreamFrame,
  AgentToolCall,
  AutonomyLevel,
} from "../../shared/types";
import { ToolRegistry } from "./tool-registry";
import { selectToolsForTurn } from "./tool-selection";
import { buildMetaTools, ALWAYS_ON_CORE_TOOL_NAMES } from "./tools/meta";
import type { ConversationToolLoadState } from "./tools/meta";
import { buildSystemPrompt } from "./prompts";
import { kontextMessen, kontextProtokollieren } from "./kontext-messung";
import { wissensIndex } from "../wissen";
import { MarkierungsFilter, aktionenAufloesen, kartenAusErgebnis, knopfAusErgebnis, markierungEntfernen, type AusgefuehrteAktion } from "../wissen/aktionen";
import { zielAufloesen } from "./tools/app-oeffnen";
import { embedQueries } from "./tools/publications";

// Loesungskarten: nur die Frage wird lokal eingebettet (Kartenvektoren liegen
// der App bei). Kurze Frist, sonst wartet jede Chat-Frage auf langsamen
// Rechnern (PM-2026-0011: Intel-Mac, 20 s je Frage); danach reicht der Volltext.
const frageEinbetten = (texte: string[]) => embedQueries(texte, 4_000);
import { isUserDeclined } from "./define-tool";
import { welcomeMessage, isWelcomeTrigger } from "./welcome";
import type { AgentKartenAktion, AgentMessageImage } from "../../shared/types";
import {
  UiBridge,
  type PendingChoice,
  type RemoteAskHandler,
} from "./ui-bridge";
import { claimsWriteAction, isWriteTool } from "./write-claim";
import type { LlmProviderManager, LlmStreamToolCall } from "./providers";
import type { Conversation, Tool, ToolContext } from "./types";
import type { MemoryStore } from "./memory";
import type { LoadedSkill, SkillStore, SkillsPrefsStore } from "../skills";
import {
  autoActivateSkill,
  checkSkillAllowlist,
  parseSlashInvocation,
  renderSkillBody,
} from "../skills";

// Agent orchestrator (Phase 8.a).
//
// Single in-flight slot per orchestrator: while a request is running, a
// second `send` rejects synchronously. The renderer is expected to gate
// the input field on `inFlightRequestId`, but we enforce server-side too
// so a buggy client can't double-submit.
//
// ReAct loop:
//   1. Append user message → push to conversation.
//   2. POST /api/chat with full message log + tools[].
//   3. Stream content deltas as `token` frames.
//   4. On final frame:
//        - If tool_calls present: validate args, run each, append `tool`
//          messages with results, loop back to step 2.
//        - Otherwise: emit `done`, store assistant message.
//   5. Step budget caps the loop at 12 iterations to bound runaway tool use.
//
// 8.a ships with an empty ToolRegistry so the loop only ever sees plain
// content frames — tool-calling becomes live in 8.b.

// v0.1.346 — pro Antwort erlaubte ReAct-Schritte (LLM-Runden mit
// Tool-Calls). War lange 12, was echte Mehrschritt-Aufgaben (CRM-
// Anreicherung über viele Firmen, längere Recherche) hart abwürgte
// („agent step budget exhausted"). Deutlich angehoben; Pathologien
// fängt der Anti-Loop-Wächter (3× identischer fehlschlagender Call) ab,
// und bei Erreichen des Budgets gibt es jetzt einen Graceful Wrap-up
// (Abschluss-Antwort + „weitermachen?") statt eines Fehlers.
const STEP_BUDGET = 80;
// v0.1.571 — Wiederholungs-Wächter je Tool-Name (siehe runLoop).
const TOOL_REPEAT_HINT_AT = 5;
const TOOL_REPEAT_HARD_LIMIT = 12;

export interface AgentOrchestratorOptions {
  /**
   * Provider manager — the orchestrator delegates streamChat to whatever
   * provider is currently active (Ollama or OpenAI). Lifecycle status
   * (Ollama starting, OpenAI key missing, …) bubbles through the manager
   * so AgentStatus has a single source of truth.
   */
  providers: LlmProviderManager;
  registry?: ToolRegistry;
  /**
   * On-disk transcript store (Phase 8.d). Optional — if omitted the
   * orchestrator runs in pure-memory mode (used by tests and when the
   * boot-time writability probe fails). When present, every message is
   * append-logged after it lands in the in-memory `Conversation`, and
   * unknown conversation ids lazy-load from disk on first `send`.
   */
  memory?: MemoryStore;
  /**
   * Sticky error surfaced via `AgentStatus.memoryError`. Set by main when
   * the memory probe fails so the FirstRunWizard can show the path/reason.
   * Not used to gate `send()` — we degrade silently.
   */
  memoryError?: string | null;
  /**
   * Hook invoked when the local model runtime crashes mid-turn ("llama
   * runner process has terminated", "model load failed", …). Wired in
   * main/index.ts to `ollama.restart()` so the user can hit Send again
   * and have it work without quitting the app. We deliberately keep
   * this as an opt-in callback rather than a hard import on the
   * supervisor — the orchestrator is hosted-provider-aware too, and a
   * future cloud-only build won't have a supervisor to restart.
   */
  runtimeRecover?: () => Promise<void>;
  /**
   * Phase 8.t1 — user profile store. When set, the system prompt
   * builder injects the profile block on every turn so every
   * response is biased by the user's lens. Optional so tests
   * (and a future stateless mode) can omit it.
   */
  profileStore?: { get: () => import("../../shared/types").UserProfile };
  /** ICP-Kurztext fuer den System-Prompt (null = keins gesetzt). */
  getIcpText?: () => string | null;
  /** Feste Anhänge für Mail-Entwürfe (Handles fix-…), Lese-Kontext. */
  getFesteAnhaengeText?: () => string | null;
  /**
   * v0.1.161 — General-memory store. When set, the orchestrator injects
   * the most recent N entries into the system prompt under
   * "Langzeitgedächtnis" so the agent ALWAYS sees them, not only when
   * it remembers to call `recall_memory`. The tool stays available for
   * targeted lookups, but the auto-inject closes the failure mode
   * where the agent answers "Ich weiß nichts über dich" despite the
   * store containing entries.
   */
  generalMemoryStore?: {
    list: () => import("./general-memory").GeneralMemoryEntry[];
  };
  /**
   * S2 — User-authored skills store. When set, the orchestrator:
   *   - appends a "Verfügbare Skills" block to the system prompt
   *   - resolves `/skill-name [args]` on the first line of a user
   *     message into an injected user-role message with the body
   *   - auto-activates one skill per turn via crude keyword match
   *     against the description; with or without explicit invocation,
   *     the active skill's `allowedTools` is hard-enforced in runTool.
   */
  skillStore?: SkillStore;
  /** v0.1.649 (Chat-Vorschlaege V4) — Urteil nach einem Turn: 0 bis 3 Chips. null/undefined = aus. */
  vorschlaegeNachTurn?: (ctx: { conversationId: string; nutzerText: string; antwortText: string; toolNamen: string[] }) => Promise<import("../../shared/nutzerstand-types").Chip[]>;
  /**
   * S3 — per-user enabled/disabled state for skills. The orchestrator
   * filters the SkillStore output through this before exposing skills
   * to system-prompt assembly, `/name` resolution, or auto-activation.
   * Optional so test harnesses can skip it entirely.
   */
  skillsPrefs?: SkillsPrefsStore;
  /**
   * v0.1.210 — Callback, das nach jedem fertigen LLM-Turn die
   * Token-Usage in den lokalen UsageStore schreibt. Fire-and-forget;
   * Fehler werden vom Callback selbst verschluckt. `conversationId`
   * wird durchgereicht, damit der Store den Call der richtigen
   * Conversation zuordnet (Drill-down im Verbrauchs-Tab später).
   */
  onUsage?: (args: {
    provider: import("../../shared/types").LlmProviderKind;
    model: string;
    conversationId: string;
    usage: import("./providers/types").LlmUsageSnapshot;
  }) => void;
  /** 2026-09-25 — Kosten einer Anfrage schaetzen (USD; null = Abo/unbekannt). */
  estimateCost?: (args: { provider: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) => number | null;
  /**
   * v0.1.405 — Tages-Token-Limit-Gate. Vor jedem Turn (Chat UND Agent)
   * aufgerufen; liefert den aktuellen Tagesstand. Ist `exceeded === true`,
   * blockt der Orchestrator den Turn und sendet ein Fehler-Frame mit
   * Hinweis auf die Einstellungen. `null` ⇒ Gate übersprungen (z. B. kein
   * Limit gesetzt oder Usage-Store nicht verfügbar).
   */
  checkDailyLimit?: () => Promise<
    import("../../shared/types").DailyTokenLimitStatus | null
  >;
  /**
   * v0.1.462 — Audit-Senke für autonome Vollmacht-Bestätigungen
   * (PLAN_VOLLMACHT.md). Wird in main/index.ts auf den zentralen
   * Audit-Trail verdrahtet; jede per Vollmacht durchgewunkene Aktion
   * MUSS dort nachlesbar sein.
   */
  onAudit?: (entry: {
    action: string;
    summary: string;
    metadata: Record<string, unknown>;
    /** Default "info". */
    severity?: "info" | "warning" | "error";
  }) => void;
  /**
   * v0.1.468 — GLOBALER Autonomie-Modus (Schalter am Chat-Eingabefeld,
   * Claude-Code-Muster). Gilt fuer Chat, Telegram und Mail; ersetzt die
   * kanal-spezifische Vollmacht aus v0.1.462.
   */
  getAutonomyLevel?: () => AutonomyLevel;
  /**
   * Betreiber-Konsole „Aktive Nutzer“ (2026-11-11): je Nachricht eines Menschen den
   * Kanal melden (nur Kanal, kein Inhalt). Notizen des Aufgaben-Waechters, Mails und
   * Hintergrundlaeufe zaehlen nicht. Nie blockierend.
   */
  meldeNutzung?: (kanal: "desktop" | "telegram" | "app" | "stimme") => void;
}

export interface AgentOrchestratorEvents {
  stream: (frame: AgentStreamFrame) => void;
  status: (status: AgentStatus) => void;
  /** Nach jedem Werkzeugergebnis (Hintergrundaufgaben registrieren). */
  "werkzeug-ergebnis": (e: { conversationId: string; toolName: string; toolCallId: string; ok: boolean; content: string; args: Record<string, unknown> }) => void;
}

export declare interface AgentOrchestrator {
  on<E extends keyof AgentOrchestratorEvents>(
    event: E,
    listener: AgentOrchestratorEvents[E],
  ): this;
  emit<E extends keyof AgentOrchestratorEvents>(
    event: E,
    ...args: Parameters<AgentOrchestratorEvents[E]>
  ): boolean;
}

export class AgentOrchestrator extends EventEmitter {
  private readonly providers: LlmProviderManager;
  private readonly registry: ToolRegistry;
  private readonly conversations = new Map<string, Conversation>();
  private readonly memory: MemoryStore | undefined;
  private readonly memoryError: string | null;
  private readonly runtimeRecover: (() => Promise<void>) | undefined;
  private readonly profileStore:
    | { get: () => import("../../shared/types").UserProfile }
    | undefined;
  private readonly getIcpText: (() => string | null) | undefined;
  private readonly getFesteAnhaengeText: (() => string | null) | undefined;
  // v0.1.161 — see AgentOrchestratorOptions.generalMemoryStore.
  private readonly generalMemoryStore:
    | { list: () => import("./general-memory").GeneralMemoryEntry[] }
    | undefined;
  private skillStore: SkillStore | undefined;
  private readonly vorschlaegeNachTurn: AgentOrchestratorOptions["vorschlaegeNachTurn"];

  /** v0.1.649 — nach einem normalen Turn ein kurzes Urteil anstossen (best-effort, nie blockierend). */
  private nachTurn(conversation: Conversation, requestId: string, messageId: string, antwortText: string, toolNamen: string[]): void {
    if (!this.vorschlaegeNachTurn) return;
    if (conversation.autonomousMode === true) return;
    if (!antwortText.trim()) return;
    const lastUser = [...conversation.messages].reverse().find((m) => m.role === "user" && !m.id.startsWith("__"));
    const nutzerText = typeof lastUser?.content === "string" ? lastUser.content.replace(/\n*\[Vorschlag: "[^"]+"[^\]]*\]\s*$/, "") : "";
    if (!nutzerText.trim()) return;
    void this.vorschlaegeNachTurn({ conversationId: conversation.id, nutzerText, antwortText, toolNamen })
      .then((chips) => {
        if (chips.length === 0) return;
        this.emitFrame({ kind: "suggestions", requestId, conversationId: conversation.id, messageId, chips });
      })
      .catch(() => undefined);
  }
  private skillsPrefs: SkillsPrefsStore | undefined;
  /** v0.1.210 — Usage-Sink. Wird vom Provider-Wrapper aufgerufen,
   *  sobald ein Turn beendet ist und der Provider Token-Counts
   *  geliefert hat. */
  private readonly onUsage?: AgentOrchestratorOptions["onUsage"];
  private readonly meldeNutzung?: AgentOrchestratorOptions["meldeNutzung"];
  private readonly estimateCost?: AgentOrchestratorOptions["estimateCost"];
  /** v0.1.405 — Tages-Token-Limit-Gate (siehe Options-Doc). */
  private readonly checkDailyLimit?: AgentOrchestratorOptions["checkDailyLimit"];
  private readonly onAudit?: AgentOrchestratorOptions["onAudit"];
  private readonly getAutonomyLevel?: AgentOrchestratorOptions["getAutonomyLevel"];
  /** Active skill for the in-flight turn (set in send(), read in
   *  runTool() for the allowlist gate + in buildSystemPrompt() for
   *  the active-skill hint). null when no skill is active. */
  private activeSkill: LoadedSkill | null = null;
  /** Coalesce concurrent recovery attempts — multiple in-flight turns
   *  hitting the same crash should only kick one restart. */
  private runtimeRecoverInFlight: Promise<void> | null = null;

  private inFlightRequestId: string | null = null;
  // v0.1.151 — paired with inFlightRequestId so the renderer can ask
  // "is the busy turn for THIS conversation?" after a route remount.
  // Set in send(), cleared in the runLoop().finally so it never lingers
  // past the actual stream lifetime.
  private inFlightConversationId: string | null = null;
  private currentAbort: AbortController | null = null;
  private errorMessage: string | null = null;
  /**
   * Pending `ask_user_choice` prompts. Keyed by choiceId (UUID). The
   * UiBridge writes here when emitting a choice-request frame; the
   * renderer's `answerChoice` IPC call reads it back. We hold the map at
   * orchestrator scope (not per-request) because abort cleanup needs to
   * see all in-flight choices for the dying requestId.
   */
  private readonly pendingChoices = new Map<string, PendingChoice>();

  constructor(opts: AgentOrchestratorOptions) {
    super();
    this.providers = opts.providers;
    this.registry = opts.registry ?? new ToolRegistry();
    this.memory = opts.memory;
    this.memoryError = opts.memoryError ?? null;
    this.runtimeRecover = opts.runtimeRecover;
    this.profileStore = opts.profileStore;
    this.getIcpText = opts.getIcpText;
    this.getFesteAnhaengeText = opts.getFesteAnhaengeText;
    this.generalMemoryStore = opts.generalMemoryStore;
    this.skillStore = opts.skillStore;
    this.vorschlaegeNachTurn = opts.vorschlaegeNachTurn;
    this.skillsPrefs = opts.skillsPrefs;
    this.onUsage = opts.onUsage;
    this.meldeNutzung = opts.meldeNutzung;
    this.estimateCost = opts.estimateCost;
    this.checkDailyLimit = opts.checkDailyLimit;
    this.onAudit = opts.onAudit;
    this.getAutonomyLevel = opts.getAutonomyLevel;

    // v0.1.240 — Register the meta-tools (tool_search + tool_load).
    // We do this here (not in tools/index.ts) because the meta-tools
    // need access to the active conversation's load-state, which only
    // the orchestrator tracks. The closure captured below resolves at
    // call-time via `currentLoadState()`.
    for (const t of buildMetaTools({
      registry: this.registry,
      coreToolNames: ALWAYS_ON_CORE_TOOL_NAMES,
      currentLoadState: () => this.currentLoadState(),
      wissen: () => wissensIndex(frageEinbetten),
    })) {
      this.registry.register(t);
    }

    // 2026-11-04: Kern-Werkzeuge muessen registriert sein, sonst verspricht
    // der System-Prompt etwas, das das Modell nie sieht (bestand_suchen lag
    // v0.1.923-926 nur in einer Bereichsliste und war nie aufrufbar).
    const fehlendeKernWerkzeuge = [...ALWAYS_ON_CORE_TOOL_NAMES].filter((n) => !this.registry.get(n));
    if (fehlendeKernWerkzeuge.length > 0) {
      console.error(`[orchestrator] Kern-Werkzeuge nicht registriert: ${fehlendeKernWerkzeuge.join(", ")}`);
    }

    // Re-emit status when the active provider moves so the renderer's
    // Chat tab can re-enable the input the moment the model is ready.
    // Covers both Ollama lifecycle transitions and OpenAI key changes.
    this.providers.onStatusChanged(() => this.emit("status", this.getStatus()));
  }

  /**
   * Snapshot accessor for the meta-tools (`tool_search` / `tool_load`).
   * Reads/writes go straight against the currently-processed
   * conversation's `loadedToolNames` set. We assume the orchestrator
   * handles one input at a time — the in-flight conversation id is
   * set in `send()` and cleared in the runLoop's finally, so any
   * meta-tool call between those points hits the right convo.
   *
   * If a meta-tool is somehow invoked outside an in-flight turn (race
   * condition during shutdown, future test harness), we return a
   * no-op state instead of throwing — the meta-tool's response will
   * say "nothing happened" and the agent can recover.
   */
  private currentLoadState(): ConversationToolLoadState {
    const noop: ConversationToolLoadState = {
      getLoaded: () => new Set<string>(),
      load: (names) => ({
        loaded: [],
        alreadyLoaded: [],
        unknown: names.slice(),
      }),
    };
    const convoId = this.inFlightConversationId;
    if (!convoId) return noop;
    const convo = this.conversations.get(convoId);
    if (!convo) return noop;
    return {
      getLoaded: () => convo.loadedToolNames ?? new Set<string>(),
      load: (names) => {
        if (!convo.loadedToolNames) convo.loadedToolNames = new Set<string>();
        const loaded: string[] = [];
        const alreadyLoaded: string[] = [];
        const unknown: string[] = [];
        for (const name of names) {
          if (!this.registry.get(name)) {
            unknown.push(name);
            continue;
          }
          if (ALWAYS_ON_CORE_TOOL_NAMES.has(name)) {
            // It's already in the context — treat as "alreadyLoaded"
            // so the agent doesn't get a misleading "loaded" signal.
            alreadyLoaded.push(name);
            continue;
          }
          if (convo.loadedToolNames.has(name)) {
            alreadyLoaded.push(name);
            continue;
          }
          convo.loadedToolNames.add(name);
          loaded.push(name);
        }
        if (loaded.length > 0) {
          console.log(
            `[agent] tool_load: convo=${convoId} loaded=${loaded.join(",")}`,
          );
        }
        return { loaded, alreadyLoaded, unknown };
      },
    };
  }

  /** S2 — late-binding for the SkillStore, because `initSkills(app)` can
   *  only run after `app.whenReady()` while the orchestrator is
   *  constructed eagerly at module top. */
  setSkillStore(store: SkillStore): void {
    this.skillStore = store;
  }

  /** S3 — late-binding for the SkillsPrefsStore (same lifecycle reason
   *  as `setSkillStore`: the store reads userData which isn't valid
   *  until `app.whenReady()`). */
  setSkillsPrefs(prefs: SkillsPrefsStore): void {
    this.skillsPrefs = prefs;
  }

  /** S3 — Skills available to the orchestrator this turn: loaded,
   *  gate-satisfied, and not user-disabled. Used for system-prompt
   *  assembly, `/name` resolution, and auto-activation. */
  private availableSkills(): LoadedSkill[] {
    const all = this.skillStore?.list() ?? [];
    return all.filter((s) => {
      if (!s.gateSatisfied) return false;
      // S4 — only trusted skills fire. Untrusted/modified ones stay
      // in the list so the Settings UI can prompt for re-confirm,
      // but they're invisible to the agent.
      if (s.trust !== "trusted") return false;
      if (this.skillsPrefs && !this.skillsPrefs.isEnabled(s.name)) {
        return false;
      }
      return true;
    });
  }

  // ---- Public surface -------------------------------------------------------

  getStatus(): AgentStatus {
    const provider = this.providers.getStatus();
    return {
      ready: provider.ready,
      model: provider.model,
      // ollamaHost is kept on AgentStatus for backwards compat with the
      // renderer's status badge, but it only carries meaning when the
      // active provider is ollama. For OpenAI we leave it null.
      ollamaHost: null,
      inFlightRequestId: this.inFlightRequestId,
      inFlightConversationId: this.inFlightConversationId,
      errorMessage: this.errorMessage ?? provider.errorMessage,
      memoryError: this.memoryError,
      // v0.1.257 — Vision-Capability für Bild-Anhänge im Chat. False wenn
      // kein Modell konfiguriert oder das Modell laut Catalog keine
      // Bilder kann (z. B. Ollama-llama3.1, Anthropic Haiku-Text-only).
      supportsImages:
        provider.ready && provider.model
          ? hasVision(provider.kind, provider.model)
          : false,
      ...(provider.zugang ? { zugang: provider.zugang } : {}),
      ...(provider.wirksamesModell ? { wirksamesModell: provider.wirksamesModell, wirksamesModellName: provider.wirksamesModellName ?? null } : {}),
      ...(provider.aboPausiertBis ? { aboPausiertBis: provider.aboPausiertBis } : {}),
    };
  }

  /**
   * v0.1.151 — list still-open prompts for a conversation. The
   * orchestrator holds pending prompts in `pendingChoices` as long as
   * the originating tool is awaiting an answer; when the Chat
   * component remounts (e.g. after navigating away during a turn) it
   * reads this and re-injects the cards into its message list.
   *
   * Without it: stream frames fire once, the unmounted renderer
   * misses them, and the user comes back to a chat that's still
   * "busy" but with no actionable prompt on screen — a soft hang.
   */
  getPendingPrompts(conversationId: string): AgentPendingPrompt[] {
    const out: AgentPendingPrompt[] = [];
    for (const [choiceId, entry] of this.pendingChoices) {
      if (entry.conversationId !== conversationId) continue;
      if (entry.prompt.kind === "choice-request") {
        out.push({
          kind: "choice-request",
          conversationId: entry.conversationId,
          requestId: entry.requestId,
          choiceId,
          prompt: entry.prompt.prompt,
          options: entry.prompt.options,
        });
      } else if (entry.prompt.kind === "match-request") {
        out.push({
          kind: "match-request",
          conversationId: entry.conversationId,
          requestId: entry.requestId,
          choiceId,
          prompt: entry.prompt.prompt,
          rows: entry.prompt.rows,
        });
      } else if (entry.prompt.kind === "zugang-request") {
        out.push({ kind: "zugang-request", conversationId: entry.conversationId, requestId: entry.requestId, choiceId, anfrage: entry.prompt.anfrage });
      } else {
        out.push({
          kind: "text-request",
          conversationId: entry.conversationId,
          requestId: entry.requestId,
          choiceId,
          prompt: entry.prompt.prompt,
          ...(entry.prompt.placeholder !== undefined
            ? { placeholder: entry.prompt.placeholder }
            : {}),
          ...(entry.prompt.defaultValue !== undefined
            ? { defaultValue: entry.prompt.defaultValue }
            : {}),
          ...(entry.prompt.optional ? { optional: true } : {}),
        });
      }
    }
    return out;
  }

  /**
   * Kicks off a turn and returns its requestId synchronously. The actual
   * model interaction happens on a background promise that emits frames
   * via `stream`. Errors during streaming surface as terminal `error`
   * frames, not rejections — the renderer subscribes to frames anyway.
   */
  send(input: AgentSendInput): AgentSendResult {
    const status = this.getStatus();
    if (!status.ready) {
      throw new Error(
        status.ollamaHost === null
          ? "Ollama is not running yet."
          : "No LLM-role model is configured.",
      );
    }
    if (this.inFlightRequestId !== null) {
      throw new Error("Another request is already in flight.");
    }

    const requestId = randomUUID();
    // send() kommt immer von einem Menschen (Chat, App, Sprache); Notizen des
    // Aufgaben-Waechters laufen ueber meldeAufgabe, nicht hierueber.
    try {
      this.meldeNutzung?.(input.quelle === "sprache" ? "stimme" : input.quelle === "app" ? "app" : "desktop");
    } catch {
      /* Beiwerk */
    }
    const convo = this.getOrCreateConversation(input.conversationId);
    // v0.1.579 — Eine ueber Telegram/Mail gestartete Konversation wird am
    // Rechner fortgesetzt: Der Nutzer sitzt jetzt VOR der App, also gelten
    // Bestaetigungsdialoge und Rueckfragen wieder. Vorher blieb
    // autonomousMode dauerhaft gesetzt, und ask_user_choice/skill_create
    // wurden mit "im Auto-Triage-Modus nicht erlaubt" abgelehnt, obwohl
    // der Nutzer direkt im AVA-Chat schrieb. Die naechste Telegram-
    // Nachricht setzt den Modus wieder (runAutonomousNow).
    const warAutonom = convo.autonomousMode === true;
    if (warAutonom) {
      convo.autonomousMode = false;
      delete convo.remoteAsk;
    }
    const userMessage: AgentMessage = {
      id: randomUUID(),
      role: "user",
      content: input.message,
      createdAt: Date.now(),
      ...(input.images && input.images.length > 0
        ? { images: input.images }
        : {}),
      ...(input.quelle ? { quelle: input.quelle } : {}),
    };
    this.appendMessage(convo, userMessage);
    if (warAutonom) {
      // Das Modell hat in dieser Konversation Hinweise wie "es gibt hier
      // keinen Bestaetigungsdialog" gesehen — ausdruecklich aufheben.
      this.appendMessage(convo, {
        id: randomUUID(),
        role: "user",
        content:
          "[Hinweis: Der Nutzer schreibt jetzt direkt in der AVA-App am Rechner. " +
          "Bestätigungsdialoge und Rückfragen (ask_user_choice, ask_user_text) sowie alle " +
          "Aktionen sind wieder möglich. Frühere Hinweise zu Telegram- oder Mail-Einschränkungen " +
          "in dieser Konversation gelten nicht mehr.]",
        createdAt: Date.now(),
      });
    }

    // S2 — resolve the active skill for this turn. Explicit /name wins
    // (and injects the rendered body as an additional user-role
    // message); otherwise we try the crude description-keyword
    // auto-activation against the last user message.
    this.activeSkill = null;
    // v0.1.186 — tool-slimming. When a slash invocation names a
    // registered TOOL (not a skill), we force it into this turn's
    // tool selection even if it isn't in DEFAULT_RESEARCH_TOOLS.
    // This keeps the slash palette as the universal escape-hatch
    // for tools we hid behind the default to save tokens.
    let slashNudgedTool: string | null = null;
    const skills = this.availableSkills();
    const slash = parseSlashInvocation(input.message);
    if (slash) {
      const target = skills.find((s) => s.name === slash.name);
      if (target && target.userInvocable !== false) {
        this.activeSkill = target;
        // v0.1.240 — Skills bring their declared tool surface with
        // them. We push allowed-tools into the conversation's
        // loaded-set so future turns retain them even after the
        // skill stops being "active".
        this.markToolsLoaded(convo, target.allowedTools);
        const rendered = renderSkillBody(target, slash.rawArgs);
        const injected: AgentMessage = {
          id: randomUUID(),
          role: "user",
          content: `### Skill: ${target.name}\n\n${rendered}`,
          createdAt: Date.now(),
        };
        this.appendMessage(convo, injected);
        console.log(
          `[agent] skill invoked: ${target.name} (allowed-tools: [${target.allowedTools.join(", ")}])`,
        );
      } else if (this.registry.get(slash.name)) {
        // No matching skill, but the slash names a REGISTERED TOOL.
        // Nudge the model to invoke that tool instead of treating the
        // slash like an unknown CLI command. The user's message stays as
        // is so the tool still sees any args it might need.
        slashNudgedTool = slash.name;
        const argsHint = slash.rawArgs.trim()
          ? ` mit den Argumenten: ${slash.rawArgs.trim()}`
          : "";
        const injected: AgentMessage = {
          id: randomUUID(),
          role: "user",
          content:
            `Hinweis: Der Nutzer hat per Slash-Palette das Tool ` +
            `\`${slash.name}\`${argsHint} ausgewählt. Rufe dieses Tool als ` +
            `nächsten Schritt auf. Frag den Nutzer kurz nach fehlenden ` +
            `Pflicht-Argumenten, bevor du das Tool aufrufst, falls die ` +
            `nicht aus dem bisherigen Verlauf hervorgehen. Antworte NICHT ` +
            `mit "Unbekannter Befehl" oder ähnlichem.`,
          createdAt: Date.now(),
        };
        this.appendMessage(convo, injected);
        console.log(`[agent] tool nudged via slash: ${slash.name}`);
      }
    }
    if (!this.activeSkill && skills.length > 0) {
      const auto = autoActivateSkill(skills, input.message);
      if (auto) {
        this.activeSkill = auto;
        // v0.1.240 — same auto-load behaviour as explicit /skill invocations.
        this.markToolsLoaded(convo, auto.allowedTools);
        console.log(
          `[agent] skill auto-activated: ${auto.name} (allowed-tools: [${auto.allowedTools.join(", ")}])`,
        );
      }
    }

    this.inFlightRequestId = requestId;
    this.inFlightConversationId = convo.id;
    this.errorMessage = null;
    this.emit("status", this.getStatus());

    const abort = new AbortController();
    this.currentAbort = abort;

    // Capture the active provider at turn start. If the user (or a tool)
    // flips the provider mid-turn we still finish on the engine that
    // booted this conversation step — the swap takes effect next turn.
    const provider = this.providers.activeProvider();

    void this.runLoop({
      requestId,
      conversation: convo,
      provider,
      signal: abort.signal,
      slashNudgedTool,
    }).finally(() => {
      this.inFlightRequestId = null;
      this.inFlightConversationId = null;
      this.currentAbort = null;
      this.emit("status", this.getStatus());
    });

    return { requestId };
  }

  /**
   * Hintergrundaufgaben (docs/PLAN_HINTERGRUNDAUFGABEN.md, 2026-10-03): Der
   * Aufgaben-Waechter meldet eine abgeschlossene Verarbeitung. Die Notiz geht
   * als Nutzer-Rolle mit quelle "aufgabe" in die Unterhaltung (wie die
   * task-notification in Claude Code), der Renderer zeigt sie als Hinweis,
   * und das Modell antwortet von sich aus mit dem Ergebnis.
   * Liefert false, wenn gerade ein Zug laeuft oder kein Modell bereit ist;
   * der Waechter versucht es dann beim naechsten Takt erneut.
   */
  /**
   * Onboarding O2 (docs/PLAN_ONBOARDING.md): feste Begruessung als neue Unterhaltung,
   * ohne KI-Aufruf. Der Chat wechselt nur dorthin, wenn er gerade leer ist (Chat.tsx).
   */
  begruessungAnlegen(text: string, aktionen: AgentKartenAktion[] = []): string {
    const id = randomUUID();
    const convo = this.getOrCreateConversation(id);
    this.appendMessage(convo, { id: randomUUID(), role: "assistant", content: text, createdAt: Date.now(), ...(aktionen.length ? { aktionen: aktionen.slice(0, 4) } : {}) });
    this.emitFrame({ kind: "navigate", requestId: `begruessung-${id}`, conversationId: id, path: `/chat?c=${id}` });
    return id;
  }

  meldeAufgabe(conversationId: string, text: string): boolean {
    if (this.inFlightRequestId !== null) return false;
    if (!this.getStatus().ready) return false;
    const requestId = randomUUID();
    const convo = this.getOrCreateConversation(conversationId);
    const notiz: AgentMessage = {
      id: randomUUID(),
      role: "user",
      content: text,
      createdAt: Date.now(),
      quelle: "aufgabe",
    };
    this.appendMessage(convo, notiz);
    this.activeSkill = null;
    this.inFlightRequestId = requestId;
    this.inFlightConversationId = convo.id;
    this.errorMessage = null;
    this.emit("status", this.getStatus());
    this.emitFrame({
      kind: "user-message",
      requestId,
      conversationId: convo.id,
      messageId: notiz.id,
      content: notiz.content,
      source: "aufgabe",
    });
    const abort = new AbortController();
    this.currentAbort = abort;
    const provider = this.providers.activeProvider();
    void this.runLoop({
      requestId,
      conversation: convo,
      provider,
      signal: abort.signal,
      slashNudgedTool: null,
    }).finally(() => {
      this.inFlightRequestId = null;
      this.inFlightConversationId = null;
      this.currentAbort = null;
      this.emit("status", this.getStatus());
    });
    return true;
  }

  /**
   * v0.1.299 — Externer Trigger für eine Auto-Triage-Conversation
   * (z. B. von MailAgentBridge bei eingehender trusted Mail).
   *
   * Unterscheidet sich von `send()` durch:
   *   - eigene Conversation pro Trigger (kein Re-Use vorhandener IDs)
   *   - kein User-Message-Append; die Mail wird als initialMessage
   *     gesetzt
   *   - autonomousMode=true im Conversation-Meta → System-Prompt
   *     bekommt den Auto-Triage-Block
   *   - skill wird FORCE-aktiviert (kein keyword-auto-activate)
   *
   * Returnt null wenn LLM nicht ready ist. Wenn der Orchestrator
   * gerade einen anderen Request abarbeitet, wird der Trigger gequeuet
   * und nach Beendigung sequenziell abgearbeitet.
   */
  startAutonomousConversation(input: {
    skillName?: string;
    initialMessage: string;
    /** v0.1.417 — optional: nur der Mail-Pfad setzt das. */
    sourceMailId?: string;
    /** v0.1.419 — Bilder (z. B. Foto aus Telegram). */
    images?: AgentMessageImage[];
    /**
     * v0.1.420 — Bestehende Konversation FORTSETZEN statt eine neue
     * anzulegen. Damit hat der Telegram-Chat einen echten Gespraechsfaden
     * ("und das bitte auch bei Kunde Y") wie ein normaler AVA-Chat.
     * Unbekannte ID ⇒ es wird eine neue Konversation mit genau dieser ID
     * angelegt, der Aufrufer kann sie also selbst vergeben.
     */
    conversationId?: string;
    /**
     * v0.1.459 — T6: Rückfragen-Kanal (Telegram). Siehe Conversation.remoteAsk.
     */
    remoteAsk?: RemoteAskHandler;
    /** v0.1.578 — Herkunft fuer die App-Anzeige (user-message-Frame). */
    source?: "telegram" | "mail" | "aufgabe" | "mcp";
  }): { conversationId: string; requestId: string } | null {
    if (input.source === "telegram") {
      try {
        this.meldeNutzung?.("telegram");
      } catch {
        /* Beiwerk */
      }
    }
    const status = this.getStatus();
    if (!status.ready) {
      console.warn(
        "[orchestrator] autonomous trigger refused: LLM not ready",
      );
      return null;
    }
    // Queue wenn busy. Drain im finally-Block des aktuellen runLoop.
    if (this.inFlightRequestId !== null) {
      this.pendingAutonomousQueue.push(input);
      // Cap die Queue auf 20 — falls 100 Mails reinkommen während AVA
      // aus ist, wollen wir nicht ewig nachholen. Älteste verwerfen.
      if (this.pendingAutonomousQueue.length > 20) {
        this.pendingAutonomousQueue.shift();
      }
      console.log(
        `[orchestrator] queued autonomous trigger (was busy, queue=${this.pendingAutonomousQueue.length})`,
      );
      return null;
    }
    return this.runAutonomousNow(input);
  }

  private pendingAutonomousQueue: Array<{
    skillName?: string;
    initialMessage: string;
    /** v0.1.417 — optional: nur der Mail-Pfad setzt das. */
    sourceMailId?: string;
    /** v0.1.419 — Bilder (z. B. Foto aus Telegram). */
    images?: AgentMessageImage[];
    /**
     * v0.1.420 — Bestehende Konversation FORTSETZEN statt eine neue
     * anzulegen. Damit hat der Telegram-Chat einen echten Gespraechsfaden
     * ("und das bitte auch bei Kunde Y") wie ein normaler AVA-Chat.
     * Unbekannte ID ⇒ es wird eine neue Konversation mit genau dieser ID
     * angelegt, der Aufrufer kann sie also selbst vergeben.
     */
    conversationId?: string;
    /**
     * v0.1.459 — T6: Rückfragen-Kanal (Telegram). Siehe Conversation.remoteAsk.
     */
    remoteAsk?: RemoteAskHandler;
    /** v0.1.578 — Herkunft fuer die App-Anzeige (user-message-Frame). */
    source?: "telegram" | "mail" | "aufgabe" | "mcp";
  }> = [];

  private runAutonomousNow(input: {
    skillName?: string;
    initialMessage: string;
    /** v0.1.417 — optional: nur der Mail-Pfad setzt das. */
    sourceMailId?: string;
    /** v0.1.419 — Bilder (z. B. Foto aus Telegram). */
    images?: AgentMessageImage[];
    /**
     * v0.1.420 — Bestehende Konversation FORTSETZEN statt eine neue
     * anzulegen. Damit hat der Telegram-Chat einen echten Gespraechsfaden
     * ("und das bitte auch bei Kunde Y") wie ein normaler AVA-Chat.
     * Unbekannte ID ⇒ es wird eine neue Konversation mit genau dieser ID
     * angelegt, der Aufrufer kann sie also selbst vergeben.
     */
    conversationId?: string;
    /**
     * v0.1.459 — T6: Rückfragen-Kanal (Telegram). Siehe Conversation.remoteAsk.
     */
    remoteAsk?: RemoteAskHandler;
    /** v0.1.578 — Herkunft fuer die App-Anzeige (user-message-Frame). */
    source?: "telegram" | "mail" | "aufgabe" | "mcp";
  }): { conversationId: string; requestId: string } {
    const conversationId = input.conversationId ?? randomUUID();
    const existing = this.conversations.get(conversationId);
    const convo: Conversation = existing ?? {
      id: conversationId,
      messages: [],
      autonomousMode: true,
      sourceMailId: input.sourceMailId,
      loadedToolNames: new Set(),
    };
    // Fortgesetzte Konversation bleibt im autonomen Modus (kein User da,
    // der Rueckfragen beantworten koennte).
    convo.autonomousMode = true;
    // T6: Rückfragen-Kanal pro Turn auffrischen (Setting kann sich
    // zwischen zwei Telegram-Nachrichten ändern).
    if (input.remoteAsk) convo.remoteAsk = input.remoteAsk;
    else delete convo.remoteAsk;
    if (input.source === "mcp") convo.ohneVollmacht = true;
    // v0.1.468 — Vollmacht ist jetzt GLOBAL (getAutonomyLevel), kein
    // Kanal-Feld mehr an der Konversation.
    this.conversations.set(conversationId, convo);
    this.memory?.ensureConversation(conversationId);

    // Force-activate skill — kein auto-activate-Heuristik, weil die
    // initialMessage ein roher Mail-Body ist, der die Keyword-Matcher
    // unzuverlässig macht.
    const skills = this.availableSkills();
    const skill = input.skillName
      ? skills.find((s) => s.name === input.skillName)
      : undefined;
    if (skill) {
      this.activeSkill = skill;
      this.markToolsLoaded(convo, skill.allowedTools);
      console.log(
        `[orchestrator] autonomous: skill force-activated '${skill.name}' for conv ${conversationId}`,
      );
    } else {
      this.activeSkill = null;
      if (input.skillName) {
        console.warn(
          `[orchestrator] autonomous: skill '${input.skillName}' not found — running without skill`,
        );
      }
    }

    // Mail-Content als user-role-Message (so sieht der Agent das wie
    // einen User-Prompt). Im System-Prompt steht zusätzlich, dass das
    // ein Auto-Trigger ist.
    const initial: AgentMessage = {
      id: randomUUID(),
      role: "user",
      content: input.initialMessage,
      createdAt: Date.now(),
      ...(input.images && input.images.length > 0
        ? { images: input.images }
        : {}),
    };
    this.appendMessage(convo, initial);

    const requestId = randomUUID();
    this.inFlightRequestId = requestId;
    this.inFlightConversationId = convo.id;
    this.errorMessage = null;
    this.emit("status", this.getStatus());
    // v0.1.578 — Die App zeigt die Nutzer-Nachricht (z. B. transkribierte
    // Telegram-Sprachnachricht) live an; vorher erschien im offenen Chat
    // nur AVAs Antwort, die Frage kam erst nach einem Reload.
    if (input.source) {
      this.emitFrame({
        kind: "user-message",
        requestId,
        conversationId: convo.id,
        messageId: initial.id,
        content: initial.content,
        source: input.source,
      });
    }

    const abort = new AbortController();
    this.currentAbort = abort;
    const provider = this.providers.activeProvider();

    void this.runLoop({
      requestId,
      conversation: convo,
      provider,
      signal: abort.signal,
      slashNudgedTool: null,
    }).finally(() => {
      this.inFlightRequestId = null;
      this.inFlightConversationId = null;
      this.currentAbort = null;
      this.emit("status", this.getStatus());
      // v0.1.321 — User-Follow-ups ("Sonstiges"-Pfad) haben Vorrang vor
      // autonomen Triggern. Wenn der User waehrend eines Tool-Confirms
      // "Sonstiges" + Freitext gewaehlt hat, ist sein Wunsch der naechste
      // Sprechakt — nicht ein eventuell wartender Cron/Mail-Trigger.
      const followUp = this.pendingFollowUpQueue.shift();
      if (followUp) {
        setTimeout(() => {
          if (this.inFlightRequestId === null) {
            try {
              this.send({
                conversationId: followUp.conversationId,
                message: followUp.message,
              });
            } catch (err) {
              console.warn(
                "[orchestrator] follow-up send failed:",
                err instanceof Error ? err.message : String(err),
              );
            }
          } else {
            this.pendingFollowUpQueue.unshift(followUp);
          }
        }, 250);
        return;
      }
      // Drain Queue: wenn weitere Trigger anstehen, sequenziell starten.
      // Kleine Pause damit User-Input dazwischen-greifen kann.
      const next = this.pendingAutonomousQueue.shift();
      if (next) {
        setTimeout(() => {
          if (this.inFlightRequestId === null) {
            this.runAutonomousNow(next);
          } else {
            // User hat in der Zwischenzeit einen send() gestartet —
            // wieder vorne in die Queue, wird beim nächsten finally
            // erneut versucht.
            this.pendingAutonomousQueue.unshift(next);
          }
        }, 250);
      }
    });

    return { conversationId, requestId };
  }

  /** Aborts the in-flight request, if any. No-op when idle. */
  abort(requestId?: string): void {
    if (this.currentAbort === null) return;
    if (requestId && requestId !== this.inFlightRequestId) return;
    this.currentAbort.abort();
    // Reject any pending choice prompts tied to this request so a tool
    // blocked on askChoice unwinds promptly. The UiBridge cleanup also
    // does this, but doing it here covers the "abort fires before the
    // tool's own signal listener runs" race.
    for (const [id, entry] of this.pendingChoices) {
      if (!requestId || entry.requestId === requestId) {
        this.pendingChoices.delete(id);
        entry.reject(new Error("aborted"));
      }
    }
  }

  /**
   * Renderer-driven resolution of an open `choice-request`. Called via
   * IPC after the user picks an option. Unknown choiceIds are silently
   * dropped — possible after an abort or a stale window.
   */
  answerChoice(choiceId: string, value: string): void {
    const entry = this.pendingChoices.get(choiceId);
    if (!entry) return;
    this.pendingChoices.delete(choiceId);
    // v0.1.321 — "Sonstiges"-Pfad: User hat eine eigene Antwort getippt
    // statt einer der Tool-Optionen. Sentinel-Prefix `__user_other__:`
    // signalisiert das. Tool-side bekommt nur den nackten Sentinel
    // ohne Freitext zurueck — die meisten Tools haben `value !== "apply"`-
    // Checks, fallen also brav in den "verworfen"-Branch. Den Freitext
    // selbst injizieren wir als naechste User-Message in die Conversation
    // (queue-basiert, weil das aktuelle inFlightRequest noch laeuft).
    const USER_OTHER_PREFIX = "__user_other__:";
    let resolvedValue = value;
    let followUpText: string | null = null;
    if (value.startsWith(USER_OTHER_PREFIX)) {
      const text = value.slice(USER_OTHER_PREFIX.length).trim();
      if (text.length > 0) followUpText = text;
      resolvedValue = "__user_other__";
    }
    // Emit a resolved frame so the renderer can collapse the ChoiceCard
    // into a static "you picked X" message, even on a different window.
    // Wir senden den ECHTEN Wert (inkl. Freitext) damit das UI das
    // "Du hast geantwortet: ..."-Label richtig anzeigen kann.
    const conv = this.findConversationForRequest(entry.requestId);
    this.emitFrame({
      kind: "choice-resolved",
      requestId: entry.requestId,
      conversationId: conv,
      choiceId,
      value: followUpText ?? resolvedValue,
    });
    entry.resolve(resolvedValue);
    if (followUpText) {
      this.pendingFollowUpQueue.push({
        conversationId: entry.conversationId,
        message: followUpText,
      });
    }
  }

  /**
   * v0.1.321 — Queue fuer User-Sonstiges-Follow-ups. Wird im
   * runLoop-finally gedraint, gleiche Mechanik wie pendingAutonomousQueue.
   * Liegt separat damit User-Inputs Vorrang vor autonomen Triggern haben.
   */
  private pendingFollowUpQueue: Array<{
    conversationId: string;
    message: string;
  }> = [];

  private findConversationForRequest(_requestId: string): string {
    // We don't currently index by requestId. The renderer doesn't strictly
    // need conversationId on the resolved frame (it filters by requestId),
    // so an empty string is fine. Kept as a function so a future
    // multi-request orchestrator can fill it in.
    return "";
  }

  dispose(): void {
    this.abort();
    this.removeAllListeners();
  }

  // ---- Internal: ReAct loop -------------------------------------------------

  private async runLoop(args: {
    requestId: string;
    conversation: Conversation;
    provider: import("./providers").LlmProvider;
    signal: AbortSignal;
    /** v0.1.186 — tool name nudged via slash palette (`/tool_name`)
     *  on the user's last message. Forced into the turn's tool
     *  selection so the slash palette remains an escape-hatch for
     *  tools we hid behind the research default. */
    slashNudgedTool?: string | null;
  }): Promise<void> {
    const { requestId, conversation, provider, signal, slashNudgedTool } = args;
    // 2026-09-25 — Verbrauch der ganzen Anfrage (alle Schritte) fuer die
    // Anzeige im Chat ("12 s · 8.450 Tokens · ≈ 0,02 $").
    const turnStart = Date.now();
    const turnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, steps: 0, model: "", providerKind: "" };
    const turnUsageSnapshot = (): import("../../shared/types").AgentTurnUsage => ({
      inputTokens: turnUsage.inputTokens, outputTokens: turnUsage.outputTokens,
      cacheReadTokens: turnUsage.cacheReadTokens, cacheWriteTokens: turnUsage.cacheWriteTokens,
      costUsd: turnUsage.providerKind === "ollama" ? 0 : this.estimateCost
        ? this.estimateCost({ provider: turnUsage.providerKind, model: turnUsage.model, inputTokens: turnUsage.inputTokens, outputTokens: turnUsage.outputTokens, cacheReadTokens: turnUsage.cacheReadTokens, cacheWriteTokens: turnUsage.cacheWriteTokens })
        : null,
      durationMs: Date.now() - turnStart, model: turnUsage.model, steps: turnUsage.steps,
    });
    const turnUsageAddieren = (u: import("./providers/types").LlmUsageSnapshot): void => {
      const st = provider.getStatus();
      turnUsage.inputTokens += u.inputTokens ?? 0;
      turnUsage.outputTokens += u.outputTokens ?? 0;
      turnUsage.cacheReadTokens += u.cacheReadTokens ?? 0;
      turnUsage.cacheWriteTokens += u.cacheWriteTokens ?? 0;
      turnUsage.steps += 1;
      turnUsage.model = st.model ?? turnUsage.model;
      turnUsage.providerKind = st.kind;
      this.emitFrame({ kind: "usage", requestId, conversationId: conversation.id, usage: turnUsageSnapshot() });
    };

    // v0.1.227 — Tracking pro Turn für den Anti-Loop-Wächter unten:
    // wie oft kam dieselbe (Tool-Name + serialisierte Args)-Kombi vor,
    // und wie oft davon endete sie mit Fehler. Reset bei jedem
    // neuen runLoop-Aufruf, damit Wiederholungen zwischen Turns
    // erlaubt sind, aber innerhalb eines Turns nicht entgleiten.
    const toolCallSignatures = new Map<
      string,
      { count: number; failures: number }
    >();
    // v0.1.571 — Wiederholungs-Wächter je Tool-NAME (Args egal). Ein
    // Nutzer sah >20× `crm_search_hubspot_companies` mit leicht anderen
    // Suchbegriffen in einem Turn: jeder Aufruf war erfolgreich, also
    // griff der Signatur-Wächter oben nicht. Ab dem 5. Aufruf hängen wir
    // dem Ergebnis einen Hinweis an (Bulk-Tool suchen / Nutzer fragen),
    // ab dem 12. lehnen wir ab. Kern-Tools (tool_search, ask_user_*)
    // sind ausgenommen.
    const toolNameCounts = new Map<string, number>();

    // v0.1.375 — Pro Turn: Tools, deren Aktion der Nutzer im Confirm-Dialog
    // bereits ABGELEHNT hat. Lehnt der Nutzer z. B. „Company anlegen" ab,
    // versuchte der Agent es vorher 2–3× erneut (auch mit leicht anderen
    // Args) und interpretierte das nackte `{ applied: false }` als stillen
    // Fehler. Jetzt sperren wir Wiederholungen desselben Tools im selben
    // Turn hart — eine Ablehnung muss beim ersten Mal greifen. Reset bei
    // jedem neuen Turn (= neue User-Nachricht), damit ein späteres „doch,
    // leg sie an" wieder erlaubt ist.
    const declinedTools = new Set<string>();
    // v0.1.465 — M3 Zuverlässigkeit: Zahl der ERFOLGREICH gelaufenen
    // Schreib-Tools in diesem Turn. Behauptet die finale Antwort einer
    // AUTONOMEN Konversation Vollzug, obwohl hier 0 steht, schreibt
    // auditWriteClaim eine Audit-Warnung (agent.claim.unverified).
    let writesExecuted = 0;
    const turnToolNamen: string[] = [];
    // L4: Karten, die tool_search in dieser Anfrage geliefert hat, und von AVA
    // selbst ausgefuehrte Kartenaktionen (die bekommen keinen Knopf mehr).
    const turnKarten = new Set<string>();
    const turnAusgefuehrt: AusgefuehrteAktion[] = [];
    const turnSeiten: import("../../shared/types").AgentKartenAktion[] = [];

    // v0.1.346 — last system message built in the loop, reused for the
    // graceful wrap-up turn if the step budget is reached.
    let lastSystemMessage: AgentMessage | null = null;

    try {
      // v0.1.409 — Willkommens-/Capability-Kurzschluss. Schreibt der Nutzer
      // im normalen Chat nur eine Begrüßung („Hi") oder fragt „Was kannst
      // du?", antworten wir mit dem FESTEN Überblickstext — ohne LLM-Aufruf
      // (keine Kosten, immer identisch, kein Halluzinationsrisiko). Nicht in
      // Skills oder im autonomen Modus (Mail-Triage).
      if (!this.activeSkill && conversation.autonomousMode !== true) {
        const lastUser = [...conversation.messages]
          .reverse()
          .find((m) => m.role === "user" && !m.id.startsWith("__"));
        const text =
          typeof lastUser?.content === "string" ? lastUser.content : "";
        if (text && isWelcomeTrigger(text)) {
          const welcomeId = randomUUID();
          const welcome = welcomeMessage(this.registry.size());
          this.emitFrame({
            kind: "token",
            requestId,
            conversationId: conversation.id,
            messageId: welcomeId,
            delta: welcome,
          });
          this.appendMessage(conversation, {
            id: welcomeId,
            role: "assistant",
            content: welcome,
            createdAt: Date.now(),
          });
          this.emitFrame({
            kind: "done",
            requestId,
            conversationId: conversation.id,
            messageId: welcomeId,
          });
          return;
        }
      }

      // v0.1.405 — Tages-Token-Limit-Gate. Gilt für Chat UND Agent (beide
      // laufen durch runLoop). Die Anfrage, die das Limit überschreitet,
      // lief bereits (Usage lag bei ihrem Start noch darunter) und wurde
      // voll zu Ende gebracht; HIER wird die NÄCHSTE Anfrage geblockt,
      // sobald der Tagesverbrauch das Limit erreicht hat — mit klarer
      // Meldung + Verweis auf die Einstellungen.
      if (this.checkDailyLimit) {
        let limitStatus: import("../../shared/types").DailyTokenLimitStatus | null =
          null;
        try {
          limitStatus = await this.checkDailyLimit();
        } catch (err) {
          // Limit-Abfrage darf den Chat nie blockieren, wenn sie selbst
          // scheitert (z. B. Usage-Store noch nicht hochgefahren).
          console.warn("[agent] daily-limit check failed:", err);
        }
        if (limitStatus && limitStatus.exceeded && limitStatus.limit !== null) {
          this.errorMessage =
            `Tägliches Token-Limit aufgebraucht ` +
            `(${limitStatus.usedToday.toLocaleString("de-DE")} von ` +
            `${limitStatus.limit.toLocaleString("de-DE")} Tokens heute). ` +
            `Neue Anfragen sind pausiert, bis du das Limit unter ` +
            `Einstellungen → Verbrauch erhöhst oder entfernst.`;
          this.emitFrame({
            kind: "error",
            requestId,
            conversationId: conversation.id,
            message: this.errorMessage,
          });
          this.emit("status", this.getStatus());
          return;
        }
      }

      for (let step = 0; step < STEP_BUDGET; step++) {
        // v0.1.241 — Compute the available-tool-name set ONCE here so
        // both buildSystemPrompt() (for the text "Verfügbare Tools"
        // block) and selectToolsForTurn() (for the structured tools[]
        // array) operate on the same scope. Until v0.1.240 the system
        // prompt silently included ALL 120 registered tools as plain
        // text, even though only ~6 were exposed structurally — a
        // ~10k-token leak per turn.
        const availableToolNames = new Set<string>(ALWAYS_ON_CORE_TOOL_NAMES);
        // Ohne hinterlegte Skills gibt es nichts zu suchen: skill_search und
        // skill_get fallen dann aus dem Zug (Prompt und tools[]), sonst ruft
        // das Modell sie bei jeder "wiederholbaren" Aufgabe ins Leere.
        const ohneSkillWerkzeuge = this.availableSkills().length === 0 ? new Set<string>(["skill_search", "skill_get"]) : undefined;
        if (ohneSkillWerkzeuge) for (const n of ohneSkillWerkzeuge) availableToolNames.delete(n);
        // D2: Liegen Uploads im Verlauf, sind die Datei-Werkzeuge da, ohne
        // dass das Modell sie erst suchen muss.
        if (conversation.messages.some((m) => m.role === "user" && m.content.includes("[attachment:"))) {
          conversation.loadedToolNames ??= new Set<string>();
          for (const n of ["datei_info", "datei_lesen", "datei_suchen"]) conversation.loadedToolNames.add(n);
        }
        if (conversation.loadedToolNames) {
          for (const n of conversation.loadedToolNames) availableToolNames.add(n);
        }
        if (this.activeSkill) {
          for (const n of this.activeSkill.allowedTools) availableToolNames.add(n);
        }
        if (slashNudgedTool) availableToolNames.add(slashNudgedTool);

        // Build the message log we'll send. The system prompt is rebuilt
        // every turn so a tool registered mid-session would show up — cheap
        // because the registry is small.
        const systemMessage: AgentMessage = {
          id: "__system__",
          role: "system",
          content: buildSystemPrompt(
            this.registry,
            this.profileStore?.get() ?? null,
            {
              skills: this.availableSkills(),
              activeSkill: this.activeSkill,
              // v0.1.161 — fold the long-term memory entries into the
              // system prompt so the agent ALWAYS sees them, not only
              // when it remembers to call `recall_memory`. Capped at
              // 30 entries to keep the prompt manageable; the tool
              // stays available for targeted lookups beyond the cap.
              rememberedFacts: this.generalMemoryStore
                ? this.generalMemoryStore.list().slice(0, 30)
                : [],
              // ICP als passiver Lese-Kontext in jedem Turn (Chat,
              // Telegram, Triage) — Radar/Match nutzen den Store direkt.
              icpText: this.getIcpText?.() ?? null,
              festeAnhaengeText: this.getFesteAnhaengeText?.() ?? null,
              availableToolNames,
              // v0.1.299 — Auto-Triage-Modus aktiviert ein zusätzliches
              // Verhaltens-Block im System-Prompt (kein ask_user_*,
              // direkt handeln, Reply-Loop-Schutz).
              autonomousMode: conversation.autonomousMode === true,
              // v0.1.462 — T6/Vollmacht in den Verhaltens-Block spiegeln,
              // damit der Agent weiß, was er darf (statt der pauschalen
              // "ask_user_* verboten"-Ansage).
              hasRemoteAsk: conversation.remoteAsk != null,
              autonomyLevel: this.effectiveAutonomyLevel(conversation),
              // Generative UI nur, wo eine Oberflaeche sie zeichnet (Desktop-Chat)
              // und mit Cloud-Modellen; lokale Modelle bleiben bei ```chart.
              generativeUi:
                conversation.autonomousMode !== true &&
                !conversation.id.startsWith("telegram-") &&
                this.providers.getStatus().kind !== "ollama",
            },
          ),
          createdAt: 0,
        };
        lastSystemMessage = systemMessage;
        // K3 (docs/PLAN_CHAT_DATEIEN_KONTEXT.md): alte Werkzeugergebnisse
        // gehen nur als Platzhalter ans Modell; gespeichert bleibt alles.
        const messages = [systemMessage, ...verlaufFuerModell(conversation.messages)];

        const assistantId = randomUUID();
        let assistantContent = "";
        let collectedToolCalls: LlmStreamToolCall[] | undefined;
        const markierung = new MarkierungsFilter();

        // v0.1.186 — tool-slimming. Skill-bound when a skill is
        // active; curated research default otherwise. Slash-nudged
        // tool (when user typed /tool_name and it matched a tool
        // rather than a skill) is force-added so the palette stays
        // an escape-hatch for hidden tools.
        const turnTools =
          this.registry.size() > 0
            ? selectToolsForTurn({
                registry: this.registry,
                activeSkill: this.activeSkill,
                // v0.1.240 — accumulated lazy-loaded tools from
                // tool_load + skill auto-loads. Survives across turns
                // within the same conversation.
                loadedToolNames: conversation.loadedToolNames,
                extraToolNames: slashNudgedTool ? [slashNudgedTool] : undefined,
                ohneWerkzeuge: ohneSkillWerkzeuge,
              })
            : undefined;
        // L0: Kontext je Schritt vermessen; echte Tokens kommen mit dem done-Frame.
        const messung = kontextMessen({ schritt: step, system: systemMessage.content, tools: turnTools, verlauf: messages.slice(1) });
        for await (const frame of provider.streamChat({
          messages,
          tools: turnTools,
          signal,
        })) {
          if (frame.errorMessage) {
            throw new Error(frame.errorMessage);
          }
          if (frame.contentDelta && frame.contentDelta.length > 0) {
            assistantContent += frame.contentDelta;
            const sichtbar = markierung.push(frame.contentDelta);
            if (sichtbar) {
              this.emitFrame({
                kind: "token",
                requestId,
                conversationId: conversation.id,
                messageId: assistantId,
                delta: sichtbar,
              });
            }
          }
          if (frame.toolCalls && frame.toolCalls.length > 0) {
            collectedToolCalls = frame.toolCalls;
          }
          // v0.1.210 — Usage einer fertigen Turn (kommt nur auf done-Frame).
          // Fire-and-forget — schluckt Fehler intern, der Chat-Loop läuft
          // weiter, egal ob der Store gerade aufnimmt oder nicht.
          if (frame.usage) {
            turnUsageAddieren(frame.usage);
            messung.echt = { input: frame.usage.inputTokens ?? 0, cache: frame.usage.cacheReadTokens ?? 0 };
          }
          if (frame.usage && this.onUsage) {
            try {
              // Stand des Managers, nicht des einzelnen Anbieters: Nur er kennt das Modell,
              // mit dem ueber das ChatGPT-Abo gerechnet wurde.
              const status = this.providers.getStatus();
              this.onUsage({
                provider: status.kind,
                model: status.wirksamesModell ?? status.model ?? "",
                conversationId: conversation.id,
                usage: frame.usage,
              });
            } catch (err) {
              console.warn("[usage] forward to store failed:", err);
            }
          }
        }

        kontextProtokollieren(messung);
        const restText = markierung.flush();
        if (restText) this.emitFrame({ kind: "token", requestId, conversationId: conversation.id, messageId: assistantId, delta: restText });
        const markiert = markierungEntfernen(assistantContent);
        assistantContent = markiert.text;

        // Persist whatever the assistant produced this step (content +
        // optional tool_calls) so subsequent /api/chat calls have the full
        // ReAct trace.
        const toolCalls = collectedToolCalls
          ? this.normaliseToolCalls(collectedToolCalls)
          : undefined;
        const knoepfe = !toolCalls || toolCalls.length === 0 ? this.kartenKnoepfe(conversation, markiert.ids, turnKarten, turnAusgefuehrt, turnSeiten) : [];
        const assistantMessage: AgentMessage = {
          id: assistantId,
          role: "assistant",
          content: assistantContent,
          toolCalls,
          createdAt: Date.now(),
          ...(!toolCalls || toolCalls.length === 0 ? { usage: turnUsageSnapshot() } : {}),
          ...(knoepfe.length ? { aktionen: knoepfe } : {}),
        };
        this.appendMessage(conversation, assistantMessage);

        // No tool calls → assistant turn is complete.
        if (!toolCalls || toolCalls.length === 0) {
          this.auditWriteClaim(conversation, assistantContent, writesExecuted);
          this.emitFrame({
            kind: "done",
            requestId,
            conversationId: conversation.id,
            messageId: assistantId,
            usage: assistantMessage.usage,
            ...(knoepfe.length ? { aktionen: knoepfe } : {}),
          });
          // Knoepfe aus Loesungskarten ersetzen die frei erzeugten Vorschlaege
          // (Joyce 2026-11-09: sonst doppelt, z. B. dreimal „Close verbinden").
          if (!signal.aborted && knoepfe.length === 0) this.nachTurn(conversation, requestId, assistantId, assistantContent, turnToolNamen);
          return;
        }

        // Otherwise: run each tool, append `tool` messages, loop.
        for (const call of toolCalls) {
          this.emitFrame({
            kind: "tool-call",
            requestId,
            conversationId: conversation.id,
            toolCall: call,
          });

          // v0.1.375 — Decline-Wächter. Hat der Nutzer die Aktion dieses
          // Tools in diesem Turn schon im Confirm-Dialog abgelehnt, führen
          // wir es NICHT erneut aus (auch nicht mit veränderten Args).
          // Eine Ablehnung muss beim ERSTEN Mal greifen — vorher hakte der
          // Agent 2–3× nach.
          if (declinedTools.has(call.name)) {
            const msg =
              `Der Nutzer hat die Aktion von '${call.name}' in diesem ` +
              `Verlauf bereits im Bestätigungsdialog ABGELEHNT. Ich führe ` +
              `sie nicht erneut aus. Frag NICHT noch einmal nach demselben ` +
              `und versuche es nicht mit veränderten Argumenten. Bestätige ` +
              `die Ablehnung und mach mit dem Rest der Aufgabe weiter oder ` +
              `frag, was der Nutzer stattdessen möchte.`;
            this.appendMessage(conversation, {
              id: randomUUID(),
              role: "tool",
              content: JSON.stringify({ error: msg, userDeclined: true }),
              toolCallId: call.id,
              createdAt: Date.now(),
            });
            this.emitFrame({
              kind: "tool-result",
              requestId,
              conversationId: conversation.id,
              toolCallId: call.id,
              ok: false,
              preview: `${call.name}: vom Nutzer bereits abgelehnt`,
            });
            continue;
          }

          // v0.1.227 — Anti-Loop-Wächter. Wenn das LLM denselben
          // Tool-Call mit denselben Args dreimal hintereinander
          // schickt UND mindestens zweimal davon mit Validation- oder
          // Tool-Fehler endete, brechen wir hart ab. Verhindert den
          // klassischen „LLM dreht im Kreis, weil es seinen Misformat
          // nicht erkennt"-Fall, der das Step-Budget aufressen würde.
          const nameCount = (toolNameCounts.get(call.name) ?? 0) + 1;
          toolNameCounts.set(call.name, nameCount);
          const wiederholungGezaehlt = !ALWAYS_ON_CORE_TOOL_NAMES.has(call.name);
          if (wiederholungGezaehlt && nameCount > TOOL_REPEAT_HARD_LIMIT) {
            const msg =
              `Tool '${call.name}' wurde in dieser Antwort bereits ${TOOL_REPEAT_HARD_LIMIT}× ` +
              `aufgerufen. Ich führe es nicht erneut aus. Für Sammelabfragen gibt es Bulk-Tools ` +
              `(per tool_search finden, z. B. „verknüpfte Records“, „batch“, „liste“). Fasse ` +
              `die bisherigen Ergebnisse zusammen oder frag den Nutzer, was genau er braucht.`;
            this.appendMessage(conversation, {
              id: randomUUID(),
              role: "tool",
              content: JSON.stringify({ error: msg, repeatLimit: true }),
              toolCallId: call.id,
              createdAt: Date.now(),
            });
            this.emitFrame({
              kind: "tool-result",
              requestId,
              conversationId: conversation.id,
              toolCallId: call.id,
              ok: false,
              preview: `${call.name}: Wiederholungs-Limit (${TOOL_REPEAT_HARD_LIMIT}×) erreicht`,
            });
            continue;
          }

          const callSignature = `${call.name}::${stableStringify(call.args)}`;
          const sigState = toolCallSignatures.get(callSignature) ?? {
            count: 0,
            failures: 0,
          };
          sigState.count += 1;
          if (sigState.count >= 3 && sigState.failures >= 2) {
            const refusal = {
              ok: false,
              content: JSON.stringify({
                error:
                  `Tool '${call.name}' wurde dreimal mit identischen Argumenten ` +
                  `aufgerufen und ist mindestens zweimal gescheitert. Ich breche ` +
                  `den Versuch ab. Bitte ändere die Argumente oder frag den Nutzer ` +
                  `um Hilfe statt es erneut mit derselben Variante zu versuchen.`,
              }),
              preview: "anti-loop: 3× identical failing tool call",
            };
            this.appendMessage(conversation, {
              id: randomUUID(),
              role: "tool",
              content: refusal.content,
              toolCallId: call.id,
              createdAt: Date.now(),
            });
            this.emitFrame({
              kind: "tool-result",
              requestId,
              conversationId: conversation.id,
              toolCallId: call.id,
              ok: false,
              preview: refusal.preview,
            });
            toolCallSignatures.set(callSignature, sigState);
            continue;
          }

          const result = await this.runTool(
            call,
            signal,
            requestId,
            conversation.id,
            conversation.autonomousMode === true,
          );
          if (!result.ok) sigState.failures += 1;
          if (result.ok && isWriteTool(call.name)) writesExecuted++;
          turnToolNamen.push(call.name);
          if (result.ok && call.name === "tool_search") for (const id of kartenAusErgebnis(result.content)) turnKarten.add(id);
          if (result.ok && call.name === "zugang_anfordern") turnAusgefuehrt.push({ name: call.name, args: (call.args ?? {}) as Record<string, unknown> });
          if (result.ok && (call.name === "app_oeffnen" || call.name === "navigate")) {
            const knopf = knopfAusErgebnis(result.content);
            if (knopf) turnSeiten.push(knopf);
          }
          toolCallSignatures.set(callSignature, sigState);
          // v0.1.375 — Ablehnung merken, damit ein erneuter Aufruf desselben
          // Tools in diesem Turn oben hart abgefangen wird.
          if (result.declined) declinedTools.add(call.name);

          // v0.1.571 — ab dem 5. Aufruf desselben Tools: Hinweis ans Modell.
          const wiederholungsHinweis =
            wiederholungGezaehlt && nameCount >= TOOL_REPEAT_HINT_AT
              ? `\n\n[Hinweis: '${call.name}' wurde in dieser Antwort schon ${nameCount}× aufgerufen. ` +
                `Wenn du Daten für mehrere Objekte brauchst, nutze ein Bulk-Tool (tool_search) statt Einzelaufrufe; ` +
                `bei ${TOOL_REPEAT_HARD_LIMIT} Aufrufen wird das Tool gesperrt. Antworte dem Nutzer, wenn du genug weißt.]`
              : "";

          // K1: Obergrenze je Werkzeugergebnis (Notbremse fuer Werkzeuge
          // ohne kompakte Ansicht). V6: Fehler auch im Hauptprozess-Log.
          const begrenzt = ergebnisBegrenzen(result.content);
          if (begrenzt.gekuerzt) {
            console.warn(`[agent] tool_result_gekuerzt convo=${conversation.id} tool=${call.name} zeichen=${result.content.length}`);
          }
          if (!result.ok) {
            console.warn(`[agent] tool_error convo=${conversation.id} tool=${call.name} msg=${result.preview.slice(0, 300)}`);
          }
          this.appendMessage(conversation, {
            id: randomUUID(),
            role: "tool",
            content: begrenzt.content + wiederholungsHinweis,
            toolCallId: call.id,
            createdAt: Date.now(),
          });
          this.emitFrame({
            kind: "tool-result",
            requestId,
            conversationId: conversation.id,
            toolCallId: call.id,
            ok: result.ok,
            preview: begrenzt.gekuerzt ? `${result.preview} (gekürzt, ${Math.round(result.content.length / 1000)} k Zeichen)` : result.preview,
          });

          // Hintergrundaufgaben (docs/PLAN_HINTERGRUNDAUFGABEN.md): der
          // Aufgaben-Waechter registriert Transaktionen aus Werkzeugergebnissen.
          this.emit("werkzeug-ergebnis", {
            conversationId: conversation.id,
            toolName: call.name,
            toolCallId: call.id,
            ok: result.ok,
            content: result.content,
            args: (call.args ?? {}) as Record<string, unknown>,
          });

          // Relevanz (docs/PLAN_RELEVANZ.md, 3.4): Firmen und Personen, um
          // die es in diesem Zug ging, aus IDs herauslesen — nicht aus
          // Namen. Nur bei Zuegen, die ein Mensch ausgeloest hat:
          // autonomousMode heisst Heartbeat, Mail-Triage oder Telegram,
          // und Automatik darf sich nicht selbst interessant finden.
          if (result.ok && conversation.autonomousMode !== true) {
            try {
              for (const fund of ausAufruf(call.args, result.content)) {
                relevanz.erfasse(
                  signalArtFuer(call.name, fund.zielArt),
                  fund.zielId,
                  { firmaId: fund.firmaId ?? null },
                );
              }
            } catch {
              /* Erfassung darf einen Zug nie stoeren. */
            }
          }
        }
      }

      // v0.1.346 — Step-Budget erreicht. Statt zu werfen (was die ganze
      // bisherige Arbeit dieses Turns verwerfen würde) machen wir EINEN
      // finalen Turn OHNE Tools: das Modell wird gezwungen, eine echte
      // Abschluss-Antwort zu geben — was erledigt wurde, was offen ist,
      // und ob es weitermachen soll. Der Nutzer kann einfach „weiter"
      // sagen; der nächste Turn setzt mit frischem Budget auf der vollen
      // Tool-Historie fort. So wird das Limit zum Checkpoint, nicht zur
      // Wand.
      const wrapUpId = randomUUID();
      let wrapUpContent = "";
      const wrapUpMarkierung = new MarkierungsFilter();
      const wrapUpNudge: AgentMessage = {
        id: "__wrapup__",
        role: "user",
        content:
          `[System: Du hast das Schritt-Limit für diese Antwort erreicht ` +
          `(${STEP_BUDGET} Schritte). Rufe KEINE weiteren Tools auf. Fasse ` +
          `jetzt knapp zusammen, was du in diesem Durchgang erledigt hast ` +
          `und was noch offen ist, und biete an weiterzumachen (z. B. „Sag ` +
          `‚weiter', dann mache ich dort weiter."). Antworte normal auf ` +
          `Deutsch.]`,
        createdAt: Date.now(),
      };
      const wrapUpMessages = lastSystemMessage
        ? [lastSystemMessage, ...verlaufFuerModell(conversation.messages), wrapUpNudge]
        : [...verlaufFuerModell(conversation.messages), wrapUpNudge];
      for await (const frame of provider.streamChat({
        messages: wrapUpMessages,
        tools: undefined, // keine Tools → erzwingt eine Text-Antwort
        signal,
      })) {
        if (frame.errorMessage) throw new Error(frame.errorMessage);
        if (frame.contentDelta && frame.contentDelta.length > 0) {
          wrapUpContent += frame.contentDelta;
          const sichtbar = wrapUpMarkierung.push(frame.contentDelta);
          if (sichtbar) {
            this.emitFrame({
              kind: "token",
              requestId,
              conversationId: conversation.id,
              messageId: wrapUpId,
              delta: sichtbar,
            });
          }
        }
        if (frame.usage) turnUsageAddieren(frame.usage);
        if (frame.usage && this.onUsage) {
          try {
            const status = this.providers.getStatus();
            this.onUsage({
              provider: status.kind,
              model: status.wirksamesModell ?? status.model ?? "",
              conversationId: conversation.id,
              usage: frame.usage,
            });
          } catch (err) {
            console.warn("[usage] forward to store failed:", err);
          }
        }
      }
      const wrapUpRest = wrapUpMarkierung.flush();
      if (wrapUpRest) this.emitFrame({ kind: "token", requestId, conversationId: conversation.id, messageId: wrapUpId, delta: wrapUpRest });
      const wrapUpMarkiert = markierungEntfernen(wrapUpContent);
      wrapUpContent = wrapUpMarkiert.text;
      const wrapUpKnoepfe = this.kartenKnoepfe(conversation, wrapUpMarkiert.ids, turnKarten, turnAusgefuehrt, turnSeiten);
      // Sicherheitsnetz: hat das Modell nichts geliefert, eine
      // verständliche Standard-Antwort senden (statt Leer-Bubble).
      if (!wrapUpContent.trim()) {
        wrapUpContent =
          `Ich habe das Schritt-Limit (${STEP_BUDGET}) für diese Antwort ` +
          `erreicht und mehrere Schritte ausgeführt, die Aufgabe ist aber ` +
          `noch nicht ganz fertig. Sag „weiter", dann mache ich dort ` +
          `weiter, wo ich aufgehört habe.`;
        this.emitFrame({
          kind: "token",
          requestId,
          conversationId: conversation.id,
          messageId: wrapUpId,
          delta: wrapUpContent,
        });
      }
      const wrapUpUsage = turnUsageSnapshot();
      this.appendMessage(conversation, {
        id: wrapUpId,
        role: "assistant",
        content: wrapUpContent,
        createdAt: Date.now(),
        usage: wrapUpUsage,
        ...(wrapUpKnoepfe.length ? { aktionen: wrapUpKnoepfe } : {}),
      });
      this.auditWriteClaim(conversation, wrapUpContent, writesExecuted);
      this.emitFrame({
        kind: "done",
        requestId,
        conversationId: conversation.id,
        messageId: wrapUpId,
        usage: wrapUpUsage,
        ...(wrapUpKnoepfe.length ? { aktionen: wrapUpKnoepfe } : {}),
      });
      if (!signal.aborted && wrapUpKnoepfe.length === 0) this.nachTurn(conversation, requestId, wrapUpId, wrapUpContent, turnToolNamen);
      return;
    } catch (err) {
      const raw =
        err instanceof Error
          ? err.name === "AbortError"
            ? "request aborted"
            : err.message
          : String(err);
      let message = humaniseRunnerError(raw);
      // Local-runtime crashes leave `ollama serve` alive but its
      // internal runner state wedged. Kick a supervisor restart so the
      // next Send works without the user quitting the app — and tell
      // them so they don't think the app is broken.
      if (isRuntimeCrash(raw) && this.runtimeRecover) {
        this.kickRuntimeRecover();
        message =
          message +
          " (The local runtime is being restarted automatically. Try sending again in a few seconds.)";
      }
      this.errorMessage = message;
      this.emitFrame({
        kind: "error",
        requestId,
        conversationId: conversation.id,
        message,
      });
    }
  }

  private kickRuntimeRecover(): void {
    if (!this.runtimeRecover || this.runtimeRecoverInFlight) return;
    const p = (async () => {
      try {
        await this.runtimeRecover!();
      } catch (err) {
        console.warn("[agent] runtime recover failed:", err);
      } finally {
        this.runtimeRecoverInFlight = null;
        // Bubble the post-restart status so the renderer's Chat tab
        // can re-enable the input as soon as the supervisor is ready.
        this.emit("status", this.getStatus());
      }
    })();
    this.runtimeRecoverInFlight = p;
  }

  private emitFrame(frame: AgentStreamFrame): void {
    this.emit("stream", frame);
  }

  private getOrCreateConversation(id: string): Conversation {
    const existing = this.conversations.get(id);
    if (existing) return existing;
    // Lazy-load from disk on first touch in this process (Phase 8.d).
    // Returns [] on miss / parse failure / non-writable — the user just
    // gets a fresh conversation under the same id.
    const restored = this.memory?.load(id) ?? [];
    const fresh: Conversation = { id, messages: restored };
    this.conversations.set(id, fresh);
    if (this.memory && restored.length === 0) {
      // First write — drop the frontmatter so the file shows up on disk
      // even before any messages have been appended (lets the user spot
      // an empty conversation, and `list()` picks it up).
      this.memory.ensureConversation(id);
    }
    return fresh;
  }

  /**
   * Push a message into the in-memory conversation AND mirror it to disk.
   * Centralised so we don't forget the append on a future code path.
   */
  /** L4: Knoepfe der markierten Loesungskarten plus Seiten aus app_oeffnen/navigate; nur in der Desktop-App. */
  private kartenKnoepfe(
    convo: Conversation,
    ids: string[],
    geliefert: Set<string>,
    ausgefuehrt: AusgefuehrteAktion[],
    angeboten: import("../../shared/types").AgentKartenAktion[],
  ): import("../../shared/types").AgentKartenAktion[] {
    if ((ids.length === 0 && angeboten.length === 0) || convo.autonomousMode === true || convo.id.startsWith("telegram-")) return [];
    try {
      const karten = wissensIndex(frageEinbetten).karten;
      return aktionenAufloesen({
        ids,
        geliefert,
        karten: (id) => karten.find((k) => k.id === id),
        ausgefuehrt,
        angeboten,
        pfadFuer: (ziel, dienst) => {
          const z = zielAufloesen(ziel, dienst ? { dienst } : {});
          return "pfad" in z ? z.pfad : null;
        },
      });
    } catch (err) {
      console.warn("[wissen] Knöpfe nicht aufgelöst:", err);
      return angeboten.slice(0, 4);
    }
  }

  private appendMessage(convo: Conversation, message: AgentMessage): void {
    convo.messages.push(message);
    this.memory?.append(convo.id, message);
  }

  /** v0.1.240 — Add tool names to a conversation's lazy-load set.
   *  Used by skill activation (sync, before the turn). The meta-tool
   *  load path goes through `currentLoadState()` instead. */
  private markToolsLoaded(
    convo: Conversation,
    names: readonly string[],
  ): void {
    if (names.length === 0) return;
    if (!convo.loadedToolNames) convo.loadedToolNames = new Set<string>();
    for (const name of names) {
      // Filter to actually-registered tools to avoid silently keeping
      // ghosts in the set if a skill declares a typo'd tool.
      if (this.registry.get(name)) convo.loadedToolNames.add(name);
    }
  }

  /**
   * Map Ollama's tool_call shape onto our internal `AgentToolCall`. Ollama
   * sometimes returns `arguments` as a JSON string and sometimes as an
   * object — the small models can be inconsistent. We accept both.
   */
  private normaliseToolCalls(raw: LlmStreamToolCall[]): AgentToolCall[] {
    return raw.map((rc) => {
      const rawArgs = rc.function.arguments;
      let args: unknown = rawArgs;
      if (typeof rawArgs === "string") {
        try {
          args = JSON.parse(rawArgs);
        } catch {
          args = rawArgs;
        }
      }
      return {
        id: rc.id ?? randomUUID(),
        name: rc.function.name,
        args,
      };
    });
  }

  /**
   * Looks up the tool, validates its args, runs it. Errors are caught and
   * folded into a non-ok result so the loop can surface the failure to
   * the model — the model often recovers by trying a different approach.
   */
  /**
   * v0.1.468 — Effektive Autonomie-Stufe fuer eine Konversation:
   * globaler Modus, mit EINER Klammer — Mail-Triage (sourceMailId)
   * bleibt bei maximal "additive". Mail ist der injection-exponierteste
   * Kanal; "Bestehendes aendern" auf Zuruf einer eingehenden Mail
   * bleibt bewusst gesperrt (PLAN_VOLLMACHT.md §2).
   */
  private effectiveAutonomyLevel(conversation: Conversation | undefined): AutonomyLevel {
    if (conversation?.ohneVollmacht) return "none";
    const level = this.getAutonomyLevel?.() ?? "none";
    if (level === "mutating" && conversation?.sourceMailId) return "additive";
    return level;
  }

  /**
   * v0.1.465 — M3 Zuverlässigkeit: Post-Turn-Abgleich Behauptung ↔
   * Tool-Trace für AUTONOME Konversationen (Mail, Telegram, Skills).
   * Behauptet die finale Antwort den Vollzug einer AVA-Aktion, obwohl
   * kein Schreib-Tool erfolgreich lief, landet eine Audit-Warnung —
   * beim Mail-Pfad ist die Antwort dann zwar schon raus (mail_reply
   * mitten im Turn), aber der Vorfall wird SICHTBAR statt still.
   * Der Telegram-Guard (inbound.ts) korrigiert zusätzlich die Antwort.
   */
  private auditWriteClaim(
    conversation: Conversation,
    finalText: string,
    writesExecuted: number,
  ): void {
    if (conversation.autonomousMode !== true) return;
    if (writesExecuted > 0) return;
    if (!finalText || !claimsWriteAction(finalText)) return;
    console.warn(
      `[orchestrator] write-claim: autonome Antwort behauptet Vollzug ohne Schreib-Tool (conv ${conversation.id})`,
    );
    this.onAudit?.({
      action: "agent.claim.unverified",
      severity: "warning",
      summary:
        "Autonome Antwort behauptete eine ausgeführte Aktion, obwohl kein Schreib-Tool erfolgreich lief",
      metadata: {
        conversationId: conversation.id,
        sourceMailId: conversation.sourceMailId ?? null,
        preview: finalText.slice(0, 300),
      },
    });
  }

  private async runTool(
    call: AgentToolCall,
    signal: AbortSignal,
    requestId: string,
    conversationId: string,
    autonomousMode: boolean = false,
  ): Promise<{
    ok: boolean;
    content: string;
    preview: string;
    /** v0.1.375 — true, wenn der Nutzer die Aktion im Confirm-Dialog ablehnte. */
    declined?: boolean;
  }> {
    // v0.1.299 — Im Auto-Triage-Modus die ask_user_*-Tools hart
    // sperren BEVOR wir in Allowlist/Repair-Logik einsteigen. Sonst
    // würde der Agent in pendingChoices warten und nie zurückkehren
    // (kein User da, der antwortet).
    // v0.1.459 — T6: Hat die Konversation einen Rückfragen-Kanal
    // (Telegram, verifizierter Chat, Opt-in), gehen ask_user_choice/
    // ask_user_text dorthin statt hart zu scheitern.
    const convoForTool = this.conversations.get(conversationId);
    const remoteAsk = convoForTool?.remoteAsk ?? null;
    if (
      autonomousMode &&
      !remoteAsk &&
      (call.name === "ask_user_choice" || call.name === "ask_user_text")
    ) {
      const msg =
        `Du bist im Auto-Triage-Modus (eingehende trusted Mail). ` +
        `${call.name} ist in diesem Modus NICHT erlaubt — es gibt keinen ` +
        `User, der antworten könnte. Triff die Entscheidung selbst anhand ` +
        `der vorliegenden Daten und Tool-Outputs. Wenn dir wirklich Infos ` +
        `fehlen, antworte trotzdem mit dem was du weißt und merk an, was ` +
        `unklar war — der User kann später nachjustieren.`;
      console.warn(
        `[orchestrator] auto-triage: blocked '${call.name}' (no user available)`,
      );
      return {
        ok: false,
        content: JSON.stringify({ error: msg }),
        preview: `${call.name} blockiert (Auto-Modus)`,
      };
    }
    // v0.1.293 — Singular-Hallu Auto-Repair. LLMs erfinden gerne
    // naive Singulare wie `companie` (von `companies`), `notese`
    // (von `notes`) etc. Wenn der Tool-Name nicht existiert, aber
    // ein offensichtlich-gemeinter Name existiert, nutzen wir den
    // stattdessen — und loggen den Repair, damit der Agent es bei
    // der nächsten Erwähnung selbst lernt.
    const repaired = this.maybeRepairToolName(call.name);
    if (repaired && repaired !== call.name) {
      console.warn(
        `[orchestrator] tool-name auto-repaired: '${call.name}' → '${repaired}' ` +
          `(LLM-Singular-Hallu)`,
      );
      call = { ...call, name: repaired };
    }
    // S2 — skill tool-allowlist. Ursprünglich hart erzwungen, seit
    // v0.1.312 NUR noch im autonomen Modus (Cron / Auto-Triage). In
    // interaktiven Chat-Sessions ist der User anwesend und kann jede
    // Aktion explizit verantworten — eine Skill-Sandbox, die selbst
    // nach User-Confirm noch blockt, ist dort kafkaesk (real beobachtet
    // bei `scheduled-mail-loop` der `mail_send`/`mail_reply`
    // blockierte, obwohl der User explizit "send anyway" geklickt
    // hatte). Allowed-tools bleiben relevant für:
    //   - Anthropic-Tool-Surface-Pruning (siehe markToolsLoaded oben),
    //     damit der Skill ein fokussiertes Tool-Set sieht.
    //   - Autonome Sessions, wo niemand "send anyway" klicken kann.
    if (autonomousMode) {
      const guard = checkSkillAllowlist(this.activeSkill, call.name);
      if (!guard.ok) {
        console.warn(
          `[skills] tool-call refused (autonomous): skill=${this.activeSkill?.name} tool=${call.name}`,
        );
        return {
          ok: false,
          content: JSON.stringify({ error: guard.message }),
          preview: guard.message,
        };
      }
    } else if (this.activeSkill) {
      const guard = checkSkillAllowlist(this.activeSkill, call.name);
      if (!guard.ok) {
        // Nicht blocken — nur loggen, damit wir im Telemetry sehen
        // welche Skills regelmäßig "leaken". Wenn ein Skill in
        // interaktiven Sessions ständig out-of-scope-Tools braucht,
        // ist die allowed-tools-Liste zu eng.
        console.info(
          `[skills] tool-call allowed despite allowlist (interactive): skill=${this.activeSkill.name} tool=${call.name}`,
        );
      }
    }

    const tool: Tool | undefined = this.registry.get(call.name);
    if (!tool) {
      const msg = `unknown tool: ${call.name}`;
      return { ok: false, content: JSON.stringify({ error: msg }), preview: msg };
    }
    const ui = new UiBridge(
      {
        emit: (f) => this.emitFrame(f),
        pending: this.pendingChoices,
        audit: this.onAudit,
        // Dauer-Erlaubnisse nie fuer eingehende Mails (Prompt-Injection) und MCP-Zugriffe.
        werkzeug: convoForTool?.sourceMailId || convoForTool?.ohneVollmacht ? undefined : call.name,
      },
      requestId,
      conversationId,
      autonomousMode,
      remoteAsk,
      this.effectiveAutonomyLevel(convoForTool),
    );
    const ctx: ToolContext = {
      signal,
      log: (m) => console.log(`[agent:tool:${call.name}] ${m}`),
      ui,
      // v0.1.299 — Tools können den Flag prüfen, z. B. um Confirm-Gates
      // zu skippen (mail_send sendet im Auto-Modus direkt auch an
      // nicht-trusted Empfänger NICHT — sondern wirft hart) oder um
      // ihren Default-Pfad zu wählen.
      autonomousMode,
      conversationId,
      nutzerText: letzteNutzerNachricht(convoForTool?.messages),
    };
    try {
      const parsed = tool.parseArgs(call.args);
      const result = await tool.run(parsed, ctx);
      // v0.1.596 — Tools melden Fehler oft als { error: "..." } statt zu
      // werfen. Live zeigte der Chat dann einen gruenen Haken, nach dem
      // Neuladen ein rotes X (Replay-Heuristik). Gleiche Regel wie im
      // Renderer: Top-Level-`error`-String = Fehler. Dadurch zaehlt der
      // Anti-Loop-Waechter solche Aufrufe auch als Fehlversuche.
      const istFehler =
        result !== null &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        typeof (result as { error?: unknown }).error === "string" &&
        ((result as { error: string }).error.length > 0);
      return {
        ok: !istFehler,
        content: JSON.stringify(result),
        preview: tool.preview(result),
        ...(isUserDeclined(result) ? { declined: true } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        content: JSON.stringify({ error: msg }),
        preview: `error: ${msg}`,
      };
    }
  }

  /**
   * v0.1.293 — Auto-Repair für naive LLM-Singular-Hallus auf
   * Tool-Namen. Real-Run (conventic, Mai 2026): LLM ruft
   * `crm_delete_hubspot_companie` weil es `companies` naiv durch
   * "drop trailing s" singularisiert. Korrekter Tool-Name ist
   * `crm_delete_hubspot_company` (siehe SINGULAR-Map in tools/crm.ts).
   *
   * Strategie: simple Suffix-Substitutionen probieren; wenn das
   * Ergebnis in der Registry liegt, returnen wir den repairten
   * Namen. Sonst null (= keine Reparatur möglich, original wird
   * unverändert weitergereicht).
   */
  private maybeRepairToolName(name: string): string | null {
    if (this.registry.get(name)) return null; // existiert bereits
    // Bekannte LLM-Pluralization-Falten. Suffix-basiert, damit es
    // sowohl auf `crm_delete_hubspot_companie` als auch auf
    // hypothetische künftige Tool-Familien greift.
    const REPAIRS: Array<[RegExp, string]> = [
      [/companie$/, "company"], // companies → companie statt company
      [/notese$/, "note"], // notes → notese (selten, aber gesehen)
      [/deale$/, "deal"], // deals → deale
      [/taske$/, "task"], // tasks → taske
      [/contacte$/, "contact"], // contacts → contacte
    ];
    for (const [pattern, replacement] of REPAIRS) {
      if (pattern.test(name)) {
        const candidate = name.replace(pattern, replacement);
        if (this.registry.get(candidate)) {
          return candidate;
        }
      }
    }
    return null;
  }
}

/** Letzte echte Nutzernachricht (ohne Notizen des Aufgaben-Waechters), fuer ToolContext.nutzerText. */
function letzteNutzerNachricht(messages: AgentMessage[] | undefined): string | undefined {
  if (!messages) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user" && m.quelle !== "aufgabe" && !m.content.startsWith("[Hintergrundaufgabe")) return m.content;
  }
  return undefined;
}

/**
 * Map low-level Ollama errors to messages the user can act on. Pure
 * function so tests can pin the mapping without spinning a fake server.
 */
/**
 * Does this error look like Ollama's local runner crashed (as opposed
 * to e.g. a network failure to a hosted provider, or a tool-validation
 * miss)? If so the orchestrator kicks a supervisor restart. Match by
 * substring rather than parsing JSON because the AI SDK wraps the body
 * in its own RetryError before we see it.
 */
function isRuntimeCrash(raw: string): boolean {
  return (
    /llama runner process has terminated/i.test(raw) ||
    /llama runner process no longer running/i.test(raw) ||
    /model load failed/i.test(raw)
  );
}

function humaniseRunnerError(raw: string): string {
  // Llama runner crash. On the Mac M1 / M2 8 GB tier this is almost
  // always OOM (the runner gets SIGKILLed by the OS). Less commonly:
  // model file corruption from an interrupted pull (pre-8.k10d, where
  // a half-streamed pull would falsely report success), or a model
  // that doesn't support tools[] in Ollama (gemma3 family).
  if (/llama runner process has terminated/i.test(raw)) {
    return [
      "The local model crashed mid-generation.",
      "Likely causes: not enough RAM for the current model, a corrupt",
      "model file from an interrupted earlier download, or the model",
      "doesn't support tool calls.",
      "Fix: open the Whoami tab, click 'repair' next to the model to",
      "wipe + re-download cleanly, or 'delete' and pull a smaller tag",
      "(Qwen 3 8B is the entry-level default; needs 16 GB RAM).",
      "You can also add a hosted provider key (OpenAI / Anthropic / …)",
      "to bypass local inference entirely.",
    ].join(" ");
  }
  // Model not loaded yet — distinct, friendlier message.
  if (/model.*not found|no such file/i.test(raw)) {
    return "The configured model isn't installed. Open the first-run wizard or run `ollama pull <model>`.";
  }
  return raw;
}

/**
 * v0.1.227 — Deterministischer JSON-Stringify für den Anti-Loop-
 * Wächter. Object-Keys werden sortiert, damit `{a:1, b:2}` und
 * `{b:2, a:1}` denselben Hash haben. Sonst würde das LLM mit
 * neu-sortierten Argumenten den Wächter umgehen.
 */
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) {
    return "[" + v.map(stableStringify).join(",") + "]";
  }
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k]))
      .join(",") +
    "}"
  );
}

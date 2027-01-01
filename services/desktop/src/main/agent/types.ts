// Internal agent types. Distinct from `shared/types.ts` (IPC boundary) — these
// stay inside the main process.
//
// 8.a only uses `Tool` and `ToolRegistry` as a stub. The real registry lands
// in 8.b, but defining the surface now means orchestrator + prompt builder
// don't need to be rewritten then.

import type { AgentMessage } from "../../shared/types";

/**
 * Ollama /api/chat tool descriptor (a JSON-Schema function spec). The
 * registry materialises one of these per registered tool when the
 * orchestrator builds its `tools` request body.
 */
export interface OllamaToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * A single registered tool. Args validation runs in `parseArgs` (yup or
 * zod, picked per-tool — defer to 8.b). For 8.a the registry is empty so
 * this interface is documentation only.
 */
export interface Tool<TArgs = unknown, TResult = unknown> {
  name: string;
  description: string;
  /**
   * Optional one-line teaser (≤ ~30 tokens) used by the `tool_search`
   * meta-tool. If unset, the tool-selector falls back to the first
   * sentence of `description`. Keep it crisp — this is what the model
   * sees when deciding "is this tool worth loading?"
   */
  summary?: string;
  /**
   * Optional bucket-tag for grouping (`notion`, `crm`, `voice`, …).
   * `tool_search` surfaces it next to the name so the model can
   * cluster related tools and decide whether to load a category-batch.
   */
  category?: string;
  /** JSON Schema, surfaced to the model via /api/chat `tools[]`. */
  parameters: Record<string, unknown>;
  /** JSON-Schema des Ergebnisses, wenn ein verbundener Dienst es nennt (workflows/ergebnisfelder.ts). */
  ergebnisSchema?: unknown;
  /** Throw on invalid args; orchestrator catches and emits an error frame. */
  parseArgs(raw: unknown): TArgs;
  run(args: TArgs, ctx: ToolContext): Promise<TResult>;
  /** Short, model-readable preview used in tool-result frames. */
  preview(result: TResult): string;
}

export interface ToolContext {
  /** Cancels mid-tool when the orchestrator aborts a request. */
  signal: AbortSignal;
  /** Lets a tool emit out-of-band telemetry. */
  log: (msg: string) => void;
  /** Per-request UI roundtrip surface (askChoice / navigate / notify). */
  ui: import("./ui-bridge").UiBridge;
  /**
   * v0.1.299 — Auto-Triage-Modus. Wenn true, sind ask_user_choice und
   * ask_user_text deaktiviert (kein User im Chat). Tools die normal
   * via ask_user_* einen Confirm holen würden, müssen in dem Modus
   * entweder selbst entscheiden ODER hart fehlerwerfen statt zu
   * blocken.
   */
  autonomousMode?: boolean;
  /** W2 — Konversation des Aufrufs (fuer workflow_from_conversation). */
  conversationId?: string;
  /**
   * Letzte Nachricht des Nutzers in dieser Konversation (ohne Notizen des
   * Aufgaben-Waechters). company_search liest daraus eine genannte Website
   * (PM-2026-0059), falls das Modell sie nicht mitgibt.
   */
  nutzerText?: string;
}

/**
 * In-memory orchestrator slot. One per active conversation. 8.a stores the
 * full message log here; 8.d will swap this for a markdown-on-disk store.
 */
export interface Conversation {
  id: string;
  messages: AgentMessage[];
  /**
   * Lazy-Tool-Loading (v0.1.240):
   *
   * Conversations start with only a tiny always-on core of tools
   * (tool_search, tool_load, skill_search/get, ask_user_*). Anything
   * else the agent needs has to be discovered via `tool_search` and
   * pulled in via `tool_load`. Those tool-names accumulate in this
   * set and stay loaded for the rest of the conversation — saves
   * the agent from re-searching for the same tools mid-flow.
   *
   * Skills automatically add their `allowed-tools` here on
   * activation, so a skill that promises to update Notion has the
   * Notion tools available without a separate tool_load round-trip.
   */
  loadedToolNames?: Set<string>;
  /**
   * v0.1.299 — Auto-Triage-Modus.
   *
   * Wird gesetzt wenn die Conversation NICHT vom User per Chat-Eingabe,
   * sondern vom MailAgentBridge bei einer eingehenden trusted Mail
   * gestartet wurde. Effekte:
   *   - ask_user_choice / ask_user_text werfen sofort, statt zu blocken
   *     (kein User da, der antworten könnte)
   *   - System-Prompt-Block mit Hinweis "handle direkt, kein zurückfragen"
   *   - UI zeigt 🤖 Auto-Badge in der Sidebar
   */
  autonomousMode?: boolean;
  /**
   * v0.1.299 — bei autonomousMode=true: Pointer auf die Quell-Mail
   * (Message-ID in PGlite mail_messages). Wird für UI-Backlink + Per-
   * Thread-Reply-Counter benutzt.
   */
  sourceMailId?: string;
  /**
   * v0.1.459 — T6: Rückfragen-Kanal für autonome Konversationen aus
   * einem verifizierten Zweiweg-Kanal (Telegram). Wenn gesetzt, werden
   * ask_user_choice/ask_user_text dorthin delegiert statt zu werfen.
   */
  remoteAsk?: import("./ui-bridge").RemoteAskHandler;
  /**
   * MCP-Relais (docs/PLAN_AVA_CLOUD.md §11.3): Konversation kommt von Claude/
   * ChatGPT über ava_fragen. Die Vollmacht-Stufe ist dann fest „none“, egal
   * was am Eingabefeld der App eingestellt ist; jede Freigabe geht an den
   * Menschen hinter dem aufrufenden Agenten.
   */
  ohneVollmacht?: boolean;
}

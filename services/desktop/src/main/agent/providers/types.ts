import type { AgentMessage, LlmProviderKind, LlmZugang } from "../../../shared/types";
import type { OllamaToolSpec } from "../types";

// LlmProvider abstraction.
//
// Originally introduced in 8.j to seam Ollama vs. OpenAI. In 8.k1 the
// implementation moved behind Vercel AI SDK (via `@ava/ai-provider`),
// so a single `AiSdkProvider` now satisfies this interface for all five
// supported kinds. The interface itself stayed stable on purpose — the
// orchestrator's ReAct loop is identical regardless of vendor.
//
// Frame shape: each yielded `LlmStreamFrame` is a *delta*. Tool calls
// arrive whole on the final frame (we coalesce streamed argument
// fragments inside the adapter so the orchestrator never sees partials).

export type { LlmProviderKind };

export interface LlmStreamRequest {
  messages: AgentMessage[];
  tools?: OllamaToolSpec[];
  signal: AbortSignal;
  /** v0.1.442 — Modell fuer DIESEN Request statt des konfigurierten
   *  Chat-Modells (z. B. das guenstige Producer-Modell fuer
   *  Hintergrund-Jobs im Desktop-Main wie den Discovery-Profiler).
   *  Provider-Kind bleibt unveraendert — nur die Modell-ID wechselt. */
  modelOverride?: string;
  /** O6b — Kanal fuer das Organisations-Limit: "chat" (Hauptmodell im
   *  Chat, Default) oder "background" (Hintergrund-Jobs im Hauptprozess wie
   *  Discovery, Link-Monitor, Radar). Geht als Header x-ava-llm-channel an
   *  den Stellvertreter-Proxy; nur dort relevant. */
  channel?: "chat" | "background" | "vorschlaege";
  /** Wer den Aufruf ausloest (z. B. "radar", "mini-profile", "herzschlag").
   *  Geht als Header x-ava-llm-quelle an den Proxy und steht dort im
   *  Verbrauch; so sieht man, welche Funktion die Kosten verursacht. */
  quelle?: string;
  /** Vom Nutzer angestossen (Chat-Werkzeug, ICP-Assistent): darf auch im
   *  Worker-Modus laufen. Hintergrundaufrufe ohne dieses Merkmal werden im
   *  Worker-Modus vor dem Netz abgewiesen. */
  interaktiv?: boolean;
}

export interface LlmStreamToolCall {
  id?: string;
  function: {
    name: string;
    arguments: Record<string, unknown> | string;
  };
}

/**
 * v0.1.210 — Token-Usage-Snapshot eines fertigen LLM-Turns.
 *
 * Vom Provider auf der `done`-Frame emittiert. Orchestrator harvested
 * den Wert und schreibt ihn in den UsageStore (Settings → Verbrauch).
 *
 * Alle Felder optional, weil unterschiedliche Provider unterschiedlich
 * viel preisgeben:
 *   - Anthropic: alle Felder + Cache-Splits via Provider-Metadata
 *   - OpenAI: input/output, kein Cache-Split
 *   - Google: input/output
 *   - Mistral: input/output
 *   - Ollama: meist nur output, je nach Build
 *
 * `quotaSnapshot` ist der provider-agnostische Rate-Limit-/Quota-Header-
 * Schnappschuss. Anthropic-`anthropic-ratelimit-*`, OpenAI-`x-ratelimit-*`
 * usw. landen alle hier rein.
 */
export interface LlmUsageSnapshot {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  quotaSnapshot?: {
    inputTokensRemaining?: number;
    outputTokensRemaining?: number;
    requestsRemaining?: number;
    resetAt?: string;
    raw?: Record<string, string>;
  };
}

export interface LlmStreamFrame {
  contentDelta?: string;
  toolCalls?: LlmStreamToolCall[];
  done: boolean;
  errorMessage?: string;
  /** v0.1.210 — gesetzt auf dem terminalen Frame (done=true), falls
   *  der Provider Usage-Daten zurückgeliefert hat. */
  usage?: LlmUsageSnapshot;
}

/**
 * What the orchestrator and renderer need to know about the active
 * provider. Mirrors `AgentStatus` partially — the orchestrator merges
 * this into its own status snapshot.
 */
export interface LlmProviderStatus {
  kind: LlmProviderKind;
  /** Tag/model name passed to the provider (e.g. "llama3.2:3b", "gpt-4o-mini"). */
  model: string | null;
  /** True iff a `streamChat` call would start without throwing. */
  ready: boolean;
  /** Surfaces config errors (missing key, ollama down, …). */
  errorMessage: string | null;
  /**
   * Ueber welchen Zugang der naechste Aufruf laeuft. Nur der Manager setzt das (er kennt
   * Abo, Schluessel und Organisation); der einzelne Anbieter laesst es weg.
   */
  zugang?: LlmZugang;
  /**
   * Modell, mit dem tatsaechlich gerechnet wird, wenn es vom eingestellten abweicht: beim
   * ChatGPT-Abo das dort gewaehlte Modell. `model` bleibt das Modell des Anbieters.
   */
  wirksamesModell?: string | null;
  /** Anzeigename dazu, wie ihn OpenAI fuer das Konto liefert. */
  wirksamesModellName?: string | null;
  /** ChatGPT-Abo pausiert, weil das Kontingent erschoepft ist: Zeitpunkt des naechsten Versuchs (ISO). */
  aboPausiertBis?: string | null;
}

export type { LlmZugang };

export interface LlmProvider {
  readonly kind: LlmProviderKind;
  /** Snapshot — must be cheap, no I/O. */
  getStatus(): LlmProviderStatus;
  /** Subscribe to status transitions. Used by orchestrator → renderer fan-out. */
  onStatusChanged(listener: (s: LlmProviderStatus) => void): () => void;
  /**
   * Async-iterable streaming chat. The orchestrator drives the ReAct loop
   * over this generator — implementations MUST yield `done:true` exactly
   * once before returning.
   */
  streamChat(req: LlmStreamRequest): AsyncGenerator<LlmStreamFrame, void, void>;
  /** Optional teardown hook. */
  dispose?(): void;
}

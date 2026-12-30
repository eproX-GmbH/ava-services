// Model catalog (Phase 8.k).
//
// Single source of truth for "what models can the user pick in the
// Desktop-App provider picker, and what can each one do?"
//
// Why a hand-curated catalog vs. live API queries:
//   - Anthropic exposes no `/v1/models` endpoint at all.
//   - OpenAI's `/v1/models` returns a flat list with no capability metadata
//     (chat-vs-embed, tool support, vision, …) — we'd still need a
//     local mapping table.
//   - Google has `/v1beta/models` with capabilities, but model versioning
//     is messy (gemini-2.5-pro vs -pro-latest vs -pro-002 …).
//   - Ollama's `/api/tags` only lists what's *locally pulled*; the
//     registry has no JSON API.
//
// So: this file is the spine. Provider-side `listInstalled()` calls
// (live API) augment it at runtime with locally-pulled Ollama models or
// newly-released OpenAI ids the user might be ahead of us on. Anything
// the agent needs to *know about* (tool capability, context window,
// embedding-vs-chat) lives here.
//
// Update cadence: review once per quarter, or when a vendor ships a
// model that meaningfully changes the price/perf curve. A follow-up
// (Phase 8.k8) will move this catalog to a fly.io-managed Postgres
// table so all users see the same options without an app redeploy.
//
// IMPORTANT — embeddings are NOT user-switchable. Embeddings written
// by one user are queried by another (RAG, profile similarity in the
// evaluation service), so flipping the embedder per-user would shatter
// vector compatibility. The embed entries below exist only as
// reference/documentation for backend services; the desktop UI never
// renders them. Global default: `embeddinggemma` (local, no external
// dependency, dimensions match what's already on disk).

import type { LLMProvider, EmbedProvider } from "./index";

/** Provider taxonomy used by the catalog. Mistral added in 8.k. */
export type CatalogProvider = LLMProvider | "mistral";

/** Role a model fills. Drives which dropdown the entry appears in. */
export type ModelRole = "llm" | "embed";

export interface ModelCapabilities {
  /** True iff the model honours `tools[]` in chat completions. */
  tools: boolean;
  /** True iff the model accepts image inputs. */
  vision: boolean;
  /**
   * Approximate input context window (tokens). Used to warn when a long
   * conversation is about to overflow. Approximate — vendors update
   * silently and we don't repath every bump.
   */
  contextWindow: number;
  /**
   * For embedding models: vector dimensions. Used for sanity-checks when
   * comparing embeddings across providers. Omit on chat models.
   */
  embeddingDimensions?: number;
}

/**
 * Quality tier — drives the multi-tenant persist-bus's "should this
 * write overwrite the existing data?" decision. Higher = better.
 *
 *   4 = "S" — premium / frontier reasoning
 *   3 = "A" — high (last-gen flagships, strong defaults, large local)
 *   2 = "B" — mid (mini / haiku / flash variants, mid-size local)
 *   1 = "C" — small / local-default (≤4 B params, free-tier baseline)
 *
 * REQUIRED on every entry. CI fails if a new entry omits it. See
 * `/docs/MODEL_TIERS.md` for the full rubric + current
 * classifications. When you add a model, also update that doc.
 *
 * Embedding models still need a tier — set it from the chat model
 * the embedding pairs with. Embeddings don't go through the
 * persist-bus, so the value is informational only, but keeping
 * every entry typed avoids special-cases in the comparison helper.
 */
export type ModelTier = 1 | 2 | 3 | 4;

export interface CatalogEntry {
  provider: CatalogProvider;
  /** Tag/id passed to the AI SDK factory (e.g. "gpt-4o-mini", "llama3.2:3b"). */
  id: string;
  /** Human label rendered in the picker. */
  label: string;
  role: ModelRole;
  capabilities: ModelCapabilities;
  /**
   * Approximate cost class for the agent UI. We deliberately don't
   * publish $/token — vendors change pricing too often. The buckets are
   * stable enough to be useful in a dropdown.
   *  - free   — runs locally (Ollama)
   *  - cheap  — small / fast hosted models
   *  - mid    — flagship "default" hosted models
   *  - high   — large / reasoning / research-tier models
   */
  costClass: "free" | "cheap" | "mid" | "high";
  /**
   * Quality tier for tier-aware persist. See ModelTier above and
   * docs/MODEL_TIERS.md. Required on every entry — TypeScript will reject
   * a new model that omits it.
   */
  tier: ModelTier;
  /** True iff this is the recommended default for the provider+role. */
  recommended?: boolean;
  /** Approximate on-disk size for Ollama models (bytes). UX hint only. */
  approxBytes?: number;
}

// ---- Ollama (local) --------------------------------------------------------
//
// v0.1.219 — Lineup neu kuratiert. Wir bieten 6 lokale Modelle in
// drei klar gestaffelten Klassen an. Alte Mini-Modelle (qwen2.5:3b,
// llama3.2:3b, gemma4:e2b, gemma3:4b) sind raus — Tester-Feedback
// auf einem M4 Max ergab: kleine Modelle (≤8B) machen bei AVAs
// Tool-Call-Häufigkeit zu viele Fehler (Halluzination der
// Speicher-Operationen, "<tool_call>"-Text statt echtem Call,
// unvollständige Antworten). Mistral Nemo 12B raus, weil dessen
// trainierte Output-Disziplin (sehr knapp) zu unserem Chat-Format
// (ausführliche Erklärungen für Endnutzer) nicht passt.
//
// Default-Empfehlung (`recommended: true`) ist bewusst ENTFERNT
// von allen lokalen Einträgen: das Onboarding zwingt zur aktiven
// Wahl, weil selbst die besseren lokalen Modelle qualitativ unter
// Cloud-Optionen liegen. Wer trotzdem lokal will, weiß was er tut
// und braucht das Wissen über RAM-Anforderungen.
//
// Hardware-Staffelung:
//   - Qwen 3 8B (~5.2 GB) — Einstieg ab 16 GB RAM
//   - Gemma 4 E4B (~9.6 GB) — 16-24 GB RAM, multimodal + OCR
//   - Qwen 3 14B (~9.3 GB) — 16+ GB RAM, stärker bei komplexen Recherchen
//   - Gemma 4 26B MoE (~18 GB) — 24+ GB unified memory
//   - Qwen 3 30B-A3B MoE (~19 GB) — Sweet Spot für M-Series ≥32 GB,
//     dank 3.3 B aktiver Parameter schnell trotz Gesamtgröße
//   - Llama 3.3 70B (~42 GB Q4_K_M) — Workstation-Klasse ≥48 GB RAM

const OLLAMA_LLM: CatalogEntry[] = [
  {
    provider: "ollama",
    id: "qwen3:8b",
    label: "Qwen 3 8B (lokal, ab 16 GB RAM)",
    role: "llm",
    capabilities: { tools: true, vision: false, contextWindow: 40_000 },
    costClass: "free",
    tier: 2,
    approxBytes: 5_200_000_000,
  },
  {
    provider: "ollama",
    id: "gemma4:e2b",
    label: "Gemma 4 E2B (lokal, ab 8 GB RAM, multimodal, kompakt)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 128_000 },
    costClass: "free",
    tier: 1,
    approxBytes: 7_200_000_000,
  },
  {
    provider: "ollama",
    id: "gemma4:e4b",
    label: "Gemma 4 E4B (lokal, 16-24 GB RAM, multimodal + OCR)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 128_000 },
    costClass: "free",
    tier: 2,
    approxBytes: 9_600_000_000,
  },
  {
    provider: "ollama",
    id: "qwen3:14b",
    label: "Qwen 3 14B (lokal, 16+ GB RAM — stark bei komplexen Recherchen)",
    role: "llm",
    capabilities: { tools: true, vision: false, contextWindow: 40_000 },
    costClass: "free",
    tier: 3,
    approxBytes: 9_300_000_000,
  },
  {
    provider: "ollama",
    id: "gemma4:12b",
    label: "Gemma 4 12B (lokal, 16+ GB RAM, multimodal, 256K)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 256_000 },
    costClass: "free",
    tier: 3,
    approxBytes: 8_100_000_000,
  },
  {
    provider: "ollama",
    id: "gemma4:26b",
    label: "Gemma 4 26B MoE (lokal, ≥24 GB unified memory)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 256_000 },
    costClass: "free",
    tier: 3,
    approxBytes: 18_000_000_000,
  },
  {
    provider: "ollama",
    id: "gemma4:31b",
    label: "Gemma 4 31B (lokal, Workstation ≥32 GB, multimodal)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 256_000 },
    costClass: "free",
    tier: 4,
    approxBytes: 20_000_000_000,
  },
  {
    provider: "ollama",
    id: "qwen3:30b",
    label: "Qwen 3 30B-A3B MoE (lokal, Sweet Spot M-Series ≥32 GB)",
    role: "llm",
    // Qwen3-30B-A3B-Instruct: 30.5B total, 3.3B aktiv (MoE), 256K
    // natives Context-Window, native tool-calling.
    capabilities: { tools: true, vision: false, contextWindow: 256_000 },
    costClass: "free",
    tier: 3,
    approxBytes: 19_000_000_000,
  },
  {
    provider: "ollama",
    id: "llama3.3:70b",
    label: "Llama 3.3 70B (lokal, Workstation ≥48 GB RAM)",
    role: "llm",
    capabilities: { tools: true, vision: false, contextWindow: 128_000 },
    costClass: "free",
    tier: 4,
    approxBytes: 42_000_000_000,
  },
];

const OLLAMA_EMBED: CatalogEntry[] = [
  {
    provider: "ollama",
    id: "embeddinggemma",
    label: "embedding-gemma (local, default)",
    role: "embed",
    capabilities: {
      tools: false,
      vision: false,
      contextWindow: 8_192,
      embeddingDimensions: 768,
    },
    costClass: "free",
    tier: 1,
    recommended: true,
    approxBytes: 600_000_000,
  },
  {
    provider: "ollama",
    id: "nomic-embed-text",
    label: "Nomic Embed Text (local)",
    role: "embed",
    capabilities: {
      tools: false,
      vision: false,
      contextWindow: 8_192,
      embeddingDimensions: 768,
    },
    costClass: "free",
    tier: 1,
    approxBytes: 280_000_000,
  },
];

// ---- OpenAI ----------------------------------------------------------------

const OPENAI_LLM: CatalogEntry[] = [
  // GPT-5 family — current generation as of May 2026. We keep
  // `gpt-5.4-mini` as the default recommendation: it follows multi-step
  // tool plans more reliably than 4o-mini and stays cheap. Step up to
  // gpt-5.4 for tricky agent turns, gpt-5.5 / 5.5-pro for analyst-grade
  // reasoning. The 5.5 line is OpenAI's current frontier.
  // GPT-5.6 (GA 2026-07-09) — aktuelle Frontier-Generation, 1,05 M
  // Kontext ueber alle drei Stufen. Sol = Flaggschiff, Terra = Mittel-
  // klasse, Luna = Budget. Preisstand geklaert (2026-09-01): Luna kostet
  // seit dem 30.07.2026 0,20 $ / 1,20 $ je 1 M (Cache-Read 0,02 $) — die
  // 1 $ / 6 $ aus manchen Quellen sind der Einfuehrungspreis vor der
  // 80-%-Senkung. Luna ist damit input-gleich zu gpt-5.4-nano, aber eine
  // Generation neuer und mit 1,05 M statt 400 k Kontext. Tier 2 (wie die
  // mini-Stufen) bleibt: der Preis sagt nichts ueber die Qualitaet, und
  // beim Tier-Gate ist Untertreiben die sichere Richtung.
  // GPT-6 (Stand 2026-09-25, developers.openai.com/api/docs/models):
  // Astra = Flaggschiff (10 $ / 50 $ je 1 M), Sol = Mittelklasse fuer
  // agentische Ablaeufe (2 $ / 10 $), Luna = Budget fuer Massenaufgaben
  // (0,10 $ / 0,50 $). Luna ist die neue Empfehlung: eine Generation
  // neuer als 5.6 Luna und guenstiger als 5.4 mini, das bisher empfohlen
  // war. Kontextfenster 1,05 M (922 k Eingabe, 128 k Ausgabe) laut
  // Modellseite von GPT-6.1 Sol; fuer die Reihe uebernommen.
  // Rundumschlag 2026-10-07: GPT-6.1 Sol neu (2 $ / 10 $, gecacht 0,10 $),
  // "nahe an Astra fuer komplexe Arbeit zum Sol-Preis"; gpt-6-sol bleibt
  // aufrufbar. Empfehlung bleibt gpt-6-luna.
  // Rundumschlag 2026-12-04 (developers.openai.com/api/docs/models, /pricing,
  // /deprecations): GPT-6.2 Astra (8 $ / 40 $) und GPT-6.2 Sol (2 $ / 10 $)
  // seit 2026-11-17, GPT-6.1 Terra (1 $ / 5 $) seit 2026-10-26; Kontext
  // 1,05 M (922 k Eingabe, 128 k Ausgabe) jetzt je Modellseite bestaetigt.
  // Werkzeuge laufen bei 6.2 und Terra nur ueber die Responses-API.
  // Entfernt, weil abgeschaltet: gpt-4.1-nano, o3-mini, o4-mini (2026-10-23),
  // gpt-5 / -mini / -nano / -pro und o3 (2026-12-11). "laeuft aus" im Label:
  // gpt-4o, gpt-4o-mini, gpt-4.1, gpt-4.1-mini (datierte Fassungen enden
  // 2027-01-14), gpt-5.4-nano (2027-04-01).
  // Rundumschlag 2026-12-30 (/models/gpt-6.3-astra, /changelog, /deprecations):
  // GPT-6.3 Astra (seit 2026-12-11, Preis wie 6.2: 8 $ / 40 $, ab 272 k
  // Eingabe 16 $ / 60 $) ist das Flaggschiff. Weitere 6.3-Stufen gibt es nicht.
  // gpt-4o, gpt-4o-mini, gpt-4.1, gpt-4.1-mini enden samt undatierter Namen am
  // 2027-01-14; das Datum steht jetzt im Label.
  {
    provider: "openai",
    id: "gpt-6.3-astra",
    label: "GPT-6.3 Astra (frontier, neu)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-6.2-astra",
    label: "GPT-6.2 Astra",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-6.2-sol",
    label: "GPT-6.2 Sol",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-6-sol",
    label: "GPT-6 Sol",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "cheap",
    tier: 3,
    // Mittelstufe zwischen Sol und Luna; vorsichtig auf A eingestuft (Rubrik: im Zweifel eine Stufe tiefer).
  },
  {
    provider: "openai",
    id: "gpt-6-luna",
    label: "GPT-6 Luna (günstig)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "cheap",
    tier: 3,
    recommended: true,
  },
  {
    provider: "openai",
    id: "gpt-5.6-sol",
    label: "GPT-5.6 Sol",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-5.6-terra",
    label: "GPT-5.6 Terra",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-5.6-luna",
    label: "GPT-5.6 Luna (günstig)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "cheap",
    // 2026-09-16 (Operator): auf Tier 3 hochgestuft. Luna ist die Budget-
    // Stufe der aktuellen Frontier-Generation und liest gescannte
    // Gesellschafterlisten zuverlaessig genug fuer das Verflechtungen-Gate
    // (Mindeststufe A). Die aelteren mini-Stufen bleiben bei 2.
    tier: 3,
  },
  {
    provider: "openai",
    id: "gpt-5.5-pro",
    label: "GPT-5.5 Pro",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-5.5",
    label: "GPT-5.5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_050_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-5.4-pro",
    label: "GPT-5.4 Pro",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-5.4",
    label: "GPT-5.4",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "openai",
    id: "gpt-5.4-mini",
    label: "GPT-5.4 mini",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 400_000 },
    costClass: "cheap",
    tier: 2,
    // bis 2026-09-25 die Empfehlung; abgeloest durch gpt-6-luna.
  },
  {
    provider: "openai",
    id: "gpt-5.4-nano",
    label: "GPT-5.4 nano (endet 01.04.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 400_000 },
    costClass: "cheap",
    tier: 1,
  },
  // GPT-4 family — kept for users with prior keys/quotas pinned to it.
  {
    provider: "openai",
    id: "gpt-4.1",
    label: "GPT-4.1 (endet 14.01.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 3,
  },
  {
    provider: "openai",
    id: "gpt-4.1-mini",
    label: "GPT-4.1 mini (endet 14.01.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "openai",
    id: "gpt-4o",
    label: "GPT-4o (endet 14.01.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 128_000 },
    costClass: "mid",
    tier: 3,
  },
  {
    provider: "openai",
    id: "gpt-4o-mini",
    label: "GPT-4o mini (endet 14.01.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 128_000 },
    costClass: "cheap",
    tier: 2,
  },
];

const OPENAI_EMBED: CatalogEntry[] = [
  {
    provider: "openai",
    id: "text-embedding-3-large",
    label: "text-embedding-3-large",
    role: "embed",
    capabilities: {
      tools: false,
      vision: false,
      contextWindow: 8_191,
      embeddingDimensions: 3072,
    },
    costClass: "mid",
    tier: 3,
    // NOT recommended — global embed default is `embeddinggemma`
    // (local) so all users share a vector space. See header note.
  },
  {
    provider: "openai",
    id: "text-embedding-3-small",
    label: "text-embedding-3-small",
    role: "embed",
    capabilities: {
      tools: false,
      vision: false,
      contextWindow: 8_191,
      embeddingDimensions: 1536,
    },
    costClass: "cheap",
    tier: 2,
  },
];

// ---- Anthropic -------------------------------------------------------------
//
// Anthropic doesn't ship an embedding model — Voyage AI is the canonical
// pairing but isn't in our @ai-sdk lineup. Anthropic appears in the LLM
// list only.

// Anthropic frontier as of May 2026: Opus 4.7 is the most capable
// generally-available model, with a step-change in agentic coding
// over Opus 4.6. Sonnet 4.6 stays our cost-balanced default
// (`recommended`) because Opus pricing is 5x Sonnet ($5/$25 vs $3/$15
// per MTok) and Sonnet covers most agentic workloads here. Users on
// research-grade tasks switch to Opus 4.7 explicitly.
//
// Context windows: 4.6+ models ship with a 1M-token window
// (previously 200k on Sonnet 4.5 / Opus 4.5). Haiku 4.5 stays at 200k.
//
// Order = display order in the picker. Current models first, then
// the legacy ladder (still callable; some users have keys pinned).
const ANTHROPIC_LLM: CatalogEntry[] = [
  // Claude-5-Generation (2026). Fable 5 und Opus 5 teilen das Modell;
  // Fable ist die allgemein verfuegbare Variante mit zusaetzlichen
  // Sicherheitsmassnahmen fuer Dual-Use-Faehigkeiten.
  // Stand 2026-09-25: Fable 5.1 ist das faehigste allgemein verfuegbare
  // Modell (10 $ / 50 $), Opus 5.5 der neue Opus zum niedrigeren Preis
  // (4 $ / 20 $; Denken laesst sich nicht abschalten, erzwungene
  // Werkzeugwahl gibt 400), Opus 4.8 die letzte 4er-Stufe.
  // Rundumschlag 2026-10-07: Sonnet 5.5 (erschienen 2026-09-28, 2 $ / 10 $,
  // 1 M Kontext) loest Sonnet 5 als Empfehlung ab. Wie Opus 5.5: erzwungene
  // Werkzeugwahl gibt 400, Text zwischen Werkzeugaufrufen kommt als
  // thinking-Block, temperature/top_p nicht setzbar. Anthropic empfiehlt
  // Opus 5.5 als Standard; wir bleiben beim Sonnet-Preis als Standard.
  // Rundumschlag 2026-12-04 (platform.claude.com, models/overview und
  // model-deprecations): Fable 5.2 (8 $ / 40 $, loest 5.1 als staerkstes
  // Modell ab) und Haiku 5.5 (0,10 $ / 0,50 $ bis 100 k Prompt, darueber
  // 0,50 $ / 2,50 $; 1 M Kontext) neu. Entfernt, weil abgeschaltet:
  // claude-sonnet-4-5 (2026-11-30), claude-opus-4-1 (2026-08-05).
  // claude-opus-4-5 endet am 2027-01-22. Fable 5.2 prueft bei jedem Konto,
  // ob zurueckgespielte thinking-Bloecke zum Verlauf passen; der Desktop-
  // Agent spielt keine thinking-Bloecke zurueck, das greift hier nicht.
  // Rundumschlag 2026-12-30: Opus 5.6 und Sonnet 5.6 (seit 2026-12-21) zum
  // Preis der 5.5er (4 $ / 20 $ und 2 $ / 10 $). Sonnet 5.6 ist die neue
  // Empfehlung. Beide: Denken immer an, erzwungene Werkzeugwahl, temperature
  // und Prefill geben 400. Das regelt @ai-sdk/anthropic ab 2.0.118; aeltere
  // Fassungen kennen die Claude-5-Reihe nicht (4.096 Ausgabe-Token, erzwungene
  // Werkzeugwahl bei strukturierten Antworten) → Paket nicht zuruecksetzen.
  // Opus 5.6 verlangt 30 Tage Datenspeicherung bei Anthropic: Konten mit
  // Zero Data Retention bekommen 400 und nehmen Opus 5.5.
  {
    provider: "anthropic",
    id: "claude-fable-5-2",
    label: "Claude Fable 5.2 (frontier)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-fable-5-1",
    label: "Claude Fable 5.1",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-opus-5-6",
    label: "Claude Opus 5.6 (neu)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-fable-5",
    label: "Claude Fable 5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-opus-5",
    label: "Claude Opus 5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-5-6",
    label: "Claude Sonnet 5.6 (neu)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
    recommended: true,
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
    // bis 2026-12-30 die Empfehlung; abgeloest durch claude-sonnet-5-6.
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
    // bis 2026-10-07 die Empfehlung; abgeloest durch claude-sonnet-5-5.
  },
  {
    provider: "anthropic",
    id: "claude-opus-4-8",
    label: "Claude Opus 4.8",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-opus-4-7",
    label: "Claude Opus 4.7",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 3,
  },
  {
    provider: "anthropic",
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5 (günstig)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "anthropic",
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 200_000 },
    costClass: "cheap",
    tier: 2,
  },
  // Legacy frontier — still listed by Anthropic, still callable.
  // Keep them so users with provisioned-throughput pinning don't lose
  // their model when we ship a release.
  {
    provider: "anthropic",
    id: "claude-opus-4-6",
    label: "Claude Opus 4.6 (legacy)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "anthropic",
    id: "claude-opus-4-5",
    label: "Claude Opus 4.5 (endet 22.01.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 200_000 },
    costClass: "high",
    tier: 4,
  },
];

// ---- Google Gemini ---------------------------------------------------------

// Gemini 3.x is Google's current frontier (May 2026). Pro variants
// are still preview-tagged in the API — we ship them as selectable
// but DO NOT recommend a preview model as the default. 2.5 Pro stays
// `recommended` because it's the stable flagship with the highest
// real-world reliability for German extraction tasks. Users who want
// the bleeding-edge can flip to a 3.x preview from the picker.
const GOOGLE_LLM: CatalogEntry[] = [
  // Gemini 3.7 Flash (GA 2026-08-13): 1 M Kontext, multimodal,
  // Function Calling. Achtung: einen 3.5/3.7 **Pro** gibt es NICHT —
  // die hoechste Pro-Stufe bleibt 3.1 Pro.
  // Stand 2026-09-25 (ai.google.dev/gemini-api/docs/models): 3.8 Flash ist
  // das staerkste Flash-Modell (0,75 $ / 3,75 $ bis Ende 2026, danach
  // doppelt) und die neue Empfehlung — die 2.5-Reihe ist fuer neue Projekte
  // nicht mehr freigeschaltet. 3.5 Flash ist teurer als 3.6/3.7/3.8, weil
  // die Aktionspreise nur fuer die neueren gelten.
  // Rundumschlag 2026-12-04 (aistudio.google.com/docs/models, /pricing,
  // /deprecations): Gemini 4 neu — Carbon (Flaggschiff, 4 $ / 20 $), Neon
  // (schneller, 3 $ / 15 $), Hydrogen (1,50 $ / 7,50 $, von Google fuer neue
  // Projekte empfohlen). Hydrogen ist die neue Empfehlung: 3.8 und 3.6 Flash
  // kosten ab 2027-01-01 das Doppelte (1,50 $ / 7,50 $), also dasselbe.
  // Gemini 4 Argon ist schon wieder abgekuendigt (ab 2026-12-15 Umleitung
  // auf Carbon) und wird nicht aufgenommen. Entfernt: gemini-2.0-flash
  // (2026-06-01 abgeschaltet), gemini-3-pro-preview (2026-03-09),
  // gemini-2.5-pro und gemini-2.5-flash (2026-12-01, Umleitung auf 3.8 Flash
  // bzw. 3.5 Flash-Lite), gemini-3.5-flash (Umleitung auf 3.6 Flash),
  // gemini-3.7-flash (steht weder in der Modell- noch in der Preisliste).
  // Rundumschlag 2026-12-30: Gemini Helium (seit 2026-12-18, Kennung ohne „4“)
  // ist der Nachfolger von Hydrogen zum selben Preis (1,50 $ / 7,50 $) und
  // Googles Empfehlung fuer den Alltag. 3.8 und 3.6 Flash kosten ab
  // 2027-01-01 dasselbe; beide Preistabellen sind darauf angehoben.
  {
    provider: "google",
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon (frontier)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
  },
  {
    provider: "google",
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 3,
    // vorsichtig auf A eingestuft, bis ein Vergleich mit Carbon vorliegt.
  },
  {
    provider: "google",
    id: "gemini-helium",
    label: "Gemini Helium (neu)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_048_576 },
    costClass: "cheap",
    tier: 3,
    recommended: true,
  },
  {
    provider: "google",
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 3,
    // bis 2026-12-30 die Empfehlung; abgeloest durch gemini-helium.
  },
  {
    provider: "google",
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 3,
    // bis 2026-12-04 die Empfehlung; abgeloest durch gemini-4-hydrogen.
  },
  {
    provider: "google",
    id: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 3,
  },
  {
    provider: "google",
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "google",
    id: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro (preview, frontier)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "high",
    tier: 4,
  },
  {
    provider: "google",
    id: "gemini-3-flash-preview",
    label: "Gemini 3 Flash (preview)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 3,
  },
  {
    provider: "google",
    id: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash-Lite",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "google",
    id: "gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash-Lite",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
];

const GOOGLE_EMBED: CatalogEntry[] = [
  {
    provider: "google",
    // text-embedding-004 ist seit 2026-01-14 abgeschaltet.
    id: "gemini-embedding-001",
    label: "gemini-embedding-001",
    role: "embed",
    capabilities: {
      tools: false,
      vision: false,
      contextWindow: 2_048,
      embeddingDimensions: 3072,
    },
    costClass: "cheap",
    tier: 2,
    // NOT recommended — see header note on global embed lock-in.
  },
];

// ---- Mistral ---------------------------------------------------------------

// Mistral 2026 generation: Large 4 (v26.10, Oktober 2026) ist das neue
// offene Flaggschiff hinter dem Alias mistral-large-latest (Large 3
// bleibt als mistral-large-2512 aufrufbar); Medium 3.5 is the frontier multimodal
// optimized for agentic + coding; Small 4 is a hybrid instruct +
// reasoning model. All three got native vision in this generation
// (previously only Pixtral). Context windows expanded to 262k.
// Rundumschlag 2026-12-04 (docs.mistral.ai): Large 4 hat 1 M Kontext und
// kostet 0,70 $ / 2,10 $; Medium 3.5 ist seit 2026-10-31 abgekuendigt (Ende
// 2027-04-30, Nachfolger Large 4). Entfernt: pixtral-large-latest (Ende
// 2026-05-31), devstral-medium-latest (2026-07-31), codestral-latest
// (2026-12-31, kein Nachfolger genannt).
// 2026-12-30: Mistral 5 Flash und 5 Nano gibt es seit 2026-12-17 nur als
// Public Preview: kein Widerspruch gegen Datensammlung, keine Garantie auf die
// Endfassung. AVA verarbeitet Personendaten, deshalb erst mit der
// allgemeinen Freigabe aufnehmen (die Preise stehen schon in pricing.ts).
const MISTRAL_LLM: CatalogEntry[] = [
  {
    provider: "mistral",
    id: "mistral-large-latest",
    label: "Mistral Large 4",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 3,
    recommended: true,
  },
  {
    provider: "mistral",
    id: "mistral-medium-latest",
    label: "Mistral Medium 3.5 (endet 30.04.2027)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 262_000 },
    costClass: "mid",
    tier: 3,
  },
  {
    provider: "mistral",
    id: "mistral-small-latest",
    label: "Mistral Small 4",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 262_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "mistral",
    id: "ministral-14b-latest",
    label: "Ministral 3 14B",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 262_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "mistral",
    id: "ministral-8b-latest",
    label: "Ministral 3 8B",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 262_000 },
    costClass: "cheap",
    tier: 1,
  },
  {
    provider: "mistral",
    id: "ministral-3b-latest",
    label: "Ministral 3 3B",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 262_000 },
    costClass: "cheap",
    tier: 1,
  },
];

// ---- Aggregate -------------------------------------------------------------

/** Full catalog. Order = display order in pickers. */
// v0.1.503 — DeepSeek, xAI (Grok) und Qwen. Alle drei sprechen die
// OpenAI-Chat-Completions-API; die Anbindung laeuft ueber den
// vorhandenen openai-Client mit eigener baseURL (siehe runtime.ts).
const DEEPSEEK_LLM: CatalogEntry[] = [
  {
    provider: "deepseek",
    id: "deepseek-v4-pro",
    label: "DeepSeek V4 Pro",
    role: "llm",
    capabilities: { tools: true, vision: false, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 3,
  },
  // 2026-12-04 (api-docs.deepseek.com): das Flash-Modell heisst jetzt
  // deepseek-flash (V4.1 Flash, versteht Bilder). Der alte Name
  // deepseek-v4-flash wird weiter angenommen und laeuft auf demselben
  // Modell; er bleibt im Katalog, damit bestehende Auswahlen ihre Stufe
  // behalten.
  {
    provider: "deepseek",
    id: "deepseek-flash",
    label: "DeepSeek V4.1 Flash (sehr günstig)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
    recommended: true,
  },
  {
    provider: "deepseek",
    id: "deepseek-v4-flash",
    label: "DeepSeek V4 Flash (alter Name)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
];

const XAI_LLM: CatalogEntry[] = [
  // 2026-12-04 (docs.x.ai → docs.grok.com/docs/models): Grok 4.7 neu,
  // gleicher Preis wie 4.6 (2 $ / 6 $, ab 200 k Prompt doppelt), 500 k
  // Kontext. Werkzeuge und Bilder wie 4.6 angenommen (Seite nennt es nicht).
  {
    provider: "xai",
    id: "grok-4.7",
    label: "Grok 4.7 (frontier)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 500_000 },
    costClass: "mid",
    tier: 4,
    recommended: true,
  },
  {
    provider: "xai",
    id: "grok-4.6",
    label: "Grok 4.6",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 500_000 },
    costClass: "mid",
    tier: 4,
    // bis 2026-12-04 die Empfehlung; abgeloest durch grok-4.7.
  },
  {
    provider: "xai",
    id: "grok-4.5",
    label: "Grok 4.5",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 500_000 },
    costClass: "mid",
    tier: 3,
  },
];

const QWEN_LLM: CatalogEntry[] = [
  // 2026-12-04 (alibabacloud.com/help/en/model-studio/models, /model-pricing):
  // Qwen4 Max neu (1,50 $ / 4,50 $, versteht Bilder); Kontext 1 M laut
  // Preisstufe "bis 1 M Token". Qwen3.8 Max bleibt gelistet (2 $ / 6 $).
  {
    provider: "qwen",
    id: "qwen4-max",
    label: "Qwen4 Max",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
    recommended: true,
  },
  {
    provider: "qwen",
    id: "qwen3.8-max",
    label: "Qwen3.8 Max",
    role: "llm",
    capabilities: { tools: true, vision: false, contextWindow: 1_000_000 },
    costClass: "mid",
    tier: 4,
    // bis 2026-12-04 die Empfehlung; abgeloest durch qwen4-max.
  },
  // 2026-12-30 (/vision, /qwen-function-calling, /model-pricing): Qwen3.7 Plus
  // (ausgewogen, 0,40 $ / 1,60 $) und Qwen4 35B (0,06 $ / 0,36 $) ergaenzt; beide
  // und Qwen3.8 Flash verstehen Bilder und Werkzeuge.
  {
    provider: "qwen",
    id: "qwen3.7-plus",
    label: "Qwen3.7 Plus (ausgewogen)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "qwen",
    id: "qwen3.8-flash",
    label: "Qwen3.8 Flash (günstig)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 2,
  },
  {
    provider: "qwen",
    id: "qwen4-35b-a3b",
    label: "Qwen4 35B (sehr günstig, neu)",
    role: "llm",
    capabilities: { tools: true, vision: true, contextWindow: 1_000_000 },
    costClass: "cheap",
    tier: 1,
    // vorsichtig auf C eingestuft, bis ein Vergleich vorliegt.
  },
];

export const CATALOG: readonly CatalogEntry[] = Object.freeze([
  ...OLLAMA_LLM,
  ...OLLAMA_EMBED,
  ...OPENAI_LLM,
  ...OPENAI_EMBED,
  ...ANTHROPIC_LLM,
  ...GOOGLE_LLM,
  ...GOOGLE_EMBED,
  ...MISTRAL_LLM,
  ...DEEPSEEK_LLM,
  ...XAI_LLM,
  ...QWEN_LLM,
]);

/** Convenience: filter the catalog by role and (optionally) provider. */
export function listCatalog(filter: {
  role: ModelRole;
  provider?: CatalogProvider;
  /** When true, drop entries without `tools: true`. Used by the agent picker. */
  toolsOnly?: boolean;
}): CatalogEntry[] {
  return CATALOG.filter((e) => {
    if (e.role !== filter.role) return false;
    if (filter.provider && e.provider !== filter.provider) return false;
    if (filter.toolsOnly && !e.capabilities.tools) return false;
    return true;
  });
}

/** Look up one entry by provider + id. Returns undefined on miss. */
export function findCatalogEntry(
  provider: CatalogProvider,
  id: string,
): CatalogEntry | undefined {
  return CATALOG.find((e) => e.provider === provider && e.id === id);
}

/**
 * Recommended default model for a provider+role pair. Falls back to the
 * first matching entry if no explicit `recommended: true` is set —
 * defensive against catalog edits that drop the flag.
 */
export function recommendedFor(
  provider: CatalogProvider,
  role: ModelRole,
): CatalogEntry | undefined {
  const candidates = CATALOG.filter(
    (e) => e.provider === provider && e.role === role,
  );
  return candidates.find((e) => e.recommended) ?? candidates[0];
}

// Backward-compat re-export. `EmbedProvider` doesn't currently include
// "mistral" (Mistral has no embedding endpoint we use), but consumers
// reading the catalog may still want to filter embed entries cleanly.
export type { LLMProvider, EmbedProvider };

// v0.1.210 — Modell-Preise für den Verbrauchs-Tab.
//
// Eine separate Datei (statt Inline in `catalog.ts`), weil:
//   - Preise ändern sich häufiger als die Capabilities.
//   - CI-Drift-Check kann diese Datei einzeln vergleichen.
//   - Ollama steht im Katalog mit `costClass: "free"` — hier braucht
//     es gar keinen Eintrag.
//
// **Disclaimer**: Die Preise sind Schätzungen (Stand 2026-12-30). Tatsächliche
// Abrechnung beim Anbieter kann abweichen (Volumen-Rabatte, Tier-spezifische
// Preise, neu eingeführte Caching-Pfade …). Im UI wird das mit einem
// Hinweistext klargestellt.
//
// Lookup-Strategie: per Provider+Modell-Id. Anthropics Modelle haben
// Datums-Suffixe (`claude-sonnet-4-5-20250929`); wir matchen per Prefix.

import type { CatalogProvider } from "./catalog";

/** USD pro 1 Million Tokens. Cache-Felder optional — die meisten
 *  Provider haben kein dediziertes Prompt-Caching-Pricing. */
export interface ModelPricing {
  /** Provider-Schlüssel im Katalog. */
  provider: CatalogProvider;
  /** Match-Präfix für den Modell-Identifier. Längster Präfix gewinnt
   *  (so überschreibt `claude-opus-4` den generischen `claude-` Eintrag). */
  modelIdPrefix: string;
  /** USD pro 1 Mio. Input-Tokens (Standard-Pfad). */
  inputPerMTok: number;
  /** USD pro 1 Mio. Output-Tokens. */
  outputPerMTok: number;
  /** USD pro 1 Mio. Cache-Read-Tokens (Anthropic Prompt-Caching).
   *  Optional — wenn nicht gesetzt, zählen Cache-Reads wie reguläre
   *  Input-Tokens. */
  cacheReadPerMTok?: number;
  /** USD pro 1 Mio. Cache-Write-Tokens (5-min ephemeral). Optional. */
  cacheWritePerMTok?: number;
}

// Hand-curated. Stand 2026-12-30. Quellen:
//   - https://www.anthropic.com/pricing
//   - https://openai.com/api/pricing/
//   - https://ai.google.dev/pricing
//   - https://mistral.ai/technology/#pricing
//
// Reihenfolge ist egal — die Lookup-Funktion sortiert nach Präfix-Länge.
export const PRICING: readonly ModelPricing[] = Object.freeze([
  // ---- Anthropic ----
  // Caching-Tarife sind 0.1x Input (read) bzw. 1.25x Input (write) für die
  // Sonnet/Haiku-Familie, 0.1x Input bzw. 1.25x Input für Opus — Quelle
  // siehe Anthropic-Pricing-Page.
  {
    provider: "anthropic",
    modelIdPrefix: "claude-opus-4",
    inputPerMTok: 15,
    outputPerMTok: 75,
    cacheReadPerMTok: 1.5,
    cacheWritePerMTok: 18.75,
  },
  {
    provider: "anthropic",
    modelIdPrefix: "claude-sonnet-4",
    inputPerMTok: 3,
    outputPerMTok: 15,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
  },
  {
    provider: "anthropic",
    modelIdPrefix: "claude-haiku-4",
    inputPerMTok: 1,
    outputPerMTok: 5,
    cacheReadPerMTok: 0.1,
    cacheWritePerMTok: 1.25,
  },
  {
    provider: "anthropic",
    modelIdPrefix: "claude-3-5-sonnet",
    inputPerMTok: 3,
    outputPerMTok: 15,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
  },
  {
    provider: "anthropic",
    modelIdPrefix: "claude-3-5-haiku",
    inputPerMTok: 0.8,
    outputPerMTok: 4,
    cacheReadPerMTok: 0.08,
    cacheWritePerMTok: 1,
  },

  // ---- OpenAI ----
  // OpenAI führt Prompt-Caching automatisch (kein separater
  // Schreib-Preis); Cache-Reads kosten 0.5x Input. Wir spiegeln das
  // als `cacheReadPerMTok` ohne Cache-Write.
  {
    provider: "openai",
    modelIdPrefix: "gpt-4o-mini",
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
    cacheReadPerMTok: 0.075,
  },
  {
    provider: "openai",
    modelIdPrefix: "gpt-4o",
    inputPerMTok: 2.5,
    outputPerMTok: 10,
    cacheReadPerMTok: 1.25,
  },
  {
    provider: "openai",
    modelIdPrefix: "gpt-5-mini",
    inputPerMTok: 0.25,
    outputPerMTok: 2,
    cacheReadPerMTok: 0.025,
  },
  {
    provider: "openai",
    modelIdPrefix: "gpt-5",
    inputPerMTok: 1.25,
    outputPerMTok: 10,
    cacheReadPerMTok: 0.125,
  },
  {
    provider: "openai",
    modelIdPrefix: "o4-mini",
    inputPerMTok: 1.1,
    outputPerMTok: 4.4,
    cacheReadPerMTok: 0.275,
  },

  // ---- Google ----
  // Google hat 2-Tier-Pricing (≤200k Tokens / >200k); wir nehmen den
  // unteren Tarif, weil der für interaktive Chat-Use-Cases relevant ist.
  // Caching: nur bei Gemini-2.5-Familie, separate Rate.
  {
    provider: "google",
    modelIdPrefix: "gemini-2.5-pro",
    inputPerMTok: 1.25,
    outputPerMTok: 10,
    cacheReadPerMTok: 0.31,
  },
  {
    provider: "google",
    modelIdPrefix: "gemini-2.5-flash",
    inputPerMTok: 0.3,
    outputPerMTok: 2.5,
    cacheReadPerMTok: 0.075,
  },
  {
    provider: "google",
    modelIdPrefix: "gemini-2.0-flash",
    inputPerMTok: 0.1,
    outputPerMTok: 0.4,
  },

  // ---- Mistral ----
  {
    provider: "mistral",
    // Large 4 (mistral-large-latest / mistral-large-4-0), Stand 2026-12-04.
    modelIdPrefix: "mistral-large",
    inputPerMTok: 0.7,
    outputPerMTok: 2.1,
    cacheReadPerMTok: 0.07,
  },
  {
    provider: "mistral",
    modelIdPrefix: "mistral-medium",
    inputPerMTok: 1.5,
    outputPerMTok: 7.5,
  },
  {
    provider: "mistral",
    modelIdPrefix: "mistral-small",
    inputPerMTok: 0.15,
    outputPerMTok: 0.6,
  },
  // ---- Nachtrag 2026-09-25 (Listenpreise der Anbieter, Stand September 2026)
  { provider: "openai", modelIdPrefix: "gpt-6-astra", inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1 },
  // Rundumschlag 2026-10-07: GPT-6.1 Sol, Claude Sonnet 5.5.
  { provider: "openai", modelIdPrefix: "gpt-6.1-sol", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-5-5", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5 },
  { provider: "openai", modelIdPrefix: "gpt-6-sol", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2 },
  { provider: "openai", modelIdPrefix: "gpt-6-luna", inputPerMTok: 0.1, outputPerMTok: 0.5, cacheReadPerMTok: 0.01 },
  { provider: "openai", modelIdPrefix: "gpt-5.6-sol", inputPerMTok: 5, outputPerMTok: 30, cacheReadPerMTok: 0.5 },
  { provider: "openai", modelIdPrefix: "gpt-5.6-terra", inputPerMTok: 2, outputPerMTok: 12, cacheReadPerMTok: 0.2 },
  { provider: "openai", modelIdPrefix: "gpt-5.6-luna", inputPerMTok: 0.2, outputPerMTok: 1.2, cacheReadPerMTok: 0.02 },
  { provider: "openai", modelIdPrefix: "gpt-5.5", inputPerMTok: 5, outputPerMTok: 30, cacheReadPerMTok: 0.5 },
  { provider: "openai", modelIdPrefix: "gpt-5.4-mini", inputPerMTok: 0.75, outputPerMTok: 4.5, cacheReadPerMTok: 0.075 },
  { provider: "openai", modelIdPrefix: "gpt-5.4-nano", inputPerMTok: 0.2, outputPerMTok: 1.25, cacheReadPerMTok: 0.02 },
  { provider: "openai", modelIdPrefix: "gpt-5.4", inputPerMTok: 2.5, outputPerMTok: 15, cacheReadPerMTok: 0.25 },
  { provider: "openai", modelIdPrefix: "gpt-5-nano", inputPerMTok: 0.05, outputPerMTok: 0.4, cacheReadPerMTok: 0.005 },
  { provider: "openai", modelIdPrefix: "gpt-4.1-mini", inputPerMTok: 0.4, outputPerMTok: 1.6, cacheReadPerMTok: 0.1 },
  { provider: "openai", modelIdPrefix: "gpt-4.1-nano", inputPerMTok: 0.1, outputPerMTok: 0.4, cacheReadPerMTok: 0.025 },
  { provider: "openai", modelIdPrefix: "gpt-4.1", inputPerMTok: 2, outputPerMTok: 8, cacheReadPerMTok: 0.5 },
  { provider: "openai", modelIdPrefix: "o3", inputPerMTok: 2, outputPerMTok: 8, cacheReadPerMTok: 0.5 },
  { provider: "anthropic", modelIdPrefix: "claude-fable-5", inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5 },
  { provider: "anthropic", modelIdPrefix: "claude-fable-5-1", inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 12.5 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-5-5", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-5", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-5", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2.5 },
  // Opus 4.5 bis 4.8 kosten 5 $ / 25 $ — der generische "claude-opus-4"
  // (15 $ / 75 $) gilt nur noch fuer Opus 4 und 4.1.
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-5", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-6", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-7", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-8", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25 },
  { provider: "google", modelIdPrefix: "gemini-3.8-flash", inputPerMTok: 1.5, outputPerMTok: 7.5, cacheReadPerMTok: 0.15 },
  { provider: "google", modelIdPrefix: "gemini-3.7-flash", inputPerMTok: 0.75, outputPerMTok: 3.75, cacheReadPerMTok: 0.075 },
  { provider: "google", modelIdPrefix: "gemini-3.6-flash", inputPerMTok: 1.5, outputPerMTok: 7.5, cacheReadPerMTok: 0.15 },
  { provider: "google", modelIdPrefix: "gemini-3.5-flash-lite", inputPerMTok: 0.3, outputPerMTok: 2.5, cacheReadPerMTok: 0.03 },
  { provider: "google", modelIdPrefix: "gemini-3.5-flash", inputPerMTok: 1.5, outputPerMTok: 9, cacheReadPerMTok: 0.15 },
  { provider: "google", modelIdPrefix: "gemini-3.1-flash-lite", inputPerMTok: 0.25, outputPerMTok: 1.5, cacheReadPerMTok: 0.025 },
  { provider: "google", modelIdPrefix: "gemini-3.1-pro", inputPerMTok: 2, outputPerMTok: 12, cacheReadPerMTok: 0.2 },
  { provider: "google", modelIdPrefix: "gemini-3-flash", inputPerMTok: 0.5, outputPerMTok: 3, cacheReadPerMTok: 0.05 },
  { provider: "google", modelIdPrefix: "gemini-2.5-flash-lite", inputPerMTok: 0.1, outputPerMTok: 0.4, cacheReadPerMTok: 0.01 },
  { provider: "mistral", modelIdPrefix: "ministral-14b", inputPerMTok: 0.2, outputPerMTok: 0.2 },
  { provider: "mistral", modelIdPrefix: "ministral-8b", inputPerMTok: 0.15, outputPerMTok: 0.15 },
  { provider: "mistral", modelIdPrefix: "ministral-3b", inputPerMTok: 0.1, outputPerMTok: 0.1 },
  { provider: "mistral", modelIdPrefix: "codestral", inputPerMTok: 0.3, outputPerMTok: 0.9 },
  // ---- Rundumschlag 2026-12-04 (Listenpreise der Anbieter, abgerufen am 2026-12-04)
  // OpenAI GPT-6.2 / 6.1 Terra, Pro-Stufen (bisher faelschlich wie die
  // Normalstufe gerechnet), Claude Fable 5.2 / Haiku 5.5 (Haiku: Preis bis
  // 100 k Prompt, darueber 0,50 / 2,50), Gemini 4, xAI, DeepSeek (Spitzen-
  // tarif, ausserhalb halbiert) und Qwen (international). Gemini 3.8 / 3.6
  // Flash kosten ab 2027-01-01 1,50 / 7,50 (am 2026-12-30 angehoben).
  { provider: "openai", modelIdPrefix: "gpt-6.2-astra", inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.4 },
  { provider: "openai", modelIdPrefix: "gpt-6.2-sol", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
  { provider: "openai", modelIdPrefix: "gpt-6.1-terra", inputPerMTok: 1, outputPerMTok: 5, cacheReadPerMTok: 0.05 },
  { provider: "openai", modelIdPrefix: "gpt-5.5-pro", inputPerMTok: 30, outputPerMTok: 180 },
  { provider: "openai", modelIdPrefix: "gpt-5.4-pro", inputPerMTok: 30, outputPerMTok: 180 },
  { provider: "openai", modelIdPrefix: "gpt-5.2", inputPerMTok: 1.75, outputPerMTok: 14, cacheReadPerMTok: 0.175 },
  { provider: "openai", modelIdPrefix: "gpt-5-pro", inputPerMTok: 15, outputPerMTok: 120 },
  { provider: "anthropic", modelIdPrefix: "claude-fable-5-2", inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.2, cacheWritePerMTok: 10 },
  { provider: "anthropic", modelIdPrefix: "claude-haiku-5-5", inputPerMTok: 0.1, outputPerMTok: 0.5, cacheReadPerMTok: 0.01, cacheWritePerMTok: 0.125 },
  { provider: "google", modelIdPrefix: "gemini-4-carbon", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 },
  { provider: "google", modelIdPrefix: "gemini-4-neon", inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.15 },
  { provider: "google", modelIdPrefix: "gemini-4-hydrogen", inputPerMTok: 1.5, outputPerMTok: 7.5, cacheReadPerMTok: 0.075 },
  { provider: "google", modelIdPrefix: "gemini-4-argon", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 },
  { provider: "mistral", modelIdPrefix: "mistral-large-2512", inputPerMTok: 0.5, outputPerMTok: 1.5 },
  { provider: "xai", modelIdPrefix: "grok-4.7", inputPerMTok: 2, outputPerMTok: 6, cacheReadPerMTok: 0.5 },
  { provider: "xai", modelIdPrefix: "grok-4.6", inputPerMTok: 2, outputPerMTok: 6, cacheReadPerMTok: 0.5 },
  { provider: "xai", modelIdPrefix: "grok-4.5", inputPerMTok: 2, outputPerMTok: 6, cacheReadPerMTok: 0.3 },
  { provider: "xai", modelIdPrefix: "grok-4.3", inputPerMTok: 1.25, outputPerMTok: 2.5, cacheReadPerMTok: 0.2 },
  { provider: "xai", modelIdPrefix: "grok-4.20", inputPerMTok: 1.25, outputPerMTok: 2.5, cacheReadPerMTok: 0.2 },
  { provider: "deepseek", modelIdPrefix: "deepseek-flash", inputPerMTok: 0.3, outputPerMTok: 1.2, cacheReadPerMTok: 0.006 },
  { provider: "deepseek", modelIdPrefix: "deepseek-v4-flash", inputPerMTok: 0.3, outputPerMTok: 1.2, cacheReadPerMTok: 0.006 },
  { provider: "deepseek", modelIdPrefix: "deepseek-v4-pro", inputPerMTok: 1.32, outputPerMTok: 3.96, cacheReadPerMTok: 0.044 },
  { provider: "qwen", modelIdPrefix: "qwen4-max", inputPerMTok: 1.5, outputPerMTok: 4.5, cacheReadPerMTok: 0.15 },
  { provider: "qwen", modelIdPrefix: "qwen3.8-max", inputPerMTok: 2, outputPerMTok: 6, cacheReadPerMTok: 0.2 },
  { provider: "qwen", modelIdPrefix: "qwen3.7-plus", inputPerMTok: 0.4, outputPerMTok: 1.6, cacheReadPerMTok: 0.04 },
  { provider: "qwen", modelIdPrefix: "qwen3.8-flash", inputPerMTok: 0.15, outputPerMTok: 0.47, cacheReadPerMTok: 0.015 },
  // ---- Rundumschlag 2026-12-30 (Listenpreise der Anbieter, abgerufen am 2026-12-30)
  // Aufschlaege fuer lange Eingaben (GPT-6.3 Astra ab 272 k doppelt) bildet
  // die Tabelle nicht ab.
  { provider: "openai", modelIdPrefix: "gpt-6.3-astra", inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.4 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-5-6", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-5-6", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5 },
  { provider: "google", modelIdPrefix: "gemini-helium", inputPerMTok: 1.5, outputPerMTok: 7.5, cacheReadPerMTok: 0.075 },
  { provider: "mistral", modelIdPrefix: "mistral-5-flash", inputPerMTok: 0.21, outputPerMTok: 0.6, cacheReadPerMTok: 0.025 },
  { provider: "mistral", modelIdPrefix: "mistral-5-nano", inputPerMTok: 0.105, outputPerMTok: 0.3, cacheReadPerMTok: 0.0125 },
  { provider: "qwen", modelIdPrefix: "qwen4-35b-a3b", inputPerMTok: 0.06, outputPerMTok: 0.36, cacheReadPerMTok: 0.006 },
]);

/** Längsten passenden Preis-Eintrag für ein Modell finden. Ergibt
 *  `null` zurück, wenn nichts matched (UI zeigt dann USD = NULL). */
export function findPricing(
  provider: string,
  modelId: string,
): ModelPricing | null {
  const candidates = PRICING.filter(
    (p) => p.provider === provider && modelId.startsWith(p.modelIdPrefix),
  );
  if (candidates.length === 0) return null;
  // Längster Präfix gewinnt — sonst würde `claude-` ein eingebautes
  // `claude-opus-4` überschreiben.
  return candidates.reduce((best, c) =>
    c.modelIdPrefix.length > best.modelIdPrefix.length ? c : best,
  );
}

/** USD-Schätzung für einen Call. Returns `null`, wenn das Modell nicht
 *  in der Preistabelle steht. */
export function estimateUsd(args: {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}): number | null {
  const p = findPricing(args.provider, args.model);
  if (!p) return null;
  const M = 1_000_000;
  // Normale Input-Tokens (ohne Cache-Read, falls Caching aktiv ist).
  // `inputTokens` ist hier der NICHT-gecachete Anteil (Provider melden
  // das so getrennt). Cache-Read/Write zählen separat.
  let usd = (args.inputTokens / M) * p.inputPerMTok;
  usd += (args.outputTokens / M) * p.outputPerMTok;
  if (args.cacheReadTokens && p.cacheReadPerMTok !== undefined) {
    usd += (args.cacheReadTokens / M) * p.cacheReadPerMTok;
  } else if (args.cacheReadTokens) {
    // Provider ohne Cache-Pricing → Cache-Reads wie regulärer Input.
    usd += (args.cacheReadTokens / M) * p.inputPerMTok;
  }
  if (args.cacheWriteTokens && p.cacheWritePerMTok !== undefined) {
    usd += (args.cacheWriteTokens / M) * p.cacheWritePerMTok;
  } else if (args.cacheWriteTokens) {
    usd += (args.cacheWriteTokens / M) * p.inputPerMTok;
  }
  return usd;
}

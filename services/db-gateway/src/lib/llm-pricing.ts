// O4 — Modell-Preise fuer das Metering (USD je 1 Mio. Tokens).
// Kopie von packages/ai-provider/src/pricing.ts (das Paket ist nicht als
// Gateway-Dependency veroeffentlicht). Bei Aenderungen beide pflegen.
// Schaetzwerte, Stand 2026-12-30.

interface ModelPricing {
  provider: string;
  modelIdPrefix: string;
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
}

const PRICING: readonly ModelPricing[] = [
  { provider: "anthropic", modelIdPrefix: "claude-opus-4", inputPerMTok: 15, outputPerMTok: 75, cacheReadPerMTok: 1.5 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-4", inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3 },
  { provider: "anthropic", modelIdPrefix: "claude-haiku-4", inputPerMTok: 1, outputPerMTok: 5, cacheReadPerMTok: 0.1 },
  { provider: "anthropic", modelIdPrefix: "claude-3-5-sonnet", inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3 },
  { provider: "anthropic", modelIdPrefix: "claude-3-5-haiku", inputPerMTok: 0.8, outputPerMTok: 4, cacheReadPerMTok: 0.08 },
  { provider: "openai", modelIdPrefix: "gpt-4o-mini", inputPerMTok: 0.15, outputPerMTok: 0.6, cacheReadPerMTok: 0.075 },
  { provider: "openai", modelIdPrefix: "gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10, cacheReadPerMTok: 1.25 },
  { provider: "openai", modelIdPrefix: "gpt-5-mini", inputPerMTok: 0.25, outputPerMTok: 2, cacheReadPerMTok: 0.025 },
  { provider: "openai", modelIdPrefix: "gpt-5", inputPerMTok: 1.25, outputPerMTok: 10, cacheReadPerMTok: 0.125 },
  { provider: "openai", modelIdPrefix: "o4-mini", inputPerMTok: 1.1, outputPerMTok: 4.4, cacheReadPerMTok: 0.275 },
  { provider: "google", modelIdPrefix: "gemini-2.5-pro", inputPerMTok: 1.25, outputPerMTok: 10, cacheReadPerMTok: 0.31 },
  { provider: "google", modelIdPrefix: "gemini-2.5-flash", inputPerMTok: 0.3, outputPerMTok: 2.5, cacheReadPerMTok: 0.075 },
  { provider: "google", modelIdPrefix: "gemini-2.0-flash", inputPerMTok: 0.1, outputPerMTok: 0.4 },
  { provider: "mistral", modelIdPrefix: "mistral-large", inputPerMTok: 0.7, outputPerMTok: 2.1, cacheReadPerMTok: 0.07 },
  { provider: "mistral", modelIdPrefix: "mistral-medium", inputPerMTok: 1.5, outputPerMTok: 7.5 },
  { provider: "mistral", modelIdPrefix: "mistral-small", inputPerMTok: 0.15, outputPerMTok: 0.6 },
  // ---- Nachtrag 2026-09-25 (Listenpreise Stand September 2026; laengster Praefix gewinnt)
  { provider: "openai", modelIdPrefix: "gpt-6-astra", inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1 },
  // Rundumschlag 2026-10-07: GPT-6.1 Sol, Claude Sonnet 5.5.
  { provider: "openai", modelIdPrefix: "gpt-6.1-sol", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-5-5", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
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
  { provider: "openai", modelIdPrefix: "o4-mini-deep-research", inputPerMTok: 2, outputPerMTok: 8, cacheReadPerMTok: 0.5 },
  { provider: "openai", modelIdPrefix: "gpt-4o-mini-tts", inputPerMTok: 0.6, outputPerMTok: 12 },
  { provider: "anthropic", modelIdPrefix: "claude-fable-5", inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1 },
  { provider: "anthropic", modelIdPrefix: "claude-fable-5-1", inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 0.25 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-5-5", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-5", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-5", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-5", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-6", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-7", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5 },
  { provider: "anthropic", modelIdPrefix: "claude-opus-4-8", inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5 },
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
  { provider: "anthropic", modelIdPrefix: "claude-fable-5-2", inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.2 },
  { provider: "anthropic", modelIdPrefix: "claude-haiku-5-5", inputPerMTok: 0.1, outputPerMTok: 0.5, cacheReadPerMTok: 0.01 },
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
  { provider: "anthropic", modelIdPrefix: "claude-opus-5-6", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 },
  { provider: "anthropic", modelIdPrefix: "claude-sonnet-5-6", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
  { provider: "google", modelIdPrefix: "gemini-helium", inputPerMTok: 1.5, outputPerMTok: 7.5, cacheReadPerMTok: 0.075 },
  { provider: "mistral", modelIdPrefix: "mistral-5-flash", inputPerMTok: 0.21, outputPerMTok: 0.6, cacheReadPerMTok: 0.025 },
  { provider: "mistral", modelIdPrefix: "mistral-5-nano", inputPerMTok: 0.105, outputPerMTok: 0.3, cacheReadPerMTok: 0.0125 },
  { provider: "qwen", modelIdPrefix: "qwen4-35b-a3b", inputPerMTok: 0.06, outputPerMTok: 0.36, cacheReadPerMTok: 0.006 },
];

export function findPricing(provider: string, modelId: string): ModelPricing | null {
  const c = PRICING.filter((p) => p.provider === provider && modelId.startsWith(p.modelIdPrefix));
  if (c.length === 0) return null;
  return c.reduce((b, x) => (x.modelIdPrefix.length > b.modelIdPrefix.length ? x : b));
}

/** Kosten in Mikro-USD (1e-6 USD); null, wenn das Modell unbekannt ist. */
export function estimateMicroUsd(args: {
  provider: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}): number | null {
  if (!args.model) return null;
  const p = findPricing(args.provider, args.model);
  if (!p) return null;
  const M = 1_000_000;
  const cache = args.cacheReadTokens ?? 0;
  let usd = ((args.inputTokens - cache) / M) * p.inputPerMTok;
  usd += (args.outputTokens / M) * p.outputPerMTok;
  usd += (cache / M) * (p.cacheReadPerMTok ?? p.inputPerMTok);
  return Math.max(0, Math.round(usd * 1_000_000));
}

// ---- Sprachmodus (docs/PLAN_SPRACHMODUS.md, S5) -----------------------------
//
// Realtime-Modelle rechnen Audio- und Text-Token getrennt ab. Listenpreise
// gpt-realtime (USD je 1M Token, Stand Juni 2026, im Zweifel zu hoch statt
// zu niedrig geschaetzt): Text 4 / 16, Audio 32 / 64, gecacht 0,40.
// 2026-12-04: gpt-realtime-2.1 (und 2) kosten 24 statt 16 je 1M Text-Ausgabe.
interface RealtimePricing { modelIdPrefix: string; textIn: number; textOut: number; audioIn: number; audioOut: number; cachedText: number; cachedAudio: number }
const REALTIME_PRICING: readonly RealtimePricing[] = [
  { modelIdPrefix: "gpt-realtime-mini", textIn: 0.6, textOut: 2.4, audioIn: 10, audioOut: 20, cachedText: 0.06, cachedAudio: 0.3 },
  { modelIdPrefix: "gpt-realtime-2.1-mini", textIn: 0.6, textOut: 2.4, audioIn: 10, audioOut: 20, cachedText: 0.06, cachedAudio: 0.3 },
  { modelIdPrefix: "gpt-realtime-2", textIn: 4, textOut: 24, audioIn: 32, audioOut: 64, cachedText: 0.4, cachedAudio: 0.4 },
  { modelIdPrefix: "gpt-realtime", textIn: 4, textOut: 16, audioIn: 32, audioOut: 64, cachedText: 0.4, cachedAudio: 0.4 },
];

export interface RealtimeUsage {
  inputTextTokens: number; inputAudioTokens: number;
  outputTextTokens: number; outputAudioTokens: number;
  cachedTextTokens?: number; cachedAudioTokens?: number;
}

/** Kosten eines Realtime-Umsatzes in Mikro-USD; null bei unbekanntem Modell. */
export function estimateRealtimeMicroUsd(model: string | null, u: RealtimeUsage): number | null {
  if (!model) return null;
  const p = REALTIME_PRICING.filter((x) => model.startsWith(x.modelIdPrefix)).reduce<RealtimePricing | null>((b, x) => (!b || x.modelIdPrefix.length > b.modelIdPrefix.length ? x : b), null);
  if (!p) return null;
  const M = 1_000_000;
  const ct = u.cachedTextTokens ?? 0, ca = u.cachedAudioTokens ?? 0;
  let usd = (Math.max(0, u.inputTextTokens - ct) / M) * p.textIn + (ct / M) * p.cachedText;
  usd += (Math.max(0, u.inputAudioTokens - ca) / M) * p.audioIn + (ca / M) * p.cachedAudio;
  usd += (u.outputTextTokens / M) * p.textOut + (u.outputAudioTokens / M) * p.audioOut;
  return Math.max(0, Math.round(usd * 1_000_000));
}

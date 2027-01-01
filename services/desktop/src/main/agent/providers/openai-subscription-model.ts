// ChatGPT-Abo ueber „Sign in with ChatGPT“ mit Plan-Nutzung
// (docs/PLAN_SIGN_IN_WITH_CHATGPT.md). Desktop-lokaler Builder, bewusst
// NICHT im geteilten @ava/ai-provider-Paket (CI-Guard check-vendor-drift
// vergleicht dessen dist byte-genau mit den Producer-Kopien; die Producer
// brauchen den Abo-Pfad nicht).
//
// 2026-10-06: Der fruehere Codex-Umweg (chatgpt.com/backend-api/codex mit
// eigener Modellfamilie, Instructions-Limit und Codex-Headern) ist entfernt.
// Altbestand-Verbindungen ohne `flow: "plan"` raeumt der Store beim Lesen
// weg; der Nutzer meldet sich einmal neu an.

import { createOpenAI } from "@ai-sdk/openai";
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { PLAN_LIMIT_CODE, PLAN_LIMIT_TEXT } from "./abo-rueckfall";
// Node 20+ undici-fetch bevorzugen (Chromium-net-fetch hat im Hardened-
// Runtime macOS-Build den bekannten ECONNRESET-Bug bei gestreamten
// Responses). Probe beim Modul-Load, Fallback auf global fetch.
let preferredFetch: typeof fetch | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const undici = require("undici") as { fetch?: typeof fetch };
  if (typeof undici.fetch === "function") preferredFetch = undici.fetch;
} catch {
  /* undici nicht auflösbar — global fetch */
}

// ---- Sign in with ChatGPT, Plan-Nutzung (docs/PLAN_SIGN_IN_WITH_CHATGPT.md) --
//
// Offizieller Weg: oeffentliche Responses API unter api.openai.com mit dem
// Access-Token des Nutzers. Pflicht: `store:false`, Streaming. Modelle kommen
// von GET /v1/models desselben Kontos — der Nutzer waehlt daraus selbst.
// Nicht ueber den Plan: chat/completions, embeddings, audio, realtime,
// deep research (dafuer weiter Schluessel oder lokale Modelle).

export const OPENAI_PLAN_BASE_URL = "https://api.openai.com/v1";

export interface PlanModell {
  id: string;
  label: string;
  istStandard: boolean;
}

const planModelleCache = new Map<string, { modelle: PlanModell[]; bis: number }>();
const PLAN_MODELLE_TTL_MS = 30 * 60_000;

/** Fuer das Konto freigegebene Modelle, Serverreihenfolge, 30 Minuten gecacht. */
export async function listePlanModelle(accessToken: string, baseFetch: typeof fetch = fetch): Promise<PlanModell[]> {
  const key = accessToken.slice(-24);
  const hit = planModelleCache.get(key);
  if (hit && hit.bis > Date.now()) return hit.modelle;
  const res = await baseFetch(`${OPENAI_PLAN_BASE_URL}/models`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`ChatGPT-Plan: Modellliste HTTP ${res.status}: ${text.slice(0, 300)}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  const json = (await res.json()) as { data?: unknown[]; models?: unknown[] };
  const roh = Array.isArray(json.models) ? json.models : Array.isArray(json.data) ? json.data : [];
  const modelle: PlanModell[] = [];
  for (const m of roh) {
    const o = (m ?? {}) as Record<string, unknown>;
    const id = typeof o.slug === "string" ? o.slug : typeof o.id === "string" ? o.id : null;
    if (!id) continue;
    if (typeof o.visibility === "string" && o.visibility !== "list") continue;
    modelle.push({
      id,
      label: typeof o.display_name === "string" && o.display_name.length > 0 ? o.display_name : id,
      istStandard: o.is_default === true,
    });
  }
  planModelleCache.set(key, { modelle, bis: Date.now() + PLAN_MODELLE_TTL_MS });
  return modelle;
}

export function getCachedPlanModelle(accessToken: string | null | undefined): PlanModell[] | null {
  if (!accessToken) return null;
  return planModelleCache.get(accessToken.slice(-24))?.modelle ?? null;
}

/** Standard: is_default, sonst erstes der Liste. */
export function standardPlanModell(modelle: PlanModell[]): string | null {
  return modelle.find((m) => m.istStandard)?.id ?? modelle[0]?.id ?? null;
}

/** Fehlercodes der Plan-Nutzung in verstaendliche Saetze. */
export function planFehlerText(status: number, body: string): string | null {
  if (/subscription_sharing_usage_limit_exceeded/.test(body) || status === 429) {
    return PLAN_LIMIT_TEXT;
  }
  if (/subscription_sharing_user_not_eligible/.test(body) || status === 403) {
    return "Dein ChatGPT-Konto darf den Plan hier nicht nutzen (kein Plus/Pro oder Freigabe fehlt). Pruefe chatgpt.com/settings/usage.";
  }
  if (/subscription_sharing_invalid_user/.test(body) || status === 401) {
    return "Die ChatGPT-Verbindung ist abgelaufen oder wurde in ChatGPT getrennt. Bitte in den Einstellungen neu anmelden.";
  }
  if (/subscription_sharing_usage_unavailable/.test(body) || status === 503) {
    return "Die Plan-Nutzung ist bei OpenAI gerade nicht verfuegbar. Gleich noch einmal versuchen.";
  }
  if (/subscription_sharing_unsupported_capability/.test(body)) {
    return "Diese Anfrage enthaelt etwas, das ueber den ChatGPT-Plan nicht erlaubt ist.";
  }
  return null;
}

function makePlanFetch(baseFetch: typeof fetch, accessToken: string): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const next: RequestInit = { ...(init ?? {}) };
    const headers = new Headers(next.headers ?? {});
    headers.delete("x-api-key");
    headers.set("authorization", `Bearer ${accessToken}`);
    next.headers = headers;
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/responses") && typeof next.body === "string") {
      try {
        const parsed = JSON.parse(next.body) as Record<string, unknown>;
        if (parsed.store !== false) parsed.store = false;
        next.body = JSON.stringify(parsed);
      } catch {
        /* Original-Body lassen */
      }
    }
    const res = await baseFetch(input, next);
    if (!res.ok && url.includes("/responses")) {
      try {
        const bodyText = await res.clone().text();
        // eslint-disable-next-line no-console
        console.error(`[chatgpt-plan] ${res.status} ${res.statusText}: ${bodyText.slice(0, 800)}`);
        const text = planFehlerText(res.status, bodyText);
        if (text) {
          // Aufgebrauchtes Kontingent (abo-rueckfall.ts): eigener Code, damit der Anbieter es
          // vom blossen „zu viele Anfragen“ unterscheidet, und Status 400 statt 429. Das SDK
          // wiederholt 429 fuenfmal mit wachsender Wartezeit (rund 30 Sekunden); ein leeres
          // Kontingent erholt sich in der Zeit nicht, und der Rueckfall auf den Schluessel
          // soll sofort greifen.
          const kontingent = /subscription_sharing_usage_limit_exceeded/.test(bodyText);
          const warte = Number(res.headers.get("retry-after"));
          // Verstaendlicher Fehler statt rohem JSON; der Body bleibt lesbar.
          return new Response(
            JSON.stringify({
              error: {
                message: text,
                code: kontingent ? PLAN_LIMIT_CODE : "chatgpt_plan",
                ...(Number.isFinite(warte) && warte > 0 ? { retry_after_s: Math.round(warte) } : {}),
              },
            }),
            {
              status: kontingent ? 400 : res.status,
              statusText: res.statusText,
              headers: { "content-type": "application/json" },
            },
          );
        }
      } catch {
        /* body not readable */
      }
    }
    return res;
  }) as typeof fetch;
}

function fehlerText(e: unknown): string {
  const o = (e ?? {}) as { message?: unknown; error?: { message?: unknown } };
  const m = o.error?.message ?? o.message;
  return typeof m === "string" && m ? m : typeof e === "string" ? e : JSON.stringify(e);
}

type Gesammelt = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>>;

/**
 * Die Plan-Nutzung nimmt nur gestreamte Aufrufe an (400 „Stream must be set to true“). `generateText`
 * streamt nicht; damit es trotzdem geht, laeuft auch dieser Aufruf gestreamt und wird hier gesammelt.
 */
export const IMMER_GESTREAMT: LanguageModelMiddleware = {
  async wrapGenerate({ doStream }) {
    const { stream, request, response } = await doStream();
    const content: Gesammelt["content"] = [];
    const offen = new Map<string, { type: "text" | "reasoning"; text: string; providerMetadata?: Gesammelt["providerMetadata"] }>();
    let warnings: Gesammelt["warnings"] = [];
    let kopf: Gesammelt["response"] = {};
    let ende: Pick<Gesammelt, "finishReason" | "usage" | "providerMetadata"> | null = null;
    const leser = stream.getReader();
    for (;;) {
      const { done, value: teil } = await leser.read();
      if (done) break;
      switch (teil.type) {
        case "text-start":
        case "reasoning-start": {
          const block = { type: teil.type === "text-start" ? ("text" as const) : ("reasoning" as const), text: "", ...(teil.providerMetadata ? { providerMetadata: teil.providerMetadata } : {}) };
          offen.set(`${block.type}:${teil.id}`, block);
          content.push(block);
          break;
        }
        case "text-delta":
        case "reasoning-delta": {
          const block = offen.get(`${teil.type === "text-delta" ? "text" : "reasoning"}:${teil.id}`);
          if (block) block.text += teil.delta;
          break;
        }
        case "text-end":
        case "reasoning-end": {
          const block = offen.get(`${teil.type === "text-end" ? "text" : "reasoning"}:${teil.id}`);
          if (block && teil.providerMetadata) block.providerMetadata = teil.providerMetadata;
          break;
        }
        case "tool-call":
        case "tool-result":
        case "file":
        case "source":
          content.push(teil);
          break;
        case "stream-start":
          warnings = teil.warnings;
          break;
        case "response-metadata": {
          const { type: _typ, ...rest } = teil;
          kopf = { ...kopf, ...rest };
          break;
        }
        case "finish":
          ende = { finishReason: teil.finishReason, usage: teil.usage, ...(teil.providerMetadata ? { providerMetadata: teil.providerMetadata } : {}) };
          break;
        case "error":
          await leser.cancel().catch(() => undefined);
          throw teil.error instanceof Error ? teil.error : new Error(fehlerText(teil.error));
      }
    }
    // „unknown“ heisst: Der Abschluss der Antwort kam nie an (Abbruch, response.failed). Halbe Antworten gelten nicht.
    if (!ende || ende.finishReason === "unknown") throw new Error("Die Antwort über das ChatGPT-Abo brach vor dem Ende ab.");
    return { content, ...ende, warnings, ...(request ? { request } : {}), response: { ...kopf, ...(response?.headers ? { headers: response.headers } : {}) } };
  },
};

/** AI-SDK-Modell gegen die oeffentliche Responses API mit dem Plan-Token. */
export function createOpenAIPlanModel(args: { model: string; accessToken: string }): LanguageModel {
  const client = createOpenAI({
    apiKey: "oauth-placeholder",
    baseURL: OPENAI_PLAN_BASE_URL,
    fetch: makePlanFetch(preferredFetch ?? fetch, args.accessToken),
  });
  return wrapLanguageModel({ model: client.responses(args.model), middleware: IMMER_GESTREAMT });
}

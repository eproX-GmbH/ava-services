// Modellaufruf fuer die Einordnung von Antworten: das KI-Modell des Nutzers, aufgeloest
// wie beim LinkedIn-Beobachter (API-Schluessel, Claude-Abo, ChatGPT-Abo, lokales Modell).
// Rechen-Lokalitaet: kein Betreiber-Schluessel, kein Umweg ueber das Gateway. Im
// Worker-Modus gibt es kein Modell (resolveActiveLlm liefert dann null).
//
// Getrennt von einordnung.ts, damit Tests die Einordnung ohne den Modell-Stapel laden.

import { generateText } from "ai";
import type { LlmProviderManager } from "../../agent/providers";
import type { ProviderConfigStore } from "../../agent/providers/store";
import { buildLinkedInModel, resolveActiveLlm } from "../../linkedin/llm";
import type { ModellAufruf } from "./einordnung";

/** Baut den Modellaufruf fuer `VerfolgungDeps.modell`. Liefert null, wenn gerade kein Modell bereit ist. */
export function verfolgungModell(providers: LlmProviderManager, store: ProviderConfigStore): ModellAufruf {
  return async ({ system, prompt, signal }) => {
    const llm = await resolveActiveLlm(providers, store);
    if (!llm) return null;
    const ergebnis = await generateText({ model: buildLinkedInModel(llm), system, prompt, abortSignal: signal });
    return ergebnis.text ?? "";
  };
}

// Modellaufruf fuer die Einordnung von Antworten (Mail und Rueckkanal der Dienste): derselbe Weg
// wie im Chat, also eigener Schluessel, ChatGPT-Abo samt Ausweichen bei erschoepftem Kontingent,
// Schluessel der Organisation oder lokales Modell. Frueher loeste der Helfer des LinkedIn-Beobachters
// das Modell auf; der kennt den Schluessel der Organisation nicht, und ueber das Abo lehnte OpenAI den
// Aufruf ab. Jede Antwort blieb dann „unklar“ (PM-2027-0130).
//
// Getrennt von einordnung.ts, damit Tests die Einordnung ohne den Modell-Stapel laden.

import type { LlmProviderManager } from "../../agent/providers";
import { buildMessages, streamToText } from "../../link-monitor/llm";
import { nurRegisterVerarbeitung } from "../../worker-modus";
import type { ModellAufruf } from "./einordnung";

/** Die Frist setzt einordnung.ts; diese hier greift nur, falls ein Aufrufer keine mitgibt. */
const HOECHSTENS_MS = 120_000;

/** Baut den Modellaufruf fuer `VerfolgungDeps.modell`. Liefert null, wenn gerade kein Modell bereit ist oder nur Register laufen. */
export function verfolgungModell(providers: Pick<LlmProviderManager, "getStatus" | "streamChat">): ModellAufruf {
  return async ({ system, prompt, signal }) => {
    const stand = providers.getStatus();
    if (!stand.ready || !stand.model || nurRegisterVerarbeitung()) return null;
    return streamToText(providers as LlmProviderManager, buildMessages(system, prompt, "antwort"), { timeoutMs: HOECHSTENS_MS, ...(signal ? { signal } : {}) });
  };
}

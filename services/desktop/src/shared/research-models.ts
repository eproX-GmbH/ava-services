// Modelle fuer die gruendliche Recherche (Responses-API mit web_search im
// Hintergrundmodus). Bewusst fester Satz statt Katalog: Die Recherche laeuft
// nur ueber OpenAI.
// 2026-12-04: o4-mini-deep-research und o3-deep-research sind seit dem
// 2026-07-23 abgeschaltet. OpenAI empfiehlt ein Denkmodell mit Websuche; der
// Website-Producer schreibt gespeicherte alte Vorgaben auf diese Nachfolger um
// (deepModellAufloesen).
// 2026-12-30: gruendliche Stufe gpt-6.3-astra (Preis wie 6.2). Gespeicherte
// Vorgaben mit gpt-6.2-astra laufen unveraendert weiter.
export const DEEP_RESEARCH_MODELS: ReadonlyArray<{ id: string; label: string; hinweis: string }> = [
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol mit Websuche", hinweis: "Standard — schneller, günstiger (ca. 1–5 € je Firma)" },
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra mit Websuche", hinweis: "gründlicher, deutlich teurer und langsamer" },
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra mit Websuche", hinweis: "Vorgänger von 6.3 Astra, gleicher Preis" },
];
export const DEFAULT_DEEP_RESEARCH_MODEL = DEEP_RESEARCH_MODELS[0]!.id;
/** Pseudo-Schluessel-ID: Research laeuft ueber den OpenAI-Schluessel der Organisation (Gateway-Proxy). */
export const RESEARCH_ORG_OPENAI_KEY_ID = "org:openai";

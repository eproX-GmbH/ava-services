// Modell und Zugang in der Statuszeile des Chats („bereit · …“).
//
// Befund 2026-12-16: Die Zeile zeigte immer das eingestellte Modell des Anbieters. Wer das
// ChatGPT-Abo verbunden hatte, las dort weiter das Modell seines API-Schluessels, obwohl
// ueber das Abo mit einem anderen Modell gerechnet wurde. Jetzt nennt die Zeile das Modell,
// das rechnet, und den Zugang, wenn es nicht der gewohnte Schluessel ist.

import type { AgentStatus } from "./types";

type Stand = Pick<AgentStatus, "model" | "zugang" | "wirksamesModell" | "wirksamesModellName" | "aboPausiertBis">;

/** „14:30“ in der Zeitzone des Geraets; null, wenn der Zeitpunkt nicht lesbar ist. */
function uhrzeit(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function modellZeile(s: Stand, jetzt: number = Date.now()): string {
  const pauseBis = s.aboPausiertBis && Date.parse(s.aboPausiertBis) > jetzt ? uhrzeit(s.aboPausiertBis) : null;
  if (s.zugang === "abo") {
    const name = s.wirksamesModellName ?? s.wirksamesModell;
    const basis = name ? `${name} · ChatGPT-Abo` : "ChatGPT-Abo";
    // Pause ohne anderen Zugang: Das Abo bleibt der Weg, die Aufrufe scheitern aber.
    return pauseBis ? `${basis} (Kontingent aufgebraucht)` : basis;
  }
  const modell = s.model ?? "";
  if (pauseBis) {
    const ueber = s.zugang === "organisation" ? "Schlüssel der Organisation" : "eigener Schlüssel";
    return `${modell} · ${ueber} (Abo-Kontingent aufgebraucht, neuer Versuch ${pauseBis} Uhr)`;
  }
  return modell;
}

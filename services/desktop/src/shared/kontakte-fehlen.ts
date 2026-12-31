// Antwortet das Gateway auf den Kontaktabruf mit 404, sagt die Meldung, warum (PM-2026-0106).
// Gegenstueck: services/db-gateway/src/lib/kontakte-fehlen.ts

export type KontakteFehlen = "noch_keine" | "nicht_im_bestand" | "unklar";

/** null = kein "nicht gefunden", sondern ein anderer Fehler (nicht erreichbar, nicht angemeldet). */
export function warumKontakteFehlen(fehler: unknown): KontakteFehlen | null {
  const text = fehler instanceof Error ? fehler.message : String(fehler);
  if (!/Nicht gefunden|\b404\b/.test(text)) return null;
  if (/noch_keine_kontakte/.test(text)) return "noch_keine";
  if (/bestand_unklar/.test(text)) return "unklar";
  return "nicht_im_bestand";
}

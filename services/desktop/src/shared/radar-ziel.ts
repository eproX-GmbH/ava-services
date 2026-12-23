// Die eine Einstellung des Firmen-Radars neben an/aus (Wunsch Patrick und Joyce 2026-12-22):
// Bis wann soll es suchen? Bis N passende Firmen offen sind, oder ohne Ende.
//
// Vorher gab es Intervall, „sofortige Mini-Profil-Verarbeitung“, einen Deckel fuer offene
// Kandidaten und drei Knoepfe fuer einzelne Schritte. Der Deckel zaehlte ALLE offenen Firmen des
// gemeinsamen Bestands (Standard 300) statt der passenden. Bei Joyce standen am 22.12. 3.228 offene
// Firmen gegen den Deckel 300: Der Radar suchte gar nicht mehr. Gezaehlt wird jetzt, was der
// Nutzer meint: Firmen, die zum Idealkundenprofil passen und noch nicht entschieden sind.

/** Ab diesem Score gilt eine Firma als passend. Bewusst fest, keine Einstellung. */
export const RADAR_PASSEND_AB = 70;

/** Auswahl in der Oberflaeche; im Chat geht jede Zahl bis RADAR_ZIEL_MAX. 0 = ohne Ende. */
export const RADAR_ZIELE = [30, 50, 100] as const;
export const RADAR_ZIEL_STANDARD = 50;
export const RADAR_ZIEL_MAX = 1000;
export const RADAR_OHNE_ENDE = 0;

/** Suchabstand, solange das Ziel offen ist und die letzte Suche Neues gebracht hat. */
export const RADAR_ABSTAND_ZIEL_STUNDEN = 6;
/** Suchabstand ohne Ziel, und wenn die Region zuletzt nichts Neues mehr hergab. */
export const RADAR_ABSTAND_RUHIG_STUNDEN = 24;

/** Was die Oberflaeche von der Radar-Konfiguration sieht. */
export interface RadarEinstellung {
  enabled: boolean;
  ziel: number;
  lastRunAt: string | null;
  lastOutcome: string | null;
  letzteFehlgeschlagen: boolean;
}

export function radarZiel(wert: unknown): number {
  if (typeof wert !== "number" || !Number.isFinite(wert) || wert < 0) return RADAR_ZIEL_STANDARD;
  return Math.min(RADAR_ZIEL_MAX, Math.floor(wert));
}

/**
 * Ziel aus der gespeicherten Datei. Ohne `ziel` ist es ein Stand vor der Vereinfachung: Wer den
 * Deckel bewusst auf 0 (unbegrenzt) gestellt hatte, sucht weiter ohne Ende, alle anderen
 * bekommen den Standard.
 */
export function zielAusDatei(alt: { ziel?: unknown; maxOffeneKandidaten?: unknown }): number {
  if (alt.ziel !== undefined) return radarZiel(alt.ziel);
  return alt.maxOffeneKandidaten === 0 ? RADAR_OHNE_ENDE : RADAR_ZIEL_STANDARD;
}

/** Eine Firma zaehlt fuer das Ziel, wenn sie passt und nicht schon in „Meine Firmen“ steht. */
export function istPassend(r: { matchScore: number | null; bereitsInAva?: boolean }): boolean {
  return (r.matchScore ?? 0) >= RADAR_PASSEND_AB && r.bereitsInAva !== true;
}

export function radarPausiert(ziel: number, passende: number): boolean {
  return ziel > 0 && passende >= ziel;
}

/** Stunden bis zur naechsten Suche. `letzteNeu` = neue Firmen der letzten Suche, null = noch keine. */
export function radarAbstandStunden(ziel: number, letzteNeu: number | null): number {
  return ziel > 0 && letzteNeu !== 0 ? RADAR_ABSTAND_ZIEL_STUNDEN : RADAR_ABSTAND_RUHIG_STUNDEN;
}

export function radarZielText(ziel: number): string {
  return ziel > 0 ? `bis ${ziel} passende Firmen offen sind` : "ohne Ende";
}

/** Ein Satz unter dem Schalter: was das Radar gerade macht und warum. */
export function radarStandText(a: { enabled: boolean; ziel: number; passende: number; lastRunAt: string | null; fehlgeschlagen: boolean }): string {
  if (!a.enabled) return "Der Radar ist aus und sucht keine neuen Firmen.";
  const firmen = a.passende === 1 ? "1 passende Firma wartet" : `${a.passende} passende Firmen warten`;
  if (radarPausiert(a.ziel, a.passende)) {
    return `Pause: ${firmen} auf deine Entscheidung. Sind es weniger als ${a.ziel}, sucht der Radar von selbst weiter.`;
  }
  if (a.fehlgeschlagen) return "Die letzte Suche hat nicht geklappt. Der Radar versucht es von selbst erneut.";
  const zuletzt = a.lastRunAt ? ` Zuletzt gesucht: ${new Date(a.lastRunAt).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}.` : " Die erste Suche startet gleich.";
  return `Der Radar sucht von selbst weiter, ${a.ziel > 0 ? `bis ${a.ziel} passende Firmen offen sind (jetzt ${a.passende})` : "ohne Ende"}.${zuletzt}`;
}

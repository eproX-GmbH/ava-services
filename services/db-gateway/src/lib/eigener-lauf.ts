// Umsetzungskatalog 2026-12-13, B15: Ein abgebrochener Lauf gilt nicht als verarbeitet.
//
// Der Persist-Bus stempelt eine Stufe nach jedem gespeicherten Ergebnis als frisch, auch nach
// einem Zwischenstand. Das ist gewollt: Der Stempel haelt doppelt zugestellte Auftraege davon
// ab, dieselbe Firma zweimal zu rechnen. Bricht der Lauf danach ab (App geschlossen, Rechner
// zugeklappt, Netz weg), behauptet der Stempel aber weiter "verarbeitet", und derselbe Auftrag
// wurde bei der Neuzustellung, der Wiederaufnahme oder dem neuen Versuch uebersprungen. Der Rest
// der Arbeit (bei den Kontakten: LinkedIn-Abruf, Suche, Profil-Pruefung) fiel sieben Tage aus.
//
// Regel: Nennt ein Producer bei der Vorpruefung seinen eigenen Lauf, und hat GENAU dieser Lauf
// den Stempel gesetzt, ohne dass seine Stufe abgeschlossen wurde, dann ist der Stempel sein
// eigener Zwischenstand und kein Grund zum Ueberspringen. Lebt der Lauf vielleicht noch (junges
// Lebenszeichen: eine zweite Instanz desselben Kontos, ein doppelter Auftrag), heisst die
// Antwort "unklar"; der Producer wartet dann, statt doppelt zu rechnen.
//
// Der Stempel eines FREMDEN Laufs zaehlt wie bisher. Aeltere Producer nennen keinen Lauf und
// bekommen die bisherige Antwort.

/** Lebenszeichen der Producer kommen alle 5 Minuten; danach gilt ein offener Lauf als tot. */
export const STILLE_MS = 6.5 * 60_000;

export type EigenerLauf = "unterbrochen" | "unklar";

/** Block-Stapel tragen die Lauf-ID mit Suffix ":blocks:N"; fuer den Vergleich zaehlt der Lauf. */
export function laufBasis(runId: string | null | undefined): string | null {
  const s = typeof runId === "string" ? runId.trim() : "";
  return s ? s.replace(/:blocks:\d+$/, "") : null;
}

/**
 * Vorgang aus der Lauf-ID der Producer ("<Vorgang>:<Firma>"). Der Vorgang darf selbst
 * Doppelpunkte enthalten ("gesellschafterlisten:<Nutzer>:2026-12"), die Firma nicht.
 */
export function vorgangAusLauf(runId: string | null | undefined, companyId: string): string | null {
  const basis = laufBasis(runId);
  if (!basis || !companyId) return null;
  const ende = `:${companyId}`;
  if (!basis.endsWith(ende)) return null;
  const vorgang = basis.slice(0, -ende.length);
  return vorgang || null;
}

export function eigenerLaufStand(args: {
  /** Lauf, der den Frische-Stempel der Stufe gesetzt hat. */
  stempelRunId: string | null | undefined;
  /** Lauf, den der fragende Producer gerade annehmen will. */
  eigeneRunId: string | null | undefined;
  /** Stand der Stufe dieses Laufs im Vorgang; null = keine Zeile bekannt. */
  laufStand: string | null | undefined;
  /** Juengstes Zeichen des Laufs: Stempel oder Fortschrittszeile, je nachdem, was neuer ist. */
  letztesZeichen: Date | number | null | undefined;
  jetzt?: number;
}): EigenerLauf | null {
  const stempel = laufBasis(args.stempelRunId);
  const eigen = laufBasis(args.eigeneRunId);
  if (!stempel || !eigen || stempel !== eigen) return null;
  const stand = args.laufStand ?? null;
  // Ohne Fortschrittszeile laesst sich nichts sagen; abgeschlossen ist abgeschlossen.
  if (!stand || stand === "completed" || stand === "skipped") return null;
  // Gescheitert: Der neue Versuch soll rechnen, nicht an den Resten des alten haengen bleiben.
  if (stand === "failed") return "unterbrochen";
  const zeichen = args.letztesZeichen instanceof Date ? args.letztesZeichen.getTime() : args.letztesZeichen;
  if (typeof zeichen !== "number" || !Number.isFinite(zeichen)) return "unterbrochen";
  const stille = (args.jetzt ?? Date.now()) - zeichen;
  return stille > STILLE_MS ? "unterbrochen" : "unklar";
}

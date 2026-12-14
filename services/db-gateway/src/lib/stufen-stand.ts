// Aktueller Stand einer Stufe je Firma fuer die Firmenliste (Umsetzungskatalog 2026-12-13, B13).
//
// Eine Firma steckt ueber die Zeit in vielen Vorgaengen; je Vorgang gibt es eine Fortschrittszeile
// je Stufe. Welche zeigt die Liste "Meine Firmen"?
//
// Bis v0.1.1008 gewann jedes fruehere "fertig" (v0.1.279, gegen haengende gelbe Punkte nach einem
// abgebrochenen Lauf). Folge: Beim Neu-Verarbeiten, bei der Auffrischung und bei der Nachholung
// blieb der Punkt gruen, obwohl der Producer gerade an der Firma arbeitete, und ein spaeterer
// Fehler war nie zu sehen.
//
// Regel jetzt:
//   1. Ein Lauf, der gerade arbeitet, gewinnt: "laeuft" mit einem Lebenszeichen der letzten
//      30 Minuten (Producer melden sich alle 5 Minuten), sofern er neuer ist als der letzte
//      Endzustand. Ein abgebrochener Lauf ohne Lebenszeichen haengt damit nie gelb fest.
//   2. Sonst der neueste Endzustand: Ein neuerer Fehler zeigt rot, auch nach einem frueheren
//      "fertig".
//   3. Ausnahme: "uebersprungen" nach einem frueheren "fertig" zeigt weiter "fertig" (meist
//      "frisch, nicht neu verarbeitet": die Daten sind da).
//   4. Ohne Endzustand: der juengste offene Stand (laeuft, sonst wartet).
// Reine Funktion ohne Datenbank.

export interface StufenZeile {
  state: string;
  updatedAt: Date | string;
}

/** So lange gilt ein "laeuft" ohne neues Lebenszeichen noch als aktiver Lauf. */
export const LAEUFT_FRISCH_MS = 30 * 60_000;

const ENDZUSTAENDE = new Set(["completed", "failed", "skipped"]);

function zeit(z: StufenZeile): number {
  const t = z.updatedAt instanceof Date ? z.updatedAt.getTime() : Date.parse(z.updatedAt);
  return Number.isFinite(t) ? t : 0;
}

function neueste<T extends StufenZeile>(zeilen: ReadonlyArray<T>, passt: (z: T) => boolean): T | undefined {
  let beste: T | undefined;
  for (const z of zeilen) if (passt(z) && (!beste || zeit(z) > zeit(beste))) beste = z;
  return beste;
}

/** Die Zeile, die den aktuellen Stand der Stufe zeigt; undefined ohne Zeilen. */
export function aktuelleStufenZeile<T extends StufenZeile>(zeilen: ReadonlyArray<T>, jetzt: number = Date.now()): T | undefined {
  if (zeilen.length === 0) return undefined;
  const endzustand = neueste(zeilen, (z) => ENDZUSTAENDE.has(z.state));
  const laeuft = neueste(zeilen, (z) => z.state === "in_progress");
  if (laeuft && jetzt - zeit(laeuft) <= LAEUFT_FRISCH_MS && (!endzustand || zeit(laeuft) > zeit(endzustand))) return laeuft;
  if (endzustand) {
    if (endzustand.state === "skipped") return neueste(zeilen, (z) => z.state === "completed") ?? endzustand;
    return endzustand;
  }
  return laeuft ?? neueste(zeilen, (z) => z.state === "pending") ?? zeilen[0];
}

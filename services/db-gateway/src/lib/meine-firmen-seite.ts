// Eine Seite „Meine Firmen“ (B31, Umsetzungskatalog 2026-12-13, PM-2026-0072).
//
// master-data blaettert ueber alle je importierten Firmen und kennt weder geloeschte
// (CompanyTombstone) noch ruhende (FirmenZustand). Bis v0.1.1021 zog das Gateway die
// geloeschten erst NACH dem Blaettern ab: Seiten waren fast leer, Gesamtzahl und
// Seitenzahl zaehlten sie mit, und jeder Dienst, der die Liste durchblaettert und bei
// einer kurzen Seite aufhoert (Auffrischung, Meldungen, Abgleiche, Workflows), sah nur
// die erste Seite. Gibt es etwas abzuziehen, laedt das Gateway deshalb die ganze
// (geordnete) Liste, filtert und blaettert selbst. Ohne Abzug bleibt es beim direkten Abruf.

export interface FirmenSeite<T> {
  pageNumber: number;
  pageSize: number;
  count: number;
  companies: T[];
}

export type SeitenAbruf<T> = (pageNumber: number, pageSize: number) => Promise<FirmenSeite<T>>;

/** Obergrenze von master-data je Seite. */
export const ABRUF_SEITE = 200;
/** 20.000 Firmen je Nutzer; darueber gilt die Liste als zu gross, um sie ganz zu laden. */
const ABRUF_SEITEN_MAX = 100;
const GLEICHZEITIG = 4;

/**
 * Die gewuenschte Seite. `behalten` null = nichts abzuziehen, direkter Abruf.
 * Reihenfolge und Suchtreffer kommen unveraendert von master-data.
 */
export async function firmenSeite<T extends { companyId: string }>(
  abruf: SeitenAbruf<T>,
  args: { pageNumber: number; pageSize: number; behalten: ((companyId: string) => boolean) | null },
): Promise<FirmenSeite<T>> {
  const { pageNumber, pageSize, behalten } = args;
  if (!behalten) return abruf(pageNumber, pageSize);

  const erste = await abruf(1, ABRUF_SEITE);
  const seiten: Array<T[]> = [erste.companies];
  const letzte = Math.min(ABRUF_SEITEN_MAX, Math.ceil(erste.count / ABRUF_SEITE));
  for (let von = 2; von <= letzte; von += GLEICHZEITIG) {
    const nummern = Array.from({ length: Math.min(GLEICHZEITIG, letzte - von + 1) }, (_, i) => von + i);
    seiten.push(...(await Promise.all(nummern.map(async (n) => (await abruf(n, ABRUF_SEITE)).companies))));
  }
  // Kommt waehrend des Ladens ein Import dazu, rutscht eine Firma auf die naechste Seite: einmal zaehlen.
  const gesehen = new Set<string>();
  const alle: T[] = [];
  for (const co of seiten.flat()) {
    if (gesehen.has(co.companyId) || !behalten(co.companyId)) continue;
    gesehen.add(co.companyId);
    alle.push(co);
  }
  const ab = (pageNumber - 1) * pageSize;
  return { pageNumber, pageSize, count: alle.length, companies: alle.slice(ab, ab + pageSize) };
}

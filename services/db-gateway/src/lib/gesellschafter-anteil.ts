// Anteil in Prozent ausrechnen, wenn die Gesellschafterliste nur Nennbetraege nennt
// (Umsetzungskatalog 2026-12-13, B10 G1).
//
// Befund: Aeltere Listen fuehren je Gesellschafter den Nennbetrag, aber keine Quote. Die Zeilen
// kamen mit `prozent: null` aus master-data; der Reiter zeigte "–", Chat, Workflow und MCP sahen
// keinen Anteil, und Personen fielen in nachgelagerten Filtern weg, obwohl alles richtig gelesen
// war (Beispiel OSNABRUECK_HRB_16167: 363.500 + 16.000 + 157.500 = 537.000 EUR Stammkapital).
//
// Regel: Fehlt `prozent` und gibt es einen Nennbetrag, dann Nennbetrag / Basis. Basis ist das
// Stammkapital am Stand der Liste, sonst die Summe der Nennbetraege, wenn JEDE Zeile einen hat
// (dann ist die Summe das Stammkapital; geprueft ist sie beim Lesen, wenn es bekannt war). Der
// gerechnete Wert traegt `prozentGerechnet: true`. Reine Rechnung, keine Schaetzung.

export interface AnteilZeile {
  nennbetragEur?: number | string | null;
  prozent?: number | string | null;
  prozentGerechnet?: boolean;
}

function zahl(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Basis fuer die Quote: Stammkapital des Stands, sonst Summe der Nennbetraege (nur wenn vollstaendig). */
export function anteilBasis(zeilen: ReadonlyArray<AnteilZeile>, stammkapitalEur?: unknown): number | null {
  const kapital = zahl(stammkapitalEur);
  if (kapital !== null && kapital > 0) return kapital;
  if (zeilen.length === 0) return null;
  const betraege = zeilen.map((z) => zahl(z.nennbetragEur));
  if (!betraege.every((n) => n !== null && n > 0)) return null;
  const summe = betraege.reduce((a: number, b) => a + (b as number), 0);
  return summe > 0 ? summe : null;
}

/** Zeilen mit ausgerechneter Quote (auf zwei Stellen); vorhandene Quoten bleiben unveraendert. */
export function zeilenMitAnteil<T extends AnteilZeile>(zeilen: ReadonlyArray<T>, stammkapitalEur?: unknown): Array<T & { prozentGerechnet?: boolean }> {
  const basis = anteilBasis(zeilen, stammkapitalEur);
  return zeilen.map((z) => {
    if (zahl(z.prozent) !== null || basis === null) return z;
    const n = zahl(z.nennbetragEur);
    if (n === null || n <= 0 || n > basis * 1.01) return z;
    return { ...z, prozent: Math.round((n / basis) * 10000) / 100, prozentGerechnet: true };
  });
}

/**
 * Antwort von master-data (`/companies/:id/shareholders`) ergaenzen: Quoten der Gesellschafter
 * ausrechnen, wenn der Stand eine gelesene Liste ist. Alles andere bleibt, wie es kam.
 */
export function antwortMitAnteilen<T extends Record<string, unknown>>(antwort: T): T {
  const zeilen = (antwort as { gesellschafter?: unknown }).gesellschafter;
  if (!Array.isArray(zeilen) || zeilen.length === 0) return antwort;
  const stand = (antwort as { stand?: { ergebnis?: unknown; stammkapitalEur?: unknown } | null }).stand;
  if (stand && stand.ergebnis !== "LISTE") return antwort;
  return { ...antwort, gesellschafter: zeilenMitAnteil(zeilen as AnteilZeile[], stand?.stammkapitalEur) };
}

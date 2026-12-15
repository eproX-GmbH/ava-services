// Kurzweg-Vorgaenge: Vorgaenge, in denen je Firma NUR das Handelsregister (samt
// Gesellschafterliste) gelesen wird, ohne Website, Profil, Kontakte, E-Mail und
// Jahresabschluesse. Sie entstehen ohne Zutun des Nutzers oder nebenher:
//
//   gesellschafterlisten:<Nutzer>:<Monat>   stuendliche Nachholung, Entscheider-Werkzeug
//   entscheider-kette:<Nutzer>:<Monat>      Listen der Holdings ausserhalb des Bestands
//   verflechtungen:<Kontext>                Beteiligungsnetz einer Firma
//   vorpruefung:<Strecke>:<Nutzer>:<Monat>  Lead-Pruefung der Kontaktstrecke
//   register-kurzabruf:<Id>                 Register-Kurzabruf ohne eigenen Vorgang
//
// Befund 2026-12-15 (Umsetzungskatalog 2026-12-13, B14): Die Pipeline-Ansicht zeigte fuer jede
// Firma eines solchen Vorgangs die uebrigen Stufen als "wartet" (keine Zeile = pending). Die
// Wiederaufnahme der Desktop-App hielt sie fuer haengengeblieben und stiess sie ueber die
// Retry-Route an: volle Website-, Profil-, Kontakt- (mit Apify), E-Mail- und
// Publikationslaeufe fuer jede Firma, die die Nachholung anfasste, bei jedem App-Start und
// alle 15 Minuten. Ein Retry der Registerstufe loeste zudem die ganze Kaskade aus.
//
// Regel: In einem Kurzweg-Vorgang ist nur die Registerstufe geplant. Eine andere Stufe, die
// dort nur "wartet", gilt in der Pipeline-Ansicht als uebersprungen; die Wiederaufnahme findet
// sie dann nicht mehr, gleich welche App-Version fragt.
//
// Die Retry-Route bleibt bewusst unveraendert: Auffrischung, "Website festlegen" und das
// Werkzeug retry_stage nehmen den juengsten Vorgang einer Firma nur als Traeger fuer einen
// gewollten Lauf, und das kann ein Kurzweg-Vorgang sein. Eine Sperre dort haette diese Laeufe
// abgewiesen (die Registerstufe einer Firma waere nach einer Nachholung nie mehr aufgefrischt
// worden).

const KURZWEG = /^(gesellschafterlisten|entscheider-kette|verflechtungen|vorpruefung|register-kurzabruf):/;

export function istKurzwegVorgang(transactionId: string | null | undefined): boolean {
  return typeof transactionId === "string" && KURZWEG.test(transactionId);
}

/** Die einzige geplante Stufe eines Kurzweg-Vorgangs (Name wie in der Pipeline-Ansicht). */
export const KURZWEG_STUFE = "structuredContent";

type Zelle = { state: string; updatedAt?: string | null; errorCount?: number };

/**
 * Zellen einer Firma fuer die Pipeline-Ansicht eines Kurzweg-Vorgangs: Eine nicht geplante
 * Stufe, die nur "wartet", ist uebersprungen. Laeuft sie gerade oder hat sie ein Ergebnis
 * (aus einem frueheren, ungewollten Anstoss), bleibt das sichtbar.
 */
export function kurzwegZellen<T extends Record<string, Zelle>>(zellen: T): T {
  const out: Record<string, Zelle> = { ...zellen };
  for (const [stufe, zelle] of Object.entries(zellen)) {
    if (stufe === KURZWEG_STUFE || stufe === "masterData") continue;
    if (zelle.state === "pending") out[stufe] = { ...zelle, state: "skipped", errorCount: 0 };
  }
  return out as T;
}

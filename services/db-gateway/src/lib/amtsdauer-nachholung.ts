// Amtsdauer nachlesen ("Geschäftsführer seit", PM-2026-0107).
//
// Seit wann jemand Geschaeftsfuehrer ist, steht nur im chronologischen Abdruck. Den lud AVA bisher
// ausschliesslich fuer Kontaktstrecken; auf den Karten der uebrigen Firmen fehlte die Angabe. Der
// stuendliche Takt der Gesellschafterlisten (gesellschafterliste-nachholung.ts) liest ihn jetzt nach:
//
//   * erst, wenn dem Nutzer keine Gesellschafterliste mehr fehlt: Ein laufender Import und fehlende
//     Listen haben im Registerportal (60 Abfragen je Stunde) Vorrang;
//   * nur HRB-Firmen aus seinem Bestand mit frischem Registerinhalt. Dann kostet der Abdruck zwei
//     Abfragen, und sonst aendert sich an der Firma nichts;
//   * zuletzt gelesene Firmen zuerst, hoechstens AMTSDAUER_JE_NUTZER je Takt. Ist der Abdruck
//     gelesen, ruht die Firma ABDRUCK_SPERRE_TAGE, auch wenn er kein Datum nennt.
//
// Gelesen und zugeordnet wird beim Nutzer (Marker "bestelldatum", register-kurzabruf.ts).

import type { Gedaechtnis } from "./gesellschafterliste-nachholung";
import { ABDRUCK_SPERRE_TAGE } from "./kontaktstrecke/register-kurzabruf";

/** Firmen je Nutzer und Takt: zwoelf von 60 Abfragen, die uebrigen bleiben fuer die eigentliche Arbeit. */
export const AMTSDAUER_JE_NUTZER = 6;
/** Kam kein Abdruck, wird frueh genug, aber nicht jede Stunde erneut gefragt. */
const SPERRE_MS = 24 * 3_600_000;

type Abfrage = { query: (sql: string, werte?: unknown[]) => Promise<{ rows: unknown[] }> };

/** Schluessel im Gedaechtnis des Takts; getrennt von den Listen derselben Firma. */
const schluessel = (companyId: string): string => `amtsdauer|${companyId}`;

/**
 * Firmen, bei denen zu mindestens einer Person der Leitung weder Bestelldatum noch Untergrenze
 * bekannt ist und der Abdruck nicht schon gelesen wurde. Prokuristen allein loesen nichts aus.
 * Ueber to_jsonb, damit die Abfrage auch ohne die nachtraeglich angelegten Spalten laeuft.
 */
export async function firmenOhneAmtsdauer(q: Abfrage, companyIds: string[], hoechstens: number): Promise<string[]> {
  if (companyIds.length === 0 || hoechstens <= 0) return [];
  const r = await q.query(
    `SELECT s."companyId"
       FROM "StructuredContent" s
      WHERE s."companyId" = ANY($1::text[])
        AND s."updatedAt" > NOW() - interval '29 days'
        AND EXISTS (
          SELECT 1 FROM "ManagingDirector" m
           WHERE m."companyId" = s."companyId"
             AND COALESCE(to_jsonb(m)->>'bestelltAm', to_jsonb(m)->>'bestelltSpaetestens') IS NULL
             AND COALESCE(to_jsonb(m)->>'rolle', '') !~* 'prokur'
             AND NOT COALESCE((to_jsonb(s)->>'abdruckGelesenAm')::timestamptz > NOW() - make_interval(days => $2::int)
                              AND m."createdAt" <= (to_jsonb(s)->>'abdruckGelesenAm')::timestamptz, FALSE))
      ORDER BY s."updatedAt" DESC
      LIMIT $3`,
    [companyIds, ABDRUCK_SPERRE_TAGE, hoechstens],
  );
  return (r.rows as Array<{ companyId: string }>).map((z) => z.companyId);
}

/** Auswahl fuer einen Nutzer: ohne die in den letzten Stunden schon gefragten Firmen. Merkt sich die Wahl. */
export async function amtsdauerAuswahl(suche: (ids: string[], hoechstens: number) => Promise<string[]>, bestand: string[], gedaechtnis: Gedaechtnis, jetzt: number): Promise<string[]> {
  const frei = bestand.filter((id) => {
    const e = gedaechtnis.get(schluessel(id));
    return /^[A-Z0-9]+_HRB_/.test(id) && (!e || jetzt - e.am >= SPERRE_MS);
  });
  const auswahl = (await suche(frei, AMTSDAUER_JE_NUTZER)).slice(0, AMTSDAUER_JE_NUTZER);
  for (const id of auswahl) gedaechtnis.set(schluessel(id), { am: jetzt, mal: (gedaechtnis.get(schluessel(id))?.mal ?? 0) + 1 });
  return auswahl;
}

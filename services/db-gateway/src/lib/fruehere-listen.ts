// Fruehere Gesellschafterlisten von selbst nachlesen (Joyce 2027-01-01, PM-2026-0092).
//
// "Gesellschafter seit mindestens 2 Jahren" stand bei Menschen, die es seit 15 Jahren sind: Die
// gueltige Liste ist eben zwei Jahre alt, und aeltere las AVA nur auf Knopfdruck. Jetzt fragt der
// Gateway je Firma einmal nach bis zu drei frueheren Listen. Gelesen wird beim Nutzer, in einem
// eigenen Auftrag nach der gueltigen Liste und nach seinen Importen (Producer,
// gesellschafterliste-lauf.ts): Eine aeltere Liste haelt die gueltige nie auf und aendert ihren Stand
// nicht.
//
// Erledigt ist eine Firma, wenn der Producer den Abschluss meldet (Tabelle
// "GesellschafterlisteFruehere") oder schon drei fruehere Listen gespeichert sind. Kommt spaeter eine
// neue gueltige Liste, ist die bisherige die juengste fruehere und laengst gelesen.

import { logger } from "./logger";

/** So viele fruehere Listen liest AVA von selbst; mehr holt der Knopf im Reiter. */
export const FRUEHERE_VON_SELBST = 3;
/** Technisch gescheiterte Versuche werden erst nach dieser Zeit wiederholt. */
export const FRUEHERE_FEHLER_TAGE = 7;
/** Firmen je Nutzer und Takt der Nachholung: eine kostet bis zu 13 von 60 Portalabfragen je Stunde. */
export const FRUEHERE_JE_NUTZER = 2;

type Q = { query: (sql: string, werte?: unknown[]) => Promise<{ rows: unknown[] }> };

/** Vertrag mit structured-content (infrastructure/utils/gateway-client.ts, `FruehereNachlesen`). */
export interface Nachlesen {
  hoechstens: number;
  /** Daten der schon gelesenen frueheren Listen (JJJJ-MM-TT). */
  gelesen: string[];
  /** Die heutigen Gesellschafter: Steht keiner mehr in einer Liste, lohnen noch aeltere nicht. */
  gesellschafter: Array<{ typ: "PERSON" | "FIRMA"; name: string }>;
}

const ERLEDIGT = `"fehler" IS NULL OR "geprueftAt" > NOW() - make_interval(days => $2::int)`;

/** Firmen, bei denen die frueheren Listen geprueft sind (oder ein Fehlversuch noch ruht). */
async function erledigt(gateway: Q, companyIds: string[]): Promise<Set<string>> {
  const r = await gateway.query(`SELECT "companyId" FROM "GesellschafterlisteFruehere" WHERE "companyId" = ANY($1::text[]) AND (${ERLEDIGT})`, [companyIds, FRUEHERE_FEHLER_TAGE]);
  return new Set((r.rows as Array<{ companyId: string }>).map((z) => z.companyId));
}

/**
 * Soll AVA bei dieser Firma fruehere Listen nachlesen? null = nein (erledigt, oder es laesst sich
 * gerade nicht feststellen). Ohne gueltige Liste ist die Antwort ja, mit leerer Zuordnung: Der
 * Producer liest sie erst und kennt die heutigen Gesellschafter dann selbst.
 */
export async function nachlesenFuer(gateway: Q, masterData: Q, companyId: string): Promise<Nachlesen | null> {
  try {
    if ((await erledigt(gateway, [companyId])).has(companyId)) return null;
    const r = await masterData.query(
      `SELECT to_char(b."listeDatum", 'YYYY-MM-DD') AS d, b."listeDatum" = s."listeDatum" AS gueltig, b.typ,
              COALESCE(CASE WHEN b.typ = 'PERSON' THEN b."personName" ELSE b."gesellschafterFirmaText" END, '') AS name
         FROM "Shareholding" b
         JOIN "ShareholderListCheck" s ON s."companyId" = b."companyId" AND s.ergebnis = 'LISTE' AND b."listeDatum" <= s."listeDatum"
        WHERE b."companyId" = $1`,
      [companyId],
    );
    const zeilen = r.rows as Array<{ d: string; gueltig: boolean; typ: string; name: string }>;
    const gelesen = [...new Set(zeilen.filter((z) => !z.gueltig).map((z) => z.d))].sort().reverse();
    const hoechstens = FRUEHERE_VON_SELBST - gelesen.length;
    if (hoechstens <= 0) return null;
    return {
      hoechstens,
      gelesen,
      gesellschafter: zeilen.filter((z) => z.gueltig && z.name).map((z) => ({ typ: z.typ === "PERSON" ? ("PERSON" as const) : ("FIRMA" as const), name: z.name })),
    };
  } catch (err) {
    logger.warn({ companyId, err: (err as Error).message }, "[verflechtungen] fruehere Listen: Stand nicht lesbar");
    return null;
  }
}

/** Firmen mit gueltiger Liste, deren fruehere noch niemand geprueft hat; zuletzt gelesene zuerst. */
export async function firmenOhneFruehere(gateway: Q, masterData: Q, companyIds: string[], hoechstens: number): Promise<string[]> {
  if (companyIds.length === 0 || hoechstens <= 0) return [];
  const fertig = await erledigt(gateway, companyIds);
  const offen = companyIds.filter((id) => !fertig.has(id));
  if (offen.length === 0) return [];
  const r = await masterData.query(
    `SELECT s."companyId" FROM "ShareholderListCheck" s
      WHERE s."companyId" = ANY($1::text[]) AND s.ergebnis = 'LISTE'
        AND (SELECT count(DISTINCT b."listeDatum") FROM "Shareholding" b WHERE b."companyId" = s."companyId" AND b."listeDatum" < s."listeDatum") < $2::int
      ORDER BY s."geprueftAt" DESC
      LIMIT $3`,
    [offen, FRUEHERE_VON_SELBST, hoechstens],
  );
  return (r.rows as Array<{ companyId: string }>).map((z) => z.companyId);
}

/** Abschlussmeldung des Producers festhalten. Ein Fehlversuch nimmt einen erledigten Stand nicht zurueck. */
export async function fruehereVermerken(gateway: Q, p: { companyId: string; listen: number; fehler: string | null }): Promise<void> {
  await gateway.query(
    `INSERT INTO "GesellschafterlisteFruehere" ("companyId","geprueftAt","listen","fehler") VALUES ($1, NOW(), $2, $3)
     ON CONFLICT ("companyId") DO UPDATE SET "geprueftAt" = NOW(), "listen" = "GesellschafterlisteFruehere"."listen" + EXCLUDED."listen",
       "fehler" = CASE WHEN "GesellschafterlisteFruehere"."fehler" IS NULL THEN NULL ELSE EXCLUDED."fehler" END`,
    [p.companyId, Math.max(0, Math.trunc(p.listen) || 0), p.fehler],
  );
}

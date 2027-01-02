// Firmen-Verflechtungen V4 (docs/PLAN_VERFLECHTUNGEN.md §4 Nr. 6, §8 Nr. 4/5):
// Rekursion ueber Firmen-Gesellschafter OHNE LLM im Gateway. Das Auslesen der
// Listen bleibt beim structured-content-Producer des Nutzers; hier laufen nur
// Buchhaltung und Ansto:
//
//   Liste kommt an  → Firmen-Gesellschafter zu companyIds aufloesen (Original-
//                     Regel wie im Register-Delta) → master-data speichert →
//                     Kontext bestimmen (offener Besuch oder neuer Wurzel-
//                     kontext) → Kinder in die Besuchsliste → master-data
//                     stoesst structured-content fuer den Nutzer an (Marker
//                     "verflechtungen": nur Register + Liste, keine Folge-
//                     Producer) → unbekannte Firmen: Register-Refresh und
//                     spaeter erneut anstossen (Cron).
//
// Notbremsen: automatischer Lauf je Pool-Firma eine Ebene (AUTO_TIEFE), auf
// Wunsch bis MAX_TIEFE Ebenen und MAX_FIRMEN Firmen je Kontext; `ohneBremse`
// hebt beide auf (grosse Konstrukte, ausdruecklich bestaetigt).

import type pg from "pg";
import { logger } from "./logger";
import { gerichtImBestand } from "./gerichte";
import { companyIdAus } from "./register-ids";
import { masterData, refreshAnfordern } from "./register-jobs";

export const AUTO_TIEFE = 1;
/** Sperre wie bei allen Producern: eine Gesellschafterliste wird fruehestens nach 30 Tagen erneut gelesen. */
export const LISTE_SPERRE_TAGE = 30;
/** "Keine Liste im Registerordner" kann sich schnell aendern (neue Firma, Nachreichung): kuerzere Sperre. */
export const KEINE_SPERRE_TAGE = 7;
/** Hoechstens so viele fruehere Listen je Lauf (wie im Producer). */
export const FRUEHERE_HOECHSTENS = 8;
/**
 * Stand des Listen-Lesers fuer KEINE (B34, PM-2026-0081): Der Leser vor v0.1.1026 uebersah Listen,
 * die im Registerordner unter Datumsordnern liegen. Ein KEINE von davor gilt deshalb als offen.
 * Nur anheben, wenn der Leser Listen findet, die er vorher uebersah; fuer Verwerfungen gilt LESER_STAND
 * (gesellschafterliste-nachholung.ts).
 */
export const KEINE_GILT_AB = "2026-12-31T00:00:00+01:00";
export const MAX_TIEFE = 6;
export const MAX_FIRMEN = 200;
/** Firmen ohne Registereintrag in master-data: so lange wird nachgezogen. */
const WARTE_TAGE = 14;
const NACHZIEH_MIN_ALTER_MS = 20 * 60_000;
/**
 * Ausfaelle beim Lesen (PM-2027-0134): Das Registerportal antwortete nicht oder der Stammdatendienst
 * nahm die Liste nicht an. Der Besuch wird geparkt statt abgeschlossen und nach AUSFALL_PAUSE_MS
 * erneut angestossen, hoechstens AUSFALL_HOECHSTENS-mal. Vorher galt die Holding danach als
 * "erledigt"; ihre Liste holte niemand mehr nach, weil die Nachholung nur Firmen im Bestand liest.
 */
export const AUSFALL_HOECHSTENS = 5;
const AUSFALL_PAUSE_MS = 6 * 3_600_000;
const AUSFALL_GRUND = /^Ausfall (\d+): /;
/** Angestossen und seither ohne Ergebnis: nach dieser Zeit nachsehen, ob die Liste laengst vorliegt. */
const OHNE_RUECKMELDUNG_MS = 3 * 3_600_000;
/** ... und nach dieser erneut anstossen (die App war aus, der Auftrag ging verloren). */
const VERSCHOLLEN_MS = 48 * 3_600_000;
const VERSCHOLLEN_JE_TAKT = 20;

/** Gibt sich dieser Fehler von selbst? Modell, Gericht oder Dokumentformat nicht, ein stilles Portal schon. */
export function istAusfall(fehler: string | null | undefined): boolean {
  return /Registerportal hat bei|Stundenbudget|Zeit(?:ü|ue)berschreitung|nicht erreichbar|Baumknoten fehlt|nimmt gerade keine Abfragen an|antwortet 5\d\d/i.test(fehler ?? "");
}

type Q = { query: pg.Pool["query"] };

export type Firma = { companyId: string; gericht: string; art: string; nummer: string; zusatz: string; name: string };

const BERLIN = "Berlin (Charlottenburg)";

type ListeRoh = { gesellschafter?: Array<Record<string, unknown>>; [k: string]: unknown };

/**
 * Firmen-Gesellschafter zur companyId aufloesen. Regel wie im Register-Delta
 * (`companyIdAus`): Gericht in der Schreibweise des Bestands (gerichte.ts: aus
 * "Amtsgericht Charlottenburg" wird "Berlin (Charlottenburg)"), Art HRA/HRB, Nummer mit
 * optionalem Zusatz ("100 FL"). Berlin nennt hinter jeder Nummer ein "B"; der Bestand fuehrt es nicht. Was nicht eindeutig ist, bleibt ohne Id
 * (master-data behaelt die Zeile als Text, ohne Kante).
 */
export function loeseFirmenAuf(liste: ListeRoh): { liste: ListeRoh; firmen: Firma[] } {
  const firmen = new Map<string, Firma>();
  const zeilen = (liste.gesellschafter ?? []).map((g) => {
    if (g.typ !== "FIRMA") return g;
    const gericht = gerichtImBestand(g.registerGericht as string | null | undefined);
    const art = String(g.registerArt ?? "").toUpperCase().trim();
    const m = /^(\d{1,7})\s*([A-Z]{1,3})?$/i.exec(String(g.registerNummer ?? "").trim());
    if (!gericht || !/^HR[AB]$/.test(art) || !m) return { ...g, gesellschafterCompanyId: null };
    const nummer = String(Number(m[1]));
    const buchstaben = (m[2] ?? "").toUpperCase();
    const zusatz = gericht === BERLIN && buchstaben === "B" ? "" : buchstaben;
    const companyId = companyIdAus(gericht, art, nummer, zusatz);
    firmen.set(companyId, { companyId, gericht, art, nummer, zusatz, name: String(g.name ?? "") });
    return { ...g, gesellschafterCompanyId: companyId };
  });
  return { liste: { ...liste, gesellschafter: zeilen }, firmen: [...firmen.values()] };
}

type Kontext = {
  kontext: string;
  tenantId: string;
  ursprungCompanyId: string;
  transactionId: string;
  quelleTransactionId: string | null;
  userId: string | null;
  maxTiefe: number;
  maxFirmen: number;
  ohneBremse: boolean;
};

export type Anstoss = { userId?: string; angestossen: string[]; geparkt: string[]; unbekannt: string[]; marker?: string[] };

/**
 * Zusatz-Marker fuer den Kurzweg (services-Kopf des Ausloesers, neben "structured-content"
 * und "verflechtungen"). Der structured-content-Producer wertet sie aus:
 *   "bestelldatum"              zusaetzlich den chronologischen Abdruck laden und daraus das
 *                               Bestelldatum der Personen ergaenzen, ersatzweise die Untergrenze
 *                               "spaetestens seit" (1 bis 2 Portalabfragen mehr)
 *   "ohne-gesellschafterliste"  die Gesellschafterliste in diesem Lauf nicht laden
 * Ohne Marker laeuft der Kurzweg wie bisher. Aeltere Producer ignorieren die Marker.
 */
export const KURZWEG_MARKER = ["bestelldatum", "ohne-gesellschafterliste"] as const;
export type KurzwegMarker = (typeof KURZWEG_MARKER)[number];

/**
 * Kurzweg anstossen: master-data legt den Vorgang an (oder erweitert ihn) und veroeffentlicht
 * fuer den Nutzer nur den Register-Trigger mit dem Marker "verflechtungen" (Register und
 * Gesellschafterliste, keine Folge-Producer), dazu die Zusatz-Marker. Hoechstens 200 Firmen
 * je Aufruf. Die Antwort nennt die uebernommenen Zusatz-Marker; fehlt `marker`, kennt
 * master-data sie noch nicht (aelterer Stand) und der Lauf ist ein gewoehnlicher Kurzweg.
 */
export async function kurzwegAnstossen(p: {
  tenantId: string;
  userId?: string | null;
  quelleTransactionId?: string | null;
  transaction: { id: string; name: string };
  companyIds: string[];
  marker?: readonly KurzwegMarker[];
  /**
   * „vorpruefung“ (Kontaktstrecke): Die Firmen werden nur geprueft, nicht in den Bestand des
   * Nutzers genommen. Sie zaehlen nicht als aktive Firma (eigener Zaehler je Monat) und
   * erscheinen nicht in seiner Firmenliste.
   */
  zweck?: "vorpruefung" | "nachholung";
}): Promise<Anstoss> {
  const marker = KURZWEG_MARKER.filter((m) => (p.marker ?? []).includes(m));
  return masterData<Anstoss>("POST", "/internal/verflechtungen/anstossen", {
    tenantId: p.tenantId,
    userId: p.userId ?? undefined,
    quelleTransactionId: p.quelleTransactionId ?? undefined,
    transaction: p.transaction,
    companyIds: p.companyIds,
    ...(marker.length > 0 ? { marker } : {}),
    ...(p.zweck ? { zweck: p.zweck } : {}),
  });
}

function kontextName(ursprungName: string | null, ursprungCompanyId: string): string {
  return `Verflechtungen ${ursprungName?.trim() || ursprungCompanyId}`.slice(0, 200);
}

async function ladeKontext(q: Q, kontext: string): Promise<Kontext | null> {
  const r = await q.query<Kontext>(`SELECT * FROM "VerflechtungKontext" WHERE "kontext" = $1`, [kontext]);
  return r.rows[0] ?? null;
}

/** master-data stoesst structured-content (Marker "verflechtungen") fuer den Nutzer an. */
async function anstossen(k: Kontext, companyIds: string[], ursprungName: string | null): Promise<Anstoss> {
  return kurzwegAnstossen({
    tenantId: k.tenantId,
    userId: k.userId,
    quelleTransactionId: k.quelleTransactionId,
    transaction: { id: k.transactionId, name: kontextName(ursprungName, k.ursprungCompanyId) },
    companyIds,
  });
}

async function statusSetzen(q: Q, kontext: string, companyIds: string[], status: string, grund: string | null = null): Promise<void> {
  if (companyIds.length === 0) return;
  // Beim erneuten Anstoss bleibt der Zaehler der Ausfaelle stehen.
  await q.query(
    `UPDATE "VerflechtungBesuch" SET "status" = $3, "grund" = CASE WHEN $3 = 'angestossen' AND "grund" LIKE 'Ausfall %' THEN "grund" ELSE $4 END, "aktualisiertAt" = NOW()
      WHERE "kontext" = $1 AND "companyId" = ANY($2::text[])`,
    [kontext, companyIds, status, grund],
  );
}

/** Nach einem Ausfall parken, beim letzten Mal abschliessen. */
async function ausfallVermerken(q: Q, kontext: string, companyId: string, bisher: string | null, fehler: string): Promise<void> {
  const n = Number(AUSFALL_GRUND.exec(bisher ?? "")?.[1] ?? 0) + 1;
  if (n >= AUSFALL_HOECHSTENS) return statusSetzen(q, kontext, [companyId], "erledigt", "FEHLER");
  await statusSetzen(q, kontext, [companyId], "geparkt", `Ausfall ${n}: ${fehler}`.slice(0, 300));
}

/** Gueltige Listen, die schon vorliegen: Firma → ihre Firmen-Gesellschafter. Leer bei KEINE. */
export type VorhandeneListen = (companyIds: string[]) => Promise<Map<string, Firma[]>>;

/**
 * Welche dieser Firmen muessen nicht gelesen werden (PM-2027-0134)? Haelt eine Holding mehrere Firmen
 * des Bestands, ist ihre Liste beim zweiten Mal schon da. Bisher stiess AVA den Registerabruf trotzdem
 * an; der Leser meldete nichts ("nicht faellig"), der Besuch blieb fuer immer offen, und von der
 * Holding aus ging es nicht weiter. Im Zweifel fehlt eine Firma im Ergebnis, dann wird sie gelesen.
 */
export async function vorhandeneListen(companyIds: string[]): Promise<Map<string, Firma[]>> {
  const da = new Map<string, Firma[]>();
  if (companyIds.length === 0) return da;
  try {
    const due = await masterData<{ companyIds: string[] }>("POST", "/internal/companies/shareholders/due", { companyIds, aelterAlsTage: LISTE_SPERRE_TAGE, keineAelterAlsTage: KEINE_SPERRE_TAGE, keineVor: KEINE_GILT_AB });
    const faellig = new Set(due.companyIds);
    const frisch = companyIds.filter((id) => !faellig.has(id));
    if (frisch.length === 0) return da;
    const { getMasterDataPool } = await import("./discovery");
    const r = await getMasterDataPool().query<{ companyId: string; halter: string[] | null }>(
      `SELECT s."companyId", array_agg(DISTINCT b."gesellschafterCompanyId") FILTER (WHERE b."gesellschafterCompanyId" IS NOT NULL) AS halter
         FROM "ShareholderListCheck" s
         LEFT JOIN "Shareholding" b ON b."companyId" = s."companyId" AND b."listeDatum" = s."listeDatum" AND s.ergebnis = 'LISTE'
        WHERE s."companyId" = ANY($1::text[]) AND s.ergebnis IN ('LISTE', 'KEINE')
        GROUP BY s."companyId"`,
      [frisch],
    );
    for (const z of r.rows) da.set(z.companyId, (z.halter ?? []).map((companyId) => ({ companyId, gericht: "", art: "", nummer: "", zusatz: "", name: "" })));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "[verflechtungen] vorhandene Listen nicht abfragbar, Abruf wie bisher");
    return new Map();
  }
  return da;
}

/** Ergebnis eines Anstosses in die Besuchsliste uebernehmen. */
async function anstossVerbuchen(q: Q, k: Kontext, a: Anstoss, firmen: Map<string, Firma>): Promise<void> {
  if (a.userId && !k.userId) await q.query(`UPDATE "VerflechtungKontext" SET "userId" = $2 WHERE "kontext" = $1`, [k.kontext, a.userId]);
  await statusSetzen(q, k.kontext, a.angestossen, "angestossen");
  await statusSetzen(q, k.kontext, a.geparkt, "geparkt", "Kontingent erschoepft");
  await statusSetzen(q, k.kontext, a.unbekannt, "wartetRegister", "Firma noch nicht in den Stammdaten");
  const refresh = a.unbekannt.map((id) => firmen.get(id)).filter((f): f is Firma => !!f && /^\d+$/.test(f.nummer));
  if (refresh.length > 0) {
    const n = await refreshAnfordern(q, refresh.map((f) => ({ gericht: f.gericht, art: f.art, nummer: Number(f.nummer), zusatz: f.zusatz, hinweis: f.name })), "verflechtungen", 1);
    logger.info({ kontext: k.kontext, firmen: refresh.length, jobs: n }, "[verflechtungen] Register-Refresh fuer unbekannte Firmen-Gesellschafter");
  }
}

/**
 * Nach einer gespeicherten Liste (oder KEINE/UNSICHER/FEHLER): alle offenen Besuche dieser Firma im
 * Tenant abschliessen (nach einem Ausfall parken) und die Firmen-Gesellschafter als Kinder anstossen.
 * Ohne offenen Besuch entsteht ein Wurzelkontext mit AUTO_TIEFE (automatischer Lauf je Pool-Firma);
 * ebenso, wenn der eigene Vorgang der Firma die Liste brachte und sie nur nebenbei als Halterin einer
 * anderen Firma offen stand, sonst blieben ihre eigenen Halter ungelesen.
 */
export async function nachListe(
  q: Q,
  p: { tenantId: string; companyId: string; ursprungName: string | null; quelleTransactionId: string | null; firmen: Firma[]; ergebnis: "LISTE" | "KEINE" | "UNSICHER" | "FEHLER"; fehler?: string | null },
  vorhandene: VorhandeneListen = vorhandeneListen,
): Promise<void> {
  const offen = await offeneBesuche(q, p.tenantId, p.companyId);
  for (const b of offen) {
    if (p.ergebnis === "FEHLER" && istAusfall(p.fehler)) {
      await ausfallVermerken(q, b.kontext, p.companyId, b.grund, p.fehler!);
      continue;
    }
    await statusSetzen(q, b.kontext, [p.companyId], "erledigt", p.ergebnis === "LISTE" ? null : p.ergebnis);
    if (p.ergebnis !== "LISTE") continue;
    const k = await ladeKontext(q, b.kontext);
    if (k) await kinderAnstossen(q, k, b.tiefe, p.firmen, p.ursprungName, vorhandene);
  }
  if (p.ergebnis !== "LISTE" || p.firmen.length === 0) return; // nichts zu rekursieren
  const eigenerVorgang = !!p.quelleTransactionId && !p.quelleTransactionId.startsWith("verflechtungen:");
  if (offen.length > 0 && !eigenerVorgang) return;

  const kontext = `${p.companyId}:${Date.now().toString(36)}`;
  const k: Kontext = {
    kontext,
    tenantId: p.tenantId,
    ursprungCompanyId: p.companyId,
    transactionId: `verflechtungen:${kontext}`,
    quelleTransactionId: p.quelleTransactionId,
    userId: null,
    maxTiefe: AUTO_TIEFE,
    maxFirmen: MAX_FIRMEN,
    ohneBremse: false,
  };
  await q.query(
    `INSERT INTO "VerflechtungKontext" ("kontext","tenantId","ursprungCompanyId","transactionId","quelleTransactionId","userId","maxTiefe","maxFirmen","ohneBremse")
     VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,FALSE)`,
    [k.kontext, k.tenantId, k.ursprungCompanyId, k.transactionId, k.quelleTransactionId, k.maxTiefe, k.maxFirmen],
  );
  await q.query(`INSERT INTO "VerflechtungBesuch" ("kontext","companyId","tiefe","status") VALUES ($1,$2,0,'erledigt')`, [k.kontext, p.companyId]);
  await kinderAnstossen(q, k, 0, p.firmen, p.ursprungName, vorhandene);
}

type OffenerBesuch = { kontext: string; tiefe: number; grund: string | null };

async function offeneBesuche(q: Q, tenantId: string, companyId: string): Promise<OffenerBesuch[]> {
  const r = await q.query<OffenerBesuch>(
    `SELECT b."kontext", b."tiefe", b."grund" FROM "VerflechtungBesuch" b JOIN "VerflechtungKontext" k ON k."kontext" = b."kontext"
     WHERE b."companyId" = $1 AND k."tenantId" = $2 AND b."status" = 'angestossen' ORDER BY b."aktualisiertAt" DESC LIMIT 50`,
    [companyId, tenantId],
  );
  return r.rows;
}

/**
 * Der Leser hat die Liste nicht gelesen, weil sie schon vorliegt ("nicht faellig"): offene Besuche
 * abschliessen und mit den bekannten Firmen-Gesellschaftern weitermachen. Wirft nie.
 */
export async function ohneLesungAbschliessen(q: Q, tenantId: string, companyId: string, vorhandene: VorhandeneListen = vorhandeneListen): Promise<number> {
  try {
    const offen = await offeneBesuche(q, tenantId, companyId);
    if (offen.length === 0) return 0;
    const firmen = (await vorhandene([companyId])).get(companyId);
    if (!firmen) return 0;
    for (const b of offen) {
      await statusSetzen(q, b.kontext, [companyId], "erledigt");
      const k = await ladeKontext(q, b.kontext);
      if (k) await kinderAnstossen(q, k, b.tiefe, firmen, null, vorhandene);
    }
    return offen.length;
  } catch (err) {
    logger.warn({ companyId, err: (err as Error).message }, "[verflechtungen] Besuch ohne Lesung nicht abgeschlossen");
    return 0;
  }
}

/**
 * Firmen-Gesellschafter einer Firma besuchen. Wessen Liste schon vorliegt, der ist sofort erledigt, und
 * es geht ohne Registerabruf eine Ebene weiter; alle anderen werden angestossen.
 */
async function kinderAnstossen(q: Q, k: Kontext, tiefe: number, firmen: Firma[], ursprungName: string | null, vorhandene: VorhandeneListen): Promise<void> {
  let ebene = firmen;
  for (let kinderTiefe = tiefe + 1; ebene.length > 0; kinderTiefe++) {
    // Notbremsen
    if (!k.ohneBremse && kinderTiefe > k.maxTiefe) {
      logger.info({ kontext: k.kontext, tiefe: kinderTiefe }, "[verflechtungen] Tiefengrenze erreicht");
      return;
    }
    const anzahl = Number((await q.query<{ n: string }>(`SELECT count(*)::text AS n FROM "VerflechtungBesuch" WHERE "kontext" = $1`, [k.kontext])).rows[0]?.n ?? 0);
    let budget = k.ohneBremse ? Number.MAX_SAFE_INTEGER : Math.max(0, k.maxFirmen - anzahl);

    // Kinder in die Besuchsliste (jede Firma je Kontext nur einmal)
    const neu: Firma[] = [];
    for (const f of ebene) {
      if (budget <= 0) {
        logger.info({ kontext: k.kontext, companyId: f.companyId }, "[verflechtungen] Firmengrenze erreicht");
        break;
      }
      const r = await q.query(
        `INSERT INTO "VerflechtungBesuch" ("kontext","companyId","tiefe","status","gericht","art","nummer","zusatz")
         VALUES ($1,$2,$3,'offen',$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [k.kontext, f.companyId, kinderTiefe, f.gericht, f.art, f.nummer, f.zusatz],
      );
      if ((r.rowCount ?? 0) > 0) {
        neu.push(f);
        budget--;
      }
    }
    if (neu.length === 0) return;

    const da = await vorhandene(neu.map((f) => f.companyId));
    await statusSetzen(q, k.kontext, neu.filter((f) => da.has(f.companyId)).map((f) => f.companyId), "erledigt");
    const lesen = neu.filter((f) => !da.has(f.companyId));
    if (lesen.length > 0) {
      try {
        const a = await anstossen(k, lesen.map((f) => f.companyId), ursprungName);
        await anstossVerbuchen(q, k, a, new Map(lesen.map((f) => [f.companyId, f])));
        logger.info({ kontext: k.kontext, tiefe: kinderTiefe, vorhanden: da.size, angestossen: a.angestossen.length, unbekannt: a.unbekannt.length, geparkt: a.geparkt.length }, "[verflechtungen] Kinder angestossen");
      } catch (err) {
        await statusSetzen(q, k.kontext, lesen.map((f) => f.companyId), "geparkt", `Anstoss fehlgeschlagen: ${(err as Error).message}`.slice(0, 300));
        logger.warn({ kontext: k.kontext, err: (err as Error).message }, "[verflechtungen] Anstoss fehlgeschlagen, wird nachgezogen");
      }
    }
    ebene = [...da.values()].flat();
  }
}

/** Auf Wunsch (App, Chat): tieferer Lauf ab einer Firma; die Wurzel wird neu angestossen. */
export async function kontextAnlegen(
  q: Q,
  p: { tenantId: string; userId: string; companyId: string; ursprungName: string | null; maxTiefe?: number; ohneBremse?: boolean; fruehere?: number },
): Promise<{ kontext: string; transactionId: string; angestossen: boolean; unbekannt: boolean }> {
  const kontext = `${p.companyId}:${Date.now().toString(36)}`;
  const k: Kontext = {
    kontext,
    tenantId: p.tenantId,
    ursprungCompanyId: p.companyId,
    transactionId: `verflechtungen:${kontext}`,
    quelleTransactionId: null,
    userId: p.userId,
    maxTiefe: Math.min(Math.max(p.maxTiefe ?? MAX_TIEFE, 1), 12),
    maxFirmen: MAX_FIRMEN,
    ohneBremse: p.ohneBremse === true,
  };
  await q.query(
    `INSERT INTO "VerflechtungKontext" ("kontext","tenantId","ursprungCompanyId","transactionId","quelleTransactionId","userId","maxTiefe","maxFirmen","ohneBremse")
     VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8)`,
    [k.kontext, k.tenantId, k.ursprungCompanyId, k.transactionId, k.userId, k.maxTiefe, k.maxFirmen, k.ohneBremse],
  );
  await q.query(`INSERT INTO "VerflechtungBesuch" ("kontext","companyId","tiefe","status") VALUES ($1,$2,0,'offen')`, [k.kontext, p.companyId]);
  await erzwingen(q, p.companyId, p.fruehere ?? 0); // manueller Start: Sperre gilt nicht
  const a = await anstossen(k, [p.companyId], p.ursprungName);
  await anstossVerbuchen(q, k, a, new Map());
  return { kontext, transactionId: k.transactionId, angestossen: a.angestossen.includes(p.companyId), unbekannt: a.unbekannt.includes(p.companyId) };
}

/** Stand eines Kontexts fuer App und Chat. */
export async function kontextStand(q: Q, tenantId: string, kontext: string): Promise<null | { kontext: Kontext; zaehler: Record<string, number>; besuche: Array<{ companyId: string; tiefe: number; status: string; grund: string | null }> }> {
  const k = await ladeKontext(q, kontext);
  if (!k || k.tenantId !== tenantId) return null;
  const r = await q.query<{ companyId: string; tiefe: number; status: string; grund: string | null }>(
    `SELECT "companyId","tiefe","status","grund" FROM "VerflechtungBesuch" WHERE "kontext" = $1 ORDER BY "tiefe", "companyId" LIMIT 1000`,
    [kontext],
  );
  const zaehler: Record<string, number> = {};
  for (const b of r.rows) zaehler[b.status] = (zaehler[b.status] ?? 0) + 1;
  return { kontext: k, zaehler, besuche: r.rows };
}

/** Kontexte einer Firma im Tenant (neueste zuerst). */
export async function kontexteVon(q: Q, tenantId: string, companyId: string): Promise<Array<Kontext & { erstelltAt: Date; offen: number; erledigt: number }>> {
  const r = await q.query<Kontext & { erstelltAt: Date; offen: string; erledigt: string }>(
    `SELECT k.*,
       (SELECT count(*) FROM "VerflechtungBesuch" b WHERE b."kontext" = k."kontext" AND b."status" IN ('offen','angestossen','wartetRegister','geparkt'))::text AS "offen",
       (SELECT count(*) FROM "VerflechtungBesuch" b WHERE b."kontext" = k."kontext" AND b."status" = 'erledigt')::text AS "erledigt"
     FROM "VerflechtungKontext" k WHERE k."tenantId" = $1 AND k."ursprungCompanyId" = $2 ORDER BY k."erstelltAt" DESC LIMIT 20`,
    [tenantId, companyId],
  );
  return r.rows.map((x) => ({ ...x, offen: Number(x.offen), erledigt: Number(x.erledigt) }));
}

/**
 * Cron: wartende (Register noch nicht da) und geparkte Besuche erneut anstossen;
 * nach WARTE_TAGE abbrechen. Angestossene Besuche ohne Rueckmeldung: abschliessen, wenn die Liste
 * laengst vorliegt, sonst nach VERSCHOLLEN_MS erneut versuchen. Laeuft stuendlich.
 */
export async function nachziehen(q: Q, vorhandene: VorhandeneListen = vorhandeneListen): Promise<{ angestossen: number; abgebrochen: number; abgeschlossen: number }> {
  const alt = new Date(Date.now() - WARTE_TAGE * 86_400_000);
  const abgeschlossen = await ohneRueckmeldung(q, vorhandene);
  const ab = await q.query(
    `UPDATE "VerflechtungBesuch" SET "status" = 'abgebrochen', "grund" = COALESCE("grund",'') || ' (Frist abgelaufen)', "aktualisiertAt" = NOW()
     WHERE "status" IN ('wartetRegister','geparkt','offen','angestossen') AND "aktualisiertAt" < $1`,
    [alt],
  );
  const faellig = await q.query<{ kontext: string; companyId: string }>(
    `SELECT "kontext","companyId" FROM "VerflechtungBesuch" WHERE "status" IN ('wartetRegister','geparkt','offen') AND "aktualisiertAt" < $1
       AND ("grund" IS NULL OR "grund" NOT LIKE 'Ausfall %' OR "aktualisiertAt" < $2) ORDER BY "kontext" LIMIT 500`,
    [new Date(Date.now() - NACHZIEH_MIN_ALTER_MS), new Date(Date.now() - AUSFALL_PAUSE_MS)],
  );
  const jeKontext = new Map<string, string[]>();
  for (const f of faellig.rows) jeKontext.set(f.kontext, [...(jeKontext.get(f.kontext) ?? []), f.companyId]);
  let angestossen = 0;
  for (const [kontext, ids] of jeKontext) {
    const k = await ladeKontext(q, kontext);
    if (!k) continue;
    try {
      const a = await anstossen(k, ids, null);
      // Firmen ohne Registerdaten bleiben wartend (aktualisiertAt rueckt vor, damit die Frist zaehlt, aber nicht sofort erneut).
      await anstossVerbuchen(q, k, { ...a, unbekannt: [] }, new Map());
      await q.query(`UPDATE "VerflechtungBesuch" SET "aktualisiertAt" = NOW() WHERE "kontext" = $1 AND "companyId" = ANY($2::text[])`, [kontext, a.unbekannt]);
      angestossen += a.angestossen.length;
    } catch (err) {
      logger.warn({ kontext, err: (err as Error).message }, "[verflechtungen] Nachziehen fehlgeschlagen");
    }
  }
  return { angestossen, abgebrochen: ab.rowCount ?? 0, abgeschlossen };
}

/** Angestossene Besuche, zu denen kein Ergebnis kam. */
async function ohneRueckmeldung(q: Q, vorhandene: VorhandeneListen): Promise<number> {
  const r = await q.query<{ kontext: string; companyId: string; grund: string | null; tenantId: string; aktualisiertAt: Date }>(
    `SELECT b."kontext", b."companyId", b."grund", b."aktualisiertAt", k."tenantId" FROM "VerflechtungBesuch" b JOIN "VerflechtungKontext" k ON k."kontext" = b."kontext"
      WHERE b."status" = 'angestossen' AND b."aktualisiertAt" < $1 ORDER BY b."aktualisiertAt" DESC LIMIT 300`,
    [new Date(Date.now() - OHNE_RUECKMELDUNG_MS)],
  );
  if (r.rows.length === 0) return 0;
  const da = await vorhandene([...new Set(r.rows.map((x) => x.companyId))]);
  let n = 0;
  const fertig = new Set<string>();
  for (const b of r.rows) {
    const s = `${b.tenantId}|${b.companyId}`;
    if (!da.has(b.companyId) || fertig.has(s)) continue;
    fertig.add(s);
    n += await ohneLesungAbschliessen(q, b.tenantId, b.companyId, async (ids) => (ids.every((id) => da.has(id)) ? new Map(ids.map((id) => [id, da.get(id)!])) : vorhandene(ids)));
  }
  const verschollen = r.rows.filter((b) => !da.has(b.companyId) && Date.now() - new Date(b.aktualisiertAt).getTime() > VERSCHOLLEN_MS).slice(0, VERSCHOLLEN_JE_TAKT);
  for (const b of verschollen) await ausfallVermerken(q, b.kontext, b.companyId, b.grund, "keine Rückmeldung auf den Abruf");
  return n;
}

export function startVerflechtungenCron(pool: pg.Pool): void {
  if (process.env.VERFLECHTUNGEN_CRON_DISABLED === "1") return;
  const tick = async () => {
    try {
      const r = await nachziehen(pool);
      if (r.angestossen || r.abgebrochen || r.abgeschlossen) logger.info(r, "[verflechtungen] Nachziehen");
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "[verflechtungen] Cron-Tick fehlgeschlagen");
    }
    // Gesellschafterlisten von HRB-Firmen ohne Stand oder mit gescheiterter Lesung nachholen
    // (lib/gesellschafterliste-nachholung.ts). GESELLSCHAFTERLISTE_NACHHOLUNG_DISABLED=1 schaltet ab.
    if (process.env.GESELLSCHAFTERLISTE_NACHHOLUNG_DISABLED !== "1") {
      try {
        const { nachholTakt } = await import("./gesellschafterliste-nachholung");
        await nachholTakt(pool);
      } catch (err) {
        logger.warn({ err: (err as Error).message }, "[gesellschafterlisten] Nachholung fehlgeschlagen");
      }
    }
  };
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), 60 * 60_000);
  }, 5 * 60_000);
}

/**
 * Manueller Start: naechster Lauf liest die Liste trotz Sperre (eine Stunde gueltig), auf Wunsch
 * dazu bis zu `fruehere` aeltere Listen (PM-2026-0092). Ein zweiter Start ohne diesen Wunsch
 * nimmt einen noch offenen nicht zurueck.
 */
export async function erzwingen(q: Q, companyId: string, fruehere = 0): Promise<void> {
  await q.query(
    `INSERT INTO "VerflechtungErzwungen" ("companyId","bis","fruehere") VALUES ($1, NOW() + interval '1 hour', $2)
     ON CONFLICT ("companyId") DO UPDATE SET "bis" = EXCLUDED."bis",
       "fruehere" = GREATEST(EXCLUDED."fruehere", CASE WHEN "VerflechtungErzwungen"."bis" > NOW() THEN "VerflechtungErzwungen"."fruehere" ELSE 0 END)`,
    [companyId, Math.min(Math.max(Math.trunc(fruehere) || 0, 0), FRUEHERE_HOECHSTENS)],
  );
}

export interface ListeFaellig {
  faellig: boolean;
  grund: string;
  /** Ausdruecklich verlangte aeltere Listen und die Daten der schon gelesenen (nur bei manuellem Start). */
  fruehere?: number;
  gelesen?: string[];
}

/**
 * Darf der Producer die Gesellschafterliste jetzt lesen? Manuell erzwungen
 * (Eintrag wird verbraucht) oder letzte Pruefung aelter als LISTE_SPERRE_TAGE.
 */
export async function listeFaellig(q: Q, companyId: string, gelesen: (companyId: string) => Promise<string[]> = geleseneListen): Promise<ListeFaellig> {
  const e = await q.query<{ fruehere: number }>(`DELETE FROM "VerflechtungErzwungen" WHERE "companyId" = $1 AND "bis" > NOW() RETURNING "fruehere"`, [companyId]);
  if ((e.rowCount ?? 0) > 0) {
    const fruehere = Number(e.rows[0]?.fruehere ?? 0);
    if (fruehere <= 0) return { faellig: true, grund: "manuell gestartet" };
    return { faellig: true, grund: `manuell gestartet, mit bis zu ${fruehere} früheren Listen`, fruehere, gelesen: await gelesen(companyId) };
  }
  await q.query(`DELETE FROM "VerflechtungErzwungen" WHERE "bis" <= NOW()`).catch(() => undefined);
  const r = await masterData<{ companyIds: string[] }>("POST", "/internal/companies/shareholders/due", { companyIds: [companyId], aelterAlsTage: LISTE_SPERRE_TAGE, keineAelterAlsTage: KEINE_SPERRE_TAGE, keineVor: KEINE_GILT_AB });
  const faellig = r.companyIds.includes(companyId);
  if (faellig) return { faellig, grund: `keine gueltige Lesung in den letzten ${LISTE_SPERRE_TAGE} Tagen (nie gelesen, verworfen oder gescheitert)` };
  return { faellig, grund: await sperrGrund(companyId) };
}

/** Daten der gelesenen Listen einer Firma, die aelter sind als die gueltige. Nicht lesbar: leer (dann liest der Lauf sie erneut). */
async function geleseneListen(companyId: string): Promise<string[]> {
  try {
    const { getMasterDataPool } = await import("./discovery");
    const r = await getMasterDataPool().query<{ d: string }>(
      `SELECT DISTINCT to_char(b."listeDatum", 'YYYY-MM-DD') AS d FROM "Shareholding" b
         JOIN "ShareholderListCheck" s ON s."companyId" = b."companyId" AND b."listeDatum" < s."listeDatum"
        WHERE b."companyId" = $1 ORDER BY d DESC LIMIT 50`,
      [companyId],
    );
    return r.rows.map((x) => x.d);
  } catch (err) {
    logger.warn({ companyId, err: (err as Error).message }, "[verflechtungen] gelesene fruehere Listen nicht abfragbar");
    return [];
  }
}

const tagDe = (d: Date) => d.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });

/**
 * Warum die Liste nicht gelesen wird (Befund 2026-12-13): "innerhalb der Sperre" stand auch fuer
 * Firmen, die master-data gar nicht als deutsche Registerfirma kennt. Die Sperre gilt nur nach
 * einem Ergebnis (LISTE, KEINE); master-data ohne den Stand-Endpunkt liefert die allgemeine Fassung.
 */
export async function sperrGrund(companyId: string): Promise<string> {
  try {
    const r = await masterData<{ firmen?: Array<{ companyId: string; stand: { ergebnis: string; geprueftAt: string } | null }> }>("POST", "/internal/companies/shareholders/staende", { companyIds: [companyId] });
    const f = (r.firmen ?? []).find((x) => x.companyId === companyId);
    if (!f) return "Firma nicht als deutsche Registerfirma in den Stammdaten";
    if (f.stand && (f.stand.ergebnis === "LISTE" || f.stand.ergebnis === "KEINE")) {
      const am = new Date(f.stand.geprueftAt);
      const tage = f.stand.ergebnis === "KEINE" ? KEINE_SPERRE_TAGE : LISTE_SPERRE_TAGE;
      const ab = new Date(am.getTime() + tage * 86_400_000);
      return `letzte Lesung am ${tagDe(am)} ergab ${f.stand.ergebnis}; erneut ab ${tagDe(ab)} (${tage}-Tage-Sperre)`;
    }
    return `nicht faellig, Stand ${f.stand?.ergebnis ?? "keiner"}`;
  } catch {
    return `letzte Lesung (Liste oder keine Liste) juenger als ${LISTE_SPERRE_TAGE} Tage, oder die Firma ist nicht als deutsche Registerfirma bekannt`;
  }
}

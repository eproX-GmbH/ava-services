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

type Q = { query: pg.Pool["query"] };

export type Firma = { companyId: string; gericht: string; art: string; nummer: string; zusatz: string; name: string };

type ListeRoh = { gesellschafter?: Array<Record<string, unknown>>; [k: string]: unknown };

/**
 * Firmen-Gesellschafter zur companyId aufloesen. Regel wie im Register-Delta
 * (`companyIdAus`): Gericht ohne "Amtsgericht", Art HRA/HRB, Nummer mit
 * optionalem Zusatz ("12345 B"). Was nicht eindeutig ist, bleibt ohne Id
 * (master-data behaelt die Zeile als Text, ohne Kante).
 */
export function loeseFirmenAuf(liste: ListeRoh): { liste: ListeRoh; firmen: Firma[] } {
  const firmen = new Map<string, Firma>();
  const zeilen = (liste.gesellschafter ?? []).map((g) => {
    if (g.typ !== "FIRMA") return g;
    const gericht = String(g.registerGericht ?? "").replace(/^\s*(Amtsgericht|AG)\s+/i, "").trim();
    const art = String(g.registerArt ?? "").toUpperCase().trim();
    const m = /^(\d{1,7})\s*([A-Z]{1,3})?$/i.exec(String(g.registerNummer ?? "").trim());
    if (!gericht || !/^HR[AB]$/.test(art) || !m) return { ...g, gesellschafterCompanyId: null };
    const nummer = String(Number(m[1]));
    const zusatz = (m[2] ?? "").toUpperCase();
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
  await q.query(
    `UPDATE "VerflechtungBesuch" SET "status" = $3, "grund" = $4, "aktualisiertAt" = NOW() WHERE "kontext" = $1 AND "companyId" = ANY($2::text[])`,
    [kontext, companyIds, status, grund],
  );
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
 * Nach einer gespeicherten Liste (oder KEINE/UNSICHER/FEHLER): Besuch abschliessen und
 * die Firmen-Gesellschafter als Kinder anstossen. Ohne offenen Besuch entsteht
 * ein Wurzelkontext mit AUTO_TIEFE (automatischer Lauf je Pool-Firma).
 */
export async function nachListe(
  q: Q,
  p: { tenantId: string; companyId: string; ursprungName: string | null; quelleTransactionId: string | null; firmen: Firma[]; ergebnis: "LISTE" | "KEINE" | "UNSICHER" | "FEHLER" },
): Promise<void> {
  // 1. Offener Besuch dieser Firma im Tenant?
  const offen = await q.query<{ kontext: string; tiefe: number }>(
    `SELECT b."kontext", b."tiefe" FROM "VerflechtungBesuch" b JOIN "VerflechtungKontext" k ON k."kontext" = b."kontext"
     WHERE b."companyId" = $1 AND k."tenantId" = $2 AND b."status" = 'angestossen' ORDER BY b."aktualisiertAt" DESC LIMIT 1`,
    [p.companyId, p.tenantId],
  );
  let k: Kontext | null;
  let tiefe: number;
  if (offen.rows[0]) {
    k = await ladeKontext(q, offen.rows[0].kontext);
    tiefe = offen.rows[0].tiefe;
    if (!k) return;
    await statusSetzen(q, k.kontext, [p.companyId], "erledigt", p.ergebnis === "LISTE" ? null : p.ergebnis);
  } else {
    if (p.ergebnis !== "LISTE" || p.firmen.length === 0) return; // nichts zu rekursieren
    const kontext = `${p.companyId}:${Date.now().toString(36)}`;
    k = {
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
    tiefe = 0;
    await q.query(
      `INSERT INTO "VerflechtungKontext" ("kontext","tenantId","ursprungCompanyId","transactionId","quelleTransactionId","userId","maxTiefe","maxFirmen","ohneBremse")
       VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,FALSE)`,
      [k.kontext, k.tenantId, k.ursprungCompanyId, k.transactionId, k.quelleTransactionId, k.maxTiefe, k.maxFirmen],
    );
    await q.query(`INSERT INTO "VerflechtungBesuch" ("kontext","companyId","tiefe","status") VALUES ($1,$2,0,'erledigt')`, [k.kontext, p.companyId]);
  }
  if (p.ergebnis !== "LISTE") return;

  // 2. Notbremsen
  const kinderTiefe = tiefe + 1;
  if (!k.ohneBremse && kinderTiefe > k.maxTiefe) {
    logger.info({ kontext: k.kontext, tiefe: kinderTiefe }, "[verflechtungen] Tiefengrenze erreicht");
    return;
  }
  const anzahl = Number((await q.query<{ n: string }>(`SELECT count(*)::text AS n FROM "VerflechtungBesuch" WHERE "kontext" = $1`, [k.kontext])).rows[0]?.n ?? 0);
  let budget = k.ohneBremse ? Number.MAX_SAFE_INTEGER : Math.max(0, k.maxFirmen - anzahl);

  // 3. Kinder in die Besuchsliste (jede Firma je Kontext nur einmal)
  const neu: Firma[] = [];
  for (const f of p.firmen) {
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

  // 4. Anstossen
  try {
    const a = await anstossen(k, neu.map((f) => f.companyId), p.ursprungName);
    await anstossVerbuchen(q, k, a, new Map(neu.map((f) => [f.companyId, f])));
    logger.info({ kontext: k.kontext, tiefe: kinderTiefe, angestossen: a.angestossen.length, unbekannt: a.unbekannt.length, geparkt: a.geparkt.length }, "[verflechtungen] Kinder angestossen");
  } catch (err) {
    await statusSetzen(q, k.kontext, neu.map((f) => f.companyId), "geparkt", `Anstoss fehlgeschlagen: ${(err as Error).message}`.slice(0, 300));
    logger.warn({ kontext: k.kontext, err: (err as Error).message }, "[verflechtungen] Anstoss fehlgeschlagen, wird nachgezogen");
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
 * nach WARTE_TAGE abbrechen. Laeuft stuendlich.
 */
export async function nachziehen(q: Q): Promise<{ angestossen: number; abgebrochen: number }> {
  const alt = new Date(Date.now() - WARTE_TAGE * 86_400_000);
  const ab = await q.query(
    `UPDATE "VerflechtungBesuch" SET "status" = 'abgebrochen', "grund" = COALESCE("grund",'') || ' (Frist abgelaufen)', "aktualisiertAt" = NOW()
     WHERE "status" IN ('wartetRegister','geparkt','offen') AND "aktualisiertAt" < $1`,
    [alt],
  );
  const faellig = await q.query<{ kontext: string; companyId: string }>(
    `SELECT "kontext","companyId" FROM "VerflechtungBesuch" WHERE "status" IN ('wartetRegister','geparkt','offen') AND "aktualisiertAt" < $1 ORDER BY "kontext" LIMIT 500`,
    [new Date(Date.now() - NACHZIEH_MIN_ALTER_MS)],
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
  return { angestossen, abgebrochen: ab.rowCount ?? 0 };
}

export function startVerflechtungenCron(pool: pg.Pool): void {
  if (process.env.VERFLECHTUNGEN_CRON_DISABLED === "1") return;
  const tick = async () => {
    try {
      const r = await nachziehen(pool);
      if (r.angestossen || r.abgebrochen) logger.info(r, "[verflechtungen] Nachziehen");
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

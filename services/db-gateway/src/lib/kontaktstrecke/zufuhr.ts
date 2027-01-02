// Kontaktstrecke KS3 Nr. 1 (docs/PLAN_KONTAKTSTRECKE.md): Zufuhr neuer Kandidaten.
//
// Eine Strecke kann sagen, woher neue Leads kommen (heute: Registerfirmen mit Sitz im Umkreis
// eines Orts). Die Zufuhr sieht diese Firmen der Reihe nach durch und nimmt als Lead auf, was
//
//   - im Register aktiv ist,
//   - in der Organisation noch kein Lead ist und keine Kontaktsperre traegt,
//   - an keinem Pflichtkriterium scheitert, das sich schon aus den Stammdaten entscheiden
//     laesst (Stufe 0 des Feldkatalogs, z. B. Rechtsform). Alles Teurere prueft danach die
//     Lead-Pruefung, von der guenstigsten Quelle zur teuersten.
//
// Gefuellt wird nur nach Bedarf: Es sollen genug Leads in Pruefung stehen, damit der Vorrat
// fuer etwa drei Arbeitstage reicht; ist der Vorrat voll, passiert nichts. Die Suche merkt
// sich, wie weit sie gekommen ist; ist der Umkreis durchgesehen, beginnt sie fruehestens nach
// 30 Tagen von vorn (neu eingetragene Firmen).
//
// Kein neuer Index auf den Stammdaten: Die Abfrage hat dieselbe Form wie die des Radars
// (Sitzort aus einer Ortsliste, nach Firmenkennung geordnet) und eine harte Zeitgrenze.

import type pg from "pg";
import type { FeldStufe, FirmenDaten } from "./felder";
import { pruefe } from "./kriterien";
import { heuteBerlin } from "./logik";
import * as store from "./store";
import type { Strecke, ZufuhrStand } from "./typen";

export interface KandidatZeile {
  companyId: string;
  name: string;
  location: string | null;
  registerStatus: string | null;
}

export interface ZufuhrAbhaengigkeiten {
  /** Ortsnamen im Umkreis; null = der Ort ist nicht bekannt. */
  orte: (near: string, radiusKm: number, country: string) => Promise<string[] | null>;
  /** Registerfirmen mit Sitz in einem dieser Orte, nach Kennung geordnet, hinter `nach`. */
  firmen: (country: string, orte: string[], nach: string | null, limit: number) => Promise<KandidatZeile[]>;
  ladeFelder: (companyIds: string[], opts: { bisStufe: FeldStufe; actorId: string; tenantId: string; heute?: string }) => Promise<Map<string, FirmenDaten>>;
  jetzt: () => Date;
}

/** So viele Firmen sieht ein Aufruf hoechstens an. */
export const ZUFUHR_MAX_ANGESEHEN = 3000;
const BUENDEL = 200;
const NEUER_DURCHGANG_TAGE = 30;
const TAG_MS = 86_400_000;

export interface ZufuhrErgebnis {
  /** Neu aufgenommene Leads (bei `vorschau`: die Firmen, die aufgenommen wuerden). */
  aufgenommen: Array<{ companyId: string; name: string; ort: string | null; leadId?: string }>;
  /** Wie viele Firmen angesehen wurden. */
  angesehen: number;
  /** Aussortiert schon aus den Stammdaten, je Grund. */
  verworfen: Record<string, number>;
  schonLead: number;
  gesperrt: number;
  nichtAktiv: number;
  /** Der Umkreis ist durchgesehen. */
  erschoepft: boolean;
  /** Warum nichts aufgenommen wurde, wenn nichts aufgenommen wurde. */
  grund: "aufgenommen" | "vorrat_voll" | "genug_in_pruefung" | "erschoepft" | "nichts_gefunden";
  inPruefung: number;
  vorrat: number;
  bedarf: number;
}

/**
 * So viele Leads stehen ohne eigene Angabe mindestens in Pruefung. Ein neuer Lead kostet zwei
 * Registerabfragen; mit 60 reicht der Zulauf fuer die 120, die ein Rechner je Stunde stellt, auch
 * wenn nur einmal je Stunde nachgefuellt wird (bis 2027-01-02: 20).
 */
const IN_PRUEFUNG_MINDESTENS = 60;

/** Wie viele Leads gleichzeitig in Pruefung stehen sollen und ab welchem Vorrat nichts nachkommt. */
export function zufuhrZiele(strecke: Pick<Strecke, "tagesziel" | "zufuhr">): { inPruefung: number; vorrat: number } {
  const tag = strecke.tagesziel ?? 10;
  return { inPruefung: strecke.zufuhr?.inPruefung ?? Math.max(IN_PRUEFUNG_MINDESTENS, tag * 2), vorrat: tag * 3 };
}

export class ZufuhrFehler extends Error {
  constructor(public readonly code: "keine_zufuhr" | "ort_unbekannt" | "strecke_angehalten") {
    super(code);
  }
}

export async function fuelleNach(
  pool: pg.Pool,
  auth: { tenantId: string; actorId: string },
  strecke: Strecke,
  o: { limit?: number; vorschau?: boolean; neuBeginnen?: boolean },
  abh: ZufuhrAbhaengigkeiten,
): Promise<ZufuhrErgebnis> {
  const z = strecke.zufuhr;
  if (!z) throw new ZufuhrFehler("keine_zufuhr");
  if (!strecke.aktiv && !o.vorschau) throw new ZufuhrFehler("strecke_angehalten");
  const jetzt = abh.jetzt();
  const heute = heuteBerlin(jetzt);
  const zulauf = await store.zaehleZulauf(pool, auth.tenantId, strecke.id, auth.actorId);
  const ziele = zufuhrZiele(strecke);
  const leer: ZufuhrErgebnis = { aufgenommen: [], angesehen: 0, verworfen: {}, schonLead: 0, gesperrt: 0, nichtAktiv: 0, erschoepft: false, grund: "nichts_gefunden", ...zulauf, bedarf: 0 };

  // Bedarf: ausdruecklich gewuenscht, sonst nur auffuellen, solange der Vorrat nicht reicht.
  const bedarf = o.limit ?? (zulauf.vorrat >= ziele.vorrat ? 0 : Math.max(0, ziele.inPruefung - zulauf.inPruefung));
  if (bedarf <= 0) return { ...leer, grund: zulauf.vorrat >= ziele.vorrat ? "vorrat_voll" : "genug_in_pruefung" };

  let stand: ZufuhrStand = await store.leseZufuhrStand(pool, auth.tenantId, strecke.id);
  if (stand.erschoepftAm) {
    const alt = jetzt.getTime() - Date.parse(stand.erschoepftAm) >= NEUER_DURCHGANG_TAGE * TAG_MS;
    if (!alt && !o.neuBeginnen) return { ...leer, erschoepft: true, grund: "erschoepft", bedarf };
    stand = {};
  } else if (o.neuBeginnen) stand = {};

  const orte = await abh.orte(z.near, z.radiusKm, z.country);
  if (!orte || orte.length === 0) throw new ZufuhrFehler("ort_unbekannt");

  const erg: ZufuhrErgebnis = { ...leer, bedarf };
  const kandidaten: KandidatZeile[] = [];
  let nach = stand.nach ?? null;
  let erschoepft = false;
  schleife: while (kandidaten.length < bedarf && erg.angesehen < ZUFUHR_MAX_ANGESEHEN) {
    const zeilen = await abh.firmen(z.country, orte, nach, BUENDEL);
    if (zeilen.length === 0) {
      erschoepft = true;
      break;
    }
    const ids = zeilen.map((x) => x.companyId);
    const [leads, sperren, daten] = await Promise.all([
      store.vorhandeneLeadFirmen(pool, auth.tenantId, ids),
      store.gesperrteFirmen(pool, auth.tenantId, ids, heute),
      abh.ladeFelder(ids, { bisStufe: 0, actorId: auth.actorId, tenantId: auth.tenantId, heute }),
    ]);
    for (const zeile of zeilen) {
      nach = zeile.companyId;
      erg.angesehen += 1;
      if ((zeile.registerStatus ?? "ACTIVE") !== "ACTIVE") erg.nichtAktiv += 1;
      else if (leads.has(zeile.companyId)) erg.schonLead += 1;
      else if (sperren.has(zeile.companyId)) erg.gesperrt += 1;
      else {
        const d = daten.get(zeile.companyId);
        // Nur was sich aus den Stammdaten sicher verneinen laesst, sortiert hier aus.
        const r = d ? pruefe(strecke, d, { heute }) : null;
        if (r && r.urteil === "ausgeschieden") {
          const woran = r.ergebnisse.find((e) => e.muss && e.status === "nicht_erfuellt");
          const grund = woran?.name ?? woran?.feld ?? "Kriterium nicht erfüllt";
          erg.verworfen[grund] = (erg.verworfen[grund] ?? 0) + 1;
        } else kandidaten.push(zeile);
      }
      if (kandidaten.length >= bedarf || erg.angesehen >= ZUFUHR_MAX_ANGESEHEN) break schleife;
    }
    if (zeilen.length < BUENDEL) {
      erschoepft = true;
      break;
    }
  }
  erg.erschoepft = erschoepft;

  if (o.vorschau) {
    erg.aufgenommen = kandidaten.map((k) => ({ companyId: k.companyId, name: k.name, ort: k.location }));
    erg.grund = kandidaten.length > 0 ? "aufgenommen" : erschoepft ? "erschoepft" : "nichts_gefunden";
    return erg;
  }

  for (const k of kandidaten) {
    const r = await store.legeLeadAn(pool, auth.tenantId, auth.actorId, strecke, { streckeId: strecke.id, companyId: k.companyId, companyName: k.name, status: "pruefung" }, heute);
    // Hat ein anderes Mitglied die Firma in der Zwischenzeit aufgenommen, bleibt sie dort.
    if (r.neu) erg.aufgenommen.push({ companyId: k.companyId, name: k.name, ort: k.location, leadId: r.lead.id });
    else erg.schonLead += 1;
  }
  await store.setzeZufuhrStand(pool, auth.tenantId, strecke.id, {
    nach,
    angesehen: (stand.angesehen ?? 0) + erg.angesehen,
    zuletzt: jetzt.toISOString(),
    erschoepftAm: erschoepft ? jetzt.toISOString() : null,
  });
  erg.inPruefung = zulauf.inPruefung + erg.aufgenommen.length;
  erg.grund = erg.aufgenommen.length > 0 ? "aufgenommen" : erschoepft ? "erschoepft" : "nichts_gefunden";
  return erg;
}

/** Registerfirmen mit Sitz in einem der Orte (Abfrage wie beim Radar, mit Zeitgrenze). */
export async function firmenImUmkreis(stammdaten: pg.Pool, country: string, orte: string[], nach: string | null, limit: number): Promise<KandidatZeile[]> {
  const client = await stammdaten.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '8s'");
    const r = await client.query<KandidatZeile>(
      `SELECT "companyId", name, location, "registerStatus" FROM "GermanCompany"
        WHERE country = $1 AND location = ANY($2::text[]) AND "companyId" > $3
        ORDER BY "companyId"
        LIMIT $4`,
      [country, orte, nach ?? "", limit],
    );
    await client.query("COMMIT");
    return r.rows;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

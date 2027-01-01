// Gesellschafterlisten nachholen (Befund Patrick 2026-12-13, "Noch keine Gesellschafterliste
// gelesen" bei rund der Haelfte): Eine HRB-Firma ohne Stand oder mit gescheiterter Lesung bekam
// ihre Liste bisher erst mit der naechsten Auffrischung (30 Tage) oder von Hand. Dieser Takt
// (stuendlich, im Verflechtungen-Cron) stoesst sie frueher an:
//
//   * nur Nutzer, deren AVA gerade laeuft (Desktop/Server in den letzten 15 Minuten), und nur
//     mit Org-Feature "verflechtungen": gelesen wird beim Nutzer, mit seinem Modell;
//   * nur Firmen aus seinem Bestand (eigene Vorgaenge, ohne geloeschte und ruhende), nur HRB;
//   * ohne Stand oder mit FEHLER aelter als NACHHOL_FEHLER_STUNDEN (master-data waehlt aus);
//     nicht nachgeholt werden verworfene Lesungen (UNSICHER, gleiche Liste, gleiches Urteil)
//     und Fehler, die sich ohne Zutun des Nutzers wiederholen (Modell nicht freigegeben,
//     Gericht nicht im Portal, kein Download-Format);
//   * Ausnahme (G6): Eine Verwerfung oder ein KEINE von vor dem Stand des Lesers (LESER_STAND)
//     wird einmal neu gelesen, aber nur bei Nutzern, deren App den neuen Leser hat;
//   * hoechstens NACHHOL_JE_NUTZER Firmen je Nutzer und Takt (Portalgrenze 60 Abfragen je
//     Stunde, eine Liste kostet rund 8 samt Registerinhalt) und NACHHOL_JE_LAUF insgesamt;
//   * dieselbe Firma wird fruehestens nach 6 Stunden erneut angestossen, nach drei Anstoessen
//     ohne neuen Stand nur noch einmal am Tag (Gedaechtnis im Prozess, z. B. aeltere Producer).
//
// Fehlt einem Nutzer keine Liste mehr, liest derselbe Takt die Amtsdauer der Geschaeftsfuehrung nach
// (amtsdauer-nachholung.ts, PM-2026-0107). Steht auch da nichts mehr an, folgen fruehere Listen der
// Firmen im Bestand ("Gesellschafter seit", fruehere-listen.ts), nur bei Apps mit dem neuen Leser.
//
// Der Anstoss nimmt den Kurzweg der Verflechtungen (nur Register und Liste, keine Folge-Producer)
// mit zweck "nachholung": ohne Kontingent (die Firmen sind schon im Bestand, gelesen werden nur
// Register und Liste), nicht im Zaehler der Kontaktstrecke, und sie werden nicht ein zweites Mal
// in die Firmenliste genommen. Kein LLM im Gateway: hier laufen nur Auswahl und Anstoss.

import type pg from "pg";
import { amtsdauerAuswahl, firmenOhneAmtsdauer } from "./amtsdauer-nachholung";
import { getMasterDataPool } from "./discovery";
import { FRUEHERE_JE_NUTZER, firmenOhneFruehere } from "./fruehere-listen";
import { versionVergleich } from "./kanal";
import { logger } from "./logger";
import { getProducerPool } from "./producer-pools";
import { masterData } from "./register-jobs";
import { KEINE_GILT_AB, kurzwegAnstossen, type Anstoss } from "./verflechtungen";

export const NACHHOL_FEHLER_STUNDEN = 6;
export const NACHHOL_JE_NUTZER = 2;
export const NACHHOL_JE_LAUF = 50;
/** App gilt als laufend, wenn sie sich in diesem Fenster gemeldet hat (wie "online" in der Konsole). */
export const APP_ONLINE_MINUTEN = 15;
const SPERRE_MS = 6 * 3_600_000;
const SPERRE_LANG_MS = 24 * 3_600_000;
const BUENDEL = 1000;
export const NACHHOL_VORGANG_NAME = "Gesellschafterlisten nachholen";

/** Fehler, die ein erneuter Lauf ohne Zutun des Nutzers nur wiederholt. */
const DAUERHAFT = /^UNSICHER:|KI-Modell nicht freigegeben|nicht im Portal-Select|kein Download-Format/i;
/** Verworfene Lesung, wie gesellschafterliste-persist.ts sie vermerkt. */
const VERWORFEN = /^UNSICHER:/i;

/**
 * Stand des Listen-Lesers (Umsetzungskatalog 2026-12-13, B10 G6).
 *
 * "Gleiche Liste, gleiches Urteil" gilt nur fuer denselben Leser. Seit G2 bis G5 (Stammkapital
 * aus dem Register als Pruefsumme, Kopf nur gegen das Register, dritte Lesung bei abweichenden
 * Zeilen, Register-Geschaeftsfuehrer als Anker) kommt der Leser bei Listen zu einem Ergebnis, die
 * er vorher verwerfen musste. Eine Verwerfung, die aelter ist als `seit`, gilt deshalb wieder als
 * offen. Sie wird EINMAL neu gelesen: Das neue Urteil traegt ein neues Pruefdatum und ist damit
 * wieder endgueltig. Ohne Schema-Aenderung, das Pruefdatum genuegt.
 *
 *   version  erste App-Version mit diesem Leser. Gelesen wird beim Nutzer; hat seine App den
 *            Leser noch nicht, kaeme dasselbe Urteil heraus und der eine Versuch waere verbraucht.
 *   seit     ab hier war diese Version fuer alle freigegeben (v0.1.1009 und v0.1.1010 am
 *            14.12.2026). Eine Verwerfung vom 14.12. kann schon vom neuen Leser stammen und wird
 *            dann einmal zu viel gelesen; das kostet einen Abruf und aendert kein Ergebnis.
 *
 * Wird der Leser wieder besser, beide Werte anheben: Dann gelten alle aelteren Verwerfungen
 * erneut als offen.
 *
 * 2026-12-16 angehoben (Umsetzungskatalog B20): Ab v0.1.1016 gilt im Kopf der Liste auch ein
 * frueherer Firmenname laut Registerportal (IMA Schelling / IMA Klessmann). Listen, die allein
 * deshalb verworfen wurden, werden damit einmal neu gelesen. `seit` liegt bewusst zwei Tage
 * nach dem Tag des Kandidaten: Verwerfungen aus der Zeit bis zur Freigabe stammen noch vom
 * alten Leser.
 *
 * 2026-12-28 angehoben (B34, PM-2026-0081, 0086 bis 0088): Ab v0.1.1026 findet der Leser Listen in
 * Datumsordnern, nimmt eine abweichende Registernummer hin, wenn der Firmenname stimmt, behaelt
 * sicher gelesene Namen ohne Betrag und trennt Beruf und Name. Erstmals gilt der Stand auch fuer
 * KEINE: "keine Liste im Registerordner" von davor wird ebenfalls einmal neu gelesen.
 *
 * 2027-01-01 angehoben (Patrick: "wir vertrauen dem Handelsregister"): Ab v0.1.1037 gilt die Liste im
 * Registerordner der Firma, auch mit abweichender Nummer, anderem Namen oder unpassender Summe. Alles
 * frueher Verworfene wird einmal neu gelesen, auch was master-data selbst verworfen hat (UNSICHER).
 * Fuer KEINE hat sich nichts geaendert, dort bleibt es bei KEINE_GILT_AB.
 */
export const LESER_STAND = { version: "0.1.1037", seit: "2027-01-04T00:00:00+01:00" } as const;

export type ListenStand = { ergebnis: string; fehler: string | null; geprueftAt: string } | null;
export type Gedaechtnis = Map<string, { am: number; mal: number }>;

export interface NachholAbhaengigkeiten {
  /** `version` = zuletzt gemeldete App-Version des Nutzers (NutzerAktivitaet), null wenn unbekannt. */
  aktiveNutzer: () => Promise<Array<{ actorId: string; tenantId: string; version?: string | null }>>;
  verflechtungenErlaubt: (tenantId: string) => Promise<boolean>;
  bestand: (actorId: string) => Promise<string[]>;
  /** null = master-data kennt den Stand-Endpunkt noch nicht (aelterer Stand). `neuerLeser`: auch ueberholte KEINE. */
  offeneListen: (companyIds: string[], neuerLeser: boolean) => Promise<Array<{ companyId: string; stand: ListenStand }> | null>;
  anstossen: (p: Parameters<typeof kurzwegAnstossen>[0]) => Promise<Anstoss>;
  /** Firmen ohne Amtsdauer der Leitung (amtsdauer-nachholung.ts); fehlt sie, holt der Takt nur Listen. */
  ohneAmtsdauer?: (companyIds: string[], hoechstens: number) => Promise<string[]>;
  /** Firmen, deren fruehere Listen noch niemand geprueft hat (fruehere-listen.ts). */
  ohneFruehere?: (companyIds: string[], hoechstens: number) => Promise<string[]>;
  jetzt?: () => Date;
  log?: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
}

export type NachholBericht = { nutzer: number; kandidaten: number; angestossen: number; geparkt: number; unbekannt: number; masterDataAlt: boolean; amtsdauer?: number; fruehere?: number };

/** Hat diese App-Version den Leser nach LESER_STAND? Unbekannte Version: nein. */
export function hatNeuenLeser(version: string | null | undefined): boolean {
  const v = (version ?? "").trim();
  return /^v?\d+\.\d+\.\d+/.test(v) && versionVergleich(v, LESER_STAND.version) >= 0;
}

/** Verworfene Lesung von vor dem Stand des Lesers: Der neue Leser kann anders urteilen. */
export function istUeberholteVerwerfung(stand: ListenStand): boolean {
  if (stand?.ergebnis !== "UNSICHER" && (stand?.ergebnis !== "FEHLER" || !VERWORFEN.test(stand.fehler ?? ""))) return false;
  const am = Date.parse(stand.geprueftAt);
  return Number.isFinite(am) && am < Date.parse(LESER_STAND.seit);
}

/**
 * Wiederholt ein erneuter Lauf diesen Fehler nur? `neuerLeser`: Der Lauf faende beim neuen Leser
 * statt; dann ist eine ueberholte Verwerfung nicht dauerhaft (G6).
 */
export function istDauerhafterFehler(stand: ListenStand, neuerLeser = false): boolean {
  if (stand?.ergebnis !== "FEHLER" || !DAUERHAFT.test(stand.fehler ?? "")) return false;
  return !(neuerLeser && istUeberholteVerwerfung(stand));
}

export function istGesperrt(eintrag: { am: number; mal: number } | undefined, jetzt: number): boolean {
  if (!eintrag) return false;
  return jetzt - eintrag.am < (eintrag.mal >= 3 ? SPERRE_LANG_MS : SPERRE_MS);
}

/** Ein Vorgang je Nutzer und Monat (wie die Vorpruefung der Kontaktstrecke). */
export function nachholVorgang(actorId: string, jetzt: Date): string {
  const monat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit" }).format(jetzt);
  return `gesellschafterlisten:${actorId}:${monat}`.slice(0, 190);
}

/** Ein Takt. Wirft nicht wegen einzelner Nutzer; ein Fehler beim Lesen der Nutzer geht hinaus. */
export async function gesellschafterlistenNachholen(d: NachholAbhaengigkeiten, gedaechtnis: Gedaechtnis): Promise<NachholBericht> {
  const log = d.log ?? logger;
  const jetzt = (d.jetzt ?? (() => new Date()))();
  const t = jetzt.getTime();
  const bericht: NachholBericht = { nutzer: 0, kandidaten: 0, angestossen: 0, geparkt: 0, unbekannt: 0, masterDataAlt: false };
  let rest = NACHHOL_JE_LAUF;
  const gesehen = new Set<string>();
  for (const u of await d.aktiveNutzer()) {
    if (rest <= 0) break;
    try {
      if (!(await d.verflechtungenErlaubt(u.tenantId))) continue;
      const bestand = [...new Set(await d.bestand(u.actorId))];
      const ids = bestand.filter((id) => /^[A-Z0-9]+_HRB_/.test(id) && !gesehen.has(id) && !istGesperrt(gedaechtnis.get(id), t));
      // Fehlende Listen zuerst. Eine gescheiterte Lesung haelt die Amtsdauer nicht auf, eine nie
      // gelesene schon: Dann laeuft meist noch ein Import.
      const neuerLeser = hatNeuenLeser(u.version);
      // Zuletzt, wenn sonst nichts ansteht: fruehere Listen, hoechstens eine Frage je Firma und Tag.
      const fruehere = async (): Promise<void> => {
        if (!d.ohneFruehere || !neuerLeser) return;
        const frei = bestand.filter((id) => /^[A-Z0-9]+_HRB_/.test(id) && !gesehen.has(id) && t - (gedaechtnis.get(`fruehere|${id}`)?.am ?? 0) >= SPERRE_LANG_MS);
        const firmen = (await d.ohneFruehere(frei, FRUEHERE_JE_NUTZER)).slice(0, FRUEHERE_JE_NUTZER);
        if (firmen.length === 0) return;
        for (const id of firmen) {
          gesehen.add(id);
          gedaechtnis.set(`fruehere|${id}`, { am: t, mal: 1 });
        }
        const a = await d.anstossen({ tenantId: u.tenantId, userId: u.actorId, transaction: { id: nachholVorgang(u.actorId, jetzt), name: NACHHOL_VORGANG_NAME }, companyIds: firmen, zweck: "nachholung" });
        bericht.fruehere = (bericht.fruehere ?? 0) + a.angestossen.length;
      };
      const amtsdauer = async (): Promise<void> => {
        if (!d.ohneAmtsdauer) return fruehere();
        const firmen = await amtsdauerAuswahl(d.ohneAmtsdauer, bestand.filter((id) => !gesehen.has(id)), gedaechtnis, t);
        if (firmen.length === 0) return fruehere();
        for (const id of firmen) gesehen.add(id);
        const a = await d.anstossen({
          tenantId: u.tenantId,
          userId: u.actorId,
          transaction: { id: nachholVorgang(u.actorId, jetzt), name: NACHHOL_VORGANG_NAME },
          companyIds: firmen,
          marker: ["bestelldatum", "ohne-gesellschafterliste"],
          zweck: "nachholung",
        });
        bericht.amtsdauer = (bericht.amtsdauer ?? 0) + a.angestossen.length;
      };
      if (ids.length === 0) {
        await amtsdauer();
        continue;
      }
      const gefragt = new Set(ids);
      bericht.nutzer++;
      const kandidaten: Array<{ companyId: string; stand: ListenStand }> = [];
      for (let i = 0; i < ids.length && kandidaten.length < NACHHOL_JE_NUTZER; i += BUENDEL) {
        const r = await d.offeneListen(ids.slice(i, i + BUENDEL), neuerLeser);
        if (r === null) {
          bericht.masterDataAlt = true;
          return bericht;
        }
        kandidaten.push(...r.filter((f) => gefragt.has(f.companyId) && !istDauerhafterFehler(f.stand, neuerLeser)));
      }
      // Zuerst Firmen ohne jeden Stand, dann die aeltesten Fehler.
      kandidaten.sort((a, b) => (a.stand ? Date.parse(a.stand.geprueftAt) : 0) - (b.stand ? Date.parse(b.stand.geprueftAt) : 0));
      const auswahl = kandidaten.slice(0, Math.min(NACHHOL_JE_NUTZER, rest)).map((k) => k.companyId);
      bericht.kandidaten += kandidaten.length;
      if (!kandidaten.some((k) => k.stand === null)) await amtsdauer();
      if (auswahl.length === 0) continue;
      for (const id of auswahl) {
        gesehen.add(id);
        gedaechtnis.set(id, { am: t, mal: (gedaechtnis.get(id)?.mal ?? 0) + 1 });
      }
      rest -= auswahl.length;
      const a = await d.anstossen({
        tenantId: u.tenantId,
        userId: u.actorId,
        transaction: { id: nachholVorgang(u.actorId, jetzt), name: NACHHOL_VORGANG_NAME },
        companyIds: auswahl,
        zweck: "nachholung",
      });
      bericht.angestossen += a.angestossen.length;
      bericht.geparkt += a.geparkt.length;
      bericht.unbekannt += a.unbekannt.length;
    } catch (err) {
      log.warn({ actorId: u.actorId, err: err instanceof Error ? err.message : String(err) }, "[gesellschafterlisten] Nachholung fuer Nutzer fehlgeschlagen");
    }
  }
  // Gedaechtnis klein halten: abgelaufene Eintraege weg.
  if (gedaechtnis.size > 50_000) for (const [id, e] of gedaechtnis) if (t - e.am > SPERRE_LANG_MS) gedaechtnis.delete(id);
  return bericht;
}

// ---- echte Abhaengigkeiten ------------------------------------------------------------------

type Q = { query: pg.Pool["query"] };

export async function aktiveNutzerAus(q: Q, minuten = APP_ONLINE_MINUTEN): Promise<Array<{ actorId: string; tenantId: string; version: string | null }>> {
  const r = await q.query<{ actorId: string; tenantId: string; version: string | null }>(
    `SELECT "actorId", "tenantId", version FROM "NutzerAktivitaet"
      WHERE "appZuletztAt" > NOW() - ($1::int * interval '1 minute') AND "tenantId" IS NOT NULL
      ORDER BY "appZuletztAt" DESC LIMIT 500`,
    [minuten],
  );
  return r.rows;
}

/** Bestand eines Nutzers: Firmen seiner Vorgaenge ohne geloeschte (Tombstone) und ruhende. */
export async function bestandDesNutzers(q: Q, actorId: string, vorgangsFirmen: (userIds: string[]) => Promise<Array<{ userId: string; companyId: string }>>): Promise<string[]> {
  const zeilen = await vorgangsFirmen([actorId]);
  if (zeilen.length === 0) return [];
  const tomb = await q.query<{ companyId: string }>(`SELECT "companyId" FROM "CompanyTombstone" WHERE "userId" = $1`, [actorId]).catch(() => ({ rows: [] as Array<{ companyId: string }> }));
  const weg = new Set(tomb.rows.map((x) => x.companyId));
  const { ruhendePaare } = await import("./firmen-zustand");
  const ruhend = await ruhendePaare(q, [actorId]).catch(() => new Set<string>());
  return [...new Set(zeilen.filter((z) => z.companyId && !weg.has(z.companyId) && !ruhend.has(`${actorId}|${z.companyId}`)).map((z) => z.companyId))];
}

/** master-data: offene Listen (ohne Stand, FEHLER aelter als N Stunden); null bei aelterem Stand ohne Endpunkt. */
export async function offeneListenAusMasterData(companyIds: string[], neuerLeser = false): Promise<Array<{ companyId: string; stand: ListenStand }> | null> {
  try {
    const r = await masterData<{ firmen?: Array<{ companyId: string; stand: ListenStand }> }>("POST", "/internal/companies/shareholders/staende", {
      companyIds,
      nurOffen: true,
      fehlerAelterAlsStunden: NACHHOL_FEHLER_STUNDEN,
      ...(neuerLeser ? { keineVor: KEINE_GILT_AB, unsicherVor: LESER_STAND.seit } : {}),
    });
    return r.firmen ?? [];
  } catch (err) {
    if (/→\s*404\b/.test((err as Error).message)) return null;
    throw err;
  }
}

const gedaechtnisProzess: Gedaechtnis = new Map();

/** Takt mit den echten Abhaengigkeiten (aus startVerflechtungenCron). */
export async function nachholTakt(pool: pg.Pool): Promise<NachholBericht> {
  const { featureEnabledForEventTenant } = await import("./policy-guard");
  const r = await gesellschafterlistenNachholen(
    {
      aktiveNutzer: () => aktiveNutzerAus(pool),
      verflechtungenErlaubt: (tenantId) => featureEnabledForEventTenant(pool, tenantId, "verflechtungen"),
      bestand: (actorId) =>
        bestandDesNutzers(pool, actorId, async (userIds) => (await masterData<{ rows?: Array<{ userId: string; companyId: string }> }>("POST", "/internal/transactions/companies-by-users", { userIds })).rows ?? []),
      offeneListen: offeneListenAusMasterData,
      anstossen: kurzwegAnstossen,
      ohneAmtsdauer: (ids, hoechstens) => firmenOhneAmtsdauer(getProducerPool("structured-content"), ids, hoechstens),
      ohneFruehere: (ids, hoechstens) => firmenOhneFruehere(pool, getMasterDataPool(), ids, hoechstens),
    },
    gedaechtnisProzess,
  );
  if (r.masterDataAlt) logger.warn("[gesellschafterlisten] master-data ohne Stand-Endpunkt, Nachholung ausgesetzt");
  else if (r.angestossen || r.geparkt || r.unbekannt || r.amtsdauer || r.fruehere) logger.info(r, "[gesellschafterlisten] Nachholung");
  return r;
}

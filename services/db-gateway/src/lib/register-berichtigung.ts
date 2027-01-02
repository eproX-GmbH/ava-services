// Falsch gemeldete Registeraenderungen zuruecknehmen (Befund vom 2027-01-02).
//
// Vom 2026-12-28 (v0.1.1026) an las AVA den chronologischen Abdruck, wenn das Portal keinen
// strukturierten Inhalt anbot. Der Leser verlor umbrochene Personenzeilen; der Gateway uebernahm die
// kuerzere Liste und meldete die Fehlenden als ausgeschieden. Neue Faelle verhindert
// register-abgleich.ts. Dieser Durchgang raeumt auf, was bis dahin entstanden ist.
//
// Woran ein Fall zu erkennen ist: Jeder Persist legt den abgeloesten Stand als RegisterSnapshot ab und
// schreibt im selben Zug die Ereignisse. Blieb der Tag der letzten Eintragung dabei gleich, stand im
// Register nichts Neues; der Unterschied kam vom Lesen. Dafuer gilt dieselbe Regel wie fuer neue
// Ergebnisse (registerAbgleich), es gibt keine zweite.
//
// Je Firma, in dieser Reihenfolge (ein Abbruch dazwischen laesst sich wiederholen):
//   1. Ereignisse dieser Persists als widerlegt markieren. Nichts wird geloescht; alle Leser
//      (Meldungen, Zeitachse, Neuigkeiten-Mail, Firmen-Ereignisse) uebergehen sie.
//   2. Den letzten richtigen Stand wiederherstellen, wenn er noch verdraengt ist. Richtig heisst: vor
//      dem 2026-12-28 gelesen, also aus dem strukturierten Inhalt, und dieselbe letzte Eintragung wie
//      der heutige Stand. Hat inzwischen ein strukturierter Inhalt den Stand bestaetigt, bleibt er.
//   3. Rollen im Firmennetz (master-data) angleichen: faelschlich beendete wieder oeffnen.
//   4. Die abgeloesten Staende als Berichtigung kennzeichnen; die Zeitachse zeigt sie nicht mehr.
//
// Nur deutsche Registerblaetter. Kleine Buendel im Minutentakt, Fortschritt in der Datenbank, endet
// von selbst. REGISTER_BERICHTIGUNG_DISABLED=1 schaltet ab.

import type pg from "pg";
import { logger } from "./logger";
import { ensureGfSchema, ensureMerkhilfeSchema } from "./persist-bus";
import { registerRollenFuerSpiegel } from "./personen-regel";
import { getGatewayPool, getProducerPool } from "./producer-pools";
import { ensureProfileChangeSchema } from "./profile-changes";
import { masterData } from "./register-jobs";
import { registerAbgleich, registerTag } from "./register-abgleich";
import { istRollenArt, rollenArtPerson } from "./register-rolle";
import { QUELLE_BERICHTIGUNG, registerStandFelder, type RegisterFeld, type RegisterPerson, type RegisterStand } from "./register-verlauf";
import { personSchluessel } from "./stammdaten-vergleich";

/** Seit diesem Tag las die App ersatzweise den Abdruck. Was davor gespeichert wurde, kam aus dem SI. */
export const ABDRUCK_ERSATZ_SEIT = new Date("2026-12-28T00:00:00.000Z");

const TAG_MS = 86_400_000;
const JE_LAUF = 200;
const INTERVAL_MS = 60_000;
const FEHLER_IN_FOLGE = 5;

export interface AbgeloesterStand {
  id: string;
  stand: RegisterStand;
  felder: string[];
  bestandVon: Date | null;
  ersetztAm: Date;
  createdAt: Date;
}

export interface GespeichertePerson {
  id: number;
  firstName: string;
  lastName: string;
  birthDay: Date | null;
  city: string | null;
  bestelltAm: string | null;
  bestelltAmt: string | null;
  rolle: string | null;
}

export interface HeutigerStand {
  stand: RegisterStand;
  personen: GespeichertePerson[];
  abdruckGelesenAm: Date | null;
}

/**
 * War der Unterschied zwischen einem abgeloesten Stand und seinem Nachfolger nur ein Lesefehler?
 * `neuerTag` ist der Tag der letzten Eintragung im Nachfolger.
 */
export function nurLesefehler(companyId: string, s: Pick<AbgeloesterStand, "stand" | "felder" | "bestandVon">, neuerTag: string | null): boolean {
  // Ein neues Aenderungsdatum allein ist keine Aussage ueber die Firma.
  if (!s.felder.some((f) => f !== "lastRegisterModification" && f !== "lastRegisterEntry")) return false;
  let alt = registerTag(s.stand.lastRegisterEntry);
  const neu = registerTag(neuerTag);
  // Snapshots tragen nur den Tag in UTC. Altzeilen in Ortszeit stehen dort einen Tag zu frueh; hatte
  // AVA den neueren Tag beim letzten Lesen laengst hinter sich, ist es dieselbe Eintragung.
  if (alt && neu && Date.parse(neu) - Date.parse(alt) === TAG_MS && s.bestandVon && s.bestandVon.getTime() >= Date.parse(neu) + 2 * TAG_MS) alt = neu;
  const r = registerAbgleich({
    companyId,
    alt: { letzteEintragung: alt, gelesenAm: s.bestandVon, rollenBekannt: true },
    neu: { letzteEintragung: neu, quelle: "si", vollstaendig: true },
  });
  return !r.melden;
}

export type Wiederherstellung =
  | { tun: false; grund: "stand-gleich" | "anderer-lesefehler" | "neuere-eintragung" | "durch-si-bestaetigt" | "quelle-unklar" }
  | { tun: true; felder: RegisterFeld[]; personen: RegisterPerson[] | null };

/**
 * Muss der aelteste abgeloeste Stand seit dem 2026-12-28 wieder gelten? `faelle` sind die nur falsch
 * gelesenen Abloesungen einer Firma, aelteste zuerst.
 */
export function wiederherstellung(companyId: string, faelle: AbgeloesterStand[], heute: HeutigerStand): Wiederherstellung {
  const s = faelle.find((f) => f.ersetztAm >= ABDRUCK_ERSATZ_SEIT);
  if (!s) return { tun: false, grund: "anderer-lesefehler" };
  // Der abgeloeste Stand kann selbst aus einem Abdruck stammen: dann ist offen, welcher stimmt.
  if (!s.bestandVon || s.bestandVon >= ABDRUCK_ERSATZ_SEIT) return { tun: false, grund: "quelle-unklar" };
  if (!nurLesefehler(companyId, { ...s, felder: ["name"] }, heute.stand.lastRegisterEntry)) return { tun: false, grund: "neuere-eintragung" };
  // Ohne gelesenen Abdruck im selben Lauf kam der neue Stand aus dem SI, der massgeblichen Quelle.
  if (!heute.abdruckGelesenAm || heute.abdruckGelesenAm.getTime() < s.ersetztAm.getTime() - 3_600_000) return { tun: false, grund: "durch-si-bestaetigt" };

  // Leere Felder des alten Stands fuellte der Abdruck zu Recht; nur Verdraengtes zaehlt.
  const felder = registerStandFelder(s.stand, heute.stand).filter((f) => f !== "lastRegisterEntry" && f !== "lastRegisterModification" && !altLeer(s.stand, f));
  if (felder.length === 0) return { tun: false, grund: "stand-gleich" };
  if (!felder.includes("geschaeftsfuehrung")) return { tun: true, felder, personen: null };

  const jetzt = new Map(heute.personen.map((p) => [personSchluessel(p), p]));
  const frueher = new Map(s.stand.geschaeftsfuehrung.map((p) => [personSchluessel(p), p]));
  // Eine Rolle im Klartext nennt nur der SI. Steht sie an einer Person, die der alte Stand nicht kennt,
  // hat ihn ein SI abgeloest. Dasselbe gilt, wenn heute alle eine Rolle tragen, der alte Stand aber
  // keine kannte: Der Abdruck haette sie nicht liefern koennen.
  const neuMitRolle = heute.personen.some((p) => p.rolle && !frueher.has(personSchluessel(p)));
  const fehlend = s.stand.geschaeftsfuehrung.filter((p) => !jetzt.has(personSchluessel(p)));
  const rollenNachgeliefert = heute.personen.length > 0 && heute.personen.every((p) => p.rolle) && fehlend.length > 0 && fehlend.every((p) => !p.rollenArt);
  if (neuMitRolle || rollenNachgeliefert) return { tun: false, grund: "durch-si-bestaetigt" };
  return { tun: true, felder, personen: s.stand.geschaeftsfuehrung };
}

function altLeer(stand: RegisterStand, f: RegisterFeld): boolean {
  if (f === "geschaeftsfuehrung") return stand.geschaeftsfuehrung.length === 0;
  if (f === "address") return !stand.street && !stand.zipCode;
  const v = stand[f];
  return v == null || v === "";
}

// ---- Durchgang --------------------------------------------------------------------------------

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString().slice(0, 10) : null);

async function ensureSchema(gw: pg.Pool): Promise<void> {
  await ensureProfileChangeSchema(gw);
  await gw.query(`CREATE TABLE IF NOT EXISTS "RegisterBerichtigung" (
    "id"                INT PRIMARY KEY DEFAULT 1,
    "cursor"            TEXT NOT NULL DEFAULT '',
    "firmen"            INT  NOT NULL DEFAULT 0,
    "widerlegt"         INT  NOT NULL DEFAULT 0,
    "wiederhergestellt" INT  NOT NULL DEFAULT 0,
    "offen"             INT  NOT NULL DEFAULT 0,
    "fertigAt"          TIMESTAMPTZ,
    "updatedAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "RegisterBerichtigung_einzeilig" CHECK ("id" = 1)
  )`);
  await gw.query(`INSERT INTO "RegisterBerichtigung" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING`);
}

async function heutigerStand(sc: pg.Pool, companyId: string): Promise<HeutigerStand | null> {
  const r = await sc.query<Omit<RegisterStand, "geschaeftsfuehrung" | "lastRegisterEntry" | "lastRegisterModification"> & { lastRegisterEntry: Date | null; lastRegisterModification: Date | null; abdruckGelesenAm: Date | null }>(
    `SELECT name, "legalForm", street, "houseNumber", "zipCode", city, "foundingYear", "corporatePurpose",
            "shareCapital"::text AS "shareCapital", "lastRegisterEntry", "lastRegisterModification", "abdruckGelesenAm"
       FROM "StructuredContent" WHERE "companyId" = $1`,
    [companyId],
  );
  const z = r.rows[0];
  if (!z) return null;
  const personen = (
    await sc.query<GespeichertePerson>(
      `SELECT id, "firstName", "lastName", "birthDay", city, to_char("bestelltAm", 'YYYY-MM-DD') AS "bestelltAm", "bestelltAmt", "rolle"
         FROM "ManagingDirector" WHERE "companyId" = $1 ORDER BY id`,
      [companyId],
    )
  ).rows;
  const { abdruckGelesenAm, lastRegisterEntry, lastRegisterModification, ...rest } = z;
  return {
    abdruckGelesenAm: abdruckGelesenAm ? new Date(abdruckGelesenAm) : null,
    personen,
    stand: {
      ...rest,
      lastRegisterEntry: registerTag(lastRegisterEntry),
      lastRegisterModification: iso(lastRegisterModification),
      geschaeftsfuehrung: personen.map((m) => ({ firstName: m.firstName, lastName: m.lastName, birthDay: iso(m.birthDay), city: m.city, bestelltAm: m.bestelltAm, rollenArt: rollenArtPerson(m, companyId) })),
    },
  };
}

/** Alten Stand zurueckschreiben. Personen, die heute noch stehen, behalten ihre Zeile samt Rolle und Bestelldaten. */
async function schreibeZurueck(sc: pg.Pool, companyId: string, w: Extract<Wiederherstellung, { tun: true }>, alt: AbgeloesterStand, heute: HeutigerStand): Promise<boolean> {
  const client = await sc.connect();
  try {
    await client.query("BEGIN");
    const s = alt.stand;
    const f = new Set(w.felder);
    // Nur, wenn der Stand noch der gepruefte ist: Ein Persist oder ein zweiter Server war sonst schneller.
    const r = await client.query(
      `UPDATE "StructuredContent" SET
         name = CASE WHEN $2 THEN $3 ELSE name END,
         "legalForm" = CASE WHEN $4 THEN $5 ELSE "legalForm" END,
         street = CASE WHEN $6 THEN $7 ELSE street END,
         "houseNumber" = CASE WHEN $6 THEN $8 ELSE "houseNumber" END,
         "zipCode" = CASE WHEN $6 THEN $9 ELSE "zipCode" END,
         city = CASE WHEN $6 THEN $10 ELSE city END,
         "foundingYear" = CASE WHEN $11 THEN $12::int ELSE "foundingYear" END,
         "corporatePurpose" = CASE WHEN $13 THEN $14 ELSE "corporatePurpose" END,
         "shareCapital" = CASE WHEN $15 THEN $16::numeric ELSE "shareCapital" END,
         -- Der Abdruck galt als gelesen, war es aber nicht richtig: AVA darf ihn wieder holen.
         "abdruckGelesenAm" = NULL
       WHERE "companyId" = $1 AND date_trunc('milliseconds', "abdruckGelesenAm") = $17::timestamptz`,
      [
        companyId,
        f.has("name"), s.name ?? "",
        f.has("legalForm"), s.legalForm ?? "",
        f.has("address"), s.street ?? "", s.houseNumber ?? "", s.zipCode ?? "", s.city ?? "",
        f.has("foundingYear"), s.foundingYear,
        f.has("corporatePurpose"), s.corporatePurpose,
        f.has("shareCapital"), s.shareCapital,
        heute.abdruckGelesenAm,
      ],
    );
    if (r.rowCount === 0) {
      await client.query("ROLLBACK");
      return false;
    }
    if (w.personen) {
      const frueher = new Set(w.personen.map(personSchluessel));
      const jetzt = new Set(heute.personen.map(personSchluessel));
      const erfunden = heute.personen.filter((p) => !frueher.has(personSchluessel(p))).map((p) => p.id);
      if (erfunden.length > 0) await client.query(`DELETE FROM "ManagingDirector" WHERE "companyId" = $1 AND id = ANY($2::int[])`, [companyId, erfunden]);
      for (const p of w.personen) {
        if (jetzt.has(personSchluessel(p))) continue;
        await client.query(
          `INSERT INTO "ManagingDirector" ("firstName", "lastName", "birthDay", city, "companyId", "createdAt", "updatedAt", "bestelltAm", "bestelltAmt")
           VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7::date, $8)`,
          // createdAt heisst "seit wann kennt AVA die Person": spaetestens seit dem letzten Lesen des alten Stands.
          [p.firstName, p.lastName, p.birthDay ? new Date(p.birthDay) : null, p.city ?? null, companyId, alt.bestandVon, p.bestelltAm ?? null, istRollenArt(p.rollenArt) ? p.rollenArt : null],
        );
      }
    }
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface FirmenErgebnis {
  faelle: number;
  widerlegt: number;
  wiederhergestellt: boolean;
  /** Ein Fall seit dem 2026-12-28, bei dem der richtige Stand nicht sicher bestimmbar ist: bleibt, bis das Register neu gelesen wird. */
  offen: boolean;
}

/** Eine Firma durcharbeiten. Wirft, wenn ein Dienst nicht antwortet; ein zweiter Aufruf setzt fort. */
export async function berichtigeFirma(
  companyId: string,
  d: { gw: pg.Pool; sc: pg.Pool; spiegeln: (body: Record<string, unknown>) => Promise<unknown>; log: typeof logger },
): Promise<FirmenErgebnis> {
  const erg: FirmenErgebnis = { faelle: 0, widerlegt: 0, wiederhergestellt: false, offen: false };
  const zeilen = (
    await d.gw.query<AbgeloesterStand & { quelle: string }>(
      `SELECT id::text, quelle, stand, felder, "bestandVon", "ersetztAm", "createdAt"
         FROM "RegisterSnapshot" WHERE "companyId" = $1 ORDER BY "RegisterSnapshot".id ASC`,
      [companyId],
    )
  ).rows.map((z) => ({ ...z, bestandVon: z.bestandVon ? new Date(z.bestandVon) : null, ersetztAm: new Date(z.ersetztAm), createdAt: new Date(z.createdAt) }));
  const heute = await heutigerStand(d.sc, companyId);
  if (!heute) return erg;
  // Nachfolger eines abgeloesten Stands ist der naechste abgeloeste oder der heutige.
  const faelle = zeilen.filter((z, i) => z.quelle !== QUELLE_BERICHTIGUNG && nurLesefehler(companyId, z, zeilen[i + 1]?.stand.lastRegisterEntry ?? heute.stand.lastRegisterEntry));
  if (faelle.length === 0) return erg;
  erg.faelle = faelle.length;

  for (const z of faelle) {
    // Ereignis und abgeloester Stand desselben Persists tragen dasselbe bestandVon und entstehen direkt nacheinander.
    const r = await d.gw.query(
      `UPDATE "ProfileChangeEvent" SET "widerlegtAm" = NOW()
        WHERE "companyId" = $1 AND "bestandVon" IS NOT DISTINCT FROM $2::timestamptz AND "widerlegtAm" IS NULL
          AND "createdAt" BETWEEN $3::timestamptz - INTERVAL '5 minutes' AND $3::timestamptz + INTERVAL '5 minutes'`,
      [companyId, z.bestandVon, z.createdAt],
    );
    erg.widerlegt += r.rowCount ?? 0;
  }

  const seitErsatz = faelle.filter((z) => z.ersetztAm >= ABDRUCK_ERSATZ_SEIT);
  const erster = seitErsatz[0];
  if (erster) {
    const w = wiederherstellung(companyId, faelle, heute);
    if (w.tun) {
      // Den falschen Stand aufheben, bevor er ueberschrieben wird.
      await d.gw.query(
        `INSERT INTO "RegisterSnapshot" ("companyId", quelle, stand, felder, "bestandVon", "ersetztAm", "runId") VALUES ($1, $2, $3::jsonb, $4::text[], $5, NOW(), 'register-berichtigung')`,
        [companyId, QUELLE_BERICHTIGUNG, JSON.stringify(heute.stand), w.felder, erster.ersetztAm],
      );
      if (!(await schreibeZurueck(d.sc, companyId, w, erster, heute))) throw new Error("Stand wurde gleichzeitig geaendert");
      // Beim naechsten Lauf darf AVA das Register neu lesen, statt den Stand fuer frisch zu halten.
      await d.gw.query(`INSERT INTO "StructuredContentStale" ("companyId", grund) VALUES ($1, 'berichtigung') ON CONFLICT ("companyId") DO NOTHING`, [companyId]);
      erg.wiederhergestellt = true;
    } else erg.offen = w.grund === "quelle-unklar";
    d.log.info({ companyId, faelle: faelle.length, widerlegt: erg.widerlegt, ...(w.tun ? { felder: w.felder } : { grund: w.grund }) }, "[register-berichtigung] Firma geprueft");

    if (seitErsatz.some((z) => z.felder.includes("geschaeftsfuehrung"))) {
      const jetzt = w.tun ? await heutigerStand(d.sc, companyId) : heute;
      const { personen, rollenBekannt } = registerRollenFuerSpiegel(companyId, jetzt?.personen ?? []);
      if (personen.length > 0) await d.spiegeln({ companyId, personen, rollenBekannt, berichtigen: true, falschSeit: iso(erster.ersetztAm), quelle: "register-berichtigung" });
    }
  }
  await d.gw.query(`UPDATE "RegisterSnapshot" SET quelle = $2 WHERE id = ANY($1::bigint[])`, [faelle.map((z) => z.id), QUELLE_BERICHTIGUNG]);
  return erg;
}

let timer: NodeJS.Timeout | null = null;
let laeuft = false;

export async function runRegisterBerichtigungOnce(): Promise<{ fertig: boolean }> {
  const gw = getGatewayPool();
  const sc = getProducerPool("structured-content");
  await ensureSchema(gw);
  await ensureMerkhilfeSchema(sc);
  await ensureGfSchema(sc);
  const stand = (await gw.query<{ cursor: string; firmen: number; widerlegt: number; wiederhergestellt: number; offen: number; fertigAt: Date | null }>(`SELECT * FROM "RegisterBerichtigung" WHERE "id" = 1`)).rows[0];
  if (stand?.fertigAt) return { fertig: true };

  const ids = (
    await gw.query<{ companyId: string }>(
      `SELECT DISTINCT "companyId" FROM "RegisterSnapshot" WHERE "companyId" > $1 AND quelle <> $3 ORDER BY "companyId" ASC LIMIT $2`,
      [stand?.cursor ?? "", JE_LAUF, QUELLE_BERICHTIGUNG],
    )
  ).rows.map((r) => r.companyId);
  if (ids.length === 0) {
    await gw.query(`UPDATE "RegisterBerichtigung" SET "fertigAt" = NOW(), "updatedAt" = NOW() WHERE "id" = 1`);
    logger.info({ firmen: stand?.firmen ?? 0, widerlegt: stand?.widerlegt ?? 0, wiederhergestellt: stand?.wiederhergestellt ?? 0, offen: stand?.offen ?? 0 }, "[register-berichtigung] fertig");
    return { fertig: true };
  }

  const summe = { firmen: 0, widerlegt: 0, wiederhergestellt: 0, offen: 0 };
  let inFolge = 0;
  let letzte: string | null = null;
  let sicher: string | null = null;
  for (const companyId of ids) {
    try {
      const r = await berichtigeFirma(companyId, { gw, sc, log: logger, spiegeln: (body) => masterData("POST", "/internal/companies/register-roles", body) });
      if (r.faelle > 0) summe.firmen++;
      summe.widerlegt += r.widerlegt;
      if (r.wiederhergestellt) summe.wiederhergestellt++;
      if (r.offen) summe.offen++;
      inFolge = 0;
      sicher = companyId;
    } catch (err) {
      // Eine einzelne Firma darf den Durchgang nicht kippen; antwortet ein Dienst gar nicht, bleibt der Cursor davor stehen.
      inFolge++;
      logger.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "[register-berichtigung] Firma uebersprungen");
      if (inFolge >= FEHLER_IN_FOLGE) {
        letzte = sicher;
        break;
      }
    }
    letzte = companyId;
  }
  if (letzte !== null) {
    await gw.query(
      `UPDATE "RegisterBerichtigung" SET "cursor" = $1, "firmen" = "firmen" + $2, "widerlegt" = "widerlegt" + $3, "wiederhergestellt" = "wiederhergestellt" + $4, "offen" = "offen" + $5, "updatedAt" = NOW() WHERE "id" = 1`,
      [letzte, summe.firmen, summe.widerlegt, summe.wiederhergestellt, summe.offen],
    );
  }
  logger.info({ geprueft: ids.length, ...summe, cursor: letzte }, "[register-berichtigung] Buendel geprueft");
  return { fertig: false };
}

export function startRegisterBerichtigung(): void {
  if (process.env.REGISTER_BERICHTIGUNG_DISABLED === "1") {
    logger.info("[register-berichtigung] abgeschaltet (REGISTER_BERICHTIGUNG_DISABLED=1)");
    return;
  }
  if (timer) return;
  const tick = async () => {
    if (laeuft) return;
    laeuft = true;
    try {
      const r = await runRegisterBerichtigungOnce();
      if (r.fertig && timer) {
        clearInterval(timer);
        timer = null;
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-berichtigung] Durchgang fehlgeschlagen");
    } finally {
      laeuft = false;
    }
  };
  timer = setInterval(() => void tick(), INTERVAL_MS);
  timer.unref?.();
  setTimeout(() => void tick(), 90_000).unref?.();
}

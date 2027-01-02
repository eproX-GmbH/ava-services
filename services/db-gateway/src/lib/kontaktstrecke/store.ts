// Kontaktstrecke: Speicherzugriff (docs/PLAN_KONTAKTSTRECKE.md KS1/KS2). Rohe SQL ueber
// den Gateway-Pool wie bei Notizen und Dienst-Ereignissen. Alles ist auf die Organisation
// (tenantId) begrenzt; ein Lead gehoert einem Mitglied, die Organisation sieht nur, DASS es
// ihn gibt (Dubletten-Schutz), Einzelheiten sehen das Mitglied selbst, Admins und Mitglieder
// mit Einsicht.

import { createHash } from "node:crypto";
import type pg from "pg";
import { mitFirmennamen, namenZu } from "./firmennamen";
import { ALTER_FIRMENSCHLUESSEL } from "./firmenschluessel";
import { gleichePerson, hatPerson, personSchluesselFuer } from "./lead-person";
import { aktivieren, aufwecken, faelligeStufen, fortschreiben, GRUND_UNKLAR, heuteBerlin, interesseAus, istArbeitstag, type Faellig, type Fortschritt } from "./logik";
import type { Lead, LeadStatus, Meldung, Stand, Strecke, StreckeEingabeT, ZufuhrStand } from "./typen";

type Pool = pg.Pool;
type Zeile = Record<string, unknown>;

const id = (praefix: string): string => `${praefix}_${createHash("md5").update(`${Math.random()}${Date.now()}${process.hrtime.bigint()}`).digest("hex").slice(0, 22)}`;

export function adressHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

const iso = (d: unknown): string => (d instanceof Date ? d.toISOString() : String(d ?? ""));
/** DATE-Spalten kommen als Date (lokale Mitternacht) oder Text; immer JJJJ-MM-TT. */
const tag = (d: unknown): string | null => {
  if (d == null) return null;
  if (d instanceof Date) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return String(d).slice(0, 10);
};

export function zeileStrecke(r: Zeile): Strecke {
  return {
    id: String(r.id),
    name: String(r.name),
    beschreibung: (r.beschreibung as string | null) ?? null,
    aktiv: r.aktiv === true,
    stufen: (r.stufen as Strecke["stufen"]) ?? [],
    kriterien: (r.kriterien as Strecke["kriterien"]) ?? [],
    scoring: (r.scoring as Strecke["scoring"]) ?? null,
    tagesziel: (r.tagesziel as number | null) ?? null,
    arbeitstage: (r.arbeitstage as number[]) ?? [1, 2, 3, 4, 5],
    wirkungen: (r.wirkungen as Strecke["wirkungen"]) ?? null,
    abwesenheitTage: (r.abwesenheitTage as number | null) ?? null,
    zufuhr: (r.zufuhr as Strecke["zufuhr"]) ?? null,
    ansprechpartner: r.ansprechpartner === "kontakte" ? "kontakte" : "register",
    optionen: (r.optionen as Strecke["optionen"]) ?? {},
    createdBy: String(r.createdBy),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

export function zeileLead(r: Zeile): Lead {
  return {
    id: String(r.id),
    streckeId: String(r.streckeId),
    companyId: String(r.companyId),
    companyName: (r.companyName as string | null) ?? null,
    personId: (r.personId as string | null) ?? null,
    personName: (r.personName as string | null) ?? null,
    personGebunden: Boolean(r.personSchluessel),
    zustaendig: String(r.zustaendig),
    zustaendigName: (r.zustaendigName as string | null) ?? null,
    status: String(r.status) as LeadStatus,
    stand: (r.stand as Stand) ?? {},
    pausiertBis: tag(r.pausiertBis),
    stoppGrund: (r.stoppGrund as string | null) ?? null,
    pruefung: (r.pruefung as Lead["pruefung"]) ?? null,
    pruefStand: (r.pruefStand as Lead["pruefStand"]) ?? null,
    score: r.score == null ? null : Number(r.score),
    interesse: r.interesse == null ? null : Number(r.interesse),
    kontaktgrundlage: (r.kontaktgrundlage as Lead["kontaktgrundlage"]) ?? null,
    aktivAb: tag(r.aktivAb),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

export function zeileAktivitaet(r: Zeile) {
  return {
    id: String(r.id),
    leadId: String(r.leadId),
    companyId: String(r.companyId),
    personId: (r.personId as string | null) ?? null,
    kanal: String(r.kanal),
    ereignis: String(r.ereignis),
    stufe: (r.stufe as string | null) ?? null,
    klasse: (r.klasse as string | null) ?? null,
    ergebnis: (r.ergebnis as string | null) ?? null,
    zeitpunkt: iso(r.zeitpunkt),
    erfasstVon: String(r.erfasstVon),
    actorId: String(r.actorId),
    verfasser: (r.verfasser as string | null) ?? null,
    beleg: (r.beleg as string | null) ?? null,
    notiz: (r.notiz as string | null) ?? null,
    daten: (r.daten as Record<string, unknown> | null) ?? null,
  };
}

export function zeileSperre(r: Zeile) {
  return {
    id: String(r.id),
    companyId: (r.companyId as string | null) ?? null,
    companyName: (r.companyName as string | null) ?? null,
    personId: (r.personId as string | null) ?? null,
    personName: (r.personName as string | null) ?? null,
    adresse: r.adressHash != null,
    art: String(r.art) as "widerspruch" | "absage" | "pause" | "kunde" | "manuell",
    kanal: (r.kanal as string | null) ?? null,
    bis: tag(r.bis),
    grund: (r.grund as string | null) ?? null,
    quelle: (r.quelle as string | null) ?? null,
    actorId: String(r.actorId),
    createdAt: iso(r.createdAt),
  };
}

export function zeileVorgang(r: Zeile) {
  return {
    id: String(r.id),
    leadId: (r.leadId as string | null) ?? null,
    companyId: (r.companyId as string | null) ?? null,
    kanal: String(r.kanal),
    schluessel: String(r.schluessel),
    zustand: String(r.zustand) as "freigegeben" | "uebergeben" | "bestaetigt" | "fehler",
    beleg: (r.beleg as string | null) ?? null,
    fehler: (r.fehler as string | null) ?? null,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

// ---- Rechte ---------------------------------------------------------------

export async function rolleVon(pool: Pool, tenantId: string, actorId: string): Promise<string | null> {
  const r = await pool.query<{ role: string }>(`SELECT "role" FROM "TenantMember" WHERE "tenantId" = $1 AND "actorId" = $2`, [tenantId, actorId]);
  return r.rows[0]?.role ?? null;
}

export function istAdmin(rolle: string | null): boolean {
  return rolle === "owner" || rolle === "admin";
}

/** Darf das Mitglied die Leads aller Mitglieder einsehen (Admin oder Einsicht)? */
export async function darfAlles(pool: Pool, tenantId: string, actorId: string): Promise<boolean> {
  const r = await pool.query<{ admin: boolean; einsicht: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM "TenantMember" WHERE "tenantId" = $1 AND "actorId" = $2 AND "role" IN ('owner','admin')) AS "admin",
            EXISTS(SELECT 1 FROM "KontaktEinsicht" WHERE "tenantId" = $1 AND "actorId" = $2) AS "einsicht"`,
    [tenantId, actorId],
  );
  return r.rows[0]?.admin === true || r.rows[0]?.einsicht === true;
}

// ---- Strecken -------------------------------------------------------------

export async function listeStrecken(pool: Pool, tenantId: string): Promise<Strecke[]> {
  const r = await pool.query(`SELECT * FROM "KontaktStrecke" WHERE "tenantId" = $1 AND "geloeschtAt" IS NULL ORDER BY "createdAt"`, [tenantId]);
  return r.rows.map(zeileStrecke);
}

export async function leseStrecke(pool: Pool, tenantId: string, streckeId: string): Promise<Strecke | null> {
  const r = await pool.query(`SELECT * FROM "KontaktStrecke" WHERE "tenantId" = $1 AND "id" = $2 AND "geloeschtAt" IS NULL`, [tenantId, streckeId]);
  return r.rows[0] ? zeileStrecke(r.rows[0]) : null;
}

export async function speichereStrecke(pool: Pool, tenantId: string, actorId: string, streckeId: string | null, e: StreckeEingabeT): Promise<Strecke> {
  const werte = [
    e.name,
    e.beschreibung ?? null,
    e.aktiv ?? true,
    JSON.stringify(e.stufen),
    JSON.stringify(e.kriterien ?? []),
    e.scoring ? JSON.stringify(e.scoring) : null,
    e.tagesziel ?? null,
    e.arbeitstage ?? [1, 2, 3, 4, 5],
    e.wirkungen ? JSON.stringify(e.wirkungen) : null,
    e.abwesenheitTage ?? null,
    e.zufuhr ? JSON.stringify(e.zufuhr) : null,
  ];
  if (streckeId) {
    // Die Zufuhr bleibt stehen, wenn die Aenderung sie nicht nennt (null entfernt sie). Aendert
    // sie sich (anderer Ort, anderer Umkreis), beginnt die Suche dort von vorn. Genannte Zusaetze
    // (optionen) kommen zu den bestehenden; eine leere Angabe schaltet alle ab.
    const r = await pool.query(
      `UPDATE "KontaktStrecke" SET "name" = $3, "beschreibung" = $4, "aktiv" = $5, "stufen" = $6::jsonb, "kriterien" = $7::jsonb, "scoring" = $8::jsonb,
              "tagesziel" = $9, "arbeitstage" = $10::int[], "wirkungen" = $11::jsonb, "abwesenheitTage" = $12,
              "zufuhrStand" = CASE WHEN NOT $14::boolean OR "zufuhr" IS NOT DISTINCT FROM $13::jsonb THEN "zufuhrStand" ELSE NULL END,
              "zufuhr" = CASE WHEN $14::boolean THEN $13::jsonb ELSE "zufuhr" END,
              "ansprechpartner" = COALESCE($15, "ansprechpartner"), "optionen" = CASE WHEN $16::jsonb IS NULL THEN "optionen" WHEN $16::jsonb = '{}'::jsonb THEN $16::jsonb ELSE COALESCE("optionen", '{}'::jsonb) || $16::jsonb END, "updatedAt" = NOW()
        WHERE "tenantId" = $1 AND "id" = $2 AND "geloeschtAt" IS NULL RETURNING *`,
      [tenantId, streckeId, ...werte, e.zufuhr !== undefined, e.ansprechpartner ?? null, e.optionen ? JSON.stringify(e.optionen) : null],
    );
    if (!r.rows[0]) throw new Error("strecke_unbekannt");
    return zeileStrecke(r.rows[0]);
  }
  const r = await pool.query(
    `INSERT INTO "KontaktStrecke" ("id", "tenantId", "createdBy", "name", "beschreibung", "aktiv", "stufen", "kriterien", "scoring", "tagesziel", "arbeitstage", "wirkungen", "abwesenheitTage", "zufuhr", "ansprechpartner", "optionen")
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11::int[], $12::jsonb, $13, $14::jsonb, $15, $16::jsonb) RETURNING *`,
    [id("ks"), tenantId, actorId, ...werte, e.ansprechpartner ?? "register", JSON.stringify(e.optionen ?? {})],
  );
  return zeileStrecke(r.rows[0]);
}

export async function loescheStrecke(pool: Pool, tenantId: string, streckeId: string): Promise<boolean> {
  const r = await pool.query(`UPDATE "KontaktStrecke" SET "geloeschtAt" = NOW(), "aktiv" = FALSE WHERE "tenantId" = $1 AND "id" = $2 AND "geloeschtAt" IS NULL`, [tenantId, streckeId]);
  return (r.rowCount ?? 0) > 0;
}

// ---- Leads ----------------------------------------------------------------

const LEAD_SELECT = `SELECT l.*, m."name" AS "zustaendigName" FROM "KontaktLead" l LEFT JOIN "TenantMember" m ON m."actorId" = l."zustaendig"`;

export async function leseLead(pool: Pool, tenantId: string, leadId: string): Promise<Lead | null> {
  const r = await pool.query(`${LEAD_SELECT} WHERE l."tenantId" = $1 AND l."id" = $2`, [tenantId, leadId]);
  return r.rows[0] ? (await mitFirmennamen(pool, tenantId, [zeileLead(r.rows[0])]))[0]! : null;
}

/** Pool oder Verbindung in einer Transaktion. */
type Abfrage = { query: Pool["query"] };

/**
 * Alle Leads einer Firma (Firmen-Lead und Leads einzelner Personen). Vorn steht der Hauptlead:
 * was laeuft vor dem, was wartet, vor dem Beendeten; bei gleichem Stand der aeltere.
 */
export async function leseLeadsZuFirma(db: Abfrage, tenantId: string, companyId: string): Promise<Lead[]> {
  const r = await db.query(
    `${LEAD_SELECT} WHERE l."tenantId" = $1 AND l."companyId" = $2
      ORDER BY CASE l."status" WHEN 'aktiv' THEN 0 WHEN 'pausiert' THEN 1 WHEN 'bereit' THEN 2 WHEN 'pruefliste' THEN 3 WHEN 'pruefung' THEN 4 ELSE 5 END, l."createdAt", l."id"`,
    [tenantId, companyId],
  );
  return mitFirmennamen(db, tenantId, r.rows.map(zeileLead));
}

/** Saemtliche Leads zu mehreren Firmen (ohne Reihenfolge), fuer die Auswahl der Pruefung. */
export async function leseLeadsZuFirmen(pool: Pool, tenantId: string, companyIds: string[]): Promise<Lead[]> {
  if (companyIds.length === 0) return [];
  const r = await pool.query(`${LEAD_SELECT} WHERE l."tenantId" = $1 AND l."companyId" = ANY($2::text[])`, [tenantId, companyIds]);
  return r.rows.map(zeileLead);
}

/** Der Hauptlead einer Firma; hat sie nur einen Lead, ist es dieser. */
export async function leseLeadZuFirma(pool: Pool, tenantId: string, companyId: string): Promise<Lead | null> {
  return (await leseLeadsZuFirma(pool, tenantId, companyId))[0] ?? null;
}

/** Der Lead dieser Person bei dieser Firma; ohne eigenen Lead der Hauptlead der Firma. */
export function leadDerPerson(leads: Lead[], person: { personId?: string | null; personName?: string | null }): Lead | null {
  return (hatPerson(person) ? leads.find((l) => gleichePerson(l, person)) : undefined) ?? leads[0] ?? null;
}

export interface LeadAnlage {
  streckeId: string;
  companyId: string;
  companyName?: string;
  personId?: string;
  personName?: string;
  status?: LeadStatus;
  pruefung?: Lead["pruefung"];
  score?: number;
  kontaktgrundlage?: Lead["kontaktgrundlage"];
  stoppGrund?: string;
}

export interface LeadAnlageErgebnis {
  lead: Lead;
  /** true = ein neuer Lead ist entstanden. */
  neu: boolean;
  /** true = der noch nicht gestartete Firmen-Lead derselben Strecke gilt jetzt dieser Person. */
  uebernommen: boolean;
}

/**
 * Legt einen Lead an. Eindeutig je Organisation ist Firma + Person; ohne genannte Person gibt es
 * je Firma hoechstens einen Lead. Was schon da ist, kommt zurueck (`neu: false`); nur was ihm fehlt
 * und hier genannt ist, wird ergaenzt (Firmenname, Kennung derselben Person, PM-2026-0102):
 *
 *   - die Firma liegt bei einem anderen Mitglied (Zustaendigkeit gilt fuer die ganze Firma),
 *   - dieselbe Person ist bei dieser Firma schon Lead, gleich in welcher Strecke,
 *   - ohne genannte Person: die Firma hat schon irgendeinen Lead.
 *
 * Wartet in derselben Strecke ein Firmen-Lead, der noch niemanden hat und nicht gestartet ist,
 * gilt er kuenftig der genannten Person, statt als zweiter Eintrag danebenzustehen.
 */
export async function legeLeadAn(pool: Pool, tenantId: string, actorId: string, strecke: Strecke, a: LeadAnlage, heute = heuteBerlin()): Promise<LeadAnlageErgebnis> {
  const status = a.status ?? "pruefung";
  const stand = status === "aktiv" ? aktivieren(strecke, {}, heute) : {};
  const person = { personId: a.personId?.trim() || null, personName: a.personName?.trim() || null };
  const schluessel = personSchluesselFuer(person);
  const companyName = a.companyName?.trim() || (await namenZu([a.companyId])).get(a.companyId) || null;
  const client = await pool.connect();
  let da: Lead[] = [];
  try {
    await client.query("BEGIN");
    // Zwei Aufnahmen derselben Firma nacheinander: Der Index erkennt nur gleiche Schluessel, nicht
    // „Jung, Jan“ (Register, mit Kennung) und „Jan Jung“ (ohne).
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`KontaktLead:${tenantId}:${a.companyId}`]);
    da = await leseLeadsZuFirma(client, tenantId, a.companyId);
    const gleich = schluessel ? da.find((l) => gleichePerson(l, person)) : undefined;
    const fremd = da.find((l) => l.zustaendig !== actorId);
    const vorhanden = fremd ? (gleich ?? fremd) : schluessel ? gleich : da[0];
    if (vorhanden) {
      if (gleich && !fremd && !gleich.personGebunden && gleich.streckeId === strecke.id) {
        // Der Firmen-Lead hat diese Person schon als Ansprechpartner; ab jetzt gilt er fest fuer sie.
        await client.query(`UPDATE "KontaktLead" SET "personSchluessel" = $3 WHERE "tenantId" = $1 AND "id" = $2`, [tenantId, gleich.id, schluessel]);
      }
      if (!fremd) {
        // Der Dubletten-Schluessel bleibt, wie er ist; die Kennung hilft beim Finden der Kontaktwege.
        await client.query(
          `UPDATE "KontaktLead" SET "companyName" = COALESCE("companyName", $3), "personId" = COALESCE("personId", $4) WHERE "tenantId" = $1 AND "id" = $2 AND (("companyName" IS NULL AND $3::text IS NOT NULL) OR ("personId" IS NULL AND $4::text IS NOT NULL))`,
          [tenantId, vorhanden.id, companyName, gleich ? person.personId : null],
        );
      }
      await client.query("COMMIT");
      return { lead: (await leseLead(pool, tenantId, vorhanden.id)) ?? vorhanden, neu: false, uebernommen: false };
    }
    const offen = schluessel ? da.find((l) => !l.personGebunden && !hatPerson(l) && l.streckeId === strecke.id && l.aktivAb === null && VOR_EINTRITT.has(l.status)) : undefined;
    const leadId = offen?.id ?? id("kl");
    const werte = [
      status, JSON.stringify(stand), a.pruefung ? JSON.stringify(a.pruefung) : null, a.score ?? null, a.kontaktgrundlage ? JSON.stringify(a.kontaktgrundlage) : null,
      a.stoppGrund ?? null, status === "aktiv" ? heute : null, person.personId, person.personName, schluessel, companyName,
    ];
    if (offen) {
      // Welche Quelle schon angestossen wurde, bleibt stehen; das Ergebnis galt der Firma ohne Person.
      await client.query(
        `UPDATE "KontaktLead" SET "status" = $3, "stand" = $4::jsonb, "pruefung" = $5::jsonb, "score" = $6, "kontaktgrundlage" = COALESCE($7::jsonb, "kontaktgrundlage"), "stoppGrund" = $8, "aktivAb" = $9,
                "personId" = $10, "personName" = $11, "personSchluessel" = $12, "companyName" = COALESCE("companyName", $13),
                "pruefStand" = CASE WHEN "pruefStand" ? 'angestossen' THEN jsonb_build_object('angestossen', "pruefStand"->'angestossen') ELSE NULL END, "updatedAt" = NOW()
          WHERE "tenantId" = $1 AND "id" = $2`,
        [tenantId, leadId, ...werte],
      );
    } else {
      await client.query(
        `INSERT INTO "KontaktLead" ("tenantId", "id", "status", "stand", "pruefung", "score", "kontaktgrundlage", "stoppGrund", "aktivAb", "personId", "personName", "personSchluessel", "companyName", "streckeId", "companyId", "zustaendig")
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [tenantId, leadId, ...werte, strecke.id, a.companyId, actorId],
      );
    }
    await client.query("COMMIT");
    const lead = await leseLead(pool, tenantId, leadId);
    if (!lead) throw new Error("lead_nicht_lesbar");
    return { lead, neu: !offen, uebernommen: Boolean(offen) };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    // Zwischen Kandidat und Freigabe gilt noch "eine Firma, ein Lead" (firmenschluessel.ts).
    if (da[0] && istAlterFirmenschluessel(e)) return { lead: da[0], neu: false, uebernommen: false };
    throw e;
  } finally {
    client.release();
  }
}

const istAlterFirmenschluessel = (e: unknown): boolean =>
  (e as { code?: unknown })?.code === "23505" && (e as { constraint?: unknown }).constraint === ALTER_FIRMENSCHLUESSEL;

/** Status, in denen ein Lead noch nicht in der Strecke ist. */
const VOR_EINTRITT = new Set<LeadStatus>(["pruefung", "pruefliste", "bereit"]);

/** Fuer diese Person laeuft bei der Firma schon ein anderer Lead. */
export class PersonVergebenFehler extends Error {
  constructor(public readonly lead: Lead) {
    super("person_vergeben");
  }
}

export interface LeadFilter {
  streckeId?: string;
  status?: LeadStatus[];
  zustaendig?: string;
  limit: number;
  offset: number;
}

export async function listeLeads(pool: Pool, tenantId: string, f: LeadFilter): Promise<{ items: Lead[]; gesamt: number }> {
  const wo: string[] = [`l."tenantId" = $1`];
  const p: unknown[] = [tenantId];
  if (f.streckeId) { p.push(f.streckeId); wo.push(`l."streckeId" = $${p.length}`); }
  if (f.status && f.status.length > 0) { p.push(f.status); wo.push(`l."status" = ANY($${p.length}::text[])`); }
  if (f.zustaendig) { p.push(f.zustaendig); wo.push(`l."zustaendig" = $${p.length}`); }
  const zahl = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM "KontaktLead" l WHERE ${wo.join(" AND ")}`, p);
  p.push(f.limit, f.offset);
  const r = await pool.query(`${LEAD_SELECT} WHERE ${wo.join(" AND ")} ORDER BY l."updatedAt" DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
  return { items: await mitFirmennamen(pool, tenantId, r.rows.map(zeileLead)), gesamt: Number(zahl.rows[0]?.n ?? 0) };
}

export interface LeadAenderung {
  status?: LeadStatus;
  pausiertBis?: string | null;
  stoppGrund?: string | null;
  zustaendig?: string;
  personId?: string | null;
  personName?: string | null;
  pruefung?: Lead["pruefung"];
  score?: number | null;
  kontaktgrundlage?: Lead["kontaktgrundlage"];
}

/**
 * Lead von Hand aendern. Eine genannte Person bindet den Lead an genau sie; wechselt die Person,
 * gilt das bisherige Pruefergebnis nicht mehr. Die Zustaendigkeit gilt fuer die ganze Firma: alle
 * Leads der Firma gehen gemeinsam ueber.
 */
export async function aendereLead(pool: Pool, tenantId: string, strecke: Strecke, lead: Lead, a: LeadAenderung, heute = heuteBerlin()): Promise<Lead> {
  let stand = lead.stand;
  let aktivAb = lead.aktivAb;
  let pausiertBis = a.pausiertBis !== undefined ? a.pausiertBis : lead.pausiertBis;
  let stoppGrund = a.stoppGrund !== undefined ? a.stoppGrund : lead.stoppGrund;
  const status = a.status ?? lead.status;
  if (a.status === "aktiv" && lead.status !== "aktiv") {
    // Eintritt (oder Wiedereintritt aus Pruefliste/Pause): Startstufen faellig, Offenes fruehestens heute.
    stand = aktivieren(strecke, stand, heute);
    const wach = aufwecken(strecke, { status: "pausiert", stand, pausiertBis: heute, stoppGrund: null }, heute);
    if (wach) stand = wach.stand;
    aktivAb = aktivAb ?? heute;
    pausiertBis = null;
    stoppGrund = null;
  } else if (a.status === "aktiv") {
    // Laeuft schon: Was auf eine fehlende Angabe wartet, gleich noch einmal ansehen statt erst morgen.
    stand = Object.fromEntries(Object.entries(stand).map(([k, st]) => [k, st.wartetSeit ? { ...st, geprueftAm: undefined } : st]));
  }
  const personGenannt = a.personId !== undefined || a.personName !== undefined;
  const person = { personId: a.personId !== undefined ? a.personId : lead.personId, personName: a.personName !== undefined ? a.personName : lead.personName };
  // Nur ein anderer Name oder nur eine andere Kennung: Die alte Haelfte gehoerte der bisherigen Person.
  if (a.personName && a.personId === undefined && lead.personName && !gleichePerson({ personName: lead.personName }, { personName: a.personName })) person.personId = null;
  if (a.personId && a.personName === undefined && lead.personId && a.personId !== lead.personId) person.personName = null;
  const gewechselt = personGenannt && hatPerson(lead) && !gleichePerson(lead, person);
  if (personGenannt) {
    const andere = (await leseLeadsZuFirma(pool, tenantId, lead.companyId)).filter((l) => l.id !== lead.id);
    const vergeben = andere.find((l) => (hatPerson(person) ? gleichePerson(l, person) : !l.personGebunden));
    if (vergeben) throw new PersonVergebenFehler(vergeben);
  }
  const pruefung = a.pruefung !== undefined ? a.pruefung : gewechselt ? null : lead.pruefung;
  const score = a.score !== undefined ? a.score : gewechselt ? null : lead.score;
  const r = await pool.query(
    `UPDATE "KontaktLead" SET "status" = $3, "stand" = $4::jsonb, "pausiertBis" = $5, "stoppGrund" = $6, "zustaendig" = $7, "personId" = $8, "personName" = $9,
            "pruefung" = $10::jsonb, "score" = $11, "kontaktgrundlage" = $12::jsonb, "aktivAb" = $13, "personSchluessel" = COALESCE($14, "personSchluessel"),
            "pruefStand" = CASE WHEN NOT $15::boolean THEN "pruefStand" WHEN "pruefStand" ? 'angestossen' THEN jsonb_build_object('angestossen', "pruefStand"->'angestossen') ELSE NULL END, "updatedAt" = NOW()
      WHERE "tenantId" = $1 AND "id" = $2 RETURNING "id"`,
    [
      tenantId, lead.id, status, JSON.stringify(stand), pausiertBis, stoppGrund, a.zustaendig ?? lead.zustaendig,
      person.personId, person.personName, JSON.stringify(pruefung), score,
      JSON.stringify(a.kontaktgrundlage !== undefined ? a.kontaktgrundlage : lead.kontaktgrundlage), aktivAb, personGenannt ? personSchluesselFuer(person) : null, gewechselt,
    ],
  );
  if (!r.rows[0]) throw new Error("lead_unbekannt");
  if (a.zustaendig && a.zustaendig !== lead.zustaendig) {
    await pool.query(`UPDATE "KontaktLead" SET "zustaendig" = $4, "updatedAt" = NOW() WHERE "tenantId" = $1 AND "companyId" = $2 AND "id" <> $3 AND "zustaendig" <> $4`, [tenantId, lead.companyId, lead.id, a.zustaendig]);
  }
  return (await leseLead(pool, tenantId, lead.id))!;
}

/** Ergebnis einer Pruefung am Lead speichern. Status und Person nur, wenn angegeben. */
export async function speicherePruefung(
  pool: Pool,
  tenantId: string,
  leadId: string,
  p: { pruefung: Lead["pruefung"]; score: number | null; pruefStand: Lead["pruefStand"]; status?: LeadStatus; stoppGrund?: string | null; personId?: string | null; personName?: string | null },
): Promise<Lead> {
  await pool.query(
    `UPDATE "KontaktLead" SET "pruefung" = $3::jsonb, "score" = $4, "pruefStand" = $5::jsonb,
            "status" = COALESCE($6, "status"), "stoppGrund" = CASE WHEN $6::text IS NULL THEN "stoppGrund" ELSE $7 END,
            "personId" = COALESCE("personId", $8), "personName" = COALESCE("personName", $9), "updatedAt" = NOW()
      WHERE "tenantId" = $1 AND "id" = $2`,
    [tenantId, leadId, JSON.stringify(p.pruefung ?? null), p.score, JSON.stringify(p.pruefStand ?? null), p.status ?? null, p.stoppGrund ?? null, p.personId ?? null, p.personName ?? null],
  );
  return (await leseLead(pool, tenantId, leadId))!;
}

// ---- Sperren --------------------------------------------------------------

export interface SperrFrage {
  companyId?: string;
  personId?: string;
  email?: string;
  kanal?: string;
}

export async function aktiveSperren(pool: Pool, tenantId: string, f: SperrFrage, heute = heuteBerlin()) {
  const oder: string[] = [];
  const p: unknown[] = [tenantId, heute];
  if (f.companyId) { p.push(f.companyId); oder.push(`"companyId" = $${p.length}`); }
  if (f.personId) { p.push(f.personId); oder.push(`"personId" = $${p.length}`); }
  if (f.email && f.email.includes("@")) { p.push(adressHash(f.email)); oder.push(`"adressHash" = $${p.length}`); }
  if (oder.length === 0) return [];
  let kanal = "";
  if (f.kanal) { p.push(f.kanal); kanal = ` AND ("kanal" IS NULL OR "kanal" = $${p.length})`; }
  const r = await pool.query(
    `SELECT * FROM "KontaktSperre" WHERE "tenantId" = $1 AND "aufgehobenAt" IS NULL AND ("bis" IS NULL OR "bis" >= $2::date) AND (${oder.join(" OR ")})${kanal} ORDER BY "createdAt" DESC`,
    p,
  );
  return r.rows.map(zeileSperre);
}

export interface SperrAnlage {
  companyId?: string;
  companyName?: string;
  personId?: string;
  personName?: string;
  email?: string;
  art: "widerspruch" | "absage" | "pause" | "kunde" | "manuell";
  kanal?: string;
  bis?: string;
  grund?: string;
  quelle?: string;
}

/** Legt eine Sperre an und haelt laufende Leads der Firma bzw. Person an. */
export async function legeSperreAn(pool: Pool, tenantId: string, actorId: string, s: SperrAnlage) {
  const r = await pool.query(
    `INSERT INTO "KontaktSperre" ("id", "tenantId", "companyId", "companyName", "personId", "personName", "adressHash", "art", "kanal", "bis", "grund", "quelle", "actorId")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
    [id("sp"), tenantId, s.companyId ?? null, s.companyName ?? null, s.personId ?? null, s.personName ?? null, s.email ? adressHash(s.email) : null, s.art, s.kanal ?? null, s.bis ?? null, s.grund ?? null, s.quelle ?? null, actorId],
  );
  // Sperre ueber alle Kanaele: laufende Leads anhalten. Eine Sperre nur fuer einen Kanal laesst die Strecke weiterlaufen.
  if (!s.kanal && (s.companyId || s.personId)) {
    const pause = s.art === "pause" && s.bis;
    await pool.query(
      `UPDATE "KontaktLead" SET "status" = $4, "pausiertBis" = $5, "stoppGrund" = $6, "updatedAt" = NOW()
        WHERE "tenantId" = $1 AND "status" IN ('pruefung','pruefliste','bereit','aktiv','pausiert')
          AND (($2::text IS NOT NULL AND "companyId" = $2) OR ($3::text IS NOT NULL AND "personId" = $3))`,
      [tenantId, s.companyId ?? null, s.personId ?? null, pause ? "pausiert" : "gestoppt", pause ? s.bis : null, `Kontaktsperre: ${s.art}`],
    );
  }
  return zeileSperre(r.rows[0]);
}

export async function listeSperren(pool: Pool, tenantId: string, limit: number) {
  const r = await pool.query(`SELECT * FROM "KontaktSperre" WHERE "tenantId" = $1 AND "aufgehobenAt" IS NULL ORDER BY "createdAt" DESC LIMIT $2`, [tenantId, limit]);
  return r.rows.map(zeileSperre);
}

export async function hebeSperreAuf(pool: Pool, tenantId: string, actorId: string, sperrId: string): Promise<boolean> {
  const r = await pool.query(`UPDATE "KontaktSperre" SET "aufgehobenAt" = NOW(), "aufgehobenVon" = $3 WHERE "tenantId" = $1 AND "id" = $2 AND "aufgehobenAt" IS NULL`, [tenantId, sperrId, actorId]);
  return (r.rowCount ?? 0) > 0;
}

// ---- Protokoll ------------------------------------------------------------

/** Ereignisse, mit denen AVA etwas nach aussen vorbereitet oder ausloest; bei Sperre nicht erlaubt. */
const AUSGEHEND = new Set(["entwurf", "freigegeben", "uebergeben"]);

export class GesperrtFehler extends Error {
  constructor(public readonly sperren: ReturnType<typeof zeileSperre>[]) {
    super("gesperrt");
  }
}

export async function listeAktivitaeten(pool: Pool, tenantId: string, leadId: string, limit = 200) {
  const r = await pool.query(
    `SELECT a.*, m."name" AS "verfasser" FROM "KontaktAktivitaet" a LEFT JOIN "TenantMember" m ON m."actorId" = a."actorId"
      WHERE a."tenantId" = $1 AND a."leadId" = $2 ORDER BY a."zeitpunkt" DESC, a."createdAt" DESC LIMIT $3`,
    [tenantId, leadId, limit],
  );
  return r.rows.map(zeileAktivitaet);
}

export interface MeldeErgebnis {
  aktivitaet: ReturnType<typeof zeileAktivitaet>;
  lead: Lead;
  /** false = derselbe Beleg war schon festgehalten; der Stand wurde nicht erneut fortgeschrieben. */
  neu: boolean;
  fortschritt: Pick<Fortschritt, "stufe" | "wirkung" | "hinweis"> & { gesperrt: boolean };
}

/**
 * Meinen `x` und `e` dasselbe Ereignis eines Dienstes? Nutzen mehrere Mitglieder dasselbe Konto beim
 * Dienst, meldet der es an jede eingetragene Adresse, also je Mitglied einmal (PM-2027-0129).
 */
const GLEICHES_EREIGNIS = `x."tenantId" = e."tenantId" AND x."actorId" <> e."actorId"
  AND x."typ" IS NOT DISTINCT FROM e."typ" AND x."linkedinSlug" IS NOT DISTINCT FROM e."linkedinSlug"
  AND x."empfangenAt" BETWEEN e."empfangenAt" - INTERVAL '15 minutes' AND e."empfangenAt" + INTERVAL '15 minutes'
  AND (x."nutzlast" = e."nutzlast" OR x."nutzlast"->>'timestamp' = e."nutzlast"->>'timestamp')`;

/** Kennung des Ereignisses, wenn die Meldung aus dem Rueckkanal eines Dienstes stammt. */
function ereignisKennung(m: Meldung): string | null {
  const id = m.erfasstVon === "dienst" ? m.daten?.ereignisId : undefined;
  return typeof id === "string" && id ? id : null;
}

/** Hat das zustaendige Mitglied dasselbe Ereignis selbst bekommen? Dann haelt dessen AVA es fest und benachrichtigt es. */
async function empfaengtSelbst(client: pg.PoolClient, tenantId: string, actorId: string, lead: Lead, ereignisId: string): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM "DienstEreignis" e JOIN "DienstEreignis" x ON x."actorId" = $4 AND ${GLEICHES_EREIGNIS}
      WHERE e."id" = $1 AND e."tenantId" = $2 AND e."actorId" = $3 LIMIT 1`,
    [ereignisId, tenantId, actorId, lead.zustaendig],
  );
  return r.rows.length > 0;
}

/** Steht dasselbe Ereignis schon am Lead, festgehalten von einer anderen AVA? Der Beleg allein reicht nicht: Jede kennt den Dienst unter ihrem eigenen Kurznamen. */
async function schonFestgehalten(client: pg.PoolClient, leadId: string, m: Meldung, ereignisId: string): Promise<Zeile | null> {
  const r = await client.query(
    `SELECT a.* FROM "KontaktAktivitaet" a
      WHERE a."leadId" = $1 AND a."kanal" = $2 AND a."ereignis" = $3 AND a."erfasstVon" = 'dienst' AND a."daten"->>'ereignisId' IS NOT NULL
        AND (a."daten"->>'ereignisId' = $5 OR a."zeitpunkt" = $4::timestamptz
             OR EXISTS (SELECT 1 FROM "DienstEreignis" e JOIN "DienstEreignis" x ON x."id" = a."daten"->>'ereignisId' AND ${GLEICHES_EREIGNIS} WHERE e."id" = $5))
      ORDER BY a."createdAt" LIMIT 1`,
    [leadId, m.kanal, m.ereignis, m.zeitpunkt ?? null, ereignisId],
  );
  return (r.rows[0] as Zeile | undefined) ?? null;
}

/** Haelt eine Aktivitaet fest und schreibt den Stand des Leads fort (eine Transaktion). */
export async function meldeAktivitaet(pool: Pool, tenantId: string, actorId: string, strecke: Strecke, lead: Lead, m: Meldung, heute = heuteBerlin()): Promise<MeldeErgebnis> {
  const erfasstVon = m.erfasstVon ?? "ava";
  if (AUSGEHEND.has(m.ereignis) && erfasstVon !== "mitglied") {
    const sperren = await aktiveSperren(pool, tenantId, { companyId: lead.companyId, ...(lead.personId ? { personId: lead.personId } : {}), kanal: m.kanal }, heute);
    if (sperren.length > 0) throw new GesperrtFehler(sperren);
  }
  let f = fortschreiben(strecke, { status: lead.status, stand: lead.stand, pausiertBis: lead.pausiertBis, stoppGrund: lead.stoppGrund }, m, heute);
  /** Schon festgehalten, aber „unklar“ (meist: das Modell war nicht erreichbar); jetzt liegt eine Einordnung vor. */
  let bisherUnklar: Zeile | null = null;
  // Wartet die Stufe schon, steht das im Verlauf; die taegliche Nachschau schreibt nur den Stand fort.
  if (m.ereignis === "wartet" && f.stufe && lead.stand[f.stufe]?.wartetSeit) {
    const alt = await pool.query(`SELECT * FROM "KontaktAktivitaet" WHERE "tenantId" = $1 AND "leadId" = $2 AND "ereignis" = 'wartet' AND "stufe" = $3 ORDER BY "createdAt" DESC LIMIT 1`, [tenantId, lead.id, f.stufe]);
    if (alt.rows[0]) {
      await pool.query(`UPDATE "KontaktLead" SET "stand" = $3::jsonb, "updatedAt" = NOW() WHERE "tenantId" = $1 AND "id" = $2`, [tenantId, lead.id, JSON.stringify(f.stand)]);
      return { aktivitaet: zeileAktivitaet(alt.rows[0]), lead: (await leseLead(pool, tenantId, lead.id))!, neu: false, fortschritt: { stufe: f.stufe, wirkung: null, hinweis: null, gesperrt: false } };
    }
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ereignisId = ereignisKennung(m);
    if (ereignisId) {
      // Mehrere AVAs koennen dasselbe Ereignis im selben Augenblick melden.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`KontaktAktivitaet:${lead.id}`]);
      const nichtNeu = (r: Zeile, hinweis: string | null): MeldeErgebnis => ({ aktivitaet: zeileAktivitaet(r), lead, neu: false, fortschritt: { stufe: f.stufe, wirkung: null, hinweis, gesperrt: false } });
      const da = await schonFestgehalten(client, lead.id, m, ereignisId);
      if (da) {
        // Nur solange niemand entschieden hat: Der Lead steht noch wegen dieser Antwort.
        if (da.klasse === "unklar" && m.klasse && m.klasse !== "unklar" && lead.stoppGrund === GRUND_UNKLAR) {
          bisherUnklar = da;
          // Weiter, als waere das „unklar“ nie gewesen: Der Lead lief noch, als die Antwort kam.
          f = { ...fortschreiben(strecke, { status: "aktiv", stand: lead.stand, pausiertBis: null, stoppGrund: null }, m, heute), hinweis: "War als unklar festgehalten und ist jetzt neu eingeordnet." };
        }
        else {
          await client.query("ROLLBACK");
          return nichtNeu(da, null);
        }
      }
      // Von Hand nachgetragen gilt immer.
      if (!bisherUnklar && lead.zustaendig !== actorId && m.daten?.vonHand !== true && (await empfaengtSelbst(client, tenantId, actorId, lead, ereignisId))) {
        await client.query("ROLLBACK");
        // Nichts gespeichert: Die Zeile sagt nur, worum es ging.
        return nichtNeu({ id: ereignisId, leadId: lead.id, companyId: lead.companyId, personId: lead.personId, kanal: m.kanal, ereignis: m.ereignis, zeitpunkt: m.zeitpunkt ?? new Date().toISOString(), erfasstVon, actorId: lead.zustaendig }, "Das zuständige Mitglied empfängt dieses Ereignis selbst; dessen AVA hält es fest.");
      }
    }
    const ins = bisherUnklar ? await client.query(
      `UPDATE "KontaktAktivitaet" SET "klasse" = $2, "notiz" = $3 WHERE "id" = $1 RETURNING *`,
      [bisherUnklar.id, m.klasse, m.notiz ?? null],
    ) : await client.query(
      `INSERT INTO "KontaktAktivitaet" ("id", "tenantId", "leadId", "companyId", "personId", "kanal", "ereignis", "stufe", "klasse", "ergebnis", "zeitpunkt", "erfasstVon", "actorId", "beleg", "notiz", "daten")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, NOW()), $12, $13, $14, $15, $16::jsonb)
       ON CONFLICT ("leadId", "kanal", "ereignis", "beleg") WHERE "beleg" IS NOT NULL DO NOTHING RETURNING *`,
      [id("ka"), tenantId, lead.id, lead.companyId, lead.personId, m.kanal, m.ereignis, m.stufe ?? f.stufe, m.klasse ?? null, m.ergebnis ?? null, m.zeitpunkt ?? null, erfasstVon, actorId, m.beleg ?? null, m.notiz ?? null, m.daten ? JSON.stringify(m.daten) : null],
    );
    if (!ins.rows[0]) {
      // Derselbe Beleg ist schon festgehalten: nichts doppelt zaehlen, nichts erneut fortschreiben.
      await client.query("ROLLBACK");
      const alt = await pool.query(`SELECT * FROM "KontaktAktivitaet" WHERE "leadId" = $1 AND "kanal" = $2 AND "ereignis" = $3 AND "beleg" = $4`, [lead.id, m.kanal, m.ereignis, m.beleg]);
      return { aktivitaet: zeileAktivitaet(alt.rows[0]), lead, neu: false, fortschritt: { stufe: f.stufe, wirkung: null, hinweis: null, gesperrt: false } };
    }
    const alle = await client.query<{ ereignis: string; klasse: string | null; ergebnis: string | null }>(`SELECT "ereignis", "klasse", "ergebnis" FROM "KontaktAktivitaet" WHERE "leadId" = $1`, [lead.id]);
    await client.query(
      `UPDATE "KontaktLead" SET "status" = $3, "stand" = $4::jsonb, "pausiertBis" = $5, "stoppGrund" = $6, "interesse" = $7, "updatedAt" = NOW() WHERE "tenantId" = $1 AND "id" = $2`,
      [tenantId, lead.id, f.status, JSON.stringify(f.stand), f.pausiertBis, f.stoppGrund, interesseAus(alle.rows)],
    );
    if (f.sperre) {
      await client.query(
        `INSERT INTO "KontaktSperre" ("id", "tenantId", "companyId", "companyName", "personId", "personName", "art", "grund", "quelle", "actorId")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        // Firma und Person zusammen: gesperrt ist die Person ueberall und diese Firma als Ganzes.
        [id("sp"), tenantId, lead.companyId, lead.companyName, lead.personId, lead.personName, f.sperre.art, f.sperre.grund, `strecke:${m.kanal}`, actorId],
      );
      // Und damit stehen auch die uebrigen Leads der Firma und dieser Person still.
      await client.query(
        `UPDATE "KontaktLead" SET "status" = 'gestoppt', "pausiertBis" = NULL, "stoppGrund" = $5, "updatedAt" = NOW()
          WHERE "tenantId" = $1 AND "id" <> $2 AND "status" IN ('pruefung','pruefliste','bereit','aktiv','pausiert')
            AND ("companyId" = $3 OR ($4::text IS NOT NULL AND "personId" = $4))`,
        [tenantId, lead.id, lead.companyId, lead.personId, `Kontaktsperre: ${f.sperre.art}`],
      );
    }
    await client.query("COMMIT");
    const neuerLead = (await leseLead(pool, tenantId, lead.id))!;
    return { aktivitaet: zeileAktivitaet(ins.rows[0]), lead: neuerLead, neu: true, fortschritt: { stufe: f.stufe, wirkung: f.wirkung, hinweis: f.hinweis, gesperrt: f.sperre !== null } };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

// ---- Zufuhr neuer Kandidaten ------------------------------------------------

export async function leseZufuhrStand(pool: Pool, tenantId: string, streckeId: string): Promise<ZufuhrStand> {
  const r = await pool.query<{ zufuhrStand: ZufuhrStand | null }>(`SELECT "zufuhrStand" FROM "KontaktStrecke" WHERE "tenantId" = $1 AND "id" = $2`, [tenantId, streckeId]);
  return r.rows[0]?.zufuhrStand ?? {};
}

export async function setzeZufuhrStand(pool: Pool, tenantId: string, streckeId: string, stand: ZufuhrStand): Promise<void> {
  await pool.query(`UPDATE "KontaktStrecke" SET "zufuhrStand" = $3::jsonb WHERE "tenantId" = $1 AND "id" = $2`, [tenantId, streckeId, JSON.stringify(stand)]);
}

/** Leads eines Mitglieds in einer Strecke: wie viele in Pruefung stehen und wie viele im Vorrat warten. */
export async function zaehleZulauf(pool: Pool, tenantId: string, streckeId: string, actorId: string): Promise<{ inPruefung: number; vorrat: number }> {
  const r = await pool.query<{ p: string; v: string }>(
    `SELECT COUNT(*) FILTER (WHERE "status" = 'pruefung')::text AS p, COUNT(*) FILTER (WHERE "status" = 'bereit')::text AS v
       FROM "KontaktLead" WHERE "tenantId" = $1 AND "streckeId" = $2 AND "zustaendig" = $3`,
    [tenantId, streckeId, actorId],
  );
  return { inPruefung: Number(r.rows[0]?.p ?? 0), vorrat: Number(r.rows[0]?.v ?? 0) };
}

/** Welche dieser Firmen in der Organisation schon Lead sind (in irgendeiner Strecke, bei irgendwem). */
export async function vorhandeneLeadFirmen(pool: Pool, tenantId: string, companyIds: string[]): Promise<Set<string>> {
  if (companyIds.length === 0) return new Set();
  const r = await pool.query<{ companyId: string }>(`SELECT "companyId" FROM "KontaktLead" WHERE "tenantId" = $1 AND "companyId" = ANY($2::text[])`, [tenantId, companyIds]);
  return new Set(r.rows.map((x) => x.companyId));
}

/** Welche dieser Firmen eine geltende Kontaktsperre tragen (gleich welcher Kanal). */
export async function gesperrteFirmen(pool: Pool, tenantId: string, companyIds: string[], heute = heuteBerlin()): Promise<Set<string>> {
  if (companyIds.length === 0) return new Set();
  const r = await pool.query<{ companyId: string }>(
    `SELECT DISTINCT "companyId" FROM "KontaktSperre"
      WHERE "tenantId" = $1 AND "companyId" = ANY($2::text[]) AND "aufgehobenAt" IS NULL AND ("bis" IS NULL OR "bis" >= $3::date)`,
    [tenantId, companyIds, heute],
  );
  return new Set(r.rows.map((x) => x.companyId));
}

/** Vorpruefungen (nur Registerdaten, Kontaktstrecke) je Organisation und Monat; Umgebung VORPRUEFUNG_MONATSLIMIT. */
export const VORPRUEFUNG_MONATSLIMIT = (() => {
  const n = Number(process.env.VORPRUEFUNG_MONATSLIMIT);
  return Number.isInteger(n) && n >= 0 ? n : 5000;
})();

/** Monat der Zaehlung (JJJJ-MM, Europe/Berlin). */
export function vorpruefungMonat(jetzt: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit" }).format(jetzt);
}

/**
 * Portal-Abfragen, die die Lead-Pruefung dieses Mitglieds in der letzten Stunde ausgeloest hat
 * (geschaetzt: Registerinhalt 2, Gesellschafterliste samt Abdruck 7 je Firma). Das Registerportal
 * erlaubt je Nutzer nur eine begrenzte Zahl von Abrufen je Stunde.
 */
export async function portalLastLetzteStunde(pool: Pool, tenantId: string, actorId: string, jetzt: Date = new Date()): Promise<number> {
  const r = await pool.query<{ last: number | string | null }>(
    `SELECT COALESCE(SUM(CASE e.key WHEN '1' THEN 2 WHEN '2' THEN 7 ELSE 0 END), 0) AS last
       FROM "KontaktLead" l
       CROSS JOIN LATERAL jsonb_each(COALESCE(l."pruefStand"->'angestossen', '{}'::jsonb)) AS e(key, value)
      WHERE l."tenantId" = $1 AND l."zustaendig" = $2
        AND (e.value->>'am')::timestamptz > $3::timestamptz - INTERVAL '60 minutes'`,
    [tenantId, actorId, jetzt.toISOString()],
  );
  return Number(r.rows[0]?.last ?? 0);
}

/**
 * Davon noch unterwegs: angestossen, aber der Rechner des Mitglieds hat den Registerschritt der Firma
 * noch nicht beendet (Erledigtes und Gescheitertes steht im Abfragebuch des Rechners). Nach zwei
 * Stunden zaehlt ein Abruf nicht mehr: Dann ist er verloren gegangen und darf nichts aufhalten.
 */
export async function portalOffenUnterwegs(pool: Pool, tenantId: string, actorId: string, jetzt: Date = new Date()): Promise<number> {
  const r = await pool.query<{ last: number | string | null }>(
    `WITH gestartet AS (
       SELECT l."companyId", e.key, MAX((e.value->>'am')::timestamptz) AS am
         FROM "KontaktLead" l
         CROSS JOIN LATERAL jsonb_each(COALESCE(l."pruefStand"->'angestossen', '{}'::jsonb)) AS e(key, value)
        WHERE l."tenantId" = $1 AND l."zustaendig" = $2 AND e.key IN ('1', '2')
          AND (e.value->>'am')::timestamptz > $3::timestamptz - INTERVAL '2 hours'
        GROUP BY l."companyId", e.key
     ), stand AS (
       SELECT "companyId",
              MAX("updatedAt") FILTER (WHERE state IN ('pending', 'in_progress')) AS offen,
              MAX("updatedAt") FILTER (WHERE state NOT IN ('pending', 'in_progress')) AS beendet
         FROM "EntityProgress"
        WHERE producer = 'structured-content' AND "companyId" IN (SELECT "companyId" FROM gestartet)
        GROUP BY "companyId"
     )
     SELECT COALESCE(SUM(CASE g.key WHEN '1' THEN 2 ELSE 7 END), 0) AS last
       FROM gestartet g LEFT JOIN stand s ON s."companyId" = g."companyId"
      WHERE (s.offen IS NOT NULL AND (s.beendet IS NULL OR s.offen >= s.beendet))
         -- eben erst angestossen, der Schritt ist noch nicht vermerkt
         OR (g.am > $3::timestamptz - INTERVAL '3 minutes' AND (s.beendet IS NULL OR s.beendet AT TIME ZONE 'UTC' < g.am))`,
    [tenantId, actorId, jetzt.toISOString()],
  );
  return Number(r.rows[0]?.last ?? 0);
}

/**
 * Vorpruefung einer Firma zaehlen (E4): dieselbe Firma zaehlt im Monat einmal; ist die Grenze der
 * Organisation erreicht, wird eine neue Firma abgelehnt. Der Aufrufer haelt die Transaktion.
 */
export async function reserviereVorpruefung(
  q: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }> },
  e: { tenantId: string; monat: string; companyId: string; actorId?: string | null; limit: number },
): Promise<{ granted: boolean; used: number }> {
  const da = await q.query(`SELECT 1 FROM "KontaktVorpruefung" WHERE "tenantId" = $1 AND "monat" = $2 AND "companyId" = $3`, [e.tenantId, e.monat, e.companyId]);
  const zahl = (await q.query(`SELECT COUNT(*)::text AS n FROM "KontaktVorpruefung" WHERE "tenantId" = $1 AND "monat" = $2`, [e.tenantId, e.monat])) as { rows: Array<{ n: string }> };
  const used = Number(zahl.rows[0]?.n ?? 0);
  if (da.rows.length > 0) return { granted: true, used };
  if (used >= e.limit) return { granted: false, used };
  await q.query(`INSERT INTO "KontaktVorpruefung" ("tenantId", "monat", "companyId", "actorId") VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [e.tenantId, e.monat, e.companyId, e.actorId ?? null]);
  return { granted: true, used: used + 1 };
}

/** Vorpruefungen der Organisation in einem Monat (JJJJ-MM). */
export async function zaehleVorpruefungen(pool: Pool, tenantId: string, monat: string): Promise<number> {
  const r = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM "KontaktVorpruefung" WHERE "tenantId" = $1 AND "monat" = $2`, [tenantId, monat]);
  return Number(r.rows[0]?.n ?? 0);
}

// ---- Faelligkeit ----------------------------------------------------------

export interface FaelligEintrag extends Faellig {
  lead: Lead;
  /**
   * Nur mit `mitEntwurf` und nur fuer wartende Schritte: was zuletzt fuer diese Stufe vorbereitet
   * wurde (juengste Aktivitaet „entwurf“ der Stufe, ohne Stufe: desselben Kanals); sonst null.
   */
  entwurf?: { zeitpunkt: string; daten: Record<string, unknown> | null } | null;
}

/**
 * Was fuer ein Mitglied heute dran ist. Weckt vorher pausierte Leads, deren Wiedervorlage
 * erreicht ist. Gerechnet wird im Code (wenige Tausend Leads je Organisation).
 */
export async function faellig(pool: Pool, tenantId: string, actorId: string, strecken: Strecke[], o: { stufe?: string; zustand?: "vorbereiten" | "warten"; limit: number; mitEntwurf?: boolean }, heute = heuteBerlin()): Promise<FaelligEintrag[]> {
  const out = await faelligOhneEntwurf(pool, tenantId, actorId, strecken, o, heute);
  if (!o.mitEntwurf) return out;
  const wartend = [...new Set(out.filter((x) => x.zustand === "warten").map((x) => x.lead.id))];
  if (wartend.length === 0) return out;
  // Eine Abfrage fuer alle Leads: je Lead, Stufe und Kanal der juengste Entwurf.
  const r = await pool.query<{ leadId: string; stufe: string | null; kanal: string; zeitpunkt: Date | string; daten: Record<string, unknown> | null }>(
    `SELECT DISTINCT ON (a."leadId", a."stufe", a."kanal") a."leadId", a."stufe", a."kanal", a."zeitpunkt", a."daten"
       FROM "KontaktAktivitaet" a
      WHERE a."tenantId" = $1 AND a."leadId" = ANY($2::text[]) AND a."ereignis" = 'entwurf'
      ORDER BY a."leadId", a."stufe", a."kanal", a."zeitpunkt" DESC`,
    [tenantId, wartend],
  );
  const iso = (v: Date | string): string => (v instanceof Date ? v : new Date(v)).toISOString();
  return out.map((x) => {
    if (x.zustand !== "warten") return x;
    let wahl: { zeitpunkt: string; daten: Record<string, unknown> | null } | null = null;
    for (const z of r.rows) {
      if (z.leadId !== x.lead.id) continue;
      if (z.stufe ? z.stufe !== x.stufe.id : z.kanal !== x.stufe.kanal) continue;
      const am = iso(z.zeitpunkt);
      if (!wahl || am >= wahl.zeitpunkt) wahl = { zeitpunkt: am, daten: z.daten ?? null };
    }
    return { ...x, entwurf: wahl };
  });
}

async function faelligOhneEntwurf(pool: Pool, tenantId: string, actorId: string, strecken: Strecke[], o: { stufe?: string; zustand?: "vorbereiten" | "warten"; limit: number }, heute: string): Promise<FaelligEintrag[]> {
  if (strecken.length === 0) return [];
  const ids = strecken.map((s) => s.id);
  const r = await pool.query(`${LEAD_SELECT} WHERE l."tenantId" = $1 AND l."zustaendig" = $2 AND l."streckeId" = ANY($3::text[]) AND l."status" IN ('aktiv','pausiert') ORDER BY l."score" DESC NULLS LAST, l."createdAt"`, [tenantId, actorId, ids]);
  const out: FaelligEintrag[] = [];
  for (const gelesen of await mitFirmennamen(pool, tenantId, r.rows.map(zeileLead))) {
    let lead = gelesen;
    const strecke = strecken.find((s) => s.id === lead.streckeId);
    if (!strecke || !strecke.aktiv) continue;
    if (lead.status === "pausiert") {
      const wach = aufwecken(strecke, lead, heute);
      if (!wach) continue;
      await pool.query(`UPDATE "KontaktLead" SET "status" = $4, "stand" = $3::jsonb, "pausiertBis" = NULL, "stoppGrund" = $5, "updatedAt" = NOW() WHERE "tenantId" = $1 AND "id" = $2 AND "status" = 'pausiert'`, [tenantId, lead.id, JSON.stringify(wach.stand), wach.status, wach.stoppGrund]);
      lead = { ...lead, ...wach };
    }
    for (const f of faelligeStufen(strecke, lead, heute)) {
      if (o.stufe && f.stufe.id !== o.stufe) continue;
      if (o.zustand && f.zustand !== o.zustand) continue;
      out.push({ ...f, lead });
      if (out.length >= o.limit) return out;
    }
  }
  return out;
}

/**
 * Tagesfreigabe: qualifizierte Leads aus dem Vorrat („bereit“) gehen in die Strecke, bis das
 * Tagesziel des Mitglieds fuer heute erreicht ist. An Nicht-Arbeitstagen passiert nichts.
 */
export async function tagesfreigabe(pool: Pool, tenantId: string, actorId: string, strecke: Strecke, heute = heuteBerlin()): Promise<{ freigegeben: number; heuteGesamt: number; vorrat: number; arbeitstag: boolean }> {
  const zaehle = async () => {
    const z = await pool.query<{ heute: string; vorrat: string }>(
      `SELECT COUNT(*) FILTER (WHERE "aktivAb" = $4::date)::text AS "heute", COUNT(*) FILTER (WHERE "status" = 'bereit')::text AS "vorrat"
         FROM "KontaktLead" WHERE "tenantId" = $1 AND "streckeId" = $2 AND "zustaendig" = $3`,
      [tenantId, strecke.id, actorId, heute],
    );
    return { heute: Number(z.rows[0]?.heute ?? 0), vorrat: Number(z.rows[0]?.vorrat ?? 0) };
  };
  const vorher = await zaehle();
  if (!strecke.aktiv || !istArbeitstag(heute, strecke.arbeitstage)) return { freigegeben: 0, heuteGesamt: vorher.heute, vorrat: vorher.vorrat, arbeitstag: false };
  const platz = strecke.tagesziel == null ? vorher.vorrat : Math.max(0, strecke.tagesziel - vorher.heute);
  if (platz === 0 || vorher.vorrat === 0) return { freigegeben: 0, heuteGesamt: vorher.heute, vorrat: vorher.vorrat, arbeitstag: true };
  const stand = JSON.stringify(aktivieren(strecke, {}, heute));
  const r = await pool.query(
    `UPDATE "KontaktLead" SET "status" = 'aktiv', "aktivAb" = $4::date, "stand" = $5::jsonb, "updatedAt" = NOW()
      WHERE "id" IN (SELECT "id" FROM "KontaktLead" WHERE "tenantId" = $1 AND "streckeId" = $2 AND "zustaendig" = $3 AND "status" = 'bereit'
                      ORDER BY "score" DESC NULLS LAST, "createdAt" LIMIT $6 FOR UPDATE SKIP LOCKED)`,
    [tenantId, strecke.id, actorId, heute, stand, platz],
  );
  const n = r.rowCount ?? 0;
  return { freigegeben: n, heuteGesamt: vorher.heute + n, vorrat: vorher.vorrat - n, arbeitstag: true };
}

// ---- Vorgangsschutz -------------------------------------------------------

export async function reserviereVorgang(pool: Pool, tenantId: string, actorId: string, v: { leadId?: string; companyId?: string; kanal: string; schluessel: string }) {
  // Ein sicher NICHT gesendeter Vorgang (fehler „nicht_gesendet: …“) darf neu vergeben werden.
  // Alles andere bleibt gesperrt: uebergeben, bestaetigt, und auch „freigegeben“ mit offenem
  // Ausgang (Zeitueberschreitung); den klaert ein Mensch ueber klaereVorgang.
  const r = await pool.query(
    `INSERT INTO "KontaktVorgang" ("id", "tenantId", "actorId", "leadId", "companyId", "kanal", "schluessel") VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT ("tenantId", "kanal", "schluessel") DO UPDATE SET "zustand" = 'freigegeben', "fehler" = NULL, "actorId" = EXCLUDED."actorId", "updatedAt" = NOW()
       WHERE "KontaktVorgang"."zustand" = 'fehler' AND "KontaktVorgang"."fehler" LIKE 'nicht_gesendet:%'
     RETURNING *`,
    [id("kv"), tenantId, actorId, v.leadId ?? null, v.companyId ?? null, v.kanal, v.schluessel],
  );
  if (r.rows[0]) return { vorgang: zeileVorgang(r.rows[0]), neu: true };
  const alt = await pool.query(`SELECT * FROM "KontaktVorgang" WHERE "tenantId" = $1 AND "kanal" = $2 AND "schluessel" = $3`, [tenantId, v.kanal, v.schluessel]);
  return { vorgang: zeileVorgang(alt.rows[0]), neu: false };
}

export async function aendereVorgang(pool: Pool, tenantId: string, vorgangId: string, a: { zustand: "uebergeben" | "bestaetigt" | "fehler"; beleg?: string; fehler?: string }) {
  const r = await pool.query(
    `UPDATE "KontaktVorgang" SET "zustand" = $3, "beleg" = COALESCE($4, "beleg"), "fehler" = $5, "updatedAt" = NOW() WHERE "tenantId" = $1 AND "id" = $2 RETURNING *`,
    [tenantId, vorgangId, a.zustand, a.beleg ?? null, a.fehler ?? null],
  );
  return r.rows[0] ? zeileVorgang(r.rows[0]) : null;
}

/** Vorgaenge, die einen Menschen brauchen: offen (Ausgang ungewiss) oder gescheitert. */
export async function listeVorgaenge(pool: Pool, tenantId: string, o: { zustand?: string[]; limit: number }) {
  const zustand = o.zustand && o.zustand.length > 0 ? o.zustand : ["freigegeben", "fehler"];
  const r = await pool.query(`SELECT * FROM "KontaktVorgang" WHERE "tenantId" = $1 AND "zustand" = ANY($2::text[]) ORDER BY "updatedAt" DESC LIMIT $3`, [tenantId, zustand, o.limit]);
  return r.rows.map(zeileVorgang);
}

// ---- Kennzahlen -----------------------------------------------------------

export async function kennzahlen(pool: Pool, tenantId: string, o: { von: string; bis: string; actorId?: string }) {
  const p: unknown[] = [tenantId, o.von, o.bis];
  let nur = "";
  if (o.actorId) { p.push(o.actorId); nur = ` AND l."zustaendig" = $${p.length}`; }
  const [akt, leads, namen] = await Promise.all([
    pool.query<{ zustaendig: string; kanal: string; ereignis: string; klasse: string | null; ergebnis: string | null; n: string }>(
      `SELECT l."zustaendig", a."kanal", a."ereignis", a."klasse", a."ergebnis", COUNT(*)::text AS n
         FROM "KontaktAktivitaet" a JOIN "KontaktLead" l ON l."id" = a."leadId"
        WHERE a."tenantId" = $1 AND a."zeitpunkt" >= $2::date AND a."zeitpunkt" < ($3::date + 1)${nur}
        GROUP BY 1, 2, 3, 4, 5`,
      p,
    ),
    pool.query<{ zustaendig: string; status: string; n: string }>(
      `SELECT l."zustaendig", l."status", COUNT(*)::text AS n FROM "KontaktLead" l WHERE l."tenantId" = $1 AND l."createdAt" < ($3::date + 1) AND $2::date IS NOT NULL${nur} GROUP BY 1, 2`,
      p,
    ),
    pool.query<{ actorId: string; name: string | null }>(`SELECT "actorId", "name" FROM "TenantMember" WHERE "tenantId" = $1`, [tenantId]),
  ]);
  const name = new Map(namen.rows.map((r) => [r.actorId, r.name]));
  type Eintrag = { actorId: string; name: string | null; leads: Record<string, number>; aktivitaeten: Record<string, number>; antworten: Record<string, number>; termine: number };
  const je = new Map<string, Eintrag>();
  const hole = (a: string): Eintrag => {
    let x = je.get(a);
    if (!x) { x = { actorId: a, name: name.get(a) ?? null, leads: {}, aktivitaeten: {}, antworten: {}, termine: 0 }; je.set(a, x); }
    return x;
  };
  for (const r of leads.rows) hole(r.zustaendig).leads[r.status] = Number(r.n);
  for (const r of akt.rows) {
    const x = hole(r.zustaendig);
    const n = Number(r.n);
    const k = `${r.kanal}.${r.ereignis}`;
    x.aktivitaeten[k] = (x.aktivitaeten[k] ?? 0) + n;
    if (r.ereignis === "antwort") x.antworten[r.klasse ?? "unklar"] = (x.antworten[r.klasse ?? "unklar"] ?? 0) + n;
    if (r.ereignis === "termin" || (r.ereignis === "ergebnis" && r.ergebnis === "termin")) x.termine += n;
  }
  return { von: o.von, bis: o.bis, mitglieder: [...je.values()].sort((a, b) => (a.name ?? a.actorId).localeCompare(b.name ?? b.actorId)) };
}

// ---- Einsicht -------------------------------------------------------------

export async function listeEinsicht(pool: Pool, tenantId: string): Promise<Array<{ actorId: string; name: string | null }>> {
  const r = await pool.query<{ actorId: string; name: string | null }>(
    `SELECT e."actorId", m."name" FROM "KontaktEinsicht" e LEFT JOIN "TenantMember" m ON m."actorId" = e."actorId" WHERE e."tenantId" = $1 ORDER BY m."name"`,
    [tenantId],
  );
  return r.rows;
}

export async function setzeEinsicht(pool: Pool, tenantId: string, actorId: string, von: string, an: boolean): Promise<void> {
  if (an) {
    await pool.query(
      `INSERT INTO "KontaktEinsicht" ("tenantId", "actorId", "createdBy") SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM "TenantMember" WHERE "tenantId" = $1 AND "actorId" = $2)
       ON CONFLICT DO NOTHING`,
      [tenantId, actorId, von],
    );
  } else {
    await pool.query(`DELETE FROM "KontaktEinsicht" WHERE "tenantId" = $1 AND "actorId" = $2`, [tenantId, actorId]);
  }
}

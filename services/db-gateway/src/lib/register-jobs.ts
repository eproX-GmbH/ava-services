// Register-Delta S3 (docs/PLAN_STAMMDATEN_DELTA.md, 3.4) — Job-Queue mit Lease.
//
// Drei Job-Arten:
//   front            je (Gericht, Art): ab maxNummer+1 hochzaehlen, bis
//                    maxFehltreffer Fehltreffer in Folge; Luecken merken.
//   bekanntmachungen je Tag: Registerbekanntmachungen des Tages parsen.
//   refresh          Buendel bis 25 Firmen: exakte Abfrage, Vergleich.
//
// Der Worker (S4) fragt das Portal ab und meldet das Ergebnis; das Gateway
// schreibt ueber master-data (/internal/companies/register-delta, Upsert mit
// Aenderungserkennung) und pflegt die Nummernfront (/internal/register-front).
// Lease 20 Minuten, Rueckfall in die Queue bei Ablauf, maximal 5 Versuche.

import { createHmac } from "node:crypto";
import type pg from "pg";
import { loadEnv } from "./env";
import { logger } from "./logger";
import { getGatewayPool } from "./producer-pools";
import { KEIN_DEUTSCHES_BLATT_RE } from "./register-abgleich";
import { companyIdAus, idTeil, zusatzBestand } from "./register-ids";

export type JobArt = "front" | "bekanntmachungen" | "refresh" | "insolvenz" | "at_front" | "at_refresh" | "at_insolvenz" | "uk_bulk" | "uk_refresh" | "uk_insolvenz" | "ch_bulk" | "ch_sogc" | "ch_refresh" | "no_bulk" | "no_oppdatering" | "no_refresh" | "fi_bulk" | "fi_neu" | "fi_refresh";
export const JOB_ARTEN: JobArt[] = ["front", "bekanntmachungen", "refresh", "insolvenz", "at_front", "at_refresh", "at_insolvenz", "uk_bulk", "uk_refresh", "uk_insolvenz", "ch_bulk", "ch_sogc", "ch_refresh", "no_bulk", "no_oppdatering", "no_refresh", "fi_bulk", "fi_neu", "fi_refresh"];
/**
 * Schweiz (docs/PLAN_SCHWEIZ.md): ch_bulk = eine LINDAS-Seite des Erstabzugs
 * (Zeilen kommen als Teilergebnisse), ch_sogc = alle SHAB-Publikationen eines
 * Tages (Neueintragungen, Mutationen, Loeschungen, Konkurse — das Delta, das
 * in DE die Nummernfront braucht), ch_refresh = Zefix-Detail je Pool-Firma mit
 * strukturiertem Inhalt (Zweck, Kapital, Adresse). Kein Browser.
 */
export const JOB_ARTEN_CH: JobArt[] = ["ch_bulk", "ch_sogc", "ch_refresh"];
/**
 * Norwegen (docs/PLAN_SKANDINAVIEN.md §3): no_bulk = Gesamtdownload des
 * Enhetsregisteret (Zeilen als Teilergebnisse), no_oppdatering = Aenderungsfeed
 * eines Tages (Ny, Endring, Sletting) mit Detail je Orgnr, no_refresh = Einheit
 * plus Rollen je Pool-Firma (Geschaeftsfuehrung in den strukturierten Inhalt).
 */
export const JOB_ARTEN_NO: JobArt[] = ["no_bulk", "no_oppdatering", "no_refresh"];
/**
 * Finnland (docs/PLAN_SKANDINAVIEN.md §4): fi_bulk = Zeitscheibe nach
 * Registrierungsdatum (Seiten als Teilergebnisse), fi_neu = neue Firmen eines
 * Tages, fi_refresh = Firma je Pool-Firma (Stammdaten plus strukturierter Inhalt
 * ohne Personen; die offene PRH-Schnittstelle nennt keine).
 */
export const JOB_ARTEN_FI: JobArt[] = ["fi_bulk", "fi_neu", "fi_refresh"];
/**
 * UK (docs/PLAN_UK.md): uk_bulk = ein Teil des monatlichen Companies-House-
 * Abzugs (Zeilen kommen als Teilergebnisse), uk_refresh = Firmenseite je
 * Pool-Firma, uk_insolvenz = Insolvenzseite plus Gazette je Pool-Firma.
 */
export const JOB_ARTEN_UK: JobArt[] = ["uk_bulk", "uk_refresh", "uk_insolvenz"];
/**
 * Oesterreich, Weg 1 (docs/PLAN_OESTERREICH.md): JustizOnline-JSON und
 * Ediktsdatei, kein Browser. at_front = Aufzaehlung je (Gericht, Begriff
 * <Ziffer><Buchstabe>) monatlich; at_refresh = Detail je FN der Pool-Firmen;
 * at_insolvenz = Ediktsdatei je FN der Pool-Firmen.
 */
export const JOB_ARTEN_AT: JobArt[] = ["at_front", "at_refresh", "at_insolvenz"];
/** Worker ohne ausdruecklich gemeldete Arten (Stand vor I3) bekommen nur Register-Jobs. */
export const JOB_ARTEN_REGISTER: JobArt[] = ["front", "bekanntmachungen", "refresh"];

export const LEASE_MINUTEN = 20;
export const MAX_VERSUCHE = 5;
/** Grenze der Nutzungsordnung des Registerportals je IP und Stunde. */
export const ABFRAGEN_JE_STUNDE = 60;
export const FRONT_MAX_FEHLTREFFER = 10;
export const BEKANNTMACHUNGEN_FENSTER_TAGE = 56;
export const REFRESH_BUENDEL = 15; // passt mit 60/h in eine 20-Minuten-Lease (Worker: MAX_ABFRAGEN_JE_JOB 15)
export const REFRESH_INTERVALL_TAGE = 90;
/** Insolvenz-Delta (docs/PLAN_INSOLVENZEN.md): Pool-Firmen alle 30 Tage, Buendel zu 15. */
export const INSOLVENZ_INTERVALL_TAGE = 30;
export const INSOLVENZ_BUENDEL = 15;
export const INSOLVENZ_POOL_MAX = 20_000;
/** Oesterreich: 0,5 Anfragen je Sekunde und IP (429 ab 3/s); Buendel passen mit 2 Anfragen je Firma in die Lease. */
export const AT_ABFRAGEN_JE_STUNDE = 1800;
export const AT_REFRESH_BUENDEL = 50;
export const AT_INSOLVENZ_BUENDEL = 30;
export const UK_REFRESH_BUENDEL = 100;
export const UK_INSOLVENZ_BUENDEL = 50;
export const UK_DOWNLOAD_SEITE = "https://download.companieshouse.gov.uk/en_output.html";
export const AT_GERICHTE: Record<string, { name: string; bundesland: string }> = {
  "007": { name: "Handelsgericht Wien", bundesland: "Wien" },
  "309": { name: "Landesgericht Eisenstadt", bundesland: "Burgenland" },
  "929": { name: "Landesgericht Feldkirch", bundesland: "Vorarlberg" },
  "638": { name: "Landesgericht für ZRS Graz", bundesland: "Steiermark" },
  "818": { name: "Landesgericht Innsbruck", bundesland: "Tirol" },
  "729": { name: "Landesgericht Klagenfurt", bundesland: "Kärnten" },
  "119": { name: "Landesgericht Korneuburg", bundesland: "Niederösterreich" },
  "129": { name: "Landesgericht Krems an der Donau", bundesland: "Niederösterreich" },
  "609": { name: "Landesgericht Leoben", bundesland: "Steiermark" },
  "458": { name: "Landesgericht Linz", bundesland: "Oberösterreich" },
  "469": { name: "Landesgericht Ried im Innkreis", bundesland: "Oberösterreich" },
  "569": { name: "Landesgericht Salzburg", bundesland: "Salzburg" },
  "499": { name: "Landesgericht Steyr", bundesland: "Oberösterreich" },
  "199": { name: "Landesgericht St. Pölten", bundesland: "Niederösterreich" },
  "519": { name: "Landesgericht Wels", bundesland: "Oberösterreich" },
  "239": { name: "Landesgericht Wiener Neustadt", bundesland: "Niederösterreich" },
};
/** 260 Suffix-Begriffe <Ziffer><Buchstabe>: vollstaendig per Konstruktion, da jede FN so endet. */
export const AT_BEGRIFFE: string[] = [];
for (const z of "0123456789") for (const b of "abcdefghijklmnopqrstuvwxyz") AT_BEGRIFFE.push(`${z}${b}`);

const AT_ID_RE = /^AT_FN([1-9][0-9]{0,5})([A-Z])$/;
export function companyIdAt(fnr: string): string {
  const m = /^(\d{1,6})([a-z])$/.exec(fnr.trim().toLowerCase().replace(/^fn\s*/, ""));
  if (!m) throw new JobFehler(400, `ungueltige Firmenbuchnummer: ${fnr}`);
  return `AT_FN${Number(m[1])}${m[2].toUpperCase()}`;
}
const UK_ID_RE = /^UK_(?=[A-Z0-9]{8}$)([A-Z]{0,2}[0-9]{4,8}[A-Z]{0,3})$/;
/** UK_00077570 → 00077570; null fuer fremde Ids. */
export function nummerAusCompanyIdUk(companyId: string): string | null {
  const m = UK_ID_RE.exec(companyId);
  return m ? m[1] : null;
}

const CH_ID_RE = /^CH_(CHE\d{9})$/;
/** "CHE-101.602.521" / "CHE101602521" → CH_CHE101602521. */
export function companyIdCh(uid: string): string {
  const z = uid.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^CHE\d{9}$/.test(z)) throw new JobFehler(400, `ungueltige UID: ${uid}`);
  return `CH_${z}`;
}
/** "916 627 939" → NO_916627939. */
export function companyIdNo(orgnr: string): string {
  const z = orgnr.replace(/\D/g, "");
  if (!/^\d{9}$/.test(z)) throw new JobFehler(400, `ungueltige Organisationsnummer: ${orgnr}`);
  return `NO_${z}`;
}
/** NO_916627939 → 916627939; null fuer fremde Ids. */
export function orgnrAusCompanyIdNo(companyId: string): string | null {
  const m = /^NO_(\d{9})$/.exec(companyId);
  return m ? m[1] : null;
}
function orgnrFormatiert(orgnr: string): string {
  return `${orgnr.slice(0, 3)} ${orgnr.slice(3, 6)} ${orgnr.slice(6, 9)}`;
}

/** "0112038-9" → FI_01120389. */
export function companyIdFi(businessId: string): string {
  const m = /^(\d{7})-?(\d)$/.exec(businessId.trim());
  if (!m) throw new JobFehler(400, `ungueltiger Y-Tunnus: ${businessId}`);
  return `FI_${m[1]}${m[2]}`;
}
/** FI_01120389 → 0112038-9; null fuer fremde Ids. */
export function businessIdAusCompanyIdFi(companyId: string): string | null {
  const m = /^FI_(\d{7})(\d)$/.exec(companyId);
  return m ? `${m[1]}-${m[2]}` : null;
}

/** CH_CHE101602521 → CHE101602521; null fuer fremde Ids. */
export function uidAusCompanyIdCh(companyId: string): string | null {
  const m = CH_ID_RE.exec(companyId);
  return m ? m[1] : null;
}
/** CHE101602521 → CHE-101.602.521 (amtliche Schreibweise fuer registerNumber/uid). */
function uidFormatiert(uid: string): string {
  return `CHE-${uid.slice(3, 6)}.${uid.slice(6, 9)}.${uid.slice(9, 12)}`;
}

/** AT_FN588123M → 588123m; null fuer fremde Ids. */
export function fnrAusCompanyId(companyId: string): string | null {
  const m = AT_ID_RE.exec(companyId);
  return m ? `${m[1]}${m[2].toLowerCase()}` : null;
}

export type RegisterJob = {
  id: string;
  art: JobArt;
  schluessel: string;
  payload: Record<string, unknown>;
  status: "offen" | "laeuft" | "erledigt" | "fehlgeschlagen";
  prioritaet: number;
  leaseUntil: string | null;
  leasedBy: string | null;
  versuche: number;
};

/** Ergebniszeile des Workers = Eingabe fuer master-data upsertManyDelta. */
export type Treffer = {
  gericht: string;
  art: string;
  nummer: number;
  zusatz: string;
  frueher: string;
  frueherSuffix?: boolean;
  bundesland: string;
  name: string;
  sitz: string;
  status: "ACTIVE" | "CLOSED" | "LOESCHUNG_ANGEKUENDIGT";
  historie: Array<{ name: string; sitz: string; order: number }>;
  /** refresh (S8): strukturierter Registerinhalt, wenn der Worker ihn laden konnte. */
  si?: import("./register-si").SiAusDelta;
};

export type Bekanntmachung = {
  datum: string;
  kategorie: string;
  bundesland: string | null;
  gericht: string | null;
  art: string | null;
  nummer: number | null;
  zusatz: string;
  frueher: string;
  firma: string;
  sitz: string;
};

/** Insolvenz-Delta: Veroeffentlichung des Insolvenzportals (DE) oder der Ediktsdatei (AT) zu einer Firma. */
export type InsolvenzMeldung = {
  companyId: string;
  aktenzeichen: string;
  insolvenzgericht: string;
  datum: string;
  gegenstand: string;
  text: string;
  quelle?: "insolvenzportal" | "ediktsdatei" | "companieshouse" | "gazette";
};

/** UK: Zeile des Bulk-Abzugs oder der Firmenseite (Paket register-delta, uk-companies-house.ts). */
export type TrefferUk = {
  nummer: string;
  name: string;
  sitz: string;
  behoerde: string;
  landesteil: string;
  status: "ACTIVE" | "CLOSED" | "LOESCHUNG_ANGEKUENDIGT";
  insolvenz: "NONE" | "VERDACHT" | "EROEFFNET";
  legalForm?: string | null;
  street?: string | null;
  zipCode?: string | null;
  incorporatedAt?: string | null;
  sicCodes?: string[];
  fruehereNamen?: string[];
};

/** Oesterreich: Suchtreffer oder Detail aus JustizOnline. */
export type TrefferAt = {
  fnr: string;
  name: string;
  sitz: string;
  status: "ACTIVE" | "CLOSED";
  gericht: string;
  bundesland: string;
  legalForm?: string | null;
  uid?: string | null;
};

export type TrefferCh = {
  uid: string;
  name: string;
  sitz: string;
  kanton: string;
  amt: string;
  legalForm: string;
  legalFormCode: string;
  status: "ACTIVE" | "CLOSED" | "LOESCHUNG_ANGEKUENDIGT";
  insolvenz: "NONE" | "VERDACHT" | "EROEFFNET";
  street?: string | null;
  zipCode?: string | null;
  sogcDate?: string | null;
  fruehereNamen?: string[];
  si?: {
    legalForm: string;
    street: string;
    houseNumber: string;
    zipCode: string;
    city: string;
    foundingYear: number | null;
    corporatePurpose: string | null;
    shareCapital: number | null;
    capitalCurrency: string | null;
    lastRegisterEntry: string | null;
    cantonalExcerptWeb: string | null;
  };
};

export type TrefferNo = {
  orgnr: string;
  name: string;
  sitz: string;
  kommune: string;
  fylke: string;
  legalForm: string;
  legalFormLang: string;
  status: "ACTIVE" | "CLOSED" | "LOESCHUNG_ANGEKUENDIGT";
  insolvenz: "NONE" | "VERDACHT" | "EROEFFNET";
  street?: string | null;
  zipCode?: string | null;
  mva: boolean;
  nace?: string | null;
  gegruendet?: string | null;
  fruehereNamen?: string[];
  si?: {
    legalForm: string;
    street: string;
    houseNumber: string;
    zipCode: string;
    city: string;
    foundingYear: number | null;
    corporatePurpose: string | null;
    shareCapital: number | null;
    capitalCurrency: string | null;
    lastRegisterEntry: string | null;
    managingDirectors: Array<{ firstName: string; lastName: string; birthDay: string | null; rolle: string }>;
  };
};

export type TrefferFi = {
  businessId: string;
  name: string;
  sitz: string;
  legalForm: string;
  legalFormLang: string;
  status: "ACTIVE" | "CLOSED" | "LOESCHUNG_ANGEKUENDIGT";
  insolvenz: "NONE" | "VERDACHT" | "EROEFFNET";
  street?: string | null;
  zipCode?: string | null;
  website?: string | null;
  nace?: string | null;
  gegruendet?: string | null;
  fruehereNamen?: string[];
  si?: { legalForm: string; street: string; houseNumber: string; zipCode: string; city: string; foundingYear: number | null; corporatePurpose: string | null; lastRegisterEntry: string | null };
};

export type Ergebnis = {
  workerId: string;
  abfragen: number;
  gesperrt?: boolean;
  treffer: Treffer[];
  /** insolvenz: Meldungen plus alle geprueften Firmen (auch ohne Treffer). */
  insolvenz?: { meldungen: InsolvenzMeldung[]; geprueft: string[] };
  /** front: neuer Stand nach dem Lauf. */
  front?: { maxNummer: number; offeneLuecken: number[]; zusaetze?: string[] };
  /** bekanntmachungen: alle Eintraege des Tages. */
  bekanntmachungen?: Bekanntmachung[];
  /** at_front / at_refresh: Firmenbuch-Treffer. */
  trefferAt?: TrefferAt[];
  /** at_front: Stand der Aufzaehlung; nicht fertig → Fortsetzungsjob ab naechsteSeite. */
  atFront?: { begriff: string; naechsteSeite: number; fertig: boolean; gesamt: number };
  /** uk_refresh: Firmen aus der Firmenseite. */
  trefferUk?: TrefferUk[];
  /** refresh (S8): Bilanz der SI-Abrufe des Workers. */
  si?: { geladen: number; ohneLink: number; fehler: number };
  /** refresh: Firmen, fuer die das Budget des Jobs nicht reichte → neu einreihen. */
  unbearbeitet?: Array<{ gericht: string; art: string; nummer: number; zusatz?: string; hinweis?: string }>;
  /** uk_bulk: Zusammenfassung; die Zeilen kamen als Teilergebnisse. */
  ukBulk?: { datum: string; teil: number; teile: number; zeilen: number; teilergebnisse: number };
  /** ch_sogc / ch_refresh: Zefix-Treffer; ch_bulk meldet Zeilen ueber Teilergebnisse. */
  trefferCh?: TrefferCh[];
  /** ch_bulk: Zusammenfassung der LINDAS-Seite. */
  chBulk?: { offset: number; limit: number; zeilen: number; teilergebnisse: number; letzteSeite: boolean };
  /** no_oppdatering / no_refresh: Brreg-Treffer; no_bulk meldet Zeilen ueber Teilergebnisse. */
  trefferNo?: TrefferNo[];
  /** no_bulk: Zusammenfassung des Gesamtdownloads. */
  noBulk?: { datum: string; zeilen: number; teilergebnisse: number };
  /** fi_neu / fi_refresh: PRH-Treffer; fi_bulk meldet Seiten ueber Teilergebnisse. */
  trefferFi?: TrefferFi[];
  /** fi_bulk: Zusammenfassung der Zeitscheibe. */
  fiBulk?: { von: string; bis: string; gesamt: number; zeilen: number; teilergebnisse: number };
};

/** uk_bulk / ch_bulk: Buendel Zeilen waehrend der Ausfuehrung. */
export type Teilergebnis = { workerId: string; teil: number; trefferUk?: TrefferUk[]; trefferCh?: TrefferCh[]; trefferNo?: TrefferNo[]; trefferFi?: TrefferFi[] };

type Q = { query: pg.Pool["query"] };

export class JobFehler extends Error {
  constructor(public readonly status: 404 | 409 | 400, message: string) {
    super(message);
  }
}

function rowToJob(r: Record<string, unknown>): RegisterJob {
  return {
    id: String(r.id),
    art: r.art as JobArt,
    schluessel: String(r.schluessel),
    payload: (r.payload as Record<string, unknown>) ?? {},
    status: r.status as RegisterJob["status"],
    prioritaet: Number(r.prioritaet),
    leaseUntil: r.leaseUntil ? new Date(r.leaseUntil as string).toISOString() : null,
    leasedBy: (r.leasedBy as string | null) ?? null,
    versuche: Number(r.versuche ?? 0),
  };
}

// ---- master-data (HMAC) ----------------------------------------------------

export async function masterData<T>(method: "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  const env = loadEnv();
  if (!env.INTERNAL_HMAC_SECRET) throw new Error("INTERNAL_HMAC_SECRET unset");
  const raw = JSON.stringify(body ?? {});
  const sig = createHmac("sha256", env.INTERNAL_HMAC_SECRET).update(raw, "utf8").digest("hex");
  const res = await fetch(`${env.UPSTREAM_MASTER_DATA_URL.replace(/\/$/, "")}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-internal-signature": sig },
    body: raw,
  });
  if (!res.ok) {
    // Begruendung mitnehmen (Validierungsfehler stehen im Body als `errors`), sonst ist
    // ein 400 im Job-Fehler nicht zu deuten (Befund 2026-10-24: refresh-Jobs 1738/1812).
    const text = await res.text().catch(() => "");
    throw new Error(`master-data ${method} ${path} → ${res.status}${text ? ` ${text.slice(0, 600)}` : ""}`);
  }
  return (await res.json()) as T;
}

export type Front = {
  districtCourt: string;
  registerType: string;
  maxNummer: number;
  zusaetze: string[];
  offeneLuecken: number[];
  zuletztGeprueftAt: string | null;
};

export async function ladeFronten(): Promise<Front[]> {
  const r = await masterData<{ fronts: Front[] }>("POST", "/internal/register-front/list", {});
  return r.fronts;
}

let gerichteCache: { map: Map<string, string>; at: number } | null = null;

/** Gerichtsname der Portal-Kopfzeile → Schreibweise des Bestands (ueber die Fronten), sonst unveraendert. */
export async function gerichtBestand(name: string): Promise<string> {
  if (!gerichteCache || Date.now() - gerichteCache.at > 3_600_000) {
    try {
      const fronten = await ladeFronten();
      gerichteCache = { map: new Map(fronten.map((f) => [idTeil(f.districtCourt), f.districtCourt])), at: Date.now() };
    } catch {
      gerichteCache = gerichteCache ?? { map: new Map(), at: 0 };
    }
  }
  return gerichteCache.map.get(idTeil(name)) ?? name;
}

export function nameNormalisiert(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

function trefferZuDelta(t: Treffer) {
  const companyId = companyIdAus(t.gericht, t.art, t.nummer, t.zusatz, t.frueher, t.frueherSuffix === true);
  return {
    companyId,
    name: t.name,
    nameNormalized: nameNormalisiert(t.name),
    registerType: t.art,
    // Schreibweise des Bestands: Nummer und Zusatz ohne Leerzeichen ("4851FL").
    registerNumber: `${t.nummer}${zusatzBestand(t.gericht, t.zusatz)}`,
    location: t.sitz,
    districtCourt: t.gericht,
    state: t.bundesland,
    registerStatus: t.status,
    formerCourt: t.frueher || null,
    // Leere Historienzeilen (Portal liefert bei manchen Firmen einen Eintrag ohne Namen,
    // Befund 2026-10-26: refresh-Jobs 1738/1812 scheiterten an "history[0].name is a
    // required field", COESFELD_HRB_19182) fallen weg, die Firma selbst bleibt.
    history: t.historie.filter((h) => (h.name ?? "").trim().length > 0).map((h) => ({ name: h.name.trim(), nameNormalized: nameNormalisiert(h.name), location: h.sitz ?? "", order: h.order })),
  };
}

function trefferAtZuDelta(t: TrefferAt) {
  const fnr = t.fnr.trim().toLowerCase();
  return {
    companyId: companyIdAt(fnr),
    name: t.name,
    nameNormalized: nameNormalisiert(t.name),
    registerType: "FN",
    registerNumber: fnr,
    location: t.sitz,
    districtCourt: t.gericht,
    state: t.bundesland,
    registerStatus: t.status,
    formerCourt: null,
    country: "AT",
    // Suchtreffer ohne Detail: legalForm/uid weglassen, master-data behaelt den Bestand.
    ...(t.legalForm ? { legalForm: t.legalForm } : {}),
    ...(t.uid ? { uid: t.uid } : {}),
    history: [{ name: t.name, nameNormalized: nameNormalisiert(t.name), location: t.sitz, order: 1 }],
  };
}

function trefferUkZuDelta(t: TrefferUk) {
  const nummer = t.nummer.trim().toUpperCase();
  const companyId = `UK_${nummer.padStart(8, "0")}`;
  if (!UK_ID_RE.test(companyId)) throw new JobFehler(400, `ungueltige Companies-House-Nummer: ${t.nummer}`);
  const namen = [...(t.fruehereNamen ?? []), t.name];
  return {
    companyId,
    name: t.name,
    nameNormalized: nameNormalisiert(t.name),
    registerType: "CRN",
    registerNumber: nummer,
    location: t.sitz || t.landesteil,
    districtCourt: t.behoerde,
    state: t.landesteil,
    registerStatus: t.status,
    formerCourt: null,
    country: "UK",
    insolvencyStatus: t.insolvenz,
    ...(t.legalForm ? { legalForm: t.legalForm } : {}),
    ...(t.street ? { street: t.street } : {}),
    ...(t.zipCode ? { zipCode: t.zipCode } : {}),
    ...(t.incorporatedAt ? { incorporatedAt: t.incorporatedAt } : {}),
    ...(t.sicCodes ? { sicCodes: t.sicCodes.slice(0, 4) } : {}),
    history: namen.map((n, i) => ({ name: n, nameNormalized: nameNormalisiert(n), location: "", order: i + 1 })),
  };
}

function trefferChZuDelta(t: TrefferCh) {
  const companyId = companyIdCh(t.uid);
  const uid = uidAusCompanyIdCh(companyId)!; // eslint-disable-line @typescript-eslint/no-non-null-assertion
  const namen = [...(t.fruehereNamen ?? []), t.name];
  return {
    companyId,
    name: t.name,
    nameNormalized: nameNormalisiert(t.name),
    // Keine HRB-Nummer in der Schweiz: die UID ist die amtliche Kennung, die Rechtsform steht als Art.
    registerType: t.legalForm || "UID",
    registerNumber: uidFormatiert(uid),
    location: t.sitz,
    districtCourt: t.amt,
    state: t.kanton,
    registerStatus: t.status,
    formerCourt: null,
    country: "CH",
    insolvencyStatus: t.insolvenz,
    uid: uidFormatiert(uid),
    ...(t.legalForm ? { legalForm: t.si?.legalForm ?? t.legalForm } : {}),
    ...(t.street ? { street: t.street } : {}),
    ...(t.zipCode ? { zipCode: t.zipCode } : {}),
    history: namen.map((n, i) => ({ name: n, nameNormalized: nameNormalisiert(n), location: t.sitz, order: i + 1 })),
  };
}

function trefferNoZuDelta(t: TrefferNo) {
  const companyId = companyIdNo(t.orgnr);
  const orgnr = orgnrAusCompanyIdNo(companyId)!; // eslint-disable-line @typescript-eslint/no-non-null-assertion
  const namen = [...(t.fruehereNamen ?? []), t.name].filter((n) => n.trim().length > 0);
  return {
    companyId,
    name: t.name,
    nameNormalized: nameNormalisiert(t.name),
    // Keine Registernummer wie HRB: die Organisationsnummer ist die amtliche Kennung,
    // die Organisationsform (AS, ENK, NUF …) steht als Art.
    registerType: t.legalForm || "ORG",
    registerNumber: orgnrFormatiert(orgnr),
    location: t.sitz || t.kommune,
    districtCourt: "Brønnøysundregistrene",
    state: t.fylke,
    registerStatus: t.status,
    formerCourt: null,
    country: "NO",
    insolvencyStatus: t.insolvenz,
    ...(t.mva ? { uid: `NO${orgnr}MVA` } : {}),
    ...(t.legalFormLang ? { legalForm: t.legalFormLang } : {}),
    ...(t.street ? { street: t.street } : {}),
    ...(t.zipCode ? { zipCode: t.zipCode } : {}),
    ...(t.gegruendet && /^\d{4}-\d{2}-\d{2}$/.test(t.gegruendet) ? { incorporatedAt: t.gegruendet } : {}),
    history: namen.map((n, i) => ({ name: n, nameNormalized: nameNormalisiert(n), location: t.sitz || t.kommune, order: i + 1 })),
  };
}

function trefferFiZuDelta(t: TrefferFi) {
  const companyId = companyIdFi(t.businessId);
  const businessId = businessIdAusCompanyIdFi(companyId)!; // eslint-disable-line @typescript-eslint/no-non-null-assertion
  const namen = [...(t.fruehereNamen ?? []), t.name].filter((n) => n.trim().length > 0);
  return {
    companyId,
    name: t.name,
    nameNormalized: nameNormalisiert(t.name),
    registerType: t.legalForm || "YTJ",
    registerNumber: businessId,
    location: t.sitz,
    districtCourt: "Patentti- ja rekisterihallitus",
    state: "",
    registerStatus: t.status,
    formerCourt: null,
    country: "FI",
    insolvencyStatus: t.insolvenz,
    uid: `FI${businessId.replace("-", "")}`,
    ...(t.legalFormLang ? { legalForm: t.legalFormLang } : {}),
    ...(t.street ? { street: t.street } : {}),
    ...(t.zipCode ? { zipCode: t.zipCode } : {}),
    ...(t.gegruendet && /^\d{4}-\d{2}-\d{2}$/.test(t.gegruendet) ? { incorporatedAt: t.gegruendet } : {}),
    history: namen.map((n, i) => ({ name: n, nameNormalized: nameNormalisiert(n), location: t.sitz, order: i + 1 })),
  };
}

type DeltaAntwort = { neu: number; geaendert: number; unveraendert: number; befunde: Array<{ companyId: string; befund: string; felder?: string[] }> };

export async function schreibeTreffer(treffer: Treffer[], source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  return schreibeDelta(treffer.map(trefferZuDelta), source);
}

async function schreibeTrefferAt(treffer: TrefferAt[], source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  // Treffer mit unbrauchbarer FN (kommt bei der API nicht vor) still auslassen statt den Job zu verwerfen.
  const zeilen = [];
  for (const t of treffer) {
    try {
      zeilen.push(trefferAtZuDelta(t));
    } catch {
      /* ungueltige FN */
    }
  }
  return schreibeDelta(zeilen, source);
}

async function schreibeTrefferUk(treffer: TrefferUk[], source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  const zeilen = [];
  for (const t of treffer) {
    try {
      zeilen.push(trefferUkZuDelta(t));
    } catch {
      /* ungueltige Nummer */
    }
  }
  return schreibeDelta(zeilen, source);
}

async function schreibeTrefferCh(treffer: TrefferCh[], source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  const zeilen = [];
  for (const t of treffer) {
    try {
      zeilen.push(trefferChZuDelta(t));
    } catch {
      /* ungueltige UID */
    }
  }
  return schreibeDelta(zeilen, source);
}

async function schreibeTrefferNo(treffer: TrefferNo[], source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  const zeilen = [];
  for (const t of treffer) {
    try {
      zeilen.push(trefferNoZuDelta(t));
    } catch {
      /* ungueltige Orgnr */
    }
  }
  return schreibeDelta(zeilen, source);
}

async function schreibeTrefferFi(treffer: TrefferFi[], source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  const zeilen = [];
  for (const t of treffer) {
    try {
      zeilen.push(trefferFiZuDelta(t));
    } catch {
      /* ungueltiger Y-Tunnus */
    }
  }
  return schreibeDelta(zeilen, source);
}

async function schreibeDelta(zeilen: Array<ReturnType<typeof trefferZuDelta> | ReturnType<typeof trefferAtZuDelta> | ReturnType<typeof trefferUkZuDelta> | ReturnType<typeof trefferChZuDelta> | ReturnType<typeof trefferNoZuDelta> | ReturnType<typeof trefferFiZuDelta>>, source: string): Promise<{ neu: number; geaendert: number; unveraendert: number; geaenderteIds: string[] }> {
  const summe = { neu: 0, geaendert: 0, unveraendert: 0, geaenderteIds: [] as string[] };
  const gesehenAt = new Date().toISOString();
  for (let i = 0; i < zeilen.length; i += 1000) {
    const r = await masterData<DeltaAntwort>("POST", "/internal/companies/register-delta", {
      companies: zeilen.slice(i, i + 1000),
      source,
      gesehenAt,
    });
    summe.neu += r.neu;
    summe.geaendert += r.geaendert;
    summe.unveraendert += r.unveraendert;
    for (const b of r.befunde ?? []) if (b.befund === "geaendert") summe.geaenderteIds.push(b.companyId);
  }
  return summe;
}

/** S7 — strukturierte Inhalte als veraltet markieren (Producer erneuert beim naechsten Zugriff). */
export async function markiereVeraltet(q: Q, companyIds: string[], grund: string): Promise<number> {
  const ids = [...new Set(companyIds)].filter(Boolean);
  if (ids.length === 0) return 0;
  const r = await q.query(
    `INSERT INTO "StructuredContentStale" ("companyId", "seit", "grund")
       SELECT unnest($1::text[]), NOW(), $2
     ON CONFLICT ("companyId") DO UPDATE SET "seit" = NOW(), "grund" = EXCLUDED."grund"`,
    [ids, grund.slice(0, 120)],
  );
  return r.rowCount ?? 0;
}

// ---- Erzeugung ------------------------------------------------------------

async function legeJobAn(q: Q, art: JobArt, schluessel: string, payload: Record<string, unknown>, prioritaet: number): Promise<boolean> {
  const r = await q.query(
    `INSERT INTO "RegisterJob" ("art", "schluessel", "payload", "prioritaet")
     VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT ("schluessel") DO NOTHING`,
    [art, schluessel, JSON.stringify(payload), prioritaet],
  );
  return (r.rowCount ?? 0) > 0;
}

function tagIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Ersteller (taeglich): Front-Jobs je (Gericht, Art), deren letzte Pruefung
 * aelter als ein Tag ist; Bekanntmachungs-Jobs fuer jeden Tag im Fenster
 * (idempotent, nachholbar nach Pausen bis 8 Wochen). Refresh-Jobs entstehen
 * aus Bekanntmachungen (siehe verarbeiteErgebnis) und aus expliziten
 * Anforderungen (refreshAnfordern).
 */
export async function erzeugeJobs(pool: pg.Pool, now: Date = new Date()): Promise<{ front: number; bekanntmachungen: number }> {
  let front = 0;
  let bek = 0;
  const heute = tagIso(now);
  try {
    const fronten = await ladeFronten();
    const offen = await pool.query<{ g: string; a: string }>(
      `SELECT DISTINCT "payload"->>'gericht' AS g, "payload"->>'art' AS a FROM "RegisterJob" WHERE "art" = 'front' AND "status" IN ('offen', 'laeuft')`,
    );
    const wartend = new Set(offen.rows.map((r) => `${r.g}|${r.a}`));
    for (const f of fronten) {
      const geprueft = f.zuletztGeprueftAt ? new Date(f.zuletztGeprueftAt).getTime() : 0;
      if (now.getTime() - geprueft < 20 * 3600_000) continue;
      // Solange dieselbe Front noch wartet, keinen weiteren Tagesjob anlegen.
      if (wartend.has(`${f.districtCourt}|${f.registerType}`)) continue;
      const ok = await legeJobAn(
        pool,
        "front",
        `front:${f.districtCourt}:${f.registerType}:${f.maxNummer}:${heute}`,
        {
          gericht: f.districtCourt,
          art: f.registerType,
          abNummer: f.maxNummer + 1,
          maxFehltreffer: FRONT_MAX_FEHLTREFFER,
          offeneLuecken: f.offeneLuecken,
          zusaetze: f.zusaetze,
        },
        // Grosse Gerichte zuerst: dort entstehen die meisten Firmen.
        f.maxNummer > 50_000 ? 3 : 4,
      );
      if (ok) front++;
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] Fronten nicht ladbar");
  }
  // Bekanntmachungen: gestern bis Fensteranfang; heute erst morgen (Tag unvollstaendig).
  for (let i = 1; i <= BEKANNTMACHUNGEN_FENSTER_TAGE; i++) {
    const tag = tagIso(new Date(now.getTime() - i * 86_400_000));
    const ok = await legeJobAn(pool, "bekanntmachungen", `bek:${tag}`, { tag }, 1);
    if (ok) bek++;
  }
  return { front, bekanntmachungen: bek };
}

/** Refresh-Jobs fuer konkrete Blaetter (Buendel zu 25), z. B. aus Bekanntmachungen oder Nutzerbestand. */
export async function refreshAnfordern(
  q: Q,
  firmen: Array<{ gericht: string; art: string; nummer: number; zusatz?: string; hinweis?: string }>,
  grund: string,
  prioritaet = 2,
): Promise<number> {
  let n = 0;
  const gesehen = new Set<string>();
  const eindeutig = firmen.filter((f) => {
    const k = `${f.gericht}|${f.art}|${f.nummer}`;
    if (gesehen.has(k)) return false;
    gesehen.add(k);
    return true;
  });
  for (let i = 0; i < eindeutig.length; i += REFRESH_BUENDEL) {
    const buendel = eindeutig.slice(i, i + REFRESH_BUENDEL);
    const schluessel = `refresh:${grund}:${buendel.map((f) => companyIdAus(f.gericht, f.art, f.nummer)).join(",")}`.slice(0, 900);
    if (await legeJobAn(q, "refresh", schluessel, { firmen: buendel, grund }, prioritaet)) n++;
  }
  return n;
}

export type InsolvenzFirma = { companyId: string; gericht: string; art: string; nummer: string; zusatz?: string };

/** Insolvenz-Jobs fuer konkrete Firmen (Buendel zu 15). */
export async function insolvenzAnfordern(q: Q, firmen: InsolvenzFirma[], grund: string, prioritaet = 2): Promise<number> {
  let n = 0;
  const gesehen = new Set<string>();
  const eindeutig = firmen.filter((f) => {
    if (gesehen.has(f.companyId)) return false;
    gesehen.add(f.companyId);
    return true;
  });
  for (let i = 0; i < eindeutig.length; i += INSOLVENZ_BUENDEL) {
    const buendel = eindeutig.slice(i, i + INSOLVENZ_BUENDEL);
    const schluessel = `insolvenz:${grund}:${buendel.map((f) => f.companyId).join(",")}`.slice(0, 900);
    if (await legeJobAn(q, "insolvenz", schluessel, { firmen: buendel, grund }, prioritaet)) n++;
  }
  return n;
}

/**
 * Registerdaten zu companyIds bei master-data holen; aelterAlsTage 0 = ohne Kadenz. Nur Firmen mit
 * deutschem Registerblatt: Das Insolvenzportal fuehrt keine anderen, dafuer gibt es at_insolvenz und
 * uk_insolvenz (02.01.2027: britische Firmen liessen ganze Buendel scheitern).
 */
export async function insolvenzFaellige(alle: string[], aelterAlsTage: number): Promise<InsolvenzFirma[]> {
  const companyIds = alle.filter((id) => !KEIN_DEUTSCHES_BLATT_RE.test(id));
  const out: InsolvenzFirma[] = [];
  for (let i = 0; i < companyIds.length; i += 5000) {
    const r = await masterData<{ firmen: Array<{ companyId: string; districtCourt: string; registerType: string; registerNumber: string }> }>(
      "POST",
      "/internal/companies/insolvency-due",
      { companyIds: companyIds.slice(i, i + 5000), aelterAlsTage },
    );
    for (const f of r.firmen ?? []) {
      const m = /^(\d+)\s?([A-ZÄÖÜ]{0,3})$/.exec(f.registerNumber.trim());
      if (!m) continue; // Muellnummern des Altbestands ("93141.0", "12345frueher...") nicht abfragen
      out.push({ companyId: f.companyId, gericht: f.districtCourt, art: f.registerType, nummer: m[1], zusatz: m[2] || undefined });
    }
  }
  return out;
}

/**
 * Pool fuer die Insolvenzpruefung: Firmen, mit denen Nutzer arbeiten
 * (Verarbeitung in EntityProgress). Kein Blick auf den Gesamtbestand
 * (Portal-Regel: nur Einzelabruf mit konkretem Bezug).
 */
export async function erzeugeInsolvenzJobs(pool: pg.Pool): Promise<number> {
  const r = await pool.query<{ companyId: string }>(
    // Schon hier filtern, sonst verbrauchen andere Laender die Obergrenze des Pools.
    `SELECT DISTINCT "companyId" FROM "EntityProgress" WHERE "companyId" !~ $2 ORDER BY "companyId" LIMIT $1`,
    [INSOLVENZ_POOL_MAX, KEIN_DEUTSCHES_BLATT_RE.source],
  );
  const faellig = await insolvenzFaellige(r.rows.map((x) => x.companyId), INSOLVENZ_INTERVALL_TAGE);
  const heute = tagIso(new Date());
  return insolvenzAnfordern(pool, faellig, `pool-${heute}`, 2);
}

// ---- Oesterreich ------------------------------------------------------------

function monatIso(d: Date): string {
  return d.toISOString().slice(0, 7);
}

/** Pool-Firmen aus Oesterreich (Verarbeitung in EntityProgress) als (companyId, fnr). */
async function atPoolFirmen(pool: pg.Pool): Promise<Array<{ companyId: string; fnr: string }>> {
  const r = await pool.query<{ companyId: string }>(
    `SELECT DISTINCT "companyId" FROM "EntityProgress" WHERE "companyId" LIKE 'AT_FN%' ORDER BY "companyId" LIMIT $1`,
    [INSOLVENZ_POOL_MAX],
  );
  const out: Array<{ companyId: string; fnr: string }> = [];
  for (const row of r.rows) {
    const fnr = fnrAusCompanyId(row.companyId);
    if (fnr) out.push({ companyId: row.companyId, fnr });
  }
  return out;
}

/**
 * Monatlich: Aufzaehlung je (Gericht, Begriff) (16 × 260 Jobs, rund 43.000
 * Anfragen, ein Tag auf einer Maschine), Detail-Refresh und Ediktsdatei je
 * Pool-Firma. Schluessel tragen den Monat, Wiederholung damit idempotent.
 */
export async function erzeugeAtJobs(pool: pg.Pool, now: Date = new Date()): Promise<{ front: number; refresh: number; insolvenz: number }> {
  const monat = monatIso(now);
  let front = 0;
  for (const gerichtId of Object.keys(AT_GERICHTE)) {
    for (const begriff of AT_BEGRIFFE) {
      if (await legeJobAn(pool, "at_front", `at_front:${gerichtId}:${begriff}:${monat}`, { gerichtId, begriff, abSeite: 0, state: "ACTIVE" }, 5)) front++;
    }
  }
  const firmen = await atPoolFirmen(pool);
  let refresh = 0;
  for (let i = 0; i < firmen.length; i += AT_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + AT_REFRESH_BUENDEL);
    if (await legeJobAn(pool, "at_refresh", `at_refresh:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 3)) refresh++;
  }
  let insolvenz = 0;
  for (let i = 0; i < firmen.length; i += AT_INSOLVENZ_BUENDEL) {
    const b = firmen.slice(i, i + AT_INSOLVENZ_BUENDEL);
    if (await legeJobAn(pool, "at_insolvenz", `at_insolvenz:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 2)) insolvenz++;
  }
  return { front, refresh, insolvenz };
}

/** Oesterreich-Pruefung fuer konkrete Firmen (Chat, Import, Firmendetail): Refresh und Ediktsdatei sofort. */
export async function atAnfordern(q: Q, companyIds: string[], grund: string): Promise<{ jobs: number; firmen: number }> {
  const firmen: Array<{ companyId: string; fnr: string }> = [];
  const gesehen = new Set<string>();
  for (const id of companyIds) {
    const fnr = fnrAusCompanyId(id);
    if (!fnr || gesehen.has(id)) continue;
    gesehen.add(id);
    firmen.push({ companyId: id, fnr });
  }
  let jobs = 0;
  for (let i = 0; i < firmen.length; i += AT_INSOLVENZ_BUENDEL) {
    const b = firmen.slice(i, i + AT_INSOLVENZ_BUENDEL);
    const ids = b.map((f) => f.companyId).join(",");
    if (await legeJobAn(q, "at_refresh", `at_refresh:${grund}:${ids}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
    if (await legeJobAn(q, "at_insolvenz", `at_insolvenz:${grund}:${ids}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
  }
  return { jobs, firmen: firmen.length };
}

// ---- UK ---------------------------------------------------------------------

/** Download-Seite → Teil-Dateien des aktuellen Abzugs. */
export function parseUkDownloadSeite(html: string): Array<{ url: string; datum: string; teil: number; teile: number }> {
  const out = [];
  const re = /href="(BasicCompanyData-(\d{4}-\d{2}-\d{2})-part(\d+)_(\d+)\.zip)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.push({ url: `https://download.companieshouse.gov.uk/${m[1]}`, datum: m[2], teil: Number(m[3]), teile: Number(m[4]) });
  return out.sort((a, b) => a.teil - b.teil);
}

async function ukPoolFirmen(pool: pg.Pool): Promise<Array<{ companyId: string; nummer: string }>> {
  const r = await pool.query<{ companyId: string }>(`SELECT DISTINCT "companyId" FROM "EntityProgress" WHERE "companyId" LIKE 'UK\\_%' ORDER BY "companyId" LIMIT $1`, [INSOLVENZ_POOL_MAX]);
  const out: Array<{ companyId: string; nummer: string }> = [];
  for (const row of r.rows) {
    const nummer = nummerAusCompanyIdUk(row.companyId);
    if (nummer) out.push({ companyId: row.companyId, nummer });
  }
  return out;
}

/**
 * Monatlich: je Teil des aktuellen Abzugs ein uk_bulk-Job (Schluessel mit
 * Abzugsdatum, Wiederholung idempotent), dazu Refresh und Insolvenz je
 * Pool-Firma. Nach dem letzten Teil schliesst master-data die Firmen, die im
 * Abzug fehlen (uk-bulk-abschluss).
 */
export async function erzeugeUkJobs(pool: pg.Pool, now: Date = new Date(), html?: string): Promise<{ bulk: number; refresh: number; insolvenz: number; datum: string | null }> {
  let bulk = 0;
  let datum: string | null = null;
  try {
    const seite = html ?? (await (await fetch(UK_DOWNLOAD_SEITE, { headers: { "user-agent": "AVA-Recherche (Kontakt: info@eprox-gmbh.de)" } })).text());
    const teile = parseUkDownloadSeite(seite);
    for (const t of teile) {
      datum = t.datum;
      if (await legeJobAn(pool, "uk_bulk", `uk_bulk:${t.datum}:${t.teil}`, { url: t.url, datum: t.datum, teil: t.teil, teile: t.teile, gestartetAt: now.toISOString() }, 4)) bulk++;
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] UK-Download-Seite nicht ladbar");
  }
  const monat = monatIso(now);
  const firmen = await ukPoolFirmen(pool);
  let refresh = 0;
  for (let i = 0; i < firmen.length; i += UK_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + UK_REFRESH_BUENDEL);
    if (await legeJobAn(pool, "uk_refresh", `uk_refresh:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 3)) refresh++;
  }
  let insolvenz = 0;
  for (let i = 0; i < firmen.length; i += UK_INSOLVENZ_BUENDEL) {
    const b = firmen.slice(i, i + UK_INSOLVENZ_BUENDEL);
    if (await legeJobAn(pool, "uk_insolvenz", `uk_insolvenz:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 2)) insolvenz++;
  }
  return { bulk, refresh, insolvenz, datum };
}

// ---- Schweiz --------------------------------------------------------------------------

export const CH_REFRESH_BUENDEL = 100;
export const CH_BULK_SEITE = 5000;

function siAusTrefferCh(t: TrefferCh): import("./register-si").SiAusDelta {
  const si = t.si!; // eslint-disable-line @typescript-eslint/no-non-null-assertion
  return {
    name: t.name,
    legalForm: si.legalForm,
    street: si.street,
    houseNumber: si.houseNumber,
    zipCode: si.zipCode,
    city: si.city,
    foundingYear: si.foundingYear,
    corporatePurpose: si.corporatePurpose,
    shareCapital: si.shareCapital,
    lastRegisterEntry: si.lastRegisterEntry,
    lastRegisterModification: si.lastRegisterEntry,
    managingDirectors: [],
  };
}

async function chPoolFirmen(pool: pg.Pool): Promise<Array<{ companyId: string; uid: string }>> {
  const r = await pool.query<{ companyId: string }>(`SELECT DISTINCT "companyId" FROM "EntityProgress" WHERE "companyId" LIKE 'CH\\_CHE%' ORDER BY "companyId" LIMIT $1`, [INSOLVENZ_POOL_MAX]);
  const out: Array<{ companyId: string; uid: string }> = [];
  for (const row of r.rows) {
    const uid = uidAusCompanyIdCh(row.companyId);
    if (uid) out.push({ companyId: row.companyId, uid });
  }
  return out;
}

/**
 * Taeglich: ein ch_sogc-Job je Tag der letzten drei Tage (idempotent ueber das
 * Datum; das SHAB publiziert werktags), monatlich ch_refresh je Pool-Firma.
 */
export async function erzeugeChJobs(pool: pg.Pool, now: Date = new Date()): Promise<{ sogc: number; refresh: number }> {
  let sogc = 0;
  for (let tage = 1; tage <= 3; tage++) {
    const d = new Date(now.getTime() - tage * 86_400_000);
    const datum = tagIso(d);
    if (await legeJobAn(pool, "ch_sogc", `ch_sogc:${datum}`, { datum }, 4)) sogc++;
  }
  const monat = monatIso(now);
  const firmen = await chPoolFirmen(pool);
  let refresh = 0;
  for (let i = 0; i < firmen.length; i += CH_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + CH_REFRESH_BUENDEL);
    if (await legeJobAn(pool, "ch_refresh", `ch_refresh:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 3)) refresh++;
  }
  return { sogc, refresh };
}

/** Erstabzug aus LINDAS: eine ch_bulk-Seite je OFFSET (idempotent ueber Abzugsdatum und Seite). */
export async function erzeugeChBulkJobs(pool: pg.Pool, gesamt: number, seite = CH_BULK_SEITE, datum = tagIso(new Date())): Promise<{ jobs: number; seiten: number }> {
  const seiten = Math.max(1, Math.ceil(gesamt / seite));
  let jobs = 0;
  for (let teil = 1; teil <= seiten; teil++) {
    const offset = (teil - 1) * seite;
    if (await legeJobAn(pool, "ch_bulk", `ch_bulk:${datum}:${teil}`, { offset, limit: seite, teil, teile: seiten, datum }, 4)) jobs++;
  }
  return { jobs, seiten };
}

/** Schweiz-Pruefung fuer konkrete Firmen (Chat, Import, Firmendetail): Zefix-Detail sofort. */
export async function chAnfordern(q: Q, companyIds: string[], grund: string): Promise<{ jobs: number; firmen: number }> {
  const firmen: Array<{ companyId: string; uid: string }> = [];
  const gesehen = new Set<string>();
  for (const id of companyIds) {
    const uid = uidAusCompanyIdCh(id);
    if (!uid || gesehen.has(id)) continue;
    gesehen.add(id);
    firmen.push({ companyId: id, uid });
  }
  let jobs = 0;
  for (let i = 0; i < firmen.length; i += CH_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + CH_REFRESH_BUENDEL);
    if (await legeJobAn(q, "ch_refresh", `ch_refresh:${grund}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
  }
  return { jobs, firmen: firmen.length };
}

// ---- Norwegen --------------------------------------------------------------------------

export const NO_REFRESH_BUENDEL = 100;

function siAusTrefferNo(t: TrefferNo): import("./register-si").SiAusDelta {
  const si = t.si!; // eslint-disable-line @typescript-eslint/no-non-null-assertion
  return {
    name: t.name,
    legalForm: si.legalForm,
    street: si.street,
    houseNumber: si.houseNumber,
    zipCode: si.zipCode,
    city: si.city,
    foundingYear: si.foundingYear,
    corporatePurpose: si.corporatePurpose,
    shareCapital: si.shareCapital,
    lastRegisterEntry: si.lastRegisterEntry,
    lastRegisterModification: si.lastRegisterEntry,
    managingDirectors: si.managingDirectors.map((g) => ({ firstName: g.firstName, lastName: g.lastName, birthDay: g.birthDay, city: null })),
  };
}

async function noPoolFirmen(pool: pg.Pool): Promise<Array<{ companyId: string; orgnr: string }>> {
  const r = await pool.query<{ companyId: string }>(`SELECT DISTINCT "companyId" FROM "EntityProgress" WHERE "companyId" LIKE 'NO\\_%' ORDER BY "companyId" LIMIT $1`, [INSOLVENZ_POOL_MAX]);
  const out: Array<{ companyId: string; orgnr: string }> = [];
  for (const row of r.rows) {
    const orgnr = orgnrAusCompanyIdNo(row.companyId);
    if (orgnr) out.push({ companyId: row.companyId, orgnr });
  }
  return out;
}

/** Taeglich: ein no_oppdatering-Job je Tag der letzten drei Tage, monatlich no_refresh je Pool-Firma. */
export async function erzeugeNoJobs(pool: pg.Pool, now: Date = new Date()): Promise<{ oppdatering: number; refresh: number }> {
  let oppdatering = 0;
  for (let tage = 1; tage <= 3; tage++) {
    const datum = tagIso(new Date(now.getTime() - tage * 86_400_000));
    if (await legeJobAn(pool, "no_oppdatering", `no_oppdatering:${datum}`, { datum }, 4)) oppdatering++;
  }
  const monat = monatIso(now);
  const firmen = await noPoolFirmen(pool);
  let refresh = 0;
  for (let i = 0; i < firmen.length; i += NO_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + NO_REFRESH_BUENDEL);
    if (await legeJobAn(pool, "no_refresh", `no_refresh:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 3)) refresh++;
  }
  return { oppdatering, refresh };
}

/** Erstabzug: ein no_bulk-Job (Gesamtdownload, idempotent ueber das Abzugsdatum). */
export async function erzeugeNoBulkJob(pool: pg.Pool, datum = tagIso(new Date())): Promise<{ jobs: number }> {
  return { jobs: (await legeJobAn(pool, "no_bulk", `no_bulk:${datum}`, { datum }, 4)) ? 1 : 0 };
}

/** Norwegen-Pruefung fuer konkrete Firmen (Chat, Import, Firmendetail): Einheit plus Rollen sofort. */
export async function noAnfordern(q: Q, companyIds: string[], grund: string): Promise<{ jobs: number; firmen: number }> {
  const firmen: Array<{ companyId: string; orgnr: string }> = [];
  const gesehen = new Set<string>();
  for (const id of companyIds) {
    const orgnr = orgnrAusCompanyIdNo(id);
    if (!orgnr || gesehen.has(id)) continue;
    gesehen.add(id);
    firmen.push({ companyId: id, orgnr });
  }
  let jobs = 0;
  for (let i = 0; i < firmen.length; i += NO_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + NO_REFRESH_BUENDEL);
    if (await legeJobAn(q, "no_refresh", `no_refresh:${grund}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
  }
  return { jobs, firmen: firmen.length };
}

// ---- Finnland --------------------------------------------------------------------------

export const FI_REFRESH_BUENDEL = 100;

function siAusTrefferFi(t: TrefferFi): import("./register-si").SiAusDelta {
  const si = t.si!; // eslint-disable-line @typescript-eslint/no-non-null-assertion
  return { name: t.name, legalForm: si.legalForm, street: si.street, houseNumber: si.houseNumber, zipCode: si.zipCode, city: si.city, foundingYear: si.foundingYear, corporatePurpose: si.corporatePurpose, shareCapital: null, lastRegisterEntry: si.lastRegisterEntry, lastRegisterModification: si.lastRegisterEntry, managingDirectors: [] };
}

async function fiPoolFirmen(pool: pg.Pool): Promise<Array<{ companyId: string; businessId: string }>> {
  const r = await pool.query<{ companyId: string }>(`SELECT DISTINCT "companyId" FROM "EntityProgress" WHERE "companyId" LIKE 'FI\\_%' ORDER BY "companyId" LIMIT $1`, [INSOLVENZ_POOL_MAX]);
  const out: Array<{ companyId: string; businessId: string }> = [];
  for (const row of r.rows) {
    const businessId = businessIdAusCompanyIdFi(row.companyId);
    if (businessId) out.push({ companyId: row.companyId, businessId });
  }
  return out;
}

/**
 * Taeglich: fi_neu je Tag (vorgestern bis vor vier Tagen), monatlich fi_refresh
 * je Pool-Firma. PRH veroeffentlicht neue Firmen erst im Laufe des Folgetags;
 * um 02:00 UTC am Folgetag lieferte die Abfrage 0 Treffer, und der Tag war
 * ueber den Schluessel fuer immer erledigt (29.10.-07.11.2026).
 */
export async function erzeugeFiJobs(pool: pg.Pool, now: Date = new Date()): Promise<{ neu: number; refresh: number }> {
  let neu = 0;
  for (let tage = 2; tage <= 4; tage++) {
    const datum = tagIso(new Date(now.getTime() - tage * 86_400_000));
    if (await legeJobAn(pool, "fi_neu", `fi_neu:${datum}`, { datum }, 4)) neu++;
  }
  const monat = monatIso(now);
  const firmen = await fiPoolFirmen(pool);
  let refresh = 0;
  for (let i = 0; i < firmen.length; i += FI_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + FI_REFRESH_BUENDEL);
    if (await legeJobAn(pool, "fi_refresh", `fi_refresh:pool-${monat}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund: `pool-${monat}` }, 3)) refresh++;
  }
  return { neu, refresh };
}

/**
 * Erstabzug: Zeitscheiben nach Registrierungsdatum (bis 1999 je Jahr, 2000 bis
 * 2015 je Halbjahr, danach je Quartal), ein fi_bulk-Job je Scheibe.
 */
export async function erzeugeFiBulkJobs(pool: pg.Pool, now: Date = new Date()): Promise<{ jobs: number; scheiben: number }> {
  const scheiben: Array<[string, string]> = [];
  for (let j = 1860; j <= 1999; j++) scheiben.push([`${j}-01-01`, `${j}-12-31`]);
  for (let j = 2000; j <= 2015; j++) scheiben.push([`${j}-01-01`, `${j}-06-30`], [`${j}-07-01`, `${j}-12-31`]);
  const heute = tagIso(now);
  for (let j = 2016; j <= now.getUTCFullYear(); j++) {
    for (const [von, bis] of [["01-01", "03-31"], ["04-01", "06-30"], ["07-01", "09-30"], ["10-01", "12-31"]]) {
      const a = `${j}-${von}`;
      if (a > heute) break;
      scheiben.push([a, `${j}-${bis}` > heute ? heute : `${j}-${bis}`]);
    }
  }
  let jobs = 0;
  for (const [von, bis] of scheiben) if (await legeJobAn(pool, "fi_bulk", `fi_bulk:${von}:${bis}`, { von, bis }, 4)) jobs++;
  return { jobs, scheiben: scheiben.length };
}

/** Finnland-Pruefung fuer konkrete Firmen (Chat, Import, Firmendetail). */
export async function fiAnfordern(q: Q, companyIds: string[], grund: string): Promise<{ jobs: number; firmen: number }> {
  const firmen: Array<{ companyId: string; businessId: string }> = [];
  const gesehen = new Set<string>();
  for (const id of companyIds) {
    const businessId = businessIdAusCompanyIdFi(id);
    if (!businessId || gesehen.has(id)) continue;
    gesehen.add(id);
    firmen.push({ companyId: id, businessId });
  }
  let jobs = 0;
  for (let i = 0; i < firmen.length; i += FI_REFRESH_BUENDEL) {
    const b = firmen.slice(i, i + FI_REFRESH_BUENDEL);
    if (await legeJobAn(q, "fi_refresh", `fi_refresh:${grund}:${b.map((f) => f.companyId).join(",")}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
  }
  return { jobs, firmen: firmen.length };
}

/** UK-Pruefung fuer konkrete Firmen (Chat, Import, Firmendetail): Firmenseite und Insolvenz sofort. */
export async function ukAnfordern(q: Q, companyIds: string[], grund: string): Promise<{ jobs: number; firmen: number }> {
  const firmen: Array<{ companyId: string; nummer: string }> = [];
  const gesehen = new Set<string>();
  for (const id of companyIds) {
    const nummer = nummerAusCompanyIdUk(id);
    if (!nummer || gesehen.has(id)) continue;
    gesehen.add(id);
    firmen.push({ companyId: id, nummer });
  }
  let jobs = 0;
  for (let i = 0; i < firmen.length; i += UK_INSOLVENZ_BUENDEL) {
    const b = firmen.slice(i, i + UK_INSOLVENZ_BUENDEL);
    const ids = b.map((f) => f.companyId).join(",");
    if (await legeJobAn(q, "uk_refresh", `uk_refresh:${grund}:${ids}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
    if (await legeJobAn(q, "uk_insolvenz", `uk_insolvenz:${grund}:${ids}`.slice(0, 900), { firmen: b, grund }, 1)) jobs++;
  }
  return { jobs, firmen: firmen.length };
}

/**
 * uk_bulk: ein Buendel Zeilen waehrend der Ausfuehrung. Schreibt das Delta,
 * merkt die Teilnummer (idempotent: dasselbe Buendel noch einmal → nur
 * Bestaetigung) und verlaengert die Lease um 20 Minuten.
 */
export async function verarbeiteTeilergebnis(pool: pg.Pool, jobId: string, teil: Teilergebnis): Promise<Record<string, unknown>> {
  const job = await ladeGeleastenJob(pool, jobId, teil.workerId);
  if (job.art !== "uk_bulk" && job.art !== "ch_bulk" && job.art !== "no_bulk" && job.art !== "fi_bulk") throw new JobFehler(400, "teilergebnis_nur_bulk");
  const stand = (job.payload.teile_verarbeitet as number[] | undefined) ?? [];
  if (stand.includes(teil.teil)) return { teil: teil.teil, wiederholt: true };
  const t0 = Date.now();
  const zeilen = job.art === "ch_bulk" ? (teil.trefferCh ?? []) : job.art === "no_bulk" ? (teil.trefferNo ?? []) : job.art === "fi_bulk" ? (teil.trefferFi ?? []) : (teil.trefferUk ?? []);
  if (zeilen.length === 0) throw new JobFehler(400, "teilergebnis_leer");
  const summe = job.art === "ch_bulk" ? await schreibeTrefferCh(teil.trefferCh ?? [], "lindas") : job.art === "no_bulk" ? await schreibeTrefferNo(teil.trefferNo ?? [], "brreg-bulk") : job.art === "fi_bulk" ? await schreibeTrefferFi(teil.trefferFi ?? [], "prh-bulk") : await schreibeTrefferUk(teil.trefferUk ?? [], "companieshouse-bulk");
  const tMd = Date.now() - t0;
  const p = job.payload as Record<string, unknown> & { summe?: { neu: number; geaendert: number; unveraendert: number; zeilen: number } };
  const alt = p.summe ?? { neu: 0, geaendert: 0, unveraendert: 0, zeilen: 0 };
  const neu = { neu: alt.neu + summe.neu, geaendert: alt.geaendert + summe.geaendert, unveraendert: alt.unveraendert + summe.unveraendert, zeilen: alt.zeilen + zeilen.length };
  await pool.query(
    `UPDATE "RegisterJob" SET "payload" = $2::jsonb, "leaseUntil" = NOW() + ($3 || ' minutes')::interval, "updatedAt" = NOW() WHERE "id" = $1`,
    [jobId, JSON.stringify({ ...p, teile_verarbeitet: [...stand, teil.teil], summe: neu }), String(LEASE_MINUTEN)],
  );
  if (summe.geaenderteIds.length > 0) await markiereVeraltet(pool, summe.geaenderteIds, `register-${job.art}`);
  logger.info({ jobId, teil: teil.teil, zeilen: zeilen.length, masterDataMs: tMd, gesamtMs: Date.now() - t0 }, `[register-jobs] ${job.art} Teilergebnis`);
  return { teil: teil.teil, ...summe, geaenderteIds: undefined };
}

/** Alle Teile eines Abzugs erledigt? Dann fehlende UK-Firmen in master-data schliessen. */
async function ukBulkAbschluss(pool: pg.Pool, datum: string, teile: number, gestartetAt: string): Promise<Record<string, unknown> | null> {
  const r = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM "RegisterJob" WHERE "art" = 'uk_bulk' AND "status" = 'erledigt' AND "schluessel" LIKE $1`, [`uk_bulk:${datum}:%`]);
  if (Number(r.rows[0]?.n ?? 0) < teile) return null;
  // Firmen, die seit Beginn des Abzugs nicht gesehen wurden, gelten als aufgeloest (der Abzug enthaelt nur lebende).
  return masterData<Record<string, unknown>>("POST", "/internal/companies/uk-bulk-abschluss", { seitAt: gestartetAt, grund: `bulk-${datum}` });
}

// ---- Lease / Ergebnis -------------------------------------------------------

/** Budget-Hinweis fuer den Worker je Portal. */
export function abfragenJeStundeFuer(art: JobArt): number {
  return art.startsWith("at_") || art.startsWith("uk_") ? AT_ABFRAGEN_JE_STUNDE : ABFRAGEN_JE_STUNDE;
}

/** Anteil der Vergaben, die zuerst eine Nummernfront ziehen. Ohne diesen Vorrang
 *  hungert ein dauerhafter Refresh-Rueckstand (Prioritaet 2) die Fronten (3/4) aus,
 *  und neue Firmen kommen nicht mehr herein (Stand 2026-10-18: Fronten seit 14.09. ungeprueft). */
export const FRONT_ANTEIL = 0.35;

export async function leaseJob(pool: pg.Pool, workerId: string, arten: JobArt[] = JOB_ARTEN): Promise<RegisterJob | null> {
  const vorrang = arten.includes("front") && arten.length > 1 && Math.random() < FRONT_ANTEIL ? await leaseAus(pool, workerId, ["front"]) : null;
  const job = vorrang ?? (await leaseAus(pool, workerId, arten));
  // Abgelaufene Leases mit ausgeschoepften Versuchen endgueltig markieren.
  await pool.query(
    `UPDATE "RegisterJob" SET "status" = 'fehlgeschlagen', "fehler" = COALESCE("fehler", 'Lease abgelaufen'), "updatedAt" = NOW()
      WHERE "status" = 'laeuft' AND "leaseUntil" < NOW() AND "versuche" >= $1`,
    [MAX_VERSUCHE],
  );
  if (job?.art === "front") await aeltereFrontenUeberholt(pool, job);
  return job;
}

/** Je (Gericht, Art) zaehlt nur der juengste Front-Job: aeltere offene Jobs derselben
 *  Front wuerden ab einer veralteten Nummer zaehlen und die Front zurueckschreiben. */
async function aeltereFrontenUeberholt(pool: pg.Pool, job: RegisterJob): Promise<void> {
  const p = job.payload as { gericht?: string; art?: string };
  if (!p.gericht || !p.art) return;
  await pool.query(
    `UPDATE "RegisterJob" SET "status" = 'ueberholt', "fehler" = 'durch Job ' || $1::text || ' ersetzt', "updatedAt" = NOW()
      WHERE "art" = 'front' AND "status" = 'offen' AND "id" <> $1::bigint
        AND "payload"->>'gericht' = $2 AND "payload"->>'art' = $3`,
    [job.id, p.gericht, p.art],
  ).catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err), jobId: job.id }, "[register-jobs] ueberholte Fronten nicht markiert"));
}

async function leaseAus(pool: pg.Pool, workerId: string, arten: JobArt[]): Promise<RegisterJob | null> {
  const r = await pool.query(
    `UPDATE "RegisterJob" SET "status" = 'laeuft', "leasedBy" = $1,
            "leaseUntil" = NOW() + ($2 || ' minutes')::interval, "versuche" = "versuche" + 1, "updatedAt" = NOW()
      WHERE "id" = (
        SELECT "id" FROM "RegisterJob"
         WHERE "art" = ANY($3::text[])
           AND ("status" = 'offen' OR ("status" = 'laeuft' AND "leaseUntil" < NOW()))
           AND "versuche" < $4
         ORDER BY "prioritaet", "id"
         FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING *`,
    [workerId, String(LEASE_MINUTEN), arten, MAX_VERSUCHE],
  );
  if (r.rowCount === 0) return null;
  return rowToJob(r.rows[0] as Record<string, unknown>);
}

async function ladeGeleastenJob(q: Q, jobId: string, workerId: string): Promise<RegisterJob> {
  const r = await q.query(`SELECT * FROM "RegisterJob" WHERE "id" = $1`, [jobId]);
  if (r.rowCount === 0) throw new JobFehler(404, "job_unbekannt");
  const job = rowToJob(r.rows[0] as Record<string, unknown>);
  if (job.status !== "laeuft" || job.leasedBy !== workerId) throw new JobFehler(409, "lease_nicht_gueltig");
  return job;
}

export async function verarbeiteErgebnis(pool: pg.Pool, jobId: string, ergebnis: Ergebnis): Promise<Record<string, unknown>> {
  // Idempotent: meldet derselbe Worker ein bereits verbuchtes Ergebnis erneut
  // (Antwort ging verloren), bekommt er die gespeicherte Zusammenfassung.
  const vorher = await pool.query<{ status: string; leasedBy: string | null; ergebnis: Record<string, unknown> | null }>(
    `SELECT "status", "leasedBy", "ergebnis" FROM "RegisterJob" WHERE "id" = $1`,
    [jobId],
  );
  const v = vorher.rows[0];
  if (v && v.status === "erledigt" && v.leasedBy === ergebnis.workerId) return { ...(v.ergebnis ?? {}), status: "erledigt", wiederholt: true };
  const job = await ladeGeleastenJob(pool, jobId, ergebnis.workerId);
  const zusammenfassung: Record<string, unknown> = { abfragen: ergebnis.abfragen, treffer: ergebnis.treffer.length };

  if (ergebnis.gesperrt) {
    // Portal hat gesperrt: Job zurueck in die Queue, Worker fuer eine Stunde merken.
    await pool.query(
      `UPDATE "RegisterJob" SET "status" = 'offen', "leasedBy" = NULL, "leaseUntil" = NULL, "fehler" = 'Portal gesperrt', "updatedAt" = NOW() WHERE "id" = $1`,
      [jobId],
    );
    await pool.query(`UPDATE "RegisterWorker" SET "gesperrtAt" = NOW(), "zuletztAt" = NOW(), "abfragen" = "abfragen" + $2 WHERE "workerId" = $1`, [
      ergebnis.workerId,
      ergebnis.abfragen,
    ]);
    return { ...zusammenfassung, status: "zurueckgestellt" };
  }

  if (ergebnis.treffer.length > 0) {
    const { geaenderteIds, ...summe } = await schreibeTreffer(ergebnis.treffer, job.art === "bekanntmachungen" ? "bekanntmachung" : "registerportal");
    Object.assign(zusammenfassung, summe);
    // S7: geaendertes Registerblatt → strukturierte Inhalte veraltet.
    if (geaenderteIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, geaenderteIds, `register-${job.art}`);
    // S8: mitgelieferter strukturierter Inhalt → structured-content-Datenbank, Frische,
    // Rollen-Spiegel. Je Firma isoliert; ein Fehler hier laesst den Registertreffer stehen.
    const mitSi = ergebnis.treffer.filter((t) => t.si);
    if (mitSi.length > 0) {
      const { schreibeSiAusDelta } = await import("./register-si");
      const si = { geschrieben: 0, uebersprungen: 0, fehler: 0 };
      for (const t of mitSi) {
        const companyId = companyIdAus(t.gericht, t.art, t.nummer, t.zusatz, t.frueher, t.frueherSuffix === true);
        try {
          si[await schreibeSiAusDelta(companyId, t.si!, jobId)]++; // eslint-disable-line @typescript-eslint/no-non-null-assertion
        } catch (err) {
          si.fehler++;
          logger.warn({ companyId, jobId, err: err instanceof Error ? err.message : String(err) }, "[register-jobs] SI aus Delta nicht geschrieben");
        }
      }
      zusammenfassung.si = { ...(ergebnis.si ?? {}), ...si };
    } else if (ergebnis.si) {
      zusammenfassung.si = ergebnis.si;
    }
    // Insolvenz-Delta: Loeschungsankuendigung → Insolvenzpruefung sofort (Loeschung folgt oft auf Insolvenz).
    const loeschung = ergebnis.treffer.filter((t) => t.status === "LOESCHUNG_ANGEKUENDIGT");
    if (loeschung.length > 0) {
      zusammenfassung.insolvenzJobs = await insolvenzAnfordern(
        pool,
        loeschung.map((t) => ({ companyId: companyIdAus(t.gericht, t.art, t.nummer, t.zusatz, t.frueher, t.frueherSuffix === true), gericht: t.gericht, art: t.art, nummer: String(t.nummer), zusatz: t.zusatz || undefined })),
        `loeschung-${tagIso(new Date())}`,
        1,
      );
    }
  }

  if (job.art === "refresh" && ergebnis.unbearbeitet && ergebnis.unbearbeitet.length > 0) {
    // Budget des Jobs reichte nicht (mit SI kostet jede Firma zwei Abfragen): Rest neu einreihen.
    const grund = String((job.payload as { grund?: string }).grund ?? "rest");
    zusammenfassung.unbearbeitet = ergebnis.unbearbeitet.length;
    zusammenfassung.folgejobs = await refreshAnfordern(pool, ergebnis.unbearbeitet, grund, job.prioritaet);
  }

  if (ergebnis.trefferAt && ergebnis.trefferAt.length > 0) {
    const { geaenderteIds, ...summe } = await schreibeTrefferAt(ergebnis.trefferAt, "justizonline");
    Object.assign(zusammenfassung, summe);
    if (geaenderteIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, geaenderteIds, `register-${job.art}`);
  }

  if (ergebnis.trefferCh && ergebnis.trefferCh.length > 0) {
    const quelle = job.art === "ch_sogc" ? "shab" : "zefix";
    const { geaenderteIds, ...summe } = await schreibeTrefferCh(ergebnis.trefferCh, quelle);
    Object.assign(zusammenfassung, summe);
    if (geaenderteIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, geaenderteIds, `register-${job.art}`);
    // ch_refresh: strukturierter Inhalt aus dem Zefix-Detail (Zweck, Kapital, Adresse;
    // Personen liefert Zefix nicht). Je Firma isoliert, Fehler lassen den Treffer stehen.
    const mitSi = ergebnis.trefferCh.filter((t) => t.si);
    if (mitSi.length > 0) {
      const { schreibeSiAusDelta } = await import("./register-si");
      const si = { geschrieben: 0, uebersprungen: 0, fehler: 0 };
      for (const t of mitSi) {
        try {
          si[await schreibeSiAusDelta(companyIdCh(t.uid), siAusTrefferCh(t), jobId)]++;
        } catch (err) {
          si.fehler++;
          logger.warn({ uid: t.uid, jobId, err: err instanceof Error ? err.message : String(err) }, "[register-jobs] CH-SI nicht geschrieben");
        }
      }
      zusammenfassung.si = si;
    }
  }

  if (ergebnis.trefferNo && ergebnis.trefferNo.length > 0) {
    const quelle = job.art === "no_oppdatering" ? "brreg-oppdatering" : "brreg";
    const { geaenderteIds, ...summe } = await schreibeTrefferNo(ergebnis.trefferNo, quelle);
    Object.assign(zusammenfassung, summe);
    if (geaenderteIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, geaenderteIds, `register-${job.art}`);
    // no_refresh: strukturierter Inhalt mit Geschaeftsfuehrung aus den Rollen.
    const mitSi = ergebnis.trefferNo.filter((t) => t.si);
    if (mitSi.length > 0) {
      const { schreibeSiAusDelta } = await import("./register-si");
      const si = { geschrieben: 0, uebersprungen: 0, fehler: 0 };
      for (const t of mitSi) {
        try {
          si[await schreibeSiAusDelta(companyIdNo(t.orgnr), siAusTrefferNo(t), jobId)]++;
        } catch (err) {
          si.fehler++;
          logger.warn({ orgnr: t.orgnr, jobId, err: err instanceof Error ? err.message : String(err) }, "[register-jobs] NO-SI nicht geschrieben");
        }
      }
      zusammenfassung.si = si;
    }
  }

  if (ergebnis.trefferFi && ergebnis.trefferFi.length > 0) {
    const quelle = job.art === "fi_neu" ? "prh-neu" : "prh";
    const { geaenderteIds, ...summe } = await schreibeTrefferFi(ergebnis.trefferFi, quelle);
    Object.assign(zusammenfassung, summe);
    if (geaenderteIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, geaenderteIds, `register-${job.art}`);
    const mitSi = ergebnis.trefferFi.filter((t) => t.si);
    if (mitSi.length > 0) {
      const { schreibeSiAusDelta } = await import("./register-si");
      const si = { geschrieben: 0, uebersprungen: 0, fehler: 0 };
      for (const t of mitSi) {
        try {
          si[await schreibeSiAusDelta(companyIdFi(t.businessId), siAusTrefferFi(t), jobId)]++;
        } catch (err) {
          si.fehler++;
          logger.warn({ businessId: t.businessId, jobId, err: err instanceof Error ? err.message : String(err) }, "[register-jobs] FI-SI nicht geschrieben");
        }
      }
      zusammenfassung.si = si;
    }
  }

  if (job.art === "at_front" && ergebnis.atFront) {
    const p = job.payload as { gerichtId: string; begriff: string; state?: string };
    zusammenfassung.gesamt = ergebnis.atFront.gesamt;
    zusammenfassung.fertig = ergebnis.atFront.fertig;
    if (!ergebnis.atFront.fertig) {
      // Budget des Jobs erschoepft (grosse Gerichte): ab der naechsten Seite weiter.
      const basis = job.schluessel.replace(/:s\d+$/, "");
      await legeJobAn(pool, "at_front", `${basis}:s${ergebnis.atFront.naechsteSeite}`, { ...p, abSeite: ergebnis.atFront.naechsteSeite }, job.prioritaet);
      zusammenfassung.fortsetzung = ergebnis.atFront.naechsteSeite;
    }
  }

  if (ergebnis.trefferUk && ergebnis.trefferUk.length > 0) {
    const { geaenderteIds, ...summe } = await schreibeTrefferUk(ergebnis.trefferUk, "companieshouse");
    Object.assign(zusammenfassung, summe);
    if (geaenderteIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, geaenderteIds, `register-${job.art}`);
  }

  if (job.art === "uk_bulk" && ergebnis.ukBulk) {
    const p = job.payload as { datum: string; teil: number; teile: number; gestartetAt?: string; summe?: Record<string, number>; teile_verarbeitet?: number[] };
    Object.assign(zusammenfassung, p.summe ?? {}, { zeilenGemeldet: ergebnis.ukBulk.zeilen, teilergebnisse: (p.teile_verarbeitet ?? []).length });
    if (ergebnis.ukBulk.teilergebnisse !== (p.teile_verarbeitet ?? []).length) {
      // Worker hat Buendel gemeldet, die hier nicht angekommen sind → nicht abschliessen, Job faellt zurueck.
      throw new JobFehler(409, "teilergebnisse_unvollstaendig");
    }
    // Erst als erledigt markieren, dann pruefen, ob der Abzug komplett ist.
    await pool.query(`UPDATE "RegisterJob" SET "status" = 'erledigt', "ergebnis" = $2::jsonb, "ergebnisAt" = NOW(), "leaseUntil" = NULL, "fehler" = NULL, "updatedAt" = NOW() WHERE "id" = $1`, [jobId, JSON.stringify(zusammenfassung)]);
    try {
      const a = await ukBulkAbschluss(pool, ergebnis.ukBulk.datum, ergebnis.ukBulk.teile, p.gestartetAt ?? new Date(Date.now() - 86_400_000).toISOString());
      if (a) zusammenfassung.abschluss = a;
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] uk-bulk-abschluss fehlgeschlagen");
    }
  }

  if ((job.art === "insolvenz" || job.art === "at_insolvenz" || job.art === "uk_insolvenz") && ergebnis.insolvenz) {
    // Nur die vom Worker tatsaechlich bearbeiteten Firmen gelten als geprueft;
    // der Rest bleibt faellig und kommt mit dem naechsten Cron.
    const geprueft = [...new Set(ergebnis.insolvenz.geprueft)];
    const r = await masterData<{ befunde: Array<{ companyId: string; neu: number; status: string }>; neu: number }>("POST", "/internal/companies/insolvency-events", {
      meldungen: ergebnis.insolvenz.meldungen,
      geprueft,
      gesehenAt: new Date().toISOString(),
    });
    zusammenfassung.meldungen = ergebnis.insolvenz.meldungen.length;
    zusammenfassung.geprueft = geprueft.length;
    zusammenfassung.neu = r.neu;
    zusammenfassung.mitVerfahren = (r.befunde ?? []).filter((b) => b.status !== "NONE" && b.status !== "unbekannt").length;
    // Neue Veroeffentlichung → Publikationen/strukturierte Inhalte koennen sich aendern.
    const neueIds = (r.befunde ?? []).filter((b) => b.neu > 0).map((b) => b.companyId);
    if (neueIds.length > 0) zusammenfassung.veraltet = await markiereVeraltet(pool, neueIds, "insolvenz");
  }

  if (job.art === "front" && ergebnis.front) {
    const p = job.payload as { gericht: string; art: string; zusaetze?: string[] };
    await masterData("PUT", "/internal/register-front", {
      fronts: [
        {
          districtCourt: p.gericht,
          registerType: p.art,
          maxNummer: ergebnis.front.maxNummer,
          zusaetze: ergebnis.front.zusaetze ?? p.zusaetze ?? [],
          offeneLuecken: ergebnis.front.offeneLuecken,
          zuletztGeprueftAt: new Date().toISOString(),
        },
      ],
    });
    zusammenfassung.maxNummer = ergebnis.front.maxNummer;
    // Front ist weitergewandert: sofort den naechsten Abschnitt einreihen (Aufholen).
    if (ergebnis.treffer.length > 0) {
      await legeJobAn(
        pool,
        "front",
        `front:${p.gericht}:${p.art}:${ergebnis.front.maxNummer}:${tagIso(new Date())}`,
        { gericht: p.gericht, art: p.art, abNummer: ergebnis.front.maxNummer + 1, maxFehltreffer: FRONT_MAX_FEHLTREFFER, offeneLuecken: ergebnis.front.offeneLuecken, zusaetze: ergebnis.front.zusaetze ?? p.zusaetze ?? [] },
        job.prioritaet,
      );
    }
  }

  if (job.art === "bekanntmachungen" && ergebnis.bekanntmachungen) {
    const p = job.payload as { tag: string };
    const mitBlatt = ergebnis.bekanntmachungen.filter((b) => b.gericht && b.art && b.nummer != null);
    for (const b of mitBlatt) b.gericht = await gerichtBestand(b.gericht as string);
    const n = await refreshAnfordern(
      pool,
      mitBlatt.map((b) => ({
        gericht: b.gericht as string,
        art: b.art as string,
        nummer: b.nummer as number,
        zusatz: b.zusatz,
        hinweis: /Löschung|Loeschung/.test(b.kategorie) ? "loeschung_angekuendigt" : b.kategorie,
      })),
      `bek-${p.tag}`,
    );
    zusammenfassung.bekanntmachungen = ergebnis.bekanntmachungen.length;
    zusammenfassung.refreshJobs = n;
    // S7: Umwandlung, neue Dokumente, Sonstiges → strukturierte Inhalte veraltet (Loeschung kommt ueber den Refresh).
    const dokumente = mitBlatt.filter((b) => !/Löschung|Loeschung/.test(b.kategorie));
    zusammenfassung.veraltet = await markiereVeraltet(
      pool,
      dokumente.map((b) => companyIdAus(b.gericht as string, b.art as string, b.nummer as number, b.zusatz, b.frueher)),
      `bekanntmachung-${p.tag}`,
    );
  }

  await pool.query(
    `UPDATE "RegisterJob" SET "status" = 'erledigt', "ergebnis" = $2::jsonb, "ergebnisAt" = NOW(), "leaseUntil" = NULL, "fehler" = NULL, "updatedAt" = NOW() WHERE "id" = $1`,
    [jobId, JSON.stringify(zusammenfassung)],
  );
  await pool.query(
    `UPDATE "RegisterWorker" SET "zuletztAt" = NOW(), "jobsErledigt" = "jobsErledigt" + 1, "abfragen" = "abfragen" + $2 WHERE "workerId" = $1`,
    [ergebnis.workerId, ergebnis.abfragen],
  );
  return { ...zusammenfassung, status: "erledigt" };
}

export async function meldeFehler(pool: pg.Pool, jobId: string, workerId: string, grund: string, abfragen = 0): Promise<{ status: string }> {
  const job = await ladeGeleastenJob(pool, jobId, workerId);
  const endgueltig = job.versuche >= MAX_VERSUCHE;
  await pool.query(
    `UPDATE "RegisterJob" SET "status" = $2, "leasedBy" = NULL, "leaseUntil" = NULL, "fehler" = $3, "updatedAt" = NOW() WHERE "id" = $1`,
    [jobId, endgueltig ? "fehlgeschlagen" : "offen", grund.slice(0, 500)],
  );
  await pool.query(`UPDATE "RegisterWorker" SET "zuletztAt" = NOW(), "abfragen" = "abfragen" + $2 WHERE "workerId" = $1`, [workerId, abfragen]);
  return { status: endgueltig ? "fehlgeschlagen" : "offen" };
}

export async function registriereWorker(q: Q, workerId: string, tenantId: string | null, actorId: string | null, art: "desktop" | "betreiber"): Promise<void> {
  await q.query(
    `INSERT INTO "RegisterWorker" ("workerId", "tenantId", "actorId", "art") VALUES ($1, $2, $3, $4)
     ON CONFLICT ("workerId") DO UPDATE SET "zuletztAt" = NOW(), "tenantId" = EXCLUDED."tenantId", "actorId" = EXCLUDED."actorId"`,
    [workerId, tenantId, actorId, art],
  );
}

export type Statistik = {
  jobs: Record<JobArt, Record<string, number>>;
  /** S7 — Firmen mit veralteten strukturierten Inhalten. */
  veraltet: number;
  workerAktiv: number;
  abfragenHeute: number;
  erledigtHeute: number;
  aeltesterOffenerAt: string | null;
};

export async function statistik(pool: pg.Pool): Promise<Statistik> {
  const jobs: Record<JobArt, Record<string, number>> = { front: {}, bekanntmachungen: {}, refresh: {}, insolvenz: {}, at_front: {}, at_refresh: {}, at_insolvenz: {}, uk_bulk: {}, uk_refresh: {}, uk_insolvenz: {}, ch_bulk: {}, ch_sogc: {}, ch_refresh: {}, no_bulk: {}, no_oppdatering: {}, no_refresh: {}, fi_bulk: {}, fi_neu: {}, fi_refresh: {} };
  const r = await pool.query<{ art: JobArt; status: string; n: string }>(`SELECT "art", "status", count(*)::text AS n FROM "RegisterJob" GROUP BY 1, 2`);
  for (const row of r.rows) if (jobs[row.art]) jobs[row.art][row.status] = Number(row.n);
  const w = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM "RegisterWorker" WHERE "zuletztAt" > NOW() - interval '1 hour'`);
  const h = await pool.query<{ abfragen: string; erledigt: string; aeltester: Date | null }>(
    `SELECT COALESCE(sum((("ergebnis"->>'abfragen')::int)), 0)::text AS abfragen,
            count(*) FILTER (WHERE "ergebnisAt" > date_trunc('day', NOW()))::text AS erledigt,
            (SELECT min("createdAt") FROM "RegisterJob" WHERE "status" = 'offen') AS aeltester
       FROM "RegisterJob" WHERE "ergebnisAt" > date_trunc('day', NOW())`,
  );
  const v = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM "StructuredContentStale"`);
  return {
    jobs,
    veraltet: Number(v.rows[0]?.n ?? 0),
    workerAktiv: Number(w.rows[0]?.n ?? 0),
    abfragenHeute: Number(h.rows[0]?.abfragen ?? 0),
    erledigtHeute: Number(h.rows[0]?.erledigt ?? 0),
    aeltesterOffenerAt: h.rows[0]?.aeltester ? new Date(h.rows[0].aeltester).toISOString() : null,
  };
}

// ---- Cron -------------------------------------------------------------------

let letzterErstellTag: string | null = null;

/**
 * Wiedervorlage: endgueltig fehlgeschlagene Jobs (5 Versuche, z. B. Portal-
 * Stoerung oder Sprachproblem eines Workers) bekommen nach 12 Stunden einen
 * neuen Anlauf mit frischem Versuchszaehler. Bekanntmachungs-Tage sind
 * idempotent ueber den Schluessel, ohne das blieben sie dauerhaft offen.
 */
export async function wiedervorlage(pool: pg.Pool): Promise<number> {
  const r = await pool.query(
    `UPDATE "RegisterJob" SET "status" = 'offen', "versuche" = 0, "leasedBy" = NULL, "leaseUntil" = NULL, "updatedAt" = NOW()
      WHERE "status" = 'fehlgeschlagen' AND "updatedAt" < NOW() - interval '12 hours'`,
  );
  return r.rowCount ?? 0;
}

export async function runRegisterJobCronOnce(now: Date = new Date()): Promise<void> {
  const tag = tagIso(now);
  if (now.getUTCHours() >= 2 && letzterErstellTag !== tag) {
    letzterErstellTag = tag;
    const r = await erzeugeJobs(getGatewayPool(), now);
    logger.info(r, "[register-jobs] Jobs erzeugt");
    if (process.env.INSOLVENZ_JOBS_DISABLED !== "1") {
      try {
        const n = await erzeugeInsolvenzJobs(getGatewayPool());
        logger.info({ insolvenzJobs: n }, "[register-jobs] Insolvenz-Jobs erzeugt");
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] Insolvenz-Jobs nicht erzeugt");
      }
    }
    if (process.env.UK_JOBS_DISABLED !== "1") {
      try {
        const uk = await erzeugeUkJobs(getGatewayPool(), now);
        logger.info(uk, "[register-jobs] UK-Jobs erzeugt");
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] UK-Jobs nicht erzeugt");
      }
    }
    if (process.env.AT_JOBS_DISABLED !== "1") {
      try {
        const at = await erzeugeAtJobs(getGatewayPool(), now);
        logger.info(at, "[register-jobs] Oesterreich-Jobs erzeugt");
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] Oesterreich-Jobs nicht erzeugt");
      }
    }
    if (process.env.CH_JOBS_DISABLED !== "1") {
      try {
        const ch = await erzeugeChJobs(getGatewayPool(), now);
        logger.info(ch, "[register-jobs] Schweiz-Jobs erzeugt");
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] Schweiz-Jobs nicht erzeugt");
      }
    }
    if (process.env.FI_JOBS_DISABLED !== "1") {
      try {
        const fi = await erzeugeFiJobs(getGatewayPool(), now);
        logger.info(fi, "[register-jobs] Finnland-Jobs erzeugt");
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] Finnland-Jobs nicht erzeugt");
      }
    }
    if (process.env.NO_JOBS_DISABLED !== "1") {
      try {
        const no = await erzeugeNoJobs(getGatewayPool(), now);
        logger.info(no, "[register-jobs] Norwegen-Jobs erzeugt");
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] Norwegen-Jobs nicht erzeugt");
      }
    }
  }
  const w = await wiedervorlage(getGatewayPool());
  if (w > 0) logger.info({ wiedervorgelegt: w }, "[register-jobs] fehlgeschlagene Jobs erneut eingereiht");
}

/** Stuendlicher Tick; Erzeugung einmal taeglich ab 02:00 UTC. REGISTER_JOBS_DISABLED=1 schaltet ab. */
export function startRegisterJobCron(): void {
  if (process.env.REGISTER_JOBS_DISABLED === "1") {
    logger.info("[register-jobs] cron deaktiviert");
    return;
  }
  const INTERVAL_MS = 60 * 60_000;
  setTimeout(() => {
    void runRegisterJobCronOnce().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] cron failed"));
    setInterval(() => {
      void runRegisterJobCronOnce().catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-jobs] cron failed"));
    }, INTERVAL_MS);
  }, 90_000);
  logger.info({ intervalMs: INTERVAL_MS }, "[register-jobs] cron scheduled");
}

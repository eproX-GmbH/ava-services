// Kontaktstrecke KS3: Felder des Katalogs (felder.ts) je Firma fuellen
// (docs/PLAN_KONTAKTSTRECKE.md 2.1, 2.2, 3, KS3). Nur lesend.
//
// Zwei Haelften:
//   ladeRohdaten()      liest. Je Datenbank eine kurze Kette von Abfragen fuer ALLE Firmen
//                       zusammen (nie je Firma), die Ketten laufen nebeneinander. Damit
//                       belegt ein Aufruf je Pool eine Verbindung (die Pools haben zwei).
//   bildeFirmenDaten()  rein: rohe Zeilen → FirmenDaten. Ohne Datenbank pruefbar
//                       (scripts/test-felder-lader.mjs).
//
// Woher die Daten kommen:
//   Stufe 0  master-data, POST /internal/companies/by-ids (wie companies-gruendungsjahr.ts).
//   Stufe 1  structured-content: "StructuredContent" und "ManagingDirector". Achtung: Die
//            Tabelle heisst Geschaeftsfuehrer, enthaelt aber ALLE natuerlichen Personen des
//            Registerblatts (auch Prokuristen, Kommanditisten); eine Rolle wird nicht
//            gespeichert. Deshalb bleibt person.rolle unbekannt statt geraten.
//   Stufe 2  Datenbank der Stammdaten direkt (getMasterDataPool, wie radar-ersatz.ts):
//            "ShareholderListCheck", "Shareholding", "PersonRole", "Person". Eine Sammel-Route
//            dafuer gibt es in master-data nicht; die Route je Firma braucht das Token des
//            Nutzers und waere eine Abfrage je Firma.
//   Stufe 3  company-publication ueber ladeBilanzKennzahlen (bilanz.ts).
//   Stufe 4  company-contact ("Employment", "Person", "Fact", "Observation"), Website aus
//            "CompanySerp" (Website-Datenbank), "CompanyProfile" und "WebsiteJudgment".
//
// Regeln fuer Werte:
//   Feld fehlt        = die Quelle der Stufe wurde fuer die Firma nie abgerufen.
//   wert null         = abgerufen (oder grundsaetzlich nicht zu bekommen), dort nicht enthalten;
//                       der Hinweis sagt, warum.
//   Nichts wird geschaetzt. Geburtsdaten gehen nur als Jahr und Alter hinaus.
//
// stand[stufe]: „da“ = Quelle liegt vor, „fehlt“ = nie abgerufen, „laeuft“ = ein Lauf ist
// offen ("EntityProgress" pending/in_progress, "VerflechtungBesuch"), „nicht_moeglich“ =
// die Quelle gibt es fuer diese Firma nicht. Fuer Stufen UEBER bisStufe steht immer „fehlt“:
// Sie wurden nicht angesehen. Wer eine Stufe anstossen will, laedt vorher mit dieser Stufe.

import { aktuellTrotzGeteilterSeite, GETEILTE_SEITE_SQL } from "../contact-extraction/geteilte-seite";
import { vollstaendigeAdresse } from "../website-adresse";
import { passtZurFirma } from "../firmen-domain";
import { falten, istKeinePerson, personSchluessel, rechtsformKern } from "../stammdaten-vergleich";
import { CO_RE, rechtsformAusRegisternamen } from "../rechtsform";
import { eigenkapitalquote, ergebnisPositiv, type BilanzJahr, type BilanzKennzahl } from "./bilanz";
import { RECHTSFORMEN, type FeldStufe, type FeldWert, type FeldWerte, type FirmenDaten, type PersonKandidat, type PersonenQuelle, type QuellenStand } from "./felder";
import { amtWiderspricht, istRollenArt, rollenArtAus, rollenVerbinden, type RollenArt } from "../register-rolle";
import { heuteBerlin } from "./logik";
// Namensvergleich aus der gemeinsamen Personen-Regel (Umsetzungskatalog 2026-12-13, B11).
import { GEBURT_PLATZHALTER, laengstes, namensTeile, personenVergleich as passt, personenWiderspruch, type NamensTraeger, type Widerspruch } from "../personen-regel";
import { gesellschafterSeit, gleicherGesellschafter, VERLAUF_SQL, type VerlaufZeile } from "../gesellschafter-seit";
import { KETTEN_TIEFE, mittelbareBeteiligung } from "./mittelbar";

/** Hoechstzahl der Firmen je Aufruf (so viele nimmt auch /internal/companies/by-ids). */
export const MAX_FIRMEN = 200;
/**
 * So lange gilt ein offener Verarbeitungsschritt als „laeuft“. Danach zaehlt die Quelle
 * wieder als „fehlt“, damit ein liegen gebliebener Auftrag die Pruefung nicht fuer immer
 * auf „wartet“ haelt.
 */
export const LAEUFT_HOECHSTENS_TAGE = 7;
/** Ab diesem Alter wird ein Registerabruf regulaer neu geholt (und bringt dann die Rolle mit). */
export const ROLLE_REGULAER_TAGE = 30;
/** So lange darf ein neu angeforderter Registerabruf unterwegs sein, bevor er als nicht angekommen gilt. */
export const ROLLE_ANKUNFT_MINUTEN = 45;
/** So viele aktuelle Kontakte mit Position werden je Firma hoechstens als Ansprechpartner betrachtet. */
export const KONTAKTE_JE_FIRMA = 300;
/** Schreibt der Registerabruf, wenn der Auszug kein Geburtsdatum nennt (new Date(null)). Quelle: lib/personen-regel.ts. */
export { GEBURT_PLATZHALTER };

const TAG_MS = 86_400_000;

// ── Rohe Zeilen ──────────────────────────────────────────────────────────────

type Zeit = Date | string | null;

/** master-data, eine Zeile je Firma (GermanCompany). */
export interface StammZeile {
  companyId: string;
  name: string;
  location?: string | null;
  registerType?: string | null;
  registerNumber?: string | null;
  state?: string | null;
  registerStatus?: string | null;
  closedAt?: Zeit;
  insolvencyStatus?: string | null;
  insolvencyAt?: Zeit;
  country?: string | null;
  legalForm?: string | null;
  zipCode?: string | null;
  incorporatedAt?: Zeit;
}

/** structured-content, "StructuredContent". */
export interface RegisterZeile {
  companyId: string;
  legalForm?: string | null;
  shareCapital?: string | number | null;
  zipCode?: string | null;
  city?: string | null;
  foundingYear?: number | null;
  updatedAt?: Zeit;
  /** Wann der chronologische Abdruck zuletzt gelesen wurde (auch ohne Fund). */
  abdruckGelesenAm?: Zeit;
  /** Wann der Registerinhalt zuletzt eigens wegen der fehlenden Rolle neu angefordert wurde. */
  rolleAngefordertAm?: Zeit;
}

/** structured-content, "ManagingDirector": natuerliche Person des Registerblatts. Datum als JJJJ-MM-TT. */
export interface PersonZeile {
  companyId: string;
  firstName: string | null;
  lastName: string | null;
  birthDay?: string | null;
  /** Nur das Jahr ist bekannt (keine heutige Quelle liefert das; die Abbildung kann es). */
  birthYear?: number | null;
  /** Tag der Eintragung, mit der die Person bestellt wurde (chronologischer Abdruck). */
  bestelltAm?: string | null;
  /** Tag der Eintragung, in der die Person zuerst im Amt genannt ist; die Bestellung kann frueher liegen. */
  bestelltSpaetestens?: string | null;
  /** Amt laut Abdruck, zu dem die beiden Daten gehoeren (organ, prokura, sonstige); null = nicht zugeordnet. */
  bestelltAmt?: string | null;
  /** Rolle laut strukturiertem Registerinhalt im Klartext („Geschäftsführer(in)“), null bei aelteren Abrufen. */
  rolle?: string | null;
}

/** Stammdaten, "PersonRole" (bis IS NULL) mit "Person". */
export interface RolleZeile {
  companyId: string;
  personId: string;
  rolle: string;
  vorname: string | null;
  nachname: string | null;
  geburtsdatum?: string | null;
}

/** Stammdaten, "ShareholderListCheck". */
export interface ListenStandZeile {
  companyId: string;
  /** LISTE | KEINE | UNSICHER | FEHLER */
  ergebnis: string;
  listeDatum?: string | null;
  geprueftAt?: Zeit;
  stammkapitalEur?: string | number | null;
}

/** Stammdaten, "Shareholding" der neuesten Liste. */
export interface BeteiligungZeile {
  companyId: string;
  listeDatum?: string | null;
  /** PERSON | FIRMA */
  typ: string;
  personId?: string | null;
  personName?: string | null;
  geburtsdatum?: string | null;
  vorname?: string | null;
  nachname?: string | null;
  personGeburtsdatum?: string | null;
  gesellschafterCompanyId?: string | null;
  gesellschafterFirmaText?: string | null;
  nennbetragEur?: string | number | null;
  prozent?: string | number | null;
  unsicher?: boolean | null;
}

/** Gateway, "VerflechtungBesuch" in offenem Zustand. */
export interface BesuchZeile {
  companyId: string;
  status: string;
  aktualisiertAt?: Zeit;
}

/** Gateway, "EntityProgress" verdichtet je Firma und Producer. */
export interface FortschrittZeile {
  companyId: string;
  producer: string;
  /** juengste Zeile in pending/in_progress */
  offenAt?: Zeit;
  /** juengste Zeile in completed/skipped */
  fertigAt?: Zeit;
  fehlerAt?: Zeit;
}

/** Gateway, "ContentFreshness". */
export interface FrischeZeile {
  companyId: string;
  stage: string;
  updatedAt?: Zeit;
}

/** Gateway, "StructuredContentStale": Registerblatt nach dem letzten Abruf geaendert. */
export interface VeraltetZeile {
  companyId: string;
  seit?: Zeit;
}

/** company-contact, "Company". */
export interface KontaktFirmaZeile {
  companyId: string;
  websiteUrl?: string | null;
  updatedAt?: Zeit;
}

/** company-contact, "Employment" mit "Person" (nur Personen, deren Name zu einer Registerperson passen kann). */
export interface KontaktPersonZeile {
  companyId: string;
  personId: string;
  fullName: string | null;
  isCurrent?: boolean | null;
  lastSeen?: Zeit;
  geteilteSeite?: boolean | null;
  /** Position und Abteilung laut Kontaktdaten (nur fuer Ansprechpartner aus den Kontakten geladen). */
  title?: string | null;
  department?: string | null;
}

/** company-contact, aktive "Fact"-Zeile einer Person mit der Quelle der letzten Beobachtung. */
export interface KontaktFaktZeile {
  personId: string;
  companyId?: string | null;
  scopeCompanyId?: string | null;
  field: string;
  value: string;
  lastSeen?: Zeit;
  quelle?: string | null;
  belegUrl?: string | null;
}

/** company-contact, Telefonnummer der Firma (Zentrale). */
export interface FirmenTelefonZeile {
  companyId: string;
  value: string;
}

/** company-contact, juengste Beobachtung "linkedin:pruefung" je Person und Firma ("bestaetigt 2026-12-01 · Firma"). */
export interface ProfilPruefungZeile {
  personId: string;
  companyId?: string | null;
  value: string;
  observedAt?: Zeit;
}

/** Website-Datenbank, "CompanySerp". */
export interface WebsiteZeile {
  companyId: string;
  url?: string | null;
  phone?: string | null;
  updatedAt?: Zeit;
}

/** Gateway, "WebsiteJudgment". */
export interface WebsiteUrteilZeile {
  companyId: string;
  matchIndex?: number | null;
  confidence?: string | null;
  candidatesConsidered?: number | null;
  judgedAt?: Zeit;
}

/** company-profile, "CompanyProfile". */
export interface ProfilUrlZeile {
  companyId: string;
  url?: string | null;
}

/** Alles, was fuer die Abbildung gelesen wurde. Ein fehlender Abschnitt = nicht geladen (bisStufe kleiner). */
export interface Rohdaten {
  stamm: StammZeile[];
  register?: RegisterZeile[];
  personen?: PersonZeile[];
  rollen?: RolleZeile[];
  veraltet?: VeraltetZeile[];
  listenStand?: ListenStandZeile[];
  beteiligungen?: BeteiligungZeile[];
  /** Zeilen ALLER gelesenen Listen der Firmen (auch aelterer), fuer "Gesellschafter seit". */
  listenVerlauf?: VerlaufZeile[];
  /** Listen der Firmen-Gesellschafter (Holdings) bis KETTEN_TIEFE, fuer die mittelbare Beteiligung. */
  kettenStand?: ListenStandZeile[];
  kettenBeteiligungen?: BeteiligungZeile[];
  besuche?: BesuchZeile[];
  abschluesse?: Map<string, BilanzJahr[]>;
  kontaktFirmen?: KontaktFirmaZeile[];
  kontaktPersonen?: KontaktPersonZeile[];
  /** Aktuelle Kontakte mit Position (nur, wenn die Ansprechpartner aus den Kontakten kommen). */
  kontaktAlle?: KontaktPersonZeile[];
  kontaktFakten?: KontaktFaktZeile[];
  firmenTelefon?: FirmenTelefonZeile[];
  profilPruefungen?: ProfilPruefungZeile[];
  websites?: WebsiteZeile[];
  websiteUrteile?: WebsiteUrteilZeile[];
  profilUrls?: ProfilUrlZeile[];
  fortschritt?: FortschrittZeile[];
  frische?: FrischeZeile[];
  /** Organisationsvorgaben ("TenantPolicy".features); false = abgeschaltet, fehlend = erlaubt. */
  funktionen?: Record<string, boolean>;
}

// ── Datum und Alter ──────────────────────────────────────────────────────────

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function teile(iso: string | null | undefined): [number, number, number] | null {
  const m = ISO_RE.exec(iso ?? "");
  if (!m) return null;
  const j = Number(m[1]);
  const mo = Number(m[2]);
  const t = Number(m[3]);
  return mo >= 1 && mo <= 12 && t >= 1 && t <= 31 ? [j, mo, t] : null;
}

/** JJJJ-MM-TT → TT.MM.JJJJ. */
export function datumDe(iso: string | null | undefined): string | null {
  const t = teile(iso);
  return t ? `${String(t[2]).padStart(2, "0")}.${String(t[1]).padStart(2, "0")}.${t[0]}` : null;
}

/** Zeitpunkt aus der Datenbank → Kalendertag in Deutschland (JJJJ-MM-TT). Ein reines Datum bleibt, wie es ist. */
function tagVon(v: Zeit | undefined): string | null {
  if (v == null) return null;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : heuteBerlin(d);
}

function zeit(v: Zeit | undefined): number | null {
  if (v == null) return null;
  const t = (v instanceof Date ? v : new Date(v)).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Volle Jahre zwischen zwei Tagen (JJJJ-MM-TT): Geburtstag bzw. Jahrestag muss erreicht sein.
 * null bei unlesbarem Datum oder wenn `von` nach `bis` liegt.
 */
export function volleJahre(von: string | null | undefined, bis: string): number | null {
  const a = teile(von);
  const b = teile(bis);
  if (!a || !b) return null;
  const jahre = b[0] - a[0] - (b[1] < a[1] || (b[1] === a[1] && b[2] < a[2]) ? 1 : 0);
  return jahre >= 0 ? jahre : null;
}

function zahl(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// ── Werte bauen ──────────────────────────────────────────────────────────────

interface Zusatz {
  url?: string | null;
  jahr?: number | null;
  hinweis?: string | null;
  grenze?: FeldWert["grenze"];
}

/** Ein Feldwert mit Herkunft. Laengen passen zu KriteriumErgebnisShape (typen.ts). */
function fw(wert: FeldWert["wert"], quelle?: string | null, z: Zusatz = {}): FeldWert {
  const url = z.url && /^https?:\/\//i.test(z.url) && z.url.length <= 600 ? z.url : null;
  return {
    wert,
    ...(quelle ? { quelle: quelle.slice(0, 300) } : {}),
    ...(url ? { quelleUrl: url } : {}),
    ...(typeof z.jahr === "number" ? { geschaeftsjahr: z.jahr } : {}),
    ...(z.hinweis ? { hinweis: z.hinweis.slice(0, 400) } : {}),
    ...(z.grenze ? { grenze: z.grenze } : {}),
  };
}

function hinweise(...h: Array<string | null | undefined | false>): string | null {
  const liste = h.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return liste.length > 0 ? liste.join(" ") : null;
}

/** Wie das Register des Landes heisst (fuer die Quellenangabe). */
export function registerName(land: string | null | undefined, registerart?: string | null): string {
  const art = (registerart ?? "").toUpperCase();
  if (art === "WEB") return "Firmeneintrag ohne Register";
  switch ((land ?? "DE").toUpperCase()) {
    case "DE":
      return art === "VR" ? "Vereinsregister" : art === "GNR" ? "Genossenschaftsregister" : art === "PR" ? "Partnerschaftsregister" : "Handelsregister";
    case "AT":
      return "Firmenbuch";
    case "CH":
      return "Handelsregister (Zefix)";
    case "UK":
      return "Companies House";
    case "NO":
      return "Enhetsregisteret";
    case "FI":
      return "Kaupparekisteri";
    default:
      return "Register";
  }
}

// ── Rechtsform ───────────────────────────────────────────────────────────────

const KATALOG_RECHTSFORMEN = new Set(RECHTSFORMEN);

// Die Ableitung aus dem Namen liegt in lib/rechtsform.ts (auch das Radar nutzt sie).
export { rechtsformAusRegisternamen };

/** Kern aus rechtsformKern (lib/stammdaten-vergleich.ts) → Kurzform des Katalogs. */
const KERN_ZU_KURZ: Readonly<Record<string, string>> = {
  "gmbh-co-kg": "GmbH & Co. KG",
  kgaa: "KGaA",
  ug: "UG",
  gmbh: "GmbH",
  se: "SE",
  ag: "AG",
  kg: "KG",
  ohg: "OHG",
  egbr: "GbR",
  partg: "PartG",
  eg: "eG",
  ev: "e.V.",
  ek: "e.K.",
  stiftung: "Stiftung",
};

/** Amtliche Rechtsform (Langname oder Code aus dem Register) → Wert der Liste RECHTSFORMEN. */
function rechtsformAusAmtlich(form: string | null | undefined, name: string | null | undefined): string | null {
  const kern = rechtsformKern(form);
  if (!kern) return null;
  let kurz: string;
  if (kern === "ausl") kurz = /\bltd\b|limited/i.test(form ?? "") && !/public|\bplc\b/i.test(form ?? "") ? "Ltd." : "sonstige";
  else kurz = KERN_ZU_KURZ[kern] ?? "sonstige";
  // Das Register nennt bei einer „GmbH & Co. KG“ nur die Kommanditgesellschaft, bei einer gGmbH nur die GmbH.
  const ausName = rechtsformAusRegisternamen(name);
  if (kurz === "KG" && (ausName === "GmbH & Co. KG" || ausName === "UG & Co. KG")) kurz = ausName;
  if (kurz === "GmbH" && ausName === "gGmbH") kurz = ausName;
  return KATALOG_RECHTSFORMEN.has(kurz) ? kurz : "sonstige";
}

/** Rechtsformen ohne Pflicht, den Abschluss offenzulegen (Regelfall; grosse Firmen nach PublG ausgenommen). */
function ohneOffenlegung(rechtsform: string | null, name: string): boolean {
  if (!rechtsform) return false;
  if (["e.K.", "GbR", "PartG", "e.V."].includes(rechtsform)) return true;
  // KG und OHG nur, wenn keine Kapitalgesellschaft haftet („AG & Co. KG“ faellt unter § 264a HGB).
  return (rechtsform === "KG" || rechtsform === "OHG") && !CO_RE.test(name.toLowerCase());
}

/** Zusatz fuer die Liquidation, nur am Ende des Namens („… GmbH i.L.“); „A.I.L. GmbH“ ist keiner. */
const LIQUIDATION_RE = /[\s,(](?:i\.\s?l\.?|in liquidation|i\.\s?liqu?\.?|in abwicklung)\)?\s*$/i;

// ── Namen vergleichen ────────────────────────────────────────────────────────

// namensTeile, laengstes und passt (= personenVergleich) kommen aus lib/personen-regel.ts.

// ── Mail-Adresse: Pruefstand und Herkunft ────────────────────────────────────
// Dieselbe Regel wie im Desktop (services/desktop/src/main/agent/tools/kontakte-kompakt.ts):
// Der Pruefstand steht in der Quelle der letzten Beobachtung, „pattern:<art>“ bzw.
// „zuordnung:<art>“ (routes/v1/email-patterns.ts). Jede andere Quelle ist ein Fund.

export type EmailPruefstand = "bestätigt" | "wahrscheinlich" | "ungeprüft" | "abgelehnt";

const PRUEFUNG: Readonly<Record<string, { status: EmailPruefstand; zusatz: string }>> = {
  smtp: { status: "bestätigt", zusatz: "vom Mail-Server bestätigt" },
  reply: { status: "bestätigt", zusatz: "Antwort von dieser Adresse erhalten" },
  catchall: { status: "wahrscheinlich", zusatz: "Mail-Server nimmt jede Adresse an" },
  offen: { status: "ungeprüft", zusatz: "Prüfung beim Mail-Server nicht möglich" },
  abgelehnt: { status: "abgelehnt", zusatz: "vom Mail-Server abgelehnt" },
};
const RANG: Readonly<Record<EmailPruefstand, number>> = { "bestätigt": 3, wahrscheinlich: 2, "ungeprüft": 1, abgelehnt: 0 };

function pruefungVon(quelle: string | null | undefined): { status: EmailPruefstand; zusatz: string } | null {
  const m = /^(?:pattern|zuordnung):(.+)$/.exec(quelle ?? "");
  // Unbekannte Pruefstufe einer Ableitung: vorsichtig wie „offen“.
  return m ? (PRUEFUNG[m[1]!] ?? PRUEFUNG["offen"]!) : null;
}

/** Pruefstand einer gespeicherten Adresse aus der Quelle ihrer letzten Beobachtung. */
export function emailPruefstand(quelle: string | null | undefined): EmailPruefstand {
  return pruefungVon(quelle)?.status ?? "bestätigt";
}

/** Quelle einer Beobachtung in Worten. */
export function quellenGruppe(quelle: string | null | undefined): string | null {
  if (!quelle) return null;
  if (quelle.startsWith("apify:") || quelle.startsWith("linkedin")) return "LinkedIn";
  if (quelle.startsWith("search") || quelle.startsWith("valueserp:")) return "Websuche";
  if (quelle === "agent:datenschutz") return "Datenschutzerklärung";
  if (quelle === "agent:person_recherche") return "gezielte Recherche";
  if (quelle.startsWith("agent:linkedin")) return "Websuche";
  if (quelle.startsWith("agent:")) return "Firmenwebsite";
  if (quelle.startsWith("pattern:")) return "abgeleitet (E-Mail-Muster)";
  if (quelle.startsWith("zuordnung:")) return "Firmenadresse, der Person zugeordnet";
  if (quelle.startsWith("user:")) return "vom Nutzer angegeben";
  return null;
}

function kontaktQuelle(quelle: string | null | undefined, lastSeen: Zeit | undefined): string {
  const gruppe = quellenGruppe(quelle) ?? "Kontaktdaten";
  const pruefung = pruefungVon(quelle);
  const tag = datumDe(tagVon(lastSeen));
  return `${gruppe}${pruefung ? `, ${pruefung.zusatz}` : ""}${tag ? `, Stand ${tag}` : ""}`;
}

// ── Abbildung: rohe Zeilen → FirmenDaten ─────────────────────────────────────

export interface BildeOptionen {
  bisStufe: FeldStufe;
  /** Stichtag JJJJ-MM-TT fuer Alter und „Stand“; Standard heute (Deutschland). */
  heute?: string;
  /** Jetzt, fuer die Frage, ob ein offener Lauf noch als „laeuft“ zaehlt. */
  jetzt?: Date;
  /** Woher die moeglichen Ansprechpartner kommen; Standard: Personen des Registerblatts. */
  personenAus?: PersonenQuelle;
  /**
   * Fehlt die Rolle in einem frischen Registerabruf (aelterer Stand), darf er eigens neu geholt
   * werden. Standard nein: Dann gilt die Rolle als unbekannt, bis der Abruf regulaer faellig ist.
   */
  rolleNachholen?: boolean;
}

function gruppiere<T extends { companyId: string }>(zeilen: T[] | undefined): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const z of zeilen ?? []) {
    const l = m.get(z.companyId);
    if (l) l.push(z);
    else m.set(z.companyId, [z]);
  }
  return m;
}

function einzeln<T extends { companyId: string }>(zeilen: T[] | undefined): Map<string, T> {
  const m = new Map<string, T>();
  for (const z of zeilen ?? []) if (!m.has(z.companyId)) m.set(z.companyId, z);
  return m;
}

interface PersonIntern extends NamensTraeger {
  name: string;
  schluessel: string;
  hauptNach: string;
  geburtsjahr: number | null;
  bestelltAm: string | null;
  bestelltSpaetestens: string | null;
  bestelltAmt: RollenArt | null;
  rolle: string | null;
  personId?: string;
}

const H_KEIN_REGISTER = "Firma ohne Registereintrag.";
const H_LISTEN_AUS = "Für die Organisation ist die Auswertung von Gesellschafterlisten abgeschaltet.";
const H_KONTAKTE_AUS = "Für die Organisation ist die Kontaktrecherche abgeschaltet.";
const H_LISTE_NUR_HRB = "Gesellschafterlisten gibt es nur für deutsche Firmen im Handelsregister Abteilung B.";
const H_ABSCHLUSS_NUR_DE = "Jahresabschlüsse liegen nur für deutsche Registerfirmen vor.";

const FELDER_LISTE_FIRMA = ["firma.gesellschafter", "firma.gesellschafterlisteSicher"];
const FELDER_LISTE_PERSON = ["person.istGesellschafter", "person.anteilProzent", "person.beherrschend", "person.mittelbarBeteiligt", "person.anteilMittelbarProzent", "person.beteiligt", "person.anteilGesamtProzent"];
const FELDER_FINANZEN = [
  "finanzen.geschaeftsjahr",
  "finanzen.umsatz",
  "finanzen.jahresergebnis",
  "finanzen.ergebnisPositivJahre",
  "finanzen.bilanzsumme",
  "finanzen.eigenkapital",
  "finanzen.eigenkapitalquote",
  "finanzen.liquideMittel",
  "finanzen.rueckstellungen",
  "finanzen.pensionsrueckstellungen",
  "finanzen.mitarbeiter",
];
const FELDER_KONTAKT = ["kontakt.email", "kontakt.emailStatus", "kontakt.linkedin", "kontakt.linkedinSicher", "kontakt.telefon"];

function alle(ziel: FeldWerte, felder: string[], wert: FeldWert): void {
  for (const f of felder) ziel[f] = { ...wert };
}

/**
 * Rohe Zeilen zu FirmenDaten. Fuer jede Firma aus `companyIds` entsteht ein Eintrag, auch
 * wenn sie in den Stammdaten fehlt (dann Name null und Stufe 0 „fehlt“).
 */
export function bildeFirmenDaten(companyIds: string[], roh: Rohdaten, opts: BildeOptionen): Map<string, FirmenDaten> {
  const heute = teile(opts.heute) ? opts.heute!.slice(0, 10) : heuteBerlin();
  const heuteJahr = Number(heute.slice(0, 4));
  const jetzt = opts.jetzt ?? new Date();
  const s = opts.bisStufe;
  const standHeute = datumDe(heute)!;

  const stamm = einzeln(roh.stamm);
  const register = einzeln(roh.register);
  const personen = gruppiere(roh.personen);
  const rollen = gruppiere(roh.rollen);
  const veraltet = einzeln(roh.veraltet);
  const listenStand = einzeln(roh.listenStand);
  const beteiligungen = gruppiere(roh.beteiligungen);
  const listenVerlauf = gruppiere(roh.listenVerlauf ?? roh.beteiligungen);
  // Ketten ueber Firmen-Gesellschafter: Stand und Zeilen aller geladenen Listen (Zielfirmen und Holdings).
  const kettenStand = einzeln([...(roh.listenStand ?? []), ...(roh.kettenStand ?? [])]);
  const kettenZeilen = gruppiere([...(roh.beteiligungen ?? []), ...(roh.kettenBeteiligungen ?? [])]);
  const besuche = gruppiere(roh.besuche);
  const kontaktFirmen = einzeln(roh.kontaktFirmen);
  const kontaktPersonen = gruppiere(roh.kontaktPersonen);
  const kontaktAlle = gruppiere(roh.kontaktAlle);
  const firmenTelefon = gruppiere(roh.firmenTelefon);
  const websites = einzeln(roh.websites);
  const websiteUrteile = einzeln(roh.websiteUrteile);
  const profilUrls = einzeln(roh.profilUrls);
  const fortschritt = new Map((roh.fortschritt ?? []).map((f) => [`${f.companyId}|${f.producer}`, f]));
  const frische = new Map((roh.frische ?? []).map((f) => [`${f.companyId}|${f.stage}`, f]));
  const fakten = new Map<string, KontaktFaktZeile[]>();
  for (const f of roh.kontaktFakten ?? []) fakten.set(f.personId, [...(fakten.get(f.personId) ?? []), f]);
  const pruefungen = new Map((roh.profilPruefungen ?? []).map((p) => [`${p.personId}|${p.companyId ?? ""}`, p]));
  const mitListen = roh.funktionen?.["verflechtungen"] !== false;
  const mitKontakten = roh.funktionen?.["kontakte"] !== false;

  const laeuft = (companyId: string, producer: string): boolean => {
    const f = fortschritt.get(`${companyId}|${producer}`);
    const offen = zeit(f?.offenAt);
    if (offen === null || jetzt.getTime() - offen > LAEUFT_HOECHSTENS_TAGE * TAG_MS) return false;
    return offen >= Math.max(zeit(f?.fertigAt) ?? 0, zeit(f?.fehlerAt) ?? 0);
  };
  /** Der Producer ist fuer die Firma schon einmal bis zum Ende gelaufen. */
  const gelaufen = (companyId: string, producer: string): boolean =>
    zeit(fortschritt.get(`${companyId}|${producer}`)?.fertigAt) !== null || frische.has(`${companyId}|${producer}`);

  const out = new Map<string, FirmenDaten>();
  for (const companyId of [...new Set(companyIds)]) {
    const st = stamm.get(companyId);
    const werte: FeldWerte = {};
    const stand: Record<FeldStufe, QuellenStand> = { 0: st ? "da" : "fehlt", 1: "fehlt", 2: "fehlt", 3: "fehlt", 4: "fehlt" };
    /** Holdings der Kette ohne gelesene Liste (fuer alle Personen der Firma dieselben). */
    const ketteOffen = new Map<string, string>();
    const land = (st?.country ?? (/^(AT|CH|UK|NO|FI)_/.exec(companyId)?.[1] ?? "DE")).toUpperCase();
    const registerart = (st?.registerType ?? "").trim();
    const istWeb = registerart.toUpperCase() === "WEB" || companyId.startsWith("WEB_");
    const regName = registerName(land, registerart);
    const q0 = `${regName}, Stand ${standHeute}`;
    const sc = s >= 1 ? register.get(companyId) : undefined;
    const abrufTag = tagVon(sc?.updatedAt);
    const q1 = sc ? `${regName}${abrufTag ? `, Abruf vom ${datumDe(abrufTag)}` : ""}` : q0;
    const name = st?.name ?? null;

    // ── Stufe 0: Stammdaten ──
    let rechtsform: string | null = null;
    if (st) {
      const amtlich = land !== "DE" ? rechtsformAusAmtlich(st.legalForm, st.name) : null;
      const ausName = rechtsformAusRegisternamen(st.name);
      if (amtlich) {
        rechtsform = amtlich;
        werte["firma.rechtsform"] = fw(amtlich, q0);
      } else if (ausName) {
        rechtsform = ausName;
        werte["firma.rechtsform"] = fw(ausName, `Registername (${q0})`);
      } else {
        // Der Name nennt keine Rechtsform: der Registerabruf (Stufe 1) nennt sie, wenn er geladen ist.
        rechtsform = rechtsformAusAmtlich(sc?.legalForm ?? st.legalForm, st.name);
        werte["firma.rechtsform"] = rechtsform ? fw(rechtsform, sc?.legalForm ? q1 : q0) : fw(null, q0, { hinweis: "Die Rechtsform steht nicht im Registernamen." });
      }

      werte["firma.registerart"] = registerart ? fw(registerart, q0) : fw(null, q0, { hinweis: "In den Stammdaten steht keine Registerart." });

      const status = (st.registerStatus ?? "ACTIVE").toUpperCase();
      const insolvenz = (st.insolvencyStatus ?? "NONE").toUpperCase();
      const insolvenzHinweis =
        insolvenz === "EROEFFNET" ? `Insolvenzverfahren eröffnet${datumDe(tagVon(st.insolvencyAt)) ? ` (${datumDe(tagVon(st.insolvencyAt))})` : ""}.`
        : insolvenz === "SICHERUNG" ? "Im Insolvenzverfahren sind Sicherungsmaßnahmen angeordnet."
        : insolvenz === "ABGEWIESEN" ? "Insolvenzantrag mangels Masse abgewiesen."
        : null;
      if (status === "CLOSED") {
        const seit = datumDe(tagVon(st.closedAt));
        werte["firma.aktiv"] = fw(false, q0, { hinweis: `Im Register gelöscht${seit ? ` (erfasst am ${seit})` : ""}.` });
      } else if (status === "LOESCHUNG_ANGEKUENDIGT") {
        werte["firma.aktiv"] = fw(false, q0, { hinweis: "Das Register hat die Löschung angekündigt." });
      } else if (LIQUIDATION_RE.test(st.name)) {
        werte["firma.aktiv"] = fw(false, `Registername (${q0})`, { hinweis: "Der Registername trägt den Zusatz für Liquidation." });
      } else {
        werte["firma.aktiv"] = fw(true, q0, { hinweis: insolvenzHinweis });
      }

      werte["firma.land"] = fw(land, q0);
      const bundesland = (st.state ?? "").trim();
      werte["firma.bundesland"] = bundesland ? fw(bundesland, q0) : fw(null, q0, { hinweis: "In den Stammdaten steht kein Bundesland." });
      const ort = (st.location ?? "").trim();
      werte["firma.ort"] = ort ? fw(ort, q0) : fw(null, q0, { hinweis: "In den Stammdaten steht kein Ort." });
      const plz = (st.zipCode ?? "").trim();
      const plzRegister = (sc?.zipCode ?? "").trim();
      werte["firma.plz"] = plz ? fw(plz, q0) : plzRegister ? fw(plzRegister, q1) : fw(null, q0, { hinweis: "Die Postleitzahl steht nicht in den Stammdaten; sie kommt mit dem Registerabruf." });
    }

    // ── Stufe 1: Registerabruf ──
    const leute: PersonIntern[] = [];
    const kandidaten: PersonKandidat[] = [];
    const ausKontakten: PersonKandidat[] = [];
    if (s >= 1) {
      stand[1] = istWeb ? "nicht_moeglich" : sc ? "da" : laeuft(companyId, "structured-content") ? "laeuft" : "fehlt";
      const v = veraltet.get(companyId);
      const veraltetHinweis =
        sc && v && (zeit(v.seit) ?? 0) > (zeit(sc.updatedAt) ?? 0)
          ? `Das Registerblatt wurde nach diesem Abruf geändert${datumDe(tagVon(v.seit)) ? ` (${datumDe(tagVon(v.seit))})` : ""}; der Abruf ist nicht mehr aktuell.`
          : null;

      // Gruendung: genaues Datum aus den Stammdaten, sonst das Jahr aus dem Registerabruf.
      const gruendung = tagVon(st?.incorporatedAt);
      const gruendungsjahr = zahl(sc?.foundingYear);
      if (gruendung && Number(gruendung.slice(0, 4)) >= 1500 && gruendung <= heute) {
        werte["firma.gruendungsjahr"] = fw(Number(gruendung.slice(0, 4)), q0);
        werte["firma.alterJahre"] = fw(volleJahre(gruendung, heute), q0);
      } else if (gruendungsjahr !== null && gruendungsjahr >= 1500 && gruendungsjahr <= heuteJahr) {
        werte["firma.gruendungsjahr"] = fw(gruendungsjahr, q1, { hinweis: veraltetHinweis });
        werte["firma.alterJahre"] = fw(heuteJahr - gruendungsjahr, q1, { hinweis: hinweise("Nur das Gründungsjahr ist bekannt; je nach Gründungstag ein Jahr weniger.", veraltetHinweis) });
      } else if (istWeb) {
        alle(werte, ["firma.gruendungsjahr", "firma.alterJahre"], fw(null, q0, { hinweis: H_KEIN_REGISTER }));
      } else if (sc) {
        alle(werte, ["firma.gruendungsjahr", "firma.alterJahre"], fw(null, q1, { hinweis: "Der Registerabruf nennt kein Gründungsdatum." }));
      }

      if (istWeb) {
        alle(werte, ["firma.stammkapital", "firma.geschaeftsfuehrer"], fw(null, q0, { hinweis: H_KEIN_REGISTER }));
      } else if (sc) {
        const kapital = zahl(sc.shareCapital);
        if (kapital === null) werte["firma.stammkapital"] = fw(null, q1, { hinweis: hinweise("Der Registerabruf nennt kein Kapital.", veraltetHinweis) });
        else if (!["DE", "AT", "FI"].includes(land)) werte["firma.stammkapital"] = fw(null, q1, { hinweis: "Das Register führt das Kapital in Landeswährung, nicht in Euro." });
        else werte["firma.stammkapital"] = fw(kapital, q1, { hinweis: veraltetHinweis });

        // Personen des Registerblatts; dieselbe Person nur einmal.
        const gesehen = new Map<string, PersonIntern>();
        for (const m of personen.get(companyId) ?? []) {
          if (istKeinePerson(m)) continue;
          const t = namensTeile(m.firstName, m.lastName);
          if (t.length === 0) continue;
          const geburtRoh = teile(m.birthDay) ? m.birthDay!.slice(0, 10) : null;
          // 1970-01-01 schreibt der Registerabruf, wenn der Auszug kein Geburtsdatum nennt.
          const geburt = geburtRoh === GEBURT_PLATZHALTER ? null : geburtRoh;
          const schluessel = `${t.join(" ")}|${geburt ?? ""}`;
          const tag = (v: string | null | undefined): string | null => (teile(v) ? v!.slice(0, 10) : null);
          const da = gesehen.get(schluessel);
          if (da) {
            da.bestelltAm = da.bestelltAm ?? tag(m.bestelltAm);
            da.bestelltSpaetestens = da.bestelltSpaetestens ?? tag(m.bestelltSpaetestens);
            da.bestelltAmt = da.bestelltAmt ?? (istRollenArt(m.bestelltAmt) ? m.bestelltAmt : null);
            da.rolle = rollenVerbinden(da.rolle, m.rolle);
            continue;
          }
          gesehen.set(schluessel, {
            name: `${m.firstName ?? ""} ${m.lastName ?? ""}`.replace(/\s+/g, " ").trim(),
            teile: t,
            schluessel: t.join(" "),
            hauptNach: laengstes(namensTeile("", m.lastName)) || laengstes(t),
            geburtsdatum: geburt,
            geburtsjahr: geburt ? Number(geburt.slice(0, 4)) : zahl(m.birthYear),
            bestelltAm: tag(m.bestelltAm),
            bestelltSpaetestens: tag(m.bestelltSpaetestens),
            bestelltAmt: istRollenArt(m.bestelltAmt) ? m.bestelltAmt : null,
            rolle: rollenVerbinden(m.rolle, null),
          });
        }
        leute.push(...gesehen.values());

        // Kennung der Person in den Stammdaten (Rolle GESCHAEFTSFUEHRER, vom Persist gespiegelt).
        const gf = (rollen.get(companyId) ?? []).filter((r) => r.rolle === "GESCHAEFTSFUEHRER");
        for (const p of leute) {
          const treffer = gf.map((r) => ({ r, wie: passt(p, { teile: namensTeile(r.vorname, r.nachname), geburtsdatum: teile(r.geburtsdatum) ? r.geburtsdatum!.slice(0, 10) : null }) })).filter((x) => x.wie !== "nein");
          const sicher = treffer.filter((x) => x.wie === "sicher");
          const wahl = sicher.length === 1 ? sicher[0]! : sicher.length === 0 && treffer.length === 1 ? treffer[0]! : null;
          if (!wahl) continue;
          p.personId = wahl.r.personId;
          // Fehlt das Geburtsdatum im Registerabruf, steht es oft an der Person (aus der Gesellschafterliste).
          if (!p.geburtsdatum && !p.geburtsjahr && teile(wahl.r.geburtsdatum)) {
            p.geburtsdatum = wahl.r.geburtsdatum!.slice(0, 10);
            p.geburtsjahr = Number(p.geburtsdatum.slice(0, 4));
          }
        }

        // Rolle je Person: aus dem strukturierten Registerinhalt, ersatzweise das laufende Amt laut
        // chronologischem Abdruck. Aeltere Abrufe haben die Rolle nicht gespeichert.
        const art = (p: PersonIntern): RollenArt | null => rollenArtAus(p.rolle) ?? p.bestelltAmt;
        const rolleFehlt = leute.length > 0 && leute.every((p) => art(p) === null);
        const scAlter = zeit(sc.updatedAt) === null ? null : (jetzt.getTime() - zeit(sc.updatedAt)!) / TAG_MS;
        const angefordertVor = zeit(sc.rolleAngefordertAm) === null ? null : (jetzt.getTime() - zeit(sc.rolleAngefordertAm)!) / TAG_MS;
        let rolleHinweis = "Das Register nennt zu dieser Person keine Rolle.";
        if (rolleFehlt) {
          if (scAlter !== null && scAlter >= ROLLE_REGULAER_TAGE) {
            // Der Abruf ist ohnehin faellig: Der naechste holt die Rolle mit.
            stand[1] = laeuft(companyId, "structured-content") ? "laeuft" : "fehlt";
            rolleHinweis = "Der gespeicherte Registerabruf enthält die Rolle noch nicht; er wird neu geholt.";
          } else if (opts.rolleNachholen && (angefordertVor === null || angefordertVor >= ROLLE_REGULAER_TAGE)) {
            stand[1] = laeuft(companyId, "structured-content") ? "laeuft" : "fehlt";
            rolleHinweis = "Der gespeicherte Registerabruf enthält die Rolle noch nicht; er wird neu geholt.";
          } else if (angefordertVor !== null && angefordertVor < ROLLE_REGULAER_TAGE && laeuft(companyId, "structured-content")) {
            stand[1] = "laeuft";
          } else if (angefordertVor !== null && angefordertVor < ROLLE_REGULAER_TAGE && !(zeit(sc.updatedAt) !== null && zeit(sc.rolleAngefordertAm) !== null && zeit(sc.updatedAt)! >= zeit(sc.rolleAngefordertAm)!)) {
            // Angefordert, aber der Registerinhalt ist aelter als die Anforderung: Der Abruf hat
            // nichts geliefert (am Portal gescheitert, nie gelaufen). Vorher stand hier 30 Tage
            // lang "wurde neu geholt und nennt keine Rolle" (Pruefung 2026-12-15). Nach der
            // Wartezeit gilt das Registerblatt wieder als offen und laesst sich erneut holen.
            if (opts.rolleNachholen && angefordertVor * TAG_MS >= ROLLE_ANKUNFT_MINUTEN * 60_000) {
              stand[1] = "fehlt";
              rolleHinweis = "Der neu angeforderte Registerabruf ist nicht angekommen; er wird erneut geholt.";
            } else rolleHinweis = "Der Registerabruf ist neu angefordert und noch nicht angekommen.";
          } else {
            rolleHinweis = angefordertVor !== null && angefordertVor < ROLLE_REGULAER_TAGE
              ? "Der Registerabruf wurde neu geholt und nennt zu den Personen keine Rolle."
              : "Der gespeicherte Registerabruf enthält die Rolle noch nicht; sie kommt mit dem nächsten regulären Abruf.";
          }
        }
        const organe = leute.filter((p) => art(p) === "organ").length;
        werte["firma.geschaeftsfuehrer"] =
          leute.length === 0
            ? fw(null, q1, { hinweis: hinweise(land === "FI" ? "Das Register nennt keine Personen." : "Der Registerabruf enthält keine Personen.", veraltetHinweis) })
            : leute.every((p) => art(p) !== null)
              ? fw(organe, q1, { hinweis: veraltetHinweis })
              : fw(null, q1, { hinweis: hinweise(`Im Registerblatt ${leute.length === 1 ? "steht eine natürliche Person" : `stehen ${leute.length} natürliche Personen`}; ${rolleFehlt ? rolleHinweis.charAt(0).toLowerCase() + rolleHinweis.slice(1) : "nicht zu jeder ist die Rolle bekannt."}`, veraltetHinweis) });

        for (const p of leute) {
          const w: FeldWerte = {};
          const a = art(p);
          const ausAbdruck = a !== null && rollenArtAus(p.rolle) === null;
          w["person.rolle"] = p.rolle ? fw(p.rolle, q1, { hinweis: veraltetHinweis }) : fw(null, q1, { hinweis: ausAbdruck ? "Der Registerabruf nennt die Rolle nicht; das Amt ist aus dem chronologischen Abdruck bekannt." : rolleHinweis });
          w["person.istOrgan"] = a === null ? fw(null, q1, { hinweis: rolleHinweis }) : fw(a === "organ", ausAbdruck ? `Chronologischer Abdruck (${regName})` : q1, { hinweis: a === "organ" ? null : a === "prokura" ? "Die Person ist Prokurist, nicht Mitglied der Geschäftsleitung." : "Die Person steht mit einer anderen Rolle im Register." });
          const jahr = p.geburtsjahr;
          const plausibel = jahr !== null && jahr >= 1900 && jahr <= heuteJahr - 14;
          if (!plausibel) {
            alle(w, ["person.geburtsjahr", "person.alter"], fw(null, q1, { hinweis: jahr === null ? "Im Register steht kein Geburtsdatum." : "Das Geburtsdatum im Register ist nicht plausibel." }));
          } else {
            w["person.geburtsjahr"] = fw(jahr, q1, { hinweis: veraltetHinweis });
            w["person.alter"] = p.geburtsdatum
              ? fw(volleJahre(p.geburtsdatum, heute), q1, { hinweis: veraltetHinweis })
              : fw(heuteJahr - jahr!, q1, { hinweis: hinweise("Nur das Geburtsjahr ist bekannt; das Alter kann ein Jahr niedriger sein.", veraltetHinweis) });
          }
          kandidaten.push({ ...(p.personId ? { personId: p.personId } : {}), name: p.name, werte: w });
        }
      }
    }

    // ── Stufe 2: Gesellschafterliste und chronologischer Abdruck ──
    if (s >= 2) {
      const check = listenStand.get(companyId);
      const ergebnis = (check?.ergebnis ?? "").toUpperCase();
      const listeMoeglich = st ? land === "DE" && /^HRB$/i.test(registerart) : true;
      const besuchOffen = (besuche.get(companyId) ?? []).some((b) => jetzt.getTime() - (zeit(b.aktualisiertAt) ?? 0) <= LAEUFT_HOECHSTENS_TAGE * TAG_MS);
      const listeDa = ["LISTE", "KEINE", "UNSICHER"].includes(ergebnis);
      stand[2] = !mitListen ? "nicht_moeglich" : listeDa ? "da" : !listeMoeglich ? "nicht_moeglich" : laeuft(companyId, "structured-content") || besuchOffen ? "laeuft" : "fehlt";

      // Jahre in der Rolle: Tag der Eintragung, mit der die Person bestellt wurde. Steht nur fest,
      // seit wann sie im Amt genannt ist, gilt die Dauer als Untergrenze („mindestens“).
      const abdruckGelesen = zeit(sc?.abdruckGelesenAm) !== null || leute.some((p) => p.bestelltAm || p.bestelltSpaetestens);
      leute.forEach((p, i) => {
        const w = kandidaten[i]!.werte;
        // Beginn der Organstellung in DIESER Gesellschaft; ein Datum aus einem anderen Amt zaehlt nicht.
        const beginn = p.bestelltAm ?? p.bestelltSpaetestens;
        const alsOrgan = (rollenArtAus(p.rolle) ?? p.bestelltAmt) === "organ" && !amtWiderspricht(rollenArtAus(p.rolle), p.bestelltAmt);
        kandidaten[i]!.seit = { geschaeftsfuehrer: beginn && beginn <= heute && alsOrgan ? { datum: beginn, mindestens: !p.bestelltAm, quelle: "chronologischer Abdruck des Handelsregisters" } : null, gesellschafter: null };
        const jahre = p.bestelltAm ? volleJahre(p.bestelltAm, heute) : null;
        const mindestens = !p.bestelltAm && p.bestelltSpaetestens ? volleJahre(p.bestelltSpaetestens, heute) : null;
        // Ein Datum aus einem anderen Amt (Prokura statt Geschaeftsfuehrung) sagt nichts ueber die heutige Rolle.
        if ((p.bestelltAm || p.bestelltSpaetestens) && amtWiderspricht(rollenArtAus(p.rolle), p.bestelltAmt))
          w["person.rolleSeitJahre"] = fw(null, `Chronologischer Abdruck (${regName})`, { hinweis: "Das Datum im chronologischen Abdruck gehört zu einem anderen Amt der Person." });
        else if (p.bestelltAm && jahre !== null) w["person.rolleSeitJahre"] = fw(jahre, `Chronologischer Abdruck (${regName}), Eintragung vom ${datumDe(p.bestelltAm)}`);
        else if (p.bestelltSpaetestens && mindestens !== null)
          w["person.rolleSeitJahre"] = fw(mindestens, `Chronologischer Abdruck (${regName}), im Amt genannt seit der Eintragung vom ${datumDe(p.bestelltSpaetestens)}`, {
            grenze: "mindestens",
            hinweis: "Belegt ist, seit wann die Person im Amt genannt wird; die Bestellung kann früher liegen.",
          });
        else if (abdruckGelesen) w["person.rolleSeitJahre"] = fw(null, `Chronologischer Abdruck (${regName})`, { hinweis: "Der chronologische Abdruck nennt zu dieser Person kein Bestelldatum." });
      });

      const listenFelderNull = (hinweis: string, quelle?: string): void => {
        alle(werte, FELDER_LISTE_FIRMA, fw(null, quelle, { hinweis }));
        for (const k of kandidaten) alle(k.werte, FELDER_LISTE_PERSON, fw(null, quelle, { hinweis }));
      };
      const listeTag = datumDe(check?.listeDatum ?? null);
      const qListe = `Gesellschafterliste${listeTag ? ` vom ${listeTag}` : ""}`;
      const zeilen = beteiligungen.get(companyId) ?? [];
      if (!mitListen) listenFelderNull(H_LISTEN_AUS);
      else if (ergebnis === "LISTE" && zeilen.length === 0) {
        // Stand sagt „Liste gelesen“, die Zeilen fehlen: nichts behaupten, auch kein „nicht beteiligt“.
        listenFelderNull("Zur Gesellschafterliste sind keine Gesellschafter gespeichert.", qListe);
      } else if (ergebnis === "LISTE") {
        // Ein Gesellschafter = eine Person oder Firma, auch wenn die Liste ihn in mehreren Zeilen fuehrt.
        const schluesselVon = (z: BeteiligungZeile): string => z.personId ?? z.gesellschafterCompanyId ?? `${z.typ}:${falten(z.personName ?? z.gesellschafterFirmaText ?? "")}`;
        const halter = new Set(zeilen.map(schluesselVon));
        const firmenHalter = new Set(zeilen.filter((z) => z.typ !== "PERSON").map(schluesselVon)).size;
        werte["firma.gesellschafterlisteSicher"] = fw(true, qListe);
        werte["firma.gesellschafter"] = fw(halter.size, qListe);

        // Anteil in Prozent: aus der Liste, sonst aus Nennbetrag und Stammkapital gerechnet.
        const nennbetraege = zeilen.map((z) => zahl(z.nennbetragEur));
        const basis = zahl(check?.stammkapitalEur) ?? (zeilen.length > 0 && nennbetraege.every((n) => n !== null) ? nennbetraege.reduce((a: number, b) => a + (b as number), 0) : null);
        const anteil = (z: BeteiligungZeile): { prozent: number; gerechnet: boolean } | null => {
          const p = zahl(z.prozent);
          if (p !== null) return { prozent: p, gerechnet: false };
          const n = zahl(z.nennbetragEur);
          return n !== null && basis !== null && basis > 0 ? { prozent: (n / basis) * 100, gerechnet: true } : null;
        };

        leute.forEach((p, i) => {
          const w = kandidaten[i]!.werte;
          const sicher: BeteiligungZeile[] = [];
          /** Vieles deutet auf diese Person, Name oder Geburtsdatum weicht ab (B34, PM-2026-0080). */
          const aehnlich: Array<{ z: BeteiligungZeile; was: Widerspruch }> = [];
          let moeglich = 0;
          // Ist diese Zeile einer Liste die Person? Kennung aus den Stammdaten, sonst Name plus Geburtsdatum.
          const traeger = (z: BeteiligungZeile): NamensTraeger => ({
            teile: z.nachname ? namensTeile(z.vorname, z.nachname) : namensTeile(z.personName),
            geburtsdatum: (teile(z.geburtsdatum) ? z.geburtsdatum! : teile(z.personGeburtsdatum) ? z.personGeburtsdatum! : "").slice(0, 10) || null,
          });
          const zeileIst = (z: BeteiligungZeile): "sicher" | "moeglich" | "nein" => (p.personId && z.personId === p.personId ? "sicher" : passt(p, traeger(z)));
          for (const z of zeilen) {
            if (z.typ !== "PERSON") continue;
            const wie = zeileIst(z);
            if (wie === "sicher") sicher.push(z);
            else if (wie === "moeglich") moeglich++;
            else {
              const was = personenWiderspruch(p, traeger(z));
              if (was) aehnlich.push({ z, was });
            }
          }
          const nameDer = (z: BeteiligungZeile): string => (z.personName ?? `${z.vorname ?? ""} ${z.nachname ?? ""}`).replace(/\s+/g, " ").trim();
          /** Was auffiel, in einem Satz; AVA fuehrt nicht zusammen, ein Mensch prueft es. */
          const widerspruchText = (z: BeteiligungZeile, was: Widerspruch, wo: string): string =>
            was === "geburtsdatum"
              ? `${wo} führt „${nameDer(z)}“ mit einem anderen Geburtsdatum als das Registerblatt. Vermutlich dieselbe Person, bitte am Dokument prüfen.`
              : `${wo} führt „${nameDer(z)}“, das Registerblatt „${p.name}“, mit demselben Geburtsdatum. Vermutlich dieselbe Person${was === "nachname" ? " mit geändertem Nachnamen" : " in anderer Schreibweise"}, bitte am Dokument prüfen.`;
          let ketteAehnlich: { z: BeteiligungZeile; was: Widerspruch } | null = null;
          // Mittelbare Beteiligung ueber Firmen-Gesellschafter (Holding), siehe mittelbar.ts.
          const mittel =
            firmenHalter > 0
              ? mittelbareBeteiligung({
                  companyId,
                  zeilenVon: (id) => kettenZeilen.get(id) ?? [],
                  standVon: (id) => kettenStand.get(id),
                  istPerson: (z) => {
                    const wie = zeileIst(z as BeteiligungZeile);
                    const was = wie === "nein" ? personenWiderspruch(p, traeger(z as BeteiligungZeile)) : null;
                    if (!was) return wie;
                    ketteAehnlich = { z: z as BeteiligungZeile, was };
                    return "moeglich"; // nicht entscheidbar, nie "nicht beteiligt"
                  },
                })
              : { beteiligt: false as boolean | null, anteilProzent: 0 as number | null, ueber: [] as string[], offen: [] as string[], offenFirmen: [] as Array<{ companyId: string; name: string }>, moeglich: false };
          for (const f of mittel.offenFirmen ?? []) ketteOffen.set(f.companyId, f.name);
          const qKette = "Gesellschafterlisten der beteiligten Firmen";
          const liste = (namen: string[]): string => (namen.length <= 3 ? namen.join(", ") : `${namen.slice(0, 3).join(", ")} und ${namen.length - 3} weitere`);
          const mittelHinweis =
            mittel.beteiligt === true
              ? `Mittelbar beteiligt über ${liste(mittel.ueber)}${mittel.anteilProzent === null ? "; die Quote lässt sich nicht durchrechnen" : ""}${mittel.offen.length > 0 ? `. Nicht geprüft: ${liste(mittel.offen)}` : ""}.`
              : mittel.beteiligt === null
                ? mittel.moeglich && ketteAehnlich !== null
                  ? widerspruchText((ketteAehnlich as { z: BeteiligungZeile }).z, (ketteAehnlich as { was: Widerspruch }).was, "Die Gesellschafterliste einer beteiligten Firma")
                  : mittel.moeglich
                  ? "In der Liste einer beteiligten Firma steht jemand gleichen Namens, ein Geburtsdatum zum Abgleich fehlt."
                  : `Mittelbare Beteiligung noch nicht geprüft: Die Gesellschafterliste von ${liste(mittel.offen)} ist nicht gelesen.`
                : firmenHalter > 0
                  ? "Auch über die beteiligten Firmen nicht beteiligt."
                  : null;
          w["person.mittelbarBeteiligt"] = fw(mittel.beteiligt, firmenHalter > 0 ? qKette : qListe, { hinweis: mittelHinweis });
          w["person.anteilMittelbarProzent"] = fw(mittel.beteiligt === true || mittel.beteiligt === false ? mittel.anteilProzent : null, firmenHalter > 0 ? qKette : qListe, { hinweis: mittelHinweis });
          /** Unmittelbar oder mittelbar beteiligt, mit Gesamtquote (wird unten je Fall gesetzt). */
          const gesamt = (direkt: boolean | null, direktProzent: number | null): void => {
            const beteiligt = direkt === true || mittel.beteiligt === true ? true : direkt === false && mittel.beteiligt === false ? false : null;
            const summe =
              beteiligt === false
                ? 0
                : direktProzent !== null && mittel.anteilProzent !== null && mittel.beteiligt !== null && direkt !== null
                  ? Math.round((direktProzent + mittel.anteilProzent) * 100) / 100
                  : null;
            const q = mittel.beteiligt === true ? `${qListe} und ${qKette}` : qListe;
            w["person.beteiligt"] = fw(beteiligt, q, { hinweis: mittelHinweis });
            w["person.anteilGesamtProzent"] = fw(summe, q, { hinweis: mittelHinweis });
          };
          if (sicher.length > 0) {
            // Dauer der unmittelbaren Beteiligung ueber alle gelesenen Listen (lib/gesellschafter-seit.ts).
            kandidaten[i]!.seit!.gesellschafter = gesellschafterSeit(
              (v) => v.typ === "PERSON" && (zeileIst(v as BeteiligungZeile) === "sicher" || sicher.some((z) => gleicherGesellschafter(z, v))),
              listenVerlauf.get(companyId) ?? [],
              check?.listeDatum,
            );
            const lese = sicher.some((z) => z.unsicher) ? "Die Zeile der Liste trägt einen Lesehinweis; bitte am Dokument prüfen." : null;
            w["person.istGesellschafter"] = fw(true, qListe, { hinweis: lese });
            const anteile = sicher.map(anteil);
            if (anteile.every((a) => a !== null)) {
              const summe = Math.round(anteile.reduce((a, b) => a + b!.prozent, 0) * 100) / 100;
              const gerechnet = anteile.some((a) => a!.gerechnet) ? "Aus Nennbetrag und Stammkapital gerechnet." : null;
              w["person.anteilProzent"] = fw(summe, qListe, { hinweis: hinweise(gerechnet, lese) });
              w["person.beherrschend"] = fw(summe > 50, qListe, { hinweis: hinweise(gerechnet, lese) });
              gesamt(true, summe);
            } else {
              alle(w, ["person.anteilProzent", "person.beherrschend"], fw(null, qListe, { hinweis: "Die Liste nennt zu dieser Person weder Prozent noch einen umrechenbaren Nennbetrag." }));
              gesamt(true, null);
            }
          } else if (aehnlich.length > 0) {
            // Kein stilles "nicht beteiligt, 0 %": Die Zeile gehoert vermutlich zu dieser Person.
            const { z, was } = aehnlich[0]!;
            const anteile = aehnlich.filter((x) => nameDer(x.z) === nameDer(z)).map((x) => anteil(x.z)?.prozent ?? null);
            const prozent = anteile.every((x) => x !== null) ? Math.round(anteile.reduce((x: number, y) => x + (y as number), 0) * 100) / 100 : null;
            alle(w, FELDER_LISTE_PERSON, fw(null, qListe, { hinweis: `${widerspruchText(z, was, `Die ${qListe}`)}${prozent !== null ? ` Anteil laut Liste: ${prozent.toLocaleString("de-DE", { maximumFractionDigits: 2 })} %.` : ""}` }));
            kandidaten[i]!.abweichung = { was, registerName: p.name, listenName: nameDer(z), anteilProzent: prozent, ueberFirma: null };
          } else if (moeglich > 0) {
            alle(w, FELDER_LISTE_PERSON, fw(null, qListe, { hinweis: "Die Liste führt einen Gesellschafter gleichen Namens, ein Geburtsdatum zum Abgleich fehlt. Die Zuordnung ist nicht sicher." }));
          } else {
            // Die drei Felder unten meinen die UNMITTELBARE Beteiligung; die mittelbare steht in
            // person.mittelbarBeteiligt, beide zusammen in person.beteiligt.
            const firmen = firmenHalter > 0 ? `Nicht unmittelbar beteiligt. ${firmenHalter === 1 ? "Ein Gesellschafter ist eine Firma" : `${firmenHalter} Gesellschafter sind Firmen`}. ${mittelHinweis ?? ""}`.trim() : null;
            w["person.istGesellschafter"] = fw(false, qListe, { hinweis: firmen });
            w["person.anteilProzent"] = fw(0, qListe, { hinweis: firmen });
            w["person.beherrschend"] = fw(false, qListe, { hinweis: firmen });
            gesamt(false, 0);
            if (mittel.beteiligt === null && ketteAehnlich !== null) {
              const k = ketteAehnlich as { z: BeteiligungZeile; was: Widerspruch };
              kandidaten[i]!.abweichung = { was: k.was, registerName: p.name, listenName: nameDer(k.z), anteilProzent: null, ueberFirma: k.z.companyId };
            }
          }
        });
      } else if (ergebnis === "UNSICHER") {
        werte["firma.gesellschafterlisteSicher"] = fw(false, qListe, { hinweis: "Die Liste wurde nicht sicher gelesen (die Lesungen weichen voneinander ab oder die Summen stimmen nicht)." });
        werte["firma.gesellschafter"] = fw(null, qListe, { hinweis: "Die Gesellschafterliste wurde nicht sicher gelesen." });
        for (const k of kandidaten) alle(k.werte, FELDER_LISTE_PERSON, fw(null, qListe, { hinweis: "Die Gesellschafterliste wurde nicht sicher gelesen." }));
      } else if (ergebnis === "KEINE") {
        const geprueft = datumDe(tagVon(check?.geprueftAt));
        listenFelderNull("Beim letzten Abruf lag im Registerportal keine Gesellschafterliste.", `${regName}${geprueft ? `, geprüft am ${geprueft}` : ""}`);
      } else if (!listeMoeglich) {
        listenFelderNull(istWeb ? H_KEIN_REGISTER : H_LISTE_NUR_HRB, q0);
      }
    }

    // ── Stufe 3: Jahresabschluss ──
    if (s >= 3) {
      const jahre = [...(roh.abschluesse?.get(companyId) ?? [])].sort((a, b) => b.jahr - a.jahr);
      const j = jahre[0];
      if (j) {
        stand[3] = "da";
        Object.assign(werte, finanzWerte(j, jahre));
      } else if (istWeb || (st && land !== "DE")) {
        stand[3] = "nicht_moeglich";
        alle(werte, FELDER_FINANZEN, fw(null, undefined, { hinweis: istWeb ? H_KEIN_REGISTER : H_ABSCHLUSS_NUR_DE }));
      } else if (laeuft(companyId, "company-publication")) {
        stand[3] = "laeuft";
      } else if (gelaufen(companyId, "company-publication")) {
        const frei = ohneOffenlegung(rechtsform, name ?? "");
        stand[3] = frei ? "nicht_moeglich" : "da";
        alle(werte, FELDER_FINANZEN, fw(null, "Unternehmensregister", { hinweis: frei ? `Kein Abschluss veröffentlicht; für die Rechtsform ${rechtsform} besteht in der Regel keine Pflicht zur Offenlegung.` : "Im Unternehmensregister wurde kein Abschluss gefunden." }));
      }
    }

    // ── Stufe 4: Kontaktdaten und Website ──
    if (s >= 4) {
      const kf = kontaktFirmen.get(companyId);
      const web = websites.get(companyId);
      const urteil = websiteUrteile.get(companyId);
      const url = vollstaendigeAdresse(web?.url) ?? vollstaendigeAdresse(profilUrls.get(companyId)?.url);

      if (url) {
        const urteilTag = datumDe(tagVon(urteil?.judgedAt));
        const sicherheit = urteil?.confidence === "high" ? "hoch" : urteil?.confidence === "medium" ? "mittel" : urteil?.confidence === "low" ? "niedrig" : null;
        const quelle = urteil && urteil.matchIndex != null ? `Website-Suche, Urteil${urteilTag ? ` vom ${urteilTag}` : ""}${sicherheit ? ` (Sicherheit ${sicherheit})` : ""}` : web?.url ? `Website der Firma${datumDe(tagVon(web.updatedAt)) ? `, Stand ${datumDe(tagVon(web.updatedAt))}` : ""}` : "Firmenprofil";
        werte["firma.website"] = fw(true, quelle, { url, hinweis: urteil?.matchIndex != null && sicherheit === "niedrig" ? "Das Urteil nennt nur eine niedrige Sicherheit." : null });
      } else if (urteil || web || gelaufen(companyId, "website")) {
        werte["firma.website"] = fw(false, `Website-Suche${datumDe(tagVon(urteil?.judgedAt)) ? `, Urteil vom ${datumDe(tagVon(urteil?.judgedAt))}` : ""}`, {
          hinweis: urteil && (urteil.candidatesConsidered ?? 0) === 0 ? "Die Suche fand keine Kandidaten." : "Kein Suchtreffer passte zur Firma.",
        });
      }

      if (!mitKontakten) {
        stand[4] = "nicht_moeglich";
        for (const k of kandidaten) alle(k.werte, [...FELDER_KONTAKT, "person.position"], fw(null, undefined, { hinweis: H_KONTAKTE_AUS }));
      } else {
        stand[4] = kf || frische.has(`${companyId}|company-contact`) ? "da" : laeuft(companyId, "company-contact") ? "laeuft" : gelaufen(companyId, "company-contact") ? "da" : "fehlt";
        if (stand[4] === "da") {
          const website = url ?? kf?.websiteUrl ?? null;
          const zentrale = (firmenTelefon.get(companyId) ?? []).some((t) => t.value.trim() !== "") || (web?.phone ?? "").trim() !== "";
          const abrufKontakt = datumDe(tagVon(kf?.updatedAt ?? frische.get(`${companyId}|company-contact`)?.updatedAt));
          const qKontakt = `Kontaktdaten der Firma${abrufKontakt ? `, Stand ${abrufKontakt}` : ""}`;
          const aktuelle = aktuellTrotzGeteilterSeite(kontaktPersonen.get(companyId) ?? []).filter((k) => k.isCurrent !== false);
          const eintraege = new Map<string, { personId: string; name: string; teile: string[] }>();
          for (const k of aktuelle) if (!eintraege.has(k.personId)) eintraege.set(k.personId, { personId: k.personId, name: (k.fullName ?? "").trim(), teile: namensTeile(k.fullName) });

          leute.forEach((p, i) => {
            const w = kandidaten[i]!.werte;
            if (leute.filter((x) => x.schluessel === p.schluessel).length > 1) {
              alle(w, FELDER_KONTAKT, fw(null, qKontakt, { hinweis: "Im Registerblatt stehen zwei Personen gleichen Namens; Kontaktdaten lassen sich nicht sicher zuordnen." }));
              return;
            }
            const ohneDatum = { ...p, geburtsdatum: null };
            const passend = [...eintraege.values()].filter((e) => passt(ohneDatum, { teile: e.teile, geburtsdatum: null }) !== "nein");
            const gleich = passend.filter((e) => e.teile.join(" ") === p.schluessel);
            // Gleicher Name bei derselben Firma: dieselbe Person, auch wenn sie doppelt angelegt ist.
            const wahl = gleich.length > 0 ? gleich : passend.length === 1 ? passend : [];
            if (wahl.length === 0) {
              const grund = passend.length > 1 ? "Mehrere Kontakte der Firma passen zum Namen; die Zuordnung ist nicht sicher." : "Die Person steht nicht in den Kontaktdaten der Firma.";
              if (passend.length > 1) alle(w, FELDER_KONTAKT, fw(null, qKontakt, { hinweis: grund }));
              else {
                w["kontakt.email"] = fw(false, qKontakt, { hinweis: grund });
                w["kontakt.emailStatus"] = fw(null, qKontakt, { hinweis: grund });
                w["kontakt.linkedin"] = fw(false, qKontakt, { hinweis: grund });
                w["kontakt.linkedinSicher"] = fw(null, qKontakt, { hinweis: grund });
                w["kontakt.telefon"] = zentrale ? fw(true, qKontakt, { hinweis: "Nur die Zentrale der Firma ist bekannt." }) : fw(false, qKontakt, { hinweis: grund });
              }
              return;
            }
            const ids = wahl.map((e) => e.personId);
            if (wahl[0]!.name) kandidaten[i]!.kontakt = { personId: wahl[0]!.personId, name: wahl[0]!.name };
            const eigene = ids.flatMap((id) => fakten.get(id) ?? []);
            Object.assign(w, kontaktWerte({ companyId, website, zentrale, qKontakt, fakten: eigene, pruefungen: ids.map((id) => pruefungen.get(`${id}|${companyId}`)).filter((x): x is ProfilPruefungZeile => !!x) }));
            const titel = [...new Set(aktuelle.filter((k) => ids.includes(k.personId)).map((k) => (k.title ?? "").trim()).filter(Boolean))];
            if (titel.length > 0) w["person.position"] = fw(titel.join("; ").slice(0, 200), qKontakt);
          });
          for (const k of kandidaten) if (!k.werte["person.position"]) k.werte["person.position"] = fw(null, qKontakt, { hinweis: "Zur Person ist in den Kontaktdaten keine Position bekannt." });

          if (opts.personenAus === "kontakte") {
            // Ansprechpartner aus den Kontakten: jede aktuelle Person mit Position. Angaben aus dem
            // Register traegt sie nur, wenn sie sich genau einer Registerperson zuordnen laesst.
            const jePerson = new Map<string, KontaktPersonZeile[]>();
            for (const k of kontaktAlle.get(companyId) ?? []) (jePerson.get(k.personId) ?? jePerson.set(k.personId, []).get(k.personId)!).push(k);
            for (const [personId, zeilen] of jePerson) {
              const nameK = (zeilen[0]!.fullName ?? "").replace(/\s+/g, " ").trim();
              const teileK = namensTeile(nameK);
              if (!nameK || teileK.length === 0) continue;
              const titel = [...new Set(zeilen.map((z) => (z.title ?? "").trim()).filter(Boolean))];
              const abteilung = [...new Set(zeilen.map((z) => (z.department ?? "").trim()).filter(Boolean))];
              const w: FeldWerte = {};
              const treffer = leute.map((p, i) => ({ p, i })).filter(({ p }) => leute.filter((x) => x.schluessel === p.schluessel).length === 1 && passt({ ...p, geburtsdatum: null }, { teile: teileK, geburtsdatum: null }) !== "nein");
              const genau = treffer.filter(({ p }) => p.schluessel === teileK.join(" "));
              const reg = genau.length === 1 ? genau[0]! : treffer.length === 1 ? treffer[0]! : null;
              if (reg) for (const [id, wert] of Object.entries(kandidaten[reg.i]!.werte)) if (!id.startsWith("kontakt.")) w[id] = wert;
              const pr = pruefungen.get(`${personId}|${companyId}`);
              Object.assign(w, kontaktWerte({ companyId, website, zentrale, qKontakt, fakten: fakten.get(personId) ?? [], pruefungen: pr ? [pr] : [] }));
              w["person.position"] = titel.length > 0 ? fw(titel.join("; ").slice(0, 200), qKontakt, { hinweis: abteilung.length > 0 ? `Abteilung: ${abteilung.join(", ").slice(0, 120)}` : null }) : fw(null, qKontakt, { hinweis: "Zur Person ist keine Position bekannt." });
              ausKontakten.push({ personId, name: nameK, werte: w });
            }
          }
        }
      }
    }

    const kette = ketteOffen.size > 0 ? { ketteOffen: [...ketteOffen].map(([id, firma]) => ({ companyId: id, name: firma })) } : {};
    out.set(companyId, opts.personenAus === "kontakte" ? { companyId, name, werte, personen: ausKontakten, stand, personenAus: "kontakte", ...kette } : { companyId, name, werte, personen: kandidaten, stand, ...kette });
  }
  return out;
}

/** Felder finanzen.* aus dem juengsten Geschaeftsjahr; `jahre` juengstes zuerst. */
function finanzWerte(j: BilanzJahr, jahre: BilanzJahr[]): FeldWerte {
  const w: FeldWerte = {};
  const konzern = j.art === "konzern" ? "Es liegt nur ein Konzernabschluss vor." : null;
  const ohneGuv = j.guvVorhanden === false;
  const posten = (k: BilanzKennzahl | null, fehlt: string): FeldWert =>
    k
      ? fw(k.wert, k.quelle, { url: k.quelleUrl, jahr: k.jahr, hinweis: hinweise(k.abgeleitet ? `Rechnerisch abgeleitet${k.ableitung ? `: ${k.ableitung}` : ""}.` : null, k.ausFehlbetrag ? "Aus dem Posten „Nicht durch Eigenkapital gedeckter Fehlbetrag“." : null) })
      : fw(null, j.quelle, { url: j.quelleUrl, jahr: j.jahr, hinweis: hinweise(fehlt, konzern) });
  const NICHT = "Im Abschluss nicht ausgewiesen oder nicht sicher lesbar.";
  const GUV = ohneGuv ? "Verkürzte Bilanz ohne Gewinn- und Verlustrechnung." : "Im Abschluss nicht ausgewiesen.";

  w["finanzen.geschaeftsjahr"] = fw(j.jahr, j.quelle, { url: j.quelleUrl, jahr: j.jahr, hinweis: konzern });
  w["finanzen.umsatz"] = posten(j.umsatz, GUV);
  w["finanzen.jahresergebnis"] = posten(j.jahresergebnis, GUV);
  w["finanzen.bilanzsumme"] = posten(j.bilanzsumme, NICHT);
  w["finanzen.eigenkapital"] = posten(j.eigenkapital, NICHT);
  w["finanzen.liquideMittel"] = posten(j.liquideMittel, NICHT);
  w["finanzen.rueckstellungen"] = posten(j.rueckstellungen, NICHT);
  w["finanzen.pensionsrueckstellungen"] = posten(j.pensionsrueckstellungen, "Im Abschluss nicht gesondert ausgewiesen.");

  const quote = eigenkapitalquote(j);
  w["finanzen.eigenkapitalquote"] =
    quote !== null
      ? fw(Math.round(quote * 1000) / 10, j.eigenkapital?.quelle ?? j.quelle, { url: j.eigenkapital?.quelleUrl ?? j.quelleUrl, jahr: j.jahr, hinweis: "Gerechnet: Eigenkapital geteilt durch Bilanzsumme." })
      : fw(null, j.quelle, { url: j.quelleUrl, jahr: j.jahr, hinweis: "Eigenkapital oder Bilanzsumme fehlt im Abschluss." });

  w["finanzen.mitarbeiter"] = j.mitarbeiter !== null && j.mitarbeiter !== undefined ? fw(j.mitarbeiter, j.quelle, { url: j.quelleUrl, jahr: j.jahr }) : fw(null, j.quelle, { url: j.quelleUrl, jahr: j.jahr, hinweis: "Der Abschluss nennt keine Mitarbeiterzahl." });

  // Die letzten drei Geschaeftsjahre bis zum juengsten Abschluss; gezaehlt werden nur ausgewiesene Ueberschuesse.
  const fenster = [j.jahr, j.jahr - 1, j.jahr - 2];
  const e = ergebnisPositiv(jahre.filter((x) => fenster.includes(x.jahr)), 3);
  const lage = fenster.map((jahr) => {
    const x = e.jahre.find((y) => y.jahr === jahr);
    return `${jahr}: ${x?.positiv === true ? "Überschuss" : x?.positiv === false ? "kein Überschuss" : "nicht ausgewiesen"}`;
  });
  w["finanzen.ergebnisPositivJahre"] =
    e.bekannt > 0
      ? fw(e.positiv, `Jahresabschlüsse ${fenster[2]} bis ${fenster[0]}, Unternehmensregister`, { jahr: j.jahr, hinweis: `${lage.join(", ")}.` })
      : fw(null, `Jahresabschlüsse ${fenster[2]} bis ${fenster[0]}, Unternehmensregister`, { jahr: j.jahr, hinweis: ohneGuv ? "In den letzten drei Geschäftsjahren ist kein Jahresergebnis ausgewiesen (verkürzte Bilanz ohne Gewinn- und Verlustrechnung)." : "In den letzten drei Geschäftsjahren ist kein Jahresergebnis ausgewiesen." });
  return w;
}

/** Felder kontakt.* einer Registerperson aus den Fakten der zugeordneten Kontakte. */
function kontaktWerte(a: { companyId: string; website: string | null; zentrale: boolean; qKontakt: string; fakten: KontaktFaktZeile[]; pruefungen: ProfilPruefungZeile[] }): FeldWerte {
  const w: FeldWerte = {};
  const hier = (f: KontaktFaktZeile): boolean => f.scopeCompanyId === a.companyId || f.companyId === a.companyId;

  // Mail: nur Adressen dieser Firma; eine Adresse von woanders zaehlt, wenn ihre Domain zur Website passt.
  let beste: { f: KontaktFaktZeile; status: EmailPruefstand } | null = null;
  let abgelehnt: KontaktFaktZeile | null = null;
  for (const f of a.fakten) {
    if (f.field !== "email" || !f.value.includes("@")) continue;
    if (!hier(f) && passtZurFirma(f.value, a.website) !== true) continue;
    const status = emailPruefstand(f.quelle);
    if (status === "abgelehnt") abgelehnt = abgelehnt ?? f;
    else if (!beste || RANG[status] > RANG[beste.status]) beste = { f, status };
  }
  if (beste) {
    const quelle = kontaktQuelle(beste.f.quelle, beste.f.lastSeen);
    w["kontakt.email"] = fw(true, quelle, { url: beste.f.belegUrl });
    w["kontakt.emailStatus"] = fw(beste.status, quelle, { url: beste.f.belegUrl });
  } else if (abgelehnt) {
    const quelle = kontaktQuelle(abgelehnt.quelle, abgelehnt.lastSeen);
    w["kontakt.email"] = fw(false, quelle, { hinweis: "Die einzige bekannte Adresse wurde vom Mail-Server abgelehnt." });
    w["kontakt.emailStatus"] = fw("abgelehnt", quelle);
  } else {
    w["kontakt.email"] = fw(false, a.qKontakt, { hinweis: "Zur Person ist keine Mail-Adresse bekannt." });
    w["kontakt.emailStatus"] = fw(null, a.qKontakt, { hinweis: "Zur Person ist keine Mail-Adresse bekannt." });
  }

  // LinkedIn: sicher nur mit geprueftem Bezug zur Firma.
  const profile = a.fakten.filter((f) => f.field === "linkedinUrl" && /linkedin\.com\/in\//i.test(f.value));
  const adressen = [...new Set(profile.map((f) => f.value.trim().toLowerCase().replace(/\/+$/, "")))];
  if (profile.length === 0) {
    w["kontakt.linkedin"] = fw(false, a.qKontakt, { hinweis: "Zur Person ist kein LinkedIn-Profil bekannt." });
    w["kontakt.linkedinSicher"] = fw(null, a.qKontakt, { hinweis: "Zur Person ist kein LinkedIn-Profil bekannt." });
  } else {
    const p = profile[0]!;
    w["kontakt.linkedin"] = fw(true, kontaktQuelle(p.quelle, p.lastSeen), { url: p.value });
    const pruefung = [...a.pruefungen].sort((x, y) => (zeit(y.observedAt) ?? 0) - (zeit(x.observedAt) ?? 0))[0];
    const ergebnis = pruefung?.value.split(" ")[0] ?? null;
    const pruefTag = datumDe(tagVon(pruefung?.observedAt));
    const gezielt = profile.find((f) => f.quelle === "agent:person_recherche" || (f.quelle ?? "").startsWith("user:"));
    if (adressen.length > 1) {
      w["kontakt.linkedinSicher"] = fw(null, a.qKontakt, { hinweis: "Zur Person sind mehrere LinkedIn-Profile gespeichert." });
    } else if (ergebnis === "bestaetigt") {
      w["kontakt.linkedinSicher"] = fw(true, `Profil-Prüfung${pruefTag ? ` vom ${pruefTag}` : ""}: Arbeitgeber laut Profil ist diese Firma`, { url: p.value });
    } else if (gezielt && ergebnis !== "nicht_gefunden" && ergebnis !== "gewechselt") {
      w["kontakt.linkedinSicher"] = fw(true, gezielt.quelle === "agent:person_recherche" ? "Gezielte Recherche: Name und Firma am Profil belegt" : "Vom Nutzer angegeben", { url: p.value });
    } else {
      const herkunft =
        ergebnis === "nicht_gefunden" ? `Die Profil-Prüfung${pruefTag ? ` vom ${pruefTag}` : ""} fand das Profil nicht oder der Name passt nicht.`
        : ergebnis === "gewechselt" ? `Laut Profil-Prüfung${pruefTag ? ` vom ${pruefTag}` : ""} nennt das Profil einen anderen Arbeitgeber.`
        : ergebnis === "gesperrt" || ergebnis === "unklar" ? `Die Profil-Prüfung${pruefTag ? ` vom ${pruefTag}` : ""} blieb ohne Ergebnis.`
        : (p.quelle ?? "").startsWith("apify:") ? "Das Profil stammt aus der Mitarbeiterliste der LinkedIn-Firmenseite und ist noch nicht einzeln geprüft."
        : (p.quelle ?? "").startsWith("search") || (p.quelle ?? "").startsWith("agent:linkedin") ? "Das Profil stammt aus der Websuche; geprüft ist nur der Name, nicht die Firma."
        : "Die Zuordnung des Profils zur Firma ist nicht geprüft.";
      w["kontakt.linkedinSicher"] = fw(null, kontaktQuelle(p.quelle, p.lastSeen), { url: p.value, hinweis: herkunft });
    }
  }

  // Telefon: Durchwahl oder Mobilnummer der Person, sonst die Zentrale.
  const nummer = a.fakten.find((f) => (f.field === "phone" || f.field === "mobilePhone") && hier(f) && f.value.trim() !== "");
  if (nummer) w["kontakt.telefon"] = fw(true, kontaktQuelle(nummer.quelle, nummer.lastSeen), { url: nummer.belegUrl });
  else if (a.zentrale) w["kontakt.telefon"] = fw(true, a.qKontakt, { hinweis: "Nur die Zentrale der Firma ist bekannt." });
  else w["kontakt.telefon"] = fw(false, a.qKontakt, { hinweis: "Weder zur Person noch zur Firma ist eine Telefonnummer bekannt." });
  return w;
}

// ── Lesen ────────────────────────────────────────────────────────────────────

/** Kleinster gemeinsamer Nenner von pg.Pool und einem Ersatz im Test. */
export interface Abfrage {
  query: <R>(sql: string, werte?: unknown[]) => Promise<{ rows: R[] }>;
}

/** Datenquellen; jede laesst sich fuer Tests ersetzen. Ohne Angabe gelten die Pools des Gateways. */
export interface Quellen {
  /** master-data POST /internal/companies/by-ids. */
  stammdaten: (companyIds: string[]) => Promise<StammZeile[]>;
  /** Datenbank der Stammdaten (Personen, Rollen, Gesellschafterlisten). */
  stammdatenDb: Abfrage;
  /** structured-content */
  register: Abfrage;
  /** company-contact */
  kontakt: Abfrage;
  website: Abfrage;
  /** company-profile */
  profil: Abfrage;
  gateway: Abfrage;
  abschluesse: (companyIds: string[]) => Promise<Map<string, BilanzJahr[]>>;
  /** Organisationsvorgaben je Organisation (lib/policy-guard.ts, loadFeatures). */
  funktionen: (tenantId: string) => Promise<Record<string, boolean>>;
}

function alsAbfrage(pool: { query: (sql: string, werte?: unknown[]) => Promise<unknown> }): Abfrage {
  return { query: async <R>(sql: string, werte?: unknown[]) => (await pool.query(sql, werte)) as { rows: R[] } };
}

function eindeutig(companyIds: string[]): string[] {
  return [...new Set(companyIds.filter((x) => typeof x === "string" && x.trim() !== ""))];
}

/** Nachname einer Registerperson als Suchmuster (Regex-Alternativen) fuer den Namen in den Kontaktdaten. */
function nachnameMuster(lastName: string | null | undefined): string[] {
  const wort = (lastName ?? "").toLowerCase().split(/[^\p{L}]+/u).filter(Boolean).sort((a, b) => b.length - a.length)[0];
  if (!wort || wort.length < 2) return [];
  const formen = new Set([
    wort,
    falten(wort),
    wort.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss"),
    wort.replace(/ae/g, "ä").replace(/oe/g, "ö").replace(/ue/g, "ü"),
    wort.replace(/ss/g, "ß"),
  ]);
  return [...formen].filter(Boolean).map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

/**
 * Alles lesen, was die Abbildung bis `bisStufe` braucht. Die Zahl der Abfragen haengt nicht
 * von der Zahl der Firmen ab. Fehler einer Quelle werden nicht verschluckt: Ein Ausfall darf
 * nicht wie „nie abgerufen“ aussehen.
 */
export async function ladeRohdaten(companyIds: string[], opts: { bisStufe: FeldStufe; tenantId: string; personenAus?: PersonenQuelle }, quellen: Partial<Quellen> = {}): Promise<Rohdaten> {
  const ids = eindeutig(companyIds);
  if (ids.length > MAX_FIRMEN) throw new Error(`felder-lader: höchstens ${MAX_FIRMEN} Firmen je Aufruf (erhalten: ${ids.length})`);
  const roh: Rohdaten = { stamm: [] };
  if (ids.length === 0) return roh;
  const s = opts.bisStufe;

  const producer = async (name: "structured-content" | "company-contact" | "website" | "company-profile"): Promise<Abfrage> => alsAbfrage((await import("../producer-pools")).getProducerPool(name));
  const gateway = async (): Promise<Abfrage> => quellen.gateway ?? alsAbfrage((await import("../producer-pools")).getGatewayPool());

  // Organisationsvorgaben zuerst: Was abgeschaltet ist, wird gar nicht gelesen.
  if (s >= 2) {
    roh.funktionen = quellen.funktionen
      ? await quellen.funktionen(opts.tenantId)
      : await (await import("../policy-guard")).loadFeatures((await import("../producer-pools")).getGatewayPool(), opts.tenantId);
  }
  const mitListen = roh.funktionen?.["verflechtungen"] !== false;
  const mitKontakten = roh.funktionen?.["kontakte"] !== false;

  // Erste Welle: je Datenbank eine Kette (nacheinander, eine Verbindung), die Ketten nebeneinander.
  await Promise.all([
    (async () => {
      if (quellen.stammdaten) roh.stamm = await quellen.stammdaten(ids);
      else {
        const { masterData } = await import("../register-jobs");
        roh.stamm = (await masterData<{ germanCompanies?: StammZeile[] }>("POST", "/internal/companies/by-ids", { companyIds: ids })).germanCompanies ?? [];
      }
    })(),
    (async () => {
      if (s < 1) return;
      const db = quellen.register ?? (await producer("structured-content"));
      roh.register = (
        await db.query<RegisterZeile>(
          `SELECT s."companyId", s."legalForm", s."shareCapital"::text AS "shareCapital", s."zipCode", s.city, s."foundingYear", s."updatedAt",
                  to_jsonb(s)->>'abdruckGelesenAm' AS "abdruckGelesenAm", to_jsonb(s)->>'rolleAngefordertAm' AS "rolleAngefordertAm"
             FROM "StructuredContent" s WHERE s."companyId" = ANY($1::text[])`,
          [ids],
        )
      ).rows;
      // bestelltAm, bestelltSpaetestens und abdruckGelesenAm legt der Gateway bei Bedarf selbst an
      // (persist-bus.ts); ueber to_jsonb gelesen, damit die Abfragen auch ohne die Spalten laufen.
      roh.personen = (
        await db.query<PersonZeile>(
          `SELECT m."companyId", m."firstName", m."lastName", to_char(m."birthDay", 'YYYY-MM-DD') AS "birthDay",
                  left(to_jsonb(m)->>'bestelltAm', 10) AS "bestelltAm",
                  left(to_jsonb(m)->>'bestelltSpaetestens', 10) AS "bestelltSpaetestens",
                  to_jsonb(m)->>'bestelltAmt' AS "bestelltAmt", to_jsonb(m)->>'rolle' AS rolle
             FROM "ManagingDirector" m WHERE m."companyId" = ANY($1::text[]) ORDER BY m."companyId", m.id`,
          [ids],
        )
      ).rows;
    })(),
    (async () => {
      if (s < 1) return;
      const db = quellen.stammdatenDb ?? alsAbfrage((await import("../discovery")).getMasterDataPool());
      roh.rollen = (
        await db.query<RolleZeile>(
          `SELECT r."companyId", r."personId", r.rolle, p.vorname, p.nachname, to_char(p.geburtsdatum, 'YYYY-MM-DD') AS geburtsdatum
             FROM "PersonRole" r JOIN "Person" p ON p.id = r."personId"
            WHERE r."companyId" = ANY($1::text[]) AND r.rolle = 'GESCHAEFTSFUEHRER' AND r.bis IS NULL`,
          [ids],
        )
      ).rows;
      if (s < 2 || !mitListen) return;
      roh.listenStand = (
        await db.query<ListenStandZeile>(
          `SELECT "companyId", ergebnis, to_char("listeDatum", 'YYYY-MM-DD') AS "listeDatum", "geprueftAt", "stammkapitalEur"::text AS "stammkapitalEur"
             FROM "ShareholderListCheck" WHERE "companyId" = ANY($1::text[])`,
          [ids],
        )
      ).rows;
      // Alle gelesenen Listen (fuer "Gesellschafter seit"); als Beteiligung zaehlen nur die Zeilen der
      // Liste, auf die der Stand zeigt (wie listeVon in master-data).
      const verlauf = (await db.query<BeteiligungZeile>(VERLAUF_SQL, [ids])).rows;
      roh.listenVerlauf = verlauf;
      const gueltig = new Map(roh.listenStand.filter((x) => x.ergebnis === "LISTE").map((x) => [x.companyId, x.listeDatum]));
      roh.beteiligungen = verlauf.filter((z) => z.listeDatum != null && gueltig.get(z.companyId) === z.listeDatum);
      // Mittelbare Beteiligung: Listen der Firmen-Gesellschafter (Holdings) nachladen, Ebene fuer
      // Ebene. Gleiche Abfragen wie oben, nur fuer die Firmen, die in den Listen als Halter stehen.
      const bekannt = new Set(ids);
      const kStand: ListenStandZeile[] = [];
      const kZeilen: BeteiligungZeile[] = [];
      let ebene: BeteiligungZeile[] = roh.beteiligungen;
      for (let tiefe = 0; tiefe < KETTEN_TIEFE && ebene.length > 0; tiefe++) {
        const naechste = [...new Set(ebene.filter((z) => z.typ !== "PERSON" && z.gesellschafterCompanyId).map((z) => z.gesellschafterCompanyId as string))].filter((id) => !bekannt.has(id)).slice(0, 300);
        if (naechste.length === 0) break;
        for (const id of naechste) bekannt.add(id);
        const st = (
          await db.query<ListenStandZeile>(
            `SELECT "companyId", ergebnis, to_char("listeDatum", 'YYYY-MM-DD') AS "listeDatum", "geprueftAt", "stammkapitalEur"::text AS "stammkapitalEur"
               FROM "ShareholderListCheck" WHERE "companyId" = ANY($1::text[])`,
            [naechste],
          )
        ).rows;
        const ze = (
          await db.query<BeteiligungZeile>(
            `SELECT b."companyId", to_char(b."listeDatum", 'YYYY-MM-DD') AS "listeDatum", b.typ, b."personId", b."personName",
                    to_char(b.geburtsdatum, 'YYYY-MM-DD') AS geburtsdatum, p.vorname, p.nachname,
                    to_char(p.geburtsdatum, 'YYYY-MM-DD') AS "personGeburtsdatum",
                    b."gesellschafterCompanyId", b."gesellschafterFirmaText",
                    b."nennbetragEur"::text AS "nennbetragEur", b.prozent::text AS prozent, b.unsicher
               FROM "Shareholding" b
               JOIN "ShareholderListCheck" c ON c."companyId" = b."companyId" AND c."listeDatum" = b."listeDatum" AND c.ergebnis = 'LISTE'
               LEFT JOIN "Person" p ON p.id = b."personId"
              WHERE b."companyId" = ANY($1::text[])`,
            [naechste],
          )
        ).rows;
        kStand.push(...st);
        kZeilen.push(...ze);
        ebene = ze;
      }
      roh.kettenStand = kStand;
      roh.kettenBeteiligungen = kZeilen;
    })(),
    (async () => {
      if (s < 1) return;
      const db = await gateway();
      const producerNamen = ["structured-content", ...(s >= 3 ? ["company-publication"] : []), ...(s >= 4 ? ["company-contact", "website"] : [])];
      // Ohne Index auf companyId, wie die Matrix (routes/v1/companies-matrix.ts); die Tabelle ist klein gegen den Firmenbestand.
      roh.fortschritt = (
        await db.query<FortschrittZeile>(
          `SELECT "companyId", producer,
                  MAX("updatedAt") FILTER (WHERE state IN ('pending', 'in_progress')) AS "offenAt",
                  MAX("updatedAt") FILTER (WHERE state IN ('completed', 'skipped')) AS "fertigAt",
                  MAX("updatedAt") FILTER (WHERE state = 'failed') AS "fehlerAt"
             FROM "EntityProgress"
            WHERE "companyId" = ANY($1::text[]) AND producer = ANY($2::text[])
            GROUP BY "companyId", producer`,
          [ids, producerNamen],
        )
      ).rows;
      roh.veraltet = (await db.query<VeraltetZeile>(`SELECT "companyId", seit FROM "StructuredContentStale" WHERE "companyId" = ANY($1::text[])`, [ids])).rows;
      if (s >= 2 && mitListen) {
        roh.besuche = (
          await db.query<BesuchZeile>(
            `SELECT "companyId", status, "aktualisiertAt" FROM "VerflechtungBesuch"
              WHERE "companyId" = ANY($1::text[]) AND status IN ('offen', 'angestossen', 'wartetRegister', 'geparkt')`,
            [ids],
          )
        ).rows;
      }
      if (s >= 3) {
        roh.frische = (
          await db.query<FrischeZeile>(`SELECT "companyId", stage, "updatedAt" FROM "ContentFreshness" WHERE "companyId" = ANY($1::text[]) AND stage = ANY($2::text[])`, [
            ids,
            ["company-publication", ...(s >= 4 ? ["company-contact", "website"] : [])],
          ])
        ).rows;
      }
      if (s >= 4) {
        roh.websiteUrteile = (
          await db.query<WebsiteUrteilZeile>(`SELECT "companyId", "matchIndex", confidence, "candidatesConsidered", "judgedAt" FROM "WebsiteJudgment" WHERE "companyId" = ANY($1::text[])`, [ids])
        ).rows;
      }
    })(),
    (async () => {
      if (s < 3) return;
      roh.abschluesse = quellen.abschluesse ? await quellen.abschluesse(ids) : await (await import("./bilanz")).ladeBilanzKennzahlen(ids);
    })(),
    (async () => {
      if (s < 4) return;
      const db = quellen.website ?? (await producer("website"));
      roh.websites = (await db.query<WebsiteZeile>(`SELECT "companyId", url, phone, "updatedAt" FROM "CompanySerp" WHERE "companyId" = ANY($1::text[])`, [ids])).rows;
    })(),
    (async () => {
      if (s < 4) return;
      const db = quellen.profil ?? (await producer("company-profile"));
      roh.profilUrls = (await db.query<ProfilUrlZeile>(`SELECT id AS "companyId", url FROM "CompanyProfile" WHERE id = ANY($1::text[])`, [ids])).rows;
    })(),
  ]);

  // Zweite Welle: Kontaktdaten. Braucht die Namen aus dem Registerabruf, damit nicht die ganze
  // Belegschaft grosser Firmen geladen wird (LinkedIn-Listen mit tausenden Personen).
  if (s >= 4 && mitKontakten) {
    const db = quellen.kontakt ?? (await producer("company-contact"));
    roh.kontaktFirmen = (await db.query<KontaktFirmaZeile>(`SELECT id AS "companyId", "websiteUrl", "updatedAt" FROM "Company" WHERE id = ANY($1::text[])`, [ids])).rows;
    roh.firmenTelefon = (
      await db.query<FirmenTelefonZeile>(
        `SELECT "companyId", value FROM "Fact" WHERE "entityType" = 'COMPANY' AND status = 'ACTIVE' AND field = 'phone' AND "companyId" = ANY($1::text[])`,
        [ids],
      )
    ).rows;
    const muster = new Map<string, Set<string>>();
    for (const p of roh.personen ?? []) {
      if (istKeinePerson(p)) continue;
      const m = muster.get(p.companyId) ?? new Set<string>();
      for (const x of nachnameMuster(p.lastName)) m.add(x);
      muster.set(p.companyId, m);
    }
    const firmen = [...muster.entries()].filter(([, m]) => m.size > 0);
    roh.kontaktPersonen = [];
    roh.kontaktFakten = [];
    roh.profilPruefungen = [];
    if (firmen.length > 0) {
      // Je Firma ein Muster aus den Nachnamen ihrer Registerpersonen; die genaue Zuordnung macht die Abbildung.
      roh.kontaktPersonen = (
        await db.query<KontaktPersonZeile>(
          `SELECT e."companyId", e."personId", p."fullName", e."isCurrent", e."lastSeen", e.title, e.department,
                  (NOT e."isCurrent" AND ${GETEILTE_SEITE_SQL}) AS "geteilteSeite"
             FROM unnest($1::text[], $2::text[]) AS gf(company_id, muster)
             JOIN "Employment" e ON e."companyId" = gf.company_id
             JOIN "Person" p ON p.id = e."personId"
            WHERE lower(p."fullName") ~ gf.muster`,
          [firmen.map(([id]) => id), firmen.map(([, m]) => `(${[...m].join("|")})`)],
        )
      ).rows;
    }
    if (opts.personenAus === "kontakte") {
      // Ansprechpartner aus den Kontakten: aktuelle Personen mit Position, je Firma gedeckelt
      // (zuletzt gesehene zuerst), damit grosse Belegschaften die Abfrage nicht sprengen.
      roh.kontaktAlle = (
        await db.query<KontaktPersonZeile>(
          `SELECT x."companyId", x."personId", x."fullName", TRUE AS "isCurrent", x."lastSeen", FALSE AS "geteilteSeite", x.title, x.department
             FROM (
               SELECT e."companyId", e."personId", p."fullName", e."lastSeen", e.title, e.department,
                      row_number() OVER (PARTITION BY e."companyId" ORDER BY e."lastSeen" DESC, e."personId") AS rn
                 FROM "Employment" e JOIN "Person" p ON p.id = e."personId"
                WHERE e."companyId" = ANY($1::text[]) AND e."isCurrent" AND COALESCE(e.title, '') <> ''
             ) x
            WHERE x.rn <= $2`,
          [ids, KONTAKTE_JE_FIRMA],
        )
      ).rows;
    }
    {
      const personIds = [...new Set([...roh.kontaktPersonen, ...(roh.kontaktAlle ?? [])].map((k) => k.personId))];
      if (personIds.length > 0) {
        roh.kontaktFakten = (
          await db.query<KontaktFaktZeile>(
            `SELECT f."entityId" AS "personId", f."companyId", f."scopeCompanyId", f.field, f.value, f."lastSeen",
                    o.source AS quelle, o."evidenceUrl" AS "belegUrl"
               FROM "Fact" f LEFT JOIN "Observation" o ON o.id = f."lastObsId"
              WHERE f."entityType" = 'PERSON' AND f.status = 'ACTIVE' AND f."entityId" = ANY($1::text[])
                AND f.field = ANY($2::text[])
              ORDER BY f."lastSeen" DESC`,
            [personIds, ["email", "phone", "mobilePhone", "linkedinUrl"]],
          )
        ).rows;
        roh.profilPruefungen = (
          await db.query<ProfilPruefungZeile>(
            `SELECT DISTINCT ON (o."entityId", o."companyId") o."entityId" AS "personId", o."companyId", o.value, o."observedAt"
               FROM "Observation" o
              WHERE o."entityType" = 'PERSON' AND o."entityId" = ANY($1::text[]) AND o.field = 'linkedin:pruefung'
              ORDER BY o."entityId", o."companyId", o."observedAt" DESC`,
            [personIds],
          )
        ).rows;
      }
    }
  }
  return roh;
}

/**
 * Katalogfelder bis einschliesslich `bisStufe` fuer bis zu 200 Firmen. Die Rueckgabe enthaelt
 * jede angefragte Firma. `actorId` wird hier nicht ausgewertet (Firmendaten sind nicht je
 * Nutzer verschieden); wer wissen muss, welche Firmen im Bestand des Nutzers stehen, fragt
 * ladeZugang().
 */
export async function ladeFelder(
  companyIds: string[],
  opts: { bisStufe: FeldStufe; actorId: string; tenantId: string; heute?: string; jetzt?: Date; personenAus?: PersonenQuelle; rolleNachholen?: boolean },
  quellen: Partial<Quellen> = {},
): Promise<Map<string, FirmenDaten>> {
  const ids = eindeutig(companyIds);
  const roh = await ladeRohdaten(ids, { bisStufe: opts.bisStufe, tenantId: opts.tenantId, ...(opts.personenAus ? { personenAus: opts.personenAus } : {}) }, quellen);
  return bildeFirmenDaten(ids, roh, { bisStufe: opts.bisStufe, heute: opts.heute, ...(opts.jetzt ? { jetzt: opts.jetzt } : {}), ...(opts.personenAus ? { personenAus: opts.personenAus } : {}), ...(opts.rolleNachholen ? { rolleNachholen: true } : {}) });
}

// ── Sicht des Nutzers ────────────────────────────────────────────────────────

/** Was fuer den Nutzer zu den Firmen gilt. Hier wird nichts gefiltert; der Aufrufer entscheidet. */
export interface Zugang {
  /** Firmen, die nicht im Bestand („Meine Firmen“) des Nutzers stehen. */
  nichtImBestand: string[];
  /** Firmen im Bestand, die der Nutzer ruhend gestellt hat (nur Steckbrief). */
  ruhend: string[];
  /** Organisationsvorgaben, die bestehende Routen pruefen; false = abgeschaltet. */
  funktionen: { kontakte: boolean; verflechtungen: boolean };
}

/**
 * Bestand und Vorgaben wie in den bestehenden Stellen: Bestand = Firmen aus den eigenen
 * Vorgaengen (master-data, /internal/transactions/companies-by-users) ohne die vom Nutzer
 * entfernten ("CompanyTombstone"), ruhend aus "FirmenZustand", Vorgaben aus "TenantPolicy".
 */
export async function ladeZugang(
  companyIds: string[],
  opts: { actorId: string; tenantId: string },
  quellen: Partial<Pick<Quellen, "gateway" | "funktionen">> & { /** Firmen aus den eigenen Vorgaengen des Nutzers. */ eigeneFirmen?: (actorId: string) => Promise<string[]> } = {},
): Promise<Zugang> {
  const ids = eindeutig(companyIds);
  const db = quellen.gateway ?? alsAbfrage((await import("../producer-pools")).getGatewayPool());
  let eigene: string[];
  if (quellen.eigeneFirmen) eigene = await quellen.eigeneFirmen(opts.actorId);
  else {
    const { masterData } = await import("../register-jobs");
    eigene = ((await masterData<{ rows?: Array<{ companyId: string }> }>("POST", "/internal/transactions/companies-by-users", { userIds: [opts.actorId] })).rows ?? []).map((r) => r.companyId);
  }
  const bestand = new Set(eigene);
  try {
    const weg = await db.query<{ companyId: string }>(`SELECT "companyId" FROM "CompanyTombstone" WHERE "userId" = $1 AND "companyId" = ANY($2::text[])`, [opts.actorId, ids]);
    for (const r of weg.rows) bestand.delete(r.companyId);
  } catch (err) {
    // 42P01: Die Tabelle entsteht erst mit dem ersten Entfernen (lib/company-tombstones.ts).
    if ((err as { code?: string }).code !== "42P01") throw err;
  }
  // Wie ruhendeIds in lib/firmen-zustand.ts; ohne Zeile gilt die Firma als aktiv.
  const ruhend = new Set(
    (await db.query<{ companyId: string }>(`SELECT "companyId" FROM "FirmenZustand" WHERE "actorId" = $1 AND zustand = 'ruhend' AND "companyId" = ANY($2::text[])`, [opts.actorId, ids])).rows.map((r) => r.companyId),
  );
  const f = quellen.funktionen
    ? await quellen.funktionen(opts.tenantId)
    : await (await import("../policy-guard")).loadFeatures((await import("../producer-pools")).getGatewayPool(), opts.tenantId);
  return {
    nichtImBestand: ids.filter((id) => !bestand.has(id)),
    ruhend: ids.filter((id) => bestand.has(id) && ruhend.has(id)),
    funktionen: { kontakte: f["kontakte"] !== false, verflechtungen: f["verflechtungen"] !== false },
  };
}

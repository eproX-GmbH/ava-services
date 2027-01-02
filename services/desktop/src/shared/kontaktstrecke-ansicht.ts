// Kontaktstrecke: was die Oberflaeche braucht. Drei Dinge, alle ohne Abhaengigkeit
// zum Hauptprozess (hier wird nichts aus src/main importiert):
//
//   1. Texte in Alltagssprache fuer Kanal, Ereignis, Einordnung, Stand. Gleicher Wortlaut
//      wie src/main/kontaktstrecke/erklaeren.ts (liegt im Hauptprozess und ist von der
//      Oberflaeche aus nicht erreichbar). Beide zusammen pflegen.
//   2. Formen der IPC-Antworten (`window.api.kontaktstrecke.*`).
//   3. Kleine reine Helfer, die Hauptprozess und Oberflaeche gleich brauchen
//      (welche Ereignisse eine Stufe erledigen, was fuer eine Stufe vorbereitet ist).
//
// Allgemein gehalten wie die Typen: Unbekannte Kanaele und Ereignisse bekommen ihren
// eigenen Namen als Text, nichts ist auf einen Ablauf verdrahtet.

import type { HeuteFirmenangaben, HeuteKanal, HeuteVielleicht } from "./heute-types";
import * as yup from "yup";
import { kopiertextLink } from "./kopiertext";
import {
  ERLEDIGT_SONST,
  ERLEDIGT_STANDARD,
  type AntwortKlasse,
  type FaelligeStufe,
  type KontaktAktivitaet,
  type KontaktLead,
  type Kontaktstrecke,
  type KriteriumStatus,
  type LeadStatus,
  type SperrArt,
  type StreckenKennzahlen,
  type StreckenStufe,
} from "./kontaktstrecke-types";

// ---- Texte -------------------------------------------------------------------

const KANAL: Record<string, string> = { mail: "E-Mail", linkedin: "LinkedIn", brief: "Brief", telefon: "Anruf" };
export const kanalName = (k: string): string => KANAL[k] ?? (k ? k.charAt(0).toUpperCase() + k.slice(1) : "");

export const STATUS_TEXT: Record<LeadStatus, string> = {
  pruefung: "wird geprüft",
  pruefliste: "braucht deine Prüfung",
  ausgeschieden: "passt nicht",
  bereit: "qualifiziert, wartet im Vorrat",
  aktiv: "in der Strecke",
  pausiert: "pausiert",
  gestoppt: "gestoppt",
  abgeschlossen: "abgeschlossen",
};
export const statusText = (s: string): string => STATUS_TEXT[s as LeadStatus] ?? s;

const EREIGNIS: Record<string, string> = {
  entwurf: "Entwurf vorbereitet",
  gesendet: "gesendet",
  antwort: "Antwort",
  ruecklaeufer: "unzustellbar",
  angefragt: "Kontaktanfrage gesendet",
  angenommen: "Kontaktanfrage angenommen",
  kommentar: "Kommentar",
  freigegeben: "freigegeben",
  uebergeben: "an den Versand übergeben",
  zugestellt: "Versand bestätigt",
  fehler: "Fehler",
  ergebnis: "Gespräch",
  termin: "Termin vereinbart",
  uebersprungen: "ausgelassen",
  wartet: "wartet auf eine Angabe",
  notiz: "Notiz",
};
export const ereignisName = (e: string): string => EREIGNIS[e] ?? e.replace(/_/g, " ");

const KLASSE: Record<AntwortKlasse, string> = { interesse: "Interesse", einwand: "Einwand", spaeter: "später melden", absage: "Absage", widerspruch: "Widerspruch", abwesenheit: "Abwesenheit", unklar: "unklar" };
export const klasseName = (k: string): string => KLASSE[k as AntwortKlasse] ?? k.replace(/_/g, " ");

/** Ergebnis eines Gespraechs; unbekannte Werte erscheinen mit ihrem eigenen Namen. */
const ERGEBNIS: Record<string, string> = {
  erreicht: "erreicht",
  nicht_erreicht: "nicht erreicht",
  termin: "Termin vereinbart",
  spaeter: "später melden",
  kein_interesse: "kein Interesse",
  widerspruch: "Widerspruch",
};
export const ergebnisName = (e: string): string => ERGEBNIS[e] ?? e.replace(/_/g, " ");

const SPERR_ART: Record<SperrArt, string> = { widerspruch: "Widerspruch", absage: "Absage", pause: "Pause", kunde: "ist Kunde", manuell: "von Hand gesetzt" };
export const sperrArtName = (a: string): string => SPERR_ART[a as SperrArt] ?? a.replace(/_/g, " ");

const KRITERIUM: Record<KriteriumStatus, string> = { erfuellt: "erfüllt", nicht_erfuellt: "nicht erfüllt", unbekannt: "unbekannt" };
export const kriteriumStatusName = (s: string): string => KRITERIUM[s as KriteriumStatus] ?? s;

/** Was das Festhalten eines Schritts bewirkt hat (Feld `fortschritt.wirkung` der Antwort). */
const WIRKUNG_SATZ: Record<string, string> = {
  stoppen: "Die Strecke endet für diesen Lead.",
  pausieren: "Der Lead ruht bis zur Wiedervorlage.",
  verschieben: "Offene Schritte sind verschoben.",
  pruefliste: "Der Lead liegt jetzt in deiner Prüfliste.",
  sperren: "Kontaktsperre gesetzt, die Strecke endet für diesen Lead.",
  termin: "Termin vereinbart, der Lead ist abgeschlossen.",
  durchlaufen: "Alle Schritte sind durchlaufen, der Lead ist abgeschlossen.",
  kanaele_angehalten: "Anfrage angenommen: Die offenen Schritte der anderen Kanäle sind angehalten.",
};
export const wirkungSatz = (w: string | null | undefined): string | null => (w ? (WIRKUNG_SATZ[w] ?? null) : null);

/** Mit Grossbuchstaben am Anfang, fuer Knoepfe und Spaltenkoepfe. */
export const gross = (t: string): string => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

/** Ereignisse, die eine Stufe erledigen: Angabe der Stufe, sonst der Standard ihres Kanals. */
export function erledigtEreignisse(stufe: Pick<StreckenStufe, "kanal" | "erledigtDurch">): string[] {
  if (stufe.erledigtDurch && stufe.erledigtDurch.length > 0) return stufe.erledigtDurch;
  return ERLEDIGT_STANDARD[stufe.kanal] ?? ERLEDIGT_SONST;
}

// ---- IPC ----------------------------------------------------------------------

/**
 * Jede Antwort ist entweder `{ daten }` oder `{ error }` mit lesbarem Text. `status` ist
 * der HTTP-Status der Gegenstelle, wenn es einen gab (404 = dort noch nicht vorhanden).
 */
export type StreckenAntwort<T> = { daten: T; error?: undefined; status?: undefined } | { error: string; status?: number; daten?: undefined };

export interface StreckenLeadFilter {
  streckeId?: string;
  status?: LeadStatus[];
  /** "ich" (Standard), "alle" oder die Kennung eines Mitglieds; alles ausser "ich" braucht Einsicht. */
  mitglied?: string;
  limit?: number;
  offset?: number;
}

export type StreckenZaehler = Partial<Record<LeadStatus, number>>;

/** Gespeicherte Kontaktwege zu einem Lead (main/kontaktstrecke/lead-wege.ts). */
export interface LeadKontaktwege {
  /** noch_keine = Firma in „Meine Firmen“, Kontakte noch nicht recherchiert. */
  stand: "ok" | "noch_keine" | "nicht_im_bestand" | "nicht_abrufbar";
  /** Der gespeicherte Kontakt, aus dem die Wege stammen; null = keiner zugeordnet. */
  personId: string | null;
  kontaktName: string | null;
  kanaele: HeuteKanal[];
  firma: HeuteFirmenangaben | null;
  vielleicht: HeuteVielleicht[];
}

export interface StreckenLeadMitVerlauf {
  lead: KontaktLead;
  aktivitaeten: KontaktAktivitaet[];
  strecke: Kontaktstrecke | null;
}

export interface StreckenLeadZuFirma {
  /** Der Lead, wenn das Mitglied ihn sehen darf; sonst null. */
  lead: KontaktLead | null;
  /** Kurzform, auch bei fremden Leads (wer, welcher Stand). */
  vorhanden: Pick<KontaktLead, "id" | "status" | "zustaendig" | "zustaendigName" | "streckeId" | "stoppGrund" | "pausiertBis"> | null;
  aktivitaeten: KontaktAktivitaet[];
  strecke: Kontaktstrecke | null;
  /** Leads weiterer Personen derselben Firma, je mit eigenem Verlauf (fehlt bei aelterer Gegenstelle). */
  weitere?: StreckenLeadMitVerlauf[];
}

/** Alle sichtbaren Leads einer Firma, der Hauptlead zuerst. */
export function leadsDerFirma(r: Pick<StreckenLeadZuFirma, "lead" | "aktivitaeten" | "strecke" | "weitere">): StreckenLeadMitVerlauf[] {
  return r.lead ? [{ lead: r.lead, aktivitaeten: r.aktivitaeten, strecke: r.strecke }, ...(r.weitere ?? [])] : [];
}

export interface StreckenFaelligFilter {
  streckeId?: string;
  stufe?: string;
  zustand?: "vorbereiten" | "warten";
  limit?: number;
  /** false = ohne das Vorbereitete je Zeile (spart die Nachfrage je Lead). Standard: mit. */
  mitVorbereitetem?: boolean;
}

/**
 * Was AVA fuer einen Schritt vorbereitet hat: steht in `daten` der letzten Aktivitaet
 * „entwurf“ der Stufe. Alle Felder sind optional.
 */
export interface StreckenVorbereitet {
  /** Text zum Kopieren (z. B. Nachricht oder Gespraechsleitfaden). */
  entwurf?: string;
  /** Profil oder Beitrag, nur http(s). */
  link?: string;
  /** Kennung eines erzeugten Dokuments auf diesem Geraet. */
  dokumentId?: string;
  /** Zeitpunkt der Vorbereitung (ISO). */
  am?: string;
}

export type StreckenFaelligEintrag = FaelligeStufe & { vorbereitet?: StreckenVorbereitet | null };

export interface StreckenFaellig {
  /** Heutiges Datum der Gegenstelle (JJJJ-MM-TT). */
  heute: string;
  items: StreckenFaelligEintrag[];
}

const DOKUMENT_ID = /^dok-[0-9a-f]{10}$/;
const feldText = yup.string().trim().min(1).max(40_000).required();

/**
 * Liest das Vorbereitete einer Stufe aus dem Verlauf: die juengste Aktivitaet „entwurf“
 * dieser Stufe (ohne Angabe der Stufe: desselben Kanals). `daten` kommt von aussen und
 * wird je Feld geprueft; ein ungueltiges Feld faellt weg, statt die Zeile zu kippen.
 */
export function vorbereitetAus(aktivitaeten: KontaktAktivitaet[], stufe: Pick<StreckenStufe, "id" | "kanal">): StreckenVorbereitet | null {
  let letzte: KontaktAktivitaet | null = null;
  for (const a of aktivitaeten) {
    if (a.ereignis !== "entwurf") continue;
    if (a.stufe ? a.stufe !== stufe.id : a.kanal !== stufe.kanal) continue;
    if (!letzte || Date.parse(a.zeitpunkt) >= Date.parse(letzte.zeitpunkt)) letzte = a;
  }
  return letzte ? vorbereitetAusDaten(letzte.daten, letzte.zeitpunkt) : null;
}

/** Prueft die `daten` eines Entwurfs je Feld; ohne brauchbares Feld null. */
export function vorbereitetAusDaten(d: Record<string, unknown> | null | undefined, am: string): StreckenVorbereitet | null {
  if (!d || typeof d !== "object") return null;
  const aus: StreckenVorbereitet = {};
  if (feldText.isValidSync(d["entwurf"])) aus.entwurf = String(d["entwurf"]).trim();
  const link = kopiertextLink(d["link"]);
  if (link) aus.link = link;
  if (typeof d["dokumentId"] === "string" && DOKUMENT_ID.test(d["dokumentId"].trim())) aus.dokumentId = d["dokumentId"].trim();
  if (!aus.entwurf && !aus.link && !aus.dokumentId) return null;
  return { ...aus, am };
}

/** Bestaetigung eines Schritts aus der Oberflaeche; erfasst wird immer als Mitglied. */
export interface StreckenMeldung {
  kanal: string;
  ereignis: string;
  stufe?: string;
  klasse?: AntwortKlasse;
  ergebnis?: string;
  /** Bei „später“: Datum der Wiedervorlage (JJJJ-MM-TT). */
  wiedervorlage?: string;
  /** Bei „ausgelassen“: der Grund. */
  notiz?: string;
}

export interface StreckenMeldeErgebnis {
  lead: KontaktLead;
  /** false = dieser Beleg war schon festgehalten. */
  neu: boolean;
  fortschritt: { stufe: string | null; wirkung: string | null; hinweis: string | null; gesperrt: boolean };
}

export type StreckenLeadAenderung =
  | { art: "pausieren"; bis: string }
  | { art: "stoppen"; grund: string }
  /** (Wieder) in die Strecke: Stand „aktiv“. */
  | { art: "aufnehmen" }
  /** Qualifiziert in den Vorrat: Stand „bereit“, wartet auf die Tagesfreigabe. */
  | { art: "vorrat" }
  | { art: "passt_nicht"; grund?: string };

export interface StreckenSperreEingabe {
  companyId?: string;
  companyName?: string;
  personId?: string;
  personName?: string;
  art: SperrArt;
  /** Ohne Kanal gilt die Sperre fuer alle Kanaele. */
  kanal?: string;
  bis?: string;
  grund?: string;
}

export type StreckenKennzahlenAntwort = StreckenKennzahlen & {
  /** true = alle Mitglieder; false = nur die eigenen Zahlen. */
  alle: boolean;
};

export interface StreckenEinsicht {
  items: Array<{ actorId: string; name: string | null }>;
  /** Das Mitglied selbst sieht alles (Admin oder mit Einsicht). */
  ich: boolean;
}

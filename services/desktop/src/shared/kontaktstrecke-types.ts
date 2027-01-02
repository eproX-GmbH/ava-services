// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md): gemeinsame Typen fuer Hauptprozess,
// Oberflaeche und Werkzeuge. Das Gateway fuehrt dieselben Formen als zod-Schemata
// (services/db-gateway/src/lib/kontaktstrecke/typen.ts); beide Seiten zusammen pflegen.
//
// Allgemein gehalten: Kanaele, Stufen, Kriterien, Gewichte und Wartezeiten sind
// Einstellung je Strecke. Hier steht nichts, was nur fuer einen Kunden gilt.

/** Bekannte Kanaele; weitere sind als freier Kurzname erlaubt (kleinbuchstaben, ohne Leerzeichen). */
export const STRECKEN_KANAELE = ["mail", "linkedin", "brief", "telefon"] as const;
export type StreckenKanal = (typeof STRECKEN_KANAELE)[number] | (string & {});

/** Was eine Stufe an Kontaktdaten voraussetzt. */
export const STUFEN_BEDARF = ["email", "linkedin", "telefon", "anschrift"] as const;
export type StufenBedarf = (typeof STUFEN_BEDARF)[number];

export interface StreckenStufe {
  /** Stabiler Kurzname, z. B. "opener". */
  id: string;
  /** Anzeigename, z. B. "Opener-Mail". */
  name: string;
  kanal: StreckenKanal;
  /**
   * mensch = AVA bereitet vor, der Mensch fuehrt aus und bestaetigt (Mail senden, vernetzen, anrufen).
   * ava    = AVA fuehrt nach ausdruecklicher Freigabe aus (z. B. Brief ueber einen Dienst).
   */
  ausfuehrung: "mensch" | "ava";
  /** Vorgaenger; null = beginnt mit der Aufnahme in die Strecke. Mehrere Stufen duerfen denselben Vorgaenger haben (laufen dann nebeneinander). */
  nach: string | null;
  /** Tage nach Erledigung des Vorgaengers (bzw. nach Aufnahme oder nach dem Ausloeser); wie sie zaehlen, sagt warteArt. */
  warteTage: number;
  /** Standard: Arbeitstage der Strecke. Eine Frist in Kalendertagen endet trotzdem an einem Arbeitstag. */
  warteArt?: "arbeitstage" | "kalendertage";
  /**
   * Ereignis im selben Kanal, das die Stufe faellig macht, statt der Erledigung des Vorgaengers
   * (z. B. "angenommen": die Nachricht ist erst dran, wenn die Kontaktanfrage angenommen wurde).
   */
  ausloeser?: string;
  /** Ereignisse, die die Stufe erledigen. Fehlt die Angabe, gilt der Standard des Kanals (ERLEDIGT_STANDARD). */
  erledigtDurch?: string[];
  /** Kontaktdaten, ohne die die Stufe nicht geht. */
  braucht?: StufenBedarf[];
  /** true = fehlt der Bedarf oder die Kontaktgrundlage, wird die Stufe uebersprungen statt den Lead in die Pruefliste zu legen. */
  optional?: boolean;
  /** Was geschieht, wenn eine benoetigte Angabe fehlt; geht `optional` vor. warten = der Lead bleibt an diesem Schritt, AVA sieht jeden Arbeitstag nach. */
  ohneAngabe?: "pruefliste" | "auslassen" | "warten";
  /** true = die Stufe laeuft nur mit dokumentierter Kontaktgrundlage fuer ihren Kanal. */
  grundlagePflicht?: boolean;
  /**
   * Kennung der Vorlage, die beim ausfuehrenden Dienst angelegt ist (z. B. ein Brief in Versendio). Gesetzt:
   * AVA schreibt fuer die Stufe nichts selbst; nach der Freigabe verschickt der Dienst genau diese Vorlage.
   */
  dienstVorlageId?: string;
  /** Workflow, der die Stufe vorbereitet (gesetzt, wenn die Strecke aus einer Vorlage stammt). */
  workflowId?: string;
  /** Wie oft die Stufe nach „nicht erreicht“ erneut faellig wird (Standard 2). */
  wiederholungen?: number;
  /** Arbeitstage bis zum naechsten Versuch (Standard 2). */
  wiederholungAbstand?: number;
}

/** Welche Ereignisse eine Stufe erledigen, wenn die Stufe nichts anderes sagt. */
export const ERLEDIGT_STANDARD: Record<string, string[]> = {
  mail: ["gesendet"],
  linkedin: ["angefragt", "gesendet"],
  brief: ["uebergeben", "zugestellt"],
  telefon: ["ergebnis"],
};
/** Fuer Kanaele ohne eigenen Standard. */
export const ERLEDIGT_SONST = ["gesendet", "erledigt"];

/** Felder des Katalogs, ueber die Kriterien und Formeln sprechen (Gateway: lib/kontaktstrecke/felder.ts). */
export type KriteriumVergleich = "gleich" | "ungleich" | "mindestens" | "hoechstens" | "groesser" | "kleiner" | "enthaelt" | "enthaelt_nicht" | "in" | "nicht_in" | "vorhanden";

export interface StreckenKriterium {
  id: string;
  /** Feld aus dem Katalog, z. B. "firma.rechtsform", "person.alter". */
  feld: string;
  vergleich: KriteriumVergleich;
  wert?: string | number | boolean | string[];
  /** true = MUSS (verfehlt → Lead scheidet aus, unbekannt → Pruefliste); false = bevorzugt (fliesst nur in den Score). */
  muss: boolean;
  /** Anzeigename, z. B. "GmbH, keine UG". */
  name?: string;
}

export type KriteriumStatus = "erfuellt" | "nicht_erfuellt" | "unbekannt";

export interface KriteriumErgebnis {
  id: string;
  feld: string;
  name?: string;
  muss: boolean;
  status: KriteriumStatus;
  wert?: string | number | boolean | null;
  /** Woher der Wert stammt, in Klartext (z. B. "Handelsregister, Abruf vom 12.12.2026"). */
  quelle?: string;
  /** Fundstelle, wenn es eine Adresse gibt. */
  quelleUrl?: string;
  geschaeftsjahr?: number;
  /** Der Wert ist nur eine Grenze (z. B. „mindestens 5 Jahre“). */
  grenze?: "mindestens" | "hoechstens";
  geprueftAm: string;
  hinweis?: string;
}

export interface ScoringDimension {
  id: string;
  name: string;
  /** Gewicht in Prozentpunkten; die Summe aller Dimensionen sollte 100 sein. */
  gewicht: number;
  /** Ausdruck ueber Katalogfelder, Ergebnis 0 bis 1 (Ausdrucks-Sprache der Workflows). */
  formel: string;
}

export interface StreckenScoring {
  dimensionen: ScoringDimension[];
  mindestScore?: number;
}

export const ANTWORT_KLASSEN = ["interesse", "einwand", "spaeter", "absage", "widerspruch", "abwesenheit", "unklar"] as const;
export type AntwortKlasse = (typeof ANTWORT_KLASSEN)[number];

/** Was eine eingeordnete Antwort oder ein Ergebnis mit dem Lead macht. */
export const WIRKUNGEN = ["nichts", "stoppen", "pausieren", "verschieben", "pruefliste", "sperren"] as const;
export type Wirkung = (typeof WIRKUNGEN)[number];

/** Standard je Antwortklasse; je Strecke aenderbar. Widerspruch sperrt immer. */
export const WIRKUNG_STANDARD: Record<AntwortKlasse, Wirkung> = {
  interesse: "stoppen",
  einwand: "pruefliste",
  spaeter: "pausieren",
  absage: "stoppen",
  widerspruch: "sperren",
  abwesenheit: "verschieben",
  unklar: "pruefliste",
};

export interface Kontaktstrecke {
  id: string;
  name: string;
  beschreibung?: string | null;
  aktiv: boolean;
  stufen: StreckenStufe[];
  kriterien: StreckenKriterium[];
  scoring?: StreckenScoring | null;
  /** Neue Leads je Arbeitstag, die in die Strecke gehen; null = alle sofort. */
  tagesziel?: number | null;
  /** Wochentage, an denen gearbeitet wird (1 = Montag … 7 = Sonntag). */
  arbeitstage: number[];
  /** Abweichungen vom Standard je Antwortklasse (ohne "widerspruch"). */
  wirkungen?: Partial<Record<AntwortKlasse, Wirkung>> | null;
  /** Tage, um die eine Abwesenheit die offenen Stufen verschiebt. */
  abwesenheitTage?: number | null;
  /** Woher neue Kandidaten kommen; ohne Angabe nimmt nur der Mensch (oder ein Ablauf) Leads auf. */
  zufuhr?: StreckenZufuhr | null;
  /** Woher die Ansprechpartner kommen: Personen des Registerblatts (Standard) oder Kontakte der Firma. */
  ansprechpartner?: "register" | "kontakte";
  /** Zuschaltbare Zusaetze; ohne Angabe ist keiner an. */
  optionen?: StreckenOptionen;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Zuschaltbare Zusaetze einer Strecke. */
export interface StreckenOptionen {
  /** Leads der laufenden Strecke stehen solange in der LinkedIn-Watchlist des Mitglieds. */
  linkedinBeobachten?: boolean;
  /** Nimmt die Person die Kontaktanfrage an, werden die offenen Stufen der anderen Kanaele angehalten. */
  annahmeHaeltAn?: boolean;
}

/** Zufuhr neuer Kandidaten: Registerfirmen mit Sitz im Umkreis eines Orts. */
export interface StreckenZufuhr {
  art: "register";
  near: string;
  radiusKm: number;
  country: "DE" | "AT" | "CH";
  /** So viele Leads sollen hoechstens gleichzeitig in Pruefung stehen. */
  inPruefung?: number;
}

/** Ergebnis eines Laufs der Zufuhr. */
export interface ZufuhrErgebnis {
  aufgenommen: Array<{ companyId: string; name: string; ort: string | null; leadId?: string }>;
  angesehen: number;
  /** Schon aus den Stammdaten aussortiert, je Grund. */
  verworfen: Record<string, number>;
  schonLead: number;
  gesperrt: number;
  nichtAktiv: number;
  erschoepft: boolean;
  grund: "aufgenommen" | "vorrat_voll" | "genug_in_pruefung" | "erschoepft" | "nichts_gefunden";
  inPruefung: number;
  vorrat: number;
  bedarf: number;
  ziele: { inPruefung: number; vorrat: number };
}

export const LEAD_STATUS = ["pruefung", "pruefliste", "ausgeschieden", "bereit", "aktiv", "pausiert", "gestoppt", "abgeschlossen"] as const;
/**
 * pruefung      Qualifizierung laeuft
 * pruefliste    ein MUSS-Kriterium ist unbekannt oder etwas braucht einen Menschen
 * ausgeschieden ein MUSS-Kriterium ist verfehlt
 * bereit        qualifiziert, wartet im Vorrat auf die Tagesfreigabe
 * aktiv         in der Strecke
 * pausiert      bis zu einem Datum angehalten (Wiedervorlage)
 * gestoppt      beendet mit Grund (Antwort, Sperre, von Hand)
 * abgeschlossen alle Stufen erledigt oder Termin vereinbart
 */
export type LeadStatus = (typeof LEAD_STATUS)[number];

export interface LeadStufenStand {
  /** Ab wann die Stufe dran ist (Datum JJJJ-MM-TT). */
  faelligAb?: string;
  /** AVA hat vorbereitet (Entwurf liegt), der Mensch ist dran. */
  vorbereitetAm?: string;
  erledigtAm?: string;
  uebersprungenAm?: string;
  grund?: string;
  /** Zahl der Versuche (z. B. Anrufe ohne Erreichen). */
  versuche?: number;
  /** Seit wann die Stufe auf eine fehlende Angabe wartet (Grund in `grund`), und wann zuletzt nachgesehen wurde. */
  wartetSeit?: string;
  geprueftAm?: string;
}

/** Dokumentierte Grundlage, einen Kanal fuer Werbung zu nutzen. */
export type Kontaktgrundlage = "einwilligung" | "bestandskunde" | "anfrage" | "mutmasslich" | "keine";

export interface KontaktLead {
  id: string;
  streckeId: string;
  companyId: string;
  companyName?: string | null;
  personId?: string | null;
  personName?: string | null;
  /** true = der Lead gilt genau dieser Person; sonst waehlt die Pruefung den Ansprechpartner der Firma. */
  personGebunden?: boolean;
  /** Mitglied, dem der Lead gehoert (actorId). */
  zustaendig: string;
  zustaendigName?: string | null;
  status: LeadStatus;
  /** Stand je Stufe (Schluessel = Stufen-ID). */
  stand: Record<string, LeadStufenStand>;
  pausiertBis?: string | null;
  stoppGrund?: string | null;
  pruefung?: KriteriumErgebnis[] | null;
  /** Verlauf der Pruefung: wann welche Datenquelle angestossen wurde, letztes Urteil. */
  pruefStand?: { angestossen?: Record<string, { am: string; versuche: number }>; zuletzt?: string; urteil?: string; begruendung?: string } | null;
  score?: number | null;
  interesse?: number | null;
  /** Grundlage je Kanal. */
  kontaktgrundlage?: Record<string, Kontaktgrundlage> | null;
  aktivAb?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Bekannte Ereignisse; je Kanal sinnvoll sind nicht alle. */
export const STRECKEN_EREIGNISSE = [
  "entwurf", // AVA hat etwas vorbereitet
  "gesendet", // Mail oder Nachricht ist raus (vom Menschen bestaetigt oder erkannt)
  "antwort", // Rueckmeldung des Kontakts, mit `klasse`
  "ruecklaeufer", // unzustellbar
  "angefragt", // Kontaktanfrage gesendet
  "angenommen", // Kontaktanfrage angenommen
  "kommentar", // Kommentar des Kontakts gesehen oder uebergeben
  "freigegeben", // Mensch hat eine Fassung freigegeben
  "uebergeben", // an einen Dienst uebergeben (Brief)
  "zugestellt", // Dienst meldet Zustellung oder Versand
  "fehler", // Dienst oder Versand gescheitert
  "ergebnis", // Anruf mit `ergebnis`
  "termin", // Termin vereinbart
  "uebersprungen", // Stufe ausgelassen, mit Grund
  "notiz",
] as const;
export type StreckenEreignis = (typeof STRECKEN_EREIGNISSE)[number] | (string & {});

export const ANRUF_ERGEBNISSE = ["erreicht", "nicht_erreicht", "termin", "spaeter", "kein_interesse", "widerspruch"] as const;
export type AnrufErgebnis = (typeof ANRUF_ERGEBNISSE)[number];

export interface KontaktAktivitaet {
  id: string;
  leadId: string;
  companyId: string;
  personId?: string | null;
  kanal: StreckenKanal;
  ereignis: StreckenEreignis;
  stufe?: string | null;
  klasse?: AntwortKlasse | null;
  ergebnis?: string | null;
  zeitpunkt: string;
  erfasstVon: "ava" | "mitglied" | "dienst";
  actorId: string;
  verfasser?: string | null;
  /** Kennung des Belegs (Message-ID-Hash, Vorgangskennung des Dienstes, Adresse eines Beitrags). */
  beleg?: string | null;
  notiz?: string | null;
  daten?: Record<string, unknown> | null;
}

export const SPERR_ARTEN = ["widerspruch", "absage", "pause", "kunde", "manuell"] as const;
export type SperrArt = (typeof SPERR_ARTEN)[number];

export interface KontaktSperre {
  id: string;
  companyId?: string | null;
  companyName?: string | null;
  personId?: string | null;
  personName?: string | null;
  /** true, wenn eine Adresse gesperrt ist (gespeichert wird nur ihr Hash). */
  adresse: boolean;
  art: SperrArt;
  /** null = alle Kanaele. */
  kanal?: StreckenKanal | null;
  /** null = unbefristet. */
  bis?: string | null;
  grund?: string | null;
  quelle?: string | null;
  actorId: string;
  createdAt: string;
}

export interface SperrPruefung {
  gesperrt: boolean;
  sperren: Array<Pick<KontaktSperre, "id" | "art" | "kanal" | "bis" | "grund">>;
  /** Lead der Organisation zu dieser Firma, falls vorhanden (Dubletten-Schutz). */
  lead?: Pick<KontaktLead, "id" | "status" | "zustaendig" | "zustaendigName" | "streckeId" | "stoppGrund" | "pausiertBis"> | null;
}

/** Eine Stufe, die fuer einen Lead dran ist. */
export interface FaelligeStufe {
  lead: KontaktLead;
  stufe: StreckenStufe;
  /** vorbereiten = AVA ist dran; warten = vorbereitet, der Mensch ist dran. */
  zustand: "vorbereiten" | "warten";
  faelligAb: string;
  /** Nur auf Wunsch und nur fuer wartende Schritte: der juengste Entwurf der Stufe. */
  entwurf?: { zeitpunkt: string; daten: Record<string, unknown> | null } | null;
}

/** Schutz vor doppelter Ausfuehrung fuer alles, was nach aussen geht. */
export interface KontaktVorgang {
  id: string;
  leadId?: string | null;
  companyId?: string | null;
  kanal: StreckenKanal;
  /** Eindeutig je Lead und Fassung (z. B. Pruefsumme des freigegebenen Dokuments). */
  schluessel: string;
  zustand: "freigegeben" | "uebergeben" | "bestaetigt" | "fehler";
  beleg?: string | null;
  fehler?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StreckenKennzahlen {
  von: string;
  bis: string;
  mitglieder: Array<{
    actorId: string;
    name: string | null;
    leads: Partial<Record<LeadStatus, number>>;
    /** Schluessel "<kanal>.<ereignis>", z. B. "mail.gesendet". */
    aktivitaeten: Record<string, number>;
    antworten: Partial<Record<AntwortKlasse, number>>;
    termine: number;
  }>;
  /** Nur mit Sicht auf alle: Vorpruefungen der Organisation im laufenden Monat (zaehlen nicht als aktive Firma). */
  vorpruefungen?: { monat: string; anzahl: number; limit: number };
}

/** Was das Protokoll von einem Werkzeug braucht, um eine Aktivitaet festzuhalten. */
export interface AktivitaetMeldung {
  kanal: StreckenKanal;
  ereignis: StreckenEreignis;
  stufe?: string;
  klasse?: AntwortKlasse;
  ergebnis?: string;
  zeitpunkt?: string;
  erfasstVon?: "ava" | "mitglied" | "dienst";
  beleg?: string;
  notiz?: string;
  daten?: Record<string, unknown>;
  /** Bei "spaeter": Datum der Wiedervorlage (JJJJ-MM-TT). */
  wiedervorlage?: string;
}

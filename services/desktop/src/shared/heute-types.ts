// Heute-Liste (docs/PLAN_DASHBOARD.md): alle Handlungen, die jetzt dran sind,
// nach Rang (Joyce 2026-12-04: keine Obergrenze, die Liste scrollt). Typen, die Hauptprozess, Vorschau und Oberflaeche teilen.

import type { AlertKind } from "./types";
import type { PersonAngaben } from "./person-dauer";

/** Wie ein Eintrag gerade steht. "entfallen" = Firma nicht mehr im Bestand. */
export type HeuteZustand = "offen" | "erledigt" | "spaeter" | "verworfen" | "entfallen";

/** Bester Weg zur Person, in dieser Guete-Reihenfolge. */
export type HeuteKanalArt = "durchwahl" | "zentrale" | "mail" | "linkedin" | "keiner";

export interface HeuteKanal {
  art: HeuteKanalArt;
  /** Nummer, Adresse oder Profil-Adresse; null bei "keiner". */
  wert: string | null;
  /** Nur Mail: wie belastbar die Adresse ist. Fehlt = bestaetigt oder vom Workflow mitgegeben. */
  pruefung?: "wahrscheinlich" | "ungeprüft";
  /** Nur Mail: Herkunft in Worten („abgeleitet (E-Mail-Muster), …“). */
  herkunft?: string;
}

/** Angaben zur Firma, nie zur Person (PM-2026-0105): sie stehen auf der Karte getrennt. */
export interface HeuteFirmenangaben {
  telefon: string | null;
  anschrift: string | null;
  /** Adresse der Firmenwebsite (http oder https); fehlt bei Eintraegen aus aelteren Versionen. */
  website?: string | null;
}

/** Ein Kontakt, der dieselbe Person sein koennte, aber nicht sicher ist (PM-2026-0098). */
export interface HeuteVielleicht {
  personId: string | null;
  name: string;
}

export interface HeutePerson {
  /** null, wenn die Person aus dem Signal stammt, aber (noch) kein Kontakt ist. */
  personId: string | null;
  name: string;
  rolle: string | null;
}

/** Warum der Nutzer einen Eintrag ablehnt; steuert, was danach passiert. */
export type HeuteAblehnGrund = "person" | "firma" | "anlass" | "kontakt";

/** Wie ein Anruf ausging; „nicht erreicht“ legt den Eintrag auf den naechsten Werktag (shared/heute-termine.ts). */
export type HeuteErgebnis = "erreicht" | "nicht_erreicht" | "termin";

export type HeuteRueckmeldung =
  | { art: "erledigt"; ergebnis?: HeuteErgebnis }
  | { art: "spaeter"; bis: string }
  | { art: "passt_nicht"; grund?: HeuteAblehnGrund };

/**
 * Was auf der Liste stehen kann: ein Anruf oder eine Entscheidung, die schon wartet.
 * „vorgemerkt“ (Umsetzungskatalog 2026-12-13, B4) sind Anrufe, die ein Workflow oder der Chat
 * ausdruecklich auf die Liste gesetzt hat; sie erscheinen als Art „anruf“ und haben in der
 * Einstellung einen eigenen Schalter.
 */
export type HeuteArt = "anruf" | "freigabe" | "lead" | "radar" | "vorgemerkt";

/** Signalart eines Eintrags: die Art der Meldung oder „vorgemerkt“ (Workflow, Chat). */
export type HeuteSignalArt = AlertKind | "vorgemerkt";

/** Liste untereinander oder Kartenstapel zum Wischen; gilt fuer Fenster und Web-App. */
export type HeuteAnsicht = "liste" | "karten";

/** Persoenliche Einstellung der Liste (userData/heute/settings.json). */
export interface HeuteEinstellungen {
  /** Liste insgesamt zeigen. */
  an: boolean;
  /** Beim Start der App mit der Liste beginnen, wenn etwas wartet. */
  startansicht: boolean;
  /** Umgestellt wird oben an der Ansicht selbst oder im Chat. */
  ansicht: HeuteAnsicht;
  arten: Record<HeuteArt, boolean>;
  /** Morgentext per Telegram (H7): nur auf Wunsch, werktags zur gewaehlten Uhrzeit ("HH:MM"). */
  telegram: { an: boolean; uhrzeit: string };
}

export const HEUTE_EINSTELLUNGEN_STANDARD: HeuteEinstellungen = {
  an: true,
  startansicht: true,
  ansicht: "liste",
  arten: { anruf: true, freigabe: true, lead: true, radar: true, vorgemerkt: true },
  telegram: { an: false, uhrzeit: "07:30" },
};

export interface HeuteEintrag {
  id: string;
  art: HeuteArt;
  /** Bei Entscheidungen (Freigabe, Leads, Radar): die Seite, auf der man entscheidet. */
  ziel?: string;
  /** Bei gebuendelten Entscheidungen: wie viele warten. */
  anzahl?: number;
  companyId: string;
  companyName: string;
  person: HeutePerson | null;
  /** Alter, Beteiligung und Dauer der Rollen (PM-2026-0090); fehlt oder null = nichts bekannt. */
  angaben?: PersonAngaben | null;
  kanal: HeuteKanal;
  /** Die uebrigen Wege (Mail, LinkedIn); die Oberflaeche zeigt alle Wege immer an derselben Stelle. */
  weitereKanaele: HeuteKanal[];
  /** Telefon und Anschrift der Firma; fehlt bei Entscheidungen und Eintraegen aus aelteren Versionen. */
  firma?: HeuteFirmenangaben | null;
  /** Fehlen Wege: Kontakte, die dieselbe Person sein koennten. */
  vielleicht?: HeuteVielleicht[];
  /** Ein Satz: der Anlass. Die Ueberschrift der Meldung, vom Heartbeat beurteilt. */
  grund: string;
  /** Die Einordnung der Meldung („warum fuer dich“), fuer „Mehr dazu“. */
  einordnung: string;
  signalArt: HeuteSignalArt;
  /** ISO: wann das Signal zur Meldung wurde (bei „vorgemerkt“: wann es zuletzt vorgemerkt wurde). */
  signalAm: string;
  quellen: Array<{ url: string; titel: string }>;
  alertId: string;
  /** Rang zum Zeitpunkt der Abfrage; hoeher = weiter oben. */
  rang: number;
}

export interface HeuteListe {
  /** Eingeschaltet und in der Organisation erlaubt; nur dann gibt es die Seite, auch ohne Eintraege. */
  an: boolean;
  /** Alle Eintraege nach Rang, ohne Obergrenze. Die Oberflaeche haelt die Reihenfolge stabil. */
  eintraege: HeuteEintrag[];
  /** Wie viele offene Anlaesse es insgesamt gibt (seit dem Wegfall der Obergrenze gleich der Zahl der Eintraege). */
  wartend: number;
  /** ISO: wann die Liste zuletzt mit den Meldungen abgeglichen wurde. */
  stand: string | null;
  /** Darf der Start der App mit der Liste beginnen (Einstellung des Nutzers)? */
  startansicht: boolean;
  ansicht: HeuteAnsicht;
  tag: HeuteTag;
}

/** Wie ein Eintrag heute bearbeitet wurde; „erledigt“ = abgehakt ohne Angabe, wie es lief. */
export type HeuteSchrittArt = "erreicht" | "termin" | "nicht_erreicht" | "erledigt" | "passt_nicht" | "spaeter";

/** Was heute schon geschafft ist: Fortschritt, Tagesbilanz, Serie und der letzte Schritt zum Zuruecknehmen. */
export interface HeuteTag {
  /** In der Reihenfolge der Bearbeitung; `anzahl` ist nur beim Verschieben aller Anrufe groesser als 1. */
  schritte: Array<{ id: string; art: HeuteSchrittArt; anzahl: number }>;
  /** Der letzte Schritt, solange er sich zuruecknehmen laesst (nur am selben Tag). */
  zurueck: { schritt: string; id: string; name: string } | null;
  /**
   * Tage in Folge, an denen etwas bearbeitet wurde (auf „morgen“ legen zaehlt nicht). Wochenenden
   * und Tage ohne offene Eintraege unterbrechen die Serie nicht.
   */
  serie: number;
}

export const HEUTE_TAG_LEER: HeuteTag = { schritte: [], zurueck: null, serie: 0 };

/** Ergebnis von „Alle Anrufe auf morgen“ (PM-2027-0124): was geschah, in Zahlen, dazu die neue Liste. */
export interface HeuteSammelErgebnis {
  liste: HeuteListe;
  /** So viele Anrufe stehen jetzt auf dem neuen Tag. */
  verschoben: number;
  /** In der Bestaetigung genannt, inzwischen aber schon abgehakt, abgelehnt oder zurueckgestellt. */
  nichtMehrOffen: number;
  /** ISO: ab wann die Anrufe wieder auf der Liste stehen. */
  wiederAb: string;
  /** Nur wenn nichts verschoben wurde, weil das Speichern scheiterte: der Satz dazu. */
  fehler?: string;
}

/** Personenbezug einer Meldung, wo das Signal ihn kennt (Heartbeat-Kandidat). */
export interface AlertBezug {
  personen: Array<{ name: string; rolle?: string | null; richtung: "neu" | "weg" | "wechsel" }>;
}

/** So lange bleibt ein unbearbeiteter Anlass auf der Liste (Messung H0). */
export const HEUTE_TAGE = 14;

// ---- Vorgemerkte Anrufe (Workflow-Schritt und Chat: heute_vormerken) --------
// Umsetzungskatalog 2026-12-13, B4 (PM-2026-0068): je Person ein eigener, einzeln
// abhakbarer Eintrag, ohne Sammelfreigabe dazwischen.

/** Standard-Ablauf eines vorgemerkten Anrufs ab Faelligkeit, in Tagen. */
export const HEUTE_VORMERKEN_ABLAUF_TAGE = 14;
/** So lange legt dieselbe Quelle einen erledigten oder abgelehnten Eintrag nicht neu an. */
export const HEUTE_VORMERKEN_SPERRE_TAGE = 90;

/** Ein Eintrag, den ein Workflow-Schritt oder der Chat auf die Liste setzen will. */
export interface HeuteVormerkung {
  companyId: string;
  companyName?: string | null;
  personId?: string | null;
  personName?: string | null;
  rolle?: string | null;
  linkedin?: string | null;
  telefon?: string | null;
  email?: string | null;
  /** Ein Satz: warum dieser Anruf jetzt dran ist. */
  anlass: string;
  /** Fundstelle (z. B. Registerbekanntmachung, Post), wenn es eine gibt. */
  quelleUrl?: string | null;
  /** ISO: erst ab dann auf der Liste. */
  faelligAb?: string | null;
  /** Nach so vielen Tagen ab Faelligkeit verschwindet der Eintrag unbearbeitet (Standard 14). */
  ablaufTage?: number | null;
}

/** Wer vorgemerkt hat: ein Workflow-Lauf oder der Nutzer im Chat. */
export type HeuteVormerkQuelle = { art: "workflow"; workflowId: string; workflowName: string; executionId: string } | { art: "chat" };

export interface HeuteVormerkErgebnis {
  /** angelegt = neu; aufgefrischt = es gab schon einen offenen Eintrag fuer Person und Firma; wieder_offen = alter Eintrag neu geoeffnet; uebersprungen = siehe grund. */
  status: "angelegt" | "aufgefrischt" | "wieder_offen" | "uebersprungen";
  companyId: string;
  companyName: string;
  person: string | null;
  /** Bei „uebersprungen“: warum, als Satz fuer den Nutzer. */
  grund?: string;
  /** Id des Eintrags auf der Heute-Liste (fuer heute_rueckmeldung). */
  id?: string;
  /** Bester Weg, sobald die Kontakte gelesen sind. */
  kanal?: HeuteKanal;
  faelligAb?: string | null;
  ablaufAm?: string;
}

// ---- Verlauf der Uebergaben (PM-2026-0097) ----------------------------------
// Was wurde wann auf die Liste gesetzt, von wem, und wie steht es heute darum?

/** Eine Uebergabe an die Liste, wie sie geschah (auch „uebersprungen“). */
export interface HeuteUebergabe {
  /** ISO: Zeitpunkt der Uebergabe. */
  am: string;
  quelle: HeuteVormerkQuelle;
  companyId: string;
  companyName: string;
  person: string | null;
  status: HeuteVormerkErgebnis["status"];
  /** Bei „uebersprungen“: warum. */
  grund?: string;
  /** Id des Eintrags auf der Liste; fehlt bei „uebersprungen“. */
  eintragId?: string;
}

/**
 * Wie es heute um den Eintrag steht:
 * offen = steht auf der Liste; spaeter = zurueckgestellt; erledigt; verworfen = als unpassend abgelehnt;
 * abgelaufen = unbearbeitet von der Liste gefallen; entfallen = Firma nicht mehr im Bestand;
 * ausgeblendet = gespeichert, aber gerade nicht sichtbar; unbekannt = nicht mehr gespeichert.
 */
export type HeuteVerlaufZustand = "offen" | "spaeter" | "erledigt" | "verworfen" | "abgelaufen" | "entfallen" | "ausgeblendet" | "unbekannt" | "keiner";

export interface HeuteVerlaufZeile extends HeuteUebergabe {
  heute: HeuteVerlaufZustand;
  /** Derselbe Stand als Satz, z. B. „erledigt am 21.12.2026 (Termin vereinbart)“. */
  heuteText: string;
}

export interface HeuteVerlauf {
  von: string;
  bis: string;
  zeilen: HeuteVerlaufZeile[];
}

// ---- Ablaeufe (Workflows) rund um jetzt -------------------------------------
// Neben den Handlungen zeigt die Liste, was AVA selbst gerade tut: was gleich
// startet, was laeuft (mit Fortschritt) und was eben fertig wurde. „Gleich“ und
// „eben“ sind dasselbe Fenster.

export const HEUTE_ABLAUF_MINUTEN = 30;

export interface HeuteAblaufAnstehend {
  workflowId: string;
  name: string;
  /** ISO: geplanter Start laut Zeitplan. */
  um: string;
}

export interface HeuteAblaufLaufend {
  executionId: string;
  workflowId: string;
  name: string;
  /** Firma des Laufs, wenn er fuer eine einzelne Firma laeuft. */
  firma: string | null;
  seit: string;
  /** laeuft = arbeitet gerade; wartet = pausiert, bis Firmen verarbeitet sind; freigabe = wartet auf den Nutzer. */
  zustand: "laeuft" | "wartet" | "freigabe";
  /** Schritt, an dem der Lauf gerade steht. */
  schritt: string | null;
  /** Abgeschlossene Schritte und Schritte insgesamt (ohne Start und Notizen). */
  fertig: number;
  gesamt: number;
  /** Nur bei „wartet“: wie viele Firmen schon verarbeitet sind und wie viele noch fehlen. */
  firmenFertig?: number;
  firmenOffen?: number;
}

export interface HeuteAblaufFertig {
  workflowId: string;
  name: string;
  /** Juengster Lauf dieser Gruppe (fuer den Sprung in den Lauf). */
  executionId: string;
  ergebnis: "erfolg" | "fehler";
  /** Wie viele Laeufe dieses Workflows im Fenster so endeten. */
  anzahl: number;
  /** ISO: Ende des juengsten Laufs. */
  beendetAm: string;
  /** Bei Fehlern: der betroffene Schritt. */
  schritt: string | null;
  /** Bei Fehlern die Ursache; bei Erfolg der Hinweis auf unvollstaendige Firmen oder einen Schritt, der alles verworfen hat. */
  text: string | null;
}

export interface HeuteAblaeufe {
  anstehend: HeuteAblaufAnstehend[];
  laufend: HeuteAblaufLaufend[];
  kuerzlich: HeuteAblaufFertig[];
  /** Laufende Laeufe ueber die gezeigten hinaus. */
  weitereLaufend: number;
}

export const HEUTE_ABLAEUFE_LEER: HeuteAblaeufe = { anstehend: [], laufend: [], kuerzlich: [], weitereLaufend: 0 };

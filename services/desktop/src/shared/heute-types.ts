// Heute-Liste (docs/PLAN_DASHBOARD.md): alle Handlungen, die jetzt dran sind,
// nach Rang (Joyce 2026-12-04: keine Obergrenze, die Liste scrollt). Typen, die Hauptprozess, Vorschau und Oberflaeche teilen.

import type { AlertKind } from "./types";

/** Wie ein Eintrag gerade steht. "entfallen" = Firma nicht mehr im Bestand. */
export type HeuteZustand = "offen" | "erledigt" | "spaeter" | "verworfen" | "entfallen";

/** Bester Weg zur Person, in dieser Guete-Reihenfolge. */
export type HeuteKanalArt = "durchwahl" | "zentrale" | "mail" | "linkedin" | "keiner";

export interface HeuteKanal {
  art: HeuteKanalArt;
  /** Nummer, Adresse oder Profil-Adresse; null bei "keiner". */
  wert: string | null;
}

export interface HeutePerson {
  /** null, wenn die Person aus dem Signal stammt, aber (noch) kein Kontakt ist. */
  personId: string | null;
  name: string;
  rolle: string | null;
}

/** Warum der Nutzer einen Eintrag ablehnt; steuert, was danach passiert. */
export type HeuteAblehnGrund = "person" | "firma" | "anlass" | "kontakt";

/** Wie ein Anruf ausging; „nicht erreicht“ legt den Eintrag auf morgen. */
export type HeuteErgebnis = "erreicht" | "nicht_erreicht" | "termin";

export type HeuteRueckmeldung =
  | { art: "erledigt"; ergebnis?: HeuteErgebnis }
  | { art: "spaeter"; bis: string }
  | { art: "passt_nicht"; grund?: HeuteAblehnGrund };

/** Was auf der Liste stehen kann: ein Anruf oder eine Entscheidung, die schon wartet. */
export type HeuteArt = "anruf" | "freigabe" | "lead" | "radar";

/** Persoenliche Einstellung der Liste (userData/heute/settings.json). */
export interface HeuteEinstellungen {
  /** Liste insgesamt zeigen. */
  an: boolean;
  /** Beim Start der App mit der Liste beginnen, wenn etwas wartet. */
  startansicht: boolean;
  arten: Record<HeuteArt, boolean>;
  /** Morgentext per Telegram (H7): nur auf Wunsch, werktags zur gewaehlten Uhrzeit ("HH:MM"). */
  telegram: { an: boolean; uhrzeit: string };
}

export const HEUTE_EINSTELLUNGEN_STANDARD: HeuteEinstellungen = {
  an: true,
  startansicht: true,
  arten: { anruf: true, freigabe: true, lead: true, radar: true },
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
  kanal: HeuteKanal;
  /** Zusaetzliche Wege (Mail, LinkedIn) fuer kleine Symbole neben dem Hauptweg. */
  weitereKanaele: HeuteKanal[];
  /** Ein Satz: der Anlass. Die Ueberschrift der Meldung, vom Heartbeat beurteilt. */
  grund: string;
  /** Die Einordnung der Meldung („warum fuer dich“), fuer „Mehr dazu“. */
  einordnung: string;
  signalArt: AlertKind;
  /** ISO: wann das Signal zur Meldung wurde. */
  signalAm: string;
  quellen: Array<{ url: string; titel: string }>;
  alertId: string;
  /** Rang zum Zeitpunkt der Abfrage; hoeher = weiter oben. */
  rang: number;
}

export interface HeuteListe {
  /** Alle Eintraege nach Rang, ohne Obergrenze. Die Oberflaeche haelt die Reihenfolge stabil. */
  eintraege: HeuteEintrag[];
  /** Wie viele offene Anlaesse es insgesamt gibt (seit dem Wegfall der Obergrenze gleich der Zahl der Eintraege). */
  wartend: number;
  /** ISO: wann die Liste zuletzt mit den Meldungen abgeglichen wurde. */
  stand: string | null;
  /** Darf der Start der App mit der Liste beginnen (Einstellung des Nutzers)? */
  startansicht: boolean;
}

/** Personenbezug einer Meldung, wo das Signal ihn kennt (Heartbeat-Kandidat). */
export interface AlertBezug {
  personen: Array<{ name: string; rolle?: string | null; richtung: "neu" | "weg" | "wechsel" }>;
}

/** So lange bleibt ein unbearbeiteter Anlass auf der Liste (Messung H0). */
export const HEUTE_TAGE = 14;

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
  /** Bei Fehlern die Ursache; bei Erfolg der Hinweis, dass ein Schritt alles verworfen hat. */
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

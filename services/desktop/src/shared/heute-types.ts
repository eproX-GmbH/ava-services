// Heute-Liste (docs/PLAN_DASHBOARD.md): hoechstens fuenf Handlungen, die jetzt
// dran sind. Typen, die Hauptprozess, Vorschau und Oberflaeche teilen.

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

export type HeuteRueckmeldung =
  | { art: "erledigt" }
  | { art: "spaeter"; bis: string }
  | { art: "passt_nicht"; grund?: HeuteAblehnGrund };

export interface HeuteEintrag {
  id: string;
  art: "anruf";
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
  /** Hoechstens fuenf, nach Rang. Die Oberflaeche haelt die Reihenfolge stabil. */
  eintraege: HeuteEintrag[];
  /** Wie viele offene Anlaesse es insgesamt gibt (auch jenseits der fuenf). */
  wartend: number;
  /** ISO: wann die Liste zuletzt mit den Meldungen abgeglichen wurde. */
  stand: string | null;
}

/** Personenbezug einer Meldung, wo das Signal ihn kennt (Heartbeat-Kandidat). */
export interface AlertBezug {
  personen: Array<{ name: string; rolle?: string | null; richtung: "neu" | "weg" | "wechsel" }>;
}

export const HEUTE_HOECHSTENS = 5;
/** So lange bleibt ein unbearbeiteter Anlass auf der Liste (Messung H0). */
export const HEUTE_TAGE = 14;

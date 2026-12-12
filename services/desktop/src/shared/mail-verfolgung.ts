// Verfolgung im Entwurfs-Postfach (docs/PLAN_KONTAKTSTRECKE.md, KS4): gemeinsame
// Typen fuer Hauptprozess, Werkzeuge und Oberflaeche. Die Verfolgung erkennt, ob ein
// von AVA abgelegter Entwurf gesendet wurde, ordnet Antworten und Ruecklaeufer zu
// und meldet sie als Ereignis. Sie sendet nie und beantwortet nie.
//
// Allgemein gehalten: hier steht nichts, was nur fuer einen Kunden gilt.

import type { AntwortKlasse } from "./kontaktstrecke-types";

/** Was die Verfolgung meldet. Vertrag mit dem Empfaenger (`VerfolgungDeps.onEreignis`). */
export interface VerfolgungEreignis {
  art: "gesendet" | "antwort" | "ruecklaeufer" | "linkedin_angenommen" | "linkedin_kommentar";
  /** ISO. */
  zeitpunkt: string;
  /** Hash der Message-ID der betreffenden Mail. */
  belegHash: string;
  /** Adresse des Kontakts (klein). */
  email?: string;
  companyId?: string;
  personId?: string;
  leadId?: string;
  stufe?: string;
  /** Nur bei "antwort". */
  klasse?: AntwortKlasse;
  begruendung?: string;
  /** Nur bei "antwort": Datum JJJJ-MM-TT (bei "spaeter" die Wiedervorlage, bei "abwesenheit" die Rueckkehr). */
  wiedervorlage?: string;
  /** Nur bei "ruecklaeufer": Statuscode und Text, gekuerzt. */
  grund?: string;
  /** Nur LinkedIn. */
  person?: string;
  profilUrl?: string;
  beitragUrl?: string;
  auszug?: string;
}

export const ENTWURF_ZUSTAENDE = ["abgelegt", "gesendet", "beantwortet", "unzustellbar"] as const;
export type EntwurfZustand = (typeof ENTWURF_ZUSTAENDE)[number];

/** Bezug eines Entwurfs, vom Aufrufer mitgegeben (alles optional). */
export interface EntwurfBezug {
  companyId?: string;
  personId?: string;
  leadId?: string;
  /** Stufe einer Strecke, z. B. "opener". */
  stufe?: string;
}

/** Kennung, die ein abgelegter Entwurf traegt. */
export interface EntwurfKennung {
  /** Neutrale Kennung aus der Kopfzeile des Entwurfs. */
  ref: string;
  /** Hash der Message-ID des Entwurfs (Beleg fuer das Protokoll). */
  belegHash: string;
}

export const VERFOLGUNG_TAKT = { standard: 15, min: 5, max: 120 } as const;

export interface VerfolgungEinstellung {
  an: boolean;
  /** Benachrichtigungen von LinkedIn mit auswerten (getrennt schaltbar). */
  linkedin: boolean;
  taktMinuten: number;
  /** Konto, fuer das eingeschaltet wurde; passt es nicht zum Entwurfs-Postfach, gilt "aus". */
  konto: string | null;
  eingeschaltetAm: string | null;
}

export interface VerfolgungZahlen {
  /** Alle Entwuerfe, die AVA abgelegt hat und noch kennt. */
  verfolgt: number;
  /** Davon noch nicht als gesendet erkannt. */
  offen: number;
  gesendet: number;
  beantwortet: number;
  unzustellbar: number;
  /** Erkannte Ereignisse, die noch nicht weitergegeben werden konnten. */
  ausstehend: number;
}

export interface VerfolgungStand {
  /** false: kein Entwurfs-Postfach oder ein Anbieter, bei dem es nicht geht. */
  verfuegbar: boolean;
  /** Klartext, wenn nicht verfuegbar. */
  grund: string | null;
  an: boolean;
  linkedin: boolean;
  taktMinuten: number;
  /** Absenderadresse des Entwurfs-Postfachs. */
  postfach: string | null;
  eingeschaltetAm: string | null;
  letzterLauf: string | null;
  letzterErfolg: string | null;
  letzterFehler: string | null;
  /** Einschraenkung im laufenden Betrieb, z. B. kein Ordner fuer gesendete Mails gefunden. */
  hinweis: string | null;
  zahlen: VerfolgungZahlen;
}

/** Ergebnis eines einzelnen Laufs. */
export interface VerfolgungLauf {
  status: "ok" | "aus" | "nicht_verfuegbar" | "pausiert" | "laeuft" | "fehler";
  /** In diesem Lauf weitergegebene Ereignisse. */
  gemeldet: number;
  /** Noch nicht weitergegeben (naechster Takt versucht es erneut). */
  ausstehend: number;
  fehler?: string;
}

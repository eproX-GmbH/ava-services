// Kontaktstrecke KS3: Feldkatalog mit Kostenstufen (docs/PLAN_KONTAKTSTRECKE.md).
//
// Kriterien und Bewertungsformeln einer Strecke sprechen ueber diese Felder. Jedes Feld
// nennt, woher es kommt und wie teuer das ist (Stufe). Die Pruefung laeuft von der
// billigsten Stufe zur teuersten und endet beim ersten verfehlten MUSS: So wird die
// teure Quelle (z. B. die Gesellschafterliste) nur fuer Firmen geholt, die alles
// Billigere schon bestanden haben. Der Katalog ist allgemein; welche Felder eine
// Strecke nutzt und mit welchen Schwellen, ist ihre Einstellung.

import type { Beginn } from "../gesellschafter-seit";

export const FELD_STUFEN = [
  { stufe: 0, id: "stammdaten", name: "Stammdaten", beschreibung: "Name, Rechtsform, Registerart, Sitz; ohne Abruf vorhanden" },
  { stufe: 1, id: "register", name: "Registerabruf", beschreibung: "Geschäftsführung mit Geburtsjahr, Gründung, Gegenstand" },
  { stufe: 2, id: "gesellschafter", name: "Gesellschafterliste und Abdruck", beschreibung: "Gesellschafter mit Anteilen, Bestelldatum der Geschäftsführung" },
  { stufe: 3, id: "abschluss", name: "Jahresabschluss", beschreibung: "Kennzahlen aus veröffentlichten Abschlüssen" },
  { stufe: 4, id: "kontakt", name: "Kontaktdaten", beschreibung: "Mail-Adresse mit Prüfstand, LinkedIn-Profil, Telefon" },
] as const;

export type FeldStufe = 0 | 1 | 2 | 3 | 4;
export type FeldTyp = "text" | "zahl" | "ja_nein";
export type FeldBereich = "firma" | "person" | "finanzen" | "kontakt";

export interface FeldDefinition {
  id: string;
  name: string;
  typ: FeldTyp;
  stufe: FeldStufe;
  bereich: FeldBereich;
  beschreibung: string;
  /** Werte, die das Feld annehmen kann (zur Hilfe beim Einrichten). */
  werte?: string[];
}

const f = (id: string, name: string, typ: FeldTyp, stufe: FeldStufe, beschreibung: string, werte?: string[]): FeldDefinition => ({
  id,
  name,
  typ,
  stufe,
  bereich: id.split(".")[0] as FeldBereich,
  beschreibung,
  ...(werte ? { werte } : {}),
});

/** Rechtsformen, wie sie das Feld firma.rechtsform liefert. */
export const RECHTSFORMEN = ["GmbH", "UG", "gGmbH", "GmbH & Co. KG", "UG & Co. KG", "AG", "SE", "KGaA", "KG", "OHG", "GbR", "eG", "e.K.", "e.V.", "Stiftung", "PartG", "Ltd.", "sonstige"];

export const FELDER: FeldDefinition[] = [
  // Stufe 0: ohne Abruf
  f("firma.rechtsform", "Rechtsform", "text", 0, "Aus dem Registernamen abgeleitet", RECHTSFORMEN),
  f("firma.registerart", "Registerart", "text", 0, "HRB, HRA, GnR, PR, VR", ["HRB", "HRA", "GnR", "PR", "VR"]),
  f("firma.aktiv", "Im Register aktiv", "ja_nein", 0, "Nicht gelöscht, nicht in Liquidation"),
  f("firma.land", "Land", "text", 0, "Kürzel des Registerlandes", ["DE", "AT", "CH", "UK", "NO", "FI"]),
  f("firma.bundesland", "Bundesland", "text", 0, "Bundesland des Sitzes"),
  f("firma.ort", "Ort", "text", 0, "Sitz laut Register"),
  f("firma.plz", "Postleitzahl", "text", 0, "Postleitzahl des Sitzes"),
  // Stufe 1: Registerabruf
  f("firma.gruendungsjahr", "Gründungsjahr", "zahl", 1, "Jahr der Gründung bzw. ersten Eintragung"),
  f("firma.alterJahre", "Alter der Firma in Jahren", "zahl", 1, "Volle Jahre seit Gründung bzw. erster Eintragung"),
  f("firma.stammkapital", "Stamm- oder Grundkapital in Euro", "zahl", 1, "Laut Register"),
  f("firma.geschaeftsfuehrer", "Zahl der Geschäftsführer", "zahl", 1, "Aktuell eingetragene Geschäftsführer oder Vorstände"),
  f("person.rolle", "Rolle der Person", "text", 1, "Rolle laut Register", ["Geschäftsführer", "Vorstand", "Prokurist", "Inhaber", "persönlich haftender Gesellschafter"]),
  f("person.istOrgan", "Person gehört zur Geschäftsleitung", "ja_nein", 1, "Geschäftsführer, Vorstand, Inhaber oder persönlich haftender Gesellschafter laut Register; Prokuristen zählen nicht"),
  f("person.position", "Position der Person", "text", 4, "Position laut Kontaktdaten der Firma; nur bei Ansprechpartnern aus den Kontakten", ["Einkaufsleitung", "Vertriebsleitung", "Personalleitung", "IT-Leitung"]),
  f("person.geburtsjahr", "Geburtsjahr", "zahl", 1, "Aus dem Register; nie geschätzt"),
  f("person.alter", "Alter der Person in Jahren", "zahl", 1, "Aus dem Geburtsdatum im Register; nie geschätzt"),
  // Stufe 2: Gesellschafterliste und chronologischer Abdruck
  f("person.rolleSeitJahre", "Jahre in der Rolle", "zahl", 2, "Volle Jahre seit der Bestellung laut chronologischem Abdruck"),
  f("person.istGesellschafter", "Person ist Gesellschafter", "ja_nein", 2, "Laut Gesellschafterliste"),
  f("person.anteilProzent", "Anteil der Person in Prozent", "zahl", 2, "Laut Gesellschafterliste"),
  f("person.beherrschend", "Beherrschende Beteiligung", "ja_nein", 2, "Anteil über 50 Prozent"),
  f("person.mittelbarBeteiligt", "Person ist mittelbar beteiligt", "ja_nein", 2, "Über eine zwischengeschaltete Firma (Holding) laut deren Gesellschafterliste"),
  f("person.anteilMittelbarProzent", "Mittelbarer Anteil der Person in Prozent", "zahl", 2, "Durchgerechnet über die Gesellschafterlisten der beteiligten Firmen"),
  f("person.beteiligt", "Person ist beteiligt (unmittelbar oder mittelbar)", "ja_nein", 2, "Selbst Gesellschafter oder über eine eigene Firma beteiligt"),
  f("person.anteilGesamtProzent", "Gesamtanteil der Person in Prozent", "zahl", 2, "Unmittelbarer plus mittelbarer Anteil"),
  f("firma.gesellschafter", "Zahl der Gesellschafter", "zahl", 2, "Laut Gesellschafterliste"),
  f("firma.gesellschafterlisteSicher", "Gesellschafterliste sicher gelesen", "ja_nein", 2, "Zwei unabhängige Lesungen stimmen überein"),
  // Stufe 3: Jahresabschluss
  f("finanzen.geschaeftsjahr", "Jüngstes Geschäftsjahr", "zahl", 3, "Jahr des jüngsten veröffentlichten Abschlusses"),
  f("finanzen.umsatz", "Umsatzerlöse in Euro", "zahl", 3, "Nur wenn im Abschluss ausgewiesen"),
  f("finanzen.jahresergebnis", "Jahresergebnis in Euro", "zahl", 3, "Überschuss positiv, Fehlbetrag negativ; nur wenn ausgewiesen"),
  f("finanzen.ergebnisPositivJahre", "Jahre mit positivem Ergebnis", "zahl", 3, "Zahl der letzten drei Geschäftsjahre mit ausgewiesenem Überschuss"),
  f("finanzen.bilanzsumme", "Bilanzsumme in Euro", "zahl", 3, "Jüngster Abschluss"),
  f("finanzen.eigenkapital", "Eigenkapital in Euro", "zahl", 3, "Jüngster Abschluss; negativ bei nicht gedecktem Fehlbetrag"),
  f("finanzen.eigenkapitalquote", "Eigenkapitalquote in Prozent", "zahl", 3, "Eigenkapital geteilt durch Bilanzsumme"),
  f("finanzen.liquideMittel", "Liquide Mittel in Euro", "zahl", 3, "Kassenbestand und Guthaben bei Kreditinstituten"),
  f("finanzen.rueckstellungen", "Rückstellungen in Euro", "zahl", 3, "Summe der Rückstellungen"),
  f("finanzen.pensionsrueckstellungen", "Pensionsrückstellungen in Euro", "zahl", 3, "Nur wenn gesondert ausgewiesen"),
  f("finanzen.mitarbeiter", "Mitarbeiterzahl", "zahl", 3, "Laut Abschluss"),
  // Stufe 4: Kontaktdaten
  f("kontakt.email", "Mail-Adresse vorhanden", "ja_nein", 4, "Geschäftliche Adresse der Person"),
  f("kontakt.emailStatus", "Prüfstand der Mail-Adresse", "text", 4, "Ergebnis der Adressprüfung", ["bestätigt", "wahrscheinlich", "ungeprüft", "abgelehnt"]),
  f("kontakt.linkedin", "LinkedIn-Profil vorhanden", "ja_nein", 4, "Profil der Person"),
  f("kontakt.linkedinSicher", "LinkedIn-Profil sicher zugeordnet", "ja_nein", 4, "Name und Firma stimmen überein"),
  f("kontakt.telefon", "Telefonnummer vorhanden", "ja_nein", 4, "Durchwahl, Mobil oder Zentrale"),
  f("firma.website", "Website vorhanden", "ja_nein", 4, "Bestätigte Website der Firma"),
];

const INDEX = new Map(FELDER.map((x) => [x.id, x]));
export const feld = (id: string): FeldDefinition | undefined => INDEX.get(id);

/** Ein gelesener Wert mit Herkunft. `wert: null` heisst: abgerufen, aber nicht bekannt. */
export interface FeldWert {
  wert: string | number | boolean | null;
  /** Herkunft in Klartext, z. B. „Handelsregister, Abruf vom 12.12.2026“. */
  quelle?: string;
  quelleUrl?: string;
  geschaeftsjahr?: number;
  hinweis?: string;
  /**
   * Der Wert ist nur eine Grenze: „mindestens“ = der wahre Wert ist mindestens so gross
   * (z. B. Dauer im Amt, gerechnet ab der ersten Nennung im Register), „hoechstens“ = hoechstens
   * so gross. Ein Kriterium gilt dann nur als entschieden, wenn die Grenze es sicher entscheidet.
   */
  grenze?: "mindestens" | "hoechstens";
}
export type FeldWerte = Record<string, FeldWert>;

/** Stand einer Datenquelle fuer eine Firma. */
export type QuellenStand = "da" | "fehlt" | "laeuft" | "nicht_moeglich";

/** Woher die moeglichen Ansprechpartner einer Firma kommen. */
export type PersonenQuelle = "register" | "kontakte";

export interface PersonKandidat {
  /** Kennung der Person, wenn es sie in den Stammdaten gibt. */
  personId?: string;
  name: string;
  /** Felder des Bereichs person.* und kontakt.* fuer diese Person. */
  werte: FeldWerte;
  /** Beginn der Organstellung und der unmittelbaren Beteiligung (B34, lib/gesellschafter-seit.ts). */
  seit?: { geschaeftsfuehrer: Beginn | null; gesellschafter: Beginn | null };
  /**
   * Die Gesellschafterliste nennt jemanden, bei dem vieles auf diese Person deutet, aber Name oder
   * Geburtsdatum weicht ab (B34, PM-2026-0080). Nicht zusammengefuehrt; ein Mensch prueft es.
   */
  abweichung?: Abweichung;
  /**
   * Eintrag dieser Person in den Kontaktdaten der Firma (B34, PM-2026-0089). Der Name kann kuerzer
   * sein als im Register; wer etwas zur Person nachtraegt, nutzt ihn, damit kein zweiter Eintrag entsteht.
   */
  kontakt?: { personId: string; name: string };
}

export interface Abweichung {
  was: "schreibweise" | "nachname" | "geburtsdatum";
  /** Name im Registerblatt. */
  registerName: string;
  /** Name in der Gesellschafterliste. */
  listenName: string;
  /** Anteil, den die Liste diesem Namen zuschreibt; null = nicht genannt. */
  anteilProzent: number | null;
  /** Firma, deren Liste den Namen fuehrt; null = die Firma selbst. */
  ueberFirma: string | null;
}

export interface FirmenDaten {
  companyId: string;
  name: string | null;
  /** Felder der Bereiche firma.* und finanzen.* (und kontakt.*, soweit sie die Firma betreffen). */
  werte: FeldWerte;
  /** Moegliche Ansprechpartner (Personen des Registerblatts oder Kontakte der Firma), jeweils mit ihren Feldern. */
  personen: PersonKandidat[];
  /** Woher die Ansprechpartner stammen; ohne Angabe aus dem Register. */
  personenAus?: PersonenQuelle;
  /** Was je Stufe vorliegt; "fehlt" = noch nie abgerufen, "laeuft" = Abruf unterwegs. */
  stand: Record<FeldStufe, QuellenStand>;
  /**
   * Firmen der Beteiligungskette (Holdings), deren Gesellschafterliste sich nachholen laesst;
   * solange sie fehlt, ist die mittelbare Beteiligung nicht entscheidbar (B16).
   */
  ketteOffen?: Array<{ companyId: string; name: string }>;
}

/** Hoechste Stufe, die eine Menge von Feldern braucht. */
export function hoechsteStufe(feldIds: string[]): FeldStufe {
  let max: FeldStufe = 0;
  for (const id of feldIds) {
    const d = INDEX.get(id);
    if (d && d.stufe > max) max = d.stufe;
  }
  return max;
}

// Dokument aus Vorlage: gemeinsame Typen und Pruefschemata.
//
// Ein Dokument besteht aus einer Gestaltung (Vorlage: Ruecksendeangabe,
// Absenderblock, Fusszeile, Schrift, optional Briefbogen) und dem Inhalt eines
// Vorgangs (Anschrift, Betreff, Anrede, Bausteine in fester Reihenfolge, Gruss).
// Nichts davon ist an einen Kunden gebunden: alles Kundenspezifische steht in
// der Vorlage, die der Nutzer selbst anlegt.

import * as yup from "yup";

export const SCHRIFTARTEN = ["helvetica", "times", "courier"] as const;
export type Schriftart = (typeof SCHRIFTARTEN)[number];

export const BRIEFBOGEN_TYPEN = ["pdf", "png", "jpg"] as const;
export type BriefbogenTyp = (typeof BRIEFBOGEN_TYPEN)[number];

/** Briefbogen liegt hinter jeder Seite oder nur hinter der ersten. */
export const BRIEFBOGEN_SEITEN = ["alle", "erste"] as const;
export type BriefbogenSeiten = (typeof BRIEFBOGEN_SEITEN)[number];

export const RECHEN_FORMATE = ["eur", "zahl", "prozent", "text"] as const;
export type RechenFormat = (typeof RECHEN_FORMATE)[number];

// ---- Bausteine --------------------------------------------------------------

export interface AbsatzBaustein {
  art: "absatz";
  text: string;
  fett?: boolean;
}

export interface TabellenBaustein {
  art: "tabelle";
  titel?: string | null;
  /** Kopfzeile; ohne Angabe hat die Tabelle keine. */
  kopf?: string[];
  zeilen: string[][];
  /** Spalten (ab 0), die rechtsbuendig stehen. Ohne Angabe: Spalten, die nur Zahlen tragen. */
  rechtsbuendig?: number[];
}

export interface QrBaustein {
  art: "qr";
  inhalt: string;
  beschriftung?: string | null;
  /** Kantenlaenge samt Ruhezone, Standard 30 mm. */
  groesseMm?: number;
}

export interface TrennlinieBaustein {
  art: "trennlinie";
}

export type Baustein = AbsatzBaustein | TabellenBaustein | QrBaustein | TrennlinieBaustein;

// ---- Rechenblatt ------------------------------------------------------------

export interface RechenblattZeile {
  /** Name, unter dem spaetere Zeilen diesen Wert verwenden. */
  id: string;
  bezeichnung: string;
  /** Ausdruck in der Sprache der Workflows, ohne geschweifte Klammern. */
  formel: string;
  format: RechenFormat;
  /** Zwischenwert: wird berechnet, steht aber nicht in der Tabelle. */
  ausblenden?: boolean;
}

export type Rechenblatt = RechenblattZeile[];

/** Rechenblatt mit Namen, so wie es an einer Vorlage haengt. */
export interface BenanntesRechenblatt {
  name: string;
  titel?: string | null;
  zeilen: Rechenblatt;
}

export type RechenEingaben = Record<string, number | string | boolean | null | undefined>;

// ---- Gestaltung -------------------------------------------------------------

export interface SchriftAngabe {
  art: Schriftart;
  /** Schriftgroesse des Flusstexts in Punkt. */
  groesse: number;
}

/** Was eine Vorlage an Gestaltung festlegt (ohne Datei und ohne Verwaltungsfelder). */
export interface VorlagenGestaltung {
  /** Kleine Absenderzeile ueber der Anschrift im Fensterfeld. */
  ruecksendeangabe: string | null;
  /** Zeilen rechts neben dem Anschriftfeld (Absender, Kontakt, Zeichen). */
  absenderblock: string[];
  /** Spalten der Fusszeile, jede Spalte eine Liste von Zeilen. */
  fusszeile: string[][];
  schrift: SchriftAngabe;
  /** Falz- und Lochmarken am linken Rand zeichnen. */
  marken: boolean;
  /** Oberer Rand ab der zweiten Seite in mm. */
  randObenFolgeseitenMm: number;
  /** Unterer Rand in mm; die Fusszeile braucht bei Bedarf mehr. */
  randUntenMm: number;
}

export const STANDARD_GESTALTUNG: VorlagenGestaltung = {
  ruecksendeangabe: null,
  absenderblock: [],
  fusszeile: [],
  schrift: { art: "helvetica", groesse: 11 },
  marken: true,
  randObenFolgeseitenMm: 25,
  randUntenMm: 20,
};

export interface BriefbogenDatei {
  bytes: Uint8Array;
  typ: BriefbogenTyp;
  seiten: BriefbogenSeiten;
}

/** Gestaltung, wie `dokumentErzeugen` sie erwartet: alle Felder optional, Briefbogen als Bytes. */
export interface VorlageFuerErzeugung extends Partial<VorlagenGestaltung> {
  briefbogen?: BriefbogenDatei | null;
}

// ---- Eingabe der Erzeugung --------------------------------------------------

export interface DokumentEingabe {
  vorlage?: VorlageFuerErzeugung | null;
  /** Anschrift im Fensterfeld, eine Zeile je Eintrag. Ohne Anschrift entfaellt das Feld. */
  empfaenger?: string[];
  /** Zusaetze ueber der Anschrift, z. B. "Einschreiben" (hoechstens drei Zeilen). */
  vermerke?: string[];
  ortDatum?: string | null;
  betreff?: string | null;
  anrede?: string | null;
  /** Bausteine in der Reihenfolge, in der sie im Text stehen. */
  inhalt: Baustein[];
  grussformel?: string | null;
  /** Zeile(n) unter dem Platz fuer die Unterschrift. */
  unterschrift?: string | string[] | null;
  /** Titel in den Eigenschaften der Datei; Standard ist der Betreff. */
  titel?: string | null;
  /**
   * Erstellungsdatum in den Eigenschaften der Datei. Ohne Angabe steht dort ein
   * fester Wert, damit gleiche Eingabe dieselbe Pruefsumme ergibt.
   */
  erstelltAm?: Date | string | null;
}

// ---- Pruefschemata (yup) ----------------------------------------------------

// Die Meldungen landen beim Nutzer (ueber das Werkzeug), darum deutsch und ohne Feldpfade.
const zeile = (max: number) => yup.string().max(max, `Eine Zeile darf höchstens ${max} Zeichen lang sein.`);
const mm = (was: string) => yup.number().typeError(`${was}: bitte eine Zahl in mm angeben.`).min(10, `${was}: mindestens 10 mm.`).max(80, `${was}: höchstens 80 mm.`);

export const SCHRIFT_SCHEMA = yup.object({
  art: yup.string().oneOf([...SCHRIFTARTEN], `Als Schrift gibt es ${SCHRIFTARTEN.join(", ")}.`).required("Die Schrift fehlt."),
  groesse: yup.number().typeError("Die Schriftgröße muss eine Zahl sein.").min(8, "Die Schriftgröße liegt zwischen 8 und 14 Punkt.").max(14, "Die Schriftgröße liegt zwischen 8 und 14 Punkt.").required("Die Schriftgröße fehlt."),
});

/** Name einer Zeile bzw. Eingangsgroesse: Buchstaben, Ziffern, Unterstrich; nicht mit Ziffer beginnen. */
export const NAME_RE = /^[A-Za-z_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F][A-Za-z0-9_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F]*$/;

export const RECHENZEILE_SCHEMA = yup.object({
  id: yup
    .string()
    .trim()
    .max(60, "Der Name einer Zeile darf höchstens 60 Zeichen lang sein.")
    .matches(NAME_RE, "Der Name einer Zeile darf nur Buchstaben, Ziffern und Unterstriche enthalten und nicht mit einer Ziffer beginnen.")
    .required("Jede Zeile eines Rechenblatts braucht einen Namen (id)."),
  bezeichnung: yup.string().trim().max(200, "Die Bezeichnung einer Zeile darf höchstens 200 Zeichen lang sein.").required("Jede Zeile eines Rechenblatts braucht eine Bezeichnung."),
  formel: yup.string().trim().max(1000, "Eine Formel darf höchstens 1000 Zeichen lang sein.").required("Jede Zeile eines Rechenblatts braucht eine Formel."),
  format: yup.string().oneOf([...RECHEN_FORMATE], `Als Format gibt es ${RECHEN_FORMATE.join(", ")}.`).required("Jede Zeile eines Rechenblatts braucht ein Format."),
  ausblenden: yup.boolean().optional(),
});

export const RECHENBLATT_SCHEMA = yup.object({
  name: yup.string().trim().max(60, "Der Name eines Rechenblatts darf höchstens 60 Zeichen lang sein.").required("Jedes Rechenblatt braucht einen Namen."),
  titel: yup.string().trim().max(200, "Der Titel eines Rechenblatts darf höchstens 200 Zeichen lang sein.").nullable().optional(),
  zeilen: yup.array().of(RECHENZEILE_SCHEMA.required()).min(1, "Ein Rechenblatt braucht mindestens eine Zeile.").max(60, "Ein Rechenblatt hat höchstens 60 Zeilen.").required("Ein Rechenblatt braucht Zeilen."),
});

export const GESTALTUNG_SCHEMA = yup.object({
  ruecksendeangabe: yup.string().trim().max(200, "Die Rücksendeangabe darf höchstens 200 Zeichen lang sein.").nullable().defined(),
  absenderblock: yup.array().of(zeile(120).defined()).max(14, "Der Absenderblock hat höchstens 14 Zeilen.").required(),
  fusszeile: yup.array().of(yup.array().of(zeile(120).defined()).max(8, "Eine Spalte der Fußzeile hat höchstens 8 Zeilen.").required()).max(4, "Die Fußzeile hat höchstens 4 Spalten.").required(),
  schrift: SCHRIFT_SCHEMA.required(),
  marken: yup.boolean().required(),
  randObenFolgeseitenMm: mm("Oberer Rand ab Seite 2").required(),
  randUntenMm: mm("Unterer Rand").required(),
});

/** Fliesstext mit Leerzeilen zwischen den Absaetzen → Absatz-Bausteine. */
export function absaetzeAusText(text: string): AbsatzBaustein[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .map((t) => ({ art: "absatz" as const, text: t }));
}

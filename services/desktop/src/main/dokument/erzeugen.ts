// Dokument aus Vorlage: erzeugt ein PDF fuer Geschaeftsbriefe und aehnliche
// Dokumente. Reines JavaScript (pdf-lib, qrcode-generator), ohne Electron und
// ohne native Teile; laeuft in der Desktop-App wie im Server.
//
// Aufbau nach DIN 5008 Form B fuer A4:
//   - Anschriftfeld fuer das Fensterkuvert: links 25 mm, oben 45 mm, 85 x 45 mm.
//     Die ersten 5 mm tragen die Ruecksendeangabe, darunter stehen bis zu neun
//     Zeilen (Vermerke direkt ueber der Anschrift). Geschrieben wird hoechstens
//     80 mm breit, damit der Text auch im Feld der Norm (20 bis 105 mm) bleibt.
//   - Falzmarken bei 105 und 210 mm, Lochmarke bei 148,5 mm.
//   - Raender links 25 mm, rechts 20 mm; Seitenzahl ab zwei Seiten.
//
// Grundsaetze:
//   - Text laeuft nie ins Anschriftfeld und nie aus dem Blatt. Jede Zeile wird
//     vor dem Schreiben gemessen und gegen ihre Zone geprueft (pruefeImBlatt).
//   - Die Standardschriften kennen nur WinAnsi. Zeichen ausserhalb werden
//     ersetzt statt den Lauf abzubrechen; das Ergebnis nennt die Ersetzungen.
//   - Gleiche Eingabe ergibt dieselben Bytes: festes Datum in den Eigenschaften,
//     keine Zufallswerte, keine Uhrzeit. Die Pruefsumme ist damit der Ausweis
//     genau einer Fassung.

import { createHash } from "node:crypto";
import { PDFDocument, StandardFonts, rgb, type PDFEmbeddedPage, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import qrcode from "qrcode-generator";
import {
  STANDARD_GESTALTUNG,
  type Baustein,
  type BriefbogenTyp,
  type DokumentEingabe,
  type QrBaustein,
  type Schriftart,
  type TabellenBaustein,
  type VorlagenGestaltung,
} from "./typen";

// ---- Masse (mm, Ursprung oben links) ----------------------------------------

export const DIN5008_B = Object.freeze({
  seite: Object.freeze({ breiteMm: 210, hoeheMm: 297 }),
  rand: Object.freeze({ linksMm: 25, rechtsMm: 20 }),
  anschrift: Object.freeze({ linksMm: 25, obenMm: 45, breiteMm: 85, hoeheMm: 45, ruecksendeHoeheMm: 5, textBreiteMm: 80, zeilen: 9 }),
  /** Zone rechts neben dem Anschriftfeld fuer den Absenderblock. */
  absender: Object.freeze({ linksMm: 125, obenMm: 50, untenMm: 90 }),
  falzmarkenMm: Object.freeze([105, 210] as const),
  lochmarkeMm: 148.5,
  /** Erste Textzeile der ersten Seite: mit Datum, ohne Datum. */
  textObenMm: Object.freeze({ mitDatum: 95, ohneDatum: 103.5 }),
});

const PT_JE_MM = 72 / 25.4;
const pt = (mm: number): number => mm * PT_JE_MM;
const inMm = (punkte: number): number => punkte / PT_JE_MM;
const rund = (n: number): number => Math.round(n * 1000) / 1000;

const ZEILENFAKTOR = 1.25;
const MAX_SEITEN = 60;
/** Festes Datum in den Eigenschaften der Datei, solange keines mitgegeben wird. */
const FESTES_DATUM = new Date(Date.UTC(2000, 0, 1, 0, 0, 0));
const SCHWARZ = rgb(0, 0, 0);
const GRAU = rgb(0.35, 0.35, 0.35);
const HELLGRAU = rgb(0.7, 0.7, 0.7);
const WEISS = rgb(1, 1, 1);

// ---- Ergebnis ---------------------------------------------------------------

export type LayoutBereich =
  | "ruecksendeangabe"
  | "vermerk"
  | "anschrift"
  | "absender"
  | "datum"
  | "betreff"
  | "anrede"
  | "text"
  | "tabelle"
  | "qr"
  | "gruss"
  | "unterschrift"
  | "fuss"
  | "seitenzahl";

export interface LayoutElement {
  /** Seitennummer ab 1. */
  seite: number;
  bereich: LayoutBereich;
  text: string;
  xMm: number;
  /** Oberkante der Zeile, von der Blattoberkante gemessen. */
  yMm: number;
  breiteMm: number;
  hoeheMm: number;
  groesse: number;
}

export interface DokumentLayout {
  /** Anschriftfeld, wie es gesetzt wurde; null, wenn das Dokument keine Anschrift traegt. */
  anschriftfeld: { xMm: number; yMm: number; breiteMm: number; hoeheMm: number; ruecksendeHoeheMm: number; textBreiteMm: number } | null;
  raender: { linksMm: number; rechtsMm: number; textUntenMm: number };
  elemente: LayoutElement[];
  marken: Array<{ seite: number; art: "falz" | "loch"; yMm: number }>;
  qrCodes: Array<{ seite: number; xMm: number; yMm: number; groesseMm: number; module: number }>;
  tabellen: Array<{ seite: number; xMm: number; yMm: number; breiteMm: number; spalten: Array<{ xMm: number; breiteMm: number; rechts: boolean }> }>;
}

export interface DokumentErgebnis {
  pdf: Buffer;
  seiten: number;
  /** sha256 der PDF-Bytes, hexadezimal. */
  pruefsumme: string;
  layout: DokumentLayout;
  /** Zeichen, die die Schrift nicht kennt und die ersetzt wurden (je Zeichen einmal). */
  ersetzteZeichen: string[];
}

// ---- Zeichen ----------------------------------------------------------------

/** Ersetzungen ohne Bedeutungsverlust (Leerzeichen, Striche, unsichtbare Zeichen): werden nicht gemeldet. */
const STILLER_ERSATZ: Record<string, string> = {
  "\u00AD": "", // weiches Trennzeichen
  "\u200B": "", "\u200C": "", "\u200D": "", "\u2060": "", "\uFEFF": "",
  "\u2002": " ", "\u2003": " ", "\u2004": " ", "\u2005": " ", "\u2006": " ", "\u2007": " ", "\u2008": " ", "\u2009": " ", "\u200A": " ", "\u202F": "\u00A0", "\u3000": " ",
  "\u2010": "-", "\u2011": "-", "\u2012": "\u2013", "\u2015": "\u2014", "\u2212": "-", "\u2043": "-",
  "\u2032": "'", "\u2033": "\"", "\u201B": "\u2018", "\u201F": "\u201C",
};

/** Gezielte Ersetzungen fuer Zeichen, die in WinAnsi fehlen; das Ergebnis nennt sie. */
const ERSATZ: Record<string, string> = {
  "\u2190": "<-", "\u2192": "->", "\u2194": "<->", "\u21D0": "<=", "\u21D2": "=>",
  "\u2264": "<=", "\u2265": ">=", "\u2260": "!=", "\u2248": "~",
  "\u2713": "x", "\u2714": "x", "\u2610": "[ ]", "\u2611": "[x]", "\u2612": "[x]",
  "\u2023": "\u2022", "\u25CF": "\u2022", "\u25A0": "\u2022", "\u25AA": "\u2022", "\u2219": "\u00B7", "\u25E6": "o",
  "\u2116": "Nr.", "\u1E9E": "SS",
  "\u0141": "L", "\u0142": "l", "\u0110": "D", "\u0111": "d", "\u0126": "H", "\u0127": "h", "\u0131": "i", "\u0259": "e",
};

/** Unicode-Zeilen- und Absatztrenner (U+2028, U+2029), wie sie beim Kopieren aus Textprogrammen entstehen. */
const ZEILENTRENNER = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, "g");

class Zeichensatz {
  private readonly erlaubt: Set<number>;
  readonly ersetzt = new Set<string>();

  constructor(font: PDFFont) {
    this.erlaubt = new Set(font.getCharacterSet());
  }

  /** Liefert Text, den die Schrift sicher kodieren kann. Zeilenumbrueche bleiben. */
  bereinigen(roh: string | null | undefined): string {
    if (!roh) return "";
    const text = roh.normalize("NFC").replace(/\r\n?/g, "\n").replace(ZEILENTRENNER, "\n").replace(/\t/g, "    ");
    let out = "";
    for (const z of text) {
      if (z === "\n") {
        out += z;
        continue;
      }
      const cp = z.codePointAt(0)!;
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue; // Steuerzeichen
      const still = STILLER_ERSATZ[z];
      if (still !== undefined) {
        out += still;
        continue;
      }
      if (this.erlaubt.has(cp)) {
        out += z;
        continue;
      }
      const fest = ERSATZ[z];
      if (fest !== undefined) {
        this.ersetzt.add(z);
        out += fest;
        continue;
      }
      // Kombinierende und unsichtbare Zeichen: ersatzlos weg. Bildzeichen ebenso, aber gemeldet.
      if (/[\p{M}\p{Cf}]/u.test(z) || (cp >= 0xfe00 && cp <= 0xfe0f)) continue;
      if (/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(z)) {
        this.ersetzt.add(z);
        continue;
      }
      // Zerlegen: "č" → "c", "ﬁ" → "fi", "①" → "1".
      let zerlegt = "";
      for (const t of z.normalize("NFKD")) {
        const tc = t.codePointAt(0)!;
        if (this.erlaubt.has(tc)) zerlegt += t;
      }
      this.ersetzt.add(z);
      out += zerlegt || "?";
    }
    return out;
  }
}

const EURO = "€";
/**
 * Luft hinter dem Eurozeichen, in Bruchteilen der Schriftgroesse. Die Standardschriften
 * liegen nicht in der Datei; die Vorschau von macOS und poppler zeichnen das Eurozeichen
 * von Helvetica und Times breiter, als seine Laufweite ist, sodass es am folgenden Zeichen
 * klebt ("5 €je Monat", gemessen 2026-12-12). Der kleine Nachlauf verhindert das und faellt
 * in Programmen mit richtigem Zeichen kaum auf. Courier ist nicht betroffen (feste Breite).
 */
const EURO_NACHLAUF = 0.11;

/** Breite ohne Unterschneidung: so, wie die Zeile im PDF tatsaechlich laeuft. */
class Messung {
  private readonly breiten = new Map<string, number>();

  constructor(
    readonly font: PDFFont,
    /** Zusaetzlicher Vorschub nach einem Eurozeichen, dem noch etwas folgt (Anteil der Schriftgroesse). */
    readonly euroNachlauf: number = 0,
  ) {}

  /** Summe der Zeichenbreiten, ohne Nachlauf. */
  roh(text: string, groesse: number): number {
    let summe = 0;
    for (const z of text) {
      let b = this.breiten.get(z);
      if (b === undefined) {
        b = this.font.widthOfTextAtSize(z, 1000);
        this.breiten.set(z, b);
      }
      summe += b;
    }
    return (summe * groesse) / 1000;
  }

  breite(text: string, groesse: number): number {
    let nachlaeufe = 0;
    if (this.euroNachlauf > 0) for (let i = text.indexOf(EURO); i >= 0 && i < text.length - 1; i = text.indexOf(EURO, i + 1)) nachlaeufe++;
    return this.roh(text, groesse) + nachlaeufe * this.euroNachlauf * groesse;
  }

  /** Teilt die Zeile hinter jedem Eurozeichen, dem noch etwas folgt; jedes Stueck mit seinem Vorschub. */
  stuecke(text: string, groesse: number): Array<{ text: string; vorschub: number }> {
    if (this.euroNachlauf <= 0 || !text.includes(EURO)) return [{ text, vorschub: this.roh(text, groesse) }];
    const out: Array<{ text: string; vorschub: number }> = [];
    let start = 0;
    for (let i = text.indexOf(EURO); i >= 0 && i < text.length - 1; i = text.indexOf(EURO, i + 1)) {
      const teil = text.slice(start, i + 1);
      out.push({ text: teil, vorschub: this.roh(teil, groesse) + this.euroNachlauf * groesse });
      start = i + 1;
    }
    const rest = text.slice(start);
    if (rest) out.push({ text: rest, vorschub: this.roh(rest, groesse) });
    return out;
  }

  /** Laengster Anfang von `wort`, der in `maxPt` passt; bevorzugt hinter einem Trennstrich. Mindestens ein Zeichen. */
  anfang(wort: string, groesse: number, maxPt: number): string {
    let ende = 0;
    let nachStrich = 0;
    let summe = 0;
    const zeichen = [...wort];
    for (let i = 0; i < zeichen.length; i++) {
      summe += this.breite(zeichen[i]!, groesse);
      if (summe > maxPt) break;
      ende = i + 1;
      if (/[-–/]/.test(zeichen[i]!) && i > 1) nachStrich = i + 1;
    }
    const n = Math.max(1, nachStrich > 0 && ende < zeichen.length ? nachStrich : ende);
    return zeichen.slice(0, n).join("");
  }

  /** Bricht an Wortgrenzen um; zu lange Woerter werden geteilt. Geschuetzte Leerzeichen halten zusammen. */
  umbrechen(text: string, groesse: number, maxPt: number): string[] {
    const out: string[] = [];
    for (const roh of text.split("\n")) {
      const woerter = roh.split(/ +/).filter((w) => w.length > 0);
      if (woerter.length === 0) {
        out.push("");
        continue;
      }
      let zeile = "";
      for (let wort of woerter) {
        while (wort && this.breite(wort, groesse) > maxPt) {
          if (zeile) {
            out.push(zeile);
            zeile = "";
          }
          const teil = this.anfang(wort, groesse, maxPt);
          out.push(teil);
          wort = wort.slice(teil.length);
        }
        if (!wort) continue;
        const kandidat = zeile ? `${zeile} ${wort}` : wort;
        if (this.breite(kandidat, groesse) <= maxPt) zeile = kandidat;
        else {
          out.push(zeile);
          zeile = wort;
        }
      }
      if (zeile) out.push(zeile);
    }
    return out;
  }

  /** Kuerzt auf `maxPt` und haengt Auslassungspunkte an. */
  kuerzen(text: string, groesse: number, maxPt: number): string {
    if (this.breite(text, groesse) <= maxPt) return text;
    const punkte = "…";
    let t = text;
    while (t.length > 0 && this.breite(t + punkte, groesse) > maxPt) t = t.slice(0, -1);
    return t.trimEnd() + punkte;
  }
}

// ---- Briefbogen -------------------------------------------------------------

/** Erkennt PDF, PNG oder JPG an den ersten Bytes; null bei allem anderen. */
export function briefbogenTypErkennen(bytes: Uint8Array): BriefbogenTyp | null {
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) return "pdf";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

type Hintergrund = { art: "seite"; seiten: PDFEmbeddedPage[] } | { art: "bild"; bild: PDFImage } | null;

async function hintergrundLaden(doc: PDFDocument, bogen: { bytes: Uint8Array; typ: BriefbogenTyp } | null | undefined): Promise<Hintergrund> {
  if (!bogen) return null;
  try {
    if (bogen.typ === "pdf") {
      const quelle = await PDFDocument.load(bogen.bytes, { updateMetadata: false });
      const seiten = quelle.getPages().slice(0, 2);
      if (seiten.length === 0) throw new Error("leer");
      return { art: "seite", seiten: await doc.embedPages(seiten) };
    }
    return { art: "bild", bild: bogen.typ === "png" ? await doc.embedPng(bogen.bytes) : await doc.embedJpg(bogen.bytes) };
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    throw new Error(
      /encrypt/i.test(grund)
        ? "Der Briefbogen ist mit einem Kennwort geschützt und lässt sich nicht verwenden. Bitte eine ungeschützte Fassung hinterlegen."
        : "Der Briefbogen lässt sich nicht lesen. Bitte eine PDF-, PNG- oder JPG-Datei hinterlegen.",
    );
  }
}

// ---- Tabellen ---------------------------------------------------------------

/** Zelle, die nur eine Zahl traegt (auch mit Waehrung oder Prozent). */
const ZAHL_RE = /^[-+\u2013]?\s*(?:\u20AC\s*)?\d[\d.,'\u00A0 ]*\s*(?:\u20AC|EUR|%|\u2030)?$/;

function rechteSpalten(b: TabellenBaustein, spalten: number): boolean[] {
  if (b.rechtsbuendig) return Array.from({ length: spalten }, (_, i) => b.rechtsbuendig!.includes(i));
  return Array.from({ length: spalten }, (_, i) => {
    const zellen = b.zeilen.map((z) => (z[i] ?? "").trim()).filter((z) => z.length > 0);
    return zellen.length > 0 && zellen.every((z) => ZAHL_RE.test(z));
  });
}

/** Schmaler wird keine Spalte gestaucht (mm); von sich aus schmale Spalten bleiben, wie sie sind. */
const MINDEST_SPALTE = 14;

/** Teilt `gesamt` im Verhaeltnis der Wunschbreiten auf, ohne eine Untergrenze zu unterschreiten. */
function stauchen(wunsch: number[], untergrenze: number[], gesamt: number): number[] {
  const breiten = wunsch.map(() => 0);
  let offen = wunsch.map((_, i) => i);
  let rest = gesamt;
  for (;;) {
    const summe = offen.reduce((a, i) => a + wunsch[i]!, 0);
    const faktor = summe > 0 ? rest / summe : 0;
    const geklemmt = offen.filter((i) => wunsch[i]! * faktor < untergrenze[i]!);
    if (geklemmt.length === 0) {
      for (const i of offen) breiten[i] = wunsch[i]! * faktor;
      return breiten;
    }
    for (const i of geklemmt) {
      breiten[i] = untergrenze[i]!;
      rest -= untergrenze[i]!;
    }
    offen = offen.filter((i) => !geklemmt.includes(i));
  }
}

/**
 * Verteilt die Textbreite auf die Spalten. Passt alles, bekommen die Textspalten
 * den uebrigen Platz. Ist die Tabelle zu breit, behalten Zahlenspalten ihre
 * Breite und die Textspalten brechen um; reicht das nicht, werden alle gestaucht.
 */
export function spaltenVerteilen(wunsch: number[], rechts: boolean[], gesamt: number): number[] {
  const n = wunsch.length;
  const summe = wunsch.reduce((a, c) => a + c, 0);
  if (summe <= gesamt) {
    const text = rechts.filter((r) => !r).length;
    const mehr = (gesamt - summe) / (text || n);
    return wunsch.map((w, s) => w + (text === 0 || !rechts[s] ? mehr : 0));
  }
  const untergrenze = wunsch.map((w) => Math.min(w, MINDEST_SPALTE, gesamt / n));
  const zahlen = wunsch.reduce((a, w, s) => a + (rechts[s] ? w : 0), 0);
  const textSpalten = wunsch.map((_, s) => s).filter((s) => !rechts[s]);
  const textMindest = textSpalten.reduce((a, s) => a + untergrenze[s]!, 0);
  if (textSpalten.length > 0 && gesamt - zahlen >= textMindest) {
    const teil = stauchen(textSpalten.map((s) => wunsch[s]!), textSpalten.map((s) => untergrenze[s]!), gesamt - zahlen);
    const breiten = [...wunsch];
    textSpalten.forEach((s, i) => (breiten[s] = teil[i]!));
    return breiten;
  }
  return stauchen(wunsch, untergrenze, gesamt);
}

// ---- Erzeugung --------------------------------------------------------------

function schriftNamen(art: Schriftart): { normal: StandardFonts; fett: StandardFonts } {
  if (art === "times") return { normal: StandardFonts.TimesRoman, fett: StandardFonts.TimesRomanBold };
  if (art === "courier") return { normal: StandardFonts.Courier, fett: StandardFonts.CourierBold };
  return { normal: StandardFonts.Helvetica, fett: StandardFonts.HelveticaBold };
}

function gestaltungAus(v: DokumentEingabe["vorlage"]): VorlagenGestaltung {
  const s = STANDARD_GESTALTUNG;
  const groesse = Number(v?.schrift?.groesse ?? s.schrift.groesse);
  return {
    ruecksendeangabe: v?.ruecksendeangabe ?? s.ruecksendeangabe,
    absenderblock: v?.absenderblock ?? s.absenderblock,
    fusszeile: (v?.fusszeile ?? s.fusszeile).filter((spalte) => spalte.some((z) => z.trim())).slice(0, 4),
    schrift: { art: v?.schrift?.art ?? s.schrift.art, groesse: Number.isFinite(groesse) ? Math.min(14, Math.max(8, groesse)) : s.schrift.groesse },
    marken: v?.marken ?? s.marken,
    randObenFolgeseitenMm: Math.min(80, Math.max(10, v?.randObenFolgeseitenMm ?? s.randObenFolgeseitenMm)),
    randUntenMm: Math.min(80, Math.max(10, v?.randUntenMm ?? s.randUntenMm)),
  };
}

function datumAus(wert: Date | string | null | undefined): Date {
  if (wert == null || wert === "") return FESTES_DATUM;
  const d = wert instanceof Date ? wert : new Date(wert);
  if (Number.isNaN(d.getTime())) throw new Error("Das Erstellungsdatum ist kein gültiges Datum.");
  return d;
}

export async function dokumentErzeugen(eingabe: DokumentEingabe): Promise<DokumentErgebnis> {
  const g = gestaltungAus(eingabe.vorlage);
  const D = DIN5008_B;
  const doc = await PDFDocument.create({ updateMetadata: false });
  const namen = schriftNamen(g.schrift.art);
  const fontNormal = await doc.embedFont(namen.normal);
  const fontFett = await doc.embedFont(namen.fett);
  const zs = new Zeichensatz(fontNormal);
  const nachlauf = g.schrift.art === "courier" ? 0 : EURO_NACHLAUF;
  const mNormal = new Messung(fontNormal, nachlauf);
  const mFett = new Messung(fontFett, nachlauf);
  const hintergrund = await hintergrundLaden(doc, eingabe.vorlage?.briefbogen ?? null);
  const bogenSeiten = eingabe.vorlage?.briefbogen?.seiten ?? "alle";

  const groesse = g.schrift.groesse;
  const zeilenhoehe = inMm(groesse * ZEILENFAKTOR);
  const links = D.rand.linksMm;
  const rechts = D.seite.breiteMm - D.rand.rechtsMm;
  const textBreite = rechts - links;

  // Eingaben einmal bereinigen.
  const sauber = (t: string | null | undefined): string => zs.bereinigen(t).trim();
  const empfaenger = (eingabe.empfaenger ?? []).map((z) => sauber(z).replace(/\n/g, " ")).filter((z) => z.length > 0);
  const vermerke = (eingabe.vermerke ?? []).map((z) => sauber(z).replace(/\n/g, " ")).filter((z) => z.length > 0);
  const mitAnschrift = empfaenger.length > 0;
  const ortDatum = sauber(eingabe.ortDatum);
  const betreff = sauber(eingabe.betreff);
  const anrede = sauber(eingabe.anrede);
  const grussformel = sauber(eingabe.grussformel);
  const unterschrift = (Array.isArray(eingabe.unterschrift) ? eingabe.unterschrift : eingabe.unterschrift ? [eingabe.unterschrift] : [])
    .flatMap((z) => sauber(z).split("\n"))
    .filter((z) => z.length > 0);

  // Fusszeile vorab umbrechen: ihre Hoehe bestimmt den unteren Textrand.
  const fussGroesse = 7.5;
  const fussZeilenhoehe = inMm(fussGroesse * 1.3);
  const fussSpalten = g.fusszeile;
  const fussSpaltenBreite = fussSpalten.length > 0 ? (textBreite - (fussSpalten.length - 1) * 4) / fussSpalten.length : 0;
  const fussZeilen = fussSpalten.map((spalte) => spalte.flatMap((z) => mNormal.umbrechen(sauber(z).replace(/\n/g, " "), fussGroesse, pt(fussSpaltenBreite))).filter((z) => z.length > 0));
  const fussHoehe = fussZeilen.reduce((max, s) => Math.max(max, s.length), 0) * fussZeilenhoehe;
  if (fussHoehe > 35) throw new Error("Die Fußzeile ist zu lang. Bitte auf wenige kurze Zeilen je Spalte kürzen.");
  const fussUnten = D.seite.hoeheMm - 8;
  const fussOben = fussUnten - fussHoehe;
  const seitenzahlOben = fussOben - (fussHoehe > 0 ? 2.5 : 0) - 5;
  const textUnten = Math.min(D.seite.hoeheMm - g.randUntenMm, seitenzahlOben - 3);

  const layout: DokumentLayout = {
    anschriftfeld: mitAnschrift
      ? { xMm: D.anschrift.linksMm, yMm: D.anschrift.obenMm, breiteMm: D.anschrift.breiteMm, hoeheMm: D.anschrift.hoeheMm, ruecksendeHoeheMm: D.anschrift.ruecksendeHoeheMm, textBreiteMm: D.anschrift.textBreiteMm }
      : null,
    raender: { linksMm: links, rechtsMm: D.rand.rechtsMm, textUntenMm: rund(textUnten) },
    elemente: [],
    marken: [],
    qrCodes: [],
    tabellen: [],
  };

  const seiten: PDFPage[] = [];
  let seite!: PDFPage;
  let y = 0;
  let seitenOben = 0;
  let luecke = 0;

  const anschriftBereiche = new Set<LayoutBereich>(["ruecksendeangabe", "vermerk", "anschrift"]);

  /** Jede Zeile laeuft hier durch: messen, Zone pruefen, schreiben, protokollieren. */
  const schreibe = (
    text: string,
    xMm: number,
    yMm: number,
    opts: { bereich: LayoutBereich; fett?: boolean; groesse?: number; zeilenhoeheMm?: number; farbe?: ReturnType<typeof rgb>; rechtsBisMm?: number; mitteInMm?: [number, number]; aufSeite?: PDFPage; seitenNr?: number },
  ): void => {
    if (!text) return;
    const gr = opts.groesse ?? groesse;
    const font = opts.fett ? fontFett : fontNormal;
    const m = opts.fett ? mFett : mNormal;
    const hoehe = opts.zeilenhoeheMm ?? inMm(gr * ZEILENFAKTOR);
    const breite = inMm(m.breite(text, gr));
    let x = xMm;
    if (opts.rechtsBisMm !== undefined) x = opts.rechtsBisMm - breite;
    else if (opts.mitteInMm) x = opts.mitteInMm[0] + (opts.mitteInMm[1] - opts.mitteInMm[0] - breite) / 2;
    const ziel = opts.aufSeite ?? seite;
    const nr = opts.seitenNr ?? seiten.length;
    pruefeImBlatt(opts.bereich, nr, x, yMm, breite, hoehe);
    const gesamt = font.heightAtSize(gr);
    const oberlaenge = font.heightAtSize(gr, { descender: false });
    const grundlinie = pt(D.seite.hoeheMm - yMm) - ((pt(hoehe) - gesamt) / 2 + oberlaenge);
    let xPt = pt(x);
    for (const stueck of m.stuecke(text, gr)) {
      ziel.drawText(stueck.text, { x: xPt, y: grundlinie, size: gr, font, color: opts.farbe ?? SCHWARZ });
      xPt += stueck.vorschub;
    }
    layout.elemente.push({ seite: nr, bereich: opts.bereich, text, xMm: rund(x), yMm: rund(yMm), breiteMm: rund(breite), hoeheMm: rund(hoehe), groesse: gr });
  };

  const pruefeImBlatt = (bereich: LayoutBereich, nr: number, x: number, yMm: number, breite: number, hoehe: number): void => {
    const eps = 0.01;
    const imFeld = anschriftBereiche.has(bereich);
    const a = D.anschrift;
    const grenzeRechts = imFeld ? a.linksMm + a.textBreiteMm : rechts;
    const grenzeLinks = imFeld ? a.linksMm : links;
    if (x < grenzeLinks - eps || x + breite > grenzeRechts + eps || yMm < -eps || yMm + hoehe > D.seite.hoeheMm + eps) {
      throw new Error(`Interner Fehler beim Setzen des Dokuments: Text (${bereich}) läge außerhalb seines Bereichs.`);
    }
    if (imFeld) {
      if (yMm < a.obenMm - eps || yMm + hoehe > a.obenMm + a.hoeheMm + eps) throw new Error("Interner Fehler beim Setzen des Dokuments: Anschrift läge außerhalb des Fensterfelds.");
    } else if (mitAnschrift && nr === 1) {
      const ueberlapptX = x < a.linksMm + a.breiteMm - eps && x + breite > a.linksMm + eps;
      const ueberlapptY = yMm < a.obenMm + a.hoeheMm - eps && yMm + hoehe > a.obenMm + eps;
      if (ueberlapptX && ueberlapptY) throw new Error(`Interner Fehler beim Setzen des Dokuments: Text (${bereich}) läge im Anschriftfeld.`);
    }
  };

  const linie = (x1: number, x2: number, yMm: number, staerke: number, farbe = GRAU): void => {
    const yPt = pt(D.seite.hoeheMm - yMm);
    seite.drawLine({ start: { x: pt(x1), y: yPt }, end: { x: pt(x2), y: yPt }, thickness: staerke, color: farbe });
  };

  const fussZeichnen = (): void => {
    if (fussHoehe <= 0) return;
    linie(links, rechts, fussOben - 1.5, 0.4, HELLGRAU);
    fussZeilen.forEach((zeilen, s) => {
      const x = links + s * (fussSpaltenBreite + 4);
      zeilen.forEach((z, i) => {
        schreibe(z, x, fussOben + i * fussZeilenhoehe, {
          bereich: "fuss",
          groesse: fussGroesse,
          zeilenhoeheMm: fussZeilenhoehe,
          farbe: GRAU,
          ...(fussSpalten.length === 1 ? { mitteInMm: [links, rechts] as [number, number] } : {}),
        });
      });
    });
  };

  const neueSeite = (): void => {
    if (seiten.length >= MAX_SEITEN) throw new Error(`Das Dokument wird länger als ${MAX_SEITEN} Seiten. Bitte den Inhalt kürzen oder aufteilen.`);
    seite = doc.addPage([pt(D.seite.breiteMm), pt(D.seite.hoeheMm)]);
    seiten.push(seite);
    const nr = seiten.length;
    // Briefbogen zuerst, damit alles Weitere darueber liegt.
    if (hintergrund && (bogenSeiten === "alle" || nr === 1)) {
      const flaeche = { x: 0, y: 0, width: pt(D.seite.breiteMm), height: pt(D.seite.hoeheMm) };
      if (hintergrund.art === "bild") seite.drawImage(hintergrund.bild, flaeche);
      else seite.drawPage(hintergrund.seiten[nr === 1 ? 0 : hintergrund.seiten.length - 1]!, flaeche);
    }
    if (g.marken) {
      if (nr === 1) {
        for (const f of D.falzmarkenMm) {
          linie(4, 8, f, 0.3);
          layout.marken.push({ seite: nr, art: "falz", yMm: f });
        }
      }
      linie(4, 10, D.lochmarkeMm, 0.3);
      layout.marken.push({ seite: nr, art: "loch", yMm: D.lochmarkeMm });
    }
    fussZeichnen();
    y = nr === 1 ? 0 : g.randObenFolgeseitenMm;
    seitenOben = y;
    luecke = 0;
  };

  /** Abstand vor dem naechsten Inhalt merken; am Seitenanfang entfaellt er. */
  const abstand = (zeilen: number): void => {
    luecke = Math.max(luecke, zeilen * zeilenhoehe);
  };
  const abstandSetzen = (): void => {
    if (y > seitenOben + 0.001) y += luecke;
    luecke = 0;
  };
  /** Sorgt dafuer, dass `hoehe` mm am Stueck frei sind; sonst neue Seite. */
  const platzFuer = (hoehe: number): void => {
    abstandSetzen();
    if (y + hoehe > textUnten + 0.001 && y > seitenOben + 0.001) neueSeite();
  };

  // ---- Seite 1: Kopf --------------------------------------------------------

  neueSeite();

  if (mitAnschrift) {
    const a = D.anschrift;
    const feldBreitePt = pt(a.textBreiteMm);
    const ruecksende = sauber(g.ruecksendeangabe).replace(/\n/g, " ");
    if (ruecksende) {
      let rg = 7;
      while (rg > 6 && mNormal.breite(ruecksende, rg) > feldBreitePt) rg -= 0.5;
      schreibe(mNormal.kuerzen(ruecksende, rg, feldBreitePt), a.linksMm, a.obenMm, { bereich: "ruecksendeangabe", groesse: rg, zeilenhoeheMm: a.ruecksendeHoeheMm, farbe: GRAU });
    }
    // Bis zu neun Zeilen in 40 mm; passt die Anschrift nicht, wird die Schrift
    // schrittweise kleiner. Reicht auch das nicht, ist die Anschrift zu lang.
    const raster = (a.hoeheMm - a.ruecksendeHoeheMm) / a.zeilen;
    let ag = Math.min(groesse, 12);
    let vZeilen: string[] = [];
    let aZeilen: string[] = [];
    for (;;) {
      vZeilen = vermerke.flatMap((z) => mNormal.umbrechen(z, ag, feldBreitePt));
      aZeilen = empfaenger.flatMap((z) => mNormal.umbrechen(z, ag, feldBreitePt));
      if (vZeilen.length + aZeilen.length <= a.zeilen || ag <= 8) break;
      ag -= 0.5;
    }
    if (vZeilen.length + aZeilen.length > a.zeilen) {
      throw new Error(`Die Anschrift passt nicht ins Fensterfeld (höchstens ${a.zeilen} Zeilen mit Vermerken, jede höchstens ${a.textBreiteMm} mm breit). Bitte kürzen.`);
    }
    // Vermerke stehen direkt ueber der Anschrift; die Anschrift beginnt in der
    // vierten Zeile und rueckt nur nach oben, wenn sie mehr als sechs Zeilen hat.
    const ersteAnschriftZeile = Math.max(vZeilen.length, Math.min(3, a.zeilen - aZeilen.length));
    const feldOben = a.obenMm + a.ruecksendeHoeheMm;
    vZeilen.forEach((z, i) => schreibe(z, a.linksMm, feldOben + (ersteAnschriftZeile - vZeilen.length + i) * raster, { bereich: "vermerk", groesse: ag, zeilenhoeheMm: raster }));
    aZeilen.forEach((z, i) => schreibe(z, a.linksMm, feldOben + (ersteAnschriftZeile + i) * raster, { bereich: "anschrift", groesse: ag, zeilenhoeheMm: raster }));
  }

  // Absenderblock rechts neben dem Anschriftfeld.
  let absenderUnten: number = D.absender.obenMm;
  const absenderRoh = g.absenderblock.map((z) => sauber(z).replace(/\n/g, " "));
  while (absenderRoh.length > 0 && !absenderRoh[absenderRoh.length - 1]) absenderRoh.pop();
  if (absenderRoh.length > 0) {
    const zone = D.absender;
    const breitePt = pt(rechts - zone.linksMm);
    let sg = 9;
    let zeilen: string[] = [];
    for (;;) {
      zeilen = absenderRoh.flatMap((z) => (z ? mNormal.umbrechen(z, sg, breitePt) : [""]));
      if (zeilen.length * inMm(sg * ZEILENFAKTOR) <= zone.untenMm - zone.obenMm || sg <= 7) break;
      sg -= 0.5;
    }
    const sh = inMm(sg * ZEILENFAKTOR);
    if (zeilen.length * sh > zone.untenMm - zone.obenMm) throw new Error("Der Absenderblock ist zu lang für den Platz neben der Anschrift. Bitte auf höchstens etwa zwölf kurze Zeilen kürzen.");
    zeilen.forEach((z, i) => schreibe(z, zone.linksMm, zone.obenMm + i * sh, { bereich: "absender", groesse: sg, zeilenhoeheMm: sh }));
    absenderUnten = zone.obenMm + zeilen.length * sh;
  }

  // Beginn des Textes: unter dem Anschriftfeld; ohne Anschrift unter dem Kopf.
  if (mitAnschrift) y = ortDatum ? D.textObenMm.mitDatum : D.textObenMm.ohneDatum;
  else y = absenderRoh.length > 0 ? Math.max(D.anschrift.obenMm, absenderUnten + 6) : D.anschrift.obenMm;
  seitenOben = y;

  const zeilenBlock = (zeilen: string[], opts: { bereich: LayoutBereich; fett?: boolean; rechts?: boolean }): void => {
    for (const z of zeilen) {
      platzFuer(zeilenhoehe);
      schreibe(z, links, y, { bereich: opts.bereich, ...(opts.fett ? { fett: true } : {}), ...(opts.rechts ? { rechtsBisMm: rechts } : {}) });
      y += zeilenhoehe;
    }
  };

  if (ortDatum) {
    zeilenBlock(mNormal.umbrechen(ortDatum.replace(/\n/g, " "), groesse, pt(textBreite)), { bereich: "datum", rechts: true });
    abstand(2);
  }
  if (betreff) {
    zeilenBlock(mFett.umbrechen(betreff.replace(/\n/g, " "), groesse, pt(textBreite)), { bereich: "betreff", fett: true });
    abstand(2);
  }
  if (anrede) {
    zeilenBlock(mNormal.umbrechen(anrede, groesse, pt(textBreite)), { bereich: "anrede" });
    abstand(1);
  }

  // ---- Bausteine ------------------------------------------------------------

  /**
   * `danachMm`: Platz, den das Folgende (Gruss und Unterschrift) auf derselben Seite
   * braucht. Passt es nicht mehr hinter den Absatz, gehen mindestens zwei Zeilen des
   * Absatzes mit auf die naechste Seite, damit der Schluss dort nicht allein steht.
   */
  const absatzZeichnen = (text: string, fett: boolean, bereich: LayoutBereich, danachMm = 0): void => {
    const m = fett ? mFett : mNormal;
    const zeilen = m.umbrechen(text, groesse, pt(textBreite));
    let i = 0;
    while (i < zeilen.length) {
      const rest = zeilen.length - i;
      abstandSetzen();
      const frei = Math.max(0, Math.floor((textUnten - y + 0.001) / zeilenhoehe));
      let nimm = Math.min(frei, rest);
      if (nimm < rest) {
        // Keine einzelne Zeile am Seitenende und keine einzelne am Seitenanfang.
        if (nimm < 2) nimm = 0;
        else if (rest - nimm < 2) nimm = rest - 2 >= 2 ? rest - 2 : 0;
      } else if (danachMm > 0 && y > seitenOben + 0.001 && y + rest * zeilenhoehe + danachMm > textUnten + 0.001) {
        nimm = rest >= 4 ? rest - 2 : 0;
      }
      if (nimm === 0) {
        if (y <= seitenOben + 0.001) nimm = Math.min(Math.max(frei, 1), rest); // frische Seite: schreiben, was geht
        else {
          neueSeite();
          continue;
        }
      }
      for (let k = 0; k < nimm; k++) {
        schreibe(zeilen[i + k]!, links, y, { bereich, ...(fett ? { fett: true } : {}) });
        y += zeilenhoehe;
      }
      i += nimm;
      if (i < zeilen.length) neueSeite();
    }
  };

  const tabelleZeichnen = (b: TabellenBaustein): void => {
    const tg = Math.max(8, groesse - 1);
    const th = inMm(tg * ZEILENFAKTOR);
    const padX = 1.5;
    const padY = 0.8;
    const kopf = (b.kopf ?? []).map((z) => sauber(z).replace(/\n/g, " "));
    const zeilen = b.zeilen.map((z) => z.map((c) => sauber(c)));
    const spalten = Math.min(8, Math.max(kopf.length, ...zeilen.map((z) => z.length), 1));
    const rechtsb = rechteSpalten({ ...b, zeilen }, spalten);
    const titel = sauber(b.titel).replace(/\n/g, " ");

    // Wunschbreite je Spalte: breiteste Zelle samt Innenabstand.
    const wunsch = Array.from({ length: spalten }, (_, s) => {
      let w = kopf[s] ? mFett.breite(kopf[s]!, tg) : 0;
      for (const z of zeilen) for (const teil of (z[s] ?? "").split("\n")) w = Math.max(w, mNormal.breite(teil, tg));
      return inMm(w) + 2 * padX;
    });
    const breiten = spaltenVerteilen(wunsch, rechtsb, textBreite);
    const xSpalte: number[] = [];
    breiten.reduce((x, w) => {
      xSpalte.push(x);
      return x + w;
    }, links);

    const zellZeilen = (text: string, s: number, m: Messung): string[] => m.umbrechen(text, tg, pt(Math.max(1, breiten[s]! - 2 * padX)));
    const maxZeilenJeSeite = Math.max(1, Math.floor((textUnten - g.randObenFolgeseitenMm - 2 * padY - th - 4) / th));
    const zeileSetzen = (zellen: string[][], fett: boolean): void => {
      zellen.forEach((teile, s) => {
        teile.forEach((t, i) => {
          const x = xSpalte[s]! + padX;
          schreibe(t, x, y + padY + i * th, {
            bereich: "tabelle",
            groesse: tg,
            zeilenhoeheMm: th,
            ...(fett ? { fett: true } : {}),
            ...(rechtsb[s] ? { rechtsBisMm: xSpalte[s]! + breiten[s]! - padX } : {}),
          });
        });
      });
    };
    const kopfZellen = kopf.length > 0 ? Array.from({ length: spalten }, (_, s) => zellZeilen(kopf[s] ?? "", s, mFett)) : null;
    const kopfHoehe = kopfZellen ? Math.max(1, ...kopfZellen.map((z) => z.length)) * th + 2 * padY : 0;
    const kopfZeichnen = (): void => {
      layout.tabellen.push({ seite: seiten.length, xMm: links, yMm: rund(y), breiteMm: rund(textBreite), spalten: breiten.map((w, s) => ({ xMm: rund(xSpalte[s]!), breiteMm: rund(w), rechts: rechtsb[s]! })) });
      if (!kopfZellen) {
        linie(links, rechts, y, 0.6);
        return;
      }
      zeileSetzen(kopfZellen, true);
      y += kopfHoehe;
      linie(links, rechts, y, 0.8, SCHWARZ);
    };

    const ersteZeile = zeilen[0] ? Array.from({ length: spalten }, (_, s) => zellZeilen(zeilen[0]![s] ?? "", s, mNormal)) : null;
    const ersteHoehe = ersteZeile ? Math.min(maxZeilenJeSeite, Math.max(1, ...ersteZeile.map((z) => z.length))) * th + 2 * padY : 0;
    const titelZeilen = titel ? mFett.umbrechen(titel, groesse, pt(textBreite)) : [];
    // Titel, Kopf und erste Zeile bleiben zusammen.
    platzFuer(titelZeilen.length * zeilenhoehe + (titelZeilen.length > 0 ? 1 : 0) + kopfHoehe + ersteHoehe);
    for (const t of titelZeilen) {
      schreibe(t, links, y, { bereich: "tabelle", fett: true });
      y += zeilenhoehe;
    }
    if (titelZeilen.length > 0) y += 1;
    kopfZeichnen();

    for (const roh of zeilen) {
      const zellen = Array.from({ length: spalten }, (_, s) => {
        const teile = zellZeilen(roh[s] ?? "", s, mNormal);
        if (teile.length <= maxZeilenJeSeite) return teile;
        return [...teile.slice(0, maxZeilenJeSeite - 1), mNormal.kuerzen(`${teile[maxZeilenJeSeite - 1]!}…`, tg, pt(Math.max(1, breiten[s]! - 2 * padX)))];
      });
      const hoehe = Math.max(1, ...zellen.map((z) => z.length)) * th + 2 * padY;
      if (y + hoehe > textUnten + 0.001 && y > seitenOben + 0.001) {
        neueSeite();
        kopfZeichnen();
      }
      zeileSetzen(zellen, false);
      y += hoehe;
      linie(links, rechts, y, 0.3, HELLGRAU);
    }
  };

  const qrZeichnen = (b: QrBaustein): void => {
    const inhalt = (b.inhalt ?? "").trim();
    if (!inhalt) return;
    let code: ReturnType<typeof qrcode>;
    const vorher = qrcode.stringToBytes;
    try {
      // Umlaute und andere Zeichen als UTF-8 kodieren (Standard der Leseprogramme). Die
      // Bibliothek sieht dafuer vor, stringToBytes zu ersetzen; die eigene Funktion gilt
      // in beiden Bauformen des Pakets (nur eine davon bringt eine UTF-8-Fassung mit).
      qrcode.stringToBytes = (s: string): number[] => Array.from(Buffer.from(s, "utf8"));
      code = qrcode(0, "M");
      code.addData(inhalt, "Byte");
      code.make();
    } catch {
      throw new Error("Der Inhalt ist zu lang für einen QR-Code. Bitte kürzen, zum Beispiel auf eine kurze Adresse.");
    } finally {
      qrcode.stringToBytes = vorher;
    }
    const module = code.getModuleCount();
    const ruhe = 4;
    const gesamtModule = module + 2 * ruhe;
    // Jedes Modul mindestens 0,35 mm, damit Telefone den Code sicher lesen.
    const kante = Math.min(80, textBreite, Math.max(b.groesseMm ?? 30, gesamtModule * 0.35));
    const modul = kante / gesamtModule;
    const beschriftung = sauber(b.beschriftung);
    const textX = links + kante + 4;
    const beschriftungZeilen = beschriftung && rechts - textX > 20 ? mNormal.umbrechen(beschriftung, groesse, pt(rechts - textX)) : [];
    const unterZeilen = beschriftung && beschriftungZeilen.length === 0 ? mNormal.umbrechen(beschriftung, groesse, pt(textBreite)) : [];
    const hoehe = Math.max(kante, beschriftungZeilen.length * zeilenhoehe) + unterZeilen.length * zeilenhoehe;
    platzFuer(hoehe);
    const oben = y;
    const H = D.seite.hoeheMm;
    seite.drawRectangle({ x: pt(links), y: pt(H - oben - kante), width: pt(kante), height: pt(kante), color: WEISS });
    const ueberlappung = 0.03; // verhindert Haarlinien zwischen den Modulen
    for (let r = 0; r < module; r++) {
      let c = 0;
      while (c < module) {
        if (!code.isDark(r, c)) {
          c++;
          continue;
        }
        let ende = c;
        while (ende + 1 < module && code.isDark(r, ende + 1)) ende++;
        seite.drawRectangle({
          x: pt(links + (ruhe + c) * modul),
          y: pt(H - oben - (ruhe + r + 1) * modul) - ueberlappung,
          width: pt((ende - c + 1) * modul) + ueberlappung,
          height: pt(modul) + ueberlappung,
          color: SCHWARZ,
        });
        c = ende + 1;
      }
    }
    layout.qrCodes.push({ seite: seiten.length, xMm: links, yMm: rund(oben), groesseMm: rund(kante), module });
    const versatz = Math.max(0, (kante - beschriftungZeilen.length * zeilenhoehe) / 2);
    beschriftungZeilen.forEach((z, i) => schreibe(z, textX, oben + versatz + i * zeilenhoehe, { bereich: "qr" }));
    y = oben + Math.max(kante, beschriftungZeilen.length * zeilenhoehe);
    for (const z of unterZeilen) {
      schreibe(z, links, y, { bereich: "qr" });
      y += zeilenhoehe;
    }
  };

  // Gruss und Unterschrift: Gruss, drei Leerzeilen fuer die Unterschrift, Name.
  const grussZeilen = grussformel ? mNormal.umbrechen(grussformel, groesse, pt(textBreite)) : [];
  const nameZeilen = unterschrift.flatMap((z) => mNormal.umbrechen(z, groesse, pt(textBreite)));
  const schlussLeer = grussZeilen.length > 0 && nameZeilen.length > 0 ? 3 : 0;
  const schlussHoehe = (grussZeilen.length + schlussLeer + nameZeilen.length) * zeilenhoehe;

  const bausteine: Baustein[] = eingabe.inhalt ?? [];
  for (const [nr, b] of bausteine.entries()) {
    if (b.art === "absatz") {
      const text = zs.bereinigen(b.text).replace(/[ \t]+\n/g, "\n").trim();
      if (!text) continue;
      // Der letzte Absatz nimmt den Schluss mit (eine Leerzeile dazwischen).
      const letzter = nr === bausteine.length - 1 && schlussHoehe > 0;
      absatzZeichnen(text, b.fett === true, "text", letzter ? schlussHoehe + zeilenhoehe : 0);
      abstand(1);
    } else if (b.art === "tabelle") {
      if (b.zeilen.length === 0 && !(b.kopf && b.kopf.length > 0)) continue;
      abstand(1);
      tabelleZeichnen(b);
      abstand(1);
    } else if (b.art === "qr") {
      abstand(1);
      qrZeichnen(b);
      abstand(1);
    } else if (b.art === "trennlinie") {
      // Eine halbe Zeile Luft, die Linie in der Zeilenmitte, eine halbe Zeile Luft.
      luecke = Math.min(luecke, zeilenhoehe / 2);
      platzFuer(zeilenhoehe);
      linie(links, rechts, y + zeilenhoehe / 2, 0.5);
      y += zeilenhoehe;
      luecke = zeilenhoehe / 2;
    }
  }

  // Gruss und Unterschrift bleiben zusammen auf einer Seite.
  if (schlussHoehe > 0) {
    abstand(1);
    platzFuer(schlussHoehe);
    zeilenBlock(grussZeilen, { bereich: "gruss" });
    y += schlussLeer * zeilenhoehe;
    zeilenBlock(nameZeilen, { bereich: "unterschrift" });
  }

  // Seitenzahl erst jetzt: die Gesamtzahl steht fest.
  if (seiten.length >= 2) {
    seiten.forEach((s, i) => {
      schreibe(`Seite ${i + 1} von ${seiten.length}`, links, seitenzahlOben, { bereich: "seitenzahl", groesse: 8, zeilenhoeheMm: 5, farbe: GRAU, rechtsBisMm: rechts, aufSeite: s, seitenNr: i + 1 });
    });
  }

  const titel = sauber(eingabe.titel) || betreff || "Dokument";
  const datum = datumAus(eingabe.erstelltAm);
  doc.setTitle(titel);
  doc.setProducer("AVA");
  doc.setCreator("AVA");
  doc.setLanguage("de-DE");
  doc.setCreationDate(datum);
  doc.setModificationDate(datum);

  const bytes = await doc.save({ useObjectStreams: false, addDefaultPage: false });
  const pdf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    pdf,
    seiten: seiten.length,
    pruefsumme: createHash("sha256").update(pdf).digest("hex"),
    layout,
    ersetzteZeichen: [...zs.ersetzt],
  };
}

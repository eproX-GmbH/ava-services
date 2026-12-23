// Kontaktstrecke KS3 Punkt 4 (docs/PLAN_KONTAKTSTRECKE.md): Bilanz-Kennzahlen aus den
// schon gespeicherten Abschluessen, ohne Modell und ohne neuen Producer-Lauf.
//
// Woraus gelesen wird: Der Producer company-publication legt je Veroeffentlichung
// Rohbloecke in "PublicationBlock" ab (persist-bus.ts, applyPublicationBlocks):
//   type "table" = Markdown-Tabelle aus dem DOM-Walker (Kopfzeile, Trennzeile "| --- |",
//                  je Tabellenzeile eine Zeile "| Posten | Wert | Vorjahr |"; mehrzeilige
//                  Koepfe sind je Spalte mit " / " verbunden, colspan/rowspan gehen verloren),
//   type "text"  = ein Prosa-Absatz, Leerraum auf ein Leerzeichen eingedampft.
// Der Ueberschriftenpfad ("Bilanz", "Aktiva", "Passiva") wird NICHT gespeichert. Eine
// Bilanz-Tabelle wird deshalb am Inhalt erkannt (Anker-Posten), nicht an der Ueberschrift.
//
// Grundsatz: Was nicht sicher gelesen werden kann, bleibt null. Kein Schaetzen, kein
// Auffuellen. Jeder Wert traegt die Zeile, aus der er stammt. Rechnerisch abgeleitete
// Werte sind als solche gekennzeichnet.
//
// Zahlen und Einheiten sind mit dem Producer vereinbar (dort data-extractors/regexes.ts
// und helpers.ts: deutsche Schreibweise, "T€" mal 1.000, "Mio. €" mal 1.000.000); das
// Noetige ist hier nachgebaut, das Submodul wird nicht eingebunden.

import { mitarbeiterJeAbschluss, SQL_BELEGSCHAFT_KPIS, type KpiZeile } from "../abschluss-kennzahlen";

export type Herkunft = "tabelle" | "text" | "abgeleitet" | "gespeichert";

export interface BilanzWert {
  /** Betrag in EUR; die Einheit der Quelle (TEUR, Mio. €) ist schon umgerechnet. */
  wert: number;
  einheit: "EUR";
  /** Geschaeftsjahr (Jahr des Stichtags), fuer das der Wert gilt. */
  jahr: number;
  /** Originalzeile der Quelle, gekuerzt. */
  zeile: string;
  /** tabelle = aus einer Tabellenzeile gelesen, text = aus einem Satz gelesen,
   *  abgeleitet = gerechnet, gespeichert = vom Producer strukturiert abgelegt. */
  herkunft: Herkunft;
  /** true = nicht abgelesen, sondern rechnerisch eindeutig abgeleitet. */
  abgeleitet?: true;
  /** Wie abgeleitet wurde, in Klartext. */
  ableitung?: string;
  /** Eigenkapital aus dem Posten „Nicht durch Eigenkapital gedeckter Fehlbetrag“. */
  ausFehlbetrag?: true;
}

export const BILANZ_FELDER = [
  "eigenkapital",
  "gezeichnetesKapital",
  "gewinnVerlustvortrag",
  "jahresergebnis",
  "bilanzgewinn",
  "liquideMittel",
  "rueckstellungen",
  "pensionsrueckstellungen",
  "verbindlichkeiten",
  "bilanzsumme",
  "umsatz",
] as const;
export type BilanzFeld = (typeof BILANZ_FELDER)[number];
export type BilanzPosten = Record<BilanzFeld, BilanzWert | null>;

export interface BilanzWerte extends BilanzPosten {
  /** Geschaeftsjahr der Hauptspalte; null, wenn es nicht erkennbar ist (dann sind alle Posten null). */
  jahr: number | null;
  /** Werte der Vorjahresspalte, getrennt gehalten. */
  vorjahr: (BilanzPosten & { jahr: number }) | null;
  /** Wurde eine Gewinn- und Verlustrechnung erkannt? false = verkuerzte Bilanz ohne GuV. */
  guvVorhanden: boolean;
  /** Warum etwas null blieb oder verworfen wurde (fuer die Prueflisten, nicht fuer Nutzertexte gedacht). */
  hinweise: string[];
}

/** Ein gespeicherter Block, so wie er in "PublicationBlock" liegt. */
export interface BilanzBlock {
  type: string;
  text: string;
  year?: number | null;
  docName?: string | null;
  sourceUrl?: string | null;
  ordinal?: number | null;
}

export interface BilanzOptionen {
  /** Geschaeftsjahr des Dokuments, falls bekannt (sonst aus den Bloecken oder dem Tabellenkopf). */
  jahr?: number | null;
}

// ── Zahlen und Einheiten ─────────────────────────────────────────────────────

const BST = "A-Za-zÄÖÜäöüß";
const FREMD_RE = new RegExp(`(?<![${BST}])(?:T?USD|US-?\\$|GBP|CHF|T?DM)(?![${BST}])|[$£]`);
const MRD_RE = new RegExp(`Mrd\\.?\\s*(?:€|EUR|Euro)|(?<![${BST}])in\\s+Mrd(?![${BST}])\\.?|Milliarden\\s+(?:€|EUR|Euro)`, "gi");
const MIO_RE = new RegExp(`Mio\\.?\\s*(?:€|EUR|Euro)|(?<![${BST}])in\\s+Mio(?![${BST}])\\.?|Millionen\\s+(?:€|EUR|Euro)|(?<![${BST}])(?:MEUR|M€)(?![${BST}])`, "gi");
const TSD_RE = new RegExp(
  `(?<![${BST}])(?:T€|TEUR|T-EUR|TEuro|k€|kEUR)(?![${BST}])|Tsd\\.?\\s*(?:€|EUR|Euro)|(?<![${BST}])in\\s+Tsd(?![${BST}])\\.?|(?:in\\s+)?Tausend\\s+(?:€|EUR|Euro)`,
  "gi",
);
const EUR_RE = new RegExp(`€|(?<![${BST}])(?:EURO|EUR|Euro)(?![${BST}])`, "gi");

function trifft(re: RegExp, s: string): boolean {
  re.lastIndex = 0;
  return re.test(s);
}

/** Einheit in einem Text: Faktor nach EUR, "fremd" bei anderer Waehrung, null ohne Angabe. */
function faktorAus(text: string): number | "fremd" | null {
  if (FREMD_RE.test(text)) return "fremd";
  if (trifft(MRD_RE, text)) return 1_000_000_000;
  if (trifft(MIO_RE, text)) return 1_000_000;
  if (trifft(TSD_RE, text)) return 1_000;
  if (trifft(EUR_RE, text)) return 1;
  return null;
}

function ohneEinheiten(text: string): string {
  return text.replace(MRD_RE, " ").replace(MIO_RE, " ").replace(TSD_RE, " ").replace(EUR_RE, " ");
}

interface Zahl {
  wert: number;
  /** Nachkommastellen in der Quelle. */
  dez: number;
  /** Einheit direkt an der Zahl ("12 TEUR"), sonst null. */
  faktor: number | null;
}

const STRICH_RE = /^(?:[-–—−]{1,2}|-,--)$/;

/**
 * Deutsche Zahl aus einer Zelle: "1.234.567,89", "25000", "-1.234", "(1.234,56)",
 * "1.234,56-", "./. 500", "12 TEUR". Ein einzelner Strich ist null Euro. Alles andere
 * (Prozente, englische Schreibweise, zwei Zahlen in einer Zelle) ist keine Zahl.
 */
export function leseZahl(roh: string): Zahl | null {
  let s = roh.replace(/\\\|/g, "|").replace(/\u00a0/g, " ").trim();
  if (s === "") return null;
  s = s.replace(/\s*(?:\*+\)?|[¹²³⁴⁵⁶⁷⁸⁹⁰]+\)?)$/, "").trim();
  let faktor: number | null = null;
  const vorn = s.match(/^(T€|TEUR|Euro|EUR|€)\s*(\S.*)$/i);
  if (vorn) {
    faktor = /^T/i.test(vorn[1]) ? 1_000 : 1;
    s = vorn[2].trim();
  } else {
    const hinten = s.match(/^(.*?\S)\s*(T€|TEUR|Euro|EUR|€)$/i);
    if (hinten) {
      faktor = /^T/i.test(hinten[2]) ? 1_000 : 1;
      s = hinten[1].trim();
    }
  }
  if (STRICH_RE.test(s)) return { wert: 0, dez: 0, faktor };
  let neg = false;
  const klammer = s.match(/^\(\s*(.+?)\s*\)$/);
  if (klammer) {
    neg = true;
    s = klammer[1];
  }
  if (/^\.\/\.\s*/.test(s)) {
    neg = true;
    s = s.replace(/^\.\/\.\s*/, "");
  } else if (/^[-–—−]\s*/.test(s)) {
    neg = true;
    s = s.replace(/^[-–—−]\s*/, "");
  } else if (/^\+\s*/.test(s)) {
    s = s.replace(/^\+\s*/, "");
  }
  if (/\d\s*[-–−]$/.test(s)) {
    neg = true;
    s = s.replace(/\s*[-–−]$/, "");
  }
  const m = s.match(/^(\d{1,3}(?:[. ]\d{3})+|\d+)(?:,(\d+))?$/);
  if (!m) return null;
  const n = Number(m[1].replace(/[. ]/g, "") + (m[2] ? `.${m[2]}` : ""));
  if (!Number.isFinite(n)) return null;
  return { wert: neg && n !== 0 ? -n : n, dez: m[2] ? m[2].length : 0, faktor };
}

/** Rundungsspielraum eines Werts in EUR (halbe letzte Stelle der Quelle). */
function spielraum(z: Zahl, faktor: number): number {
  return faktor * 0.5 * Math.pow(10, -z.dez) + 0.001;
}

// ── Tabellenkopf ─────────────────────────────────────────────────────────────

const MONATE = "Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember";
const DATUM_QUELLE = `\\d{1,2}\\.\\s?(?:\\d{1,2}\\.|(?:${MONATE}))\\s?((?:19|20)\\d{2})(?!\\d)`;
const JAHR_QUELLE = `(?<![\\d.,])((?:19[89]|20\\d)\\d)(?!\\d|[.,]\\d)`;
const FUELLWORT_RE =
  /vorjahr(?:es)?|vj\.?|vorperiode|gesch(?:ä|ae)ftsjahr(?:es)?|berichtsjahr|laufendes\s+jahr|lfd\.?\s*jahr|anhang|tz\.?|textziffer|note|anm\.?|ziffer|erl(?:ä|ae)uterung(?:en)?|ver(?:ä|ae)nderung(?:en)?|abweichung(?:en)?|differenz|delta|aktiva|passiva|aktivseite|passivseite|bilanz|stand|angaben|betr(?:ä|ae)ge|zum|am|per|bis|vom|von|in|und|gj/gi;

interface KopfZelle {
  leer: boolean;
  jahr: number | null;
  /** Jahr stammt aus einem Datum (nicht aus einer nackten Jahreszahl). */
  datum: boolean;
  faktor: number | null;
  fremd: boolean;
  vorjahr: boolean;
  aktuell: boolean;
  anhang: boolean;
  ignor: boolean;
}

/** Zelle als Teil eines Tabellenkopfs lesen; null, wenn sie etwas anderes enthaelt. */
function leseKopfZelle(roh: string): KopfZelle | null {
  let t = roh.replace(/\\\|/g, "|").trim();
  const z: KopfZelle = { leer: t === "", jahr: null, datum: false, faktor: null, fremd: false, vorjahr: false, aktuell: false, anhang: false, ignor: false };
  if (z.leer) return z;
  // Zeitraum "01.01.2023 - 31.12.2023": das letzte Datum zaehlt (Stichtag).
  for (const m of t.matchAll(new RegExp(DATUM_QUELLE, "g"))) {
    z.jahr = Number(m[1]);
    z.datum = true;
  }
  t = t.replace(new RegExp(DATUM_QUELLE, "g"), " ");
  for (const m of t.matchAll(new RegExp(JAHR_QUELLE, "g"))) if (!z.datum) z.jahr = Number(m[1]);
  t = t.replace(new RegExp(JAHR_QUELLE, "g"), " ");
  const f = faktorAus(t);
  if (f === "fremd") z.fremd = true;
  else z.faktor = f;
  t = ohneEinheiten(t);
  if (/vorjahr|(?<![A-Za-z])vj(?![A-Za-z])|vorperiode/i.test(t)) z.vorjahr = true;
  if (/gesch(?:ä|ae)ftsjahr|berichtsjahr|laufendes\s+jahr|lfd\.?\s*jahr/i.test(t)) z.aktuell = true;
  if (/anhang|(?<![A-Za-z])tz(?![A-Za-z])|textziffer|(?<![A-Za-z])note(?![A-Za-z])|(?<![A-Za-z])anm(?![A-Za-z])|ziffer|erl(?:ä|ae)uterung/i.test(t)) z.anhang = true;
  if (/%|ver(?:ä|ae)nderung|abweichung|differenz|delta|\+\s*\/\s*[-–]/i.test(t)) z.ignor = true;
  t = t.replace(FUELLWORT_RE, " ").replace(/[\s/\-–—().:,;%+*]/g, "");
  if (FREMD_RE.test(roh)) t = t.replace(/USD|GBP|CHF|TDM|DM|[$£]/g, "");
  return t === "" ? z : null;
}

/**
 * Ist die Zeile ein Tabellenkopf? Alle Wertspalten duerfen nur Datum, Jahr, Einheit
 * oder Marken ("Vorjahr", "Anhang", "%") enthalten. Nackte Jahreszahlen zaehlen nur
 * am Tabellenanfang und nur ohne Postenbezeichnung, sonst sind es Betraege.
 */
function kopfZeile(zellen: string[], amAnfang: boolean, textModus: boolean): KopfZelle[] | null {
  if (zellen.length < 2) return null;
  const rest: KopfZelle[] = [];
  for (const c of zellen.slice(1)) {
    const k = leseKopfZelle(c);
    if (!k) return null;
    rest.push(k);
  }
  if (!rest.some((x) => x.jahr !== null || x.faktor !== null || x.vorjahr || x.aktuell || x.fremd)) return null;
  const stark = rest.some((x) => x.datum || x.faktor !== null || x.vorjahr || x.aktuell || x.fremd);
  const erste = leseKopfZelle(zellen[0]);
  if (!erste) {
    // Freie Bezeichnung in der ersten Zelle ("Bezeichnung", "Posten"): nur mit starkem Kopf.
    if (textModus || !stark) return null;
    const f = faktorAus(zellen[0]);
    return [{ leer: false, jahr: null, datum: false, faktor: typeof f === "number" ? f : null, fremd: f === "fremd", vorjahr: false, aktuell: false, anhang: false, ignor: false }, ...rest];
  }
  if (!stark && !amAnfang) return null;
  return [erste, ...rest];
}

interface Spalte {
  jahr: number;
  faktor: number;
}
interface Zuordnung {
  /** Spaltenindex → Jahr und Faktor; nur Wertspalten. */
  spalten: Map<number, Spalte>;
  hinweise: string[];
}

const LEER_ZUORDNUNG: Zuordnung = { spalten: new Map(), hinweise: [] };

/**
 * Wertspalten einem Geschaeftsjahr und einer Einheit zuordnen. Weil colspan und
 * rowspan beim Speichern verloren gehen, zaehlt bei zwei Jahren im Kopf und mehr
 * Wertspalten die Lage: letzte Wertspalte = Vorjahr, alle davor = Geschaeftsjahr
 * (Vorspalte und Hauptspalte).
 */
function ordneSpalten(kopf: KopfZelle[][], n: number, daten: string[][], jahrDok: number | null, geerbt: number | null): Zuordnung {
  const hinweise: string[] = [];
  const m: KopfZelle[] = [];
  for (let k = 0; k < n; k++) {
    const z: KopfZelle = { leer: true, jahr: null, datum: false, faktor: null, fremd: false, vorjahr: false, aktuell: false, anhang: false, ignor: false };
    for (const zeile of kopf) {
      const c = zeile[k];
      if (!c || c.leer) continue;
      z.leer = false;
      if (c.jahr !== null && (c.datum || !z.datum)) {
        z.jahr = c.jahr;
        z.datum = z.datum || c.datum;
      }
      if (c.faktor !== null) z.faktor = c.faktor;
      z.fremd = z.fremd || c.fremd;
      z.vorjahr = z.vorjahr || c.vorjahr;
      z.aktuell = z.aktuell || c.aktuell;
      z.anhang = z.anhang || c.anhang;
      z.ignor = z.ignor || c.ignor;
    }
    m.push(z);
  }
  if (m.some((z) => z.fremd)) return { spalten: new Map(), hinweise: ["Tabelle in anderer Währung als Euro, nicht gelesen"] };

  const zahlen = (k: number): Zahl[] => daten.map((z) => leseZahl(z[k] ?? "")).filter((x): x is Zahl => x !== null);
  let wSp: number[] = [];
  for (let k = 1; k < n; k++) if (!m[k].anhang && !m[k].ignor && zahlen(k).length > 0) wSp.push(k);
  // Spalte mit Anhang-Ziffern ohne eigenen Kopf: erste Wertspalte, nur kleine ganze Zahlen,
  // waehrend andere Spalten echte Betraege tragen. Liegt der Kopf nicht ueber den
  // Wertspalten, kann ueber der Ziffernspalte ein fremdes Datum stehen; dann zaehlt nur der Inhalt.
  if (wSp.length >= 2 && ((m[wSp[0]].jahr === null && m[wSp[0]].faktor === null) || !wSp.every((k) => m[k].jahr !== null))) {
    const erste = zahlen(wSp[0]);
    const klein = erste.length >= 2 && erste.every((z) => z.dez === 0 && z.faktor === null && Math.abs(z.wert) <= 99);
    const gross = wSp.slice(1).some((k) => zahlen(k).some((z) => Math.abs(z.wert) >= 1000 || z.dez > 0));
    if (klein && gross) wSp = wSp.slice(1);
  }
  if (wSp.length === 0) return { spalten: new Map(), hinweise };

  const jahre: number[] = [];
  const jahrFaktor = new Map<number, number>();
  for (let k = 1; k < n; k++) {
    const j = m[k].jahr;
    if (j === null || m[k].anhang || m[k].ignor) continue;
    if (!jahre.includes(j)) jahre.push(j);
    if (m[k].faktor !== null && !jahrFaktor.has(j)) jahrFaktor.set(j, m[k].faktor as number);
  }
  const faktoren = new Set<number>();
  for (let k = 1; k < n; k++) if (m[k].faktor !== null && !m[k].anhang && !m[k].ignor) faktoren.add(m[k].faktor as number);
  const einziger = faktoren.size === 1 ? [...faktoren][0] : null;
  const eck = m[0].faktor;

  const jahrVon = new Map<number, number>();
  const ausgerichtet = wSp.every((k) => m[k].jahr !== null);
  if (ausgerichtet) {
    for (const k of wSp) jahrVon.set(k, m[k].jahr as number);
  } else if (jahre.length === 2 && jahre[0] > jahre[1] && wSp.length >= 2 && wSp.length <= 4) {
    // Kopf und Wertspalten liegen nicht uebereinander (colspan verloren). Zwei Spalten: nur
    // verschoben. Drei: Vorspalte, Hauptspalte, Vorjahr. Vier: Vor- und Hauptspalte je Jahr.
    const grenze = wSp.length === 4 ? 2 : wSp.length - 1;
    wSp.forEach((k, i) => jahrVon.set(k, i < grenze ? jahre[0] : jahre[1]));
    // Gegenprobe: Vorspalte und Hauptspalte tragen nur in wenigen Zeilen beide einen Wert
    // (letzte Unterposition mit Summe). Stehen meist beide, sind es andere Spalten
    // (Prozent, Veraenderung) und die Zuordnung waere geraten.
    for (const j of jahre) {
      const gruppe = wSp.filter((k) => jahrVon.get(k) === j);
      if (gruppe.length < 2) continue;
      let belegt = 0;
      let doppelt = 0;
      for (const z of daten) {
        const c = gruppe.filter((k) => leseZahl(z[k] ?? "") !== null).length;
        if (c >= 1) belegt++;
        if (c >= 2) doppelt++;
      }
      if (doppelt * 2 > belegt) jahrVon.clear();
    }
  } else if (jahre.length === 1) {
    for (const k of wSp) {
      if (m[k].jahr !== null) jahrVon.set(k, m[k].jahr as number);
      else if (m[k].vorjahr) jahrVon.set(k, jahre[0] - 1);
      else if (m[k].aktuell) jahrVon.set(k, jahre[0]);
    }
  } else if (jahre.length === 0 && jahrDok !== null) {
    for (const k of wSp) {
      if (m[k].vorjahr) jahrVon.set(k, jahrDok - 1);
      else if (m[k].aktuell) jahrVon.set(k, jahrDok);
    }
  }
  // Alles andere (drei und mehr Jahre ohne passende Lage, aeltere Spalte zuerst bei
  // verschobenem Kopf) bleibt ohne Zuordnung.
  if (jahrVon.size === 0) {
    hinweise.push("Spalten der Tabelle keinem Geschäftsjahr zuordenbar");
    return { spalten: new Map(), hinweise };
  }

  // rowspan in der ersten Kopfzelle verschiebt die Einheitenzeile um eine Spalte nach
  // links: Einheit in der Ecke, letzte Jahresspalte ohne Einheit, alle davor mit.
  const mitJahr = wSp.filter((k) => m[k].jahr !== null);
  const verschoben =
    ausgerichtet && eck !== null && mitJahr.length >= 2 && m[mitJahr[mitJahr.length - 1]].faktor === null && mitJahr.slice(0, -1).every((k) => m[k].faktor !== null);

  const spalten = new Map<number, Spalte>();
  for (const k of wSp) {
    const jahr = jahrVon.get(k);
    if (jahr === undefined) continue;
    let f: number | null;
    if (verschoben) {
      const i = mitJahr.indexOf(k);
      f = i === 0 ? eck : m[mitJahr[i - 1]].faktor;
    } else {
      f = (m[k].jahr === null ? m[k].faktor : null) ?? (ausgerichtet ? m[k].faktor : (jahrFaktor.get(jahr) ?? null)) ?? einziger ?? eck ?? geerbt;
    }
    if (f === null) {
      // Ohne Einheitenangabe gelten nur Betraege mit Cent als Euro. Ganze Zahlen koennten
      // TEUR sein (die Angabe stuende in einer Ueberschrift, die nicht gespeichert wird).
      const z = zahlen(k).filter((x) => x.wert !== 0);
      if (z.length > 0 && z.filter((x) => x.dez === 2).length >= Math.ceil(z.length * 0.8)) f = 1;
    }
    if (f === null) {
      hinweise.push(`Einheit der Spalte ${jahr} nicht erkennbar, Spalte nicht gelesen`);
      continue;
    }
    spalten.set(k, { jahr, faktor: f });
  }
  return { spalten, hinweise };
}

// ── Zeilen und Posten ────────────────────────────────────────────────────────

interface Betrag {
  wert: number;
  tol: number;
}

interface Zeile {
  /** Originalzeile, gekuerzt. */
  roh: string;
  /** Bezeichnung bereinigt: ohne Gliederungsziffer und Fussnote, klein, Umlaute als ae/oe/ue. */
  label: string;
  /** Gliederungsebene: 1 = "A.", 2 = "I.", 3 = "1.", 4 = "a)"; null ohne Ziffer. */
  ebene: number | null;
  /** "davon"-Vermerk: zaehlt nie als eigener Posten. */
  davon: boolean;
  /** Jahr → Betraege in Spaltenreihenfolge (EUR). */
  werte: Map<number, Betrag[]>;
}

function kuerze(s: string, max = 160): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function ascii(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function leseLabel(roh: string): { label: string; ebene: number | null; davon: boolean } {
  let t = roh.replace(/\\\|/g, "|").replace(/\u00a0/g, " ").trim();
  t = t.replace(/^[\s\-–•·*]+(?=\S)/, "");
  const davon = /^\(?\s*(?:davon|darunter|hiervon)(?![A-Za-zäöü])/i.test(t);
  let ebene: number | null = null;
  const num = t.match(/^(?:([IVX]{1,5})\.|([A-Z])\.|(\d{1,2})\.|([a-z])[).])\s*(?=\S)/);
  if (num && !/^\d{1,2}\.\s?\d/.test(t)) {
    ebene = num[1] ? 2 : num[2] ? 1 : num[3] ? 3 : 4;
    t = t.slice(num[0].length);
  }
  // "Bilanzgewinn - davon Gewinnvortrag EUR 100,00" → nur der Posten vor dem Vermerk.
  t = t.replace(/[\s,;:(\-–]+(?:davon|darunter|hiervon)(?![A-Za-zäöü]).*$/i, "");
  for (let i = 0; i < 3; i++) {
    const vorher = t;
    t = t
      .replace(/\s*\((?!stammkapital|grundkapital)[^()]*\)\s*$/i, "")
      .replace(/\s*(?:\d{1,2}\)|[¹²³⁴⁵⁶⁷⁸⁹⁰]+\)?|\*+\)?)\s*$/, "")
      .replace(/(?<=[A-Za-zäöüß)])\s+\d{1,2}$/, "")
      .replace(/[\s:.]+$/, "");
    if (t === vorher) break;
  }
  return { label: ascii(t), ebene, davon };
}

const SLASH = "\\s?(?:\\/|-|oder|bzw\\.?)\\s?";
const POSTEN: Record<string, RegExp> = {
  eigenkapital: /^(?:summe (?:des )?)?(?:buchmaessiges )?eigenkapital(?:s)?(?: gesamt| insgesamt)?$/,
  nichtGedeckt: /^nicht durch eigenkapital gedeckter fehlbetrag$/,
  gezeichnetesKapital: /^(?:gezeichnetes kapital(?: \((?:stammkapital|grundkapital)\))?|stammkapital|grundkapital)$/,
  kapitalruecklage: /^kapitalruecklagen?$/,
  gewinnruecklagen: /^(?:gewinnruecklagen?|gesetzliche ruecklagen?|satzungsmaessige ruecklagen?|andere gewinnruecklagen|ruecklage fuer anteile an einem herrschenden oder mehrheitlich beteiligten unternehmen)$/,
  gewinnVerlustvortrag: new RegExp(`^(?:gewinnvortrag|verlustvortrag|gewinn-?${SLASH}verlustvortrag|gewinnvortrag${SLASH}verlustvortrag|verlustvortrag${SLASH}gewinnvortrag|ergebnisvortrag)(?: aus dem vorjahr| aus vorjahren)?$`),
  jahresergebnis: new RegExp(`^(?:jahresueberschuss|jahresfehlbetrag|jahresueberschuss${SLASH}-?(?:jahres)?fehlbetrag|jahresfehlbetrag${SLASH}-?(?:jahres)?ueberschuss|jahresergebnis)$`),
  bilanzgewinn: new RegExp(`^(?:bilanzgewinn|bilanzverlust|bilanzgewinn${SLASH}-?(?:bilanz)?verlust|bilanzverlust${SLASH}-?(?:bilanz)?gewinn|bilanzergebnis)$`),
  liquideMittel:
    /^(?:(?:schecks, )?kassenbestand(?:,| und) .*guthaben bei kreditinstituten(?: und schecks)?|kassenbestand und guthaben bei kreditinstituten|kasse(?:nbestand)?(?:,| und) bank(?:guthaben)?|guthaben bei kreditinstituten(?:,| und) kassenbestand|guthaben bei kreditinstituten|fluessige mittel|liquide mittel|kassenbestand|bankguthaben)$/,
  rueckstellungen: /^(?:summe (?:der )?)?rueckstellungen(?: gesamt| insgesamt)?$/,
  pensionsrueckstellungen: /^(?:rueckstellungen fuer pensionen(?: (?:und|u\.) aehnliche verpflichtungen)?|pensionsrueckstellungen(?: (?:und|u\.) aehnliche verpflichtungen)?)$/,
  verbindlichkeiten: /^(?:summe (?:der )?)?verbindlichkeiten(?: gesamt| insgesamt)?$/,
  bilanzsumme: /^(?:bilanzsumme(?:,? (?:summe )?(?:aktiva|passiva))?|summe (?:der )?(?:aktiva|passiva)|summe (?:aktiv|passiv)seite|(?:aktiva|passiva) (?:gesamt|insgesamt))$/,
  umsatz: /^umsatzerloese$/,
};

/** Posten, die auf der obersten Ebene stehen und einen Abschnitt beenden. */
const HAUPTPOSTEN_RE =
  /^(?:eigenkapital|rueckstellungen|verbindlichkeiten|rechnungsabgrenzungsposten|passive latente steuern|aktive latente steuern|sonderposten.*|anlagevermoegen|umlaufvermoegen|nicht durch eigenkapital gedeckter fehlbetrag|ausgleichsposten.*|bilanzsumme.*|summe (?:der )?(?:aktiva|passiva).*)$/;
const AKTIV_ANKER =
  /^(?:anlagevermoegen|umlaufvermoegen|vorraete|sachanlagen|finanzanlagen|immaterielle vermoegensgegenstaende|forderungen und sonstige vermoegensgegenstaende|nicht durch eigenkapital gedeckter fehlbetrag)$/;
const PASSIV_ANKER = /^(?:eigenkapital|rueckstellungen|verbindlichkeiten|gezeichnetes kapital|stammkapital|kapitalruecklagen?|gewinnruecklagen?|gewinnvortrag|verlustvortrag)$/;
const GUV_ANKER =
  /^(?:umsatzerloese|rohergebnis|materialaufwand|personalaufwand|abschreibungen.*|sonstige betriebliche (?:aufwendungen|ertraege)|steuern vom einkommen und (?:vom )?ertrag|ergebnis nach steuern|sonstige steuern|zinsen und aehnliche aufwendungen)$/;
const SUMMEN_LABEL_RE = /^(?:summe|zwischensumme|gesamt)/;

// ── Tabellen einlesen ────────────────────────────────────────────────────────

interface RohTabelle {
  zellen: string[][];
  roh: string[];
  textModus: boolean;
  abgeschnitten: boolean;
  /** Einheit aus Beschriftung oder dem Satz davor ("Angaben in TEUR"). */
  geerbt: number | null;
}

/** Deckel des Producers je Block (block-store.ts MAX_TEXT_CHARS); laengere Tabellen sind abgeschnitten. */
const BLOCK_DECKEL = 12_000;

function markdownTabelle(zeilen: string[], abgeschnitten: boolean, geerbt: number | null): RohTabelle {
  const t: RohTabelle = { zellen: [], roh: [], textModus: false, abgeschnitten, geerbt };
  let rest = zeilen;
  if (abgeschnitten && rest.length > 0 && !rest[rest.length - 1].trim().endsWith("|")) rest = rest.slice(0, -1);
  for (const l of rest) {
    const s = l.trim();
    if (/^\|\s*:?-{2,}/.test(s)) continue;
    const c = s
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/(?<!\\)\|/)
      .map((x) => x.replace(/\\\|/g, "|").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim());
    if (c.every((x) => x === "")) continue;
    t.zellen.push(c);
    t.roh.push(kuerze(c.filter((x) => x !== "").join(" | ")));
  }
  return t;
}

const DATUM_ODER_MARKE = new RegExp(`${DATUM_QUELLE}|${JAHR_QUELLE}|Gesch(?:ä|ae)ftsjahr|Berichtsjahr|Vorjahr|(?<![A-Za-z])Vj\\.?`, "gi");

/** Kopfzeile in Fliesstext ("Aktiva 31.12.2023 EUR 31.12.2022 EUR") in Zellen zerlegen. */
function kopfAusTextzeile(zeile: string): string[] | null {
  const anker: number[] = [];
  let vorher: { ende: number; datum: boolean } | null = null;
  for (const m of zeile.matchAll(DATUM_ODER_MARKE)) {
    const start = m.index ?? 0;
    const datum = /^\d/.test(m[0]);
    // "01.01.2023 - 31.12.2023" und "Vorjahr 31.12.2022" bleiben eine Zelle.
    const zwischen: string = vorher ? zeile.slice(vorher.ende, start) : "";
    const gleicheZelle: boolean = vorher !== null && ((vorher.datum && datum && /^\s*(?:-|–|bis|bis zum)\s*$/.test(zwischen)) || (!vorher.datum && datum && /^\s*(?:zum|am|per)?\s*$/.test(zwischen)));
    if (!gleicheZelle) anker.push(start);
    vorher = { ende: start + m[0].length, datum };
  }
  let zellen: string[];
  if (anker.length > 0) {
    zellen = [zeile.slice(0, anker[0]).trim()];
    anker.forEach((a, i) => zellen.push(zeile.slice(a, anker[i + 1] ?? zeile.length).trim()));
  } else {
    const teile = zeile.trim().split(/\s+/);
    if (teile.length === 0 || teile.length > 6 || !teile.every(istNurEinheit)) return null;
    zellen = ["", ...teile];
  }
  return kopfZeile(zellen, true, true) ? zellen : null;
}

function istNurEinheit(t: string): boolean {
  return typeof faktorAus(t) === "number" && ohneEinheiten(t).trim() === "";
}

/** Textzeile "Posten 1.234,56 2.345,67" von rechts in Bezeichnung und Zahlen zerlegen. */
function datenAusTextzeile(zeile: string): { label: string; zahlen: string[] } {
  const teile = zeile.trim().split(/\s+/);
  const zahlen: string[] = [];
  let i = teile.length - 1;
  while (i >= 0) {
    const t = teile[i];
    if (istNurEinheit(t) && i > 0 && leseZahl(teile[i - 1]) !== null) {
      // "12.500,00 EUR": Einheit haengt an der Zahl davor.
      zahlen.unshift(`${teile[i - 1]} ${t}`);
      i -= 2;
      continue;
    }
    if (leseZahl(t) === null) break;
    zahlen.unshift(t);
    i--;
  }
  return { label: teile.slice(0, i + 1).join(" "), zahlen };
}

function textTabelle(zeilen: string[], geerbt: number | null): RohTabelle {
  const t: RohTabelle = { zellen: [], roh: [], textModus: true, abgeschnitten: false, geerbt };
  let erwartet: number | null = null;
  for (const l of zeilen) {
    const s = l.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    if (s === "") continue;
    const kopf = kopfAusTextzeile(s);
    if (kopf) {
      erwartet = kopf.length - 1;
      t.zellen.push(kopf);
      t.roh.push(kuerze(s));
      continue;
    }
    const d = datenAusTextzeile(s);
    let zahlen = d.zahlen;
    if (erwartet !== null && zahlen.length === erwartet + 1) {
      // Fussnotenziffer zwischen Bezeichnung und Betraegen ("Rueckstellungen 3 45.000,00 40.000,00").
      const erste = leseZahl(zahlen[0]);
      if (erste && erste.dez === 0 && erste.faktor === null && Math.abs(erste.wert) <= 99 && !/[.]/.test(zahlen[0])) zahlen = zahlen.slice(1);
    }
    // Im Fliesstext fehlt die Spaltenlage: nur Zeilen mit genau einer Zahl je Spalte zaehlen.
    if (erwartet === null || zahlen.length !== erwartet) zahlen = [];
    t.zellen.push([d.label, ...zahlen]);
    t.roh.push(kuerze(s));
  }
  return t;
}

const EINHEIT_HINWEIS_RE = /(?:angaben|betr(?:ä|ae)ge|werte|zahlen|alle)[^.|]{0,60}?\bin\s+(?:T€|TEUR|Tsd|Tausend|Mio|EUR|Euro|€)/i;

/** Eingabe in Tabellen (Markdown oder zeilenweiser Text) und Prosa-Stuecke zerlegen. */
function zerlege(bloecke: BilanzBlock[]): { tabellen: RohTabelle[]; prosa: string[] } {
  const tabellen: RohTabelle[] = [];
  const prosa: string[] = [];
  // Einheiten-Hinweis ("Angaben in TEUR") gilt nur fuer die Tabelle DIREKT danach: im selben
  // Block oder im Block mit der naechsten Ordnungszahl. Zwischen gefilterten Bloecken
  // (ladeBilanzKennzahlen holt nicht alle) darf er nicht ueberspringen.
  let geerbt: { faktor: number; index: number; ordinal: number | null } | null = null;
  for (let index = 0; index < bloecke.length; index++) {
    const b = bloecke[index];
    const text = String(b.text ?? "");
    if (text.trim() === "") continue;
    const zeilen = text.split(/\r?\n/);
    let puffer: string[] = [];
    let art: "md" | "txt" | null = null;
    let beschriftung: number | null = null;
    const hinweisGilt = (): number | null => {
      if (!geerbt) return null;
      if (geerbt.index === index) return geerbt.faktor;
      const direktDanach = typeof b.ordinal === "number" && geerbt.ordinal !== null ? b.ordinal === geerbt.ordinal + 1 : index === geerbt.index + 1;
      return direktDanach ? geerbt.faktor : null;
    };
    const leeren = () => {
      if (puffer.length === 0) return;
      if (art === "md") {
        tabellen.push(markdownTabelle(puffer, text.length >= BLOCK_DECKEL, beschriftung ?? hinweisGilt()));
        geerbt = null;
        beschriftung = null;
      } else {
        // Zeilenweiser Text kann eine Bilanz in Textform sein; Saetze werden zusaetzlich
        // fuer das Jahresergebnis und den Einheiten-Hinweis vor einer Tabelle gebraucht.
        prosa.push(...puffer);
        if (puffer.length >= 2) tabellen.push(textTabelle(puffer, hinweisGilt()));
        const letzte = puffer[puffer.length - 1];
        const f = EINHEIT_HINWEIS_RE.test(letzte) ? faktorAus(letzte) : null;
        geerbt = typeof f === "number" ? { faktor: f, index, ordinal: typeof b.ordinal === "number" ? b.ordinal : null } : null;
      }
      puffer = [];
    };
    for (const l of zeilen) {
      const s = l.trim();
      if (s === "") continue;
      if (/^CAPTION:/i.test(s)) {
        leeren();
        const f = faktorAus(s);
        beschriftung = typeof f === "number" ? f : null;
        continue;
      }
      const jetzt: "md" | "txt" = s.startsWith("|") ? "md" : "txt";
      if (art !== jetzt) leeren();
      art = jetzt;
      puffer.push(l);
    }
    leeren();
  }
  return { tabellen, prosa };
}

// ── Abschnitte (Aktiva, Passiva, GuV) ────────────────────────────────────────

interface Abschnitt {
  art: "aktiv" | "passiv" | "gemischt" | "guv";
  zeilen: Zeile[];
  abgeschnitten: boolean;
  jahre: number[];
}

function baueZeilen(t: RohTabelle, jahrDok: number | null, erbe: { n: number; zu: Zuordnung } | null, hinweise: string[]): { zeilen: Zeile[]; zuordnung: Zuordnung | null; n: number } {
  let n = Math.max(0, ...t.zellen.map((z) => z.length));
  let zellen = t.zellen.map((z) => {
    // Zeile ohne Bezeichnungszelle (alle Zellen Zahlen, eine Spalte zu wenig): nach rechts ruecken.
    if (z.length === n - 1 && z.length > 0 && z.every((c) => c === "" || leseZahl(c) !== null) && leseZahl(z[0]) !== null) return ["", ...z];
    return [...z, ...Array<string>(n - z.length).fill("")];
  });
  // Gliederungsziffer in eigener Spalte ("A." | "Eigenkapital" | …): mit der Bezeichnung verbinden.
  if (!t.textModus && n >= 3) {
    const ziffer = zellen.filter((z) => /^(?:[A-Z]|[IVX]{1,5}|\d{1,2}|[a-z])[.)]$/.test(z[0])).length;
    const sonst = zellen.filter((z) => z[0] !== "" && !/^(?:[A-Z]|[IVX]{1,5}|\d{1,2}|[a-z])[.)]$/.test(z[0])).length;
    const textDaneben = zellen.filter((z) => z[1] !== "" && leseZahl(z[1]) === null).length;
    if (ziffer >= 2 && sonst === 0 && textDaneben >= ziffer) {
      zellen = zellen.map((z) => [`${z[0]} ${z[1]}`.trim(), ...z.slice(2)]);
      n -= 1;
    }
  }
  // Fremder Kopf (Spiegel: "Zugänge", "Restlaufzeit"): Text in Wertspalten, der weder Zahl
  // noch Kopfangabe ist. Solche Tabellen erben keine Spaltenzuordnung.
  const fremderText = zellen.some((z) => z.slice(1).some((c) => c !== "" && leseZahl(c) === null && leseKopfZelle(c) === null));
  // Tabelle in Teile zerlegen: Kopfzeilen und die Datenzeilen bis zum naechsten Kopf.
  const teile: Array<{ kopf: KopfZelle[][]; seite: string | null; daten: number[] }> = [{ kopf: [], seite: null, daten: [] }];
  zellen.forEach((z, i) => {
    let letzter = teile[teile.length - 1];
    const k = kopfZeile(z, teile.length === 1 && letzter.daten.length === 0, t.textModus);
    if (k) {
      if (letzter.daten.length > 0) {
        letzter = { kopf: [], seite: null, daten: [] };
        teile.push(letzter);
      }
      letzter.kopf.push(k);
      const seite = z[0].match(/^(aktiva|passiva|aktivseite|passivseite)(?![a-zäöü])/i);
      if (seite) letzter.seite = seite[1].toLowerCase();
    } else {
      letzter.daten.push(i);
    }
  });
  const zeilen: Zeile[] = [];
  let zu: Zuordnung | null = null;
  let eigenerKopf: Zuordnung | null = null;
  let geerbt: Zuordnung | null = null;
  for (const teil of teile) {
    const nurEinheiten = teil.kopf.length > 0 && teil.kopf.every((zeile) => zeile.slice(1).every((c) => c.jahr === null && !c.vorjahr && !c.aktuell && !c.fremd));
    if (nurEinheiten && zu !== null && zu.spalten.size > 0) {
      // Einheitenzeile mitten in der Tabelle (nach "Passiva"): Die Jahre bleiben, die Einheit gilt neu.
      const spalten = new Map<number, Spalte>();
      for (const [k, alt] of zu.spalten) {
        const f = teil.kopf.map((zeile) => zeile[k]?.faktor ?? null).find((x) => x !== null);
        spalten.set(k, { jahr: alt.jahr, faktor: f ?? alt.faktor });
      }
      zu = { spalten, hinweise: [] };
    } else if (teil.kopf.length > 0) {
      zu = ordneSpalten(teil.kopf, n, teil.daten.map((i) => zellen[i]), jahrDok, t.geerbt);
      for (const h of zu.hinweise) if (!hinweise.includes(h)) hinweise.push(h);
      if (zu.spalten.size > 0) eigenerKopf = eigenerKopf ?? zu;
    } else if (zu === null) {
      // Tabelle ohne eigenen Kopf (Passivseite nach der Aktivseite): Zuordnung der
      // vorigen Bilanztabelle uebernehmen, wenn die Spaltenzahl gleich ist.
      zu = erbe && erbe.n === n && !fremderText ? erbe.zu : LEER_ZUORDNUNG;
      if (zu.spalten.size > 0) geerbt = zu;
    }
    // "Passiva 31.12.2023 EUR …" als Kopfzeile: trennt die Seiten wie eine eigene Zeile "Passiva".
    if (teil.seite) zeilen.push({ roh: teil.seite, label: teil.seite, ebene: null, davon: false, werte: new Map() });
    for (const i of teil.daten) {
      const z = zellen[i];
      const l = leseLabel(z[0]);
      const werte = new Map<number, Betrag[]>();
      for (const [k, sp] of zu.spalten) {
        const zahl = leseZahl(z[k] ?? "");
        if (!zahl) continue;
        const f = zahl.faktor ?? sp.faktor;
        const liste = werte.get(sp.jahr) ?? [];
        liste.push({ wert: zahl.wert * f, tol: spielraum(zahl, f) });
        werte.set(sp.jahr, liste);
      }
      zeilen.push({ roh: t.roh[i], label: l.label, ebene: l.ebene, davon: l.davon, werte });
    }
  }
  return { zeilen, zuordnung: eigenerKopf ?? geerbt, n };
}

function einordnen(zeilen: Zeile[], abgeschnitten: boolean): Abschnitt[] {
  // Eine Tabelle kann beide Seiten enthalten: an "Aktiva"/"Passiva"-Zeilen ohne Wert teilen.
  const teile: Zeile[][] = [[]];
  for (const z of zeilen) {
    if (/^(?:aktiva|passiva|aktivseite|passivseite)$/.test(z.label) && z.werte.size === 0) teile.push([]);
    else teile[teile.length - 1].push(z);
  }
  const out: Abschnitt[] = [];
  for (const teil of teile) {
    const labels = new Set(teil.filter((z) => !z.davon).map((z) => z.label));
    const zaehle = (re: RegExp) => [...labels].filter((l) => re.test(l)).length;
    const aktiv = zaehle(AKTIV_ANKER);
    const passiv = zaehle(PASSIV_ANKER);
    const summe = zaehle(POSTEN.bilanzsumme) > 0 ? 1 : 0;
    const guv = zaehle(GUV_ANKER);
    const jahre = [...new Set(teil.flatMap((z) => [...z.werte.keys()]))].sort((a, b) => b - a);
    if (jahre.length === 0) continue;
    let art: Abschnitt["art"] | null = null;
    const istAktiv = aktiv >= 2 || (aktiv >= 1 && summe === 1);
    const istPassiv = passiv >= 2 || (passiv >= 1 && summe === 1 && aktiv === 0);
    if (istAktiv && istPassiv) art = "gemischt";
    else if (istPassiv) art = "passiv";
    else if (istAktiv) art = "aktiv";
    else if (guv >= 2) art = "guv";
    if (art) out.push({ art, zeilen: teil, abgeschnitten, jahre });
  }
  return out;
}

interface Kandidat extends Betrag {
  zeile: string;
  herkunft: Herkunft;
  ausFehlbetrag?: true;
  /** Bereinigte Bezeichnung der Fundzeile (fuer Zeilenpaare wie Gewinnvortrag/Verlustvortrag). */
  label?: string;
}

/** Beendet die Zeile den Abschnitt, den `kopf` eroeffnet? Mit Gliederungsziffern zaehlt die Ebene, sonst der Posten. */
function endetAbschnitt(kopf: Zeile, z: Zeile): boolean {
  if (kopf.ebene !== null && z.ebene !== null) return z.ebene <= kopf.ebene;
  return HAUPTPOSTEN_RE.test(z.label);
}

/** Posten, die das Eigenkapital mindern, auch wenn sie ohne Minuszeichen gedruckt sind. */
function abzugsposten(label: string): boolean {
  return (
    (/verlustvortrag/.test(label) && !/gewinn/.test(label)) ||
    (/jahresfehlbetrag/.test(label) && !/ueberschuss/.test(label)) ||
    (/bilanzverlust/.test(label) && !/gewinn/.test(label)) ||
    /^nicht eingeforderte ausstehende einlagen|^eigene anteile/.test(label)
  );
}

/**
 * Zeile mit zwei Werten im selben Jahr (Vorspalte und Hauptspalte): Der erste Wert ist
 * der Posten selbst, wenn der zweite die Summe der Posten bis hierher ist.
 */
function postenWertBeiSumme(a: Abschnitt, i: number, jahr: number): Betrag | null {
  const w = a.zeilen[i].werte.get(jahr);
  if (!w || w.length !== 2) return null;
  let summe = w[0].wert;
  let summeVz = abzugsposten(a.zeilen[i].label) ? -Math.abs(w[0].wert) : w[0].wert;
  let tol = w[0].tol + w[1].tol + 0.01;
  let n = 1;
  for (let k = i - 1; k >= 0; k--) {
    const z = a.zeilen[k];
    if (z.davon) continue;
    const v = z.werte.get(jahr);
    // Zeile ohne jeden Wert = Kopf des Abschnitts; Zeile mit Wert nur im anderen Jahr zaehlt nicht mit.
    if (z.label === "" || z.werte.size === 0) break;
    if (!v || v.length === 0) continue;
    if (v.length !== 1) break;
    summe += v[0].wert;
    summeVz += abzugsposten(z.label) ? -Math.abs(v[0].wert) : v[0].wert;
    tol += v[0].tol;
    n++;
  }
  if (n < 2) return null;
  return Math.abs(w[1].wert - summe) <= tol || Math.abs(w[1].wert - summeVz) <= tol ? w[0] : null;
}

interface AbschnittLesung {
  /** Bestaetigte Summe des Abschnitts, wenn die Kopfzeile selbst keinen Wert traegt. */
  summe: Kandidat | null;
  /** Zeilenindex → Betrag mit rechnerisch bestaetigtem Vorzeichen (nur Verlustposten). */
  vorzeichen: Map<number, number>;
}

/**
 * Abschnitt unter einer Kopfzeile ("A. Eigenkapital") gegen seine gedruckte Summe pruefen.
 *
 * Summe: der Wert der Kopfzeile selbst, sonst (ausfuehrliches Format) eine Zeile ohne
 * Bezeichnung oder der zweite Wert der letzten Unterposition. Angenommen wird sie nur,
 * wenn sie der Summe der Unterpositionen entspricht.
 *
 * Vorzeichen: Verlustposten ("Verlustvortrag", "Jahresfehlbetrag") stehen mal mit, mal
 * ohne Minuszeichen im Abschluss, und in der Vorjahresspalte kann unter derselben
 * Bezeichnung ein Gewinn stehen. Beide Lesarten werden gegen die Summe gerechnet; nur
 * eine eindeutig passende gilt als bestaetigt.
 */
function leseAbschnitt(a: Abschnitt, i0: number, jahr: number): AbschnittLesung {
  const leer: AbschnittLesung = { summe: null, vorzeichen: new Map() };
  const kopf = a.zeilen[i0];
  let ende = a.zeilen.length;
  for (let i = i0 + 1; i < a.zeilen.length; i++) {
    const z = a.zeilen[i];
    if (z.label === "" || z.davon) continue;
    if (endetAbschnitt(kopf, z)) {
      ende = i;
      break;
    }
  }
  if (ende === a.zeilen.length && a.abgeschnitten) return leer;
  const innen: Array<{ z: Zeile; i: number }> = [];
  for (let i = i0 + 1; i < ende; i++) innen.push({ z: a.zeilen[i], i });
  const benannt = innen.filter(({ z }) => z.label !== "" && !z.davon);
  const blaetter: Array<{ z: Zeile; i: number; b: Betrag }> = [];
  let zweiter: { b: Betrag; zeile: string } | null = null;
  for (let k = 0; k < benannt.length; k++) {
    const { z, i } = benannt[k];
    const naechste = benannt[k + 1]?.z;
    const elter = z.ebene !== null && naechste !== undefined && naechste.ebene !== null && naechste.ebene > z.ebene;
    const w = z.werte.get(jahr);
    if (elter || SUMMEN_LABEL_RE.test(z.label) || !w || w.length === 0) continue;
    // Zwei Werte in einer Zeile sind nur bei der letzten Unterposition lesbar (Posten und Summe).
    if (w.length > 2 || (w.length === 2 && benannt.slice(k + 1).some((x) => (x.z.werte.get(jahr)?.length ?? 0) > 0))) return leer;
    if (w.length === 2) zweiter = { b: w[1], zeile: z.roh };
    blaetter.push({ z, i, b: w[0] });
  }
  if (blaetter.length === 0) return leer;
  const offen = blaetter.filter((x) => abzugsposten(x.z.label));
  if (offen.length > 4) return leer;
  let basis = 0;
  let tol = 0.01;
  for (const x of blaetter) {
    if (!offen.includes(x)) basis += x.b.wert;
    tol += x.b.tol;
  }
  const kopfWert = kopf.werte.get(jahr);
  const ziele: Array<{ b: Betrag; zeile: string; ausKopf: boolean }> = [];
  if (kopfWert && kopfWert.length === 1) {
    ziele.push({ b: kopfWert[0], zeile: kopf.roh, ausKopf: true });
  } else if (!kopfWert || kopfWert.length === 0) {
    for (let k = innen.length - 1; k >= 0; k--) {
      const z = innen[k].z;
      if (z.label !== "" && !SUMMEN_LABEL_RE.test(z.label)) continue;
      const w = z.werte.get(jahr);
      if (w && w.length > 0) ziele.push({ b: w[w.length - 1], zeile: z.roh, ausKopf: false });
    }
    if (zweiter && blaetter.length >= 2) ziele.push({ ...zweiter, ausKopf: false });
  } else {
    return leer;
  }
  for (const ziel of ziele) {
    const treffer: number[][] = [];
    for (let maske = 0; maske < 1 << offen.length; maske++) {
      let summe = basis;
      const lesart = offen.map((x, k) => (maske & (1 << k) ? -x.b.wert : x.b.wert));
      for (const v of lesart) summe += v;
      if (Math.abs(ziel.b.wert - summe) <= tol + ziel.b.tol) treffer.push(lesart);
    }
    if (treffer.length === 0) continue;
    const vorzeichen = new Map<number, number>();
    offen.forEach((x, k) => {
      const lesarten = new Set(treffer.map((t) => t[k]));
      if (lesarten.size === 1) vorzeichen.set(x.i, treffer[0][k]);
    });
    const summe: Kandidat | null = ziel.ausKopf ? null : { wert: ziel.b.wert, tol: ziel.b.tol, zeile: kuerze(`${kopf.roh} … ${ziel.zeile}`), herkunft: "tabelle" };
    return { summe, vorzeichen };
  }
  return leer;
}

// ── Dokument auswerten ───────────────────────────────────────────────────────

function leerePosten(): BilanzPosten {
  const p = {} as BilanzPosten;
  for (const f of BILANZ_FELDER) p[f] = null;
  return p;
}

function jahrAusName(name: string | null | undefined): number | null {
  if (!name) return null;
  const m = name.match(/bis\s+(?:zum\s+)?\d{1,2}\.\s?\d{1,2}\.\s?((?:19|20)\d{2})/i) ?? name.match(/zum\s+\d{1,2}\.\s?(?:\d{1,2}\.|[A-Za-zä]+)\s?((?:19|20)\d{2})/i);
  return m ? Number(m[1]) : null;
}

const BETRAG_SATZ = "(-?\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|-?\\d+(?:,\\d{1,2})?)";
const NICHT_WEITER = "(?![\\d.,]*\\d)(?!\\s?(?:Mio|Mrd|Tsd|Millionen|Tausend|TEUR|T€))";
const ERGEBNIS_SATZ_RE = new RegExp(
  "(Jahres(?:ü|ue)berschuss|Jahresfehlbetrag)(?:es)?\\s+" +
    "(?:(?:des|f(?:ü|ue)r\\s+das|im)\\s+(?:abgelaufenen?\\s+)?Gesch(?:ä|ae)ftsjahr(?:es)?\\s+(?:(?:19|20)\\d{2}\\s+)?)?" +
    "(?:in\\s+H(?:ö|oe)he\\s+von|i\\.\\s?H\\.\\s?v\\.|von|betr(?:ä|ae)gt|bel(?:ä|ae)uft\\s+sich\\s+auf)\\s+" +
    "(rund\\s+|ca\\.\\s+|circa\\s+|etwa\\s+|knapp\\s+|mehr\\s+als\\s+|(?:ü|ue)ber\\s+)?" +
    `(?:(T€|TEUR|EUR|Euro|€)\\s?${BETRAG_SATZ}${NICHT_WEITER}|${BETRAG_SATZ}\\s?(T€|TEUR|EUR|Euro|€)(?![${BST}]))`,
  "gi",
);

/**
 * Jahresergebnis aus einem Satz ("Der Jahresüberschuss beträgt 12.345,67 EUR"). Nur mit
 * ausdruecklicher Einheit, ohne Ungefaehr-Angabe ("rund"), ohne Bezug auf das Vorjahr
 * oder ein anderes Jahr.
 */
function ergebnisAusProsa(prosa: string[], jahr: number): Kandidat[] {
  const out: Kandidat[] = [];
  for (const absatz of prosa) {
    for (const m of absatz.matchAll(ERGEBNIS_SATZ_RE)) {
      if (m[2]) continue;
      const start = m.index ?? 0;
      const fenster = absatz.slice(Math.max(0, start - 100), Math.min(absatz.length, start + m[0].length + 40));
      if (/vorjahr|(?<![A-Za-z])vj(?![A-Za-z])|vorangegangen|im\s+vergangenen/i.test(fenster)) continue;
      const andereJahre = [...fenster.matchAll(/(?<![\d.,])((?:19|20)\d{2})(?!\d|[.,]\d)/g)].map((x) => Number(x[1])).filter((j) => j !== jahr);
      if (andereJahre.length > 0) continue;
      const einheit = m[3] ?? m[6];
      const zahl = leseZahl(m[4] ?? m[5] ?? "");
      if (!zahl || !einheit) continue;
      const f = /^T/i.test(einheit) ? 1_000 : 1;
      let wert = zahl.wert * f;
      if (/fehlbetrag/i.test(m[1])) wert = wert === 0 ? 0 : -Math.abs(wert);
      out.push({ wert, tol: spielraum(zahl, f), zeile: kuerze(fenster), herkunft: "text" });
    }
  }
  return out;
}

/**
 * Bilanzposten aus dem gespeicherten Text EINES Abschlusses lesen. Eingabe: die Bloecke
 * des Dokuments (Reihenfolge = ordinal) oder ein Text mit Markdown-Tabellen bzw. Zeilen
 * der Form "Posten Wert Vorjahr". Rueckgabe je Posten mit Herkunft; Unsicheres ist null.
 */
export function bilanzAusText(eingabe: string | BilanzBlock[], opt: BilanzOptionen = {}): BilanzWerte {
  const bloecke: BilanzBlock[] =
    typeof eingabe === "string" ? [{ type: "text", text: eingabe }] : [...eingabe].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  const hinweise: string[] = [];
  const merke = (h: string) => {
    if (!hinweise.includes(h)) hinweise.push(h);
  };
  const jahrDok: number | null =
    opt.jahr ?? bloecke.map((b) => b.year).find((y): y is number => typeof y === "number") ?? bloecke.map((b) => jahrAusName(b.docName)).find((y): y is number => y !== null) ?? null;

  const { tabellen, prosa } = zerlege(bloecke);
  const abschnitte: Abschnitt[] = [];
  // Spaltenzuordnung der Bilanztabelle davor: gilt nur fuer die unmittelbar folgende Tabelle
  // (Passivseite nach der Aktivseite), nicht fuer irgendeine spaetere im Anhang.
  let erbe: { n: number; zu: Zuordnung } | null = null;
  for (const t of tabellen) {
    const lokal: string[] = [];
    const { zeilen, zuordnung, n } = baueZeilen(t, jahrDok, erbe, lokal);
    const neu = einordnen(zeilen, t.abgeschnitten);
    // Hinweise nur von Tabellen, die nach Bilanz aussehen (sonst meldet jede Anhangstabelle etwas).
    const sahNachBilanzAus = neu.length > 0 || zeilen.some((z) => PASSIV_ANKER.test(z.label) || AKTIV_ANKER.test(z.label) || POSTEN.bilanzsumme.test(z.label));
    if (sahNachBilanzAus) lokal.forEach(merke);
    if (neu.some((a) => a.art !== "guv") && zuordnung) erbe = { n, zu: zuordnung };
    else if (!t.textModus) erbe = null;
    if (t.abgeschnitten && neu.length > 0) merke("Tabelle beim Speichern abgeschnitten, letzte Zeilen fehlen");
    abschnitte.push(...neu);
  }

  const leer: BilanzWerte = { ...leerePosten(), jahr: null, vorjahr: null, guvVorhanden: abschnitte.some((a) => a.art === "guv"), hinweise };
  const bilanzJahre = [...new Set(abschnitte.filter((a) => a.art !== "guv").flatMap((a) => a.jahre))].sort((a, b) => b - a);
  const alleJahre = [...new Set(abschnitte.flatMap((a) => a.jahre))].sort((a, b) => b - a);
  if (alleJahre.length === 0) {
    merke(tabellen.length === 0 ? "Keine Tabelle im gespeicherten Text" : "Keine Bilanztabelle mit zuordenbaren Spalten erkannt");
    // Ohne Tabelle bleibt nur ein ausdruecklicher Satz zum Jahresergebnis.
    if (jahrDok !== null) {
      const k = waehle(ergebnisAusProsa(prosa, jahrDok));
      if (k) return { ...leer, jahr: jahrDok, jahresergebnis: alsWert(k, jahrDok) };
    }
    return { ...leer, jahr: jahrDok };
  }
  const tabellenJahr = (bilanzJahre.length > 0 ? bilanzJahre : alleJahre)[0];
  const jahr = jahrDok !== null && alleJahre.includes(jahrDok) ? jahrDok : tabellenJahr;
  if (jahrDok !== null && jahr !== jahrDok) merke(`Geschäftsjahr laut Tabellenkopf ${jahr}, laut Dokument ${jahrDok}`);
  const vorjahrJahr = alleJahre.find((j) => j < jahr) ?? null;

  const lies = (j: number): BilanzPosten => {
    const kand = new Map<BilanzFeld | "nichtGedeckt", Kandidat[]>();
    const gib = (feld: BilanzFeld | "nichtGedeckt", k: Kandidat) => {
      const l = kand.get(feld) ?? [];
      l.push(k);
      kand.set(feld, l);
    };
    const ohneLabel: Record<"aktiv" | "passiv", Kandidat[]> = { aktiv: [], passiv: [] };
    let unklar = false;
    for (const a of abschnitte) {
      if (!a.jahre.includes(j)) continue;
      // Eigenkapital gegen seine Summe rechnen: bestaetigt die Vorzeichen der Verlustposten.
      const iEk = a.art === "guv" ? -1 : a.zeilen.findIndex((z) => !z.davon && POSTEN.eigenkapital.test(z.label) && !SUMMEN_LABEL_RE.test(z.label));
      const ek = iEk >= 0 ? leseAbschnitt(a, iEk, j) : null;
      const felder: Array<BilanzFeld | "nichtGedeckt"> =
        a.art === "guv"
          ? ["jahresergebnis", "umsatz"]
          : ["eigenkapital", "nichtGedeckt", "gezeichnetesKapital", "gewinnVerlustvortrag", "jahresergebnis", "bilanzgewinn", "liquideMittel", "rueckstellungen", "pensionsrueckstellungen", "verbindlichkeiten", "bilanzsumme"];
      for (const feld of felder) {
        const treffer = a.zeilen.map((z, i) => ({ z, i })).filter(({ z }) => !z.davon && POSTEN[feld].test(z.label));
        let direkt = false;
        for (const { z, i } of treffer) {
          const w = z.werte.get(j);
          if (!w || w.length === 0) continue;
          direkt = true;
          let b: Betrag | null = w.length === 1 ? w[0] : null;
          if (!b) b = postenWertBeiSumme(a, i, j);
          if (!b) {
            merke(`Zeile mit mehreren Werten für ${j} nicht eindeutig: ${z.roh}`);
            unklar = true;
            continue;
          }
          let wert = b.wert;
          if ((feld === "jahresergebnis" || feld === "gewinnVerlustvortrag" || feld === "bilanzgewinn") && abzugsposten(z.label)) {
            // "Jahresfehlbetrag", "Verlustvortrag", "Bilanzverlust": Die Bezeichnung richtet sich
            // nach dem Geschaeftsjahr. Dort ist es ein Verlust, gleich wie gedruckt. In der
            // Vorjahresspalte gilt nur ein rechnerisch bestaetigtes Vorzeichen.
            const bestaetigt = ek?.vorzeichen.get(i);
            if (bestaetigt !== undefined) wert = bestaetigt;
            else if (j === a.jahre[0]) wert = wert === 0 ? 0 : -Math.abs(wert);
            else {
              merke(`Vorzeichen in der Vorjahresspalte nicht bestimmbar (${j}): ${z.roh}`);
              continue;
            }
          }
          gib(feld, { wert, tol: b.tol, zeile: z.roh, herkunft: "tabelle", label: z.label });
        }
        if (direkt || !(feld === "eigenkapital" || feld === "rueckstellungen" || feld === "verbindlichkeiten")) continue;
        // Ausfuehrliches Format: Kopfzeile ohne Wert, Summe darunter.
        for (const { z, i } of treffer) {
          if (z.werte.size > 0 || SUMMEN_LABEL_RE.test(z.label)) continue;
          const s = (i === iEk && ek ? ek : leseAbschnitt(a, i, j)).summe;
          if (s) gib(feld, s);
          else merke(`Summe für „${z.roh}“ (${j}) nicht bestätigt, bleibt offen`);
        }
      }
      if (a.art === "aktiv" || a.art === "passiv") {
        const letzte = [...a.zeilen].reverse().find((z) => z.werte.size > 0);
        const w = letzte && letzte.label === "" ? letzte.werte.get(j) : undefined;
        if (letzte && w && w.length > 0 && !a.abgeschnitten) ohneLabel[a.art].push({ ...w[w.length - 1], zeile: letzte.roh, herkunft: "tabelle" });
      }
    }
    const p = leerePosten();
    for (const feld of BILANZ_FELDER) {
      let liste = kand.get(feld) ?? [];
      if (liste.length === 0) continue;
      // Oberposten mit aufgegliederten Unterposten ("Fluessige Mittel" = Kasse + Bank): der Posten,
      // der die Summe der uebrigen ist, gilt.
      if (feld === "liquideMittel" && liste.length >= 3) {
        const ober = liste.filter((k) => {
          const rest = liste.filter((x) => x !== k);
          return Math.abs(k.wert - rest.reduce((a, x) => a + x.wert, 0)) <= k.tol + rest.reduce((a, x) => a + x.tol, 0);
        });
        if (ober.length === 1) liste = ober;
      }
      // Zeilenpaar "Gewinnvortrag" / "Verlustvortrag" (ebenso Ueberschuss/Fehlbetrag): Ein Strich
      // oder 0,00 in der einen Zeile verdraengt den Betrag der anderen nicht.
      const betraege = liste.filter((k) => Math.abs(k.wert) > k.tol);
      if (betraege.length > 0) liste = liste.filter((k) => Math.abs(k.wert) > k.tol || !betraege.some((b) => b.label !== undefined && k.label !== undefined && b.label !== k.label));
      const k = waehle(liste);
      if (k) p[feld] = alsWert(k, j);
      else merke(`Widersprüchliche Werte für ${feld} ${j}, bleibt offen`);
    }
    // Bilanzsumme ohne Bezeichnung: nur wenn Aktiv- und Passivseite uebereinstimmen.
    if (!p.bilanzsumme && !(kand.get("bilanzsumme")?.length) && ohneLabel.aktiv.length > 0 && ohneLabel.passiv.length > 0) {
      const k = waehle([...ohneLabel.aktiv, ...ohneLabel.passiv]);
      if (k) p.bilanzsumme = alsWert({ ...k, zeile: kuerze(`Summe Aktiva = Summe Passiva: ${k.zeile}`) }, j);
    }
    // Nicht durch Eigenkapital gedeckter Fehlbetrag = negatives Eigenkapital.
    const fehl = waehle(kand.get("nichtGedeckt") ?? []);
    if ((kand.get("nichtGedeckt")?.length ?? 0) > 0 && !fehl) {
      p.eigenkapital = null;
      merke(`Widersprüchliche Werte für den nicht gedeckten Fehlbetrag ${j}`);
    } else if (fehl && Math.abs(fehl.wert) > fehl.tol) {
      const ek = p.eigenkapital;
      if (ek && Math.abs(ek.wert) > fehl.tol + 1) {
        p.eigenkapital = null;
        merke(`Eigenkapital ${j} und nicht gedeckter Fehlbetrag widersprechen sich, bleibt offen`);
      } else {
        p.eigenkapital = { ...alsWert({ ...fehl, wert: -Math.abs(fehl.wert) }, j), ausFehlbetrag: true };
      }
    }
    // Jahresergebnis: ohne Tabellenzeile ein ausdruecklicher Satz, nur fuer das Geschaeftsjahr selbst.
    if (!p.jahresergebnis && !(kand.get("jahresergebnis")?.length) && j === jahr) {
      const k = waehle(ergebnisAusProsa(prosa, j));
      if (k) p.jahresergebnis = alsWert(k, j);
    }
    if (!p.jahresergebnis && !(kand.get("jahresergebnis")?.length) && !unklar) {
      const abg = ergebnisAusGliederung(abschnitte, j, p);
      if (abg) p.jahresergebnis = abg;
    }
    pruefeSchluessigkeit(p, j, merke);
    return p;
  };

  const aktuell = lies(jahr);
  const vor = vorjahrJahr !== null ? lies(vorjahrJahr) : null;
  return {
    ...aktuell,
    jahr,
    vorjahr: vor && vorjahrJahr !== null ? { ...vor, jahr: vorjahrJahr } : null,
    guvVorhanden: abschnitte.some((a) => a.art === "guv"),
    hinweise,
  };
}

function alsWert(k: Kandidat, jahr: number): BilanzWert {
  // Auf Cent runden: Gleitkomma-Reste ("0,1 + 0,2") sollen nicht in den Wert.
  return { wert: Math.round(k.wert * 100) / 100, einheit: "EUR", jahr, zeile: k.zeile, herkunft: k.herkunft, ...(k.ausFehlbetrag ? { ausFehlbetrag: true as const } : {}) };
}

/** Mehrere Fundstellen eines Postens: einig (im Rundungsspielraum) → die genaueste; uneinig → null. */
function waehle(liste: Kandidat[]): Kandidat | null {
  if (liste.length === 0) return null;
  let beste = liste[0];
  for (const k of liste) {
    for (const l of liste) if (Math.abs(k.wert - l.wert) > k.tol + l.tol) return null;
    if (k.tol < beste.tol || (k.tol === beste.tol && k.herkunft === "tabelle" && beste.herkunft !== "tabelle")) beste = k;
  }
  return beste;
}

/**
 * Einzige Ableitung des Jahresergebnisses: Die Bilanz zeigt das Eigenkapital vor
 * Ergebnisverwendung vollstaendig nach § 266 Abs. 3 A HGB (gezeichnetes Kapital,
 * Ruecklagen, Ergebnisvortrag), die Summe steht in der Zeile "Eigenkapital", und nur
 * die Zeile des Jahresergebnisses fehlt. Dann ist es der Rest. Nicht abgeleitet wird
 * bei Bilanzgewinn (nach Ergebnisverwendung: Ausschuettungen und Ruecklagenbewegungen
 * sind unbekannt), bei unbekannten Zeilen im Eigenkapital und bei einem Rest von null.
 */
function ergebnisAusGliederung(abschnitte: Abschnitt[], jahr: number, p: BilanzPosten): BilanzWert | null {
  if (!p.eigenkapital || p.eigenkapital.ausFehlbetrag || p.bilanzgewinn || !p.gezeichnetesKapital || !p.gewinnVerlustvortrag) return null;
  const mitEk = abschnitte.filter((a) => (a.art === "passiv" || a.art === "gemischt") && a.jahre.includes(jahr) && a.zeilen.some((z) => POSTEN.eigenkapital.test(z.label)));
  if (mitEk.length !== 1 || mitEk[0].abgeschnitten) return null;
  const a = mitEk[0];
  const i0 = a.zeilen.findIndex((z) => POSTEN.eigenkapital.test(z.label) && !SUMMEN_LABEL_RE.test(z.label));
  if (i0 < 0) return null;
  const kopf = a.zeilen[i0];
  const kopfWert = kopf.werte.get(jahr);
  // Die Summe muss in der Zeile "Eigenkapital" selbst stehen (abgelesen, nicht errechnet).
  if (!kopfWert || kopfWert.length !== 1) return null;
  let summe = 0;
  let tol = kopfWert[0].tol + 0.01;
  let posten = 0;
  for (let i = i0 + 1; i < a.zeilen.length; i++) {
    const z = a.zeilen[i];
    if (z.davon) continue;
    if (z.label === "") {
      if (z.werte.has(jahr)) return null;
      continue;
    }
    if (endetAbschnitt(kopf, z)) break;
    const w = z.werte.get(jahr);
    if (POSTEN.jahresergebnis.test(z.label) || POSTEN.bilanzgewinn.test(z.label) || POSTEN.nichtGedeckt.test(z.label)) return null;
    const bekannt = POSTEN.gezeichnetesKapital.test(z.label) || POSTEN.kapitalruecklage.test(z.label) || POSTEN.gewinnruecklagen.test(z.label) || POSTEN.gewinnVerlustvortrag.test(z.label);
    if (!bekannt) return null;
    if (!w || w.length === 0) continue;
    if (w.length !== 1) return null;
    // Oberposten mit eigenen Unterposten (Gewinnruecklagen) nicht doppelt zaehlen.
    const naechste = a.zeilen.slice(i + 1).find((x) => x.label !== "" && !x.davon);
    if (z.ebene !== null && naechste && naechste.ebene !== null && naechste.ebene > z.ebene) continue;
    summe += POSTEN.gewinnVerlustvortrag.test(z.label) ? p.gewinnVerlustvortrag.wert : w[0].wert;
    tol += w[0].tol;
    posten++;
  }
  if (posten < 2) return null;
  const rest = kopfWert[0].wert - summe;
  if (Math.abs(rest) <= tol) return null;
  return {
    wert: Math.round(rest * 100) / 100,
    einheit: "EUR",
    jahr,
    zeile: kopf.roh,
    herkunft: "abgeleitet",
    abgeleitet: true,
    ableitung: "Eigenkapital abzüglich gezeichnetem Kapital, Rücklagen und Ergebnisvortrag (Gliederung nach § 266 Abs. 3 A HGB, Bilanz vor Ergebnisverwendung)",
  };
}

/** Grobe Gegenprobe: Posten, die groesser sind als die Bilanzsumme, sind falsch gelesen. */
function pruefeSchluessigkeit(p: BilanzPosten, jahr: number, merke: (h: string) => void): void {
  const bs = p.bilanzsumme?.wert;
  if (bs === undefined) return;
  const grenze = Math.abs(bs) * 1.001 + 1_000;
  if (bs < 0) {
    p.bilanzsumme = null;
    merke(`Bilanzsumme ${jahr} negativ gelesen, verworfen`);
    return;
  }
  const passiv = Math.max(0, p.eigenkapital?.wert ?? 0) + Math.max(0, p.rueckstellungen?.wert ?? 0) + Math.max(0, p.verbindlichkeiten?.wert ?? 0);
  if (passiv > grenze) {
    p.eigenkapital = null;
    p.rueckstellungen = null;
    p.verbindlichkeiten = null;
    merke(`Eigenkapital, Rückstellungen und Verbindlichkeiten ${jahr} übersteigen die Bilanzsumme, verworfen`);
  }
  for (const f of ["liquideMittel", "pensionsrueckstellungen", "rueckstellungen", "verbindlichkeiten"] as const) {
    const w = p[f];
    if (w && Math.abs(w.wert) > grenze) {
      p[f] = null;
      merke(`${f} ${jahr} übersteigt die Bilanzsumme, verworfen`);
    }
  }
  if (p.pensionsrueckstellungen && p.rueckstellungen && p.pensionsrueckstellungen.wert > p.rueckstellungen.wert * 1.001 + 1_000) {
    p.pensionsrueckstellungen = null;
    merke(`Pensionsrückstellungen ${jahr} übersteigen die Rückstellungen, verworfen`);
  }
}

// ── Abgeleitete Kenngroessen (reine Funktionen) ──────────────────────────────

/**
 * Eigenkapitalquote als Anteil (0,25 = 25 %). Stammt das Eigenkapital aus einem
 * „nicht durch Eigenkapital gedeckten Fehlbetrag“, steht dieser Betrag auch auf der
 * Aktivseite; die Bilanzsumme wird dann um ihn bereinigt. null ohne beide Werte.
 */
export function eigenkapitalquote(j: { eigenkapital: BilanzWert | null; bilanzsumme: BilanzWert | null }): number | null {
  if (!j.eigenkapital || !j.bilanzsumme) return null;
  const ek = j.eigenkapital.wert;
  const basis = j.eigenkapital.ausFehlbetrag ? j.bilanzsumme.wert + ek : j.bilanzsumme.wert;
  if (!(basis > 0)) return null;
  return Math.round((ek / basis) * 10_000) / 10_000;
}

export interface ErgebnisBilanz {
  /** Jahre mit positivem Jahresergebnis. */
  positiv: number;
  /** Jahre, in denen das Ergebnis bekannt ist (das „m“ in „n von m“). */
  bekannt: number;
  /** Betrachtete Jahre einschliesslich der unbekannten. */
  betrachtet: number;
  jahre: Array<{ jahr: number; positiv: boolean | null }>;
}

/** Ergebnis positiv in n von m Jahren; unbekannte Jahre bleiben unbekannt und zaehlen nicht als negativ. */
export function ergebnisPositiv(jahre: Array<{ jahr: number; jahresergebnis: BilanzWert | null }>, fenster = 5): ErgebnisBilanz {
  const liste = [...jahre].sort((a, b) => b.jahr - a.jahr).slice(0, Math.max(0, fenster));
  const je = liste.map((j) => ({ jahr: j.jahr, positiv: j.jahresergebnis ? j.jahresergebnis.wert > 0 : null }));
  return { positiv: je.filter((x) => x.positiv === true).length, bekannt: je.filter((x) => x.positiv !== null).length, betrachtet: je.length, jahre: je };
}

export interface BilanzTrend {
  richtung: "steigend" | "fallend" | "stabil" | "uneinheitlich";
  /** Veraenderung vom aeltesten zum juengsten Jahr als Anteil (0,12 = plus 12 %). */
  veraenderung: number;
  /** Mittlere jaehrliche Veraenderung als Anteil. */
  jeJahr: number;
  von: { jahr: number; wert: number };
  bis: { jahr: number; wert: number };
  /** Anzahl der Jahre mit Bilanzsumme. */
  punkte: number;
}

/**
 * Trend der Bilanzsumme ueber die Jahre mit Wert. Unter der Schwelle (Standard 5 %
 * insgesamt) „stabil“; sonst steigend oder fallend, wenn kein Jahr deutlich gegen die
 * Richtung laeuft, sonst „uneinheitlich“. null bei weniger als zwei Jahren.
 */
export function trendBilanzsumme(jahre: Array<{ jahr: number; bilanzsumme: BilanzWert | null }>, schwelle = 0.05): BilanzTrend | null {
  const p = jahre
    .filter((j): j is { jahr: number; bilanzsumme: BilanzWert } => j.bilanzsumme !== null && j.bilanzsumme.wert > 0)
    .map((j) => ({ jahr: j.jahr, wert: j.bilanzsumme.wert }))
    .sort((a, b) => a.jahr - b.jahr);
  if (p.length < 2) return null;
  const von = p[0];
  const bis = p[p.length - 1];
  const veraenderung = (bis.wert - von.wert) / von.wert;
  const spanne = Math.max(1, bis.jahr - von.jahr);
  const jeJahr = Math.pow(bis.wert / von.wert, 1 / spanne) - 1;
  let richtung: BilanzTrend["richtung"];
  if (Math.abs(veraenderung) < schwelle) {
    richtung = "stabil";
  } else {
    const vz = Math.sign(veraenderung);
    const gegen = p.slice(1).some((x, i) => ((x.wert - p[i].wert) / p[i].wert) * vz < -schwelle);
    richtung = gegen ? "uneinheitlich" : vz > 0 ? "steigend" : "fallend";
  }
  const r = (x: number) => Math.round(x * 10_000) / 10_000;
  return { richtung, veraenderung: r(veraenderung), jeJahr: r(jeJahr), von, bis, punkte: p.length };
}

// ── Laden aus der Datenbank des Producers ────────────────────────────────────

export interface BilanzKennzahl extends BilanzWert {
  /** Quelle in Klartext, z. B. „Jahresabschluss 2024, Unternehmensregister“. */
  quelle: string;
  /** Adresse der Veroeffentlichung, falls gespeichert. */
  quelleUrl: string | null;
}

export interface BilanzJahr extends Record<BilanzFeld, BilanzKennzahl | null> {
  jahr: number;
  /** einzel = Jahresabschluss der Gesellschaft; konzern = nur ein Konzernabschluss liegt vor
   *  (dann stehen hier allein die gespeicherten Angaben zur Muttergesellschaft). */
  art: "einzel" | "konzern";
  /** Quelle des Jahres in Klartext. */
  quelle: string;
  quelleUrl: string | null;
  mitarbeiter: number | null;
  /** false = verkuerzte Bilanz ohne GuV; null = kein gespeicherter Text fuer dieses Jahr. */
  guvVorhanden: boolean | null;
  hinweise: string[];
}

export type BilanzAbfrage = <R>(sql: string, werte: unknown[]) => Promise<{ rows: R[] }>;

export interface LadeOptionen {
  /** Ersatz fuer den Pool (Tests). Standard: getProducerPool("company-publication"). */
  abfrage?: BilanzAbfrage;
  /** Hoechstzahl der Jahre je Firma (Standard 5). */
  maxJahre?: number;
}

export interface PubZeile {
  companyId: string;
  name: string | null;
  year: number | null;
  employeeCount: number | null;
  umsatz: string | null;
  umsatzWaehrung: string | null;
  ergebnis: string | null;
  ergebnisWaehrung: string | null;
  bilanzsumme: string | null;
  bilanzsummeWaehrung: string | null;
  end?: Date | string | null;
  /** Kennzahlen zur Belegschaft, um eine falsch gelesene Mitarbeiterzahl zu berichtigen. */
  kpis?: KpiZeile[] | null;
}

export interface BlockZeile {
  companyId: string;
  ordinal: number;
  year: number | null;
  docName: string | null;
  sourceUrl: string | null;
  type: string;
  text: string;
}

/** Tabellen, die nach Bilanz oder GuV aussehen (Vorfilter in der Datenbank, die Pruefung macht der Parser). */
const SQL_TABELLEN_MUSTER =
  "Eigenkapital|Bilanzsumme|Summe (der )?(Aktiva|Passiva)|Kassenbestand|Guthaben bei Kreditinstituten|ssige Mittel|Liquide Mittel|ckstellungen|Verbindlichkeiten|Jahres(ü|ue)berschuss|Jahresfehlbetrag|Bilanzgewinn|Bilanzverlust|Umsatzerl|Anlageverm|Umlaufverm";
/** Saetze zum Jahresergebnis und Einheiten-Hinweise ("Angaben in TEUR") vor einer Tabelle. */
const SQL_TEXT_MUSTER = "Jahres(ü|ue)berschuss|Jahresfehlbetrag|(Angaben|Betr(ä|ae)ge|Werte|Zahlen)[^.|]{0,60}in (T€|TEUR|Tsd|Tausend|Mio|EUR|Euro|€)";
const FIRMEN_JE_ABFRAGE = 100;
const QUELLE_REGISTER = "Unternehmensregister";

function istKonzern(name: string | null | undefined): boolean {
  return /konzern/i.test(name ?? "");
}

function quelleText(konzern: boolean, jahr: number, zusatz?: string): string {
  return `${konzern ? "Konzernabschluss" : "Jahresabschluss"} ${jahr}${zusatz ? ` (${zusatz})` : ""}, ${QUELLE_REGISTER}`;
}

function gespeichert(roh: string | null, waehrung: string | null, jahr: number, was: string, quelle: string, quelleUrl: string | null): BilanzKennzahl | null {
  if (roh === null || roh === undefined) return null;
  if (waehrung !== null && waehrung !== "EURO") return null;
  const n = Number(roh);
  if (!Number.isFinite(n)) return null;
  return { wert: n, einheit: "EUR", jahr, zeile: `${was} (gespeicherter Wert)`, herkunft: "gespeichert", quelle, quelleUrl };
}

function weichtAb(a: number, b: number): boolean {
  return Math.abs(a - b) > Math.max(1_000, Math.abs(a) * 0.005, Math.abs(b) * 0.005);
}

/**
 * Bilanz-Kennzahlen je Firma und Geschaeftsjahr, juengstes Jahr zuerst, hoechstens
 * `maxJahre`. Je Jahr gilt der Einzelabschluss vor dem Konzernabschluss (wie in
 * routes/v1/companies.ts „Juengster Abschluss je Firma“). Die vom Producer
 * strukturiert abgelegten Werte (Umsatz, Jahresergebnis, Bilanzsumme, Mitarbeiter)
 * werden mit den aus dem gespeicherten Text gelesenen Posten zusammengefuehrt; fehlt
 * der eigene Abschluss eines Jahres, fuellt die Vorjahresspalte des Folgejahres.
 * Konzernabschluesse werden nicht ausgelesen (konsolidierte Zahlen gehoeren nicht zur
 * einzelnen Gesellschaft). Firmen ohne Daten fehlen in der Rueckgabe.
 *
 * Zwei Abfragen je 100 Firmen, nacheinander ueber dieselbe Verbindung des Pools.
 */
export async function ladeBilanzKennzahlen(companyIds: string[], opt: LadeOptionen = {}): Promise<Map<string, BilanzJahr[]>> {
  const ids = [...new Set(companyIds.filter((x) => typeof x === "string" && x.trim() !== ""))];
  const out = new Map<string, BilanzJahr[]>();
  if (ids.length === 0) return out;
  const maxJahre = Math.max(1, Math.min(20, opt.maxJahre ?? 5));
  let abfrage = opt.abfrage;
  if (!abfrage) {
    const { getProducerPool } = await import("../producer-pools");
    const pool = getProducerPool("company-publication");
    abfrage = async <R>(sql: string, werte: unknown[]) => (await pool.query(sql, werte)) as unknown as { rows: R[] };
  }

  for (let i = 0; i < ids.length; i += FIRMEN_JE_ABFRAGE) {
    const teil = ids.slice(i, i + FIRMEN_JE_ABFRAGE);
    const pubs = await abfrage<PubZeile>(
      `SELECT cp."companyId", cp.name, cp.year, cp."end", cp."employeeCount",
              ${SQL_BELEGSCHAFT_KPIS} AS kpis,
              sv.value::text AS umsatz, sv.currency::text AS "umsatzWaehrung",
              rv.value::text AS ergebnis, rv.currency::text AS "ergebnisWaehrung",
              tv.value::text AS bilanzsumme, tv.currency::text AS "bilanzsummeWaehrung"
         FROM "CompanyPublication" cp
         LEFT JOIN "SalesVolume" sv ON sv."companyPublicationId" = cp.id
         LEFT JOIN "RevenueVolume" rv ON rv."companyPublicationId" = cp.id
         LEFT JOIN "TotalAssetsVolume" tv ON tv."companyPublicationId" = cp.id
        WHERE cp."companyId" = ANY($1::text[])
        ORDER BY cp."companyId", cp.year DESC NULLS LAST, (cp.name ILIKE '%konzern%') ASC, cp.name`,
      [teil],
    );
    let bloecke: BlockZeile[] = [];
    try {
      const r = await abfrage<BlockZeile>(
        `SELECT "companyId", ordinal, year, "docName", "sourceUrl", type, text
           FROM "PublicationBlock"
          WHERE "companyId" = ANY($1::text[])
            AND ("docName" IS NULL OR "docName" NOT ILIKE '%konzern%')
            AND ((type = 'table' AND text ~* $2) OR (type = 'text' AND text ~* $3))
          ORDER BY "companyId", ordinal`,
        [teil, SQL_TABELLEN_MUSTER, SQL_TEXT_MUSTER],
      );
      bloecke = r.rows;
    } catch (err) {
      // 42P01 = Tabelle existiert noch nicht (nie Bloecke gespeichert): nur die strukturierten Werte.
      if ((err as { code?: string }).code !== "42P01") throw err;
    }
    for (const id of teil) {
      const jahre = fuegeZusammen(
        pubs.rows.filter((r) => r.companyId === id),
        bloecke.filter((b) => b.companyId === id),
        maxJahre,
      );
      if (jahre.length > 0) out.set(id, jahre);
    }
  }
  return out;
}

/** Strukturierte Zeilen und gespeicherte Bloecke EINER Firma zu Jahren zusammenfuehren (ohne Datenbank pruefbar). */
export function fuegeZusammen(pubs: PubZeile[], bloecke: BlockZeile[], maxJahre = 5): BilanzJahr[] {
  // Dokumente aus den Bloecken: ein Dokument je Titel (bzw. je Jahr ohne Titel).
  const dokumente = new Map<string, { jahr: number | null; url: string | null; bloecke: BlockZeile[] }>();
  for (const b of bloecke) {
    if (istKonzern(b.docName)) continue;
    const schluessel = b.docName ?? `jahr:${b.year ?? "?"}`;
    let d = dokumente.get(schluessel);
    if (!d) {
      d = { jahr: b.year ?? jahrAusName(b.docName), url: null, bloecke: [] };
      dokumente.set(schluessel, d);
    }
    if (!d.url && b.sourceUrl) d.url = b.sourceUrl;
    d.bloecke.push(b);
  }
  interface Gelesen {
    werte: BilanzWerte;
    dokJahr: number;
    url: string | null;
  }
  const gelesen: Gelesen[] = [];
  for (const d of dokumente.values()) {
    const werte = bilanzAusText(d.bloecke, { jahr: d.jahr });
    if (werte.jahr === null) continue;
    gelesen.push({ werte, dokJahr: d.jahr ?? werte.jahr, url: d.url });
  }

  // Strukturierte Zeile je Jahr: die Sortierung der Abfrage stellt den Einzelabschluss voran.
  const mitarbeiter = new Map<PubZeile, number | null>();
  mitarbeiterJeAbschluss(pubs.map((r) => ({ year: r.year, end: r.end ?? null, art: istKonzern(r.name) ? ("konzern" as const) : ("einzel" as const), employeeCount: r.employeeCount, kpis: r.kpis ?? [] }))).forEach((n, i) => mitarbeiter.set(pubs[i], n));
  const strukturiert = new Map<number, PubZeile>();
  for (const r of pubs) {
    if (typeof r.year !== "number") continue;
    const da = strukturiert.get(r.year);
    if (!da || (istKonzern(da.name) && !istKonzern(r.name))) strukturiert.set(r.year, r);
  }

  const alle = new Set<number>([...strukturiert.keys()]);
  for (const g of gelesen) {
    alle.add(g.werte.jahr as number);
    if (g.werte.vorjahr) alle.add(g.werte.vorjahr.jahr);
  }
  const jahre = [...alle].sort((a, b) => b - a).slice(0, maxJahre);

  const out: BilanzJahr[] = [];
  for (const jahr of jahre) {
    const eigen = gelesen.find((g) => g.werte.jahr === jahr) ?? null;
    // Vorjahresspalte des naechstjuengeren Abschlusses, der dieses Jahr als Vergleich fuehrt.
    const folge = gelesen.filter((g) => g.werte.vorjahr?.jahr === jahr).sort((a, b) => (a.werte.jahr as number) - (b.werte.jahr as number))[0] ?? null;
    const s = strukturiert.get(jahr) ?? null;
    const nurKonzern = !eigen && !folge && s !== null && istKonzern(s.name);
    const hinweise: string[] = [];

    let quelle: string;
    let quelleUrl: string | null;
    if (eigen) {
      quelle = quelleText(false, eigen.dokJahr);
      quelleUrl = eigen.url;
    } else if (s && !istKonzern(s.name)) {
      quelle = quelleText(false, jahr);
      quelleUrl = null;
    } else if (folge) {
      quelle = quelleText(false, folge.dokJahr, "Vorjahresspalte");
      quelleUrl = folge.url;
    } else {
      quelle = quelleText(true, jahr, "Angaben zur Muttergesellschaft");
      quelleUrl = null;
    }

    const j = { jahr, art: nurKonzern ? "konzern" : "einzel", quelle, quelleUrl, mitarbeiter: (s ? mitarbeiter.get(s) : null) ?? null, guvVorhanden: eigen ? eigen.werte.guvVorhanden : null, hinweise } as BilanzJahr;
    for (const f of BILANZ_FELDER) {
      const a = eigen?.werte[f] ?? null;
      const v = folge?.werte.vorjahr?.[f] ?? null;
      if (a) j[f] = { ...a, quelle: quelleText(false, eigen!.dokJahr), quelleUrl: eigen!.url };
      else if (v) j[f] = { ...v, quelle: quelleText(false, folge!.dokJahr, "Vorjahresspalte"), quelleUrl: folge!.url };
      else j[f] = null;
    }
    if (eigen) for (const h of eigen.werte.hinweise) hinweise.push(h);

    if (s) {
      const sQuelle = istKonzern(s.name) ? quelleText(true, jahr, "Angaben zur Muttergesellschaft") : quelleText(false, jahr);
      const paare: Array<[BilanzFeld, BilanzKennzahl | null, string]> = [
        ["umsatz", gespeichert(s.umsatz, s.umsatzWaehrung, jahr, "Umsatzerlöse", sQuelle, null), "Umsatz"],
        ["jahresergebnis", gespeichert(s.ergebnis, s.ergebnisWaehrung, jahr, "Jahresergebnis", sQuelle, null), "Jahresergebnis"],
        ["bilanzsumme", gespeichert(s.bilanzsumme, s.bilanzsummeWaehrung, jahr, "Bilanzsumme", sQuelle, null), "Bilanzsumme"],
      ];
      for (const [feld, wert, name] of paare) {
        if (!wert) continue;
        const gelesenerWert = j[feld];
        if (!gelesenerWert) j[feld] = wert;
        // Die aus der Zeile gelesene Zahl bleibt (sie ist nachpruefbar); die Abweichung wird gemeldet.
        else if (weichtAb(gelesenerWert.wert, wert.wert)) hinweise.push(`${name} ${jahr}: gespeicherter Wert ${wert.wert} weicht von der Bilanzzeile ${gelesenerWert.wert} ab`);
      }
    }
    if (nurKonzern) hinweise.push("Nur Konzernabschluss vorhanden; konsolidierte Bilanzposten werden nicht übernommen");
    const hatWert = BILANZ_FELDER.some((f) => j[f] !== null) || j.mitarbeiter !== null;
    if (hatWert) out.push(j);
  }
  return out;
}

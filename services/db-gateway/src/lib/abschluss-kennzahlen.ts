// Kopfzahlen eines Abschlusses: Umsatz, Ergebnis, Eigenkapitalquote, Bilanzsumme und
// Belegschaft aus den Kennzahlen, die der Producer aus dem Abschluss gelesen hat
// (StateOfAffairsKPI: Name, Wert und Periode als Freitext).
//
// Warum hier: Die gespeicherte Mitarbeiterzahl (CompanyPublication.employeeCount) nimmt den
// ersten Absatz, in dem ein Modell eine Zahl findet. Bei DENIOS SE war das „37
// Innovationsmitarbeiter“, waehrend derselbe Abschluss „Durchschnittliche Mitarbeiterzahl 486
// (Vorjahr: 464)“ nennt. Berichtigt wird beim Lesen, damit auch der Bestand stimmt, und an
// EINER Stelle, damit App, Web-App, Chat und Meldungen dieselbe Zahl zeigen.
//
// Alles rein und ohne Datenbank pruefbar (scripts/test-abschluss-kennzahlen.mjs), nur
// ladeKopfzahlen() fragt ab.

export interface KpiZeile {
  name: string;
  value: string;
  period?: string | null;
}

export interface AbschlussEingabe {
  year: number | null;
  end?: Date | string | null;
  /** Konzernabschluss: Kennzahlen mit Vorsatz „Konzern:“ gehoeren nicht zur Gesellschaft. */
  art?: "einzel" | "konzern" | null;
  employeeCount?: number | null;
  /** Gespeicherte Werte (SalesVolume, RevenueVolume = Jahresergebnis); sie zaehlen nur bei Konzernabschluessen. */
  umsatz?: number | null;
  jahresergebnis?: number | null;
  kpis: KpiZeile[];
}

export interface Kopfzahl {
  wert: number;
  vorjahr: number | null;
}

export interface Kopfzahlen {
  umsatz: Kopfzahl | null;
  /** Jahresueberschuss (positiv) oder Jahresfehlbetrag (negativ). */
  jahresergebnis: Kopfzahl | null;
  betriebsergebnis: Kopfzahl | null;
  /** Prozent, z. B. 78.1. */
  eigenkapitalquote: Kopfzahl | null;
  bilanzsumme: Kopfzahl | null;
  eigenkapital: Kopfzahl | null;
  liquideMittel: Kopfzahl | null;
  anlagevermoegen: Kopfzahl | null;
  umlaufvermoegen: Kopfzahl | null;
  rueckstellungen: Kopfzahl | null;
  verbindlichkeiten: Kopfzahl | null;
  mitarbeiter: Kopfzahl | null;
}

// ── Periode ──────────────────────────────────────────────────────────────────

type Zugehoerigkeit = "jahr" | "vorjahr" | "andere";

function endJahr(a: Pick<AbschlussEingabe, "year" | "end">): number | null {
  if (a.end) {
    const d = a.end instanceof Date ? a.end : new Date(a.end);
    // Zwoelf Stunden zurueck: Ein Ende „1.1., 0 Uhr“ meint noch das alte Jahr.
    if (Number.isFinite(d.getTime())) return new Date(d.getTime() - 12 * 3_600_000).getUTCFullYear();
  }
  return a.year;
}

/** Alle Jahre eines Textes; „2024/25“ zaehlt als 2024 und 2025. */
function jahreAus(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?<!\d)((?:19|20)\d{2})(?:\s*\/\s*(\d{2})(?!\d))?/g)) {
    out.push(Number(m[1]));
    // Nur das Folgejahr: In „31.12.2024 / 31.12.2023“ ist die 31 ein Tag, kein Jahr.
    if (m[2] && Number(m[2]) === (Number(m[1]) + 1) % 100) out.push(Number(m[1]) + 1);
  }
  return out;
}

/** Gehoert die Periode einer Kennzahl zum Berichtsjahr, zum Vorjahr oder zu etwas anderem (Halbjahr, Prognose)? */
export function periodeVon(period: string | null | undefined, a: Pick<AbschlussEingabe, "year" | "end">): Zugehoerigkeit {
  const p = (period ?? "").replace(/\s+/g, " ").trim();
  if (/halbjahr|quartal|\bq[1-4]\b|prognose|\bplan|erwart|folgejahr/i.test(p)) return "andere";
  if (/^(vorjahr|vorperiode|previous|i\.?\s*vj|vj\b)/i.test(p)) return "vorjahr";
  // Der Vergleichsteil („… gegenüber 2023“, „(Vorjahr: 2023)“) sagt nichts ueber den Wert selbst.
  const vorn = p.split(/vorjahr|vorperiode|gegen(?:ü|ue)ber|ggü|vergleich|\bvs\b/i)[0];
  const jahre = jahreAus(vorn);
  if (jahre.length === 0) return "jahr";
  const ende = endJahr(a);
  if (ende === null) return "jahr";
  const j = Math.max(...jahre);
  if (j === ende) return "jahr";
  // Abweichendes Geschaeftsjahr 2024/2025, gefuehrt als 2024: „2024“ meint das Berichtsjahr.
  if (jahre.length === 1 && a.year !== null && a.year !== ende && j === a.year) return "jahr";
  if (j === ende - 1) return "vorjahr";
  return "andere";
}

// ── Werte ────────────────────────────────────────────────────────────────────

function zahlAus(roh: string): number | null {
  let z = roh.replace(/[\s\u00a0]/g, "");
  if (z.includes(",") && z.includes(".")) z = z.lastIndexOf(",") > z.lastIndexOf(".") ? z.replace(/\./g, "").replace(",", ".") : z.replace(/,/g, "");
  else if (z.includes(",")) z = /^\d{1,3}(,\d{3}){2,}$/.test(z) ? z.replace(/,/g, "") : z.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(z)) z = z.replace(/\./g, "");
  const n = Number(z.replace(/[.,]$/, ""));
  return Number.isFinite(n) ? n : null;
}

/** Hauptteil eines Werts: ohne Klammerzusatz und ohne alles nach dem Semikolon. */
function hauptteil(wert: string): string {
  const t = wert.replace(/\u00a0/g, " ").trim();
  const ohne = /^\(/.test(t) ? t : t.replace(/\([^)]*\)/g, " ");
  return ohne.split(";")[0].replace(/\s+/g, " ").trim();
}

/** Vorjahreswert aus dem Zusatz: „486 (Vorjahr: 464)“, „256,1 Mio. EUR (2023: 248,5 Mio. EUR; +3,0 %)“. */
function vorjahrTeil(wert: string, vorjahr: number | null): string | null {
  const m = wert.match(/(?:vorjahr(?:eswert)?|vj\.?|i\.\s*vj\.?)\s*:?\s*([^;)]+)/i);
  if (m && /\d/.test(m[1])) return m[1].trim();
  if (vorjahr !== null) {
    const j = wert.match(new RegExp(`(?<!\\d)${vorjahr}\\s*:\\s*([^;)]+)`));
    if (j && /\d/.test(j[1])) return j[1].trim();
  }
  return null;
}

/** „146.800.000 EUR; +3,5 % gegenüber Vorjahr“, „-1,2 Mio. €“, „TEUR 1.234“ → Euro. Null bei Prozent, Fremdwaehrung oder Satz. */
export function betragAus(wert: string): number | null {
  const t = hauptteil(wert);
  if (!/\d/.test(t) || /%|usd|\$|chf|gbp|£|prozent|\bje\b|\bpro\b|\//i.test(t)) return null;
  const zahlen = t.match(/\d[\d.,\s]*/g) ?? [];
  if (zahlen.length !== 1) return null;
  const n = zahlAus(zahlen[0]!);
  if (n === null) return null;
  const faktor = /mrd|milliarde/i.test(t) ? 1e9 : /mio|million/i.test(t) ? 1e6 : /t€|teur|\btsd|tausend|\bk€/i.test(t) ? 1e3 : 1;
  const negativ = /^[^\d]*[-−–]\s*\d/.test(t) || /^\(.*\)$/.test(t) || /\d\s*[-−–]$/.test(t);
  // Auf Cent gerundet: 256,1 × 1.000.000 ergibt sonst 256100000.00000003.
  return (negativ ? -1 : 1) * Math.round(n * faktor * 100) / 100;
}

/** „78,1 % (Vorjahr: 73,7 %)“ → 78.1. */
export function prozentAus(wert: string): number | null {
  const m = hauptteil(wert).match(/^(?:rund|ca\.?|circa)?\s*([-−–]?)\s*(\d{1,3}(?:[.,]\d+)?)\s*(?:%|prozent)$/i);
  if (!m) return null;
  const n = Number(m[2].replace(",", "."));
  return Number.isFinite(n) ? (m[1] ? -n : n) : null;
}

/** „486 (Vorjahr: 464)“, „rund 200“, „37 Mitarbeiter“ → Koepfe. Null bei „1.018 Tsd.“, Euro, Prozent, Kommazahlen. */
export function koepfeAus(wert: string): number | null {
  const m = hauptteil(wert).match(/^(?:rund|ca\.?|circa|etwa)?\s*(\d{1,3}(?:[. ]\d{3})+|\d+)\s*(?:mitarbeiter(?:innen)?|mitarbeitende|besch(?:ä|ae)ftigte|arbeitnehmer(?:innen)?|personen|k(?:ö|oe)pfe|ma)?\.?$/i);
  if (!m) return null;
  const n = Number(m[1].replace(/[. ]/g, ""));
  return Number.isInteger(n) && n > 0 && n < 2_000_000 ? n : null;
}

// ── Namen ────────────────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/ß/g, "ss").replace(/\s+/g, " ").trim();
const istKonzernKpi = (name: string) => /^\s*konzern/i.test(name);
/** „Konzern: Umsatzerlöse“, „Konzernjahresüberschuss“, „Konzern-EBIT“ → Name ohne den Vorsatz. */
const ohneKonzern = (name: string) => name.replace(/^(\s*konzern\s*[:–-]?\s*)+/i, "");

/**
 * Die Gesamtbelegschaft erkennt ein Name nur, wenn JEDES Wort erlaubt ist. „Gewerbliche
 * Arbeitnehmer“, „Vollzeitbeschäftigte“, „Innovationsmitarbeiter“, „Beschäftigte dt.
 * Maschinenbau“ und „Mitarbeiter im Bereich R&D“ sind Teile oder etwas anderes.
 */
const PERSONEN_WORT = /^(mitarbeiter(innen)?|mitarbeitende[nr]?|mitarbeiterzahl|mitarbeiteranzahl|besch(ä|ae)ftigte[nr]?|besch(ä|ae)ftigtenzahl|arbeitnehmer(n|innen)?|arbeitnehmerzahl|belegschaft|gesamtbelegschaft|gesamtbesch(ä|ae)ftigte)$/;
const FUELL_WORT = /^(durchschnittliche?[nr]?|durchschnitt|jahresdurchschnitt|jahresdurchschnittliche?|im|in|der|die|des|zum|am|an|gesamt|insgesamt|gesamtzahl|zahl|anzahl|summe|jahresende|stichtag|bilanzstichtag|abschlussstichtag|gesch(ä|ae)ftsjahr|berichtsjahr|unternehmen|gesellschaft|personen|aktive[rn]?|besch(ä|ae)ftigte[rn]?)$/;
/** Uebliche Abgrenzung der Gesamtzahl: „Arbeitnehmer (ohne Geschäftsführer)“ bleibt die ganze Belegschaft. */
const OHNE_ORGANE = /\(?\bohne (gesch(ä|ae)ftsf(ü|ue)hr[a-z]*|vorst(a|ä|ae)nd[a-z]*|organmitglieder|auszubildenden?|azubis?)\)?/g;

export function istBelegschaft(name: string): boolean {
  if (istKonzernKpi(name)) return false;
  const worte = norm(name).replace(OHNE_ORGANE, " ").replace(/[(),.:;/-]/g, " ").split(" ").filter(Boolean);
  return worte.some((w) => PERSONEN_WORT.test(w)) && worte.every((w) => PERSONEN_WORT.test(w) || FUELL_WORT.test(w));
}
const istDurchschnitt = (k: KpiZeile) => /durchschnitt/i.test(`${k.name} ${k.period ?? ""}`);

const NAMEN = {
  umsatz: /^(umsatz(erl(ö|oe)se)?|gesamtumsatz|umsatz(erl(ö|oe)se)? (gesamt|insgesamt)|summe (der )?umsatzerl(ö|oe)se|nettoumsatz(erl(ö|oe)se)?)$/,
  jahresergebnis: /^(jahres(ü|ue)berschuss|jahresfehlbetrag|jahresergebnis|jahres(ü|ue)berschuss ?\/ ?-? ?(jahres)?fehlbetrag|jahres(ü|ue)berschuss \(?(\+|gewinn)?\)?)$/,
  betriebsergebnis: /^(betriebsergebnis|ebit|betriebsergebnis \(ebit\)|operatives (betriebs)?ergebnis( \(ebit\))?)$/,
  eigenkapitalquote: /^eigenkapitalquote$/,
  eigenkapital: /^eigenkapital( gesamt| insgesamt)?$|^summe eigenkapital$/,
  // „…, Veränderung“ ist die Bewegung des Jahres, nicht der Bestand.
  liquideMittel: /^(?!.*(ver(ä|ae)nder|zunahme|abnahme|r(ü|ue)ckgang|anstieg)).*(kassenbestand|guthaben bei kreditinstituten)|^(liquide|fl(ü|ue)ssige) mittel$|^zahlungsmittel(bestand)?$/,
  anlagevermoegen: /^anlageverm(ö|oe)gen( gesamt)?$/,
  umlaufvermoegen: /^umlaufverm(ö|oe)gen( gesamt)?$/,
  rueckstellungen: /^r(ü|ue)ckstellungen( gesamt)?$/,
  verbindlichkeiten: /^verbindlichkeiten( gesamt)?$/,
  bilanzsumme: /^(bilanzsumme|summe (der )?(aktiva|passiva)|aktiva( gesamt)?|passiva( gesamt)?)$/,
} as const;

// ── Zusammenstellen ──────────────────────────────────────────────────────────

/**
 * Erster passender Wert des Berichtsjahres, das Vorjahr aus dem Zusatz oder aus der Vorjahreszeile.
 * Eine 0 gilt nur, solange keine andere Zeile einen Betrag nennt: Bilanz und GuV fuehren denselben
 * Posten, und in einer der beiden ist die Spalte haeufig leer.
 */
function suche(a: AbschlussEingabe, passt: (n: string) => boolean, lies: (wert: string, name: string) => number | null): Kopfzahl | null {
  const ende = endJahr(a);
  const vj = ende === null ? null : ende - 1;
  let wert: number | null = null;
  let imZusatz: number | null = null;
  let alsZeile: number | null = null;
  for (const k of a.kpis) {
    if (istKonzernKpi(k.name) || !passt(norm(k.name))) continue;
    const z = periodeVon(k.period, a);
    if (z === "andere") continue;
    const n = lies(k.value, k.name);
    if (n === null) continue;
    if (z === "vorjahr") {
      alsZeile = alsZeile || n;
      continue;
    }
    if (wert) continue;
    if (wert === 0 && n === 0) continue;
    wert = n;
    const teil = vorjahrTeil(k.value, vj);
    imZusatz = teil ? lies(teil, k.name) : null;
  }
  return wert === null ? null : { wert, vorjahr: alsZeile || (imZusatz ?? alsZeile) };
}

/**
 * Eine 0 steht in Abschluessen fast immer fuer „hier nicht ausgewiesen“ (Zimmer Group 2023: Der
 * Jahresueberschuss des Vorjahres ist 0,00, weil die Bilanz damals nur den Bilanzgewinn nannte).
 * Als Zahl angezeigt waere sie falsch. Sie bleibt nur, wo der Abschluss sie belegt.
 */
function ohneScheinNull(z: Kopfzahl | null, belegt = false): Kopfzahl | null {
  if (!z || belegt) return z;
  if (z.wert === 0) return null;
  return z.vorjahr === 0 ? { wert: z.wert, vorjahr: null } : z;
}
const nennt = (a: AbschlussEingabe, muster: RegExp) => a.kpis.some((k) => !istKonzernKpi(k.name) && muster.test(k.name));
/** Gewinne abgefuehrt oder Verluste uebernommen: Dann schliesst die Gesellschaft wirklich mit 0 ab. */
const ERGEBNIS_ABGEFUEHRT = /abgef(ü|ue)hrte?r? gewinn|gewinnabf(ü|ue)hrung an|ertr(ä|ae)ge aus (der )?verlust(ü|ue)bernahme/i;
/** Ueberschuldete Gesellschaften weisen das Eigenkapital mit 0 aus und den Rest als eigenen Posten. */
const NICHT_GEDECKT = /nicht durch (eigenkapital|verm(ö|oe)genseinlagen) gedeckt/i;

const geld = (wert: string, name: string): number | null => {
  const n = betragAus(wert);
  // Ein Fehlbetrag ist ein Verlust, auch wenn der Betrag ohne Vorzeichen kommt.
  return n !== null && /^\s*jahresfehlbetrag\s*$/i.test(name) ? -Math.abs(n) : n;
};

/** Bilanzposten sind Bestaende: „+2,2 Mio.“ oder ein Minus ist eine Veraenderung und zaehlt nicht. */
const bestand = (wert: string, name: string): number | null => {
  const n = geld(wert, name);
  return n === null || n < 0 || /^\s*\+/.test(wert) ? null : n;
};

interface Belegschaft extends Kopfzahl {
  durchschnitt: boolean;
}

/**
 * Gesamtbelegschaft laut Kennzahlen; der Jahresdurchschnitt (§ 285 Nr. 7 HGB) geht vor.
 * Ein Konzernabschluss zaehlt nicht: Seine Kennzahlen sind auch ohne den Vorsatz „Konzern:“
 * oft Konzernsummen („rund 13.000“), die gespeicherte Zahl meint die Muttergesellschaft.
 */
function belegschaftAusKpis(a: AbschlussEingabe): Belegschaft | null {
  if (a.art === "konzern") return null;
  const taugt = a.kpis.filter((k) => istBelegschaft(k.name));
  for (const durchschnitt of [true, false]) {
    const teil = taugt.filter((k) => istDurchschnitt(k) === durchschnitt);
    if (teil.length === 0) continue;
    const z = suche({ ...a, kpis: teil }, () => true, koepfeAus);
    if (z) return { ...z, durchschnitt };
  }
  return null;
}

/** Ab dieser Abweichung gilt die gespeicherte Zahl gegen einen Stichtagswert als falsch gelesen. */
const ABWEICHUNG_MAX = 0.25;

function entscheide(gespeichert: number | null, kpi: number | null, durchschnitt: boolean): number | null {
  if (kpi === null) return gespeichert;
  if (gespeichert === null || durchschnitt) return kpi;
  return Math.abs(gespeichert - kpi) / Math.max(gespeichert, kpi) > ABWEICHUNG_MAX ? kpi : gespeichert;
}

/**
 * Berichtigte Mitarbeiterzahl je Abschluss einer Firma, in der Reihenfolge der Eingabe:
 * erst die passende Kennzahl des eigenen Abschlusses, sonst die Vorjahresangabe des
 * Folgeabschlusses, sonst die gespeicherte Zahl.
 */
export function mitarbeiterJeAbschluss(abschluesse: AbschlussEingabe[]): Array<number | null> {
  const eigene = abschluesse.map(belegschaftAusKpis);
  return abschluesse.map((a, i) => {
    const gespeichert = a.employeeCount ?? null;
    const eigen = eigene[i];
    if (eigen) return entscheide(gespeichert, eigen.wert, eigen.durchschnitt);
    const ende = endJahr(a);
    if (ende === null) return gespeichert;
    const folge = abschluesse.findIndex((b, j) => j !== i && (b.art ?? "einzel") === (a.art ?? "einzel") && endJahr(b) === ende + 1 && (eigene[j]?.vorjahr ?? null) !== null);
    return folge < 0 ? gespeichert : entscheide(gespeichert, eigene[folge]!.vorjahr, eigene[folge]!.durchschnitt);
  });
}

const OHNE_BILANZ = {
  betriebsergebnis: null,
  eigenkapitalquote: null,
  bilanzsumme: null,
  eigenkapital: null,
  liquideMittel: null,
  anlagevermoegen: null,
  umlaufvermoegen: null,
  rueckstellungen: null,
  verbindlichkeiten: null,
};

/** Kopfzahlen EINES Abschlusses; `mitarbeiter` kommt berichtigt aus mitarbeiterJeAbschluss(). */
export function kopfzahlen(a: AbschlussEingabe, mitarbeiter: number | null, mitarbeiterVorjahr: number | null = null): Kopfzahlen {
  if (a.art === "konzern") {
    // Angaben zur Muttergesellschaft, die der Producer ohne Modell liest. Beim Einzelabschluss
    // stammen dieselben Felder aus einem fruehen Verfahren (haeufig 0) und bleiben aussen vor.
    const mutter = (n: number | null | undefined): Kopfzahl | null => (n !== null && n !== undefined && Math.abs(n) >= 1000 ? { wert: n, vorjahr: null } : null);
    return { ...OHNE_BILANZ, umsatz: mutter(a.umsatz), jahresergebnis: mutter(a.jahresergebnis), mitarbeiter: mitarbeiter === null ? null : { wert: mitarbeiter, vorjahr: mitarbeiterVorjahr } };
  }
  const lese = (feld: keyof typeof NAMEN, lies = geld) => suche(a, (n) => NAMEN[feld].test(n), lies);
  const posten = (feld: keyof typeof NAMEN, lies = geld) => ohneScheinNull(lese(feld, lies));
  const bilanzsumme = posten("bilanzsumme", bestand);
  const ungedeckt = nennt(a, NICHT_GEDECKT);
  const ek = ohneScheinNull(lese("eigenkapital"), ungedeckt);
  // Zweimal 0 ist der Normalfall einer Gesellschaft mit Ergebnisabfuehrung.
  const ergebnis = lese("jahresergebnis");
  const abgefuehrt = nennt(a, ERGEBNIS_ABGEFUEHRT) || (ergebnis?.wert === 0 && ergebnis.vorjahr === 0);
  let eigenkapitalquote = ohneScheinNull(lese("eigenkapitalquote", prozentAus), ungedeckt);
  if (!eigenkapitalquote && bilanzsumme && bilanzsumme.wert > 0) {
    const quote = (e: number, b: number) => Math.round((e / b) * 1000) / 10;
    if (ek && Math.abs(ek.wert) <= bilanzsumme.wert) {
      const v = ek.vorjahr !== null && bilanzsumme.vorjahr !== null && bilanzsumme.vorjahr > 0 && Math.abs(ek.vorjahr) <= bilanzsumme.vorjahr;
      eigenkapitalquote = { wert: quote(ek.wert, bilanzsumme.wert), vorjahr: v ? quote(ek.vorjahr!, bilanzsumme.vorjahr!) : null };
    }
  }
  const eigen = belegschaftAusKpis(a);
  return {
    umsatz: posten("umsatz"),
    jahresergebnis: ohneScheinNull(ergebnis, abgefuehrt),
    betriebsergebnis: posten("betriebsergebnis"),
    eigenkapitalquote,
    bilanzsumme,
    eigenkapital: ek,
    liquideMittel: posten("liquideMittel", bestand),
    anlagevermoegen: posten("anlagevermoegen", bestand),
    umlaufvermoegen: posten("umlaufvermoegen", bestand),
    rueckstellungen: posten("rueckstellungen", bestand),
    verbindlichkeiten: posten("verbindlichkeiten", bestand),
    mitarbeiter: mitarbeiter === null ? null : { wert: mitarbeiter, vorjahr: (eigen && eigen.wert === mitarbeiter ? eigen.vorjahr : null) ?? mitarbeiterVorjahr },
  };
}

/**
 * Summen des gesamten Konzerns aus einem Konzernabschluss, mit Vorjahr aus demselben Abschluss.
 * Eigenes Ergebnis neben kopfzahlen(): Dort stehen nur Angaben zur Gesellschaft selbst, und beides
 * darf nie ineinanderlaufen. Null, wenn es kein Konzernabschluss ist oder nichts gelesen wurde.
 */
export function konzernzahlen(a: AbschlussEingabe): Kopfzahlen | null {
  if (a.art !== "konzern") return null;
  const kpis = a.kpis.filter((k) => istKonzernKpi(k.name)).map((k) => ({ ...k, name: ohneKonzern(k.name) }));
  const alsEinzel: AbschlussEingabe = { year: a.year, end: a.end, art: "einzel", kpis };
  const z = kopfzahlen(alsEinzel, belegschaftAusKpis(alsEinzel)?.wert ?? null);
  return Object.values(z).some((x) => x !== null) ? z : null;
}

// ── Laden fuer Listen, Chat und Meldungen ────────────────────────────────────

type Abfrage = <R>(sql: string, werte: unknown[]) => Promise<{ rows: R[] }>;

/** Teilabfrage auf "CompanyPublication" cp: Kennzahlen als JSON. Der Namensfilter ist nur ein Vorfilter. */
const sqlKpis = (muster: string) => `(SELECT json_agg(json_build_object('name', k.name, 'value', k.value, 'period', k.period) ORDER BY k.id)
                 FROM "StateOfAffairsAggregate" soa_k
                 JOIN "StateOfAffairsKPI" k ON k."aggregateId" = soa_k.id
                WHERE soa_k."companyPublicationId" = cp.id AND k.name ~* '${muster}')`;
const MUSTER_BELEGSCHAFT = "mitarbeit|besch(ä|ae)ftigt|belegschaft|arbeitnehmer";
export const SQL_BELEGSCHAFT_KPIS = sqlKpis(MUSTER_BELEGSCHAFT);
const SQL_KOPF_KPIS = sqlKpis(`${MUSTER_BELEGSCHAFT}|umsatz|jahres(ü|ue)berschuss|jahresfehlbetrag|jahresergebnis|betriebsergebnis|operatives|ebit|eigenkapital|bilanzsumme|aktiva|passiva|abgef(ü|ue)hrt|gewinnabf(ü|ue)hrung an|verlust(ü|ue)bernahme`);

export interface AbschlussZahlen {
  companyId: string;
  year: number | null;
  zahlen: Kopfzahlen;
}

/** Kopfzahlen aller Abschluesse einer Firma, in der Reihenfolge der Eingabe. */
export function kopfzahlenJeAbschluss(abschluesse: AbschlussEingabe[]): Kopfzahlen[] {
  const n = mitarbeiterJeAbschluss(abschluesse);
  return abschluesse.map((a, i) => {
    const ende = endJahr(a);
    const vor = ende === null ? -1 : abschluesse.findIndex((b) => (b.art ?? "einzel") === (a.art ?? "einzel") && endJahr(b) === ende - 1);
    return kopfzahlen(a, n[i], vor < 0 ? null : n[vor]);
  });
}

/** Berichtigte Kopfzahlen je Abschluss (CompanyPublication.id) fuer eine Firmenliste, alle Abschluesse der Firmen. */
export async function ladeKopfzahlen(companyIds: string[], abfrage: Abfrage): Promise<Map<number, AbschlussZahlen>> {
  const out = new Map<number, AbschlussZahlen>();
  const ids = [...new Set(companyIds)];
  if (ids.length === 0) return out;
  interface Zeile {
    id: number;
    companyId: string;
    name: string | null;
    year: number | null;
    end: Date | null;
    employeeCount: number | null;
    umsatz: string | null;
    ergebnis: string | null;
    kpis: KpiZeile[] | null;
  }
  const r = await abfrage<Zeile>(
    `SELECT cp.id, cp."companyId", cp.name, cp.year, cp."end", cp."employeeCount",
            CASE WHEN sv.currency::text = 'EURO' THEN sv.value::text END AS umsatz,
            CASE WHEN rv.currency::text = 'EURO' THEN rv.value::text END AS ergebnis,
            ${SQL_KOPF_KPIS} AS kpis
       FROM "CompanyPublication" cp
       LEFT JOIN "SalesVolume" sv ON sv."companyPublicationId" = cp.id
       LEFT JOIN "RevenueVolume" rv ON rv."companyPublicationId" = cp.id
      WHERE cp."companyId" = ANY($1::text[])
      ORDER BY cp.id`,
    [ids],
  );
  const jeFirma = new Map<string, Zeile[]>();
  for (const z of r.rows) {
    const l = jeFirma.get(z.companyId);
    if (l) l.push(z);
    else jeFirma.set(z.companyId, [z]);
  }
  const zahl = (v: string | null) => (v === null || !Number.isFinite(Number(v)) ? null : Number(v));
  for (const zeilen of jeFirma.values()) {
    const kopf = kopfzahlenJeAbschluss(
      zeilen.map((z) => ({
        year: z.year,
        end: z.end,
        art: /konzern/i.test(z.name ?? "") ? "konzern" : "einzel",
        employeeCount: z.employeeCount,
        umsatz: zahl(z.umsatz),
        jahresergebnis: zahl(z.ergebnis),
        kpis: z.kpis ?? [],
      })),
    );
    zeilen.forEach((z, i) => out.set(z.id, { companyId: z.companyId, year: z.year, zahlen: kopf[i] }));
  }
  return out;
}

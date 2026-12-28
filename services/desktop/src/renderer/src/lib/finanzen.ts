// Abschluesse in der Firmenansicht. Die Zahlen liest das Gateway geprueft aus dem Abschluss
// (kennzahlen); hier wird nur ausgewaehlt, verglichen und beschriftet. Nie salesVolume oder
// revenueVolume anzeigen: Das erste traegt im Bestand haeufig eine falsche 0, das zweite ist
// das Jahresergebnis.

export interface Kopfzahl {
  wert: number;
  vorjahr: number | null;
}
export interface Kopfzahlen {
  umsatz: Kopfzahl | null;
  jahresergebnis: Kopfzahl | null;
  betriebsergebnis: Kopfzahl | null;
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
export type Feld = keyof Kopfzahlen;
const FELDER: Feld[] = [
  "umsatz",
  "jahresergebnis",
  "betriebsergebnis",
  "eigenkapitalquote",
  "bilanzsumme",
  "eigenkapital",
  "liquideMittel",
  "anlagevermoegen",
  "umlaufvermoegen",
  "rueckstellungen",
  "verbindlichkeiten",
  "mitarbeiter",
];

export interface Kpi {
  name: string;
  value: string;
  period?: string | null;
  category?: string | null;
}
export interface Publikation {
  name?: string | null;
  year?: number | null;
  begin?: string | null;
  end?: string | null;
  /** Bei konzern sind die `kennzahlen` Angaben zur Gesellschaft selbst, nie Konzernsummen. */
  art?: "einzel" | "konzern" | null;
  employeeCount?: number | null;
  kennzahlen?: Partial<Kopfzahlen> | null;
  /** Nur beim Konzernabschluss: Summen des gesamten Konzerns, Vorjahr aus demselben Abschluss. */
  konzernzahlen?: Partial<Kopfzahlen> | null;
  stateOfAffairs?: {
    topic?: string | null;
    isRelevant?: boolean | null;
    bullets?: string[];
    guidance?: string[];
    risksOpportunities?: string[];
    kpis?: Kpi[];
  } | null;
}

// ---- Schreibweise ----------------------------------------------------------

const zahl = (n: number, stellen: number, mindestens = 0) => n.toLocaleString("de-DE", { minimumFractionDigits: mindestens, maximumFractionDigits: stellen });
/** „936 Tsd. €“, „1,4 Mio. €“, „146,8 Mio. €“. */
export function euroKurz(n: number): string {
  const a = Math.abs(n);
  if (a >= 999_950_000) return `${zahl(n / 1e9, 1, 1)} Mrd. €`;
  if (a >= 999_500) return `${zahl(n / 1e6, 1, 1)} Mio. €`;
  if (a >= 1e4) return `${zahl(n / 1e3, 0)} Tsd. €`;
  return `${zahl(n, 0)} €`;
}
export const euroVoll = (n: number) => n.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
export const prozent = (n: number) => `${zahl(n, 1)} %`;

const EINHEIT: Partial<Record<Feld, "prozent" | "koepfe">> = { eigenkapitalquote: "prozent", mitarbeiter: "koepfe" };
export function wertText(feld: Feld, n: number): string {
  const e = EINHEIT[feld];
  return e === "prozent" ? prozent(n) : e === "koepfe" ? zahl(n, 0) : euroKurz(n);
}

/** Veraenderung als Anteil, nur zwischen zwei positiven Werten (bei Verlusten sagt ein Prozentsatz nichts). */
export function veraenderung(z: Kopfzahl): number | null {
  return z.vorjahr !== null && z.vorjahr > 0 && z.wert >= 0 ? (z.wert - z.vorjahr) / z.vorjahr : null;
}

// ---- Auswahl ---------------------------------------------------------------

/** Juengster Abschluss zuerst, bei gleichem Jahr der Einzelabschluss vor dem Konzernabschluss. */
export function juengsteZuerst(pubs: Publikation[]): Publikation[] {
  return [...pubs].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || (a.art === "konzern" ? 1 : 0) - (b.art === "konzern" ? 1 : 0));
}

export interface Treffer {
  z: Kopfzahl;
  jahr: number | null;
  pub: Publikation;
}
/** Aeltere Zahlen gehoeren nicht in den Kopf: hoechstens zwei Jahre hinter dem juengsten Abschluss. */
const ALTER_HOECHSTENS = 2;

/** Ein Gateway ohne kennzahlen (vor v0.1.1021) liefert nur die Mitarbeiterzahl. */
function zahlVon(p: Publikation, feld: Feld): Kopfzahl | null {
  if (!p.kennzahlen && feld === "mitarbeiter" && p.employeeCount != null) return { wert: p.employeeCount, vorjahr: null };
  return p.kennzahlen?.[feld] ?? null;
}

function juengster(pubs: Publikation[], lies: (p: Publikation) => Kopfzahl | null): Treffer | null {
  const sortiert = juengsteZuerst(pubs);
  const neuestes = sortiert[0]?.year ?? null;
  for (const pub of sortiert) {
    if (neuestes !== null && (pub.year ?? 0) < neuestes - ALTER_HOECHSTENS) return null;
    const z = lies(pub);
    if (z) return { z, jahr: pub.year ?? null, pub };
  }
  return null;
}
/** Juengster Wert der Gesellschaft selbst. Vorjahr und Wert stammen immer aus demselben Abschluss. */
export const neuesterWert = (pubs: Publikation[], feld: Feld): Treffer | null => juengster(pubs, (p) => zahlVon(p, feld));
/** Juengste Summe des gesamten Konzerns. */
export const neuesterKonzernwert = (pubs: Publikation[], feld: Feld): Treffer | null => juengster(pubs, (p) => p.konzernzahlen?.[feld] ?? null);

export interface Kachel {
  feld: Feld;
  jahr: number | null;
  label: string;
  wert: string;
  zusatz: string | null;
  titel: string | null;
  ebene: "gesellschaft" | "konzern";
  /** Sichtbare Kennzeichnung; beides, sobald im Kopf Gesellschaft und Konzern nebeneinanderstehen. */
  marke: "Gesellschaft" | "Konzern" | null;
}
const LABEL: Record<"umsatz" | "mitarbeiter" | "jahresergebnis" | "betriebsergebnis" | "eigenkapitalquote" | "bilanzsumme", string> = {
  umsatz: "Umsatz",
  mitarbeiter: "Mitarbeiter",
  jahresergebnis: "Jahresergebnis",
  betriebsergebnis: "Betriebsergebnis",
  eigenkapitalquote: "Eigenkapitalquote",
  bilanzsumme: "Bilanzsumme",
};

function kachel(feld: keyof typeof LABEL, t: Treffer, ebene: Kachel["ebene"]): Kachel {
  const delta = feld === "umsatz" ? veraenderung(t.z) : null;
  const zusatz =
    delta !== null
      ? `${deltaText(delta)} zum Vorjahr`
      : t.z.vorjahr !== null
        ? `Vorjahr ${wertText(feld, t.z.vorjahr)}`
        : null;
  const genau = EINHEIT[feld] ? null : euroVoll(t.z.wert);
  const quelle = ebene === "konzern" ? "Summe des gesamten Konzerns laut Konzernabschluss" : t.pub.art === "konzern" ? "Angabe zur Gesellschaft selbst im Konzernabschluss" : null;
  return {
    feld,
    jahr: t.jahr,
    label: t.jahr ? `${LABEL[feld]} ${t.jahr}` : LABEL[feld],
    wert: wertText(feld, t.z.wert),
    zusatz,
    titel: [genau, quelle].filter(Boolean).join(" · ") || null,
    ebene,
    marke: ebene === "konzern" ? "Konzern" : null,
  };
}

/**
 * Die Zahlen unter dem Firmennamen: Umsatz, Mitarbeiter, Ergebnis, Eigenkapitalquote; was der
 * Abschluss nicht nennt, faellt weg und die Bilanzsumme rueckt nach. Leere Kacheln gibt es nicht.
 * Es gilt je Kennzahl das juengste Jahr; im selben Jahr geht die Gesellschaft dem Konzern vor.
 */
export function kopfKacheln(pubs: Publikation[], max = 4): Kachel[] {
  const out: Kachel[] = [];
  const nimm = (feld: keyof typeof LABEL): boolean => {
    const eigen = neuesterWert(pubs, feld);
    const konzern = neuesterKonzernwert(pubs, feld);
    const nimmKonzern = konzern !== null && (eigen === null || (konzern.jahr ?? 0) > (eigen.jahr ?? 0));
    const t = nimmKonzern ? konzern : eigen;
    if (t && out.length < max) out.push(kachel(feld, t, nimmKonzern ? "konzern" : "gesellschaft"));
    return t !== null;
  };
  nimm("umsatz");
  nimm("mitarbeiter");
  if (!nimm("jahresergebnis")) nimm("betriebsergebnis");
  nimm("eigenkapitalquote");
  nimm("bilanzsumme");
  return out.some((k) => k.ebene === "konzern") ? out.map((k) => ({ ...k, marke: k.ebene === "konzern" ? "Konzern" : "Gesellschaft" })) : out;
}

/**
 * Stehen im Kopf aeltere Zahlen, obwohl ein neuerer Abschluss vorliegt, sagt eine Zeile, warum.
 * Sonst widerspraeche der Kopf den Kernpunkten des neueren Abschlusses darunter (PM-2026-0078).
 */
export function kopfHinweis(pubs: Publikation[], kacheln: Kachel[]): string | null {
  const neuestes = juengsteZuerst(pubs)[0]?.year ?? null;
  if (neuestes === null) return null;
  const aelter = kacheln.filter((k) => k.jahr !== null && k.jahr < neuestes).map((k) => LABEL[k.feld as keyof typeof LABEL]);
  if (aelter.length === 0) return null;
  const liste = aelter.length === 1 ? aelter[0]! : `${aelter.slice(0, -1).join(", ")} und ${aelter[aelter.length - 1]!}`;
  return `Zu ${liste} hat AVA im Abschluss ${neuestes} keine Angabe gefunden. Gezeigt ist das jüngste Jahr mit Angabe.`;
}

/** Juengster Konzernabschluss mit gelesenen Konzernsummen, hoechstens zwei Jahre hinter dem juengsten Abschluss. */
export function konzernStand(pubs: Publikation[]): Publikation | null {
  const sortiert = juengsteZuerst(pubs);
  const neuestes = sortiert[0]?.year ?? 0;
  return sortiert.find((p) => (p.year ?? 0) >= (neuestes ?? 0) - ALTER_HOECHSTENS && FELDER.some((f) => p.konzernzahlen?.[f])) ?? null;
}
/** Liegen Einzel- und Konzernabschluss vor? Dann heisst jeder bei seinem Namen. */
export const hatBeideArten = (pubs: Publikation[]): boolean => pubs.some((p) => p.art === "konzern") && pubs.some((p) => p.art !== "konzern");

/** Werte je Jahr, aeltestes zuerst. Die Vorjahresspalte fuellt nur Jahre ohne eigenen Wert. */
export function jahresreihe(pubs: Publikation[]): Map<number, Partial<Record<Feld, number>>> {
  const eigen = new Map<number, Partial<Record<Feld, number>>>();
  const vorjahr = new Map<number, Partial<Record<Feld, number>>>();
  const setze = (m: typeof eigen, jahr: number, feld: Feld, n: number) => {
    const w = m.get(jahr) ?? {};
    w[feld] ??= n;
    m.set(jahr, w);
  };
  for (const p of juengsteZuerst(pubs)) {
    if (p.year == null) continue;
    for (const feld of FELDER) {
      const z = zahlVon(p, feld);
      if (!z) continue;
      setze(eigen, p.year, feld, z.wert);
      if (z.vorjahr !== null) setze(vorjahr, p.year - 1, feld, z.vorjahr);
    }
  }
  const jahre = [...new Set([...eigen.keys(), ...vorjahr.keys()])].sort((a, b) => a - b);
  return new Map(jahre.map((j) => [j, { ...vorjahr.get(j), ...eigen.get(j) }]));
}

// ---- Entwicklung -----------------------------------------------------------

export interface Verlauf {
  feld: Feld;
  name: string;
  punkte: Array<{ jahr: number; wert: number }>;
  /** Juengster Wert gegen den davor: „+3,5 %“, mit einem Verlust „jetzt im Minus“. */
  vergleich: string;
  /** „zum Vorjahr“, „als im Vorjahr“ oder „seit 2021“, wenn Jahre dazwischen fehlen; leer beim Wechsel ins Plus oder Minus. */
  bezug: string;
  /** Neutral bei Bilanzsumme und Mitarbeitern: Mehr ist dort weder gut noch schlecht. */
  richtung: "gut" | "schwach" | "neutral";
}
const VERLAUF: Array<{ feld: Feld; name: string; mehrIstGut: boolean }> = [
  { feld: "umsatz", name: "Umsatz", mehrIstGut: true },
  { feld: "jahresergebnis", name: "Jahresergebnis", mehrIstGut: true },
  { feld: "betriebsergebnis", name: "Betriebsergebnis", mehrIstGut: true },
  { feld: "bilanzsumme", name: "Bilanzsumme", mehrIstGut: false },
  { feld: "eigenkapital", name: "Eigenkapital", mehrIstGut: true },
  { feld: "mitarbeiter", name: "Mitarbeiter", mehrIstGut: false },
];

/** Mit einem Verlust sagt ein Prozentsatz nichts, dann in Worten. */
function vergleiche(jetzt: number, davor: number): string {
  const delta = veraenderung({ wert: jetzt, vorjahr: davor });
  if (delta !== null) return deltaText(delta);
  if (jetzt === davor) return "unverändert";
  if (jetzt >= 0) return davor < 0 ? "wieder im Plus" : "gestiegen";
  return davor >= 0 ? "jetzt im Minus" : jetzt > davor ? "Minus kleiner" : "Minus größer";
}

/** Kennzahlen mit mindestens zwei Jahren, hoechstens die sechs juengsten; aeltestes Jahr zuerst. */
export function entwicklung(pubs: Publikation[], jahreMax = 6): Verlauf[] {
  const reihe = [...jahresreihe(pubs)];
  return VERLAUF.map((v): Verlauf => {
    const { feld, name, mehrIstGut } = v;
    const punkte = reihe.flatMap(([jahr, w]) => (w[v.feld] === undefined ? [] : [{ jahr, wert: w[v.feld]! }])).slice(-jahreMax);
    const [davor, jetzt] = punkte.slice(-2);
    if (!davor || !jetzt) return { feld, name, punkte, vergleich: "", bezug: "", richtung: "neutral" };
    const vergleich = vergleiche(jetzt.wert, davor.wert);
    return {
      feld,
      name,
      punkte,
      vergleich,
      bezug: jetzt.wert < 0 !== davor.wert < 0 ? "" : jetzt.jahr - davor.jahr > 1 ? `seit ${davor.jahr}` : jetzt.wert < 0 && vergleich !== "unverändert" ? "als im Vorjahr" : "zum Vorjahr",
      richtung: !mehrIstGut || vergleich === "unverändert" ? "neutral" : jetzt.wert > davor.wert ? "gut" : "schwach",
    };
  }).filter((v) => v.punkte.length >= 2);
}

/** „+3,5 %“, „−13,7 %“, ab 100 % ohne Nachkommastelle; „unverändert“, was gerundet 0 ergibt. */
export function deltaText(delta: number): string {
  const p = Math.abs(delta * 100);
  if (p < 0.05) return "unverändert";
  return `${delta < 0 ? "−" : "+"}${zahl(p, p >= 100 ? 0 : 1)} %`;
}

/** Lage der Saeulen in Prozent der Hoehe; alle wachsen von der Null, Verluste nach unten. */
export function saeulen(werte: number[]): { null: number; teile: Array<{ unten: number; hoehe: number }> } {
  const oben = Math.max(0, ...werte);
  const tief = Math.min(0, ...werte);
  const spanne = oben - tief || 1;
  const nullLinie = ((0 - tief) / spanne) * 100;
  return { null: nullLinie, teile: werte.map((w) => ({ unten: w < 0 ? nullLinie - (-w / spanne) * 100 : nullLinie, hoehe: (Math.abs(w) / spanne) * 100 })) };
}

// ---- Alle Kennzahlen eines Abschlusses -------------------------------------

export type Kategorie = "guv" | "bilanzsumme" | "aktiva" | "passiva" | "sonstiges";
export const KATEGORIEN: Array<[Kategorie, string]> = [
  ["guv", "Gewinn und Verlust"],
  ["bilanzsumme", "Bilanzsumme"],
  ["aktiva", "Aktiva (Vermögen)"],
  ["passiva", "Passiva (Eigen- und Fremdkapital)"],
  ["sonstiges", "Sonstiges"],
];

/** Kategorie aus der Auswertung; fuer aeltere Abschluesse ohne Kategorie eine enge Namensregel. */
export function kategorie(k: Pick<Kpi, "name" | "category">): Kategorie {
  const c = (k.category ?? "").toLowerCase();
  if (KATEGORIEN.some(([x]) => x === c)) return c as Kategorie;
  const n = k.name.toUpperCase();
  if (/BILANZSUMME|SUMME\s+AKTIVA|SUMME\s+PASSIVA|GESAMTKAPITAL|^AKTIVA$|^PASSIVA$/.test(n)) return "bilanzsumme";
  if (/JAHRES(ÜBERSCHUSS|FEHLBETRAG|ERGEBNIS)|UMSATZ|ERLÖSE?|BETRIEBSERGEBNIS|ABSCHREIBUNGEN|MATERIAL(AUFWAND|KOSTEN)|PERSONAL(AUFWAND|KOSTEN)/.test(n)) return "guv";
  if (/EIGENKAPITAL|GEZEICHNETES\s+KAPITAL|KAPITALR[ÜU]CKLAGE|GEWINNR[ÜU]CKLAGE|GEWINNVORTRAG|VERLUSTVORTRAG|R[ÜU]CKSTELLUNG|VERBINDLICHKEIT|DARLEHEN|SONDERPOSTEN|FREMDKAPITAL/.test(n)) return "passiva";
  if (/SACHANLAGE|IMMATERIELLE|ANLAGEVERMÖGEN|FINANZANLAGEN|UMLAUFVERMÖGEN|FORDERUNG|KASSENBESTAND|GUTHABEN|VORR[ÄA]TE|WERTPAPIERE|BETEILIGUNG|GRUNDST[ÜU]CK/.test(n)) return "aktiva";
  return "sonstiges";
}

/** Kennzahlen des Berichtsjahres; der Vorjahreswert haengt an der Zeile („… (Vorjahr: …)“) statt eine eigene zu sein. */
export function kpisDesJahres(p: Publikation): Kpi[] {
  const alle = p.stateOfAffairs?.kpis ?? [];
  const jahr = p.year ?? null;
  const jahrVon = (k: Kpi): number | null => {
    const m = String(k.period ?? "").match(/(?:19|20)\d{2}/g);
    return m ? Number(m[m.length - 1]) : null;
  };
  const istVorjahr = (k: Kpi) => {
    const j = jahrVon(k);
    return j !== null ? jahr !== null && j < jahr : /vorjahr|vorperiode|previous/i.test(String(k.period ?? ""));
  };
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const vorjahr = new Map<string, string>();
  for (const k of alle) if (istVorjahr(k) && !vorjahr.has(norm(k.name))) vorjahr.set(norm(k.name), k.value);
  return alle
    .filter((k) => {
      const j = jahrVon(k);
      return !istVorjahr(k) && (jahr === null || j === null || j === jahr);
    })
    .map((k) => {
      const v = vorjahr.get(norm(k.name));
      return v && !/vorjahr/i.test(k.value) ? { ...k, value: `${k.value} (Vorjahr: ${v})` } : k;
    });
}

/** Juengster Einzelabschluss mit Lagebericht; ohne einen der juengste ueberhaupt. */
export function juengsterLagebericht(pubs: Publikation[]): Publikation | null {
  const mit = juengsteZuerst(pubs).filter((p) => (p.stateOfAffairs?.bullets?.length ?? 0) > 0 || (p.stateOfAffairs?.guidance?.length ?? 0) > 0);
  return mit.find((p) => p.art !== "konzern") ?? mit[0] ?? null;
}

// Erstansprache (docs/PLAN_ERSTANSPRACHE.md, A1/A3): reine Logik ohne Netz und Speicher.
//
//   aufhaengerBilden   aus den gesammelten Firmendaten die drei bis fuenf staerksten Anlaesse,
//                      je mit Quelle, Datum und Pruefschluesseln (Rangfolge nach Frische und
//                      Staerke, siehe Plan 3.).
//   anspracheTextPruefen deterministische Pruefung eines Entwurfs: Fakten aus der Vorbereitung,
//                      Bezug im Einstieg, Laenge je Kanal, Floskeln, Platzhalter, Ueberwachungston.
//
// Weitere Entwurfsarten (docs/PLAN_KONTAKTSTRECKE.md, KS5/KS6/KS8), unten in dieser Datei:
//
//   linkedin_vernetzung  Notiz zur Kontaktanfrage (harte Zeichengrenze), ueber anspracheTextPruefen
//   linkedin_kommentar   Antwort auf einen Kommentar, ueber anspracheTextPruefen
//   briefPruefen         Geschaeftsbrief als Struktur (Betreff, Anrede, Absaetze, Grussformel)
//   anrufPruefen         Gespraechsleitfaden als Struktur (Einstieg, Fragen, Nutzen, Einwaende, Ziel, Mailbox)
//   verlaufZusammenfassen bisherige Kontakte zur Firma als kurze, zeitlich geordnete Liste
//
// Kein KI-Aufruf: kostet nichts, ist erklaerbar und in Tests festzuhalten (Entscheidung 2).

export type Kanal = "mail" | "linkedin";

/** `linkedin_nachricht` ist die bisherige LinkedIn-Nachricht (Kanal linkedin) unter eigenem Namen. */
export const ENTWURFSARTEN = ["mail", "linkedin_nachricht", "linkedin_vernetzung", "linkedin_kommentar", "brief", "anruf"] as const;
export type Entwurfsart = (typeof ENTWURFSARTEN)[number];

/** Kanal der Kontaktstrecke je Entwurfsart (shared/kontaktstrecke-types.ts, STRECKEN_KANAELE). */
export const ART_KANAL: Record<Entwurfsart, "mail" | "linkedin" | "brief" | "telefon"> = {
  mail: "mail",
  linkedin_nachricht: "linkedin",
  linkedin_vernetzung: "linkedin",
  linkedin_kommentar: "linkedin",
  brief: "brief",
  anruf: "telefon",
};

/** `art` gewinnt; ohne sie gilt der bisherige `kanal` (linkedin = Nachricht, sonst Mail). */
export function entwurfsartVon(art?: string | null, kanal?: string | null): Entwurfsart {
  if (art && (ENTWURFSARTEN as readonly string[]).includes(art)) return art as Entwurfsart;
  return kanal === "linkedin" ? "linkedin_nachricht" : "mail";
}

export interface Aufhaenger {
  art: "personal" | "meldung" | "expansion" | "fokus" | "stellen" | "finanzen" | "fluktuation" | "kunden" | "produkte" | "linkedin";
  /** Ein Satz, so wie er in der Antwort ueber dem Entwurf steht. */
  fakt: string;
  quelle: string | null;
  datum: string | null;
  /** 1 (Hintergrund) bis 5 (frischer, persoenlicher Anlass). */
  staerke: number;
  /** Woerter und Zahlen, an denen die Pruefung erkennt, dass die Mail den Fakt nutzt. */
  schluessel: string[];
}

export interface AnspracheRohdaten {
  heute: Date;
  empfaengerName?: string | null;
  ereignisse: Array<{ art: string; person?: string | null; rolleVorher?: string | null; rolle?: string | null; bereich?: string | null; zeitpunkt: string; zeitpunktArt?: string | null; quelle?: string | null; url?: string | null }>;
  meldungen: Array<{ kind: string; headline: string; createdAt: string; url?: string | null }>;
  expansion: Array<{ art?: string | null; titel?: string | null; datum?: string | null; wert?: string | null; quelle?: string | null }>;
  stellen: { anzahl: number; titel: string[] };
  fokus: Array<{ thema: string; status: string; zitat?: string | null; quelle?: string | null }>;
  finanzen: Array<{ jahr: number | string | null; umsatz?: string | null; mitarbeiter?: number | null }>;
  fluktuation: string[];
  kunden: string[];
  produkte: string | null;
  linkedin: Array<{ authorName?: string | null; summary?: string | null; postedAt?: string | null; permalink?: string | null; signalStrength?: number | null }>;
}

const TAG = 86_400_000;
const tage = (iso: string | null | undefined, heute: Date): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? (heute.getTime() - t) / TAG : null;
};
const monat = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? `${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}` : null;
};
const falten = (s: string) => s.toLocaleLowerCase("de-DE").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");

/** Pruefschluessel: Zahlen (ab zwei Stellen), Eigennamen und lange Woerter eines Texts. */
export function schluesselAus(...texte: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const t of texte) {
    if (!t) continue;
    for (const z of t.match(/\d[\d.,]*\d|\d{2,}/g) ?? []) out.add(z.replace(/[.,]$/, ""));
    for (const w of t.split(/[^\p{L}\d-]+/u)) {
      if (w.length >= 6 && !STOPP.has(falten(w))) out.add(w);
    }
  }
  return [...out].slice(0, 12);
}
const STOPP = new Set(["unternehmen", "gmbh", "mitarbeiter", "mitarbeitende", "leitung", "manager", "management", "bereich", "deutschland", "aktuell", "zusammen", "insgesamt"].map(falten));

/** Umsatz-Text („12.345.678 EUR“) zu einer Zahl. */
export function betragZahl(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = s.replace(/\s/g, "").match(/-?[\d.]+(,\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

const mio = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 })} Mio. EUR` : `${Math.round(n).toLocaleString("de-DE")} EUR`);

export function aufhaengerBilden(d: AnspracheRohdaten, max = 5): Aufhaenger[] {
  const liste: Aufhaenger[] = [];
  const empf = d.empfaengerName ? falten(d.empfaengerName) : null;

  // Personalwechsel: frisch und beim Empfaenger am staerksten.
  for (const e of d.ereignisse) {
    const alter = tage(e.zeitpunkt, d.heute);
    if (alter === null || alter > 365) continue;
    const beimEmpfaenger = Boolean(empf && e.person && falten(e.person).split(/\s+/).some((w) => w.length > 2 && empf.includes(w)));
    const wer = e.person ?? "Eine Person";
    const fakt =
      e.art === "neu" ? `${wer} ist neu als ${e.rolle ?? "Führungskraft"}`
      : e.art === "verlassen" ? `${wer} (${e.rolleVorher ?? "?"}) hat die Firma verlassen`
      : `${wer}: ${e.rolleVorher ?? "?"} → ${e.rolle ?? "?"}`;
    const wann = e.zeitpunktArt === "laut_profil" ? `seit ${monat(e.zeitpunkt)} laut Profil` : `bemerkt ${monat(e.zeitpunkt)}`;
    liste.push({
      art: "personal",
      fakt: `${fakt} (${wann})`,
      quelle: e.url ?? e.quelle ?? null,
      datum: e.zeitpunkt.slice(0, 10),
      staerke: beimEmpfaenger ? 5 : alter <= 180 ? 4 : 3,
      schluessel: schluesselAus(e.person, e.rolle, e.rolleVorher),
    });
  }

  // Meldungen der letzten 90 Tage (vom Nutzer schon als wichtig bewertet).
  for (const m of d.meldungen) {
    const alter = tage(m.createdAt, d.heute);
    if (alter === null || alter > 90 || m.kind === "workflow" || m.kind === "import-finished" || m.kind === "reminder") continue;
    liste.push({ art: "meldung", fakt: m.headline, quelle: m.url ?? null, datum: m.createdAt.slice(0, 10), staerke: alter <= 30 ? 4 : 3, schluessel: schluesselAus(m.headline) });
  }

  for (const x of d.expansion) {
    const alter = tage(x.datum, d.heute);
    if (alter !== null && alter > 365) continue;
    const titel = x.titel?.trim();
    if (!titel) continue;
    liste.push({ art: "expansion", fakt: `${x.art ? `${x.art}: ` : ""}${titel}${x.wert ? ` (${x.wert})` : ""}`, quelle: x.quelle ?? null, datum: x.datum ?? null, staerke: alter !== null && alter <= 180 ? 4 : 3, schluessel: schluesselAus(titel, x.wert) });
  }

  for (const f of d.fokus.filter((t) => t.status === "gefunden")) {
    liste.push({ art: "fokus", fakt: `${f.thema}${f.zitat ? `: „${f.zitat.slice(0, 160)}“` : ""}`, quelle: f.quelle ?? null, datum: null, staerke: 4, schluessel: schluesselAus(f.thema, f.zitat) });
  }

  for (const p of d.linkedin.filter((x) => (x.signalStrength ?? 0) >= 3).slice(0, 2)) {
    const alter = tage(p.postedAt, d.heute);
    if (alter !== null && alter > 120) continue;
    if (!p.summary) continue;
    liste.push({ art: "linkedin", fakt: `${p.authorName ? `${p.authorName} auf LinkedIn: ` : "LinkedIn: "}${p.summary.slice(0, 180)}`, quelle: p.permalink ?? null, datum: p.postedAt?.slice(0, 10) ?? null, staerke: 3, schluessel: schluesselAus(p.summary) });
  }

  if (d.stellen.anzahl > 0) {
    const titel = d.stellen.titel.slice(0, 3);
    liste.push({ art: "stellen", fakt: `${d.stellen.anzahl} offene ${d.stellen.anzahl === 1 ? "Stelle" : "Stellen"}${titel.length ? `, u. a. ${titel.join(", ")}` : ""}`, quelle: null, datum: null, staerke: 3, schluessel: schluesselAus(...titel) });
  }

  for (const h of d.fluktuation.slice(0, 1)) liste.push({ art: "fluktuation", fakt: h, quelle: null, datum: null, staerke: 2, schluessel: schluesselAus(h) });

  // Finanzen: juengstes Jahr, mit Entwicklung zum Vorjahr, wenn beide Umsaetze da sind.
  const [j0, j1] = d.finanzen;
  if (j0 && (j0.umsatz || j0.mitarbeiter)) {
    const u0 = betragZahl(j0.umsatz);
    const u1 = betragZahl(j1?.umsatz);
    const pct = u0 !== null && u1 !== null && u1 > 0 ? Math.round(((u0 - u1) / u1) * 100) : null;
    const teile = [
      u0 !== null ? `Umsatz ${mio(u0)}${pct !== null ? ` (${pct >= 0 ? "+" : ""}${pct} % zum Vorjahr)` : ""}` : null,
      j0.mitarbeiter ? `${j0.mitarbeiter.toLocaleString("de-DE")} Mitarbeitende` : null,
    ].filter(Boolean);
    const auffaellig = pct !== null && Math.abs(pct) >= 10;
    liste.push({ art: "finanzen", fakt: `${teile.join(", ")} laut Jahresabschluss ${j0.jahr ?? ""}`.trim(), quelle: "Jahresabschluss", datum: j0.jahr ? String(j0.jahr) : null, staerke: auffaellig ? 3 : 2, schluessel: schluesselAus(teile.join(" "), j0.mitarbeiter ? String(j0.mitarbeiter) : null) });
  }

  if (d.kunden.length > 0) {
    const k = d.kunden.slice(0, 4);
    liste.push({ art: "kunden", fakt: `Nennt als Kunden/Referenzen: ${k.join(", ")}`, quelle: "Website", datum: null, staerke: 2, schluessel: k });
  }

  if (d.produkte) liste.push({ art: "produkte", fakt: d.produkte.slice(0, 220), quelle: "Firmenprofil", datum: null, staerke: 1, schluessel: schluesselAus(d.produkte) });

  // Staerke, dann Frische; je Art hoechstens zwei, damit nicht fuenf Personalwechsel alles fuellen.
  const sortiert = liste.sort((a, b) => b.staerke - a.staerke || (b.datum ?? "").localeCompare(a.datum ?? ""));
  const jeArt = new Map<string, number>();
  const aus: Aufhaenger[] = [];
  for (const a of sortiert) {
    const n = jeArt.get(a.art) ?? 0;
    if (n >= 2) continue;
    jeArt.set(a.art, n + 1);
    aus.push(a);
    if (aus.length >= max) break;
  }
  return aus;
}

// ---- Pruefung --------------------------------------------------------------

export const LAENGE: Record<Kanal, { min: number; max: number }> = {
  mail: { min: 60, max: 200 },
  linkedin: { min: 25, max: 110 },
};

const FLOSKELN = [
  "ich hoffe, diese mail erreicht sie gut", "ich hoffe, es geht ihnen gut", "ich hoffe, sie hatten", "innovative lösung", "innovativen lösung",
  "synergie", "win-win", "ganzheitlich", "maßgeschneiderte lösung", "massgeschneiderte loesung", "state of the art", "best in class",
  "auf ihre rückmeldung freue ich mich", "zögern sie nicht", "zoegern sie nicht", "ich möchte mich kurz vorstellen", "mein name ist",
  "wie geht es ihnen", "game changer", "gamechanger", "revolutionär", "mehrwert bieten", "nächste level", "naechste level",
];
const UEBERWACHUNG = /\b(haben|habe|hat|wurde|wurden)\b[^.!?]{0,60}\b(ausgewertet|analysiert|überwacht|ueberwacht|getrackt|beobachtet|gescannt)\b/i;
const PLATZHALTER = /\[[^\]\n]{2,40}\]|\{\{|\}\}|\bXXX\b|\bTODO\b|<[A-ZÄÖÜ][^>]{1,30}>/;

export interface Pruefergebnis {
  bestanden: boolean;
  woerter: number;
  /** Nur bei Arten mit Zeichengrenze (Notiz zur Kontaktanfrage). */
  zeichen?: number;
  genutzteAufhaenger: string[];
  maengel: string[];
  hinweise: string[];
}

export interface PruefOptionen {
  kanal?: Kanal;
  /** Entwurfsart; ohne sie gilt `kanal` wie bisher. */
  art?: Entwurfsart;
  empfaengerName?: string | null;
  minFakten?: number;
  betreff?: string | null;
  /** Worauf sich ein Text beziehen darf, ohne Aufhaenger zu sein: Kommentar, Beitrag, Anlass des Nutzers. */
  bezug?: Array<string | null | undefined>;
}

/** Text ohne Anrede-/Grusszeilen fuer Laenge und Einstieg. */
function kern(text: string): { saetze: string[]; woerter: number } {
  const zeilen = text.split(/\n+/).map((z) => z.trim()).filter(Boolean);
  const ohne = zeilen.filter((z, i) => !(i === 0 && /^(hallo|guten tag|sehr geehrte|liebe|lieber|hi|moin|servus)\b/i.test(z)) && !/^(beste|viele|freundliche|mit freundlichen|herzliche|liebe) gr(ü|ue)(ß|ss)e/i.test(z));
  // Alles nach der Grussformel faellt weg (Signatur).
  const gruss = ohne.findIndex((z) => /^(beste|viele|freundliche|mit freundlichen|herzliche) gr/i.test(z));
  const rumpf = (gruss >= 0 ? ohne.slice(0, gruss) : ohne).join(" ");
  const saetze = rumpf.split(/(?<=[.!?])\s+/).filter(Boolean);
  return { saetze, woerter: rumpf.split(/\s+/).filter(Boolean).length };
}

export function anspracheTextPruefen(text: string, aufhaenger: Aufhaenger[], o: PruefOptionen = {}): Pruefergebnis {
  if (o.art === "linkedin_vernetzung") return vernetzungPruefen(text, aufhaenger, o);
  if (o.art === "linkedin_kommentar") return kommentarPruefen(text, aufhaenger, o);
  if (o.art === "brief" || o.art === "anruf") {
    // Brief und Leitfaden werden als Struktur geprueft (briefPruefen, anrufPruefen), nicht als Fliesstext.
    const struktur = o.art === "brief" ? "brief {betreff, anrede, absaetze, grussformel}" : "anruf {einstieg, fragen, nutzen, einwaende, ziel, mailbox}";
    return { bestanden: false, woerter: woerterZahl(text), genutzteAufhaenger: [], maengel: [`Diese Art wird als Struktur geprüft: ${struktur} statt text übergeben.`], hinweise: [] };
  }
  // Mail und LinkedIn-Nachricht: unveraendert seit der Erstansprache.
  const kanal: Kanal = o.art === "linkedin_nachricht" ? "linkedin" : o.art === "mail" ? "mail" : (o.kanal ?? "mail");
  const maengel: string[] = [];
  const hinweise: string[] = [];
  // Fakten zaehlen auch im Betreff; Laenge und Einstieg nur im Text.
  const f = falten(`${o.betreff ?? ""}\n${text}`);
  const { saetze, woerter } = kern(text);

  const trifft = (a: Aufhaenger) => a.schluessel.some((s) => s.length >= 2 && f.includes(falten(s)));
  const genutzt = aufhaenger.filter(trifft);
  const mindestens = Math.min(o.minFakten ?? 2, aufhaenger.length);
  if (genutzt.length < mindestens) maengel.push(`Nutzt ${genutzt.length} von mindestens ${mindestens} Fakten aus der Vorbereitung; baue die stärksten Aufhänger konkret ein (Namen, Zahlen, Daten).`);

  const einstieg = falten(saetze.slice(0, 2).join(" "));
  if (aufhaenger.length > 0 && !aufhaenger.some((a) => a.schluessel.some((s) => s.length >= 2 && einstieg.includes(falten(s))))) {
    maengel.push("Der Einstieg (erste zwei Sätze) hat keinen konkreten Bezug zur Firma; beginne mit dem stärksten Anlass statt mit einer Vorstellung.");
  }

  const { min, max } = LAENGE[kanal];
  if (woerter > max) maengel.push(`Zu lang: ${woerter} Wörter, höchstens ${max} (${kanal === "mail" ? "Mail" : "LinkedIn-Nachricht"}). Kürze auf Anlass, These, Nutzen, Vorschlag, eine Frage.`);
  if (woerter < min) hinweise.push(`Sehr kurz: ${woerter} Wörter.`);

  const floskeln = FLOSKELN.filter((x) => f.includes(falten(x)));
  if (floskeln.length) maengel.push(`Floskeln streichen: ${floskeln.map((x) => `„${x}“`).join(", ")}.`);
  if (PLATZHALTER.test(text)) maengel.push("Enthält Platzhalter; fülle sie aus der Vorbereitung oder frage den Nutzer einmal gebündelt.");
  if (UEBERWACHUNG.test(text)) hinweise.push("Klingt nach Überwachung („ausgewertet“, „analysiert“). Besser: „Mir ist aufgefallen, dass …“. Nur behalten, wenn der Nutzer das so will.");

  const fragen = (text.match(/\?/g) ?? []).length;
  if (fragen === 0) hinweise.push("Keine Frage am Ende; eine konkrete Frage erleichtert die Antwort.");
  if (fragen > 2) hinweise.push(`${fragen} Fragen; eine reicht.`);

  if (o.empfaengerName) {
    const nachname = o.empfaengerName.trim().split(/\s+/).pop() ?? "";
    if (nachname.length > 1 && !f.includes(falten(nachname))) hinweise.push(`Der Empfänger (${o.empfaengerName}) wird nicht mit Namen angesprochen.`);
  }

  return { bestanden: maengel.length === 0, woerter, genutzteAufhaenger: genutzt.map((a) => a.fakt), maengel, hinweise };
}

// ---- Weitere Entwurfsarten: Gemeinsames --------------------------------------

const woerterZahl = (s: string) => s.split(/\s+/).filter(Boolean).length;
const fragenZahl = (s: string) => (s.match(/\?/g) ?? []).length;
const enthaelt = (gefaltet: string, schluessel: string[]) => schluessel.some((s) => s.length >= 2 && gefaltet.includes(falten(s)));
const bezugSchluessel = (bezug: PruefOptionen["bezug"]): string[] => (bezug ?? []).flatMap((t) => schluesselAus(t));

/**
 * Zeichen so, wie ein Eingabefeld mit Laengengrenze zaehlt: der ganze Text samt Anrede,
 * Leerzeichen und Umbruechen, in UTF-16-Einheiten (Emojis zaehlen doppelt, die strengere
 * Zaehlung). Muss mit kopiertextZeichen (shared/kopiertext.ts) uebereinstimmen, damit
 * Pruefung und Karte dieselbe Zahl zeigen; der Test haelt das fest.
 */
export const zeichenZahl = (text: string): number => text.replace(/\r\n?/g, "\n").trim().length;

/** Floskeln, Platzhalter, Ueberwachungston gelten fuer jede Art. `ohne` nimmt Floskeln aus, die in der Art ueblich sind. */
function grundMaengel(text: string, maengel: string[], hinweise: string[], ohne: string[] = []): void {
  const f = falten(text);
  const floskeln = FLOSKELN.filter((x) => !ohne.includes(x) && f.includes(falten(x)));
  if (floskeln.length) maengel.push(`Floskeln streichen: ${floskeln.map((x) => `„${x}“`).join(", ")}.`);
  if (PLATZHALTER.test(text)) maengel.push("Enthält Platzhalter; fülle sie aus der Vorbereitung oder frage den Nutzer einmal gebündelt.");
  if (UEBERWACHUNG.test(text)) hinweise.push("Klingt nach Überwachung („ausgewertet“, „analysiert“). Besser: „Mir ist aufgefallen, dass …“. Nur behalten, wenn der Nutzer das so will.");
}

function nameHinweis(text: string, empfaengerName: string | null | undefined, hinweise: string[]): void {
  if (!empfaengerName) return;
  const nachname = empfaengerName.trim().split(/\s+/).pop() ?? "";
  if (nachname.length > 1 && !falten(text).includes(falten(nachname))) hinweise.push(`Der Empfänger (${empfaengerName}) wird nicht mit Namen angesprochen.`);
}

// Verkaufston: in Notiz und Kommentar-Antwort ein Mangel. Bewusst eng (Angebotswoerter und
// "unser Produkt"-Wendungen), damit Fachbegriffe des Gegenuebers ("Ihre Lösung") nicht treffen.
const WERBUNG =
  /(?<!\p{L})(kostenlos\p{L}*|gratis|unverbindlich\p{L}*|rabatt\p{L}*|sonderangebot\p{L}*|sonderpreis\p{L}*|testzugang\p{L}*|testversion\p{L}*|demo(?:s|termin\p{L}*|zugang\p{L}*|version\p{L}*)?|webinar\p{L}*|preisliste\p{L}*|jetzt (?:buchen|testen|anmelden|sichern)|unser(?:e|em|en|er)? (?:angebot|l(?:ö|oe)sung|produkt|plattform|software|tool|service|dienstleistung|portfolio)\p{L}*|wir bieten|marktf(?:ü|ue)hrer\p{L}*)(?!\p{L})/giu;
const LINK_IM_TEXT = /https?:\/\/|\bwww\.[a-z0-9-]+\.[a-z]{2,}/i;

function werbungMaengel(text: string, maengel: string[], stattdessen: string): void {
  const treffer = [...new Set((text.normalize("NFC").match(WERBUNG) ?? []).map((x) => x.toLocaleLowerCase("de-DE")))];
  if (treffer.length) maengel.push(`Klingt nach Werbung (${treffer.slice(0, 4).map((x) => `„${x}“`).join(", ")}). ${stattdessen}`);
  if (LINK_IM_TEXT.test(text)) maengel.push("Kein Link im Text; er wirkt wie Werbung.");
}

const ABKUERZUNG = /(?:^|[\s(„"])(?:mio|mrd|tsd|z|b|ca|bzw|inkl|zzgl|u|a|d|h|i|v|o|dr|prof|nr|ggf|evtl|vgl|usw|etc|co|st|str|tel|max|min|abs)\.$/i;

/** Saetze zaehlen, ohne an Abkuerzungen („Mio. EUR“, „z. B.“) oder Ordnungszahlen („1. November“) zu trennen. */
export function saetzeZahl(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  let n = 0;
  let start = 0;
  const re = /[.!?]+(?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    const ende = m.index + m[0].length;
    if (m[0] === "." && ende < t.length) {
      const bisher = t.slice(0, ende);
      if (ABKUERZUNG.test(bisher) || /\d\.$/.test(bisher)) continue;
    }
    if (/\p{L}/u.test(t.slice(start, ende))) n++;
    start = ende;
  }
  if (/\p{L}/u.test(t.slice(start))) n++;
  return n;
}

const zahlNorm = (z: string): string => {
  const s = z.replace(/[.,]$/, "");
  return /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) ? s.replace(/\./g, "") : s;
};

/** Zahlen (ab zwei Stellen) aus Texten, Tausenderpunkte entfernt („41.500.000“ → „41500000“, „41,5“ bleibt). */
export function zahlenAus(...texte: Array<string | null | undefined>): string[] {
  const aus = new Set<string>();
  for (const t of texte) for (const z of t?.match(/\d[\d.,]*\d|\d{2,}/g) ?? []) aus.add(zahlNorm(z));
  return [...aus];
}

/**
 * Zahlen im Entwurf, die in keinem Beleg stehen (Aufhaenger, Angebot, Verlauf, Anlass des Nutzers).
 * Zeit- und Terminangaben („20 Minuten“, „14 Tage“) zaehlen nicht. Nur ein Hinweis: gerundete
 * Werte und Angaben des Nutzers aus dem Gespraech kennt die Pruefung nicht.
 */
export function unbelegteZahlen(text: string, belege: Array<string | null | undefined>): string[] {
  const bekannt = new Set(zahlenAus(...belege));
  const aus = new Set<string>();
  const re = /(\d[\d.,]*\d|\d{2,})((?:\s*|-)(?:min[uü]t\p{L}*|min\.|uhr|t[aä]g\p{L}*|woche\p{L}*|stunde\p{L}*|monat\p{L}*)(?!\p{L}))?/giu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[2]) continue;
    const z = zahlNorm(m[1] ?? "");
    if (z && !bekannt.has(z)) aus.add(z);
  }
  return [...aus];
}

const txt = (v: unknown): string => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim() : typeof v === "number" ? String(v) : "");
/** Struktur als Objekt; Modelle uebergeben verschachtelte Argumente gelegentlich als JSON-Text. */
function alsObjekt(roh: unknown): Record<string, unknown> {
  let v = roh;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

// ---- Bisherige Kontakte (Verlauf) ----------------------------------------------
//
// Quelle ist das Protokoll der Kontaktstrecke (KontaktAktivitaet), dazu Angaben des Aufrufers.
// Die Formen sind hier lose gehalten: bekannte Kurznamen werden uebersetzt, unbekannte bleiben stehen.

export interface VerlaufEintrag {
  kanal?: string | null;
  ereignis?: string | null;
  /** ISO-Zeit, Datum (JJJJ-MM-TT) oder deutsches Datum (TT.MM.[JJJJ]); sonst steht der Text selbst da. */
  zeitpunkt?: string | null;
  klasse?: string | null;
  ergebnis?: string | null;
  notiz?: string | null;
}

export interface VerlaufStand {
  status?: string | null;
  pausiertBis?: string | null;
  stoppGrund?: string | null;
  personName?: string | null;
}

export interface Verlauf {
  /** Aelteste zuerst, z. B. „03.12.2026 · Mail · gesendet“. */
  zeilen: string[];
  /** Aeltere Eintraege, die nicht mehr in `zeilen` stehen. */
  ausgelassen: number;
  /** Eintraege ohne reine Vorbereitung (Entwurf, Freigabe, uebersprungen). */
  kontakte: number;
  kanaele: string[];
  letzterKontakt: string | null;
  stand: string | null;
  /** Gesetzt, wenn der Verlauf gegen eine weitere Ansprache spricht (Widerspruch, Absage, beendet, pausiert). */
  achtung: string | null;
}

export const VERLAUF_MAX_ZEILEN = 12;

const KANAL_TEXT: Record<string, string> = { mail: "Mail", linkedin: "LinkedIn", brief: "Brief", telefon: "Telefon" };
const EREIGNIS_TEXT: Record<string, string> = {
  gesendet: "gesendet",
  antwort: "Antwort",
  ruecklaeufer: "unzustellbar",
  angefragt: "Kontaktanfrage gesendet",
  angenommen: "Kontaktanfrage angenommen",
  kommentar: "Kommentar",
  uebergeben: "an den Versand übergeben",
  zugestellt: "zugestellt",
  fehler: "Versand gescheitert",
  ergebnis: "Anruf",
  termin: "Termin vereinbart",
  notiz: "Notiz",
};
/** Vorbereitung und interne Schritte: beim Kontakt ist davon nichts angekommen. */
const VERLAUF_INTERN = new Set(["entwurf", "freigegeben", "uebersprungen"]);
const KLASSE_TEXT: Record<string, string> = { interesse: "Interesse", einwand: "Einwand", spaeter: "später", absage: "Absage", widerspruch: "Widerspruch", abwesenheit: "Abwesenheit", unklar: "unklar" };
const ERGEBNIS_TEXT: Record<string, string> = { erreicht: "erreicht", nicht_erreicht: "nicht erreicht", termin: "Termin vereinbart", spaeter: "später noch einmal", kein_interesse: "kein Interesse", widerspruch: "Widerspruch" };
const STATUS_TEXT: Record<string, string> = {
  pruefung: "wird geprüft",
  pruefliste: "wartet auf Klärung",
  ausgeschieden: "ausgeschieden",
  bereit: "bereit, noch nicht gestartet",
  aktiv: "läuft",
  pausiert: "pausiert",
  gestoppt: "beendet",
  abgeschlossen: "abgeschlossen",
};

const tagText = (d: Date) => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;

function zeitLesen(z: string | null | undefined, heute: Date): { t: number | null; text: string } {
  const s = (z ?? "").trim();
  if (!s) return { t: null, text: "ohne Datum" };
  // Reines Datum: mittags in Ortszeit, damit die Zeitzone den Tag nicht verschiebt.
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
    return { t: d.getTime(), text: tagText(d) };
  }
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?$/.exec(s);
  if (m) {
    const jahr = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : heute.getFullYear();
    let d = new Date(jahr, Number(m[2]) - 1, Number(m[1]), 12);
    // Ohne Jahr und in der Zukunft: gemeint ist das Vorjahr („20.12.“ im Januar).
    if (!m[3] && d.getTime() > heute.getTime() + TAG) d = new Date(jahr - 1, Number(m[2]) - 1, Number(m[1]), 12);
    if (Number.isFinite(d.getTime())) return { t: d.getTime(), text: tagText(d) };
  }
  const t = Date.parse(s);
  if (Number.isFinite(t)) return { t, text: tagText(new Date(t)) };
  return { t: null, text: s.length > 30 ? `${s.slice(0, 30)}…` : s };
}

const kurz = (s: string | null | undefined, max: number): string | null => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, "")} …` : t;
};

function verlaufZeile(e: VerlaufEintrag, datum: string): string {
  const kanal = e.kanal ? (KANAL_TEXT[e.kanal] ?? e.kanal) : null;
  const ereignis = e.ereignis ? (EREIGNIS_TEXT[e.ereignis] ?? e.ereignis) : null;
  const zusatz = [e.klasse ? (KLASSE_TEXT[e.klasse] ?? e.klasse) : null, e.ergebnis ? (ERGEBNIS_TEXT[e.ergebnis] ?? e.ergebnis) : null].filter(Boolean).join(", ");
  const was = ereignis ? `${ereignis}${zusatz ? `: ${zusatz}` : ""}` : zusatz || null;
  const kopf = [datum, kanal, was].filter(Boolean).join(" · ");
  const notiz = kurz(e.notiz, 160);
  return notiz ? `${kopf} – ${notiz}` : kopf;
}

const vorTagen = (t: number, heute: Date): string => {
  const n = Math.floor((heute.getTime() - t) / TAG);
  return n <= 0 ? "heute" : n === 1 ? "gestern" : `vor ${n} Tagen`;
};

/** Bisherige Kontakte als kurze, zeitlich geordnete Liste fuer das Modell (aelteste zuerst). */
export function verlaufZusammenfassen(eintraege: VerlaufEintrag[], o: { heute?: Date; stand?: VerlaufStand | null; max?: number } = {}): Verlauf {
  const heute = o.heute ?? new Date();
  const max = o.max ?? VERLAUF_MAX_ZEILEN;
  const gesehen = new Set<string>();
  const liste = eintraege
    .filter((e) => e && !(e.ereignis && VERLAUF_INTERN.has(e.ereignis)) && (e.kanal || e.ereignis || kurz(e.notiz, 1)))
    .map((e, i) => ({ e, i, zeit: zeitLesen(e.zeitpunkt, heute) }))
    .filter(({ e, zeit }) => {
      // Dasselbe Ereignis aus Protokoll und Angabe des Aufrufers nur einmal.
      const k = [zeit.text, e.kanal ?? "", e.ereignis ?? "", e.klasse ?? "", e.ergebnis ?? "", e.kanal || e.ereignis ? "" : (e.notiz ?? "")].join("|");
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return true;
    })
    .sort((a, b) => Number(a.zeit.t === null) - Number(b.zeit.t === null) || (a.zeit.t ?? 0) - (b.zeit.t ?? 0) || a.i - b.i);

  const zeilen = liste.map(({ e, zeit }) => verlaufZeile(e, zeit.text));
  const datiert = liste.filter((x) => x.zeit.t !== null);
  const letzter = datiert[datiert.length - 1] ?? null;

  const stand = o.stand?.status
    ? `Kontaktstrecke: ${STATUS_TEXT[o.stand.status] ?? o.stand.status}` +
      (o.stand.status === "pausiert" && o.stand.pausiertBis ? ` bis ${zeitLesen(o.stand.pausiertBis, heute).text}` : "") +
      (o.stand.status === "gestoppt" && o.stand.stoppGrund ? ` (Grund: ${kurz(o.stand.stoppGrund, 120)})` : "") +
      (o.stand.personName ? `, Ansprechpartner ${o.stand.personName}` : "")
    : null;

  const widerspruch = liste.find(({ e }) => e.klasse === "widerspruch" || e.ergebnis === "widerspruch");
  const letzteAntwort = [...liste].reverse().find(({ e }) => e.klasse || e.ergebnis);
  let achtung: string | null = null;
  if (widerspruch) {
    const kanal = widerspruch.e.kanal ? ` (${KANAL_TEXT[widerspruch.e.kanal] ?? widerspruch.e.kanal})` : "";
    achtung = `Widerspruch am ${widerspruch.zeit.text}${kanal}: Die Firma will nicht mehr angesprochen werden. Keinen Entwurf schreiben, sondern dem Nutzer den Widerspruch nennen.`;
  } else if (o.stand?.status === "gestoppt") {
    achtung = `Die Kontaktstrecke zu dieser Firma ist beendet${o.stand.stoppGrund ? ` (Grund: ${kurz(o.stand.stoppGrund, 120)})` : ""}. Vor einem neuen Entwurf den Nutzer fragen, ob er trotzdem schreiben will.`;
  } else if (letzteAntwort && (letzteAntwort.e.klasse === "absage" || letzteAntwort.e.ergebnis === "kein_interesse")) {
    achtung = `Absage am ${letzteAntwort.zeit.text}: nur schreiben, wenn der Nutzer es ausdrücklich will, und dann auf die Absage eingehen.`;
  } else if (o.stand?.status === "pausiert") {
    achtung = `Pausiert${o.stand.pausiertBis ? ` bis ${zeitLesen(o.stand.pausiertBis, heute).text}` : ""}: vorher nur auf ausdrücklichen Wunsch des Nutzers schreiben.`;
  }

  return {
    zeilen: zeilen.slice(-max),
    ausgelassen: Math.max(0, zeilen.length - max),
    kontakte: liste.length,
    kanaele: [...new Set(liste.map(({ e }) => e.kanal).filter((k): k is string => Boolean(k)))],
    letzterKontakt: letzter ? `${verlaufZeile(letzter.e, letzter.zeit.text)} (${vorTagen(letzter.zeit.t ?? 0, heute)})` : null,
    stand,
    achtung,
  };
}

// Woerter, an denen die Pruefung erkennt, dass ein Text an einen frueheren Kontakt anknuepft.
const VERLAUF_WOERTER = [
  "mail", "geschrieben", "angeschrieben", "nachricht", "schreiben", "linkedin", "vernetz", "kontaktanfrage", "kommentar", "beitrag",
  "brief", "per post", "geschickt", "unterlagen", "telefon", "gesprochen", "gespräch", "angerufen", "anruf", "mailbox", "erreich",
  "kontakt", "gemeldet", "ausgetauscht",
].map(falten);

/** Nimmt der Text Bezug auf einen bisherigen Kontakt? Nur sinnvoll, wenn es einen Verlauf gibt. */
function nenntVerlauf(text: string, v: Verlauf | null | undefined): boolean {
  if (!v || v.kontakte === 0) return false;
  const f = falten(text);
  return VERLAUF_WOERTER.some((w) => f.includes(w));
}

// ---- LinkedIn: Notiz zur Kontaktanfrage und Antwort auf einen Kommentar -------

/**
 * Notiz zur Kontaktanfrage auf LinkedIn: harte Zeichengrenze des Eingabefelds.
 * Der Wert stammt aus der Vorgabe zur Kontaktstrecke (KS5: „bis 300 Zeichen“) und ist NICHT
 * gegen LinkedIn nachgemessen. LinkedIn kann die Grenze aendern oder je Konto-Art enger
 * setzen; dann nur diese Konstante anpassen (Pruefung, Regeln und Karte lesen sie von hier).
 * Gezaehlt wird mit zeichenZahl.
 */
export const LINKEDIN_VERNETZUNG_MAX_ZEICHEN = 300;
const VERNETZUNG_KURZ_ZEICHEN = 60;

/** Antwort auf einen Kommentar: ein Gedanke zum Thema, keine Abhandlung. */
export const KOMMENTAR_WOERTER = { min: 8, max: 60 } as const;

function vernetzungPruefen(text: string, aufhaenger: Aufhaenger[], o: PruefOptionen): Pruefergebnis {
  const maengel: string[] = [];
  const hinweise: string[] = [];
  const f = falten(text);
  const zeichen = zeichenZahl(text);
  const max = LINKEDIN_VERNETZUNG_MAX_ZEICHEN;
  if (zeichen > max) {
    maengel.push(`Zu lang: ${zeichen} Zeichen, höchstens ${max} (Notiz zur Kontaktanfrage auf LinkedIn, harte Grenze). Kürze um mindestens ${zeichen - max} Zeichen auf Anrede, einen Bezug und einen Satz zum Vernetzen.`);
  }
  if (zeichen < VERNETZUNG_KURZ_ZEICHEN) hinweise.push(`Sehr kurz: ${zeichen} Zeichen.`);

  const genutzt = aufhaenger.filter((a) => enthaelt(f, a.schluessel));
  const eigener = bezugSchluessel(o.bezug);
  if ((aufhaenger.length > 0 || eigener.length > 0) && genutzt.length === 0 && !enthaelt(f, eigener)) {
    maengel.push("Kein konkreter Bezug: Nenne EINEN Anlass aus der Vorbereitung (Name, Thema, Zahl), damit klar ist, warum die Anfrage kommt.");
  }
  if (genutzt.length > 2) hinweise.push(`${genutzt.length} Bezüge; in einer kurzen Notiz wirkt einer stärker.`);

  werbungMaengel(text, maengel, "Die Notiz nennt nur den Bezug und den Wunsch, sich zu vernetzen; kein Angebot.");
  grundMaengel(text, maengel, hinweise);
  const fragen = fragenZahl(text);
  if (fragen > 1) hinweise.push(`${fragen} Fragen; höchstens eine.`);
  nameHinweis(text, o.empfaengerName, hinweise);

  return { bestanden: maengel.length === 0, woerter: woerterZahl(text), zeichen, genutzteAufhaenger: genutzt.map((a) => a.fakt), maengel, hinweise };
}

function kommentarPruefen(text: string, aufhaenger: Aufhaenger[], o: PruefOptionen): Pruefergebnis {
  const maengel: string[] = [];
  const hinweise: string[] = [];
  const f = falten(text);
  const woerter = woerterZahl(text);
  const { min, max } = KOMMENTAR_WOERTER;
  if (woerter > max) maengel.push(`Zu lang: ${woerter} Wörter, höchstens ${max} (Antwort auf einen Kommentar). Ein Gedanke zum Thema, höchstens eine Frage.`);
  if (woerter < min) hinweise.push(`Sehr kurz: ${woerter} Wörter.`);

  // Bezug ist hier der Kommentar selbst (und der Beitrag), nicht die Firmenfakten.
  const eigener = bezugSchluessel(o.bezug);
  if (eigener.length > 0 && !enthaelt(f, eigener)) {
    maengel.push("Die Antwort greift den Kommentar nicht auf; beziehe dich auf einen Punkt daraus (Begriff, Zahl, Beispiel).");
  }
  werbungMaengel(text, maengel, "Die Antwort bleibt beim Thema des Kommentars; kein Verkaufstext, kein Angebot.");
  grundMaengel(text, maengel, hinweise);
  const fragen = fragenZahl(text);
  if (fragen > 1) hinweise.push(`${fragen} Fragen; höchstens eine.`);

  const genutzt = aufhaenger.filter((a) => enthaelt(f, a.schluessel));
  return { bestanden: maengel.length === 0, woerter, zeichen: zeichenZahl(text), genutzteAufhaenger: genutzt.map((a) => a.fakt), maengel, hinweise };
}

// ---- Brief -------------------------------------------------------------------

export interface BriefEntwurf {
  betreff: string;
  anrede: string;
  /** Fliesstext je Absatz, ohne Umbrueche und ohne Formatierungszeichen. */
  absaetze: string[];
  grussformel: string;
  /** Name unter der Grussformel, falls mitgegeben; sonst setzt ihn die Vorlage. */
  unterzeichner: string | null;
}

/**
 * Brief auf EINER A4-Seite mit Briefkopf: eine Schaetzung, kein Satzergebnis. Angenommen sind
 * 11 pt Schrift, rund 165 mm Zeilenbreite (im Mittel etwa 78 Zeichen je Zeile) und nach
 * Briefkopf, Anschriftfeld, Datum, Betreff, Anrede, Gruss und Unterschrift etwa 23 Zeilen
 * fuer die Absaetze samt der Leerzeilen dazwischen. Ob es wirklich passt, entscheidet der
 * Baustein, der das Dokument setzt; bei anderem Briefbogen oder anderer Schrift hier nachziehen.
 */
export const BRIEF = { zeichenJeZeile: 78, zeilenMax: 23, absaetzeMin: 2, absaetzeMax: 6, woerterMin: 80, betreffMaxZeichen: 90, laengeWoerter: "130–190" } as const;

/** Geschaetzte Zeilen der Absaetze samt Leerzeilen dazwischen. */
export function briefZeilen(absaetze: string[]): number {
  return absaetze.reduce((n, a) => n + Math.max(1, Math.ceil(a.length / BRIEF.zeichenJeZeile)), 0) + Math.max(0, absaetze.length - 1);
}

const FORMATIERUNG = /\*\*|__|^\s{0,3}#{1,6}\s|^\s*[-*•]\s+\S/m;

function briefTeile(roh: unknown): { brief: BriefEntwurf; formatiert: boolean } {
  const o = alsObjekt(roh);
  const einzeilig = (s: string) => s.replace(/\s*\n\s*/g, " ");
  const absaetzeRoh = (Array.isArray(o["absaetze"]) ? (o["absaetze"] as unknown[]).map(txt) : [txt(o["absaetze"])]).flatMap((a) => a.split(/\n{2,}/)).map((a) => a.trim()).filter(Boolean);
  const gruss = txt(o["grussformel"]).split("\n").map((z) => z.trim()).filter(Boolean);
  return {
    brief: {
      betreff: einzeilig(txt(o["betreff"]).replace(/^betreff:\s*/i, "")),
      anrede: einzeilig(txt(o["anrede"])),
      absaetze: absaetzeRoh.map(einzeilig),
      grussformel: gruss[0] ?? "",
      unterzeichner: txt(o["unterzeichner"]) || gruss.slice(1).join("\n") || null,
    },
    formatiert: absaetzeRoh.some((a) => FORMATIERUNG.test(a)),
  };
}

/** Bringt einen Brief in die feste Form (fuer den Baustein, der daraus ein Dokument setzt). */
export function briefLesen(roh: unknown): BriefEntwurf {
  return briefTeile(roh).brief;
}

/** Brief als Klartext: Betreff, Anrede, Absaetze, Grussformel. */
export function briefAlsText(b: BriefEntwurf): string {
  return [b.betreff ? `Betreff: ${b.betreff}` : null, b.anrede || null, ...b.absaetze, [b.grussformel, b.unterzeichner].filter(Boolean).join("\n") || null].filter(Boolean).join("\n\n");
}

export interface StrukturOptionen {
  empfaengerName?: string | null;
  minFakten?: number;
  verlauf?: Verlauf | null;
  /** Texte, aus denen Zahlen stammen duerfen, ohne Aufhaenger zu sein (eigenes Angebot, Anlass des Nutzers). */
  belege?: Array<string | null | undefined>;
}

export interface BriefPruefung extends Pruefergebnis {
  zeilenGeschaetzt: number;
  brief: BriefEntwurf;
  text: string;
}

export function briefPruefen(roh: unknown, aufhaenger: Aufhaenger[], o: StrukturOptionen = {}): BriefPruefung {
  const { brief: b, formatiert } = briefTeile(roh);
  const maengel: string[] = [];
  const hinweise: string[] = [];

  const fehlt = [!b.betreff && "Betreff", !b.anrede && "Anrede", b.absaetze.length < BRIEF.absaetzeMin && `mindestens ${BRIEF.absaetzeMin} Absätze`, !b.grussformel && "Grußformel"].filter(Boolean);
  if (fehlt.length) maengel.push(`Dem Brief fehlt: ${fehlt.join(", ")}. Übergib ihn als Struktur {betreff, anrede, absaetze, grussformel}.`);

  const rumpf = b.absaetze.join("\n\n");
  const inhalt = `${b.betreff}\n${rumpf}`;
  const f = falten(inhalt);
  const woerter = woerterZahl(rumpf);

  const genutzt = aufhaenger.filter((a) => enthaelt(f, a.schluessel));
  const mindestens = Math.min(o.minFakten ?? 2, aufhaenger.length);
  if (genutzt.length < mindestens) maengel.push(`Nutzt ${genutzt.length} von mindestens ${mindestens} Fakten aus der Vorbereitung; baue die stärksten Aufhänger konkret ein (Namen, Zahlen, Daten).`);

  const erster = b.absaetze[0] ?? "";
  const hatVerlauf = (o.verlauf?.kontakte ?? 0) > 0;
  if (erster && (aufhaenger.length > 0 || hatVerlauf) && !aufhaenger.some((a) => enthaelt(falten(erster), a.schluessel)) && !nenntVerlauf(erster, o.verlauf)) {
    maengel.push(`Der erste Absatz hat keinen konkreten Bezug zur Firma${hatVerlauf ? " oder zum bisherigen Kontakt" : ""}; beginne mit dem stärksten Anlass statt mit einer Vorstellung.`);
  }

  // Persoenliche Anrede: mit Namen, sobald ein Empfaenger bekannt ist.
  if (b.anrede && o.empfaengerName) {
    const nachname = o.empfaengerName.trim().split(/\s+/).pop() ?? "";
    if (nachname.length > 1 && !falten(b.anrede).includes(falten(nachname))) maengel.push(`Die Anrede ist nicht persönlich: ${o.empfaengerName} mit Namen ansprechen.`);
  } else if (/damen und herren/i.test(b.anrede)) {
    hinweise.push("Kein Ansprechpartner bekannt; mit einer persönlichen Anrede wirkt der Brief stärker (Empfänger in der Vorbereitung nennen).");
  }

  const zeilen = briefZeilen(b.absaetze);
  if (zeilen > BRIEF.zeilenMax) {
    maengel.push(`Zu lang für eine Seite: etwa ${zeilen} Zeilen Text, Platz ist für rund ${BRIEF.zeilenMax} (mit Briefkopf, Anschrift, Betreff und Gruß). Kürze um etwa ${(zeilen - BRIEF.zeilenMax) * BRIEF.zeichenJeZeile} Zeichen.`);
  }
  if (b.absaetze.length > BRIEF.absaetzeMax) hinweise.push(`${b.absaetze.length} Absätze; drei bis fünf lesen sich leichter.`);
  if (b.absaetze.length >= BRIEF.absaetzeMin && woerter < BRIEF.woerterMin) hinweise.push(`Sehr kurz: ${woerter} Wörter.`);
  if (b.betreff.length > BRIEF.betreffMaxZeichen) maengel.push(`Betreff zu lang: ${b.betreff.length} Zeichen, höchstens ${BRIEF.betreffMaxZeichen}; er steht in einer Zeile.`);
  if (formatiert) maengel.push("Absätze als Fließtext ohne Formatierungszeichen (keine Sternchen, Rauten, Aufzählungspunkte); gesetzt wird der Brief später.");

  // Wirtschaftliche Argumente: mit Zahlen aus der Vorbereitung, nicht mit eigenen.
  const fakten = aufhaenger.map((a) => a.fakt);
  const belegt = new Set(zahlenAus(...fakten));
  if (belegt.size > 0 && !zahlenAus(inhalt).some((z) => belegt.has(z))) {
    hinweise.push("Kein wirtschaftliches Argument mit einer Zahl aus der Vorbereitung; eine belegte Zahl (Umsatz, Mitarbeitende, Stellen) macht den Brief greifbar.");
  }
  const unbelegt = unbelegteZahlen(inhalt, [...fakten, ...(o.belege ?? []), ...(o.verlauf?.zeilen ?? [])]);
  if (unbelegt.length) hinweise.push(`Zahlen, die nicht in der Vorbereitung stehen: ${unbelegt.slice(0, 6).join(", ")}. Nur behalten, wenn sie vom Nutzer stammen; nichts erfinden.`);

  grundMaengel(`${inhalt}\n${b.anrede}\n${b.grussformel}`, maengel, hinweise);

  return { bestanden: maengel.length === 0, woerter, genutzteAufhaenger: genutzt.map((a) => a.fakt), maengel, hinweise, zeilenGeschaetzt: zeilen, brief: b, text: briefAlsText(b) };
}

// ---- Anruf: Gespraechsleitfaden -----------------------------------------------

export interface AnrufLeitfaden {
  /** Einstieg mit Bezug auf bisherige Kontakte bzw. den staerksten Anlass. */
  einstieg: string;
  fragen: string[];
  /** Nutzen in einem Satz. */
  nutzen: string;
  einwaende: Array<{ einwand: string; antwort: string }>;
  /** Ziel des Gespraechs, in der Regel ein Termin. */
  ziel: string;
  /** Text fuer die Mailbox, falls niemand abnimmt. */
  mailbox: string;
}

/** Stichpunkte statt Fliesstext: Grenzen je Teil in Woertern. Die Mailbox gut 20 Sekunden gesprochen. */
export const ANRUF = {
  fragenMin: 2,
  fragenMax: 3,
  einwaendeMin: 2,
  einwaendeMax: 4,
  einstiegWoerterMax: 45,
  punktWoerterMax: 35,
  nutzenWoerterMax: 30,
  mailboxWoerterMin: 12,
  mailboxWoerterMax: 60,
  gesamtWoerterMax: 280,
} as const;

// Am Telefon gehoert die Vorstellung an den Anfang; diese Floskeln gelten dort nicht.
const FLOSKELN_NICHT_AM_TELEFON = ["mein name ist", "ich möchte mich kurz vorstellen"];

const punkt = (s: string) => s.replace(/^\s*(?:[-*•–]|\d+[.)])\s+/, "").replace(/\s*\n\s*/g, " ").trim();
const punkte = (v: unknown): string[] => (Array.isArray(v) ? v.map(txt) : txt(v).split(/\n+/)).map(punkt).filter(Boolean);
const ohneZitat = (s: string) => s.replace(/^[„“"'‚‘]+|[“”"'‘’]+$/g, "").trim();

/** Bringt einen Leitfaden in die feste Form. */
export function anrufLesen(roh: unknown): AnrufLeitfaden {
  const o = alsObjekt(roh);
  const einwaendeRoh = Array.isArray(o["einwaende"]) ? (o["einwaende"] as unknown[]) : txt(o["einwaende"]).split(/\n+/);
  const einwaende = einwaendeRoh
    .map((x) => {
      if (x && typeof x === "object" && !Array.isArray(x)) {
        const e = x as Record<string, unknown>;
        return { einwand: ohneZitat(punkt(txt(e["einwand"]))), antwort: punkt(txt(e["antwort"])) };
      }
      // „Einwand → Antwort“ als eine Zeile.
      const zeile = punkt(txt(x));
      const m = /^(.*?)\s*(?:→|->|=>|:\s)\s*(.+)$/.exec(zeile);
      return m ? { einwand: ohneZitat(m[1] ?? ""), antwort: (m[2] ?? "").trim() } : { einwand: ohneZitat(zeile), antwort: "" };
    })
    .filter((e) => e.einwand || e.antwort);
  return {
    einstieg: punkt(txt(o["einstieg"])),
    fragen: punkte(o["fragen"]),
    nutzen: punkt(txt(o["nutzen"])),
    einwaende,
    ziel: punkt(txt(o["ziel"])),
    mailbox: punkt(txt(o["mailbox"])),
  };
}

/** Leitfaden als Stichpunkte, so wie er im Chat zum Kopieren steht. */
export function anrufAlsText(a: AnrufLeitfaden): string {
  const teil = (titel: string, zeilen: string[]) => (zeilen.length ? `${titel}\n${zeilen.map((z) => `- ${z}`).join("\n")}` : null);
  return [
    teil("Einstieg", a.einstieg ? [a.einstieg] : []),
    teil("Fragen", a.fragen),
    teil("Nutzen", a.nutzen ? [a.nutzen] : []),
    teil("Einwände", a.einwaende.map((e) => `„${e.einwand}“ → ${e.antwort}`)),
    teil("Ziel", a.ziel ? [a.ziel] : []),
    teil("Mailbox", a.mailbox ? [a.mailbox] : []),
  ].filter(Boolean).join("\n\n");
}

export interface AnrufPruefung extends Pruefergebnis {
  anruf: AnrufLeitfaden;
  text: string;
}

export function anrufPruefen(roh: unknown, aufhaenger: Aufhaenger[], o: StrukturOptionen = {}): AnrufPruefung {
  const a = anrufLesen(roh);
  const maengel: string[] = [];
  const hinweise: string[] = [];
  const text = anrufAlsText(a);
  const f = falten(text);
  const woerter = woerterZahl([a.einstieg, ...a.fragen, a.nutzen, ...a.einwaende.flatMap((e) => [e.einwand, e.antwort]), a.ziel, a.mailbox].join(" "));

  const fehlt = [!a.einstieg && "Einstieg", !a.nutzen && "Nutzen", !a.ziel && "Ziel", !a.mailbox && "Mailbox-Text"].filter(Boolean);
  if (fehlt.length) maengel.push(`Dem Leitfaden fehlt: ${fehlt.join(", ")}. Übergib ihn als Struktur {einstieg, fragen, nutzen, einwaende, ziel, mailbox}.`);

  // Einstieg: knuepft an den bisherigen Kontakt an; ohne Verlauf an den staerksten Anlass.
  const hatVerlauf = (o.verlauf?.kontakte ?? 0) > 0;
  if (a.einstieg && hatVerlauf && !nenntVerlauf(a.einstieg, o.verlauf)) {
    maengel.push(`Der Einstieg nimmt keinen Bezug auf die bisherigen Kontakte${o.verlauf?.letzterKontakt ? ` (zuletzt: ${o.verlauf.letzterKontakt})` : ""}; knüpfe daran an.`);
  } else if (a.einstieg && !hatVerlauf && aufhaenger.length > 0 && !aufhaenger.some((x) => enthaelt(falten(a.einstieg), x.schluessel))) {
    maengel.push("Der Einstieg hat keinen konkreten Bezug zur Firma; beginne nach der Vorstellung mit dem stärksten Anlass.");
  }

  if (a.fragen.length < ANRUF.fragenMin || a.fragen.length > ANRUF.fragenMax) maengel.push(`Der Leitfaden braucht ${ANRUF.fragenMin} bis ${ANRUF.fragenMax} Fragen, es sind ${a.fragen.length}.`);
  if (a.fragen.some((x) => !x.includes("?"))) hinweise.push("Nicht jede Frage ist als Frage formuliert.");

  if (a.nutzen) {
    const saetze = saetzeZahl(a.nutzen);
    const w = woerterZahl(a.nutzen);
    if (saetze > 1 || w > ANRUF.nutzenWoerterMax) maengel.push(`Nutzen in EINEM Satz mit höchstens ${ANRUF.nutzenWoerterMax} Wörtern; jetzt ${saetze === 1 ? "ein Satz" : `${saetze} Sätze`}, ${w} Wörter.`);
  }

  const ganze = a.einwaende.filter((e) => e.einwand && e.antwort);
  if (ganze.length < ANRUF.einwaendeMin) maengel.push(`Mindestens ${ANRUF.einwaendeMin} typische Einwände, jeder mit Antwort; vollständig sind ${ganze.length}.`);
  else if (ganze.length < a.einwaende.length) maengel.push("Zu jedem Einwand gehört eine Antwort.");
  if (a.einwaende.length > ANRUF.einwaendeMax) hinweise.push(`${a.einwaende.length} Einwände; die zwei bis vier häufigsten reichen.`);

  if (a.ziel && !/termin|gesprach|ruckruf|verabred|treffen|vorfuhr|demo/.test(falten(a.ziel))) hinweise.push("Das Ziel nennt keinen greifbaren nächsten Schritt (in der Regel einen Termin).");

  if (a.mailbox) {
    const w = woerterZahl(a.mailbox);
    if (w > ANRUF.mailboxWoerterMax) maengel.push(`Mailbox-Text zu lang: ${w} Wörter, höchstens ${ANRUF.mailboxWoerterMax} (gut 20 Sekunden gesprochen).`);
    if (w < ANRUF.mailboxWoerterMin) hinweise.push(`Mailbox-Text sehr kurz: ${w} Wörter; Name, Anlass und Rückrufwunsch gehören hinein.`);
  }

  // Stichpunkte statt Fliesstext.
  const zuLang = [
    woerterZahl(a.einstieg) > ANRUF.einstiegWoerterMax ? "Einstieg" : null,
    a.fragen.some((x) => woerterZahl(x) > ANRUF.punktWoerterMax) ? "Fragen" : null,
    a.einwaende.some((e) => woerterZahl(e.antwort) > ANRUF.punktWoerterMax) ? "Antworten auf Einwände" : null,
    woerterZahl(a.ziel) > ANRUF.punktWoerterMax ? "Ziel" : null,
  ].filter(Boolean);
  if (zuLang.length) maengel.push(`Stichpunkte statt Fließtext: kürzen bei ${zuLang.join(", ")} (Einstieg höchstens ${ANRUF.einstiegWoerterMax}, sonst ${ANRUF.punktWoerterMax} Wörter je Punkt).`);
  if (woerter > ANRUF.gesamtWoerterMax) maengel.push(`Zu lang: ${woerter} Wörter, höchstens ${ANRUF.gesamtWoerterMax}. Ein Leitfaden wird am Telefon überflogen, nicht gelesen.`);

  const genutzt = aufhaenger.filter((x) => enthaelt(f, x.schluessel));
  const mindestens = Math.min(o.minFakten ?? 1, aufhaenger.length);
  if (genutzt.length < mindestens) maengel.push(`Nutzt ${genutzt.length} von mindestens ${mindestens} Fakten aus der Vorbereitung; mindestens ein Anlass gehört in Einstieg oder Fragen.`);

  const unbelegt = unbelegteZahlen(text, [...aufhaenger.map((x) => x.fakt), ...(o.belege ?? []), ...(o.verlauf?.zeilen ?? [])]);
  if (unbelegt.length) hinweise.push(`Zahlen, die nicht in der Vorbereitung stehen: ${unbelegt.slice(0, 6).join(", ")}. Nur behalten, wenn sie vom Nutzer stammen; nichts erfinden.`);

  grundMaengel(text, maengel, hinweise, FLOSKELN_NICHT_AM_TELEFON);

  return { bestanden: maengel.length === 0, woerter, genutzteAufhaenger: genutzt.map((x) => x.fakt), maengel, hinweise, anruf: a, text };
}

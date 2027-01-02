// Chronologischer Abdruck (CD) des Registerportals → dieselben Felder wie der
// strukturierte Registerinhalt (si-parser.ts). Fallback, wenn das Portal fuer
// ein Blatt keinen SI liefert (docs/PLAN_STAMMDATEN_DELTA.md S9, 2026-10-12).
//
// Der CD ist eine Text-PDF (iTextSharp), keine gescannte Seite. Sie zeigt die
// Registertabelle mit sechs (HRA) oder sieben (HRB) Spalten; jede Eintragung ist
// eine Zeile mit laufender Nummer, und jede Eintragung nennt nur die Felder, die
// sich geaendert haben. Der aktuelle Stand ist also je Feld der Wert aus der
// juengsten Eintragung, die das Feld fuehrt.
//
// Deterministisch, ohne Modell: Spalten ueber die Kopfzeile und die linken
// Kanten der Inhalte, Abschnitte ueber die Marken a)/b)/c), Personen ueber das
// feste Muster "Nachname, Vorname, Ort, *TT.MM.JJJJ". Was sich so nicht lesen
// laesst, bleibt leer — lieber keine Daten als falsche.
//
// Seit 2027-01-02 sagt der Leser ausserdem, ob er ALLES zuordnen konnte (`vollstaendig`). Anlass: Eine
// umbrochene Personenzeile fiel weg, und AVA hielt die Person fuer ausgeschieden. Ein Abdruck mit
// Luecken darf deshalb nie eine vorhandene Personenliste ersetzen (Gateway, register-abgleich.ts).

import type { SiGeschaeftsfuehrer, StrukturierterInhalt } from "./si-parser";

/** Ein Textstueck der PDF mit seiner Position (Punkt, Ursprung oben links). */
export type CdText = { x: number; y: number; s: string };
export type CdSeite = { breite: number; hoehe: number; texte: CdText[] };

/** So viele Seiten liest cd-text.ts hoechstens; ein Abdruck an dieser Grenze gilt als unvollstaendig. */
export const CD_MAX_SEITEN = 60;

export type Spalte = "nummer" | "firma" | "kapital" | "vertretung" | "prokura" | "rechtsform" | "tag" | "sonstiges";
type Abschnitt = "a" | "b" | "c" | "-";

/** Eine Eintragung: je Spalte und Abschnitt die Zeilen in Lesereihenfolge. */
export type CdEintrag = {
  nummer: number;
  zellen: Partial<Record<Spalte, Partial<Record<Abschnitt, string[]>>>>;
};

const SPALTEN_KOPF: Array<[Spalte, RegExp]> = [
  ["nummer", /^Num-?$|^Nummer/],
  ["firma", /^(a\)\s*)?Firma$/],
  ["kapital", /Grund- oder|Stammkapital|Grundkapital|Kapital/],
  ["vertretung", /Vertretung/],
  ["prokura", /^Prokura/],
  ["rechtsform", /Rechtsform/],
  ["tag", /Tag der Ein/],
];

/**
 * Kopfzeile der Tabelle: die Zeile mit "Firma". Die Portale setzen den Kopf
 * verschieden: "a) Firma" als ein Textstueck (NRW, Niedersachsen) oder "a)" und
 * "Firma" getrennt, mit Silbentrennung ("Num- mer der Ein- tragung", Berlin).
 */
export function kopfZeile(seite: CdSeite): { y: number; x: number } | null {
  const firma = seite.texte.find((t) => /^(a\)\s*)?Firma$/.test(t.s.trim()) && t.y < seite.hoehe * 0.3);
  if (!firma) return null;
  // Linke Kante der Nummernspalte: kleinstes x in der Kopfzone.
  const zone = seite.texte.filter((t) => t.y >= firma.y - 4 && t.y <= firma.y + 70 && t.x < firma.x);
  const x = zone.length ? Math.min(...zone.map((t) => t.x)) : Math.max(0, firma.x - 40);
  return { y: firma.y, x };
}

/** Sieht der Text nach einem Registerabdruck aus? */
export function istCdSeite(seite: CdSeite): boolean {
  const kopf = seite.texte.filter((t) => t.y < seite.hoehe * 0.2).map((t) => t.s).join(" ");
  return /Handelsregister|Genossenschaftsregister|Partnerschaftsregister|Vereinsregister/.test(kopf) && /Nummer der Firma|Abdruck|Abruf vom/.test(kopf);
}

/**
 * Spaltengrenzen: linke Kante je Spalte, aus der Kopfzeile dieser Seite und den
 * Inhalten ALLER Seiten (eine Folgeseite mit drei Textstuecken hat zu wenig
 * Inhalt, um die zentrierten Ueberschriften zu korrigieren).
 */
export function spaltenErkennen(seite: CdSeite, alle: CdSeite[] = [seite]): Array<{ spalte: Spalte; x: number }> {
  const kopf = kopfZeile(seite);
  if (!kopf) return [];
  const kopfzeile = seite.texte.filter((t) => Math.abs(t.y - kopf.y) <= 3 || (t.y > kopf.y && t.y <= kopf.y + 70 && t.x < kopf.x + 30)).sort((a, b) => a.x - b.x);
  const koepfe: Array<{ spalte: Spalte; x: number }> = [{ spalte: "nummer", x: kopf.x }];
  let marke: number | null = null;
  for (const k of kopfzeile) {
    const text = k.s.trim();
    if (/^[abc]\)$/.test(text)) {
      marke = k.x;
      continue;
    }
    const treffer = SPALTEN_KOPF.find(([, re]) => re.test(text));
    if (treffer && !koepfe.some((x) => x.spalte === treffer[0])) koepfe.push({ spalte: treffer[0], x: marke != null && k.x - marke < 30 ? marke : k.x });
    marke = null;
  }
  if (koepfe.length < 3) return [];
  // Zentrierte Ueberschriften (Prokura, Kapital) stehen rechts von der linken
  // Kante ihres Inhalts: die Kante ist die kleinste Inhalts-x zwischen der
  // vorigen Spalte und der Ueberschrift, wenn sie mindestens zweimal vorkommt.
  // Nur echter Inhalt zaehlt als Kante: nicht die Spaltennummern-Zeile ("1 2 3 …",
  // auf jeder Seite, Befund Hamburg HRA 121775) und keine reinen Ziffern.
  const inhalt = alle.flatMap((s) => {
    const n = kopfZeile(s);
    return n ? s.texte.filter((t) => t.y > n.y + 80 && !/^\d{1,3}$/.test(t.s.trim())) : [];
  });
  const zaehl = new Map<number, number>();
  for (const t of inhalt) zaehl.set(t.x, (zaehl.get(t.x) ?? 0) + 1);
  return koepfe.map((k, i) => {
    const links = i === 0 ? -1 : koepfe[i - 1]!.x + 20;
    const kandidaten = [...zaehl.entries()].filter(([x, n]) => n >= 2 && x > links && x <= k.x + 2).map(([x]) => x);
    return { spalte: k.spalte, x: kandidaten.length ? Math.min(...kandidaten) : k.x };
  });
}

function spalteFuer(grenzen: Array<{ spalte: Spalte; x: number }>, x: number): Spalte {
  let s: Spalte = "sonstiges";
  for (const g of grenzen) if (x + 8 >= g.x) s = g.spalte;
  return s;
}

/** Zeilen einer Textmenge: gleiche Hoehe (±3 Punkt), nach x verbunden. */
function zeilen(texte: CdText[]): Array<{ y: number; s: string }> {
  const sortiert = [...texte].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Array<{ y: number; s: string; teile: CdText[] }> = [];
  for (const t of sortiert) {
    const z = out[out.length - 1];
    if (z && Math.abs(z.y - t.y) <= 3) z.teile.push(t);
    else out.push({ y: t.y, s: "", teile: [t] });
  }
  return out.map((z) => ({ y: z.y, s: z.teile.sort((a, b) => a.x - b.x).map((t) => t.s.trim()).filter(Boolean).join(" ") }));
}

/**
 * Alle Seiten zu Eintragungen zusammenfassen. Eine Eintragung beginnt mit ihrer
 * Nummer in der ersten Spalte; Text vor der ersten Nummer einer Folgeseite
 * gehoert zur letzten Eintragung der Seite davor.
 */
export function eintraegeBilden(seiten: CdSeite[]): CdEintrag[] {
  const eintraege: CdEintrag[] = [];
  let aktuell: CdEintrag | null = null;
  seiten.forEach((seite, seitenIndex) => {
    const grenzen = spaltenErkennen(seite, seiten);
    if (grenzen.length === 0) return;
    // Zeilen ueber Seiten hinweg in Lesereihenfolge halten: y um die Seitenhoehe versetzen.
    const versatz = seitenIndex * (seite.hoehe + 100);
    const kopfY = kopfZeile(seite)!.y;
    // Zeile mit den Spaltennummern (1 2 3 …) direkt unter dem Kopf ueberspringen.
    const inhalt = seite.texte.filter((t) => t.y > kopfY + 40 && t.y < seite.hoehe - 20);
    const zeilenAlle = zeilen(inhalt);
    const nummernZeile = zeilenAlle.find((z) => /^(\d\s+){2,}\d$/.test(z.s.trim()));
    const ab = nummernZeile ? nummernZeile.y + 1 : kopfY + 10;
    const rest = inhalt.filter((t) => t.y > ab);
    const nummern = rest
      .filter((t) => spalteFuer(grenzen, t.x) === "nummer" && /^\d{1,4}$/.test(t.s.trim()))
      .map((t) => ({ y: t.y, n: Number(t.s.trim()) }))
      .sort((a, b) => a.y - b.y);
    const bloecke: Array<{ eintrag: CdEintrag; von: number; bis: number }> = [];
    for (let i = 0; i < nummern.length; i++) {
      const e: CdEintrag = { nummer: nummern[i]!.n, zellen: {} };
      eintraege.push(e);
      bloecke.push({ eintrag: e, von: nummern[i]!.y - 4, bis: nummern[i + 1] ? nummern[i + 1]!.y - 4 : Infinity });
    }
    for (const t of rest) {
      if (spalteFuer(grenzen, t.x) === "nummer") continue;
      const b = bloecke.find((x) => t.y >= x.von && t.y < x.bis);
      const ziel = b ? b.eintrag : aktuell;
      if (!ziel) continue;
      const sp = spalteFuer(grenzen, t.x);
      const zelle = (ziel.zellen[sp] ??= {});
      ((zelle as Record<string, CdText[]>)["__roh"] ??= []).push({ ...t, y: t.y + versatz });
    }
    if (bloecke.length) aktuell = bloecke[bloecke.length - 1]!.eintrag;
  });
  // Rohtexte je Zelle in Zeilen und Abschnitte zerlegen.
  for (const e of eintraege) {
    for (const sp of Object.keys(e.zellen) as Spalte[]) {
      const zelle = e.zellen[sp] as Record<string, unknown>;
      const roh = (zelle["__roh"] as CdText[] | undefined) ?? [];
      delete zelle["__roh"];
      const bestehend = e.zellen[sp] as Partial<Record<Abschnitt, string[]>>;
      let abschnitt: Abschnitt = "-";
      for (const z of zeilen(roh)) {
        if (/^Seite \d+ von \d+$/.test(z.s.trim())) continue;
        const m = /^([abc])\)\s*(.*)$/.exec(z.s);
        if (m) {
          abschnitt = m[1] as Abschnitt;
          if (m[2]) (bestehend[abschnitt] ??= []).push(m[2]);
          else bestehend[abschnitt] ??= [];
          continue;
        }
        (bestehend[abschnitt] ??= []).push(z.s);
      }
    }
  }
  // Silbentrennung am Zeilenende (Berlin: "Mö-" + "beln", "Gesellschaft mit beschränkter" + "Haftung")
  // wieder zusammenfuegen, damit Regeln auf ganze Woerter treffen.
  for (const e of eintraege) {
    for (const sp of Object.keys(e.zellen) as Spalte[]) {
      const zelle = e.zellen[sp]!;
      for (const ab of Object.keys(zelle) as Abschnitt[]) zelle[ab] = glaetten(zelle[ab] ?? []);
    }
  }
  return eintraege.sort((a, b) => a.nummer - b.nummer);
}

/** Zeilen mit Trennstrich am Ende mit der Folgezeile verbinden (nur wenn die klein weitergeht). */
export function glaetten(zeilen: string[]): string[] {
  const out: string[] = [];
  for (const z of zeilen) {
    const vorige = out[out.length - 1];
    if (vorige && /[a-zäöüß]-$/.test(vorige) && /^[a-zäöüß]/.test(z)) out[out.length - 1] = vorige.slice(0, -1) + z;
    else out.push(z);
  }
  return out;
}

// ---- Personen und Ueberschriften einer Spalte ------------------------------------------------
//
// Zwei Schreibweisen der Portale:
//   "Nachname, Vorname, Ort, *TT.MM.JJJJ"           (NRW, Niedersachsen, …)
//   "1. Nachname, Vorname, *TT.MM.JJJJ," + "Ort"     (Berlin: Ort in der Folgezeile)
// Die Spalte ist schmal: Name, Ort und Ueberschrift brechen an jeder Stelle um. Fester Halt ist das
// Geburtsdatum: Zu jedem gehoert genau eine Person, und deren Zeilen stehen davor.

/** Was eine Ueberschrift ueber die Personen darunter sagt. */
export type CdModus = "bestellt" | "rolle" | "aenderung" | "ab";

export type CdPosten =
  | { art: "kopf"; modus: CdModus }
  | { art: "person"; nachname: string; vorname: string; geb: string; ort: string }
  /** Name ohne Geburtsdatum; nur in einem Abgang von Bedeutung ("1. Wainstejn, Zachi"). */
  | { art: "name"; nachname: string; vorname: string };

const GEB_RE = /(?:\*\s*|\bgeb(?:oren)?\.?\s*(?:am\s*)?)(\d{2})\.\s?(\d{2})\.\s?(\d{4})/i;
/** Zeile, die mitten im Geburtsdatum umbricht ("Hannover, *01.02." + "1970"). */
const GEB_OFFEN_RE = /\*\s*(?:\d{1,2}(?:\.(?:\d{1,2}(?:\.\d{0,3})?)?)?)?$/;
/** "nicht mehr einzelvertretungsberechtigt" ist eine Aenderung der Befugnis, kein Abgang. */
const NICHT_MEHR = "nicht mehr(?!\\s+(?:einzel|allein|gesamt|gemeinsam|befugt|befreit|berechtigt|vertretungs|von\\b|mit\\b))";
const ABGANG_RE = new RegExp(`^(ausgeschieden|${NICHT_MEHR}|abberufen|gel[öo]scht|gestrichen|erloschen|verstorben|prokura erloschen|die bestellung .* beendet)`, "i");
/** In einer Ueberschrift mit Doppelpunkt zaehlt das Wort an jeder Stelle ("Als Geschaeftsfuehrer ausgeschieden:", "Prokura ist erloschen:"). */
const ABGANG_KOPF_RE = new RegExp(`ausgeschieden|${NICHT_MEHR}|abberufen|gel[öo]scht|gestrichen|erloschen|verstorben|beendet|niedergelegt|widerrufen|entfallen`, "i");
/** Aenderung an einer schon eingetragenen Person. */
const AENDERUNG_RE = /(ge[äa]ndert|berichtigt)[,;\s]+(nun|nunmehr|jetzt)\b|^nun(mehr)?\b|^nach (der )?(erteilung|[äa]nderung|berichtigung)|vertretungsbefugnis ge[äa]ndert|personendaten|namens[äa]nderung|^name\b|wohnort|wohnsitz|^ge[äa]ndert|^berichtigt/i;
const BESTELLT_RE = /^(bestellt|neu bestellt|eingetreten|erteilt|einzelprokura|gesamtprokura|prokura)/i;
/** Rollenueberschrift ("Geschaeftsfuehrer:", "Kommanditist:"): beginnt einen neuen Zugangsblock (Berlin: nach "Nicht mehr …:" folgt "Geschaeftsfuehrer:" fuer die Neue). */
const ROLLE_RE = /^(gesch[äa]ftsf[üu]hr|vorstand|pers[öo]nlich haftend|inhaber|liquidator|abwickler|direktor|prokurist|kommanditist|partner|vertretungsberechtigt|mitglied|stellvertret)/i;
/** Woerter aus Vertretungsregelungen und Ueberschriften: Solcher Text ist nie Teil eines Namens oder Orts. */
const KEIN_NAME_RE = /vertret|befugnis|befreit|befugt|beschr[äa]nk|rechtsgesch|abzuschl|gemeinsam|prokur|gesch[äa]ftsf|gesellschaft|einzeln|einzelvertr|namen der|eigenen namen|\bdritten?\b|berechtig|erm[äa]chtig|erteilt|jeweils|liquidat|abwickl|vorstand|aufsichtsrat|zweigniederl|haftend|bestellt|ausgeschied|ge[äa]ndert|berichtigt|amtsgericht|nicht mehr|erloschen|ver[äa]u[ßs]ern|belasten|grundst[üu]ck/i;
/** Kuerzel einer Rechtsform: Die Zeile nennt eine Firma, keine Person. */
const FIRMENKUERZEL_RE = /\b(GmbH|mbH|AG|KG|SE|UG|OHG|eG|KGaA)\b/;
const keinName = (x: string) => KEIN_NAME_RE.test(x) || FIRMENKUERZEL_RE.test(x);
/** Zeile, die nur aus Namenszusaetzen besteht und zur naechsten gehoert ("von und zu"). */
const ZUSATZ_RE = /^(?:\d+\.\s*)?(?:(?:von|vom|van|de|del|della|di|da|zu|zur|zum|und|der|den|dem|ten|ter|freiherr|freifrau|freiin|graf|gr[äa]fin|prinz|prinzessin|dr\.?|prof\.?|dipl\.?-?\s?\w*\.?)\s*)+$/i;

const ohneNummer = (s: string) => s.replace(/^\d{1,3}\.\s*/, "").trim();
const teileVon = (s: string) => ohneNummer(s).split(",").map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);

/** Kann diese Zeile Teil eines Namens oder Orts sein? */
function istNamensteil(zeile: string): boolean {
  const z = ohneNummer(zeile);
  return z.length > 0 && z.length <= 90 && /^\p{L}[\p{L}\p{M}\s.,'’`´()/-]*$/u.test(z) && !keinName(z);
}

/** Nachname, Vorname (und Ort) aus den Kommateilen vor dem Geburtsdatum; null, wenn es keine Person ist. */
function personAus(teile: string[]): { nachname: string; vorname: string; ort: string } | null {
  const t = [...teile];
  // "Beispiel, geb. Muster, Erika, Koeln": der Geburtsname steht zwischen Nach- und Vorname.
  if (t.length >= 3 && /^geb(\.|oren)/i.test(t[1]!)) t.splice(1, 1);
  if (t.length < 2) return null;
  const [nachname, vorname, ...ort] = t;
  const nameOk = (x: string) => x.length <= 120 && /^\p{L}[\p{L}\p{M}\s.'’`´()/-]*$/u.test(x) && !keinName(x);
  return nameOk(nachname!) && nameOk(vorname!) ? { nachname: nachname!, vorname: vorname!, ort: ort.join(", ") } : null;
}

/** Modus einer Ueberschrift; `mitDoppelpunkt` erlaubt das Abgangswort an jeder Stelle. null = keine Ueberschrift. */
function kopfModus(text: string, mitDoppelpunkt: boolean): CdModus | null {
  const k = text.trim();
  // "Name geaendert …, nun" vor dem Abgang pruefen: "nicht mehr Muster, nun Beispiel" nennt dieselbe Person.
  if (AENDERUNG_RE.test(k) && !ABGANG_RE.test(k)) return "aenderung";
  if (ABGANG_RE.test(k) || (mitDoppelpunkt && ABGANG_KOPF_RE.test(k))) return "ab";
  if (BESTELLT_RE.test(k)) return "bestellt";
  return mitDoppelpunkt && ROLLE_RE.test(k) ? "rolle" : null;
}

type Stueck = { kopf: string; doppelpunkt: boolean } | { text: string };

/** Zeilen in Ueberschriften und Text zerlegen; umbrochene Ueberschriften werden zusammengesetzt. */
function stueckeVon(zeilen: string[]): Stueck[] {
  // 1. "Geschaeftsfuehrer: Muster, Max, …" und "Ausgeschieden: Geschaeftsfuehrer: …" in einer Zeile trennen.
  const ganz: string[] = [];
  for (const z of zeilen) {
    const vorige = ganz[ganz.length - 1];
    if (vorige !== undefined && GEB_OFFEN_RE.test(vorige) && /^[\d.]/.test(z)) ganz[ganz.length - 1] = vorige + z;
    else ganz.push(z);
  }
  const roh: Stueck[] = [];
  for (const z of ganz) {
    let rest = z.trim();
    for (let i = 0; i < 4 && rest; i++) {
      const m = /^([^:*]{2,240}):\s*(.*)$/.exec(rest);
      if (!m || !(m[2] === "" || GEB_RE.test(m[2]!) || kopfModus(m[1]!, true))) break;
      roh.push({ kopf: m[1]!.trim(), doppelpunkt: true });
      rest = m[2]!.trim();
    }
    if (rest) roh.push({ text: rest });
  }
  // 2. "Nicht mehr" + "Geschaeftsfuehrer:" gehoert zusammen; zwischen Anfang und Doppelpunkt steht nie eine Person.
  const out: Stueck[] = [];
  for (let i = 0; i < roh.length; i++) {
    const s = roh[i]!;
    if (!("text" in s) || GEB_RE.test(s.text) || !kopfModus(s.text, false)) {
      out.push(s);
      continue;
    }
    let verbunden: string | null = null;
    let bis = i;
    const teile = [s.text];
    for (let j = i + 1; j < roh.length && j <= i + 6; j++) {
      const n = roh[j]!;
      if ("kopf" in n) {
        verbunden = [...teile, n.kopf].join(" ");
        bis = j;
        break;
      }
      if (GEB_RE.test(n.text) || (istNamensteil(n.text) && teileVon(n.text).length === 2) || kopfModus(n.text, false)) break;
      teile.push(n.text);
    }
    out.push({ kopf: verbunden ?? s.text, doppelpunkt: verbunden !== null });
    i = verbunden !== null ? bis : i;
  }
  return out;
}

/**
 * Zeilen EINER Spalte und EINES Abschnitts → Ueberschriften und Personen in Lesereihenfolge.
 * `unklar` zaehlt Geburtsdaten, zu denen sich kein Name sicher zuordnen liess: Dann ist die Liste
 * unvollstaendig.
 */
export function personenPosten(zeilen: string[]): { posten: CdPosten[]; unklar: number } {
  const posten: CdPosten[] = [];
  let unklar = 0;
  /** Zeilen seit der letzten Ueberschrift oder Person, die zur naechsten Person gehoeren koennen. */
  let puffer: string[] = [];
  /** Zuletzt gelesene Person, deren Ort noch fehlt (Berlin: er steht in der naechsten Zeile). */
  let ohneOrt: Extract<CdPosten, { art: "person" }> | null = null;
  /** Schreibweise "Ort nach dem Geburtsdatum" (Berlin): Zwei Angaben davor sind dann vollstaendig. */
  let ortDanach = false;
  let letzterModus: CdModus | null = null;
  let inhaltSeitKopf = true;

  const pufferLeeren = () => {
    // Namen ohne Geburtsdatum (Abgang): "Wainstejn, Zachi", auch umbrochen "Wainstejn," + "Zachi".
    for (let i = 0; i < puffer.length; i++) {
      let z = puffer[i]!;
      if (!istNamensteil(z)) continue;
      if (/,\s*$/.test(z) && puffer[i + 1] && istNamensteil(puffer[i + 1]!)) z = `${z} ${puffer[++i]}`;
      const t = teileVon(z);
      const p = t.length === 2 || t.length === 3 ? personAus(t) : null;
      if (p) posten.push({ art: "name", nachname: p.nachname, vorname: p.vorname });
    }
    puffer = [];
  };

  for (const s of stueckeVon(zeilen)) {
    if ("kopf" in s) {
      pufferLeeren();
      ohneOrt = null;
      // Jede Zeile mit Doppelpunkt grenzt ab; einen Modus hat nur eine bekannte Ueberschrift.
      const modus = kopfModus(s.kopf, s.doppelpunkt);
      if (!modus) continue;
      // "Ausgeschieden:" + "Geschaeftsfuehrer:" direkt hintereinander: die Rolle fuehrt die Handlung fort.
      if (modus === "rolle" && !inhaltSeitKopf && letzterModus !== null && letzterModus !== "rolle") continue;
      posten.push({ art: "kopf", modus });
      letzterModus = modus;
      inhaltSeitKopf = false;
      continue;
    }
    inhaltSeitKopf = true;
    let rest = s.text;
    for (let m = GEB_RE.exec(rest); m; m = GEB_RE.exec(rest)) {
      // Mehrere Personen in einer Zeile trennt ein Semikolon; eine Vertretungsregelung davor auch.
      let vor = rest.slice(0, m.index).replace(/^.*;/, "");
      // Zeilen darueber dazunehmen, solange der Name noch nicht vollstaendig ist oder die Zeile erkennbar weitergeht.
      for (let k = 0; k < 5 && puffer.length > 0 && !/^\d{1,3}\.\s/.test(vor); k++) {
        const oben = puffer[puffer.length - 1]!;
        const nurNummer = /^\d{1,3}\.$/.test(oben.trim());
        if (!nurNummer && !istNamensteil(oben)) break;
        const trennstrich = /\p{L}-$/u.test(oben);
        const gehtWeiter = /,\s*$/.test(oben) || trennstrich || ZUSATZ_RE.test(oben);
        if (!nurNummer && !gehtWeiter && teileVon(vor).length >= (ortDanach ? 2 : 3)) break;
        puffer.pop();
        vor = trennstrich ? `${oben}${vor}` : `${oben} ${vor}`;
        if (nurNummer) break;
      }
      // Endet die Zeile darueber mit Komma und passt trotzdem nicht, fehlt ein Teil des Namens.
      const oben = puffer[puffer.length - 1];
      const abgeschnitten = oben !== undefined && /,\s*$/.test(oben) && !keinName(oben) && teileVon(vor).length < 3 && !/^\d{1,3}\.\s/.test(vor);
      const p = abgeschnitten ? null : personAus(teileVon(vor));
      pufferLeeren();
      let danach = rest.slice(m.index + m[0].length).replace(/^[\s,;]+/, "");
      ohneOrt = null;
      if (!p) unklar++;
      else {
        const person: Extract<CdPosten, { art: "person" }> = { art: "person", nachname: p.nachname, vorname: p.vorname, geb: `${m[1]}.${m[2]}.${m[3]}`, ort: p.ort };
        posten.push(person);
        ortDanach = !p.ort;
        if (!p.ort) {
          const ort = /^[^,;:*]*/.exec(danach)![0].trim();
          // Folgt in derselben Zeile noch eine Person, ist es nur mit Semikolon der Ort dieser Person.
          if (ort && istNamensteil(ort) && (!GEB_RE.test(danach) || danach.startsWith(`${ort};`))) {
            person.ort = ort;
            danach = danach.slice(ort.length).replace(/^[\s,;]+/, "");
          } else if (!danach) ohneOrt = person;
        }
      }
      rest = danach;
    }
    if (!rest.trim()) continue;
    // Berlin: Ort in der Folgezeile (ohne Komma).
    if (ohneOrt && rest === s.text && istNamensteil(rest) && !rest.includes(",")) {
      ohneOrt.ort = `${ohneOrt.ort} ${rest.trim()}`.trim();
      // "Frankfurt am" + "Main": der Ort geht weiter.
      if (!/(\b(am|an|der|dem|im|in|bei|ob|vor|auf|a\.)|[-/])$/i.test(ohneOrt.ort)) ohneOrt = null;
      continue;
    }
    ohneOrt = null;
    // Der Rest hinter einem Geburtsdatum ist eine Vertretungsregelung, kein Anfang eines Namens.
    if (rest === s.text || istNamensteil(rest)) puffer.push(rest);
  }
  pufferLeeren();
  return { posten, unklar };
}

/** Geburtsdaten in einem Text zaehlen. */
const gebZahl = (text: string) => [...text.matchAll(new RegExp(GEB_RE, "g"))].length;

/** Namensteile ohne Akzente, ß und Umschrift: "Günter", "Guenter" und "Gunter" sind derselbe Teil. */
const faltenTeile = (s: string): string[] =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean)
    .map((w) => w.replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u"));
const falten = (s: string) => faltenTeile(s).join(" ");

/**
 * Steht diese Person schon in der Liste, nur anders geschrieben? Gleiches Geburtsdatum und
 * gleicher Vorname (neuer Nachname nach Heirat) oder gleicher Nachname mit einem Vornamen als Teil des
 * anderen ("Hans" und "Hans Peter"). Zwillinge (gleicher Nachname, andere Vornamen) bleiben zwei
 * Personen. Liefert den Schluessel nur, wenn genau eine Person passt.
 */
export function andereSchreibweise<P extends { nachname: string; vorname: string; geb: string }>(personen: Iterable<[string, P]>, p: { nachname: string; vorname: string; geb: string }): string | null {
  const v = faltenTeile(p.vorname);
  const n = falten(p.nachname);
  const teil = (a: string[], b: string[]) => a.length > 0 && a.every((x) => b.includes(x));
  const treffer: string[] = [];
  for (const [key, q] of personen) {
    if (q.geb !== p.geb) continue;
    const qv = faltenTeile(q.vorname);
    if (qv.join(" ") === v.join(" ") || (falten(q.nachname) === n && (teil(v, qv) || teil(qv, v)))) treffer.push(key);
  }
  return treffer.length === 1 ? treffer[0]! : null;
}

const RECHTSFORM_NAME_RE = /Gesellschaft mit beschränkter Haftung|Unternehmergesellschaft \(haftungsbeschränkt\)|Kommanditgesellschaft auf Aktien|Kommanditgesellschaft|Aktiengesellschaft|Offene Handelsgesellschaft|Europäische (Aktien)?[Gg]esellschaft( \(SE\))?|Societas Europaea|[Ee]ingetragene Genossenschaft|Partnerschaftsgesellschaft( mit beschränkter Berufshaftung)?|Partnerschaft|Einzelkauf(mann|frau)|[Ee]ingetragener? Kauf(mann|frau)|Versicherungsverein auf Gegenseitigkeit|Stiftung|Verein/;
const LEGAL_FORM_RE = /gesellschaft mit beschr|gmbh|aktiengesellschaft|kommanditgesellschaft|offene handelsgesellschaft|unternehmergesellschaft|einzelkauf|eingetragene? (kauf|genossenschaft)|partnerschaft|societas europaea|\bSE\b|\bAG\b|\bKG\b|\bOHG\b|\be\.K\.|\bUG\b|stiftung|verein|limited|ltd\.?|s\.?à\.?r\.?l|b\.?v\.?|n\.?v\.?|anstalt|k[öo]rperschaft/i;

/**
 * Kann diese Zeile eine Rechtsform sein? Ausgeschlossen sind Saetze aus Bekanntmachungen und
 * Firmennamen, die nur ein Kuerzel enthalten. Im Bestand standen sonst „ProApp Capital GmbH
 * mit Sitz in“, „Durchführung der Verschmelzung mit der … GmbH und der“ oder
 * „Mietmesseservice GmbH in Braunschweig (HRB 3347)“ als Rechtsform (2026-11-24).
 */
function istRechtsformZeile(zeile: string): boolean {
  const x = zeile.replace(/\s+/g, " ").trim();
  if (x.length > 80) return false;
  if (/mit Sitz|Amtsgericht|Verschmelz|beschlossen|Gewinnverwend|Rechtsträger|Jahresabschluss|Übernahme|Schiedsvereinbarung|\bder Firma\b|\bvom \d|\d{2}\.\d{2}\.\d{4}|HR[AB]\s*\d|["„“]/i.test(x)) return false;
  const langform = /gesellschaft|kaufmann|kauffrau|kaufmännisch|genossenschaft|verein|stiftung|partnerschaft|anstalt|körperschaft|einzelunternehm|rechtsform/i.test(x);
  // Nur ein Kuerzel (GmbH, KG …) neben weiteren Woertern: das ist ein Firmenname.
  return langform || x.split(" ").length <= 3;
}

function isoDatum(d: string | undefined): string | null {
  const m = d ? /(\d{2})\.(\d{2})\.(\d{4})/.exec(d) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

function betrag(s: string): number | null {
  const m = /(\d{1,3}(?:\.\d{3})*(?:,\d+)?|\d+(?:,\d+)?)\s*(EUR|€|DEM|DM)?/.exec(s);
  if (!m) return null;
  const n = Number(m[1]!.replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(n)) return null;
  // DM-Betraege (alte Blaetter) nicht als Euro ausgeben.
  if (m[2] && /DEM|DM/.test(m[2])) return null;
  return n;
}

const kappe = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** Juengste Eintragung mit Inhalt in Spalte/Abschnitt. */
function letzte(eintraege: CdEintrag[], sp: Spalte, ab: Abschnitt): string[] | null {
  for (let i = eintraege.length - 1; i >= 0; i--) {
    const z = eintraege[i]!.zellen[sp]?.[ab];
    if (z && z.length) return z;
  }
  return null;
}

/** Hinweise in der ersten Eintragung, dass das Blatt aelter ist als sein erster Eintrag. */
const FORTFUEHRUNG_RE = /umgeschrieben|Tag der ersten\s+Eintragung|Sitzverlegung|Sitz(es)? .{0,40}verlegt|(bisher|fr[üu]her|vormals)\s*:?\s*(beim\s+)?Amtsgericht|bisherige[sn]? Registerblatt|Formwechsel|formwechselnd/i;
const VERTRAG_RE = /(Gesellschaftsvertrag|Satzung|Musterprotokoll|Gr[üu]ndungsurkunde|Errichtungserkl[äa]rung)\s*(vom|am)?\s*:?\s*(\d{2}\.\d{2}\.\d{4})/i;
const GRUENDUNG_MAX_TAGE = 730;

/**
 * Ist die erste Eintragung des Blatts nachweislich die Gruendung? Nur dann ist ihr Tag das
 * Bestelldatum der dort genannten Personen. Beleg: Vertrag oder Satzung hoechstens zwei Jahre
 * vor dem Tag der Eintragung und kein Hinweis auf Umschreibung, Sitzverlegung oder
 * Formwechsel. Ohne Beleg ist der Tag nur "spaetestens seit" (umgeschriebene oder verlegte
 * Blaetter beginnen mit dem Bestand, nicht mit der Bestellung).
 */
export function gruendungBelegt(eintraege: CdEintrag[]): boolean {
  const erste = eintraege[0];
  if (!erste || erste.nummer !== 1) return false;
  const tag = isoDatum(erste.zellen.tag?.a?.find((z) => /\d{2}\.\d{2}\.\d{4}/.test(z)));
  if (!tag) return false;
  const alles = Object.values(erste.zellen)
    .flatMap((zelle) => Object.values(zelle ?? {}))
    .flat()
    .join(" ")
    .replace(/\s+/g, " ");
  if (FORTFUEHRUNG_RE.test(alles)) return false;
  const vertrag = isoDatum(VERTRAG_RE.exec(alles)?.[3]);
  if (!vertrag) return false;
  const tage = (Date.parse(tag) - Date.parse(vertrag)) / 86_400_000;
  return Number.isFinite(tage) && tage >= 0 && tage <= GRUENDUNG_MAX_TAGE;
}

/** Spalte, in der eine Person steht: Vertretungsorgan, Prokura oder sonstige (z. B. Kommanditist). */
export type CdAmt = "organ" | "prokura" | "sonstige";

/**
 * Zeilen mit Personen, je Abschnitt (a, b, ohne Marke) getrennt: Eine Ueberschrift gilt nur in ihrem
 * Abschnitt. Sonst machte "Vertretungsregelung geaendert, nun:" in a) aus jeder Bestellung in b) eine
 * Aenderung.
 */
export function personenAbschnitte(e: CdEintrag): Array<{ amt: CdAmt; zeilen: string[] }> {
  const z = e.zellen;
  const teile: Array<[CdAmt, string[] | undefined]> = [
    ["organ", z.vertretung?.a], ["organ", z.vertretung?.b], ["organ", z.vertretung?.c], ["organ", z.vertretung?.["-"]],
    ["prokura", z.prokura?.["-"]], ["prokura", z.prokura?.a], ["prokura", z.prokura?.b], ["prokura", z.prokura?.c],
    ["sonstige", z.rechtsform?.c],
  ];
  return teile.filter((t): t is [CdAmt, string[]] => Array.isArray(t[1]) && t[1].length > 0).map(([amt, zeilen]) => ({ amt, zeilen }));
}

/** Tag der Eintragung (ISO). */
export function eintragungsTag(e: CdEintrag): string | null {
  return isoDatum([...(e.zellen.tag?.a ?? []), ...(e.zellen.tag?.["-"] ?? [])].find((z) => /\d{2}\.\d{2}\.\d{4}/.test(z)));
}

/**
 * Natuerliche Personen wie im SI (alle Beteiligungen: Organe, Prokuristen, Kommanditisten): alle
 * Eintragungen in Reihenfolge; eine Ueberschrift ("Ausgeschieden als …:", "Bestellt als …:",
 * "… geaendert, nun:") gilt fuer die Personen darunter.
 *
 * Bestelldaten (2026-12-12): Je Person merkt sich der Parser das Amt (Spalte) und die Eintragung, mit
 * der es begann. Daraus:
 *   bestelltAm          Tag dieser Eintragung, wenn sie die Bestellung belegt
 *   bestelltSpaetestens derselbe Tag als Untergrenze, wenn die Person schon in der ersten
 *                       Eintragung steht und die Gruendung nicht belegt ist, oder wenn sie zuerst
 *                       unter einer Aenderung genannt wird
 *   bestelltAmt         das Amt dazu. Wer aus der Prokura ins Organ bestellt wird, zaehlt ab
 *                       der Bestellung: ein Datum aus der Prokura wird nie zum Datum des Organs.
 *
 * `unklar` > 0 heisst: Irgendwo steht ein Geburtsdatum ohne lesbaren Namen, ein Name ohne
 * Geburtsdatum unter einer Bestellung oder ein Abgang, zu dem es keine Person gibt.
 */
function personenStand(eintraege: CdEintrag[]): { personen: SiGeschaeftsfuehrer[]; unklar: number } {
  type Zeile = { nachname: string; vorname: string; geb: string; ort: string; amt: CdAmt; seit: string | null; nurUntergrenze: boolean };
  const im = new Map<string, Zeile>();
  /** Jede je genannte Person: Ein zweiter Abgang derselben Person ist kein Widerspruch. */
  const gesehen = new Set<string>();
  const schluessel = (p: { nachname: string; vorname: string; geb: string }) => `${falten(p.nachname)}|${falten(p.vorname)}|${p.geb}`;
  const ohneGeb = (p: { nachname: string; vorname: string }) => `${falten(p.nachname)}|${falten(p.vorname)}|`;
  const belegt = gruendungBelegt(eintraege);
  const ersteNummer = eintraege[0]?.nummer;
  let unklar = 0;

  // Geburtsdaten in Spalten, in denen keine Person stehen kann: Die Spalten sind falsch erkannt.
  for (const e of eintraege) {
    for (const sp of ["firma", "kapital", "tag", "sonstiges"] as const) unklar += gebZahl(Object.values(e.zellen[sp] ?? {}).flat().join(" "));
  }

  for (const e of eintraege) {
    const tag = eintragungsTag(e);
    for (const { amt, zeilen } of personenAbschnitte(e)) {
      const gelesen = personenPosten(zeilen);
      unklar += gelesen.unklar;
      // Ohne Ueberschrift gilt eine Person als genannt im Amt (erste Eintragung, Berliner Schreibweise).
      let modus: CdModus = "rolle";
      for (const p of gelesen.posten) {
        if (p.art === "kopf") {
          // Eine Rollenangabe beendet nur einen Abgang; nach "… geaendert, nun:" gehoert sie zur Aenderung.
          if (!(p.modus === "rolle" && (modus === "aenderung" || modus === "bestellt"))) modus = p.modus;
          continue;
        }
        if (p.art === "name") {
          if (modus !== "ab") {
            unklar++;
            continue;
          }
          // Abgang ohne Geburtsdatum: alle gleichnamigen Personen dieses Amts.
          const treffer = [...im.entries()].filter(([k]) => k.startsWith(ohneGeb(p)));
          for (const [k, z] of treffer) if (z.amt === amt) im.delete(k);
          if (treffer.length === 0 && ![...gesehen].some((k) => k.startsWith(ohneGeb(p)))) unklar++;
          continue;
        }
        const key = schluessel(p);
        const anders = im.has(key) ? null : andereSchreibweise(im, p);
        if (modus === "ab") {
          const k = im.has(key) ? key : anders;
          // Ein Abgang trifft nur das Amt seiner Spalte: "Prokura erloschen" entfernt nicht die
          // Person, die inzwischen Geschaeftsfuehrerin ist.
          if (k !== null) {
            if (im.get(k)!.amt === amt) im.delete(k);
          } else if (!gesehen.has(key)) unklar++;
          gesehen.add(key);
          continue;
        }
        // Neuer Nachname oder ergaenzter Vorname: dieselbe Person, das Amt laeuft weiter.
        const bisher = im.get(key) ?? (anders !== null ? im.get(anders) : undefined);
        if (anders !== null) im.delete(anders);
        gesehen.add(key);
        // Neu genannt, oder aus der Prokura (oder einer sonstigen Stellung) ins Organ bestellt: das
        // Amt beginnt mit dieser Eintragung. Sonst bleibt der bisherige Beginn.
        const neuImAmt = !bisher || (amt === "organ" && bisher.amt !== "organ");
        im.set(key, {
          nachname: p.nachname, vorname: p.vorname, geb: p.geb, ort: p.ort || bisher?.ort || "",
          amt: neuImAmt ? amt : bisher.amt,
          seit: neuImAmt ? tag : bisher.seit,
          nurUntergrenze: neuImAmt ? (e.nummer === ersteNummer && !belegt) || (modus === "aenderung" && !bisher) : bisher.nurUntergrenze,
        });
      }
    }
  }
  const personen = [...im.values()].map((z): SiGeschaeftsfuehrer => ({
    bestelltAm: z.nurUntergrenze ? null : z.seit,
    bestelltSpaetestens: z.nurUntergrenze ? z.seit : null,
    bestelltAmt: z.amt,
    firstName: kappe(z.vorname, 200),
    lastName: kappe(z.nachname, 200),
    birthDay: isoDatum(z.geb),
    city: kappe(z.ort, 120) || null,
  }));
  return { personen, unklar };
}

/** Lueckenlose Nummern ab 1, und die letzte Eintragung traegt ihren Tag: Nur dann ist der Stand der juengste. */
function eintragungenVollstaendig(eintraege: CdEintrag[]): boolean {
  const nummern = new Set(eintraege.map((e) => e.nummer));
  const letzteNummer = Math.max(...nummern);
  for (let n = 1; n <= letzteNummer; n++) if (!nummern.has(n)) return false;
  return eintraege.filter((e) => e.nummer === letzteNummer).some((e) => eintragungsTag(e) !== null);
}

/** Eine Kapitalgesellschaft ohne eine einzige Person in der Leitung ist fast immer ein Lesefehler. */
function leitungPlausibel(personen: SiGeschaeftsfuehrer[], legalForm: string): boolean {
  return !/beschränkter Haftung|haftungsbeschränkt|Aktiengesellschaft|Europäische|Societas|Genossenschaft/i.test(legalForm) || personen.some((p) => p.bestelltAmt === "organ");
}

/** Rechtsformen mit ihrem Zusatz im Firmennamen (§ 4 GmbHG, § 4 AktG, § 19 HGB); die Reihenfolge zaehlt. */
const RECHTSFORM_IM_NAMEN: Array<[RegExp, string, RegExp]> = [
  [/\bKGaA\b|Kommanditgesellschaft auf Aktien/, "Kommanditgesellschaft auf Aktien", /auf Aktien/],
  [/\bKG\b|Kommanditgesellschaft/, "Kommanditgesellschaft", /^Kommanditgesellschaft$/],
  [/\b(OHG|oHG)\b|[Oo]ffene Handelsgesellschaft/, "Offene Handelsgesellschaft", /Handelsgesellschaft/],
  [/\bUG\b|Unternehmergesellschaft/, "Unternehmergesellschaft (haftungsbeschränkt)", /Unternehmergesellschaft/],
  [/\bg?GmbH\b|\bmbH\b|mit beschränkter Haftung/, "Gesellschaft mit beschränkter Haftung", /^Gesellschaft mit beschränkter Haftung$/],
  [/\bSE\b/, "Europäische Aktiengesellschaft (SE)", /Europäische|Societas/],
  [/\bAG\b|[Aa]ktiengesellschaft/, "Aktiengesellschaft", /^Aktiengesellschaft$/],
  [/\beG\b|[Ee]ingetragene Genossenschaft/, "eingetragene Genossenschaft", /Genossenschaft/],
];

/**
 * Rechtsform: die juengste a)-Zelle, die eine nennt (spaetere Eintraege tragen oft nur
 * Satzungsaenderungen). Der Firmenname muss seine Rechtsform tragen; widerspricht ihm der Text, ist
 * dort eine andere Firma gemeint ("Verschmelzung mit der … Gesellschaft mit beschraenkter Haftung",
 * 2027-01-02: aus einer AG wurde so eine GmbH).
 */
function rechtsformAus(eintraege: CdEintrag[], name: string): string {
  const imNamen = RECHTSFORM_IM_NAMEN.find(([re]) => re.test(name));
  for (let i = eintraege.length - 1; i >= 0; i--) {
    const zeilen = eintraege[i]!.zellen.rechtsform?.a ?? [];
    const text = zeilen.join(" ").replace(/\s+/g, " ");
    for (const m of text.matchAll(new RegExp(RECHTSFORM_NAME_RE, "g"))) {
      const form = m[0].replace(/\s+/g, " ").trim();
      if (!imNamen || imNamen[2].test(form)) return form;
    }
    if (imNamen) continue;
    const z = zeilen.find((x) => LEGAL_FORM_RE.test(x) && istRechtsformZeile(x) && !/^(Beginn|Gesellschaftsvertrag|Satzung|Musterprotokoll|Gr[üu]ndung|Errichtet|Die Gesellschafterversammlung)/i.test(x));
    if (z) return z.replace(/\s+/g, " ").trim();
  }
  return imNamen?.[1] ?? "";
}

/** Aktueller Stand aus den Eintragungen. null, wenn nicht einmal die Firma lesbar ist. */
export function zustandAus(eintraege: CdEintrag[], erwarteterName?: string): StrukturierterInhalt | null {
  if (eintraege.length === 0) return null;
  // Ankuendigungen ("Firma geaendert, nun:") gehoeren nicht zum Namen.
  const name = (letzte(eintraege, "firma", "a") ?? []).filter((z) => !/:\s*$/.test(z)).join(" ").replace(/\s+/g, " ").trim();
  if (!name) return null;
  if (erwarteterName && !namenPassen(name, erwarteterName)) return null;

  // Sitz und Geschaeftsanschrift aus firma b), je der juengste Wert. Der Sitz
  // steht vor "Geschaeftsanschrift:", die Anschrift dahinter (ggf. umgebrochen).
  let sitz = "";
  let anschrift = "";
  for (const e of eintraege) {
    const b = e.zellen.firma?.b ?? [];
    let inAnschrift = false;
    const teile: string[] = [];
    for (const z of b) {
      if (/^Gesch[äa]ftsanschrift\s*:/i.test(z)) {
        inAnschrift = true;
        const rest = z.replace(/^Gesch[äa]ftsanschrift\s*:\s*/i, "");
        if (rest) teile.push(rest);
        continue;
      }
      if (/^(Zweigniederlassung|Empfangsberechtigte|Niederlassung|Inl[äa]ndische)/i.test(z)) {
        inAnschrift = false;
        continue;
      }
      if (inAnschrift) teile.push(z);
      else if (!/\d{5}\s+\S/.test(z)) sitz = z;
    }
    if (teile.length) anschrift = teile.join(" ").replace(/\s+/g, " ").trim();
  }
  // Zusaetze zwischen Hausnummer und PLZ ("…, Souterrain Seitenfl. rechts, 14199 Berlin") ueberspringen.
  const adr = /^(?<strasse>.+?)\s+(?<nr>\d+[\w\-\/]*)\s*(?:,[^,]*?)*,\s*(?<plz>\d{5})\s+(?<ort>.+)$/.exec(anschrift);
  const plzOrt = !adr ? /(?<plz>\d{5})\s+(?<ort>[^,]+)$/.exec(anschrift) : null;

  const { personen, unklar } = personenStand(eintraege);

  const legalForm = rechtsformAus(eintraege, name);
  let jahr: number | null = null;
  for (const e of eintraege) {
    for (const z of [...(e.zellen.rechtsform?.a ?? []), ...(e.zellen.tag?.b ?? [])]) {
      const m = /(?:Beginn|Gesellschaftsvertrag vom|Satzung vom|Musterprotokoll vom|Gr[üu]ndung|errichtet am|Tag der ersten\s*Eintragung)\s*:?\s*(\d{2}\.\d{2}\.(\d{4}))/i.exec(z) ?? /Eintragung:\s*(\d{2}\.\d{2}\.(\d{4}))/.exec(z);
      if (m && jahr == null) jahr = Number(m[2]);
    }
  }
  if (jahr == null) {
    const erstesDatum = eintraege[0]!.zellen.tag?.a?.find((z) => /\d{2}\.\d{2}\.\d{4}/.test(z));
    const iso = isoDatum(erstesDatum);
    if (iso) jahr = Number(iso.slice(0, 4));
  }
  const letztesDatum = eintraege.map(eintragungsTag).reverse().find((t) => t !== null) ?? null;
  const kapitalZeile = (letzte(eintraege, "kapital", "-") ?? []).join(" ");
  const gegenstand = (letzte(eintraege, "firma", "c") ?? []).join(" ").replace(/\s+/g, " ").trim();

  return {
    name: kappe(name, 500),
    legalForm: kappe(legalForm, 200),
    street: kappe(adr?.groups?.strasse?.trim() ?? "", 200),
    houseNumber: kappe(adr?.groups?.nr?.trim() ?? "", 40),
    zipCode: kappe(adr?.groups?.plz ?? plzOrt?.groups?.plz ?? "", 20),
    city: kappe((adr?.groups?.ort ?? plzOrt?.groups?.ort ?? sitz).trim(), 120),
    foundingYear: jahr != null && jahr >= 1000 && jahr <= 2100 ? jahr : null,
    corporatePurpose: gegenstand ? kappe(gegenstand, 20_000) : null,
    shareCapital: kapitalZeile ? betrag(kapitalZeile) : null,
    lastRegisterEntry: letztesDatum,
    lastRegisterModification: letztesDatum,
    managingDirectors: personen.slice(0, 200),
    quelle: "cd",
    vollstaendig: unklar === 0 && personen.length <= 200 && eintragungenVollstaendig(eintraege) && leitungPlausibel(personen, legalForm),
  };
}

/** Wie si-parser.namenPassen: gleiche Firma trotz Umlaut-/Rechtsform-Schreibweise. */
function namenPassen(a: string, b: string): boolean {
  const n = (s: string) =>
    s
      .toLowerCase()
      .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const x = n(a);
  const y = n(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const wx = new Set(x.split(" ").filter((w) => w.length > 2));
  const wy = y.split(" ").filter((w) => w.length > 2);
  const gemeinsam = wy.filter((w) => wx.has(w)).length;
  return gemeinsam >= Math.min(2, wy.length) && gemeinsam / Math.max(1, Math.max(wx.size, wy.length)) >= 0.5;
}

/** Vollstaendiger Weg: Seiten → Eintragungen → Stand. */
export function parseChronologischerAbdruck(seiten: CdSeite[], erwarteterName?: string): StrukturierterInhalt | null {
  if (!seiten.length || !istCdSeite(seiten[0]!)) return null;
  const stand = zustandAus(eintraegeBilden(seiten), erwarteterName);
  // Eine Seite ohne erkennbare Spalten faellt beim Bilden der Eintragungen weg; eine gekappte Datei auch.
  const alleSeiten = seiten.length < CD_MAX_SEITEN && seiten.every((s) => s.texte.length < 5 || spaltenErkennen(s, seiten).length > 0);
  return stand && !alleSeiten ? { ...stand, vollstaendig: false } : stand;
}

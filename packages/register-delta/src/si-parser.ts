// Strukturierter Registerinhalt (SI, XJustiz-XML von handelsregister.de) →
// dieselben Felder, die der structured-content-Producer schreibt
// (structured-content/src/infrastructure/webdrivers/structured-content-webdriver.ts,
// parseStructuredContentObject). Die Pfadlogik ist absichtlich identisch
// (erster Treffer je Schluessel in Dokumentreihenfolge), damit Delta und
// Producer dieselben Werte liefern. Ohne native Abhaengigkeit (fast-xml-parser),
// weil das Paket im Betreiber-Worker (Alpine) und in der Desktop-App laeuft.

import { XMLParser } from "fast-xml-parser";

export type SiGeschaeftsfuehrer = {
  firstName: string;
  lastName: string;
  /** ISO-Datum (JJJJ-MM-TT) oder null. */
  birthDay: string | null;
  city: string | null;
  /** Tag der Eintragung, mit der die Person bestellt wurde (nur aus dem
   *  chronologischen Abdruck; der SI nennt kein Datum). ISO oder null. */
  bestelltAm?: string | null;
  /**
   * Untergrenze (nur aus dem chronologischen Abdruck): fruehester Registerbeleg, an dem die
   * Person in diesem Amt genannt ist; die Bestellung kann frueher liegen. Nur gesetzt, wenn
   * bestelltAm nicht belegt ist (Person der ersten Eintragung ohne belegte Gruendung).
   */
  bestelltSpaetestens?: string | null;
  /** Amt, zu dem bestelltAm bzw. bestelltSpaetestens gehoeren (Spalte des Abdrucks). */
  bestelltAmt?: "organ" | "prokura" | "sonstige" | null;
  /**
   * Rolle laut strukturiertem Registerinhalt, Klartext der XJustiz-Codeliste
   * gds.rollenbezeichnung ("Geschäftsführer(in)", "Prokurist(in)"); mehrere Rollen einer
   * Beteiligung mit "; " verbunden. null, wenn der Auszug keine nennt (oder beim Abdruck).
   */
  rolle?: string | null;
  /** Code der (ersten) Rolle, nur Ziffern ("086"); sonst null. */
  rollenCode?: string | null;
};

export type StrukturierterInhalt = {
  name: string;
  legalForm: string;
  street: string;
  houseNumber: string;
  zipCode: string;
  city: string;
  foundingYear: number | null;
  corporatePurpose: string | null;
  shareCapital: number | null;
  /** ISO-Datum oder null. */
  lastRegisterEntry: string | null;
  lastRegisterModification: string | null;
  managingDirectors: SiGeschaeftsfuehrer[];
  /** Woraus gelesen wurde: strukturierter Inhalt (si) oder chronologischer Abdruck (cd). */
  quelle?: "si" | "cd";
  /** Nur beim Abdruck: Der Leser konnte jede Person und jede Eintragung zuordnen (cd-parser.ts). */
  vollstaendig?: boolean;
};

/** Hoechstgroesse einer SI-Datei; echte Auszuege liegen bei 10 bis 200 KB. */
export const SI_MAX_BYTES = 5 * 1024 * 1024;

type Baum = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => name === "tns:beteiligung",
});

/** Sieht der Text nach einem XJustiz-Registerauszug aus? (Magic-Bytes-Ersatz fuer Text.) */
export function istSiXml(text: string): boolean {
  const kopf = text.replace(/^﻿/, "").trimStart().slice(0, 200);
  return kopf.startsWith("<") && /tns:|xjustiz/i.test(text.slice(0, 4000));
}

/**
 * Grober Bauplan eines nicht lesbaren Auszugs: Wurzelelement und die aeusseren
 * Tag-Namen, keine Inhalte. Nur fuer die Fehlersuche im Worker-Protokoll, damit
 * ein unbekannter Aufbau sichtbar wird, ohne Daten zu protokollieren.
 */
export function siBauplan(xml: string): string {
  const tags: string[] = [];
  const re = /<([A-Za-z][\w.:-]*)[\s>]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null && tags.length < 25) {
    if (!tags.includes(m[1])) tags.push(m[1]);
  }
  return tags.join(" ");
}

/**
 * Liefert null, wenn das Dokument kein brauchbarer Auszug ist.
 *
 * `erwarteterName` ist der Firmenname aus der Trefferzeile des Registerportals.
 * Er dient als Schutz: Steht der Rechtstraeger im Auszug nur als Beteiligung,
 * laesst sich der Firmenname nicht sicher von dem einer Gesellschafterin
 * unterscheiden. Nur wenn der gelesene Name zum erwarteten passt, wird der
 * Auszug uebernommen; sonst lieber keine Daten als falsche.
 */
export function parseStrukturierterInhalt(xml: string, erwarteterName?: string): StrukturierterInhalt | null {
  if (!istSiXml(xml)) return null;
  let baum: Baum;
  try {
    baum = parser.parse(xml) as Baum;
  } catch {
    return null;
  }
  // Den Firmennamen in fester Reihenfolge suchen. XJustiz kennt mehrere
  // Bauarten: mal steht der Rechtstraeger in den Basisdaten, mal ist er selbst
  // eine Beteiligung mit eigener Rolle. Eine natuerliche Person ist nie die
  // Firma: sonst landet der Name eines Gesellschafters als Firmenname im
  // Bestand. Deshalb wird nur ueber Organisationen ausgewichen.
  const basis = suche(baum, "tns:basisdatenRegister");
  const kandidaten: unknown[] = [
    istObjekt(basis) ? basis : undefined,
    suche(baum, "tns:rechtstraeger"),
    // Nur mit erwartetem Namen, weil dieser Zweig auch eine Gesellschafterin
    // sein kann; der Abgleich unten entscheidet.
    erwarteterName ? organisationsZweig(baum) : undefined,
  ];
  let firma: unknown = undefined;
  let name = "";
  for (const k of kandidaten) {
    if (k === undefined) continue;
    const n = text(suche(k, "tns:bezeichnung.aktuell"));
    if (n) {
      firma = k;
      name = n;
      break;
    }
  }
  if (!name) return null;
  if (erwarteterName && !namenPassen(name, erwarteterName)) return null;

  const managingDirectors: SiGeschaeftsfuehrer[] = [];
  const rollenNamen = rollenKlartexte(xml);
  const beteiligungen = suche(baum, "tns:beteiligung");
  for (const b of Array.isArray(beteiligungen) ? beteiligungen : beteiligungen ? [beteiligungen] : []) {
    if (!istObjekt(b)) continue;
    const person = suche(b, "tns:natuerlichePerson");
    if (!istObjekt(person)) continue;
    const lastName = text(suche(person, "tns:nachname"));
    if (!lastName) continue;
    const firstName = text(suche(person, "tns:vorname"));
    // Hamburger Auszuege fuehren das Registergericht als Beteiligten; das ist keine
    // Person der Geschaeftsfuehrung (493 Firmen mit „Amtsgericht Hamburg“, 2026-11-24).
    if (GERICHT_RE.test(`${firstName} ${lastName}`.trim())) continue;
    managingDirectors.push({
      firstName: kappe(firstName, 200),
      lastName: kappe(lastName, 200),
      birthDay: geburtstag(text(suche(person, "tns:geburtsdatum"))),
      city: kappe(text(suche(person, "tns:ort")), 120) || null,
      ...rolleDerBeteiligung(b, rollenNamen),
    });
  }

  const kapital = Number.parseFloat(text(suche(baum, "tns:zahl")));
  const gruendung = text(objektFeld(suche(baum, "tns:gruendungsmetadaten"), "tns:gruendungsdatum"));
  const ersteSatzung = text(objektFeld(suche(baum, "tns:ersteSatzung"), "tns:satzungsdatum"));
  const letzteAenderung = text(objektFeld(suche(baum, "tns:letzteAenderung"), "tns:aenderungsdatum"));
  const jahrQuelle = gruendung || ersteSatzung || letzteAenderung;
  const jahr = jahrQuelle ? Number.parseInt(jahrQuelle.slice(0, 4), 10) : Number.NaN;

  const gegenstand = text(objektFeld(basis, "tns:gegenstand"));

  // Werte auf die Grenzen bringen, die das Gateway annimmt. Ein einzelner
  // Ausreisser darf die Meldung des ganzen Jobs nicht ungueltig machen:
  // Registerauszuege enthalten vereinzelt unsinnige Jahreszahlen (im Bestand
  // fanden sich 219 und 2209) und sehr lange Texte.
  const jahrGueltig = Number.isFinite(jahr) && jahr >= 1700 && jahr <= new Date().getUTCFullYear() ? jahr : null;
  // Anschrift aus EINEM Block: Strasse, PLZ und Ort der Geschaeftsanschrift gehoeren
  // zusammen. Vorher je Feld der erste Treffer im Dokument; der Ort kam dann aus
  // <tns:sitz> (Sitz laut Satzung), Strasse und PLZ aus <tns:anschrift>, etwa
  // „Hafenpromenade 3, 24376 Bielefeld“ (2026-11-24). Der Sitz ist nur noch Rueckfall.
  const anschrift = ersterBlock(suche(firma, "tns:anschrift")) ?? ersterBlock(suche(baum, "tns:anschrift"));
  const adresse = (key: string): string => (anschrift ? text(suche(anschrift, key)) : text(suche(firma, key)) || text(suche(baum, key)));
  const sitzOrt = text(objektFeld(ersterBlock(suche(firma, "tns:sitz")), "tns:ort")) || text(objektFeld(ersterBlock(suche(baum, "tns:sitz")), "tns:ort"));
  return {
    name: kappe(name, 500),
    legalForm: kappe(rechtsform(istObjekt(firma) ? firma : baum, xml), 200),
    // Anschrift und Rechtsform stehen je nach Bauart neben dem Namen oder
    // weiter oben; deshalb erst im gefundenen Zweig, dann im ganzen Dokument.
    street: kappe(adresse("tns:strasse"), 200),
    houseNumber: kappe(adresse("tns:hausnummer"), 40),
    zipCode: kappe(adresse("tns:postleitzahl"), 20),
    city: kappe((anschrift ? text(suche(anschrift, "tns:ort")) : "") || sitzOrt || text(suche(firma, "tns:ort")) || text(suche(baum, "tns:ort")), 120),
    foundingYear: jahrGueltig,
    corporatePurpose: gegenstand ? kappe(gegenstand, 20_000) : null,
    shareCapital: Number.isFinite(kapital) && kapital >= 0 ? kapital : null,
    lastRegisterEntry: isoDatum(text(suche(baum, "tns:letzteEintragung"))),
    lastRegisterModification: isoDatum(text(suche(baum, "tns:aenderungsdatum"))),
    managingDirectors: managingDirectors.slice(0, 200),
    quelle: "si",
  };
}

/** Rechtsform: Der lesbare Name steht nur als XML-Kommentar vor dem Code. */
function rechtsform(baum: Baum, xml: string): string {
  const knoten = suche(baum, "tns:rechtsform");
  const code = istObjekt(knoten) ? text(knoten.code) : text(knoten);
  if (!code) return "";
  const re = /<tns:rechtsform\b[^>]*>\s*<!--([^]*?)-->\s*<code>([^<]+)<\/code>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    // Manche Auszuege tragen den Kommentar doppelt kodiert („beschrÃ¤nkter“, 2026-11-24).
    if (m[2].trim() === code) return mojibakeReparieren(m[1].trim());
  }
  return RECHTSFORM_CODES[code] ?? code;
}

/**
 * Klartext je Rollen-Code: Er steht wie bei der Rechtsform nur als XML-Kommentar vor dem Code
 * (`<tns:rollenbezeichnung …><!--Geschäftsführer(in)--> <code>086</code>`), der Parser
 * verwirft Kommentare. Deshalb aus dem rohen XML; je Code gewinnt der erste Kommentar.
 */
export function rollenKlartexte(xml: string): Map<string, string> {
  const namen = new Map<string, string>();
  const re = /<tns:rollenbezeichnung\b[^>]*>\s*<!--([^]*?)-->\s*<code>([^<]+)<\/code>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const code = m[2].trim();
    const name = mojibakeReparieren(m[1].replace(/\s+/g, " ").trim());
    if (code && name && !namen.has(code)) namen.set(code, name);
  }
  return namen;
}

/**
 * Klartext fuer Codes ohne Kommentar. Nur die drei Codes, die in echten Auszuegen gesehen
 * wurden (2026-12-12); bewusst keine Codeliste aus dem Gedaechtnis.
 */
export const ROLLEN_CODES: Readonly<Record<string, string>> = {
  "086": "Geschäftsführer(in)",
  "194": "Vorstand",
  "285": "Prokurist(in)",
};

/**
 * Rolle einer Beteiligung. Eine Beteiligung kann mehrere `tns:rolle` tragen: die Klartexte
 * werden mit "; " verbunden (ohne Doppelte), der Code ist der der ersten Rolle. Klartext aus
 * dem Kommentar, sonst nur fuer die bekannten Codes; ohne beides null.
 */
function rolleDerBeteiligung(beteiligung: Baum, namen: Map<string, string>): { rolle: string | null; rollenCode: string | null } {
  const roh = beteiligung["tns:rolle"];
  const rollen = Array.isArray(roh) ? roh : roh !== undefined ? [roh] : [];
  const codes: string[] = [];
  const texte: string[] = [];
  for (const r of rollen) {
    if (!istObjekt(r)) continue;
    const bez = r["tns:rollenbezeichnung"];
    const code = (istObjekt(bez) ? text(bez.code) : text(bez)).replace(/\s+/g, "");
    if (!/^\d{1,6}$/.test(code)) continue;
    codes.push(code);
    const name = namen.get(code) ?? ROLLEN_CODES[code];
    if (name && !texte.includes(name)) texte.push(name);
  }
  return { rolle: texte.length ? kappe(texte.join("; "), 200) : null, rollenCode: codes[0] ?? null };
}

/**
 * XJustiz-Codes (Codeliste GDS.Rechtsform), falls der Kommentar fehlt. Zuordnung aus Code,
 * Registerart und Namenszusatz der Firmen im Bestand (2026-11-24); gleiche Tabelle im
 * Gateway (lib/stammdaten-vergleich.ts) und im structured-content-Producer.
 */
export const RECHTSFORM_CODES: Readonly<Record<string, string>> = {
  "111100": "Offene Handelsgesellschaft (OHG)",
  "112100": "Kommanditgesellschaft (KG)",
  "113000": "Europäische wirtschaftliche Interessenvereinigung (EWIV)",
  "113100": "Offene Handelsgesellschaft (OHG)",
  "123000": "eingetragene Gesellschaft bürgerlichen Rechts (eGbR)",
  "211000": "eingetragener Verein (e.V.)",
  "213100": "Versicherungsverein auf Gegenseitigkeit (VVaG)",
  "221110": "Gesellschaft mit beschränkter Haftung (GmbH)",
  "222110": "Aktiengesellschaft (AG)",
  "222200": "Europäische Aktiengesellschaft (SE)",
  "223100": "Kommanditgesellschaft auf Aktien (KGaA)",
  "251000": "eingetragene Genossenschaft (eG)",
  "260000": "juristische Person des öffentlichen Rechts",
  "411000": "eingetragener Kaufmann (e.K.)",
  "692310": "Rechtsform ausländischen Rechts",
  "692320": "Rechtsform ausländischen Rechts",
};

const GERICHT_RE = /^(Amtsgericht|Registergericht|Landgericht)\b/i;

/** UTF-8, das als Latin-1 gelesen wurde, zurueckdrehen: „beschrÃ¤nkter“ → „beschränkter“. */
export function mojibakeReparieren(s: string): string {
  if (!/[ÃÂ][\u0080-\u00bf]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  } catch {
    return s;
  }
}

/** Geburtsdatum nur, wenn es moeglich ist (im Bestand standen 2970, 2963, 1071). */
function geburtstag(s: string): string | null {
  const iso = isoDatum(s);
  if (!iso) return null;
  const jahr = Number(iso.slice(0, 4));
  return jahr >= 1900 && Date.parse(iso) <= Date.now() ? iso : null;
}

/** Erster Objekt-Block (ein Element kann einzeln oder mehrfach vorkommen). */
function ersterBlock(v: unknown): Baum | undefined {
  if (Array.isArray(v)) return v.find(istObjekt);
  return istObjekt(v) ? v : undefined;
}

/**
 * Passt der gelesene Firmenname zum Namen aus der Trefferzeile? Tolerant
 * gegenueber Rechtsform-Schreibweisen und Zusaetzen: verglichen wird der
 * Namenskern ohne Satzzeichen und Rechtsformkuerzel.
 */
export function namenPassen(gelesen: string, erwartet: string): boolean {
  const kern = (s: string) =>
    s
      .toLowerCase()
      .replace(/[äöüß]/g, (z) => ({ "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" })[z] ?? z)
      .replace(/\b(gmbh|ug|ag|kg|ohg|mbh|co|haftungsbeschraenkt|haftungsbeschrankt|e\.?\s?k|se|kgaa|gbr|eg)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const a = kern(gelesen);
  const b = kern(erwartet);
  if (!a || !b) return false;
  if (a === b || a.startsWith(b) || b.startsWith(a)) return true;
  // Wortmengen-Vergleich: mindestens zwei Drittel der Woerter des kuerzeren
  // Namens muessen im laengeren vorkommen (Zusaetze wie Standortangaben).
  const wa = new Set(a.split(" ").filter(Boolean));
  const wb = new Set(b.split(" ").filter(Boolean));
  const [klein, gross] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  if (klein.size === 0) return false;
  let treffer = 0;
  for (const w of klein) if (gross.has(w)) treffer++;
  return treffer / klein.size >= 2 / 3;
}

/**
 * Erste Beteiligung, die eine Organisation ist. In manchen Auszuegen ist der
 * Rechtstraeger selbst als Beteiligung modelliert; natuerliche Personen werden
 * dabei uebergangen, damit nie ein Personenname als Firmenname durchgeht.
 */
function organisationsZweig(baum: Baum): unknown {
  const roh = suche(baum, "tns:beteiligung");
  const liste = Array.isArray(roh) ? roh : roh ? [roh] : [];
  for (const b of liste) {
    if (!istObjekt(b)) continue;
    if (suche(b, "tns:natuerlichePerson") !== undefined) continue;
    const org = suche(b, "tns:organisation");
    if (istObjekt(org) && suche(org, "tns:bezeichnung.aktuell") !== undefined) return org;
  }
  return undefined;
}

function istObjekt(v: unknown): v is Baum {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function objektFeld(v: unknown, key: string): unknown {
  return istObjekt(v) ? v[key] : undefined;
}

/** Auf die vom Gateway erlaubte Laenge kuerzen. */
function kappe(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

function text(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return "";
}

function isoDatum(s: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

/**
 * Tiefensuche in Dokumentreihenfolge; erster Treffer gewinnt (wie der Producer).
 * Beteiligungen werden uebersprungen: dort stehen die Daten der Gesellschafter,
 * nicht die der Firma. Die Gesellschafter werden getrennt eingelesen.
 */
function suche(knoten: unknown, key: string): unknown {
  if (Array.isArray(knoten)) {
    for (const k of knoten) {
      const r = suche(k, key);
      if (r !== undefined) return r;
    }
    return undefined;
  }
  if (!istObjekt(knoten)) return undefined;
  if (key in knoten) return knoten[key];
  for (const [k, v] of Object.entries(knoten)) {
    if (typeof v !== "object" || v === null) continue;
    if (k === "tns:beteiligung" && key !== "tns:beteiligung") continue;
    const r = suche(v, key);
    if (r !== undefined) return r;
  }
  return undefined;
}

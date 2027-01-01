// Eine Regel fuer "ist das dieselbe Person?" (Umsetzungskatalog 2026-12-13, B11).
//
// Vorher verglich jeder Weg Namen auf eigene Art: die Kontaktstrecke ueber personSchluessel, das
// Buying Center ueber falteName (mit einem Titel-Regex ohne Wortende: "Markus" wurde "rkus",
// "Maria Hemmen" und "Ria Hemmen" galten als dieselbe Person), die Meldungen ebenso. Dieselbe
// Person war je Weg zugeordnet oder nicht. Diese Datei haelt die Bausteine an einer Stelle:
//
//   * Namensteile: Titel als ganze Woerter entfernt, Akzente und Umlaut-Schreibweisen gefaltet
//     (Müller = Mueller = Muller), einmal sortiert (Reihenfolge egal) und einmal in Lesefolge.
//   * Geburtsdatum: der Platzhalter 1970-01-01 aelterer Registerabrufe ist "unbekannt", nie ein Datum.
//   * personenVergleich: mit Geburtsdatum auf beiden Seiten sicher oder nein, sonst moeglich.
//   * gleicherName: Vergleich zweier voller Namen OHNE Geburtsdatum (Kontakt gegen Registerperson);
//     bewusst vorsichtig, weil in Familienunternehmen Vater und Sohn aehnlich heissen.
//
// master-data fuehrt Personen ueber eine eigene Kopie derselben Gedanken zusammen
// (master-data/src/application/germany/verflechtungen/personenname.ts).

import { falten, istKeinePerson, personSchluessel } from "./stammdaten-vergleich";
import { rollenArtPerson } from "./register-rolle";

/** Platzhalter aelterer Registerabrufe fuer ein unbekanntes Geburtsdatum. */
export const GEBURT_PLATZHALTER = "1970-01-01";

/** Geburtsdatum als JJJJ-MM-TT; Platzhalter, Unsinn und leere Werte werden null. */
export function geburtsdatumOderNull(v: unknown): string | null {
  let roh = "";
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    // Ortszeit des Prozesses: eine Datumsspalte ohne Zeitzone kommt als lokale Mitternacht an;
    // toISOString() wuerde sie westlich von UTC um einen Tag verschieben.
    roh = `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  } else if (typeof v === "string") roh = v.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(roh)) return null;
  if (roh === GEBURT_PLATZHALTER) return null;
  const jahr = Number(roh.slice(0, 4));
  return jahr >= 1900 && jahr <= new Date().getFullYear() ? roh : null;
}

/** Geburtsjahr aus Datum, Jahr oder Text; Platzhalterjahr 1970 nur, wenn das ganze Datum der Platzhalter ist. */
export function geburtsjahrOderNull(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 1900 && v <= new Date().getFullYear() ? v : null;
  const d = geburtsdatumOderNull(v);
  return d ? Number(d.slice(0, 4)) : null;
}

/** Namensteile ohne Titel, Akzente und Schreibvarianten (wie personSchluessel), sortiert. */
export function namensTeile(vor: string | null | undefined, nach?: string | null): string[] {
  const k = personSchluessel({ firstName: vor ?? "", lastName: nach ?? "" });
  return k ? k.split(" ") : [];
}

/** Dieselben Teile in Lesefolge ("Markus Heinrich Hemmen" → markus, heinrich, hemmen); "Hemmen, Markus" wird gedreht. */
export function namensTeileGeordnet(name: string | null | undefined): string[] {
  const roh = (name ?? "").replace(/\s+/g, " ").trim();
  if (!roh) return [];
  const komma = roh.indexOf(",");
  // "Nachname, Vorname": nur drehen, wenn hinter dem Komma kein Titel-Anhaengsel steht ("Max Müller, MBA").
  const gedreht = komma > 0 && namensTeile(roh.slice(komma + 1)).length > 0 ? `${roh.slice(komma + 1)} ${roh.slice(0, komma)}` : roh.replace(/,/g, " ");
  const aus: string[] = [];
  for (const wort of gedreht.split(/[\s\-–]+/)) {
    const t = namensTeile(wort);
    // Ein Wort kann in mehrere Teile zerfallen ("O'Neil"); Reihenfolge innerhalb des Worts bleibt.
    if (t.length === 1) aus.push(t[0]!);
    else if (t.length > 1) aus.push(...namensTeile(wort.replace(/[^\p{L}]+/gu, "")));
  }
  return aus.filter(Boolean);
}

export function laengstes(teileListe: string[]): string {
  return [...teileListe].sort((a, b) => b.length - a.length)[0] ?? "";
}

/**
 * Uebliche Schreibvarianten desselben Vornamens auf eine Form bringen (PM-2026-0112): Günter/Günther,
 * Stefan/Stephan, Klaus/Claus, Matthias/Mathias, Detlef/Detlev, Sylvia/Silvia. Nur feste Regeln,
 * kein Schreibabstand: Jan und Jana, Lena und Lina, René und Renée, Michele und Michelle bleiben
 * verschieden. Nur fuer Vornamen; bei Nachnamen (Meyer/Meier) ist die Schreibweise der Unterschied.
 * Zwillinge: services/desktop/src/shared/personen-name.ts, ava-app/src/lib/personen-name.ts,
 * master-data/src/application/germany/verflechtungen/personenname.ts.
 */
export function vornamenForm(wort: string): string {
  if (wort.length < 3) return wort;
  return wort
    .replace(/th/g, "t")
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/c(?!h)/g, "k")
    .replace(/y/g, "i")
    .replace(/v$/, "f")
    .replace(/dt$/, "d")
    .replace(/(.{3,}a)h$/, "$1")
    .replace(/([bdfgkmnprst])\1/g, "$1")
    .replace(/ll(?!e$)/g, "l");
}

export interface NamensTraeger {
  teile: string[];
  geburtsdatum: string | null;
}

/** Steht dieser Namensteil auch auf der anderen Seite? Vornamen auch in einer ueblichen Schreibvariante. */
function teilDabei(wort: string, andere: string[], hauptNach: string): boolean {
  if (andere.includes(wort)) return true;
  return wort !== hauptNach && andere.some((x) => x !== hauptNach && vornamenForm(x) === vornamenForm(wort));
}

/**
 * Passen zwei Namen zusammen? „gleich“ = dieselben Teile; „teil“ = der kuerzere Name steckt
 * ganz im laengeren (Rufname, zweiter Vorname) und der Nachname stimmt; Vornamen duerfen dabei
 * eine uebliche Schreibvariante sein (Günter Zimmer = Günther Stephan Zimmer). Geburtsdaten
 * entscheiden: gleich = sicher, verschieden = nein, eines fehlt = moeglich.
 */
export function personenVergleich(register: NamensTraeger & { hauptNach: string }, anderer: NamensTraeger): "sicher" | "moeglich" | "nein" {
  const a = register.teile;
  const b = anderer.teile;
  if (a.length === 0 || b.length === 0) return "nein";
  const gleich = a.join(" ") === b.join(" ");
  let teil = false;
  if (!gleich && a.length >= 2 && b.length >= 2 && register.hauptNach && b.includes(register.hauptNach)) {
    const [klein, gross] = a.length <= b.length ? [a, b] : [b, a];
    teil = klein.every((x) => teilDabei(x, gross, register.hauptNach));
  }
  if (!gleich && !teil) return "nein";
  if (register.geburtsdatum && anderer.geburtsdatum) return register.geburtsdatum === anderer.geburtsdatum ? "sicher" : "nein";
  return "moeglich";
}

/** Schreibabstand zweier kurzer Woerter (Levenshtein; zwei vertauschte Nachbarbuchstaben zaehlen eins). */
function abstand(a: string, b: string): number {
  const d: number[][] = [Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    d[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      let w = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) w = Math.min(w, d[i - 2]![j - 2]! + 1);
      d[i]![j] = w;
    }
  }
  return d[a.length]![b.length]!;
}

/** Zwei Namensteile, die sich nur um Lese- oder Schreibfehler unterscheiden ("wellerdiek", "wellendiek"). */
function fastGleich(a: string, b: string): boolean {
  const lang = Math.max(a.length, b.length);
  return lang >= 4 && a !== b && abstand(a, b) / lang <= 0.25;
}

/** Worin sich Registerblatt und Gesellschafterliste widersprechen, obwohl vieles auf dieselbe Person deutet. */
export type Widerspruch = "schreibweise" | "nachname" | "geburtsdatum";

/**
 * Deutet vieles auf dieselbe Person, ohne dass der Abgleich sicher ist (B34, PM-2026-0080:
 * Register "Lars Wellerdiek", Liste "Lars Wellendiek", gleiches Geburtsdatum)? Das ist weder ein
 * Treffer noch ein sicheres Nein; der Aufrufer behandelt es als "nicht entscheidbar" mit Hinweis:
 *   schreibweise  gleiches Geburtsdatum, die abweichenden Namensteile sind sich sehr aehnlich
 *   nachname      gleiches Geburtsdatum und gleicher Vorname, anderer Nachname (z. B. Heirat)
 *   geburtsdatum  gleicher Name, das Geburtsdatum weicht nur in EINEM Teil ab (Tag, Monat oder Jahr)
 * Nicht darunter: gleicher Nachname und gleiches Geburtsdatum bei anderem Vornamen (Zwillinge).
 */
export function personenWiderspruch(register: NamensTraeger & { hauptNach: string }, anderer: NamensTraeger): Widerspruch | null {
  const a = register.teile;
  const b = anderer.teile;
  if (a.length === 0 || b.length === 0 || !register.geburtsdatum || !anderer.geburtsdatum) return null;
  if (personenVergleich({ ...register, geburtsdatum: null }, { ...anderer, geburtsdatum: null }) !== "nein") {
    if (register.geburtsdatum === anderer.geburtsdatum) return null; // sicherer Treffer, kein Widerspruch
    const [x, y] = [register.geburtsdatum.split("-"), anderer.geburtsdatum.split("-")];
    return x.filter((t, i) => t !== y[i]).length === 1 ? "geburtsdatum" : null;
  }
  if (register.geburtsdatum !== anderer.geburtsdatum) return null;
  const nurA = a.filter((t) => !b.includes(t));
  const nurB = b.filter((t) => !a.includes(t));
  const gemeinsam = a.filter((t) => b.includes(t));
  if (gemeinsam.length === 0) return null;
  if (nurA.length > 0 && nurB.length > 0 && (nurA.every((t) => nurB.some((u) => fastGleich(t, u))) || nurB.every((t) => nurA.some((u) => fastGleich(t, u))))) return "schreibweise";
  // Ein Vorname ist gleich (nicht nur der Nachname): der Nachname hat sich geaendert.
  return gemeinsam.some((t) => t !== register.hauptNach) && !b.includes(register.hauptNach) ? "nachname" : null;
}

/**
 * Zwei volle Namen ohne Geburtsdatum: gleich, in anderer Reihenfolge ("Rafflenbeul Joyce"), oder
 * mit Zweitnamen ("Michael Erwin Basler" im Register, "Michael Basler" bei LinkedIn). Beim
 * Zweitnamen muessen ERSTER Vorname und Nachname uebereinstimmen: "Heinrich Hemmen" ist nicht
 * "Markus Heinrich Hemmen" (Vater und Sohn). Mindestens zwei Namensteile, damit "Meier" nicht
 * jeden Meier trifft. Uebliche Schreibvarianten eines Vornamens stoeren nicht (vornamenForm).
 */
export function gleicherName(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = namensTeileGeordnet(a);
  const tb = namensTeileGeordnet(b);
  if (ta.length === 0 || tb.length === 0) return false;
  if (ta.join(" ") === tb.join(" ")) return true;
  if (ta.length < 2 || tb.length < 2) return false;
  if ([...ta].sort().join(" ") === [...tb].sort().join(" ")) return true;
  if (ta[ta.length - 1] !== tb[tb.length - 1]) return false;
  const [va, vb] = [ta.slice(0, -1).map(vornamenForm), tb.slice(0, -1).map(vornamenForm)];
  if (va[0] !== vb[0]) return false;
  const [kurz, lang] = va.length <= vb.length ? [va, vb] : [vb, va];
  return kurz.every((t) => lang.includes(t));
}

/** Vergleichsform eines vollen Namens (Titel weg, gefaltet, Lesefolge), z. B. als Schluessel einer Map. */
export function nameGefaltet(v: string | null | undefined): string {
  return namensTeileGeordnet(v).join(" ");
}

/** Nachname einer Registerperson als Suchmuster (Regex-Alternativen) fuer den Namen in den Kontaktdaten. */
export function nachnameMuster(lastName: string | null | undefined): string[] {
  const wort = (lastName ?? "").toLowerCase().split(/[^\p{L}]+/u).filter(Boolean).sort((a, b) => b.length - a.length)[0];
  if (!wort || wort.length < 2) return [];
  const formen = new Set([
    wort,
    falten(wort),
    wort.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss"),
    wort.replace(/ae/g, "ä").replace(/oe/g, "ö").replace(/ue/g, "ü"),
    wort.replace(/ss/g, "ß"),
  ]);
  return [...formen].filter(Boolean).map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

// ── Spiegel der Registerpersonen nach master-data ────────────────────────────

/** Rolle einer Registerperson in master-data; REGISTERPERSON = eingetragen, Rolle nicht bekannt. */
export type SpiegelRolle = "GESCHAEFTSFUEHRER" | "PROKURIST" | "REGISTERPERSON";
export interface SpiegelPerson { vorname: string; nachname: string; geburtsdatum: string | null; wohnort: string | null; rolle: SpiegelRolle }

/**
 * Personen des Registerblatts mit Rolle fuer den Spiegel nach master-data. GESCHAEFTSFUEHRER steht
 * dort fuer jedes Organ (Geschaeftsfuehrer, Vorstand, Inhaber). Sonstige Rollen und Nicht-Personen
 * ("Amtsgericht Hamburg") bleiben draussen. `rollenBekannt`: mindestens eine Rolle ist bekannt.
 */
export function registerRollenFuerSpiegel(
  companyId: string,
  mds: ReadonlyArray<{ firstName?: string | null; lastName?: string | null; birthDay?: unknown; city?: string | null; rolle?: string | null; bestelltAmt?: unknown }>,
): { personen: SpiegelPerson[]; rollenBekannt: boolean } {
  const personen: SpiegelPerson[] = [];
  let rollenBekannt = false;
  for (const m of mds) {
    const nachname = (m.lastName ?? "").trim();
    if (!nachname || istKeinePerson({ firstName: m.firstName ?? "", lastName: nachname })) continue;
    const art = rollenArtPerson(m, companyId);
    if (art !== null) rollenBekannt = true;
    if (art === "sonstige") continue;
    const rolle: SpiegelRolle = art === "organ" ? "GESCHAEFTSFUEHRER" : art === "prokura" ? "PROKURIST" : "REGISTERPERSON";
    personen.push({ vorname: (m.firstName ?? "").trim(), nachname, geburtsdatum: geburtsdatumOderNull(m.birthDay), wohnort: m.city ?? null, rolle });
  }
  return { personen, rollenBekannt };
}

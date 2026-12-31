// EINE Regel fuer „ist das dieselbe Person?“ in der App (PM-2026-0098, 2026-12-29).
//
// Anlass: Die Heute-Liste und der Reiter „Personen“ verglichen Namen auf zwei Arten. Zu „Till Oliver
// Scheurle“ aus dem Register zeigte die Heute-Karte das LinkedIn-Profil von „Till O. Scheurle“, der
// Reiter behauptete daneben „keine Kontaktdaten“, weil er bei zwei passenden Kontakten gar nicht
// zuordnete. Heute-Liste, Reiter „Personen“ und Kontaktstrecken fragen jetzt hier.
//
//   gleich    erster Vorname und Nachname stimmen, weitere Vornamen widersprechen sich nicht.
//             Abkuerzungen („Till O.“ = „Till Oliver“), Titel, Umlaut-Schreibweisen, uebliche
//             Schreibvarianten eines Vornamens („Günter“ = „Günther“), Bindestriche
//             und die Folge „Nachname, Vorname“ stoeren nicht.
//   moeglich  der kuerzere Name steckt im laengeren, aber nicht mit dem ersten Vornamen („Florian
//             Scheurle“ und „T. Florian Scheurle“) oder es gibt nur eine Initiale. Das kann dieselbe
//             Person sein oder Vater und Sohn: nie zuordnen, nur zum Pruefen zeigen.
//   nein      alles andere.
//
// Der Gateway fuehrt dieselben Gedanken in lib/personen-regel.ts (gleicherName) und
// lib/contact-extraction/personen-abgleich.ts. Reine Funktionen, Test: scripts/test-personen-name.mts.

export type NamensTreffer = "gleich" | "moeglich" | "nein";

const TITEL = new Set(["dr", "prof", "dipl", "ing", "kfm", "betriebsw", "med", "jur", "rer", "nat", "phil", "oec", "pol", "hc", "mba", "msc", "bsc", "llm", "ma", "ba", "herr", "frau"]);

const falten = (name: string): string =>
  name
    .replace(/\([^)]*\)/g, " ")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    // „Dr. h. c.“ ist ein Titel; ein einzelnes „H.“ ist eine Abkuerzung und bleibt stehen.
    .replace(/\bh\.?\s*c\.(?=\s|$)/g, " ");

/** Müller = Mueller = Muller; „Bauer“ bleibt von „Baur“ verschieden. */
const lautform = (wort: string): string => wort.replace(/ae/g, "a").replace(/oe/g, "o").replace(/(^|[^aeq])ue/g, "$1u").replace(/ss/g, "s");

/**
 * Uebliche Schreibvarianten desselben Vornamens auf eine Form bringen (PM-2026-0112): Günter/Günther,
 * Stefan/Stephan, Klaus/Claus, Matthias/Mathias, Detlef/Detlev, Sylvia/Silvia. Nur feste Regeln,
 * kein Schreibabstand: Jan und Jana, Lena und Lina, René und Renée, Michele und Michelle bleiben
 * verschieden. Nur fuer Vornamen; bei Nachnamen (Meyer/Meier) ist die Schreibweise der Unterschied.
 * Zwilling im Gateway: lib/personen-regel.ts.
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

function worte(teil: string): string[] {
  return teil
    // „O'Neil“ ist ein Wort.
    .replace(/['’`]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !TITEL.has(w))
    .map(lautform);
}

const NAMENSZUSATZ = new Set(["von", "van", "vom", "zu", "zum", "zur", "der", "den", "de", "del", "della", "di", "da", "dos", "du", "la", "le", "ten", "ter"]);

/**
 * Vor- und Nachname in der Schreibweise des Namens, ohne Titel und Anrede: „Dr. Max von Muster“ →
 * „Max“ und „von Muster“, „Muster, Max“ (Register) ebenso. Ein einzelnes Wort gilt als Nachname.
 */
export function namenTrennen(name: string | null | undefined): { vorname: string; nachname: string } {
  const titel = (wort: string, i: number, alle: string[]): boolean => {
    const teile = falten(wort).split(/[^a-z0-9]+/).filter(Boolean);
    if (teile.length === 0) return true;
    // „Ma“ und „Ba“ am Ende sind Nachnamen, „MA“ und „B.A.“ Abschluesse.
    if (i > 0 && i === alle.length - 1 && !/\.|[A-Z].*[A-Z]/.test(wort)) return false;
    return TITEL.has(teile.join("")) || teile.every((t) => TITEL.has(t));
  };
  const woerter = (s: string): string[] => s.split(/\s+/).filter(Boolean).filter((w, i, alle) => !titel(w, i, alle));
  const s = (name ?? "").replace(/\([^)]*\)/g, " ").replace(/\bh\.?\s*c\.(?=\s|$)/gi, " ").trim();
  const komma = s.indexOf(",");
  const vorn = woerter(komma > 0 ? s.slice(0, komma) : s);
  const hinten = komma > 0 ? woerter(s.slice(komma + 1)) : [];
  if (hinten.length > 0) return { vorname: hinten.join(" "), nachname: vorn.join(" ") };
  let i = Math.max(0, vorn.length - 1);
  while (i > 1 && NAMENSZUSATZ.has(vorn[i - 1]!.toLowerCase())) i--;
  return { vorname: vorn.slice(0, i).join(" "), nachname: vorn.slice(i).join(" ") };
}

// Der Reiter „Personen“ vergleicht bei grossen Firmen jeden mit jedem; zerlegt wird jeder Name nur einmal.
const zerlegt = new Map<string, string[]>();

/** Namensteile in Lesefolge, ohne Titel und Schreibvarianten; „Müller, Hans“ wird gedreht. */
export function namensTeile(name: string | null | undefined): string[] {
  const roh = name ?? "";
  const da = zerlegt.get(roh);
  if (da) return da;
  const teile = zerlegen(roh);
  if (zerlegt.size > 5000) zerlegt.clear();
  zerlegt.set(roh, teile);
  return teile;
}

function zerlegen(name: string): string[] {
  const s = falten(name);
  const komma = s.indexOf(",");
  const [vorn, hinten] = komma > 0 ? [worte(s.slice(0, komma)), worte(s.slice(komma + 1))] : [worte(s), []];
  // „Max Müller, MBA“: hinter dem Komma steht nur ein Titel, nichts drehen.
  return hinten.length > 0 ? [...hinten, ...vorn] : vorn;
}

const passt = (a: string, b: string): boolean => a === b || (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));

/** Jedes Wort aus `kurz` findet ein eigenes passendes Wort in `lang`; volle Woerter zuerst. null = nein, sonst Zahl der voll gleichen. */
function steckenIn(kurz: string[], lang: string[]): number | null {
  const frei = [...lang];
  let voll = 0;
  for (const w of [...kurz].sort((x, y) => y.length - x.length)) {
    let i = frei.indexOf(w);
    if (i >= 0 && w.length > 1) voll++;
    if (i < 0) i = frei.findIndex((x) => passt(w, x));
    if (i < 0) return null;
    frei.splice(i, 1);
  }
  return voll;
}

export function nameVergleich(a: string | null | undefined, b: string | null | undefined): NamensTreffer {
  const ta = namensTeile(a);
  const tb = namensTeile(b);
  if (ta.length === 0 || tb.length === 0) return "nein";
  if (ta.join(" ") === tb.join(" ")) return "gleich";
  // Ein einzelner Name („Meier“, „Christian“) trifft niemanden sonst.
  if (ta.length < 2 || tb.length < 2 || !ta.some((w) => tb.includes(w))) return "nein";
  if ([...ta].sort().join(" ") === [...tb].sort().join(" ")) return "gleich";
  const [knapp, lang] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // Vornamen in der Schreibweise des anderen Namens; der Nachname (letztes Wort) bleibt, wie er ist.
  const kurz = knapp.map((w, i) => (i < knapp.length - 1 ? (lang.slice(0, -1).find((x) => vornamenForm(x) === vornamenForm(w)) ?? w) : w));
  if (kurz.at(-1) === lang.at(-1) && passt(kurz[0]!, lang[0]!)) {
    const mitte = steckenIn(kurz.slice(1, -1), lang.slice(1, -1));
    // Eine blosse Initiale als erster Vorname reicht nur mit einem voll gleichen weiteren Vornamen.
    if (mitte !== null && (kurz[0] === lang[0] && kurz[0]!.length > 1)) return "gleich";
    if (mitte !== null && mitte > 0) return "gleich";
  }
  const voll = steckenIn(kurz, lang);
  // Mindestens der Nachname muss ausgeschrieben gleich sein.
  return voll !== null && voll >= 1 && lang.includes(kurz.at(-1)!) ? "moeglich" : "nein";
}

/** Wie viele ausgeschriebene Namensteile stimmen? Ordnet mehrere „moeglich“-Treffer. */
function gemeinsame(a: string | null | undefined, b: string | null | undefined): number {
  const tb = namensTeile(b);
  return namensTeile(a).filter((w) => w.length > 1 && tb.includes(w)).length;
}

export const gleicherName = (a: string | null | undefined, b: string | null | undefined): boolean => nameVergleich(a, b) === "gleich";

/** Ein LinkedIn-Profil zum Vergleichen: ohne Land, Sprache, Parameter und Schraegstrich am Ende. */
export function profilSchluessel(url: string | null | undefined): string | null {
  const m = /linkedin\.com\/in\/([^/?#]+)/i.exec(url ?? "");
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!).toLowerCase();
  } catch {
    return m[1]!.toLowerCase();
  }
}

export interface Zuordnung<T> {
  /** Eintraege, die diese Person meinen, in der Reihenfolge der Liste. */
  person: T[];
  /** Vielleicht dieselbe Person: zeigen, nie zuordnen. */
  pruefen: T[];
}

/**
 * Welche Eintraege EINER Firma meinen diese Person? Gleicher Name bei derselben Firma ist dieselbe
 * Person, auch wenn sie mehrfach angelegt ist. Widersprechen sich die Eintraege aber (verschiedene
 * LinkedIn-Profile, „Hans Peter“ und „Hans Georg“ zu „Hans“), sind es womoeglich Namensvettern: Dann
 * bleibt nur, wer genau so heisst, wenn das einer ist; sonst niemand. Die uebrigen stehen unter
 * `pruefen`, die mit den meisten gemeinsamen Namensteilen; fernere („Till“ zu „T. Florian“, wenn es
 * einen Florian gibt) fallen weg.
 */
export function ordneZu<T>(liste: readonly T[], name: string | null | undefined, von: { name: (x: T) => string | null | undefined; profil: (x: T) => string | null | undefined }): Zuordnung<T> {
  const gleich: T[] = [];
  const moeglich: T[] = [];
  for (const x of liste) {
    const v = nameVergleich(von.name(x), name);
    if (v === "gleich") gleich.push(x);
    else if (v === "moeglich") moeglich.push(x);
  }
  const beste = Math.max(0, ...moeglich.map((x) => gemeinsame(von.name(x), name)));
  const nah = moeglich.filter((x) => gemeinsame(von.name(x), name) === beste);
  const profile = new Set(gleich.map((x) => profilSchluessel(von.profil(x))).filter((p) => p !== null));
  const uneinig = profile.size > 1 || gleich.some((x, i) => gleich.slice(i + 1).some((y) => nameVergleich(von.name(x), von.name(y)) !== "gleich"));
  if (!uneinig) return { person: gleich, pruefen: nah };
  const form = namensTeile(name).join(" ");
  const genau = gleich.filter((x) => namensTeile(von.name(x)).join(" ") === form);
  const person = genau.length === 1 ? genau : [];
  return { person, pruefen: [...gleich.filter((x) => !person.includes(x)), ...nah] };
}

// Zentrale Register-Zuordnung (Umsetzungskatalog 2026-12-13, B3): Eine Firma aus
// Google Places, dem Radar, einem LinkedIn-Lead oder dem Chat bekommt ihre
// Registerfirma ueber DIESELBE Suche, die der Nutzer in der Stammdaten-Suche sieht,
// und danach ueber feste Stufen. Befund Patrick 2026-12-13: AVA legte Firmen als
// „ohne Registereintrag“ an, die man per Hand sofort fand. Ursachen:
//   - die Kandidatensuche verlangte alle Namenswoerter UND den Ort (Places-Name
//     „Löseke & Marx Maschinen- & Anlagenbau GmbH“ fand „Löseke & Marx GmbH“ nie),
//   - alle Stufen verlangten „am Ort“, der Ort kommt aber aus Google Places
//     („Hilter am Teutoburger Wald“ gegen „Hilter a.T.W.“ im Register),
//   - Komplementaer-/Verwaltungsfirmen machten jeden Namen mehrdeutig
//     („Polypack GmbH & Co.KG“ gegen Betriebs- und Verwaltungs-GmbH).
//
// Grundsatz bleibt (2026-11-09): Ein gleicher Ort allein oder ein Wort wie „GmbH“
// reicht nie. Jede Zuordnung braucht einen Namensbezug, weiche Stufen tragen einen
// Hinweis, mehrdeutige Faelle gehen als Auswahl zurueck statt als Firma ohne Register.

/** Ein Treffer der Stammdaten-Suche. */
export interface RegisterKandidat {
  companyId: string;
  name: string;
  location?: string | null;
  registerStatus?: string | null;
  country?: string | null;
}

export interface ZuordnungsAnfrage {
  name: string;
  ort?: string | null;
  land?: string | null;
  website?: string | null;
  /** Firmenname laut Impressum der Website; Google und Karte nennen oft nur „Braun“ statt „Gottfried Braun GmbH“. */
  impressumName?: string | null;
}

export type ZuordnungsStufe = "website" | "exakt" | "kernname" | "aehnlich" | "name_im_land" | "kernname_im_land";

export interface Zuordnung {
  companyId: string | null;
  name: string | null;
  ort: string | null;
  stufe: ZuordnungsStufe | null;
  /** Kandidaten zur Auswahl, wenn keine Stufe eindeutig war (hoechstens 5). */
  mehrdeutig: Array<{ companyId: string; name: string; ort: string | null }>;
  /** Satz fuer den Nutzer bei weichen Stufen; null bei exakter Zuordnung oder keinem Treffer. */
  hinweis: string | null;
}

const RECHTSFORM = new Set(
  (
    "gmbh mbh ag kg kgaa ohg gbr ug ek ev eg se co cokg haftungsbeschraenkt gesellschaft beschraenkter haftung " +
    "aktiengesellschaft kommanditgesellschaft partg partgmbb ltd limited plc llp inc corp sa sarl sagl bv nv asa oy oyj ab aps " +
    "und u mit der die das"
  ).split(" "),
);

/**
 * Woerter, die eine Neben- statt der Betriebsgesellschaft kennzeichnen. Fehlen sie im
 * gesuchten Namen, verliert ein Kandidat mit ihnen gegen einen ohne (Komplementaer-GmbH,
 * Besitz- und Vermietungsfirmen neben der eigentlichen Firma).
 */
const NEBENFIRMA = new Set(
  (
    "verwaltung verwaltungs verwaltungsgesellschaft beteiligung beteiligungs beteiligungsgesellschaft holding komplementaer " +
    "vermietung vermietungs grundstueck grundstuecks grundbesitz immobilien besitz besitzgesellschaft vermoegensverwaltung " +
    "vermoegensverwaltungs management geschaeftsfuehrung verwaltungsges"
  ).split(" "),
);

/** Erste Ortswoerter, die allein nichts unterscheiden („Bad Oeynhausen“ ≠ „Bad Salzuflen“). */
const ORT_VORSILBE = new Set(["bad", "sankt", "st", "neu", "alt", "gross", "klein", "ober", "unter", "nieder", "hohen", "am", "an", "im", "auf"]);

export function falten(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
}

/** Alle Woerter des Namens inklusive Rechtsform, fuer den exakten Vergleich. */
export function vollName(name: string): string {
  return falten(name)
    .replace(/&/g, " und ")
    .replace(/\bu\.\s/g, " und ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join(" ");
}

/** Wortbestandteile des Namens ohne Rechtsform und Fuellwoerter (wie im Desktop). */
export function kernWoerter(name: string): string[] {
  return falten(name)
    .replace(/e\.\s*k\./g, " ek ")
    .replace(/e\.\s*v\./g, " ev ")
    .replace(/&/g, " und ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !RECHTSFORM.has(w));
}

function abstand(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

function wortGleich(w: string, v: string): boolean {
  return v === w || (w.length >= 5 && v.length >= 5 && abstand(w, v) <= 1);
}

/** Aehnlich: alle Kernwoerter des kuerzeren Namens kommen im laengeren vor, mindestens ein Wort ab 3 Zeichen. */
export function aehnlich(a: string[], b: string[]): boolean {
  const [kurz, lang] = a.length <= b.length ? [a, b] : [b, a];
  if (kurz.length === 0 || !kurz.some((w) => w.length >= 3)) return false;
  return kurz.every((w) => lang.some((v) => wortGleich(w, v)));
}

export function namensVerwandt(gesucht: string[], kandidat: string[]): boolean {
  return (gesucht.length > 0 && gesucht.join(" ") === kandidat.join(" ")) || aehnlich(gesucht, kandidat);
}

function ortWoerter(o: string | null | undefined): string[] {
  return falten(o ?? "")
    .replace(/\(.*?\)/g, " ")
    .replace(/\d+/g, " ")
    .split(/[^a-z]+/)
    .filter((w) => w.length > 0 && w !== "ot" && w !== "ortsteil")
    .map((w) => (w === "st" ? "sankt" : w));
}

/** Kern des Orts: das erste Wort, bei „Bad …“, „Sankt …“, „Neu …“ die ersten zwei. */
export function ortKern(o: string | null | undefined): string {
  const w = ortWoerter(o);
  if (w.length === 0) return "";
  return ORT_VORSILBE.has(w[0]!) && w.length > 1 ? `${w[0]} ${w[1]}` : w[0]!;
}

/**
 * Selber Ort, tolerant fuer Ortsteile und Abkuerzungen: „Paderborn-Sennelager“ ~
 * „Paderborn“, „Hilter am Teutoburger Wald“ ~ „Hilter a.T.W.“, „Frankfurt a. M.“ ~
 * „Frankfurt am Main“, „St. Ingbert“ ~ „Sankt Ingbert“. Gleicher Ortskern genuegt.
 */
export function ortPasst(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = ortKern(a);
  const kb = ortKern(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const x = ortWoerter(a).join(" ");
  const y = ortWoerter(b).join(" ");
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
}

function istNebenfirma(kandidat: string[], gesucht: string[]): boolean {
  const g = new Set(gesucht);
  return kandidat.some((w) => NEBENFIRMA.has(w) && !g.has(w));
}

/** Unter mehreren gleich guten Kandidaten die Betriebsgesellschaft, wenn genau eine uebrig bleibt. */
function ohneNebenfirmen<K extends RegisterKandidat>(passend: K[], gesucht: string[]): K[] {
  if (passend.length < 2) return passend;
  const haupt = passend.filter((k) => !istNebenfirma(kernWoerter(k.name), gesucht));
  return haupt.length >= 1 ? haupt : passend;
}

/** Fuer einen anderen Ort braucht es mindestens zwei Kernwoerter („Polypack GmbH“ gibt es in mehreren Registerbezirken). */
function unterscheidend(kern: string[]): boolean {
  return kern.filter((w) => w.length >= 3).length >= 2;
}

/**
 * Koennte ein Kandidat an einem ANDEREN Ort die gesuchte Firma sein? Nur dann gehoert er zur
 * Auswahl: gleicher Kernname, oder der kuerzere Name steckt woertlich im laengeren und beide teilen
 * mindestens zwei Woerter. Frueher reichte ein aehnlich geschriebenes Wort irgendwo in Deutschland
 * („Areus Engineering“, Herrenberg, gegen „Artus GmbH“, Bad Woerishofen, Befund 2026-12-30): Fast
 * jede Firma ohne Registertreffer galt damit als mehrdeutig, blieb fuer immer liegen und wurde
 * auch nie ueber ihre Website angelegt.
 */
function vielleichtDieselbe(gesucht: string[], kandidat: string[]): boolean {
  if (gesucht.join(" ") === kandidat.join(" ")) return true;
  const [kurz, lang] = gesucht.length <= kandidat.length ? [gesucht, kandidat] : [kandidat, gesucht];
  return unterscheidend(kurz) && kurz.every((w) => lang.includes(w));
}

function landPasst(k: RegisterKandidat, land: string): boolean {
  return (k.country ?? "DE").toUpperCase() === land;
}

function ergebnis(k: RegisterKandidat, stufe: ZuordnungsStufe, gesucht: ZuordnungsAnfrage): Zuordnung {
  const ziel = `${k.name}${k.location ? ` (${k.location})` : ""}`;
  const hinweis =
    stufe === "exakt" || stufe === "website"
      ? null
      : stufe === "kernname"
        ? `„${gesucht.name}“ → ${ziel}: Schreibweise oder Rechtsform weicht ab.`
        : stufe === "aehnlich"
          ? `„${gesucht.name}“ → ${ziel}: nur ähnlicher Name, bitte prüfen.`
          : `„${gesucht.name}“ → ${ziel}: gleicher Name, Sitz laut Register ${k.location ?? "unbekannt"}${gesucht.ort ? ` statt ${gesucht.ort}` : ""}.`;
  return { companyId: k.companyId, name: k.name, ort: k.location ?? null, stufe, mehrdeutig: [], hinweis };
}

function keine(mehrdeutig: RegisterKandidat[]): Zuordnung {
  return {
    companyId: null,
    name: null,
    ort: null,
    stufe: null,
    mehrdeutig: mehrdeutig.slice(0, 5).map((k) => ({ companyId: k.companyId, name: k.name, ort: k.location ?? null })),
    hinweis: null,
  };
}

/**
 * Stufen, in dieser Reihenfolge; die erste eindeutige gewinnt:
 *   website        genau eine Registerfirma traegt diese Website
 *   exakt          voller Name gleich, selber Ort
 *   kernname       Name ohne Rechtsform gleich, selber Ort
 *   aehnlich       aehnlicher Name, selber Ort (Betriebs- vor Nebengesellschaft)
 *   name_im_land   voller Name gleich, im Land genau einmal (anderer Ort, z. B. Sitz ≠ Betriebsstaette)
 *   kernname_im_land  Kernname gleich, im Land genau einmal, gleicher Ortskern fehlt nur bei Abkuerzungen
 * Sonst: keine Zuordnung. Zur Auswahl stehen Kandidaten von anderen Orten nur, wenn es wirklich
 * dieselbe Firma sein kann (vielleichtDieselbe); ohne bekannten Ort alle mit verwandtem Namen.
 */
export function ordneZu(anfrage: ZuordnungsAnfrage, kandidatenRoh: RegisterKandidat[], websiteFirmen: RegisterKandidat[] = []): Zuordnung {
  const land = (anfrage.land ?? "DE").toUpperCase();
  const register = (k: RegisterKandidat) => !k.companyId.startsWith("WEB_") && landPasst(k, land) && k.registerStatus !== "CLOSED";
  const eindeutig = new Map<string, RegisterKandidat>();
  for (const k of kandidatenRoh) if (register(k) && !eindeutig.has(k.companyId)) eindeutig.set(k.companyId, k);
  const kandidaten = [...eindeutig.values()];
  const kern = kernWoerter(anfrage.name);
  const voll = vollName(anfrage.name);
  const verwandt = kandidaten.filter((k) => namensVerwandt(kern, kernWoerter(k.name)));

  const web = websiteFirmen.filter(register);
  if (web.length === 1) return ergebnis(web[0]!, "website", anfrage);
  if (web.length > 1) {
    const mitNamen = ohneNebenfirmen(web.filter((k) => namensVerwandt(kern, kernWoerter(k.name))), kern);
    if (mitNamen.length === 1) return ergebnis(mitNamen[0]!, "website", anfrage);
  }
  if (kern.length === 0) return keine([]);

  const amOrt = anfrage.ort ? kandidaten.filter((k) => ortPasst(k.location, anfrage.ort)) : [];
  const exakt = amOrt.filter((k) => vollName(k.name) === voll);
  if (exakt.length === 1) return ergebnis(exakt[0]!, "exakt", anfrage);
  const kernGleich = ohneNebenfirmen(amOrt.filter((k) => kernWoerter(k.name).join(" ") === kern.join(" ")), kern);
  if (kernGleich.length === 1) return ergebnis(kernGleich[0]!, "kernname", anfrage);
  if (kernGleich.length > 1) return keine(kernGleich);
  const aehnlichAmOrt = ohneNebenfirmen(amOrt.filter((k) => aehnlich(kern, kernWoerter(k.name))), kern);
  if (aehnlichAmOrt.length === 1) return ergebnis(aehnlichAmOrt[0]!, "aehnlich", anfrage);
  if (aehnlichAmOrt.length > 1) return keine(aehnlichAmOrt);

  // Anderer Ort: nur mit gleichem Namen, mindestens zwei Kernwoertern und nur, wenn er im
  // Land eindeutig ist. Kurze Namen wie „Polypack GmbH“ brauchen einen Treffer am Ort.
  const vollGleich = kandidaten.filter((k) => vollName(k.name) === voll);
  if (vollGleich.length === 1 && unterscheidend(kern)) return ergebnis(vollGleich[0]!, "name_im_land", anfrage);
  const kernImLand = ohneNebenfirmen(kandidaten.filter((k) => kernWoerter(k.name).join(" ") === kern.join(" ")), kern);
  if (kernImLand.length === 1 && unterscheidend(kern) && vollGleich.length <= 1) return ergebnis(kernImLand[0]!, "kernname_im_land", anfrage);

  return keine(anfrage.ort ? verwandt.filter((k) => vielleichtDieselbe(kern, kernWoerter(k.name))) : verwandt);
}

/** Suchbegriffe fuer die Stammdaten-Suche: der Name wie im Suchfeld, dazu Kernname mit Ortskern. */
export function suchbegriffe(anfrage: ZuordnungsAnfrage): string[] {
  const kern = kernWoerter(anfrage.name);
  const out = [anfrage.name.trim()];
  const ort = ortKern(anfrage.ort);
  if (kern.length > 0 && ort) out.push(`${kern.slice(0, 3).join(" ")} ${ort}`);
  // Langer Name aus Google Places, kurzer im Register („Löseke & Marx Maschinen- & Anlagenbau“
  // gegen „Löseke & Marx GmbH“): die ersten beiden Kernwoerter allein.
  if (kern.length > 2) out.push(kern.slice(0, 2).join(" "));
  return [...new Set(out.filter((q) => q.length >= 2))];
}

export interface ZuordnungsDienste {
  /** Stammdaten-Suche (dieselbe wie im Suchfeld der App). */
  suche: (q: string, land: string) => Promise<RegisterKandidat[]>;
  /** Registerfirmen, die genau diese Website tragen (mit Name und Ort). */
  websiteFirmen?: (website: string, land: string) => Promise<RegisterKandidat[]>;
}

/** Sucht Kandidaten ueber alle Suchbegriffe und ordnet zu. Suchfehler werfen (nie still „nicht gefunden“). */
export async function zuordnen(anfrage: ZuordnungsAnfrage, dienste: ZuordnungsDienste): Promise<Zuordnung> {
  const land = (anfrage.land ?? "DE").toUpperCase();
  const impressum = (anfrage.impressumName ?? "").trim();
  const mitImpressum = kernWoerter(impressum).length > 0 && vollName(impressum) !== vollName(anfrage.name);
  const begriffe = new Set([...suchbegriffe(anfrage), ...(mitImpressum ? suchbegriffe({ ...anfrage, name: impressum }).slice(0, 2) : [])]);
  const [listen, web] = await Promise.all([
    Promise.all([...begriffe].map((q) => dienste.suche(q, land))),
    anfrage.website && dienste.websiteFirmen ? dienste.websiteFirmen(anfrage.website, land).catch(() => []) : Promise.resolve([]),
  ]);
  const treffer = listen.flat();
  const nachName = ordneZu({ ...anfrage, land }, treffer, web);
  if (!mitImpressum) return nachName;
  // Das Impressum nennt den rechtlichen Namen, also zaehlt es zuerst. Ein sicherer Treffer am Ort
  // schlaegt aber jeden an einem anderen (im Impressum steht manchmal die Konzernmutter).
  const nachImpressum = ordneZu({ ...anfrage, name: impressum, land }, treffer, web);
  for (const z of [nachImpressum, nachName]) if (z.stufe === "website" || z.stufe === "exakt" || z.stufe === "kernname") return z;
  for (const z of [nachImpressum, nachName]) if (istSicher(z)) return z;
  return nachImpressum.mehrdeutig.length > 0 ? nachImpressum : nachName;
}

/** Stufen, die ohne Rueckfrage uebernommen werden duerfen (alle ausser „keine“). */
export function istSicher(z: Zuordnung): boolean {
  return z.companyId !== null && z.stufe !== null;
}

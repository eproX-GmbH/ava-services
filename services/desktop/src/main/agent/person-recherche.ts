// Gezielte Recherche nach EINER Person (PM-2026-0061, docs/PLAN_PERSONEN_RECHERCHE.md): Abfragen
// bauen, Suchtreffer bewerten, Ergebnis einordnen. Reine Logik ohne Netz, damit sie mit
// gespeicherten Treffern pruefbar ist; das Werkzeug `person_recherche` (tools/companies.ts) holt
// die Treffer und legt den Kontakt an.
//
// Grundsatz: Ein Treffer zaehlt nur, wenn Name UND Firma belegt sind. Ein Namensvetter bei einer
// anderen Firma ist kein Fund; lieber "nicht gefunden" als die falsche Person.
//
// Namen: Das Register fuehrt alle Vornamen ("Markus Heinrich Hemmen"), ein Profil meist nur den
// Rufnamen ("Markus Hemmen", Slug markus-hemmen). Der Name gilt deshalb als belegt, wenn der
// Nachname und der ERSTE Vorname dastehen. Steht nur ein anderer Vorname beim Nachnamen
// ("Heinrich Hemmen"), kann es der Vater sein: nie automatisch, hoechstens zur Auswahl.

import { kernWoerter } from "../discovery/namensabgleich";

export interface SuchTreffer {
  title?: string | null;
  link?: string | null;
  snippet?: string | null;
}

export type FundArt = "linkedin" | "xing" | "website" | "web";

export interface Fund {
  art: FundArt;
  url: string;
  titel: string | null;
  /** Rolle aus dem Treffer, soweit erkennbar. */
  rolle: string | null;
  /** Veroeffentlichte Adresse der Person an der Firmendomain, falls im Treffer genannt. */
  email: string | null;
  /** true = alle Vornamen und der Nachname belegt; false = nur ein Vorname und der Nachname. */
  nameVoll: boolean;
  /** true = beim Nachnamen steht nur ein ANDERER als der erste Vorname ("Heinrich Hemmen" zu
   *  "Markus Heinrich Hemmen"). Kein Beleg fuer die Person: nur Profile, nur zur Auswahl. */
  andererVorname: boolean;
}

export interface Auswertung {
  /** eindeutig = genau ein Profil oder nur Fundstellen ohne Profil; mehrdeutig = Auswahl noetig. */
  stand: "eindeutig" | "mehrdeutig" | "nicht_gefunden";
  linkedinUrl: string | null;
  xingUrl: string | null;
  /** Gilt fuer das gelieferte Profil (LinkedIn, sonst XING): false = es fuehrt nur Rufname und
   *  Nachname, nicht alle Vornamen aus dem Register. null ohne Profil. */
  nameVoll: boolean | null;
  rolle: string | null;
  email: string | null;
  /** Beste Fundstelle ausserhalb der Profile (Firmenwebsite vor freiem Web). */
  belegUrl: string | null;
  belege: Fund[];
  /** Profile zur Auswahl, nie automatisch zugeordnet. Bei "mehrdeutig": die infrage kommenden
   *  Profile (voller Name zuerst). Bei "eindeutig" ohne LinkedIn-Profil: Profile, die nur einen
   *  anderen Vornamen tragen (andererVorname). */
  kandidaten: Fund[];
}

const falten = (v: string): string =>
  v
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const TITEL = new Set(["dr", "prof", "dipl", "ing", "mag", "mba", "phd", "med", "rer", "nat", "jur", "h", "c"]);
// Partikel gehoeren zum Nachnamen, fehlen aber oft in Profil und Slug: keine Pflichtteile.
const PARTIKEL = new Set(["von", "van", "de", "zu", "der", "den", "vom", "zur", "zum", "und", "dem", "ten", "ter", "del", "della", "di", "da", "dos", "du", "la", "le"]);

/** Namensteile ohne Titel und Einzelbuchstaben ("Dr. Jörg Baumann" → joerg, baumann). */
export function namensTeile(name: string): string[] {
  return falten(name)
    .split(" ")
    .filter((t) => t.length >= 2 && !TITEL.has(t));
}

export interface NamensZerlegung {
  /** Vornamen in der Schreibweise der Eingabe; "Karl-Heinz" bleibt EIN Vorname. */
  vornamen: string[];
  /** Nachname in der Schreibweise der Eingabe, mit Partikeln ("von Palombini", "Müller-Lüdenscheid"). */
  nachname: string;
  /** Gefaltete Teile je Vorname ([["markus"], ["heinrich"]]; "Karl-Heinz" → ["karl", "heinz"]). */
  vornamenTeile: string[][];
  /** Gefaltete Pflichtteile des Nachnamens: bei Doppelnamen beide Haelften, ohne Partikel. */
  nachnameTeile: string[];
  /** Erster Vorname + Nachname ("Markus Hemmen"): so steht die Person meist im Profil. */
  kurzname: string;
}

/** Zerlegt einen Personennamen: Nachname = letzter Teil samt Partikeln davor ("von Palombini"),
 *  Vornamen = alles davor; Titel und Einzelbuchstaben fallen weg. Die Registerschreibweise
 *  "Hemmen, Markus Heinrich" wird erkannt (Nachname vor dem Komma). */
export function namenZerlegen(name: string): NamensZerlegung {
  type Wort = { roh: string; teile: string[] };
  const woerter = (s: string): Wort[] =>
    s
      .split(/\s+/)
      .map((w) => ({ roh: w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""), teile: namensTeile(w) }))
      .filter((w) => w.teile.length > 0);
  const istPartikel = (w: Wort) => w.teile.length === 1 && PARTIKEL.has(w.teile[0]!);
  const [vorKomma = "", nachKomma = ""] = name.split(",");
  const vorn = woerter(vorKomma);
  const hinten = woerter(nachKomma);
  let vor: Wort[];
  let nach: Wort[];
  if (vorn.length > 0 && hinten.length > 0) {
    // Ein Zusatz hinter dem Komma, der nur Titel traegt ("Markus Hemmen, MBA"), landet nicht hier.
    vor = hinten;
    nach = vorn;
  } else {
    const w = vorn.length > 0 ? vorn : hinten;
    // Partikel vor dem letzten Teil gehoeren zum Nachnamen; der erste Teil bleibt immer Vorname.
    let i = Math.max(w.length - 1, 0);
    while (i > 1 && istPartikel(w[i - 1]!)) i--;
    vor = w.slice(0, i);
    nach = w.slice(i);
  }
  const alle = nach.flatMap((w) => w.teile);
  const pflicht = alle.filter((t) => !PARTIKEL.has(t));
  const nachname = nach.map((w) => w.roh).join(" ");
  return {
    vornamen: vor.map((w) => w.roh),
    nachname,
    vornamenTeile: vor.map((w) => w.teile),
    nachnameTeile: pflicht.length > 0 ? pflicht : alle,
    kurzname: (vor[0] ? `${vor[0].roh} ${nachname}` : nachname).replace(/"/g, ""),
  };
}

export type NamensBeleg = "voll" | "rufname" | "anderer_vorname";

/** Wie weit ein Text oder Slug den Namen belegt; `hat` prueft EINEN gefalteten Namensteil.
 *  voll = alle Vornamen + Nachname, rufname = erster Vorname + Nachname, anderer_vorname = nur ein
 *  spaeterer Vorname + Nachname (kein Beleg fuer die Person), null = der Name steht nicht da. */
export function namensBeleg(z: Pick<NamensZerlegung, "vornamenTeile" | "nachnameTeile">, hat: (teil: string) => boolean): NamensBeleg | null {
  if (!z.nachnameTeile.every(hat)) return null;
  const [erster = [], ...weitere] = z.vornamenTeile;
  if (!erster.every(hat)) return weitere.some((v) => v.length > 0 && v.every(hat)) ? "anderer_vorname" : null;
  return weitere.every((v) => v.every(hat)) ? "voll" : "rufname";
}

/** Domain ohne www, klein ("https://www.zimmer-group.com/de" → zimmer-group.com). */
export function domainVon(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const h = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, "");
    return h.includes(".") ? h : null;
  } catch {
    return null;
  }
}

/** Rufname der Firma fuer die Suche: Kernwoerter ohne Rechtsform ("Zimmer GmbH" → "Zimmer"). */
export function rufname(firma: string): string {
  const w = kernWoerter(firma);
  return (w.length > 0 ? w.slice(0, 3).join(" ") : firma).trim();
}

/** Zusatzabfrage fuer LinkedIn mit erstem Vornamen + Nachname ("Markus Hemmen" zu "Markus Heinrich
 *  Hemmen"); null bei nur einem Vornamen, dann deckt die Abfrage mit vollem Namen alles ab. */
export function zusatzAnfrage(a: { name: string; firma: string }): string | null {
  const z = namenZerlegen(a.name);
  return z.vornamen.length > 1 ? `site:linkedin.com/in "${z.kurzname}" "${rufname(a.firma).replace(/"/g, "")}"` : null;
}

/** Lohnt die Zusatzabfrage noch? Nur, solange die Treffer zum vollen Namen kein LinkedIn-Profil
 *  der Person belegen (ein Profil mit anderem Vornamen zaehlt dabei nicht). */
export function zusatzAnfrageNoetig(funde: Fund[]): boolean {
  return !funde.some((x) => x.art === "linkedin" && !x.andererVorname);
}

/** Hoechstens vier gezielte Abfragen: LinkedIn, XING, Website der Firma, freies Web. Bei mehreren
 *  Vornamen hoechstens fuenf: an zweiter Stelle steht dann die Zusatzabfrage (`zusatzAnfrage`),
 *  die der Aufrufer ueberspringt, wenn die erste schon ein Profil brachte (`zusatzAnfrageNoetig`). */
export function suchAnfragen(a: { name: string; firma: string; domain?: string | null; ort?: string | null }): string[] {
  const name = a.name.replace(/"/g, "").trim();
  const ruf = rufname(a.firma).replace(/"/g, "");
  const kurz = zusatzAnfrage(a);
  const q = [`site:linkedin.com/in "${name}" "${ruf}"`, ...(kurz ? [kurz] : []), `site:xing.com/profile "${name}" "${ruf}"`];
  if (a.domain) q.push(`site:${a.domain} "${name}"`);
  q.push(`"${name}" "${ruf}"${a.ort ? ` ${a.ort.replace(/"/g, "")}` : ""}`);
  return q;
}

function profilUrl(link: string, art: "linkedin" | "xing"): string | null {
  try {
    const u = new URL(link);
    const host = u.hostname.toLowerCase();
    if (art === "linkedin") {
      if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
      const m = /^\/in\/([^/]+)/.exec(u.pathname);
      const slug = m?.[1] ? decodeURIComponent(m[1]).trim().toLowerCase() : "";
      // Mitglieds-Kennungen (/in/ACwAA…) sind keine Profile.
      if (!slug || /^ac[owy]a[a-z0-9_-]{25,}$/i.test(slug)) return null;
      return `https://www.linkedin.com/in/${encodeURIComponent(slug)}`;
    }
    if (host !== "xing.com" && !host.endsWith(".xing.com")) return null;
    const m = /^\/profile\/([^/]+)/.exec(u.pathname);
    return m?.[1] ? `https://www.xing.com/profile/${m[1]}` : null;
  } catch {
    return null;
  }
}

/** Rolle aus einem Profil-Titel: "Jörg Baumann – Leiter Einkauf – Zimmer Group | LinkedIn". */
export function rolleAusTitel(titel: string | null | undefined, name: string, firma: string): string | null {
  if (!titel) return null;
  const ohneSeite = titel.replace(/\s*[|–-]\s*(LinkedIn|XING)\s*$/i, "");
  const teile = ohneSeite.split(/\s+[–—-]\s+|\s+\|\s+/).map((t) => t.trim()).filter(Boolean);
  const z = namenZerlegen(name);
  const f = kernWoerter(firma);
  for (const t of teile) {
    const g = falten(t).split(" ");
    if (z.nachnameTeile.length > 0 && namensBeleg(z, (x) => g.includes(x))) continue; // der Name selbst, auch nur mit Rufname ("Markus Hemmen")
    if (f.length > 0 && f.every((x) => g.includes(x)) && g.length <= f.length + 2) continue; // die Firma selbst
    // "Leiter Einkauf bei Zimmer Group" → Rolle ohne Firmenteil
    const rolle = t.replace(/\s+(bei|at|@)\s+.+$/i, "").trim();
    if (rolle.length >= 3 && rolle.length <= 120 && /[a-zäöü]/i.test(rolle)) return rolle;
  }
  return null;
}

const RANG: Record<NamensBeleg, number> = { voll: 3, rufname: 2, anderer_vorname: 1 };

/** Bewertet Suchtreffer: nur Treffer, in denen Name UND Firma belegt sind. Der Name ist belegt mit
 *  Nachname + erstem Vornamen (`nameVoll` sagt, ob alle Vornamen dastehen). Profile, die nur einen
 *  anderen Vornamen tragen, kommen mit `andererVorname` zurueck und sind nur zur Auswahl gedacht. */
export function trefferBewerten(treffer: SuchTreffer[], a: { name: string; firma: string; domain?: string | null }): Fund[] {
  const z = namenZerlegen(a.name);
  const f = kernWoerter(a.firma);
  const domain = domainVon(a.domain ?? null);
  if (z.nachnameTeile.length === 0) return [];
  const gesehen = new Map<string, Fund>();
  const out: Fund[] = [];
  for (const t of treffer) {
    const link = (t.link ?? "").trim();
    if (!/^https?:\/\//i.test(link)) continue;
    const text = falten(`${t.title ?? ""} ${t.snippet ?? ""}`);
    const worte = new Set(text.split(" "));
    const host = domainVon(link);
    const linkedin = profilUrl(link, "linkedin");
    const xing = profilUrl(link, "xing");
    // Andere Seiten der Netzwerke (Mitglieds-Kennungen, Firmenseiten, Beitraege) sind kein Beleg fuer die Person.
    if (!linkedin && !xing && host && /(^|\.)(linkedin|xing)\.com$/.test(host)) continue;
    const slug = falten(decodeURIComponent((linkedin ?? xing ?? "").split(/\/(?:in|profile)\//)[1] ?? ""));
    // "Jörg" steht in Treffern als Jörg, Joerg oder Jorg: beide Schreibweisen des Namensteils gelten.
    const formen = (x: string) => [x, x.replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u")];
    const slugEng = slug.replace(/ /g, "");
    // Im Text ODER im Slug (nie halb und halb); die staerkere Angabe zaehlt.
    const imText = namensBeleg(z, (x) => formen(x).some((v) => worte.has(v)));
    const imSlug = slug === "" ? null : namensBeleg(z, (x) => formen(x).some((v) => slugEng.includes(v)));
    const beleg = (imText ? RANG[imText] : 0) >= (imSlug ? RANG[imSlug] : 0) ? imText : imSlug;
    if (!beleg) continue;
    // Nur ein anderer Vorname: als Profil hoechstens zur Auswahl, als Seite kein Beleg fuer die Person.
    if (beleg === "anderer_vorname" && !linkedin && !xing) continue;
    const aufFirmenseite = Boolean(domain && host && (host === domain || host.endsWith(`.${domain}`)));
    // Heisst die Firma wie die Person ("Hemmen GmbH", Kernwort = Nachname), belegt der Name die
    // Firma nicht: "Markus Hemmen – Vertrieb – Nordland Papier" waere sonst ein Treffer. Dann
    // zaehlt nur der ganze Firmenname als Wortfolge (oder Firmenseite bzw. Domain, siehe unten).
    const namensWorte = new Set([...z.vornamenTeile.flat(), ...z.nachnameTeile]);
    const firmaNurName = f.length > 0 && f.every((x) => namensWorte.has(x));
    const firmaImText = f.length > 0 && (firmaNurName ? ` ${text} `.includes(` ${falten(a.firma)} `) : f.every((x) => worte.has(x)));
    const domainImText = Boolean(domain && `${t.title ?? ""} ${t.snippet ?? ""}`.toLowerCase().includes(domain));
    if (!aufFirmenseite && !firmaImText && !domainImText) continue;
    const art: FundArt = linkedin ? "linkedin" : xing ? "xing" : aufFirmenseite ? "website" : "web";
    const url = linkedin ?? xing ?? link;
    const schon = gesehen.get(url);
    if (schon) {
      // Dieselbe Fundstelle aus einer weiteren Abfrage: die staerkere Namensangabe gilt.
      if (beleg === "voll") schon.nameVoll = true;
      if (beleg !== "anderer_vorname") schon.andererVorname = false;
      continue;
    }
    // Veroeffentlichte Adresse: nur an der Firmendomain und nur, wenn der Nachname im Lokalteil steht.
    let email: string | null = null;
    if (domain && beleg !== "anderer_vorname") {
      const nach = z.nachnameTeile[z.nachnameTeile.length - 1]!;
      for (const m of `${t.title ?? ""} ${t.snippet ?? ""}`.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
        const [lokal, d] = m[0].toLowerCase().split("@") as [string, string];
        if ((d === domain || d.endsWith(`.${domain}`)) && falten(lokal).replace(/ /g, "").includes(nach)) email = m[0].toLowerCase();
      }
    }
    const fund: Fund = {
      art,
      url,
      titel: t.title?.trim() || null,
      rolle: linkedin || xing ? rolleAusTitel(t.title, a.name, a.firma) : null,
      email,
      nameVoll: beleg === "voll",
      andererVorname: beleg === "anderer_vorname",
    };
    gesehen.set(url, fund);
    out.push(fund);
  }
  return out;
}

/** Ordnet die Funde ein: genau ein LinkedIn-Profil → eindeutig; mehrere → Auswahl; sonst Fundstellen.
 *  Ein Profil mit vollem Namen hat Vorrang vor Profilen, die nur Rufname + Nachname tragen; zwei
 *  Profile gleichen Rangs sind mehrdeutig. Profile mit nur einem anderen Vornamen (`andererVorname`)
 *  werden nie zugeordnet und zaehlen nicht als Beleg: Sie stehen hoechstens unter `kandidaten`. */
export function auswerten(funde: Fund[]): Auswertung {
  const sicher = funde.filter((x) => !x.andererVorname);
  const profile = (art: FundArt) => {
    const alle = sicher.filter((x) => x.art === art);
    const voll = alle.filter((x) => x.nameVoll);
    const fraglich = funde.filter((x) => x.art === art && x.andererVorname);
    return { beste: voll.length > 0 ? voll : alle, wahl: [...voll, ...alle.filter((x) => !x.nameVoll), ...fraglich] };
  };
  const linkedin = profile("linkedin");
  const xing = profile("xing");
  const seiten = [...sicher.filter((x) => x.art === "website"), ...sicher.filter((x) => x.art === "web")];
  const email = sicher.find((x) => x.email)?.email ?? null;
  const rolle = [...linkedin.beste, ...xing.beste].find((x) => x.rolle)?.rolle ?? null;
  const basis = { rolle, email, belegUrl: seiten[0]?.url ?? null, belege: sicher.slice(0, 8) };
  const keins = { linkedinUrl: null, xingUrl: null, nameVoll: null };
  if (linkedin.beste.length > 1) return { ...basis, ...keins, stand: "mehrdeutig", kandidaten: linkedin.wahl.slice(0, 6) };
  if (linkedin.beste.length === 0 && xing.beste.length > 1) return { ...basis, ...keins, stand: "mehrdeutig", kandidaten: xing.wahl.slice(0, 6) };
  const li = linkedin.beste[0] ?? null;
  const xi = xing.beste.length === 1 ? xing.beste[0]! : null;
  // Kein Profil der Person, aber eines mit anderem Vornamen bei derselben Firma: nur zur Auswahl.
  const fraglich = li ? [] : [...linkedin.wahl, ...(xi ? [] : xing.wahl)].slice(0, 6);
  if (sicher.length === 0) return { ...basis, ...keins, stand: fraglich.length > 0 ? "mehrdeutig" : "nicht_gefunden", kandidaten: fraglich };
  return { ...basis, stand: "eindeutig", linkedinUrl: li?.url ?? null, xingUrl: xi?.url ?? null, nameVoll: (li ?? xi)?.nameVoll ?? null, kandidaten: fraglich };
}

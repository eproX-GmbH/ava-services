// Gezielte Recherche nach EINER Person (PM-2026-0061, docs/PLAN_PERSONEN_RECHERCHE.md): Abfragen
// bauen, Suchtreffer bewerten, Ergebnis einordnen. Reine Logik ohne Netz, damit sie mit
// gespeicherten Treffern pruefbar ist; das Werkzeug `person_recherche` (tools/companies.ts) holt
// die Treffer und legt den Kontakt an.
//
// Grundsatz: Ein Treffer zaehlt nur, wenn Name UND Firma belegt sind. Ein Namensvetter bei einer
// anderen Firma ist kein Fund; lieber "nicht gefunden" als die falsche Person.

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
}

export interface Auswertung {
  /** eindeutig = genau ein Profil oder nur Fundstellen ohne Profil; mehrdeutig = Auswahl noetig. */
  stand: "eindeutig" | "mehrdeutig" | "nicht_gefunden";
  linkedinUrl: string | null;
  xingUrl: string | null;
  rolle: string | null;
  email: string | null;
  /** Beste Fundstelle ausserhalb der Profile (Firmenwebsite vor freiem Web). */
  belegUrl: string | null;
  belege: Fund[];
  /** Mehrere Profile mit Name und Firma: zur Auswahl. */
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

/** Namensteile ohne Titel und Einzelbuchstaben ("Dr. Jörg Baumann" → joerg, baumann). */
export function namensTeile(name: string): string[] {
  const TITEL = new Set(["dr", "prof", "dipl", "ing", "mag", "mba", "phd", "med", "rer", "nat", "jur", "h", "c"]);
  return falten(name)
    .split(" ")
    .filter((t) => t.length >= 2 && !TITEL.has(t));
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

/** Hoechstens vier gezielte Abfragen: LinkedIn, XING, Website der Firma, freies Web. */
export function suchAnfragen(a: { name: string; firma: string; domain?: string | null; ort?: string | null }): string[] {
  const name = a.name.replace(/"/g, "").trim();
  const ruf = rufname(a.firma).replace(/"/g, "");
  const q = [`site:linkedin.com/in "${name}" "${ruf}"`, `site:xing.com/profile "${name}" "${ruf}"`];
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
  const n = namensTeile(name);
  const f = kernWoerter(firma);
  for (const t of teile) {
    const g = falten(t).split(" ");
    if (n.length > 0 && n.every((x) => g.includes(x))) continue; // der Name selbst
    if (f.length > 0 && f.every((x) => g.includes(x)) && g.length <= f.length + 2) continue; // die Firma selbst
    // "Leiter Einkauf bei Zimmer Group" → Rolle ohne Firmenteil
    const rolle = t.replace(/\s+(bei|at|@)\s+.+$/i, "").trim();
    if (rolle.length >= 3 && rolle.length <= 120 && /[a-zäöü]/i.test(rolle)) return rolle;
  }
  return null;
}

/** Bewertet Suchtreffer: nur Treffer, in denen Name UND Firma belegt sind. */
export function trefferBewerten(treffer: SuchTreffer[], a: { name: string; firma: string; domain?: string | null }): Fund[] {
  const n = namensTeile(a.name);
  const f = kernWoerter(a.firma);
  const domain = domainVon(a.domain ?? null);
  if (n.length === 0) return [];
  const gesehen = new Set<string>();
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
    const nameBelegt = n.every((x) => formen(x).some((v) => worte.has(v))) || (slug !== "" && n.every((x) => formen(x).some((v) => slugEng.includes(v))));
    if (!nameBelegt) continue;
    const aufFirmenseite = Boolean(domain && host && (host === domain || host.endsWith(`.${domain}`)));
    const firmaImText = f.length > 0 && f.every((x) => worte.has(x));
    const domainImText = Boolean(domain && `${t.title ?? ""} ${t.snippet ?? ""}`.toLowerCase().includes(domain));
    if (!aufFirmenseite && !firmaImText && !domainImText) continue;
    const art: FundArt = linkedin ? "linkedin" : xing ? "xing" : aufFirmenseite ? "website" : "web";
    const url = linkedin ?? xing ?? link;
    if (gesehen.has(url)) continue;
    gesehen.add(url);
    // Veroeffentlichte Adresse: nur an der Firmendomain und nur, wenn der Nachname im Lokalteil steht.
    let email: string | null = null;
    if (domain) {
      const nach = n[n.length - 1]!;
      for (const m of `${t.title ?? ""} ${t.snippet ?? ""}`.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
        const [lokal, d] = m[0].toLowerCase().split("@") as [string, string];
        if ((d === domain || d.endsWith(`.${domain}`)) && falten(lokal).replace(/ /g, "").includes(nach)) email = m[0].toLowerCase();
      }
    }
    out.push({ art, url, titel: t.title?.trim() || null, rolle: linkedin || xing ? rolleAusTitel(t.title, a.name, a.firma) : null, email });
  }
  return out;
}

/** Ordnet die Funde ein: genau ein LinkedIn-Profil → eindeutig; mehrere → Auswahl; sonst Fundstellen. */
export function auswerten(funde: Fund[]): Auswertung {
  const linkedin = funde.filter((x) => x.art === "linkedin");
  const xing = funde.filter((x) => x.art === "xing");
  const seiten = [...funde.filter((x) => x.art === "website"), ...funde.filter((x) => x.art === "web")];
  const email = funde.find((x) => x.email)?.email ?? null;
  const rolle = [...linkedin, ...xing].find((x) => x.rolle)?.rolle ?? null;
  const basis = { rolle, email, belegUrl: seiten[0]?.url ?? null, belege: funde.slice(0, 8) };
  if (linkedin.length > 1) return { ...basis, stand: "mehrdeutig", linkedinUrl: null, xingUrl: null, kandidaten: linkedin.slice(0, 6) };
  if (linkedin.length === 0 && xing.length > 1) return { ...basis, stand: "mehrdeutig", linkedinUrl: null, xingUrl: null, kandidaten: xing.slice(0, 6) };
  if (funde.length === 0) return { ...basis, stand: "nicht_gefunden", linkedinUrl: null, xingUrl: null, kandidaten: [] };
  return { ...basis, stand: "eindeutig", linkedinUrl: linkedin[0]?.url ?? null, xingUrl: xing.length === 1 ? xing[0]!.url : null, kandidaten: [] };
}

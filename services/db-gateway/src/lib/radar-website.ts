// Website aus dem Firmenradar (PM-2026-0064/0065, Patrick, 02.12.2026): Der Radar kannte die
// Website von fuenf Kandidaten (neue-jaeger.de, primus-praezision.de …). Nach der Aufnahme suchte
// die Website-Stufe trotzdem neu nach dem Firmennamen, fand nur Verzeichnisse und LinkedIn und
// meldete "Keine Unternehmenswebseite gefunden": kein Profil, keine Kontakte.
//
// Hat eine Firma noch keine Website, liefert der Radar seine als Vorgabe. Zuordnung streng:
// die vom Radar gemerkte Register-Firma, sonst GENAU EIN Radar-Eintrag mit demselben Namen.

import type pg from "pg";
import { normalizeCompanyName } from "./discovery";

export interface RadarZeile {
  discoveryId: string;
  domain: string | null;
  name: string | null;
  masterCompanyId: string | null;
}

/** Domain eines Radar-Eintrags (Feld domain, sonst die Kennung, die im Radar die Domain ist). */
export function radarDomain(z: Pick<RadarZeile, "discoveryId" | "domain">): string | null {
  const d = (z.domain ?? z.discoveryId ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : null;
}

/** Waehlt den Radar-Eintrag zur Firma; null bei keinem oder mehreren verschiedenen. */
export function radarWahl(zeilen: RadarZeile[], companyId: string, name: string | null): { domain: string; discoveryId: string; weg: "register" | "name" } | null {
  const eindeutig = (liste: RadarZeile[]) => {
    const domains = [...new Set(liste.map(radarDomain).filter((d): d is string => Boolean(d)))];
    if (domains.length !== 1) return null;
    return { domain: domains[0]!, discoveryId: liste.find((z) => radarDomain(z) === domains[0])!.discoveryId };
  };
  const perRegister = eindeutig(zeilen.filter((z) => z.masterCompanyId === companyId));
  if (perRegister) return { ...perRegister, weg: "register" };
  const norm = name ? normalizeCompanyName(name) : "";
  // Sehr kurze Namen ("masa") sind als alleiniger Schluessel zu schwach.
  if (norm.length < 6) return null;
  const perName = eindeutig(zeilen.filter((z) => !z.masterCompanyId && z.name && normalizeCompanyName(z.name) === norm));
  return perName ? { ...perName, weg: "name" } : null;
}

/** Website aus dem Radar fuer eine Firma OHNE gespeicherte Website. */
export async function websiteAusRadar(gateway: pg.Pool, companyId: string, name: string | null): Promise<{ url: string; domain: string; discoveryId: string; weg: "register" | "name" } | null> {
  const norm = name ? normalizeCompanyName(name).slice(0, 300) : "";
  const r = await gateway.query<RadarZeile>(
    `SELECT "discoveryId", domain, name, "masterCompanyId" FROM "DiscoveredCompany"
      WHERE "masterCompanyId" = $1 OR ($2 <> '' AND "nameNormalized" = $2) LIMIT 20`,
    [companyId, norm],
  );
  const w = radarWahl(r.rows, companyId, name);
  return w ? { url: `https://${w.domain}/`, domain: w.domain, discoveryId: w.discoveryId, weg: w.weg } : null;
}

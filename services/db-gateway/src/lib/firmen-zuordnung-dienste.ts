// Anbindung der zentralen Register-Zuordnung (firmen-zuordnung.ts) an die echten
// Quellen: dieselbe Stammdaten-Suche wie das Suchfeld der App (master-data fuzzy
// search) und die Firmen mit bekannter Website (lib/firma-nach-website.ts).

import type { Context } from "hono";
import type pg from "pg";
import { callUpstream } from "./upstream";
import { logger } from "./logger";
import { zuordnen, istSicher, type RegisterKandidat, type ZuordnungsAnfrage, type Zuordnung, type ZuordnungsDienste } from "./firmen-zuordnung";

type Suchtreffer = { companyId: string; name: string; location?: string | null; registerStatus?: string | null; country?: string | null };

export function zuordnungsDienste(c: Context): ZuordnungsDienste {
  return {
    suche: async (q, land) => {
      const u = await callUpstream<{ germanCompanies?: Suchtreffer[]; items?: Suchtreffer[] } | Suchtreffer[]>(c, "masterData", "/api/germany/v1/companies/fuzzy/search", {
        query: { q, limit: 20, country: land },
      });
      const rows = Array.isArray(u) ? u : (u?.germanCompanies ?? u?.items ?? []);
      return rows.map((r) => ({ companyId: r.companyId, name: r.name, location: r.location ?? null, registerStatus: r.registerStatus ?? null, country: r.country ?? null }));
    },
    websiteFirmen: async (website) => {
      const { websiteDomain, firmenMitWebsite } = await import("./firma-nach-website");
      const domain = websiteDomain(website);
      if (!domain) return [];
      const firmen = (await firmenMitWebsite(domain)).filter((f) => !f.companyId.startsWith("WEB_")).slice(0, 5);
      const out: RegisterKandidat[] = [];
      for (const f of firmen) {
        try {
          const m = await callUpstream<{ name?: string; location?: string | null; registerStatus?: string | null; country?: string | null }>(c, "masterData", `/api/germany/v1/companies/${encodeURIComponent(f.companyId)}`);
          if (m?.name) out.push({ companyId: f.companyId, name: m.name, location: m.location ?? null, registerStatus: m.registerStatus ?? null, country: m.country ?? null });
        } catch {
          /* Firma nicht in den Stammdaten: kein Kandidat */
        }
      }
      return out;
    },
  };
}

/** Firmenname laut Impressum je Radar-Treffer (Mini-Profil). Best-effort: ohne ihn zaehlt der Name des Treffers. */
async function impressumNamen(gateway: pg.Pool | undefined, ids: string[]): Promise<Map<string, string>> {
  if (!gateway || ids.length === 0) return new Map();
  try {
    const r = await gateway.query<{ discoveryId: string; name: string }>(
      `SELECT "discoveryId", "profileJson"->>'firmenname' AS name FROM "DiscoveredCompany" WHERE "discoveryId" = ANY($1::text[]) AND COALESCE("profileJson"->>'firmenname', '') <> ''`,
      [ids],
    );
    return new Map(r.rows.map((x) => [x.discoveryId, x.name]));
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[zuordnung] Namen laut Impressum nicht lesbar");
    return new Map();
  }
}

/**
 * Ordnet mehrere Firmen zu (je Firma bis zu fuenf Suchen, hoechstens vier Firmen
 * gleichzeitig). Mit discoveryId merkt sich der Radar-Eintrag eine sichere Zuordnung
 * (masterCompanyId), damit spaeter u. a. die Website aus dem Radar die Firma findet.
 */
export async function zuordnenListe(
  c: Context,
  anfragen: Array<ZuordnungsAnfrage & { discoveryId?: string | null }>,
  gateway?: pg.Pool,
): Promise<Array<Zuordnung & { fehler?: string }>> {
  const dienste = zuordnungsDienste(c);
  const impressum = await impressumNamen(gateway, anfragen.flatMap((a) => (a.discoveryId && !a.impressumName ? [a.discoveryId] : [])));
  const out: Array<Zuordnung & { fehler?: string }> = new Array(anfragen.length);
  let naechste = 0;
  const arbeiter = async () => {
    for (;;) {
      const i = naechste++;
      if (i >= anfragen.length) return;
      const a = anfragen[i]!;
      try {
        out[i] = await zuordnen({ ...a, impressumName: a.impressumName ?? impressum.get(a.discoveryId ?? "") ?? null }, dienste);
        if (gateway && a.discoveryId && istSicher(out[i]!)) {
          await gateway
            .query(`UPDATE "DiscoveredCompany" SET "masterCompanyId" = $1 WHERE "discoveryId" = $2 AND "masterCompanyId" IS NULL`, [out[i]!.companyId, a.discoveryId])
            .catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err), discoveryId: a.discoveryId }, "[zuordnung] masterCompanyId nicht gemerkt"));
        }
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err), name: a.name, discoveryId: a.discoveryId ?? null }, "[zuordnung] Abgleich fehlgeschlagen");
        out[i] = { companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [], hinweis: null, fehler: err instanceof Error ? err.message : String(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, anfragen.length) }, arbeiter));
  return out;
}

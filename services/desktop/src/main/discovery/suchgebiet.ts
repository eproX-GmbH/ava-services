// Gehoert ein Radar-Treffer ins Suchgebiet des Nutzers? (B29, 2026-12-25)
//
// Der Radar-Bestand ist geteilt: In der Liste stehen auch Firmen aus den Gegenden anderer Nutzer.
// Bewertet wird nur, was in einem der Orte des Idealkundenprofils liegt (alle Orte, nicht nur der
// erste). Kandidaten ohne Koordinaten (Registerkanal, manche Google-Treffer) zaehlen ueber ihren Ort.

import type { GatewayClient } from "../agent/gateway-client";
import { ortMitLand } from "./land";

export interface Suchgebiet {
  land: string;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  orte: string[];
}

interface Lage {
  country?: string;
  city: string | null;
  lat?: number | null;
  lon?: number | null;
}

const GILT_MS = 24 * 3600_000;
const gemerkt = new Map<string, { am: number; gebiet: Suchgebiet }>();

const ortsform = (s: string): string => s.trim().toLowerCase().replace(/\s*[(,/].*$/, "");

/** Suchgebiete aus dem Idealkundenprofil. Nicht aufloesbare Orte fehlen; leer = kein Filter moeglich. */
export async function suchgebiete(gateway: GatewayClient, icp: { orte: string[]; radiusKm: number }): Promise<Suchgebiet[]> {
  const ergebnis = await Promise.all(
    icp.orte.map(async (eintrag) => {
      const { ort, land } = ortMitLand(eintrag);
      const schluessel = `${land}|${ort.toLowerCase()}|${icp.radiusKm}`;
      const alt = gemerkt.get(schluessel);
      if (alt && Date.now() - alt.am < GILT_MS) return alt.gebiet;
      try {
        const qs = new URLSearchParams({ near: ort, radiusKm: String(icp.radiusKm), country: land });
        const g = await gateway.request<{ origin: { lat: number; lon: number }; places?: Array<{ name: string }> }>(`/v1/geo/places?${qs.toString()}`);
        // Derselbe Kasten wie im Gateway (kandidatenSeite): etwas grosszuegiger als der Kreis.
        const dLat = icp.radiusKm / 111;
        const dLon = icp.radiusKm / (111 * Math.max(0.2, Math.cos((g.origin.lat * Math.PI) / 180)));
        const gebiet: Suchgebiet = {
          land,
          minLat: g.origin.lat - dLat,
          maxLat: g.origin.lat + dLat,
          minLon: g.origin.lon - dLon,
          maxLon: g.origin.lon + dLon,
          orte: [...new Set([ort, ...(g.places ?? []).map((p) => p.name)].map(ortsform).filter(Boolean))],
        };
        gemerkt.set(schluessel, { am: Date.now(), gebiet });
        return gebiet;
      } catch {
        return null;
      }
    }),
  );
  // Ein Ort gerade nicht aufloesbar: lieber gar nicht filtern, als dessen Firmen auszuschliessen.
  return ergebnis.every((g): g is Suchgebiet => g !== null) ? (ergebnis as Suchgebiet[]) : [];
}

export function imSuchgebiet(k: Lage, gebiete: readonly Suchgebiet[]): boolean {
  if (gebiete.length === 0) return true;
  return gebiete.some((g) => {
    if ((k.country ?? "DE") !== g.land) return false;
    if (typeof k.lat === "number" && typeof k.lon === "number") return k.lat >= g.minLat && k.lat <= g.maxLat && k.lon >= g.minLon && k.lon <= g.maxLon;
    const ort = ortsform(k.city ?? "");
    // Ohne jede Ortsangabe laesst sich nichts ausschliessen.
    if (!ort) return true;
    // „Porta Westfalica-Barkhausen“ gehoert zu Porta Westfalica, „Hilter“ zu „Hilter am Teutoburger Wald“.
    return g.orte.some((o) => o === ort || ort.startsWith(`${o}-`) || ort.startsWith(`${o} `) || o.startsWith(`${ort} `));
  });
}

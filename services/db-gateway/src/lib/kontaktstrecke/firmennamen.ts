// Kontaktstrecke: Firmenname zu Leads, die ohne ihn aufgenommen wurden (PM-2026-0102).
//
// Der Name kam bisher nur aus dem Aufruf, der den Lead anlegt. Ein Workflow, der nur companyId und
// Person weiterreicht, hinterliess so „Firma ohne Namen“ in jeder Ansicht. Jetzt schlaegt der
// Speicher fehlende Namen in den Stammdaten nach und traegt sie am Lead nach (nur NULL → Name, ein
// vorhandener Name bleibt). Sind die Stammdaten nicht erreichbar, bleibt der Lead wie er ist.

import type { Pool } from "pg";
import type { Lead } from "./typen";
import type { RegisterNamen } from "../discovery-kandidaten";

type Abfrage = { query: Pool["query"] };

// Erst beim ersten Nachschlagen geladen: Das Modul zieht die Verbindung zu den Stammdaten nach sich.
const ausStammdaten: RegisterNamen = async (ids) => (await import("../discovery-kandidaten")).registerNamenAusStammdaten(ids);
let nachschlagen: RegisterNamen = ausStammdaten;
/** Nur fuer Tests. */
export function setzeNamensquelle(fn: RegisterNamen | null): void {
  nachschlagen = fn ?? ausStammdaten;
}

/** Namen zu Firmen-IDs; nie ein Fehler, hoechstens eine leere Antwort. */
export async function namenZu(companyIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(companyIds)];
  if (ids.length === 0) return new Map();
  try {
    return await nachschlagen(ids);
  } catch (err) {
    console.warn(`[kontaktstrecke] Firmennamen nicht nachschlagbar (${ids.length} Firmen): ${err instanceof Error ? err.message : String(err)}`);
    return new Map();
  }
}

/** Fehlende Firmennamen ergaenzen, in der Antwort und am gespeicherten Lead. */
export async function mitFirmennamen(db: Abfrage, tenantId: string, leads: Lead[]): Promise<Lead[]> {
  const ohne = leads.filter((l) => !l.companyName?.trim());
  if (ohne.length === 0) return leads;
  const namen = await namenZu(ohne.map((l) => l.companyId));
  if (namen.size === 0) return leads;
  await db.query(
    `UPDATE "KontaktLead" l SET "companyName" = n.name
       FROM unnest($2::text[], $3::text[]) AS n(id, name)
      WHERE l."tenantId" = $1 AND l."companyId" = n.id AND (l."companyName" IS NULL OR btrim(l."companyName") = '')`,
    [tenantId, [...namen.keys()], [...namen.values()]],
  );
  return leads.map((l) => (l.companyName?.trim() ? l : { ...l, companyName: namen.get(l.companyId) ?? l.companyName }));
}

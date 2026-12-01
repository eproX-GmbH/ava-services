// Geteilte LinkedIn-Firmenseite (PM-2026-0062, Zimmer GmbH und Zimmer Group GmbH in Rheinau):
// Zwei Registerfirmen einer Gruppe fuehren auf DIESELBE LinkedIn-Firmenseite. Die Mitarbeiterliste
// dieser Seite belegt dann fuer keine der beiden, dass jemand von der einen zur anderen gewechselt
// oder bei der anderen ausgeschieden ist. Vorher zog jeder Lauf die Personen zur gerade
// verarbeiteten Firma um und beendete die Beschaeftigung bei der Schwesterfirma: In der Historie
// standen sie dort als "Ausgeschieden", dazu kamen Meldungen "Arbeitgeberwechsel" hin und zurueck.

import type { PrismaClient } from "../../../generated/company-contact-client";

/** Schluessel einer LinkedIn-Firmenseite ("linkedin:zimmer-group"), sonst null. */
export function firmenseite(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /linkedin\.com\/(?:company|school|showcase)\/([^/?#]+)/i.exec(url);
  if (!m?.[1]) return null;
  let slug = m[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* unveraendert */
  }
  slug = slug.trim().toLowerCase();
  return slug ? `linkedin:${slug}` : null;
}

export interface FirmenBeleg {
  /** Firma, der die Person zugeordnet wurde (Wert von employmentCompanyId bzw. Employment.companyId). */
  companyId: string | null;
  /** Fundstelle der Zuordnung. */
  url: string | null;
}

/** Belegt dieselbe Firmenseite die Zuordnung zu beiden Firmen? */
export function belegtDieselbeSeite(belege: FirmenBeleg[], a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a === b) return false;
  const seiten = (firma: string) => new Set(belege.filter((x) => x.companyId === firma).map((x) => firmenseite(x.url)).filter((s): s is string => Boolean(s)));
  const vonA = seiten(a);
  if (vonA.size === 0) return false;
  for (const s of seiten(b)) if (vonA.has(s)) return true;
  return false;
}

/** Wie `belegtDieselbeSeite`, gelesen aus den Beobachtungen der Person. */
export async function teiltFirmenseite(prisma: PrismaClient, args: { personId: string; a: string | null | undefined; b: string | null | undefined }): Promise<boolean> {
  if (!args.a || !args.b || args.a === args.b) return false;
  const obs = await prisma.observation.findMany({
    where: { personId: args.personId, field: "employmentCompanyId", value: { in: [args.a, args.b] }, evidenceUrl: { not: null } },
    select: { value: true, evidenceUrl: true },
    take: 400,
  });
  return belegtDieselbeSeite(obs.map((o) => ({ companyId: o.value, url: o.evidenceUrl })), args.a, args.b);
}

/**
 * Kontaktliste einer Firma: Personen, deren Beschaeftigung hier nur beendet wurde, weil ein Lauf
 * der Schwesterfirma (gleiche LinkedIn-Firmenseite) sie dorthin umgezogen hat, gelten weiter als
 * aktuell. Je Person wird die juengste Zeile als aktuell ausgegeben; an den Daten aendert das
 * nichts (der naechste Lauf der Firma oeffnet die Zeile ohnehin wieder).
 */
export function aktuellTrotzGeteilterSeite<T extends { personId?: string | null; isCurrent?: boolean | null; lastSeen?: Date | string | null; geteilteSeite?: boolean | null }>(zeilen: T[]): T[] {
  const mitAktueller = new Set(zeilen.filter((z) => z.isCurrent !== false && z.personId).map((z) => z.personId as string));
  const juengste = new Map<string, T>();
  for (const z of zeilen) {
    if (!z.personId || mitAktueller.has(z.personId) || !z.geteilteSeite) continue;
    const da = juengste.get(z.personId);
    if (!da || new Date(z.lastSeen ?? 0).getTime() > new Date(da.lastSeen ?? 0).getTime()) juengste.set(z.personId, z);
  }
  return zeilen.map((z) => (z.personId && juengste.get(z.personId) === z ? { ...z, isCurrent: true } : z));
}

/** SQL-Ausdruck zu `aktuellTrotzGeteilterSeite`: Alias `e` = Employment der Firma. */
export const GETEILTE_SEITE_SQL = `EXISTS (
  SELECT 1 FROM "Employment" e3 JOIN "EmploymentSource" s3 ON s3."employmentId" = e3.id
   WHERE e3."personId" = e."personId" AND e3."companyId" <> e."companyId" AND e3."isCurrent"
     AND s3.url ILIKE '%linkedin.com/company/%'
     AND s3.url IN (SELECT s4.url FROM "EmploymentSource" s4 JOIN "Employment" e4 ON e4.id = s4."employmentId"
                     WHERE e4."personId" = e."personId" AND e4."companyId" = e."companyId" AND s4.url IS NOT NULL))`;


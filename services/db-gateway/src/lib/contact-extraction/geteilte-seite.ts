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

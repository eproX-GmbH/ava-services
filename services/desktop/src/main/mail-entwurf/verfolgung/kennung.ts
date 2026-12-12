// Kennung eines Entwurfs (docs/PLAN_KONTAKTSTRECKE.md, KS4): eigene Message-ID und
// eine neutrale Kopfzeile, beide zufaellig und ohne Personen- oder Firmendaten.
// Gespeichert und gemeldet wird nur der Hash der Message-ID.

import { createHash, randomBytes, randomUUID } from "node:crypto";

/** Neutrale Kopfzeile am Entwurf; Mailprogramme lassen sie beim Senden teils fallen. */
export const REF_KOPFZEILE = "X-AVA-Ref";

/** Message-ID ohne spitze Klammern und Leerraum, klein. */
export function idNormal(id: string | null | undefined): string {
  return (id ?? "").trim().replace(/^<+|>+$/g, "").trim().toLowerCase();
}

/** Hash einer Message-ID (sha256, hex). Leere Angabe → leerer Text. */
export function idHash(id: string | null | undefined): string {
  const n = idNormal(id);
  return n ? createHash("sha256").update(n).digest("hex") : "";
}

/** Hash fuer Mails ohne Message-ID: Ordner, Gueltigkeit und laufende Nummer. */
export function ersatzHash(ordner: string, uidValidity: string, uid: number): string {
  return createHash("sha256").update(`ohne-id|${ordner}|${uidValidity}|${uid}`).digest("hex");
}

/** Neue Kennung fuer einen Entwurf. Die Domain der Message-ID ist die des Absenders. */
export function neueKennung(absender: string | null | undefined): { messageId: string; ref: string } {
  const domain = /@([a-z0-9.-]+\.[a-z]{2,})\s*>?\s*$/i.exec(absender ?? "")?.[1]?.toLowerCase() ?? "mail.invalid";
  return { messageId: `<${randomUUID()}@${domain}>`, ref: randomBytes(12).toString("base64url") };
}

export function adresseNormal(a: string | null | undefined): string {
  return (a ?? "").trim().toLowerCase();
}

const VORSATZ_RE = /^\s*(?:(?:re|aw|wg|fwd?|tr|antw|antwort|sv|vs)\s*(?:\[\d+\])?\s*:\s*)+/i;

/**
 * Betreff fuer den Vergleich: ohne Antwort- und Weiterleitungs-Vorsaetze,
 * Leerraum zusammengezogen, klein.
 */
export function betreffNormal(betreff: string | null | undefined): string {
  return (betreff ?? "").normalize("NFKC").replace(VORSATZ_RE, "").replace(/\s+/g, " ").trim().toLowerCase();
}

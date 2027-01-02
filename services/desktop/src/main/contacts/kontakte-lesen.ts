// Gespeicherte Kontakte einer Firma, wie Heute-Liste und Kontaktstrecken sie brauchen. Nur lesen:
// Hier wird nie recherchiert oder nachgeladen.

import { kompakteKontakte } from "../agent/tools/kontakte-kompakt";
import type { KontakteFuerHeute } from "../heute/auswahl";
import { featureEnabled } from "../org-policy";
import { warumKontakteFehlen } from "../../shared/kontakte-fehlen";

type Anfrage = <T>(path: string) => Promise<T>;

/**
 * null = gerade nicht abrufbar; „nicht_im_bestand“ = die Firma steht nicht in „Meine Firmen“.
 * Ist die Firma aufgenommen, aber noch nicht recherchiert (laufender Import, PM-2026-0106), kommen
 * leere Kontakte mit `nochKeine`.
 */
export async function kontakteLesen(anfrage: Anfrage, companyId: string): Promise<KontakteFuerHeute | "nicht_im_bestand" | null> {
  try {
    const roh = await anfrage<Record<string, unknown>>(`/v1/companies/${encodeURIComponent(companyId)}/contacts`);
    const k = kompakteKontakte(roh, 500, { ehemalige: true });
    // Sind Kontakte in der Organisation gesperrt, gibt es keine Personen, nur die Zentrale.
    const mitKontakten = featureEnabled("kontakte");
    return { website: k.website, firmenkontakt: k.firmenkontakt, personen: mitKontakten ? k.personen : [], ehemalige: mitKontakten ? (k.ehemalige ?? []) : [] };
  } catch (err) {
    const warum = warumKontakteFehlen(err);
    if (warum === "noch_keine") return { firmenkontakt: {}, personen: [], ehemalige: [], nochKeine: true };
    return warum === "nicht_im_bestand" ? "nicht_im_bestand" : null;
  }
}

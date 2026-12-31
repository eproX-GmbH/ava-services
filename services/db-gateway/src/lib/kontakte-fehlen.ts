// Zu einer Firma gibt es (noch) keine Kontaktzeile: Warum? (PM-2026-0106)
//
// Bisher hiess das immer "not_found", und die App las daraus "steht nicht in Meine Firmen". Waehrend
// eines Imports stimmt das nicht: Die Firma ist aufgenommen, nur die Kontaktrecherche ist noch nicht
// durch. Heute-Liste und Kontaktstrecke haben Leads deshalb uebersprungen.
//
// Der Status bleibt 404 (Desktop und Web-App zeigen dann "noch nichts da"), die Meldung sagt, warum.

import { meineFirmenMenge } from "./discovery-kandidaten";

/** Vertrag mit services/desktop/src/shared/kontakte-fehlen.ts */
export const NOCH_KEINE_KONTAKTE = "noch_keine_kontakte";
export const BESTAND_UNKLAR = "bestand_unklar";
export const NICHT_IM_BESTAND = "not_found";

type Menge = typeof meineFirmenMenge;

export async function warumKeineKontakte(pool: Parameters<Menge>[0], actorId: string, companyId: string, menge: Menge = meineFirmenMenge): Promise<string> {
  try {
    if ((await menge(pool, actorId)).has(companyId)) return NOCH_KEINE_KONTAKTE;
    // Die Liste gilt eine halbe Minute; gerade erst aufgenommen steht die Firma noch nicht darin.
    return (await menge(pool, actorId, { frisch: true })).has(companyId) ? NOCH_KEINE_KONTAKTE : NICHT_IM_BESTAND;
  } catch {
    return BESTAND_UNKLAR;
  }
}

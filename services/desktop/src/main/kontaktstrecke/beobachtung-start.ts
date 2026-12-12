// Kontaktstrecke, Zusatz „Leads auf LinkedIn beobachten“: Anschluss an die laufende App.
// Der Abgleich selbst steht in beobachtung.ts; hier nur wann er laeuft und woher das
// LinkedIn-Profil eines Ansprechpartners kommt (Kontaktdaten der Firma im Gateway).
//
// Er laeuft kurz nach dem Start und danach gebuendelt nach festgehaltenen Aktivitaeten
// (ein Lead tritt ein oder aus). Kein eigener Dauerlauf, kein Abruf bei LinkedIn: Den
// macht weiterhin nur die Watchlist, mit ihrem Monatslimit.

import type { GatewayClient } from "../agent/gateway-client";
import { kompakteKontakte } from "../agent/tools/kontakte-kompakt";
import { StreckenBeobachtung, gleichePerson, type BeobachtungDeps } from "./beobachtung";
import { StreckenClient } from "./client";

const ERSTER_LAUF_MS = 5 * 60_000;
const BUENDELN_MS = 2 * 60_000;

export interface BeobachtungStartDeps {
  gateway: GatewayClient;
  watchlist: BeobachtungDeps["watchlist"];
  /** Organisation erlaubt Workflows, Personen-Watchlist und Kontakte. */
  erlaubt: () => boolean;
  /** Angemeldet und nicht im Worker-Modus. */
  bereit: () => boolean;
  log?: (text: string) => void;
  /** Nur fuer Tests: Wartezeiten in Millisekunden. */
  zeiten?: { ersterLauf: number; buendeln: number };
}

/** LinkedIn-Profil der Person bei der Firma laut Kontaktdaten; null = keins bekannt oder nicht eindeutig. */
export async function profilAusKontakten(gateway: GatewayClient, companyId: string, personName: string): Promise<string | null> {
  const roh = await gateway.request<Record<string, unknown>>(`/v1/companies/${encodeURIComponent(companyId)}/contacts`);
  const treffer = kompakteKontakte(roh, 500).personen.filter((p) => typeof p["linkedin"] === "string" && p["linkedin"] && gleichePerson(personName, String(p["name"] ?? "")));
  const urls = [...new Set(treffer.map((p) => String(p["linkedin"]).trim()))];
  // Zwei verschiedene Profile zum selben Namen: nicht raten.
  return urls.length === 1 ? urls[0]! : null;
}

export function starteStreckenBeobachtung(d: BeobachtungStartDeps): { anstossen: () => void; stop: () => void; jetzt: () => Promise<void> } {
  const beobachtung = new StreckenBeobachtung({
    client: () => new StreckenClient(d.gateway),
    watchlist: d.watchlist,
    profil: (companyId, personName) => profilAusKontakten(d.gateway, companyId, personName),
    erlaubt: d.erlaubt,
    ...(d.log ? { log: d.log } : {}),
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  let gestoppt = false;
  const jetzt = async (): Promise<void> => {
    if (gestoppt || !d.bereit()) return;
    try {
      await beobachtung.abgleichen();
    } catch (err) {
      d.log?.(`[strecke] Watchlist-Abgleich fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const plane = (ms: number): void => {
    if (gestoppt || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void jetzt();
    }, ms);
    timer.unref?.();
  };
  plane(d.zeiten?.ersterLauf ?? ERSTER_LAUF_MS);
  return {
    anstossen: () => plane(d.zeiten?.buendeln ?? BUENDELN_MS),
    stop: () => {
      gestoppt = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    jetzt,
  };
}

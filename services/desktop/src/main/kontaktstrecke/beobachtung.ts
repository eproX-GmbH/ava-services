// Kontaktstrecke KS5, Option (docs/PLAN_KONTAKTSTRECKE.md, E10): Leads einer laufenden Strecke
// auf LinkedIn beobachten. Standard aus; je Strecke zuschaltbar (optionen.linkedinBeobachten).
//
// Ist der Zusatz an, steht das LinkedIn-Profil des Ansprechpartners in der Watchlist des
// Mitglieds, solange der Lead in der Strecke ist, und kommt beim Ende wieder heraus. Die
// Watchlist selbst (Abruf, Meldungen, Monatslimit) bleibt unveraendert: ohne gesetztes
// Monatslimit ruft sie nichts ab.
//
// Regeln:
//   - Eingetragen wird mit Herkunft „strecke“. Was der Nutzer selbst oder ueber einen Kontakt
//     eingetragen hat, wird weder ueberschrieben noch entfernt.
//   - Kein Profil in den Kontaktdaten der Firma → kein Eintrag (nichts wird geraten).
//   - Hoechstens BEOBACHTUNG_MAX Profile aus Strecken gleichzeitig.

import type { WatchlistEntry } from "../linkedin/watchlist/store";
import type { KontaktLead } from "../../shared/kontaktstrecke-types";
import { gleicherName } from "../../shared/personen-name";
import type { StreckenClient } from "./client";

export const BEOBACHTUNG_MAX = 500;

type WatchlistQuelle = WatchlistEntry["quelle"];

export interface BeobachtungDeps {
  client: () => Pick<StreckenClient, "strecken" | "leads"> | null;
  watchlist: () => {
    list: () => Promise<WatchlistEntry[]>;
    add: (e: { profileUrl: string; label?: string; quelle?: WatchlistQuelle; companyId?: string | null }) => Promise<WatchlistEntry | { error: string }>;
    remove: (profileUrl: string) => Promise<boolean>;
  } | null;
  /** LinkedIn-Profil der Person bei der Firma laut Kontaktdaten; null = keins bekannt. */
  profil: (companyId: string, personName: string) => Promise<string | null>;
  /** Organisation erlaubt die Personen-Watchlist und Kontakte. */
  erlaubt: () => boolean;
  log?: (text: string) => void;
}

export interface BeobachtungErgebnis {
  aufgenommen: number;
  entfernt: number;
  ohneProfil: number;
  /** Warum nichts geschah, falls nichts geschah. */
  grund?: "nicht_erlaubt" | "nicht_bereit";
}

const kanonisch = (url: string): string => url.trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");

/** Namensteile ohne Anrede und Titel, klein geschrieben. */
export function namensWoerter(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !["dr", "prof", "herr", "frau", "dipl", "ing", "mba"].includes(w));
}

/** Passt ein Kontaktname zum Ansprechpartner des Leads? Dieselbe Regel wie ueberall, oder alle Namensteile des Leads kommen vor. */
export function gleichePerson(leadName: string, kontaktName: string): boolean {
  if (gleicherName(leadName, kontaktName)) return true;
  const a = namensWoerter(leadName);
  const b = new Set(namensWoerter(kontaktName));
  return a.length >= 2 && a.every((w) => b.has(w));
}

const OHNE_PROFIL_MS = 60 * 60_000;

export class StreckenBeobachtung {
  /**
   * Profil je Lead; url null = nachgesehen, keins bekannt. Das gilt nur eine Stunde: Waehrend eines
   * Imports kommen die Kontakte oft erst spaeter (PM-2026-0106), ein Neustart war dafuer noetig.
   */
  private readonly profile = new Map<string, { url: string | null; am: number }>();
  private laeuft: Promise<BeobachtungErgebnis> | null = null;

  constructor(private readonly deps: BeobachtungDeps) {}

  /** Gleicht die Watchlist mit den Leads der Strecken ab, die den Zusatz eingeschaltet haben. */
  abgleichen(): Promise<BeobachtungErgebnis> {
    if (!this.laeuft) this.laeuft = this.lauf().finally(() => { this.laeuft = null; });
    return this.laeuft;
  }

  private async lauf(): Promise<BeobachtungErgebnis> {
    const client = this.deps.client();
    const watchlist = this.deps.watchlist();
    if (!client || !watchlist) return { aufgenommen: 0, entfernt: 0, ohneProfil: 0, grund: "nicht_bereit" };
    const eintraege = await watchlist.list();
    const eigene = eintraege.filter((e) => e.quelle === "strecke");
    const erg: BeobachtungErgebnis = { aufgenommen: 0, entfernt: 0, ohneProfil: 0 };

    // Soll: Ansprechpartner aller Leads, die gerade in einer Strecke mit dem Zusatz laufen.
    const soll = new Map<string, { lead: KontaktLead; url: string }>();
    if (this.deps.erlaubt()) {
      const strecken = (await client.strecken()).filter((s) => s.aktiv && s.optionen?.linkedinBeobachten === true);
      // Ohne eingeschalteten Zusatz und ohne eigene Eintraege gibt es nichts zu tun.
      if (strecken.length === 0 && eigene.length === 0) return erg;
      for (const s of strecken) {
        const { items } = await client.leads({ streckeId: s.id, status: ["aktiv"], limit: 500 });
        for (const lead of items) {
          if (soll.size >= BEOBACHTUNG_MAX) break;
          if (!lead.personName) continue;
          const gemerkt = this.profile.get(lead.id);
          let url = gemerkt?.url ?? null;
          if (!gemerkt || (!url && Date.now() - gemerkt.am > OHNE_PROFIL_MS)) {
            url = await this.deps.profil(lead.companyId, lead.personName).catch(() => null);
            this.profile.set(lead.id, { url, am: Date.now() });
          }
          if (!url) {
            erg.ohneProfil += 1;
            continue;
          }
          soll.set(kanonisch(url), { lead, url });
        }
      }
    } else erg.grund = "nicht_erlaubt";

    const vorhanden = new Set(eintraege.map((e) => kanonisch(e.profileUrl)));
    for (const [key, { lead, url }] of soll) {
      if (vorhanden.has(key)) continue; // schon da, gleich von wem: nichts anfassen
      const r = await watchlist.add({ profileUrl: url, label: `${lead.personName}${lead.companyName ? ` (${lead.companyName})` : ""}`.slice(0, 200), quelle: "strecke", companyId: lead.companyId });
      if ("error" in r) {
        this.deps.log?.(`[strecke] Watchlist: ${r.error}`);
        break; // z. B. Plan-Deckel erreicht: nicht jede weitere Person einzeln versuchen
      }
      erg.aufgenommen += 1;
    }
    for (const e of eigene) {
      if (soll.has(kanonisch(e.profileUrl))) continue;
      if (await watchlist.remove(e.profileUrl)) erg.entfernt += 1;
    }
    if (erg.aufgenommen > 0 || erg.entfernt > 0) this.deps.log?.(`[strecke] Watchlist abgeglichen: ${erg.aufgenommen} aufgenommen, ${erg.entfernt} entfernt`);
    return erg;
  }
}

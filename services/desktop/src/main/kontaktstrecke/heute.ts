// Kontaktstrecke in der Heute-Liste (docs/PLAN_KONTAKTSTRECKE.md KS8/KS9): Was vorbereitet
// ist und auf den Menschen wartet, erscheint dort, wo er ohnehin hinschaut, gebuendelt je
// Strecke und Stufe. Der Morgentext nimmt die Eintraege von selbst mit.
//
// Die Eintraege nutzen die vorhandene Art „freigabe“ (etwas wartet auf dich und haelt
// einen Ablauf auf): So bleibt die Web-App, die die Liste ebenfalls zeigt, unveraendert.

import type { HeuteEntscheidung } from "../heute/dienst";
import type { FaelligeStufe } from "../../shared/kontaktstrecke-types";
import type { StreckenClient } from "./client";
import { kanalName } from "./erklaeren";

/** Seite, auf der die Schritte bestaetigt werden; die Eintraege haengen Reiter und Strecke als Abfrage an. */
export const STRECKEN_SEITE = "/strecken";

function titel(n: number, f: FaelligeStufe): string {
  const was = `${f.stufe.name} (${kanalName(f.stufe.kanal)})`;
  if (f.stufe.ausfuehrung === "ava") return n === 1 ? `${was}: eine Fassung wartet auf deine Freigabe` : `${was}: ${n} Fassungen warten auf deine Freigabe`;
  return n === 1 ? `${was}: ein Lead wartet auf dich` : `${was}: ${n} Leads warten auf dich`;
}

function text(eintraege: FaelligeStufe[]): string {
  const namen = eintraege.slice(0, 4).map((f) => f.lead.personName ? `${f.lead.personName} (${f.lead.companyName ?? f.lead.companyId})` : (f.lead.companyName ?? f.lead.companyId));
  const rest = eintraege.length - namen.length;
  const wer = `${namen.join(", ")}${rest > 0 ? ` und ${rest} weitere` : ""}`;
  const tun = eintraege[0]!.stufe.ausfuehrung === "ava" ? "Vorbereitet. Sieh dir jede Fassung an und gib sie einzeln frei." : "Vorbereitet. Führe den Schritt aus und bestätige ihn, dann geht es weiter.";
  return `${tun} ${wer}`.slice(0, 280);
}

export async function streckenEntscheidungen(client: StreckenClient, jetzt: string): Promise<HeuteEntscheidung[]> {
  const out: HeuteEntscheidung[] = [];
  const [wartend, pruefliste] = await Promise.all([client.faellig({ zustand: "warten", limit: 500 }), client.leads({ status: ["pruefliste"], limit: 200 })]);
  const gruppen = new Map<string, FaelligeStufe[]>();
  for (const f of wartend.items) {
    const key = `${f.lead.streckeId}:${f.stufe.id}`;
    (gruppen.get(key) ?? gruppen.set(key, []).get(key)!).push(f);
  }
  for (const [key, eintraege] of gruppen) {
    const aeltestes = eintraege.map((f) => f.lead.stand?.[f.stufe.id]?.vorbereitetAm ?? f.faelligAb).sort()[0];
    out.push({ schluessel: `strecke:${key}`, art: "freigabe", titel: titel(eintraege.length, eintraege[0]!), text: text(eintraege), ziel: `${STRECKEN_SEITE}?reiter=heute&strecke=${encodeURIComponent(eintraege[0]!.lead.streckeId)}`, anzahl: eintraege.length, seit: aeltestes ? `${aeltestes}T07:00:00.000Z` : jetzt });
  }
  if (pruefliste.gesamt > 0) {
    const n = pruefliste.gesamt;
    const aeltestes = pruefliste.items.map((l) => l.updatedAt).sort()[0] ?? jetzt;
    out.push({
      schluessel: "strecke:pruefliste",
      art: "freigabe",
      titel: n === 1 ? "Ein Lead braucht deine Prüfung" : `${n} Leads brauchen deine Prüfung`,
      text: "Ein Pflichtkriterium ist nicht belegt oder eine Antwort war nicht eindeutig. Entscheide, ob der Lead in die Strecke geht.",
      ziel: `${STRECKEN_SEITE}?reiter=pruefliste`,
      anzahl: n,
      seit: aeltestes,
    });
  }
  return out;
}

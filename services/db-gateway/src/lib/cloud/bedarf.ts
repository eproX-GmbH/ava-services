// Bedarfsbetrieb (docs/PLAN_CLOUD_SELBSTBEDIENUNG.md §8k): Die Instanz schläft nach einer Weile
// ohne Nutzung und wacht auf, sobald ihr Nutzer die App öffnet. Standard bleibt der Dauerbetrieb.
//
// Schalter (Env): CLOUD_BEDARF_LEERLAUF_MIN=30  Minuten ohne Nutzung bis zum Einschlafen (ab 5)

import type { CloudInstanz } from "./instanzen";

export type Betriebsart = "dauer" | "bedarf";

export const betriebsartVon = (i: Pick<CloudInstanz, "schritte">): Betriebsart => (i.schritte.betriebsart === "bedarf" ? "bedarf" : "dauer");

export const schlaeft = (i: Pick<CloudInstanz, "schritte" | "soll" | "grund">): boolean => betriebsartVon(i) === "bedarf" && i.soll === "gestoppt" && i.grund === "bedarf";

export function leerlaufMs(): number {
  const minuten = Number(process.env.CLOUD_BEDARF_LEERLAUF_MIN);
  return (Number.isFinite(minuten) && minuten >= 5 ? minuten : 30) * 60_000;
}

export class NutzungsUhr {
  private readonly zuletzt = new Map<string, number>();

  constructor(readonly beginn: number = Date.now()) {}

  merken(actorId: string, jetzt: number = Date.now()): void {
    this.zuletzt.set(actorId, jetzt);
  }

  genutztSeit(actorId: string, seit: number): boolean {
    return (this.zuletzt.get(actorId) ?? Number.NEGATIVE_INFINITY) >= seit;
  }
}

export interface SchlafLage {
  uhr: NutzungsUhr;
  leerlauf: number;
  jetzt: number;
  arbeitet: () => Promise<boolean>;
}

export async function darfSchlafen(i: CloudInstanz, l: SchlafLage): Promise<boolean> {
  if (betriebsartVon(i) !== "bedarf") return false;
  const grenze = l.jetzt - l.leerlauf;
  if (l.uhr.genutztSeit(i.actorId, grenze)) return false;
  if (schlaeft(i)) return true;
  const beobachtetLangeGenug = l.uhr.beginn <= grenze;
  if (i.zustand !== "laeuft" || !beobachtetLangeGenug) return false;
  return !(await l.arbeitet());
}

export type AvaAntwort = { text: string; isError?: boolean } | null;

export function antwortZeigtArbeit(antwort: AvaAntwort): boolean {
  if (!antwort) return false;
  if (antwort.isError) return true;
  try {
    const stand = JSON.parse(antwort.text) as { beschaeftigt?: unknown; warteschlange?: unknown; verarbeitet?: unknown };
    return stand.beschaeftigt === true || Number(stand.warteschlange ?? 0) > 0 || stand.verarbeitet === true;
  } catch {
    return true;
  }
}

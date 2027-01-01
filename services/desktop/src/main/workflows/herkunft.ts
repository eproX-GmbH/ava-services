// Herkunft der Eintraege eines Laufs (Befund 2027-01-01): Aus welchem Eintrag eines frueheren
// Schritts ist dieser entstanden?
//
// Vorher rechnete der Runner nur mit Positionen: $('GGF').item war der Eintrag an derselben Stelle.
// Liess ein Schritt dazwischen jemanden aus (Filter, schon verarbeitet, kein Ergebnis), verrutschten
// die Stellen, und ein Eintrag las Name oder Alter einer ANDEREN Person. Jetzt merkt sich der Lauf
// zu jedem Eintrag seinen Vorgaenger und geht diese Kette zurueck.

import type { WorkflowDefinition, WorkflowItem } from "../../shared/workflow-types";

interface Glied {
  /** Schritt, der den Eintrag ausgegeben hat. */
  schritt: string;
  /** Eingabe-Eintrag dieses Schritts, aus dem er entstand; fehlt, wenn unbekannt. */
  eltern?: WorkflowItem;
}

export class Herkunft {
  private readonly glieder = new WeakMap<WorkflowItem, Glied>();

  /**
   * Ausgaben eines Schritts eintragen. Reicht er Eintraege unveraendert durch (abgeschaltet,
   * zusammengefuehrt, Schleife), bekommen sie eine eigene Huelle, damit die Kette vollstaendig bleibt.
   */
  merken(schritt: string, eingabe: ReadonlyArray<WorkflowItem>, ausgaben: WorkflowItem[][]): WorkflowItem[][] {
    const stelle = new Map(eingabe.map((it, i) => [it, i]));
    return ausgaben.map((liste) =>
      liste.map((it) => {
        const i = stelle.get(it);
        if (i === undefined && !this.glieder.has(it)) {
          const von = it.pairedItem?.item;
          this.glieder.set(it, { schritt, eltern: von === undefined ? undefined : eingabe[von] });
          return it;
        }
        const huelle: WorkflowItem = { ...it, ...(i === undefined ? {} : { pairedItem: { item: i } }) };
        this.glieder.set(huelle, { schritt, eltern: it });
        return huelle;
      }),
    );
  }

  /** Fortgesetzter Lauf: Die Ausgaben kommen aus dem Speicher, die Verweise werden aus den Positionen neu gebildet. */
  ausGespeichertem(def: Pick<WorkflowDefinition, "nodes" | "connections">, ausgaben: ReadonlyMap<string, WorkflowItem[][]>): void {
    for (const n of def.nodes) {
      const eigene = ausgaben.get(n.name);
      // Was eine Schleife ausgibt, traegt Positionen aus ihrem Koerper, nicht aus ihrer Eingabe.
      if (!eigene || n.type === "loop") continue;
      const jeEingang = new Map<number, WorkflowItem[]>();
      for (const [von, k] of Object.entries(def.connections)) {
        (k?.main ?? []).forEach((ziele, aus) => {
          for (const t of ziele ?? []) if (t.node === n.name) jeEingang.set(t.index, [...(jeEingang.get(t.index) ?? []), ...(ausgaben.get(von)?.[aus] ?? [])]);
        });
      }
      const eingabe = [...jeEingang.keys()].sort((a, b) => a - b).flatMap((i) => jeEingang.get(i)!);
      for (const it of eigene.flat()) {
        const i = it.pairedItem?.item;
        if (!this.glieder.has(it)) this.glieder.set(it, { schritt: n.name, eltern: i === undefined || eingabe[i] === it ? undefined : eingabe[i] });
      }
    }
  }

  /** Der Eintrag selbst und seine Vorgaenger, neueste zuerst, je mit dem Schritt, der ihn ausgab. */
  *kette(item: WorkflowItem): Generator<{ schritt: string; item: WorkflowItem }> {
    let it: WorkflowItem | undefined = item;
    for (let i = 0; it && i < 200; i++) {
      const g = this.glieder.get(it);
      if (!g) return;
      yield { schritt: g.schritt, item: it };
      it = g.eltern;
    }
  }

  /** Der Eintrag von `schritt`, aus dem `item` entstand; undefined, wenn er nicht in der Kette liegt. */
  von(schritt: string, item: WorkflowItem): WorkflowItem | undefined {
    for (const g of this.kette(item)) if (g.schritt === schritt) return g.item;
    return undefined;
  }
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Name der Person, um die es in einem Eintrag geht; leer bei Firmen und allem anderen. */
export function personImEintrag(j: Record<string, unknown>): string {
  const firma = text(j.firma) || text(j.companyName);
  const name = text(j.personName) || text(j.fullName) || [text(j.firstName) || text(j.vorname), text(j.lastName) || text(j.nachname)].filter(Boolean).join(" ");
  if (name) return name;
  const alsPerson = "istOrgan" in j || "rolle" in j || "jobTitle" in j || !!firma;
  return alsPerson && text(j.name) !== firma ? text(j.name) : "";
}

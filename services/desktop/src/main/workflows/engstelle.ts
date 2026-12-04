// „Warum ist nichts passiert?“ (Befund Patrick 2026-12-04: Lauf „durchgelaufen“, aber
// keine Mail). Ein Lauf endet als erfolgreich, auch wenn ein Schritt alle Eintraege
// verwirft und die folgenden nichts mehr zu tun haben. Diese Stelle wird benannt:
// in der Zusammenfassung des Laufs, im Ergebnis fuer den Chat und in der Heute-Liste.

import type { WorkflowExecution, WorkflowNode } from "../../shared/workflow-types";

export interface Engstelle {
  schritt: string;
  art: WorkflowNode["type"] | null;
  /** So viele Eintraege kamen an; weiter ging keiner. */
  eingang: number;
  /** Bei Filter-Schritten die Bedingung, an der alles haengen blieb. */
  bedingung?: string;
}

/**
 * Der erste Schritt, der Eintraege bekam und keinen weitergab. Schritte in der
 * Reihenfolge ihrer Ausfuehrung; ein Schritt mit Fehler ist keine Engstelle (das ist
 * ein Fehler), und der Warten-Schritt eines noch wartenden Laufs auch nicht.
 */
export function ersteEngstelle(ex: Pick<WorkflowExecution, "nodeRuns" | "status" | "waiting">, nodes: WorkflowNode[]): Engstelle | null {
  for (const [name, runs] of Object.entries(ex.nodeRuns)) {
    const r = runs.at(-1);
    if (!r || r.status !== "success") continue;
    if (ex.status === "waiting" && ex.waiting?.node === name) continue;
    const n = nodes.find((x) => x.name === name) ?? null;
    if (n?.type === "trigger" || n?.type === "note") continue;
    const aus = r.outputItems.reduce((a, b) => a + b, 0);
    if (r.inputItems > 0 && aus === 0) {
      const bedingung = n && n.type === "filter" && typeof n.parameters.condition === "string" ? n.parameters.condition : undefined;
      return { schritt: name, art: n?.type ?? null, eingang: r.inputItems, ...(bedingung ? { bedingung } : {}) };
    }
  }
  return null;
}

/** Ein Satz fuer Zusammenfassung und Anzeige. */
export function engstelleText(e: Engstelle): string {
  const menge = e.eingang === 1 ? "den einen Eintrag" : `alle ${e.eingang} Einträge`;
  if (e.art === "filter") return `Schritt „${e.schritt}“ hat ${menge} aussortiert; die folgenden Schritte hatten nichts zu tun`;
  return `Schritt „${e.schritt}“ hat nichts geliefert; die folgenden Schritte hatten nichts zu tun`;
}

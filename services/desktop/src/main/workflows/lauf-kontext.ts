// Welcher Workflow-Lauf ruft ein Werkzeug gerade auf? (Umsetzungskatalog 2026-12-13, B4)
//
// Werkzeuge bekommen nur den ToolContext. heute_vormerken braucht aber Workflow und Lauf
// (Quelle des Eintrags, Link auf den Lauf, Schluessel gegen Doppel) und muss wissen, ob es ein
// Trockenlauf ist. Der Runner merkt sich dazu je erzeugtem ToolContext den Lauf; ohne Eintrag
// kommt der Aufruf aus dem Chat.

import type { ToolContext } from "../agent/types";

export interface WorkflowLauf {
  workflowId: string;
  workflowName: string;
  executionId: string;
  dryRun: boolean;
  /** Name einer Firma aus ihren Stammdaten (company_get), je Lauf gemerkt; null = unbekannt. */
  firmenName?: (companyId: string) => Promise<string | null>;
}

const laeufe = new WeakMap<ToolContext, WorkflowLauf>();

export function mitWorkflowLauf<T extends ToolContext>(c: T, lauf: WorkflowLauf): T {
  laeufe.set(c, lauf);
  return c;
}

export function workflowLauf(c: ToolContext): WorkflowLauf | null {
  return laeufe.get(c) ?? null;
}

/**
 * Werkzeuge mit Wirkung, die im Trockenlauf trotzdem aufgerufen werden, um eine echte Vorschau
 * zu liefern (sie schreiben dann nachweislich nichts, siehe workflowLauf(c).dryRun). Alle anderen
 * Schreib-Werkzeuge zeigen im Trockenlauf nur ihre Argumente.
 */
const MIT_VORSCHAU = new Set(["heute_vormerken"]);

/**
 * Werkzeug, das im Schritt nur bestellt und erst am Ende des Laufs wirkt (workflows/aufraeumen.ts):
 * Der Schritt reicht seine Eingabe unveraendert weiter.
 */
export const AUFRAEUMEN_WERKZEUG = "neue_firmen_aufraeumen";

export function liefertVorschau(werkzeug: string): boolean {
  return MIT_VORSCHAU.has(werkzeug);
}

/**
 * Werkzeuge, die Doppel selbst erkennen. Fuer sie gilt die uebliche Sperre „Item schon
 * verarbeitet“ nicht (sie sitzt am ersten Schluessel des Items, oft companyId): Sie liesse
 * von zwei Personen derselben Firma nur die erste durch und verhinderte das Auffrischen bei
 * spaeteren Laeufen. Nur ein ausdrueckliches skipProcessed: true am Schritt schaltet sie ein.
 */
const EIGENE_DOPPELPRUEFUNG = new Set(["heute_vormerken"]);

export function prueftDoppelSelbst(werkzeug: string): boolean {
  return EIGENE_DOPPELPRUEFUNG.has(werkzeug);
}

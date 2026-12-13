// Hinweise beim Speichern eines Workflows, die den Lauf NICHT blockieren (anders als die
// Probleme aus validateDefinition). Sie erklaeren Felder, die leicht falsch verstanden werden.
//
// Umsetzungskatalog 2026-12-13 (B6): `registerZugeordnet` heisst nur „das Radar hat den
// Treffer einer Firma im Handelsregister zugeordnet“. Gemeint ist in Bedingungen fast immer
// „steht schon in Meine Firmen“ (inMeinerListe). Genau diese Verwechslung liess Patricks
// Workflow nur die schwaechsten Radar-Treffer importieren.

import type { WorkflowDefinition } from "../../shared/workflow-types";
import type { ValidationProblem } from "./store";

const REGISTER_FELD = /\bregisterZugeordnet\b/;

export function feldHinweise(def: Pick<WorkflowDefinition, "nodes">): ValidationProblem[] {
  const hinweise: ValidationProblem[] = [];
  for (const n of def.nodes) {
    if (n.disabled || n.type === "note") continue;
    let text: string;
    try {
      text = JSON.stringify(n.parameters ?? {});
    } catch {
      continue;
    }
    if (REGISTER_FELD.test(text)) {
      hinweise.push({
        node: n.name,
        message:
          "„registerZugeordnet“ heißt nur, dass das Radar den Treffer einer Firma im Handelsregister zugeordnet hat. Ob die Firma schon in „Meine Firmen“ steht, sagt „inMeinerListe“ (gleichbedeutend „bereitsInAva“). Für „nur neue Firmen“ ist !$json.inMeinerListe gemeint.",
      });
    }
  }
  return hinweise;
}

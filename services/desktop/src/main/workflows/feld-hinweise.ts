// Hinweise beim Speichern eines Workflows, die den Lauf NICHT blockieren (anders als die
// Probleme aus validateDefinition). Sie erklaeren Felder, die leicht falsch verstanden werden.
//
// Umsetzungskatalog 2026-12-13 (B6): `registerZugeordnet` heisst nur „das Radar hat den
// Treffer einer Firma im Handelsregister zugeordnet“. Gemeint ist in Bedingungen fast immer
// „steht schon in Meine Firmen“ (inMeinerListe). Genau diese Verwechslung liess Patricks
// Workflow nur die schwaechsten Radar-Treffer importieren.

import type { WorkflowDefinition } from "../../shared/workflow-types";
import { AUFRAEUMEN_WERKZEUG } from "./lauf-kontext";
import { bringtFirmen } from "./aufraeumen";
import type { ValidationProblem } from "./store";

const REGISTER_FELD = /\bregisterZugeordnet\b/;

export function feldHinweise(def: Pick<WorkflowDefinition, "nodes">): ValidationProblem[] {
  const hinweise: ValidationProblem[] = [];
  const aktiv = def.nodes.filter((n) => !n.disabled);
  const aufraeumen = aktiv.find((n) => n.parameters?.tool === AUFRAEUMEN_WERKZEUG);
  if (aufraeumen && !aktiv.some((n) => n.type === "subworkflow" || bringtFirmen(String(n.parameters?.tool ?? "")))) {
    hinweise.push({
      node: aufraeumen.name,
      message: "Dieser Schritt räumt nur Firmen auf, die derselbe Lauf neu importiert hat. In diesem Workflow importiert kein Schritt Firmen, er bliebe also ohne Wirkung.",
    });
  }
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

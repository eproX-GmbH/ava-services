// Verarbeitung auf diesem Rechner anhalten und fortsetzen (Befund Patrick 2026-12-04:
// „stell das jetzt aus“, der Rechner lief heiss, und AVA konnte im Chat nichts anhalten).
// Derselbe Schalter wie „Verarbeitung pausieren“ ueber „Meine Firmen“ und den Vorgaengen
// (main/processing-control.ts). Self-Service-Regel: jeder Schalter hat ein Werkzeug.

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { Tool } from "../types";

export function buildVerarbeitungTools(deps: { istPausiert: () => boolean; setze: (pausiert: boolean) => void }): Tool[] {
  const steuern = defineTool({
    name: "verarbeitung_steuern",
    summary: "Verarbeitung der Firmen auf diesem Rechner pausieren oder fortsetzen (Bestätigung).",
    category: "verarbeitung pausieren anhalten stoppen fortsetzen pause rechner laptop heiss laut luefter last cpu auslastung producer hintergrund",
    description:
      "Liest oder schaltet die lokale Pause der Firmen-Verarbeitung (Register, Jahresabschluesse, Website, Profil, Kontakte, E-Mail-Adressen). " +
      "aktion 'status': ist gerade pausiert? aktion 'pausieren': die Dienste auf diesem Rechner nehmen keine neue Arbeit mehr an; ein Schritt, der gerade laeuft, laeuft noch zu Ende, das kann einige Minuten dauern. " +
      "Nichts geht verloren: Nach 'fortsetzen' geht es dort weiter, wo es stand. Solange pausiert ist, sind Importe und Neuverarbeitung gesperrt, und Workflows, die auf Firmendaten warten, warten weiter. " +
      "Die Pause gilt nur fuer diesen Rechner und bleibt ueber einen Neustart von AVA bestehen. " +
      "Nutze es, wenn der Rechner unter Last steht (heiss, laut, langsam), wenn der Nutzer 'stell das aus', 'halt das an' oder 'mach Pause' sagt und damit die Verarbeitung meint, oder vor Akku-Betrieb und Besprechungen. " +
      "Workflow-Laeufe selbst beendet workflow_cancel; bei 'stell alles aus' beides anbieten. Erinnere nach dem Pausieren daran, dass die Verarbeitung erst nach 'fortsetzen' weiterlaeuft.",
    parameters: { type: "object", properties: { aktion: { type: "string", enum: ["status", "pausieren", "fortsetzen"], description: "Standard: status" } } },
    schema: yup.object({ aktion: yup.string().oneOf(["status", "pausieren", "fortsetzen"]).optional() }).noUnknown(true),
    preview: (r: Record<string, any>) => (r.error as string | undefined) ?? (r.geaendert ? (r.pausiert ? "Verarbeitung pausiert" : "Verarbeitung läuft wieder") : r.pausiert ? "Verarbeitung ist pausiert" : "Verarbeitung läuft"),
    run: async (args, c) => {
      const aktion = args.aktion ?? "status";
      const pausiert = deps.istPausiert();
      if (aktion === "status") return { pausiert, geaendert: false };
      const ziel = aktion === "pausieren";
      if (ziel === pausiert) return { pausiert, geaendert: false, hinweis: ziel ? "Die Verarbeitung ist schon pausiert." : "Die Verarbeitung läuft schon." };
      const value = await c.ui.confirmAction(
        {
          kind: "additive",
          prompt: ziel
            ? "Verarbeitung auf diesem Rechner pausieren? Ein Schritt, der gerade läuft, läuft noch zu Ende. Nichts geht verloren; es geht weiter, sobald du fortsetzt."
            : "Verarbeitung auf diesem Rechner fortsetzen?",
          confirmValue: "ja",
          options: [{ value: "ja", label: ziel ? "Pausieren" : "Fortsetzen" }, { value: "nein", label: "Abbrechen" }],
        },
        c.signal,
      );
      if (value !== "ja") return { ...userDeclined(), pausiert, geaendert: false };
      deps.setze(ziel);
      return {
        pausiert: deps.istPausiert(),
        geaendert: true,
        hinweis: ziel
          ? "Pausiert. Ein laufender Schritt endet noch, danach ist Ruhe. Die Verarbeitung läuft erst weiter, wenn der Nutzer fortsetzen lässt."
          : "Die Verarbeitung läuft wieder und macht dort weiter, wo sie stand.",
      };
    },
  });
  return [steuern];
}

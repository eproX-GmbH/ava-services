// Heute-Liste im Chat (docs/PLAN_DASHBOARD.md, H1): AVA kann dieselbe Liste
// lesen, die der Nutzer im leeren Chat sieht („was steht heute an?“,
// „erzaehl mir mehr zum zweiten“). Nur lesend; Rueckmeldungen gibt der Nutzer
// vorerst ueber die Knoepfe der Liste.

import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { Tool } from "../types";
import type { HeuteDienst } from "../../heute/dienst";

export function buildHeuteTools(deps: { get: () => HeuteDienst | null }): Tool[] {
  const liste = defineTool({
    name: "heute_liste",
    summary: "Was heute dran ist: höchstens fünf Anrufe mit Person, Nummer oder Zentrale, Anlass und Quelle.",
    category: "heute liste dashboard naechste handlung anrufen wen anrufen was steht an tagesliste prioritaet anlass telefon",
    description:
      "Liefert die Heute-Liste des Nutzers: hoechstens fuenf Anlaesse, bei denen sich JETZT ein Anruf lohnt, nach Rang. " +
      "Je Eintrag: Firma (companyId), Person mit Rolle (falls bekannt), bester Weg (durchwahl, zentrale, mail, linkedin oder keiner) mit Nummer bzw. Adresse, " +
      "der Anlass als ein Satz (grund), die Einordnung der Meldung (einordnung) und die Quellen. `wartend` nennt, wie viele offene Anlaesse es insgesamt gibt. " +
      "Nutze es bei 'was steht heute an', 'wen soll ich anrufen', 'was ist als naechstes dran' und wenn der Nutzer sich auf einen Eintrag der Liste bezieht ('der zweite', 'der Anruf bei X'). " +
      "Bei kanal.art 'zentrale' ist die Nummer die Zentrale der Firma: sag dem Nutzer, nach wem er fragen soll. Erfinde keine Durchwahl. " +
      "Ist die Liste leer, liegt heute kein Anlass vor; fuelle nicht mit eigenen Vorschlaegen auf, sondern sag das und biete an, Radar-Treffer oder Meldungen zu zeigen.",
    parameters: { type: "object", properties: { frisch: { type: "boolean", description: "Erst mit den Meldungen abgleichen, dann antworten" } } },
    schema: yup.object({ frisch: yup.boolean().optional() }).noUnknown(true),
    preview: (r: Record<string, any>) => (r.error ? r.error : `${r.eintraege?.length ?? 0} Einträge heute, ${r.wartend ?? 0} offen`),
    run: async (args) => {
      const dienst = deps.get();
      if (!dienst) return { error: "Heute-Liste noch nicht bereit." };
      if (args.frisch === true) {
        dienst.anstossen();
        await dienst.fertig();
      }
      return dienst.liste();
    },
  });
  return [liste];
}

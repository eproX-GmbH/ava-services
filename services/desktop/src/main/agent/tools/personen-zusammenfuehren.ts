// Doppelte Kontakte einer Firma (main/contacts/personen-abgleich.ts): Abgleich anstoßen,
// Zusammenführungen ansehen und zurücknehmen.

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { Tool } from "../types";
import type { GatewayClient } from "../gateway-client";
import type { PersonenAbgleich } from "../../contacts/personen-abgleich";

export function buildPersonenZusammenfuehrenTools(deps: { gateway: GatewayClient; get: () => PersonenAbgleich | null }): Tool[] {
  const tool = defineTool({
    name: "person_zusammenfuehrung",
    summary: "Doppelte Kontakte einer Firma zusammenführen, Zusammenführungen ansehen oder zurücknehmen.",
    category: "kontakte personen dubletten doppelt zusammenfuehren zusammenfuehrung rueckgaengig",
    description:
      "Doppelte Personen einer Firma (z. B. „Christian“ von der Website und „Christian Krebel“ von LinkedIn). `aktion`:\n" +
      "- 'abgleichen' mit `companyId`: sofort prüfen. Sichere Fälle (gleiches LinkedIn-/Xing-Profil, Profil-Slug = voller Name, gleiche belegte Adresse) " +
      "führt der Gateway zusammen; „nur Vorname mit genau einem Gegenstück“ entscheidet ein KI-Urteil. Läuft sonst wöchentlich im Hintergrund.\n" +
      "  Nennt außerdem `moeglich`: Paare, die dieselbe Person sein KÖNNTEN (z. B. „Florian“ und „T. Florian“, oder Vater und Sohn). Nie selbst entscheiden, dem Nutzer zeigen.\n" +
      "- 'bestaetigen' mit `companyId`, `personId`, `andereId`: führt ein solches Paar zusammen, nur wenn der Nutzer sagt, dass es dieselbe Person ist.\n" +
      "- 'liste' mit `companyId`: bisherige Zusammenführungen mit Regel und Grund.\n" +
      "- 'rueckgaengig' mit `id` aus der Liste: stellt beide Personen exakt wieder her.",
    parameters: {
      type: "object",
      required: ["aktion"],
      properties: {
        aktion: { type: "string", enum: ["abgleichen", "bestaetigen", "liste", "rueckgaengig"] },
        companyId: { type: "string" },
        personId: { type: "string", description: "Nur bei 'bestaetigen': der eine Kontakt" },
        andereId: { type: "string", description: "Nur bei 'bestaetigen': der andere Kontakt" },
        id: { type: "string", description: "Zusammenführung aus 'liste'" },
      },
    },
    schema: yup
      .object({
        aktion: yup.string().oneOf(["abgleichen", "bestaetigen", "liste", "rueckgaengig"]).required(),
        companyId: yup.string().trim().max(200).optional(),
        personId: yup.string().trim().max(80).optional(),
        andereId: yup.string().trim().max(80).optional(),
        id: yup.string().trim().max(80).optional(),
      })
      .noUnknown(true),
    preview: (r: { text?: string; error?: string; items?: unknown[] } | ReturnType<typeof userDeclined>) =>
      "error" in r && r.error ? String(r.error) : "text" in r && r.text ? String(r.text) : "items" in r && r.items ? `${r.items.length} Zusammenführungen` : "abgebrochen",
    run: async (args, c) => {
      if (args.aktion === "rueckgaengig") {
        if (!args.id) return { error: "`id` fehlt (aus aktion 'liste')." };
        const ok = await c.ui.confirmAction(
          { kind: "mutating", prompt: "Diese Zusammenführung zurücknehmen? Beide Personen stehen danach wieder getrennt.", confirmValue: "ja", options: [{ value: "ja", label: "Zurücknehmen" }, { value: "nein", label: "Abbrechen" }] },
          c.signal,
        );
        if (ok !== "ja") return userDeclined();
        await deps.gateway.request(`/v1/contacts/zusammenfuehrungen/${encodeURIComponent(args.id)}/rueckgaengig`, { method: "POST", body: {} });
        return { text: "Zusammenführung zurückgenommen." };
      }
      if (!args.companyId) return { error: "`companyId` fehlt." };
      if (args.aktion === "liste") {
        const r = await deps.gateway.request<{ items: Array<Record<string, unknown>> }>(`/v1/companies/${encodeURIComponent(args.companyId)}/contacts/zusammenfuehrungen`);
        return { items: r.items };
      }
      const s = deps.get();
      if (!s) return { error: "Der Abgleich ist noch nicht gestartet." };
      if (args.aktion === "bestaetigen") {
        if (!args.personId || !args.andereId) return { error: "`personId` und `andereId` fehlen (aus 'abgleichen' oder company_contacts)." };
        const ok = await c.ui.confirmAction(
          { kind: "mutating", prompt: "Diese beiden Kontakte als dieselbe Person zusammenführen? Das lässt sich zurücknehmen.", confirmValue: "ja", options: [{ value: "ja", label: "Zusammenführen" }, { value: "nein", label: "Abbrechen" }] },
          c.signal,
        );
        if (ok !== "ja") return userDeclined();
        const r = await s.bestaetigen(args.companyId, args.personId, args.andereId);
        return { text: `${r.aufgeloest} und ${r.behalten} sind jetzt ein Kontakt.`, id: r.id };
      }
      const text = await s.tick(args.companyId);
      const moeglich = s.moegliche(args.companyId);
      return { text, ...(moeglich.length > 0 ? { moeglich } : {}) };
    },
  });
  return [tool];
}

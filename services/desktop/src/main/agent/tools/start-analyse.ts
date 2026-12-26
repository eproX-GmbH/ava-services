// Onboarding O2 (docs/PLAN_ONBOARDING.md): Website fuer die Start-Analyse
// nachreichen (Freemail-Registrierung oder Analyse fehlgeschlagen). Das Ergebnis
// kommt ueber die einmalige Abholung (main/onboarding/start-icp.ts) als neue
// Nachricht, sobald es fertig ist; ein vorhandener ICP wird nie ueberschrieben.

import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { GatewayClient } from "../gateway-client";
import type { Tool } from "../types";
import type { MatchStore } from "../../discovery/match-store";
import { startlisteUebernehmen } from "../../onboarding/startliste";
import type { Rechtsformvorgabe } from "../../../shared/rechtsform";

/** Weckt die Abholung (bootstrap setzt das, sobald sie existiert). */
let neuStarten: () => void = () => undefined;
export function setzeStartIcpWecker(fn: () => void): void {
  neuStarten = fn;
}

export function buildStartAnalyseTools(deps: { gateway: GatewayClient; icpGesetzt: () => boolean; vorgabe: () => Rechtsformvorgabe; matchStore: MatchStore }): Tool[] {
  const website = defineTool({
    name: "start_analyse_website",
    summary: "Analysiert beim Start die Website der eigenen Firma (mit Referenzkunden) und legt daraus das erste Idealkundenprofil an",
    category: "icp onboarding start website firma referenzen idealkundenprofil",
    description:
      "Nur für den Start: Der Nutzer nennt die Website SEINER Firma (z. B. nach der Begrüßung, wenn er sich mit Gmail o. Ä. registriert hat). " +
      "Die Website wird im Hintergrund gelesen, Referenzkunden werden gesucht, daraus entsteht das erste Idealkundenprofil. Das Ergebnis erscheint in wenigen Minuten als neue Nachricht im Chat. " +
      "Gibt es schon ein Idealkundenprofil, nicht nutzen, sondern icp_assist_from_urls bzw. den ICP-Assistenten.",
    parameters: {
      type: "object",
      properties: { website: { type: "string", description: "Website der eigenen Firma, z. B. eprox.de" } },
      required: ["website"],
    },
    schema: yup.object({ website: yup.string().trim().max(300).matches(/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i, "keine gültige Website").required() }),
    run: async (args) => {
      if (deps.icpGesetzt()) return { gestartet: false, hinweis: "Es gibt schon ein Idealkundenprofil. Für eine neue Ableitung icp_assist_from_urls nutzen." };
      try {
        await deps.gateway.request("/v1/onboarding/start/website", { method: "POST", body: { website: args.website } });
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        if (m.includes("gateway 409")) return { gestartet: false, hinweis: "Die Start-Analyse läuft schon oder ist bereits übernommen. Für eine neue Ableitung icp_assist_from_urls nutzen." };
        throw err;
      }
      neuStarten();
      return { gestartet: true, hinweis: "Analyse läuft im Hintergrund (meist unter einer Minute, bei Wiederholungen bis zu 15 Minuten). Das Ergebnis erscheint als neue Nachricht. Sag das dem Nutzer in einem Satz." };
    },
    preview: (r: Record<string, unknown>) => (r.gestartet ? "Website-Analyse gestartet" : String(r.hinweis ?? "nicht gestartet")),
  });
  // O3: Schritt des Start-Workflows "Start: Top-10-Firmen übernehmen".
  const startliste = defineTool({
    name: "onboarding_startliste",
    summary: "Übernimmt die besten Radar-Treffer (Score ab 60) nach dem ersten Radar-Lauf in Meine Firmen und schickt die Liste per Mail",
    category: "onboarding radar start top10 firmen uebernehmen",
    description:
      "Schritt des Start-Workflows nach dem ersten Radar-Lauf: nimmt bis zu `anzahl` (Standard 10) noch nicht übernommene Radar-Treffer ab `mindestScore` (Standard 60) mit Ort und übernimmt sie in Meine Firmen. Sind sie verarbeitet, geht einmalig die Mail „Deine Top 10“ raus (nur, wenn der Nutzer Mails bestätigt hat). " +
      "Im Chat nur auf ausdrücklichen Wunsch des Nutzers aufrufen; sonst discovery_decide.",
    parameters: {
      type: "object",
      properties: {
        anzahl: { type: "integer", description: "Höchstens so viele Firmen (1–10, Standard 10)" },
        mindestScore: { type: "integer", description: "Mindest-Score 0–100 (Standard 60)" },
      },
    },
    schema: yup.object({
      anzahl: yup.number().integer().min(1).max(10).optional(),
      mindestScore: yup.number().integer().min(0).max(100).optional(),
    }),
    run: async (args) => (await startlisteUebernehmen({ gateway: deps.gateway, matchStore: deps.matchStore, vorgabe: deps.vorgabe() }, args)) as unknown as Record<string, unknown>,
    preview: (r: Record<string, unknown>) => (typeof r.importiert === "number" ? `${r.importiert} Firmen übernommen` : String(r.hinweis ?? r.error ?? "")),
  });
  // O5 — Self-Service: Neuigkeiten-Mails an/aus (an = Bestaetigungsmail, Double-Opt-in).
  const mailNeuigkeiten = defineTool({
    name: "neuigkeiten_mail",
    summary: "Neuigkeiten zu meinen Firmen per E-Mail: Stand zeigen, einschalten (mit Bestätigungsmail) oder abbestellen",
    category: "mail email e-mail neuigkeiten newsletter abmelden abbestellen benachrichtigung zustimmung",
    description:
      "Neuigkeiten-Mails von AVA (höchstens eine Sammelmail am Tag mit neuen Meldungen zu den Firmen des Nutzers, an seine Registrierungsadresse). " +
      "aktion=stand zeigt Adresse und ob sie an sind. aktion=an schickt eine Bestätigungsmail; erst der Klick darin schaltet sie ein (Double-Opt-in), das dem Nutzer sagen. " +
      "aktion=aus bestellt sofort ab. An und aus fragen vorher nach Bestätigung.",
    parameters: {
      type: "object",
      properties: { aktion: { type: "string", enum: ["stand", "an", "aus"], description: "stand, an oder aus" } },
      required: ["aktion"],
    },
    schema: yup.object({ aktion: yup.string().oneOf(["stand", "an", "aus"]).required() }).noUnknown(true),
    preview: (r: Record<string, unknown>) =>
      r.abgebrochen ? "abgebrochen" : r.status === "bestaetigung_gesendet" ? "Bestätigungsmail gesendet" : r.status === "aus" ? "Neuigkeiten-Mails abbestellt" : r.neuigkeiten === true ? "Neuigkeiten-Mails an" : r.neuigkeiten === false ? "Neuigkeiten-Mails aus" : String(r.status ?? r.error ?? ""),
    run: async (args, c) => {
      const stand = await deps.gateway.request<{ adresse: string | null; neuigkeiten: boolean }>("/v1/onboarding/mail", { signal: c.signal });
      if (args.aktion === "stand") return stand;
      if (args.aktion === "an" && stand.neuigkeiten) return { status: "schon_an", adresse: stand.adresse };
      if (args.aktion === "aus" && !stand.neuigkeiten) return { status: "schon_aus", adresse: stand.adresse };
      const an = args.aktion === "an";
      const value = await c.ui.confirmAction(
        {
          kind: "additive",
          prompt: an
            ? `Neuigkeiten zu deinen Firmen per E-Mail an ${stand.adresse ?? "deine Adresse"} schicken?\n\nDu bekommst gleich eine Mail mit einem Bestätigungslink; erst danach kommen Neuigkeiten, höchstens eine Mail am Tag.`
            : `Neuigkeiten-Mails an ${stand.adresse ?? "deine Adresse"} abbestellen?`,
          confirmValue: "ja",
          options: [{ value: "ja", label: an ? "Bestätigungsmail schicken" : "Abbestellen" }, { value: "cancel", label: "Abbrechen" }],
        },
        c.signal,
      );
      if (value !== "ja") return { abgebrochen: true };
      return await deps.gateway.request<Record<string, unknown>>("/v1/onboarding/mail", { method: "PUT", body: { neuigkeiten: an }, signal: c.signal });
    },
  });
  return [website, startliste, mailNeuigkeiten];
}

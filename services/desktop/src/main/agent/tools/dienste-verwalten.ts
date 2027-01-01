// Verbundene Dienste im Chat verwalten (Joyce 2027-01-01): zeigen, umbenennen, entfernen und
// den Rueckkanal einrichten. Dieselben Wege wie Einstellungen → Verbindungen → Weitere Dienste.
//
// Die Empfangsadresse des Rueckkanals enthaelt ein Geheimnis. Sie geht vom Gateway direkt zum
// Dienst; kein Ergebnis, keine Rueckfrage und kein Fehlertext dieser Werkzeuge nennt sie.

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { GatewayClient } from "../gateway-client";
import type { Tool, ToolContext } from "../types";
import { LOESCHEN_OHNE_RUECKFRAGE } from "../ui-bridge";
import type { McpDienste, McpDienstAnzeige } from "../../mcp-client";
import { antwortDaten, argsListe, argsMitKennung, baueAnlage, findeEintrag, findeFunktionen, neueKennungAus, probeFehler, verbergeAdresse, type Eintrag, type RueckkanalFunktionen } from "../../mcp-client/rueckkanal";
import { wirkungsklasse } from "../../mcp-client/werkzeuge";
import { DIENST_VORLAGEN, adresseEinheitlich, gemeinteDienste, vorlageFuer } from "../../../shared/dienst-vorlagen";
import type { WorkflowService } from "../../workflows";
import { ereignisText, typText, type Ereignis } from "./dienste";

interface Empfaenger {
  id: string;
  dienst: string;
  url: string;
  anzahl: number;
  zuletztAt: string | null;
}

export interface DiensteVerwaltenDeps {
  gateway: GatewayClient;
  getDienste: () => McpDienste | null;
  getWorkflows?: () => WorkflowService | null;
  /** Wartezeit auf die Probe (Tests kuerzen sie). */
  probe?: { hoechstensMs: number; abstandMs: number };
}

const WEG = "Einstellungen → Verbindungen → Weitere Dienste";

/** Adresse fuer Modell und Rueckfrage: ohne Abfrageteil und ohne lange Kennungen im Pfad (dort steckt bei manchen Diensten der Zugang). */
export function adresseOhneZugang(url: string): string {
  try {
    const u = new URL(url);
    const pfad = u.pathname.split("/").map((t) => (t.length >= 16 && /\d/.test(t) ? "…" : t)).join("/").replace(/\/+$/, "");
    return `${u.protocol === "https:" ? "" : `${u.protocol}//`}${u.host}${pfad}${u.search ? "?…" : ""}`;
  } catch {
    return "unbekannt";
  }
}

/** Dienst nach Kennung, Anzeigename oder Kurzname; wirft mit den moeglichen Diensten, wenn es nicht eindeutig ist. */
export function findeDienst(liste: readonly McpDienstAnzeige[], eingabe: string): McpDienstAnzeige {
  const e = eingabe.trim();
  const genau = liste.find((d) => d.id === e);
  if (genau) return genau;
  // Name und Kurzname zusammen: Nach einer Umbenennung kann der Name des einen der Kurzname des anderen sein.
  const passend = gemeinteDienste(liste, e);
  if (passend.length === 1) return passend[0]!;
  if (passend.length > 1) {
    throw new Error(`Mehrere Dienste passen: ${passend.map((d) => `${d.name} (${adresseOhneZugang(d.url)}, Kennung ${d.id})`).join("; ")}. Den Nutzer fragen, welcher gemeint ist, dann die Kennung angeben.`);
  }
  throw new Error(liste.length === 0 ? "Es ist kein Dienst verbunden." : `Kein Dienst mit diesem Namen. Verbunden sind: ${liste.map((x) => `${x.name} (${x.slug})`).join(", ")}.`);
}

const aufzaehlung = (namen: string[]): string => (namen.length <= 4 ? namen.join(", ") : `${namen.slice(0, 4).join(", ")} und ${namen.length - 4} weitere`);

export function buildDiensteVerwaltenTools(deps: DiensteVerwaltenDeps): Tool[] {
  const holen = (): McpDienste => {
    const d = deps.getDienste();
    if (!d) throw new Error("Die verbundenen Dienste sind noch nicht geladen. Gleich noch einmal versuchen.");
    return d;
  };
  const empfaenger = async (signal: AbortSignal): Promise<Empfaenger[]> => (await deps.gateway.request<{ empfaenger?: Empfaenger[] }>("/v1/dienste/webhooks", { signal })).empfaenger ?? [];
  const funktionenVon = (d: McpDienstAnzeige): RueckkanalFunktionen => findeFunktionen(holen().funktionen(d.id));

  /** Eintrag beim Dienst mit genau unserer Adresse; null auch dann, wenn der Dienst keine Liste anbietet. */
  const eintragBeim = async (d: McpDienstAnzeige, f: RueckkanalFunktionen, adresse: string, signal: AbortSignal): Promise<Eintrag | null> => {
    const args = f.auflisten ? argsListe(f.auflisten) : null;
    if (!f.auflisten || !args) return null;
    return findeEintrag(antwortDaten(await holen().rufeFunktion(d.id, f.auflisten.name, args, signal)), adresse);
  };

  const workflowsMit = (slug: string): string[] => {
    const s = deps.getWorkflows?.() ?? null;
    if (!s) return [];
    return s
      .list()
      .filter((w) => (s.get(w.id)?.nodes ?? []).some((n) => typeof n.parameters["tool"] === "string" && /^(mcp|a2a)_/.test(n.parameters["tool"]) && (n.parameters["tool"] as string).split("_")[1] === slug))
      .map((w) => w.name);
  };

  const liste = defineTool({
    name: "dienste_liste",
    summary: "Zeigt die verbundenen Dienste mit Name, Kurzname, Adresse, Stand und Rückkanal",
    category: "dienste verbindungen verbunden mcp a2a adresse rueckkanal webhook liste",
    description:
      "Listet die Dienste, die der Nutzer unter „Weitere Dienste“ verbunden hat: Name, Kurzname (steht in den Werkzeugnamen mcp_<kurzname>_…), Adresse, ob er erreichbar ist, Zahl der Funktionen und der Stand des Rückkanals. " +
      "Nutze es, bevor du einen Dienst umbenennst, entfernst oder seinen Rückkanal einrichtest, und immer, wenn unklar ist, welcher Dienst hinter einem Namen steht (gleicher Name, aber andere Adresse).",
    parameters: { type: "object", properties: {} },
    schema: yup.object({}),
    run: async (_args, ctx) => {
      const alle = holen().liste();
      const e = alle.length > 0 ? await empfaenger(ctx.signal).catch(() => null) : [];
      const dienste = alle.map((d) => {
        const r = e?.find((x) => x.dienst === d.slug);
        const moeglich = d.art === "mcp" && d.anbindung === "mcp";
        return {
          name: d.name,
          kurzname: d.slug,
          kennung: d.id,
          adresse: adresseOhneZugang(d.url),
          art: d.art === "a2a" ? "Agent" : "Werkzeugdienst",
          verbunden: d.verbunden,
          funktionen: d.werkzeuge,
          ...(d.fehler ? { fehler: verbergeAdresse(d.fehler) } : {}),
          rueckkanal: !moeglich
            ? "gibt es für diesen Dienst nicht"
            : r
              ? r.anzahl > 0
                ? `${r.anzahl} Meldungen angekommen${r.zuletztAt ? `, zuletzt ${r.zuletztAt}` : ""}`
                : "Empfangsadresse angelegt, noch nichts angekommen"
              : e === null
                ? "Stand gerade nicht abrufbar"
                : "nicht eingerichtet",
        };
      });
      return { anzahl: dienste.length, dienste, ...(dienste.length === 0 ? { hinweis: "Es ist kein Dienst verbunden. Zum Verbinden dient zugang_anfordern." } : {}) };
    },
    preview: (r) => (r.anzahl === 0 ? "Kein Dienst verbunden" : r.dienste.map((d) => d.name).join(", ")),
  });

  const umbenennen = defineTool({
    name: "dienst_umbenennen",
    summary: "Gibt einem verbundenen Dienst einen anderen Namen",
    category: "dienste verbindungen name aendern umbenennen",
    description: "Ändert den Anzeigenamen eines verbundenen Dienstes. Der Kurzname in den Werkzeugnamen bleibt, damit Workflows und Rückkanal weiterlaufen. AVA fragt vorher nach.",
    parameters: {
      type: "object",
      properties: {
        dienst: { type: "string", description: "Name, Kurzname oder Kennung des Dienstes (dienste_liste)" },
        name: { type: "string", description: "Der neue Name" },
      },
      required: ["dienst", "name"],
    },
    schema: yup.object({ dienst: yup.string().trim().min(1).max(80).required(), name: yup.string().trim().min(2).max(60).required() }),
    run: async (args, ctx) => {
      const d = findeDienst(holen().liste(), args.dienst);
      if (d.name === args.name) return { umbenannt: false, name: d.name, hinweis: "Der Dienst heißt schon so." };
      const wahl = await ctx.ui.confirmAction(
        {
          kind: "mutating",
          prompt: `Soll ich den Dienst „${d.name}“ (${adresseOhneZugang(d.url)}) in „${args.name}“ umbenennen?`,
          confirmValue: "ja",
          options: [{ value: "ja", label: "Umbenennen", description: "Workflows und Rückkanal laufen weiter" }, { value: "nein", label: "Abbrechen" }],
        },
        ctx.signal,
      );
      if (wahl !== "ja") return userDeclined("Dienst umbenennen");
      const neu = await holen().umbenennen(d.id, args.name);
      return { umbenannt: true, vorher: d.name, name: neu.name, kurzname: neu.slug };
    },
    preview: (r) => ("umbenannt" in r && r.umbenannt ? `Heißt jetzt ${r.name}` : "Nicht umbenannt"),
  });

  const entfernen = defineTool({
    name: "dienst_entfernen",
    summary: "Entfernt einen verbundenen Dienst samt gespeichertem Zugang (fragt immer nach)",
    category: "dienste verbindungen trennen loeschen entfernen abmelden",
    description:
      "Entfernt einen verbundenen Dienst: Adresse und Zugang werden auf diesem Rechner gelöscht, seine Funktionen stehen danach nicht mehr zur Verfügung. Das Konto beim Dienst bleibt. " +
      "AVA fragt den Nutzer jedes Mal, auch wenn sie sonst selbstständig arbeitet. Soll der Dienst nur auf eine andere Adresse oder einen neuen Zugang umgestellt werden, nicht entfernen, sondern zugang_anfordern nutzen.",
    parameters: { type: "object", properties: { dienst: { type: "string", description: "Name, Kurzname oder Kennung des Dienstes (dienste_liste)" } }, required: ["dienst"] },
    schema: yup.object({ dienst: yup.string().trim().min(1).max(80).required() }),
    run: async (args, ctx) => {
      const d = findeDienst(holen().liste(), args.dienst);
      const betroffen = workflowsMit(d.slug);
      // Nur was sich sicher beenden laesst, wird angeboten: unser Eintrag beim Dienst und eine Funktion zum Loeschen.
      const r = d.art === "mcp" && d.anbindung === "mcp" ? (await empfaenger(ctx.signal).catch(() => [])).find((x) => x.dienst === d.slug) : undefined;
      const f = r && d.verbunden ? funktionenVon(d) : null;
      const eintrag = r && f?.loeschen ? await eintragBeim(d, f, r.url, ctx.signal).catch(() => null) : null;
      const loeschArgs = eintrag?.id != null && f?.loeschen ? argsMitKennung(f.loeschen, eintrag.id) : null;
      const wahl = await ctx.ui.confirmAction(
        {
          kind: "destructive",
          immerFragen: true,
          ohneMensch: LOESCHEN_OHNE_RUECKFRAGE,
          prompt: [
            `Soll ich den Dienst „${d.name}“ (${adresseOhneZugang(d.url)}) entfernen?`,
            "Adresse und Zugang werden auf diesem Rechner gelöscht. Dein Konto beim Dienst bleibt.",
            betroffen.length > 0 ? `Diese Workflows nutzen ihn und laufen danach nicht mehr durch: ${aufzaehlung(betroffen)}.` : "",
            r ? (loeschArgs ? "Der Dienst meldet über den Rückkanal an AVA. Du kannst das gleich mit beenden." : "Über den Rückkanal können weiter Meldungen ankommen, bis der Webhook beim Dienst gelöscht ist.") : "",
          ].filter(Boolean).join("\n\n"),
          confirmValue: "ja",
          options: [
            ...(loeschArgs ? [{ value: "mit_rueckkanal", label: "Entfernen und Rückkanal beenden", description: "Der Dienst meldet danach nichts mehr an AVA" }] : []),
            { value: "ja", label: "Entfernen", ...(loeschArgs ? { description: "Meldungen kommen weiter an" } : {}) },
            { value: "nein", label: "Abbrechen" },
          ],
        },
        ctx.signal,
      );
      if (wahl !== "ja" && wahl !== "mit_rueckkanal") return userDeclined("Dienst entfernen");
      let rueckkanal: string | undefined = r ? "bleibt beim Dienst eingetragen" : undefined;
      if (wahl === "mit_rueckkanal" && loeschArgs && f?.loeschen) {
        try {
          await holen().rufeFunktion(d.id, f.loeschen.name, loeschArgs, ctx.signal);
          rueckkanal = "beendet";
        } catch (err) {
          // Ohne den Dienst liesse sich der Eintrag nicht mehr loeschen: erst klaeren, dann entfernen.
          return { entfernt: false, dienst: d.name, fehler: `Der Rückkanal ließ sich nicht beenden: ${verbergeAdresse(err instanceof Error ? err.message : String(err))}. Der Dienst ist noch verbunden.` };
        }
      }
      await holen().entfernen(d.id);
      return { entfernt: true, dienst: d.name, ...(rueckkanal ? { rueckkanal } : {}), ...(betroffen.length > 0 ? { betroffeneWorkflows: betroffen.join(", ") } : {}) };
    },
    preview: (r) => ("entfernt" in r && r.entfernt ? `${r.dienst} entfernt` : "Nicht entfernt"),
  });

  // ---- Rueckkanal ---------------------------------------------------------------------

  /** Schickt eine Probe ueber den Dienst und wartet, bis am Gateway etwas ankommt. */
  const probiere = async (d: McpDienstAnzeige, f: RueckkanalFunktionen, id: string | number | null, ereignis: string | undefined, vorher: Empfaenger, ctx: ToolContext): Promise<{ stand: string; grund?: string }> => {
    const args = f.testen && id !== null ? argsMitKennung(f.testen, id, ereignis) : null;
    if (!f.testen || !args) return { stand: "nicht möglich", grund: "Der Dienst bietet keine Probe an. Ob Meldungen ankommen, zeigt sich beim ersten Ereignis." };
    const bekannt = new Set((await ungelesene(d.slug, ctx.signal)).map((e) => e.id));
    let gemeldet: string | null;
    try {
      gemeldet = probeFehler(antwortDaten(await holen().rufeFunktion(d.id, f.testen.name, args, ctx.signal)));
    } catch (err) {
      gemeldet = verbergeAdresse(err instanceof Error ? err.message : String(err));
    }
    const { hoechstensMs, abstandMs } = deps.probe ?? { hoechstensMs: 20_000, abstandMs: 1_500 };
    const ende = Date.now() + (gemeldet ? 0 : hoechstensMs);
    for (;;) {
      // Gezaehlt wird am Gateway: unabhaengig von der Uhr dieses Rechners.
      const jetzt = (await empfaenger(ctx.signal).catch(() => [])).find((x) => x.id === vorher.id);
      if (jetzt && jetzt.anzahl > vorher.anzahl) {
        // Genau eine neue Meldung ist die Probe: abhaken, damit sie nicht als echtes Ereignis gemeldet wird.
        const neue = (await ungelesene(d.slug, ctx.signal)).filter((e) => !bekannt.has(e.id));
        if (!gemeldet && neue.length === 1 && jetzt.anzahl === vorher.anzahl + 1 && !ereignisText(neue[0]!)) {
          await deps.gateway.request("/v1/dienste/ereignisse/gelesen", { method: "POST", body: { ids: [neue[0]!.id] }, signal: ctx.signal }).catch(() => undefined);
        }
        return { stand: "angekommen" };
      }
      if (Date.now() >= ende || ctx.signal.aborted) break;
      await new Promise((r) => setTimeout(r, abstandMs));
    }
    return { stand: "nicht angekommen", grund: gemeldet ? `${d.name} meldet: ${gemeldet}` : `${d.name} hat die Probe angenommen, bei AVA ist aber nichts angekommen.` };
  };
  const ungelesene = async (slug: string, signal: AbortSignal): Promise<Ereignis[]> =>
    (await deps.gateway.request<{ ereignisse?: Ereignis[] }>("/v1/dienste/ereignisse", { query: { dienst: slug, ungelesen: "1", limit: "50" }, signal }).catch(() => ({ ereignisse: [] as Ereignis[] }))).ereignisse ?? [];

  const rueckkanal = defineTool({
    name: "dienst_rueckkanal",
    summary: "Richtet den Rückkanal (Webhook) eines verbundenen Dienstes ein und prüft ihn mit einer Probe",
    category: "dienste rueckkanal webhook rueckmeldung ereignisse einrichten pruefen benachrichtigung",
    description:
      "Richtet ein, dass ein verbundener Dienst Ereignisse an AVA meldet (z. B. „Lead hat geantwortet“): legt die Empfangsadresse an, trägt sie über die Webhook-Funktion des Dienstes ein und prüft mit einer Probe, ob etwas ankommt. Ist der Rückkanal schon eingetragen, wird nur geprüft. " +
      "Geht bei jedem Dienst mit einer solchen Funktion; sie wird selbst gefunden. Nennt der Dienst Pflichtfelder oder Ereignisse, die nicht feststehen, kommt `brauchtAngaben` mit der Beschreibung zurück: dann `ereignisse` bzw. `angaben` danach füllen und noch einmal aufrufen. " +
      "Die Empfangsadresse ist geheim: Sie wird eingesetzt, ohne dass du sie siehst. Nie erfragen, nie nennen, nie den Nutzer bitten, sie in den Chat zu kopieren.",
    parameters: {
      type: "object",
      properties: {
        dienst: { type: "string", description: "Name, Kurzname oder Kennung des Dienstes (dienste_liste)" },
        ereignisse: { type: "array", items: { type: "string" }, description: "Ereignisse, die der Dienst melden soll, in seiner Schreibweise. Weglassen = sinnvolle Vorgabe" },
        angaben: { type: "object", description: "Weitere Felder der Webhook-Funktion des Dienstes, falls er sie verlangt (ohne Adresse)" },
        funktion: { type: "string", description: "Name der Funktion des Dienstes zum Anlegen eines Webhooks, nur wenn sie nicht selbst gefunden wird" },
      },
      required: ["dienst"],
    },
    schema: yup.object({
      dienst: yup.string().trim().min(1).max(80).required(),
      ereignisse: yup.array().of(yup.string().trim().min(1).max(120).required()).max(60).optional(),
      angaben: yup.object().optional(),
      funktion: yup.string().trim().max(120).optional(),
    }),
    run: async (args, ctx) => {
      const d = findeDienst(holen().liste(), args.dienst);
      const nein = (hinweis: string) => ({ eingerichtet: false, dienst: d.name, hinweis });
      if (d.art !== "mcp" || d.anbindung !== "mcp") return nein("Für diesen Dienst gibt es keinen Rückkanal; seinen Stand über die vorhandenen Funktionen abfragen.");
      if (!d.verbunden) return nein(`${d.name} ist gerade nicht erreichbar${d.fehler ? ` (${verbergeAdresse(d.fehler)})` : ""}. Erst die Verbindung klären.`);

      const f = findeFunktionen(holen().funktionen(d.id), args.funktion);
      const klasse = f.anlegen ? wirkungsklasse(f.anlegen.werkzeug) : null;
      if (!f.anlegen || klasse === "read" || klasse === "destructive") {
        return nein(`${d.name} bietet über seine Schnittstelle keine erkennbare Funktion zum Anlegen eines Webhooks. Gibt es doch eine, ihren Namen als funktion angeben. Sonst richtet der Nutzer ihn selbst ein: ${WEG}, beim Dienst „Adresse anlegen“ und „Kopieren“, dann beim Dienst als Webhook eintragen (app_oeffnen ziel dienst_verbinden).`);
      }

      const vorhanden = (await empfaenger(ctx.signal)).find((x) => x.dienst === d.slug) ?? null;
      const schonDa = vorhanden ? await eintragBeim(d, f, vorhanden.url, ctx.signal) : null;
      if (vorhanden && schonDa) {
        const gemeldet = Object.values(schonDa.daten).find((v): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string")) ?? [];
        const aus = schonDa.daten["isActive"] === false || schonDa.daten["active"] === false || schonDa.daten["enabled"] === false;
        if (aus) return { eingerichtet: true, neu: false, dienst: d.name, probe: "nicht möglich", hinweis: "Der Rückkanal ist eingetragen, beim Dienst aber ausgeschaltet. Über die Funktionen des Dienstes wieder einschalten (die Adresse dabei weglassen), dann erneut prüfen." };
        const p = await probiere(d, f, schonDa.id, gemeldet[0], vorhanden, ctx);
        return { eingerichtet: true, neu: false, dienst: d.name, ...(gemeldet.length > 0 ? { ereignisse: gemeldet.join(", ") } : {}), probe: p.stand, ...(p.grund ? { hinweis: p.grund } : {}) };
      }

      const vorlage = DIENST_VORLAGEN.find((v) => v.rueckkanalEreignisse && (adresseEinheitlich(v.url) === adresseEinheitlich(d.url) || f.anlegen!.werkzeug.name.toLowerCase().startsWith(`${v.id}_`))) ?? vorlageFuer(d.name);
      const angaben = { ...(args.angaben ? { angaben: args.angaben as Record<string, unknown> } : {}), ...(args.ereignisse ? { ereignisse: args.ereignisse } : {}), ...(vorlage?.rueckkanalEreignisse ? { vorgabe: vorlage.rueckkanalEreignisse } : {}) };
      const plan = baueAnlage(f.anlegen, angaben);
      if (!plan.ok) {
        return {
          eingerichtet: false,
          brauchtAngaben: true,
          dienst: d.name,
          fehlt: plan.fehlt.join(", "),
          hinweis: `${plan.grund} Aus der Beschreibung ableiten, was dem Nutzer nützt, und noch einmal aufrufen; nur fragen, wenn sich das nicht ableiten lässt.`,
          ...(plan.erlaubteEreignisse ? { erlaubt: plan.erlaubteEreignisse.join(", ").slice(0, 4000) } : {}),
          funktion: { name: f.anlegen.werkzeug.name, beschreibung: (f.anlegen.werkzeug.description ?? "").slice(0, 2000), felder: JSON.stringify(f.anlegen.werkzeug.inputSchema).slice(0, 6000) },
        };
      }

      const weitere = Object.keys(args.angaben ?? {}).length > 0 ? `\n\nWeitere Angaben: ${JSON.stringify(plan.args).slice(0, 800)}` : "";
      const wahl = await ctx.ui.confirmAction(
        {
          kind: "mutating",
          prompt:
            `Soll ich den Rückkanal für „${d.name}“ (${adresseOhneZugang(d.url)}) einrichten?\n\n` +
            `Ich lege eine Empfangsadresse an, trage sie direkt bei ${d.name} ein und prüfe mit einer Probe, ob Meldungen ankommen. Die Adresse erscheint nicht im Chat.` +
            (plan.ereignisse.length > 0 ? `\n\n${d.name} meldet dann: ${plan.ereignisse.map((x) => typText(x)).join(", ")}.` : "") +
            weitere,
          confirmValue: "ja",
          options: [{ value: "ja", label: "Einrichten", description: `Legt bei ${d.name} einen Webhook an` }, { value: "nein", label: "Abbrechen" }],
        },
        ctx.signal,
      );
      if (wahl !== "ja") return userDeclined("Rückkanal einrichten");

      const e = await deps.gateway.request<Empfaenger>("/v1/dienste/webhooks", { method: "POST", body: { dienst: d.slug }, signal: ctx.signal });
      if (typeof e?.url !== "string" || !e.url.startsWith("http")) throw new Error("Die Empfangsadresse ließ sich nicht anlegen. Später noch einmal versuchen.");
      const fertig = baueAnlage(f.anlegen, { ...angaben, adresse: e.url });
      if (!fertig.ok) throw new Error(fertig.grund);
      const daten = antwortDaten(await holen().rufeFunktion(d.id, f.anlegen.werkzeug.name, fertig.args, ctx.signal));
      let id = neueKennungAus(daten, e.url);
      if (id === null) id = (await eintragBeim(d, f, e.url, ctx.signal).catch(() => null))?.id ?? null;
      const p = await probiere(d, f, id, plan.ereignisse[0], e, ctx);
      return { eingerichtet: true, neu: true, dienst: d.name, ...(plan.ereignisse.length > 0 ? { ereignisse: plan.ereignisse.join(", ") } : {}), probe: p.stand, ...(p.grund ? { hinweis: p.grund } : {}) };
    },
    preview: (r) => {
      if (!("eingerichtet" in r)) return "Nicht eingerichtet";
      if (!r.eingerichtet) return "brauchtAngaben" in r ? "Angaben fehlen noch" : "Nicht eingerichtet";
      const probe = "probe" in r ? r.probe : "";
      return probe === "angekommen" ? "Eingerichtet, Probe angekommen" : probe === "nicht angekommen" ? "Eingetragen, Probe nicht angekommen" : "Eingetragen";
    },
  });

  return [liste, umbenennen, entfernen, rueckkanal];
}

// W1 — Node-Katalog: aus der ToolRegistry generiert plus Logik-Nodes.
// Bestimmt, welche Tools als Workflow-Node zulaessig sind, ihre
// Wirkungsklasse (Vollmacht), Kostenklasse und wie Ergebnisse zu Items werden.

import type { ToolRegistry } from "../agent/tool-registry";
import type { WorkflowCatalogEntry } from "../../shared/workflow-types";

/**
 * Nie als Node (Operator 2026-09-09: Workflows duerfen nur fachliche
 * Recherche-/CRM-/Mail-/Notiz-Schritte enthalten): Meta-, Rueckfrage-,
 * Verbindungs-, Schluessel-, Einstellungs-, Konto-, Organisations-/
 * Abrechnungs-, Update-, Modell-, Producer-, Gedaechtnis-, Skill-, Zeitplan-
 * und Loesch-Tools sowie alles, was Konfiguration/Praeferenzen setzt.
 */
const NOT_ALLOWED_RE = new RegExp(
  [
    "^ask_user_", "^tool_(search|load)$", "^skill_", "^chat_history_", "^workflow_", "^navigate$", "^report_self_correction$",
    "^(remember|recall_memory|forget_memory)$",
    "^account_", "^profile_", "^settings_", "^org_", "^updater_", "^voice_", "^ollama_", "^producers?_", "^reachability_",
    "^schedule_", "^alerts_(purge|set_prefs|get_prefs|trigger_heartbeat|dismiss_all|mark_all_seen)$",
    "^(connect|disconnect)_", "_connect_", "_disconnect$", "_killswitch$", "_link_chat$", "_set_enabled$", "_set_key", "_key(_|$)",
    "_config$", "_set_prefs$", "_set_fokus$", "^icp_set$", "^radar_share$", "^transaction_share$", "^transaction_adopt$",
    "^mail_allowlist_", "^mail_triage_config$", "^publication_analysis_config$",
    "^person_(delete|informed)$", "_delete(_|$)", "_remove$", "^crm_disassociate_", "^linkedin_(scan|signals)_cancel$", "^freshness_(un)?pin_",
    "^linkedin_connect$", "_freigeben$", "_get_prefs$", "^erlaubnisse$", "^erlaubnisse$",
    // Kontaktstrecke: Einrichten, Entfernen, Einsicht und das Aufheben einer Sperre sind Sache des Menschen.
    "^strecke_(einrichten|entfernen|einsicht|ablaeufe_anlegen|freigeben|vorgaenge)$", "^kontakt_sperre_aufheben$", "^mail_verfolgung$", "^dokument_vorlagen$",
    // Verbundene Dienste verwaltet der Mensch im Chat oder in den Einstellungen.
    "^dienste_liste$", "^dienst_(umbenennen|entfernen|rueckkanal)$",
  ].join("|"),
);

const DESTRUCTIVE_RE = /(_delete|_remove|_clear|_reset|_disconnect)/;
const MUTATING_RE = /(_update|_sync|_enrich|_associate|_disassociate|_complete|_link|_archive|_mark|_decide|_set|_pause|_resume|_cancel|_approve|_reject|_pin|_unpin|_rename|_move)/;
const ADDITIVE_RE = /(_create|_send|_reply|_forward|_log|_append|_register|_add|_start|_run|_import|_share|_write|_schedule|_ablegen)/;

const KONTINGENT_RE = /^(discovery_scan|discovery_decide|import_|radar_run|company_(profile|publications|contacts))/;
const EXTERN_RE = /^(crm_|mail_|notion_|obsidian_|linkedin_|watchlist_|personen_radar|apify|mcp_)/;
const KI_RE = /^(icp_assist|deep_research|research_)/;

/** 2026-11-05 (docs/PLAN_CLOSE_MCP.md C2): Werkzeuge verbundener Dienste tragen ihre
 *  Wirkungsklasse aus den Annotationen des Dienstes, nicht aus dem Namen. */
const dynamischeArten = new Map<string, WorkflowCatalogEntry["actionKind"]>([
  // Kontaktstrecke: die Namen folgen nicht dem englischen Muster, deshalb ausdruecklich.
  ["strecke_lead_aufnehmen", "additive"],
  ["strecke_schritt_melden", "additive"],
  ["dienst_ereignis_zuordnen", "additive"],
  ["strecke_lead_aendern", "mutating"],
  ["strecke_tagesfreigabe", "mutating"],
  ["strecke_kandidaten", "additive"],
  ["strecke_lead_pruefen", "mutating"],
  ["kontakt_sperren", "mutating"],
  // Bereiten nur vor bzw. halten fest; in Ablaeufen ohne Rueckfrage.
  ["strecke_stufe_beginnen", "read"],
  ["strecke_stufe_auslassen", "additive"],
  // Umsetzungskatalog 2026-12-13 (B4): legt Eintraege auf der eigenen Heute-Liste an. Additiv, damit
  // der Trockenlauf nichts anlegt (nur Vorschau); im Lauf ohne Freigabe (das Werkzeug fragt nur im Chat).
  ["heute_vormerken", "additive"],
  // Nimmt neu importierte Firmen am Ende des Laufs aus der Verarbeitung oder aus der Liste (PM-2026-0093).
  ["neue_firmen_aufraeumen", "mutating"],
  // Sucht im Netz und legt die Person als Kontakt an. Vorher galt sie als lesend und lief im
  // Trockenlauf echt (Befund 2026-12-15). Im Trockenlauf jetzt nur als Vorschau des Schritts.
  ["person_recherche", "additive"],
]);
export function setzeWerkzeugArt(name: string, art: WorkflowCatalogEntry["actionKind"]): void {
  dynamischeArten.set(name, art);
}

export function toolActionKind(name: string): WorkflowCatalogEntry["actionKind"] {
  const dyn = dynamischeArten.get(name);
  if (dyn) return dyn;
  if (DESTRUCTIVE_RE.test(name)) return "destructive";
  if (MUTATING_RE.test(name)) return "mutating";
  if (ADDITIVE_RE.test(name)) return "additive";
  return "read";
}

export function toolCostClass(name: string): WorkflowCatalogEntry["costClass"] {
  if (KONTINGENT_RE.test(name)) return "kontingent";
  if (KI_RE.test(name)) return "ki";
  if (EXTERN_RE.test(name)) return "extern";
  return "frei";
}

export function isToolAllowedInWorkflows(name: string): boolean {
  return !NOT_ALLOWED_RE.test(name);
}

/** Bekannte Listen-Schluessel, unter denen Tools ihre Zeilen liefern. */
export const OUTPUT_LIST_KEYS = ["items", "rows", "candidates", "companies", "contacts", "results", "records", "entries", "matches", "ergebnisse", "kandidaten", "firmen", "personen", "messages", "alerts", "deals", "owners", "associations", "jeTag", "hits"];

export const LOGIC_NODES: WorkflowCatalogEntry[] = [
  { type: "trigger", label: "Start", category: "Ablauf", summary: "Ausloeser des Workflows (manuell, Zeitplan, Ereignis, Chat). Ereignisse: alert.created (neue Meldung; filter { kind: [...] }), radar.newHot, radar.erstlauf (einmalig nach dem ersten Radar-Lauf eines neuen Kontos; ohne Firma), mail.inbound, import.finished, linkedin.lead (neuer Lead aus einem beobachteten Post; Payload leadId, konfidenz, person, firma, discoveryId), dienst.ereignis (Rueckkanal eines verbundenen Dienstes, z. B. CompLeadly „Lead hat geantwortet“; Payload dienst, typ, name, firma, position, linkedin, personId, companyId; filter z. B. { dienst: 'compleadly', typ: 'lead_replied' }) — ein Ereignis = ein Lauf.", parameters: { type: "object", properties: {} }, write: false, actionKind: "read", costClass: "frei" },
  { type: "filter", label: "Filter", category: "Ablauf", summary: "Behaelt nur Items, fuer die die Bedingung gilt.", parameters: { type: "object", required: ["condition"], properties: { condition: { type: "string", description: "Expression, z. B. {{ $json.matchScore >= 80 }}" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "if", label: "Wenn / sonst", category: "Ablauf", summary: "Verzweigt je Item: Ausgang 0 = wahr, Ausgang 1 = falsch.", parameters: { type: "object", required: ["condition"], properties: { condition: { type: "string" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "switch", label: "Verzweigung", category: "Ablauf", summary: "Verzweigt nach Wert: cases[i].match → Ausgang i; sonst letzter Ausgang.", parameters: { type: "object", required: ["value", "cases"], properties: { value: { type: "string", description: "Expression" }, cases: { type: "array", items: { type: "object", properties: { label: { type: "string" }, match: { type: "string" } } } } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "transform", label: "Felder setzen", category: "Ablauf", summary: "Neue Felder je Item setzen (Expressions), optional nur diese behalten.", parameters: { type: "object", required: ["fields"], properties: { fields: { type: "object", additionalProperties: { type: "string" } }, keepOnly: { type: "boolean" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "loop", label: "Schleife (Batches)", category: "Ablauf", summary: "Teilt Items in Batches; Ausgang 0 = loop (je Batch), Ausgang 1 = done (alle Ergebnisse).", parameters: { type: "object", properties: { batchSize: { type: "integer", minimum: 1, default: 10 } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "merge", label: "Zusammenfuehren", category: "Ablauf", summary: "Wartet auf alle Eingaenge; append oder Verbinden nach Schluessel.", parameters: { type: "object", properties: { mode: { type: "string", enum: ["append", "byKey"], default: "append" }, key: { type: "string" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "ai", label: "KI-Schritt", category: "KI", summary: "Hintergrund-Modell mit festem Prompt und Pflicht-Ausgabeschema (JSON) je Item.", parameters: { type: "object", required: ["prompt", "outputSchema"], properties: { system: { type: "string" }, prompt: { type: "string", description: "Mit Expressions" }, outputSchema: { type: "object", description: "JSON-Schema der Antwort" } } }, write: false, actionKind: "read", costClass: "ki" },
  { type: "wait", label: "Warten", category: "Ablauf", summary: "Wartet eine Zeitspanne (max 7 Tage) ODER passiv auf einen Vorgang (Import): Firmen gehen einzeln an die Folge-Schritte, sobald ihre Stufen fertig sind; der Lauf pausiert ohne Zeitlimit (Status „wartet“, ueberlebt Neustarts). Mit sammeln: true geht es erst weiter, wenn ALLE Firmen fertig sind, dann alle auf einmal (noetig fuer EIN Sammel-Ergebnis ueber alle Firmen, z. B. eine Sammelmail). Gescheiterte Schritte, die AVA von selbst wiederholt (z. B. Zeitueberschreitung), gelten so lange als offen: bis zu 24 Stunden je Firma, mit sammeln: true bis zu 6 Stunden. Im Trockenlauf gibt es keinen Vorgang (der Import wird nur vorgeschaut): Dann gehen bis zu zwei schon verarbeitete Firmen des Nutzers als Stellvertreter weiter (Feld stellvertreter: true), damit die Folge-Schritte mitgetestet werden. Ausgabe: ein Item je Firma mit companyId, state (completed/failed), fehlgeschlageneStufen, wirdWiederholt (gescheiterte Stufen, die AVA weiter versucht), transactionId.", parameters: { type: "object", properties: { minutes: { type: "number", minimum: 1, maximum: 10080 }, transactionId: { type: "string", description: "Vorgangs-ID, z. B. {{ $json.transactionId }} aus discovery_decide/import — jede Firma geht weiter, sobald ihre geforderten Stufen im Endzustand sind (ein Item je Firma); mit sammeln: true erst, wenn alle so weit sind" }, bis: { type: "array", items: { type: "string", enum: ["masterData", "structuredContent", "companyPublication", "website", "companyProfile", "companyContact", "companyEmail"] }, description: "Stufen, auf die gewartet wird. Leer = automatisch aus den Folge-Schritten (z. B. $kassenbestand → Jahresabschluesse), mindestens Firmenprofil." }, sammeln: { type: "boolean", default: false, description: "true = alle abwarten: bis zum Abschluss des Vorgangs (oder bis maxDays) geht KEINE Firma weiter, danach alle auf einmal; die Folge-Schritte laufen genau einmal ueber die ganze Liste. Fuer Sammelmail, Rangliste, Zusammenfassung ueber alle Firmen. false = jede Firma einzeln, sobald sie fertig ist (Folge-Schritte laufen je Schub erneut)." }, maxDays: { type: "number", default: 14, description: "Sicherheitsnetz: spaetestens nach so vielen Tagen geht es mit den fertigen Firmen weiter" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "human", label: "Freigabe (Mensch)", category: "Ablauf", summary: "Haelt den Lauf an, bis der Nutzer die Items freigibt oder ablehnt (Liste „Offene Freigaben“).", parameters: { type: "object", required: ["prompt"], properties: { prompt: { type: "string", description: "Was wird freigegeben? Mit Expressions, z. B. {{ $input.count }} Mails senden" }, previewFields: { type: "array", items: { type: "string" } } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "stop", label: "Abbrechen mit Fehler", category: "Ablauf", summary: "Bricht den Lauf mit einer Meldung ab, sobald mindestens ein Eintrag hier ankommt. Kommt nichts an (z. B. der Zweig eines if, der in diesem Lauf leer bleibt), wird der Schritt uebersprungen und der Lauf geht weiter.", parameters: { type: "object", properties: { message: { type: "string" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "subworkflow", label: "Sub-Workflow", category: "Ablauf", summary: "Fuehrt einen anderen Workflow mit den Items aus.", parameters: { type: "object", required: ["workflowId"], properties: { workflowId: { type: "string" } } }, write: false, actionKind: "read", costClass: "frei" },
  { type: "note", label: "Notiz", category: "Ablauf", summary: "Sticky Note, ohne Funktion.", parameters: { type: "object", properties: { text: { type: "string" } } }, write: false, actionKind: "read", costClass: "frei" },
];

export function buildCatalog(registry: ToolRegistry): WorkflowCatalogEntry[] {
  const tools: WorkflowCatalogEntry[] = registry
    .list()
    .filter((t) => isToolAllowedInWorkflows(t.name))
    .map((t) => {
      const kind = toolActionKind(t.name);
      return {
        type: `tool:${t.name}`,
        label: t.name.replace(/_/g, " "),
        category: t.category ?? "Tools",
        summary: t.summary ?? t.description.split(/(?<=\.)\s/)[0]!.slice(0, 200),
        parameters: t.parameters,
        write: kind !== "read",
        actionKind: kind,
        costClass: toolCostClass(t.name),
      };
    })
    .sort((a, b) => a.category.localeCompare(b.category) || a.type.localeCompare(b.type));
  return [...LOGIC_NODES, ...tools];
}

/** Kompakte Katalog-Beschreibung fuer den Agenten (workflow_draft). */
export function catalogForAgent(entries: WorkflowCatalogEntry[]): string {
  const lines: string[] = [];
  for (const e of entries) {
    const props = (e.parameters as { properties?: Record<string, { type?: string; description?: string }>; required?: string[] }).properties ?? {};
    const req = new Set((e.parameters as { required?: string[] }).required ?? []);
    const params = Object.entries(props)
      .slice(0, 12)
      .map(([k, v]) => `${k}${req.has(k) ? "*" : ""}:${v.type ?? "any"}`)
      .join(", ");
    lines.push(`${e.type} [${e.category}${e.write ? `, ${e.actionKind}` : ""}] — ${e.summary} (${params || "keine Parameter"})`);
  }
  return lines.join("\n");
}

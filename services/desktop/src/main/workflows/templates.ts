import { allgemeineRolle, type WerkzeugRolle } from "./rollen";
// W8 — Vorlagen: fertige Workflows zum Sofort-Anlegen (Onboarding). Sie
// nutzen nur Tools, die es gibt; Schreib-Schritte sind NICHT freigegeben,
// Trigger stehen auf manuell — der Nutzer entscheidet bewusst.

import type { WorkflowDefinition, WorkflowNode, WorkflowConnections, WorkflowTrigger, WorkflowSettings } from "../../shared/workflow-types";
import { DEFAULT_WORKFLOW_SETTINGS } from "../../shared/workflow-types";

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  /** Braucht diese Tools (sonst nicht anlegbar). */
  tools: string[];
  scope: "company" | "none";
  trigger: WorkflowTrigger;
  nodes: Array<Omit<WorkflowNode, "position" | "id"> & { id?: string }>;
  connections: WorkflowConnections;
  settings?: Partial<WorkflowSettings>;
  /** Vorlage, die zuerst angelegt werden muss (Sub-Workflow). */
  requires?: string;
  /**
   * Werkzeuge verbundener Dienste (MCP), beim Anlegen aufgeloest. Ein Node
   * nutzt sie mit parameters.tool = "@rolle:<name>" und semantischen
   * Argumenten "@leadId", "@text", … (workflows/rollen.ts).
   */
  rollen?: Record<string, WerkzeugRolle>;
  /** Variablen der Vorlage (Startwerte im Editor). */
  variables?: WorkflowDefinition["variables"];
}

const kette = (names: string[]): WorkflowConnections => {
  const c: WorkflowConnections = {};
  for (let i = 0; i < names.length - 1; i++) c[names[i]!] = { main: [[{ node: names[i + 1]!, index: 0 }]] };
  return c;
};

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: "firmen-kurzprofil-telegram",
    name: "Firmen-Kurzprofil per Telegram",
    description: "Für eine Firma: Kurzübersicht aus dem vollständigen Firmen-Kontext erstellen und per Telegram senden. Eignet sich als Sub-Workflow.",
    tools: ["telegram_send_message"],
    scope: "company",
    trigger: { kind: "manual" },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      {
        name: "Kurzübersicht",
        type: "ai",
        mode: "allItems",
        parameters: {
          prompt:
            "Erstelle eine Kurzübersicht zu {{ $company.name }} für einen Vertriebler auf dem Handy: 3 bis 5 Sätze zu Tätigkeit, Größe, Finanzlage ($umsatz_letztes_jahr ?? \"Umsatz unbekannt\", $kassenbestand ?? \"Kassenbestand unbekannt\"), Auffälligkeiten und ein Gesprächsaufhänger. Ansprechpartner: $ansprechpartner_geschaeftsfuehrung ?? \"keiner bekannt\".",
          outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
        },
      },
      { name: "Telegram senden", type: "tool", mode: "allItems", parameters: { tool: "telegram_send_message", args: { text: "📌 {{ $company.name }}\n\n{{ $json.text }}" } } },
    ],
    connections: kette(["Start", "Kurzübersicht", "Telegram senden"]),
  },
  {
    id: "radar-import-bericht",
    name: "Radar-Firmen importieren, danach je Firma Bericht per Telegram",
    description: "Prime-Workflow: Radar-Kandidaten ab Mindest-Score importieren, warten bis das Firmenprofil aller Firmen verarbeitet ist, dann je fertiger Firma den Sub-Workflow „Firmen-Kurzprofil per Telegram“ starten.",
    tools: ["discovery_candidates", "discovery_decide", "telegram_send_message"],
    scope: "none",
    trigger: { kind: "manual" },
    requires: "firmen-kurzprofil-telegram",
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Radar-Kandidaten", type: "tool", mode: "allItems", parameters: { tool: "discovery_candidates", args: { limit: 200 } } },
      { name: "Score-Filter", type: "filter", parameters: { condition: "{{ ($json.matchScore ?? 0) >= $vars.mindestScore && !$json.inMeinerListe }}" } },
      {
        name: "Importieren",
        type: "tool",
        mode: "allItems",
        parameters: { tool: "discovery_decide", args: { decisions: "{{ $input.all().map(i => ({ discoveryId: i.json.discoveryId, decision: 'imported' })) }}" } },
      },
      { name: "Auf Verarbeitung warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}" } },
      { name: "Nur fertige", type: "filter", parameters: { condition: "{{ $json.state === 'completed' }}" } },
      { name: "Bericht je Firma", type: "subworkflow", mode: "perItem", parameters: { workflowId: "" } },
    ],
    connections: kette(["Start", "Radar-Kandidaten", "Score-Filter", "Importieren", "Auf Verarbeitung warten", "Nur fertige", "Bericht je Firma"]),
    settings: { maxItemsPerRun: 1000 },
  },
  {
    id: "lead-entwurf-postfach",
    name: "Neuer Lead: Entwurf in mein Postfach",
    description:
      "Ereignis-Workflow (Feedback Patrick 2026-10-31): Reagiert jemand auf einen beobachteten LinkedIn-Post und ist die Firma sicher zugeordnet, übernimmt AVA den Lead (Firma in den Bestand, Person als Kontakt), wartet auf Profil, Kontakte und E-Mail-Adressen, schreibt eine kurze persönliche Ansprache mit Bezug auf den Post und legt sie als Entwurf in den Entwürfe-Ordner deines Postfachs. Du prüfst und verschickst selbst. Ohne bekannte Adresse endet der Lauf mit einer Meldung.",
    tools: ["linkedin_lead_uebernehmen", "mail_entwurf_ablegen"],
    scope: "company",
    trigger: { kind: "event", event: "linkedin.lead" },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Nur sichere Zuordnung", type: "filter", parameters: { condition: "{{ ($json.konfidenz ?? 0) >= 0.8 && !!$json.leadId }}" } },
      { name: "Lead übernehmen", type: "tool", mode: "perItem", parameters: { tool: "linkedin_lead_uebernehmen", args: { leadId: "{{ $json.leadId }}" } } },
      { name: "Auf Verarbeitung warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", bis: ["companyProfile", "companyContact", "companyEmail"] } },
      { name: "Nur fertige", type: "filter", parameters: { condition: "{{ $json.state === 'completed' }}" } },
      {
        name: "Ansprache schreiben",
        type: "ai",
        mode: "perItem",
        parameters: {
          prompt:
            "Schreib eine kurze, persönliche E-Mail an {{ $('Start').first().json.person }} ({{ $('Start').first().json.rolle ?? 'Rolle unbekannt' }}) bei {{ $company.name }}. " +
            "Anlass: die Person hat {{ $('Start').first().json.aktivitaet === 'comment' ? 'diesen Post kommentiert' : 'auf diesen Post reagiert' }}: {{ $('Start').first().json.postUrl }}. " +
            "Kommentar: {{ $('Start').first().json.kommentar ?? '(keiner)' }}. " +
            "Geh auf das Thema des Posts bzw. den Kommentar ein, nenne einen konkreten Bezug zur Firma aus dem Kontext, kein Verkaufsdruck, höchstens 120 Wörter, Sie-Form (Du nur, wenn der Kommentar es nahelegt), mit Anrede und Grußformel ohne Signatur. " +
            "Suche im Firmen-Kontext die E-Mail-Adresse GENAU dieser Person (Kontakte; jede dort als `email` gespeicherte Adresse zählt, auch eine abgeleitete, gleich welcher `emailStatus`). Gib sie als `an` zurück; gibt es keine oder nur eine abgelehnte (`emailAbgelehnt`), `an` = null und `grund` nennt, warum. Bilde selbst keine Adresse.",
          outputSchema: {
            type: "object",
            required: ["betreff", "text"],
            properties: { an: { type: ["string", "null"] }, betreff: { type: "string" }, text: { type: "string" }, grund: { type: ["string", "null"] } },
          },
        },
      },
      { name: "Adresse bekannt", type: "if", parameters: { condition: "{{ !!$json.an }}" } },
      { name: "Entwurf ablegen", type: "tool", mode: "perItem", parameters: { tool: "mail_entwurf_ablegen", args: { an: ["{{ $json.an }}"], betreff: "{{ $json.betreff }}", text: "{{ $json.text }}" } } },
      { name: "Keine Adresse", type: "stop", parameters: { message: "Für {{ $('Start').first().json.person }} ({{ $company.name }}) ist keine E-Mail-Adresse bekannt ({{ $json.grund ?? 'kein Grund genannt' }}); kein Entwurf angelegt." } },
    ],
    connections: {
      ...kette(["Start", "Nur sichere Zuordnung", "Lead übernehmen", "Auf Verarbeitung warten", "Nur fertige", "Ansprache schreiben", "Adresse bekannt"]),
      "Adresse bekannt": { main: [[{ node: "Entwurf ablegen", index: 0 }], [{ node: "Keine Adresse", index: 0 }]] },
    },
    settings: { notifyOnFinish: true },
  },
  {
    id: "radar-heiss-kurzprofil",
    name: "Neuer heißer Radar-Treffer: Kurzprofil per Telegram",
    description: "Ereignis-Workflow: Sobald der Radar einen neuen heißen Kandidaten meldet, kommt sofort ein Kurzprofil aus dem Mini-Profil per Telegram.",
    tools: ["telegram_send_message"],
    scope: "company",
    trigger: { kind: "event", event: "radar.newHot" },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      {
        name: "Kurzprofil",
        type: "ai",
        mode: "allItems",
        parameters: {
          prompt: "Fasse den Radar-Kandidaten {{ $company.name }} in 3 Sätzen zusammen (Tätigkeit, warum er zum ICP passt, Score {{ $json.score }}) und nenne einen Gesprächsaufhänger.",
          outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
        },
      },
      { name: "Telegram senden", type: "tool", mode: "allItems", parameters: { tool: "telegram_send_message", args: { text: "🔥 Neuer Radar-Treffer: {{ $company.name }}\n\n{{ $json.text }}\n\nEntscheiden unter Firmen → Radar." } } },
    ],
    connections: kette(["Start", "Kurzprofil", "Telegram senden"]),
  },
  {
    id: "crm-notiz-nach-import",
    name: "Nach Import: Zusammenfassung als HubSpot-Notiz",
    description: "Ereignis-Workflow: Ist eine Firma fertig verarbeitet, wird eine Kurzfassung des Profils als Notiz an die verknüpfte HubSpot-Company geschrieben (Schreib-Schritt, Freigabe nötig).",
    tools: ["crm_search_hubspot_companies", "crm_create_hubspot_note"],
    scope: "company",
    trigger: { kind: "event", event: "import.finished" },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "HubSpot-Company suchen", type: "tool", mode: "allItems", parameters: { tool: "crm_search_hubspot_companies", args: { query: "{{ $company.name }}", limit: 3 }, outputPath: "items" } },
      { name: "Nur eindeutige Treffer", type: "filter", parameters: { condition: "{{ $input.count === 1 }}" } },
      {
        name: "Zusammenfassung",
        type: "ai",
        mode: "allItems",
        parameters: {
          prompt: "Fasse das AVA-Profil von {{ $company.name }} als CRM-Notiz zusammen (max 8 Zeilen): Tätigkeit, Größe, Finanzen ($umsatz_letztes_jahr ?? \"unbekannt\"), Besonderheiten.",
          outputSchema: { type: "object", required: ["body"], properties: { body: { type: "string" } } },
        },
      },
      {
        name: "Notiz anlegen",
        type: "tool",
        mode: "allItems",
        parameters: { tool: "crm_create_hubspot_note", args: { body: "{{ $json.body }}", associations: [{ objectType: "companies", objectId: "{{ $('HubSpot-Company suchen').item.json.id }}" }] } },
      },
    ],
    connections: kette(["Start", "HubSpot-Company suchen", "Nur eindeutige Treffer", "Zusammenfassung", "Notiz anlegen"]),
  },
  // docs/PLAN_CLOSE_MCP.md C5 — LinkedIn-Ansprache ueber CompLeadly mit Rueckmeldung nach Close.
  // Nur Werkzeuge der verbundenen Dienste (Rollen), keine Logik je Kunde.
  {
    id: "linkedin-ansprache-compleadly",
    name: "LinkedIn-Ansprache über CompLeadly",
    description:
      "Für eine Firma: AVA holt die Kontakte mit LinkedIn-Profil, du gibst frei, welche an CompLeadly gehen, und AVA legt sie dort in deine Zielgruppe. Die Ansprache selbst (Kontaktanfrage, Nachfassen) läuft in CompLeadly und wird dort freigegeben. Braucht CompLeadly unter Einstellungen → Verbindungen → Weitere Dienste.",
    tools: ["company_contacts"],
    rollen: {
      outreachProfil: { dienstName: "CompLeadly", dienst: /complead/i, muster: /(import|add|insert|create|upsert).*(profile|lead|contact)|(profile|lead|contact).*(import|add|insert|create|upsert)/i, zweck: "LinkedIn-Profil in eine Zielgruppe übernehmen" },
    },
    variables: { zielgruppe: { label: "Zielgruppe in CompLeadly", type: "string", value: "AVA" } },
    scope: "company",
    trigger: { kind: "manual" },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Kontakte holen", type: "tool", mode: "allItems", parameters: { tool: "company_contacts", args: { companyId: "{{ $company.companyId }}" } } },
      { name: "Mit LinkedIn-Profil", type: "filter", parameters: { condition: "{{ !!$json.linkedin }}" } },
      { name: "Freigabe", type: "human", parameters: { prompt: "{{ $input.count }} Kontakte von {{ $company.name }} an CompLeadly übergeben?", previewFields: ["name", "rolle", "linkedin"] } },
      {
        name: "An CompLeadly",
        type: "tool",
        mode: "perItem",
        parameters: {
          tool: "@rolle:outreachProfil",
          args: {
            "@linkedinUrl": "{{ [$json.linkedin].flat()[0] }}",
            "@name": "{{ $json.name }}",
            "@firma": "{{ $company.name }}",
            "@position": "{{ $json.rolle ?? '' }}",
            "@zielgruppe": "{{ $vars.zielgruppe }}",
          },
        },
      },
    ],
    connections: kette(["Start", "Kontakte holen", "Mit LinkedIn-Profil", "Freigabe", "An CompLeadly"]),
  },
  // docs/PLAN_KONTAKTSTRECKE.md KS10 — Verlauf einer Kontaktstrecke ins CRM spiegeln. Die Rollen nennen
  // nur die Art des Werkzeugs; welcher verbundene Dienst sie erfuellt, entscheidet sich beim Anlegen.
  {
    id: "strecke-verlauf-crm",
    name: "Kontaktstrecke: Verlauf ins CRM",
    description:
      "Ereignis-Workflow: Wird in einer Kontaktstrecke etwas festgehalten (vorbereitet, gesendet, Antwort mit Einordnung, Brief übergeben, Anruf mit Ergebnis, Termin), schreibt AVA eine Notiz an den verknüpften Eintrag der Firma im CRM. Bei einer Antwort, die dich braucht, und bei einem Termin legt AVA zusätzlich eine Aufgabe an. So sieht auch jemand ohne AVA den Verlauf je Firma. Braucht ein verbundenes CRM mit Werkzeugen für Notizen und Aufgaben und die Verknüpfung der Firma mit ihrem CRM-Eintrag; ohne Verknüpfung passiert nichts. Hat die Firma mehrere Verknüpfungen, gilt die erste.",
    tools: ["crm_list_links_for_company"],
    rollen: {
      crmNotiz: allgemeineRolle("notiz_ablegen", "Notiz am CRM-Eintrag der Firma ablegen"),
      crmAufgabe: allgemeineRolle("aufgabe_anlegen", "Aufgabe am CRM-Eintrag der Firma anlegen"),
    },
    scope: "company",
    trigger: { kind: "event", event: "strecke.aktivitaet" },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "CRM-Verknüpfung", type: "tool", mode: "allItems", parameters: { tool: "crm_list_links_for_company", args: { companyId: "{{ $company.companyId }}" } } },
      { name: "CRM-Eintrag", type: "transform", parameters: { fields: { crmEintragId: "{{ ($json.links ?? []).map(l => l.crmExternalId)[0] ?? '' }}" } } },
      { name: "Nur mit CRM-Eintrag", type: "filter", parameters: { condition: "{{ !!$json.crmEintragId }}" } },
      {
        name: "Notiz im CRM",
        type: "tool",
        mode: "perItem",
        parameters: { tool: "@rolle:crmNotiz", args: { "@leadId": "{{ $json.crmEintragId }}", "@text": "Kontaktstrecke · {{ $('Start').first().json.text }}" } },
      },
      {
        name: "Braucht dich?",
        type: "if",
        parameters: { condition: "{{ $('Start').first().json.ereignis === 'termin' || $('Start').first().json.ergebnis === 'termin' || ($('Start').first().json.ereignis === 'antwort' && ['interesse', 'einwand', 'unklar'].includes($('Start').first().json.klasse)) }}" },
      },
      {
        name: "Aufgabe im CRM",
        type: "tool",
        mode: "perItem",
        parameters: {
          tool: "@rolle:crmAufgabe",
          args: {
            "@leadId": "{{ $('CRM-Eintrag').first().json.crmEintragId }}",
            "@text": "{{ $('Start').first().json.ereignis === 'antwort' ? 'Antwort von ' + ($('Start').first().json.person || $('Start').first().json.companyName) + ' bearbeiten' : 'Termin mit ' + ($('Start').first().json.person || $('Start').first().json.companyName) + ' vorbereiten' }}",
          },
        },
      },
    ],
    connections: {
      ...kette(["Start", "CRM-Verknüpfung", "CRM-Eintrag", "Nur mit CRM-Eintrag", "Notiz im CRM", "Braucht dich?"]),
      "Braucht dich?": { main: [[{ node: "Aufgabe im CRM", index: 0 }], []] },
    },
    settings: { notifyOnFinish: false },
  },
  {
    id: "compleadly-rueckmeldung-close",
    name: "CompLeadly-Rückmeldung als Notiz in Close",
    description:
      "Ereignis-Workflow: Meldet CompLeadly etwas über den Rückkanal (Kontaktanfrage angenommen, Nachricht gesendet, Lead hat geantwortet) und kennt AVA die Person in deinem Bestand, schreibt AVA eine Notiz an den verknüpften Lead in Close. Hat der Lead geantwortet, legt AVA zusätzlich eine Aufgabe zum Nachfassen an. Braucht Close und CompLeadly unter Einstellungen → Verbindungen → Weitere Dienste und den CompLeadly-Rückkanal.",
    tools: ["crm_list_links_for_company"],
    rollen: {
      crmNotiz: { dienstName: "Close", dienst: /^close/i, namen: ["create_note"], muster: /note/i, zweck: "Notiz an einem Lead anlegen" },
      crmAufgabe: { dienstName: "Close", dienst: /^close/i, namen: ["create_task"], muster: /task/i, zweck: "Aufgabe an einem Lead anlegen" },
    },
    scope: "company",
    trigger: { kind: "event", event: "dienst.ereignis", filter: { dienst: "compleadly" } },
    nodes: [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Close-Verknüpfung", type: "tool", mode: "allItems", parameters: { tool: "crm_list_links_for_company", args: { companyId: "{{ $company.companyId }}" } } },
      { name: "Close-Lead", type: "transform", parameters: { fields: { closeLeadId: "{{ ($json.links ?? []).filter(l => l.crmType === 'CLOSE').map(l => l.crmExternalId)[0] ?? '' }}" } } },
      { name: "Nur mit Close-Lead", type: "filter", parameters: { condition: "{{ !!$json.closeLeadId }}" } },
      {
        name: "Notiz in Close",
        type: "tool",
        mode: "perItem",
        parameters: {
          tool: "@rolle:crmNotiz",
          args: {
            "@leadId": "{{ $json.closeLeadId }}",
            "@text": "LinkedIn über CompLeadly: {{ $('Start').first().json.typ ?? 'Ereignis' }} · {{ $('Start').first().json.name ?? '' }}{{ $('Start').first().json.position ? ' (' + $('Start').first().json.position + ')' : '' }} {{ $('Start').first().json.linkedin ?? '' }}",
          },
        },
      },
      { name: "Hat geantwortet?", type: "if", parameters: { condition: "{{ ['lead_replied', 'leadreplied', 'replied', 'reply', 'lead replied'].includes(String($('Start').first().json.typ ?? '').toLowerCase()) }}" } },
      {
        name: "Aufgabe in Close",
        type: "tool",
        mode: "perItem",
        parameters: {
          tool: "@rolle:crmAufgabe",
          args: {
            "@leadId": "{{ $('Close-Lead').first().json.closeLeadId }}",
            "@text": "Antwort auf LinkedIn von {{ $('Start').first().json.name ?? 'Kontakt' }} prüfen und nachfassen",
          },
        },
      },
    ],
    connections: {
      ...kette(["Start", "Close-Verknüpfung", "Close-Lead", "Nur mit Close-Lead", "Notiz in Close", "Hat geantwortet?"]),
      "Hat geantwortet?": { main: [[{ node: "Aufgabe in Close", index: 0 }], []] },
    },
  },
];

export function templateToDefinition(t: WorkflowTemplate, subWorkflowId?: string): Pick<WorkflowDefinition, "name" | "description" | "nodes" | "connections" | "trigger" | "variables" | "settings" | "origin"> {
  const nodes: WorkflowNode[] = t.nodes.map((n, i) => ({
    ...n,
    id: n.id ?? `n${i}`,
    position: [80 + i * 260, 120] as [number, number],
    parameters: n.type === "subworkflow" && subWorkflowId ? { ...n.parameters, workflowId: subWorkflowId } : n.parameters,
  }));
  return {
    name: t.name,
    description: t.description,
    nodes,
    connections: t.connections,
    variables: t.variables ?? (t.id === "radar-import-bericht" ? { mindestScore: { label: "Mindest-Score", type: "number", value: 80 } } : {}),
    settings: { ...DEFAULT_WORKFLOW_SETTINGS, scope: t.scope, ...(t.settings ?? {}) },
    origin: { kind: "assistant" },
    trigger: t.trigger,
  };
}

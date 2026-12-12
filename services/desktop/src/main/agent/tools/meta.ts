import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { Tool } from "../types";
import type { ToolRegistry } from "../tool-registry";

// v0.1.240 — Lazy-Tool-Loading (Tool-Search + Tool-Load).
//
// Vorher haben wir bei jedem Turn ~40 Tool-Schemas mit fetten
// Beschreibungen mitgeschickt. Das hat bei OpenAI/Anthropic pro
// komplexer Anfrage 15-20 Cent gefressen, obwohl die meisten Tools
// gar nicht relevant waren. Jetzt sieht das Modell pro Turn nur
// einen winzigen Kern (tool_search/tool_load/skill_*/ask_user_*) und
// muss alles andere aktiv anfordern.
//
// Workflow für den Agent:
//   1. Anfrage ankommt, passende Tools fehlen im Kontext
//   2. `tool_search("notion CRM update")` → bekommt Top-Treffer mit
//      einer kurzen Summary pro Tool
//   3. `tool_load(["notion_list_databases", "notion_update_page", ...])`
//      → Tools landen in conversation.loadedToolNames, sind ab dem
//      NÄCHSTEN Turn im LLM-Kontext verfügbar
//   4. Normaler Tool-Call wie gewohnt
//
// Wichtig: Der ReAct-Loop in orchestrator.ts baut die `tools[]`-Liste
// VOR JEDEM Provider-streamChat-Call neu (siehe runLoop, for-Schleife
// über STEP_BUDGET). Damit greifen tool_load-Mutationen am
// loadedToolNames-Set schon im nächsten Step der gleichen User-Anfrage
// — der Agent kann also tool_search, tool_load und die eigentliche
// Aktion in einem einzigen User-Turn machen.

export interface ConversationToolLoadState {
  /** Read-only view of currently loaded tool names. Used by tool_search
   *  to mark already-loaded results so the LLM doesn't request them
   *  again. */
  getLoaded(): ReadonlySet<string>;
  /** Add names to the conversation's loaded-set. Unknown names get
   *  reported back so the LLM can correct typos via a follow-up
   *  tool_search. Returns three buckets so the LLM can see exactly
   *  what happened. */
  load(names: readonly string[]): {
    loaded: string[];
    alreadyLoaded: string[];
    unknown: string[];
  };
}

export interface MetaToolDeps {
  registry: ToolRegistry;
  /** Names that ALWAYS travel in the LLM context — `tool_search` skips
   *  them in its result so the agent doesn't get told "load
   *  ask_user_text" (which is already there). */
  coreToolNames: ReadonlySet<string>;
  /** Per-call accessor: the orchestrator updates a cell pointing at
   *  the currently-processed conversation right before invoking
   *  meta-tool.run(). This works because the orchestrator handles one
   *  input at a time per instance. */
  currentLoadState: () => ConversationToolLoadState;
  /** L3 (docs/PLAN_LOESUNGSKARTEN.md): Loesungskarten, die tool_search mitliefert. */
  wissen?: () => import("../../wissen/suche").WissensIndex | null;
}

/**
 * Extract a one-line summary from a tool. If the tool has an explicit
 * `summary`, use it. Otherwise take the first sentence of the
 * description, truncated to 200 chars — good-enough fallback so the
 * search returns reasonable results before every tool is hand-curated.
 */
function summaryOf(tool: Tool): string {
  if (tool.summary) return tool.summary;
  // First sentence: split on first period followed by space/newline/end.
  const desc = tool.description.trim();
  const match = desc.match(/^.+?[.!?](?:\s|$)/);
  const sentence = match ? match[0].trim() : desc;
  return sentence.length > 200 ? sentence.slice(0, 197) + "…" : sentence;
}

/**
 * Score a tool against a query. Higher = more relevant.
 *
 * Heuristic: name-match dominates (a tool called `notion_update_page`
 * with query "notion update" should top the list). Summary matches
 * are next, description matches lowest. Multi-word queries are OR'd
 * with per-word scoring so a long query like "update notion CRM row"
 * still ranks the notion-update-tool highest.
 */
function scoreTool(tool: Tool, queryWords: readonly string[]): number {
  const name = tool.name.toLowerCase();
  const summary = summaryOf(tool).toLowerCase();
  const desc = tool.description.toLowerCase();
  const category = (tool.category ?? "").toLowerCase();
  let score = 0;
  for (const word of queryWords) {
    if (!word) continue;
    if (name.includes(word)) score += 10;
    if (category && category.includes(word)) score += 8;
    if (summary.includes(word)) score += 5;
    if (desc.includes(word)) score += 1;
  }
  return score;
}

export function buildMetaTools(deps: MetaToolDeps): Tool[] {
  const toolSearch = defineTool({
    name: "tool_search",
    summary:
      "Find tools AND knowledge (how AVA does something, how to set something up). ALWAYS call this when you need a capability that isn't in your visible tool list, and for every how/can/set-up question before saying something is not possible.",
    category: "meta",
    description:
      "Search the full tool catalogue AND AVA's knowledge cards. `wissen` (if present) holds up to 3 solution cards: what AVA can do for that request and how, in user language, plus `aktionen` (e.g. app_oeffnen with ziel/dienst) you can execute directly when the user wants it. Answer from the card in your own words, never quote tool names to the user. If you answer from a card that has `aktionen` the user may want next and you did not execute them yourself, end your reply with one last line `[Karte: <karte>]` (the id from `karte`): the app removes that line and shows the card's actions as buttons under your answer, so do not describe the buttons. Pass the user's request in their own words as query for best knowledge hits. Returns the top tool matches with a short summary per tool. Use this when you need a capability (e.g. \"Notion update\", \"LinkedIn scrape\", \"voice transcribe\") that isn't in your current tool list. After picking results, call `tool_load` with their names to bring them into your context — they'll be available starting NEXT turn. Already-loaded tools are excluded from the result so you don't waste a load on something already present. Query is case-insensitive, multi-word, scored highest on name then summary then full description.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Search keywords. Multi-word OK (e.g. 'notion crm update', 'linkedin scrape', 'memory recall').",
        },
        limit: {
          type: "integer",
          description:
            "Max results to return (default 8, max 20). Higher = more options + bigger response.",
        },
      },
      required: ["query"],
    },
    schema: yup.object({
      query: yup
        .string()
        .trim()
        .min(1, "query darf nicht leer sein")
        .required("query fehlt — was suchst du? (z. B. 'notion update')"),
      limit: yup.number().integer().min(1).max(20).optional(),
    }),
    run: async (args, ctx) => {
      const kanal = (ctx.conversationId ?? "").startsWith("telegram-") ? ("telegram" as const) : ("desktop" as const);
      const wissenIndex = deps.wissen?.() ?? null;
      const wissen = wissenIndex
        ? (await wissenIndex.suchen(args.query, { limit: 3, kanal }).catch(() => [])).map((t) => ({
            karte: t.karte.id,
            titel: t.karte.titel,
            loesung: t.karte.loesung,
            ...(t.karte.aktionen.length ? { aktionen: t.karte.aktionen } : {}),
            relevanz: t.relevanz,
          }))
        : [];
      const mitWissen = <T extends Record<string, unknown>>(r: T): T & { wissen?: typeof wissen } => (wissen.length ? { wissen, ...r } : r);
      const queryWords = args.query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 1);
      const loaded = deps.currentLoadState().getLoaded();
      const candidates = deps.registry.list().filter((t) => {
        if (deps.coreToolNames.has(t.name)) return false;
        if (loaded.has(t.name)) return false;
        return true;
      });
      const scored = candidates
        .map((t) => ({ tool: t, score: scoreTool(t, queryWords) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, args.limit ?? 8);
      const hits = scored.map(({ tool }) => ({
        name: tool.name,
        category: tool.category ?? null,
        summary: summaryOf(tool),
      }));
      // If nothing matched, return a helpful hint instead of an empty
      // list — saves the model from a confused "what now" cycle.
      if (hits.length === 0) {
        if (wissen.length) return { wissen, hits: [] };
        return {
          hits: [],
          hint:
            "Keine Treffer. Versuch's mit anderen Stichwörtern (z. B. einzelne Worte statt Phrasen). Oder die gesuchte Funktion existiert noch nicht als Tool — dann sag dem Nutzer das offen.",
        };
      }
      // v0.1.244 — Bundle-Hint. Wenn die Treffer aus einem bekannten
      // Workflow stammen, hängen wir die volle Bundle-Liste dran. So
      // lädt der Agent in EINEM tool_load die ganze Gruppe statt
      // unter-spezifisch nur die ersten 2 Treffer. Lazy-Loading bringt
      // sonst eine Regression: für „Firma X" lädt der Agent nur
      // company_search + company_crm_summary und verpasst die
      // restlichen 4 Recherche-Tools.
      const bundle = detectBundle(hits, args.query);
      if (bundle) {
        return mitWissen({
          hits,
          suggestedBundle: bundle,
          bundleHint:
            `TIPP: Statt nur die Top-Treffer zu laden, ruf direkt ` +
            `tool_load([${bundle.tools.map((t) => `"${t}"`).join(", ")}]) ` +
            `für den vollen ${bundle.label}-Bundle. Das spart Roundtrips ` +
            `und ermöglicht den parallelen Fan-Out.`,
        });
      }
      return mitWissen({ hits });
    },
    preview: (r) => {
      const hits = (r.hits as Array<unknown>) ?? [];
      const w = ((r as { wissen?: unknown[] }).wissen)?.length ?? 0;
      return `${hits.length} Tool-Treffer${w ? `, ${w} Lösungskarten` : ""}`;
    },
  });

  const toolLoad = defineTool({
    name: "tool_load",
    summary:
      "Load discovered tools into your context. Call after `tool_search` returns relevant matches.",
    category: "meta",
    description:
      "Bring one or more tools into your live tool-list. The loaded tools are usable starting with the NEXT step of the current answer cycle — you can call `tool_load` and then immediately invoke the freshly-loaded tool in the same user turn. Tools stay loaded for the rest of this conversation, so you only need to load them once. Unknown names are reported back — don't retry blindly, do another `tool_search` with corrected keywords. Already-loaded tools and core tools are silently ignored (no-op).",
    parameters: {
      type: "object",
      properties: {
        names: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 50,
          description:
            "Tool names to load (as returned by `tool_search`). Pass an ENTIRE bundle in ONE call (e.g. all CRM/HubSpot read tools for a CRM query) — up to 50 at once. Don't load one-by-one and don't ask the user first.",
        },
      },
      required: ["names"],
    },
    schema: yup.object({
      names: yup
        .array()
        .of(yup.string().trim().required())
        .min(1, "names darf nicht leer sein")
        // v0.1.389 — Cap von 20 auf 50 angehoben. Das HubSpot-CRM-Bundle hat
        // ~36 Tools; bei 20 schlug „lade das ganze Bundle auf einmal" (so der
        // System-Prompt) mit einem Fehler fehl → unnötiges Splitten + wirkte
        // unentschlossen. Pro-Call-Cap begrenzt NICHT den Gesamtkontext (das
        // täte nur ein Total-Cap), daher kostenneutral ggü. Batch-Laden.
        .max(50, "höchstens 50 Tools auf einmal")
        .required("names fehlt"),
    }),
    run: async (args) => {
      const result = deps.currentLoadState().load(args.names);
      return result;
    },
    preview: (r) => {
      const loaded = (r.loaded as string[] | undefined) ?? [];
      const unknown = (r.unknown as string[] | undefined) ?? [];
      const parts: string[] = [];
      if (loaded.length > 0) parts.push(`${loaded.length} geladen`);
      if (unknown.length > 0) parts.push(`${unknown.length} unbekannt`);
      return parts.join(", ") || "Tool-Load: nichts neues";
    },
  });

  return [toolSearch, toolLoad];
}

/**
 * Names of the always-present tools. Kept here so `selectToolsForTurn`,
 * `tool_search` (skip-list) and the system-prompt builder all agree on
 * the canonical core. Touch this list with care — every addition
 * means more tokens per turn for EVERY conversation.
 */
export const ALWAYS_ON_CORE_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  // Meta — the discovery surface itself.
  "tool_search",
  "tool_load",
  // Skills — the agent constantly checks if a stored skill matches the
  // user's intent; these are cheap (read-only) and frequently used.
  "skill_search",
  "skill_get",
  // UI primitives — needed by half the workflows; trivially small.
  "ask_user_choice",
  "ask_user_text",
  // L1 (docs/PLAN_LOESUNGSKARTEN.md): Seite der App oeffnen statt Klickpfade diktieren.
  "app_oeffnen",
  // L6: Zugang sicher im Chat erfassen (Lösungskarten verweisen darauf).
  "zugang_anfordern",
  // v0.1.284 — Self-Correction-Feedback-Loop. Soll in jedem Kontext
  // aufrufbar sein, damit der Agent es nicht "vergisst", wenn ein Skill
  // mit allowed-tools-Liste aktiv ist.
  "report_self_correction",
  // v0.1.334 — Firmen-Daten-Recherche-Core. Die SOUL.md verpflichtet
  // den Agent dazu, BEI JEDER firmenspezifischen Frage einen Tool-Call
  // zu machen BEVOR er textlich antwortet. Wenn diese Tools nicht
  // sofort im Tool-Surface sind, muss der Agent erst tool_search +
  // tool_load durchlaufen — zusätzliche Friction, die in der Praxis
  // dazu führt, dass er den Daten-Pfad überspringt und halluziniert.
  // Always-on macht die Datenabfrage zum 1-Hop-Pfad.
  //
  // Token-Kosten: ca. +3-5k pro Turn (Schemas der 6 Tools). Bei
  // Anthropic-Subscription (User-Setup) irrelevant. Bei API-Abrechnung
  // ist der Trade-off zugunsten "weniger Halluzinationen" klar.
  // 2026-09-30 (W1): company_profile und company_publications sind ueber
  // company_get { bereiche } erreichbar und nicht mehr im Kern (spart ihre
  // Schemas je Zug); einzeln weiter ladbar.
  "company_search",
  "company_get",
  "company_contacts",
  "crm_search_hubspot_companies",
  // 2026-11-04 (Bestandssuche S5): "Gibt es Firmen, die X bieten?" ist
  // die haeufigste Bestandsfrage. Ueber tool_search/tool_load fragte das
  // Modell lieber zweimal nach und antwortete dann aus dem Training
  // (Befund Joyce 2026-11-04, 300k Tokens ohne einen Suchaufruf).
  // Always-on macht die Bestandssuche zum 1-Hop-Pfad.
  "bestand_suchen",
  // 2026-11-08 (PM-2026-0009): Personenfragen ("E-Mail von X") gehen direkt
  // an die Kontakte, ohne Umweg ueber Firmensuche und Rueckfrage.
  "kontakt_suchen",
  // 2026-12-01 (PM-2026-0061): Fehlt eine einzelne Person, startete das Modell die
  // Ansprechpartner-Recherche der ganzen Firma neu. Der gezielte Weg ist immer da.
  "person_recherche",
  // 2026-11-19 (Firmenhistorie H2): "Welche neuen Vertriebsleiter gab es?" lief
  // ueber alerts_list und fand nur die persoenlich gemeldete Auswahl der letzten
  // Tage (Befund Patrick 2026-11-19). Always-on wie bestand_suchen.
  "firmen_ereignisse",
  // 2026-11-19 (Erstansprache, Patrick): Ansprachen nutzten erst nach 8-10
  // Runden alle Daten. Vorbereitung und Pruefung immer da, wie bestand_suchen.
  "ansprache_vorbereiten",
  "ansprache_pruefen",
]);

// v0.1.244 — Tool-Bundles. Wenn `tool_search` Treffer aus einer
// bekannten Workflow-Gruppe liefert, hängt es einen Bundle-Hint an
// das Result, sodass der Agent in EINEM tool_load die ganze Gruppe
// holt statt unter-spezifisch nur die ersten 2 Treffer. Verhindert
// die Lazy-Loading-Regression beim Fan-Out für Firmen-Recherche.
//
// Match-Logik: wenn min. 2 der Top-Treffer zu einem Bundle gehören,
// gilt der Bundle als detected. Plus Query-Hint-Matches.
interface ToolBundle {
  label: string;
  tools: readonly string[];
  /** Lowercase query terms that strongly suggest this bundle even
   *  before we look at the hits. */
  queryHints: readonly string[];
}

const KNOWN_BUNDLES: readonly ToolBundle[] = [
  {
    // Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md): Die Werkzeuge greifen ineinander
    // (Stand lesen, Schritt festhalten, Sperre pruefen); einzeln geladen fehlt die Haelfte.
    label: "Kontaktstrecke",
    tools: ["strecken", "strecke_faellig", "strecke_lead", "strecke_leads", "strecke_schritt_melden", "strecke_lead_aufnehmen", "strecke_kandidaten", "strecke_lead_aendern", "strecke_tagesfreigabe", "kontakt_pruefen", "kontakt_sperren"],
    queryHints: ["strecke", "strecken", "sequenz", "kadenz", "kontaktstrecke", "akquise", "lead", "kontaktsperre", "sperre", "widerspruch", "prüfliste", "fällig", "nachfassen", "wiedervorlage"],
  },
  {
    label: "Firmen-Recherche",
    tools: [
      "company_search",
      "company_get",
      "company_profile",
      "company_publications",
      "company_contacts",
      "company_crm_summary",
    ],
    queryHints: ["firma", "firmen", "company", "übersicht", "recherche"],
  },
  {
    // 2026-11-13 (PLAN_APP_UI.md, Stufe A): Finanzfragen holten sich
    // publication_search und company_publications in zwei Suchen und zwei
    // Ladevorgaengen. Als Buendel kommt beides in einem tool_load; der
    // Prompt schickt Finanzfragen ohnehin zuerst zu company_get.
    label: "Jahresabschluss",
    tools: ["company_publications", "publication_search"],
    queryHints: ["jahresabschluss", "bilanz", "lagebericht", "guv", "finanzen", "kennzahlen", "umsatz", "publikation"],
  },
  {
    label: "Notion-CRM-Update",
    tools: [
      "notion_list_databases",
      "notion_introspect_database",
      "notion_query_database",
      "notion_get_page",
      "notion_create_page",
      "notion_update_page",
      "notion_delete_page",
    ],
    queryHints: ["notion", "crm update", "datenbank", "löschen"],
  },
  {
    // v0.1.296 — Obsidian-CRM-Bundle: Frontmatter-Patch + Delete + Read.
    // Aktiviert wenn der User über Vault/Frontmatter/Obsidian-Notes
    // spricht. Get-Tool ist im Bundle, weil der Skill-Playbook
    // explizit vor jedem update einen get_note vorsieht (Key-Namen +
    // Werte-Typ lernen).
    label: "Obsidian-CRM-Update",
    tools: [
      "obsidian_search",
      "obsidian_list_notes",
      "obsidian_introspect_folder",
      "obsidian_list_tags",
      "obsidian_search_by_tag",
      "obsidian_get_note",
      "obsidian_create_note",
      "obsidian_update_frontmatter",
      "obsidian_append_to_note",
      "obsidian_delete_note",
    ],
    queryHints: [
      "obsidian",
      "vault",
      "frontmatter",
      "notiz aktualisieren",
      "obsidian crm",
      "tag",
    ],
  },
  {
    label: "HubSpot-CRM-Update",
    tools: [
      "crm_status",
      "company_search",
      "crm_list_links_for_company",
      "crm_search_hubspot_companies",
      "crm_search_hubspot_contacts",
      "crm_search_hubspot_deals",
      "crm_list_hubspot_deals",
      "crm_list_hubspot_owners",
      "crm_introspect_hubspot_company",
      "crm_update_hubspot_company",
      "crm_introspect_hubspot_contact",
      "crm_update_hubspot_contact",
      "crm_introspect_hubspot_deal",
      "crm_update_hubspot_deal",
      "crm_list_hubspot_associations",
      "crm_associate_hubspot_objects",
      "crm_disassociate_hubspot_objects",
      "crm_introspect_hubspot_note",
      "crm_update_hubspot_note",
      "crm_introspect_hubspot_task",
      "crm_update_hubspot_task",
      "crm_create_hubspot_company",
      "crm_sync_hubspot_company_from_ava",
      "crm_enrich_hubspot_company_from_ava",
      "crm_create_hubspot_contact",
      "crm_create_hubspot_deal",
      "crm_create_hubspot_note",
      "crm_create_hubspot_task",
      "crm_delete_hubspot_company",
      "crm_delete_hubspot_contact",
      "crm_delete_hubspot_deal",
      "crm_delete_hubspot_note",
      "crm_delete_hubspot_task",
      "crm_link_manual",
      "crm_list_hubspot_tasks",
      "crm_list_hubspot_notes_for_object",
      "crm_complete_hubspot_task",
    ],
    queryHints: [
      "hubspot",
      "lifecycle",
      "lifecyclestage",
      "owner",
      "kontakt",
      "ansprechpartner",
      "deal",
      "dealstage",
      "pipeline",
      "opportunity",
      "crm aktualisieren",
      "crm ändern",
      "crm update",
      "verknüpfen",
      "verknüpfung",
      "zuordnen",
      "association",
      "anlegen",
      "neu anlegen",
      "neue firma",
      "neue company",
      "firma anlegen",
      "company anlegen",
      "neuer kontakt",
      "kontakt anlegen",
      "neuer deal",
      "deal anlegen",
      "hinzufügen",
      "löschen",
      "archivieren",
      "entfernen",
      "notiz",
      "notizen",
      "aufgabe",
      "aufgaben",
      "to-do",
      "todo",
      "erinnerung",
      "erinnere mich",
      "abhaken",
      "erledigt",
    ],
  },
  {
    label: "Notion-Read",
    tools: ["notion_search", "notion_list_databases", "notion_get_page"],
    queryHints: ["notion search", "notion lesen"],
  },
  {
    label: "Obsidian-Notes",
    tools: [
      "obsidian_list_notes",
      "obsidian_search",
      "obsidian_get_note",
      "obsidian_create_note",
      "obsidian_append_to_note",
      "obsidian_replace_note",
    ],
    queryHints: ["obsidian", "vault", "markdown note"],
  },
  {
    // Phase 1 Firmen-Discovery (PLAN_FIRMEN_DISCOVERY.md) — Umkreis-Scan
    // nach NEUEN Firmen (nicht in AVA/CRM) + Ortsgraph-Abfrage.
    label: "Firmen-Discovery",
    tools: [
      "geo_places_nearby",
      "discovery_scan",
      "discovery_candidates",
      "discovery_profile_run",
      "discovery_match_run",
      "discovery_decide",
      "icp_get",
      "icp_set",
      "icp_assist_from_urls",
    ],
    queryHints: [
      "discovery",
      "radar",
      "neue firmen",
      "firmen finden",
      "finde firmen",
      "umkreis",
      "umgebung",
      "nachbarort",
      "region",
      "akquise",
      "leads",
      "potenzielle kunden",
      "nicht im crm",
      "icp",
      "idealkunden",
      "idealkundenprofil",
      "perfekte kunden",
    ],
  },
  {
    label: "Meldungen / Alerts",
    tools: [
      "alerts_list",
      "alerts_dismiss",
      "alerts_dismiss_all",
      "alerts_purge",
      "alerts_trigger_heartbeat",
      "alerts_get_prefs",
      "alerts_set_prefs",
    ],
    queryHints: ["alert", "meldung", "benachrichtigung", "heartbeat"],
  },
  {
    label: "Import / Bulk",
    tools: [
      "import_excel",
      "import_companies",
      "import_companies_from_crm",
      "resolve_import_matches",
      "import_status",
      "verarbeitung_steuern",
    ],
    queryHints: ["import", "excel", "csv", "bulk", "verarbeitung", "pausieren", "anhalten"],
  },
  {
    label: "Watches",
    tools: [
      "watch_register",
      "watch_list",
      "watch_remove",
      "watch_pause",
      "watch_resume",
    ],
    queryHints: ["watch", "beobachten", "wiederkehrend"],
  },
  {
    label: "Link-Überwachung",
    tools: [
      "link_monitor_register",
      "link_monitor_list",
      "link_monitor_update",
      "link_monitor_remove",
      "link_monitor_pause",
      "link_monitor_resume",
      "link_monitor_run_now",
    ],
    queryHints: [
      "link",
      "url",
      "webseite",
      "website",
      "seite überwachen",
      "seite beobachten",
      "überwache",
      "überwachen",
      "beobachte",
      "ändert sich",
      "wenn sich etwas ändert",
      "änderung",
      "monitor",
      "linkedin profil",
      "linkedin seite",
    ],
  },
  {
    label: "Scheduler",
    tools: [
      "schedule_mail_loop",
      "schedule_reminder",
      "schedule_list",
      "schedule_cancel",
    ],
    queryHints: [
      "alle",
      "minuten",
      "stündlich",
      "stunde",
      "wiederkehrend",
      "wiederholen",
      "regelmäßig",
      "scheduler",
      "schedule",
      "automatisch",
      "loop",
      "bis ich stopp",
      "bis ich sage",
      "erinnere",
      "erinnerung",
      "erinner mich",
      "reminder",
      "merken",
      "anruf",
      "anrufen",
      "termin",
      "wiedervorlage",
      "erinnere mich alle",
      "erinnerung alle",
    ],
  },
  {
    label: "Mail",
    tools: [
      "mail_list_inbox",
      "mail_get_message",
      "mail_send",
      "mail_reply",
      "mail_forward",
      "mail_mark_read",
      "mail_archive",
      "mail_allowlist_add",
    ],
    queryHints: [
      "mail",
      "email",
      "e-mail",
      "postfach",
      "inbox",
      "schreib an",
      "antworte auf",
      "triage",
    ],
  },
];

function detectBundle(
  hits: ReadonlyArray<{ name: string }>,
  query: string,
): ToolBundle | null {
  const hitNames = new Set(hits.map((h) => h.name));
  const q = query.toLowerCase();
  let best: { bundle: ToolBundle; score: number } | null = null;
  for (const bundle of KNOWN_BUNDLES) {
    const hitMatches = bundle.tools.filter((t) => hitNames.has(t)).length;
    if (hitMatches < 2) continue;
    const queryMatch = bundle.queryHints.some((h) => q.includes(h)) ? 5 : 0;
    const score = hitMatches * 2 + queryMatch;
    if (!best || score > best.score) {
      best = { bundle, score };
    }
  }
  return best?.bundle ?? null;
}

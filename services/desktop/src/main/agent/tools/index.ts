import type { GatewayClient } from "../gateway-client";
import { buildAccountTools } from "./account";
import { buildOrganisationTools } from "./organisation";
import { toolGesperrt } from "../../org-policy";
import type { LlmProviderManager } from "../providers";
import type { GeneralMemoryStore } from "../general-memory";
import type { AttachmentStore } from "../attachment-store";
import type { AlertsStore } from "../alerts-store";
import type { AlertPrefsStore } from "../alert-prefs-store";
import type { Heartbeat } from "../heartbeat";
import type { FreshnessScheduler } from "../freshness-scheduler";
import type { FreshnessPrefsStore } from "../freshness-prefs-store";
import type { UserProfileStore } from "../profile-store";
import type { WatchStore } from "../watch-store";
import type { CrmManager } from "../../crm";
import type { OllamaSupervisor } from "../../ollama-supervisor";
import type { WhisperSidecar } from "../../voice/whisper-sidecar";
import type { Updater } from "../../updater";
import type { ExternalServiceMonitor } from "../../external-service-monitor";
import type { ProducerSupervisor } from "../../producer-supervisor";
import type { ProducerLogLine } from "../../../shared/types";
import type { MemoryStore } from "../memory";
import { ToolRegistry } from "../tool-registry";
import type { Tool } from "../types";
import { buildCompanyTools } from "./companies";
import { buildResearchLaufTools } from "./research-lauf";
import { buildDiensteTools } from "./dienste";
import { buildDiensteVerwaltenTools } from "./dienste-verwalten";
import { buildKontaktstreckeTools } from "./kontaktstrecke";
import { StreckenClient } from "../../kontaktstrecke/client";
import { SperrAbfrage, mitSperrWaechter, sperrenGeaendertMelden, type SperrZiel, type WaechterRegel } from "../../kontaktstrecke/sperr-waechter";
import { buildSprachmodusTools } from "./sprachmodus";
import { buildTransactionTools } from "./transactions";
import { buildUiTools } from "./ui";
import { buildAppOeffnenTools } from "./app-oeffnen";
import { buildStartAnalyseTools } from "./start-analyse";
import { buildZugangTools } from "./zugang";
import { buildSettingsTools } from "./settings";
import type { FesteAnhaenge } from "../../mail-entwurf/feste-anhaenge";
import { buildMemoryTools } from "./memory";
import { buildImportTools } from "./imports";
import { buildProblemTools } from "./problem";
import { buildAlertsTools } from "./alerts";
import { buildAnspracheTools, STIL_TAG } from "./ansprache";
import { ART_KANAL } from "../ansprache-logik";
import { buildMailVerfolgungTools } from "./mail-verfolgung";
import { buildDokumentTools } from "./dokument";
import type { MailVerfolgungSteuerung } from "../../mail-entwurf/verfolgung/dienst";
import { buildFreshnessTools } from "./freshness";
import { buildProfileTools } from "./profile";
import { buildWatchesTools } from "./watches";
import { buildCrmTools } from "./crm";
import { buildLinkedInTools } from "./linkedin";
import { buildOllamaTools } from "./ollama";
import { buildVoiceTools } from "./voice";
import { buildUpdaterTools } from "./updater";
import { buildReachabilityTools } from "./reachability";
import { buildProducerTools } from "./producers";
import { buildChatHistoryTools } from "./chat-history";
import { buildNotionTools } from "./notion";
import { buildObsidianTools } from "./obsidian";
import { buildSkillsTools } from "./skills";
import { buildMailTools } from "./mail";
import { buildMailEntwurfTools } from "./mail-entwurf";
import { buildDateiTools } from "./dateien";
import { buildAufgabenTools } from "./aufgaben";
import { buildSchedulerTools } from "./scheduler";
import { buildLinkMonitorTools } from "./link-monitor";
import { buildTelegramTools } from "./telegram";
import { buildRelevanzTools } from "./relevanz";
import { buildBuyingCenterTools } from "./buying-center";
import { ladeInteraktionen } from "../../buying-center/interaktionen";
import { featureEnabled } from "../../org-policy";
import { buildPublicationTools } from "./publications";
import { buildGeoTools } from "./geo";
import { buildDiscoveryTools } from "./discovery";
import { buildWorkflowTools } from "./workflows";
import { buildEmailMusterTools } from "./email-muster";
import { buildPersonenZusammenfuehrenTools } from "./personen-zusammenfuehren";
import { buildVorschlaegeTools } from "./vorschlaege";
import { buildHeuteTools } from "./heute";
import { buildVerarbeitungTools } from "./verarbeitung";
import { processingControl } from "../../processing-control";
import { buildErlaubnisseTools } from "./erlaubnisse";
import { buildThemenTools } from "./themen";
import { buildRegisterDeltaTools } from "./register-delta";
import { buildWatchlistTools } from "./watchlist";
import { buildProfilAktivitaetTools } from "./linkedin-profil-aktivitaet";
import { buildLinkedInSelfserviceTools } from "./linkedin-selfservice";
import { buildLinkedInLeadsTools } from "./linkedin-leads";
import { buildSeiteLesenTools } from "./seite-lesen";
import { buildIcpTools } from "./icp";
import { buildIcpAbgleichTools } from "./icp-abgleich";
import { buildFirmaFindenTools } from "./firma-finden";
import { buildAbrechnungTools } from "./abrechnung";
import { buildServerTools } from "./server";
import type { IcpStore } from "../icp-store";
import type { MatchStore } from "../../discovery/match-store";
import type { CustomerProfileStore } from "../../discovery/customer-profiles";
import { buildSelfCorrectionTools } from "./self-correction";
import type { MailSupervisor } from "../../mail/supervisor";
import type { ScheduledJobsSupervisor } from "../../scheduler/supervisor";
import type { LinkMonitorSupervisor } from "../../link-monitor/supervisor";
import type { SelfCorrectionsStore } from "../self-corrections-store";
import type { KnowledgeManager } from "../../knowledge/manager";
import type { SkillStore } from "../../skills/store";
import type { SkillsTrustStore } from "../../skills/trust-store";

// Tool factory.
//
// Phase 8.b: read-only proxies into the gateway.
// Phase 8.c: UI tools (askUser, navigate, notify).
// Phase 8.j: settings tools — provider switch + OpenAI key management.
// Phase 8.k10h: memory tools (recall_memory, remember) — long-term
//   facts the agent should look up across conversations. The "read-only"
//   name is now a slight misnomer (`remember` writes), but every other
//   write is still gated behind 8.e + Idempotency-Key — memory writes
//   are local-only, no gateway round-trip, so they live here.
// Phase 8.e (later): gateway writes with Idempotency-Key.
//
// Keeping the assembly here means main/index.ts only sees
// `buildReadOnlyRegistry(...)`.

export function buildReadOnlyRegistry(deps: {
  gateway: GatewayClient;
  providers: LlmProviderManager;
  generalMemory: GeneralMemoryStore;
  attachments: AttachmentStore;
  alerts: AlertsStore;
  alertPrefs: AlertPrefsStore;
  heartbeat: Heartbeat;
  freshness: FreshnessScheduler;
  freshnessPrefs: FreshnessPrefsStore;
  profile: UserProfileStore;
  watches: WatchStore;
  crm: CrmManager;
  /** Phase T2 — local-LLM management tools (`ollama_*`). */
  ollama: OllamaSupervisor;
  /** Phase T2 — voice / whisper.cpp setup tools (`voice_*`). */
  whisper: WhisperSidecar;
  /** Phase T2 — OTA updater tools (`updater_*`). */
  updater: Updater;
  /** Phase T3 — reachability monitor tools (`reachability_*`). */
  externalServiceMonitor: ExternalServiceMonitor;
  /** Phase T3 — producer-supervisor diagnostics tools (`producers_*`). */
  producers: ProducerSupervisor[];
  /** Phase T3 — producer log ring-buffer (`producers_logs_tail`). */
  producerLogBuffer: {
    tail: (producer: string, limit?: number) => ProducerLogLine[];
  };
  /** Phase T3 — chat-history tools (`chat_history_*`). Uses the same
   *  MemoryStore the `agent:listConversations` IPC handler reads. */
  memory: MemoryStore;
  /** Bearer-token getter for CRM tools that POST through the gateway
   *  (Phase T1: `crm_enrich_now` pushes the live HubSpot payload to
   *  the gateway cache endpoint). Same source as `auth.getAccessToken()`. */
  getBearer: () => Promise<string | null>;
  /** Gateway base URL — needed by `crm_enrich_now` for the cache POST. */
  gatewayUrl: string;
  /** T5 — Konto/Tenant im Chat (`account_info`). */
  getAuthStatus: () => import("../../../shared/types").AuthStatus;
  listAccounts: () => { active: string | null; accounts: import("../../../shared/types").AccountRecord[] };
  /** O3 — Vorgaben vom Gateway holen und lokal anwenden (org_*_set). */
  refreshPolicy: () => Promise<unknown>;
  /** Fired by the alerts tools after every mutation so the renderer's
   *  bell + /alerts list refresh live. main/index.ts wires this to the
   *  IPC `alerts:changed` broadcast. */
  onAlertsChanged: () => void;
  /** Fired by the freshness tools after a prefs mutation so the
   *  Settings panel re-syncs via `freshness:prefs-changed`. */
  onFreshnessPrefsChanged: () => void;
  /** Fired by the profile tools after every mutation so Settings +
   *  the system-prompt builder re-read. */
  onProfileChanged: () => void;
  /** Fired by the watch tools after every mutation so the topbar chip
   *  + Settings panel re-sync. */
  onWatchesChanged: () => void;
  /** v0.1.225 — Knowledge-Integrations (Notion in P2, Obsidian in P3). */
  knowledge: KnowledgeManager;
  /** v0.1.236 — Self-Authoring Skills (Knowledge P4). Lazy-Getter weil
   *  die SkillStore-Instanz erst nach dem Registry-Build im Boot
   *  konstruiert wird (initSkills ist async). */
  getSkillStore: () => SkillStore | null;
  getSkillsTrust: () => SkillsTrustStore | null;
  skillsUserDir: string;
  /** v0.1.257 — Mail-Supervisor für die Mail-Tools (Phase 9.m). Lazy-Getter
   *  weil der Supervisor möglicherweise erst nach dem Registry-Build
   *  hochfährt (Konto nicht konfiguriert → Supervisor steht idle). Wenn
   *  null, melden die Mail-Tools "Mail-Konto nicht konfiguriert". */
  getMailSupervisor: () => MailSupervisor | null;
  /** Verfolgung im Entwurfs-Postfach (entsteht nach der Werkzeugliste). */
  getMailVerfolgung?: () => MailVerfolgungSteuerung | null;
  /** v0.1.267 — ScheduledJobsSupervisor für wiederkehrende Aktionen
   *  (Phase S). Lazy-Getter analog Mail. */
  getScheduledJobsSupervisor: () => ScheduledJobsSupervisor | null;
  /** LM — LinkMonitorSupervisor für die Link-Überwachung. Lazy-Getter. */
  getLinkMonitorSupervisor: () => LinkMonitorSupervisor | null;
  /** v0.1.412 — Telegram-Kanal (lazy, wie die uebrigen Supervisoren). */
  getTelegramStore: () => import("../../telegram/store").TelegramStore | null;
  getTelegramChannel: () => import("../../telegram/channel").TelegramChannel | null;
  /** v0.1.284 — Self-Correction-Reporting-Store. */
  selfCorrectionsStore: SelfCorrectionsStore;
  /** Aktive Conversation-ID, vom Orchestrator gesetzt. */
  getActiveConversationId: () => string | null;
  /** Phase 3 Firmen-Discovery — ICP (lokal, privat) + Match-Store. */
  icp: IcpStore;
  discoveryMatches: MatchStore;
  /** I5 — lokale Top-Kunden-Profile (Aehnlichkeits-Signal). */
  discoveryCustomerProfiles: CustomerProfileStore;
  /** Lazy-Getter auf den Radar-Alert-Emitter (entsteht im Boot). */
  getRadarAlerts: () => import("../../discovery/radar-alerts").RadarAlertEmitter | null;
  /** WL4 — Personen-Watchlist (lazy, entsteht im App-Boot). */
  getWatchlistStore: () => import("../../linkedin/watchlist/store").WatchlistStore | null;
  getWatchlistSupervisor: () => import("../../linkedin/watchlist/supervisor").WatchlistSupervisor | null;
  /** v0.1.580 — Apify-Zugang vorhanden (eigen oder Organisation)? */
  hatApifyZugang?: () => Promise<boolean>;
  /** Apify-Zugang ueber das Gateway; null = gerade keiner (nicht angemeldet). */
  getApifyAccess?: () => Promise<import("../../linkedin/apify-access").ApifyAccess | null>;
  /** v0.1.576 — Firmen-Radar-Config (Automatik, Intervall, Sofort-Profile), lazy. */
  getRadar: () => import("./discovery").RadarConfigAccess | null;
  /** W1 — Workflow-Service (lazy, entsteht im App-Boot). */
  getWorkflows?: () => import("../../workflows").WorkflowService | null;
  /** Verbundene Dienste (entstehen nach der Werkzeugliste). */
  getMcpDienste?: () => import("../../mcp-client").McpDienste | null;
  /** Ereignisse des Rückkanals bei einem Lead nachtragen (entsteht im Boot). */
  getEreignisNachtrag?: () => import("../../kontaktstrecke/dienst-anbindung").EreignisNachtrag | null;
  /** M4 — lokale E-Mail-Ableitung (lazy, entsteht im App-Boot). */
  getEmailMuster?: () => import("../../contacts/email-muster/dienst").EmailMusterDienst | null;
  /** Doppelte Kontakte zusammenführen (main/contacts/personen-abgleich.ts). */
  getPersonenAbgleich?: () => import("../../contacts/personen-abgleich").PersonenAbgleich | null;
  /** Ein Werkzeug hat Kontakte dieser Firma geändert: Dubletten prüfen, Heute-Liste neu lesen. */
  kontakteGeaendert?: (companyId: string) => void;
  /** Gespeicherte Kontaktwege zu Leads der Kontaktstrecken. */
  leadWege?: import("../../kontaktstrecke/lead-wege").LeadWege;
  /** v0.1.646 — Nutzerstand fuer Chat-Vorschlaege (lazy, entsteht im Boot). */
  getNutzerstand?: () => import("../../suggestions/nutzerstand").NutzerstandService | null;
  getVorschlaegeSettings?: () => import("../../suggestions/settings").VorschlaegeSettingsStore | null;
  /** Heute-Liste (docs/PLAN_DASHBOARD.md), entsteht spaet im Boot. */
  getHeute?: () => import("../../heute/dienst").HeuteDienst | null;
  getHeuteEinstellungen?: () => import("../../heute/dienst").HeuteEinstellungenStore | null;
  /** Website-Themen (docs/PLAN_THEMEN.md). */
  getThemen?: () => import("../../themen/store").ThemenStore | null;
  /** Register-Delta S6 — Mithelfen (lazy, entsteht im Boot). */
  getMithelfen?: () => import("../../register-delta/supervisor").MithelfenSupervisor | null;
  getRegisterQueueStatus?: () => Promise<Record<string, unknown> | null>;
  /** Zustand des eigenen Browsers der Hintergrundverarbeitung. */
  browserStand?: () => { zustand: string; version?: string; fortschritt?: number; meldung?: string };
  /** Eigenen Browser laden, falls er fehlt. */
  browserLaden?: () => Promise<{ zustand: string; version?: string; meldung?: string }>;
  getWatchlistKeyStore: () => import("../../linkedin/watchlist/key-store").WatchlistKeyStore | null;
  onCompanyWindowChanged?: () => void;
  getPersonenRadarStore: () => import("../../linkedin/personen-radar/store").PersonenRadarStore | null;
  getPersonenRadarSupervisor: () => import("../../linkedin/personen-radar/supervisor").PersonenRadarSupervisor | null;
  /** T5 — Firmen des Tenants fuer firmenuebergreifende Abfragen. */
  getTenantCompanyIds: () => Promise<string[]>;
  /** Feste Anhänge für Mail-Entwürfe (docs/PLAN_MAIL_ENTWURF.md E8). */
  festeAnhaenge?: FesteAnhaenge;
  /** docs/PLAN_PROBLEM_MELDEN.md — Problem an das AVA-Team melden (Snapshot + Upload bzw. Mail). */
  problemMelden?: (e: import("../../../shared/problem").ProblemEingabe) => Promise<import("../../../shared/problem").ProblemErgebnis>;
  /** Chat-Uploads, aus denen feste Anhänge übernommen werden. */
  chatAnhaenge?: AttachmentStore;
  /** v0.1.475 — Plan-Tier fuer das Chat-Blur-Gate der Discovery-Tools. */
  getTenantTier: () => string | null;
  /** 2026-09-24 — manueller Recherche-Lauf: OpenAI-Schluessel vorhanden, und woher? */
  /** Sprachmodus (docs/PLAN_SPRACHMODUS.md): Einstellungen lesen/setzen, Schluessel-Stand. */
  sprache?: {
    get: () => import("../../../shared/types").SpracheEinstellungen;
    setzen: (teil: Partial<import("../../../shared/types").SpracheEinstellungen>) => import("../../../shared/types").SpracheEinstellungen;
    stand: () => { verfuegbar: boolean; quelle: "eigen" | "organisation" | null; hinweis?: string | null };
  };
  /** Audit-Trail-Sink fuer Discovery-Aktionen (Scan-Queries etc.). */
  discoveryAudit: (entry: {
    action: string;
    severity: "info" | "warning" | "error";
    summary: string;
    metadata: Record<string, unknown>;
  }) => void;
}): ToolRegistry {
  const registry = new ToolRegistry();
  // O3 — Organisationsvorgaben: abgeschaltete Funktionen verschwinden aus
  // dem Chat (Liste + Aufruf). Praedikat liest live, kein Neuaufbau noetig.
  registry.setSperre(toolGesperrt);
  const ctx = {
    gateway: deps.gateway,
    getTenantCompanyIds: deps.getTenantCompanyIds,
    kontakteGeaendert: deps.kontakteGeaendert,
  };
  for (const t of buildCompanyTools(ctx)) registry.register(t);
  for (const t of buildResearchLaufTools({ gateway: deps.gateway })) registry.register(t);
  for (const t of buildDiensteTools({ gateway: deps.gateway, getDienste: () => deps.getMcpDienste?.() ?? null, getNachtrag: () => deps.getEreignisNachtrag?.() ?? null })) registry.register(t);
  for (const t of buildDiensteVerwaltenTools({ gateway: deps.gateway, getDienste: () => deps.getMcpDienste?.() ?? null, getWorkflows: () => deps.getWorkflows?.() ?? null })) registry.register(t);
  // Kontaktstrecke: Werkzeuge und Sperr-Waechter. Jedes Werkzeug, das jemanden anspricht,
  // fragt selbst die Kontaktsperre ab (kein Workflow kann sie umgehen).
  const streckenClient = new StreckenClient(deps.gateway);
  const sperrAbfrage = new SperrAbfrage(() => streckenClient);
  for (const t of buildKontaktstreckeTools({ gateway: deps.gateway, leadWege: deps.leadWege, sperrenGeaendert: sperrenGeaendertMelden, getWorkflows: () => deps.getWorkflows?.() ?? null, werkzeugDa: (n) => registry.has(n), werkzeuge: () => registry.list() })) registry.register(t);
  // Dokument aus Vorlage (Brief, Anschreiben): schreibt nur lokal in die Dokumenten-Ablage.
  for (const t of buildDokumentTools({ attachments: deps.attachments })) registry.register(t);
  const adressen = (x: unknown): string[] => (Array.isArray(x) ? x.filter((a): a is string => typeof a === "string" && a.includes("@")) : []);
  const zielVon = (a: Record<string, unknown>, feld: string): SperrZiel[] => {
    const firma = typeof a.companyId === "string" ? a.companyId : undefined;
    const person = typeof a.personId === "string" ? a.personId : undefined;
    const mails = [...adressen(a[feld]), ...adressen(a.cc)];
    const z: SperrZiel[] = mails.map((email) => ({ email }));
    if (firma || person) z.push({ ...(firma ? { companyId: firma } : {}), ...(person ? { personId: person } : {}) });
    return z;
  };
  type Roh = Record<string, unknown>;
  const SPERR_REGELN: Record<string, WaechterRegel<Roh>> = {
    mail_entwurf_ablegen: { kanal: "mail", ziele: (a) => zielVon(a, "an") },
    mail_entwuerfe_ablegen: {
      kanal: "mail",
      ziele: (a) => (Array.isArray(a.entwuerfe) ? (a.entwuerfe as Roh[]).flatMap((e) => zielVon(e, "an")) : []),
      // Sammel-Werkzeug: nur die gesperrten Eintraege fallen heraus.
      ohne: (a, gesperrt) => {
        const istGesperrt = (e: Roh): boolean => zielVon(e, "an").some((z) => gesperrt.some((g) => (g.email && g.email === z.email) || (g.companyId && g.companyId === z.companyId) || (g.personId && g.personId === z.personId)));
        const rest = Array.isArray(a.entwuerfe) ? (a.entwuerfe as Roh[]).filter((e) => !istGesperrt(e)) : [];
        return rest.length > 0 ? { ...a, entwuerfe: rest } : null;
      },
    },
    mail_send: { kanal: "mail", ziele: (a) => zielVon(a, "to") },
    mail_forward: { kanal: "mail", ziele: (a) => zielVon(a, "to") },
    ansprache_vorbereiten: { kanal: "mail", ziele: (a) => zielVon(a, "an") },
  };
  const mitWaechter = (t: Tool): Tool => {
    const regel = SPERR_REGELN[t.name];
    if (!regel) return t;
    // Der Kanal der Ansprache haengt von der Art des Entwurfs ab.
    if (t.name === "ansprache_vorbereiten") {
      const jeKanal: WaechterRegel<Roh> = { ...regel };
      return {
        ...t,
        run: async (args: unknown, ctx) => {
          const a = (args ?? {}) as Roh;
          const art = String(a.art ?? (a.kanal === "linkedin" ? "linkedin_nachricht" : "mail"));
          const kanal = (ART_KANAL as Record<string, string>)[art] ?? "mail";
          return (mitSperrWaechter(t as Tool<Roh, unknown>, { ...jeKanal, kanal }, sperrAbfrage) as Tool).run(args, ctx);
        },
      };
    }
    return mitSperrWaechter(t as Tool<Roh, unknown>, regel, sperrAbfrage) as Tool;
  };
  if (deps.sprache) for (const t of buildSprachmodusTools(deps.sprache)) registry.register(t);
  // T5 — Konto + Tenant (read-only).
  for (const t of buildAccountTools({
    gateway: deps.gateway,
    getAuthStatus: deps.getAuthStatus,
    listAccounts: deps.listAccounts,
  }))
    registry.register(t);
  // O2 — Organisation (org_*).
  for (const t of buildOrganisationTools({ gateway: deps.gateway, refreshPolicy: deps.refreshPolicy })) registry.register(t);
  for (const t of buildTransactionTools(ctx)) registry.register(t);
  // evaluation_*: Bewertungs-Producer abgeklemmt 2026-10-12 (docs/PLAN_BEWERTUNG_ABKLEMMEN.md).
  for (const t of buildUiTools()) registry.register(t);
  for (const t of buildAppOeffnenTools()) registry.register(t);
  for (const t of buildZugangTools({ getDienste: () => deps.getMcpDienste?.() ?? null })) registry.register(t);
  // Onboarding O2 — Website fuer die Start-Analyse nachreichen.
  for (const t of buildStartAnalyseTools({ gateway: deps.gateway, icpGesetzt: () => deps.icp.isSet(), vorgabe: () => deps.icp.rechtsformvorgabe(), matchStore: deps.discoveryMatches })) registry.register(t);
  // v0.1.427 — PB3: Lazy-RAG-Suche ueber Jahresabschluss-Bloecke.
  for (const t of buildPublicationTools({
    gateway: deps.gateway,
    providers: deps.providers,
  }))
    registry.register(t);
  // Phase 0/1 Firmen-Discovery — Ortsgraph + Scan (PLAN_FIRMEN_DISCOVERY.md).
  for (const t of buildGeoTools(ctx)) registry.register(t);
  // WL4 — Personen-Watchlist.
  for (const t of buildWatchlistTools({
    getStore: deps.getWatchlistStore,
    getSupervisor: deps.getWatchlistSupervisor,
    getKeyStore: deps.getWatchlistKeyStore,
    onCompanyWindowChanged: deps.onCompanyWindowChanged,
    hatApifyZugang: deps.hatApifyZugang,
  }))
    registry.register(t);
  // PM-2026-0104 — einmaliger Blick auf Reaktionen und Kommentare einer Person, ohne Watchlist.
  for (const t of buildProfilAktivitaetTools({ gateway: deps.gateway, getApifyAccess: deps.getApifyAccess ?? (async () => null), getKeyStore: deps.getWatchlistKeyStore })) registry.register(t);
  // v0.1.490 — Self-Service im Chat: Personen-Radar + Feed-Beobachter.
  for (const t of buildLinkedInSelfserviceTools({
    getPradarStore: deps.getPersonenRadarStore,
    getPradarSupervisor: deps.getPersonenRadarSupervisor,
  }))
    registry.register(t);
  // docs/PLAN_STELLEN_SIGNALE.md — beliebige Webseite als Text lesen.
  for (const t of buildSeiteLesenTools()) registry.register(t);
  // docs/PLAN_LINKEDIN_LEADS.md L5 — Leads im Chat.
  for (const t of buildLinkedInLeadsTools({ gateway: deps.gateway, getPradarStore: deps.getPersonenRadarStore, getPradarSupervisor: deps.getPersonenRadarSupervisor })) registry.register(t);
  for (const t of buildDiscoveryTools({
    gateway: deps.gateway,
    providers: deps.providers,
    icp: deps.icp,
    matchStore: deps.discoveryMatches,
    customerStore: deps.discoveryCustomerProfiles,
    getRadarAlerts: deps.getRadarAlerts,
    getRadar: deps.getRadar,
    getTier: deps.getTenantTier,
    onAudit: deps.discoveryAudit,
    getDefaultIndustries: () => {
      // SERP-Branchen-Fallback: ICP-Branchen zuerst, sonst Nutzerprofil.
      const icpBranchen = deps.icp.get().branchen;
      if (icpBranchen.length > 0) return icpBranchen;
      return (deps.profile.get()?.industries ?? []).filter(
        (s) => s.trim().length > 1,
      );
    },
  }))
    registry.register(t);
  for (const t of buildIcpAbgleichTools({ gateway: deps.gateway, providers: deps.providers, icp: deps.icp })) registry.register(t);
  for (const t of buildFirmaFindenTools({ gateway: deps.gateway, providers: deps.providers })) registry.register(t);
  for (const t of buildAbrechnungTools({ gateway: deps.gateway })) registry.register(t);
  // docs/PLAN_CLOUD_SELBSTBEDIENUNG.md Z6 — Stand des eigenen AVA-Servers (nur lesend).
  for (const t of buildServerTools({ gateway: deps.gateway })) registry.register(t);
  for (const t of buildIcpTools({
    icp: deps.icp,
    gateway: deps.gateway,
    providers: deps.providers,
    customerStore: deps.discoveryCustomerProfiles,
    profile: deps.profile,
    attachments: deps.attachments,
    themenAnzahl: () => deps.getThemen?.()?.list().length ?? 0,
  }))
    registry.register(t);
  for (const t of buildSettingsTools({
    providers: deps.providers,
    festeAnhaenge: deps.festeAnhaenge,
    chatAnhaenge: deps.attachments,
  }))
    registry.register(t);
  for (const t of buildMemoryTools({ generalMemory: deps.generalMemory }))
    registry.register(t);
  for (const t of buildNotionTools({ knowledge: deps.knowledge }))
    registry.register(t);
  for (const t of buildObsidianTools({ knowledge: deps.knowledge }))
    registry.register(t);
  for (const t of buildImportTools({
    gateway: deps.gateway,
    attachments: deps.attachments,
    crm: deps.crm,
  }))
    registry.register(t);
  for (const t of buildAlertsTools({
    alerts: deps.alerts,
    prefs: deps.alertPrefs,
    heartbeat: deps.heartbeat,
    onChanged: deps.onAlertsChanged,
  }))
    registry.register(t);
  for (const t of buildFreshnessTools({
    scheduler: deps.freshness,
    prefs: deps.freshnessPrefs,
    onPrefsChanged: deps.onFreshnessPrefsChanged,
  }))
    registry.register(t);
  for (const t of buildProfileTools({
    store: deps.profile,
    onChanged: deps.onProfileChanged,
  }))
    registry.register(t);
  for (const t of buildWatchesTools({
    store: deps.watches,
    onChanged: deps.onWatchesChanged,
  }))
    registry.register(t);
  // v0.1.261 Hotfix — Mail-Tools UNKONDITIONAL registrieren mit Lazy-
  // Getter. buildReadOnlyRegistry läuft VOR der MailSupervisor-Instan-
  // ziierung in main/index.ts, d.h. getMailSupervisor() würde hier
  // immer null liefern → Tools wären nie registriert. Jetzt registrieren
  // wir die Tools immer und prüfen Verfügbarkeit beim run().
  for (const t of buildMailTools({ getSupervisor: deps.getMailSupervisor, attachments: deps.attachments }))
    registry.register(mitWaechter(t));
  // 2026-10-31 — Entwurf direkt ins Entwürfe-Postfach (Chat, Workflows).
  for (const t of buildMailEntwurfTools({ attachments: deps.attachments, festeAnhaenge: deps.festeAnhaenge })) registry.register(mitWaechter(t));
  // D2 (docs/PLAN_CHAT_DATEIEN_KONTEXT.md): Uploads gezielt lesen.
  for (const t of buildDateiTools({ attachments: deps.attachments })) registry.register(t);
  // Hintergrundaufgaben (docs/PLAN_HINTERGRUNDAUFGABEN.md).
  for (const t of buildAufgabenTools()) registry.register(t);
  // v0.1.267 — Scheduler-Tools, gleiche Lazy-Getter-Logik.
  for (const t of buildSchedulerTools({
    getSupervisor: deps.getScheduledJobsSupervisor,
    getMailSupervisor: deps.getMailSupervisor,
  }))
    registry.register(t);
  // LM — Link-Überwachungs-Tools, gleiche Lazy-Getter-Logik.
  for (const t of buildLinkMonitorTools({
    getSupervisor: deps.getLinkMonitorSupervisor,
  }))
    registry.register(t);
  // v0.1.412 — Telegram-Tools (Einrichtung per Chat + telegram_send_message,
  // das eigene Skills wie "Tagesbriefing per Telegram" ermoeglicht).
  for (const t of buildTelegramTools({
    getStore: deps.getTelegramStore,
    getChannel: deps.getTelegramChannel,
  }))
    registry.register(t);
  // Relevanz (docs/PLAN_RELEVANZ.md): Naehe je Firma und Person. Hat die
  // Organisation die Funktion abgeschaltet, werden die Werkzeuge gar nicht
  // erst registriert — kein Eintrag im Prompt, kein Vorschlag, keine
  // Erwaehnung. Gesperrtes soll verschwinden, nicht ausgegraut dastehen.
  if (featureEnabled("relevanz")) {
    for (const t of buildRelevanzTools()) registry.register(t);
  }
  // Buying Center (docs/PLAN_BUYING_CENTER.md): Power Map je Firma, gehoert
  // dem Nutzer. Organisationsschalter `buyingcenter` sperrt die Werkzeuge
  // ueber featureOfTool (BC6).
  for (const t of buildBuyingCenterTools({
    gateway: deps.gateway,
    getWatchlistStore: deps.getWatchlistStore,
    watchlistErlaubt: () => featureEnabled("linkedin.watchlist"),
    ladeInteraktionen: (id) => ladeInteraktionen({ crm: deps.crm, gateway: deps.gateway }, id),
  }))
    registry.register(t);
  // v0.1.284 — Self-Correction-Reporting (always-on Telemetrie).
  for (const t of buildSelfCorrectionTools({
    store: deps.selfCorrectionsStore,
    getActiveConversationId: deps.getActiveConversationId,
  }))
    registry.register(t);
  for (const t of buildCrmTools({
    crm: deps.crm,
    gateway: deps.gateway,
    getBearer: deps.getBearer,
    gatewayUrl: deps.gatewayUrl,
  }))
    registry.register(t);
  for (const t of buildLinkedInTools()) registry.register(t);
  for (const t of buildOllamaTools({ ollama: deps.ollama }))
    registry.register(t);
  for (const t of buildVoiceTools({ whisper: deps.whisper }))
    registry.register(t);
  for (const t of buildUpdaterTools({ updater: deps.updater }))
    registry.register(t);
  for (const t of buildReachabilityTools({ monitor: deps.externalServiceMonitor }))
    registry.register(t);
  for (const t of buildProducerTools({
    producers: deps.producers,
    logBuffer: deps.producerLogBuffer,
  }))
    registry.register(t);
  for (const t of buildChatHistoryTools({ memory: deps.memory }))
    registry.register(t);
  // W1 — Workflows per Chat (docs/PLAN_WORKFLOWS.md).
  for (const t of buildWorkflowTools({
    getService: () => deps.getWorkflows?.() ?? null,
    getChatModel: () => {
      const st = deps.providers.getStatus();
      return { provider: st.kind, model: st.model };
    },
    getConversationMessages: (id) => deps.memory.load(id),
    attachments: deps.attachments,
  }))
    registry.register(t);
  for (const t of buildEmailMusterTools({ get: () => deps.getEmailMuster?.() ?? null })) registry.register(t);
  for (const t of buildPersonenZusammenfuehrenTools({ gateway: deps.gateway, get: () => deps.getPersonenAbgleich?.() ?? null })) registry.register(t);
  for (const t of buildRegisterDeltaTools({ get: () => deps.getMithelfen?.() ?? null, gateway: deps.gateway, queueStatus: () => deps.getRegisterQueueStatus?.() ?? Promise.resolve(null) ,
      browserStand: () => deps.browserStand?.() ?? { zustand: "aus" },
      browserLaden: () => deps.browserLaden?.() ?? Promise.resolve({ zustand: "aus" }),
    })) registry.register(t);
  for (const t of buildThemenTools({ get: () => deps.getThemen?.() ?? null })) registry.register(t);
  for (const t of buildErlaubnisseTools({ getWorkflows: () => deps.getWorkflows?.() ?? null })) registry.register(t);
  for (const t of buildVorschlaegeTools({ get: () => deps.getNutzerstand?.() ?? null, toolNamen: () => registry.list().map((x) => x.name), settings: () => deps.getVorschlaegeSettings?.() ?? null })) registry.register(t);
  for (const t of buildVerarbeitungTools({ istPausiert: () => processingControl.isPaused(), setze: (p) => processingControl.setPaused(p) })) registry.register(t);
  for (const t of buildHeuteTools({ get: () => deps.getHeute?.() ?? null, settings: () => deps.getHeuteEinstellungen?.() ?? null, erlaubt: () => featureEnabled("heute") })) registry.register(t);
  for (const t of buildSkillsTools({
    getSkillStore: deps.getSkillStore,
    getTrustStore: deps.getSkillsTrust,
    userDir: deps.skillsUserDir,
    availableTools: () => registry.list().map((tool) => tool.name),
  }))
    registry.register(t);
  if (deps.problemMelden) {
    for (const t of buildProblemTools({ melden: deps.problemMelden })) registry.register(t);
  }
  // Erstansprache (docs/PLAN_ERSTANSPRACHE.md): nutzt die schon registrierten Werkzeuge.
  for (const t of buildAnspracheTools({
    rufe: async (name, args, ctx) => {
      const tool = registry.get(name);
      if (!tool) throw new Error(`Werkzeug ${name} nicht verfuegbar`);
      return tool.run(tool.parseArgs(args), ctx);
    },
    icp: () => deps.icp.get(),
    profil: () => deps.profile.get() ?? null,
    stil: () => deps.generalMemory.list().filter((e) => (e.tags ?? []).includes(STIL_TAG)),
    // Verlauf aus der Kontaktstrecke (alle bisherigen Kontaktpunkte) fuer Brief, Leitfaden und Nachfassen.
    gateway: deps.gateway,
  }))
    registry.register(mitWaechter(t));
  // Verfolgung im Entwurfs-Postfach: erkennt Versand, Antworten und Unzustellbares (nur nach Einschalten durch den Nutzer).
  for (const t of buildMailVerfolgungTools({ verfolgung: () => deps.getMailVerfolgung?.() ?? null })) registry.register(t);
  return registry;
}

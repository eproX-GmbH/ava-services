// Types shared across the main / preload / renderer boundaries.
//
// Each tsconfig project (node vs web) is sealed off from the other, so
// any type that crosses the boundary lives here and gets imported via
// type-only imports on both sides.
import type { AzureOpenAIConfig } from "./azure-openai";

export interface AppConfig {
  gatewayUrl: string;
  /** OIDC issuer URL — surfaced for the Settings panel "About" view. */
  authIssuer: string;
  /** OIDC public client id — bundled in plain text by design. */
  authClientId: string;
  /** Auto-update channel ("latest" | "beta" | "alpha"). */
  updateChannel: "latest" | "beta" | "alpha";
  /** Build version stamped from package.json at runtime. */
  appVersion: string;
  /** True when the build is running under electron-vite dev (never in .dmg/.exe). */
  isDev: boolean;
}

export interface AuthStatus {
  signedIn: boolean;
  accessToken: string | null;
  expiresAt: number | null;
  // Decoded for UI display only; gateway re-verifies the JWT signature.
  actorId: string | null;
  tenantId: string | null;
  scopes: string[];
  /** T1 — aus den Token-Claims, fuer Kontowechsler/Header. */
  email?: string | null;
  name?: string | null;
  /** T3 — Claim `tenant_name` (Keycloak-Gruppenattribut). */
  tenantName?: string | null;
  /** v0.1.537 — Herkunft dieser Anmeldung: stille Wiederherstellung aus
   *  dem gespeicherten Token, interaktiver Login im Browser, Registrierung. */
  via?: "restore" | "interactive" | "register";
}

/** T1 — Account-Space-Registry (Kontowechsler). */
export interface AccountRecord {
  sub: string;
  email: string | null;
  name: string | null;
  tenantId: string | null;
  tenantName?: string | null;
  lastUsedAt: string;
}
export interface AccountsSnapshot {
  active: string | null;
  accounts: AccountRecord[];
  activeSpace: string;
  identity: (Omit<AccountRecord, "lastUsedAt"> & { lastSignInAt?: string }) | null;
}

// ---- O2 — Organisationen (docs/PLAN_ORGANISATIONEN.md) ---------------------

/** O3 — Funktionen, die eine Organisation abschalten kann. Fehlender
 *  Schluessel in policy.features = erlaubt. Reihenfolge: personenbezogene zuerst. */
export const ORG_FEATURES = [
  { key: "linkedin.beobachter", label: "LinkedIn-Beobachter", hinweis: "Feed-Scans, Signale-Seite, LinkedIn-Chat-Tools" },
  { key: "linkedin.watchlist", label: "Personen-Watchlist", hinweis: "Beobachtete Personen und ihre Beitraege" },
  { key: "linkedin.radar", label: "Personen-Radar", hinweis: "Engagement auf Beitraegen als Firmenkandidaten" },
  { key: "linkedin.leads", label: "LinkedIn-Leads", hinweis: "Personen, die auf beobachtete Beitraege reagiert haben, als Leads mit Anlass; Uebernahme als Kontakt" },
  { key: "bildanalyse", label: "Bildanalyse", hinweis: "Bilder aus LinkedIn-Beitraegen auswerten (lokal oder Cloud)" },
  { key: "kontakte", label: "Kontakt-Recherche", hinweis: "Mitarbeiter-Suche je Firma (Apify/LinkedIn), Kontakt-Tools, Profil-URLs" },
  { key: "buyingcenter", label: "Buying Center", hinweis: "Power Map je Firma: Einschaetzungen zu benannten Personen (Rolle, Einstellung, Kontakt, Einfluss), Fokuskunden, Chat-Werkzeuge, Reiter in der Firmenansicht. Aus = keine Karte, keine Werkzeuge, keine Nachfragen" },
  { key: "mail", label: "Mail-Anbindung", hinweis: "IMAP-Konto, Mail-Triage, Mail-Tools" },
  { key: "telegram", label: "Telegram", hinweis: "Benachrichtigungen und Rueckfragen per Telegram" },
  { key: "workflows", label: "Workflows", hinweis: "Gespeicherte Ablaeufe (Tool-Ketten) mit Zeitplan, Ereignis-Trigger und Freigaben" },
  { key: "heute", label: "Heute-Liste", hinweis: "Startansicht im Chat mit den Handlungen, die jetzt dran sind (Anrufe mit Person und Nummer, wartende Entscheidungen), dazu der Eintrag in der Chat-Seitenleiste und die Chat-Werkzeuge" },
  { key: "vorschlaege", label: "Vorschlaege im Chat", hinweis: "KI-erzeugte naechste Schritte auf der Chat-Startseite und im Gespraech (aus = nur feste Liste, keine KI-Aufrufe)" },
  { key: "stammdaten.mithelfen", label: "Stammdaten mitpflegen", hinweis: "Rechner der Mitglieder duerfen Register-Jobs abarbeiten (Handelsregister-Abfragen mit eigener IP, 60 je Stunde)" },
  { key: "relevanz", label: "Relevanz", hinweis: "Naehe-Wert je Firma und Person aus dem eigenen Verhalten des Mitglieds (Ansichten, Chat, Uebernahmen). Aus = keine Erfassung, keine Anzeige, keine Chat-Tools" },
  { key: "verflechtungen", label: "Firmen-Verflechtungen", hinweis: "Gesellschafterlisten aus dem Handelsregister laden und mit dem eigenen KI-Modell auswerten (Gesellschafter, Beteiligungen, Personen)" },
  { key: "sprachmodus", label: "Sprachmodus", hinweis: "Mit AVA sprechen (OpenAI Realtime, Speech-to-Speech). Braucht einen OpenAI-Schluessel; Gespraechsminuten kosten mehr als Chat. Aus = kein Knopf, keine Einstellung, kein Werkzeug" },
  // docs/PLAN_MCP_OEFFNUNG.md — Zugang fuer Claude, ChatGPT und andere MCP-Clients.
  // Hauptschalter ist bewusst AUS, bis die Organisation ihn setzt; die
  // Unterschalter gelten nur mit Hauptschalter.
  { key: "mcp", label: "MCP-Zugang (Claude, ChatGPT)", hinweis: "Mitglieder duerfen AVA mit Claude, ChatGPT oder anderen MCP-Clients verbinden (OAuth je Mitglied). Daten gehen dann an das Modell des jeweiligen Anbieters. Standard aus; jedes Mitglied sieht nur seine eigenen Daten", standardAus: true },
  { key: "mcp.lesen", label: "MCP: Lesen", hinweis: "Firmen suchen und lesen, Meine Firmen, Meldungen, Vorgangsstatus" },
  { key: "mcp.auftraege", label: "MCP: Auftraege", hinweis: "Importe und Verarbeitungen aus Claude/ChatGPT anlegen (zaehlen gegen das Kontingent wie in der App)" },
  { key: "mcp.kopf", label: "MCP: Werkzeuge der laufenden AVA", hinweis: "Claude/ChatGPT duerfen die Werkzeuge der laufenden AVA des Nutzers (Desktop-App oder Server) ueber das Relais aufrufen; Rueckfragen und Freigaben gehen an den Nutzer" },
  { key: "mcp.kontakte", label: "MCP: Kontakte", hinweis: "Ansprechpartner mit Personendaten ueber MCP lesen. Standard aus", standardAus: true },
  // docs/PLAN_CLOSE_MCP.md C2 — AVA als Client fremder Dienste (Close, CompLeadly, ...).
  // docs/PLAN_KONTAKTSTRECKE.md E2 — aus = jede Mail und jeder Brief braucht eine eigene Freigabe.
  { key: "versand.selbststaendig", label: "Versand ohne Einzelfreigabe", hinweis: "Mails und Briefe duerfen ueber die Freigabeliste, eine dauerhafte Erlaubnis oder selbststaendige Workflows ohne Rueckfrage rausgehen. Aus = jeder Versand braucht eine eigene Freigabe durch das Mitglied; Entwuerfe bleiben moeglich" },
  { key: "mcp.dienste", label: "Weitere Dienste (MCP-Client)", hinweis: "Mitglieder duerfen fremde Dienste mit eigener Werkzeugschnittstelle verbinden (z. B. Close CRM, CompLeadly); AVA nutzt deren Werkzeuge im Chat und in Workflows" },
] as const;

// ---- Sprachmodus (docs/PLAN_SPRACHMODUS.md) ---------------------------------
export type SpracheStimme = "marin" | "coral" | "sage" | "shimmer";
export interface SpracheEinstellungen {
  aktiv: boolean;
  stimme: SpracheStimme;
  /** Stille bis zum Ruhezustand (Sekunden). */
  ruheSekunden: number;
  signalton: boolean;
  /** Aktivierungswort "Hey AVA" lokal ueber Whisper erkennen. */
  wachwort: boolean;
}
export interface SpracheStand {
  einstellungen: SpracheEinstellungen;
  /** OpenAI-Schluessel vorhanden (eigener oder Organisation)? */
  verfuegbar: boolean;
  quelle: "eigen" | "organisation" | null;
  /** Lokales Whisper-Modell einsatzbereit (fuer das Aktivierungswort)? */
  whisperBereit: boolean;
  /** Grund, warum der Sprachmodus trotz Schluessel nicht geht (z. B. Azure OpenAI, Schluessel ohne Recht). */
  hinweis?: string | null;
  /** 2026-10-23 — Diktat (Mikrofon-Knopf): lokal per Whisper oder ueber OpenAI; sonst gesperrt mit Grund. */
  diktat?: { verfuegbar: boolean; quelle: "whisper" | "openai" | null; hinweis: string | null };
}
export interface SpracheSitzung {
  clientSecret: string;
  expiresAt: number | null;
  model: string;
  stimme: SpracheStimme;
  /** Werkzeuge der Realtime-Sitzung (Function-Calling-Schema). */
  tools: Array<Record<string, unknown>>;
  instructions: string;
}
export interface SpracheBlock {
  id: string;
  art: "chart" | "buying-center";
  raw: string;
  titel: string;
  /** Bezug fuer das Aufraeumen: companyId oder Thema. */
  bezug: string | null;
}
export interface SpracheRueckfrage {
  choiceId: string;
  art: "choice" | "text" | "match";
  prompt: string;
  options?: AgentChoiceOption[];
}
/** Ein Werkzeugschritt eines laufenden Auftrags (Sprachmodus-Anzeige). */
export interface SpracheSchritt {
  id: string;
  name: string;
  label: string;
  status: "laeuft" | "ok" | "fehler";
  preview: string | null;
}
/** Laufender Fortschritt eines Auftrags, per Ereignis `sprache:fortschritt`. */
export interface SpracheFortschritt {
  requestId: string;
  conversationId: string;
  schritte: SpracheSchritt[];
  usage: AgentTurnUsage | null;
  fertig: boolean;
}
/** Ergebnis eines Auftrags an den Orchestrator, per Ereignis `sprache:ergebnis`. */
export interface SpracheErgebnis {
  requestId: string;
  conversationId: string;
  /** Antworttext ohne Zaeune und ohne Links (fuer die Sprach-KI). */
  text: string;
  bloecke: SpracheBlock[];
  rueckfrage: SpracheRueckfrage | null;
  fehler: string | null;
  fertig: boolean;
}
export type OrgFeatureKey = (typeof ORG_FEATURES)[number]["key"];

export interface OrgPolicy {
  features: Record<string, boolean>;
  providerLock: boolean;
  /**
   * Duerfen Mitglieder den Apify-Token der Organisation mit einem eigenen
   * ueberschreiben? true (Standard) = eigener Token zuerst, Organisation als
   * Rueckfall. false = ausschliesslich der Token der Organisation.
   */
  apifyEigenerErlaubt?: boolean;
  /**
   * Duerfen Mitglieder den Relevanz-Wert selbst ein- und ausschalten?
   * true (Standard) = die Setzung der Organisation ist Vorgabe, das
   * Mitglied darf abweichen. false = sie gilt verbindlich, kein Schalter.
   */
  relevanzSelbstbestimmt?: boolean;
  /**
   * Sehen Mitglieder, wie viele Kolleginnen und Kollegen eine Firma gerade
   * warm haben? Nur als Anzahl, nie mit Namen (docs/PLAN_RELEVANZ.md, 10).
   */
  relevanzThemaSichtbar?: boolean;
  /**
   * Duerfen Mitglieder ihr persoenliches ChatGPT-Abo (Sign in with ChatGPT,
   * Plan-Nutzung) in AVA verwenden? true (Standard). false = Karte und
   * Modus ausgeblendet, bestehende Verbindung ruht
   * (docs/PLAN_SIGN_IN_WITH_CHATGPT.md).
   */
  chatgptPlanErlaubt?: boolean;
  /**
   * Unter Anbieter-Sperre: duerfen Mitglieder die Firmenverarbeitung
   * (Producer) ueber ihr ChatGPT-Abo laufen lassen statt ueber den
   * Organisationsschluessel? Standard false (docs/PLAN_CHATGPT_ABO_UEBERALL.md).
   */
  chatgptPlanProducer?: boolean;
  chatModel: string | null;
  producerModel: string | null;
  /** Deep-Research-Modell (OpenAI, fester Satz aus shared/research-models.ts); null = Standard. */
  researchModel?: string | null;
  promptAudit: boolean;
  /** C1 — Personen ohne Beobachtung seit N Tagen tilgen; null = Standard 180. */
  personRetentionDays?: number | null;
}

export interface OrgMember {
  actorId: string;
  role: string;
  joinedAt: string;
  email: string | null;
  name: string | null;
}

export interface OrgJoinRequest {
  id: string;
  actorId: string;
  email: string | null;
  name: string | null;
  requestedAt: string;
}

/** Antwort von GET /v1/tenants/me. */
export interface OrgState {
  tenantId: string;
  name: string | null;
  kind: "personal" | "organisation";
  myRole: string;
  /** nur fuer Admins gefuellt */
  inviteToken: string | null;
  members: OrgMember[];
  openRequests: OrgJoinRequest[];
  policy: OrgPolicy;
  /** O4 — hinterlegte Organisationsschluessel (nur Anbieter + Hinweis). */
  providers?: Array<{ kind: string; keyHint: string; updatedAt: string; endpoint?: string | null; deployments?: Record<string, string> | null }>;
  /** O6 — Limit fuer Stellvertreter-Aufrufe (US-Cent, Schaetzwerte). */
  quota?: OrgQuota;
  /** P5 — Aufrufer ist Betreiber (AVA selbst): darf einzelne Stufen erzwingen. */
  betreiber?: boolean;
}

// ---- B1/B2 — Abrechnung (docs/PLAN_ABRECHNUNG_SEATS.md) --------------------

export type SeatTier = "starter" | "pro";
export type BillingStatus = "active" | "past_due" | "suspended" | "canceled";
export type BillingMode = "none" | "subscription" | "seats" | "enterprise";

/** GET /v1/usage → entitlement: woher die Berechtigung kommt. */
export interface UsageEntitlement {
  tier: "free" | "starter" | "pro" | "enterprise";
  /** personal = eigenes Konto; seat = Sammelabrechnung der Organisation; enterprise = Vertrag. */
  source: "personal" | "seat" | "enterprise";
  billingAccountId: string;
  paidBy: string | null;
  status: BillingStatus;
  mode: BillingMode;
  seats: {
    tier: SeatTier;
    count: number;
    since: string | null;
    endsAt: string | null;
    tierNext: SeatTier | null;
    tierNextFrom: string | null;
    maxSeats: number | null;
  } | null;
  /** Eigenes Stripe-Abo laeuft (noch), obwohl ein Seat traegt (A-5). */
  personalSubscription: { tier: string; cancelAtPeriodEnd: boolean; periodEnd: string | null } | null;
  /** Z7 — Rolle im Abrechnungskonto der Organisation (owner | admin | member), null bei eigenem Konto. */
  role?: string | null;
}

export interface OrgBillingSeatRow {
  actorId: string;
  email: string | null;
  name: string | null;
  tier: SeatTier;
  firstCountedDay: string;
  lastCountedDay: string;
  countedDays: number;
}

export interface OrgBillingLine {
  tier: SeatTier;
  seats: number;
  unitPriceCents: number;
  amountCents: number;
}

export interface OrgBillingComputation {
  periodKey: string;
  seats: OrgBillingSeatRow[];
  lines: OrgBillingLine[];
  seatCount: number;
  subtotalCents: number;
  computeHash: string;
}

export interface OrgBillingInvoice {
  id: string;
  periodKey: string;
  /** recorded | issued | paid | void | enterprise_export */
  status: string;
  currency: string;
  seatCount: number;
  subtotalCents: number;
  totalCents: number;
  computedAt: string;
  computeHash: string;
  lines: OrgBillingLine[];
  /** nur im Detail (GET …/invoices/{periodKey}) */
  seats?: OrgBillingSeatRow[];
  note?: string | null;
}

export interface OrgBillingEvent {
  id: string;
  ts: string;
  kind: string;
  source: string;
  actorId: string | null;
  payload: unknown;
}

/** GET /v1/tenants/me/billing (Admin). */
export interface OrgBillingState {
  tenantId: string;
  tenantName: string | null;
  mode: BillingMode;
  status: BillingStatus;
  seatTier: SeatTier | null;
  since: string | null;
  endsAt: string | null;
  tierNext: SeatTier | null;
  tierNextFrom: string | null;
  maxSeats: number | null;
  karenzTag: number | null;
  memberCount: number;
  prices: Record<SeatTier, number>;
  currentPeriod: OrgBillingComputation;
  projectedCents: number;
  invoices: OrgBillingInvoice[];
  events: OrgBillingEvent[];
}

/** O6 — Limit fuer Aufrufe ueber den Organisationsschluessel. */
export interface OrgQuota {
  mode: "off" | "org_total" | "per_user_daily";
  /** Gemeinsames Budget (split=false) bzw. Budget der Hintergrund-Verarbeitung (split=true). */
  orgMonthlyCents: number | null;
  userDailyCents: number | null;
  hardStop: boolean;
  /** O6b — Chat (Hauptmodell) und Hintergrund-Verarbeitung getrennt begrenzen. */
  split?: boolean;
  /** Chat-Budget bei split=true; null = Chat unbegrenzt. */
  chatOrgMonthlyCents?: number | null;
  chatUserDailyCents?: number | null;
}

/** O6b — Kanal eines Stellvertreter-Aufrufs (Header x-ava-llm-channel). */
export type LlmChannel = "chat" | "background";

/** O6 — 429-Antwort des Stellvertreter-Proxys. */
export interface OrgQuotaExceeded {
  error: "org_quota_exceeded";
  scope: "org_total" | "per_user_daily" | "off";
  /** O6b — betroffener Kanal; null/undefined = gemeinsames Budget. */
  channel?: LlmChannel | null;
  limitCents: number | null;
  usedCents: number;
  resetAt: string | null;
  hardStop: boolean;
}

/** O8/O9 — Freigabe in der Organisation (GET /v1/tenants/me/shares). */
export interface OrgShareRow {
  id: string;
  kind: "transaction" | "radar_company";
  refId: string;
  sharedBy: string;
  sharedByName: string | null;
  sharedAt: string;
  note: string | null;
  seenAt: string | null;
  dismissedAt: string | null;
  candidate?: { name: string; city: string | null; plz: string | null; domain: string | null; category: string | null; masterCompanyId: string | null } | null;
}

export interface OrgUsageRow {
  actorId: string;
  day: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  /** O6b — Anteil des Chats an costCents (Rest = Hintergrund). Aeltere Gateways: undefined. */
  chatCents?: number;
}

// ---- Auto-updater (8.u4 / 8.v1.5) -----------------------------------------
//
// Background OTA flow via electron-updater talking to GitHub
// Releases. The `Updater` class in main owns the state machine;
// the renderer mirrors via IPC and surfaces a Settings affordance
// + an in-app banner once an update is downloaded.

export type UpdateState =
  | "idle"        // not started yet
  | "checking"    // GET /releases/latest in flight
  | "up-to-date"  // installed version is the newest tag
  | "available"   // newer version exists; awaiting user `download`
  | "downloading" // user accepted; download in progress
  | "ready"       // downloaded, awaiting `install` confirmation
  | "installing"  // user clicked install; quitAndInstall() in flight
  | "error";

export interface UpdateProgress {
  bytesPerSec: number;
  percent: number;
  transferred: number;
  total: number;
}

export interface UpdateStatus {
  state: UpdateState;
  /** Version string from package.json — always present. */
  currentVersion: string;
  /** Latest tag GitHub reports. Null until a check completes. */
  latestVersion: string | null;
  /** Download progress; only populated while state === "downloading". */
  progress: UpdateProgress | null;
  /** Set when state === "error". */
  errorMessage: string | null;
  /**
   * v0.1.155 — Set when the previous boot tried to install an update
   * but the running version on this boot is unchanged. Carries the
   * version that DID NOT install, so the renderer can show
   *   "Update auf vX.Y.Z konnte nicht installiert werden — Logs ansehen?"
   * The flag is cleared after the user dismisses it or once the
   * update successfully lands. See Updater.detectSilentInstallFailure.
   */
  silentInstallFailedFromVersion: string | null;
}

/**
 * v0.1.155 — File paths the user can share with us when an OTA install
 * fails silently. Squirrel.Mac writes to its own log files which
 * neither electron-updater nor we can intercept post-quitAndInstall —
 * surfacing the paths from the Settings panel ("Update-Logs zeigen")
 * is the most reliable way to get an actionable error out of the user.
 */
export interface UpdateDiagnostics {
  /** Active platform — only `darwin` has Squirrel logs. */
  platform: NodeJS.Platform;
  /** Existing log files we can find. Empty when nothing's been logged
   *  yet (no install attempt) or on platforms without Squirrel. */
  logs: { path: string; sizeBytes: number; mtimeMs: number }[];
  /** Persistent "install attempted" marker, if any. The renderer can
   *  surface this for "your last install attempt targeted vX.Y.Z". */
  lastInstallAttempt: { version: string; at: string } | null;
}

// ---- Local producers (8.v1.1) ---------------------------------------------
//
// Producer services (company-profile, structured-content, …) that
// previously lived as fly.io apps now run as Node subprocesses
// spawned by the desktop main process. The `ProducerSupervisor`
// manages each one; the renderer mirrors the status array via IPC
// for the Settings panel. State pushes happen via
// `producers:status-changed` for any producer transition.

export type ProducerSupervisorState =
  | "idle"
  | "migrating"
  | "starting"
  | "ready"
  | "error"
  | "stopping"
  /** v0.1.99 — producer registered in PRODUCER_REGISTRY but its
   *  vendored bundle is missing on disk. Used to surface "X: nicht
   *  installiert" in Settings instead of the producer being invisible. */
  | "not_installed";

export interface ProducerStatus {
  /** Stable name — matches resources/producers/<name>/. */
  name: string;
  state: ProducerSupervisorState;
  /** TCP port once `ready`, else null. */
  port: number | null;
  /** PGlite database the producer is bound to. */
  databaseName: string;
  /** OS process id while running. */
  pid: number | null;
  /** Last error message (set when state === "error"). */
  errorMessage: string | null;
  /** Most recent exit code observed; null if never exited. */
  lastExitCode: number | null;
  /**
   * v0.1.170 — soft warnings about reduced functionality even though
   * the producer itself is `ready`. Example: `website` boots without
   * an OpenAI-Key but Deep Research / Google-Maps-Entity-Resolution
   * stay unavailable at call time. The Settings panel renders these
   * as small "feature deaktiviert"-tags next to the status dot.
   * Empty when the producer is at full capacity.
   */
  featureWarnings: string[];
  /** v0.1.566 — geplanter automatischer Neustart nach Absturz (Epoch-ms), sonst null. */
  nextRetryAt?: number | null;
  /** v0.1.566 — Abstuerze in Folge (0 = stabil). */
  crashCount?: number;
}

// ---- Producer logs (v0.1.50) ----------------------------------------------
// Mirrored from main/producer-log-buffer.ts. Defined here in shared types so
// both preload and renderer can refer to the same shape without circular
// imports between the two TS projects (tsconfig.web vs tsconfig.node).

export interface ProducerLogLine {
  /** Process-monotonic id; renderer dedupes/seeks on this. */
  id: number;
  /** Wallclock ms when the line was emitted. */
  ts: number;
  stream: "stdout" | "stderr";
  text: string;
}

export interface ProducerLogEvent {
  /** Producer name (matches ProducerStatus.name). */
  producer: string;
  line: ProducerLogLine;
  /** v0.1.515 — Lauf-Zuordnung der Zeile (siehe producer-log-buffer). */
  runId?: string;
}

// ---- Producer screenshots (v0.1.50) ---------------------------------------
// Mirrored from main/producer-screenshots.ts.

// ---- External service reachability (v0.1.52) ------------------------------
// v0.1.105 — multi-source. Used by main/external-service-monitor.ts to
// surface upstream reachability for both unternehmensregister.de and
// handelsregister.de. The renderer banner + producer auto-pause / picker
// in main/structured-content-source.ts all consume the aggregate.

export type ExternalServiceState = "unknown" | "reachable" | "unreachable";

export type ExternalServiceId = "unternehmensregister" | "handelsregister";

export interface ExternalServiceStatus {
  service: ExternalServiceId;
  state: ExternalServiceState;
  url: string;
  lastCheckedAt: number | null;
  lastReachableAt: number | null;
  latencyMs: number | null;
  errorMessage: string | null;
  consecutiveFailures: number;
}

export interface ExternalServicesStatus {
  services: Record<ExternalServiceId, ExternalServiceStatus>;
  anyReachable: boolean;
  allReachable: boolean;
}

export interface ProducerScreenshotEntry {
  /** Filename within <userData>/screenshots/<producer>/<runId>/.
   *  Use window.api.producers.screenshots.urlFor() to get a renderable
   *  ava-screenshot:// URL. */
  filename: string;
  /** Capture timestamp (ms since epoch), parsed from filename prefix. */
  ts: number;
  /** Step label parsed from filename suffix — "click_search",
   *  "before_iframe_sweep", "failure", etc. */
  label: string;
  /** PNG size in bytes. */
  size: number;
}

// ---- Postgres (8.v1.0 — bundled local DB) ---------------------------------
//
// The desktop app spawns a portable PostgreSQL 17 binary as a child
// process bound to 127.0.0.1:<port>. The producer services that join in
// 8.v1.2+ each get their own database in this single instance and
// connect via DATABASE_URL=postgres://postgres@127.0.0.1:port/<db>. The
// renderer never talks SQL — it only reads supervisor state via IPC
// to drive the "Local DB" status row in Settings.

/**
 * Lifecycle of the bundled Postgres child process.
 *  - `idle`: not started yet
 *  - `initializing`: first-launch initdb running (creates data dir
 *    layout, the system catalog, etc. — takes ~5s on a Mac)
 *  - `starting`: postgres spawned, waiting for the loopback port to
 *    answer pg_isready
 *  - `ready`: pg_isready returned `accepting connections`
 *  - `error`: initdb / spawn / health-check failed
 *  - `stopping`: graceful shutdown in flight (SIGTERM → wait)
 */
export type PostgresSupervisorState =
  | "idle"
  | "initializing"
  | "starting"
  | "ready"
  | "error"
  | "stopping";

export interface PostgresStatus {
  state: PostgresSupervisorState;
  /** Loopback URL once `ready`, e.g. "postgres://postgres@127.0.0.1:54329". */
  host: string | null;
  /** Bound port — null until `ready`. */
  port: number | null;
  /** Absolute path to the data directory under userData. */
  dataDir: string | null;
  /** Server version string from `postgres --version`, e.g. "17.5". */
  version: string | null;
  /** Last error message (only set when state === "error"). */
  errorMessage: string | null;
}

// ---- Ollama (D7 — bundled runtime) -----------------------------------------
//
// The desktop app spawns Ollama as a child process. The renderer never talks
// to Ollama directly — it only reads supervisor state via IPC and triggers
// model pulls through IPC. Local LLM/embedding calls go through the
// db-gateway, which itself hits the supervisor's loopback port.

/** Role a model fills in the AVA pipeline (D8 ai-provider factory). */
export type OllamaModelRole = "llm" | "embed";

export interface OllamaModelSpec {
  /** Tag passed to `ollama pull` and used in API calls. */
  name: string;
  role: OllamaModelRole;
  /** Approximate on-disk size for UX progress hints. */
  approxBytes: number;
}

export interface OllamaInstalledModel {
  name: string;
  size: number;
  digest: string;
  modifiedAt: string;
}

/**
 * Lifecycle of the bundled child process.
 *  - `idle`: not started yet (pre-app.whenReady)
 *  - `starting`: spawn in flight, waiting for `/api/tags` 200
 *  - `ready`: server responding, model list fetched at least once
 *  - `error`: spawn failed or health-check timed out (renderer should
 *    show a recovery screen — not a fatal exit, the rest of the app still
 *    works against any cloud-only fallback the gateway permits)
 *  - `stopping`: graceful shutdown in progress
 */
export type OllamaSupervisorState =
  | "idle"
  | "starting"
  | "ready"
  | "error"
  | "stopping";

export interface OllamaStatus {
  state: OllamaSupervisorState;
  /** http URL the child process is listening on, e.g. "http://127.0.0.1:11434". */
  host: string | null;
  /** Required models the supervisor knows about (catalog, not what's installed). */
  required: OllamaModelSpec[];
  /** What Ollama reports as installed. Empty array until first `ready`. */
  installed: OllamaInstalledModel[];
  /** Subset of `required` that is missing from `installed`. */
  missing: OllamaModelSpec[];
  /** Last error message (only set when state === "error"). */
  errorMessage: string | null;
}

/**
 * One frame of pull progress, mirroring the Ollama `/api/pull` stream
 * shape. The supervisor coalesces frames at ~5 Hz before forwarding to
 * renderer to keep IPC traffic bounded.
 */
export interface OllamaPullProgress {
  modelName: string;
  status: string;
  /** When known (during the actual download), bytes pulled so far. */
  completed?: number;
  /** When known, total bytes to pull. */
  total?: number;
  /** True on the final frame for this model. */
  done: boolean;
  /** Set on the final frame iff the pull failed. */
  errorMessage?: string;
  /**
   * Retry telemetry (Phase 8.k10d). When the supervisor's retry harness
   * is between attempts (sleeping a backoff window), it emits a frame
   * with `retrying: true` so the dock can render "Reconnecting (attempt
   * 2/5)…" instead of "Failed". `attempt` / `maxAttempts` are also set
   * on regular progress frames once the second attempt or later starts,
   * so the user can see e.g. "(attempt 3/5)" alongside the bytes line
   * even when the stream is making forward progress again.
   */
  retrying?: boolean;
  attempt?: number;
  maxAttempts?: number;
}

// ---- Agent (Phase 8) -------------------------------------------------------
//
// The local research agent. Lives in the main process; renderer only sends
// user turns and receives streamed frames over IPC. Memory persists to
// markdown files under `app.getPath("userData")/memory/` (8.d).
//
// Multi-turn conversations are addressed by a `conversationId` (opaque
// string, generated client-side). 8.a only supports one in-flight request
// at a time per orchestrator — a second `send` while one is running rejects.

/** Status snapshot, queried on app boot and after model/Ollama transitions. */
export interface AgentStatus {
  /** True iff the orchestrator can accept a new send (Ollama ready, model picked). */
  ready: boolean;
  /** The Ollama tag the agent will send to /api/chat. Null if no llm-role model. */
  model: string | null;
  /** Mirrors OllamaSupervisor.host — null while the supervisor isn't ready. */
  ollamaHost: string | null;
  /** Set while a send is being processed (single-slot in 8.a). */
  inFlightRequestId: string | null;
  /**
   * v0.1.151 — conversationId of the currently-streaming turn. Pairs
   * with `inFlightRequestId` so the renderer can tell "is the busy turn
   * MINE?" after a route remount. Without this, navigating away during
   * a stream and back leaves the Send/Stop button confused: status says
   * "something is in flight" but the renderer can't tell whether it's
   * for the conversation currently on screen.
   */
  inFlightConversationId: string | null;
  /** Last error message, if the orchestrator is in a sticky-error state. */
  errorMessage: string | null;
  /**
   * Set when the on-disk memory dir (`userData/agent/memory`) failed its
   * boot-time writability probe (Phase 8.d). The agent still functions
   * (in-memory only) but the FirstRunWizard surfaces this so the user
   * knows transcripts won't survive a restart.
   */
  memoryError: string | null;
  /** v0.1.257 — Vision-Fähigkeit des aktiven Modells. Renderer nutzt das,
   *  um Bild-Paste/Drop im Chat freizugeben bzw. einen Hinweis "Modell
   *  versteht keine Bilder" anzuzeigen. Wird main-seitig aus dem
   *  `@ava/ai-provider`-Catalog gelesen. */
  supportsImages: boolean;
  /** Ueber welchen Zugang der naechste Aufruf laeuft (ChatGPT-Abo, eigener Schluessel, Organisation, lokal). */
  zugang?: LlmZugang;
  /**
   * Modell, mit dem tatsaechlich gerechnet wird, wenn es vom eingestellten abweicht: beim
   * ChatGPT-Abo das dort gewaehlte Modell. Die Statuszeile zeigt dieses.
   */
  wirksamesModell?: string | null;
  wirksamesModellName?: string | null;
  /** ChatGPT-Abo pausiert, weil das Kontingent erschoepft ist: Zeitpunkt des naechsten Versuchs (ISO). */
  aboPausiertBis?: string | null;
}

/** Zugang eines KI-Aufrufs. */
export type LlmZugang = "abo" | "schluessel" | "organisation" | "lokal";

/**
 * One chat turn. Mirrors Ollama /api/chat's role taxonomy plus a `tool`
 * role for tool-call results that the orchestrator feeds back into the
 * model on the next loop iteration.
 *
 * `id` is generated by the orchestrator so the renderer can de-dupe and
 * the markdown log (8.d) can reference messages stably.
 */
export interface AgentMessage {
  id: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Tool calls the assistant decided to make (if any). 8.b+ populates this. */
  toolCalls?: AgentToolCall[];
  /** When role==="tool", which tool call this message answers. */
  toolCallId?: string;
  /** Wall-clock ms since epoch — for log ordering and UI timestamps. */
  createdAt: number;
  /**
   * v0.1.257 — Bild-Anhänge an USER-Messages. Werden beim Provider-Call
   * in das Multipart-Format der AI-SDK konvertiert (`type: "image"`).
   * Funktioniert nur, wenn das aktive Modell Vision unterstützt
   * (`catalog.capabilities.vision === true`); für Text-Modelle filtert
   * der Provider die Bilder raus und gibt eine Warnung aus.
   *
   * Keine Persistierung: Bilder leben nur im laufenden Turn. Wer Bild-
   * Bezugsdaten dauerhaft braucht, soll sie über Mail-Anhänge oder
   * Skills speichern.
   */
  images?: AgentMessageImage[];
  /** Sprachmodus (docs/PLAN_SPRACHMODUS.md): Zug kam gesprochen bzw. ueber den Relay.
   *  "aufgabe": Notiz des Aufgaben-Waechters (docs/PLAN_HINTERGRUNDAUFGABEN.md). */
  quelle?: "sprache" | "aufgabe" | "app";
  /** Verbrauch der ganzen Anfrage (alle Schritte), an der letzten Antwort. */
  usage?: AgentTurnUsage;
  /** L4: Knoepfe der Loesungskarte, aus der die Antwort stammt (dauerhaft). */
  aktionen?: AgentKartenAktion[];
}

/** L4 (Loesungskarten): ein Knopf unter der Antwort, im Hauptprozess aufgeloest. */
export interface AgentKartenAktion {
  art: "app_oeffnen" | "zugang_anfordern" | "chat_vorschlag";
  label: string;
  /** app_oeffnen: Pfad in der App. */
  pfad?: string;
  /** chat_vorschlag: Auftrag, der als Nachricht an AVA geht. */
  auftrag?: string;
  /** zugang_anfordern: Name des Dienstes und ggf. Vorlage (close, compleadly). */
  dienst?: string;
  vorlage?: string;
}

/** Verbrauch einer Anfrage ueber alle Modellschritte (2026-09-25). */
export interface AgentTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Geschaetzte Kosten in USD; null = unbekannt oder Abo (kein API-Guthaben). */
  costUsd: number | null;
  durationMs: number;
  model: string;
  /** Modellaufrufe in dieser Anfrage. */
  steps: number;
}

/** Inline-Bild als base64. mimeType ist immer `image/<format>`
 *  (z. B. `image/png`, `image/jpeg`). */
export interface AgentMessageImage {
  /** base64 ohne `data:`-Prefix. */
  base64: string;
  mimeType: string;
  /** Optionaler Originaldateiname für UI-Display. */
  filename?: string;
}

/**
 * v0.1.85 — one hit returned by `agent:searchConversations`. Coordinates
 * are excerpt-relative; the renderer wraps each [start,end) in <mark>.
 */
export interface ConversationSearchHit {
  conversationId: string;
  conversationLabel: string;
  conversationModifiedAt: number;
  messageIndex: number;
  messageId: string;
  messageRole: "user" | "assistant" | "tool" | "system";
  excerpt: string;
  matchOffsets: Array<[number, number]>;
}

export interface AgentToolCall {
  id: string;
  name: string;
  /** Already-validated arguments. The orchestrator runs yup on the raw args
   *  before populating this; if validation fails the orchestrator emits an
   *  error frame instead of executing. */
  args: unknown;
}

export interface AgentSendInput {
  conversationId: string;
  /** User-typed text. */
  message: string;
  /** v0.1.257 — Optionale Bild-Anhänge, vom Renderer per Paste/Drop
   *  eingehängt. Werden in den ersten user-AgentMessage des Turns
   *  übernommen. Nur sinnvoll bei Vision-Modellen. */
  images?: AgentMessageImage[];
  /** Sprachmodus: Zug stammt aus dem Relay; "app": aus der AVA-App (docs/PLAN_APP_PWA.md). */
  quelle?: "sprache" | "app";
}

export interface AgentSendResult {
  requestId: string;
}

/**
 * One option in an `ask_user_choice` prompt (8.c). `value` is the stable
 * machine-readable token the agent gets back; `label` is what the user
 * sees on the button.
 */
export interface AgentChoiceOption {
  value: string;
  label: string;
  /** Optional secondary text rendered under the label. */
  description?: string;
}

// v0.1.392 — Batch-Zuordnung beim Import. Wenn master-data eine Firma nicht
// eindeutig auflösen kann, sammelt der Agent ALLE Zweifelsfälle und zeigt sie
// in EINER scrollbaren Karte (statt N einzelner choice-requests). Der Nutzer
// wählt je Firma einen Kandidaten oder „überspringen"; die Antwort ist eine
// JSON-Map `{ [rowId]: companyId | "skip" }` über den answerChoice-Kanal.
export interface AgentMatchCandidate {
  companyId: string;
  name: string;
  location: string;
  /** Relevanz-Score aus master-data (ES `_score` — RELATIV, kein Prozent). */
  score: number;
}

export interface AgentMatchRow {
  /** Stabiler Schlüssel der Zeile (für die Antwort-Map). */
  rowId: string;
  /** Name + Ort, wie vom Nutzer/Agent übergeben. */
  name: string;
  location: string;
  candidates: AgentMatchCandidate[];
}

/**
 * Streaming frame multiplexed over a single IPC channel. The renderer
 * filters by `requestId` (8.a uses one request at a time, but the protocol
 * is future-proof for parallel runs).
 *
 * Frame types:
 *  - `token`           — content delta from the assistant. Concatenate to render.
 *  - `tool-call`       — assistant decided to call a tool (preview before run).
 *  - `tool-result`     — tool finished; carries the result preview.
 *  - `choice-request`  — UI tool asks the user to pick an option (8.c).
 *                        Renderer answers via `window.api.agent.answerChoice`.
 *  - `choice-resolved` — emitted after the user picked, so other windows /
 *                        replays know the prompt is closed.
 *  - `text-request`    — UI tool asks for free-form text (e.g. transaction
 *                        name during Excel import). Same answer channel as
 *                        `choice-request` — `value` is the typed string,
 *                        empty when the user skipped an `optional` prompt.
 *  - `navigate`        — UI tool tells the renderer to route somewhere (8.c).
 *  - `error`           — terminal; the request is aborted.
 *  - `done`            — terminal; the assistant finished its turn cleanly.
 */
export type AgentStreamFrame =
  | { kind: "token"; requestId: string; conversationId: string; messageId: string; delta: string }
  | { kind: "tool-call"; requestId: string; conversationId: string; toolCall: AgentToolCall }
  | { kind: "tool-result"; requestId: string; conversationId: string; toolCallId: string; ok: boolean; preview: string }
  | {
      kind: "choice-request";
      requestId: string;
      conversationId: string;
      choiceId: string;
      prompt: string;
      options: AgentChoiceOption[];
    }
  | {
      kind: "choice-resolved";
      requestId: string;
      conversationId: string;
      choiceId: string;
      value: string;
    }
  | {
      kind: "text-request";
      requestId: string;
      conversationId: string;
      choiceId: string;
      prompt: string;
      placeholder?: string;
      defaultValue?: string;
      optional?: boolean;
    }
  | {
      kind: "match-request";
      requestId: string;
      conversationId: string;
      choiceId: string;
      prompt: string;
      rows: AgentMatchRow[];
    }
  /** L6 (docs/PLAN_LOESUNGSKARTEN.md): sichere Zugangskarte; Antwort ueber answerChoice als JSON (ZugangErgebnis), nie mit Zugangsdaten. */
  | { kind: "zugang-request"; requestId: string; conversationId: string; choiceId: string; anfrage: import("./dienst-vorlagen").ZugangAnfrage }
  | { kind: "navigate"; requestId: string; conversationId: string; path: string }
  | { kind: "error"; requestId: string; conversationId: string; message: string }
  /** v0.1.578 — Nutzer-Nachricht, die NICHT aus dem App-Chat kam (Telegram,
   *  Mail): der Renderer haengt sie als Nutzer-Blase an, wenn die
   *  Konversation gerade offen ist, und frischt die Liste auf. */
  | { kind: "user-message"; requestId: string; conversationId: string; messageId: string; content: string; source: "telegram" | "mail" | "aufgabe" | "mcp" | "app" }
  /** v0.1.649 (Chat-Vorschlaege V4) — 0 bis 3 Anstoesse nach einem Turn, haengen
   *  unter der Assistenten-Nachricht messageId; verschwinden beim naechsten Turn. */
  | { kind: "suggestions"; requestId: string; conversationId: string; messageId: string; chips: import("./nutzerstand-types").Chip[] }
  | { kind: "usage"; requestId: string; conversationId: string; usage: AgentTurnUsage }
  | { kind: "done"; requestId: string; conversationId: string; messageId: string; usage?: AgentTurnUsage; aktionen?: AgentKartenAktion[] };

/** Renderer → main. Resolves a pending `choice-request`. */
export interface AgentChoiceAnswer {
  choiceId: string;
  value: string;
}

/**
 * v0.1.151 — A still-open prompt (choice or text) for a given
 * conversation. Returned by `agent:getPendingPrompts` so the renderer
 * can replay the prompt cards after a route remount; the original
 * `choice-request` / `text-request` stream frame fires once and is
 * lost if the Chat component wasn't mounted at the time.
 *
 * Shape is intentionally close to the matching stream frames so the
 * renderer's existing card-rendering branch can consume both
 * uniformly.
 */
export type AgentPendingPrompt =
  | {
      kind: "choice-request";
      conversationId: string;
      requestId: string;
      choiceId: string;
      prompt: string;
      options: AgentChoiceOption[];
    }
  | {
      kind: "text-request";
      conversationId: string;
      requestId: string;
      choiceId: string;
      prompt: string;
      placeholder?: string;
      defaultValue?: string;
      optional?: boolean;
    }
  | {
      kind: "match-request";
      conversationId: string;
      requestId: string;
      choiceId: string;
      prompt: string;
      rows: AgentMatchRow[];
    }
  | {
      kind: "zugang-request";
      conversationId: string;
      requestId: string;
      choiceId: string;
      anfrage: import("./dienst-vorlagen").ZugangAnfrage;
    };

// ---- Provider switch (Phase 8.j + 8.k) -------------------------------------
//
// The agent runs against one of five providers, three of which require an
// API key. The selection persists in `userData/agent/provider.json`; each
// hosted provider's key is encrypted via Electron's `safeStorage` and
// lives in `userData/agent/<provider>.enc`.
//
// Providers wrapped via Vercel AI SDK through `@ava/ai-provider` (Phase
// 8.k1). Adding a sixth provider means: pick its model from the shared
// catalog, add a kind below, add a `runtime.ts` branch in ai-provider —
// no orchestrator or UI changes.

export type LlmProviderKind =
  | "ollama"
  | "openai"
  | "anthropic"
  | "google"
  | "mistral"
  // v0.1.503 — OpenAI-Chat-kompatible Anbieter (eigene baseURL,
  // kein zusaetzliches SDK-Paket; siehe packages/ai-provider/runtime.ts)
  | "deepseek"
  | "xai"
  | "qwen";

/** Subset that requires an API key — used by the key-storage UIs. */
export type HostedProviderKind = Exclude<LlmProviderKind, "ollama">;

/**
 * docs/PLAN_SIGN_IN_WITH_CHATGPT.md — Stand der ChatGPT-Verbindung fuer
 * Einstellungen und Chat-Werkzeuge. `flow` ist "plan" (offizieller
 * Sign-in-with-ChatGPT-Flow) oder null ohne Verbindung.
 */
export interface ChatgptPlanStand {
  verbunden: boolean;
  flow: "plan" | null;
  email: string | null;
  /** Gewaehltes Plan-Modell (Slug) oder null = Standard des Kontos. */
  modell: string | null;
  /** Fuer das Konto freigegebene Modelle (leer, solange nicht geladen). */
  modelle: Array<{ id: string; label: string; istStandard: boolean }>;
  /** Plan-Scope erteilt? Ohne ihn ist die Anmeldung gueltig, aber ohne Plan-Nutzung. */
  planScope: boolean;
  /** Organisationsvorgabe: darf das persoenliche Abo genutzt werden? */
  erlaubt: boolean;
  /** Einstellung des Nutzers: Firmenverarbeitung (Producer) ueber das Abo? */
  firmenverarbeitung: boolean;
  /** Unter Anbieter-Sperre nur mit Freigabe der Organisation (chatgptPlanProducer). */
  firmenverarbeitungMoeglich: boolean;
  /** Kontingent aufgebraucht: Zeitpunkt des naechsten Versuchs ueber das Abo (ISO); fehlt ohne Pause. */
  pausiertBis?: string | null;
  /** Worueber die Aufrufe in der Pause laufen; null = kein anderer Zugang hinterlegt. */
  ausgewichenAuf?: "schluessel" | "organisation" | null;
}

/**
 * Authentication mode for the Anthropic provider.
 *
 *   - "api-key":      x-api-key header, classic API-Credits billing.
 *   - "subscription": Authorization: Bearer <oauth-token>, consumes the
 *                     user's Claude Pro/Max-Abo quota instead of API
 *                     credits. Token is generated outside AVA via
 *                     Anthropic's `claude setup-token` CLI. The token
 *                     is keychain-stored separately from the API key so
 *                     both auth modes can coexist on disk; only the one
 *                     selected here is actually sent.
 *
 * Only meaningful when `kind === "anthropic"`. For all other providers
 * this field is ignored by the runtime.
 */
export type AnthropicAuthMode = "api-key" | "subscription";

/**
 * v0.1.353 — wie `AnthropicAuthMode`, aber für OpenAI. "subscription"
 * meint den „Sign in with ChatGPT"-Pfad mit Plan-Nutzung (ChatGPT-Plus/Pro-
 * Abo) statt eines API-Keys. Nur relevant wenn `kind === "openai"`.
 */
export type OpenAIAuthMode = "api-key" | "subscription";

export interface ProviderConfig {
  /** Currently active provider for new turns. */
  kind: LlmProviderKind;
  /**
   * Selected model id per provider. Always present so flipping providers
   * doesn't drop the user's prior model choice. Empty string for a kind
   * means "use catalog recommendation".
   */
  models: Record<LlmProviderKind, string>;
  /**
   * Which credential AVA uses when `kind === "anthropic"`. Default
   * "api-key" keeps existing installs unchanged. Persisted next to
   * `kind` + `models` in `provider.json`.
   */
  anthropicAuthMode?: AnthropicAuthMode;
  /**
   * v0.1.353 — Welche Credential AVA bei `kind === "openai"` nutzt.
   * Default "api-key". "subscription" = „Sign in with ChatGPT".
   */
  openaiAuthMode?: OpenAIAuthMode;
  /**
   * v0.1.422 — Eigenes Modell für die Hintergrund-Verarbeitung der Producer
   * (Jahresabschluss-Analyse, Profil-Extraktion …), je Anbieter. Leer oder
   * fehlend = das im Chat gewählte Modell wird genutzt (Standard).
   *
   * Sinn: Diese Aufgaben laufen über Tausende Textblöcke pro Firma. Ein
   * grosses Reasoning-Modell ist dafür unnötig teuer und langsam, während
   * es im Chat weiterhin die beste Wahl sein kann.
   */
  producerModels?: Partial<Record<LlmProviderKind, string>>;
  /** docs/PLAN_CHATGPT_ABO_UEBERALL.md: Firmenverarbeitung (Producer) ueber das ChatGPT-Abo? Standard an. */
  chatgptPlanProducer?: boolean;
  /**
   * v0.1.405 — Optionales tägliches Token-Limit (Kalendertag, UTC) für
   * Chat + Agent zusammen. `null`/`undefined` = KEIN Limit (Default).
   * Positive Ganzzahl = Obergrenze über alle LLM-Anfragen pro Tag.
   * Die laufende Anfrage läuft immer voll durch; ist das Tageskontingent
   * danach erreicht, blockt die NÄCHSTE Anfrage mit einem Hinweis-Banner.
   */
  dailyTokenLimit?: number | null;
  /**
   * O5 — Schluesselquelle je Anbieter: eigener Schluessel/Abo ("eigen")
   * oder Organisationsschluessel ueber den Stellvertreter-Proxy
   * ("organisation"). Fehlend = Organisation, falls sie einen Schluessel
   * hat und lokal keiner hinterlegt ist; sonst eigen.
   */
  keySource?: Partial<Record<LlmProviderKind, KeySource>>;
  /**
   * Azure OpenAI statt api.openai.com für den eigenen OpenAI-Schlüssel
   * (shared/azure-openai.ts). Fehlend/null = OpenAI direkt.
   */
  openaiAzure?: AzureOpenAIConfig | null;
}

/** O5 — Herkunft des Anbieterschluessels. */
export type KeySource = "eigen" | "organisation";

/**
 * v0.1.405 — Momentaufnahme des Tages-Token-Limits. Geliefert vom Main an
 * Renderer (Banner + Verbrauchs-Tab) und intern an den Orchestrator-Gate.
 */
export interface DailyTokenLimitStatus {
  /** Konfiguriertes Limit; `null` = kein Limit gesetzt. */
  limit: number | null;
  /** Heute (UTC-Kalendertag) verbrauchte Tokens (Input+Output+Cache). */
  usedToday: number;
  /** `true` ⇔ `limit != null && usedToday >= limit`. */
  exceeded: boolean;
}

export interface ProviderStatusSnapshot {
  kind: LlmProviderKind;
  model: string | null;
  ready: boolean;
  errorMessage: string | null;
  /** Zugang des naechsten Aufrufs; beim ChatGPT-Abo weicht das rechnende Modell von `model` ab. */
  zugang?: LlmZugang;
  wirksamesModell?: string | null;
  wirksamesModellName?: string | null;
  /** ChatGPT-Abo pausiert (Kontingent erschoepft): Zeitpunkt des naechsten Versuchs (ISO). */
  aboPausiertBis?: string | null;
}

export interface ProviderConfigBundle {
  config: ProviderConfig;
  status: ProviderStatusSnapshot;
  /** Per-provider key presence. ollama is always `true` (no key needed). */
  hasKey: Record<LlmProviderKind, boolean>;
  /**
   * Separate from `hasKey.anthropic` because the subscription OAuth
   * token is keychain-stored in its own `.enc` blob (so both auth modes
   * can coexist on disk). True iff `anthropic-subscription.enc` exists.
   */
  hasAnthropicSubscriptionToken: boolean;
  /**
   * v0.1.353 — analog für OpenAI: True iff `openai-subscription.enc`
   * (ChatGPT-Abo-OAuth-Token) auf der Platte liegt.
   */
  hasOpenAISubscriptionToken: boolean;
  encryptionAvailable: boolean;
  /**
   * v0.1.209 — Letzter bekannter Tier-Schnappschuss aus den Anthropic-
   * Rate-Limit-Headern. Wird beim Key-Eintragen erfasst und persistiert,
   * damit Renderer den Tier-Stand auch ohne aktiven Probe-Call kennt
   * (Banner unter ApiKeyCard, Onboarding-Wizard). Null wenn nie ermittelt
   * (z. B. weil der Probe-Call netzwerkbedingt scheiterte) oder wenn der
   * Anthropic-Key nicht gesetzt ist.
   */
  anthropicTierInfo?: AnthropicTierInfo | null;
  /** O5 — Organisationsschluessel je Anbieter (Hinweis = letzte 4 Zeichen), inkl. apify. */
  orgProviders?: Partial<Record<LlmProviderKind | "apify", string>>;
  /** O5 — wirksame Schluesselquelle je Anbieter. */
  keySource?: Record<LlmProviderKind, KeySource>;
  /** O5 — Organisationsvorgabe sperrt lokale Aenderungen. */
  providerLock?: boolean;
  /** O5 — Modellvorgaben der Organisation (nur informativ; Manager setzt sie durch). */
  policyModels?: { chatModel: string | null; producerModel: string | null };
  /** docs/PLAN_SIGN_IN_WITH_CHATGPT.md — Kurzfassung der ChatGPT-Verbindung. */
  chatgptPlan?: {
    flow: "plan" | null;
    email: string | null;
    modell: string | null;
    planScope: boolean;
    erlaubt: boolean;
    /** docs/PLAN_CHATGPT_ABO_UEBERALL.md: Firmenverarbeitung ueber das Abo (Einstellung) und ob die Organisation es zulaesst. */
    firmenverarbeitung?: boolean;
    firmenverarbeitungMoeglich?: boolean;
    modelle: Array<{ id: string; label: string; istStandard: boolean }>;
  };
}

/**
 * v0.1.209 — TPM/RPM-Schnappschuss aus den Anthropic-`/v1/messages`-
 * Rate-Limit-Headern. Wird beim Key-Validate erfasst und im
 * Provider-Store persistiert. Renderer zeigt einen Hinweis-Banner bei
 * Tier 1, damit Nicht-Tech-Nutzer den Upgrade-Pfad finden, bevor sie
 * im ersten Chat in eine 429 laufen.
 */
export interface AnthropicTierInfo {
  /** Maximum Input-Tokens pro Minute aus dem
   *  `anthropic-ratelimit-input-tokens-limit`-Header. */
  inputTokensPerMinute: number;
  /** Maximum Output-Tokens pro Minute aus dem
   *  `anthropic-ratelimit-output-tokens-limit`-Header. */
  outputTokensPerMinute: number;
  /** Maximum Requests pro Minute aus dem
   *  `anthropic-ratelimit-requests-limit`-Header. */
  requestsPerMinute: number;
  /**
   * Heuristische Tier-Klassifikation auf Basis der TPM-Werte. Anthropic
   * dokumentiert die genauen Schwellen nicht offiziell — wir nutzen
   * Industrie-Beobachtungen (Stand 2026-05):
   *   - tier-1   bei input TPM ≤ 50 000 (Default für neue Accounts)
   *   - tier-2   bei input TPM ≤ 100 000
   *   - tier-3+  darüber
   *
   * Banner wird NUR für tier-1 angezeigt; tier-2 / tier-3+ gelten als
   * komfortabel für typische AVA-Recherchen.
   */
  tierLabel: "tier-1" | "tier-2" | "tier-3+";
  /** epoch ms — letzter Probe-Zeitpunkt. */
  detectedAt: number;
}

/**
 * Catalog entry projected over IPC for the renderer's model picker.
 * Mirrors `CatalogEntry` from `@ava/ai-provider/catalog` but stays a
 * plain JSON shape so the renderer doesn't import the package directly.
 */
export interface ProviderCatalogEntry {
  provider: LlmProviderKind;
  id: string;
  label: string;
  /**
   * Capabilities the agent picker filters on. The shared catalog tracks
   * more (vision, embedding dimensions, …) but the desktop only needs
   * "can I use this for the chat agent".
   */
  tools: boolean;
  vision: boolean;
  contextWindow: number;
  costClass: "free" | "cheap" | "mid" | "high";
  recommended: boolean;
  /** Approximate on-disk size for Ollama tags — UX hint only. */
  approxBytes?: number;
  /**
   * v0.1.407 — Leistungs-/Fähigkeits-Rang aus dem Katalog (1 = klein,
   * 4 = Frontier). Treibt die Sortierung im Modell-Dropdown.
   */
  tier: 1 | 2 | 3 | 4;
}

/**
 * Result of an API-key probe (Phase 8.k10b). The validator hits the
 * provider's cheapest auth-checked endpoint and reports whether the key
 * works. `reason` is a short user-facing string for the failure case
 * (e.g. "OpenAI rejected the key (invalid).") — distinct enough that
 * the UI can decide between "wrong key" and "you're offline" without
 * parsing it. See validate-key.ts for the per-provider probes.
 */
export type ApiKeyValidation =
  /** v0.1.209 — Anthropic-Probe hängt einen `tierInfo`-Schnappschuss
   *  mit dran, sobald die TPM/RPM-Limits aus `/v1/messages`-Antwort
   *  ablesbar waren. Andere Provider liefern das Feld nie. */
  | { ok: true; tierInfo?: AnthropicTierInfo }
  | { ok: false; reason: string };

// ---- Heartbeat alerts (Phase 8.f1) -----------------------------------------
//
// The agent runs a background sweep every few minutes and decides whether
// any newly-processed company data is worth alerting the user about. Each
// surviving signal is persisted as an `Alert` row; the renderer reads
// them via `window.api.alerts.*` and surfaces them in the `/alerts` route
// (8.f1) plus a topbar bell + popover (8.f2) and native OS push (8.f3).

export type AlertSeverity = "info" | "warn" | "urgent";

/**
 * Source-of-truth taxonomy for alert kinds. Keeps the renderer's
 * severity-icon and route-deep-link logic finite. New upstreams plug in
 * by adding a kind here + a renderer mapping.
 */
export type AlertKind =
  | "publication"      // company press / news item
  | "financial-delta"  // YoY revenue / profit swing
  | "profile-change"   // master-data fact changed (address, leadership, …)
  | "evaluation-flag"  // an LLM evaluation flagged something noteworthy
  | "linkedin-signal"  // L6: LinkedIn-Beobachter strong signal
  | "reminder"         // v0.1.305: User-Reminder, vom ScheduledJob ausgelöst
  | "link-change"      // LM: überwachter Link hat sich geändert
  | "radar-match"      // Phase 4 Discovery: neuer heißer ICP-Kandidat im Radar
  | "workflow"         // W4: Workflow-Lauf beendet / Freigabe offen
  | "import-finished" // v0.1.593: Vorgang fuer alle Firmen durchgelaufen (mit Fehleruebersicht)
  | "status"           // Firmenstatus: Insolvenz, Loeschung, Loeschungsankuendigung, Liquidation
  | "contact-change"   // 2026-10-05: Stellen-/Arbeitgeberwechsel, neue Ansprechpartner, geaenderte Firmenkontakte
  | "customer-change"  // 2026-10-06: neue Kunden/Referenzen laut Website (docs/PLAN_KUNDEN.md K4)
  | "job-posting"      // 2026-10-22: neue Stellenanzeigen (docs/PLAN_STELLEN_SIGNALE.md)
  | "fokus-thema";     // 2026-10-30: Fokus-Thema des Nutzers neu auf der Website gefunden (docs/PLAN_THEMEN.md T5)

export interface Alert {
  id: string;
  tenantId: string | null;
  /** v0.1.305 — bei kind="reminder" optional, weil nicht jede
   *  Erinnerung an eine Firma gekoppelt sein muss. Bei anderen
   *  Kinds bleibt das de-facto required (Heartbeat-Quellen haben
   *  immer eine Firma). */
  companyId: string;
  /** Denormalised so the list view works even when offline. Bei
   *  Reminder ohne Firma: leerer String. */
  companyName: string;
  kind: AlertKind;
  severity: AlertSeverity;
  /** German, ≤120 chars. The one-liner the bell + list show. */
  headline: string;
  /** German, ≤500 chars. Why the agent thought it was worth surfacing. */
  rationale: string;
  /**
   * Stable dedup key built from (kind, companyId, source-specific hash).
   * The store refuses to insert a second row with the same value.
   */
  sourceRef: string;
  /** ISO-8601. */
  createdAt: string;
  /** ISO-8601 when the user marked it as read; null = unread. */
  seenAt: string | null;
  /** ISO-8601 when the user dismissed it; dismissed rows are hidden. */
  dismissedAt: string | null;
  /**
   * v0.1.369 — optionale externe Quell-URL (z. B. der LinkedIn-Permalink
   * bei LinkedIn-Signalen). Wird in der Meldungs-Detailansicht als
   * „Beitrag öffnen" verlinkt. Wichtig für Signale zu Firmen, die NICHT
   * in den Stammdaten liegen — dort gibt es keine interne Detailseite,
   * sehr wohl aber den Originalbeitrag.
   */
  url?: string | null;
  /**
   * 2026-10-25 (Befund Patrick): konkrete Fundstellen der Information — die
   * Seite, auf der der neue Wert stand, die Stellenanzeige, die Referenzen-Seite.
   * Jede Meldung soll nachvollziehbar sein; die Links stehen unter dem Text.
   */
  quellen?: Array<{ url: string; titel: string }>;
  /**
   * Heute-Liste (docs/PLAN_DASHBOARD.md): wen das Signal meint und ob die Person
   * neu ist, die Rolle gewechselt hat oder gegangen ist. Nur gesetzt, wo der
   * Heartbeat-Kandidat es strukturiert kennt; aeltere Meldungen haben es nicht.
   */
  bezug?: import("./heute-types").AlertBezug;
}

/**
 * Heartbeat cadence options (Phase 8.f3). Minutes; 0 = aus (heartbeat
 * paused; user can still trigger manually). Constrained to a finite set
 * so the Settings UI can render a radio group without free-form input.
 */
export type AlertCadenceMinutes = 0 | 5 | 15 | 30 | 60;

/**
 * Local-time window during which native OS push notifications are
 * suppressed. Both ends are minutes-since-midnight in the local
 * timezone. A wrap-around window (e.g. 19:00–07:00) is supported and
 * treated as "any time outside [end, start)".
 */
export interface QuietHoursConfig {
  enabled: boolean;
  /** Inclusive start; minutes since local-midnight. Default 19:00 = 1140. */
  startMinute: number;
  /** Exclusive end; minutes since local-midnight. Default 07:00 = 420. */
  endMinute: number;
  /** When true, push is silenced for the entire weekend regardless of the
   *  start/end window. */
  silenceWeekends: boolean;
}

/**
 * User-configurable preferences for the heartbeat + native push (8.f3).
 * Persisted to `userData/agent/alert-prefs.json` with atomic writes.
 */
export interface AlertPrefs {
  cadenceMinutes: AlertCadenceMinutes;
  pushEnabled: boolean;
  /** Push only fires when alert.severity >= this threshold. */
  pushSeverityThreshold: AlertSeverity;
  quietHours: QuietHoursConfig;
  /** v0.1.118 — auto-retry failed producer cells in the background.
   *  Defaults to `true`. Gated behind the heartbeat: if cadence is 0
   *  the auto-retry tick doesn't run either. */
  autoRetryEnabled: boolean;
}

/**
 * Permission status for OS-native notifications. macOS gates push behind
 * a system prompt the user can deny; Windows / Linux generally allow it
 * once the app is granted notification rights via OS settings. The
 * renderer reads this to disable the toggle when push is blocked.
 */
export interface NotificationPermissionStatus {
  /** True iff `new Notification(…)` would actually display something. */
  available: boolean;
  /** Free-form German reason when unavailable; rendered as a hint. */
  reason: string | null;
}

/**
 * Per-candidate outcome captured during a heartbeat tick (Phase 8.f3).
 * Mirrors the same-named type in `src/main/agent/heartbeat.ts` — kept in
 * shared so the preload bridge and renderer can consume it without
 * reaching into main-only code.
 */
export type AlertDecisionOutcome =
  | "alerted"
  | "duplicate"
  | "not-worth"
  | "judge-error"
  /** Relevanz: eine Randnotiz (Feed, Website-Aenderung) bei einer Firma,
   *  an der gerade niemand arbeitet — kommt in die Tageszusammenfassung
   *  statt sofort. Nichts wird verworfen (PLAN_RELEVANZ.md, 6). */
  | "gesammelt";

export interface AlertCandidateDecision {
  kind: AlertKind;
  companyId: string;
  companyName: string;
  sourceRef: string;
  /** ISO-8601 of the underlying event ("when did this happen?"). */
  occurredAt: string;
  summary: string;
  outcome: AlertDecisionOutcome;
  /** Severity is only meaningful when outcome === "alerted". */
  severity?: AlertSeverity;
  /** German one-liner; ≤280 chars. The LLM's reasoning when reachable,
   *  otherwise an internal explanation ("bereits gemeldet" etc.). */
  rationale: string;
}

export interface AlertTickInfo {
  startedAt: string;
  finishedAt: string;
  /** Neue Fundstellen, die dieser Lauf vom Gateway geholt hat (ohne Rueckstand). */
  candidatesSeen: number;
  /** Fundstellen, die in diesem Lauf durch das Modell gingen (auch Fehler). */
  beurteilt: number;
  /** Uebersprungen, weil das Urteil schon frueher fiel (Urteilsgedaechtnis). */
  bereitsBeurteilt: number;
  /** Warten nach diesem Lauf noch auf ein Urteil (naechster Lauf). */
  rueckstand: number;
  alertsCreated: number;
  duplicates: number;
  skipped: boolean;
  reason?: string;
  decisions: AlertCandidateDecision[];
}

// ---- Freshness scheduler (Phase 8.r) ---------------------------------------
//
// Periodic scan that walks the pipeline matrices for each transaction
// and identifies (companyId, stage) cells that have aged past their
// configured cadence. 8.r1 logs candidates only (dry-run); 8.r2 turns
// on actual dispatches via `/transactions/:id/entities/:cid/retry`.

/**
 * Pipeline stages the scheduler considers. `masterData` is excluded
 * intentionally — it's the canonical record the rest are derived from,
 * not a refreshable derivative. `companyEvaluation` is a derived view
 * that benefits from a cadence longer than its inputs.
 */
export type FreshnessStage =
  | "structuredContent"
  | "companyPublication"
  | "website"
  | "companyProfile"
  | "companyContact";

/**
 * Per-stage cadence in days. `0` = never auto-refresh (manual retries
 * still work). The defaults in `freshness-prefs-store.ts` reflect the
 * user-anchored values from §8.r: weekly for contact / profile /
 * website, monthly for structured content, ~quarterly for publications.
 */
export type FreshnessCadenceDays = number;

export interface FreshnessPrefs {
  /** Master toggle. When false, ticks short-circuit; manual triggers still work. */
  enabled: boolean;
  /** Days between refreshes per stage. 0 = aus. */
  cadenceDays: Record<FreshnessStage, FreshnessCadenceDays>;
  /** Hard ceilings to avoid blasting producers. */
  throttle: {
    perStagePerHour: number;
    globalPerHour: number;
  };
  /** Number of rows the scheduler dispatches per tick (cap; the throttle
   *  may shrink this further). 8.r1 still respects it for the dry-run
   *  log — keeps the surface tight when there are 200+ stale cells. */
  topKPerTick: number;
  /** companyIds whose stale cells skip the score and float to the top. */
  pinned: string[];
}

/**
 * One row of the staleness queue. Scored, sorted, and (in 8.r2) acted on.
 * Surfaced in `FreshnessTickInfo.candidates` for the dry-run log.
 */
export interface StalenessRow {
  companyId: string;
  companyName: string | null;
  /** Originating transactionId — needed by the future retry call. The
   *  same companyId may appear in multiple transactions; we pick the
   *  most recent one so re-dispatch hits a transaction the user
   *  actually still cares about. */
  transactionId: string;
  stage: FreshnessStage;
  /** Cell `updatedAt` last seen on the pipeline matrix. `null` when
   *  the producer never ran (state == "pending" with no timestamp). */
  lastUpdatedAt: string | null;
  /** Days between `lastUpdatedAt` (or "never" → very large) and now. */
  daysSinceLastRun: number;
  /** Configured cadence for this stage at the time of the scan. */
  cadenceDays: number;
  /** Final priority score; higher = more overdue. Sorted desc. */
  score: number;
  /** Truthy when the company is in the prefs `pinned` list — pinned
   *  rows always sort to the top regardless of score. */
  pinned: boolean;
  /** 2026-10-04: Relevanz-Rang der Firma fuer den Nutzer (0-10), falls bekannt. */
  rang?: number | null;
}

/** Per-tick diagnostic info, mirrors `AlertTickInfo` for transparency. */
export interface FreshnessTickInfo {
  startedAt: string;
  finishedAt: string;
  /** True when the loop short-circuited (toggle off, throttle ceiling,
   *  no transactions, …). `reason` carries the why. */
  skipped: boolean;
  reason?: string;
  /** Total cells inspected across every transaction this tick. */
  cellsInspected: number;
  /** How many of those cells were over their cadence threshold. */
  staleFound: number;
  /** Top-K candidates sorted by score (desc). The dry-run log surfaces
   *  this; 8.r2 calls `retry_stage` for the head of the list under
   *  the throttle. */
  candidates: StalenessRow[];
  /** Stages that would have dispatched if 8.r2 were enabled.
   *  Always empty in 8.r1 (dry-run). */
  dispatched: Array<{ companyId: string; stage: FreshnessStage }>;
}

// ---- Voice mode (Phase 8.n) ------------------------------------------------
//
// Local STT via a bundled whisper.cpp sidecar + Distil-Whisper-DE GGUF
// (per the §8.n research). The renderer never spawns the child
// process — main/voice/whisper-sidecar.ts owns it, and the renderer
// drives audio capture + UI off this status snapshot.
//
// 8.n1 ships the bundling pipeline + model-download UX with the
// transcription path stubbed. 8.n2 wires real audio capture +
// the actual `whisper.cpp` invocation; 8.n3 adds opt-in auto-VAD.

/** Lifecycle of the bundled sidecar / GGUF on disk. */
export type VoiceState =
  /** Pre-app.whenReady. */
  | "idle"
  /** Sidecar binary is missing from `resources/whisper/<platform>/`. */
  | "binary-missing"
  /** Binary present, model GGUF not yet downloaded. */
  | "model-missing"
  /** Model download in flight; `progress` carries the byte counters. */
  | "downloading"
  /** Binary + model present and the sidecar passed its smoke test. */
  | "ready"
  /** Probe / spawn / download failed. `errorMessage` says why. */
  | "error";

export interface VoiceModelDownloadProgress {
  /** Total bytes of the model file (from Content-Length when present). */
  total: number | null;
  /** Bytes streamed to disk so far. */
  completed: number;
  /** Smoothed bytes/second, computed renderer-side from coalesced
   *  progress frames. Set by the store, not by main. */
  bytesPerSec?: number;
}

export interface VoiceModelInfo {
  /** Stable id we render in the Settings panel ("distil-large-v3-de"). */
  id: string;
  /** Pretty label for the picker / status line. */
  label: string;
  /** Where the binary expects the GGUF on disk. Read-only — useful for
   *  the "not writable" error path. */
  diskPath: string;
  /** Bytes on disk. 0 when not yet downloaded. */
  sizeBytes: number;
  /** True iff the file exists, has a non-zero size, and matches the
   *  expected magic / header. (8.n1 only checks size > 0; 8.n2 hardens
   *  with a header probe before trusting the model.) */
  installed: boolean;
}

export interface VoiceStatus {
  state: VoiceState;
  /** Where the bundled binary lives at runtime. Null when not bundled
   *  (dev-mode without a fetch-whisper run). */
  binaryPath: string | null;
  /** Per-platform bundled model spec — typically one entry. */
  model: VoiceModelInfo | null;
  /** Active download (state === "downloading"); null otherwise. */
  download: VoiceModelDownloadProgress | null;
  /** Last error, sticky until a successful state transition clears it. */
  errorMessage: string | null;
}

// ---- Speicher / Storage usage (v0.1.365) ----------------------------------
//
// Aufschlüsselung des Plattenverbrauchs für den Settings-„Speicher"-Tab.
// Haupt-Platzfresser sind die Ollama-Modelle (~/.ollama/models), die über
// AVA-Versionen hinweg veralten ohne dass etwas sie aufräumt.

export type StorageCategoryKey =
  | "ollamaModels"
  | "whisperModels"
  | "ollamaManaged"
  | "avaCache"
  | "avaData";

export interface StorageItem {
  /** Stable identifier used for deletion (model name / file path / dir). */
  id: string;
  /** Display label. */
  label: string;
  sizeBytes: number;
  /** Geschützt = aktiv / erforderlich → kann nicht gelöscht werden. */
  protected: boolean;
  /** Kurzbeschreibung, z. B. "aktiv", "erforderlich", Datum. */
  detail?: string;
}

export interface StorageCategory {
  key: StorageCategoryKey;
  label: string;
  /** On-disk root for this category (for "Ordner öffnen"). */
  path: string;
  totalBytes: number;
  /** Whether items in this category can be deleted at all. */
  deletable: boolean;
  items: StorageItem[];
}

export interface StorageOverview {
  categories: StorageCategory[];
  totalBytes: number;
  /** Summe der löschbaren, nicht-geschützten Modell-Items ("verwaist"). */
  orphanBytes: number;
  orphanCount: number;
  generatedAt: string;
}

export interface StorageDeleteResult {
  ok: boolean;
  freedBytes: number;
  error?: string;
}

export interface StorageCleanupResult {
  ok: boolean;
  freedBytes: number;
  removed: string[];
  error?: string;
}

// ---- User profile (Phase 8.t1) --------------------------------------------
//
// Stable per-tenant lens the agent uses to bias every response: bio +
// role + interests, woven into the system prompt verbatim so every
// turn benefits without an explicit lookup. See §8.t1 for the full
// design rationale and the propose-and-confirm flow.

/** Conversation tone shapes how knapp / detailed the agent answers. */
export type UserProfileTone = "neutral" | "knapp" | "ausführlich";

/** v0.1.521 — Bio-Cap (vorher 300: schnitt die aus der Website
 *  abgeleitete Bio mitten im Wort ab). ~150 Tokens je Turn. */
export const USER_PROFILE_BIO_CAP = 600;

export interface UserProfile {
  /** Free-text bio (USER_PROFILE_BIO_CAP chars). The primary signal —
   *  woven into the system prompt verbatim. Empty string = no bio. */
  bio: string;
  /** Optional structured fields the user (or the agent on confirm)
   *  has set. Used as tie-breakers + by 8.t4 ranking. */
  role: string | null;
  industries: string[];
  geographies: string[];
  topics: string[];
  tone: UserProfileTone | null;
  /** v0.1.344 — Freitext: was für den Nutzer auf LinkedIn ZUSÄTZLICH
   *  ein starkes Signal ist (z. B. Wettbewerbsaktivität, Werksbesuche
   *  bei Lieferanten). Wird verbatim als zusätzlicher Stärke-Block in
   *  den LinkedIn-Signal-Extractor-Prompt eingewoben — rein additiv,
   *  kann die Signalstärke nur erhöhen. Leer = heutiges Verhalten.
   *  ~600 Zeichen Cap. Fließt NICHT automatisch in den Chat-Agent. */
  signalInterests: string;
  /** True iff the user explicitly skipped the first-run nudge. The
   *  agent must NOT re-prompt unless the user says "lass uns mein
   *  Profil mal aktualisieren" or similar. */
  profileSkipped: boolean;
  /** v0.1.521 — Provenienz: was die ICP→Profil-Bruecke zuletzt in
   *  bio/industries/geographies geschrieben hat. Stimmt der aktuelle
   *  Wert damit ueberein, hat der Nutzer ihn nie angefasst und ein
   *  neues ICP darf ihn ersetzen; weicht er ab, bleibt er unantastbar. */
  icpAbgeleitet?: {
    bio?: string;
    industries?: string[];
    geographies?: string[];
  } | null;
  /** ISO-8601 of the most recent successful write. Useful for "Profil
   *  zuletzt aktualisiert am …" surfaces. */
  updatedAt: string | null;
}

// ---- CRM integration (v0.1.54) ---------------------------------------------
//
// User-owned OAuth links to a CRM. Tokens live in the OS keychain
// (Electron safeStorage); only metadata crosses the IPC boundary.
// The renderer surfaces a card per provider in Settings; the chat
// agent invokes connect_crm / disconnect_crm / crm_status tools to
// drive the same flow.

export type CrmProviderKind = "salesforce" | "hubspot" | "dynamics" | "close";

export const CRM_PROVIDER_KINDS: ReadonlyArray<CrmProviderKind> = [
  "salesforce",
  "hubspot",
  "dynamics",
  "close",
];

/** docs/PLAN_CLOSE_MCP.md C2 — verbundener Dienst, wie der Renderer ihn sieht (keine Zugangsdaten). */
export interface McpDienstAnzeige {
  id: string;
  /** mcp = Werkzeugdienst, a2a = Agent. Dienste aus einer REST-Vorlage erscheinen als Werkzeugdienst; siehe `anbindung`. */
  art: "mcp" | "a2a";
  /**
   * Wie der Dienst angebunden ist. rest = Dienst ohne eigene Werkzeugschnittstelle,
   * den AVA ueber eine Vorlage anspricht (docs/PLAN_KONTAKTSTRECKE.md KS7).
   */
  anbindung?: "mcp" | "a2a" | "rest";
  /** Nur bei anbindung "rest": Kennung der Vorlage (shared/dienst-vorlagen.ts). */
  vorlage?: string;
  name: string;
  slug: string;
  url: string;
  zugang: "keine" | "zugangscode" | "kopfzeilen";
  kopfzeilenNamen: string[];
  erstelltAm: string;
  zuletztVerbunden: string | null;
  werkzeuge: number;
  fehler: string | null;
  verbunden: boolean;
  transport: "http" | "sse" | "a2a" | "rest" | null;
  werkzeugNamen: string[];
  /** Nur REST: Zugang gespeichert, aber noch durch keinen Aufruf bestaetigt. */
  ungeprueft?: boolean;
  /** Nur REST: vorbereitete Funktionen, die noch nicht freigeschaltet sind. */
  offeneFunktionen?: Array<{ titel: string; grund: string }>;
}

export interface CrmProviderStatus {
  provider: CrmProviderKind;
  connected: boolean;
  account: string | null;
  lastRefreshedAt: string | null;
  lastError: string | null;
}

// ---- Standing watches (Phase 8.t2) -----------------------------------------
//
// Watches are user-registered recurring rubrics: the agent evaluates each
// against the heartbeat's fresh candidate set on a configurable cadence,
// and a positive verdict creates a regular `Alert` row tagged with the
// watch's id. See §8.t2 for the design rationale (single-shape trigger
// + cadence-respecting evaluation + 20-watch cap).

export type WatchCadence = "daily" | "weekly" | "monthly";

export interface WatchTrigger {
  /** German rubric phrased like an alert-judge criterion. */
  rubric: string;
  /** Optional scope: only candidates for these companyIds are eval'd. */
  companyIds?: string[];
  /** Optional scope: only candidates whose `kind` is in this list. */
  topics?: AlertKind[];
}

export interface WatchHit {
  /** The Alert row this watch produced. */
  alertId: string;
  at: string;
}

export interface Watch {
  id: string;
  /** German one-liner the user originally said. Display + audit. */
  prompt: string;
  trigger: WatchTrigger;
  cadence: WatchCadence;
  createdAt: string;
  /** When the executor last evaluated this watch (regardless of hit). */
  lastCheckedAt: string | null;
  /** Hits accumulated so the user can see history. Capped to most recent 20. */
  hits: WatchHit[];
  /** User-toggleable; when false the executor skips this row. */
  enabled: boolean;
}

/** Hard cap: the executor refuses `register` past this number, surfacing
 *  the limit message the user can see. Stays small in v1 (8.t2) to keep
 *  the cost ceiling governable; 8.t3 raises it per-tenant if the data
 *  warrants it. */
export const WATCH_CAP_DEFAULT = 20;

// ---- LinkedIn-Beobachter (Phase L0 — compliance scaffolding) -----------
//
// User-facing master switch + consent state for the upcoming LinkedIn
// feed scanner. L0 ships UI + persisted state ONLY; no scraper code.
// All data referenced here lives on the user's device — the gateway
// never receives any of it. See services/desktop/src/main/linkedin/.

export interface LinkedInSettings {
  /** Master switch. Refuses to flip true unless consentAcceptedAt is set. */
  enabled: boolean;
  /** ms epoch the user accepted the consent modal. Cleared on revoke. */
  consentAcceptedAt: number | null;
  /** Pipeline lookahead (L4). "off" = no image analysis, "local" = local
   *  vision model, "cloud" = forward to user's configured LLM provider.
   *  "cloud" requires `imageAnalysisCloudOptIn === true`. */
  imageAnalysis: "off" | "local" | "cloud";
  /** Sticky opt-in for sending images to a cloud LLM. Distinct from
   *  imageAnalysis so toggling local-only off then back on doesn't
   *  silently re-enable cloud. */
  imageAnalysisCloudOptIn: boolean;
  /** When true the scraper will run on the schedule below. */
  automaticScans: boolean;
  /** 1..24 (clamped at the IPC validator). */
  scanIntervalHours: number;
  /** ms epoch of the last completed scan. L0: always null. */
  lastScanAt: number | null;
  /** Stable per-install fingerprint (Phase L1). Generated once main-side
   *  on first run and reused by the L2 Playwright context so we don't
   *  fluctuate across Chrome major versions / random viewport sizes
   *  every visit. Null when not yet generated. */
  fingerprint?: LinkedInFingerprint | null;
  /** Phase L7 anti-detection opt-in. When true, scans dwell longer on
   *  the feed before scrolling, take a multi-stage path through the
   *  homepage, scroll more slowly, and pull fewer posts per run.
   *  Default false. */
  aggressiveMode?: boolean;
}

/** Stable per-install fingerprint used to seed the Playwright context
 *  in L2. Written once main-side; never changes thereafter unless the
 *  user wipes via the kill-switch. */
export interface LinkedInFingerprint {
  userAgent: string;
  viewport: { width: number; height: number };
  /** IANA timezone, e.g. "Europe/Berlin". */
  timezone: string;
  /** BCP-47 locale tag, e.g. "de-DE". */
  locale: string;
}

/** Metadata stored alongside the encrypted cookie blob (Phase L1).
 *  Lives unencrypted at userData/linkedin/session.meta.json so the
 *  renderer can show "Verbunden seit …" without crossing through
 *  safeStorage (which is sync-only and main-only). */
export interface LinkedInSessionMeta {
  /** ms epoch when the cookies were captured. */
  capturedAt: number;
  /** ms epoch of the latest cookie's `expires`; null if all cookies
   *  are session-only. li_at typically lives ~1 year. */
  earliestExpiresAt: number | null;
  /** Decoded best-effort from the `li_at` cookie payload — null when
   *  decode fails. Surfaced as "Verbunden als …" in the UI. */
  memberUrn: string | null;
}

/** Result of `linkedin.auth.openLogin`. */
export type LinkedInLoginResult =
  | { ok: true; meta: LinkedInSessionMeta }
  | { ok: false; reason: "user_cancelled" | "no_cookies" | "timeout" };

/** Result of `linkedin.auth.status`. */
export interface LinkedInAuthStatus {
  connected: boolean;
  meta: LinkedInSessionMeta | null;
}

// ---- LinkedIn-Beobachter Phase L2: scan + feed surface -------------------

/** Outcome of one scan attempt. Matches the `outcome` column on
 *  `linkedin_scan_run`. */
export type LinkedInScanOutcome =
  | "success"
  | "login_required"
  | "network_error"
  | "cancelled"
  | "error";

/** Result returned from main when a scan finishes. */
export interface LinkedInScanResult {
  runId: string;
  outcome: LinkedInScanOutcome;
  postsSeen: number;
  postsNew: number;
  interactionsNew: number;
  mediaNew: number;
  errorMessage?: string;
  /** ms epoch; null while running. */
  finishedAt: number | null;
}

/** v0.1.109 — sidecar metadata written alongside per-run screenshots.
 *  Surfaced by `linkedin:runs:list` for the "Letzte Läufe" panel. */
export interface LinkedInRunMeta {
  startedAt: string;
  finishedAt: string | null;
  outcome:
    | LinkedInScanOutcome
    | "no_posts"
    | "running";
  postsSeen: number;
  signalsLinked: number;
  errorMessage: string | null;
  userAgent: string | null;
  url: string | null;
  /** v0.1.112 — per-run extractor diagnostic. Records the per-candidate
   *  match counts for the post wrapper selectors plus the final dedup
   *  size, so we can tell offline which selector hit (or that all
   *  selectors missed) after a 0-posts run. */
  extractionDiagnostic?: {
    candidateCounts: Record<string, number>;
    finalCount: number;
  } | null;
}

/** One row in the "Letzte Läufe" list. `meta` is null when `run.json`
 *  is missing or unparseable (an older run, or a run that crashed
 *  before it could write the sidecar). */
export interface LinkedInRunListEntry {
  dir: string;
  startedAt: string;
  meta: LinkedInRunMeta | null;
}

/** Status of the scan engine. Cheap to poll from the renderer. */
export interface LinkedInScanStatus {
  running: boolean;
  /** Last finalised run, regardless of outcome. */
  lastRun: LinkedInScanResult | null;
  /** ms epoch convenience (mirrors lastRun?.finishedAt). */
  lastRunAt: number | null;
}

/** Aggregate counts surfaced in Settings. */
export interface LinkedInFeedCounts {
  posts: number;
  interactions: number;
  actors: number;
  media: number;
  /** Total bytes of stored media. */
  mediaBytes: number;
  /** Phase L3: signal-extraction queue counts. */
  signalsExtracted: number;
  signalsPending: number;
  signalsFailed: number;
  signalsSkipped: number;
  /** Phase L4: vision-LLM image-analysis queue counts. */
  imageAnalyses: {
    pending: number;
    analyzed: number;
    failed: number;
    skipped: number;
  };
  /** Phase L5: entity-link counts. */
  links: {
    pendingPosts: number;
    linkedPosts: number;
    matched: number;
    ambiguous: number;
    unmatched: number;
    knownCompanies: number;
  };
}

/** Phase L3: extraction worker status, polled by Settings. */
export interface LinkedInSignalStatus {
  running: boolean;
  pending: number;
  extracted: number;
  failed: number;
  skipped: number;
  lastRunAt: number | null;
  lastError: string | null;
}

/** Phase L5: entity-linker worker status, polled by Settings. */
export interface LinkedInLinkerStatus {
  running: boolean;
  pendingPosts: number;
  linkedPosts: number;
  knownCompanies: number;
  matched: number;
  ambiguous: number;
  unmatched: number;
  lastRunAt: number | null;
  lastError: string | null;
}

/** Phase L5/L6: a signal joined with its matched master companies.
 *  Used by `linkedin:linker:signalsForCompany`. */
export interface LinkedInLinkedSignal {
  postUrn: string;
  postedAt: number | null;
  scrapedAt: number;
  text: string;
  permalink: string | null;
  authorDisplayName: string;
  signalKind: string | null;
  signalStrength: number | null;
  summary: string | null;
  matchedCompanies: Array<{ companyId: string; name: string }>;
}

/** Phase L6: filter shape for the /linkedin route + agent tool. */
export interface LinkedInSignalListFilter {
  kind?:
    | "any"
    | "personnel_change"
    | "company_event"
    | "factory_visit"
    | "new_product"
    | "partnership"
    | "event_attendance"
    | "hiring"
    | "award"
    | "press_mention"
    | "none";
  strengthMin?: number;
  knownCompaniesOnly?: boolean;
  includeDismissed?: boolean;
  sinceDays?: number;
  limit?: number;
  offset?: number;
}

/** Phase L6: row shape for the filterable signal list. */
export interface LinkedInSignalListRow {
  postUrn: string;
  postedAt: number | null;
  scrapedAt: number;
  text: string;
  permalink: string | null;
  externalUrl: string | null;
  author: {
    actorUrn: string;
    displayName: string;
    headline: string | null;
    profileUrl: string | null;
  };
  signalKind: string | null;
  signalStrength: number | null;
  summary: string | null;
  /** v0.1.344 — matched user-defined LinkedIn relevance criteria (chips). */
  matchedInterests: string[];
  llmTier: number | null;
  llmModel: string | null;
  matchedCompanies: Array<{
    companyId: string;
    name: string;
    sourceValue: string;
  }>;
  matchedContacts: Array<{
    contactId: string;
    display: string;
    sourceValue: string;
  }>;
  detectedLogos: string[];
  images: Array<{
    mediaId: string;
    relPath: string;
    description: string | null;
  }>;
  dismissed: boolean;
  /** v0.1.345 — the user's current 👍/👎 on this signal, or null. */
  userFeedback: LinkedInSignalFeedback | null;
}

/** v0.1.345 — per-signal feedback. */
export type LinkedInSignalFeedbackVote = "up" | "down";
export type LinkedInSignalFeedbackDirection = "too_high" | "too_low";
export interface LinkedInSignalFeedback {
  vote: LinkedInSignalFeedbackVote;
  direction: LinkedInSignalFeedbackDirection | null;
  comment: string | null;
}
/** Input for `linkedin.feed.voteSignal` (null = remove the vote). */
export type LinkedInSignalFeedbackInput = {
  vote: LinkedInSignalFeedbackVote;
  direction?: LinkedInSignalFeedbackDirection | null;
  comment?: string | null;
};

/** v0.1.345 — distilled signal-strength calibration note + queue state. */
export interface LinkedInCalibrationStatus {
  note: string;
  updatedAt: string | null;
  /** Votes not yet folded into the note. */
  pending: number;
  running: boolean;
}

/** Phase L6: full detail payload for the expanded card view. */
export interface LinkedInSignalDetail extends LinkedInSignalListRow {
  topics: string[];
  entitiesRaw: { companies: string[]; people: string[]; locations?: string[] };
  allLinks: Array<{
    sourceKind: string;
    sourceValue: string;
    resolution: string;
    masterCompanyId: string | null;
    masterCompanyName: string | null;
    contactId: string | null;
    contactDisplay: string | null;
    matchScore: number | null;
    matchReason: string | null;
  }>;
  imageAnalyses: Array<{
    mediaId: string;
    description: string | null;
    visibleText: string | null;
    environment: string | null;
    detectedLogos: string[];
    detectedProducts: string[];
  }>;
  interactions: Array<{
    actorUrn: string;
    displayName: string;
    headline: string | null;
    kind: string;
    commentText: string | null;
  }>;
}

/** Phase L4: image-analysis worker status, polled by Settings. */
export interface LinkedInImageAnalysisStatus {
  running: boolean;
  pending: number;
  analyzed: number;
  failed: number;
  skipped: number;
  lastRunAt: number | null;
  lastError: string | null;
}

/** Joined post + author shape returned by `feed:recent`. L6 surfaces
 *  this in the /linkedin route; L2 only ships it. */
export interface LinkedInRecentPost {
  postUrn: string;
  postKind: string;
  text: string;
  permalink: string | null;
  externalUrl: string | null;
  postedAt: number | null;
  scrapedAt: number;
  author: {
    actorUrn: string;
    displayName: string;
    headline: string | null;
    profileUrl: string | null;
  };
  mediaCount: number;
  interactionCount: number;
}

// ---- Skills (PLAN §2, S3) -------------------------------------------------
//
// `SkillRow` is the renderer-facing projection of a `LoadedSkill` plus
// per-user enabled-state and gate-evaluation results. Surfaced via
// `window.api.skills.list()`. Gate-failing skills are still listed so
// the Settings UI can show "Voraussetzung fehlt: …" instead of hiding
// the skill silently.

export type SkillB2bScope =
  | "outreach"
  | "qualifying"
  | "competitive"
  | "data-extraction"
  | "internal";

export type SkillLanguage = "de" | "en";

export type SkillScope = "user" | "workspace";

export interface SkillRow {
  name: string;
  description: string;
  language: SkillLanguage;
  b2bScope: SkillB2bScope;
  allowedTools: string[];
  requiresUserConfirm: boolean;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  scope: SkillScope;
  sourcePath: string;
  hash: string;
  enabled: boolean;
  gateSatisfied: boolean;
  /** German one-liner explaining a failed gate. Null when satisfied. */
  gateReason: string | null;
  /** S4 — trust state. Skills that aren't `"trusted"` stay in the
   *  list but don't fire; the Settings UI prompts for re-confirm. */
  trust: "trusted" | "untrusted" | "modified";
  /** S4 — for `trust === "modified"`, the allowed-tools the user
   *  previously approved. Empty array for `"trusted"`/`"untrusted"`. */
  previouslyTrustedAllowedTools: string[];
}

export interface SkillBody {
  body: string;
  sourcePath: string;
  hash: string;
}

// ---- Skills S4 — editor + trust ------------------------------------------

export interface SkillArgumentPayload {
  name: string;
  description: string;
  required: boolean;
}

export interface SkillFrontmatterPayload {
  name: string;
  description: string;
  language: SkillLanguage;
  "b2b-scope": SkillB2bScope;
  "allowed-tools": string[];
  "requires-user-confirm": boolean;
  "disable-model-invocation": boolean;
  "user-invocable": boolean;
  arguments: SkillArgumentPayload[];
}

export interface SkillSavePayload {
  frontmatter: SkillFrontmatterPayload;
  body: string;
}

export type SkillSaveResult =
  | { ok: true; name: string }
  | { ok: false; error: string };

export type SkillDeleteResult =
  | { ok: true }
  | { ok: false; error: string };

// ---- Skills S5 — import / export -----------------------------------------
//
// PLAN §2.6 + §2.7. Single-skill export writes a one-file zip; the
// "Alle exportieren" path bundles every user-scope skill + a top-level
// MANIFEST.json. Import is a two-step flow: staging (parse + validate
// + diff against trust store) and commit (copy from temp dir into
// `<userData>/skills/<name>/` + optional auto-trust).

/** What an import would do to a given skill name on disk. Used by the
 *  staging UI to label each row + drive the default opt-in / opt-out. */
export type SkillImportAction =
  | "create"
  | "overwrite-trusted"
  | "overwrite-modified"
  | "overwrite-untrusted";

export interface SkillImportStagedEntry {
  name: string;
  description: string;
  language: SkillLanguage;
  b2bScope: SkillB2bScope;
  allowedTools: string[];
  requiresUserConfirm: boolean;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  body: string;
  bodyLength: number;
  bodyLines: number;
  /** New hash that will end up on disk after the commit step. */
  hash: string;
  action: SkillImportAction;
  /** Populated when `action !== "create"`: the allowed-tools the user
   *  had previously approved for this skill, so the dialog can diff
   *  added/removed tools. Undefined when no prior trust entry exists. */
  previousAllowedTools?: string[];
}

export interface SkillImportConflict {
  /** Name (or original filename / temp-dir entry) the importer tried
   *  to parse. Empty when the file was malformed enough that no name
   *  could be extracted. */
  name: string;
  /** German one-liner explaining why the entry was rejected. */
  reason: string;
}

export type SkillImportResult =
  | {
      ok: true;
      /** Opaque handle for the temp dir holding the staged SKILL.md
       *  files. Pass back to `commitImport`. */
      stagingId: string;
      staged: SkillImportStagedEntry[];
      conflicts: SkillImportConflict[];
    }
  | { ok: false; error: string };

export interface SkillImportCommitEntry {
  name: string;
  /** "auto" = write file AND auto-trust with the new allowed-tools.
   *  "deferred" = write file but leave trust untouched; the row stays
   *  in `trust: "untrusted"` until the user opens the trust dialog. */
  trust: "auto" | "deferred";
}

export interface SkillImportCommit {
  stagingId: string;
  staged: SkillImportCommitEntry[];
}

export type SkillImportCommitResult =
  | { ok: true; written: string[] }
  | { ok: false; error: string };

export type SkillExportResult =
  | { ok: true; path: string }
  | { ok: false; error: string }
  /** User cancelled the save dialog — UI surface treats it as a no-op,
   *  no error toast. */
  | { ok: false; cancelled: true };

export type SkillExportAllResult =
  | { ok: true; path: string; count: number }
  | { ok: false; error: string }
  | { ok: false; cancelled: true };

export type AuditActorType = "user" | "producer" | "scheduler" | "system";
// ---- LinkedIn-Leads (docs/PLAN_LINKEDIN_LEADS.md) ---------------------------
export interface LinkedInLead {
  id: string;
  postUrl: string;
  postTitel: string | null;
  personName: string | null;
  profileUrl: string;
  headline: string | null;
  rolle: string | null;
  aktivitaet: "reaction" | "comment" | string;
  reactionType: string | null;
  kommentar: string | null;
  firmaDomain: string | null;
  firmaName: string | null;
  companyId: string | null;
  konfidenz: number | null;
  status: "offen" | "uebernommen" | "ignoriert" | "ungeklaert";
  grund: string | null;
  ignoriertGrund: string | null;
  personId: string | null;
  uebernommenAt: string | null;
  uebernommenVon: string | null;
  ignoriertVon: string | null;
  /** Ein Kollege hat dieselbe Person aus seinem Lead bereits uebernommen. */
  kollegeUebernommen: string | null;
  actorId: string | null;
  createdAt: string;
  firmaOrt: string | null;
  firmaPlz: string | null;
  firmaBranche: string | null;
  firmaKurz: string | null;
  /** Warum das Mini-Profil fehlt (z. B. robots.txt), falls bekannt; aeltere Gateways liefern nichts. */
  firmaProfilFehler?: string | null;
  masterCompanyId: string | null;
  reaktionen: number;
}
export interface LinkedInLeadPost {
  postUrl: string;
  postTitel: string | null;
  leads: number;
  offen: number;
  kommentare: number;
  uebernommen: number;
  ungeklaert: number;
  zuletzt: string;
}

export type AuditCategory =
  | "producer"
  | "linkedin"
  | "crm"
  | "auth"
  | "import"
  | "watch"
  | "scheduler"
  | "billing"
  | "update"
  | "agent";
export type AuditSeverity = "info" | "warning" | "error";
export type AuditSubjectType =
  | "company"
  | "transaction"
  | "person"
  | "credential"
  | null;
export interface AuditEvent {
  id: string;
  timestamp: string;
  actorType: AuditActorType;
  actorId: string | null;
  category: AuditCategory;
  action: string;
  severity: AuditSeverity;
  subjectType: AuditSubjectType;
  subjectId: string | null;
  summary: string;
  metadata: Record<string, unknown>;
}
export type AuditEventInput = Omit<AuditEvent, "id" | "timestamp"> & {
  timestamp?: string;
};
export interface AuditListQuery {
  since?: string;
  until?: string;
  categories?: AuditCategory[];
  severities?: AuditSeverity[];
  actorTypes?: AuditActorType[];
  search?: string;
  subjectType?: AuditSubjectType;
  subjectId?: string | null;
  pageSize?: number;
  pageToken?: string | null;
}
export interface AuditListResponse {
  events: AuditEvent[];
  nextPageToken: string | null;
  totalEstimate: number;
}

// ---- v0.1.210 Token-Verbrauch (lokal, PGlite) ------------------------------
//
// Lokaler Audit für LLM-Calls: Wie viele Tokens hat welcher Provider in
// welchem Modell für welche Quelle gekostet? Daten verlassen die Maschine
// nicht (eigene PGlite-DB unter <userData>/pglite/usage/). UI: Settings
// → "Verbrauch"-Tab. Pricing ist eine Schätzung (Anbieter ändern Preise);
// Tokens sind die harte Größe.

/** Wer hat den Call gemacht? Source ist ein gelabelter Diskriminator,
 *  damit Filter/Aggregation per "kind" gehen, statt String-Matching. */
export type UsageSource =
  | { kind: "chat"; conversationId: string | null }
  | { kind: "producer"; name: string }    // "profile" | "contact" | "website" | …
  | { kind: "watch" }
  | { kind: "alert-judge" }
  | { kind: "other"; label: string };

/** Provider-agnostischer Rate-Limit-/Quota-Schnappschuss. Jeder Provider
 *  liefert andere Header — wir parken alles in dieser typisierten Box
 *  und die UI rendert nur, was tatsächlich befüllt ist.
 *
 *  Anthropic-API-Key: nutzt die `anthropic-ratelimit-*-tokens-remaining`-
 *  Header. Anthropic-OAuth-Abo: zusätzlich (wenn Anthropic die surfacet)
 *  die priority-window-Felder. OpenAI: `x-ratelimit-remaining-tokens` /
 *  `-requests` / `-reset`. Mistral: ähnliches Pattern. Google: liefert
 *  meist nichts → Snapshot bleibt leer. */
export interface QuotaSnapshot {
  inputTokensRemaining?: number;
  outputTokensRemaining?: number;
  requestsRemaining?: number;
  /** ISO-8601 — wann das Bucket zurückgesetzt wird. */
  resetAt?: string;
  /** Provider-spezifisches Rohmaterial (Header-Werte als Strings),
   *  falls die UI später noch was zeigen will, was wir oben nicht
   *  typisiert haben. */
  raw?: Record<string, string>;
}

/** Eine Zeile pro LLM-Call. */
export interface UsageEvent {
  id: string;
  /** ISO-8601 */
  timestamp: string;
  provider: LlmProviderKind;
  model: string;
  source: UsageSource;
  inputTokens: number;
  outputTokens: number;
  /** Anthropic-Prompt-Caching: Cache-Read = günstigster Pfad, Cache-Write
   *  = teurster Pfad (auch teurer als normales Input). Andere Provider
   *  haben oft keine Caching-Buchhaltung → bleibt 0. */
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Schätzung in USD. NULL bei Anthropic-OAuth-Abo (keine API-Kosten,
   *  Abo-Quota), bei Ollama (lokal, $0) und wenn das Modell nicht in
   *  der Preistabelle steht. */
  estimatedUsd: number | null;
  /** Provider-agnostischer Rate-Limit-/Quota-Schnappschuss. Optional;
   *  fehlt z. B. bei Producer-Markern (die haben den Header nie gesehen). */
  quotaSnapshot?: QuotaSnapshot;
  /** Freitext-Metadaten für Diagnose (z. B. finish_reason). */
  metadata?: Record<string, unknown>;
}

/** Eingabe-Variante: id + timestamp werden vom Store gesetzt. */
export type UsageEventInput = Omit<UsageEvent, "id" | "timestamp"> & {
  timestamp?: string;
};

export interface UsageListQuery {
  since?: string;
  until?: string;
  providers?: LlmProviderKind[];
  models?: string[];
  /** kind-Filter — z. B. `["chat"]` oder `["producer"]`. */
  sourceKinds?: UsageSource["kind"][];
  pageSize?: number;
  pageToken?: string | null;
}

export interface UsageListResponse {
  events: UsageEvent[];
  nextPageToken: string | null;
  totalEstimate: number;
}

/** Aggregat pro Tag, gruppiert nach Modell UND nach Quelle.
 *  `day` ist UTC-`YYYY-MM-DD`. */
export interface UsageDailyBucket {
  day: string;
  byModel: Array<{
    provider: LlmProviderKind;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    estimatedUsd: number | null;
    calls: number;
  }>;
  bySource: Array<{
    sourceKey: string;             // serialisiert: "chat" | "producer:profile" | …
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    estimatedUsd: number | null;
    calls: number;
  }>;
}

// ---- v0.1.224 Knowledge-Integrationen (Notion, Obsidian, …) ----------------
//
// Wissensquellen, die der Nutzer mit AVA verbindet, um daraus zu lesen
// und hineinzuschreiben. Bewusst eigene Klasse parallel zu CRM —
// Notion/Obsidian sind keine CRMs (auch wenn man sie so nutzen kann),
// sondern allgemeine Wissens-Backends.
//
// Phase 1 (v0.1.224): Framework-Skelett + Token-Redaktion.
// Phase 2: Notion-Adapter mit PAT-Auth + 7 Chat-Tools.
// Phase 3: Obsidian-Adapter (Local-REST-API-Plugin-Pfad).

export type KnowledgeProviderKind = "notion" | "obsidian";

export interface KnowledgeProviderStatus {
  kind: KnowledgeProviderKind;
  connected: boolean;
  /** Anzeigename aus dem externen System (Notion-Workspace-Name,
   *  Obsidian-Vault-Name). null wenn noch nicht ermittelt. */
  displayName: string | null;
  errorMessage: string | null;
  /** ISO-8601 — letzter erfolgreicher Schema-/Capability-Refresh.
   *  null wenn noch nie. */
  lastSyncAt: string | null;
}

export interface KnowledgeProvidersSnapshot {
  providers: KnowledgeProviderStatus[];
  /** Settings → Wissensquellen-Tab rendert eine Warnung, wenn der
   *  OS-Keychain nicht verfügbar ist (Linux ohne libsecret); dann
   *  würden Tokens unverschlüsselt abgelegt. */
  encryptionAvailable: boolean;
}

// ---------------------------------------------------------------------------
// Mail-Integration (Phase 9.m — v0.1.257+)
// ---------------------------------------------------------------------------
//
// Ein einziges dediziertes AVA-Email-Konto, konfiguriert vom Nutzer. AVA
// liest eingehende Mails (IMAP IDLE + 15min-Fallback-Poll), klassifiziert
// sie und entscheidet auf Basis einer Sender-Allowlist, ob sie autonom
// handeln darf. Compute-Locality: IMAP-Verbindung läuft im main-process,
// LLM-Klassifikation via getLLM() (User-Provider, kein Gateway).
//
// Sicherheitsmodell:
//   - `trusted`: Absender match in Allowlist (exact oder *@domain). AVA
//                darf Tool-Calls autonom ausführen (reply, CRM-Update, …).
//   - `known`:   Absender wurde manuell vom User bestätigt (z. B. via
//                "Markieren als trusted"-Button), aber nicht in Allowlist.
//                AVA fragt vor jeder Aktion via ask_user_choice nach.
//   - `unknown`: neuer/nicht vertrauter Absender. AVA zeigt nur in der
//                Triage-Inbox an, keine autonomen Tool-Calls.
//
// Spoofing-Schutz: From-vs-Return-Path-Mismatch oder fehlende SPF/DKIM
// degradieren `trusted` automatisch zu `unknown`.

/** Vertrauensstufe einer eingehenden Mail. */
export type MailTrustLevel = "trusted" | "known" | "unknown";

/** IMAP/SMTP-Connection-Profil. Eine Row im PGlite-Store. */
/**
 * v0.1.462 — Vollmacht-Stufe für autonome Kanäle (PLAN_VOLLMACHT.md §4).
 * Steuert, welche Wirkungsklassen von Confirm-Gates AVA im Auto-Modus
 * selbst bestätigen darf: "additive" deckt Klasse A (erzeugt Neues),
 * "mutating" zusätzlich Klasse B (überschreibt Werte). Klasse C
 * (destruktiv) ist von keiner Stufe gedeckt.
 */
export type AutonomyLevel = "none" | "additive" | "mutating";

/** „Immer erlauben“ je Werkzeug (Einstellungen → Konto → Erlaubnisse). */
export interface DauerErlaubnis {
  werkzeug: string;
  seit: string;
  /** Erste Zeile der Rueckfrage, bei der erlaubt wurde. */
  beispiel?: string;
  loeschend: boolean;
}

export interface MailAccount {
  /** AVAs eigene Adresse (z. B. "ava@firma.de"). */
  address: string;
  /** Anzeigename für ausgehende Mails (z. B. "AVA — Assistenz"). */
  displayName: string;
  imap: {
    host: string;
    port: number;
    secure: boolean; // true = TLS direkt, false = STARTTLS
    user: string;
  };
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
  };
  /** Master-Schalter: AVA darf überhaupt auf Mails antworten.
   *  v0.1.318: Default TRUE (war FALSE). User-Mental-Model ist
   *  "Whitelist == Auto-Antwort", drei separate Toggles waren zu viel.
   *  Bleibt als Kill-Switch erhalten falls jemand AVA temporär stumm
   *  drehen will. */
  outboundEnabled: boolean;
  /**
   * v0.1.299 — Auto-Triage: AVA reagiert vollautonom auf eingehende
   * trusted Mails (recherchiert, antwortet, macht CRM-Updates) ohne
   * User-Eingriff. Voraussetzungen: outboundEnabled=true UND der
   * Absender muss in der Allowlist sein.
   * v0.1.318: Default TRUE (war FALSE). Siehe outboundEnabled-Kommentar.
   */
  autoTriageEnabled?: boolean;
  /** Poll-Intervall in Minuten (Fallback wenn IMAP IDLE nicht supported).
   *  Default 15. Wird ignoriert, wenn IDLE läuft. */
  pollIntervalMinutes: number;
  /** ISO — letzter erfolgreicher Sync. */
  lastSyncAt: string | null;
  /** ISO — letzter Verbindungsfehler. null wenn aktuell ok. */
  lastErrorAt: string | null;
  lastErrorMessage: string | null;
}

/** Allowlist-Eintrag. Match-Regel:
 *  - `pattern` "max@kunde.de"  → exakte Adresse
 *  - `pattern` "*@kunde.de"    → ganze Domain
 */
export interface MailAllowlistEntry {
  id: string;
  pattern: string;
  label: string; // freier Anzeigename, z. B. "Max Mustermann" oder "Kunde XY"
  addedAt: string; // ISO
  /** Wer hat den Eintrag erstellt — "user" (manuell in Settings) oder
   *  "agent" (AVA hat via mail_allowlist_add nach ask_user_choice). */
  source: "user" | "agent";
}

/** Ein Anhang einer Mail. BLOBs ≤ 10 MB werden inline in PGlite gespeichert,
 *  größere unter `cachePath` auf dem Filesystem. */
export interface MailAttachment {
  id: string;
  messageId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /** Extrahierter Text — nur für PDFs/Text-Dateien. null wenn nicht extrahierbar. */
  extractedText: string | null;
  /** base64-encoded Bild — nur wenn MIME image/* und Bild ≤ 5 MB. null sonst.
   *  Wird in `AgentMessage`-Image-Parts referenziert, wenn das aktive Modell
   *  Vision unterstützt. */
  imageBase64: string | null;
  /** Pfad im OS-Cache, wenn Größe > Inline-Limit. Optional. */
  cachePath: string | null;
}

/** AVAs LLM-Klassifikation einer eingehenden Mail. */
export interface MailClassification {
  /** Grobe Kategorie für Triage-UI-Filter und Skill-Routing. */
  category:
    | "task" // konkrete Anfrage/Aufgabe
    | "info" // FYI, Newsletter, Auto-Reply
    | "appointment" // Terminanfrage, Kalender
    | "crm-relevant" // Kontaktdaten, Status-Update
    | "spam"
    | "phishing"
    | "unclear";
  /** 1-2 Sätze — was will der Absender? */
  summary: string;
  /** AVA-Vorschlag: Antworten, archivieren, weiterleiten, ignorieren. */
  suggestedAction: "reply" | "archive" | "forward" | "ignore" | "ask-user";
  /** Heuristik: enthält Mail Prompt-Injection-Muster? 0..1. */
  injectionRisk: number;
  /** Optional — wenn `category === "crm-relevant"`: Kandidaten-Notion-Items. */
  crmCandidates?: Array<{ pageId: string; title: string }>;
}

/** Eine eingegangene oder gesendete Mail. */
export interface MailMessage {
  id: string;
  /** IMAP-UID + Folder als stabile Referenz auf das Original. null bei
   *  selbst-gesendeten, die noch nicht in Sent erschienen sind. */
  imapUid: number | null;
  folder: string;
  direction: "inbound" | "outbound";
  /** Header-Felder. */
  from: { address: string; name: string | null };
  to: Array<{ address: string; name: string | null }>;
  cc: Array<{ address: string; name: string | null }>;
  subject: string;
  /** ISO — Mail-Datum aus Header. */
  date: string;
  /** Plain-Text-Body. HTML wird beim Empfang über `mailparser` zu Plain. */
  bodyText: string;
  /** Original-HTML — nur für Render im Triage-Detail. null wenn nur Plain. */
  bodyHtml: string | null;
  /** SPF/DKIM-Header-Auswertung. */
  authResults: {
    spf: "pass" | "fail" | "neutral" | "none";
    dkim: "pass" | "fail" | "neutral" | "none";
    fromMatchesReturnPath: boolean;
  };
  trustLevel: MailTrustLevel;
  /** AVA-Klassifikation. null wenn noch nicht klassifiziert (z. B. outbound
   *  oder noch in der Pipeline). */
  classification: MailClassification | null;
  attachments: MailAttachment[];
  /** Wurde dem User in Triage-Inbox bereits gezeigt? */
  readByUser: boolean;
  archivedAt: string | null;
  /** Für `mail_reply` — Message-ID-Header für Threading. */
  messageIdHeader: string | null;
  inReplyTo: string | null;
}

/** IMAP+SMTP-Passwörter. Werden über IPC vom Renderer an main übergeben
 *  und dort sofort via safeStorage verschlüsselt; landen NIE in PGlite
 *  oder in einer unverschlüsselten Datei. */
export interface MailCredentialsPayload {
  imapPassword: string;
  smtpPassword: string;
}

/** Snapshot für IPC `mail:list`. */
export interface MailSnapshot {
  account: MailAccount | null;
  connectionState:
    | "connecting"
    | "connected"
    | "idling"
    | "polling"
    | "disconnected"
    | "error";
  unreadCount: number;
  messages: MailMessage[];
  allowlist: MailAllowlistEntry[];
}

// ---------------------------------------------------------------------------
// Scheduled Jobs (Phase S — v0.1.267+)
// ---------------------------------------------------------------------------
//
// Generischer Scheduler für wiederkehrende Agent-getriggerte Aktionen.
// AVA kann via schedule_*-Tools Jobs anlegen, die alle N Minuten eine
// vordefinierte Aktion ausführen. Initial einziger Job-Type: mail-send.
//
// Sicherheits-Constraints:
//   - Min Intervall 1 min
//   - Max 10 gleichzeitige aktive Jobs pro App
//   - Auto-Expire nach Default 24h, max 7 Tage
//   - Runs-Cap 1000 pro Job
//   - Mail-Send-Empfänger müssen in der Mail-Allowlist stehen
//
// Persistenz: PGlite, überlebt App-Restart. Supervisor armiert beim
// Boot alle aktiven Jobs neu.

export type ScheduledJobKind = "mail-send" | "reminder";

export type ScheduledJobStatus = "active" | "paused" | "expired" | "completed" | "cancelled";

export interface ScheduledMailSendPayload {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
}

/**
 * v0.1.305 — Reminder-Job. Wird vom Scheduled-Jobs-Supervisor zum
 * `dueAt`-Zeitpunkt (= nextRunAt) gefeuert. Bei Auslösung wird ein
 * Alert mit kind="reminder" angelegt (sichtbar unter „Meldungen")
 * und eine OS-Notification gezeigt.
 *
 * `prompt` ist die Reminder-Nachricht selbst, die der User später
 * in der Meldungsliste lesen wird — formuliert als kompakter Text
 * mit allen relevanten Infos (Name, Telefonnummer, Kontext).
 *
 * Recurring: wenn intervalMinutes>0 UND runsCap>1, läuft der
 * Reminder mehrfach. Einmalig: runsCap=1, intervalMinutes
 * irrelevant (Job wechselt direkt auf "completed").
 */
export interface ScheduledReminderPayload {
  prompt: string;
  /** Optional: an welche Firma die Erinnerung gekoppelt ist (für
   *  Deep-Link zur Company-Detail-Seite aus der Meldungs-Liste). */
  companyId?: string;
  companyName?: string;
}

export type ScheduledJobPayload =
  | ScheduledMailSendPayload
  | ScheduledReminderPayload;

export interface ScheduledJob {
  id: string;
  kind: ScheduledJobKind;
  /** Menschenlesbare Beschreibung — wird im Cancel-Confirm und in der
   *  Settings-Liste angezeigt. */
  label: string;
  /** v0.1.305 — Union-Payload. Executor narrowt per `kind`-Check
   *  oder Cast. Store persistiert als JSONB, kein Type-Check beim
   *  Lesen. */
  payload: ScheduledJobPayload;
  intervalMinutes: number;
  /** ISO — wann der nächste Run fällt. */
  nextRunAt: string;
  /** ISO — wann der Job automatisch endet. */
  expiresAt: string;
  /** Zähler — wie oft schon ausgeführt. Stoppt bei runsCap. */
  runsCompleted: number;
  runsCap: number;
  status: ScheduledJobStatus;
  /** ISO — wann erstellt. */
  createdAt: string;
  /** Letzter Run-Fehler (null wenn alles ok oder noch nichts gelaufen). */
  lastError: string | null;
  /** Wer hat den Job erstellt (für Audit). */
  source: "agent" | "user";
}

export interface ScheduledJobsSnapshot {
  jobs: ScheduledJob[];
  /** Anzahl aktiver Jobs vs Cap (für UI-Anzeige). */
  activeCount: number;
  cap: number;
}

// ---------------------------------------------------------------------------
// Self-Corrections (v0.1.284) — Feedback-Loop Agent → Entwickler
// ---------------------------------------------------------------------------
//
// Wenn AVA in einer Konversation einen Tool-Error trifft und einen
// Workaround findet (z. B. "create-with-inline-assoc failed → ohne assoc
// + separat assoziieren"), schreibt sie diesen Vorgang via
// `report_self_correction`-Tool in die lokale `self_corrections`-DB.
// Damit haben Entwickler eine Daten-getriebene Quelle, welche Tools/
// Skills strukturell ein Problem haben — statt jeden Bug einzeln im
// Chat-Transcript suchen zu müssen.

export interface SelfCorrectionEvent {
  id: string;
  /** ISO timestamp wann der Workaround gemeldet wurde. */
  timestamp: string;
  /** Konversation in der das passierte (optional). */
  conversationId: string | null;
  /** Welches Tool ursprünglich gefailed hat. */
  attemptedTool: string;
  /** Was genau der Fehler war (1-3 Sätze, vom Agent zusammengefasst). */
  failedReason: string;
  /** Welcher Workaround hat geklappt (1-3 Sätze). */
  workaround: string;
  /** Optional: Vorschlag wo im Code der Fix sitzen sollte. */
  suggestedCodeFix: string | null;
  /** Optional: gekürzte Original-Fehler-Message (max ~400 Zeichen). */
  rawErrorPreview: string | null;
}

export type SelfCorrectionEventInput = Omit<
  SelfCorrectionEvent,
  "id" | "timestamp"
> & {
  conversationId?: string | null;
  suggestedCodeFix?: string | null;
  rawErrorPreview?: string | null;
};

export interface SelfCorrectionListQuery {
  page?: number;
  pageSize?: number;
  /** ISO: nur Events seit diesem Zeitpunkt. */
  since?: string;
  /** Filter nach attemptedTool. */
  attemptedTool?: string;
}

export interface SelfCorrectionListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: SelfCorrectionEvent[];
}

// ---------------------------------------------------------------------------
// Link-Monitoring (LM) — Überwachung beliebiger Website-Links
// ---------------------------------------------------------------------------
//
// AVA öffnet einen vom Nutzer angegebenen Link in einstellbarer Frequenz in
// einem Headless-Browser (menschliches Verhalten simuliert), befolgt pro
// Link hinterlegte Anweisungen, extrahiert strukturierte Beobachtungen und
// vergleicht sie mit dem vorherigen Durchlauf. Bei Änderung → Alert
// (kind:"link-change") + OS-Push + Alarm-Glocke.
//
// Rein LOKAL: Browser + LLM-Extraktion laufen auf der Maschine des Nutzers
// (Compute-Locality-Invariante). Persistenz in lokaler PGlite-DB.

/** Frequenz-Presets für die UI. Intern wird immer `intervalMinutes`
 *  gespeichert; "custom" erlaubt Freitext-Minuten. */
export type LinkMonitorFrequencyPreset =
  | "5min"
  | "15min"
  | "hourly"
  | "daily"
  | "weekly"
  | "custom";

export type LinkMonitorStatus =
  | "active" // läuft gemäß Frequenz
  | "paused" // vom Nutzer pausiert (zählt nicht gegen Active-Cap)
  | "error"; // nach zu vielen Fehlversuchen automatisch angehalten

/** Ausgang eines einzelnen Durchlaufs. */
export type LinkMonitorRunOutcome =
  | "ok" // Durchlauf erfolgreich, Snapshot gespeichert
  | "changed" // erfolgreich UND Änderung erkannt → Alert ausgelöst
  | "timeout" // 3-Min-Deadline gerissen, Teilergebnis aggregiert
  | "error"; // Durchlauf gescheitert

export interface LinkMonitor {
  id: string;
  /** Zu überwachende URL (normalisiert, mit Schema). */
  url: string;
  /** Optionaler Anzeigename; default = Host der URL. */
  label: string;
  /** Freitext-Anweisungen, worauf zu achten ist (z. B. "Gehe die
   *  Pagination durch und achte auf neue Produkte"). Leer = generisch. */
  instructions: string;
  /** Recurrence in Minuten. Geklemmt auf [MIN, MAX]. */
  intervalMinutes: number;
  /** Preset für die UI-Darstellung; "custom" wenn frei gesetzt. */
  frequencyPreset: LinkMonitorFrequencyPreset;
  status: LinkMonitorStatus;
  /** true, wenn Host auf linkedin.com endet → LinkedIn-Session-Cookies
   *  werden beim Öffnen injiziert. Abgeleitet beim Anlegen. */
  isLinkedIn: boolean;
  createdAt: string; // ISO
  /** ISO des letzten abgeschlossenen Durchlaufs; null = noch nie. */
  lastCheckedAt: string | null;
  /** ISO des nächsten geplanten Durchlaufs. */
  nextRunAt: string;
  /** Ausgang + Kurzbeschreibung des letzten Durchlaufs (für die UI). */
  lastOutcome: LinkMonitorRunOutcome | null;
  /** ISO der zuletzt erkannten Änderung; null = noch keine. */
  lastChangedAt: string | null;
  /** Deutsche Ein-Zeilen-Zusammenfassung der letzten Änderung. */
  lastChangeSummary: string | null;
  /** Aufeinanderfolgende Fehlversuche (für Auto-Pause). */
  consecutiveFailures: number;
  /** Quelle des Eintrags (Audit). */
  source: "agent" | "user";
}

/** Ein gespeicherter Durchlauf inkl. Snapshot der Beobachtungen. Dient
 *  als Vergleichsbasis für den nächsten Durchlauf. */
export interface LinkMonitorRun {
  id: string;
  monitorId: string;
  startedAt: string; // ISO
  finishedAt: string; // ISO
  outcome: LinkMonitorRunOutcome;
  /** Schneller Inhalts-Hash (sha256) zur No-Change-Erkennung. */
  contentHash: string;
  /** LLM-extrahierte, strukturierte Beobachtungen (gemäß Anweisung).
   *  Als JSON gespeichert; Form ist absichtlich offen. */
  observations: unknown;
  /** Bei outcome="changed": deutsche Zusammenfassung der Änderung. */
  changeSummary: string | null;
  /** Optionale Fehler-/Timeout-Notiz. */
  note: string | null;
}

/** Snapshot für die Renderer-UI (Liste + Active-Cap-Badge). */
// ---- Telegram-Benachrichtigungskanal (v0.1.412) ----------------------------

/**
 * Nicht-geheime Telegram-Konfiguration. Der Bot-Token liegt NIEMALS hier,
 * sondern verschlüsselt in `userData/telegram/bot-token.enc`.
 */
export interface TelegramConfig {
  /** Kanal aktiv? Erst nach erfolgreichem Test sinnvoll einschaltbar. */
  enabled: boolean;
  /** docs/PLAN_TELEGRAM_SPRACHANTWORT.md — Standard fuer Antworten aus dem
   *  Chat: Text oder Sprachnachricht (OpenAI-Stimme). Je Nachricht per
   *  Anweisung ("gerne per Sprachnachricht") uebersteuerbar. */
  antwortModus?: "text" | "sprache";
  /** Ziel-Chat (privat, Gruppe oder Kanal). `null` = noch nicht ermittelt. */
  chatId: string | null;
  /** Anzeigename des Bots aus `getMe` — reine UI-Information. */
  botUsername: string | null;
  /** Eigener Schwellwert: „Desktop-Push aus, Wichtiges aufs Handy". */
  severityThreshold: AlertSeverity;
  /** Ruhezeiten auch für Telegram beachten (Default: ja). */
  respectQuietHours: boolean;
  /**
   * v0.1.417 — Eingehende Nachrichten verarbeiten (Gegenrichtung).
   * Standard AUS: AVA beantwortet dann Nachrichten aus dem verknüpften
   * Chat wie eine Mail-Anfrage. Nur Nachrichten aus GENAU diesem Chat
   * werden akzeptiert.
   */
  inboundEnabled: boolean;
  /**
   * v0.1.459 — T6: Rückfragen aufs Handy. Wenn an, darf der Agent in
   * Telegram-initiierten Gesprächen Bestätigungs-Rückfragen (askChoice/
   * askText) an GENAU den verknüpften Chat stellen statt hart zu
   * scheitern — der Nutzer sitzt ja am Handy. Standard AUS: dann bleibt
   * das bisherige Fail-Closed-Verhalten (destruktive Aktionen gehen aus
   * Telegram heraus nicht).
   */
  inboundConfirmEnabled: boolean;
  /** Zuletzt verarbeitete Telegram-Update-ID (verhindert Doppelverarbeitung). */
  lastUpdateId: number | null;
}

/** Zustand für die Einstellungs-UI. Enthält NIE den Token. */
export interface TelegramSnapshot {
  config: TelegramConfig;
  /** True, sobald ein Bot-Token hinterlegt ist. */
  hasToken: boolean;
  /** OS-Keychain verfügbar? Ohne ihn lehnen wir das Speichern ab. */
  encryptionAvailable: boolean;
  /** Anzahl noch nicht zugestellter Meldungen in der Outbox. */
  pendingCount: number;
  /** Letzte Zustellung, letzte Unterdrückung mit Grund, letzter Fehler. */
  zustand?: {
    letzteZustellungAt: string | null;
    letzteZustellungText: string | null;
    letzteUnterdrueckung: { at: string; grund: string; headline: string } | null;
    letzterFehler: { at: string; text: string } | null;
  };
}

export interface LinkMonitorSnapshot {
  monitors: LinkMonitor[];
  activeCount: number;
  cap: number;
  /**
   * v0.1.411 — IDs der Monitore, die GERADE einen Durchlauf ausführen
   * (manuell per „Jetzt prüfen" oder planmäßig). Die UI zeigt dafür einen
   * Lauf-Indikator; ohne den wirkte „Jetzt prüfen" wie ein toter Knopf,
   * weil ein Durchlauf bis zu 3 Minuten dauert.
   */
  runningIds: string[];
}

/** Eingabe zum Anlegen/Aktualisieren eines Monitors über IPC/Tool. */
export interface LinkMonitorInput {
  url: string;
  instructions?: string;
  /** Entweder Preset ODER intervalMinutes; intervalMinutes hat Vorrang. */
  frequencyPreset?: LinkMonitorFrequencyPreset;
  intervalMinutes?: number;
  label?: string;
}

/** Max gleichzeitig AKTIVE Überwachungen. Anlegen ist unbegrenzt, aber
 *  nur 5 dürfen gleichzeitig "active" sein. */
export const LINK_MONITOR_ACTIVE_CAP = 5;
/** Minimale Frequenz: alle 5 Minuten. */
export const LINK_MONITOR_MIN_INTERVAL_MINUTES = 5;
/** Maximale Frequenz: wöchentlich (7 Tage). */
export const LINK_MONITOR_MAX_INTERVAL_MINUTES = 7 * 24 * 60;
/** Default ohne Nutzer-Angabe: täglich (24 h). */
export const LINK_MONITOR_DEFAULT_INTERVAL_MINUTES = 24 * 60;
/** Per-Durchlauf-Timeout: 3 Minuten. */
export const LINK_MONITOR_RUN_TIMEOUT_MS = 3 * 60 * 1000;
/** Auto-Pause (status="error") nach so vielen Fehlversuchen in Folge. */
export const LINK_MONITOR_MAX_CONSECUTIVE_FAILURES = 5;

/** Preset → Minuten. "custom" hat hier keinen festen Wert. */
export const LINK_MONITOR_PRESET_MINUTES: Record<
  Exclude<LinkMonitorFrequencyPreset, "custom">,
  number
> = {
  "5min": 5,
  "15min": 15,
  hourly: 60,
  daily: 24 * 60,
  weekly: 7 * 24 * 60,
};

/**
 * Zustand des eigenen Browsers fuer die Hintergrundverarbeitung
 * (Chrome for Testing, main/chrome-for-testing.ts).
 */
export type BrowserStand =
  | { zustand: "aus" }
  | { zustand: "fehlt" }
  | { zustand: "laedt"; fortschritt: number }
  | { zustand: "bereit"; version: string; pfad: string; treiber: string | null }
  | { zustand: "fehler"; meldung: string };

// ---- Relevanz (docs/PLAN_RELEVANZ.md) --------------------------------------

/** Naehe und Gewicht eines Ziels fuer den angemeldeten Nutzer. */
export interface RelevanzWert {
  zielArt: "firma" | "person";
  zielId: string;
  /** 1 (kalt) bis 10 (heiss), aus dem eigenen Verhalten. */
  naehe: number;
  /** 1 bis 10, sachliche Passung aus ICP, Firmenstatus, Pipeline. */
  gewicht: number;
  /** Arbeitsreihenfolge des Heartbeats: 0,6 * naehe + 0,4 * gewicht. */
  rang: number;
  /** Die drei staerksten Treiber — ohne sie ist die Zahl eine Zumutung. */
  begruendung: Array<{ art: string; anteil: number; anzahl: number }>;
  letztesSignal: string | null;
}

/** Organisationsaggregat: welche Firmen gerade Thema sind. Anzahl, keine Namen. */
export interface RelevanzThema {
  verfuegbar: boolean;
  /** Warum nichts kommt: funktion_abgeschaltet | aggregat_abgeschaltet | organisation_zu_klein | nicht_erreichbar */
  grund: string | null;
  firmen: Array<{ companyId: string; anzahl: number; zuletzt: string | null }>;
}

export interface RelevanzStatus {
  an: boolean;
  /** false = die Organisation hat verbindlich gesetzt, kein Schalter. */
  selbstbestimmt: boolean;
}

// ---- Buying Center (docs/PLAN_BUYING_CENTER.md, BC3) -----------------------

export interface BcInteraktion {
  art: "notiz" | "anruf" | "email" | "termin";
  zeitpunkt: string | null;
  titel: string | null;
}
export interface BcMitgliedInteraktionen {
  mitgliedId: string;
  hubspotContactId: string | null;
  anzahl90Tage: number;
  letzte: BcInteraktion[];
  /** 0 / S / R / I aus den Schwellen — null, wenn die Person im CRM fehlt. */
  kontaktVorschlag: "0" | "S" | "R" | "I" | null;
}
/** Protokollzeile eines Hintergrundlaufs am Buying Center. */
export interface BcLauf {
  id: string;
  /** entwurf | crm-abgleich | website-abgleich | nachfrage | watchlist | verknuepfung | status | freigabe */
  art: string;
  ergebnis: string;
  details: Record<string, unknown> | null;
  zeitpunkt: string;
}
export interface BcInteraktionenErgebnis {
  verfuegbar: boolean;
  /** keine_crm_verknuepfung | hubspot_nicht_verbunden */
  grund?: string;
  mitglieder: BcMitgliedInteraktionen[];
  /** Das Muster "immer dieselben zwei" als Klartext, sonst null. */
  gespraechsmuster: string | null;
}

// ---- Umzug zwischen AVA-Instanzen (docs/PLAN_AVA_CLOUD.md §13.3) -------------

export type UmzugPhase = "bereit" | "wartet" | "sendet" | "empfaengt" | "fertig" | "fehler";

export interface UmzugStand {
  phase: UmzugPhase;
  rolle: "quelle" | "ziel" | null;
  gegenueber: string | null;
  umzugId: string | null;
  teile: number;
  bytes: number;
  meldung: string | null;
  seit: string | null;
}

import { contextBridge, ipcRenderer } from "electron";
import type { MailEntwurfEinstellungen, MailEntwurfPostfachEingabe } from "../shared/mail-entwurf";
import type {
  LinkedInLead,
  LinkedInLeadPost,
  AgentChoiceAnswer,
  RelevanzWert,
  RelevanzThema,
  RelevanzStatus,
  BcInteraktionenErgebnis,
  AgentMessage,
  AgentPendingPrompt,
  AgentSendInput,
  AgentSendResult,
  AgentStatus,
  AgentStreamFrame,
  ConversationSearchHit,
  Alert,
  AlertPrefs,
  AlertTickInfo,
  ApiKeyValidation,
  FreshnessPrefs,
  FreshnessTickInfo,
  UserProfile,
  Watch,
  MailAccount,
  MailAllowlistEntry,
  MailCredentialsPayload,
  MailMessage,
  MailSnapshot,
  ScheduledJob,
  SelfCorrectionListQuery,
  SelfCorrectionListResponse,
  VoiceModelDownloadProgress,
  VoiceStatus,
  AuthStatus,
  AppConfig,
  HostedProviderKind,
  LlmProviderKind,
  NotificationPermissionStatus,
  OllamaPullProgress,
  OllamaStatus,
  PostgresStatus,
  ProducerLogEvent,
  StorageOverview,
  StorageCategoryKey,
  StorageDeleteResult,
  StorageCleanupResult,
  ProducerLogLine,
  ProducerScreenshotEntry,
  ProducerStatus,
  ExternalServiceStatus,
  ExternalServicesStatus,
  CrmProviderKind,
  CrmProviderStatus,
  LinkedInAuthStatus,
  LinkedInFeedCounts,
  LinkedInLoginResult,
  LinkedInImageAnalysisStatus,
  LinkedInLinkedSignal,
  LinkedInLinkerStatus,
  LinkedInSignalFeedbackInput,
  LinkedInCalibrationStatus,
  LinkedInRecentPost,
  LinkedInRunListEntry,
  LinkedInScanResult,
  LinkedInScanStatus,
  LinkedInSettings,
  LinkedInSignalDetail,
  LinkedInSignalListFilter,
  LinkedInSignalListRow,
  LinkedInSignalStatus,
  UpdateDiagnostics,
  UpdateStatus,
  ProviderCatalogEntry,
  ProviderConfig,
  ProviderConfigBundle,
  SkillBody,
  SkillDeleteResult,
  SkillExportAllResult,
  SkillExportResult,
  SkillImportCommit,
  SkillImportCommitResult,
  SkillImportResult,
  SkillRow,
  SkillSavePayload,
  SkillSaveResult,
  LinkMonitor,
  LinkMonitorInput,
  LinkMonitorSnapshot,
  AccountsSnapshot,
  OrgPolicy,
  SpracheStand,
  SpracheEinstellungen,
  SpracheSitzung,
  SpracheErgebnis,
  AgentMessageImage,
  SpracheFortschritt,
} from "../shared/types";
export type {
  AgentChoiceAnswer,
  AgentChoiceOption,
  AgentMessage,
  AgentPendingPrompt,
  AgentSendInput,
  AgentSendResult,
  AgentStatus,
  AgentStreamFrame,
  ConversationSearchHit,
  Alert,
  AlertCandidateDecision,
  AlertDecisionOutcome,
  AlertKind,
  AlertPrefs,
  AlertSeverity,
  AlertTickInfo,
  ApiKeyValidation,
  FreshnessCadenceDays,
  FreshnessPrefs,
  FreshnessStage,
  FreshnessTickInfo,
  StalenessRow,
  UserProfile,
  UserProfileTone,
  Watch,
  WatchCadence,
  WatchHit,
  WatchTrigger,
  VoiceModelDownloadProgress,
  VoiceModelInfo,
  VoiceState,
  VoiceStatus,
  AppConfig,
  AuthStatus,
  HostedProviderKind,
  LlmProviderKind,
  NotificationPermissionStatus,
  OllamaPullProgress,
  OllamaStatus,
  PostgresStatus,
  ProducerLogEvent,
  StorageOverview,
  StorageCategoryKey,
  StorageDeleteResult,
  StorageCleanupResult,
  ProducerLogLine,
  ProducerScreenshotEntry,
  ProducerStatus,
  ExternalServiceStatus,
  ExternalServicesStatus,
  CrmProviderKind,
  CrmProviderStatus,
  LinkedInAuthStatus,
  LinkedInFeedCounts,
  LinkedInFingerprint,
  LinkedInLoginResult,
  LinkedInRecentPost,
  LinkedInScanOutcome,
  LinkedInScanResult,
  LinkedInImageAnalysisStatus,
  LinkedInLinkedSignal,
  LinkedInLinkerStatus,
  LinkedInScanStatus,
  LinkedInSessionMeta,
  LinkedInSettings,
  LinkedInSignalDetail,
  LinkedInSignalListFilter,
  LinkedInSignalListRow,
  LinkedInSignalStatus,
  UpdateDiagnostics,
  UpdateStatus,
  ProviderCatalogEntry,
  ProviderConfig,
  ProviderConfigBundle,
  ProviderStatusSnapshot,
  QuietHoursConfig,
  SkillB2bScope,
  SkillBody,
  SkillDeleteResult,
  SkillExportAllResult,
  SkillExportResult,
  SkillImportAction,
  SkillImportCommit,
  SkillImportCommitEntry,
  SkillImportCommitResult,
  SkillImportConflict,
  SkillImportResult,
  SkillImportStagedEntry,
  SkillLanguage,
  SkillRow,
  SkillSavePayload,
  SkillSaveResult,
  SkillScope,
} from "../shared/types";

// Preload bridge.
//
// Runs in an isolated context with access to a small slice of Node API
// (just `electron`'s ipcRenderer). Anything we expose on `window.api` is
// the only thing the renderer can call into the main process — we keep
// the surface tiny on purpose.
//
// Channels match `ipcMain.handle(...)` calls in main/index.ts. Adding a
// capability means adding the channel name in both places.

// I1 ICP-Assistent — DTO fuer das Fragenkatalog-Formular (Spiegel von
// main/agent/icp-store.ts IcpProfile + gesetzt-Flag).
export interface IcpDto {
  beschreibung: string;
  angebot: string;
  nutzen: string;
  branchen: string[];
  orte: string[];
  radiusKm: number;
  groesse: string;
  /** Nur diese Rechtsformen; leer = alle. */
  rechtsformen: import("../shared/rechtsform").Rechtsform[];
  merkmale: string[];
  ausschluesse: string;
  kundenBeispiele: Array<{ domain: string; name?: string; ort?: string }>;
  quelle: "assistent" | "manuell" | "chat" | "dokument" | null;
  updatedAt: string | null;
  gesetzt: boolean;
  /** Der Radar kann suchen: mindestens ein Kriterium, und es ist bekannt, wo. */
  vollstaendig: boolean;
  fehlend: string[];
  /** Orte der Suche: die aus dem Profil, sonst der eigene Firmensitz. */
  suchOrte: string[];
}

const api = {
  getConfig: (): Promise<AppConfig> => ipcRenderer.invoke("app:getConfig"),

  /** v0.1.386 — Plattform-Kennung für die integrierte Titelleiste. Der
   *  Renderer setzt daraus `data-platform` auf <html>, damit CSS die
   *  Ampel-Buttons (macOS, links) bzw. das Overlay (Windows, rechts)
   *  freihält. In sandboxed-preload ist `process.platform` verfügbar. */
  platform: process.platform as NodeJS.Platform,

  /** v0.1.386 — Windows: Farben der Fensterleisten-Buttons bei
   *  Theme-Wechsel nachziehen. Auf macOS ein No-op im Main-Process. */
  setTitleBarOverlay: (theme: "light" | "dark"): Promise<void> =>
    ipcRenderer.invoke("window:setTitleBarOverlay", theme),

  /** v0.1.327 — Health-Heartbeat fuer den Wake-Recovery-Pfad.
   *  Renderer ruft das nach `power:resumed`; bleibt der Promise
   *  haengen, ist der Main-Process wedged → window.location.reload().
   */
  ping: (): Promise<{ pong: boolean; at: number }> =>
    ipcRenderer.invoke("app:ping"),

  /** v0.1.395 — Lokaler Verarbeitungs-Schalter (Play/Pause). Pausiert die
   *  lokalen Producer + sperrt Import-/Retry-Tools des Agenten. */
  processing: {
    getStatus: (): Promise<{ paused: boolean }> =>
      ipcRenderer.invoke("processing:getStatus"),
    setPaused: (paused: boolean): Promise<{ paused: boolean }> =>
      ipcRenderer.invoke("processing:setPaused", paused),
    onChanged: (handler: (p: { paused: boolean }) => void): (() => void) => {
      const wrapped = (_e: unknown, payload: { paused: boolean }): void =>
        handler(payload);
      ipcRenderer.on("processing-control:changed", wrapped);
      return () => ipcRenderer.off("processing-control:changed", wrapped);
    },
  },

  /** v0.1.327 — Subscribe zum `power:resumed`-Frame vom Main-Process.
   *  Returnt eine unsubscribe-Funktion. v0.1.335: handler bekommt
   *  jetzt die wake-nonce uebergeben — der Renderer MUSS sie via
   *  acknowledgeWake() zurueckmelden, sonst force-reloaded Main den
   *  Window nach 6 Sekunden. */
  onPowerResumed: (
    handler: (payload: { nonce: string }) => void,
  ): (() => void) => {
    const wrapped = (
      _e: Electron.IpcRendererEvent,
      payload: { nonce: string } | undefined,
    ): void => handler(payload ?? { nonce: "legacy" });
    ipcRenderer.on("power:resumed", wrapped);
    return () => ipcRenderer.off("power:resumed", wrapped);
  },
  /** Beenden-Anzeige: Main kuendigt das Beenden an, der Renderer zeigt das Overlay. */
  onWirdBeendet: (handler: (info: { neustart: boolean }) => void): (() => void) => {
    const wrapped = (_e: unknown, info?: { neustart?: boolean }): void => handler({ neustart: info?.neustart === true });
    ipcRenderer.on("app:wird-beendet", wrapped);
    return () => ipcRenderer.off("app:wird-beendet", wrapped);
  },
  /** v0.1.335 — Renderer-Ack zurueck an Main: "ich lebe und habe das
   *  Resume-Event verarbeitet". Ohne diesen Aufruf force-reloaded
   *  Main den Window nach 6 Sekunden. */
  acknowledgeWake: (nonce: string): Promise<void> =>
    ipcRenderer.invoke("power:ack", { nonce }),

  // Auth.
  auth: {
    getStatus: (): Promise<AuthStatus> => ipcRenderer.invoke("auth:getStatus"),
    /** Returns a fresh-enough access token, or null if signed out. */
    getAccessToken: (): Promise<string | null> =>
      ipcRenderer.invoke("auth:getAccessToken"),
    signIn: (): Promise<void> => ipcRenderer.invoke("auth:signIn"),
    signOut: (): Promise<void> => ipcRenderer.invoke("auth:signOut"),
    /**
     * In-App-Registration. Submit a validated sign-up payload; the
     * main process talks to the gateway, which creates the user in
     * Keycloak and immediately exchanges the password for tokens.
     * Returns `{ ok: true }` on success — at that point the existing
     * `onStatusChanged` listener has already fired with signedIn=true,
     * so the renderer can just route to the main view.
     *
     * Returns `{ ok: false, code, message }` on any failure. Codes:
     *   - email_taken          → highlight email field
     *   - weak_password        → highlight password field
     *   - invalid_input        → generic form error
     *   - rate_limited         → "zu viele Versuche, später erneut"
     *   - registration_disabled→ operator-side config missing
     *   - keycloak_error       → upstream IdP error
     *   - network_error        → no connection
     *   - server_error         → unknown
     * The `message` field is German and safe to render verbatim.
     */
    register: (input: {
      firstName: string;
      lastName: string;
      email: string;
      password: string;
      acceptTerms: true;
    }): Promise<{ ok: true } | { ok: false; code: string; message: string }> =>
      ipcRenderer.invoke("auth:register", input),
    /** Subscribe to status changes (login / logout / silent refresh). */
    onStatusChanged: (cb: (status: AuthStatus) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: AuthStatus) =>
        cb(status);
      ipcRenderer.on("auth-status:changed", handler);
      return () => ipcRenderer.removeListener("auth-status:changed", handler);
    },
  },

  // Ollama (D7) — bundled local LLM/embedding runtime.
  // Renderer never sees the child process directly; everything is mediated
  // by the supervisor in the main process.
  // v0.1.365 — Speicher-Übersicht + Bereinigung (Settings → Speicher).
  storage: {
    getOverview: (): Promise<StorageOverview> =>
      ipcRenderer.invoke("storage:getOverview"),
    deleteItem: (
      category: StorageCategoryKey,
      id: string,
    ): Promise<StorageDeleteResult> =>
      ipcRenderer.invoke("storage:deleteItem", category, id),
    cleanupOrphans: (): Promise<StorageCleanupResult> =>
      ipcRenderer.invoke("storage:cleanupOrphans"),
    openFolder: (
      path: string,
    ): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke("storage:openFolder", path),
  },

  // v0.1.431 — P3: lokale Screenshot-Ordner einer Firma loeschen.
  screenshots: {
    deleteForCompany: (companyId: string): Promise<{ removed: number }> =>
      ipcRenderer.invoke("screenshots:deleteForCompany", companyId),
  },

  // v0.1.409 — Werksreset (alle lokalen Daten außer LLM-Modelle/Keys).
  // Startet die App neu; die Löschung passiert beim nächsten Boot.
  settings: {
    resetAllExceptModels: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("settings:resetAllExceptModels"),
  },

  // v0.1.424 — Publikations-Analyse-Modus (lazy/eager).

  // Phase 3 Firmen-Discovery — Radar-Kandidaten-Tabelle.
  // (IcpDto: siehe Typ-Definition am Dateiende-Bereich der Discovery-API.)
  discovery: {
    candidates: (): Promise<{
      ok: boolean;
      error?: string;
      candidates?: Array<{
        discoveryId: string;
        name: string;
        ort: string | null;
        plz: string | null;
        website: string;
        kategorie: string | null;
        quelle: string;
        bereitsInAva: boolean;
        profiliert: boolean;
        matchScore: number | null;
        matchBegruendung: string | null;
        ohnePunkte: import("../shared/radar-ziel").OhnePunkte | null;
        ohnePunkteGrund: string | null;
        /** Das Idealkundenprofil verlangt eine Rechtsform, die hier nicht feststeht. */
        rechtsformOffen: boolean;
        /** Wie weit ihre Pruefung ist und, wenn sie nicht ging, warum. */
        rechtsformStand: import("../shared/radar-ziel").RechtsformStand;
        rechtsformGrund: string | null;
        /** Ein Import scheiterte daran, dass sich keine Firma dazu bestimmen liess: der Grund. */
        zuordnungOffen: string | null;
      }>;
      /** Free-Plan: so viele weitere Treffer gibt es, ohne dass sie geliefert werden. */
      gesperrt?: { weitere: number };
      /** Passende (ab 70 Punkten) und alle offenen Firmen, ueber den ganzen Bestand gezaehlt. */
      passende?: number;
      /** Dazu so viele passende, die schon in „Meine Firmen“ stehen. */
      passendeBekannt?: number;
      /** Dazu so viele, die sonst passen, deren verlangte Rechtsform aber nicht feststeht. */
      passendeOhneRechtsform?: number;
      /** Davon mit noch ausstehender Pruefung. */
      passendeFormAusstehend?: number;
      /** Dazu so viele, die passen, sich aber keiner Firma zuordnen liessen. */
      passendeOhneZuordnung?: number;
      gesamtOffen?: number;
      /** Offene Firmen ohne Punkte, gezaehlt nach Grund. */
      ohnePunkte?: Record<import("../shared/radar-ziel").OhnePunkte, number>;
    }> => ipcRenderer.invoke("discovery:candidates"),
    /** Alle offenen Firmen fuer die Sammelaktion (PM-2026-0079), auch die ohne Score. */
    auswahl: (): Promise<{ zeilen: import("../shared/radar-auswahl").AuswahlZeile[] } | { error: string }> => ipcRenderer.invoke("discovery:auswahl"),
    decide: (
      decisions: Array<{
        discoveryId: string;
        decision: "imported" | "dismissed";
        reason?: string | null;
      }>,
    ): Promise<
      | {
          entschieden: number;
          importiert: number;
          ignoriert: number;
          transactionId: string | null;
          ohneOrt: string[];
          ohneZuordnung: string[];
          offene: Array<{ discoveryId: string; name: string; grund: string; auswahl: Array<{ companyId: string; name: string; ort: string | null }> }>;
          hinweise: string[];
        }
      | { error: string }
    > => ipcRenderer.invoke("discovery:decide", decisions),
    getIcp: (): Promise<IcpDto> => ipcRenderer.invoke("discovery:getIcp"),
    setIcp: (
      patch: Partial<Omit<IcpDto, "gesetzt" | "vollstaendig" | "fehlend">>,
    ): Promise<IcpDto & { profilErgaenzt?: string[] }> =>
      ipcRenderer.invoke("discovery:setIcp", patch),
    getRadarConfig: (): Promise<import("../shared/radar-ziel").RadarStand | null> => ipcRenderer.invoke("discovery:getRadarConfig"),
    setRadarConfig: (patch: { enabled?: boolean; ziel?: number }): Promise<import("../shared/radar-ziel").RadarStand | null> =>
      ipcRenderer.invoke("discovery:setRadarConfig", patch),
    radarRunNow: (): Promise<{ outcome?: string; error?: string }> =>
      ipcRenderer.invoke("discovery:radarRunNow"),
    // v0.1.636 — Live-Aktivitaet (Indikator + Popup auf der Radar-Seite).
    activity: (): Promise<import("../shared/radar-activity-types").RadarActivityState> => ipcRenderer.invoke("discovery:activity"),
    // 2026-11-12 — Radar-Warteschlange (Importieren/Ignorieren je Zeile, sofort weg).
    warteschlange: (): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> => ipcRenderer.invoke("discovery:warteschlange"),
    warteschlangeHinzufuegen: (kandidaten: import("../shared/radar-warteschlange-types").RadarWarteKandidat[], entscheidung: "imported" | "dismissed"): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> =>
      ipcRenderer.invoke("discovery:warteschlange:hinzufuegen", kandidaten, entscheidung),
    warteschlangeRueckgaengig: (discoveryId: string): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> => ipcRenderer.invoke("discovery:warteschlange:rueckgaengig", discoveryId),
    warteschlangeAlleRueckgaengig: (status: "wartet" | "fehler"): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> => ipcRenderer.invoke("discovery:warteschlange:alleRueckgaengig", status),
    /** Die zuletzt Ignorierten wieder oeffnen, nachdem die Entscheidung gespeichert ist. */
    warteschlangeIgnorierteZurueck: (): Promise<{ zurueckgeholt: number } | { error: string }> => ipcRenderer.invoke("discovery:warteschlange:ignorierteZurueck"),
    warteschlangeErneut: (discoveryId: string, entscheidung?: "imported" | "dismissed"): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> =>
      ipcRenderer.invoke("discovery:warteschlange:erneut", discoveryId, entscheidung),
    warteschlangeWaehlen: (discoveryId: string, wahl: import("../shared/radar-warteschlange-types").RadarWahl): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> =>
      ipcRenderer.invoke("discovery:warteschlange:waehlen", discoveryId, wahl),
    warteschlangeVerwerfen: (discoveryId: string): Promise<import("../shared/radar-warteschlange-types").RadarWarteStand> => ipcRenderer.invoke("discovery:warteschlange:verwerfen", discoveryId),
    onWarteschlange: (cb: (stand: import("../shared/radar-warteschlange-types").RadarWarteStand) => void): (() => void) => {
      const h = (_e: Electron.IpcRendererEvent, stand: import("../shared/radar-warteschlange-types").RadarWarteStand): void => cb(stand);
      ipcRenderer.on("discovery:warteschlange:changed", h);
      return () => {
        ipcRenderer.removeListener("discovery:warteschlange:changed", h);
      };
    },
    onActivity: (cb: (s: import("../shared/radar-activity-types").RadarActivityState) => void): (() => void) => {
      const h = (_e: unknown, s: import("../shared/radar-activity-types").RadarActivityState) => cb(s);
      ipcRenderer.on("discovery:activity:changed", h);
      return () => {
        ipcRenderer.removeListener("discovery:activity:changed", h);
      };
    },
    // I2 ICP-Assistent — URL-Analyse. Ergebnis ist ein ENTWURF fuer den
    // Review-Screen; gespeichert wird erst ueber setIcp.
    icpAnalyze: (args: {
      eigeneUrl: string;
      kundenUrls: string[];
    }): Promise<
      | {
          icp: Partial<Omit<IcpDto, "gesetzt" | "vollstaendig" | "fehlend">>;
          eigene: {
            angebot: string;
            nutzen: string;
            branche: string;
            leistungen: string[];
            standort: string;
          } | null;
          kunden: Array<{
            domain: string;
            name: string;
            branche: string;
            standort: string;
          }>;
          kundenFehlgeschlagen: Array<{ domain: string; grund: string }>;
          radiusBegruendung: string | null;
          hinweise: string[];
        }
      | { error: string }
    > => ipcRenderer.invoke("icpAssistant:analyze", args),
    /** Bestehendes ICP (Dokument/Freitext) in das Formular verdichten — Entwurf, nicht gespeichert. */
    icpAusText: (args: { text: string; quelle: string }): Promise<
      | { icp: Partial<Omit<IcpDto, "gesetzt" | "vollstaendig" | "fehlend">>; fehlend: string[]; hinweise: string[]; zeichen: number; abschnitte: number }
      | { error: string }
    > => ipcRenderer.invoke("icpAssistant:ausText", args),
    onIcpProgress: (
      handler: (p: { step: number; total: number; text: string }) => void,
    ): (() => void) => {
      const wrapped = (
        _e: Electron.IpcRendererEvent,
        p: { step: number; total: number; text: string },
      ): void => handler(p);
      ipcRenderer.on("icpAssistant:progress", wrapped);
      return () => ipcRenderer.removeListener("icpAssistant:progress", wrapped);
    },
  },

  // v0.1.412 — Telegram-Benachrichtigungskanal. Der Bot-Token wird NIE
  // zurückgegeben (nur `hasToken` im Snapshot).
  // W1 — Workflows (docs/PLAN_WORKFLOWS.md).
  workflows: {
    list: (): Promise<import("../shared/workflow-types").WorkflowListEntry[]> => ipcRenderer.invoke("workflows:list"),
    get: (id: string): Promise<import("../shared/workflow-types").WorkflowDefinition | null> => ipcRenderer.invoke("workflows:get", id),
    catalog: (): Promise<import("../shared/workflow-types").WorkflowCatalogEntry[]> => ipcRenderer.invoke("workflows:catalog"),
    approvals: (status?: "open" | "all"): Promise<import("../shared/workflow-types").WorkflowApproval[]> => ipcRenderer.invoke("workflows:approvals", status),
    executions: (id: string, limit?: number): Promise<import("../shared/workflow-types").WorkflowExecution[]> => ipcRenderer.invoke("workflows:executions", id, limit),
    execution: (id: string, executionId: string): Promise<import("../shared/workflow-types").WorkflowExecution | null> => ipcRenderer.invoke("workflows:execution", id, executionId),
    executionsAll: (opts?: { status?: string; workflowId?: string; sinceDays?: number; limit?: number }): Promise<import("../shared/workflow-types").WorkflowExecution[]> => ipcRenderer.invoke("workflows:executionsAll", opts),
    rerun: (id: string, executionId: string): Promise<{ gestartet: boolean; executionId?: string; error?: string }> => ipcRenderer.invoke("workflows:rerun", id, executionId),
    save: (
      input: Partial<import("../shared/workflow-types").WorkflowDefinition> & Pick<import("../shared/workflow-types").WorkflowDefinition, "name" | "nodes" | "connections" | "trigger">,
    ): Promise<{ workflow: import("../shared/workflow-types").WorkflowDefinition; problems: Array<{ node?: string; message: string }> } | { error: string }> =>
      ipcRenderer.invoke("workflows:save", input),
    patch: (id: string, patch: Partial<import("../shared/workflow-types").WorkflowDefinition>): Promise<{ workflow?: import("../shared/workflow-types").WorkflowDefinition | null; error?: string }> =>
      ipcRenderer.invoke("workflows:patch", id, patch),
    delete: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("workflows:delete", id),
    run: (id: string, opts?: { dryRun?: boolean; companyId?: string; companyName?: string; discoveryId?: string; companyQuery?: string; untilNode?: string }): Promise<{ gestartet?: boolean; error?: string }> =>
      ipcRenderer.invoke("workflows:run", id, opts),
    estimate: (id: string): Promise<{ frei: number; kontingent: number; ki: number; extern: number; platzhalter: number; hinweis: string } | null> => ipcRenderer.invoke("workflows:estimate", id),
    runBatch: (id: string, firmen: Array<{ companyId?: string; discoveryId?: string; companyName?: string }>, opts?: { dryRun?: boolean }): Promise<{ gestartet?: number; error?: string }> =>
      ipcRenderer.invoke("workflows:runBatch", id, firmen, opts),
    share: (id: string): Promise<{ workflow?: import("../shared/workflow-types").OrgWorkflowRow; error?: string }> => ipcRenderer.invoke("workflows:share", id),
    templates: (): Promise<Array<{ id: string; name: string; description: string; scope: "company" | "none"; trigger: string; verfuegbar: boolean; fehlendeTools: string[]; requires?: string }>> =>
      ipcRenderer.invoke("workflows:templates"),
    createFromTemplate: (templateId: string): Promise<{ workflow?: import("../shared/workflow-types").WorkflowDefinition; problems?: Array<{ node?: string; message: string }>; angelegt?: string[]; error?: string }> =>
      ipcRenderer.invoke("workflows:createFromTemplate", templateId),
    orgList: (): Promise<{ items?: Array<import("../shared/workflow-types").OrgWorkflowRow & { vonMir: boolean }>; error?: string }> => ipcRenderer.invoke("workflows:orgList"),
    adopt: (orgId: string): Promise<{ workflow?: import("../shared/workflow-types").WorkflowDefinition; problems?: Array<{ node?: string; message: string }>; error?: string }> =>
      ipcRenderer.invoke("workflows:adopt", orgId),
    orgRevoke: (orgId: string): Promise<{ ok?: boolean; error?: string }> => ipcRenderer.invoke("workflows:orgRevoke", orgId),
    exportieren: (id: string): Promise<{ pfad?: string; hinweise?: string[]; abgebrochen?: boolean; error?: string }> => ipcRenderer.invoke("workflows:exportieren", id),
    importPruefen: (text: string): Promise<{ vorschau?: import("../shared/workflow-types").WorkflowImportVorschau; error?: string }> => ipcRenderer.invoke("workflows:importPruefen", text),
    importieren: (text: string): Promise<{ workflow?: import("../shared/workflow-types").WorkflowDefinition; problems?: Array<{ node?: string; message: string }>; angelegt?: string[]; error?: string }> =>
      ipcRenderer.invoke("workflows:importieren", text),
    resolveCompany: (query: string): Promise<{ kandidaten?: Array<{ companyId: string; name: string; ort: string | null }>; error?: string }> =>
      ipcRenderer.invoke("workflows:resolveCompany", query),
    cancel: (executionId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("workflows:cancel", executionId),
    approve: (approvalId: string, approved: boolean, note?: string, immer?: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke("workflows:approve", approvalId, approved, note, immer),
    onProgress: (cb: (frame: import("../shared/workflow-types").WorkflowProgressFrame) => void): (() => void) => {
      const handler = (_e: unknown, frame: import("../shared/workflow-types").WorkflowProgressFrame): void => cb(frame);
      ipcRenderer.on("workflows:progress", handler);
      return () => {
        ipcRenderer.removeListener("workflows:progress", handler);
      };
    },
  },
  telegram: {
    snapshot: (): Promise<import("../shared/types").TelegramSnapshot> =>
      ipcRenderer.invoke("telegram:snapshot"),
    connect: (
      token: string,
    ): Promise<{ ok: boolean; botUsername?: string; error?: string }> =>
      ipcRenderer.invoke("telegram:connect", token),
    discoverChat: (): Promise<{
      ok: boolean;
      chatId?: string;
      title?: string;
      error?: string;
    }> => ipcRenderer.invoke("telegram:discoverChat"),
    sendTest: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke("telegram:sendTest"),
    setConfig: (
      patch: Partial<import("../shared/types").TelegramConfig>,
    ): Promise<import("../shared/types").TelegramSnapshot> =>
      ipcRenderer.invoke("telegram:setConfig", patch),
    disconnect: (): Promise<import("../shared/types").TelegramSnapshot> =>
      ipcRenderer.invoke("telegram:disconnect"),
    onChanged: (
      cb: (snapshot: import("../shared/types").TelegramSnapshot) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        snapshot: import("../shared/types").TelegramSnapshot,
      ): void => cb(snapshot);
      ipcRenderer.on("telegram:changed", handler);
      return () => {
        ipcRenderer.removeListener("telegram:changed", handler);
      };
    },
  },

  ollama: {
    getStatus: (): Promise<OllamaStatus> =>
      ipcRenderer.invoke("ollama:getStatus"),
    /**
     * Pull a model by tag. Resolves on the final frame; per-frame progress
     * arrives via `onPullProgress`. The same call used by the FirstRunWizard
     * to download missing models.
     */
    pullModel: (modelName: string): Promise<OllamaPullProgress> =>
      ipcRenderer.invoke("ollama:pullModel", modelName),
    /**
     * Phase 8.k10e — delete a model from disk. Used by the Whoami
     * installed-models list to free space. Resolves once Ollama
     * confirmed the deletion AND the supervisor refreshed its
     * installed list, so a subsequent `getStatus` reflects the change.
     */
    deleteModel: (modelName: string): Promise<void> =>
      ipcRenderer.invoke("ollama:deleteModel", modelName),
    /**
     * Phase 8.k10f — stop + start the supervisor. The agent
     * auto-invokes this on a runner crash, but we expose it here so
     * the user has an explicit recovery affordance for the cases
     * where the auto-recover didn't fire (e.g. supervisor wedged
     * before any /api/chat request).
     */
    restart: (): Promise<void> =>
      ipcRenderer.invoke("ollama:restart"),
    onStatusChanged: (cb: (status: OllamaStatus) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: OllamaStatus) =>
        cb(status);
      ipcRenderer.on("ollama-status:changed", handler);
      return () => ipcRenderer.removeListener("ollama-status:changed", handler);
    },
    /** Coalesced ~5Hz progress frames during a pull. */
    onPullProgress: (
      cb: (progress: OllamaPullProgress) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        progress: OllamaPullProgress,
      ) => cb(progress);
      ipcRenderer.on("ollama-pull:progress", handler);
      return () => ipcRenderer.removeListener("ollama-pull:progress", handler);
    },
    /**
     * v0.1.220 — Triggert den Self-Updater für die gebündelte
     * Ollama-Binary. Resolved auf den finalen Status (ready/error).
     * Während des Downloads kommen Progress-Frames über
     * `onUpdaterState`. Bei `ready` startet der Supervisor automatisch
     * mit der neuen Binary neu — kein App-Restart nötig.
     */
    updateBinary: (): Promise<{
      state: "ready" | "error";
      version?: string;
      path?: string;
      message?: string;
    }> => ipcRenderer.invoke("ollama:updateBinary"),
    /** Snapshot des Updater-States (für UI-Mount). */
    getUpdaterState: (): Promise<{
      state: "idle" | "checking" | "downloading" | "installing" | "ready" | "error";
      percent?: number;
      bytesPerSec?: number;
      version?: string;
      path?: string;
      message?: string;
    }> => ipcRenderer.invoke("ollama:getUpdaterState"),
    /** Aktuell installierte Managed-Version, oder null wenn nur die
     *  Bundled-Variante genutzt wird. */
    getManagedVersion: (): Promise<string | null> =>
      ipcRenderer.invoke("ollama:getManagedVersion"),
    /** Welche Ollama-Version AVA als FLOOR (Mindestversion) führt.
     *  Wird verwendet, wenn GitHub nicht erreichbar ist; sonst liefert
     *  `getResolvedTargetVersion` den höheren Wert aus dem Upstream-
     *  Latest-Lookup. */
    getPinnedVersion: (): Promise<string> =>
      ipcRenderer.invoke("ollama:getPinnedVersion"),
    /** v0.1.221 — Welche Version würde das Update gerade installieren?
     *  Liefert `max(floor, upstream-latest)`. Null bei GitHub-Down ohne
     *  Cache. Nur zur UI-Anzeige; Update selbst löst die Version
     *  intern erneut auf. */
    getResolvedTargetVersion: (): Promise<string | null> =>
      ipcRenderer.invoke("ollama:getResolvedTargetVersion"),
    /** v0.1.222 — Welche Ollama-Version läuft gerade?
     *  Frischer GET /api/version-Aufruf gegen den laufenden Server.
     *  Null wenn der Supervisor nicht ready ist. */
    getInstalledVersion: (): Promise<string | null> =>
      ipcRenderer.invoke("ollama:getInstalledVersion"),
    /** Updater-Status live mitlesen (Download-Progress, Errors). */
    onUpdaterState: (
      cb: (s: {
        state:
          | "idle"
          | "checking"
          | "downloading"
          | "installing"
          | "ready"
          | "error";
        percent?: number;
        bytesPerSec?: number;
        version?: string;
        path?: string;
        message?: string;
      }) => void,
    ): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, s: unknown) =>
        cb(s as Parameters<typeof cb>[0]);
      ipcRenderer.on("ollama-updater:state", handler);
      return () =>
        ipcRenderer.removeListener("ollama-updater:state", handler);
    },
  },

  // Postgres (Phase 8.v1.0) — bundled local DB substrate. Same shape
  // as `ollama` but read-only at this stage; the renderer uses it
  // exclusively for the Settings status row. Producer subprocesses
  // (8.v1.2+) will get their connection strings from the main process
  // directly, not via the renderer.
  postgres: {
    getStatus: (): Promise<PostgresStatus> =>
      ipcRenderer.invoke("postgres:getStatus"),
    onStatusChanged: (cb: (status: PostgresStatus) => void): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        status: PostgresStatus,
      ) => cb(status);
      ipcRenderer.on("postgres-status:changed", handler);
      return () =>
        ipcRenderer.removeListener("postgres-status:changed", handler);
    },
  },

  // Auto-updater (Phase 8.u4). Renderer drives `check`/`download`/
  // `install` from the Settings panel; status pushes via the
  // `updater-status:changed` channel.
  /** Staging (docs/PLAN_STAGING.md ST5): Kanal des Kontos für den Hinweis in der Kopfzeile. */
  kanal: {
    get: (): Promise<{ kanal: "prod" | "staging"; testZahlung: boolean; version: { prod: string | null; staging: string | null } } | null> =>
      ipcRenderer.invoke("kanal:get"),
    onChanged: (cb: (k: { kanal: "prod" | "staging"; testZahlung: boolean; version: { prod: string | null; staging: string | null } }) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, k: Parameters<typeof cb>[0]) => cb(k);
      ipcRenderer.on("kanal:changed", handler);
      return () => ipcRenderer.removeListener("kanal:changed", handler);
    },
  },
  updater: {
    getStatus: (): Promise<UpdateStatus> =>
      ipcRenderer.invoke("updater:getStatus"),
    check: (): Promise<void> => ipcRenderer.invoke("updater:check"),
    download: (): Promise<void> => ipcRenderer.invoke("updater:download"),
    install: (): Promise<void> => ipcRenderer.invoke("updater:install"),
    /**
     * v0.1.155 — Settings-panel diagnostic. Returns the platform's
     * OTA log file paths (Squirrel + electron-updater) so the user can
     * attach them when reporting a silent install failure.
     */
    getDiagnostics: (): Promise<UpdateDiagnostics> =>
      ipcRenderer.invoke("updater:getDiagnostics"),
    /**
     * v0.1.155 — Acknowledge the "previous install attempt didn't
     * apply" banner. Clears the in-memory flag; the on-disk
     * pending-install marker is left alone so a subsequent
     * getDiagnostics() still reports the attempted version.
     */
    dismissSilentFailure: (): Promise<void> =>
      ipcRenderer.invoke("updater:dismissSilentFailure"),
    onStatusChanged: (cb: (status: UpdateStatus) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: UpdateStatus) =>
        cb(status);
      ipcRenderer.on("updater-status:changed", handler);
      return () =>
        ipcRenderer.removeListener("updater-status:changed", handler);
    },
  },

  // Local producer subprocesses (Phase 8.v1.1). The renderer reads
  // the full list once on mount via `list()` and updates entries
  // individually as `onStatusChanged` fires per-producer diffs.
  producers: {
    list: (): Promise<ProducerStatus[]> =>
      ipcRenderer.invoke("producers:list"),
    onStatusChanged: (cb: (status: ProducerStatus) => void): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        status: ProducerStatus,
      ) => cb(status);
      ipcRenderer.on("producer-status:changed", handler);
      return () =>
        ipcRenderer.removeListener("producer-status:changed", handler);
    },
    /** Producer log streaming (v0.1.50). The Logs tab in the matrix
     *  drill-down panel calls `tail` once on mount for backfill, then
     *  subscribes via `onLine` for the live tail. Ring buffer in the
     *  main process caps memory at ~5000 lines per producer. */
    logs: {
      tail: (
        producer: string,
        limit?: number,
      ): Promise<ProducerLogLine[]> =>
        ipcRenderer.invoke("producers:logs:tail", { producer, limit }),
      /** v0.1.432 — P4: Log eines konkreten Runs (tx:companyId). */
      tailForRun: (
        producer: string,
        runId: string,
        limit?: number,
      ): Promise<import("../shared/types").ProducerLogLine[]> =>
        ipcRenderer.invoke("producers:logs:tailForRun", {
          producer,
          runId,
          limit,
        }),
      onLine: (
        cb: (event: ProducerLogEvent) => void,
      ): (() => void) => {
        const handler = (
          _e: Electron.IpcRendererEvent,
          event: ProducerLogEvent,
        ) => cb(event);
        ipcRenderer.on("producer-log:line", handler);
        return () => ipcRenderer.removeListener("producer-log:line", handler);
      },
    },
    /** Selenium screenshots (v0.1.50). Producer drops PNGs to disk via
     *  AVA_SCREENSHOT_DIR; the renderer lists them by (producer, runId)
     *  where runId = `${transactionId}:${companyId}`. Image bytes are
     *  served via the custom `ava-screenshot://` protocol so the
     *  renderer can use a normal <img src> instead of base64 IPC. */
    screenshots: {
      list: (
        producer: string,
        runId: string,
      ): Promise<ProducerScreenshotEntry[]> =>
        ipcRenderer.invoke("producers:screenshots:list", { producer, runId }),
      urlFor: (
        producer: string,
        runId: string,
        filename: string,
      ): string =>
        `ava-screenshot://${encodeURIComponent(producer)}/${encodeURIComponent(runId)}/${encodeURIComponent(filename)}`,
    },
  },

  /** v0.1.52 — external upstream reachability (today: only
   *  unternehmensregister.de). Renderer reads on mount + subscribes
   *  to push events for transitions. Drives the under-topbar banner
   *  when the site is unreachable. */
  externalService: {
    getStatus: (): Promise<ExternalServicesStatus> =>
      ipcRenderer.invoke("external-service:getStatus"),
    probeNow: (): Promise<ExternalServicesStatus> =>
      ipcRenderer.invoke("external-service:probeNow"),
    onStatusChanged: (
      cb: (status: ExternalServicesStatus) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        status: ExternalServicesStatus,
      ) => cb(status);
      ipcRenderer.on("external-service-status:changed", handler);
      return () =>
        ipcRenderer.removeListener("external-service-status:changed", handler);
    },
  },

  /** v0.1.54 — CRM connections (Salesforce / HubSpot / Dynamics).
   *  Tokens never cross this boundary; only metadata + status. The
   *  Settings panel surfaces a card per provider; the chat agent
   *  drives the same calls via `connect_crm` / `disconnect_crm`. */
  crm: {
    list: (): Promise<CrmProviderStatus[]> => ipcRenderer.invoke("crm:list"),
    getStatus: (provider: CrmProviderKind): Promise<CrmProviderStatus> =>
      ipcRenderer.invoke("crm:getStatus", provider),
    /** Run the interactive OAuth flow. Resolves with the new status
     *  once tokens are persisted, or rejects on cancel / IdP error. */
    connect: (
      provider: CrmProviderKind,
      opts?: { orgUrl?: string },
    ): Promise<CrmProviderStatus> =>
      ipcRenderer.invoke("crm:connect", { provider, orgUrl: opts?.orgUrl }),
    disconnect: (provider: CrmProviderKind): Promise<CrmProviderStatus> =>
      ipcRenderer.invoke("crm:disconnect", provider),
    /** 2026-11-05 (C1): Close ueber API-Schluessel aus den Einstellungen. */
    connectWithKey: (provider: CrmProviderKind, apiKey: string): Promise<CrmProviderStatus> =>
      ipcRenderer.invoke("crm:connectWithKey", { provider, apiKey }),
    searchCloseLeads: (args: { query: string; limit?: number }): Promise<{ items: Array<{ id: string; name: string | null; domain: string | null; city: string | null }>; error?: string }> =>
      ipcRenderer.invoke("crm:close:searchLeads", args),
    /**
     * v0.1.153 — Build the deep-link URL that opens an external record
     * in the provider's UI. Returns null when the provider isn't
     * connected, or when the stored tokens predate the per-tenant
     * field this URL shape needs (HubSpot portal id, Salesforce
     * instance URL, Dynamics org URL). Caller falls back to a
     * generic provider home page in that case.
     */
    getExternalUrl: (
      provider: CrmProviderKind,
      externalId: string,
    ): Promise<string | null> =>
      ipcRenderer.invoke("crm:getExternalUrl", { provider, externalId }),
    onStatusChanged: (
      cb: (status: CrmProviderStatus) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        status: CrmProviderStatus,
      ) => cb(status);
      ipcRenderer.on("crm-status:changed", handler);
      return () => ipcRenderer.removeListener("crm-status:changed", handler);
    },

    /** C4 — pass-through to /v1/companies/:id/crm. Returned shape:
     *  `{ links: Array<{ crmType, crmExternalId, crmDisplayName, ... }> }`. */
    listLinks: (companyId: string): Promise<unknown> =>
      ipcRenderer.invoke("crm:list:links", { companyId }),
    /** C4 — pass-through to /v1/companies/:id/crm/details. Returned shape:
     *  `{ details: Array<{ crmType, fetchedAt, notConfigured?, contacts?, deals?, ... }> }`. */
    fetchDetails: (
      companyId: string,
      opts?: { refresh?: boolean },
    ): Promise<unknown> =>
      ipcRenderer.invoke("crm:details:fetch", {
        companyId,
        refresh: opts?.refresh ?? false,
      }),
    /** C4 — run a HubSpot live enrichment fetch on this device and push
     *  the resulting payload to the gateway cache. Caller passes the
     *  AVA companyId + the CRM-side external id (HubSpot company id). */
    enrich: (
      args: { companyId: string; crmExternalId: string; crmType?: CrmProviderKind },
    ): Promise<{ ok: true; fetchedAt: string } | { ok: false; error: string }> =>
      ipcRenderer.invoke("crm:enrich:run", args),
    /** C4 — HubSpot company search for the manual-link picker dialog. */
    searchHubspotCompanies: (args: {
      query: string;
      limit?: number;
    }): Promise<{
      items: Array<{
        id: string;
        name: string | null;
        domain: string | null;
        city: string | null;
      }>;
      error?: string;
    }> => ipcRenderer.invoke("crm:hubspot:searchCompanies", args),
    /** C4 — create or replace a manual CompanyCrmLink. */
    linkManually: (args: {
      companyId: string;
      crmType: "HUBSPOT" | "SALESFORCE" | "DYNAMICS" | "CLOSE";
      crmExternalId: string;
      crmDisplayName?: string | null;
    }): Promise<{ ok: true } | { ok: false; error: string }> =>
      ipcRenderer.invoke("crm:linkManually", args),
  },

  // Weitere Dienste (docs/PLAN_CLOSE_MCP.md C2): Dienste mit eigener Werkzeugschnittstelle.
  mcpDienste: {
    liste: (): Promise<import("../shared/types").McpDienstAnzeige[]> => ipcRenderer.invoke("mcp-dienste:liste"),
    hinzufuegen: (args: { name: string; url: string; art?: "mcp" | "a2a"; zugang: import("../shared/dienst-vorlagen").DienstZugangArt; zugangscode?: string; kopfzeilen?: Record<string, string>; benutzer?: string; passwort?: string; clientId?: string; clientSecret?: string; tokenAdresse?: string; scope?: string; ersetzt?: string }): Promise<import("../shared/types").McpDienstAnzeige> =>
      ipcRenderer.invoke("mcp-dienste:hinzufuegen", args),
    pruefen: (id: string): Promise<import("../shared/types").McpDienstAnzeige> => ipcRenderer.invoke("mcp-dienste:pruefen", id),
    entfernen: (id: string): Promise<void> => ipcRenderer.invoke("mcp-dienste:entfernen", id),
    onChanged: (cb: (liste: import("../shared/types").McpDienstAnzeige[]) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, liste: import("../shared/types").McpDienstAnzeige[]) => cb(liste);
      ipcRenderer.on("mcp-dienste:changed", handler);
      return () => ipcRenderer.removeListener("mcp-dienste:changed", handler);
    },
  },

  // Agent (Phase 8). Renderer initiates a turn with `send`, then watches
  // `onStream` for token / tool-call / tool-result / done / error frames.
  // Status changes (Ollama up, model picked, in-flight) push via
  // `onStatusChanged`, mirroring the auth/ollama channels above.
  // Hintergrundaufgaben (docs/PLAN_HINTERGRUNDAUFGABEN.md).
  aufgaben: {
    liste: (conversationId?: string): Promise<unknown[]> => ipcRenderer.invoke("aufgaben:liste", conversationId),
    abbrechen: (id: string): Promise<boolean> => ipcRenderer.invoke("aufgaben:abbrechen", id),
    onAenderung: (cb: (liste: unknown[]) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, liste: unknown[]) => cb(liste);
      ipcRenderer.on("aufgaben:aenderung", handler);
      return () => ipcRenderer.removeListener("aufgaben:aenderung", handler);
    },
  },
  agent: {
    getStatus: (): Promise<AgentStatus> =>
      ipcRenderer.invoke("agent:getStatus"),
    /** v0.1.468 — globaler Autonomie-Modus (Schalter am Eingabefeld). */
    getAutonomyMode: (): Promise<"manual" | "additive" | "mutating"> =>
      ipcRenderer.invoke("agent:getAutonomyMode"),
    setAutonomyMode: (
      mode: "manual" | "additive" | "mutating",
    ): Promise<"manual" | "additive" | "mutating"> =>
      ipcRenderer.invoke("agent:setAutonomyMode", mode),
    send: (input: AgentSendInput): Promise<AgentSendResult> =>
      ipcRenderer.invoke("agent:send", input),
    abort: (requestId?: string): Promise<void> =>
      ipcRenderer.invoke("agent:abort", requestId),
    /** Resolves an open `choice-request` frame. */
    answerChoice: (answer: AgentChoiceAnswer): Promise<void> =>
      ipcRenderer.invoke("agent:answerChoice", answer),
    onStatusChanged: (cb: (status: AgentStatus) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: AgentStatus) =>
        cb(status);
      ipcRenderer.on("agent-status:changed", handler);
      return () =>
        ipcRenderer.removeListener("agent-status:changed", handler);
    },
    onStream: (cb: (frame: AgentStreamFrame) => void): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        frame: AgentStreamFrame,
      ) => cb(frame);
      ipcRenderer.on("agent:stream", handler);
      return () => ipcRenderer.removeListener("agent:stream", handler);
    },

    // Provider switch (Phase 8.j). Same surface as the in-chat
    // settings_* tools, exposed for the Settings → Agent panel (8.g).
    getProviderConfig: (): Promise<ProviderConfigBundle> =>
      ipcRenderer.invoke("agent:getProviderConfig"),
    /**
     * Option D — BYO-key passthrough. Used by `gatewayUpload` to
     * attach the user's active LLM (provider, key, model) on the
     * dispatch HTTP headers. Returns null when no provider is
     * configured, the active provider is keyless (Ollama), or the
     * key blob can't be decrypted.
     */
    getActiveUserLlm: (): Promise<{
      provider: string;
      key: string;
      model?: string;
    } | null> => ipcRenderer.invoke("agent:getActiveUserLlm"),
    /**
     * Phase 8.k2 — catalog of pickable models. Always LLM-role +
     * tool-capable; embeddings are intentionally hidden (vector
     * compatibility lock-in across users).
     */
    listModels: (): Promise<ProviderCatalogEntry[]> =>
      ipcRenderer.invoke("agent:listModels"),
    setProvider: (args: {
      kind: LlmProviderKind;
      model?: string;
    }): Promise<ProviderConfig> =>
      ipcRenderer.invoke("agent:setProvider", args),
    setModel: (args: {
      kind: LlmProviderKind;
      model: string;
    }): Promise<ProviderConfig> =>
      ipcRenderer.invoke("agent:setModel", args),
    /** v0.1.422 — Modell fuer die Producer-Hintergrundarbeit ("" = Chat-Modell). */
    setProducerModel: (args: {
      kind: import("../shared/types").LlmProviderKind;
      model: string;
    }): Promise<import("../shared/types").ProviderConfig> =>
      ipcRenderer.invoke("agent:setProducerModel", args),
    setApiKey: (args: {
      kind: HostedProviderKind;
      apiKey: string;
    }): Promise<void> => ipcRenderer.invoke("agent:setApiKey", args),
    /** Azure OpenAI fuer den eigenen OpenAI-Schluessel; null = OpenAI direkt. */
    setAzureConfig: (cfg: import("../shared/azure-openai").AzureOpenAIConfig | null): Promise<import("../shared/azure-openai").AzureOpenAIConfig | null> =>
      ipcRenderer.invoke("agent:setAzureConfig", cfg),
    /** Gespeicherten Schluessel gegen den Azure-Endpunkt pruefen. */
    azurePruefen: (): Promise<{ ok: true } | { ok: false; reason: string }> => ipcRenderer.invoke("agent:azurePruefen"),
    /** O5 — Schluesselquelle je Anbieter: eigener Schluessel/Abo oder Organisation. */
    setKeySource: (args: {
      kind: LlmProviderKind;
      source: "eigen" | "organisation";
    }): Promise<ProviderConfig> => ipcRenderer.invoke("agent:setKeySource", args),
    /**
     * Phase 8.k10b — verify a hosted-provider key against its cheapest
     * auth-checked endpoint without persisting. Used by the FirstRunWizard
     * skip flow ("Test & continue") and reusable by any future Settings
     * surface that wants a "Test key" affordance.
     */
    validateApiKey: (args: {
      kind: HostedProviderKind;
      apiKey: string;
    }): Promise<ApiKeyValidation> =>
      ipcRenderer.invoke("agent:validateApiKey", args),
    clearApiKey: (args: { kind: HostedProviderKind }): Promise<void> =>
      ipcRenderer.invoke("agent:clearApiKey", args),

    // Claude-Abo-OAuth wurde entfernt — keine Anthropic-Subscription-
    // Bridge mehr (set/validate/clear/connect/setAuthMode). Anthropic
    // läuft nur noch per API-Key über validateApiKey/setKey/clearKey.
    clearOpenAISubscriptionToken: (): Promise<{ ok: true }> =>
      ipcRenderer.invoke("agent:clearOpenAISubscriptionToken"),
    /** docs/PLAN_SIGN_IN_WITH_CHATGPT.md — offizieller Flow mit Plan-Nutzung. */
    connectChatgptPlan: (): Promise<
      { ok: true; email: string | null; planScope: boolean } | { ok: false; error: string }
    > => ipcRenderer.invoke("agent:connectChatgptPlan"),
    chatgptPlanStand: (): Promise<import("../shared/types").ChatgptPlanStand> =>
      ipcRenderer.invoke("agent:chatgptPlanStand"),
    ladeChatgptPlanModelle: (): Promise<
      { ok: true; stand: import("../shared/types").ChatgptPlanStand } | { ok: false; error: string }
    > => ipcRenderer.invoke("agent:ladeChatgptPlanModelle"),
    setChatgptPlanModell: (
      modell: string | null,
    ): Promise<{ ok: true; stand: import("../shared/types").ChatgptPlanStand } | { ok: false; error: string }> =>
      ipcRenderer.invoke("agent:setChatgptPlanModell", modell),
    /** docs/PLAN_CHATGPT_ABO_UEBERALL.md: Firmenverarbeitung (Producer) ueber das Abo. */
    setChatgptPlanProducer: (an: boolean): Promise<{ ok: true; stand: import("../shared/types").ChatgptPlanStand }> =>
      ipcRenderer.invoke("agent:setChatgptPlanProducer", an),

    // Memory (Phase 8.d). The probe is the FirstRunWizard's signal that
    // transcripts will (or won't) survive a restart; `listConversations`
    // backs the Chat session dropdown (8.k10h).
    getMemoryProbe: (): Promise<{
      writable: boolean;
      reason?: string;
      path: string;
    }> => ipcRenderer.invoke("agent:getMemoryProbe"),
    listConversations: (): Promise<
      Array<{
        conversationId: string;
        modifiedAt: number;
        sizeBytes: number;
        label: string;
      }>
    > => ipcRenderer.invoke("agent:listConversations"),
    /**
     * Phase 8.k10h — load a transcript by id so the renderer can
     * replay it. Returns [] on unknown id / parse failure.
     */
    loadConversation: (conversationId: string): Promise<AgentMessage[]> =>
      ipcRenderer.invoke("agent:loadConversation", conversationId),
    /**
     * v0.1.151 — still-open choice/text prompts for a conversation,
     * surfaced so the renderer can re-paint prompt cards after a
     * route remount. Empty array when there's nothing pending.
     */
    getPendingPrompts: (
      conversationId: string,
    ): Promise<AgentPendingPrompt[]> =>
      ipcRenderer.invoke("agent:getPendingPrompts", conversationId),
    /** Phase 8.k10h — hard-delete a conversation file. */
    deleteConversation: (conversationId: string): Promise<boolean> =>
      ipcRenderer.invoke("agent:deleteConversation", conversationId),
    /**
     * v0.1.85 — full-text search across every conversation file.
     * Case-insensitive, whitespace-split AND. User + assistant only.
     * Returns at most `limit` hits, capped to `perChat` per
     * conversation. Sorted by recency.
     */
    searchConversations: (args: {
      query: string;
      limit?: number;
      perChat?: number;
    }): Promise<ConversationSearchHit[]> =>
      ipcRenderer.invoke("agent:searchConversations", args),

    // Attachment staging (Phase 8.e). Renderer parses the spreadsheet
    // client-side for the preview chip, then ships the raw bytes here
    // on send. Main holds them keyed by a UUID; tools (import_excel)
    // read them back via that id. Bytes never enter the LLM context.
    stageAttachment: (input: {
      filename: string;
      bytes: Uint8Array;
      sheets: Array<{ name: string; headers: string[]; totalRows: number }>;
      conversationId?: string;
      seiten?: string[];
    }): Promise<{ id: string; filename: string; sizeBytes: number }> =>
      ipcRenderer.invoke("agent:stageAttachment", input),
    discardAttachment: (id: string): Promise<boolean> =>
      ipcRenderer.invoke("agent:discardAttachment", id),

    // v0.1.301 — PDF-Text-Extract. Renderer schickt die Bytes + den
    // Filename rein, main parsed mit pdf-parse und gibt extrahierten
    // Text + numPages zurück. Verwendet vom Composer beim Drop einer
    // .pdf-Datei.
    extractPdfText: (input: {
      filename: string;
      bytes: Uint8Array;
    }): Promise<{
      text: string;
      numPages: number;
      filename: string;
      truncated: boolean;
      seiten: string[];
    }> => ipcRenderer.invoke("agent:extractPdfText", input),

    // General memory (Phase 8.k10h). Long-term facts the agent can
    // look up via the `recall_memory` tool. The renderer surface here
    // is for a future Settings → Memory pane to let the user audit /
    // delete entries; the agent itself goes through tool calls.
    listGeneralMemory: (): Promise<
      Array<{
        id: string;
        content: string;
        tags?: string[];
        createdAt: number;
      }>
    > => ipcRenderer.invoke("agent:listGeneralMemory"),
    addGeneralMemory: (args: {
      content: string;
      tags?: string[];
    }): Promise<{
      id: string;
      content: string;
      tags?: string[];
      createdAt: number;
    }> => ipcRenderer.invoke("agent:addGeneralMemory", args),
    removeGeneralMemory: (id: string): Promise<boolean> =>
      ipcRenderer.invoke("agent:removeGeneralMemory", id),
  },

  // Heartbeat alerts (Phase 8.f1). The renderer reads + mutates via this
  // surface; main rebroadcasts `alerts-changed` after every successful
  // mutation so every open window can refresh its store without polling.
  // T1 — Account-Spaces (Kontowechsler-UI in T2).
  accounts: {
    list: (): Promise<AccountsSnapshot> => ipcRenderer.invoke("accounts:list"),
    switch: (sub: string): Promise<boolean> => ipcRenderer.invoke("accounts:switch", sub),
    addAnother: (): Promise<boolean> => ipcRenderer.invoke("accounts:addAnother"),
    remove: (sub: string): Promise<{ ok: boolean; grund?: string }> =>
      ipcRenderer.invoke("accounts:remove", sub),
    /** Konto geloescht/deaktiviert: lokalen Space entfernen (aktives Konto → Neustart). */
    nachLoeschungEntfernen: (sub: string): Promise<{ ok: boolean; grund?: string }> =>
      ipcRenderer.invoke("accounts:nachLoeschungEntfernen", sub),
    onRelaunching: (cb: (info: { sub: string }) => void): (() => void) => {
      const h = (_e: unknown, info: { sub: string }) => cb(info);
      ipcRenderer.on("accounts:relaunching", h);
      return () => ipcRenderer.removeListener("accounts:relaunching", h);
    },
  },
  // O2 — Organisationen (Einladungslink, Tenant-Wechsel, Anfragen).
  org: {
    /** Tenant sofort abgleichen; true = Wechsel erkannt, AVA startet neu. */
    checkTenant: (): Promise<boolean> => ipcRenderer.invoke("org:checkTenant"),
    extractJoinToken: (eingabe: string): Promise<string | null> =>
      ipcRenderer.invoke("org:extractJoinToken", eingabe),
    onTenantChanged: (
      cb: (info: { tenantId: string; tenantName: string | null; persoenlich: boolean }) => void,
    ): (() => void) => {
      const h = (_e: unknown, info: { tenantId: string; tenantName: string | null; persoenlich: boolean }) => cb(info);
      ipcRenderer.on("org:tenantChanged", h);
      return () => ipcRenderer.removeListener("org:tenantChanged", h);
    },
    onRequestsChanged: (cb: () => void): (() => void) => {
      const h = () => cb();
      ipcRenderer.on("org:requestsChanged", h);
      return () => ipcRenderer.removeListener("org:requestsChanged", h);
    },
    /** O9 — Freigaben der Organisation (Radar-Firmen, Transaktionen). */
    shares: (kind?: "transaction" | "radar_company"): Promise<import("../shared/types").OrgShareRow[]> =>
      ipcRenderer.invoke("org:shares", kind),
    shareRadar: (discoveryIds: string[], note?: string): Promise<{ geteilt: number; unbekannt: string[] }> =>
      ipcRenderer.invoke("org:shareRadar", discoveryIds, note),
    markShare: (id: string, was: "seen" | "dismiss"): Promise<void> => ipcRenderer.invoke("org:markShare", id, was),
    /** O6 — Limit der Organisation erreicht (429 vom Stellvertreter-Proxy). */
    onQuotaExceeded: (cb: (info: import("../shared/types").OrgQuotaExceeded) => void): (() => void) => {
      const h = (_e: unknown, info: import("../shared/types").OrgQuotaExceeded) => cb(info);
      ipcRenderer.on("org:quotaExceeded", h);
      return () => ipcRenderer.removeListener("org:quotaExceeded", h);
    },
    /** O3 — aktuelle Organisationsvorgaben (persoenlich: alles erlaubt). */
    getPolicy: (): Promise<OrgPolicy> => ipcRenderer.invoke("org:getPolicy"),
    /** Vorgaben sofort vom Gateway holen (nach Aenderung durch einen Admin). */
    refreshPolicy: (): Promise<OrgPolicy> => ipcRenderer.invoke("org:refreshPolicy"),
    onPolicyChanged: (cb: (p: OrgPolicy) => void): (() => void) => {
      const h = (_e: unknown, p: OrgPolicy) => cb(p);
      ipcRenderer.on("org:policyChanged", h);
      return () => ipcRenderer.removeListener("org:policyChanged", h);
    },
  },
  alerts: {
    list: (): Promise<Alert[]> => ipcRenderer.invoke("alerts:list"),
    unreadCount: (): Promise<number> =>
      ipcRenderer.invoke("alerts:unreadCount"),
    markSeen: (id: string): Promise<boolean> =>
      ipcRenderer.invoke("alerts:markSeen", id),
    /** v0.1.523 — alle ungelesenen als gelesen markieren; liefert die Anzahl. */
    markAllSeen: (): Promise<number> => ipcRenderer.invoke("alerts:markAllSeen"),
    dismiss: (id: string): Promise<boolean> =>
      ipcRenderer.invoke("alerts:dismiss", id),
    /**
     * Force a heartbeat tick now (skipping the cadence wait). Resolves
     * with the tick info — useful for a "Jetzt auslösen" button or for
     * tests driving the system without wall-clock waits.
     *
     * Includes a `decisions[]` array so the Settings panel can show
     * the analyst exactly which candidates were weighed and why
     * (LLM rationale, dedup, judge errors).
     */
    triggerNow: (): Promise<AlertTickInfo> =>
      ipcRenderer.invoke("alerts:triggerNow"),
    /**
     * Last 10 heartbeat ticks (newest first), with their per-candidate
     * decisions. Used by Settings → Meldungen to expose the agent's
     * decision history without having to re-trigger.
     */
    recentTicks: (): Promise<AlertTickInfo[]> =>
      ipcRenderer.invoke("alerts:recentTicks"),
    /**
     * v0.1.160 — scheduler snapshot. Lets the Settings panel render
     * "nächster Sweep planmäßig HH:MM" even when the in-memory tick
     * history is empty (fresh app boot before the first sweep).
     */
    heartbeatStatus: (): Promise<{
      running: boolean;
      intervalMs: number;
      nextScheduledAt: string | null;
      lastTickAt: string | null;
      inflight: boolean;
      historyCount: number;
      rueckstand: number;
    }> => ipcRenderer.invoke("alerts:heartbeatStatus"),
    /** Subscribe to mutation events. Caller receives a void payload —
     *  refetch via `list()` / `unreadCount()` to get the current state. */
    onChanged: (cb: () => void): (() => void) => {
      const handler = () => cb();
      ipcRenderer.on("alerts:changed", handler);
      return () => ipcRenderer.removeListener("alerts:changed", handler);
    },

    // Heartbeat / push prefs (Phase 8.f3). The renderer's Settings
    // page reads + patches via this surface; main rebroadcasts
    // `alert-prefs:changed` so every open window's store re-syncs
    // without polling.
    getPrefs: (): Promise<AlertPrefs> =>
      ipcRenderer.invoke("alert-prefs:get"),
    setPrefs: (patch: Partial<AlertPrefs>): Promise<AlertPrefs> =>
      ipcRenderer.invoke("alert-prefs:set", patch),
    onPrefsChanged: (cb: (prefs: AlertPrefs) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, prefs: AlertPrefs) =>
        cb(prefs);
      ipcRenderer.on("alert-prefs:changed", handler);
      return () => ipcRenderer.removeListener("alert-prefs:changed", handler);
    },
    /** Read-only permission gate from the OS (8.f3). The renderer
     *  shows a hint + disables the push toggle when this reports
     *  `available: false`. */
    getNotificationPermission: (): Promise<NotificationPermissionStatus> =>
      ipcRenderer.invoke("notifications:getPermissionStatus"),
    /** Subscribe to the "click on a native notification" event.
     *  The renderer's App.tsx routes to /alerts on every fire. */
    onFocusAlerts: (cb: () => void): (() => void) => {
      const handler = () => cb();
      ipcRenderer.on("notifications:focusAlerts", handler);
      return () =>
        ipcRenderer.removeListener("notifications:focusAlerts", handler);
    },
  },

  // Mail-Entwürfe im Mail-Programm öffnen (docs/PLAN_MAIL_ENTWURF.md). `raw` ist der
  // Inhalt des ```mail-entwurf-Blocks; main prüft ihn selbst.
  mailEntwurf: {
    stand: (hatAnhaenge = false): Promise<{
      ziel: string;
      weg: string;
      programm: string | null;
      postfach: { absender: string; ordner: string | null } | null;
      festeAnhaenge: Array<{ id: string; name: string; immer: boolean }>;
    }> => ipcRenderer.invoke("mail-entwurf:stand", { hatAnhaenge }),
    oeffnen: (input: { raw: string; weg?: string; conversationId?: string }): Promise<{ weg: string; programm: string | null; anhaengeFehlen: boolean; ordner?: string; fehler?: string }> =>
      ipcRenderer.invoke("mail-entwurf:oeffnen", input),
    anhaengeZeigen: (input: { raw: string; conversationId?: string }): Promise<{ ok: true; anzahl: number } | { ok: false; fehler: string }> =>
      ipcRenderer.invoke("mail-entwurf:anhaenge-zeigen", input),
    zielSetzen: (ziel: string): Promise<string> => ipcRenderer.invoke("mail-entwurf:ziel-setzen", ziel),
    einstellungen: (): Promise<MailEntwurfEinstellungen> => ipcRenderer.invoke("mail-entwurf:einstellungen"),
    postfachEinrichten: (einstellung: MailEntwurfPostfachEingabe, passwort: string): Promise<{ ok: true } | { ok: false; fehler: string }> =>
      ipcRenderer.invoke("mail-entwurf:postfach-einrichten", { einstellung, passwort }),
    postfachEntfernen: (): Promise<{ ok: true }> => ipcRenderer.invoke("mail-entwurf:postfach-entfernen"),
    festHinzufuegen: (input: { name: string; mimeType: string; bytes: Uint8Array; immer?: boolean; beschreibung?: string }): Promise<{ ok: true } | { ok: false; fehler: string }> =>
      ipcRenderer.invoke("mail-entwurf:fest-hinzufuegen", input),
    festAendern: (input: { id: string; immer?: boolean; beschreibung?: string | null }): Promise<unknown> => ipcRenderer.invoke("mail-entwurf:fest-aendern", input),
    festEntfernen: (id: string): Promise<boolean> => ipcRenderer.invoke("mail-entwurf:fest-entfernen", id),
  },

  // v0.1.101 — generic shell.openExternal bridge for plain external
  // links (Enterprise contact page, etc.). Constrained to http/https
  // schemes main-side so the renderer can't shell out to arbitrary
  // protocols.
  shell: {
    openExternal: (url: string): Promise<void> =>
      ipcRenderer.invoke("shell:openExternal", url),
    /** Text in die Zwischenablage (Hauptprozess, unabhaengig von Fokus und Berechtigung). */
    copyText: (text: string): Promise<void> => ipcRenderer.invoke("clipboard:writeText", text),
    /**
     * v0.1.155 — reveal a file in Finder/Explorer (selects the file
     * inside its containing directory). Used by the silent-OTA-failure
     * banner so the user can drag the Squirrel log into a bug report.
     */
    showItemInFolder: (path: string): Promise<void> =>
      ipcRenderer.invoke("shell:showItemInFolder", path),
    /**
     * v0.1.155 — open a directory in Finder/Explorer. Same use case as
     * showItemInFolder but for the fallback path when no specific log
     * file exists yet.
     */
    openPath: (path: string): Promise<void> =>
      ipcRenderer.invoke("shell:openPath", path),
  },

  // M3 monetization (v0.1.73) — Stripe Checkout + Customer Portal.
  // The renderer never sees Stripe URLs directly: main calls the
  // gateway with the user's bearer token, gets back a one-shot URL,
  // and shells it out via `shell.openExternal`. Renderer only needs
  // to know "did it open OK" (resolves) or "what error" (rejects with
  // the gateway's `message`).
  billing: {
    openCheckout: (tier: "pro"): Promise<void> =>
      ipcRenderer.invoke("billing:openCheckout", tier),
    openPortal: (): Promise<void> => ipcRenderer.invoke("billing:openPortal"),
    /** Fired by the `ava://billing/success` protocol handler so the
     *  renderer can invalidate the `["usage"]` query and surface the
     *  new tier without polling. */
    onSuccess: (cb: () => void): (() => void) => {
      const handler = () => cb();
      ipcRenderer.on("billing:success", handler);
      return () => ipcRenderer.removeListener("billing:success", handler);
    },
  },

  // Recent-interest signal (Phase 8.r4). Renderer pings on
  // CompanyDetail mounts + chat company-link clicks; the freshness
  // scheduler reads the resulting boost during scoring. Fire-and-
  // forget; the IPC return is `void`.
  interest: {
    record: (companyId: string, art?: "ansicht" | "chatlink"): Promise<void> =>
      ipcRenderer.invoke("interest:record", companyId, art),
  },

  // Relevanz (docs/PLAN_RELEVANZ.md) — Naehe je Firma und Person aus dem
  // eigenen Verhalten. `erfasse` ist absichtlich folgenlos, wenn die
  // Funktion aus ist: Aufrufer muessen das nicht pruefen.
  // Buying Center (docs/PLAN_BUYING_CENTER.md, BC3): Interaktionen aus dem
  // CRM je Person. Laeuft im Hauptprozess, weil die CRM-Anmeldung dort liegt.
  buyingCenter: {
    interaktionen: (buyingCenterId: string): Promise<BcInteraktionenErgebnis> =>
      ipcRenderer.invoke("buyingCenter:interaktionen", buyingCenterId),
  },

  relevanz: {
    erfasse: (
      art: string,
      zielId: string,
      opt?: { firmaId?: string | null; gewicht?: number; alarmArt?: string },
    ): Promise<void> => ipcRenderer.invoke("relevanz:erfasse", art, zielId, opt),
    werte: (
      zielArt: "firma" | "person",
      ids: string[],
    ): Promise<Record<string, RelevanzWert>> =>
      ipcRenderer.invoke("relevanz:werte", zielArt, ids),
    thema: (limit?: number): Promise<RelevanzThema> =>
      ipcRenderer.invoke("relevanz:thema", limit),
    rohsignale: (
      zielArt?: "firma" | "person",
      zielId?: string,
    ): Promise<Array<{ zielArt: string; zielId: string; art: string; punkte: number; zeitpunkt: string }>> =>
      ipcRenderer.invoke("relevanz:rohsignale", zielArt, zielId),
    vergessen: (
      zielArt?: "firma" | "person",
      zielId?: string,
      sperreTage?: number,
    ): Promise<boolean> =>
      ipcRenderer.invoke("relevanz:vergessen", zielArt, zielId, sperreTage),
    status: (): Promise<RelevanzStatus> => ipcRenderer.invoke("relevanz:status"),
    setzeAn: (an: boolean): Promise<RelevanzStatus> =>
      ipcRenderer.invoke("relevanz:setzeAn", an),
  },

  // Standing watches (Phase 8.t2). Read + simple mutations only —
  // creation stays in the chat tool because the propose-and-confirm
  // gate is the whole point. The `onChanged` push is fired by main
  // after every successful mutation so the topbar chip + Settings
  // panel re-sync.
  watches: {
    list: (): Promise<Watch[]> => ipcRenderer.invoke("watches:list"),
    remove: (id: string): Promise<boolean> =>
      ipcRenderer.invoke("watches:remove", id),
    setEnabled: (id: string, enabled: boolean): Promise<boolean> =>
      ipcRenderer.invoke("watches:setEnabled", { id, enabled }),
    create: (args: {
      prompt: string;
      rubric: string;
      cadence: "daily" | "weekly" | "monthly";
      companyIds?: string[];
      topics?: string[];
    }): Promise<{ ok: true; watch: Watch } | { ok: false; error: string }> =>
      ipcRenderer.invoke("watches:create", args),
    onChanged: (cb: (snapshot: Watch[]) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, snapshot: Watch[]) =>
        cb(snapshot);
      ipcRenderer.on("watches:changed", handler);
      return () => ipcRenderer.removeListener("watches:changed", handler);
    },
  },

  // v0.1.257 — Mail (Phase 9.m). Settings → Datenquellen konfiguriert
  // den Account; TriageInbox-Route liest snapshot + abonniert push-Updates.
  mail: {
    snapshot: (): Promise<MailSnapshot> => ipcRenderer.invoke("mail:snapshot"),
    configure: (
      account: MailAccount,
      credentials: MailCredentialsPayload,
    ): Promise<{ ok: true } | { error: string }> =>
      ipcRenderer.invoke("mail:configure", { account, credentials }),
    testConnection: (
      account: MailAccount,
      credentials: MailCredentialsPayload,
    ): Promise<{ imap: boolean; smtp: boolean } | { error: string }> =>
      ipcRenderer.invoke("mail:testConnection", { account, credentials }),
    deleteAccount: (): Promise<{ ok: true }> =>
      ipcRenderer.invoke("mail:deleteAccount"),
    addAllowlistEntry: (
      pattern: string,
      label: string,
    ): Promise<MailAllowlistEntry | { error: string }> =>
      ipcRenderer.invoke("mail:allowlist:add", { pattern, label }),
    removeAllowlistEntry: (id: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("mail:allowlist:remove", id),
    markRead: (messageId: string, read = true): Promise<{ ok: true }> =>
      ipcRenderer.invoke("mail:markRead", { messageId, read }),
    archive: (messageId: string): Promise<{ ok: true; moved: boolean }> =>
      ipcRenderer.invoke("mail:archive", messageId),
    /** v0.1.332 — Liste archivierter Mails für den "Archiviert"-Tab. */
    listArchived: (): Promise<MailMessage[]> =>
      ipcRenderer.invoke("mail:listArchived"),
    getMessage: (messageId: string): Promise<MailMessage | null> =>
      ipcRenderer.invoke("mail:getMessage", messageId),
    onSnapshot: (cb: (snapshot: MailSnapshot) => void): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        snapshot: MailSnapshot,
      ): void => cb(snapshot);
      ipcRenderer.on("mail:snapshot", handler);
      return () => ipcRenderer.removeListener("mail:snapshot", handler);
    },
  },

  // v0.1.267 — Scheduler (Phase S). Wiederkehrende Aktionen, aktuell
  // einziger kind: mail-send. Anlegen erfolgt via Agent-Tool im Chat
  // (mit propose-and-confirm); list/cancel/pause/resume kann der Renderer
  // direkt aufrufen für eine künftige Settings-Sektion.
  selfCorrections: {
    list: (
      query?: SelfCorrectionListQuery,
    ): Promise<SelfCorrectionListResponse> =>
      ipcRenderer.invoke("self-corrections:list", query),
    delete: (id: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("self-corrections:delete", id),
    deleteAll: (): Promise<{ ok: true }> =>
      ipcRenderer.invoke("self-corrections:deleteAll"),
  },

  scheduler: {
    list: (): Promise<ScheduledJob[]> => ipcRenderer.invoke("scheduler:list"),
    cancel: (jobId: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("scheduler:cancel", jobId),
    pause: (jobId: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("scheduler:pause", jobId),
    resume: (jobId: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("scheduler:resume", jobId),
    createMailLoop: (args: {
      label: string;
      to: string[];
      cc?: string[];
      subject: string;
      text: string;
      intervalMinutes: number;
      firstRunImmediately?: boolean;
      expiresInHours?: number;
      runsCap?: number;
    }): Promise<
      | { ok: true; jobId: string; nextRunAt: string; expiresAt: string }
      | { ok: false; error: string }
    > => ipcRenderer.invoke("scheduler:createMailLoop", args),
    onJobsChanged: (cb: (jobs: ScheduledJob[]) => void): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        jobs: ScheduledJob[],
      ): void => cb(jobs);
      ipcRenderer.on("scheduler:jobs-changed", handler);
      return () => ipcRenderer.removeListener("scheduler:jobs-changed", handler);
    },
  },

  // LM — Link-Überwachung. Verwaltung der überwachten Links aus der
  // Settings-UI; Push-Updates via onChanged.
  linkMonitor: {
    list: (): Promise<LinkMonitorSnapshot> =>
      ipcRenderer.invoke("linkMonitor:list"),
    create: (
      input: LinkMonitorInput,
    ): Promise<
      { ok: true; monitor: LinkMonitor } | { ok: false; error: string }
    > => ipcRenderer.invoke("linkMonitor:create", input),
    update: (
      id: string,
      patch: Partial<LinkMonitorInput>,
    ): Promise<{ ok: true } | { ok: false; error: string }> =>
      ipcRenderer.invoke("linkMonitor:update", id, patch),
    remove: (id: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("linkMonitor:remove", id),
    pause: (id: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("linkMonitor:pause", id),
    resume: (
      id: string,
    ): Promise<{ ok: true } | { ok: false; error: string }> =>
      ipcRenderer.invoke("linkMonitor:resume", id),
    /** v0.1.411 — wartet den Durchlauf ab und liefert das echte Ergebnis. */
    runNow: (
      id: string,
    ): Promise<{ ok: boolean; outcome?: string; error?: string }> =>
      ipcRenderer.invoke("linkMonitor:runNow", id),
    onChanged: (
      cb: (snapshot: LinkMonitorSnapshot) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        snapshot: LinkMonitorSnapshot,
      ): void => cb(snapshot);
      ipcRenderer.on("link-monitor:changed", handler);
      return () =>
        ipcRenderer.removeListener("link-monitor:changed", handler);
    },
  },

  // User profile (Phase 8.t1). Settings panel reads via `get` and
  // writes via `set` (direct, no propose-and-confirm — the panel IS
  // the explicit user surface). `clear` wipes back to defaults. The
  // `onChanged` push is fired by main after every successful write so
  // the panel + every other window mirror re-syncs.
  // v0.1.200 — Audit-Trail. Local-first, privacy-first: data lives
  // in an embedded PGlite under userData/pglite/audit/ and never
  // syncs anywhere. The renderer's Verlauf-Tab calls `list` for
  // paginated queries and subscribes to `onInserted` for live-tail.
  audit: {
    list: (
      query: import("../shared/types").AuditListQuery,
    ): Promise<import("../shared/types").AuditListResponse> =>
      ipcRenderer.invoke("audit:list", query),
    purgeAll: (): Promise<{ removed: number }> =>
      ipcRenderer.invoke("audit:purgeAll"),
    onInserted: (
      cb: (event: import("../shared/types").AuditEvent) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        event: import("../shared/types").AuditEvent,
      ) => cb(event);
      ipcRenderer.on("audit:inserted", handler);
      return () => ipcRenderer.removeListener("audit:inserted", handler);
    },
  },

  // v0.1.210 — Token-Verbrauch. Lokal, privat. UI: Settings →
  // Verbrauch. `daily(days)` ist der primäre Datenpfad fürs Diagramm;
  // `list` für Drill-down auf einzelne Calls.
  usage: {
    daily: (
      days: number,
    ): Promise<import("../shared/types").UsageDailyBucket[]> =>
      ipcRenderer.invoke("usage:daily", days),
    list: (
      query: import("../shared/types").UsageListQuery,
    ): Promise<import("../shared/types").UsageListResponse> =>
      ipcRenderer.invoke("usage:list", query),
    purgeAll: (): Promise<{ removed: number }> =>
      ipcRenderer.invoke("usage:purgeAll"),
    // v0.1.405 — Tages-Token-Limit (Chat + Agent).
    getDailyLimit: (): Promise<number | null> =>
      ipcRenderer.invoke("usage:getDailyLimit"),
    setDailyLimit: (limit: number | null): Promise<number | null> =>
      ipcRenderer.invoke("usage:setDailyLimit", limit),
    limitStatus: (): Promise<
      import("../shared/types").DailyTokenLimitStatus
    > => ipcRenderer.invoke("usage:limitStatus"),
    onDailyLimitStatus: (
      cb: (status: import("../shared/types").DailyTokenLimitStatus) => void,
    ): (() => void) => {
      const handler = (
        _e: unknown,
        status: import("../shared/types").DailyTokenLimitStatus,
      ): void => cb(status);
      ipcRenderer.on("usage:dailyLimitStatus", handler);
      return () => ipcRenderer.off("usage:dailyLimitStatus", handler);
    },
  },

  // v0.1.224 — Knowledge-Integrationen (Notion, Obsidian, …).
  // Phase 1: nur Snapshot-Read + Live-Updates. Connect/Disconnect
  // kommt mit dem konkreten Adapter (P2 Notion).
  knowledge: {
    getSnapshot: (): Promise<
      import("../shared/types").KnowledgeProvidersSnapshot
    > => ipcRenderer.invoke("knowledge:getSnapshot"),
    onSnapshotChanged: (
      cb: (snapshot: import("../shared/types").KnowledgeProvidersSnapshot) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        snapshot: import("../shared/types").KnowledgeProvidersSnapshot,
      ) => cb(snapshot);
      ipcRenderer.on("knowledge:snapshotChanged", handler);
      return () =>
        ipcRenderer.removeListener("knowledge:snapshotChanged", handler);
    },
    /** v0.1.225 — Knowledge-Provider verbinden. PAT-Token wandert
     *  durch IPC (Renderer → Main) und landet im OS-Keychain. Wirft
     *  bei ungültigem Token oder Netzwerkfehler. */
    connect: (args: {
      kind: import("../shared/types").KnowledgeProviderKind;
      token: string;
    }): Promise<import("../shared/types").KnowledgeProvidersSnapshot> =>
      ipcRenderer.invoke("knowledge:connect", args),
    /** Token aus Keychain löschen + Status-Reset. */
    disconnect: (args: {
      kind: import("../shared/types").KnowledgeProviderKind;
    }): Promise<import("../shared/types").KnowledgeProvidersSnapshot> =>
      ipcRenderer.invoke("knowledge:disconnect", args),
    /** Liste aller Notion-Datenbanken, auf die die Integration
     *  Zugriff hat. Nur sinnvoll wenn Notion-Provider connected ist. */
    listNotionDatabases: (): Promise<
      Array<{ id: string; title: string; url: string }>
    > => ipcRenderer.invoke("knowledge:listNotionDatabases"),
  },

  profile: {
    get: (): Promise<UserProfile> => ipcRenderer.invoke("profile:get"),
    set: (patch: Partial<UserProfile>): Promise<UserProfile> =>
      ipcRenderer.invoke("profile:set", patch),
    clear: (): Promise<UserProfile> => ipcRenderer.invoke("profile:clear"),
    onChanged: (cb: (profile: UserProfile) => void): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        profile: UserProfile,
      ) => cb(profile);
      ipcRenderer.on("profile:changed", handler);
      return () => ipcRenderer.removeListener("profile:changed", handler);
    },
  },

  // Voice / whisper sidecar (Phase 8.n1). The renderer reads
  // `getStatus` on mount, subscribes to `onStatusChanged` for
  // lifecycle transitions, and drives the model download via
  // `downloadModel` (progress arrives on `onProgress`). The
  // `transcribe` path is wired but stubbed in 8.n1 — a renderer
  // calling it gets a placeholder string so the mic-button → IPC →
  // textarea round-trip can be exercised before whisper.cpp itself
  // is bundled.
  /** Sprachmodus (docs/PLAN_SPRACHMODUS.md): Stand, Einstellungen, Sitzung, Relay. */
  sprache: {
    stand: (): Promise<SpracheStand> => ipcRenderer.invoke("sprache:stand"),
    setzen: (teil: Partial<SpracheEinstellungen>): Promise<SpracheStand> => ipcRenderer.invoke("sprache:setzen", teil),
    onStandChanged: (handler: (s: SpracheStand) => void) => {
      const l = (_: unknown, s: SpracheStand) => handler(s);
      ipcRenderer.on("sprache:standChanged", l);
      return () => { ipcRenderer.removeListener("sprache:standChanged", l); };
    },
    sitzung: (): Promise<SpracheSitzung> => ipcRenderer.invoke("sprache:sitzung"),
    /** GPT Live: Sitzung mit SDP-Angebot anlegen; Antwort = SDP-Answer. */
    liveSitzung: (sdpOffer: string): Promise<{ sessionId: string; sdpAnswer: string; model: string }> => ipcRenderer.invoke("sprache:liveSitzung", { sdpOffer }),
    auftrag: (input: { conversationId: string; text: string; images?: AgentMessageImage[] }): Promise<{ laeuft: boolean; requestId: string | null; grund?: string }> =>
      ipcRenderer.invoke("sprache:auftrag", input),
    rueckfrage: (choiceId: string, wert: string): Promise<{ ok: boolean; grund?: string }> => ipcRenderer.invoke("sprache:rueckfrage", { choiceId, wert }),
    abbrechen: (): Promise<boolean> => ipcRenderer.invoke("sprache:abbrechen"),
    /** S5 — Token-Zahlen einer Realtime-Antwort (nur beim Organisationsschluessel gemeldet). */
    verbrauch: (v: { model: string; latencyMs?: number; usage: Record<string, number>; sekunden?: number }): Promise<{ gemeldet: boolean }> => ipcRenderer.invoke("sprache:verbrauch", v),
    onFortschritt: (handler: (f: SpracheFortschritt) => void) => {
      const l = (_: unknown, f: SpracheFortschritt) => handler(f);
      ipcRenderer.on("sprache:fortschritt", l);
      return () => { ipcRenderer.removeListener("sprache:fortschritt", l); };
    },
    onErgebnis: (handler: (e: SpracheErgebnis) => void) => {
      const l = (_: unknown, e: SpracheErgebnis) => handler(e);
      ipcRenderer.on("sprache:ergebnis", l);
      return () => { ipcRenderer.removeListener("sprache:ergebnis", l); };
    },
  },
  voice: {
    getStatus: (): Promise<VoiceStatus> =>
      ipcRenderer.invoke("voice:getStatus"),
    downloadModel: (): Promise<void> =>
      ipcRenderer.invoke("voice:downloadModel"),
    cancelDownload: (): Promise<void> =>
      ipcRenderer.invoke("voice:cancelDownload"),
    deleteModel: (): Promise<void> =>
      ipcRenderer.invoke("voice:deleteModel"),
    transcribe: (audio: Uint8Array): Promise<{ text: string }> =>
      ipcRenderer.invoke("voice:transcribe", audio),
    /** Synchronous-style mic-permission read. macOS returns one of
     *  'not-determined' | 'granted' | 'denied' | 'restricted' |
     *  'unknown'; other platforms return 'unsupported' (no
     *  electron-queryable equivalent — rely on getUserMedia errors).
     *  `appNameInSettings` is what System Settings shows next to the
     *  toggle: "Electron" in dev (shared dev binary), the packaged
     *  product name in production. The renderer uses this to give
     *  the user the right thing to look for. */
    getMicPermission: (): Promise<{
      status:
        | "not-determined"
        | "granted"
        | "denied"
        | "restricted"
        | "unknown"
        | "unsupported";
      appNameInSettings: string;
      isDev: boolean;
    }> => ipcRenderer.invoke("voice:micPermission"),
    /** Pops the OS prompt on macOS the first time, returns the user's
     *  decision. Always resolves true on platforms without an OS gate. */
    requestMicPermission: (): Promise<boolean> =>
      ipcRenderer.invoke("voice:requestMicPermission"),
    /** Deep-link the OS privacy settings to the per-app mic toggle. */
    openMicSettings: (): Promise<void> =>
      ipcRenderer.invoke("voice:openMicSettings"),
    /** Auto-install whisper-cli (PATH lookup → Homebrew → mirror).
     *  Streams stdout via `onInstallLog`. */
    installBinary: (): Promise<void> =>
      ipcRenderer.invoke("voice:installBinary"),
    onInstallLog: (cb: (line: string) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, line: string) =>
        cb(line);
      ipcRenderer.on("voice:install:log", handler);
      return () => ipcRenderer.removeListener("voice:install:log", handler);
    },
    onStatusChanged: (cb: (status: VoiceStatus) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: VoiceStatus) =>
        cb(status);
      ipcRenderer.on("voice:status:changed", handler);
      return () => ipcRenderer.removeListener("voice:status:changed", handler);
    },
    onProgress: (
      cb: (p: VoiceModelDownloadProgress) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        p: VoiceModelDownloadProgress,
      ) => cb(p);
      ipcRenderer.on("voice:download:progress", handler);
      return () =>
        ipcRenderer.removeListener("voice:download:progress", handler);
    },
  },

  // Freshness scheduler (Phase 8.r3). Read-only views (`getPrefs`,
  // `recentTicks`) plus mutations (`setPrefs`, `triggerNow`). The
  // `onPrefsChanged` push is fired by main after every successful
  // `set` so the Settings panel can re-sync without polling.
  // v0.1.646 — Nutzerstand + Faehigkeitsliste (Chat-Vorschlaege).
  // Dauerhafte Erlaubnisse („Immer erlauben“): Uebersicht und Widerruf.
  erlaubnisse: {
    liste: (): Promise<import("../shared/types").DauerErlaubnis[]> => ipcRenderer.invoke("erlaubnisse:liste"),
    widerrufen: (werkzeug: string): Promise<{ ok: boolean }> => ipcRenderer.invoke("erlaubnisse:widerrufen", werkzeug),
    alleWiderrufen: (): Promise<{ anzahl: number }> => ipcRenderer.invoke("erlaubnisse:alleWiderrufen"),
  },
  suggestions: {
    nutzerstand: (opts?: { frisch?: boolean }): Promise<import("../shared/nutzerstand-types").Nutzerstand> => ipcRenderer.invoke("suggestions:nutzerstand", opts ?? {}),
    faehigkeiten: (): Promise<{ gruppen: import("../shared/nutzerstand-types").Faehigkeit[]; text: string; nichtZugeordnet: string[] }> =>
      ipcRenderer.invoke("suggestions:faehigkeiten"),
    startseite: (opts?: { frisch?: boolean }): Promise<import("../shared/nutzerstand-types").StartseitenChips> => ipcRenderer.invoke("suggestions:startseite", opts ?? {}),
    ablehnen: (chip: { titel: string; gruppe: string }): Promise<{ abgelehnt: number }> => ipcRenderer.invoke("suggestions:ablehnen", chip),
    getSettings: (): Promise<{ startseite: boolean; gespraech: boolean; arbeitsschritte: boolean; orgErlaubt: boolean }> => ipcRenderer.invoke("suggestions:getSettings"),
    setSettings: (patch: { startseite?: boolean; gespraech?: boolean; arbeitsschritte?: boolean }): Promise<{ startseite: boolean; gespraech: boolean; arbeitsschritte: boolean; orgErlaubt: boolean }> =>
      ipcRenderer.invoke("suggestions:setSettings", patch),
  },
  // Heute-Liste (docs/PLAN_DASHBOARD.md): was jetzt dran ist, mit Live-Ereignis.
  heute: {
    liste: (): Promise<import("../shared/heute-types").HeuteListe> => ipcRenderer.invoke("heute:liste"),
    ablaeufe: (): Promise<import("../shared/heute-types").HeuteAblaeufe> => ipcRenderer.invoke("heute:ablaeufe"),
    rueckmeldung: (id: string, r: import("../shared/heute-types").HeuteRueckmeldung): Promise<import("../shared/heute-types").HeuteListe> =>
      ipcRenderer.invoke("heute:rueckmeldung", id, r),
    /** „Alle Anrufe auf morgen“: nur die genannten Anrufe, alle auf denselben Tag. */
    anrufeSpaeter: (eingabe: { ids: string[]; bis: string }): Promise<import("../shared/heute-types").HeuteSammelErgebnis | null> => ipcRenderer.invoke("heute:anrufeSpaeter", eingabe),
    /** Letzten Schritt zuruecknehmen (`tag.zurueck.schritt` der Liste). */
    zuruecknehmen: (schritt: string): Promise<import("../shared/heute-types").HeuteListe> => ipcRenderer.invoke("heute:zuruecknehmen", schritt),
    getSettings: (): Promise<import("../shared/heute-types").HeuteEinstellungen & { orgErlaubt: boolean; telegramBereit: boolean }> => ipcRenderer.invoke("heute:getSettings"),
    setSettings: (patch: {
      an?: boolean;
      startansicht?: boolean;
      ansicht?: import("../shared/heute-types").HeuteAnsicht;
      arten?: Partial<Record<import("../shared/heute-types").HeuteArt, boolean>>;
      telegram?: { an?: boolean; uhrzeit?: string };
    }): Promise<import("../shared/heute-types").HeuteEinstellungen & { orgErlaubt: boolean; telegramBereit: boolean }> => ipcRenderer.invoke("heute:setSettings", patch),
    onChanged: (cb: () => void): (() => void) => {
      const handler = (): void => cb();
      ipcRenderer.on("heute:changed", handler);
      return () => ipcRenderer.removeListener("heute:changed", handler);
    },
  },
  // Website-Themen (docs/PLAN_THEMEN.md).
  themen: {
    list: (): Promise<import("../shared/themen-types").Thema[]> => ipcRenderer.invoke("themen:list"),
    save: (eingabe: import("../shared/themen-types").ThemaEingabe): Promise<import("../shared/themen-types").Thema> => ipcRenderer.invoke("themen:save", eingabe),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke("themen:remove", id),
    begriffe: (id: string): Promise<import("../shared/themen-types").Thema> => ipcRenderer.invoke("themen:begriffe", id),
  },
  // Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md): Seite „Strecken“, Firmenquelle im
  // Workflow-Editor, Zeitachse der Firma. Jede Antwort ist { daten } oder { error }.
  kontaktstrecke: {
    strecken: (): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-types").Kontaktstrecke[]>> => ipcRenderer.invoke("kontaktstrecke:strecken"),
    erklaeren: (streckeId: string): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<{ text: string }>> => ipcRenderer.invoke("kontaktstrecke:erklaeren", streckeId),
    leads: (
      filter?: import("../shared/kontaktstrecke-ansicht").StreckenLeadFilter,
    ): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<{ items: import("../shared/kontaktstrecke-types").KontaktLead[]; gesamt: number }>> => ipcRenderer.invoke("kontaktstrecke:leads", filter ?? {}),
    leadZaehler: (filter?: { streckeId?: string; mitglied?: string }): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenZaehler>> =>
      ipcRenderer.invoke("kontaktstrecke:leadZaehler", filter ?? {}),
    lead: (leadId: string): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenLeadMitVerlauf>> => ipcRenderer.invoke("kontaktstrecke:lead", leadId),
    leadWege: (
      leads: Array<{ id: string; companyId: string; personId?: string | null; personName?: string | null }>,
    ): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<Record<string, import("../shared/kontaktstrecke-ansicht").LeadKontaktwege>>> => ipcRenderer.invoke("kontaktstrecke:leadWege", leads),
    leadZuFirma: (companyId: string): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenLeadZuFirma>> =>
      ipcRenderer.invoke("kontaktstrecke:leadZuFirma", companyId),
    faellig: (filter?: import("../shared/kontaktstrecke-ansicht").StreckenFaelligFilter): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenFaellig>> =>
      ipcRenderer.invoke("kontaktstrecke:faellig", filter ?? {}),
    melden: (leadId: string, meldung: import("../shared/kontaktstrecke-ansicht").StreckenMeldung): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenMeldeErgebnis>> =>
      ipcRenderer.invoke("kontaktstrecke:melden", leadId, meldung),
    leadAendern: (
      leadId: string,
      aenderung: import("../shared/kontaktstrecke-ansicht").StreckenLeadAenderung,
    ): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-types").KontaktLead>> => ipcRenderer.invoke("kontaktstrecke:leadAendern", leadId, aenderung),
    sperren: (limit?: number): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-types").KontaktSperre[]>> => ipcRenderer.invoke("kontaktstrecke:sperren", limit),
    sperreSetzen: (eingabe: import("../shared/kontaktstrecke-ansicht").StreckenSperreEingabe): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-types").KontaktSperre>> =>
      ipcRenderer.invoke("kontaktstrecke:sperreSetzen", eingabe),
    sperreAufheben: (sperrId: string): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<{ ok: true }>> => ipcRenderer.invoke("kontaktstrecke:sperreAufheben", sperrId),
    kennzahlen: (zeitraum?: { von?: string; bis?: string }): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenKennzahlenAntwort>> =>
      ipcRenderer.invoke("kontaktstrecke:kennzahlen", zeitraum ?? {}),
    einsicht: (): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<import("../shared/kontaktstrecke-ansicht").StreckenEinsicht>> => ipcRenderer.invoke("kontaktstrecke:einsicht"),
    /** Vorbereitetes Dokument (z. B. Brief) mit dem Programm des Systems öffnen; übergeben wird nur die Kennung. */
    dokumentOeffnen: (dokumentId: string): Promise<import("../shared/kontaktstrecke-ansicht").StreckenAntwort<{ ok: true }>> => ipcRenderer.invoke("kontaktstrecke:dokumentOeffnen", dokumentId),
  },
  // Eigener Browser fuer die Hintergrundverarbeitung (Chrome for Testing).
  instanz: {
    get: (): Promise<{ id: string; name: string; mcp: boolean; art: "desktop" | "server" }> => ipcRenderer.invoke("instanz:get"),
    set: (patch: { name?: string; mcp?: boolean }): Promise<{ id: string; name: string; mcp: boolean; art: "desktop" | "server" }> => ipcRenderer.invoke("instanz:set", patch),
  },
  umzug: {
    stand: (): Promise<import("../shared/types").UmzugStand> => ipcRenderer.invoke("umzug:stand"),
    holen: (quelle: string): Promise<{ ok: boolean; grund?: string }> => ipcRenderer.invoke("umzug:holen", quelle),
    senden: (ziel: string): Promise<{ ok: boolean; grund?: string }> => ipcRenderer.invoke("umzug:senden", ziel),
    onStand: (cb: (s: import("../shared/types").UmzugStand) => void): (() => void) => {
      const h = (_e: unknown, s: import("../shared/types").UmzugStand) => cb(s);
      ipcRenderer.on("umzug:stand", h);
      return () => ipcRenderer.removeListener("umzug:stand", h);
    },
  },
  browser: {
    stand: (): Promise<import("../shared/types").BrowserStand> => ipcRenderer.invoke("browser:stand"),
    onStand: (cb: (s: import("../shared/types").BrowserStand) => void): (() => void) => {
      const h = (_e: unknown, s: import("../shared/types").BrowserStand) => cb(s);
      ipcRenderer.on("browser:stand", h);
      return () => ipcRenderer.removeListener("browser:stand", h);
    },
  },

  // Register-Delta S6 — Mithelfen (Stammdaten mitpflegen).
  registerDelta: {
    status: (): Promise<import("../shared/register-delta-types").MithelfenStatus> => ipcRenderer.invoke("registerDelta:status"),
    setSettings: (patch: { aktiv?: boolean; nurNetzbetrieb?: boolean; nurRegister?: boolean }): Promise<import("../shared/register-delta-types").MithelfenStatus> =>
      ipcRenderer.invoke("registerDelta:setSettings", patch),
    queue: (): Promise<Record<string, unknown> | null> => ipcRenderer.invoke("registerDelta:queue"),
    verlauf: (): Promise<import("../shared/register-delta-types").MithelfenVerlauf> => ipcRenderer.invoke("registerDelta:verlauf"),
    beitrag: (): Promise<import("../shared/register-delta-types").MithelfenBeitrag | null> => ipcRenderer.invoke("registerDelta:beitrag"),
    onVerlauf: (cb: (v: import("../shared/register-delta-types").MithelfenVerlauf) => void): (() => void) => {
      const h = (_e: unknown, v: import("../shared/register-delta-types").MithelfenVerlauf) => cb(v);
      ipcRenderer.on("register-delta:verlauf:changed", h);
      return () => ipcRenderer.removeListener("register-delta:verlauf:changed", h);
    },
    onStatus: (cb: (s: import("../shared/register-delta-types").MithelfenStatus) => void): (() => void) => {
      const h = (_e: unknown, s: import("../shared/register-delta-types").MithelfenStatus) => cb(s);
      ipcRenderer.on("register-delta:status:changed", h);
      return () => ipcRenderer.removeListener("register-delta:status:changed", h);
    },
  },
  emailMuster: {
    status: (): Promise<import("../shared/email-muster-types").EmailMusterConfig> => ipcRenderer.invoke("emailMuster:status"),
    setConfig: (patch: { enabled?: boolean; zuordnungAktiv?: boolean; ungeprueftAnzeigen?: boolean; pruefungenJeStunde?: number }): Promise<import("../shared/email-muster-types").EmailMusterConfig> => ipcRenderer.invoke("emailMuster:setConfig", patch),
    vorschau: (companyId: string): Promise<import("../shared/email-muster-types").Vorschau | null> => ipcRenderer.invoke("emailMuster:vorschau", companyId),
    onChanged: (cb: (cfg: unknown) => void): (() => void) => {
      const h = (_e: unknown, cfg: unknown): void => cb(cfg);
      ipcRenderer.on("emailMuster:changed", h);
      return () => {
        ipcRenderer.removeListener("emailMuster:changed", h);
      };
    },
  },
  freshness: {
    getPrefs: (): Promise<FreshnessPrefs> =>
      ipcRenderer.invoke("freshness:getPrefs"),
    setPrefs: (patch: Partial<FreshnessPrefs>): Promise<FreshnessPrefs> =>
      ipcRenderer.invoke("freshness:setPrefs", patch),
    /** Force a tick now; returns the same shape `recentTicks` lists. */
    triggerNow: (): Promise<FreshnessTickInfo> =>
      ipcRenderer.invoke("freshness:triggerNow"),
    /** Last 10 ticks (newest first). */
    recentTicks: (): Promise<FreshnessTickInfo[]> =>
      ipcRenderer.invoke("freshness:recentTicks"),
    onPrefsChanged: (
      cb: (prefs: FreshnessPrefs) => void,
    ): (() => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        prefs: FreshnessPrefs,
      ) => cb(prefs);
      ipcRenderer.on("freshness:prefs-changed", handler);
      return () =>
        ipcRenderer.removeListener("freshness:prefs-changed", handler);
    },
  },

  /** LinkedIn-Beobachter (Phase L0). On/off + consent + kill-switch.
   *  All persisted state lives on this device; the gateway never sees
   *  any of it. Future phases will add cookies + scraped posts under
   *  the same userData/linkedin/ tree. */
  // User-authored skills (PLAN §2, S3). Settings panel reads `list()`
  // on mount and subscribes to `onChanged` so file-watcher reloads
  // refresh the UI. `getBody(name)` powers the read-only markdown
  // viewer. `setEnabled` persists in `<userData>/skills-prefs.json`
  // and the orchestrator skips disabled skills on the next turn.
  skills: {
    list: (): Promise<SkillRow[]> => ipcRenderer.invoke("skills:list"),
    getBody: (name: string): Promise<SkillBody | null> =>
      ipcRenderer.invoke("skills:getBody", name),
    setEnabled: (name: string, enabled: boolean): Promise<void> =>
      ipcRenderer.invoke("skills:setEnabled", { name, enabled }),
    reload: (): Promise<void> => ipcRenderer.invoke("skills:reload"),
    /** Opens a directory or file in Finder/Explorer. Without a path,
     *  opens the user-scope skills directory. */
    openPath: (target?: string): Promise<{ ok: true } | { error: string }> =>
      ipcRenderer.invoke("skills:openSourceDir", target),
    onChanged: (cb: () => void): (() => void) => {
      const handler = () => cb();
      ipcRenderer.on("skills:changed", handler);
      return () => ipcRenderer.removeListener("skills:changed", handler);
    },
    // S4 — author + manage skills in-app. `save()` runs server-side
    // schema validation and writes to <userData>/skills/<name>/SKILL.md
    // (auto-trusted on save). `trust()` flips a row from
    // untrusted/modified → trusted after the user accepts the dialog.
    // `delete()` removes a user-scope skill; workspace skills are
    // refused. `listAvailableTools()` powers the editor's chip
    // multi-select.
    save: (payload: SkillSavePayload): Promise<SkillSaveResult> =>
      ipcRenderer.invoke("skills:save", payload),
    delete: (name: string): Promise<SkillDeleteResult> =>
      ipcRenderer.invoke("skills:delete", name),
    trust: (name: string): Promise<void> =>
      ipcRenderer.invoke("skills:trust", name),
    listAvailableTools: (): Promise<{ name: string; description: string }[]> =>
      ipcRenderer.invoke("skills:listAvailableTools"),
    // S5 — import / export. `export` + `exportAll` open native save
    // dialogs main-side. `pickImportFile` returns either a path or a
    // cancellation marker; the renderer then routes to `importZip`.
    // Drag-and-drop sidesteps the picker by handing the renderer a
    // `File` whose `.path` it ships straight into `importZip`.
    export: (name: string): Promise<SkillExportResult> =>
      ipcRenderer.invoke("skills:export", name),
    exportAll: (): Promise<SkillExportAllResult> =>
      ipcRenderer.invoke("skills:exportAll"),
    pickImportFile: (): Promise<{ path: string } | { cancelled: true }> =>
      ipcRenderer.invoke("skills:pickImportFile"),
    importZip: (localPath: string): Promise<SkillImportResult> =>
      ipcRenderer.invoke("skills:importZip", localPath),
    importMarkdown: (body: string): Promise<SkillImportResult> =>
      ipcRenderer.invoke("skills:importMarkdown", body),
    commitImport: (
      payload: SkillImportCommit,
    ): Promise<SkillImportCommitResult> =>
      ipcRenderer.invoke("skills:commitImport", payload),
    cancelImport: (stagingId: string): Promise<void> =>
      ipcRenderer.invoke("skills:cancelImport", stagingId),
  },

  linkedin: {
    /** WL4 — Personen-Watchlist (BYOK). Key wird NIE zurueckgespiegelt. */
    watchlist: {
      getState: (): Promise<{
        error?: string;
        config?: {
          enabled: boolean;
          providerId: string;
          reactionsActorId: string;
          commentsActorId: string;
          intervalHours: 24 | 168;
          maxItemsPerProfile: number;
          bestandRotationEnabled?: boolean;
          maxBestandPerRun?: number;
          lastRunAt: string | null;
          lastOutcome: string | null;
        };
        hasKey?: boolean;
        /** v0.1.580 — woher der Apify-Zugang kommt. */
        apifyQuelle?: "eigen" | "organisation" | null;
        apifyVerfuegbar?: boolean;
        eigenerTokenErlaubt?: boolean;
        running?: boolean;
        monthItems?: number;
        limits?: { maxEintraege: number; maxFokus: number } | null;
        entries?: Array<{
          profileUrl: string;
          label: string;
          quelle: string;
          companyId: string | null;
          aktiv: boolean;
          fokus: boolean;
          addedAt: string;
          lastCheckedAt: string | null;
        }>;
      }> => ipcRenderer.invoke("watchlist:getState"),
      setConfig: (patch: Record<string, unknown>): Promise<unknown> =>
        ipcRenderer.invoke("watchlist:setConfig", patch),
      verifyKey: (): Promise<{ ok: boolean; detail?: string }> =>
        ipcRenderer.invoke("watchlist:verifyKey"),
      add: (input: {
        profileUrl: string;
        label?: string;
        companyId?: string | null;
        fokus?: boolean;
        quelle?: "manuell" | "kontakt";
      }): Promise<{ error?: string; profileUrl?: string }> =>
        ipcRenderer.invoke("watchlist:add", input),
      remove: (profileUrl: string): Promise<boolean> =>
        ipcRenderer.invoke("watchlist:remove", profileUrl),
      setFokus: (
        profileUrl: string,
        fokus: boolean,
      ): Promise<boolean | { error: string }> =>
        ipcRenderer.invoke("watchlist:setFokus", profileUrl, fokus),
      setAktiv: (profileUrl: string, aktiv: boolean): Promise<boolean> =>
        ipcRenderer.invoke("watchlist:setAktiv", profileUrl, aktiv),
      runNow: (): Promise<string> => ipcRenderer.invoke("watchlist:runNow"),
    },
    /** §8 Personen-Radar (Engagement → Radar-Kandidaten). */
    personenRadar: {
      getState: (): Promise<{
        error?: string;
        config?: {
          enabled: boolean;
          postUrls: string[];
          intervalHours: 24 | 168;
          maxItemsPerPost: number;
          lastRunAt: string | null;
          lastOutcome: string | null;
          postStand?: Record<string, { vollGeladenAt: string | null; letzterAbrufAt: string | null }>;
        };
        offen?: Record<string, number>;
        fortschritt?: { phase: "kommentare" | "zuordnen"; gesamt: number; erledigt: number; leads: number; seit: string } | null;
        hasKey?: boolean;
        apifyQuelle?: "eigen" | "organisation" | null;
        apifyVerfuegbar?: boolean;
        running?: boolean;
        unklar?: Array<{
          profileUrl: string;
          name: string | null;
          headline: string | null;
          grund: string | null;
          firstSeen: string;
        }>;
      }> => ipcRenderer.invoke("pradar:getState"),
      setConfig: (patch: Record<string, unknown>): Promise<unknown> =>
        ipcRenderer.invoke("pradar:setConfig", patch),
      runNow: (): Promise<string> => ipcRenderer.invoke("pradar:runNow"),
      nachladenHinweis: (postUrl: string): Promise<string> => ipcRenderer.invoke("pradar:nachladenHinweis", postUrl),
      nachladen: (postUrl: string): Promise<string> => ipcRenderer.invoke("pradar:nachladen", postUrl),
    },
    /** Bereich LinkedIn-Leads: Personen, die auf beobachtete Posts reagiert haben. */
    leads: {
      list: (q: { status?: string; postUrl?: string; nurKommentare?: boolean; alle?: boolean; seite?: number; groesse?: number }): Promise<{ gesamt: number; items: LinkedInLead[] }> =>
        ipcRenderer.invoke("leads:list", q),
      posts: (q?: { alle?: boolean }): Promise<{ posts: LinkedInLeadPost[] }> => ipcRenderer.invoke("leads:posts", q),
      ignorieren: (id: string, grund?: string | null): Promise<LinkedInLead> => ipcRenderer.invoke("leads:ignorieren", { id, grund }),
      zuruecknehmen: (id: string): Promise<LinkedInLead> => ipcRenderer.invoke("leads:zuruecknehmen", { id }),
      uebernehmen: (
        id: string,
        wahl?: { ort?: string | null; companyId?: string | null },
      ): Promise<{ ok: boolean; ortFehlt?: boolean; auswahlNoetig?: boolean; kandidaten?: Array<{ companyId: string; name: string; location: string | null; registerStatus: string | null }>; companyId?: string; personId?: string | null; transactionId?: string | null; hinweise: string[]; error?: string }> =>
        ipcRenderer.invoke("leads:uebernehmen", { id, ort: wahl?.ort ?? null, companyId: wahl?.companyId ?? null }),
      kontaktNachholen: (id: string): Promise<{ ok: boolean; personId?: string | null; error?: string }> => ipcRenderer.invoke("leads:kontaktNachholen", { id }),
    },
    getSettings: (): Promise<LinkedInSettings> =>
      ipcRenderer.invoke("linkedin:settings:get"),
    updateSettings: (
      partial: Partial<LinkedInSettings>,
    ): Promise<LinkedInSettings | { error: string }> =>
      ipcRenderer.invoke("linkedin:settings:update", partial),
    acceptConsent: (): Promise<LinkedInSettings> =>
      ipcRenderer.invoke("linkedin:consent:accept"),
    revokeConsent: (): Promise<LinkedInSettings> =>
      ipcRenderer.invoke("linkedin:consent:revoke"),
    killSwitch: (): Promise<{ ok: true }> =>
      ipcRenderer.invoke("linkedin:killswitch"),
    /** L1 — embedded-BrowserWindow login flow. The cookies captured
     *  by `openLogin` never cross this bridge: only metadata
     *  (capturedAt, earliestExpiresAt, memberUrn) is exposed. */
    auth: {
      status: (): Promise<LinkedInAuthStatus> =>
        ipcRenderer.invoke("linkedin:auth:status"),
      openLogin: (): Promise<LinkedInLoginResult> =>
        ipcRenderer.invoke("linkedin:auth:openLogin"),
      disconnect: (): Promise<{ ok: true }> =>
        ipcRenderer.invoke("linkedin:auth:disconnect"),
    },
    /** L2 — feed scraper. Cookies stay main-side; the renderer only
     *  ever sees aggregate counts and post metadata. */
    scan: {
      run: (args?: { manual?: boolean; maxPosts?: number }): Promise<LinkedInScanResult> =>
        ipcRenderer.invoke("linkedin:scan:run", args ?? { manual: true }),
      cancel: (): Promise<{ ok: true }> =>
        ipcRenderer.invoke("linkedin:scan:cancel"),
      status: (): Promise<LinkedInScanStatus> =>
        ipcRenderer.invoke("linkedin:scan:status"),
    },
    /** v0.1.109 — per-run diagnostic artefacts. Each row points at a
     *  folder full of screenshots + a `run.json`. Used by the "Letzte
     *  Läufe" panel so the user can inspect what the scraper saw. */
    runs: {
      list: (): Promise<LinkedInRunListEntry[]> =>
        ipcRenderer.invoke("linkedin:runs:list"),
      openFolder: (dir: string): Promise<{ ok: true } | { error: string }> =>
        ipcRenderer.invoke("linkedin:runs:openFolder", { dir }),
    },
    feed: {
      counts: (): Promise<LinkedInFeedCounts> =>
        ipcRenderer.invoke("linkedin:feed:counts"),
      recent: (
        args?: { limit?: number; offset?: number; since?: number },
      ): Promise<LinkedInRecentPost[]> =>
        ipcRenderer.invoke("linkedin:feed:recent", args ?? {}),
      /** L6 — broad filterable list for the /linkedin route + agent. */
      listSignals: (
        filter?: LinkedInSignalListFilter,
      ): Promise<LinkedInSignalListRow[]> =>
        ipcRenderer.invoke("linkedin:feed:listSignals", filter ?? {}),
      /** L6 — single-signal detail for the expanded card view. */
      signalDetail: (
        postUrn: string,
      ): Promise<LinkedInSignalDetail | null> =>
        ipcRenderer.invoke("linkedin:feed:signalDetail", { postUrn }),
      /** v0.1.345 — 👍/👎-Feedback zur Signalstärke. `feedback: null`
       *  entfernt den Vote. Jeder Aufruf plant eine (debounced)
       *  Kalibrierungs-Destillation im Hintergrund. */
      vote: (
        postUrn: string,
        feedback: LinkedInSignalFeedbackInput | null,
      ): Promise<{ ok: true }> =>
        ipcRenderer.invoke("linkedin:feed:voteSignal", { postUrn, feedback }),
      /** L6 — relative URL for a media file the route renders. */
      mediaUrl: (relPath: string): string => {
        const safe = relPath
          .split("/")
          .map((s) => encodeURIComponent(s))
          .join("/");
        return `ava-linkedin-media://${safe}`;
      },
    },
    /** L3 — text-topic extraction. The renderer polls `status` for
     *  Settings telemetry; signal CONTENT does not surface yet (L6). */
    signals: {
      status: (): Promise<LinkedInSignalStatus> =>
        ipcRenderer.invoke("linkedin:signals:status"),
      run: (): Promise<LinkedInSignalStatus> =>
        ipcRenderer.invoke("linkedin:signals:run"),
      cancel: (): Promise<{ ok: true }> =>
        ipcRenderer.invoke("linkedin:signals:cancel"),
      /** L6 — toggle dismissal on a single signal. */
      dismiss: (
        postUrn: string,
        dismissed: boolean,
      ): Promise<{ ok: true }> =>
        ipcRenderer.invoke("linkedin:signals:dismiss", { postUrn, dismissed }),
    },
    /** L4 — vision-LLM image analysis. Telemetry only for now (no
     *  separate run/cancel — the existing signals.run/cancel covers
     *  both phases). Counts surface in feed.counts.imageAnalyses. */
    images: {
      status: (): Promise<LinkedInImageAnalysisStatus> =>
        ipcRenderer.invoke("linkedin:images:status"),
    },
    /** L5 — entity linking against master-data companies + contacts.
     *  Telemetry only in Settings. signalsForCompany feeds L6. */
    linker: {
      status: (): Promise<LinkedInLinkerStatus> =>
        ipcRenderer.invoke("linkedin:linker:status"),
      signalsForCompany: (args: {
        companyId: string;
        limit?: number;
        offset?: number;
      }): Promise<LinkedInLinkedSignal[]> =>
        ipcRenderer.invoke("linkedin:linker:signalsForCompany", args),
    },
    /** v0.1.345 — aus dem 👍/👎-Feedback destillierte, gedeckelte
     *  Signalstärke-Kalibrierungs-Notiz. Anzeige/Editor in Settings. */
    calibration: {
      status: (): Promise<LinkedInCalibrationStatus> =>
        ipcRenderer.invoke("linkedin:calibration:status"),
      set: (note: string): Promise<LinkedInCalibrationStatus> =>
        ipcRenderer.invoke("linkedin:calibration:set", { note }),
      clear: (): Promise<LinkedInCalibrationStatus> =>
        ipcRenderer.invoke("linkedin:calibration:clear"),
      runNow: (): Promise<LinkedInCalibrationStatus> =>
        ipcRenderer.invoke("linkedin:calibration:runNow"),
    },
  },
  /** Diagnostics (file logger, v0.1.338). The renderer mirrors its own
   *  console.* + window error/unhandledrejection breadcrumbs into the
   *  persistent main-process log file via `logToFile` (fire-and-forget,
   *  one-way send). `getLogPaths` backs a "reveal log" affordance in
   *  Settings → Diagnose so the user can attach the file after a
   *  wake-hang. See main/file-logger.ts for the rationale. */
  // docs/PLAN_PROBLEM_MELDEN.md — Problem melden, eigene Meldungen, Antworten.
  problem: {
    inhalt: (): Promise<Array<{ datei: string; was: string }>> => ipcRenderer.invoke("problem:inhalt"),
    melden: (eingabe: import("../shared/problem").ProblemEingabe): Promise<import("../shared/problem").ProblemErgebnis> => ipcRenderer.invoke("problem:melden", eingabe),
    meine: (): Promise<import("../shared/problem").MeineMeldungen> => ipcRenderer.invoke("problem:meine"),
    lesen: (id: string): Promise<import("../shared/problem").MeldungDetail> => ipcRenderer.invoke("problem:lesen", id),
    antworten: (id: string, text: string): Promise<unknown> => ipcRenderer.invoke("problem:antworten", { id, text }),
    gelesen: (id: string): Promise<number> => ipcRenderer.invoke("problem:gelesen", id),
    nachreichen: (id: string, dateien: Array<{ name: string; mime: string; base64: string }>): Promise<unknown> => ipcRenderer.invoke("problem:nachreichen", { id, dateien }),
    ungelesen: (): Promise<number> => ipcRenderer.invoke("problem:ungelesen"),
    onUngelesen: (cb: (n: number) => void): (() => void) => {
      const h = (_e: unknown, n: number) => cb(n);
      ipcRenderer.on("problem:ungelesen-geaendert", h);
      return () => ipcRenderer.removeListener("problem:ungelesen-geaendert", h);
    },
  },
  diag: {
    logToFile: (level: string, line: string): void =>
      ipcRenderer.send("log:renderer", { level, line }),
    getLogPaths: (): Promise<{ mainLog: string; logDir: string }> =>
      ipcRenderer.invoke("diag:getLogPaths"),
  },
} as const;

contextBridge.exposeInMainWorld("api", api);

export type Api = typeof api;

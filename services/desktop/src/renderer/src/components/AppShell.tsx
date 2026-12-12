import { gatewayFetch } from "../api/gateway";
import type { PropsWithChildren } from "react";
import { NavLink, useNavigate, useLocation } from "react-router-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, RefreshCw, Lightbulb, X } from "lucide-react";
import { AlertBell } from "./AlertBell";
import { useAuthStore } from "../store/auth";
import { useFeature, usePolicyStore } from "../store/policy";
import { useGeteilteBuyingCenter } from "../routes/BuyingCenterGeteilt";
import { WatchChip } from "./WatchChip";
import { UsageChip } from "./UsageChip";
import { QuotaExhaustedBanner } from "./QuotaExhaustedBanner";
import { DailyTokenLimitBanner } from "./DailyTokenLimitBanner";
import { OrgQuotaBanner } from "./OrgQuotaBanner";
import { ProducerModelBanner } from "./ProducerModelBanner";
import { LinkedInActiveBanner } from "./LinkedInActiveBanner";
import { WorkerModusBanner } from "./WorkerModusBanner";
import {
  ChatSearchModal,
  useChatSearchHotkey,
  type ChatSearchPickPayload,
} from "./ChatSearchModal";
import logoUrl from "../assets/logo-aqua.svg";
import type {
  ExternalServiceId,
  ExternalServiceStatus,
  ExternalServicesStatus,
  AccountsSnapshot,
  AccountRecord,
} from "../../../shared/types";
import {
  applyTheme,
  getStoredMode,
  resolveTheme,
  setStoredMode,
  watchSystemPreference,
  type ThemeMode,
} from "../lib/theme";
import { XIcon } from "./icons";
import { BestaetigungHost } from "./Bestaetigung";
import { KontingentDialogHost } from "./KontingentDialog";
import { LinkedinLimitDialogHost } from "./LinkedinLimitDialog";
import { ProblemDialogHost } from "./ProblemMeldenDialog";

// Top-level chrome for the routed app (Phase 8.l2).
//
// Layout:
//   ┌──────────────────────────────────────────────────────────────┐
//   │ [logo]   Chat  Ingest  Transactions  …    user / sign out    │  ← 52px
//   ├──────────────────────────────────────────────────────────────┤
//   │ <route content>                                              │
//   └──────────────────────────────────────────────────────────────┘
//
// Why explicit CSS classes (not Tailwind utilities) for the chrome:
//   - The brand SVG ships without `width`/`height` attributes — only
//     a viewBox. `<img>` + `width: auto` is interpreted differently
//     across browsers when the height alone is constrained, so we
//     pin the height in CSS and let the viewBox set the aspect ratio.
//   - The shell is layout-critical and must work even if a Tailwind
//     class generation hiccup lands. The 8.l4 primitives pass will
//     port the *contents* of the bar to utility classes; the bar
//     skeleton stays in CSS.
/** v0.1.85 — global event the sidebar search-icon dispatches to open
 *  the chat-search modal without prop-drilling. The AppShell hosts the
 *  modal state and listens for this event. */
export const OPEN_CHAT_SEARCH_EVENT = "ava:open-chat-search";

export function openChatSearch(): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_SEARCH_EVENT));
}

export function AppShell({ children }: PropsWithChildren) {
  const [searchOpen, setSearchOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  useChatSearchHotkey(setSearchOpen);

  // O3 — Organisationsvorgaben: abgeschaltete Module verschwinden aus der
  // Navigation (Seiten leiten zusaetzlich um, Tools sind im Chat gesperrt).
  const beobachterErlaubt = useFeature("linkedin.beobachter");

  // O2 — Tenant-Wechsel → Hinweis, AVA startet neu. Einladungslinks und
  // Beitrittsanfragen öffnen die Web-Konsole (docs/PLAN_ADMIN_WEB.md).
  const [tenantWechsel, setTenantWechsel] = useState<{ tenantName: string | null; persoenlich: boolean } | null>(null);
  useEffect(() => window.api.org.onTenantChanged((info) => setTenantWechsel(info)), []);

  // Sidebar's search-icon button fires a bus event so it doesn't have
  // to know about the modal directly.
  useEffect(() => {
    const onOpen = () => setSearchOpen(true);
    window.addEventListener(OPEN_CHAT_SEARCH_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_SEARCH_EVENT, onOpen);
  }, []);

  // v0.1.335 — Wake-Recovery komplett umgebaut.
  //
  // Vorher (v0.1.327): Renderer wartet auf `power:resumed`, pinged
  // Main mit 3s+5s Timeout, bei Timeout reload. Funktionierte aber
  // NUR wenn die Renderer-Event-Loop gesund war — bei V8-Wake-
  // Deadlock auf macOS war der Handler nicht erreichbar und kein
  // Reload feuerte.
  //
  // Neu: zwei-stufige Recovery, Main-driven.
  //   (a) Wenn Renderer GESUND: power:resumed-Handler feuert,
  //       sendet sofort ack an Main. Main weiss "ok, Renderer lebt".
  //   (b) Wenn Renderer WEDGED: ack kommt nie an. Main triggert
  //       nach 6 Sekunden webContents.reloadIgnoringCache() von SEINER
  //       Seite aus — das umgeht die kaputte Renderer-Event-Loop.
  //
  // Hier in (a): Ack so frueh wie moeglich, KEINE Verzoegerungen,
  // damit Main weiss dass wir leben.
  useEffect(() => {
    if (!window.api?.onPowerResumed) return;
    const unsubscribe = window.api.onPowerResumed((payload) => {
      console.log(
        `[wake-recovery] power:resumed received (nonce=${payload.nonce}) — acking immediately`,
      );
      void window.api.acknowledgeWake?.(payload.nonce).catch((err) => {
        console.warn("[wake-recovery] ack failed:", err);
      });
    });
    return unsubscribe;
  }, []);

  // Before-pick hook: if we're not on /chat, route there so the chat
  // route gets a chance to mount + listen for the pick event.
  const onBeforePick = (_hit: { conversationId: string }): void => {
    if (location.pathname !== "/chat") {
      navigate("/chat");
    }
  };

  const tenantWechselOverlay = tenantWechsel ? (
    <div className="account-relaunch" role="status">
      <Loader2 size={16} className="spin" />
      <span>
        {tenantWechsel.persoenlich
          ? "Du bist nicht mehr Mitglied der Organisation. AVA startet in deinem persönlichen Bereich neu …"
          : `Du bist jetzt Mitglied von ${tenantWechsel.tenantName ?? "einer Organisation"}. AVA startet neu …`}
      </span>
    </div>
  ) : null;
  return (
    <div className="app-shell">
      {tenantWechselOverlay}
      <TopBar />
      <DailyTokenLimitBanner />
      <OrgQuotaBanner />
      <ProducerModelBanner />
      <QuotaExhaustedBanner />
      <ConnectionHealthBanner />
      <ExternalServiceBanner />
      {beobachterErlaubt && <LinkedInActiveBanner />}
      <WorkerModusBanner />
      <main className="app-shell__main">{children}</main>
      <BestaetigungHost />
      <KontingentDialogHost />
      <LinkedinLimitDialogHost />
      <ProblemDialogHost />
      <ChatSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onBeforePick={onBeforePick as (h: ChatSearchPickPayload & { conversationId: string }) => void}
      />
    </div>
  );
}

// v0.1.358 — Verbindungs-/Auth-Indikator. Slim, wegklickbares Banner
// unter der TopBar, das sofort meldet, wenn eine der Hintergrund-
// Verbindungen kaputt ist: Claude/ChatGPT-Abo, LinkedIn-Sitzung oder
// CRM (HubSpot). Jede Warnung hat einen „Beheben"-Button, der direkt die
// Neu-Anmeldung anstößt. Reine Renderer-Logik über vorhandene Status-
// IPCs (kein neues Main-Subsystem): wir pollen beim Mount, alle 30 s und
// bei Fenster-Fokus; nach einer Fix-Aktion sofort neu.
interface HealthProblem {
  domain: "llm" | "linkedin" | "crm" | "dienste";
  /** Stabiler Schlüssel für Dismiss — ändert sich, wenn das Problem ein
   *  anderes wird, damit ein neues Problem wieder auftaucht. */
  signature: string;
  message: string;
  fixLabel: string;
  fix: () => Promise<unknown>;
}

const HEALTH_DISMISS_KEY = "ava.connectionHealth.dismissed";

function readDismissed(): Set<string> {
  try {
    const raw = localStorage.getItem(HEALTH_DISMISS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed))
        return new Set(parsed.filter((v): v is string => typeof v === "string"));
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

function writeDismissed(set: Set<string>): void {
  try {
    localStorage.setItem(HEALTH_DISMISS_KEY, JSON.stringify([...set]));
  } catch {
    /* ignore */
  }
}

function ConnectionHealthBanner() {
  const navigate = useNavigate();
  const [problems, setProblems] = useState<HealthProblem[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(() => readDismissed());
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next: HealthProblem[] = [];

    // --- ChatGPT-Abo (Claude-Abo wurde entfernt) ---
    try {
      const bundle = await window.api.agent.getProviderConfig();
      const kind = bundle.config.kind;
      const subOpenai =
        kind === "openai" &&
        (bundle.config.openaiAuthMode ?? "api-key") === "subscription";
      if (subOpenai && !bundle.status.ready) {
        next.push({
          domain: "llm",
          signature: `llm:${kind}:${bundle.status.errorMessage ?? "not-ready"}`,
          message: `ChatGPT-Abo ist nicht verbunden — AVA kann gerade keine Anfragen verarbeiten.`,
          fixLabel: "Neu anmelden",
          fix: () => window.api.agent.connectChatgptPlan(),
        });
      }
    } catch {
      /* Status nicht lesbar — kein Banner */
    }

    // --- LinkedIn-Sitzung --- (nur, wenn der Beobachter nicht per
    // Organisationsvorgabe abgeschaltet ist; sonst gibt es nichts zu warnen)
    if (usePolicyStore.getState().policy.features["linkedin.beobachter"] !== false) try {
      const li = await window.api.linkedin.auth.status();
      // Nur warnen, wenn schon mal eine Sitzung bestand (meta != null) und
      // sie jetzt weg ist — sonst (nie verbunden) keine Warnung.
      if (!li.connected && li.meta) {
        next.push({
          domain: "linkedin",
          signature: "linkedin:expired",
          message:
            "LinkedIn-Sitzung abgelaufen — der LinkedIn-Beobachter pausiert, bis du dich neu anmeldest.",
          fixLabel: "Neu anmelden",
          fix: () => window.api.linkedin.auth.openLogin(),
        });
      }
    } catch {
      /* ignore */
    }

    // --- CRM (HubSpot) ---
    try {
      const crm = await window.api.crm.getStatus("hubspot");
      const wasConnected = Boolean(crm.account || crm.lastRefreshedAt);
      if (crm.lastError || (!crm.connected && wasConnected)) {
        next.push({
          domain: "crm",
          signature: `crm:${crm.lastError ?? "disconnected"}`,
          message: "HubSpot-Verbindung gestört — Schreib-/Lesezugriffe schlagen fehl.",
          fixLabel: "Neu verbinden",
          fix: () => window.api.crm.connect("hubspot"),
        });
      }
    } catch {
      /* ignore */
    }

    // --- Weitere Dienste (MCP/A2A): abgelaufener Zugang, Dienst nicht erreichbar ---
    try {
      const dienste = await window.api.mcpDienste.liste();
      for (const d of dienste) {
        if (!d.fehler) continue;
        next.push({
          domain: "dienste",
          signature: `dienste:${d.id}:${d.fehler}`,
          message: `${d.name}: ${d.fehler}. Werkzeuge dieses Dienstes stehen AVA gerade nicht zur Verfügung.`,
          fixLabel: /abgelaufen|abgelehnt|401|403/i.test(d.fehler) ? "Zugang erneuern" : "Neu verbinden",
          fix: () =>
            /abgelaufen|abgelehnt|401|403/i.test(d.fehler ?? "")
              ? Promise.resolve(navigate("/settings/verbindungen#weitere-dienste-section"))
              : window.api.mcpDienste.pruefen(d.id),
        });
      }
    } catch {
      /* ignore */
    }

    setProblems(next);
    // Dismiss-Einträge aufräumen, deren Problem nicht mehr existiert →
    // ein künftiges Wiederauftreten zeigt das Banner erneut.
    setDismissed((prev) => {
      const live = new Set(next.map((p) => p.signature));
      let changed = false;
      const cleaned = new Set<string>();
      for (const s of prev) {
        if (live.has(s)) cleaned.add(s);
        else changed = true;
      }
      if (changed) writeDismissed(cleaned);
      return changed ? cleaned : prev;
    });
  }, [navigate]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 30_000);
    const onFocus = (): void => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const visible = problems.filter((p) => !dismissed.has(p.signature));
  if (visible.length === 0) return null;

  const onDismiss = (sig: string): void => {
    setDismissed((prev) => {
      const nextSet = new Set(prev);
      nextSet.add(sig);
      writeDismissed(nextSet);
      return nextSet;
    });
  };

  const onFix = async (p: HealthProblem): Promise<void> => {
    setBusy(p.signature);
    try {
      await p.fix();
    } catch {
      /* Fehler im Fix-Flow werden im jeweiligen Flow selbst gemeldet */
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  return (
    <>
      {visible.map((p) => (
        <div
          key={p.signature}
          className="upstream-banner"
          role="alert"
          aria-live="assertive"
          style={{ background: "rgba(180,136,0,0.10)" }}
        >
          <span style={{ marginRight: "auto" }}>⚠ {p.message}</span>
          <button
            type="button"
            className="link upstream-banner__retry"
            disabled={busy === p.signature}
            onClick={() => void onFix(p)}
          >
            {busy === p.signature ? "…" : p.fixLabel}
          </button>
          <button
            type="button"
            className="upstream-banner__close"
            aria-label="Hinweis schließen"
            onClick={() => onDismiss(p.signature)}
          >
            <XIcon size={14} />
          </button>
        </div>
      ))}
    </>
  );
}

// v0.1.52 — slim banner under the topbar that surfaces upstream
// reachability problems. v0.1.105 — multi-source. The renderer used to
// see a single ExternalServiceStatus; it now sees an aggregate keyed
// by service id (unternehmensregister, handelsregister). The banner
// shows ONLY when at least one service is unreachable — so on a
// healthy boot it stays hidden and the chrome doesn't shift.
//
// Copy:
//   - Some down: list each unreachable service by friendly name and
//     note that strukturierte Inhalte können langsamer sein (we can
//     fall back to the still-up source).
//   - All down: structured-content producer is paused.
//
// Suppression (BANNER_SUPPRESS_KEY): keyed by the SET of unreachable
// services so dismissing "unternehmensregister" doesn't silence a
// future combined or different outage. The legacy single-bool key is
// migrated on first render so existing users keep their preference.
const BANNER_SUPPRESS_KEY = "ava.upstreamBanner.suppressedSignatures";
const BANNER_SUPPRESS_LEGACY_KEY = "ava.upstreamBanner.suppressed";
const BANNER_DISMISSED_AT_KEY = "ava.upstreamBanner.dismissedAtCheckedAt";

const SERVICE_LABELS: Record<ExternalServiceId, string> = {
  unternehmensregister: "Unternehmensregister.de",
  handelsregister: "Handelsregister.de",
};

/** Stable id for "this exact set of services is currently down".
 *  Used as the suppression key so dismissing one combo doesn't
 *  silence a different future combo. */
function unreachableSignature(s: ExternalServicesStatus): string {
  return Object.values(s.services)
    .filter((svc) => svc.state === "unreachable")
    .map((svc) => svc.service)
    .sort()
    .join(",");
}

function readSuppressedSignatures(): Set<string> {
  try {
    const raw = localStorage.getItem(BANNER_SUPPRESS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((v): v is string => typeof v === "string"));
      }
    }
    // Legacy key migration: a "true" there meant "suppress everything
    // unternehmensregister-related". Migrate as best-effort to the
    // single-service signature so existing users don't regress.
    if (localStorage.getItem(BANNER_SUPPRESS_LEGACY_KEY) === "true") {
      return new Set(["unternehmensregister"]);
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

function writeSuppressedSignatures(set: Set<string>): void {
  try {
    localStorage.setItem(BANNER_SUPPRESS_KEY, JSON.stringify([...set]));
  } catch {
    /* ignore */
  }
}

function ExternalServiceBanner() {
  const [status, setStatus] = useState<ExternalServicesStatus | null>(null);
  const [probing, setProbing] = useState(false);
  /** "we just probed but it's still unreachable" toast. */
  const [stillDownAt, setStillDownAt] = useState<number | null>(null);
  /** Permanently-suppressed signatures (set of comma-joined service ids). */
  const [suppressedSigs, setSuppressedSigs] = useState<Set<string>>(() =>
    readSuppressedSignatures(),
  );
  /** Temporary dismissal — store the max lastCheckedAt across services
   *  at time of dismiss. Banner re-surfaces when ANY service has a
   *  newer lastCheckedAt (a probe ran since dismissal). */
  const [dismissedAt, setDismissedAt] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(BANNER_DISMISSED_AT_KEY);
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void window.api.externalService.getStatus().then((s) => {
      if (!cancelled) setStatus(s);
    });
    const off = window.api.externalService.onStatusChanged((s) => {
      if (!cancelled) {
        setStatus(s);
        setStillDownAt(null);
      }
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  useEffect(() => {
    if (stillDownAt === null) return;
    const id = setTimeout(() => setStillDownAt(null), 4000);
    return () => clearTimeout(id);
  }, [stillDownAt]);

  // Clear temporary dismissal as soon as everything is reachable
  // again — a future outage should re-fire the banner fresh.
  useEffect(() => {
    if (status?.allReachable && dismissedAt !== null) {
      setDismissedAt(null);
      try {
        localStorage.removeItem(BANNER_DISMISSED_AT_KEY);
      } catch {
        /* ignore */
      }
    }
  }, [status?.allReachable, dismissedAt]);

  if (!status) return null;

  const unreachable: ExternalServiceStatus[] = Object.values(
    status.services,
  ).filter((s) => s.state === "unreachable");
  if (unreachable.length === 0) return null;

  const signature = unreachableSignature(status);
  if (suppressedSigs.has(signature)) return null;

  const maxLastCheckedAt = unreachable.reduce<number | null>(
    (acc, svc) =>
      svc.lastCheckedAt && (acc === null || svc.lastCheckedAt > acc)
        ? svc.lastCheckedAt
        : acc,
    null,
  );
  // Temporary dismissal: hide until a fresh probe produces a newer
  // lastCheckedAt across the unreachable set.
  if (
    dismissedAt !== null &&
    maxLastCheckedAt !== null &&
    maxLastCheckedAt <= dismissedAt
  ) {
    return null;
  }

  const allDown = !status.anyReachable;
  const headline = allDown
    ? "Alle Quellen für strukturierte Inhalte nicht erreichbar."
    : `${unreachable.map((s) => SERVICE_LABELS[s.service]).join(" und ")} nicht erreichbar.`;
  const detail = allDown
    ? "Der Producer für strukturierte Inhalte ist pausiert, bis mindestens eine Quelle wieder antwortet. Andere Stages laufen weiter normal."
    : "Strukturierte Inhalte können langsamer sein, da auf die verbleibende Quelle ausgewichen wird. Andere Stages laufen weiter normal.";

  // "letzter Erfolg vor X" — pick the freshest lastReachableAt across
  // the unreachable services so the user gets the most useful hint.
  const freshestLastReachable = unreachable.reduce<number | null>(
    (acc, svc) =>
      svc.lastReachableAt && (acc === null || svc.lastReachableAt > acc)
        ? svc.lastReachableAt
        : acc,
    null,
  );
  const since = freshestLastReachable
    ? formatRelativeMinutes(freshestLastReachable)
    : null;

  const onRetry = async () => {
    if (probing) return;
    setProbing(true);
    try {
      const next = await window.api.externalService.probeNow();
      if (!next.allReachable) {
        setStillDownAt(Date.now());
      }
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="upstream-banner" role="status" aria-live="polite">
      <AlertCircle className="ct-icon-sm" aria-hidden="true" />
      <strong>{headline}</strong>{" "}
      <span>{detail}</span>
      {since && <span className="upstream-banner__since">· {since}</span>}
      <button
        type="button"
        className="link upstream-banner__retry"
        onClick={() => void onRetry()}
        disabled={probing}
        title="Sofort erneut prüfen"
        aria-busy={probing}
      >
        {probing
          ? <><Loader2 className="ct-icon-sm" style={{ animation: "ava-spin 1s linear infinite" }} aria-hidden="true" /> Prüfe…</>
          : <><RefreshCw className="ct-icon-sm" aria-hidden="true" /> Erneut prüfen</>}
      </button>
      {stillDownAt !== null && !probing && (
        <span className="upstream-banner__toast" role="status">
          noch nicht erreichbar
        </span>
      )}
      <button
        type="button"
        className="upstream-banner__close"
        onClick={() => setConfirmOpen((v) => !v)}
        aria-label="Hinweis ausblenden"
        title="Hinweis ausblenden"
      >
        <X className="ct-icon-sm" aria-hidden="true" />
      </button>
      {confirmOpen && (
        <div className="upstream-banner__confirm" role="dialog">
          <p className="upstream-banner__confirm-title">
            Hinweis ausblenden?
          </p>
          <p className="upstream-banner__confirm-body">
            Soll der Hinweis bei der nächsten Hintergrund-Prüfung erneut
            erscheinen können, oder dauerhaft für genau diese Kombination
            ausgeblendet bleiben?
          </p>
          <div className="upstream-banner__confirm-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                const at = maxLastCheckedAt ?? Date.now();
                setDismissedAt(at);
                try {
                  localStorage.setItem(
                    BANNER_DISMISSED_AT_KEY,
                    String(at),
                  );
                } catch {
                  /* ignore */
                }
                setConfirmOpen(false);
              }}
            >
              Bis zur nächsten Prüfung ausblenden
            </button>
            <button
              type="button"
              className="link bad is-inline"
              onClick={() => {
                const next = new Set(suppressedSigs);
                next.add(signature);
                setSuppressedSigs(next);
                writeSuppressedSignatures(next);
                setConfirmOpen(false);
              }}
            >
              Nie wieder für diese Kombination
            </button>
            <button
              type="button"
              className="link"
              onClick={() => setConfirmOpen(false)}
            >
              Abbrechen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function formatRelativeMinutes(ts: number): string {
  const ms = Date.now() - ts;
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `letzter Erfolg vor ${min} Min.`;
  const hours = Math.round(min / 60);
  return `letzter Erfolg vor ${hours} Std.`;
}

function TopBar() {
  // O3 — Organisationsvorgaben: abgeschaltete Module verschwinden aus der Navigation.
  const mailErlaubt = useFeature("mail");
  const workflowsErlaubt = useFeature("workflows");
  // Relevanz-Aggregat: braucht die Funktion UND die Freigabe der
  // Organisation. Beides fehlt = Eintrag verschwindet.
  const relevanzErlaubt = useFeature("relevanz");
  const themaFreigegeben = usePolicyStore(
    (s) => s.policy.relevanzThemaSichtbar !== false,
  );
  const themaSichtbar = relevanzErlaubt && themaFreigegeben;
  // BC7 — "Mit dir geteilte Buying Center" nur, wenn mindestens eine
  // Freigabe existiert (docs/PLAN_BUYING_CENTER.md, 8.3). Ohne Freigaben
  // gibt es den Bereich nicht; ohne Organisationsschalter erst recht nicht.
  const buyingcenterErlaubt = useFeature("buyingcenter");
  const geteilt = useGeteilteBuyingCenter(buyingcenterErlaubt);
  const geteiltSichtbar = buyingcenterErlaubt && (geteilt.data?.items.length ?? 0) > 0;
  // v0.1.546 — Hooks IMMER alle aufrufen (kein Kurzschluss mit ||): sonst
  // aendert sich die Hook-Anzahl, sobald der Beobachter abgeschaltet wird
  // → React-Abbruch, weisser Bildschirm (User-Befund beim Speichern).
  const beobachterOk = useFeature("linkedin.beobachter");
  const watchlistOk = useFeature("linkedin.watchlist");
  const radarOk = useFeature("linkedin.radar");
  const signaleErlaubt = beobachterOk || watchlistOk || radarOk;
  // v0.1.482 — der Signale-Tab ist IMMER sichtbar. Vorher hing er am
  // Master-Schalter und tauchte nach dem Aktivieren erst nach einem
  // Neustart auf (der Focus-Refresh griff bei Same-Window-Toggles nie);
  // Aktivieren/Deaktivieren passiert jetzt direkt auf der Signale-Seite.
  return (
    <header className="topbar">
      {/* v0.1.69 — restored the brand SVG. The gradient text wordmark
       * dropped during the Corporate Trust refresh hid the actual logo.
       * Height is pinned in CSS; the viewBox sets the aspect ratio. */}
      <div className="topbar__brand" aria-label="AVA">
        <img src={logoUrl} alt="" draggable={false} />
      </div>
      <nav className="topbar__nav" aria-label="Hauptnavigation">
        <NavItem to="/chat" label="Chat" />
        <NavItem
          to="/transactions"
          label="Vorgänge"
          subItems={[
            { to: "/transactions", label: "Alle Vorgänge" },
            { to: "/ingest", label: "Importieren" },
            // Workflows und Strecken hängen an derselben Vorgabe; abgeschaltet verschwinden beide.
            ...(workflowsErlaubt ? [{ to: "/workflows", label: "Workflows" }, { to: "/strecken", label: "Strecken" }] : []),
          ]}
        />
        <NavItem
          to="/alle-firmen"
          label="Firmen"
          subItems={[
            { to: "/alle-firmen", label: "Meine Firmen" },
            { to: "/companies", label: "Firmensuche" },
            { to: "/radar", label: "Radar" },
            // "Gerade Thema" nur, wenn die Organisation es zulaesst.
            // Abgeschaltetes wird ausgeblendet, nicht ausgegraut. Dass die
            // Uebersicht erst ab drei Mitgliedern etwas zeigt, erklaert die
            // Seite selbst — das ist ein voruebergehender Zustand und kein
            // Verbot, und sie taucht auf, sobald ein Dritter dazukommt.
            ...(themaSichtbar ? [{ to: "/thema", label: "Gerade Thema" }] : []),
            ...(geteiltSichtbar ? [{ to: "/buying-center/geteilt", label: "Geteilte Buying Center" }] : []),
          ]}
        />
        <NavItem
          to="/alerts"
          label="Meldungen"
          subItems={[
            { to: "/alerts", label: "Aktive Meldungen" },
            ...(mailErlaubt ? [{ to: "/inbox", label: "Mail-Triage" }] : []),
          ]}
        />
        {signaleErlaubt && <NavItem to="/linkedin" label="Signale" />}
        <NavItem to="/settings" label="Einstellungen" />
        <NavItem to="/whoami" label="Status" />
      </nav>
      <div className="topbar__spacer" />
      {/* v0.1.533 — rechter Cluster: einheitliche Hoehe, gleicher Abstand,
          Trenner vor dem Konto. Vorher standen Toggle, Chips, Glocke und
          Konto mit unterschiedlichen Hoehen/Abstaenden dicht aneinander. */}
      <div className="topbar__cluster">
        <KanalHinweis />
        <UsageChip />
        <WatchChip />
        <AlertBell />
        <ThemeToggle />
        <span className="topbar__divider" aria-hidden />
        <UserBadge />
      </div>
    </header>
  );
}

/**
 * Tri-state lightbulb toggle. Click cycles through
 * `light` -> `dark` -> `system`. The icon is the same lucide
 * `Lightbulb` in both modes; its `fill` changes so the active state
 * is obvious. The `title` always names the next state so the user
 * knows what one click will do.
 */
function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(getStoredMode);
  const [resolved, setResolved] = useState<"light" | "dark">(() =>
    resolveTheme(getStoredMode()),
  );

  // Re-resolve on OS preference change while in `system` mode so the
  // app follows along without a manual click.
  useEffect(() => {
    return watchSystemPreference(() => {
      const next = resolveTheme("system");
      setResolved(next);
      applyTheme(next);
    });
  }, []);

  const cycle = (): void => {
    const next: ThemeMode =
      mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
    setMode(next);
    setStoredMode(next);
    const r = resolveTheme(next);
    setResolved(r);
    applyTheme(r);
  };

  const label =
    mode === "system"
      ? `System (gerade ${resolved === "dark" ? "dunkel" : "hell"})`
      : mode === "dark"
        ? "Dunkel"
        : "Hell";
  const next =
    mode === "light" ? "Dunkel" : mode === "dark" ? "System-Vorgabe" : "Hell";

  return (
    <button
      type="button"
      onClick={cycle}
      className={`topbar__theme-toggle topbar__theme-toggle--${resolved}`}
      title={`Modus: ${label}. Klicken für „${next}“.`}
      aria-label={`Farbmodus umschalten: ${label}`}
    >
      <Lightbulb
        className="ct-icon-sm"
        aria-hidden="true"
        fill={resolved === "dark" ? "currentColor" : "none"}
        strokeWidth={resolved === "dark" ? 1.5 : 2}
      />
    </button>
  );
}

interface NavSubItem {
  to: string;
  label: string;
}

function NavItem({
  to,
  label,
  subItems,
}: {
  to: string;
  label: string;
  subItems?: NavSubItem[];
}) {
  // Top-Item ohne Sub-Menü: einfacher Link.
  if (!subItems || subItems.length === 0) {
    return (
      <NavLink
        to={to}
        className={({ isActive }) =>
          "topbar__link" + (isActive ? " topbar__link--active" : "")
        }
      >
        {label}
      </NavLink>
    );
  }
  return <NavItemWithSubMenu to={to} label={label} subItems={subItems} />;
}

/**
 * v0.1.276 — Top-Nav-Item mit Hover-Dropdown.
 *
 * Verhalten:
 *   - Hover öffnet das Sub-Menü mit kurzer Verzögerung (verhindert
 *     Flicker beim schnellen Vorbeiziehen).
 *   - Klick aufs Top-Item navigiert zur Default-Route (`to`).
 *   - Sub-Items sind eigene Links, schließen das Menü beim Klick.
 *   - Esc schließt. Click-Outside schließt.
 *   - Keyboard: Tab fokussiert; Pfeil-runter öffnet, Pfeil hoch/runter
 *     wechselt zwischen Sub-Items, Enter aktiviert, Esc schließt.
 */
function NavItemWithSubMenu({
  to,
  label,
  subItems,
}: {
  to: string;
  label: string;
  subItems: NavSubItem[];
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelTimers = (): void => {
    if (openTimer.current) {
      clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleOpen = (): void => {
    cancelTimers();
    openTimer.current = setTimeout(() => setOpen(true), 80);
  };

  // v0.1.651 — Untermenue nach Navigation schliessen (blieb sonst durch den
  // Fokus des Links offen und ueberlappte andere Header-Menues).
  const menuLocation = useLocation();
  useEffect(() => {
    setOpen(false);
    setActiveIndex(-1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuLocation.pathname]);

  const scheduleClose = (): void => {
    cancelTimers();
    closeTimer.current = setTimeout(() => {
      setOpen(false);
      setActiveIndex(-1);
    }, 150);
  };

  // Click-outside + Esc
  useEffect(() => {
    if (!open) return;
    const onDocClick = (ev: MouseEvent): void => {
      if (
        wrapperRef.current &&
        !wrapperRef.current.contains(ev.target as Node)
      ) {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener("mousedown", onDocClick, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Cleanup Timer beim Unmount
  useEffect(() => () => cancelTimers(), []);

  const onTopKeyDown = (ev: React.KeyboardEvent<HTMLAnchorElement>): void => {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      setOpen(true);
      setActiveIndex(0);
      itemRefs.current[0]?.focus();
    }
  };

  const onItemKeyDown = (
    ev: React.KeyboardEvent<HTMLAnchorElement>,
    idx: number,
  ): void => {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      const next = (idx + 1) % subItems.length;
      setActiveIndex(next);
      itemRefs.current[next]?.focus();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      const next = (idx - 1 + subItems.length) % subItems.length;
      setActiveIndex(next);
      itemRefs.current[next]?.focus();
    } else if (ev.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div
      className="topbar__menu"
      ref={wrapperRef}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
      onBlur={(ev) => {
        // Fokus verlaesst das Menue (z. B. Klick auf einen anderen Header-Punkt) → zu.
        if (!wrapperRef.current?.contains(ev.relatedTarget as Node | null)) {
          setOpen(false);
          setActiveIndex(-1);
        }
      }}
    >
      <NavLink
        to={to}
        className={({ isActive }) =>
          "topbar__link topbar__link--has-sub" +
          (isActive ? " topbar__link--active" : "")
        }
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={onTopKeyDown}
        onFocus={() => setOpen(true)}
      >
        {label}
        <span className="topbar__chev" aria-hidden>
          ▾
        </span>
      </NavLink>
      {open && (
        <div
          className="topbar__submenu"
          role="menu"
          aria-label={`${label} Untermenü`}
        >
          {subItems.map((item, idx) => (
            <NavLink
              key={item.to}
              to={item.to}
              role="menuitem"
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              className={({ isActive }) =>
                "topbar__submenu-item" +
                (isActive ? " topbar__submenu-item--active" : "") +
                (activeIndex === idx ? " topbar__submenu-item--focused" : "")
              }
              onClick={() => {
                setOpen(false);
                setActiveIndex(-1);
              }}
              onKeyDown={(ev) => onItemKeyDown(ev, idx)}
            >
              {item.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

function kurzId(sub: string): string {
  return sub.length > 12 ? `${sub.slice(0, 8)}…` : sub;
}

/** T2 — Kontowechsler: Chip (Name · Tenant), Menue mit bekannten
 *  Konten, "Anderes Konto hinzufuegen", Abmelden, Konto entfernen.
 *  Wechsel und Hinzufuegen starten AVA neu (Konzept: kein Laufzeit-
 *  Wechsel, weil Stores/Producer/Queues am Konto haengen). */
function UserBadge() {
  const auth = useAuthStore();
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState<AccountsSnapshot | null>(null);
  const [relaunching, setRelaunching] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const lade = useCallback(async () => {
    try {
      setSnap(await window.api.accounts.list());
    } catch {
      setSnap(null);
    }
  }, []);
  useEffect(() => {
    void lade();
    return window.api.accounts.onRelaunching(({ sub }) => setRelaunching(sub));
  }, [lade]);
  // Konto loeschen (docs/PLAN_KONTO_LOESCHEN.md, R7): Beim Oeffnen pruefen, ob die
  // gelisteten Konten noch bestehen; geloeschte/deaktivierte verschwinden von diesem
  // Rechner. Ohne Netz bleibt die Liste, wie sie ist.
  const abgleichen = useCallback(async () => {
    try {
      const s = await window.api.accounts.list();
      const fremde = s.accounts.map((a) => a.sub).filter((sub) => sub !== auth.actorId);
      if (fremde.length === 0) return;
      const r = await gatewayFetch<{ entfernt: string[] }>("/v1/konten/status", { method: "POST", body: { subs: fremde }, signal: AbortSignal.timeout(8000) });
      if (!r.entfernt.length) return;
      for (const sub of r.entfernt) await window.api.accounts.nachLoeschungEntfernen(sub).catch(() => undefined);
      await lade();
    } catch {
      // offline oder Gateway alt: Liste unveraendert
    }
  }, [auth.actorId, lade]);
  useEffect(() => {
    if (!open) return;
    void lade();
    void abgleichen();
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, lade, abgleichen]);

  const anzeigeName = auth.name ?? auth.email ?? (auth.actorId ? kurzId(auth.actorId) : "Konto");
  // T3 — tenant_name-Claim (Keycloak-Gruppe) hat Vorrang; ohne Claim:
  // Tenant = eigene ID → "persoenlicher Tenant".
  const tenantName = auth.tenantName ?? snap?.identity?.tenantName ?? null;
  const tenantLabel = tenantName
    ? tenantName
    : auth.tenantId
      ? auth.tenantId === auth.actorId
        ? "persönlicher Tenant"
        : kurzId(auth.tenantId)
      : null;
  const andere = (snap?.accounts ?? []).filter((a) => a.sub !== auth.actorId);

  const wechseln = async (sub: string) => {
    setBusy(true);
    setRelaunching(sub);
    const ok = await window.api.accounts.switch(sub);
    if (!ok) {
      setRelaunching(null);
      setBusy(false);
    }
  };
  const hinzufuegen = async () => {
    setBusy(true);
    setRelaunching("neu");
    await window.api.accounts.addAnother();
  };
  const entfernen = async (a: AccountRecord) => {
    const label = a.email ?? a.name ?? kurzId(a.sub);
    if (
      !window.confirm(
        `Konto ${label} samt aller lokalen Daten (Chats, Profil, Schlüssel, Integrationen) von diesem Gerät entfernen? Daten auf dem Server bleiben erhalten.`,
      )
    )
      return;
    const r = await window.api.accounts.remove(a.sub);
    if (!r.ok) window.alert(`Entfernen fehlgeschlagen: ${r.grund ?? "unbekannt"}`);
    void lade();
  };

  return (
    <div className="topbar__user" ref={rootRef}>
      {relaunching && (
        <div className="account-relaunch" role="status">
          <Loader2 size={16} className="spin" />
          <span>
            {relaunching === "neu"
              ? "AVA startet für die Anmeldung mit einem weiteren Konto neu …"
              : "AVA startet mit dem gewählten Konto neu …"}
          </span>
        </div>
      )}
      <button
        type="button"
        className="topbar__account"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={auth.email ?? undefined}
      >
        <span className="topbar__account-name">{anzeigeName}</span>
        {tenantLabel && (
          <>
            <span className="topbar__user-sep">·</span>
            <span className="topbar__user-tenant" title={tenantLabel ?? undefined}>{tenantLabel}</span>
          </>
        )}
      </button>
      {open && (
        <div className="topbar__submenu topbar__submenu--account" role="menu" aria-label="Konto">
          <div className="account-menu__head">
            <div className="account-menu__name">{anzeigeName}</div>
            {auth.email && auth.email !== anzeigeName && (
              <div className="account-menu__sub">{auth.email}</div>
            )}
            <div className="account-menu__sub">
              Tenant: {tenantLabel ?? "unbekannt"}
            </div>
          </div>
          {andere.length > 0 && (
            <>
              <div className="account-menu__label">Weitere Konten auf diesem Gerät</div>
              {andere.map((a) => (
                <div key={a.sub} className="account-menu__row">
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar__submenu-item"
                    disabled={busy}
                    onClick={() => void wechseln(a.sub)}
                    title="Zu diesem Konto wechseln (AVA startet neu)"
                  >
                    {a.name ?? a.email ?? kurzId(a.sub)}
                    {a.email && a.name && <span className="muted"> · {a.email}</span>}
                  </button>
                  <button
                    type="button"
                    className="account-menu__remove"
                    disabled={busy}
                    onClick={() => void entfernen(a)}
                    title="Konto samt lokalen Daten von diesem Gerät entfernen"
                    aria-label="Konto entfernen"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="topbar__submenu-item"
            disabled={busy}
            onClick={() => void hinzufuegen()}
          >
            Anderes Konto hinzufügen …
          </button>
          <button
            type="button"
            role="menuitem"
            className="topbar__submenu-item topbar__submenu-item--danger"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              void window.api.auth.signOut();
            }}
          >
            Abmelden
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Staging (docs/PLAN_STAGING.md ST5): Hinweis oben rechts, solange das Konto im Kanal staging
 * ist (Angabe des Gateways, nicht des Builds: dieselbe Version wird später Produktion).
 */
function KanalHinweis() {
  const [k, setK] = useState<{ kanal: "prod" | "staging"; testZahlung: boolean } | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void window.api.kanal.get().then(setK).catch(() => undefined);
    void window.api.updater.getStatus().then((s) => setVersion(s.currentVersion)).catch(() => undefined);
    return window.api.kanal.onChanged(setK);
  }, []);
  if (k?.kanal !== "staging") return null;
  return (
    <span
      className="topbar__staging"
      role="status"
      title={k.testZahlung ? "Staging: neue Versionen zuerst, Zahlungen im Stripe-Testmodus." : "Staging: neue Versionen zuerst; deine Daten sind die echten."}
    >
      Staging{version ? ` · v${version}` : ""}
    </span>
  );
}

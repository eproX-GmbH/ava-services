import { InsolvenzBadge, LandBadge, LandFilter, RegisterStatusBadge, registerKennung } from "../components/RegisterStatusBadge";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Search, ChevronLeft, ChevronRight, Building2, Trash2, Pause, Play, Moon, Zap } from "lucide-react";
import { useZustandUebersicht, firmaAktivieren, firmaRuhenLassen, vormerkungWiderrufen, monatsersterText } from "../api/firmen-zustand";
import { AktivierenDialog, type AktivierenAnfrage } from "../components/AktivierenDialog";
import { bestaetigen } from "../components/Bestaetigung";
import { gatewayFetch } from "../api/gateway";
import { listeFehlt } from "../lib/stufen-hinweis";
import { CrmBadgeRow } from "../components/CrmBadge";
import { FirmenLogoVon, LogoZeile } from "../components/FirmenLogo";
import { DiagnosticsPanel } from "../components/DiagnosticsPanel";
import { ProcessingToggle } from "../components/ProcessingToggle";
import { ProcessingFeedButton } from "../components/ProcessingFeedPanel";
import {
  ErneutVerarbeiten,
  type RetryStageId,
} from "../components/RetryStageForm";

// v0.1.395 — „Aus Meine Firmen löschen" ist eine REIN LOKALE Ausblendung:
// die companyId wandert in ein localStorage-Set, die Liste filtert sie raus.
// Transaktionen / Audit / die zugrundeliegenden Daten bleiben unberührt.
const HIDDEN_COMPANIES_KEY = "ava.hiddenCompanies";
function loadHiddenCompanies(): Set<string> {
  try {
    const raw = localStorage.getItem(HIDDEN_COMPANIES_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr)
      ? new Set(arr.filter((x): x is string => typeof x === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}
function persistHiddenCompanies(ids: Set<string>): void {
  try {
    localStorage.setItem(HIDDEN_COMPANIES_KEY, JSON.stringify([...ids]));
  } catch {
    /* localStorage voll / nicht verfügbar — Ausblendung bleibt für die Sitzung */
  }
}

// v0.1.61 — global "all companies" matrix.
//
// One row per distinct company the tenant has ever uploaded; one
// column per producer with the LATEST cell state across every
// transaction that ever included this company. Answers questions the
// per-transaction view can't:
//   "Is Foo GmbH's profile already done somewhere?"
//   "Which companies are still missing a website verdict?"
//
// Server-side aggregation lives in db-gateway/.../companies-matrix.ts;
// this component is a thin paginated viewer with a search box.
//
// Live updates aren't wired yet — react-query's refetchOnFocus picks
// up cell-state changes when the user comes back to the tab. The SSE
// bridge would be a follow-up; in practice users open this view to
// inspect, not to babysit a live run.

type StageState =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "skipped";

interface StageCell {
  state: StageState;
  updatedAt: string | null;
  errorMessage: string | null;
  /** v0.1.429 — Transaktion des Gewinner-Rows (fuer runId = tx:companyId). */
  transactionId?: string | null;
}

/** v0.1.429 — Reaper-Timeout ("kein Lebenszeichen") von echten Fehlern
 *  unterscheiden. Gleicher DB-Zustand (failed), aber andere Bedeutung:
 *  der Schritt wurde nach 30 Min Stille abgebrochen — typisch bei
 *  Infrastruktur-Engpaessen, nicht bei kaputten Firmendaten. */
function isTimeoutCell(cell: StageCell): boolean {
  return (
    cell.state === "failed" &&
    (cell.errorMessage ?? "").startsWith("Zeitüberschreitung")
  );
}

interface CompanyMatrixRow {
  /** v0.1.430 — P2: Verarbeitung fuer diese Firma ausgesetzt. */
  held?: boolean;
  /** Z5 — Stufe der juengsten Aufnahme (klein | mittel | gross) und Preis in Cent. Seit 2026-11-02 nicht mehr in der Liste angezeigt (Joyce). */
  zugang?: { stufe: string; preisCents: number } | null;
  /** P10 — aktiv | ruhend je Nutzer; geplant = Vormerkung zum Monatswechsel. */
  zustand?: "aktiv" | "ruhend";
  geplant?: { zustand: "aktiv" | "ruhend"; ab: string } | null;
  companyId: string;
  name: string;
  location: string;
  lastSeenAt: string;
  registerStatus?: string;
  insolvencyStatus?: string;
  country?: string;
  registerType?: string;
  registerNumber?: string;
  stages: Record<string, StageCell>;
}

interface CompaniesMatrixResponse {
  pageNumber: number;
  pageSize: number;
  count: number;
  companies: CompanyMatrixRow[];
}

// Producer keys — must match db-gateway's PRODUCER_NAMES. Ordered to
// mirror the per-transaction matrix so users see a consistent layout.
const PRODUCERS = [
  "structured-content",
  "company-publication",
  "website",
  "company-profile",
  "company-contact",
  "company-email",
] as const;


const PRODUCER_LABEL: Record<(typeof PRODUCERS)[number], string> = {
  "structured-content": "Struktur",
  "company-publication": "Publikation",
  website: "Website",
  "company-profile": "Profil",
  "company-contact": "Kontakt",
  "company-email": "E-Mail",
};

const STATE_LABEL: Record<StageState, string> = {
  pending: "wartet",
  in_progress: "läuft",
  completed: "fertig",
  failed: "fehlgeschlagen",
  skipped: "übersprungen",
};

/** Map our state taxonomy onto the existing `.dot.<class>` styles
 *  (ok/warn/bad/muted/pending) so the matrix uses the same visual
 *  vocabulary as TransactionDetail. */
const STATE_DOT_CLASS: Record<StageState, string> = {
  completed: "ok",
  in_progress: "warn",
  failed: "bad",
  skipped: "muted",
  pending: "pending",
};

const PAGE_SIZE = 50;
/** Logo links neben Name und Ort/Register: so hoch wie die beiden Zeilen (Grossbuchstabe oben bis Grundlinie unten). */
const LOGO_HOEHE = 32;

export function AllCompanies() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [land, setLand] = useState("");
  // Fokus-Thema gefunden (docs/PLAN_THEMEN.md T5): Schluessel aus den lokalen Themen des Nutzers.
  const [thema, setThema] = useState("");
  const themen = useQuery({ queryKey: ["themen", "liste"], queryFn: () => window.api.themen.list(), staleTime: 60_000 });
  // P10 — aktiv/ruhend: Filter, Kopfzeile, Dialog bei vollem Kontingent.
  const [zustandFilter, setZustandFilter] = useState<"" | "aktiv" | "ruhend">("");
  const uebersicht = useZustandUebersicht();
  const aktivModell = uebersicht.data?.aktivModell === true;
  const [aktivierenAnfrage, setAktivierenAnfrage] = useState<AktivierenAnfrage | null>(null);
  const [zustandMeldung, setZustandMeldung] = useState<string | null>(null);
  const zustandNeuLaden = () => {
    void qc.invalidateQueries({ queryKey: ["companies-matrix"] });
    void qc.invalidateQueries({ queryKey: ["firmen-zustand"] });
  };
  const aktivieren = useMutation({
    mutationFn: async (args: { companyId: string; name: string }) => {
      const r = await firmaAktivieren(args.companyId, { quelle: "liste" });
      if (!r.ok) setAktivierenAnfrage({ companyId: args.companyId, name: args.name, ablehnung: r.ablehnung });
      else if (r.ruhend.includes(args.companyId)) setZustandMeldung(`${args.name} passt gerade nicht ins Kontingent und bleibt ruhend.`);
      else setZustandMeldung(`${args.name} ist aktiv, die Verarbeitung läuft.`);
    },
    onSettled: zustandNeuLaden,
  });
  const ruhenLassen = useMutation({
    mutationFn: async (args: { companyId: string; name: string }) => {
      const ok = await bestaetigen({
        titel: `${args.name} ruhen lassen?`,
        text: "AVA bereitet die Firma dann nicht mehr auf, frischt sie nicht auf und meldet nichts zu ihr. Sie bleibt in deiner Liste mit ihren Grunddaten. Für dein Kontingent zählt sie noch bis Monatsende.",
        bestaetigen: "Ruhen lassen",
      });
      if (!ok) return;
      await firmaRuhenLassen(args.companyId, "sofort", "liste");
      setZustandMeldung(`${args.name} ruht ab jetzt.`);
    },
    onSettled: zustandNeuLaden,
  });
  const widerrufen = useMutation({
    mutationFn: (companyId: string) => vormerkungWiderrufen(companyId),
    onSettled: zustandNeuLaden,
  });
  // v0.1.337 — drill-down panel. Clicking a row opens a side panel with
  // the per-company processing log (pipeline timeline + per-stage errors +
  // live producer diagnostics), mirroring the Vorgänge detail view. The
  // matrix payload already carries everything except the live producer
  // logs (those come over IPC via DiagnosticsPanel), so no extra fetch.
  const [openCompanyId, setOpenCompanyId] = useState<string | null>(null);

  // Debounce the search box — 300ms after the last keystroke we issue
  // the query. Keeps the typing experience snappy without thrashing
  // master-data with one request per keystroke.
  useEffect(() => {
    const id = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [searchInput]);

  const matrix = useQuery<CompaniesMatrixResponse>({
    queryKey: ["companies-matrix", page, search, land, thema, zustandFilter],
    queryFn: () => {
      const qs = new URLSearchParams({
        pageNumber: String(page),
        pageSize: String(PAGE_SIZE),
        ...(search ? { search } : {}),
        ...(land ? { country: land } : {}),
        ...(thema ? { thema } : {}),
        ...(zustandFilter ? { zustand: zustandFilter } : {}),
      });
      return gatewayFetch<CompaniesMatrixResponse>(
        `/v1/companies/matrix?${qs.toString()}`,
      );
    },
    refetchOnWindowFocus: true,
    // 30s polling — cheap enough for a dashboard view, lazy enough that
    // users don't see thrash. Real live updates would need an SSE
    // subscription patching cells in place; deferred to a follow-up.
    refetchInterval: 30_000,
  });

  const totalPages = matrix.data
    ? Math.max(1, Math.ceil(matrix.data.count / matrix.data.pageSize))
    : 1;

  // Workstream C4 — CRM badge fan-out. One POST resolves all visible
  // rows' CompanyCrmLink summaries; rows without any link get no
  // badge, so an empty response is the common case for tenants who
  // never imported from a CRM.
  // v0.1.395 — lokal ausgeblendete Firmen (aus „Meine Firmen" gelöscht).
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(loadHiddenCompanies);
  // v0.1.430 — P2: Verarbeitung pro Firma aussetzen/fortsetzen. Der Hold
  // wirkt zentral am Gateway-Retry-Chokepoint: keine Auto-Retries, kein
  // Resume-Sweep, kein Heartbeat-Wiederbeleben mehr fuer diese Firma.
  const toggleHold = useMutation({
    mutationFn: async (args: { companyId: string; held: boolean }) => {
      if (args.held) {
        await gatewayFetch(`/v1/companies/${encodeURIComponent(args.companyId)}/hold`, {
          method: "DELETE",
        });
      } else {
        await gatewayFetch(`/v1/companies/${encodeURIComponent(args.companyId)}/hold`, {
          method: "PUT",
          body: { reason: "Vom Nutzer pausiert (Firmenuebersicht)" },
        });
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["companies-matrix"] });
    },
  });

  // v0.1.431 — P3: ECHTES Loeschen statt localStorage-Verstecken. Entfernt
  // die Firma aus der eigenen Sicht (Gateway-Tombstone + Purge der eigenen
  // Fortschritts-Zeilen; leergewordene Vorgaenge verschwinden aus der
  // Liste) und raeumt lokale Screenshots auf. Firmen sind geteilte
  // Stammdaten — andere Nutzer sind nicht betroffen.
  const deleteCompany = useMutation({
    mutationFn: async (args: { companyId: string }) => {
      await gatewayFetch(`/v1/companies/${encodeURIComponent(args.companyId)}`, {
        method: "DELETE",
      });
      await window.api.screenshots
        .deleteForCompany(args.companyId)
        .catch(() => undefined);
    },
    onSuccess: () => {
      setOpenCompanyId(null);
      void qc.invalidateQueries({ queryKey: ["companies-matrix"] });
    },
  });

  const hideCompany = (companyId: string, name: string) => {
    if (
      !window.confirm(
        // Der frühere Text sprach davon, dass „ihr Verarbeitungsfortschritt
        // entfernt" werde — das klang nach Datenverlust. Entfernt wird nur
        // die Firma aus der eigenen Übersicht.
        `Du bist dabei, „${name}" aus deiner Übersicht zu entfernen.`,
      )
    )
      return;
    deleteCompany.mutate({ companyId });
  };
  const visibleCompanies = useMemo(
    () => (matrix.data?.companies ?? []).filter((r) => !hiddenIds.has(r.companyId)),
    [matrix.data, hiddenIds],
  );

  const companyIds = useMemo(
    () => visibleCompanies.map((r) => r.companyId),
    [visibleCompanies],
  );
  const crmLinks = useQuery({
    queryKey: ["crm-links-batch", companyIds],
    enabled: companyIds.length > 0,
    queryFn: () =>
      gatewayFetch<{
        links: Record<
          string,
          Array<{ crmType: "HUBSPOT" | "SALESFORCE" | "DYNAMICS" | "CLOSE"; crmDisplayName: string | null }>
        >;
      }>(`/v1/companies/crm-links/batch`, {
        method: "POST",
        body: { companyIds },
      }),
    staleTime: 60_000,
  });

  // Resolve the row backing the open drill-panel from the current page.
  // If the open company scrolled off (page/search change, poll refetch
  // dropping it), close the panel so we never show a stale ghost.
  const openRow = useMemo(
    () =>
      visibleCompanies.find((c) => c.companyId === openCompanyId) ?? null,
    [visibleCompanies, openCompanyId],
  );
  useEffect(() => {
    if (openCompanyId && matrix.data && !openRow) {
      setOpenCompanyId(null);
    }
  }, [openCompanyId, matrix.data, openRow]);

  return (
    <section
      className={
        openCompanyId
          ? "all-companies page all-companies--with-panel"
          : "all-companies page"
      }
    >
      <div className="all-companies__main">
      <header className="ct-page-header all-companies__header">
        <p className="ct-page-header__eyebrow">
          <Building2 className="ct-icon-sm" aria-hidden="true" /> Portfolio
        </p>
        <h2 className="ct-page-header__title">
          <span className="ct-gradient-text">Meine Firmen</span>
        </h2>
        <p className="ct-page-header__lede">
          Status jeder Firma, die du jemals importiert hast, über alle
          Transaktionen hinweg. Eine Zelle zeigt den jüngsten Stand des
          jeweiligen Schritts.
        </p>
        <div className="proc-toggle-bar">
          <ProcessingToggle />
          <ProcessingFeedButton />
        </div>
      </header>

      <div className="all-companies__filters ct-card" style={{ padding: "0.75rem 1rem" }}>
        <div className="all-companies__search-wrap">
          <Search className="ct-icon-sm all-companies__search-icon" aria-hidden="true" />
          <input
            type="search"
            placeholder="Firma suchen…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="all-companies__search"
            aria-label="Nach Firmenname suchen"
          />
        </div>
        <LandFilter
          value={land}
          onChange={(code) => {
            setLand(code);
            setPage(1);
          }}
        />
        {(themen.data ?? []).length > 0 && (
          <select
            value={thema}
            onChange={(e) => {
              setThema(e.target.value);
              setPage(1);
            }}
            aria-label="Fokus-Thema"
            className="land-filter"
            title="Nur Firmen, bei denen dieses Fokus-Thema auf der Website gefunden wurde"
          >
            <option value="">Alle Fokus-Themen</option>
            {(themen.data ?? []).map((t) => (
              <option key={t.id} value={t.schluessel}>
                {t.name} gefunden
              </option>
            ))}
          </select>
        )}
        {aktivModell && uebersicht.data && (
          <div className="segment" role="tablist" aria-label="Zustand">
            {([
              ["", "Alle", uebersicht.data.gesamt],
              ["aktiv", "Aktiv", uebersicht.data.aktiv],
              ["ruhend", "Ruhend", uebersicht.data.ruhend],
            ] as const).map(([wert, label, n]) => (
              <button
                key={wert || "alle"}
                type="button"
                role="tab"
                aria-selected={zustandFilter === wert}
                className={`segment__item${zustandFilter === wert ? " segment__item--aktiv" : ""}`}
                onClick={() => {
                  setZustandFilter(wert);
                  setPage(1);
                }}
              >
                {label}
                <span className="segment__zahl">{n.toLocaleString("de-DE")}</span>
              </button>
            ))}
          </div>
        )}
        {matrix.data && (
          <span className="ct-pill all-companies__count">
            {matrix.data.count.toLocaleString("de-DE")} Firmen
            {search ? ` · „${search}"` : ""}
            {thema ? ` · ${(themen.data ?? []).find((t) => t.schluessel === thema)?.name ?? thema}` : ""}
          </span>
        )}
      </div>

      {aktivModell && uebersicht.data && (uebersicht.data.geplantAktiv.length > 0 || uebersicht.data.geplantRuhend.length > 0 || uebersicht.data.free) && (
        <p className="muted small all-companies__zustand-hinweis">
          {uebersicht.data.free ? `Free: ${uebersicht.data.free.genutzt} von ${uebersicht.data.free.limit} Aktivierungen genutzt. ` : ""}
          {uebersicht.data.geplantRuhend.length > 0 ? `Ab ${monatsersterText(uebersicht.data.naechsterMonat)} ${uebersicht.data.geplantRuhend.length === 1 ? "wird 1 Platz" : `werden ${uebersicht.data.geplantRuhend.length} Plätze`} frei. ` : ""}
          {uebersicht.data.geplantAktiv.length > 0 ? `${uebersicht.data.geplantAktiv.length} ${uebersicht.data.geplantAktiv.length === 1 ? "Firma wird" : "Firmen werden"} ab ${monatsersterText(uebersicht.data.naechsterMonat)} aktiv${uebersicht.data.geplantAktiv.some((g) => g.wartet) ? " (wartet auf einen freien Platz)" : ""}.` : ""}
        </p>
      )}
      {zustandMeldung && (
        <p className="muted small" role="status">
          {zustandMeldung}{" "}
          <button type="button" className="btn btn--leise" onClick={() => setZustandMeldung(null)}>OK</button>
        </p>
      )}
      {aktivierenAnfrage && (
        <AktivierenDialog anfrage={aktivierenAnfrage} onSchliessen={() => setAktivierenAnfrage(null)} onFertig={(m) => setZustandMeldung(m)} />
      )}

      {matrix.isLoading && <p>Wird geladen…</p>}
      {matrix.error && (
        <p className="error">
          Fehler beim Laden: {(matrix.error as Error).message}
        </p>
      )}

      {matrix.data && visibleCompanies.length === 0 && (
        <p className="muted">
          {search
            ? `Keine Firmen passen zu „${search}".`
            : "Du hast noch keine Firmen importiert."}
        </p>
      )}

      {matrix.data && visibleCompanies.length > 0 && (
        <div className="ct-card all-companies__table-card" style={{ padding: 0, overflow: "hidden" }}>
          <table className="matrix all-companies__matrix">
            <thead>
              <tr>
                <th>Firma</th>
                {PRODUCERS.map((p) => (
                  <th key={p}>{PRODUCER_LABEL[p]}</th>
                ))}
                <th title="Jüngster Abschluss einer Verarbeitungsstufe (auch durch die automatische Auffrischung)">Zuletzt verarbeitet</th>
                <th aria-label="Aktionen"></th>
              </tr>
            </thead>
            <tbody>
              {visibleCompanies.map((row) => (
                <tr
                  key={row.companyId}
                  className={`${openCompanyId === row.companyId ? "active" : ""}${row.held ? " held-row" : ""}${row.zustand === "ruhend" ? " ruhend-row" : ""}`}
                  onClick={() => setOpenCompanyId(row.companyId)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenCompanyId(row.companyId);
                    }
                  }}
                  aria-label={`Verarbeitungslog für ${row.name} öffnen`}
                >
                  <td className="matrix-company">
                    <LogoZeile hoehe={LOGO_HOEHE} logo={<FirmenLogoVon companyId={row.companyId} name={row.name} groesse={LOGO_HOEHE} />}>
                    <div className="matrix-company__name logo-zeile__oben">
                    <Link
                      to={`/companies/${row.companyId}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {row.name}
                    </Link>
                    <LandBadge country={row.country} />
                    <RegisterStatusBadge status={row.registerStatus} />
                    <InsolvenzBadge status={row.insolvencyStatus} />
                    <CrmBadgeRow
                      links={crmLinks.data?.links[row.companyId] ?? []}
                    />
                    </div>
                    <div className="muted small matrix-company__meta logo-zeile__unten">
                      <span>
                        {row.location}
                        {registerKennung(row) ? ` · ${registerKennung(row)}` : ""}
                      </span>
                      {aktivModell && row.zustand === "ruhend" && (
                        <span className="zustand-marke zustand-marke--ruhend" title="Ruhend: AVA bereitet diese Firma nicht auf und meldet nichts; sie zählt nicht in deinem Kontingent.">
                          ruhend
                        </span>
                      )}
                      {aktivModell && row.geplant && (
                        <span className="zustand-marke" title={row.geplant.zustand === "aktiv" ? "Wird zum Monatswechsel aktiv" : "Ruht ab dem Monatswechsel"}>
                          ab {monatsersterText(row.geplant.ab)} {row.geplant.zustand}
                          <button
                            type="button"
                            className="zustand-marke__weg"
                            title="Vormerkung zurücknehmen"
                            aria-label={`Vormerkung für ${row.name} zurücknehmen`}
                            onClick={(e) => {
                              e.stopPropagation();
                              widerrufen.mutate(row.companyId);
                            }}
                          >
                            ×
                          </button>
                        </span>
                      )}
                    </div>
                    </LogoZeile>
                  </td>
                  {PRODUCERS.map((p) => {
                    const cell = row.stages[p] ?? {
                      state: "pending" as const,
                      updatedAt: null,
                      errorMessage: null,
                    };
                    return (
                      <td key={p} className="matrix-cell">
                        <span
                          className={`dot ${isTimeoutCell(cell) || listeFehlt(cell.state, cell.errorMessage) ? "timeout" : STATE_DOT_CLASS[cell.state]}`}
                          title={`${PRODUCER_LABEL[p]}: ${isTimeoutCell(cell) ? "Zeitüberschreitung (abgebrochen — kein Datenfehler)" : STATE_LABEL[cell.state]}${cell.updatedAt ? ` (${formatTime(cell.updatedAt)})` : ""}${cell.errorMessage ? `: ${cell.errorMessage}` : ""}`}
                          aria-label={`${PRODUCER_LABEL[p]}: ${STATE_LABEL[cell.state]}`}
                        />
                      </td>
                    );
                  })}
                  <td className="muted">{formatTime(zuletztVerarbeitet(row))}</td>
                  <td className="all-companies__actions">
                    {aktivModell && (
                      <button
                        type="button"
                        className="all-companies__delete"
                        title={row.zustand === "ruhend" ? "Aktivieren (AVA bereitet auf und beobachtet)" : "Ruhen lassen (nur Grunddaten, zählt ab Folgemonat nicht mehr)"}
                        aria-label={row.zustand === "ruhend" ? `${row.name} aktivieren` : `${row.name} ruhen lassen`}
                        disabled={aktivieren.isPending || ruhenLassen.isPending}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (row.zustand === "ruhend") aktivieren.mutate({ companyId: row.companyId, name: row.name });
                          else ruhenLassen.mutate({ companyId: row.companyId, name: row.name });
                        }}
                      >
                        {row.zustand === "ruhend" ? <Zap className="ct-icon-sm" aria-hidden="true" /> : <Moon className="ct-icon-sm" aria-hidden="true" />}
                      </button>
                    )}
                    {row.zustand !== "ruhend" && (
                    <button
                      type="button"
                      className="all-companies__delete"
                      title={
                        row.held
                          ? "Verarbeitung fortsetzen (Auto-Retries wieder erlauben)"
                          : "Verarbeitung aussetzen (keine weiteren Wiederanlaeufe)"
                      }
                      aria-label={
                        row.held
                          ? `Verarbeitung von ${row.name} fortsetzen`
                          : `Verarbeitung von ${row.name} aussetzen`
                      }
                      disabled={toggleHold.isPending}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleHold.mutate({
                          companyId: row.companyId,
                          held: row.held === true,
                        });
                      }}
                    >
                      {row.held ? (
                        <Play className="ct-icon-sm" aria-hidden="true" />
                      ) : (
                        <Pause className="ct-icon-sm" aria-hidden="true" />
                      )}
                    </button>
                    )}
                    <button
                      type="button"
                      className="all-companies__delete"
                      title="Aus der Liste entfernen"
                      aria-label={`${row.name} aus Meine Firmen entfernen`}
                      onClick={(e) => {
                        e.stopPropagation();
                        hideCompany(row.companyId, row.name);
                      }}
                    >
                      <Trash2 className="ct-icon-sm" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <footer className="all-companies__pager">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || matrix.isFetching}
            >
              <ChevronLeft className="ct-icon-sm" aria-hidden="true" />
              Zurück
            </button>
            <span className="muted">
              Seite {matrix.data.pageNumber} von {totalPages}
            </span>
            <button
              type="button"
              onClick={() =>
                setPage((p) => Math.min(totalPages, p + 1))
              }
              disabled={page >= totalPages || matrix.isFetching}
            >
              Weiter
              <ChevronRight className="ct-icon-sm" aria-hidden="true" />
            </button>
          </footer>
        </div>
      )}
      </div>

      {openCompanyId && openRow && (
        <aside className="drill-panel">
          <header>
            <h3>
              {openRow.name}
              <LandBadge country={openRow.country} />
              <RegisterStatusBadge status={openRow.registerStatus} />
              <InsolvenzBadge status={openRow.insolvencyStatus} />
            </h3>
            <button
              type="button"
              className="link"
              onClick={() => setOpenCompanyId(null)}
              aria-label="Log schließen"
            >
              ×
            </button>
          </header>
          <p>
            <Link to={`/companies/${openCompanyId}`}>
              Firmendetails öffnen →
            </Link>
          </p>

          <h4>Pipeline-Verlauf</h4>
          <ol className="timeline">
            {PRODUCERS.map((p) => {
              const cell = openRow.stages[p] ?? {
                state: "pending" as const,
                updatedAt: null,
                errorMessage: null,
              };
              return (
                <li key={p} className={`timeline__item state-${cell.state}`}>
                  <span className="timeline__stage">{PRODUCER_LABEL[p]}</span>
                  <span className={`badge ${STATE_DOT_CLASS[cell.state]}`}>
                    {STATE_LABEL[cell.state]}
                  </span>
                  <span className="muted timeline__time">
                    {cell.updatedAt ? formatTime(cell.updatedAt) : ""}
                  </span>
                </li>
              );
            })}
          </ol>

          {(() => {
            // Per-stage error messages carried in the matrix payload — the
            // latest failure reason for each producer that ended in `failed`.
            // (Full historical error logs are transaction-scoped and live in
            // the Vorgänge detail; here we surface the most recent reason.)
            const failures = PRODUCERS.map((p) => ({
              producer: p,
              cell: openRow.stages[p],
            })).filter(
              (x) => x.cell && (x.cell.state === "failed" || x.cell.errorMessage),
            );
            return (
              <>
                <h4>Fehler ({failures.length})</h4>
                {failures.length === 0 ? (
                  <p className="muted">Keine Fehler. ✓</p>
                ) : (
                  <ul className="event-log">
                    {failures.map(({ producer, cell }) => (
                      <li key={producer}>
                        <strong>{PRODUCER_LABEL[producer]}</strong>{" "}
                        <span className="muted">
                          {cell!.updatedAt ? formatTime(cell!.updatedAt) : ""}
                        </span>
                        <pre>
                          {cell!.errorMessage ?? "(kein Grund angegeben)"}
                        </pre>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            );
          })()}

          {/* v0.1.492 — Retry direkt aus dem Firmen-Drill-Down. Vorher
              war "Erneut versuchen" nur im Vorgangs-Detail versteckt;
              die Matrix-Zellen tragen die transactionId ihres letzten
              Laufs, also koennen wir hier stufen-genau re-dispatchen.
              Firmenname ist vorbefuellt (Pflichtfeld des
              Kontakt-Producers). */}
          {(() => {
            const STAGE_FOR_PRODUCER: Record<
              (typeof PRODUCERS)[number],
              RetryStageId
            > = {
              "structured-content": "structuredContent",
              "company-publication": "companyPublication",
              website: "website",
              "company-profile": "companyProfile",
              "company-contact": "companyContact",
              "company-email": "companyEmail",
            };
            const byStage: Partial<Record<RetryStageId, string>> = {};
            for (const p of PRODUCERS) {
              const tx = openRow.stages[p]?.transactionId;
              if (tx) byStage[STAGE_FOR_PRODUCER[p]] = tx;
            }
            const fallbackTx = Object.values(byStage)[0];
            if (!fallbackTx) {
              return (
                <>
                  <h4>Erneut versuchen</h4>
                  <p className="muted">
                    Kein Verarbeitungs-Vorgang zu dieser Firma bekannt —
                    Neustart erst nach der ersten Verarbeitung möglich.
                  </p>
                </>
              );
            }
            const failed = PRODUCERS.filter(
              (p) => openRow.stages[p]?.state === "failed",
            ).map((p) => STAGE_FOR_PRODUCER[p]);
            return (
              <>
                <h4>Erneut versuchen</h4>
                <ErneutVerarbeiten
                  transactionId={fallbackTx}
                  transactionIdByStage={byStage}
                  companyId={openCompanyId}
                  defaultCompanyName={openRow.name}
                  failedStages={failed}
                  onDispatched={() => {
                    void matrix.refetch();
                  }}
                />
              </>
            );
          })()}

          {/* Live local producer logs + Selenium screenshots. The buffer is
              global per producer (not company-scoped on disk), so we
              pre-seed the filter with this company's id to surface the
              relevant lines; the user can widen it via the panel's
              "show all" toggle. Defaults to the most interesting producer
              (a failed stage first, else structured-content). */}
          {(() => {
            const interesting =
              PRODUCERS.find((p) => openRow.stages[p]?.state === "failed") ??
              PRODUCERS.find((p) => openRow.stages[p]?.state === "in_progress") ??
              PRODUCERS[0];
            // v0.1.429 — Screenshots + Logs sind unter runId = tx:companyId
            // abgelegt. Vorher wurde hier die nackte companyId uebergeben,
            // wodurch der Screenshots-Tab in der Firmenuebersicht NIE etwas
            // fand. Die Matrix liefert jetzt die Gewinner-Transaktion mit.
            const tx =
              openRow.stages[interesting]?.transactionId ??
              PRODUCERS.map((p) => openRow.stages[p]?.transactionId).find(
                (t) => !!t,
              ) ??
              null;
            const diagRunId = tx ? `${tx}:${openCompanyId}` : openCompanyId;
            return (
              <>
                <h4>Diagnose</h4>
                <DiagnosticsPanel
                  runId={diagRunId}
                  producers={[...PRODUCERS]}
                  initialProducer={interesting}
                />
              </>
            );
          })()}
        </aside>
      )}
    </section>
  );
}

/**
 * Juengster Stufen-Zeitstempel der Firma. `lastSeenAt` aus den Stammdaten ist der
 * Start der letzten Transaktion mit dieser Firma; die Auffrischung laeuft ueber
 * den Wiederholungs-Weg derselben Transaktion und bewegte das Datum nie (Patrick
 * 2026-11-03: "keine Folgeverarbeitung", obwohl die Stufen aufgefrischt waren).
 */
function zuletztVerarbeitet(row: CompanyMatrixRow): string {
  let best = "";
  for (const cell of Object.values(row.stages ?? {})) {
    const t = cell?.updatedAt;
    if (t && t > best) best = t;
  }
  return best || row.lastSeenAt;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("de-DE", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

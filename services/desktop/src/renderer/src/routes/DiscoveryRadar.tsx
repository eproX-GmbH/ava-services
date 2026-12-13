// Phase 3 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Radar.
//
// Kandidaten-Tabelle (Zielbild A10): alle OFFENEN Discovery-Kandidaten,
// heisseste zuerst (ICP-Match-Score + Warum-Kurztext), Checkbox-Auswahl
// → Bulk-Import (volle Pipeline, eine Transaktion) ODER Ignorieren.
// Entschiedene Firmen verschwinden aus der Tabelle.
// 2026-11-12 (Wunsch Marc-Antonio): Importieren/Ignorieren auch je Zeile. Jeder
// Klick geht in die Warteschlange im Hauptprozess und die Zeile ist sofort weg;
// entschieden wird gesammelt nach kurzer Pause (Rückgängig bis dahin).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useUsage } from "../api/usage";
import type { OrgShareRow } from "../../../shared/types";
import { RadarActivityIndicator } from "../components/RadarActivityIndicator";
import type { RadarWarteKandidat, RadarWarteStand } from "../../../shared/radar-warteschlange-types";

interface RadarRow {
  discoveryId: string;
  name: string;
  /** DE | AT | CH | UK (docs/PLAN_RADAR_LAENDER.md). */
  land?: string;
  ort: string | null;
  plz: string | null;
  website: string;
  kategorie: string | null;
  quelle: string;
  bereitsInAva: boolean;
  profiliert: boolean;
  matchScore: number | null;
  matchBegruendung: string | null;
}

/** 2026-11-20 — Free-Plan: der Hauptprozess liefert nur die ersten beiden Treffer.
 *  Darunter steht eine kurze, geblurrte Liste aus erfundenen Zeilen: sie verdeckt
 *  keine echten Daten, sondern soll nur neugierig machen. */
const PLATZHALTER: ReadonlyArray<{ name: string; website: string; ort: string; kategorie: string; score: number; warum: string }> = [
  { name: "Muster Maschinenbau GmbH", website: "muster-maschinenbau.de", ort: "00000 Musterstadt", kategorie: "Maschinenbau", score: 88, warum: "Passt zu Branche, Größe und Region deines Idealkundenprofils." },
  { name: "Beispiel Technik AG", website: "beispiel-technik.de", ort: "00000 Beispielort", kategorie: "Elektrotechnik", score: 81, warum: "Wächst gerade und sucht nach passenden Lösungen." },
  { name: "Platzhalter Logistik KG", website: "platzhalter-logistik.de", ort: "00000 Platzhausen", kategorie: "Logistik", score: 74, warum: "Ähnlich wie deine bestehenden Kunden aufgestellt." },
  { name: "Vorlage Holding GmbH", website: "vorlage-holding.de", ort: "00000 Vorlagenstadt", kategorie: "Industrie", score: 67, warum: "Mehrere Signale aus den letzten Wochen sprechen für einen Kontakt." },
];

/** Ergebnis eines Laufs bleibt so lange sichtbar. */
const ERGEBNIS_SICHTBAR_MS = 15 * 60_000;

function alsKandidat(r: RadarRow): RadarWarteKandidat {
  return { discoveryId: r.discoveryId, name: r.name, city: r.ort, plz: r.plz, domain: r.website || null, ...(r.land ? { country: r.land } : {}) };
}

export function DiscoveryRadar(): JSX.Element {
  // Kandidaten aus beobachteten Posts leben seit v0.1.865 im Bereich LinkedIn → Leads;
  // die Liste kommt bereits ohne sie (docs/PLAN_LINKEDIN_LEADS.md L7).
  const [alleRows, setRows] = useState<RadarRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"decide" | "match" | "profile" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warte, setWarte] = useState<RadarWarteStand | null>(null);
  // Ids, die die Warteschlange erfolgreich verlassen haben: bis zum naechsten
  // Neuladen ausgeblendet lassen, sonst tauchte die Zeile kurz wieder auf.
  const [weg, setWeg] = useState<Set<string>>(new Set());
  const zurueckgeholt = useRef<Set<string>>(new Set());
  const vorherIds = useRef<Set<string>>(new Set());
  const warteUebernehmen = useCallback((stand: RadarWarteStand) => {
    const jetzt = new Set(stand.eintraege.map((e) => e.discoveryId));
    const fertig = [...vorherIds.current].filter((id) => !jetzt.has(id) && !zurueckgeholt.current.has(id));
    for (const id of vorherIds.current) if (!jetzt.has(id)) zurueckgeholt.current.delete(id);
    vorherIds.current = jetzt;
    if (fertig.length) setWeg((w) => new Set([...w, ...fertig]));
    setWarte(stand);
  }, []);
  useEffect(() => {
    void window.api.discovery.warteschlange().then(warteUebernehmen);
    return window.api.discovery.onWarteschlange(warteUebernehmen);
  }, [warteUebernehmen]);
  const ausblenden = useMemo(() => new Set([...(warte?.eintraege.map((e) => e.discoveryId) ?? []), ...weg]), [warte, weg]);
  const rows = useMemo(() => alleRows.filter((r) => !ausblenden.has(r.discoveryId)), [alleRows, ausblenden]);
  const [lastImportTx, setLastImportTx] = useState<string | null>(null);
  // Free-Plan: so viele weitere Treffer gibt es (nur die Zahl, keine Daten).
  const [weitereGesperrt, setWeitereGesperrt] = useState(0);
  const [icpGesetzt, setIcpGesetzt] = useState<boolean>(true);
  // v0.1.574 — Radar-Lauf nur mit vollstaendigem ICP.
  const [icpVollstaendig, setIcpVollstaendig] = useState<boolean>(true);
  const [icpFehlend, setIcpFehlend] = useState<string[]>([]);
  const [radarConfig, setRadarConfig] = useState<{
    enabled: boolean;
    intervalHours: 6 | 24 | 168;
    profileSofort?: boolean;
    maxOffeneKandidaten?: number;
    lastRunDetails?: {
      quellen: { osm: number; serp: number; register: number };
      neu: number;
      bereitsBekannt: number;
      serpQueries: string[];
      hinweise: string[];
    } | null;
    lastRunAt: string | null;
    lastOutcome: string | null;
  } | null>(null);
  const [radarRunning, setRadarRunning] = useState(false);
  // O9 — Freigaben aus der Organisation (unabhaengig vom eigenen ICP).
  const [geteilt, setGeteilt] = useState<OrgShareRow[]>([]);
  const [shareBusy, setShareBusy] = useState<string | null>(null);
  const ladeGeteilt = async (): Promise<void> => {
    try {
      const items = await window.api.org.shares("radar_company");
      setGeteilt(items);
      for (const x of items) if (!x.seenAt) void window.api.org.markShare(x.id, "seen");
    } catch {
      setGeteilt([]);
    }
  };
  useEffect(() => {
    void ladeGeteilt();
    return window.api.org.onRequestsChanged(() => void ladeGeteilt());
  }, []);
  const teilen = async (): Promise<void> => {
    if (selected.size === 0 || busy) return;
    setBusy("decide");
    setNotice(null);
    try {
      const r = await window.api.org.shareRadar([...selected]);
      setNotice(`${r.geteilt} Firma${r.geteilt === 1 ? "" : "n"} mit der Organisation geteilt.${r.unbekannt.length ? ` ${r.unbekannt.length} unbekannt.` : ""}`);
      setSelected(new Set());
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const geteiltEntscheiden = async (x: OrgShareRow, decision: "imported" | "dismissed" | "hide"): Promise<void> => {
    setShareBusy(x.id);
    try {
      if (decision !== "hide") {
        const result = await window.api.discovery.decide([{ discoveryId: x.refId, decision }]);
        if ("error" in result) {
          setNotice(result.error);
          return;
        }
        if (decision === "imported") {
          setNotice(
            [
              result.importiert > 0 ? "Firma importiert — Verarbeitung läuft" : result.ohneOrt.length > 0 ? "Nicht importierbar (kein Ort)" : result.ohneZuordnung.length > 0 ? "Nicht importiert: keine passende Firma im Register und keine Website" : "Keine Änderung.",
              ...result.hinweise,
            ].join(" · "),
          );
          setLastImportTx(result.transactionId);
        }
      }
      await window.api.org.markShare(x.id, "dismiss");
      setGeteilt((g) => g.filter((y) => y.id !== x.id));
      if (decision !== "hide") await reload();
    } finally {
      setShareBusy(null);
    }
  };

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, icp, cfg] = await Promise.all([
        window.api.discovery.candidates(),
        window.api.discovery.getIcp(),
        window.api.discovery.getRadarConfig(),
      ]);
      setIcpGesetzt(icp.gesetzt);
      setIcpVollstaendig(icp.vollstaendig !== false);
      setIcpFehlend(icp.fehlend ?? []);
      setRadarConfig(cfg);
      if (!r.ok || !r.candidates) {
        setError(r.error ?? "Kandidaten konnten nicht geladen werden.");
        setRows([]);
      } else {
        setRows(r.candidates);
        setWeitereGesperrt(r.gesperrt?.weitere ?? 0);
        setWeg(new Set());
        setSelected((prev) => {
          const ids = new Set(r.candidates!.map((c) => c.discoveryId));
          return new Set([...prev].filter((id) => ids.has(id)));
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Bulk-Knoepfe und Knoepfe je Zeile gehen beide ueber die Warteschlange: sofort weg.
  const entscheiden = (auswahl: RadarRow[], decision: "imported" | "dismissed"): void => {
    if (auswahl.length === 0) return;
    setNotice(null);
    setLastImportTx(null);
    const ids = new Set(auswahl.map((r) => r.discoveryId));
    setSelected((prev) => new Set([...prev].filter((id) => !ids.has(id))));
    void window.api.discovery.warteschlangeHinzufuegen(auswahl.map(alsKandidat), decision).then(warteUebernehmen);
  };
  const decide = async (decision: "imported" | "dismissed"): Promise<void> => {
    if (selected.size === 0 || busy) return;
    entscheiden(rows.filter((r) => selected.has(r.discoveryId)), decision);
  };
  const zurueckholen = (id: string, wie: "rueckgaengig" | "verwerfen"): void => {
    zurueckgeholt.current.add(id);
    const p = wie === "rueckgaengig" ? window.api.discovery.warteschlangeRueckgaengig(id) : window.api.discovery.warteschlangeVerwerfen(id);
    void p.then(warteUebernehmen);
  };

  const runProfile = async (): Promise<void> => {
    if (busy) return;
    setBusy("profile");
    setNotice(null);
    try {
      const result = await window.api.discovery.profile();
      if ("error" in result) {
        setNotice(result.error);
      } else {
        setNotice(
          `Profil-Lauf: ${result.profiliert} von ${result.betrachtet} Kandidaten profiliert` +
            (result.crawlFehler > 0 ? `, ${result.crawlFehler} Website(s) nicht erreichbar` : "") +
            (result.llmFehler > 0 ? `, ${result.llmFehler} KI-Fehler` : "") +
            ` (${result.dauerSek}s).`,
        );
        await reload();
      }
    } finally {
      setBusy(null);
    }
  };

  const runMatch = async (): Promise<void> => {
    if (busy) return;
    setBusy("match");
    setNotice(null);
    try {
      const result = await window.api.discovery.match();
      if ("error" in result) {
        setNotice(result.error);
      } else {
        setNotice(
          `Match abgeschlossen: ${result.bewertet} von ${result.kandidatenMitProfil} profilierten Kandidaten bewertet.` +
            (result.hinweise.length > 0 ? ` ${result.hinweise.join(" ")}` : ""),
        );
        await reload();
      }
    } finally {
      setBusy(null);
    }
  };

  // Kostenloser Plan: Mini-Profile laufen im Wochenkontingent, der Sofort-Modus entfaellt.
  const usage = useUsage();
  const kostenlos = usage.data !== undefined && usage.data.tier !== "starter" && usage.data.tier !== "pro" && usage.data.tier !== "enterprise";

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.discoveryId));
  const toggleAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.discoveryId)));
  };

  const hotCount = useMemo(
    () => rows.filter((r) => (r.matchScore ?? 0) >= 70).length,
    [rows],
  );

  return (
    <div className="radar-page">
      <div className="radar-head">
        <div>
          <div className="radar-title">
            <h1>Firmen-Radar</h1>
            <RadarActivityIndicator />
          </div>
          <p className="radar-sub">
            Neue Firmen aus deiner Region, die noch nicht in AVA sind —
            heißeste Kandidaten oben. Importieren startet die volle Verarbeitung,
            Ignorieren blendet dauerhaft aus. Beides geht direkt an der Zeile oder
            gesammelt über die Auswahl.
          </p>
        </div>
        <div className="radar-actions">
          <Link to="/icp-assistent" className="proc-toggle radar-icplink">
            ICP bearbeiten
          </Link>
          <button
            className="proc-toggle"
            onClick={() => void reload()}
            disabled={loading || busy !== null}
          >
            Aktualisieren
          </button>
          <button
            className="proc-toggle"
            onClick={() => void runProfile()}
            disabled={busy !== null}
            title="Fehlende Mini-Profile jetzt erstellen (kompletter Backlog; läuft sonst automatisch im Hintergrund) — ICP-Branchen zuerst"
          >
            {busy === "profile" ? "Profiliert…" : "Mini-Profile erstellen"}
          </button>
          <button
            className="proc-toggle"
            onClick={() => void runMatch()}
            disabled={busy !== null || !icpGesetzt}
            title={
              icpGesetzt
                ? "Profilierte Kandidaten gegen dein ICP bewerten"
                : "Erst ICP festlegen (im Chat beschreiben)"
            }
          >
            {busy === "match" ? "Matcht…" : "ICP-Match aktualisieren"}
          </button>
        </div>
      </div>

      {radarConfig && (
        <div className="radar-auto">
          <label className="radar-auto-toggle">
            <input
              type="checkbox"
              checked={radarConfig.enabled}
              onChange={(e) =>
                void window.api.discovery
                  .setRadarConfig({ enabled: e.target.checked })
                  .then((c) => setRadarConfig(c))
              }
            />
            <strong>Automatik</strong> — Radar läuft selbstständig
          </label>
          {!kostenlos && (
          <label
            className="radar-auto-toggle"
            title="Alle offenen Kandidaten so schnell wie möglich profilieren: mehr parallel, Minutentakt. Der Chat behält Vorrang. Braucht entsprechend mehr KI-Aufrufe in kurzer Zeit."
          >
            <input
              type="checkbox"
              checked={radarConfig.profileSofort === true}
              onChange={(e) =>
                void window.api.discovery
                  .setRadarConfig({ profileSofort: e.target.checked })
                  .then((c) => setRadarConfig(c))
              }
            />
            <strong>Sofortige Mini-Profil-Verarbeitung</strong> — Backlog ohne Schonung abarbeiten
          </label>
          )}
          <label
            className="radar-auto-toggle radar-auto-deckel"
            title="Höchstzahl offener, noch nicht entschiedener Kandidaten. Ist sie erreicht, startet kein Scan mehr, bis du Kandidaten importierst oder ignorierst. 0 = unbegrenzt."
          >
            <strong>Offene Kandidaten höchstens</strong>
            <input
              type="number"
              min={0}
              step={50}
              value={radarConfig.maxOffeneKandidaten ?? 300}
              onChange={(e) => setRadarConfig({ ...radarConfig, maxOffeneKandidaten: Math.max(0, Number(e.target.value) || 0) })}
              onBlur={(e) =>
                void window.api.discovery
                  .setRadarConfig({ maxOffeneKandidaten: Math.max(0, Number(e.target.value) || 0) })
                  .then((c) => c && setRadarConfig(c))
              }
            />
            <span className="muted small">{(radarConfig.maxOffeneKandidaten ?? 300) === 0 ? "unbegrenzt" : "0 = unbegrenzt"}</span>
          </label>
          <select
            value={radarConfig.intervalHours}
            disabled={!radarConfig.enabled}
            onChange={(e) =>
              void window.api.discovery
                .setRadarConfig({
                  intervalHours:
                    Number(e.target.value) === 168
                      ? 168
                      : Number(e.target.value) === 6
                        ? 6
                        : 24,
                })
                .then((c) => setRadarConfig(c))
            }
          >
            <option value={6}>4x täglich (Pro)</option>
            <option value={24}>täglich</option>
            <option value={168}>wöchentlich</option>
          </select>
          <button
            className="proc-toggle"
            disabled={radarRunning || busy !== null || !icpVollstaendig}
            onClick={() => {
              setRadarRunning(true);
              setNotice(null);
              void window.api.discovery
                .radarRunNow()
                .then((r) => {
                  setNotice(r.outcome ?? r.error ?? null);
                  return reload();
                })
                .finally(() => setRadarRunning(false));
            }}
            title="Voller Lauf: Scan → Profile → Match → Alerts (dauert einige Minuten)"
          >
            {radarRunning ? "Radar läuft…" : "Jetzt komplett laufen lassen"}
          </button>
          <span className="radar-auto-meta">
            {radarConfig.lastRunAt
              ? `Letzter Lauf: ${new Date(radarConfig.lastRunAt).toLocaleString("de-DE")}${radarConfig.lastOutcome ? ` — ${radarConfig.lastOutcome}` : ""}`
              : "Noch kein Lauf."}
          </span>
          {radarConfig.lastRunDetails && (
            <details className="settings-collapse" style={{ width: "100%" }}>
              <summary>Details zum letzten Lauf</summary>
              <p className="muted small">
                Neu im Bestand: {radarConfig.lastRunDetails.neu} · bereits bekannt: {radarConfig.lastRunDetails.bereitsBekannt}. Ein Scan
                bringt nur Firmen, die noch nicht im geteilten Bestand sind; alles, was du ignoriert oder importiert hast, kommt nicht
                wieder. Mehr Zulauf: weitere Orte oder Branchen im ICP, größerer Radius.
              </p>
              {radarConfig.lastRunDetails.serpQueries.length > 0 && (
                <p className="muted small">Google-Suchen: {radarConfig.lastRunDetails.serpQueries.join(" · ")}</p>
              )}
              {radarConfig.lastRunDetails.hinweise.length > 0 && (
                <ul className="muted small">
                  {radarConfig.lastRunDetails.hinweise.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              )}
            </details>
          )}
        </div>
      )}

      {!icpGesetzt ? (
        <div className="radar-hint">
          Der Radar startet erst mit deinem <strong>Idealkundenprofil</strong> (Ort, Zielbranchen, Beschreibung) —{" "}
          <Link to="/icp-assistent">jetzt einrichten</Link> (Formular) oder
          einfach im <Link to="/chat">Chat</Link> beschreiben, welche Firmen
          deine perfekten Kunden sind.
        </div>
      ) : !icpVollstaendig ? (
        <div className="radar-hint">
          Der Radar startet erst mit vollständigem <strong>Idealkundenprofil</strong>. Es fehlt noch: {icpFehlend.join("; ")} —{" "}
          <Link to="/icp-assistent">ICP ergänzen</Link>.
        </div>
      ) : null}
      {notice && (
        <div className="radar-notice">
          {notice}
          {lastImportTx && (
            <>
              {" "}
              <Link to={`/transactions/${lastImportTx}`}>Zum Vorgang</Link>
            </>
          )}
        </div>
      )}
      {error && <div className="radar-error">{error}</div>}

      {warte && (() => {
        const gescheitert = warte.eintraege.filter((e) => e.status === "fehler");
        return (
          <>
            {gescheitert.length > 0 && (
              <section className="radar-gescheitert">
                <h3>Nicht importiert</h3>
                <p className="muted small">Diese Firmen sind weiter offen. Versuch es erneut, ignoriere sie oder hol sie zurück in die Liste.</p>
                {gescheitert.map((e) => (
                  <div key={e.discoveryId} className="org-row">
                    <div className="org-row__main">
                      <span className="org-row__title">{e.name}</span>
                      <span className="org-row__meta">{[e.city, e.domain].filter(Boolean).join(" · ")}{e.grund ? ` · ${e.grund}` : ""}</span>
                    </div>
                    <div className="org-row__actions">
                      <button type="button" className="btn" onClick={() => void window.api.discovery.warteschlangeErneut(e.discoveryId).then(warteUebernehmen)}>
                        Erneut versuchen
                      </button>
                      <button type="button" className="btn" onClick={() => void window.api.discovery.warteschlangeErneut(e.discoveryId, "dismissed").then(warteUebernehmen)}>
                        Ignorieren
                      </button>
                      <button type="button" className="btn" onClick={() => zurueckholen(e.discoveryId, "verwerfen")}>
                        Zurück in die Liste
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            )}
          </>
        );
      })()}

      {geteilt.length > 0 && (
        <section className="provider-section" style={{ marginTop: "1rem" }}>
          <h3>Von der Organisation geteilt</h3>
          <p className="muted small">
            Kolleginnen und Kollegen empfehlen dir diese Firmen. Sie erscheinen unabhängig von deinem ICP; importieren legt wie
            gewohnt einen Vorgang an.
          </p>
          <div className="org-list">
            {geteilt.map((x) => {
              const k = x.candidate;
              const ort = k ? [k.plz, k.city].filter(Boolean).join(" ") : "";
              return (
                <div key={x.id} className="org-row">
                  <div className="org-row__main">
                    <span className="org-row__title">{k?.name ?? x.refId}</span>
                    <span className="org-row__meta">
                      {[ort, k?.domain, k?.category].filter(Boolean).join(" · ")}
                      {" · geteilt von "}
                      {x.sharedByName ?? `${x.sharedBy.slice(0, 8)}…`}
                      {x.note ? ` · „${x.note}"` : ""}
                    </span>
                  </div>
                  <div className="org-row__actions">
                    <button type="button" className="primary" disabled={shareBusy !== null} onClick={() => void geteiltEntscheiden(x, "imported")}>
                      Importieren
                    </button>
                    <button type="button" className="btn" disabled={shareBusy !== null} onClick={() => void geteiltEntscheiden(x, "dismissed")}>
                      Ignorieren
                    </button>
                    <button type="button" className="btn" disabled={shareBusy !== null} onClick={() => void geteiltEntscheiden(x, "hide")} title="Nur für mich ausblenden">
                      Ausblenden
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {loading ? (
        <div className="radar-empty">Lade Kandidaten…</div>
      ) : rows.length === 0 ? (
        <div className="radar-empty">
          Keine offenen Kandidaten. Starte im <Link to="/chat">Chat</Link>{" "}
          einen Scan: <em>„Finde neue Firmen im Umkreis von 30 km um …"</em> —
          danach Mini-Profile erstellen lassen und hier priorisieren.
        </div>
      ) : (
        <>
          <div className="radar-meta">
            {rows.length + weitereGesperrt} offene Kandidaten
            {hotCount > 0 ? ` · ${hotCount} heiß (Score ≥ 70)` : ""}
            {rows.filter((r) => !r.profiliert).length > 0
              ? ` · ${rows.filter((r) => !r.profiliert).length} ohne Mini-Profil (⧗) — „Mini-Profile erstellen" arbeitet den Rückstand in 25er-Schritten ab`
              : ""}
          </div>
          {weitereGesperrt > 0 && (
            <div className="radar-lockbanner">
              🔒 {weitereGesperrt} weitere Treffer warten — im{" "}
              <Link to="/settings#plan-section">Plan Pro</Link> siehst du die ganze
              Liste mit allen Namen und Begründungen.
            </div>
          )}
          <div className="radar-tablewrap">
            <table className="radar-table">
              <thead>
                <tr>
                  <th className="radar-check">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Alle auswählen"
                    />
                  </th>
                  <th className="radar-aktionen-kopf" aria-label="Aktionen" />
                  <th>Firma</th>
                  <th>Ort</th>
                  <th>Kategorie</th>
                  <th>Score</th>
                  <th>Warum passt sie?</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  return (
                  <tr
                    key={r.discoveryId}
                    className={(r.matchScore ?? 0) >= 70 ? "radar-row radar-hot" : "radar-row"}
                  >
                    <td className="radar-check">
                      <input
                        type="checkbox"
                        checked={selected.has(r.discoveryId)}
                        onChange={() => toggle(r.discoveryId)}
                        aria-label={`${r.name} auswählen`}
                      />
                    </td>
                    <td className="radar-aktionen">
                          <button
                            type="button"
                            className="radar-zeile-import"
                            onClick={() => entscheiden([r], "imported")}
                            title={`${r.name} importieren`}
                          >
                            Importieren
                          </button>
                          <button
                            type="button"
                            className="radar-zeile-ignorieren"
                            onClick={() => entscheiden([r], "dismissed")}
                            title={`${r.name} ignorieren`}
                            aria-label={`${r.name} ignorieren`}
                          >
                            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                            </svg>
                          </button>
                    </td>
                    <td>
                      <div className="radar-name">
                        {r.name}
                        {r.bereitsInAva && (
                          <span
                            className="radar-badge radar-known"
                            title="Diese Firma steht schon in Meine Firmen"
                          >
                            bekannt
                          </span>
                        )}
                      </div>
                      <button
                        className="radar-domain"
                        onClick={() => void window.api.shell.openExternal(`https://${r.website}`)}
                        title={`https://${r.website} im Browser öffnen`}
                      >
                        {r.website}
                      </button>
                    </td>
                    <td>
                      {[r.plz, r.ort].filter(Boolean).join(" ") || "—"}
                      {r.land && r.land !== "DE" && <span className="pill" style={{ marginLeft: 6 }}>{r.land}</span>}
                    </td>
                    <td className="radar-kat">{r.kategorie ?? "—"}</td>
                    <td>
                      {r.matchScore !== null ? (
                        <span
                          className={
                            r.matchScore >= 70
                              ? "radar-score radar-score-hot"
                              : r.matchScore >= 40
                                ? "radar-score radar-score-mid"
                                : "radar-score radar-score-low"
                          }
                        >
                          {r.matchScore}
                        </span>
                      ) : r.profiliert ? (
                        <span className="radar-score radar-score-none" title="Noch nicht gematcht — „ICP-Match aktualisieren“">
                          –
                        </span>
                      ) : (
                        <span
                          className="radar-score radar-score-none"
                          title="Noch kein Mini-Profil — im Chat „Erstelle Mini-Profile“"
                        >
                          ⧗
                        </span>
                      )}
                    </td>
                    <td className="radar-why" title={r.matchBegruendung ?? undefined}>
                      {r.matchBegruendung ?? "—"}
                    </td>
                  </tr>
                  );
                })}
                {weitereGesperrt > 0 &&
                  PLATZHALTER.slice(0, Math.min(PLATZHALTER.length, weitereGesperrt)).map((p, i) => (
                    <tr key={`platzhalter-${i}`} className="radar-row radar-platzhalter" aria-hidden="true">
                      <td className="radar-check">
                        <input type="checkbox" disabled tabIndex={-1} />
                      </td>
                      <td className="radar-aktionen" />
                      <td className="radar-blur">
                        <div className="radar-name">{p.name}</div>
                        <span className="radar-domain">{p.website}</span>
                      </td>
                      <td className="radar-blur">{p.ort}</td>
                      <td className="radar-kat radar-blur">{p.kategorie}</td>
                      <td className="radar-blur">
                        <span className={p.score >= 70 ? "radar-score radar-score-hot" : "radar-score radar-score-mid"}>{p.score}</span>
                      </td>
                      <td className="radar-why radar-blur">{p.warum}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {/* 2026-11-12 — Dock unten im Fenster (Wunsch Joyce): Sammelknoepfe und Rückgängig
       *  bleiben sichtbar, auch tief in der Tabelle. */}
      {(() => {
        const wartend = warte?.eintraege.filter((e) => e.status === "wartet") ?? [];
        const unterwegs = warte?.eintraege.filter((e) => e.status === "laeuft") ?? [];
        const z = warte?.zuletzt ?? null;
        const zeigeErgebnis = !!z && wartend.length === 0 && unterwegs.length === 0 && Date.now() - new Date(z.am).getTime() < ERGEBNIS_SICHTBAR_MS && z.importiert + z.ignoriert > 0;
        if (selected.size === 0 && wartend.length === 0 && unterwegs.length === 0 && !zeigeErgebnis) return null;
        return (
          <div className="radar-dock">
            {(wartend.length > 0 || unterwegs.length > 0 || zeigeErgebnis) && (
              <div className="radar-warte" role="status" aria-live="polite">
                {wartend.slice(0, 5).map((e) => (
                  <span key={e.discoveryId} className="radar-warte__eintrag">
                    {e.name} wird {e.entscheidung === "imported" ? "importiert" : "ignoriert"}
                    <button type="button" className="link-button" onClick={() => zurueckholen(e.discoveryId, "rueckgaengig")}>
                      Rückgängig
                    </button>
                  </span>
                ))}
                {wartend.length > 5 && <span className="radar-warte__eintrag">und {wartend.length - 5} weitere</span>}
                {unterwegs.length > 0 && (
                  <span className="radar-warte__eintrag">
                    {unterwegs.length === 1 ? `${unterwegs[0]!.name} wird verarbeitet …` : `${unterwegs.length} Firmen werden verarbeitet …`}
                  </span>
                )}
                {zeigeErgebnis && z && (
                  <span className="radar-warte__eintrag">
                    ✓ {[z.importiert > 0 ? `${z.importiert} importiert, Verarbeitung läuft` : null, z.ignoriert > 0 ? `${z.ignoriert} ignoriert` : null].filter(Boolean).join(" · ")}
                    {z.transactionId && <Link to={`/transactions/${z.transactionId}`}>Zum Vorgang</Link>}
                  </span>
                )}
                {zeigeErgebnis && z && z.hinweise.length > 0 && (
                  <span className="radar-warte__hinweise">{z.hinweise.join(" · ")}</span>
                )}
              </div>
            )}
            {selected.size > 0 && (
              <div className="radar-bulkbar">
                <span>{selected.size} ausgewählt</span>
                <button className="proc-toggle radar-import" onClick={() => void decide("imported")} disabled={busy !== null}>
                  {`Importieren (${selected.size})`}
                </button>
                <button className="proc-toggle" onClick={() => void decide("dismissed")} disabled={busy !== null}>
                  Ignorieren ({selected.size})
                </button>
                <button
                  className="proc-toggle"
                  onClick={() => void teilen()}
                  disabled={busy !== null}
                  title="Die ausgewählten Firmen erscheinen bei allen Mitgliedern deiner Organisation im Radar"
                >
                  Mit Organisation teilen ({selected.size})
                </button>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}

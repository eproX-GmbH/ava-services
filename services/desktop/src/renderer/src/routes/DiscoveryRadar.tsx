// Phase 3 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Radar.
//
// Kandidaten-Tabelle (Zielbild A10): alle OFFENEN Discovery-Kandidaten,
// heisseste zuerst (ICP-Match-Score + Warum-Kurztext), Checkbox-Auswahl
// → Bulk-Import (volle Pipeline, eine Transaktion) ODER Ignorieren.
// Entschiedene Firmen verschwinden aus der Tabelle.
// 2026-11-12 (Wunsch Marc-Antonio): Importieren/Ignorieren auch je Zeile. Jeder
// Klick geht in die Warteschlange im Hauptprozess und die Zeile ist sofort weg;
// entschieden wird gesammelt nach kurzer Pause (Rückgängig bis dahin).
// 2026-12-22 (Patrick, Joyce): Einstellbar sind nur noch an/aus und bis wann gesucht wird
// (shared/radar-ziel.ts). Websites lesen, bewerten und die Liste auffrischen geschieht von selbst.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useUsage } from "../api/usage";
import type { OrgShareRow } from "../../../shared/types";
import { RadarActivityIndicator } from "../components/RadarActivityIndicator";
import type { RadarWahl, RadarWarteKandidat, RadarWarteStand } from "../../../shared/radar-warteschlange-types";
import { RADAR_OHNE_ENDE, RADAR_PASSEND_AB, RADAR_ZIELE, istPassend, ohnePunkteText, passtBisAufRechtsform, passtOhneZuordnung, passtUndBekannt, ohnePunkteZahlen, radarPausiert, radarStandText, rechtsformStandText, type OhnePunkte, type RadarStand, type RechtsformStand } from "../../../shared/radar-ziel";
import type { AuswahlZeile } from "../../../shared/radar-auswahl";
import { RadarSammelaktion } from "../components/RadarSammelaktion";

interface RadarRow {
  /** Ein Import scheiterte daran, dass sich keine Firma dazu bestimmen liess: der Grund. */
  zuordnungOffen: string | null;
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
  ohnePunkte: OhnePunkte | null;
  ohnePunkteGrund: string | null;
  rechtsformOffen: boolean;
  rechtsformStand: RechtsformStand;
  rechtsformGrund: string | null;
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
/** So oft holt die offene Seite nach, was der Radar tut und ob er wartet (PM-2026-0084). */
const STAND_NACHSEHEN_MS = 30_000;

type Waehlbar = Pick<RadarRow, "discoveryId" | "name" | "ort" | "plz" | "website" | "land">;
function alsKandidat(r: Waehlbar): RadarWarteKandidat {
  return { discoveryId: r.discoveryId, name: r.name, city: r.ort, plz: r.plz, domain: r.website || null, ...(r.land ? { country: r.land } : {}) };
}

export function DiscoveryRadar(): JSX.Element {
  // Kandidaten aus beobachteten Posts leben seit v0.1.865 im Bereich LinkedIn → Leads;
  // die Liste kommt bereits ohne sie (docs/PLAN_LINKEDIN_LEADS.md L7).
  const [alleRows, setRows] = useState<RadarRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"decide" | null>(null);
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
  /** Passende und alle offenen Firmen, ueber den ganzen Bestand gezaehlt (nicht nur die Zeilen). */
  const [zahlen, setZahlen] = useState<{ passende: number; bekannt: number; formUnklar: number; formAusstehend: number; ohneZuordnung: number; gesamtOffen: number; ohnePunkte: string[] }>({ passende: 0, bekannt: 0, formUnklar: 0, formAusstehend: 0, ohneZuordnung: 0, gesamtOffen: 0, ohnePunkte: [] });
  const [sammeln, setSammeln] = useState(false);
  const [icpGesetzt, setIcpGesetzt] = useState<boolean>(true);
  // v0.1.574 — Radar-Lauf nur mit vollstaendigem ICP.
  const [icpVollstaendig, setIcpVollstaendig] = useState<boolean>(true);
  const [icpFehlend, setIcpFehlend] = useState<string[]>([]);
  const [radarConfig, setRadarConfig] = useState<RadarStand | null>(null);
  // Eben entschiedene Firmen zaehlen sofort nicht mehr, auch wenn die Liste noch nicht neu geladen ist.
  const entschieden = useMemo(() => alleRows.filter((r) => ausblenden.has(r.discoveryId)), [alleRows, ausblenden]);
  const passendeOffen = Math.max(0, zahlen.passende - entschieden.filter(istPassend).length);
  const passendeBekannt = Math.max(0, zahlen.bekannt - entschieden.filter(passtUndBekannt).length);
  const formUnklar = Math.max(0, zahlen.formUnklar - entschieden.filter(passtBisAufRechtsform).length);
  const formAusstehend = Math.min(formUnklar, zahlen.formAusstehend);
  const ohneZuordnung = Math.max(0, zahlen.ohneZuordnung - entschieden.filter(passtOhneZuordnung).length);
  const gesamtOffen = Math.max(0, zahlen.gesamtOffen - entschieden.length);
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
              result.importiert > 0 ? "Firma importiert — Verarbeitung läuft" : result.ohneOrt.length > 0 ? "Nicht importierbar (kein Ort)" : result.offene.length > 0 ? `Nicht importiert: ${result.offene[0]!.grund}` : "Keine Änderung.",
              ...(result.offene.length > 0 ? [] : result.hinweise),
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

  /** `leise`: im Hintergrund auffrischen, ohne die Tabelle gegen „Lade …“ zu tauschen. */
  const reload = useCallback(async (leise = false) => {
    if (!leise) setLoading(true);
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
        setZahlen({ passende: r.passende ?? 0, bekannt: r.passendeBekannt ?? 0, formUnklar: r.passendeOhneRechtsform ?? 0, formAusstehend: r.passendeFormAusstehend ?? 0, ohneZuordnung: r.passendeOhneZuordnung ?? 0, gesamtOffen: r.gesamtOffen ?? r.candidates.length, ohnePunkte: r.ohnePunkte ? ohnePunkteZahlen(r.ohnePunkte) : [] });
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

  // Statt der Knoepfe „Aktualisieren“, „Mini-Profile erstellen“ und „ICP-Match aktualisieren“:
  // Sobald das Radar mit einem Schritt fertig ist, zieht die Liste von selbst nach.
  useEffect(() => {
    let vorher: string | null = null;
    let letzterLauf: string | null = null;
    return window.api.discovery.onActivity((s) => {
      // „sucht gerade“ und die Gruende fuer eine Pause: mit jedem Schritt neu holen.
      if (vorher !== s.phase || letzterLauf !== (s.letzterLauf?.at ?? null)) {
        letzterLauf = s.letzterLauf?.at ?? null;
        void window.api.discovery.getRadarConfig().then(setRadarConfig);
      }
      // Neue Firmen gibt es nach einer Suche, neue Punkte nach einer Bewertung.
      if ((vorher === "scan" || vorher === "match") && vorher !== s.phase) void reload(true);
      vorher = s.phase;
    });
  }, [reload]);

  // Eine Pause endet, ohne dass der Radar einen Schritt meldet: den Satz unter dem Schalter nachziehen.
  useEffect(() => {
    const uhr = setInterval(() => {
      if (document.visibilityState === "visible") void window.api.discovery.getRadarConfig().then(setRadarConfig).catch(() => undefined);
    }, STAND_NACHSEHEN_MS);
    return () => clearInterval(uhr);
  }, []);

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Bulk-Knoepfe und Knoepfe je Zeile gehen beide ueber die Warteschlange: sofort weg.
  const entscheiden = (auswahl: Waehlbar[], decision: "imported" | "dismissed"): void => {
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

  const waehlen = (id: string, wahl: RadarWahl): void => {
    void window.api.discovery.warteschlangeWaehlen(id, wahl).then(warteUebernehmen);
  };

  const sammelAusfuehren = (firmen: AuswahlZeile[], aktion: "imported" | "dismissed"): void => {
    setSammeln(false);
    entscheiden(firmen, aktion);
  };
  const alleZurueckholen = (status: "wartet" | "fehler"): void => {
    for (const e of warte?.eintraege ?? []) if (e.status === status) zurueckgeholt.current.add(e.discoveryId);
    void window.api.discovery.warteschlangeAlleRueckgaengig(status).then(warteUebernehmen);
  };
  const ignorierteZurueck = async (): Promise<void> => {
    const r = await window.api.discovery.warteschlangeIgnorierteZurueck();
    if ("error" in r) setNotice(`Das Ignorieren ließ sich nicht zurücknehmen: ${r.error}`);
    else {
      setNotice(`${r.zurueckgeholt} ${r.zurueckgeholt === 1 ? "Firma ist" : "Firmen sind"} wieder in der Liste.`);
      await reload(true);
    }
  };

  const einstellen = (patch: { enabled?: boolean; ziel?: number }): void => {
    void window.api.discovery.setRadarConfig(patch).then((c) => {
      if (c) setRadarConfig(c);
    });
  };

  // Kostenloser Plan: das Radar sucht nicht von selbst, dafuer eine Suche pro Woche auf Knopfdruck.
  const usage = useUsage();
  const kostenlos = usage.data !== undefined && usage.data.tier !== "starter" && usage.data.tier !== "pro" && usage.data.tier !== "enterprise";

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.discoveryId));
  const toggleAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.discoveryId)));
  };

  return (
    <div className="radar-page">
      <div className="radar-head">
        <div>
          <div className="radar-title">
            <h1>Firmen-Radar</h1>
            <RadarActivityIndicator />
          </div>
          <p className="radar-sub">
            Neue Firmen, die zu deinem Idealkundenprofil passen und noch nicht in AVA sind. Die besten stehen oben: Importiere,
            was dich interessiert, und ignoriere den Rest.
          </p>
        </div>
        <Link to="/icp-assistent" className="proc-toggle radar-icplink">
          Idealkundenprofil bearbeiten
        </Link>
      </div>

      {radarConfig && icpVollstaendig && usage.data !== undefined && (
        <div className="radar-auto">
          {kostenlos ? (
            <>
              <button
                className="proc-toggle radar-import"
                disabled={radarRunning || busy !== null}
                onClick={() => {
                  setRadarRunning(true);
                  setNotice(null);
                  void window.api.discovery
                    .radarRunNow()
                    .then((r) => {
                      setNotice(r.outcome ?? r.error ?? null);
                      return reload(true);
                    })
                    .finally(() => setRadarRunning(false));
                }}
              >
                {radarRunning ? "Radar sucht …" : "Jetzt suchen"}
              </button>
              <span className="radar-auto-meta">Im kostenlosen Plan geht eine Suche pro Woche. Im Plan Pro sucht der Radar von selbst.</span>
            </>
          ) : (
            <>
              <label className="wf-switch radar-schalter">
                <input type="checkbox" role="switch" checked={radarConfig.enabled} onChange={(e) => einstellen({ enabled: e.target.checked })} />
                <span>{radarConfig.enabled ? "Radar an" : "Radar aus"}</span>
              </label>
              {radarConfig.enabled && (
                <label className="radar-ziel">
                  <span>Suchen,</span>
                  <select value={radarConfig.ziel} onChange={(e) => einstellen({ ziel: Number(e.target.value) })}>
                    {/* Im Chat geht jede Zahl; ein eigener Wert bleibt hier sichtbar. */}
                    {[...new Set([...RADAR_ZIELE, ...(radarConfig.ziel > 0 ? [radarConfig.ziel] : [])])]
                      .sort((a, b) => a - b)
                      .map((n) => (
                        <option key={n} value={n}>
                          bis {n} passende Firmen offen sind
                        </option>
                      ))}
                    <option value={RADAR_OHNE_ENDE}>ohne Ende</option>
                  </select>
                </label>
              )}
              <p className={`radar-stand${radarConfig.enabled && radarPausiert(radarConfig.ziel, passendeOffen) ? " radar-stand--pause" : ""}`} role="status">
                {loading ? "Lade …" : radarStandText({ ...radarConfig, passende: passendeOffen })}
              </p>
            </>
          )}
        </div>
      )}

      {!icpGesetzt ? (
        <div className="radar-hint">
          Der Radar startet, sobald in deinem <strong>Idealkundenprofil</strong> ein Kriterium steht, zum Beispiel Branche, Größe oder Rechtsform:{" "}
          <Link to="/icp-assistent">jetzt einrichten</Link> (Formular) oder
          einfach im <Link to="/chat">Chat</Link> beschreiben, welche Firmen
          deine perfekten Kunden sind.
        </div>
      ) : !icpVollstaendig ? (
        <div className="radar-hint">
          Im <strong>Idealkundenprofil</strong> fehlt noch {icpFehlend.join("; ")}: <Link to="/icp-assistent">jetzt ergänzen</Link>.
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
                <p className="muted small">Diese Firmen sind weiter offen. Wähl die richtige aus, versuch es erneut oder ignoriere sie.</p>
                {gescheitert.length > 1 && (
                  <button type="button" className="btn" onClick={() => alleZurueckholen("fehler")}>
                    Alle {gescheitert.length} zurück in die Liste
                  </button>
                )}
                {gescheitert.map((e) => (
                  <div key={e.discoveryId} className="org-row">
                    <div className="org-row__main">
                      <span className="org-row__title">{e.name}</span>
                      <span className="org-row__meta">{[e.city, e.domain].filter(Boolean).join(" · ")}</span>
                      {e.grund && <span className="radar-grund">{e.grund}</span>}
                      {e.auswahl && e.auswahl.length > 0 && (
                        <div className="radar-wahl" role="group" aria-label={`Welche Firma ist ${e.name}?`}>
                          {e.auswahl.map((f) => (
                            <button key={f.companyId} type="button" className="btn radar-wahl__firma" onClick={() => waehlen(e.discoveryId, { companyId: f.companyId, name: f.name, ort: f.ort })}>
                              <span>{f.name}</span>
                              {f.ort && <span className="muted">{f.ort}</span>}
                            </button>
                          ))}
                          {e.domain && (
                            <button type="button" className="btn radar-wahl__firma" onClick={() => waehlen(e.discoveryId, "website")}>
                              <span>Keine davon</span>
                              <span className="muted">über {e.domain} anlegen</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="org-row__actions">
                      {!e.auswahl?.length && (
                        <button type="button" className="btn" onClick={() => void window.api.discovery.warteschlangeErneut(e.discoveryId).then(warteUebernehmen)}>
                          Erneut versuchen
                        </button>
                      )}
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
          {radarConfig?.enabled
            ? "Noch keine offenen Firmen. Sobald der Radar etwas findet, erscheint es hier von selbst."
            : "Keine offenen Firmen. Schalte den Radar ein, oder bitte mich im Chat: „Finde neue Firmen im Umkreis von 30 km um …“"}
        </div>
      ) : (
        <>
          <div className="radar-listenkopf">
            <div>
              <h2>
                Passende Firmen (Score ab {RADAR_PASSEND_AB}): {passendeOffen.toLocaleString("de-DE")} neu, {passendeBekannt.toLocaleString("de-DE")} bereits bekannt
              </h2>
              <p className="radar-meta">
                {gesamtOffen.toLocaleString("de-DE")} offene Firmen insgesamt
                {!kostenlos && gesamtOffen > rows.length ? `, die besten ${rows.length} siehst du hier` : ""}.
                {formUnklar > 0
                  ? ` Bei ${formUnklar} weiteren, die sonst passen, steht die Rechtsform nicht fest${formAusstehend > 0 ? ` (${formAusstehend === formUnklar ? "die Prüfung steht noch aus" : `bei ${formAusstehend} steht die Prüfung noch aus`})` : ""}.`
                  : ""}
                {ohneZuordnung > 0
                  ? ` ${ohneZuordnung === 1 ? "Eine weitere passt, ließ sich aber keiner Firma" : `${ohneZuordnung} weitere passen, ließen sich aber keiner Firma`} eindeutig zuordnen: Klick auf „Importieren“, dann wählst du sie aus.`
                  : ""}
                {zahlen.ohnePunkte.length > 0 ? ` Ohne Punkte: ${zahlen.ohnePunkte.join(", ")}.` : ""}
              </p>
            </div>
            {!kostenlos && usage.data !== undefined && (
              <button type="button" className="proc-toggle" onClick={() => setSammeln(true)}>
                Sammelaktion
              </button>
            )}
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
                    className={(r.matchScore ?? 0) >= RADAR_PASSEND_AB && !r.rechtsformOffen ? "radar-row radar-hot" : "radar-row"}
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
                        {r.zuordnungOffen && (
                          <span className="radar-badge radar-known" title={`Beim letzten Versuch: ${r.zuordnungOffen}.`}>
                            nicht zugeordnet
                          </span>
                        )}
                        {r.rechtsformOffen && r.matchScore !== null && (
                          <span
                            className="radar-badge radar-known"
                            title={`Dein Idealkundenprofil verlangt eine bestimmte Rechtsform. ${r.rechtsformStand === "ausstehend" ? "Bei dieser Firma ist das Impressum noch nicht gelesen" : rechtsformStandText(r.rechtsformStand, r.rechtsformGrund)}.`}
                          >
                            {r.rechtsformStand === "ausstehend" ? "Rechtsform wird geprüft" : "Rechtsform unklar"}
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
                      ) : (
                        <span className="radar-score radar-score-none" aria-label="keine Punkte">
                          –
                        </span>
                      )}
                    </td>
                    <td className={r.matchBegruendung ? "radar-why" : "radar-why radar-why--ohne"} title={r.matchBegruendung ?? undefined}>
                      {r.matchBegruendung ?? (r.ohnePunkte ? ohnePunkteText(r.ohnePunkte, r.ohnePunkteGrund) : "—")}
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
      {sammeln && <RadarSammelaktion ausblenden={ausblenden} onSchliessen={() => setSammeln(false)} onAusfuehren={sammelAusfuehren} />}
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
                {wartend.length > 1 && (
                  <button type="button" className="btn" onClick={() => alleZurueckholen("wartet")}>
                    Alle zurücknehmen
                  </button>
                )}
                {unterwegs.length > 0 && (
                  <span className="radar-warte__eintrag">
                    {unterwegs.length === 1 ? `${unterwegs[0]!.name} wird verarbeitet …` : `${unterwegs.length} Firmen werden verarbeitet …`}
                  </span>
                )}
                {zeigeErgebnis && z && (
                  <span className="radar-warte__eintrag">
                    ✓ {[z.importiert > 0 ? `${z.importiert} importiert, Verarbeitung läuft` : null, z.ignoriert > 0 ? `${z.ignoriert} ignoriert` : null].filter(Boolean).join(" · ")}
                    {z.ruecknehmbar && z.ignoriert > 0 && (
                      <button type="button" className="btn" onClick={() => void ignorierteZurueck()}>
                        Ignorieren zurücknehmen
                      </button>
                    )}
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

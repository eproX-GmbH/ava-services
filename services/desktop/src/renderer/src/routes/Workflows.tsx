// W3 — Workflows: Liste + Offene Freigaben (docs/PLAN_WORKFLOWS.md §7).
// AVA baut Workflows im Chat; hier: Ueberblick, starten, pausieren,
// Freigaben entscheiden, in den Editor wechseln.

import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { unvollstaendigKurz, unvollstaendigText, zielVerfehltText, type OrgWorkflowRow, type WorkflowApproval, type WorkflowExecution, type WorkflowImportVorschau, type WorkflowListEntry, type WorkflowOffeneFirma, type WorkflowProgressFrame, type WorkflowTrigger, type WorkflowZiel } from "../../../shared/workflow-types";
import { ArrowRightIcon, PlayIcon, TriggerIcon } from "../components/workflow-icons";
import { bestaetigen } from "../components/Bestaetigung";

const TAGE = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

/** Ereignis-Ausloeser in Nutzersprache statt als Schluessel ("radar.newHot"). */
const EREIGNIS_TEXT: Record<string, string> = {
  "radar.newHot": "bei neuem heißen Radar-Treffer",
  "radar.erstlauf": "nach dem ersten Radar-Lauf",
  "mail.inbound": "bei eingehender Mail",
  "alert.created": "bei neuer Meldung",
  "import.finished": "nach abgeschlossenem Import",
  "linkedin.lead": "bei neuem LinkedIn-Lead",
  "dienst.ereignis": "wenn ein verbundener Dienst etwas meldet",
  "strecke.aktivitaet": "wenn in einer Kontaktstrecke etwas festgehalten wird",
};

/** Wochentage kompakt: zusammenhaengende Folgen ab drei Tagen als Spanne ("Mo–Fr"). */
function tageText(weekdays: number[]): string {
  const reihenfolge = [1, 2, 3, 4, 5, 6, 0];
  const an = reihenfolge.map((d) => weekdays.includes(d));
  const teile: string[] = [];
  for (let i = 0; i < 7; ) {
    if (!an[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < 7 && an[j + 1]) j++;
    if (j - i >= 2) teile.push(`${TAGE[reihenfolge[i]!]}–${TAGE[reihenfolge[j]!]}`);
    else for (let k = i; k <= j; k++) teile.push(TAGE[reihenfolge[k]!]!);
    i = j + 1;
  }
  return teile.join(", ");
}

export function triggerText(t: WorkflowTrigger): string {
  if (t.kind === "manual") return "manuell";
  if (t.kind === "chat") return "per Chat";
  if (t.kind === "event") return EREIGNIS_TEXT[t.event] ?? `Ereignis: ${t.event}`;
  if (t.intervalMinutes) return t.intervalMinutes % 1440 === 0 ? `alle ${t.intervalMinutes / 1440} Tag(e)` : t.intervalMinutes % 60 === 0 ? `alle ${t.intervalMinutes / 60} Std.` : `alle ${t.intervalMinutes} Min.`;
  if (t.at) {
    const teilweise = t.weekdays && t.weekdays.length > 0 && t.weekdays.length < 7;
    const zeit = teilweise ? `${tageText(t.weekdays!)} ${t.at} Uhr` : `täglich ${t.at} Uhr`;
    return t.nachholen ? `${zeit}, nachholen` : zeit;
  }
  return "Zeitplan";
}

/** Womit ein Lauf gestartet wurde, in Nutzersprache (statt "schedule", "manual" …). */
export function ausloeserText(trigger: WorkflowExecution["trigger"], nachgeholt?: string): string {
  if (trigger === "schedule") return nachgeholt ? "Zeitplan (nachgeholt)" : "Zeitplan";
  return trigger === "test" ? "Trockenlauf" : trigger === "event" ? "Ereignis" : trigger === "chat" ? "Chat" : "manuell";
}

/** Zeitpunkt nah am Heute lesbar: "heute, 10:02", "morgen, 10:00", sonst Datum. */
export function zeitpunktText(iso: string): string {
  const d = new Date(iso);
  const tag = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((tag(d) - tag(new Date())) / 86_400_000);
  const uhr = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  if (diff === 0) return `heute, ${uhr}`;
  if (diff === 1) return `morgen, ${uhr}`;
  if (diff === -1) return `gestern, ${uhr}`;
  return d.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
}

export function statusPill(status: string, ziel?: WorkflowZiel | null, unvollstaendig?: WorkflowOffeneFirma[] | null): JSX.Element {
  // Durchgelaufen, aber weniger als bestellt: nicht gruen (PM-2026-0114).
  const verfehlt = zielVerfehltText(status, ziel);
  if (verfehlt) return <span className="pill pill--paused" title={ziel?.hinweis}>{verfehlt}</span>;
  // Durchgelaufen, aber bei Firmen fehlt ein Schritt: ebenso (PM-2026-0123).
  const fehlt = status === "success" ? unvollstaendigKurz(unvollstaendig) : null;
  if (fehlt) return <span className="pill pill--paused" title={unvollstaendigText(unvollstaendig, 10) ?? undefined}>{fehlt}</span>;
  const cls = status === "success" ? "pill--connected" : status === "error" ? "pill--error" : status === "running" ? "pill--polling" : status === "paused" || status === "waiting" ? "pill--paused" : "pill--connecting";
  const label = status === "success" ? "erfolgreich" : status === "error" ? "Fehler" : status === "running" ? "läuft" : status === "paused" ? "wartet auf Freigabe" : status === "waiting" ? "wartet auf Vorgang" : status === "cancelled" ? "abgebrochen" : status;
  return <span className={`pill ${cls}`}>{label}</span>;
}

/** Firmenauswahl vor dem Start: jeder Workflow-Lauf gilt fuer genau eine Firma. */
export function FirmenAuswahl({
  onWahl,
  onAbbruch,
  onMehrere,
}: {
  onWahl: (f: { companyId: string; name: string } | null) => void;
  onAbbruch: () => void;
  /** Optional: mehrere Firmen auf einmal (je Firma ein Lauf). */
  onMehrere?: (f: Array<{ companyId: string; name: string }>) => void;
}): JSX.Element {
  const [q, setQ] = useState("");
  const [kandidaten, setKandidaten] = useState<Array<{ companyId: string; name: string; ort: string | null }>>([]);
  const [gewaehlt, setGewaehlt] = useState<Map<string, string>>(new Map());
  const [fehler, setFehler] = useState<string | null>(null);
  const [laedt, setLaedt] = useState(false);
  const suchen = async (): Promise<void> => {
    if (q.trim().length < 2) return;
    setLaedt(true);
    setFehler(null);
    try {
      const r = await window.api.workflows.resolveCompany(q.trim());
      if (r.error) setFehler(r.error);
      setKandidaten(r.kandidaten ?? []);
    } finally {
      setLaedt(false);
    }
  };
  return (
    <div className="ct-card wf-firma">
      <h3>Für welche Firma?</h3>
      <p className="muted small">Jeder Lauf bezieht sich auf genau eine Firma; ihr vollständiger Kontext (Stammdaten, Profil, Finanzen, Kontakte, CRM) liegt dem Lauf vor.</p>
      <div className="telegram-row">
        <input
          className="telegram-input"
          placeholder="Firmenname suchen"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void suchen();
          }}
          autoFocus
        />
        <button type="button" className="btn" disabled={laedt || q.trim().length < 2} onClick={() => void suchen()}>
          Suchen
        </button>
        <button type="button" className="link" onClick={onAbbruch}>
          Abbrechen
        </button>
      </div>
      {fehler && <p className="muted small warn">{fehler}</p>}
      {kandidaten.length > 0 && (
        <div className="org-list">
          {kandidaten.map((k) => (
            <div key={k.companyId} className="org-row">
              {onMehrere && (
                <input
                  type="checkbox"
                  checked={gewaehlt.has(k.companyId)}
                  onChange={(e) =>
                    setGewaehlt((m) => {
                      const n = new Map(m);
                      if (e.target.checked) n.set(k.companyId, k.name);
                      else n.delete(k.companyId);
                      return n;
                    })
                  }
                  aria-label={`${k.name} auswählen`}
                />
              )}
              <button type="button" className="org-row__main wf-run" onClick={() => onWahl({ companyId: k.companyId, name: k.name })}>
                <span className="org-row__title">{k.name}</span>
                <span className="org-row__meta">{k.ort ?? k.companyId}</span>
              </button>
            </div>
          ))}
        </div>
      )}
      {onMehrere && gewaehlt.size > 0 && (
        <div className="org-actions">
          <button type="button" className="primary" onClick={() => onMehrere([...gewaehlt.entries()].map(([companyId, name]) => ({ companyId, name })))}>
            Für {gewaehlt.size} Firmen starten (je Firma ein Lauf)
          </button>
        </div>
      )}
      <p className="muted small">
        Ohne Firmenbezug starten (nur für Workflows mit Einstellung „ohne Firma“):{" "}
        <button type="button" className="link" onClick={() => onWahl(null)}>
          ohne Firma
        </button>
      </p>
    </div>
  );
}

/** Inhalt des Dialogs vor dem Import: was der Workflow tut, was er braucht, was fest darin steht. */
export function ImportVorschau({ v }: { v: WorkflowImportVorschau }): JSX.Element {
  const schreibend = v.schritte.filter((s) => s.schreibt && !s.aus).length;
  const punkte = [...v.voraussetzungen, ...v.angaben, ...v.maengel];
  return (
    <div className="wf-import">
      <div className="wf-import__inhalt">
        {v.beschreibung && <p>{v.beschreibung}</p>}
        <dl className="wf-import__eckdaten">
          <dt>Auslöser</dt>
          <dd>
            {triggerText(v.ausloeser)}
            {v.pausiert ? " (bleibt pausiert, bis du ihn einschaltest)" : ""}
          </dd>
          <dt>Schritte</dt>
          <dd>
            <ol className="wf-import__schritte">
              {v.schritte.map((s, i) => (
                <li key={i}>
                  {s.name}
                  {s.aus ? <span className="muted"> · abgeschaltet</span> : s.schreibt ? <span className="muted"> · schreibt</span> : null}
                </li>
              ))}
            </ol>
          </dd>
          {v.weitere.length > 0 && (
            <>
              <dt>Dazu</dt>
              <dd>{v.weitere.join(", ")}</dd>
            </>
          )}
        </dl>
        {punkte.length > 0 && (
          <div className="wf-import__hinweise">
            <strong>Darauf achten</strong>
            <ul>
              {punkte.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <p>{schreibend > 0 ? "Schreibende Schritte fragen dich bei jedem Lauf, bis du sie freigibst. " : ""}Importiere nur Dateien von Personen, denen du vertraust.</p>
    </div>
  );
}

export function Workflows(): JSX.Element {
  const [rows, setRows] = useState<WorkflowListEntry[]>([]);
  const [approvals, setApprovals] = useState<WorkflowApproval[]>([]);
  const [orgRows, setOrgRows] = useState<Array<OrgWorkflowRow & { vonMir: boolean }>>([]);
  const [vorlagen, setVorlagen] = useState<Array<{ id: string; name: string; description: string; verfuegbar: boolean; fehlendeTools: string[]; trigger: string }>>([]);
  const [vorlagenOffen, setVorlagenOffen] = useState(false);
  // Erst nach dem ersten Laden entscheiden, ob die Vorlagen aufgeklappt starten:
  // vorher ist die Liste immer leer, und das Aufklappen blieb dann fuer immer stehen.
  const [geladen, setGeladen] = useState(false);
  // Organisation vorhanden? → Liste der geteilten Workflows laedt ohne Fehler.
  const [inOrg, setInOrg] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const navigate = useNavigate();
  // Von der Heute-Liste direkt zur gemeinten Freigabe (`?freigabe=<id>`): hinrollen und hervorheben.
  const gemeint = useSearchParams()[0].get("freigabe");
  const gemeinteZeile = useCallback((el: HTMLDivElement | null) => el?.scrollIntoView({ block: "center" }), []);

  const reload = useCallback(async () => {
    try {
      const [r, a] = await Promise.all([window.api.workflows.list(), window.api.workflows.approvals("open")]);
      setRows(r);
      setApprovals(a);
      const o = await window.api.workflows.orgList();
      setInOrg(!o.error);
      setOrgRows(o.items ?? []);
      setVorlagen(await window.api.workflows.templates());
      setGeladen(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void reload();
    return window.api.workflows.onProgress((f: WorkflowProgressFrame) => {
      if (f.kind === "execution-started" || f.kind === "execution-finished" || f.kind === "approval-open" || f.kind === "approvals-changed") void reload();
    });
  }, [reload]);

  const [firmaFuer, setFirmaFuer] = useState<{ id: string; dryRun: boolean } | null>(null);

  const run = async (id: string, dryRun: boolean): Promise<void> => {
    // Jeder Lauf gilt fuer eine Firma: erst waehlen.
    setFirmaFuer({ id, dryRun });
  };

  const starte = async (id: string, dryRun: boolean, firma: { companyId: string; name: string } | null): Promise<void> => {
    setBusy(id);
    setNotice(null);
    setFirmaFuer(null);
    try {
      const r = await window.api.workflows.run(id, { dryRun, ...(firma ? { companyId: firma.companyId, companyName: firma.name } : {}) });
      setNotice(r.error ?? (dryRun ? `Trockenlauf gestartet${firma ? ` für ${firma.name}` : ""}.` : `Workflow gestartet${firma ? ` für ${firma.name}` : ""}.`));
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const toggle = async (row: WorkflowListEntry): Promise<void> => {
    await window.api.workflows.patch(row.id, { enabled: !row.enabled });
    void reload();
  };

  const remove = async (row: WorkflowListEntry): Promise<void> => {
    if (!window.confirm(`Workflow „${row.name}“ samt Lauf-Historie löschen?`)) return;
    await window.api.workflows.delete(row.id);
    void reload();
  };

  const teilen = async (row: WorkflowListEntry): Promise<void> => {
    setBusy(row.id);
    try {
      const r = await window.api.workflows.share(row.id);
      setNotice(r.error ?? `„${row.name}“ mit der Organisation geteilt — Kolleginnen und Kollegen können ihn übernehmen.`);
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const uebernehmen = async (o: OrgWorkflowRow): Promise<void> => {
    setBusy(o.id);
    try {
      const r = await window.api.workflows.adopt(o.id);
      setNotice(r.error ?? `„${o.name}“ übernommen — Trigger steht auf manuell, Schreib-Schritte sind nicht freigegeben.`);
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const exportieren = async (row: WorkflowListEntry): Promise<void> => {
    setBusy(row.id);
    try {
      const r = await window.api.workflows.exportieren(row.id);
      if (r.abgebrochen) return;
      const hinweise = r.hinweise ?? [];
      setNotice(
        r.error ??
          `„${row.name}“ gespeichert: ${r.pfad}. Zugänge, Läufe und Freigaben sind nicht in der Datei.${hinweise.length > 0 ? ` Prüfe vor dem Weitergeben: ${hinweise.join(" ")}` : ""}`,
      );
    } finally {
      setBusy(null);
    }
  };

  const dateiRef = useRef<HTMLInputElement>(null);
  const importieren = async (datei: File | undefined): Promise<void> => {
    if (!datei) return;
    setNotice(null);
    try {
      const text = await datei.text();
      const p = await window.api.workflows.importPruefen(text);
      if (!p.vorschau) {
        setNotice(p.error ?? "Die Datei ließ sich nicht lesen.");
        return;
      }
      if (!(await bestaetigen({ titel: `Workflow „${p.vorschau.name}“ importieren?`, text: <ImportVorschau v={p.vorschau} />, bestaetigen: "Importieren" }))) return;
      const r = await window.api.workflows.importieren(text);
      setNotice(
        r.error ??
          `Importiert: ${(r.angelegt ?? []).map((n) => `„${n}“`).join(", ")}. ${p.vorschau.pausiert ? "Der Auslöser ist pausiert; mit dem Schalter „aktiv“ schaltest du ihn ein." : "Du startest ihn mit „Jetzt ausführen“."} Probiere ihn zuerst mit „Trockenlauf“ aus.`,
      );
      void reload();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const decide = async (a: WorkflowApproval, approved: boolean, immer = false): Promise<void> => {
    setBusy(a.id);
    try {
      await window.api.workflows.approve(a.id, approved, undefined, immer);
    } finally {
      setBusy(null);
      void reload();
    }
  };

  return (
    <div className="radar-page wf-page">
      <div className="radar-head">
        <div>
          <h1>Workflows</h1>
          <p className="radar-sub">
            Gespeicherte Abläufe aus Tool-Schritten. AVA baut sie im Chat („speicher das als Workflow“, „bau mir einen Workflow, der …“);
            hier siehst du sie, startest sie, gibst Schritte frei und korrigierst Kleinigkeiten.
          </p>
        </div>
        <div className="radar-actions">
          <Link to="/workflows/laeufe" className="proc-toggle">
            Alle Läufe
          </Link>
          <Link to="/chat" className="proc-toggle">
            Im Chat bauen
          </Link>
          <button type="button" className="proc-toggle" onClick={() => dateiRef.current?.click()} title="Workflow-Datei (JSON) einer anderen AVA übernehmen">
            Importieren
          </button>
          <input
            ref={dateiRef}
            type="file"
            hidden
            accept=".json,application/json"
            onChange={(e) => {
              const datei = e.target.files?.[0];
              e.target.value = "";
              void importieren(datei);
            }}
          />
          <button type="button" className="proc-toggle" onClick={() => void reload()}>
            Aktualisieren
          </button>
        </div>
      </div>

      {notice && <div className="radar-notice">{notice}</div>}
      {firmaFuer && (
        <FirmenAuswahl
          onAbbruch={() => setFirmaFuer(null)}
          onWahl={(f) => void starte(firmaFuer.id, firmaFuer.dryRun, f)}
          onMehrere={(fs) => {
            const { id, dryRun } = firmaFuer;
            setFirmaFuer(null);
            void window.api.workflows.runBatch(id, fs, { dryRun }).then((r) => {
              setNotice(r.error ?? `${dryRun ? "Trockenlauf" : "Workflow"} für ${fs.length} Firmen gestartet — je Firma ein Lauf, Ergebnisse kommen als Meldungen.`);
              void reload();
            });
          }}
        />
      )}

      {approvals.length > 0 && (
        <section className="ct-card wf-approvals">
          <h3>Offene Freigaben ({approvals.length})</h3>
          <p className="muted small">Diese Workflows warten, bis du entscheidest. Ohne Entscheidung verfallen Freigaben nach 48 Stunden.</p>
          <div className="org-list">
            {approvals.map((a) => (
              <div key={a.id} className={`org-row${a.id === gemeint ? " wf-freigabe--gemeint" : ""}`} ref={a.id === gemeint ? gemeinteZeile : undefined}>
                <div className="org-row__main">
                  <span className="org-row__title">
                    {a.workflowName} · Schritt „{a.nodeName}“
                  </span>
                  <span className="org-row__meta">{a.prompt}</span>
                  {a.items.length > 0 && (
                    <details className="settings-collapse">
                      <summary>{a.items.length} betroffene Einträge</summary>
                      <pre className="wf-pre">{JSON.stringify(a.items.slice(0, 20).map((i) => i.json), null, 1)}</pre>
                    </details>
                  )}
                </div>
                <div className="org-row__actions">
                  <button type="button" className="primary" disabled={busy === a.id} onClick={() => void decide(a, true)}>
                    Freigeben
                  </button>
                  {a.immerMoeglich && (
                    <button type="button" className="btn" disabled={busy === a.id} title="Dieser Schritt läuft künftig ohne Rückfrage" onClick={() => void decide(a, true, true)}>
                      Immer freigeben
                    </button>
                  )}
                  <button type="button" className="btn" disabled={busy === a.id} onClick={() => void decide(a, false)}>
                    Ablehnen
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {inOrg && orgRows.length > 0 && (
        <section className="ct-card wf-approvals">
          <h3>Von der Organisation geteilt</h3>
          <p className="muted small">Übernehmen legt eine eigene Kopie an. Zugänge kommen aus deinen Einstellungen; Trigger und Freigaben setzt du selbst.</p>
          <div className="org-list">
            {orgRows.map((o) => (
              <div key={o.id} className="org-row">
                <div className="org-row__main">
                  <span className="org-row__title">
                    {o.name} <span className="muted">· v{o.version} · {o.nodeCount} Schritte</span>
                  </span>
                  <span className="org-row__meta">
                    {o.description || "—"} · geteilt von {o.sharedByName ?? `${o.sharedBy.slice(0, 8)}…`} am {new Date(o.updatedAt).toLocaleDateString("de-DE")}
                    {o.vonMir ? " · von dir" : ""}
                  </span>
                </div>
                <div className="org-row__actions">
                  <button type="button" className="primary" disabled={busy === o.id} onClick={() => void uebernehmen(o)}>
                    Übernehmen
                  </button>
                  {o.vonMir && (
                    <button
                      type="button"
                      className="link"
                      disabled={busy === o.id}
                      onClick={() => void window.api.workflows.orgRevoke(o.id).then(() => reload())}
                    >
                      Zurückziehen
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <details className="settings-collapse" open={vorlagenOffen || (geladen && rows.length === 0)} onToggle={(e) => setVorlagenOffen((e.target as HTMLDetailsElement).open)}>
        <summary>Vorlagen ({vorlagen.length})</summary>
        <div className="org-list">
          {vorlagen.map((v) => (
            <div key={v.id} className="org-row">
              <div className="org-row__main">
                <span className="org-row__title">
                  {v.name} <span className="muted">· Trigger {v.trigger}</span>
                </span>
                <span className="org-row__meta">{v.description}</span>
                {!v.verfuegbar && <span className="muted small warn">Nicht verfügbar: {v.fehlendeTools.join(", ")} (Funktion abgeschaltet oder nicht verbunden)</span>}
              </div>
              <div className="org-row__actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!v.verfuegbar || busy === v.id}
                  onClick={() => {
                    setBusy(v.id);
                    void window.api.workflows.createFromTemplate(v.id).then((r) => {
                      setNotice(
                        r.error ??
                          `Angelegt: ${(r.angelegt ?? []).join(", ")}. ${v.trigger === "event" ? "Der Workflow ist aktiv und startet beim nächsten passenden Ereignis; mit dem Schalter „aktiv“ hältst du ihn an." : "Er startet erst, wenn du ihn ausführst oder einen Zeitplan einstellst."} Schreibende Schritte fragen vorher nach, sofern dein Chat-Modus sie nicht ohnehin erlaubt.`,
                      );
                      setBusy(null);
                      void reload();
                    });
                  }}
                >
                  Anlegen
                </button>
              </div>
            </div>
          ))}
        </div>
      </details>

      {rows.length === 0 ? (
        <div className="radar-hint">
          Noch keine Workflows. Erarbeite einen Ablauf im <Link to="/chat">Chat</Link> und sag dann „speicher die Schritte als Workflow“, beschreibe direkt, was
          regelmäßig passieren soll, oder starte mit einer Vorlage oben.
        </div>
      ) : (
        <div className="wf-grid">
          {rows.map((w) => (
            <article key={w.id} className={`ct-card ct-card-lift wf-card${w.enabled ? "" : " wf-card--aus"}`}>
              <header className="wf-card__head">
                <span className={`wf-card__icon wf-card__icon--${w.trigger.kind}`}>
                  <TriggerIcon kind={w.trigger.kind} size={18} />
                </span>
                <div className="wf-card__titel">
                  <button type="button" className="wf-card__title" onClick={() => navigate(`/workflows/${w.id}`)}>
                    {w.name}
                  </button>
                  <div className="wf-card__sub">
                    <span>{triggerText(w.trigger)}</span>
                    <span>{w.nodeCount} Schritte</span>
                    {w.autonomous && <span title="Alle Schritte laufen ohne Rückfrage">selbstständig</span>}
                  </div>
                </div>
                <label className="wf-switch" title={w.enabled ? "Aktiv — Trigger greifen" : "Pausiert — läuft nur manuell"}>
                  <input type="checkbox" role="switch" checked={w.enabled} onChange={() => void toggle(w)} />
                  <span>aktiv</span>
                </label>
              </header>
              {w.description && (
                <p className="wf-card__desc" title={w.description}>
                  {w.description}
                </p>
              )}
              <dl className="wf-card__lauf">
                <div>
                  <dt>Letzter Lauf</dt>
                  <dd>
                    {w.lastRun ? (
                      <>
                        {statusPill(w.lastRun.status, w.lastRun.ziel, w.lastRun.unvollstaendig)}
                        <span>{zeitpunktText(w.lastRun.startedAt)}</span>
                      </>
                    ) : (
                      <span className="wf-card__leer">noch nicht gelaufen</span>
                    )}
                  </dd>
                </div>
                {w.nextRunAt && w.enabled && (
                  <div>
                    <dt>Nächster Lauf</dt>
                    <dd>
                      <span>{zeitpunktText(w.nextRunAt)}</span>
                    </dd>
                  </div>
                )}
                {w.lastRun?.summary && (
                  <div className="wf-card__ergebnis" title={w.lastRun.summary}>
                    {w.lastRun.summary}
                  </div>
                )}
              </dl>
              {w.openApprovals > 0 && (
                <p className="wf-card__hinweis wf-card__hinweis--freigabe">
                  {w.openApprovals === 1 ? "1 Freigabe offen" : `${w.openApprovals} Freigaben offen`} — der Lauf wartet auf deine Entscheidung.
                </p>
              )}
              {w.blocked && <p className="wf-card__hinweis">{w.blocked}</p>}
              <footer className="wf-card__actions">
                <button type="button" className="primary wf-btn" disabled={busy === w.id || Boolean(w.blocked)} onClick={() => void run(w.id, false)}>
                  <PlayIcon size={12} />
                  Jetzt ausführen
                </button>
                <button type="button" className="proc-toggle wf-btn" disabled={busy === w.id || Boolean(w.blocked)} onClick={() => void run(w.id, true)}>
                  Trockenlauf
                </button>
                <Link to={`/workflows/${w.id}`} className="wf-btn wf-btn--leise wf-card__oeffnen">
                  Öffnen
                  <ArrowRightIcon size={14} />
                </Link>
              </footer>
              <div className="wf-card__fuss">
                {inOrg && (
                  <button type="button" className="wf-textknopf" disabled={busy === w.id} onClick={() => void teilen(w)} title="Kopie der Definition für alle Mitglieder deiner Organisation">
                    Mit Organisation teilen
                  </button>
                )}
                <button type="button" className="wf-textknopf" disabled={busy === w.id} onClick={() => void exportieren(w)} title="Als JSON-Datei speichern, z. B. für AVA-Nutzer außerhalb deiner Organisation">
                  Exportieren
                </button>
                <button type="button" className="wf-textknopf wf-textknopf--gefahr" onClick={() => void remove(w)}>
                  Löschen
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

// Register-Delta S6 — Einstellungen: Stammdaten mitpflegen (Mithelfen).
// B26 (2026-12-23): nur noch der Schalter „Mithelfen“. „Nur im Netzbetrieb“
// und „Nur Handelsregister“ stellt der Chat ein (register_delta_config). Laeuft
// der Rechner im Nur-Handelsregister-Modus, steht das hier samt Ausweg, denn
// dann ruht alles andere.
import { useEffect, useState } from "react";
import { portalVerbrauchText } from "../../../../shared/portal-verbrauch";
import type { MithelfenBeitrag, MithelfenStatus, MithelfenVerlauf } from "../../../../shared/register-delta-types";

const zahl = (n: number) => n.toLocaleString("de-DE");
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const monatsName = (k: string) => MONATE[Number(k.slice(5, 7)) - 1] ?? k;
function beitragText(m: MithelfenBeitrag["monat"]): string {
  const aend = m.neu + m.geaendert;
  return `${zahl(m.abfragen)} Abfragen, ${zahl(m.treffer)} Registerblätter gelesen, ${aend === 1 ? "eine Firma" : `${zahl(aend)} Firmen`} neu oder geändert für alle Nutzer`;
}

const GRUND_TEXT: Record<string, string> = {
  aus: "Ausgeschaltet.",
  organisation: "Deine Organisation hat das Mithelfen abgeschaltet.",
  abgemeldet: "Du bist nicht angemeldet.",
  akku: "Pausiert im Akkubetrieb.",
  nicht_installiert: "Mithelfen ist in dieser Installation nicht enthalten.",
  gesperrt: "Das Registerportal hat die Abfragen vorübergehend gesperrt, es geht automatisch weiter.",
  import: "Pausiert, weil deine Importe das Handelsregister gerade brauchen.",
  platz: "Pausiert, der Anteil für diese Stunde ist aufgebraucht. Es geht automatisch weiter.",
};

const ART_TEXT: Record<string, string> = {
  front: "Neue Firmen (Nummernfront)",
  bekanntmachungen: "Registerbekanntmachungen",
  refresh: "Auffrischung bekannter Firmen",
  insolvenz: "Insolvenzprüfung",
  at_front: "Neue Firmen Österreich (Firmenbuch)",
  at_refresh: "Auffrischung Österreich (Firmenbuch-Detail)",
  at_insolvenz: "Insolvenzprüfung Österreich (Ediktsdatei)",
  uk_bulk: "Monatsabzug Vereinigtes Königreich (Companies House)",
  uk_refresh: "Auffrischung Vereinigtes Königreich (Firmenseite)",
  uk_insolvenz: "Insolvenzprüfung Vereinigtes Königreich (Companies House, Gazette)",
  ch_bulk: "Erstabzug Schweiz (Handelsregister)",
  ch_sogc: "Tagesmeldungen Schweiz (Handelsamtsblatt)",
  ch_refresh: "Auffrischung Schweiz (Handelsregister-Detail)",
  no_bulk: "Erstabzug Norwegen (Enhetsregisteret)",
  no_oppdatering: "Tagesänderungen Norwegen (Enhetsregisteret)",
  no_refresh: "Auffrischung Norwegen (Einheit und Rollen)",
  fi_bulk: "Erstabzug Finnland (Kaupparekisteri)",
  fi_neu: "Neue Firmen Finnland (Kaupparekisteri)",
  fi_refresh: "Auffrischung Finnland (Firma)",
};

export function MithelfenSection() {
  const [s, setS] = useState<MithelfenStatus | null>(null);
  const [queue, setQueue] = useState<Record<string, unknown> | null>(null);
  const [verlauf, setVerlauf] = useState<MithelfenVerlauf | null>(null);
  const [beitrag, setBeitrag] = useState<MithelfenBeitrag | null>(null);
  const [alleZeigen, setAlleZeigen] = useState(false);
  useEffect(() => {
    void window.api.registerDelta.status().then(setS);
    void window.api.registerDelta.beitrag().then(setBeitrag).catch(() => setBeitrag(null));
    const off = window.api.registerDelta.onStatus(setS);
    void window.api.registerDelta.verlauf().then(setVerlauf);
    const offV = window.api.registerDelta.onVerlauf(setVerlauf);
    void window.api.registerDelta.queue().then(setQueue).catch(() => setQueue(null));
    const t = setInterval(() => void window.api.registerDelta.queue().then(setQueue).catch(() => undefined), 30_000);
    return () => {
      off();
      offV();
      clearInterval(t);
    };
  }, []);
  if (!s) return null;
  const setze = (patch: { aktiv?: boolean; nurRegister?: boolean }) => void window.api.registerDelta.setSettings(patch).then(setS);
  const jobs = (queue?.jobs as Record<string, Record<string, number>> | undefined) ?? undefined;
  const verbrauch = portalVerbrauchText(s.portal);
  const offen = jobs ? Object.values(jobs).reduce((n, j) => n + (j.offen ?? 0), 0) : null;
  return (
    <section className="provider-section alerts-prefs" id="mithelfen-section">
      <h3>Stammdaten mitpflegen</h3>
      <p className="muted">
        Die Firmendaten kommen aus dem Handelsregister. Wenn du mithilfst, fragt dein Rechner das Register im Hintergrund ab, höchstens 45 Mal je Stunde, ohne Downloads{s.nurNetzbetrieb ? " und nur am Netzteil" : ""}. Deine eigenen Importe gehen immer vor. Davon haben alle Nutzer etwas.
        Mit einem bezahlten Sitz ist das Mithelfen von Anfang an eingeschaltet; hier schaltest du es jederzeit aus.
      </p>
      {!s.orgErlaubt && <p className="muted small">Deine Organisation hat das Mithelfen abgeschaltet.</p>}
      {s.pausenGrund === "nicht_installiert" && <p className="muted small">{GRUND_TEXT.nicht_installiert}</p>}
      <div className="alerts-prefs__row">
        <label className="alerts-prefs__check">
          <input type="checkbox" checked={s.aktiv} disabled={!s.orgErlaubt || s.pausenGrund === "nicht_installiert"} onChange={(e) => setze({ aktiv: e.target.checked })} />
          <span>Mithelfen</span>
        </label>
      </div>
      {s.quelle === "standard" && s.aktiv && <p className="muted small">Eingeschaltet durch den Standard deines Sitzes. Deine Entscheidung hier gilt dauerhaft.</p>}
      {s.nurRegister && (
        <div className="alerts-prefs__row">
          <p className="u-mb-1">
            <strong>AVA verarbeitet gerade nur das Handelsregister.</strong> Prüfläufe, Firmenverarbeitung, Workflows, Mail und Radar ruhen so lange.
          </p>
          <button type="button" className="btn" onClick={() => setze({ nurRegister: false })}>
            Beenden und wieder alles verarbeiten
          </button>
        </div>
      )}
      {s.aktiv && (
        <div className="alerts-prefs__row">
          <span className={`status-dot ${s.laeuft && !s.pausenGrund ? "ok" : "muted"}`} />
          <span className="small">
            {s.pausenGrund
              ? GRUND_TEXT[s.pausenGrund]
              : s.aktuellerJob
                ? `Arbeitet: ${ART_TEXT[s.aktuellerJob.art] ?? s.aktuellerJob.art}.`
                : "Wartet auf Jobs."}{" "}
            Erledigt seit Start: {s.jobsErledigt}.
            {s.letzterFehler ? ` Letzter Fehler: ${s.letzterFehler}` : ""}
          </span>
        </div>
      )}
      {verbrauch && <p className="muted small">{verbrauch}</p>}
      {beitrag && (beitrag.monat.abfragen > 0 || beitrag.vormonat.abfragen > 0) && (
        <>
          <h4 className="u-mt-2 u-mb-1">Dein Beitrag</h4>
          <p className="muted small">
            {monatsName(beitrag.monat.monat)}: {beitragText(beitrag.monat)}.
            {beitrag.vormonat.abfragen > 0 ? ` ${monatsName(beitrag.vormonat.monat)}: ${beitragText(beitrag.vormonat)}.` : ""}
            {beitrag.geraete > 1 ? ` Zusammen über ${beitrag.geraete} Rechner.` : ""}
          </p>
        </>
      )}
      {verlauf && verlauf.summe.jobs > 0 && (
        <details className="settings-collapse">
          <summary>Was dieser Rechner beigetragen hat</summary>
          {queue && (
            <p className="muted small">
              Bei allen zusammen: {zahl(offen ?? 0)} offene Aufträge, {zahl(Number(queue.erledigtHeute ?? 0))} heute erledigt, {zahl(Number(queue.workerAktiv ?? 0))} Rechner in der letzten Stunde aktiv.
            </p>
          )}
          <p className="muted small">
            Seit {verlauf.summe.seit ? new Date(verlauf.summe.seit).toLocaleDateString("de-DE") : "Start"}: {verlauf.summe.jobs} Jobs, {verlauf.summe.abfragen} Abfragen,{" "}
            {verlauf.summe.treffer} Registerblätter gelesen, {verlauf.summe.neu} Firmen neu, {verlauf.summe.geaendert} geändert.
          </p>
          <div className="wf-runs__tablewrap">
            <table className="small">
              <thead>
                <tr>
                  <th>Zeit</th>
                  <th>Art</th>
                  <th>Was</th>
                  <th>Abfragen</th>
                  <th>Treffer</th>
                  <th>Neu</th>
                  <th>Geändert</th>
                </tr>
              </thead>
              <tbody>
                {(alleZeigen ? verlauf.eintraege : verlauf.eintraege.slice(0, 10)).map((e) => (
                  <tr key={e.id + e.at}>
                    <td>{new Date(e.at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}</td>
                    <td>{ART_TEXT[e.art] ?? e.art}</td>
                    <td>{e.was}{e.art === "bekanntmachungen" ? ` (${e.bekanntmachungen} Einträge)` : ""}</td>
                    <td>{e.abfragen}</td>
                    <td>{e.treffer}</td>
                    <td>{e.neu}</td>
                    <td>{e.geaendert}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {verlauf.eintraege.length > 10 && (
            <button type="button" className="btn" onClick={() => setAlleZeigen((v) => !v)}>
              {alleZeigen ? "Weniger anzeigen" : `Alle ${verlauf.eintraege.length} anzeigen`}
            </button>
          )}
        </details>
      )}
    </section>
  );
}

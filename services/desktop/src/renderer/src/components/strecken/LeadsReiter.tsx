// Seite „Strecken“, Reiter „Leads“: Tabelle mit Filter nach Stand (Zähler je Stand),
// daneben die Detailansicht des gewählten Leads. In schmalen Fenstern ersetzt die
// Detailansicht die Tabelle (zurück über „Details schließen“).

import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { LEAD_STATUS, type KontaktLead, type Kontaktstrecke, type LeadStatus } from "../../../../shared/kontaktstrecke-types";
import { gross, statusText, type LeadKontaktwege } from "../../../../shared/kontaktstrecke-ansicht";
import { KontaktWegeKurz } from "../KontaktWege";
import { LeadDetail, PersonLink } from "./LeadDetail";
import { Fehler, FirmaLink, Laedt, Leer, abText, datumText, fehlerText, grundText, heuteIso, hole, naechsterSchritt, useAbruf, wertText, zeitText } from "./gemeinsam";

const SEITE = 100;
type Filter = LeadStatus | "alle";

function StandZelle({ lead }: { lead: KontaktLead }): JSX.Element {
  // Bei einer Pause steht das Datum schon unter „Nächster Schritt“; hier der Anlass.
  const zusatz = lead.status !== "aktiv" && lead.stoppGrund ? grundText(lead.stoppGrund) : lead.status === "pausiert" && lead.pausiertBis ? `bis ${datumText(lead.pausiertBis)}` : "";
  return (
    <>
      {statusText(lead.status)}
      {zusatz && <span className="strecken-zweit">{zusatz}</span>}
    </>
  );
}

function SchrittZelle({ lead, strecke, heute }: { lead: KontaktLead; strecke: Kontaktstrecke; heute: string }): JSX.Element {
  const n = naechsterSchritt(lead, strecke);
  if (n) {
    return (
      <>
        {n.stufe.name}
        <span className="strecken-zweit">
          {n.fehlt ? `wartet: ${n.fehlt}` : abText(n.faelligAb, heute)}
          {n.wartet ? " · wartet auf dich" : ""}
        </span>
      </>
    );
  }
  if (lead.status === "pausiert" && lead.pausiertBis) return <>Wiedervorlage am {datumText(lead.pausiertBis)}</>;
  return <span className="strecken-leise">–</span>;
}

function WegeZelle({ wege }: { wege: LeadKontaktwege | undefined }): JSX.Element {
  if (!wege) return <span className="strecken-leise">…</span>;
  if (wege.stand === "nicht_im_bestand") return <span className="strecken-leise" title="Kontaktdaten zeigt AVA nur zu Firmen aus „Meine Firmen“.">Firma nicht in „Meine Firmen“</span>;
  if (wege.stand === "noch_keine") return <span className="strecken-leise">noch keine Kontakte recherchiert</span>;
  if (wege.stand === "nicht_abrufbar") return <span className="strecken-leise">gerade nicht abrufbar</span>;
  return <KontaktWegeKurz kanaele={wege.kanaele} />;
}

export function LeadsReiter({
  strecke,
  version,
  onGeaendert,
  darfAlle,
  gewaehlt,
  onWahl,
}: {
  strecke: Kontaktstrecke;
  version: number;
  onGeaendert: () => void;
  /** Das Mitglied darf die Leads aller Mitglieder sehen (Admin oder mit Einsicht). */
  darfAlle: boolean;
  gewaehlt: string | null;
  onWahl: (leadId: string | null) => void;
}): JSX.Element {
  const [filter, setFilter] = useState<Filter>("alle");
  const [alle, setAlle] = useState(false);
  const mitglied = darfAlle && alle ? "alle" : "ich";

  const zaehler = useAbruf(() => hole(window.api.kontaktstrecke.leadZaehler({ streckeId: strecke.id, mitglied })), [strecke.id, mitglied, version]);

  const [liste, setListe] = useState<{ items: KontaktLead[]; gesamt: number } | null>(null);
  const [laedt, setLaedt] = useState(true);
  const [fehler, setFehler] = useState<string | null>(null);
  const lauf = useRef(0);
  const anzahl = useRef(0);
  const lade = useCallback(
    async (anhaengen: boolean): Promise<void> => {
      const nr = ++lauf.current;
      setLaedt(true);
      setFehler(null);
      try {
        const r = await hole(window.api.kontaktstrecke.leads({ streckeId: strecke.id, ...(filter === "alle" ? {} : { status: [filter] }), mitglied, limit: SEITE, offset: anhaengen ? anzahl.current : 0 }));
        if (nr !== lauf.current) return;
        setListe((alt) => {
          const items = anhaengen && alt ? [...alt.items, ...r.items.filter((x) => !alt.items.some((y) => y.id === x.id))] : r.items;
          anzahl.current = items.length;
          return { items, gesamt: r.gesamt };
        });
      } catch (e) {
        if (nr === lauf.current) setFehler(fehlerText(e));
      } finally {
        if (nr === lauf.current) setLaedt(false);
      }
    },
    [strecke.id, filter, mitglied],
  );
  useEffect(() => {
    void lade(false);
    return () => {
      lauf.current++;
    };
  }, [lade, version]);

  // Kontaktwege nachladen, sobald die Zeilen stehen; nur was fehlt (Gespeichertes, keine Recherche).
  const [wege, setWege] = useState<Record<string, LeadKontaktwege>>({});
  const wegeZu = liste?.items ?? null;
  useEffect(() => {
    if (!wegeZu || wegeZu.length === 0) return;
    let weg = false;
    const paket = wegeZu.map((l) => ({ id: l.id, companyId: l.companyId, personId: l.personId ?? null, personName: l.personName ?? null }));
    void (async () => {
      for (let i = 0; i < paket.length && !weg; i += 25) {
        const r = await window.api.kontaktstrecke.leadWege(paket.slice(i, i + 25)).catch(() => null);
        if (!weg && r && "daten" in r && r.daten) setWege((alt) => ({ ...alt, ...r.daten }));
      }
    })();
    return () => {
      weg = true;
    };
  }, [wegeZu]);

  const heute = heuteIso();
  const summe = zaehler.daten ? LEAD_STATUS.reduce((n, s) => n + (zaehler.daten?.[s] ?? 0), 0) : null;
  const items = liste?.items ?? [];

  return (
    <div className={`strecken-leads${gewaehlt ? " strecken-leads--offen" : ""}`}>
      <div className="strecken-leads__liste">
        <div className="strecken-filter">
          <div className="radar-chips strecken-chips" role="group" aria-label="Nach Stand filtern">
            <button type="button" aria-pressed={filter === "alle"} className={`radar-chip${filter === "alle" ? " radar-chip--aktiv" : ""}`} onClick={() => setFilter("alle")}>
              Alle{summe != null ? <span className="strecken-chipzahl">{summe}</span> : null}
            </button>
            {LEAD_STATUS.map((s) => {
              const n = zaehler.daten?.[s] ?? 0;
              // Stände ohne Leads bleiben weg, solange sie nicht gewählt sind.
              if (n === 0 && filter !== s) return null;
              return (
                <button key={s} type="button" aria-pressed={filter === s} className={`radar-chip${filter === s ? " radar-chip--aktiv" : ""}`} onClick={() => setFilter(s)}>
                  {gross(statusText(s))}
                  <span className="strecken-chipzahl">{n}</span>
                </button>
              );
            })}
          </div>
          {darfAlle && (
            <label className="strecken-check">
              <input type="checkbox" checked={alle} onChange={(e) => setAlle(e.target.checked)} /> auch Leads der Kolleginnen und Kollegen
            </label>
          )}
        </div>

        {fehler && <Fehler text={`Die Leads konnten nicht geladen werden: ${fehler}`} onNeu={() => void lade(false)} />}
        {!liste && laedt && <Laedt text="Leads laden …" />}
        {liste && items.length === 0 && !fehler && (
          <Leer titel={filter === "alle" ? "Noch keine Leads in dieser Strecke" : "Keine Leads in diesem Stand"}>
            {filter === "alle" ? "Bitte AVA im Chat, Firmen in die Strecke aufzunehmen, zum Beispiel aus deiner Firmenliste oder dem Radar." : "Wähle einen anderen Stand oder „Alle“."}
          </Leer>
        )}
        {items.length > 0 && (
          <>
            <div className="radar-tablewrap">
              <table className="radar-table strecken-tabelle strecken-tabelle--wahl">
                <thead>
                  <tr>
                    <th>Firma</th>
                    <th>Person</th>
                    <th>Kontaktwege</th>
                    <th>Stand</th>
                    <th>Nächster Schritt</th>
                    <th className="strecken-neben" title="Seit wann der Lead in dieser Strecke ist">Aufgenommen am</th>
                    <th className="strecken-zahl strecken-neben" title="Bewertung nach den Kriterien der Strecke, 0 bis 100">
                      Bewertung
                    </th>
                    <th className="strecken-zahl strecken-neben" title="Interesse aus den bisherigen Rückmeldungen, 0 bis 100">
                      Interesse
                    </th>
                    <th className="strecken-neben">Zuständig</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((l) => (
                    <tr
                      key={l.id}
                      className={`strecken-zeile${gewaehlt === l.id ? " strecken-zeile--gewaehlt" : ""}`}
                      tabIndex={0}
                      aria-current={gewaehlt === l.id ? "true" : undefined}
                      onClick={() => onWahl(gewaehlt === l.id ? null : l.id)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onWahl(gewaehlt === l.id ? null : l.id);
                        }
                      }}
                    >
                      <td>
                        <FirmaLink companyId={l.companyId} name={l.companyName} />
                      </td>
                      <td>{l.personName ? <PersonLink lead={l} wege={wege[l.id]} /> : <span className="strecken-leise">–</span>}</td>
                      <td>
                        <WegeZelle wege={wege[l.id]} />
                      </td>
                      <td>
                        <StandZelle lead={l} />
                      </td>
                      <td>
                        <SchrittZelle lead={l} strecke={strecke} heute={heute} />
                      </td>
                      <td className="strecken-neben strecken-nowrap">{zeitText(l.createdAt)}</td>
                      <td className="strecken-zahl strecken-neben">{wertText(l.score)}</td>
                      <td className="strecken-zahl strecken-neben">{wertText(l.interesse)}</td>
                      <td className="strecken-neben strecken-nowrap">{l.zustaendigName || <span className="strecken-leise">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="strecken-fuss">
              <span className="strecken-leise">
                {items.length} von {liste?.gesamt ?? items.length} · Klick auf eine Zeile zeigt Schritte, Prüfung und Verlauf
              </span>
              {liste && items.length < liste.gesamt && (
                <button type="button" className="btn strecken-klein" disabled={laedt} onClick={() => void lade(true)}>
                  {laedt ? "Lädt …" : "Weitere laden"}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {gewaehlt && <LeadDetail leadId={gewaehlt} version={version} onGeaendert={onGeaendert} onSchliessen={() => onWahl(null)} />}
    </div>
  );
}

// Seite „Strecken“: Detailansicht eines Leads. Stand je Schritt, Prüfergebnis je
// Kriterium mit Quelle, vollständiger Verlauf über alle Kanäle und die Aktionen
// (pausieren, stoppen, wieder aufnehmen, Kontaktsperre setzen). Je Schritt steht dabei,
// was AVA dafür vorbereitet hat (Text zum Kopieren, Link, Dokument).

import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { SPERR_ARTEN, type KontaktAktivitaet, type KontaktLead, type Kontaktstrecke, type LeadStufenStand, type SperrArt } from "../../../../shared/kontaktstrecke-types";
import { ereignisName, ergebnisName, kanalName, klasseName, sperrArtName, statusText, vorbereitetAus, type LeadKontaktwege } from "../../../../shared/kontaktstrecke-ansicht";
import { XIcon } from "../icons";
import { KontaktWege, personenLink } from "../KontaktWege";
import { Pruefergebnis } from "./Pruefergebnis";
import { Vorbereitet } from "./Vorbereitet";
import { Fehler, FirmaLink, Laedt, Meldung, datumText, fehlerText, grundText, heuteIso, hole, inTagenIso, leadName, useAbruf, wertText, zeitText, type MeldungZustand } from "./gemeinsam";

/** Zur Karte der Person in der Firmenansicht. */
export function PersonLink({ lead, wege }: { lead: KontaktLead; wege?: LeadKontaktwege }): JSX.Element {
  return (
    <Link to={personenLink(lead.companyId, wege?.personId ?? lead.personId ?? null, lead.personName ?? "")} className="strecken-firma" onClick={(e) => e.stopPropagation()}>
      {lead.personName}
    </Link>
  );
}

function Kontaktwege({ lead, wege }: { lead: KontaktLead; wege: LeadKontaktwege | undefined }): JSX.Element {
  if (!wege) return <Laedt text="Kontaktwege laden …" />;
  if (wege.stand === "nicht_im_bestand") return <p className="strecken-leise">Kontaktdaten zeigt AVA nur zu Firmen aus „Meine Firmen“.</p>;
  if (wege.stand === "noch_keine") return <p className="strecken-leise">Zu dieser Firma sind noch keine Kontakte recherchiert. Sobald sie da sind, stehen sie hier.</p>;
  if (wege.stand === "nicht_abrufbar") return <p className="strecken-leise">Die Kontakte sind gerade nicht abrufbar.</p>;
  return (
    <>
      <KontaktWege companyId={lead.companyId} person={lead.personName ?? null} kanaele={wege.kanaele} firma={wege.firma} vielleicht={wege.vielleicht} untereinander />
      {lead.personName && wege.kontaktName && wege.kontaktName !== lead.personName && <p className="strecken-leise">Aus dem gespeicherten Kontakt „{wege.kontaktName}“ dieser Firma.</p>}
      {lead.personName && !wege.kontaktName && <p className="strecken-leise">Zu {lead.personName} ist bei dieser Firma kein eigener Kontakt gespeichert.</p>}
    </>
  );
}

type Formular = "pausieren" | "stoppen" | "sperre" | null;

function standText(st: LeadStufenStand | undefined, vonAva: boolean): string {
  if (!st) return "noch nicht dran";
  const teile: string[] = [];
  if (st.erledigtAm) teile.push(`erledigt am ${datumText(st.erledigtAm)}`);
  else if (st.uebersprungenAm) teile.push(`ausgelassen am ${datumText(st.uebersprungenAm)}`);
  else if (st.vorbereitetAm) teile.push(`vorbereitet am ${datumText(st.vorbereitetAm)}, wartet auf ${vonAva ? "deine Freigabe" : "dich"}`);
  else if (st.wartetSeit) teile.push(`wartet seit ${datumText(st.wartetSeit)}`);
  else if (st.faelligAb) teile.push(`fällig ab ${datumText(st.faelligAb)}`);
  else teile.push("offen");
  if (st.grund) teile.push(st.grund);
  if (st.versuche) teile.push(`${st.versuche} ${st.versuche === 1 ? "Versuch" : "Versuche"}`);
  return teile.join(" · ");
}

function standKlasse(st: LeadStufenStand | undefined): string {
  if (st?.erledigtAm) return "strecken-punkt--erledigt";
  if (st?.uebersprungenAm) return "strecken-punkt--aus";
  if (st?.vorbereitetAm) return "strecken-punkt--wartet";
  if (st?.faelligAb) return "strecken-punkt--offen";
  return "";
}

function werText(a: KontaktAktivitaet): string {
  if (a.erfasstVon === "ava") return "AVA";
  if (a.erfasstVon === "dienst") return "verbundener Dienst";
  return a.verfasser || "Mitglied";
}

function Verlauf({ aktivitaeten, strecke }: { aktivitaeten: KontaktAktivitaet[]; strecke: Kontaktstrecke | null }): JSX.Element {
  const sortiert = useMemo(() => [...aktivitaeten].sort((a, b) => Date.parse(b.zeitpunkt) - Date.parse(a.zeitpunkt)), [aktivitaeten]);
  const stufenName = (id: string | null | undefined): string | null => (id ? (strecke?.stufen.find((s) => s.id === id)?.name ?? null) : null);
  return (
    <ol className="strecken-verlauf">
      {sortiert.map((a) => {
        const schritt = stufenName(a.stufe);
        return (
          <li key={a.id}>
            <time dateTime={a.zeitpunkt} className="strecken-verlauf__zeit">
              {zeitText(a.zeitpunkt)}
            </time>
            <div className="strecken-verlauf__was">
              <span className="strecken-verlauf__kopf">
                <strong>
                  {kanalName(a.kanal)}: {ereignisName(a.ereignis)}
                  {a.ergebnis ? ` (${ergebnisName(a.ergebnis)})` : ""}
                </strong>
                {a.klasse && <span className="pill pill--connecting">{klasseName(a.klasse)}</span>}
              </span>
              <span className="strecken-zweit">
                {schritt ? `Schritt „${schritt}“ · ` : ""}
                {werText(a)}
              </span>
              {a.notiz && <span className="strecken-zweit strecken-notiz">{a.notiz}</span>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function SperrFormular({
  lead,
  strecke,
  busy,
  onAbbrechen,
  onSetzen,
}: {
  lead: KontaktLead;
  strecke: Kontaktstrecke | null;
  busy: boolean;
  onAbbrechen: () => void;
  onSetzen: (e: { art: SperrArt; nurPerson: boolean; kanal: string; bis: string; grund: string }) => void;
}): JSX.Element {
  const [art, setArt] = useState<SperrArt>("manuell");
  const [nurPerson, setNurPerson] = useState(false);
  const [kanal, setKanal] = useState("");
  const [bis, setBis] = useState("");
  const [grund, setGrund] = useState("");
  const kanaele = useMemo(() => [...new Set((strecke?.stufen ?? []).map((s) => s.kanal))], [strecke]);
  const brauchtBis = art === "pause";
  return (
    <form
      className="strecken-formular"
      onSubmit={(e) => {
        e.preventDefault();
        if (brauchtBis && !bis) return;
        onSetzen({ art, nurPerson, kanal, bis, grund: grund.trim() });
      }}
    >
      <div className="strecken-formular__felder">
        <label className="field">
          <span>Art</span>
          <select value={art} onChange={(e) => setArt(e.target.value as SperrArt)}>
            {SPERR_ARTEN.map((a) => (
              <option key={a} value={a}>
                {sperrArtName(a)}
              </option>
            ))}
          </select>
        </label>
        {lead.personId && (
          <label className="field">
            <span>Gilt für</span>
            <select value={nurPerson ? "person" : "firma"} onChange={(e) => setNurPerson(e.target.value === "person")}>
              <option value="firma">die ganze Firma</option>
              <option value="person">nur {lead.personName || "diese Person"}</option>
            </select>
          </label>
        )}
        <label className="field">
          <span>Kanal</span>
          <select value={kanal} onChange={(e) => setKanal(e.target.value)}>
            <option value="">alle Kanäle</option>
            {kanaele.map((k) => (
              <option key={k} value={k}>
                nur {kanalName(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{brauchtBis ? "Bis wann" : "Bis wann (leer = unbefristet)"}</span>
          <input type="date" min={heuteIso()} value={bis} onChange={(e) => setBis(e.target.value)} required={brauchtBis} />
        </label>
        <label className="field strecken-formular__breit">
          <span>Grund</span>
          <input type="text" maxLength={400} value={grund} onChange={(e) => setGrund(e.target.value)} placeholder="z. B. möchte nicht mehr angeschrieben werden" />
        </label>
      </div>
      <p className="strecken-leise strecken-formular__hinweis">
        Die Sperre gilt für deine ganze Organisation. Ohne Kanal endet die laufende Strecke {nurPerson ? "für diese Person" : "für alle Personen dieser Firma"}.
        {art === "widerspruch" ? " Einen Widerspruch können später nur Admins aufheben." : ""}
      </p>
      <div className="strecken-formular__knoepfe">
        <button type="submit" className="btn btn--gefahr" disabled={busy || (brauchtBis && !bis)}>
          Kontaktsperre setzen
        </button>
        <button type="button" className="btn" onClick={onAbbrechen}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

export function LeadDetail({
  leadId,
  version,
  onGeaendert,
  onSchliessen,
}: {
  leadId: string;
  version: number;
  onGeaendert: () => void;
  onSchliessen: () => void;
}): JSX.Element {
  const abruf = useAbruf(() => hole(window.api.kontaktstrecke.lead(leadId)), [leadId, version]);
  const geladen = abruf.daten?.lead.id === leadId ? abruf.daten.lead : null;
  const wege = useAbruf(
    async () => (geladen ? hole(window.api.kontaktstrecke.leadWege([{ id: geladen.id, companyId: geladen.companyId, personId: geladen.personId ?? null, personName: geladen.personName ?? null }])) : null),
    [geladen?.id, geladen?.personId, geladen?.personName, version],
  );
  const [formular, setFormular] = useState<Formular>(null);
  const [bis, setBis] = useState(() => inTagenIso(14));
  const [grund, setGrund] = useState("");
  const [busy, setBusy] = useState(false);
  const [meldung, setMeldung] = useState<MeldungZustand>(null);

  // Anderer Lead: offene Eingaben und Rückmeldungen gehören zum vorigen.
  useEffect(() => {
    setFormular(null);
    setGrund("");
    setMeldung(null);
  }, [leadId]);

  const aktion = async (fn: () => Promise<unknown>, erfolg: string): Promise<void> => {
    setBusy(true);
    setMeldung(null);
    try {
      await fn();
      setFormular(null);
      setGrund("");
      setMeldung({ text: erfolg });
      onGeaendert();
    } catch (e) {
      setMeldung({ text: fehlerText(e), fehler: true });
    } finally {
      setBusy(false);
    }
  };

  const kopf = (titel: JSX.Element | string, unter?: string): JSX.Element => (
    <header className="strecken-detail__kopf">
      <div className="strecken-detail__titel">
        <h3>{titel}</h3>
        {unter && <span className="strecken-leise">{unter}</span>}
      </div>
      <button type="button" className="strecken-zu" aria-label="Details schließen" title="Details schließen" onClick={onSchliessen}>
        <XIcon size={16} />
      </button>
    </header>
  );

  if (abruf.fehler && !abruf.daten) {
    return (
      <aside className="ct-card strecken-detail" aria-label="Lead-Details">
        {kopf("Lead")}
        <Fehler text={`Der Lead konnte nicht geladen werden: ${abruf.fehler}`} onNeu={abruf.neu} />
      </aside>
    );
  }
  if (!abruf.daten || abruf.daten.lead.id !== leadId) {
    return (
      <aside className="ct-card strecken-detail" aria-label="Lead-Details">
        {kopf("Lead")}
        <Laedt text="Lead laden …" />
      </aside>
    );
  }

  const { lead, aktivitaeten, strecke } = abruf.daten;
  const name = leadName(lead);
  const laeuft = lead.status === "aktiv" || lead.status === "bereit" || lead.status === "pruefung" || lead.status === "pruefliste";
  const ruht = lead.status === "pausiert" || lead.status === "gestoppt" || lead.status === "abgeschlossen" || lead.status === "ausgeschieden";
  // Prüfliste und Vorrat: der Lead kann von Hand in die Strecke genommen werden.
  const wartetAufEntscheidung = lead.status === "pruefliste" || lead.status === "bereit";
  const standZeile = [
    statusText(lead.status),
    lead.status === "pausiert" && lead.pausiertBis ? `bis ${datumText(lead.pausiertBis)}` : "",
    lead.status !== "aktiv" && lead.stoppGrund ? grundText(lead.stoppGrund) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <aside className="ct-card strecken-detail" aria-label={`Details zu ${name}`}>
      {kopf(<FirmaLink companyId={lead.companyId} name={lead.companyName} className="strecken-detail__firma" />, lead.personName ?? undefined)}

      <dl className="strecken-detail__fakten">
        <div>
          <dt>Stand</dt>
          <dd>{standZeile}</dd>
        </div>
        {strecke && (
          <div>
            <dt>Strecke</dt>
            <dd>{strecke.name}</dd>
          </div>
        )}
        <div>
          <dt>Aufgenommen am</dt>
          <dd>{zeitText(lead.createdAt) || "–"}</dd>
        </div>
        <div>
          <dt>Zuständig</dt>
          <dd>{lead.zustaendigName || "–"}</dd>
        </div>
        <div>
          <dt>Bewertung</dt>
          <dd>{lead.score == null ? "–" : `${wertText(lead.score)} von 100`}</dd>
        </div>
        <div>
          <dt>Interesse</dt>
          <dd>{lead.interesse == null ? "–" : `${wertText(lead.interesse)} von 100`}</dd>
        </div>
      </dl>

      <Meldung meldung={meldung} onWeg={() => setMeldung(null)} />
      {abruf.fehler && <Fehler text={`Die Details konnten nicht aktualisiert werden: ${abruf.fehler}`} onNeu={abruf.neu} />}

      <div className="strecken-detail__aktionen" role="group" aria-label="Aktionen">
        {laeuft && (
          <button type="button" className="btn strecken-klein" aria-expanded={formular === "pausieren"} disabled={busy} onClick={() => setFormular(formular === "pausieren" ? null : "pausieren")}>
            Pausieren
          </button>
        )}
        {(laeuft || lead.status === "pausiert") && (
          <button type="button" className="btn strecken-klein" aria-expanded={formular === "stoppen"} disabled={busy} onClick={() => setFormular(formular === "stoppen" ? null : "stoppen")}>
            Stoppen
          </button>
        )}
        {(ruht || wartetAufEntscheidung) && (
          <button
            type="button"
            className="btn strecken-klein"
            disabled={busy}
            title={wartetAufEntscheidung ? "Der Lead geht sofort in die Strecke" : undefined}
            onClick={() => void aktion(() => hole(window.api.kontaktstrecke.leadAendern(lead.id, { art: "aufnehmen" })), ruht ? `${name} ist wieder in der Strecke.` : `${name} ist jetzt in der Strecke.`)}
          >
            {ruht ? "Wieder aufnehmen" : "In die Strecke"}
          </button>
        )}
        <button type="button" className="btn strecken-klein" aria-expanded={formular === "sperre"} disabled={busy} onClick={() => setFormular(formular === "sperre" ? null : "sperre")}>
          Kontaktsperre setzen
        </button>
      </div>

      {formular === "pausieren" && (
        <form
          className="strecken-eingabe"
          onSubmit={(e) => {
            e.preventDefault();
            if (!bis) return;
            void aktion(() => hole(window.api.kontaktstrecke.leadAendern(lead.id, { art: "pausieren", bis })), `${name} ruht bis ${datumText(bis)}.`);
          }}
        >
          <label className="strecken-eingabe__feld">
            <span>Pausieren bis</span>
            <input type="date" min={heuteIso()} value={bis} onChange={(e) => setBis(e.target.value)} required autoFocus />
          </label>
          <button type="submit" className="heute__knopf heute__knopf--haupt" disabled={busy || !bis}>
            Pausieren
          </button>
          <button type="button" className="heute__knopf" onClick={() => setFormular(null)}>
            Abbrechen
          </button>
        </form>
      )}
      {formular === "stoppen" && (
        <form
          className="strecken-eingabe"
          onSubmit={(e) => {
            e.preventDefault();
            const g = grund.trim();
            if (!g) return;
            void aktion(() => hole(window.api.kontaktstrecke.leadAendern(lead.id, { art: "stoppen", grund: g })), `Die Strecke ist für ${name} gestoppt.`);
          }}
        >
          <label className="strecken-eingabe__feld strecken-eingabe__feld--breit">
            <span>Warum stoppst du?</span>
            <input type="text" maxLength={200} value={grund} onChange={(e) => setGrund(e.target.value)} placeholder="z. B. ist schon Kunde geworden" required autoFocus />
          </label>
          <button type="submit" className="heute__knopf heute__knopf--haupt" disabled={busy || !grund.trim()}>
            Stoppen
          </button>
          <button type="button" className="heute__knopf" onClick={() => setFormular(null)}>
            Abbrechen
          </button>
        </form>
      )}
      {formular === "sperre" && (
        <SperrFormular
          lead={lead}
          strecke={strecke}
          busy={busy}
          onAbbrechen={() => setFormular(null)}
          onSetzen={(e) =>
            void aktion(
              () =>
                hole(
                  window.api.kontaktstrecke.sperreSetzen({
                    ...(e.nurPerson ? {} : { companyId: lead.companyId, ...(lead.companyName ? { companyName: lead.companyName } : {}) }),
                    ...(lead.personId ? { personId: lead.personId, ...(lead.personName ? { personName: lead.personName } : {}) } : {}),
                    art: e.art,
                    ...(e.kanal ? { kanal: e.kanal } : {}),
                    ...(e.bis ? { bis: e.bis } : {}),
                    ...(e.grund ? { grund: e.grund } : {}),
                  }),
                ),
              `Kontaktsperre für ${e.nurPerson ? lead.personName || "die Person" : lead.companyName || "die Firma"} gesetzt.`,
            )
          }
        />
      )}

      <section className="strecken-detail__abschnitt">
        <h4>Kontaktwege</h4>
        {wege.fehler ? <p className="strecken-leise">Die Kontakte sind gerade nicht abrufbar.</p> : <Kontaktwege lead={lead} wege={wege.daten?.[lead.id]} />}
      </section>

      <section className="strecken-detail__abschnitt">
        <h4>Schritte</h4>
        {strecke && strecke.stufen.length > 0 ? (
          <ol className="strecken-schritte">
            {strecke.stufen.map((s) => {
              const vorbereitet = vorbereitetAus(aktivitaeten, s);
              return (
                <li key={s.id}>
                  <span className={`strecken-punkt ${standKlasse(lead.stand?.[s.id])}`} aria-hidden />
                  <span className="strecken-schritte__name">
                    {s.name} <span className="strecken-leise">· {kanalName(s.kanal)}</span>
                  </span>
                  <span className="strecken-schritte__stand">{standText(lead.stand?.[s.id], s.ausfuehrung === "ava")}</span>
                  {vorbereitet && (
                    <div className="strecken-schritte__vorb">
                      <Vorbereitet v={vorbereitet} />
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="strecken-leise">Zu dieser Strecke gibt es keine Schritte mehr.</p>
        )}
      </section>

      <section className="strecken-detail__abschnitt">
        <h4>Prüfung</h4>
        {lead.pruefung && lead.pruefung.length > 0 ? <Pruefergebnis pruefung={lead.pruefung} /> : <p className="strecken-leise">Für diesen Lead liegt noch kein Prüfergebnis vor.</p>}
      </section>

      <section className="strecken-detail__abschnitt">
        <h4>Verlauf</h4>
        {aktivitaeten.length > 0 ? <Verlauf aktivitaeten={aktivitaeten} strecke={strecke} /> : <p className="strecken-leise">Noch nichts festgehalten.</p>}
      </section>
    </aside>
  );
}

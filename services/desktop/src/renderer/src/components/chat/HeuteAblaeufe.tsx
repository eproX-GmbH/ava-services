// Abläufe neben der Heute-Liste: was AVA gleich startet, gerade tut und eben
// abgeschlossen hat. „Gleich“ und „eben“ sind 30 Minuten; die Auswahl trifft der
// Hauptprozess, hier wird nur gezeigt und frisch gehalten.

import { useEffect, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CalendarClock, CircleCheck, Hand, Hourglass, LoaderCircle, TriangleAlert } from "lucide-react";
import { HEUTE_ABLAEUFE_LEER, type HeuteAblaeufe, type HeuteAblaufFertig, type HeuteAblaufLaufend } from "../../../../shared/heute-types";

/** Lädt die Lage und hält sie aktuell: bei jedem Schritt eines Laufs, beim Zurückkehren und im Halbminutentakt (Zeitfenster wandern ohne Ereignis). */
export function useAblaeufe(): HeuteAblaeufe {
  const [daten, setDaten] = useState<HeuteAblaeufe>(HEUTE_ABLAEUFE_LEER);
  useEffect(() => {
    let lebt = true;
    let geplant: number | null = null;
    const laden = (): void => {
      void window.api.heute
        .ablaeufe()
        .then((l) => {
          if (lebt && l) setDaten(l);
        })
        .catch(() => undefined);
    };
    // Ein Lauf meldet jeden Schritt; gebündelt neu fragen statt bei jedem Ereignis.
    const bald = (): void => {
      if (geplant !== null) return;
      geplant = window.setTimeout(() => {
        geplant = null;
        laden();
      }, 400);
    };
    laden();
    const abLauf = window.api.workflows.onProgress(bald);
    const abHeute = window.api.heute.onChanged(bald);
    const takt = window.setInterval(laden, 30_000);
    window.addEventListener("focus", laden);
    return () => {
      lebt = false;
      abLauf();
      abHeute();
      window.clearInterval(takt);
      if (geplant !== null) window.clearTimeout(geplant);
      window.removeEventListener("focus", laden);
    };
  }, []);
  return daten;
}

export function ablaeufeVorhanden(a: HeuteAblaeufe): boolean {
  return a.anstehend.length + a.laufend.length + a.kuerzlich.length > 0;
}

const uhrzeit = (iso: string): string => new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

function inMinuten(iso: string): string {
  const min = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  return min <= 0 ? "jetzt" : min === 1 ? "in einer Minute" : `in ${min} Minuten`;
}

function vorMinuten(iso: string): string {
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  return min <= 0 ? "gerade eben" : min === 1 ? "vor einer Minute" : `vor ${min} Minuten`;
}

function Balken({ anteil, label }: { anteil: number; label: string }): JSX.Element {
  const prozent = Math.round(Math.min(1, Math.max(0, anteil)) * 100);
  return (
    <span className="heute-abl__balken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={prozent} aria-label={label}>
      <span style={{ width: `${Math.max(prozent, 4)}%` }} />
    </span>
  );
}

function Laufend({ l }: { l: HeuteAblaufLaufend }): JSX.Element {
  const firmen = (l.firmenFertig ?? 0) + (l.firmenOffen ?? 0);
  const text =
    l.zustand === "wartet"
      ? firmen > 0
        ? `Wartet auf Firmendaten: ${l.firmenFertig ?? 0} von ${firmen} ${firmen === 1 ? "Firma" : "Firmen"} fertig`
        : "Wartet auf Firmendaten"
      : l.zustand === "freigabe"
        ? `Wartet auf deine Freigabe${l.schritt ? `: ${l.schritt}` : ""}`
        : l.gesamt > 0
          ? `Schritt ${Math.min(l.fertig + 1, l.gesamt)} von ${l.gesamt}${l.schritt ? `: ${l.schritt}` : ""}`
          : (l.schritt ?? "Läuft");
  const anteil = l.zustand === "wartet" && firmen > 0 ? (l.firmenFertig ?? 0) / firmen : l.gesamt > 0 ? l.fertig / l.gesamt : 0;
  return (
    <li className={`heute-abl__zeile heute-abl__zeile--${l.zustand}`}>
      <span className="heute-abl__symbol">{l.zustand === "wartet" ? <Hourglass size={15} /> : l.zustand === "freigabe" ? <Hand size={15} /> : <LoaderCircle size={15} className="heute-abl__dreht" />}</span>
      <span className="heute-abl__inhalt">
        <span className="heute-abl__kopf">
          <Link className="heute-abl__name" to={`/workflows/${encodeURIComponent(l.workflowId)}?lauf=${encodeURIComponent(l.executionId)}`}>
            {l.name}
          </Link>
          {l.firma && <span className="heute-abl__firma">{l.firma}</span>}
          <span className="heute-abl__zeit">seit {uhrzeit(l.seit)} Uhr</span>
        </span>
        <span className="heute-abl__text">{text}</span>
        {l.zustand !== "freigabe" && <Balken anteil={anteil} label={text} />}
      </span>
    </li>
  );
}

function Fertig({ k }: { k: HeuteAblaufFertig }): JSX.Element {
  const erfolg = k.ergebnis === "erfolg";
  return (
    <li className={`heute-abl__zeile heute-abl__zeile--${k.ergebnis}`}>
      <span className="heute-abl__symbol">{erfolg ? <CircleCheck size={15} /> : <TriangleAlert size={15} />}</span>
      <span className="heute-abl__inhalt">
        <span className="heute-abl__kopf">
          <Link className="heute-abl__name" to={`/workflows/${encodeURIComponent(k.workflowId)}?lauf=${encodeURIComponent(k.executionId)}`}>
            {k.name}
          </Link>
          <span className="heute-abl__zeit">{vorMinuten(k.beendetAm)}</span>
        </span>
        <span className="heute-abl__text">
          {erfolg ? (k.anzahl > 1 ? `${k.anzahl} Läufe erfolgreich abgeschlossen` : "Erfolgreich abgeschlossen") : k.anzahl > 1 ? `${k.anzahl} Läufe mit Fehler beendet, zuletzt:` : "Mit Fehler beendet"}
        </span>
        {erfolg && k.text && <span className="heute-abl__text">{k.text}</span>}
        {!erfolg && k.text && (
          <span className="heute-abl__fehler">
            {k.schritt && <strong>Schritt „{k.schritt}“: </strong>}
            {k.text}
          </span>
        )}
      </span>
    </li>
  );
}

export function HeuteAblaeufeBlock({ daten }: { daten: HeuteAblaeufe }): JSX.Element | null {
  if (!ablaeufeVorhanden(daten)) return null;
  return (
    <section className="heute-abl" aria-label="Abläufe">
      <div className="heute-abl__titel">
        <h2>Abläufe</h2>
        <Link className="heute-abl__alle" to="/workflows/laeufe">
          Alle Läufe
          <ArrowRight size={12} />
        </Link>
      </div>
      <ul className="heute-abl__liste">
        {daten.laufend.map((l) => (
          <Laufend key={l.executionId} l={l} />
        ))}
        {daten.weitereLaufend > 0 && (
          <li className="heute-abl__mehr">{daten.weitereLaufend === 1 ? "Ein weiterer Lauf ist unterwegs." : `${daten.weitereLaufend} weitere Läufe sind unterwegs.`}</li>
        )}
        {daten.anstehend.map((a) => (
          <li key={a.workflowId} className="heute-abl__zeile heute-abl__zeile--anstehend">
            <span className="heute-abl__symbol">
              <CalendarClock size={15} />
            </span>
            <span className="heute-abl__inhalt">
              <span className="heute-abl__kopf">
                <Link className="heute-abl__name" to={`/workflows/${encodeURIComponent(a.workflowId)}`}>
                  {a.name}
                </Link>
                <span className="heute-abl__zeit">{inMinuten(a.um)}</span>
              </span>
              <span className="heute-abl__text">Startet um {uhrzeit(a.um)} Uhr</span>
            </span>
          </li>
        ))}
        {daten.kuerzlich.map((k) => (
          <Fertig key={`${k.workflowId}:${k.ergebnis}`} k={k} />
        ))}
      </ul>
    </section>
  );
}

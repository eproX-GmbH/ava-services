// Seite „Strecken“, Reiter „Kennzahlen“: je Mitglied Leads nach Stand, Aktivitäten je
// Kanal und Ereignis, Antworten nach Einordnung und Termine für einen Zeitraum
// (Standard: laufender Monat). Wer keine Einsicht hat, bekommt nur die eigenen Zahlen;
// das entscheidet die Gegenstelle, hier steht nur der Hinweis dazu.

import { Fragment, useMemo, useState } from "react";
import type { JSX } from "react";
import { ANTWORT_KLASSEN, LEAD_STATUS, STRECKEN_EREIGNISSE, STRECKEN_KANAELE } from "../../../../shared/kontaktstrecke-types";
import { ereignisName, gross, kanalName, klasseName, statusText, type StreckenKennzahlenAntwort } from "../../../../shared/kontaktstrecke-ansicht";
import { Fehler, Laedt, Leer, datumText, heuteIso, hole, monatsanfangIso, useAbruf } from "./gemeinsam";

const DATUM = /^\d{4}-\d{2}-\d{2}$/;

type Mitglied = StreckenKennzahlenAntwort["mitglieder"][number];
interface Zeile {
  key: string;
  name: string;
  wert: (m: Mitglied) => number;
}
interface Abschnitt {
  titel: string;
  zeilen: Zeile[];
}

/** Bekannte Werte in ihrer festen Reihenfolge, unbekannte alphabetisch dahinter. */
function ordne(werte: Iterable<string>, bekannt: readonly string[]): string[] {
  const alle = [...new Set(werte)];
  const rang = (w: string): number => {
    const i = bekannt.indexOf(w);
    return i < 0 ? bekannt.length : i;
  };
  return alle.sort((a, b) => rang(a) - rang(b) || a.localeCompare(b));
}

function abschnitte(mitglieder: Mitglied[]): Abschnitt[] {
  const stand = LEAD_STATUS.filter((s) => mitglieder.some((m) => (m.leads[s] ?? 0) > 0));
  const schluessel = new Set<string>();
  for (const m of mitglieder) for (const k of Object.keys(m.aktivitaeten)) if ((m.aktivitaeten[k] ?? 0) > 0) schluessel.add(k);
  const teile = [...schluessel].map((k) => {
    const i = k.indexOf(".");
    return { k, kanal: i < 0 ? k : k.slice(0, i), ereignis: i < 0 ? "" : k.slice(i + 1) };
  });
  const kanaele = ordne(teile.map((t) => t.kanal), STRECKEN_KANAELE);
  const aktivitaeten: Zeile[] = kanaele.flatMap((kanal) =>
    ordne(teile.filter((t) => t.kanal === kanal).map((t) => t.ereignis), STRECKEN_EREIGNISSE).map((ereignis) => {
      const k = ereignis ? `${kanal}.${ereignis}` : kanal;
      return { key: `a:${k}`, name: ereignis ? `${kanalName(kanal)}: ${ereignisName(ereignis)}` : kanalName(kanal), wert: (m: Mitglied) => m.aktivitaeten[k] ?? 0 };
    }),
  );
  const klassen = ordne(mitglieder.flatMap((m) => Object.keys(m.antworten).filter((k) => ((m.antworten as Record<string, number>)[k] ?? 0) > 0)), ANTWORT_KLASSEN);
  const aus: Abschnitt[] = [];
  if (stand.length > 0) aus.push({ titel: "Leads nach Stand (aktuell)", zeilen: stand.map((s) => ({ key: `l:${s}`, name: gross(statusText(s)), wert: (m) => m.leads[s] ?? 0 })) });
  if (aktivitaeten.length > 0) aus.push({ titel: "Aktivitäten im Zeitraum", zeilen: aktivitaeten });
  if (klassen.length > 0) aus.push({ titel: "Antworten nach Einordnung", zeilen: klassen.map((k) => ({ key: `k:${k}`, name: gross(klasseName(k)), wert: (m) => (m.antworten as Record<string, number>)[k] ?? 0 })) });
  aus.push({ titel: "Termine", zeilen: [{ key: "t", name: "Termine vereinbart", wert: (m) => m.termine ?? 0 }] });
  return aus;
}

function Zahl({ n }: { n: number }): JSX.Element {
  return n > 0 ? <>{n.toLocaleString("de-DE")}</> : <span className="strecken-leise">–</span>;
}

export function KennzahlenReiter({ version }: { version: number }): JSX.Element {
  const [von, setVon] = useState(monatsanfangIso);
  const [bis, setBis] = useState(heuteIso);
  // Abgefragt wird nur ein vollständiger, sinnvoller Zeitraum (nicht bei jedem Tastendruck im Datumsfeld).
  const [zeitraum, setZeitraum] = useState(() => ({ von: monatsanfangIso(), bis: heuteIso() }));
  const gueltig = DATUM.test(von) && DATUM.test(bis) && von <= bis;
  const uebernehmen = (v: string, b: string): void => {
    if (DATUM.test(v) && DATUM.test(b) && v <= b) setZeitraum({ von: v, bis: b });
  };

  const abruf = useAbruf(() => hole(window.api.kontaktstrecke.kennzahlen(zeitraum)), [zeitraum.von, zeitraum.bis, version]);
  const einsicht = useAbruf(() => hole(window.api.kontaktstrecke.einsicht()), [version]);

  const k = abruf.daten;
  const teile = useMemo(() => (k ? abschnitte(k.mitglieder) : []), [k]);
  const mitGesamt = (k?.mitglieder.length ?? 0) > 1;
  const istMonat = zeitraum.von === monatsanfangIso() && zeitraum.bis === heuteIso();

  return (
    <div className="strecken-kennzahlen">
      <div className="strecken-zeitraum">
        <label className="strecken-eingabe__feld">
          <span>Von</span>
          <input
            type="date"
            value={von}
            max={bis || undefined}
            onChange={(e) => {
              setVon(e.target.value);
              uebernehmen(e.target.value, bis);
            }}
          />
        </label>
        <label className="strecken-eingabe__feld">
          <span>Bis</span>
          <input
            type="date"
            value={bis}
            min={von || undefined}
            onChange={(e) => {
              setBis(e.target.value);
              uebernehmen(von, e.target.value);
            }}
          />
        </label>
        {!istMonat && (
          <button
            type="button"
            className="btn strecken-klein"
            onClick={() => {
              const v = monatsanfangIso();
              const b = heuteIso();
              setVon(v);
              setBis(b);
              setZeitraum({ von: v, bis: b });
            }}
          >
            Laufender Monat
          </button>
        )}
        {!gueltig && <span className="strecken-leise">Bitte einen Zeitraum wählen, bei dem „Von“ nicht nach „Bis“ liegt.</span>}
      </div>

      {abruf.fehler && <Fehler text={`Die Kennzahlen konnten nicht geladen werden: ${abruf.fehler}`} onNeu={abruf.neu} />}
      {!k && !abruf.fehler && <Laedt text="Kennzahlen laden …" />}
      {k && (
        <>
          <p className="strecken-ueberblick">
            {datumText(k.von)} bis {datumText(k.bis)}.{" "}
            {k.alle
              ? "Du siehst die Zahlen aller Mitglieder."
              : "Du siehst deine eigenen Zahlen. Die Zahlen aller Mitglieder sehen Admins und Mitglieder, denen ein Admin Einsicht gegeben hat."}
            {k.alle && einsicht.daten && einsicht.daten.items.length > 0 ? ` Einsicht haben neben den Admins: ${einsicht.daten.items.map((x) => x.name || "Mitglied ohne Namen").join(", ")}.` : ""}
            {k.vorpruefungen ? ` Geprüfte Kandidaten in diesem Monat: ${k.vorpruefungen.anzahl} von ${k.vorpruefungen.limit}; sie zählen nicht als aktive Firma.` : ""}
          </p>
          {k.mitglieder.length === 0 ? (
            <Leer titel="Noch keine Zahlen für diesen Zeitraum">Sobald Leads in einer Strecke sind und Schritte festgehalten werden, steht hier die Auswertung.</Leer>
          ) : (
            <div className="radar-tablewrap">
              <table className="radar-table strecken-tabelle strecken-kennzahlen__tabelle">
                <thead>
                  <tr>
                    <th>Kennzahl</th>
                    {k.mitglieder.map((m) => (
                      <th key={m.actorId} className="strecken-zahl">
                        {m.name || "Mitglied ohne Namen"}
                      </th>
                    ))}
                    {mitGesamt && <th className="strecken-zahl">Gesamt</th>}
                  </tr>
                </thead>
                <tbody>
                  {teile.map((t) => (
                    <Fragment key={t.titel}>
                      <tr className="strecken-kennzahlen__gruppe">
                        <th colSpan={k.mitglieder.length + (mitGesamt ? 2 : 1)} scope="colgroup">
                          {t.titel}
                        </th>
                      </tr>
                      {t.zeilen.map((z) => (
                        <tr key={z.key}>
                          <td>{z.name}</td>
                          {k.mitglieder.map((m) => (
                            <td key={m.actorId} className="strecken-zahl">
                              <Zahl n={z.wert(m)} />
                            </td>
                          ))}
                          {mitGesamt && (
                            <td className="strecken-zahl strecken-kennzahlen__gesamt">
                              <Zahl n={k.mitglieder.reduce((n, m) => n + z.wert(m), 0)} />
                            </td>
                          )}
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

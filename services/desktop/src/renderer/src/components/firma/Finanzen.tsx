// Reiter „Finanzen“ (Vorlage: Web-App, components/firmen/finanzen.tsx): Kennzahlen mit Vorjahr,
// Entwicklung, Bilanzstruktur, Lagebericht, darunter jeder Abschluss zum Aufklappen. Die Zahlen
// kommen geprueft vom Gateway (lib/finanzen.ts).
import { useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown } from "lucide-react";
import { fmtDateRange } from "../../lib/format";
import {
  deltaText,
  entwicklung,
  euroVoll,
  jahresreihe,
  juengsteZuerst,
  juengsterLagebericht,
  konzernStand,
  kategorie,
  KATEGORIEN,
  kopfKacheln,
  kpisDesJahres,
  saeulen,
  veraenderung,
  wertText,
  type Feld,
  type Publikation,
  type Verlauf,
} from "../../lib/finanzen";

const KACHELN: Array<{ feld: Feld; titel: string; mehrIstGut: boolean }> = [
  { feld: "umsatz", titel: "Umsatz", mehrIstGut: true },
  { feld: "jahresergebnis", titel: "Jahresergebnis", mehrIstGut: true },
  { feld: "betriebsergebnis", titel: "Betriebsergebnis", mehrIstGut: true },
  { feld: "eigenkapitalquote", titel: "Eigenkapitalquote", mehrIstGut: true },
  { feld: "bilanzsumme", titel: "Bilanzsumme", mehrIstGut: false },
  { feld: "liquideMittel", titel: "Liquide Mittel", mehrIstGut: true },
  { feld: "mitarbeiter", titel: "Mitarbeiter", mehrIstGut: false },
];
function KachelZahl({ feld, titel, mehrIstGut, wert, vorjahr }: { feld: Feld; titel: string; mehrIstGut: boolean; wert: number; vorjahr: number | null }) {
  const euro = feld !== "eigenkapitalquote" && feld !== "mitarbeiter";
  const delta = feld === "eigenkapitalquote" ? null : veraenderung({ wert, vorjahr });
  const Pfeil = delta !== null && delta < 0 ? ArrowDownRight : ArrowUpRight;
  const klasse = delta === null || !mehrIstGut ? "" : delta >= 0 ? " fk-delta--gut" : " fk-delta--schwach";
  return (
    <div className="fk-zahl" title={euro ? euroVoll(wert) : undefined}>
      <dt>{titel}</dt>
      <dd className="fk-zahl__wert">{wertText(feld, wert)}</dd>
      <dd className="fk-zahl__zusatz">
        {delta !== null ? (
          <span className={`fk-delta${klasse}`}>
            <Pfeil size={14} aria-hidden />
            {deltaText(delta)}
          </span>
        ) : null}
        {vorjahr !== null && <span>Vorjahr {wertText(feld, vorjahr)}</span>}
      </dd>
    </div>
  );
}

/**
 * Eine Kennzahl als stehende Saeulen: jedes Diagramm mit eigener Skala ab null, juengstes Jahr
 * kraeftig, die Veraenderung unter dem Titel. Ab vier Jahren stehen nur der erste und der letzte Wert
 * dauerhaft da, die uebrigen beim Ueberfahren.
 */
function Diagramm({ v }: { v: Verlauf }) {
  const lage = saeulen(v.punkte.map((p) => p.wert));
  const letzter = v.punkte.length - 1;
  return (
    <figure className="fk-diagramm">
      <figcaption>
        <h4>{v.name}</h4>
        <span className="fk-diagramm__delta">
          <strong className={`fk-delta fk-delta--${v.richtung}`}>{v.vergleich}</strong> {v.bezug}
        </span>
      </figcaption>
      <ol className={`fk-saeulen${lage.null > 0 ? " fk-saeulen--minus" : ""}`}>
        {v.punkte.map((p, i) => {
          const s = lage.teile[i]!;
          const minus = p.wert < 0;
          return (
            <li key={p.jahr} className={`fk-saeule${i === letzter ? " fk-saeule--jetzt" : ""}`} title={v.feld === "mitarbeiter" ? undefined : `${p.jahr}: ${euroVoll(p.wert)}`}>
              <span className="fk-saeule__flaeche">
                <span className="fk-saeule__null" style={{ bottom: `${lage.null}%` }} />
                <span className={`fk-saeule__balken${minus ? " fk-saeule__balken--minus" : ""}`} style={{ bottom: `${s.unten}%`, height: `${s.hoehe}%` }} />
                <span className={`fk-saeule__wert${letzter > 2 && i !== 0 && i !== letzter ? " fk-saeule__wert--still" : ""}`} style={minus ? { top: `${100 - s.unten}%` } : { bottom: `${s.unten + s.hoehe}%` }}>
                  {wertText(v.feld, p.wert)}
                </span>
              </span>
              <span className="fk-saeule__jahr">{p.jahr}</span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

type Teil = { name: string; wert: number; klasse: string };
function Struktur({ titel, teile, summe }: { titel: string; teile: Teil[]; summe: number }) {
  return (
    <div className="fk-struktur">
      <div className="muted small">{titel}</div>
      <div className="fk-struktur__balken">
        {teile.map((t) => (
          <span key={t.name} className={`fk-teil fk-teil--${t.klasse}`} style={{ width: `${(t.wert / summe) * 100}%` }} title={`${t.name}: ${euroVoll(t.wert)}`} />
        ))}
      </div>
      <ul>
        {teile.map((t) => (
          <li key={t.name}>
            <span className={`fk-punkt fk-teil--${t.klasse}`} aria-hidden /> {t.name} <strong>{Math.round((t.wert / summe) * 100)} %</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Bilanzstruktur({ w, jahr }: { w: Partial<Record<Feld, number>>; jahr: number }) {
  const summe = w.bilanzsumme;
  if (!summe || summe <= 0) return null;
  const baue = (werte: Array<[string, number | undefined, string]>): Teil[] => {
    const bekannt = werte.filter((x): x is [string, number, string] => x[1] !== undefined && x[1] > 0).map(([name, wert, klasse]) => ({ name, wert, klasse }));
    const rest = summe - bekannt.reduce((s, t) => s + t.wert, 0);
    // Mehr als die Bilanzsumme: Die Posten stammen nicht aus derselben Gliederung, dann lieber nichts zeigen.
    if (bekannt.length < 2 || rest < -summe * 0.01) return [];
    return rest > summe * 0.01 ? [...bekannt, { name: "Sonstiges", wert: rest, klasse: "rest" }] : bekannt;
  };
  const umlauf = w.umlaufvermoegen !== undefined && w.liquideMittel !== undefined ? w.umlaufvermoegen - w.liquideMittel : w.umlaufvermoegen;
  const aktiva = baue([
    ["Anlagevermögen", w.anlagevermoegen, "a1"],
    [w.liquideMittel !== undefined ? "Übriges Umlaufvermögen" : "Umlaufvermögen", umlauf, "a2"],
    ["Liquide Mittel", w.liquideMittel, "a3"],
  ]);
  const passiva = baue([
    ["Eigenkapital", w.eigenkapital, "p1"],
    ["Rückstellungen", w.rueckstellungen, "p2"],
    ["Verbindlichkeiten", w.verbindlichkeiten, "p3"],
  ]);
  if (aktiva.length === 0 && passiva.length === 0) return null;
  return (
    <article className="panel">
      <h3>Bilanzstruktur {jahr}</h3>
      <div className="fk-strukturen">
        {aktiva.length > 0 && <Struktur titel="Aktiva: womit die Firma arbeitet" teile={aktiva} summe={summe} />}
        {passiva.length > 0 && <Struktur titel="Passiva: wie sie finanziert ist" teile={passiva} summe={summe} />}
      </div>
    </article>
  );
}

const PUNKTE_MAX = 6;
function Punkte({ titel, items }: { titel: string; items?: string[] }) {
  const [alle, setAlle] = useState(false);
  if (!items || items.length === 0) return null;
  return (
    <>
      <h4>{titel}</h4>
      <ul className="fk-punkte">
        {(alle ? items : items.slice(0, PUNKTE_MAX)).map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
      {items.length > PUNKTE_MAX && (
        <button type="button" className="fk-mehr" aria-expanded={alle} onClick={() => setAlle(!alle)}>
          {alle ? "Weniger anzeigen" : `Alle ${items.length} anzeigen`}
        </button>
      )}
    </>
  );
}

function Abschluss({ p, offen, mitLagebericht }: { p: Publikation; offen: boolean; mitLagebericht: boolean }) {
  const kpis = kpisDesJahres(p);
  const soa = p.stateOfAffairs;
  const bericht = mitLagebericht && ((soa?.bullets?.length ?? 0) > 0 || (soa?.guidance?.length ?? 0) > 0 || (soa?.risksOpportunities?.length ?? 0) > 0);
  const titel = `${p.art === "konzern" ? "Konzernabschluss" : "Jahresabschluss"} ${p.year ?? ""}`.trim();
  const zeitraum = fmtDateRange(p.begin, p.end);
  const kurz = [
    zeitraum || null,
    kpis.length > 0 ? `${kpis.length} ${kpis.length === 1 ? "Kennzahl" : "Kennzahlen"}` : null,
    p.employeeCount != null ? `${p.employeeCount.toLocaleString("de-DE")} Mitarbeiter` : null,
  ].filter(Boolean);
  if (kpis.length === 0 && !bericht) {
    return (
      <div className="fk-abschluss fk-abschluss--leer">
        <strong>{titel}</strong>
        <span className="muted small">{[...kurz, "keine Kennzahlen ausgelesen"].join(" · ")}</span>
      </div>
    );
  }
  const gruppen = KATEGORIEN.map(([k, text]) => ({ k, text, liste: kpis.filter((x) => kategorie(x) === k) })).filter((g) => g.liste.length > 0);
  return (
    <details className="fk-abschluss" open={offen}>
      <summary>
        <span>
          <strong>{titel}</strong>
          <span className="muted small">{kurz.join(" · ")}</span>
        </span>
        <ChevronDown size={16} aria-hidden />
      </summary>
      <div className="fk-abschluss__inhalt">
        {p.art === "konzern" && <p className="muted small">Angaben mit dem Vorsatz „Konzern:“ sind Summen des gesamten Konzerns, alle anderen gelten der Gesellschaft selbst.</p>}
        {bericht && (
          <>
            <Punkte titel="Kernpunkte" items={soa?.bullets} />
            <Punkte titel="Ausblick" items={soa?.guidance} />
            <Punkte titel="Chancen und Risiken" items={soa?.risksOpportunities} />
          </>
        )}
        {gruppen.map((g) => (
          <section key={g.k}>
            <h4>
              <span className={`fk-punkt kpi-cat-${g.k}`} aria-hidden /> {g.text}
            </h4>
            <dl className="fk-posten">
              {g.liste.map((x, i) => (
                <div key={i}>
                  <dt>{x.name}</dt>
                  <dd>{x.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </details>
  );
}

export function Finanzen({ pubs }: { pubs: Publikation[] }) {
  const reihe = useMemo(() => jahresreihe(pubs), [pubs]);
  const sortiert = useMemo(() => juengsteZuerst(pubs), [pubs]);
  if (pubs.length === 0) return <p className="muted">Zu dieser Firma liegen keine Jahresabschlüsse vor.</p>;

  const jahre = [...reihe.keys()];
  // Juengstes Jahr mit Bilanz- oder Ergebniswerten, nicht nur mit einer Mitarbeiterzahl.
  const jahr = [...jahre].reverse().find((j) => Object.keys(reihe.get(j)!).some((f) => f !== "mitarbeiter")) ?? jahre[jahre.length - 1] ?? null;
  const jetzt = jahr !== null ? reihe.get(jahr)! : {};
  const vor = jahr !== null ? (reihe.get(jahr - 1) ?? {}) : {};
  // Was schon im Kopf oder gleich darunter im Diagramm steht, steht hier nicht noch einmal.
  const kopf = kopfKacheln(pubs);
  const imKopf = new Set(kopf.filter((k) => k.ebene === "gesellschaft" && k.jahr === jahr).map((k) => k.feld));
  const verlauf = entwicklung(pubs);
  const imDiagramm = new Set(verlauf.map((v) => v.feld));
  const kacheln = KACHELN.filter((k) => jetzt[k.feld] !== undefined && !imKopf.has(k.feld) && !imDiagramm.has(k.feld));
  const konzern = konzernStand(pubs);
  const konzernImKopf = new Set(kopf.filter((k) => k.ebene === "konzern" && k.jahr === (konzern?.year ?? null)).map((k) => k.feld));
  const konzernKacheln = KACHELN.filter((k) => konzern?.konzernzahlen?.[k.feld] && !konzernImKopf.has(k.feld));
  const lagebericht = juengsterLagebericht(pubs);
  const ersterOffen = lagebericht ? null : sortiert.find((p) => kpisDesJahres(p).length > 0) ?? null;

  return (
    <div className="fk-finanzen">
      {kacheln.length > 0 && jahr !== null && (
        <section>
          <h3>{imKopf.size + imDiagramm.size > 0 ? "Weitere Kennzahlen" : "Kennzahlen"} {jahr}</h3>
          <dl className="fk-zahlen">
            {kacheln.map((k) => (
              <KachelZahl key={k.feld} {...k} wert={jetzt[k.feld]!} vorjahr={vor[k.feld] ?? null} />
            ))}
          </dl>
        </section>
      )}
      {konzern && konzernKacheln.length > 0 && (
        <section>
          <h3>Konzern {konzern.year ?? ""}</h3>
          <dl className="fk-zahlen">
            {konzernKacheln.map((k) => {
              const z = konzern.konzernzahlen![k.feld]!;
              return <KachelZahl key={k.feld} {...k} wert={z.wert} vorjahr={z.vorjahr} />;
            })}
          </dl>
          <p className="fk-zahlen__hinweis muted small">Summen des gesamten Konzerns laut Konzernabschluss, nicht der Gesellschaft allein.</p>
        </section>
      )}
      {/* Ein oder zwei Diagramme fuellen die Breite nicht: dann steht die Bilanzstruktur daneben. */}
      <div className={verlauf.length > 2 ? "fk-paar fk-paar--breit" : "fk-paar"}>
        {verlauf.length > 0 && (
          <article className="panel">
            <h3>Entwicklung</h3>
            <div className="fk-verlauf">
              {verlauf.map((v) => (
                <Diagramm key={v.feld} v={v} />
              ))}
            </div>
          </article>
        )}
        {jahr !== null && <Bilanzstruktur w={jetzt} jahr={jahr} />}
      </div>
      {lagebericht && (
        <article className="panel">
          <h3>
            Lagebericht {lagebericht.year ?? ""}
            {lagebericht.art === "konzern" ? " (Konzern)" : ""}
          </h3>
          <Punkte titel="Kernpunkte" items={lagebericht.stateOfAffairs?.bullets} />
          <Punkte titel="Ausblick" items={lagebericht.stateOfAffairs?.guidance} />
          <Punkte titel="Chancen und Risiken" items={lagebericht.stateOfAffairs?.risksOpportunities} />
        </article>
      )}
      <section>
        <h3>Abschlüsse</h3>
        <div className="fk-abschluesse">
          {sortiert.map((p, i) => (
            <Abschluss key={`${p.year}-${p.art}-${i}`} p={p} offen={p === ersterOffen} mitLagebericht={p !== lagebericht} />
          ))}
        </div>
      </section>
    </div>
  );
}


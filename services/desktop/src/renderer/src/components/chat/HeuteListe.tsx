// Seite „Heute“ im leeren Chat (docs/PLAN_DASHBOARD.md, H2/H3): alle
// Handlungen, die jetzt dran sind (ohne Obergrenze, die Liste scrollt), mit drei Rueckmeldungen. Feste Komponente
// statt Chat-Baustein, weil die Knoepfe direkt wirken muessen.
//
// Anzeige-Regeln fuer die laufende Aktualisierung:
//   - Nichts springt: Vorhandene Eintraege behalten ihren Platz, neue kommen oben dazu.
//   - Ein neuer Eintrag ist ein paar Sekunden hervorgehoben.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, ChevronDown, Clock, Radar, UserPlus, Workflow, X } from "lucide-react";
import { ExternalLinkIcon as ExternIcon } from "../icons";
import { HEUTE_TAG_LEER, type HeuteAblehnGrund, type HeuteAnsicht, type HeuteEintrag, type HeuteErgebnis, type HeuteListe as HeuteListeDaten, type HeuteRueckmeldung, type HeuteTag } from "../../../../shared/heute-types";
import { morgenAb, naechsteWocheAb, naechsterWerktagAb, sammelText, terminText } from "../../../../shared/heute-termine";
import { angabenTeile } from "../../../../shared/person-dauer";
import { FirmenLogoVon } from "../FirmenLogo";
import { KontaktWege, personenLink } from "../KontaktWege";
import { mitSchritt } from "./heute-karten/ablauf";
import { AnsichtWahl, HeuteKarten, HeuteRuhe } from "./heute-karten/karten";

const TAG_MS = 86_400_000;

export interface HeuteHinweis {
  text: string;
  fehler: boolean;
}

/** Die Liste laden, live halten und in stabiler Reihenfolge liefern. */
export interface HeuteStand {
  eintraege: HeuteEintrag[];
  wartend: number;
  geladen: boolean;
  /** Die Seite „Heute“ gibt es (eingeschaltet und erlaubt), auch wenn gerade nichts offen ist. */
  an: boolean;
  neu: ReadonlySet<string>;
  melde: (id: string, r: HeuteRueckmeldung) => void;
  /** „Alle Anrufe auf morgen“ (PM-2027-0124): die gezeigten Anrufe in einem Zug auf einen Tag legen. */
  alleSpaeter: (ids: string[], bis: Date) => Promise<void>;
  /** Was das Verschieben ergeben hat. */
  hinweis: HeuteHinweis | null;
  hinweisZu: () => void;
  /** Liste oder Karten zum Wischen; gemerkt in den Einstellungen, gilt auch in der Web-App. */
  ansicht: HeuteAnsicht;
  stelleAnsicht: (a: HeuteAnsicht) => void;
  tag: HeuteTag;
  zuruecknehmen: (schritt: string) => void;
  /** Die letzte Karte ist gerade durch: Die Abschlusskarte steht noch, auch ohne Eintraege. */
  abschluss: boolean;
  abschlussZu: () => void;
}

export function useHeute(): HeuteStand {
  const [daten, setDaten] = useState<HeuteListeDaten | null>(null);
  const [hinweis, setHinweis] = useState<HeuteHinweis | null>(null);
  const [neu, setNeu] = useState<ReadonlySet<string>>(new Set());
  const [gearbeitet, setGearbeitet] = useState(false);
  // Reihenfolge, wie der Nutzer sie zuletzt gesehen hat; null bis zum ersten Laden.
  const reihenfolge = useRef<string[] | null>(null);

  const uebernehmen = useCallback((l: HeuteListeDaten) => {
    const ids = l.eintraege.map((e) => e.id);
    if (reihenfolge.current === null) {
      reihenfolge.current = ids;
    } else {
      const bekannt = new Set(reihenfolge.current);
      const dazu = ids.filter((id) => !bekannt.has(id));
      reihenfolge.current = [...dazu, ...reihenfolge.current.filter((id) => ids.includes(id))];
      if (dazu.length > 0) {
        setNeu((alt) => new Set([...alt, ...dazu]));
        window.setTimeout(() => setNeu((alt) => new Set([...alt].filter((id) => !dazu.includes(id)))), 6000);
      }
    }
    setDaten(l);
  }, []);

  useEffect(() => {
    let lebt = true;
    const laden = (): void => {
      void window.api.heute
        .liste()
        .then((l) => {
          if (lebt) uebernehmen(l);
        })
        .catch(() => undefined);
    };
    laden();
    const ab = window.api.heute.onChanged(laden);
    // Beim Zurueckkehren ins Fenster neu fragen: Faelligkeiten („Spaeter“) und das Alter aendern sich ohne Ereignis.
    window.addEventListener("focus", laden);
    return () => {
      lebt = false;
      ab();
      window.removeEventListener("focus", laden);
    };
  }, [uebernehmen]);

  const melde = useCallback(
    (id: string, r: HeuteRueckmeldung) => {
      setGearbeitet(true);
      // Sofort aus der Sicht nehmen; „falsche Person“ bleibt stehen, bis die naechste Person feststeht.
      setDaten((alt) => {
        if (!alt) return alt;
        const tag = mitSchritt(alt.tag, id, r);
        if (r.art === "passt_nicht" && r.grund === "person") return { ...alt, tag };
        const eintraege = alt.eintraege.filter((e) => e.id !== id);
        return { ...alt, tag, eintraege, wartend: Math.max(0, alt.wartend - (alt.eintraege.length - eintraege.length)) };
      });
      void window.api.heute
        .rueckmeldung(id, r)
        .then(uebernehmen)
        .catch(() => undefined);
    },
    [uebernehmen],
  );

  const alleSpaeter = useCallback(
    async (ids: string[], bis: Date) => {
      setHinweis(null);
      try {
        const r = await window.api.heute.anrufeSpaeter({ ids, bis: bis.toISOString() });
        if (!r) throw new Error("keine Antwort");
        uebernehmen(r.liste);
        setHinweis({ text: sammelText(r), fehler: !!r.fehler });
      } catch {
        setHinweis({ text: "Die Anrufe ließen sich gerade nicht verschieben. Alle stehen noch auf der Liste.", fehler: true });
      }
    },
    [uebernehmen],
  );
  const hinweisZu = useCallback(() => setHinweis(null), []);

  const zuruecknehmen = useCallback(
    (schritt: string) => {
      void window.api.heute
        .zuruecknehmen(schritt)
        .then(uebernehmen)
        .catch(() => undefined);
    },
    [uebernehmen],
  );
  const stelleAnsicht = useCallback((ansicht: HeuteAnsicht) => {
    setGearbeitet(false);
    setDaten((alt) => (alt ? { ...alt, ansicht } : alt));
    void window.api.heute.setSettings({ ansicht }).catch(() => undefined);
  }, []);
  const abschlussZu = useCallback(() => setGearbeitet(false), []);

  const eintraege = useMemo(() => {
    const liste = daten?.eintraege ?? [];
    const platz = new Map((reihenfolge.current ?? []).map((id, i) => [id, i]));
    return [...liste].sort((a, b) => (platz.get(a.id) ?? 99) - (platz.get(b.id) ?? 99));
  }, [daten]);

  const ansicht = daten?.ansicht ?? "liste";
  return {
    eintraege,
    wartend: daten?.wartend ?? 0,
    geladen: daten !== null,
    an: daten?.an ?? false,
    neu,
    melde,
    alleSpaeter,
    hinweis,
    hinweisZu,
    ansicht,
    stelleAnsicht,
    tag: daten?.tag ?? HEUTE_TAG_LEER,
    zuruecknehmen,
    abschluss: gearbeitet && ansicht === "karten" && daten !== null && daten.eintraege.length === 0,
    abschlussZu,
  };
}

function alterText(iso: string): string {
  const tage = Math.floor((Date.now() - new Date(iso).setHours(0, 0, 0, 0)) / TAG_MS);
  if (tage <= 0) return "heute";
  if (tage === 1) return "gestern";
  return `vor ${tage} Tagen`;
}

/** Wann ein zurueckgestellter Eintrag wiederkommt; steht am Knopf, damit niemand raten muss (PM-2026-0094). */
const Termin = ({ ab }: { ab: Date }): JSX.Element => <span className="heute__termin">{terminText(ab)}</span>;

/** „Drei Anrufe und eine Entscheidung, die jetzt dran sind.“ */
function zusammenfassung(eintraege: HeuteEintrag[]): string {
  const wort = (n: number, eins: string): string => (n === 1 ? eins : (["", "", "Zwei", "Drei", "Vier", "Fünf"][n] ?? String(n)));
  const anrufe = eintraege.filter((e) => e.art === "anruf").length;
  const sonst = eintraege.length - anrufe;
  const teile: string[] = [];
  if (anrufe > 0) teile.push(`${wort(anrufe, "Ein")} ${anrufe === 1 ? "Anruf" : "Anrufe"}`);
  if (sonst > 0) {
    const t = `${wort(sonst, "Eine")} ${sonst === 1 ? "Entscheidung" : "Entscheidungen"}`;
    teile.push(teile.length > 0 ? t.charAt(0).toLowerCase() + t.slice(1) : t);
  }
  const nebensatz = eintraege.length > 1 ? "die jetzt dran sind" : anrufe === 1 ? "der jetzt dran ist" : "die jetzt dran ist";
  return `${teile.join(" und ")}, ${nebensatz}.`;
}

const GRUENDE: Array<{ grund: HeuteAblehnGrund; text: string; nurMitPerson?: boolean }> = [
  { grund: "person", text: "Falsche Person", nurMitPerson: true },
  { grund: "anlass", text: "Anlass uninteressant" },
  { grund: "kontakt", text: "Schon in Kontakt" },
  { grund: "firma", text: "Firma passt nicht" },
];

function Eintrag({
  e,
  neu,
  menue,
  setMenue,
  melde,
  onAuftrag,
}: {
  e: HeuteEintrag;
  neu: boolean;
  menue: "spaeter" | "passt_nicht" | null;
  setMenue: (m: "spaeter" | "passt_nicht" | null) => void;
  melde: (id: string, r: HeuteRueckmeldung) => void;
  onAuftrag: (text: string) => void;
}): JSX.Element {
  // Nach „Erledigt“ fragt der Eintrag einmal, wie es lief (H5). Ohne Antwort gilt er
  // nach 20 Sekunden oder beim Verlassen der Seite als erledigt, nie als offen.
  const [fragtErgebnis, setFragtErgebnis] = useState(false);
  const offen = useRef(false);
  // `melde` kommt bei jedem Zeichnen als neue Funktion; ueber die Referenz bleibt
  // `abschliessen` stabil, sonst wuerde der Effekt unten bei jedem Zeichnen abschliessen.
  const meldeRef = useRef(melde);
  meldeRef.current = melde;
  const abschliessen = useCallback(
    (ergebnis?: HeuteErgebnis) => {
      if (!offen.current) return;
      offen.current = false;
      meldeRef.current(e.id, { art: "erledigt", ...(ergebnis ? { ergebnis } : {}) });
    },
    [e.id],
  );
  useEffect(() => {
    if (!fragtErgebnis) return;
    offen.current = true;
    const t = window.setTimeout(() => abschliessen(), 20_000);
    return () => {
      window.clearTimeout(t);
      abschliessen();
    };
  }, [fragtErgebnis, abschliessen]);

  if (e.art !== "anruf") return <Entscheidung e={e} neu={neu} melde={melde} />;
  const wer = e.person?.name ?? e.companyName;
  // Fundstelle im Netz und, bei vorgemerkten Anrufen, der Workflow-Lauf als Link innerhalb von AVA.
  const quelle = e.quellen.find((q) => !q.url.startsWith("/")) ?? null;
  const lauf = e.quellen.find((q) => q.url.startsWith("/")) ?? null;
  // Alter, Dauer als Gesellschafter und Geschaeftsfuehrer, Beteiligung (PM-2026-0090); Unbekanntes fehlt einzeln.
  const angaben = e.person ? angabenTeile(e.angaben) : [];
  return (
    <li className={`heute__eintrag${neu ? " heute__eintrag--neu" : ""}`}>
      <FirmenLogoVon companyId={e.companyId} name={e.companyName} groesse={40} />
      <div className="heute__inhalt">
        <div className="heute__kopf">
          {/* PM-2026-0099: Der Name bleibt in AVA; zu LinkedIn fuehrt nur der eigene Knopf. */}
          <Link className="heute__wer heute__wer--firma" to={e.person ? personenLink(e.companyId, e.person.personId, e.person.name) : `/companies/${encodeURIComponent(e.companyId)}`} title={e.person ? `${wer} in der Firmenansicht öffnen` : undefined}>
            {wer}
          </Link>
          {e.person?.rolle && <span className="heute__rolle">{e.person.rolle}</span>}
          <span className="heute__alter">{alterText(e.signalAm)}</span>
        </div>
        {e.person && (
          <Link className="heute__firma" to={`/companies/${encodeURIComponent(e.companyId)}`}>
            {e.companyName}
          </Link>
        )}
        {angaben.length > 0 && (
          <p className="heute__angaben">
            {angaben.map((t) => (
              <span key={t.art} title={t.beleg ?? undefined}>
                {t.text}
              </span>
            ))}
          </p>
        )}
        <KontaktWege companyId={e.companyId} person={e.person?.name ?? null} kanaele={[e.kanal, ...e.weitereKanaele]} firma={e.firma} vielleicht={e.vielleicht} />
        <p className="heute__grund">
          {e.grund}
          {quelle && (
            <a className="heute__quelle" href={quelle.url} title={quelle.titel}>
              Quelle
              <ExternIcon size={11} />
            </a>
          )}
          {lauf && (
            <Link className="heute__quelle" to={lauf.url} title={lauf.titel}>
              Lauf
              <Workflow size={11} />
            </Link>
          )}
        </p>
        {fragtErgebnis ? (
          <div className="heute__aktionen heute__aktionen--ergebnis">
            <span className="heute__frage">Wie lief es?</span>
            <button type="button" className="heute__knopf heute__knopf--haupt" onClick={() => abschliessen("erreicht")}>
              Erreicht
            </button>
            <button type="button" className="heute__knopf" onClick={() => abschliessen("termin")}>
              Termin vereinbart
            </button>
            <button type="button" className="heute__knopf" onClick={() => abschliessen("nicht_erreicht")} title="Der Anruf steht am nächsten Werktag (Montag bis Freitag) wieder auf der Liste">
              Nicht erreicht
              <Termin ab={naechsterWerktagAb()} />
            </button>
            <button type="button" className="heute__knopf heute__knopf--leise" onClick={() => abschliessen()}>
              Überspringen
            </button>
          </div>
        ) : (
        <div className="heute__aktionen">
          <button type="button" className="heute__knopf heute__knopf--haupt" onClick={() => setFragtErgebnis(true)}>
            <Check size={14} />
            Erledigt
          </button>
          <span className="heute__mit-menue">
            <button type="button" className="heute__knopf" aria-expanded={menue === "spaeter"} onClick={() => setMenue(menue === "spaeter" ? null : "spaeter")}>
              <Clock size={14} />
              Später
              <ChevronDown size={12} />
            </button>
            {menue === "spaeter" && (
              <span className="heute__menue" role="menu">
                <button type="button" role="menuitem" onClick={() => melde(e.id, { art: "spaeter", bis: morgenAb().toISOString() })}>
                  Morgen
                  <Termin ab={morgenAb()} />
                </button>
                <button type="button" role="menuitem" onClick={() => melde(e.id, { art: "spaeter", bis: naechsteWocheAb().toISOString() })}>
                  Nächste Woche
                  <Termin ab={naechsteWocheAb()} />
                </button>
              </span>
            )}
          </span>
          <span className="heute__mit-menue">
            <button type="button" className="heute__knopf" aria-expanded={menue === "passt_nicht"} onClick={() => setMenue(menue === "passt_nicht" ? null : "passt_nicht")}>
              <X size={14} />
              Passt nicht
              <ChevronDown size={12} />
            </button>
            {menue === "passt_nicht" && (
              <span className="heute__menue" role="menu">
                {GRUENDE.filter((g) => !g.nurMitPerson || e.person).map((g) => (
                  <button key={g.grund} type="button" role="menuitem" onClick={() => melde(e.id, { art: "passt_nicht", grund: g.grund })}>
                    {g.text}
                  </button>
                ))}
              </span>
            )}
          </span>
          <button
            type="button"
            className="heute__knopf heute__knopf--leise"
            onClick={() => onAuftrag(`Erzähl mir mehr zum Anlass bei ${e.companyName} („${e.grund}“) und bereite das Gespräch${e.person ? ` mit ${e.person.name}` : ""} vor.`)}
          >
            Mehr dazu
          </button>
        </div>
        )}
      </div>
    </li>
  );
}

const ENTSCHEIDUNG_KNOPF: Record<string, string> = { freigabe: "Freigabe ansehen", lead: "Leads ansehen", radar: "Radar öffnen" };

/** Eine Entscheidung, die schon wartet (H4): entschieden wird auf ihrer eigenen Seite. */
function Entscheidung({ e, neu, melde }: { e: HeuteEintrag; neu: boolean; melde: (id: string, r: HeuteRueckmeldung) => void }): JSX.Element {
  return (
    <li className={`heute__eintrag heute__eintrag--entscheidung${neu ? " heute__eintrag--neu" : ""}`}>
      <span className={`heute__symbol heute__symbol--${e.art}`}>{e.art === "freigabe" ? <Workflow size={18} /> : e.art === "lead" ? <UserPlus size={18} /> : <Radar size={18} />}</span>
      <div className="heute__inhalt">
        <div className="heute__kopf">
          <span className="heute__wer heute__wer--frei">{e.grund}</span>
          <span className="heute__alter">{alterText(e.signalAm)}</span>
        </div>
        <p className="heute__grund heute__grund--leise">{e.einordnung}</p>
        <div className="heute__aktionen">
          <Link className="heute__knopf heute__knopf--haupt" to={e.ziel ?? "/"}>
            {ENTSCHEIDUNG_KNOPF[e.art] ?? "Ansehen"}
            <ArrowRight size={14} />
          </Link>
          <button type="button" className="heute__knopf" onClick={() => melde(e.id, { art: "spaeter", bis: morgenAb().toISOString() })} title={`Steht ${terminText(morgenAb())} wieder auf der Liste`}>
            <Clock size={14} />
            Morgen wieder
            <Termin ab={morgenAb()} />
          </button>
        </div>
      </div>
    </li>
  );
}

/** Was „Alle Anrufe auf morgen“ ergeben hat; auch im leeren Chat, wenn danach nichts mehr auf der Liste steht. */
export function HeuteHinweisZeile({ hinweis, onZu }: { hinweis: HeuteHinweis | null; onZu: () => void }): JSX.Element | null {
  if (!hinweis) return null;
  return (
    <div className={`heute__hinweis${hinweis.fehler ? " heute__hinweis--fehler" : ""}`} role={hinweis.fehler ? "alert" : "status"}>
      <span>{hinweis.text}</span>
      <button type="button" className="heute__hinweis-zu" onClick={onZu} aria-label="Hinweis schließen" title="Schließen">
        <X size={14} />
      </button>
    </div>
  );
}

/** Alle Anrufe auf einmal verschieben: ein Knopf, eine Bestaetigung mit Anzahl und Tag. Erst ab zwei Anrufen. */
function AlleAnrufe({ ids, entscheidungen, alleSpaeter }: { ids: string[]; entscheidungen: boolean; alleSpaeter: (ids: string[], bis: Date) => Promise<void> }): JSX.Element | null {
  // Bestaetigt werden genau die Anrufe, die beim Oeffnen der Frage auf der Liste standen.
  const [frage, setFrage] = useState<string[] | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  useEffect(() => {
    if (!frage) return;
    const taste = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") setFrage(null);
    };
    document.addEventListener("keydown", taste);
    return () => document.removeEventListener("keydown", taste);
  }, [frage]);
  if (!frage) {
    if (ids.length < 2) return null;
    return (
      <button type="button" className="heute__knopf heute__alle" onClick={() => setFrage(ids)}>
        <Clock size={14} />
        Alle Anrufe auf morgen
      </button>
    );
  }
  const verschieben = (bis: Date): void => {
    setLaeuft(true);
    void alleSpaeter(frage, bis).finally(() => {
      setLaeuft(false);
      setFrage(null);
    });
  };
  return (
    <div className="heute__sammel" role="group" aria-label="Alle Anrufe verschieben">
      <p className="heute__sammel-text">
        <strong>{frage.length === 1 ? "Den Anruf verschieben?" : `Alle ${frage.length} Anrufe verschieben?`}</strong>
        {entscheidungen && <span>Freigaben, Leads und Radar bleiben stehen.</span>}
      </p>
      <div className="heute__aktionen">
        <button type="button" className="heute__knopf heute__knopf--haupt" disabled={laeuft} autoFocus onClick={() => verschieben(morgenAb())}>
          Auf morgen
          <Termin ab={morgenAb()} />
        </button>
        <button type="button" className="heute__knopf" disabled={laeuft} onClick={() => verschieben(naechsteWocheAb())}>
          Nächste Woche
          <Termin ab={naechsteWocheAb()} />
        </button>
        <button type="button" className="heute__knopf heute__knopf--leise" disabled={laeuft} onClick={() => setFrage(null)}>
          Abbrechen
        </button>
      </div>
    </div>
  );
}

export function HeuteListe({
  heute,
  onAuftrag,
  ablaeufe,
}: {
  heute: HeuteStand;
  onAuftrag: (text: string) => void;
  /** Zwischen Titel und Handlungen: was AVA gerade selbst tut (Abläufe). Oben, weil es sonst unter einer langen Liste verschwindet. */
  ablaeufe?: ReactNode;
}): JSX.Element {
  const { eintraege, neu, melde, alleSpaeter, hinweis, hinweisZu, ansicht, stelleAnsicht } = heute;
  const [menue, setMenue] = useState<{ id: string; art: "spaeter" | "passt_nicht" } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // Offenes Menue schliesst bei Klick daneben und bei Escape.
  useEffect(() => {
    if (!menue) return;
    const zu = (ev: MouseEvent): void => {
      if (!(ev.target as HTMLElement | null)?.closest(".heute__mit-menue")) setMenue(null);
    };
    const taste = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") setMenue(null);
    };
    document.addEventListener("mousedown", zu);
    document.addEventListener("keydown", taste);
    return () => {
      document.removeEventListener("mousedown", zu);
      document.removeEventListener("keydown", taste);
    };
  }, [menue]);
  const titel = (
    <div className="heute__titelzeile">
      <h1 className="heute__h">
        Das ist <span className="ct-gradient-text">heute</span> dran
      </h1>
      <AnsichtWahl ansicht={ansicht} stelle={stelleAnsicht} />
    </div>
  );
  // Nichts offen: Die Seite bleibt stehen, mit der Bilanz des Tages und dem Weg zurueck.
  if (eintraege.length === 0 && !heute.abschluss) {
    return (
      <div className="heute">
        {titel}
        <HeuteHinweisZeile hinweis={hinweis} onZu={hinweisZu} />
        {heute.geladen && <HeuteRuhe tag={heute.tag} zuruecknehmen={heute.zuruecknehmen} />}
        {ablaeufe}
      </div>
    );
  }
  if (ansicht === "karten") {
    return (
      <div className="heute heute--karten">
        {titel}
        <HeuteHinweisZeile hinweis={hinweis} onZu={hinweisZu} />
        <HeuteKarten eintraege={eintraege} tag={heute.tag} melde={melde} zuruecknehmen={heute.zuruecknehmen} onVorbereiten={onAuftrag} onFertig={heute.abschlussZu} />
        {ablaeufe}
      </div>
    );
  }
  return (
    <div className="heute" ref={ref}>
      <div className="heute__titel">
        {titel}
        <p className="heute__unter">{zusammenfassung(eintraege)}</p>
        <HeuteHinweisZeile hinweis={hinweis} onZu={hinweisZu} />
        <AlleAnrufe ids={eintraege.filter((e) => e.art === "anruf").map((e) => e.id)} entscheidungen={eintraege.some((e) => e.art !== "anruf")} alleSpaeter={alleSpaeter} />
      </div>
      {ablaeufe}
      <ul className="heute__liste">
        {eintraege.map((e) => (
          <Eintrag
            key={e.id}
            e={e}
            neu={neu.has(e.id)}
            menue={menue?.id === e.id ? menue.art : null}
            setMenue={(m) => setMenue(m ? { id: e.id, art: m } : null)}
            melde={(id, r) => {
              setMenue(null);
              melde(id, r);
            }}
            onAuftrag={onAuftrag}
          />
        ))}
      </ul>
    </div>
  );
}

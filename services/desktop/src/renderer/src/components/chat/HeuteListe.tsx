// Heute-Liste im leeren Chat (docs/PLAN_DASHBOARD.md, H2/H3): alle
// Handlungen, die jetzt dran sind (ohne Obergrenze, die Liste scrollt), mit drei Rueckmeldungen. Feste Komponente
// statt Chat-Baustein, weil die Knoepfe direkt wirken muessen.
//
// Anzeige-Regeln fuer die laufende Aktualisierung:
//   - Nichts springt: Vorhandene Eintraege behalten ihren Platz, neue kommen oben dazu.
//   - Ein neuer Eintrag ist ein paar Sekunden hervorgehoben.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, ChevronDown, Clock, Mail, Phone, Radar, UserPlus, Workflow, X } from "lucide-react";
import { ExternalLinkIcon as ExternIcon, LinkedInIcon as Linkedin } from "../icons";
import type { HeuteAblehnGrund, HeuteEintrag, HeuteErgebnis, HeuteKanal, HeuteListe as HeuteListeDaten, HeuteRueckmeldung } from "../../../../shared/heute-types";
import { morgenAb, naechsteWocheAb, naechsterWerktagAb, terminText } from "../../../../shared/heute-termine";
import { angabenTeile } from "../../../../shared/person-dauer";
import { FirmenLogoVon } from "../FirmenLogo";

const TAG_MS = 86_400_000;

/** Die Liste laden, live halten und in stabiler Reihenfolge liefern. */
export function useHeute(): { eintraege: HeuteEintrag[]; wartend: number; geladen: boolean; neu: ReadonlySet<string>; melde: (id: string, r: HeuteRueckmeldung) => void } {
  const [daten, setDaten] = useState<HeuteListeDaten | null>(null);
  const [neu, setNeu] = useState<ReadonlySet<string>>(new Set());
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
      // Sofort aus der Sicht nehmen; „falsche Person“ bleibt stehen, bis die naechste Person feststeht.
      if (!(r.art === "passt_nicht" && r.grund === "person")) {
        setDaten((alt) => (alt ? { ...alt, eintraege: alt.eintraege.filter((e) => e.id !== id), wartend: Math.max(0, alt.wartend - 1) } : alt));
      }
      void window.api.heute
        .rueckmeldung(id, r)
        .then(uebernehmen)
        .catch(() => undefined);
    },
    [uebernehmen],
  );

  const eintraege = useMemo(() => {
    const liste = daten?.eintraege ?? [];
    const platz = new Map((reihenfolge.current ?? []).map((id, i) => [id, i]));
    return [...liste].sort((a, b) => (platz.get(a.id) ?? 99) - (platz.get(b.id) ?? 99));
  }, [daten]);

  return { eintraege, wartend: daten?.wartend ?? 0, geladen: daten !== null, neu, melde };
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

function Weg({ kanal, person }: { kanal: HeuteKanal; person: string | null }): JSX.Element {
  if ((kanal.art === "durchwahl" || kanal.art === "zentrale") && kanal.wert) {
    return (
      <span className="heute__weg">
        <a className="heute__nummer" href={`tel:${kanal.wert.replace(/[^\d+]/g, "")}`}>
          <Phone size={14} />
          {kanal.wert}
        </a>
        {kanal.art === "zentrale" && (
          <span className="heute__zentrale">
            {/* Bei kleinen Firmen ist die Firmennummer oft ein Handy; „Zentrale“ waere dann falsch. */}
            <span className="heute__marke">{/^(\+49|0049|0)\s?1[5-7]/.test(kanal.wert) ? "Firmennummer" : "Zentrale"}</span>
            {person && <span>nach {person} fragen</span>}
          </span>
        )}
      </span>
    );
  }
  if (kanal.art === "mail" && kanal.wert) {
    return (
      <span className="heute__weg">
        <a className="heute__nummer" href={`mailto:${kanal.wert}`}>
          <Mail size={14} />
          {kanal.wert}
        </a>
        <span className="heute__zentrale">keine Nummer bekannt</span>
      </span>
    );
  }
  if (kanal.art === "linkedin" && kanal.wert) {
    return (
      <span className="heute__weg">
        <a className="heute__nummer" href={kanal.wert}>
          <Linkedin size={14} />
          LinkedIn-Profil
        </a>
        <span className="heute__zentrale">keine Nummer bekannt</span>
      </span>
    );
  }
  return <span className="heute__weg heute__weg--leer">Keine Nummer und keine Adresse bekannt</span>;
}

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
  // Befund Patrick 2026-12-17: Das Profil stand nur als kleines graues Symbol neben der Nummer und
  // ging unter; der Name selbst fuehrte nirgendwohin. Jetzt oeffnet der Name das Profil.
  const profil = [e.kanal, ...e.weitereKanaele].find((k) => k.art === "linkedin" && k.wert)?.wert ?? null;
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
          {e.person && profil ? (
            <a className="heute__wer heute__wer--profil" href={profil} title={`LinkedIn-Profil von ${wer} öffnen`}>
              {wer}
              <Linkedin size={13} aria-hidden="true" />
            </a>
          ) : e.person ? (
            <span className="heute__wer">{wer}</span>
          ) : (
            <Link className="heute__wer heute__wer--firma" to={`/companies/${encodeURIComponent(e.companyId)}`}>
              {wer}
            </Link>
          )}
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
        <div className="heute__wege">
          <Weg kanal={e.kanal} person={e.person?.name ?? null} />
          {e.weitereKanaele
            .filter((k) => k.wert)
            .map((k) => (
              <a key={k.art} className="heute__nebenweg" href={k.art === "mail" ? `mailto:${k.wert}` : (k.wert ?? "#")} title={k.art === "mail" ? (k.wert ?? "") : "LinkedIn-Profil öffnen"}>
                {k.art === "mail" ? <Mail size={14} aria-hidden="true" /> : <Linkedin size={14} aria-hidden="true" />}
                <span>{k.art === "mail" ? "E-Mail" : "LinkedIn"}</span>
              </a>
            ))}
        </div>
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

export function HeuteListe({
  eintraege,
  neu,
  melde,
  onAuftrag,
  ablaeufe,
}: {
  eintraege: HeuteEintrag[];
  neu: ReadonlySet<string>;
  melde: (id: string, r: HeuteRueckmeldung) => void;
  onAuftrag: (text: string) => void;
  /** Zwischen Titel und Handlungen: was AVA gerade selbst tut (Abläufe). Oben, weil es sonst unter einer langen Liste verschwindet. */
  ablaeufe?: ReactNode;
}): JSX.Element {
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
  return (
    <div className="heute" ref={ref}>
      <div className="heute__titel">
        <h1 className="heute__h">
          Das ist <span className="ct-gradient-text">heute</span> dran
        </h1>
        <p className="heute__unter">
          {zusammenfassung(eintraege)}
        </p>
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

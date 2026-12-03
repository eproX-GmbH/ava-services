// Heute-Liste im leeren Chat (docs/PLAN_DASHBOARD.md, H2/H3): hoechstens fuenf
// Handlungen, die jetzt dran sind, mit drei Rueckmeldungen. Feste Komponente
// statt Chat-Baustein, weil die Knoepfe direkt wirken muessen.
//
// Anzeige-Regeln fuer die laufende Aktualisierung:
//   - Nichts springt: Vorhandene Eintraege behalten ihren Platz, neue kommen oben dazu.
//   - Ein neuer Eintrag ist ein paar Sekunden hervorgehoben.
//   - Die Obergrenze setzt der Hauptprozess; verdraengte Eintraege verschwinden.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { Check, ChevronDown, Clock, Mail, Phone, X } from "lucide-react";
import { ExternalLinkIcon as ExternIcon, LinkedInIcon as Linkedin } from "../icons";
import type { HeuteAblehnGrund, HeuteEintrag, HeuteKanal, HeuteListe as HeuteListeDaten, HeuteRueckmeldung } from "../../../../shared/heute-types";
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

/** 09:00 Uhr am Zieltag; „naechste Woche“ ist der kommende Montag. */
function spaeterBis(wahl: "morgen" | "woche"): string {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  if (wahl === "morgen") d.setDate(d.getDate() + 1);
  else d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return d.toISOString();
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
            <span className="heute__marke">Zentrale</span>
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
  const wer = e.person?.name ?? e.companyName;
  const quelle = e.quellen[0] ?? null;
  return (
    <li className={`heute__eintrag${neu ? " heute__eintrag--neu" : ""}`}>
      <FirmenLogoVon companyId={e.companyId} name={e.companyName} groesse={40} />
      <div className="heute__inhalt">
        <div className="heute__kopf">
          {e.person ? (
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
        <div className="heute__wege">
          <Weg kanal={e.kanal} person={e.person?.name ?? null} />
          {e.weitereKanaele
            .filter((k) => k.wert)
            .map((k) => (
              <a key={k.art} className="heute__nebenweg" href={k.art === "mail" ? `mailto:${k.wert}` : (k.wert ?? "#")} title={k.art === "mail" ? (k.wert ?? "") : "LinkedIn-Profil öffnen"} aria-label={k.art === "mail" ? "E-Mail schreiben" : "LinkedIn-Profil öffnen"}>
                {k.art === "mail" ? <Mail size={14} /> : <Linkedin size={14} />}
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
        </p>
        <div className="heute__aktionen">
          <button type="button" className="heute__knopf heute__knopf--haupt" onClick={() => melde(e.id, { art: "erledigt" })}>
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
                <button type="button" role="menuitem" onClick={() => melde(e.id, { art: "spaeter", bis: spaeterBis("morgen") })}>
                  Morgen
                </button>
                <button type="button" role="menuitem" onClick={() => melde(e.id, { art: "spaeter", bis: spaeterBis("woche") })}>
                  Nächste Woche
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
      </div>
    </li>
  );
}

export function HeuteListe({
  eintraege,
  wartend,
  neu,
  melde,
  onAuftrag,
}: {
  eintraege: HeuteEintrag[];
  wartend: number;
  neu: ReadonlySet<string>;
  melde: (id: string, r: HeuteRueckmeldung) => void;
  onAuftrag: (text: string) => void;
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
  const mehr = wartend - eintraege.length;
  return (
    <div className="heute" ref={ref}>
      <div className="heute__titel">
        <h1 className="heute__h">
          Das ist <span className="ct-gradient-text">heute</span> dran
        </h1>
        <p className="heute__unter">
          {eintraege.length === 1 ? "Ein Anlass, bei dem" : `${eintraege.length} Anlässe, bei denen`} sich jetzt ein Anruf lohnt.
          {mehr > 0 && ` ${mehr === 1 ? "Ein weiterer wartet" : `${mehr} weitere warten`} dahinter.`}
        </p>
      </div>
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

// Wisch-Ansicht der Heute-Liste: ein Kartenstapel statt der Liste. Rechts heisst Kontakt aufnehmen,
// links passt nicht, hoch kommt morgen wieder; ein Tipp dreht die Karte um. Dieselben Rueckmeldungen
// wie in der Liste, dazu Zuruecknehmen, Tagesbilanz und Serie.
// Derselbe Ordner wie in der Web-App (siehe ablauf.ts); Unterschiede stehen nur in plattform.tsx.

import { useEffect, useRef, useState, type CSSProperties, type JSX, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Building2, Check, ChevronRight, Clock, FileText, Flame, Globe, Layers, List, Mail, Phone, Radar, RotateCcw, Undo2, UserPlus, Workflow, X } from "lucide-react";
import { balken, bilanz, buchstaben, hostAus, istWeb, marke, ortAus, stapelfolge, telLink, verlauf, wege, zentraleName, zielName, type Grund, type KartenEintrag, type KartenTag, type Richtung, type Rueckmeldung } from "./ablauf";
import { konfetti } from "./konfetti";
import { useLogoBild } from "./logo-bild";
import { angaben, AUSSEN, entscheidungsZiel, firmenZiel, LinkedInZeichen, morgen, personenZiel, useKartenLogo, useOeffnen, Verweis } from "./plattform";
import { tasteFrei, ziehbar } from "./ziehen";
import "./karten.css";

export type Ansicht = "liste" | "karten";

/** Umschalter neben der Ueberschrift, in beiden Ansichten an derselben Stelle. */
export function AnsichtWahl({ ansicht, stelle }: { ansicht: Ansicht; stelle: (a: Ansicht) => void }): JSX.Element {
  return (
    <div className="hk-wahl" role="group" aria-label="Ansicht">
      <button type="button" aria-pressed={ansicht === "liste"} onClick={() => stelle("liste")}>
        <List size={16} aria-hidden="true" />
        Liste
      </button>
      <button type="button" aria-pressed={ansicht === "karten"} onClick={() => stelle("karten")}>
        <Layers size={16} aria-hidden="true" />
        Karten
      </button>
    </div>
  );
}

const TAG_MS = 86_400_000;
function alter(iso: string): string {
  const tage = Math.floor((Date.now() - new Date(iso).setHours(0, 0, 0, 0)) / TAG_MS);
  return tage <= 0 ? "heute" : tage === 1 ? "gestern" : `vor ${tage} Tagen`;
}

const name = (e: KartenEintrag): string => e.person?.name ?? (e.art === "anruf" ? e.companyName : marke(e));

const GRUENDE: Array<{ grund: Grund; text: string; danach: (firma: string) => string }> = [
  { grund: "person", text: "Falsche Person", danach: (f) => `AVA sucht bei ${f} die nächste passende Person.` },
  { grund: "anlass", text: "Anlass uninteressant", danach: () => "Verstanden, diese Art Anlass ruht bei der Firma erst einmal." },
  { grund: "kontakt", text: "Schon in Kontakt", danach: () => "Verstanden, die Firma ruht erst einmal." },
  { grund: "firma", text: "Firma passt nicht", danach: () => "Verstanden, die Firma ruht, und AVA lernt daraus." },
];

/** Logo auf heller Platte, sonst die Anfangsbuchstaben auf einem ruhigen Verlauf. */
function Kopfbild({ e }: { e: KartenEintrag }): JSX.Element {
  const anruf = e.art === "anruf";
  const logo = useKartenLogo(anruf ? e.companyId : null);
  const bild = useLogoBild(logo);
  const oben = (
    <div className="hk-marke">
      <span>{marke(e)}</span>
      <span>{alter(e.signalAm)}</span>
    </div>
  );
  if (!anruf) {
    const Symbol = e.art === "freigabe" ? Workflow : e.art === "lead" ? UserPlus : Radar;
    return (
      <div className="hk-feld" style={{ background: `linear-gradient(150deg, ${verlauf(e)})` }}>
        {(e.anzahl ?? 1) > 1 && <u aria-hidden="true">{e.anzahl}</u>}
        <b>
          <Symbol size={72} strokeWidth={1.8} aria-hidden="true" />
        </b>
        {oben}
      </div>
    );
  }
  if (!logo) {
    return (
      <div className="hk-feld" style={{ background: `linear-gradient(150deg, ${verlauf(e)})` }}>
        <b className="hk-kuerzel" aria-hidden="true">
          {buchstaben(e.companyName)}
        </b>
        {oben}
      </div>
    );
  }
  const f = bild?.farbe;
  return (
    <div className="hk-feld hk-feld--bild" style={f ? { background: `linear-gradient(150deg, color-mix(in oklab, ${f} 82%, #000), color-mix(in oklab, ${f} 78%, #fff))` } : undefined}>
      <div className={`hk-platte${logo.zeichen ? " hk-platte--zeichen" : ""}${bild?.hell ? " hk-platte--dunkel" : ""}`}>
        {bild && <img src={bild.src} alt={`Logo ${e.companyName}`} draggable={false} style={logo.hoechstens ? { maxWidth: `min(76%, ${logo.hoechstens}px)` } : undefined} />}
      </div>
      {oben}
    </div>
  );
}

/** Eine Zeile der Rueckseite; mit Adresse ist die ganze Zeile anklickbar. */
function Zeile({ symbol, titel, wert, zusatz, href, innen, pfeil }: { symbol: ReactNode; titel: string; wert: string; zusatz?: string | null; href: string; innen?: boolean; pfeil?: boolean }): JSX.Element {
  const inhalt = (
    <>
      {symbol}
      <span>{titel}</span>
      <strong>
        {wert}
        {zusatz && <em>{zusatz}</em>}
      </strong>
      {innen ? <ChevronRight size={15} aria-hidden="true" /> : pfeil ? <ArrowUpRight size={15} aria-hidden="true" /> : <i />}
    </>
  );
  return innen ? (
    <Verweis href={href}>{inhalt}</Verweis>
  ) : (
    <a href={href} {...(/^https?:/i.test(href) ? AUSSEN : {})}>
      {inhalt}
    </a>
  );
}

function EntscheidenKnopf({ e }: { e: KartenEintrag }): JSX.Element {
  const ziel = entscheidungsZiel(e);
  return ziel ? (
    <Verweis href={ziel} className="hk-knopf hk-knopf--haupt">
      {zielName(e)}
      <ArrowRight size={17} aria-hidden="true" />
    </Verweis>
  ) : (
    <p className="hk-leise">Entscheiden kannst du in AVA am Rechner.</p>
  );
}

interface KarteProps {
  e: KartenEintrag;
  /** 0 = oben; null = fliegt gerade hinaus. */
  platz: number | null;
  raus: Richtung | null;
  /** Zurueckgeholt: Aus dieser Richtung fliegt die Karte wieder herein. */
  herein: Richtung | null;
  um: boolean;
  dreh: () => void;
  gewischt: (r: Richtung) => void;
  vorbereiten: (e: KartenEintrag) => void;
}

function Karte({ e, platz, raus, herein, um, dreh, gewischt, vorbereiten }: KarteProps): JSX.Element {
  const el = useRef<HTMLElement>(null);
  const stand = useRef({ frei: false, um, dreh, gewischt });
  useEffect(() => {
    stand.current = { frei: platz === 0, um, dreh, gewischt };
  });
  useEffect(
    () =>
      ziehbar(el.current!, {
        frei: () => stand.current.frei,
        um: () => stand.current.um,
        fertig: (w) => (w === "tipp" ? stand.current.dreh() : stand.current.gewischt(w)),
      }),
    [],
  );

  const anruf = e.art === "anruf";
  const w = wege(e);
  const ort = ortAus(e.firma?.anschrift);
  const teile = angaben(e);
  const firmaZeile = anruf ? [e.person ? e.companyName : null, ort].filter(Boolean).join(", ") : "";
  const titel = anruf ? name(e) : e.grund;
  return (
    <article ref={el} className="hk-karte" data-platz={platz ?? undefined} data-raus={raus ?? undefined} data-herein={herein ?? undefined} data-um={um || undefined} inert={platz !== 0} aria-label={titel} style={{ zIndex: platz === null ? 200 : 100 - platz }}>
      <div className="hk-dreh">
        <div className="hk-vorn" inert={um}>
          <Kopfbild e={e} />
          <div className="hk-text">
            <div className={`hk-name${anruf ? "" : " hk-name--satz"}`}>{titel}</div>
            {anruf && (
              <div className="hk-rolle">
                {e.person?.rolle}
                {e.person?.rolle && firmaZeile && <br />}
                {firmaZeile}
              </div>
            )}
            <div className={`hk-grund${anruf ? "" : " hk-grund--leise"}`}>{anruf ? e.grund : e.einordnung}</div>
            {anruf ? (
              <div className="hk-wege">
                <span className={w.nummer ? undefined : "hk-nein"}>
                  <Phone size={14} aria-hidden="true" />
                  {!w.nummer ? "keine Nummer" : w.zentrale ? zentraleName(w.nummer) : "Durchwahl"}
                </span>
                {w.mail && (
                  <span>
                    <Mail size={14} aria-hidden="true" />
                    Mail
                  </span>
                )}
                {w.linkedin && (
                  <span>
                    <LinkedInZeichen size={13} />
                    LinkedIn
                  </span>
                )}
                {w.website && !w.mail && (
                  <span>
                    <Globe size={14} aria-hidden="true" />
                    Website
                  </span>
                )}
              </div>
            ) : (
              <div className="hk-entscheiden">
                <EntscheidenKnopf e={e} />
              </div>
            )}
            <button type="button" className="hk-nur-tastatur" onClick={dreh}>
              Details zeigen
            </button>
          </div>
        </div>
        <div className="hk-hinten" inert={!um}>
          <div className="hk-oben">
            <div>
              <h2>{anruf ? <Verweis href={personenZiel(e)}>{titel}</Verweis> : titel}</h2>
              {anruf && (e.person?.rolle || teile.length > 0) && <p className="hk-leise">{[e.person?.rolle, ...teile].filter(Boolean).join(" · ")}</p>}
            </div>
            <button type="button" className="hk-drehen" onClick={dreh} aria-label="Karte zurückdrehen" title="Karte zurückdrehen">
              <RotateCcw size={18} aria-hidden="true" />
            </button>
          </div>
          {anruf && e.grund.length > 110 && <p>{e.grund}</p>}
          {e.einordnung && <p className={anruf ? "hk-leise" : undefined}>{e.einordnung}</p>}
          {anruf ? (
            <>
              <div className="hk-zeilen">
                {w.nummer && <Zeile symbol={<Phone size={17} aria-hidden="true" />} titel={w.zentrale ? zentraleName(w.nummer) : "Durchwahl"} wert={w.nummer} zusatz={w.zentrale && e.person ? `nach ${e.person.name} fragen` : null} href={telLink(w.nummer)} />}
                {w.firmennummer && <Zeile symbol={<Phone size={17} aria-hidden="true" />} titel={zentraleName(w.firmennummer)} wert={w.firmennummer} href={telLink(w.firmennummer)} />}
                {w.mail && <Zeile symbol={<Mail size={17} aria-hidden="true" />} titel="E-Mail" wert={w.mail} zusatz={w.mailPruefung} href={`mailto:${w.mail}`} />}
                {w.linkedin && <Zeile symbol={<LinkedInZeichen size={16} />} titel="LinkedIn" wert="Profil öffnen" href={w.linkedin} pfeil />}
                {w.website && <Zeile symbol={<Globe size={17} aria-hidden="true" />} titel="Website" wert={hostAus(w.website)} href={w.website} pfeil />}
                <Zeile symbol={<Building2 size={17} aria-hidden="true" />} titel="Firma" wert={e.companyName} zusatz={e.firma?.anschrift} href={firmenZiel(e)} innen />
                {e.quellen.filter((q) => istWeb(q.url)).slice(0, 2).map((q) => (
                  <Zeile key={q.url} symbol={<FileText size={17} aria-hidden="true" />} titel="Quelle" wert={q.titel || hostAus(q.url)} href={q.url} pfeil />
                ))}
              </div>
              {(e.vielleicht ?? []).length > 0 && <p className="hk-leise">Vielleicht dieselbe Person: {e.vielleicht!.map((v) => v.name).join(", ")}</p>}
              <button type="button" className="hk-knopf" onClick={() => vorbereiten(e)}>
                Gespräch vorbereiten lassen
              </button>
            </>
          ) : (
            <EntscheidenKnopf e={e} />
          )}
        </div>
      </div>
      <div className="hk-stempel hk-stempel--rechts" aria-hidden="true">
        {!anruf ? "Ansehen" : w.nummer ? "Anrufen" : "Schreiben"}
      </div>
      <div className="hk-stempel hk-stempel--links" aria-hidden="true">
        {anruf ? "Passt nicht" : "Morgen"}
      </div>
      <div className="hk-stempel hk-stempel--hoch" aria-hidden="true">
        Morgen wieder
      </div>
    </article>
  );
}

/** Nach dem Wisch nach rechts: alle Wege gross, danach ein Tipp, wie es lief. */
function KontaktTafel({ e, ergebnis, doch }: { e: KartenEintrag; ergebnis: (r: Rueckmeldung) => void; doch: () => void }): JSX.Element {
  const haupt = useRef<HTMLAnchorElement>(null);
  const logo = useKartenLogo(e.companyId);
  const bild = useLogoBild(logo);
  const w = wege(e);
  useEffect(() => haupt.current?.focus({ preventScroll: true }), []);
  const ziel = w.nummer
    ? { href: telLink(w.nummer), text: w.nummer, symbol: <Phone size={20} aria-hidden="true" /> }
    : w.mail
      ? { href: `mailto:${w.mail}`, text: "Mail schreiben", symbol: <Mail size={20} aria-hidden="true" /> }
      : w.linkedin
        ? { href: w.linkedin, text: "Auf LinkedIn schreiben", symbol: <LinkedInZeichen size={18} /> }
        : null;
  const wer = name(e);
  return (
    <div className="hk-tafel" role="group" aria-label="Kontakt aufnehmen">
      <div className="hk-paar">
        <span>Du</span>
        <span className={bild?.hell ? "hk-paar--dunkel" : undefined}>{bild ? <img src={bild.src} alt="" draggable={false} /> : buchstaben(e.companyName)}</span>
      </div>
      <div>
        <h2>{w.nummer ? `Ruf ${wer} an` : ziel ? `Schreib ${wer}` : wer}</h2>
        <p>{!ziel ? "Noch kein Kontaktweg bekannt. In der Firmenansicht kann AVA danach suchen." : w.zentrale && e.person ? `${zentraleName(w.nummer!)} von ${e.companyName}, nach ${e.person.name} fragen` : e.person ? e.companyName : (e.firma?.anschrift ?? "")}</p>
      </div>
      {ziel ? (
        <a ref={haupt} className="hk-knopf hk-knopf--haupt" href={ziel.href} {...(/^https?:/i.test(ziel.href) ? AUSSEN : {})}>
          {ziel.symbol}
          {ziel.text}
        </a>
      ) : null}
      <div className="hk-reihe hk-reihe--frei">
        {w.nummer && w.mail && (
          <a className="hk-knopf" href={`mailto:${w.mail}`} title={[w.mail, w.mailPruefung].filter(Boolean).join(", ")}>
            <Mail size={16} aria-hidden="true" />
            Mail
          </a>
        )}
        {w.linkedin && ziel?.href !== w.linkedin && (
          <a className="hk-knopf" href={w.linkedin} {...AUSSEN}>
            <LinkedInZeichen size={15} />
            LinkedIn
          </a>
        )}
        {w.website && (
          <a className="hk-knopf" href={w.website} title={hostAus(w.website)} {...AUSSEN}>
            <Globe size={16} aria-hidden="true" />
            Website
          </a>
        )}
        <Verweis className="hk-knopf" href={firmenZiel(e)} title={`${e.companyName} in AVA öffnen`}>
          <Building2 size={16} aria-hidden="true" />
          Firma
        </Verweis>
      </div>
      <p className="hk-frage">Wie lief es?</p>
      <div className="hk-reihe">
        <button type="button" className="hk-knopf" onClick={() => ergebnis(w.nummer ? { art: "erledigt", ergebnis: "erreicht" } : { art: "erledigt" })}>
          {w.nummer ? "Erreicht" : "Geschrieben"}
        </button>
        <button type="button" className="hk-knopf" onClick={() => ergebnis({ art: "erledigt", ergebnis: "termin" })}>
          Termin!
        </button>
        <button type="button" className="hk-knopf" onClick={() => ergebnis(w.nummer ? { art: "erledigt", ergebnis: "nicht_erreicht" } : { art: "spaeter", bis: morgen() })}>
          {w.nummer ? "Nicht erreicht" : "Später"}
        </button>
      </div>
      <button type="button" className="hk-still" onClick={doch}>
        Doch noch nicht, Karte zurück
      </button>
    </div>
  );
}

const abschlussText = (b: ReturnType<typeof bilanz>): string =>
  b.termine > 0 ? `${b.termine === 1 ? "Ein Termin" : `${b.termine} Termine`} vereinbart. Starker Tag.` : b.bearbeitet === 0 ? "Alles kommt morgen wieder." : "Deine Liste ist leer. Gut gemacht.";

function Zahlen({ b }: { b: ReturnType<typeof bilanz> }): JSX.Element {
  return (
    <div className="hk-zahlen">
      <div>
        <b>{b.erledigt}</b>erledigt
      </div>
      <div>
        <b>{b.termine}</b>
        {b.termine === 1 ? "Termin" : "Termine"}
      </div>
      <div>
        <b>{b.wieder}</b>
        {b.wieder === 1 ? "kommt wieder" : "kommen wieder"}
      </div>
      <div>
        <b>{b.weg}</b>passt nicht
      </div>
    </div>
  );
}

const Serie = ({ tage }: { tage: number }): JSX.Element => (
  <span className="hk-serie" title="So viele Tage in Folge hast du etwas bearbeitet. Wochenenden und Tage ohne Einträge unterbrechen die Serie nicht.">
    <Flame size={17} aria-hidden="true" />
    {tage} Tage in Folge
  </span>
);

/** Ohne offene Eintraege, in beiden Ansichten: was heute geschafft ist und der Weg zurueck zum letzten Eintrag. */
export function HeuteRuhe({ tag, zuruecknehmen }: { tag: KartenTag; zuruecknehmen: (schritt: string) => void }): JSX.Element {
  const b = bilanz(tag);
  const durch = tag.schritte.length > 0;
  const z = tag.zurueck;
  return (
    <div className="hk hk--ruhe">
      <div className="hk-ruhe-kopf">
        <span aria-hidden="true">
          <Check size={22} />
        </span>
        <div>
          <h2>{durch ? "Alles durch" : "Gerade ist nichts dran"}</h2>
          <p>{durch ? abschlussText(b) : "Neue Anlässe erscheinen hier von selbst."}</p>
        </div>
        {tag.serie > 1 && <Serie tage={tag.serie} />}
      </div>
      {durch && <Zahlen b={b} />}
      {z && (
        <div className="hk-zuletzt">
          <span>
            Zuletzt: <b>{z.name}</b>
          </span>
          <button type="button" className="hk-knopf" onClick={() => zuruecknehmen(z.schritt)}>
            <Undo2 size={17} aria-hidden="true" />
            Zurückholen
          </button>
        </div>
      )}
    </div>
  );
}

function AbschlussTafel({ tag, zurueck, fertig }: { tag: KartenTag; zurueck: () => void; fertig: () => void }): JSX.Element {
  const el = useRef<HTMLDivElement>(null);
  const b = bilanz(tag);
  const menge = b.bearbeitet === 0 ? 0 : b.termine > 0 ? 130 : 70;
  const gefeiert = useRef(false);
  useEffect(() => {
    if (gefeiert.current) return;
    gefeiert.current = true;
    konfetti(el.current, menge);
  }, [menge]);
  return (
    <div className="hk-tafel" role="group" aria-label="Alles durch" ref={el}>
      <h2>Alles durch!</h2>
      <p>{abschlussText(b)}</p>
      <Zahlen b={b} />
      {tag.serie > 1 && (
        <>
          <div className="hk-tage" aria-hidden="true">
            {Array.from({ length: Math.min(7, tag.serie) }, (_, i) => (
              <span key={i}>
                <Check size={18} />
              </span>
            ))}
          </div>
          <p>{tag.serie} Tage in Folge drangeblieben</p>
        </>
      )}
      <button type="button" className="hk-knopf hk-knopf--haupt" onClick={fertig}>
        Fertig
      </button>
      {tag.zurueck && (
        <button type="button" className="hk-still" onClick={zurueck}>
          Letzte Karte zurückholen
        </button>
      )}
    </div>
  );
}

type Meldung = { art: "text"; fett?: string; text: string } | { art: "gruende"; e: KartenEintrag } | null;

/** Runder Knopf unter dem Stapel, mit Beschriftung. */
function Taste({ text, symbol, farbe, klein, aus, onClick }: { text: string; symbol: ReactNode; farbe: string; klein?: boolean; aus: boolean; onClick: () => void }): JSX.Element {
  return (
    <div>
      <button type="button" className={`hk-rund hk-rund--${farbe}${klein ? " hk-rund--klein" : ""}`} disabled={aus} aria-label={text} title={text} onClick={onClick}>
        {symbol}
      </button>
      <span aria-hidden="true">{text}</span>
    </div>
  );
}

export function HeuteKarten({
  eintraege,
  tag,
  melde,
  zuruecknehmen,
  onVorbereiten,
  onFertig,
}: {
  eintraege: KartenEintrag[];
  tag: KartenTag;
  melde: (id: string, r: Rueckmeldung) => void;
  zuruecknehmen: (schritt: string) => void;
  onVorbereiten: (text: string) => void;
  /** Abschlusskarte weggeklickt; danach zeigt die Seite HeuteRuhe. */
  onFertig: () => void;
}): JSX.Element {
  const oeffnen = useOeffnen();
  const buehne = useRef<HTMLElement>(null);
  const [reihe, setReihe] = useState<string[] | null>(null);
  const [oben, setOben] = useState<string | null>(null);
  const [raus, setRaus] = useState<Array<{ e: KartenEintrag; weg: Richtung }>>([]);
  const [herein, setHerein] = useState<{ id: string; von: Richtung } | null>(null);
  const [kontakt, setKontakt] = useState<KartenEintrag | null>(null);
  const [um, setUm] = useState<string | null>(null);
  const [meldung, setMeldung] = useState<Meldung>(null);

  // Abgleich mit der Liste beim Zeichnen: Die oberste Karte wechselt nur durch den Nutzer.
  const ids = eintraege.map((e) => e.id);
  const soll = stapelfolge(reihe, ids, oben);
  if (reihe === null || soll.length !== reihe.length || soll.some((id, i) => id !== reihe[i])) setReihe(soll);
  if (oben !== null && ids.includes(oben)) setOben(null);

  const zu = new Map(eintraege.map((e) => [e.id, e]));
  const fliegt = new Set(raus.map((r) => r.e.id));
  const stapel = soll.flatMap((id) => (fliegt.has(id) || id === kontakt?.id ? [] : [zu.get(id)!]));
  const oberste = kontakt ? null : (stapel[0] ?? null);
  const anruf = oberste ? oberste.art === "anruf" : true;
  const offen = eintraege.length;
  const geschafft = tag.schritte.reduce((n, s) => n + s.anzahl, 0);
  const schluss = offen === 0 && !kontakt;

  const fliege = (e: KartenEintrag, weg: Richtung): void => {
    setRaus((alt) => [...alt.filter((r) => r.e.id !== e.id), { e, weg }]);
    window.setTimeout(() => setRaus((alt) => alt.filter((r) => r.e !== e)), 420);
    setUm(null);
    setHerein(null);
    try {
      navigator.vibrate?.(12);
    } catch {
      // Ohne Rueckmeldung am Finger geht es genauso.
    }
  };

  const wische = (r: Richtung): void => {
    const e = oberste;
    if (!e) return;
    if (r === "rechts" && e.art !== "anruf") {
      const ziel = entscheidungsZiel(e);
      if (!ziel) return setMeldung({ art: "text", text: "Entscheiden kannst du in AVA am Rechner. Die Karte bleibt liegen." });
      fliege(e, r);
      // Die Karte darf noch hinausfliegen, bevor die Seite wechselt.
      window.setTimeout(() => oeffnen(ziel), 240);
      return;
    }
    fliege(e, r);
    if (r === "rechts") {
      setKontakt(e);
      setMeldung(null);
    } else if (r === "links" && e.art === "anruf") {
      melde(e.id, { art: "passt_nicht" });
      setMeldung({ art: "gruende", e });
    } else {
      melde(e.id, { art: "spaeter", bis: morgen() });
      setMeldung({ art: "text", fett: name(e), text: "kommt morgen wieder." });
    }
  };

  const ergebnis = (r: Rueckmeldung): void => {
    const e = kontakt;
    if (!e) return;
    setKontakt(null);
    melde(e.id, r);
    if (r.art === "erledigt" && r.ergebnis === "termin") {
      konfetti(buehne.current, 90);
      setMeldung({ art: "text", fett: `Termin mit ${name(e)}!`, text: "Stark." });
    } else if (r.art === "erledigt" && r.ergebnis !== "nicht_erreicht") setMeldung({ art: "text", fett: name(e), text: "ist abgehakt. Weiter geht’s." });
    else setMeldung({ art: "text", fett: name(e), text: r.art === "spaeter" ? "kommt morgen wieder." : "steht am nächsten Werktag wieder auf der Liste." });
  };

  const doch = (): void => {
    if (!kontakt) return;
    setHerein({ id: kontakt.id, von: "rechts" });
    setRaus((alt) => alt.filter((r) => r.e.id !== kontakt.id));
    setKontakt(null);
    setMeldung(null);
  };

  const hole = (): void => {
    const z = tag.zurueck;
    if (!z || kontakt) return;
    const art = tag.schritte.at(-1)?.art;
    setRaus((alt) => alt.filter((r) => r.e.id !== z.id));
    setOben(z.id);
    setHerein({ id: z.id, von: art === "passt_nicht" ? "links" : art === "spaeter" ? "hoch" : "rechts" });
    setUm(null);
    setMeldung(null);
    zuruecknehmen(z.schritt);
  };

  const wende = (e: KartenEintrag): void => setUm((alt) => (alt === e.id ? null : e.id));

  const taste = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    taste.current = (e) => {
      if (!tasteFrei(e)) return;
      if (e.key.toLowerCase() === "z") hole();
      else if (!oberste) return;
      else if (e.key === "ArrowRight") wische("rechts");
      else if (e.key === "ArrowLeft") wische("links");
      else if (e.key === "ArrowUp") wische("hoch");
      else if (e.key === " ") wende(oberste);
      else return;
      e.preventDefault();
    };
  });
  useEffect(() => {
    const h = (e: KeyboardEvent): void => taste.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const vorbereiten = (e: KartenEintrag): void => onVorbereiten(`Erzähl mir mehr zum Anlass bei ${e.companyName} („${e.grund}“) und bereite das Gespräch${e.person ? ` mit ${e.person.name}` : ""} vor.`);

  const gezeichnet = [...raus.map((r) => ({ e: r.e, platz: null, weg: r.weg as Richtung | null })), ...stapel.slice(0, 3).map((e, i) => ({ e, platz: kontakt ? i + 1 : i, weg: null }))];
  const abschnitte = balken(tag, offen);

  return (
    <div className="hk">
      <div className="hk-stand">
        <span aria-live="polite">
          {schluss ? (
            <b>Alles durch</b>
          ) : (
            <>
              <b>{geschafft + 1}</b> von {geschafft + offen}
            </>
          )}
        </span>
        {tag.serie > 1 && <Serie tage={tag.serie} />}
      </div>
      <div className="hk-balken" aria-hidden="true">
        {abschnitte.map((a, i) => (
          <i key={i} className={`hk-balken--${a.art}`} style={{ "--hk-breite": a.breite } as CSSProperties} />
        ))}
      </div>
      <section ref={buehne} className="hk-buehne" data-hk-buehne="" aria-label="Karten">
        <div className="hk-seite hk-seite--links" aria-hidden="true">
          <span>{anruf ? <X size={26} /> : <Clock size={24} />}</span>
          {anruf ? "Passt nicht" : "Morgen"}
        </div>
        <div className="hk-stapel">
          {gezeichnet.map(({ e, platz, weg }) => (
            <Karte key={e.id} e={e} platz={platz} raus={weg} herein={herein?.id === e.id ? herein.von : null} um={um === e.id} dreh={() => wende(e)} gewischt={wische} vorbereiten={vorbereiten} />
          ))}
          {kontakt && <KontaktTafel e={kontakt} ergebnis={ergebnis} doch={doch} />}
          {schluss && <AbschlussTafel tag={tag} zurueck={hole} fertig={onFertig} />}
        </div>
        <div className="hk-seite hk-seite--rechts" aria-hidden="true">
          <span>{anruf ? <Phone size={24} /> : <ArrowRight size={24} />}</span>
          {anruf ? "Kontakt aufnehmen" : "Ansehen"}
        </div>
      </section>
      {!schluss && (
        <div className={`hk-tasten${kontakt ? " hk-tasten--aus" : ""}`}>
          <Taste text="Zurück" symbol={<Undo2 size={20} aria-hidden="true" />} farbe="gold" klein aus={!tag.zurueck || !!kontakt} onClick={hole} />
          {anruf && <Taste text="Passt nicht" symbol={<X size={29} aria-hidden="true" />} farbe="rot" aus={!oberste} onClick={() => wische("links")} />}
          <Taste text="Morgen" symbol={<Clock size={21} aria-hidden="true" />} farbe="cyan" klein aus={!oberste} onClick={() => wische("hoch")} />
          <Taste text={anruf ? "Kontakt" : "Ansehen"} symbol={anruf ? <Phone size={25} aria-hidden="true" /> : <ArrowRight size={27} aria-hidden="true" />} farbe="aqua" aus={!oberste} onClick={() => wische("rechts")} />
        </div>
      )}
      {/* Auch nach der letzten Karte: Der Grund fuer „passt nicht“ laesst sich noch nennen. */}
      {(!schluss || meldung?.art === "gruende") && (
        <div className="hk-meldung" aria-live="polite">
          {meldung?.art === "text" ? (
            <span>
              {meldung.fett && <b>{meldung.fett} </b>}
              {meldung.text}
            </span>
          ) : meldung?.art === "gruende" ? (
            <>
              <span>
                <b>{name(meldung.e)}</b> ist von der Liste. Warum?
              </span>
              <div className="hk-chips">
                {GRUENDE.filter((g) => g.grund !== "person" || meldung.e.person).map((g) => (
                  <button
                    key={g.grund}
                    type="button"
                    onClick={() => {
                      melde(meldung.e.id, { art: "passt_nicht", grund: g.grund });
                      setMeldung({ art: "text", text: g.danach(meldung.e.companyName) });
                    }}
                  >
                    {g.text}
                  </button>
                ))}
              </div>
            </>
          ) : kontakt ? null : (
            <>
              <span className="hk-hand">Karte wischen oder antippen für Details</span>
              <span className="hk-tastatur">
                <span>
                  <kbd>←</kbd>
                  {anruf ? "passt nicht" : "morgen"}
                </span>
                <span>
                  <kbd>↑</kbd>morgen
                </span>
                <span>
                  <kbd>→</kbd>
                  {anruf ? "Kontakt" : "ansehen"}
                </span>
                <span>
                  <kbd>Leertaste</kbd>Details
                </span>
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

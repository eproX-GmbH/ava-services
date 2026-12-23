// Reiter „Übersicht“: Was die Firma macht, das Wichtigste aus dem Abschluss, Neuestes, wichtige
// Personen und der Steckbrief. Jede Angabe steht genau einmal auf der Seite; Karten ohne Inhalt
// entfallen, Tieferes liegt einen Klick weiter im passenden Reiter.
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { gatewayFetch } from "../../api/gateway";
import { fmtShareCapital, mapsEmbedUrl, mapsHref, telHref } from "../../lib/format";
import { juengsterLagebericht, type Publikation } from "../../lib/finanzen";
import { gruendungsLabel, kapitalLabel, positionText, registerName, wichtigstePersonen, type FirmenPerson } from "../../lib/firma-personen";
import { genau, relativ, useZeitachse, type Eintrag } from "../../lib/zeitachse";
import { parseNaceFromProfile } from "../../../../shared/nace-divisions";
import { kartenSuche } from "../../../../shared/adresse";
import type { RegisterLand } from "../../../../shared/register-land";
import { CompanyCrmPanel } from "../CompanyCrmPanel";

const SOCIAL_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  xing: "XING",
  instagram: "Instagram",
  facebook: "Facebook",
  twitter: "X",
  x: "X",
  youtube: "YouTube",
  tiktok: "TikTok",
};
const NEUESTES_MAX = 4;
const GEGENSTAND_KURZ = 160;

export interface UebersichtProps {
  companyId: string;
  companyName: string;
  country: string | null;
  registerType: string | null;
  rechtsform: string | null;
  /** Profiltext, fertig zum Anzeigen. */
  profilText: string | null;
  profil?: { profile?: string | null; businessPurpose?: string | null; keywords?: string[]; url?: string | null; ersatz?: "radar" };
  gegenstand: string | null;
  kapital: string | null;
  gruendungsjahr: string | number | null;
  adresse: { zeilen: string[]; quelle: string; land: RegisterLand } | null;
  websiteUrl: string | null;
  social: Array<{ platform: string; url: string }>;
  telefon: string | null;
  bewertung: { note: string; anzahl: number | null } | null;
  pubs: Publikation[];
  personen: FirmenPerson[];
  /** Solange noch Daten kommen, behauptet die Ansicht nicht, es gebe keine. */
  laedt: boolean;
  /** Zeitachse abfragen (nicht bei ruhenden Firmen). */
  an: boolean;
  onReiter: (r: "personen" | "finanzen" | "zeitachse") => void;
  /** Weitere Karte der linken Spalte (eingesetzte Systeme). */
  zusatz?: ReactNode;
  /** Zeile ganz unten (Stand des Insolvenzportals). */
  fuss?: ReactNode;
}

export const domain = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }
};

export function Mehr({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="fk-mehr" onClick={onClick}>
      {children}
    </button>
  );
}

function Zeile({ label, titel, children }: { label: string; titel?: string | null; children: ReactNode }) {
  return (
    <div title={titel ?? undefined}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Gegenstand({ text }: { text: string }) {
  const [offen, setOffen] = useState(false);
  const lang = text.length > GEGENSTAND_KURZ + 40;
  return (
    <>
      {lang && !offen ? `${text.slice(0, GEGENSTAND_KURZ).replace(/\s+\S*$/, "")} …` : text}
      {lang && (
        <>
          {" "}
          <Mehr onClick={() => setOffen((v) => !v)}>{offen ? "weniger" : "mehr"}</Mehr>
        </>
      )}
    </>
  );
}

/** Zweite Zeile; die geaenderten Angaben nur, wenn der Titel sie nicht schon nennt. */
function zusatz(e: Eintrag): string {
  return e.text ?? e.langtext ?? (e.aenderungen ?? []).map((a) => a.name).filter((n) => !e.titel.includes(n)).join(", ");
}

function Neuestes({ p }: { p: UebersichtProps }) {
  const firmaLink = `[${p.companyName.replace(/[[\]]/g, "")}](company:${p.companyId})`;
  const { eintraege } = useZeitachse(p.companyId, { an: p.an, ohneRegister: p.companyId.startsWith("WEB_"), country: p.country, websiteUrl: p.websiteUrl, firmaLink });
  // Recherche-Laeufe und die Abschluss-Marken sind Beiwerk der Achse, keine Neuigkeit.
  const neu = eintraege.filter((e) => e.art !== "recherche" && !e.marke).slice(0, NEUESTES_MAX);
  if (neu.length === 0) return null;
  return (
    <article className="panel">
      <h3>Neuestes</h3>
      <ul className="fk-liste">
        {neu.map((e) => (
          <li key={e.id}>
            <span className="fk-liste__text">
              {e.titel}
              {zusatz(e) && <span className="muted small">{zusatz(e)}</span>}
            </span>
            <time className="muted small" dateTime={e.datum} title={genau(e)}>
              {relativ(e.datum)}
            </time>
          </li>
        ))}
      </ul>
      <Mehr onClick={() => p.onReiter("zeitachse")}>Ganze Zeitachse</Mehr>
    </article>
  );
}

function Abschluss({ pubs, onReiter }: Pick<UebersichtProps, "pubs" | "onReiter">) {
  const p = juengsterLagebericht(pubs);
  const punkte = [...(p?.stateOfAffairs?.bullets ?? []), ...(p?.stateOfAffairs?.guidance ?? [])].slice(0, 4);
  if (!p || punkte.length === 0) return null;
  return (
    <article className="panel">
      <h3>Aus dem {p.art === "konzern" ? "Konzernabschluss" : "Abschluss"}{p.year ? ` ${p.year}` : ""}</h3>
      <ul className="fk-punkte">
        {punkte.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
      <Mehr onClick={() => onReiter("finanzen")}>Alle Zahlen in Finanzen</Mehr>
    </article>
  );
}

function Steckbrief({ p }: { p: UebersichtProps }) {
  // Auffaellige Zu- und Abgaenge der Leitung in 24 Monaten; fehlt die Route, bleibt die Zeile weg.
  const fluktuation = useQuery<{ hinweise: string[] }>({
    queryKey: ["company", p.companyId, "fluktuation"],
    queryFn: () => gatewayFetch(`/v1/companies/${encodeURIComponent(p.companyId)}/fluktuation`),
    retry: false,
    staleTime: 10 * 60_000,
  });
  const hinweise = Array.isArray(fluktuation.data?.hinweise) ? fluktuation.data.hinweise : [];
  const [karte, setKarte] = useState(false);
  const suche = p.adresse ? kartenSuche(p.adresse.zeilen, p.adresse.land) : null;
  const mapsUrl = suche ? mapsHref([suche]) : null;
  const mapsEmbed = suche ? mapsEmbedUrl([suche]) : null;
  const nace = parseNaceFromProfile(p.profil?.profile ?? null);
  const kapital = fmtShareCapital(p.kapital);
  const gruendung = gruendungsLabel(p.registerType);
  const gegenstand = p.gegenstand ?? p.profil?.businessPurpose ?? null;
  const social = p.social.filter((s, i, alle) => s.url && alle.findIndex((x) => x.platform.toLowerCase() === s.platform.toLowerCase()) === i);
  return (
    <article className="panel">
      <h3>Steckbrief</h3>
      <dl className="fk-steckbrief">
        {p.adresse && (
          <Zeile label="Adresse">
            {mapsUrl ? (
              <a href={mapsUrl} target="_blank" rel="noreferrer" title="In Google Maps öffnen">
                {p.adresse.zeilen.join(", ")}
              </a>
            ) : (
              p.adresse.zeilen.join(", ")
            )}
            {p.adresse.quelle !== "Handelsregister" && <span className="muted small fk-block">Quelle: {p.adresse.quelle}</span>}
            {mapsEmbed && (
              <span className="fk-block">
                <Mehr onClick={() => setKarte((v) => !v)}>{karte ? "Karte ausblenden" : "Karte anzeigen"}</Mehr>
              </span>
            )}
          </Zeile>
        )}
        {karte && mapsEmbed && <iframe className="fk-karte" title="Standort auf Google Maps" src={mapsEmbed} loading="lazy" referrerPolicy="no-referrer-when-downgrade" />}
        {p.telefon && (
          <Zeile label="Telefon">
            <a href={telHref(p.telefon)}>{p.telefon}</a>
          </Zeile>
        )}
        {p.websiteUrl && (
          <Zeile label="Website">
            <a href={p.websiteUrl} target="_blank" rel="noreferrer">
              {domain(p.websiteUrl)}
            </a>
          </Zeile>
        )}
        {social.length > 0 && (
          <Zeile label="Social Media">
            {social.map((s, i) => (
              <span key={s.platform}>
                {i > 0 && " · "}
                <a href={s.url} target="_blank" rel="noreferrer" title={s.url}>
                  {SOCIAL_LABEL[s.platform.toLowerCase()] ?? s.platform}
                </a>
              </span>
            ))}
          </Zeile>
        )}
        {nace && (
          <Zeile label="Branche" titel={`NACE ${nace.code} (WZ 2008)`}>
            {nace.name}
          </Zeile>
        )}
        {p.rechtsform && <Zeile label="Rechtsform">{p.rechtsform}</Zeile>}
        {kapital && <Zeile label={kapitalLabel(p.rechtsform)}>{kapital}</Zeile>}
        {p.gruendungsjahr && (
          <Zeile label={gruendung.label} titel={gruendung.titel}>
            {String(p.gruendungsjahr)}
          </Zeile>
        )}
        {gegenstand && (
          <Zeile label="Gegenstand" titel={p.gegenstand ? "Unternehmensgegenstand laut Handelsregister" : null}>
            <Gegenstand text={gegenstand} />
          </Zeile>
        )}
        {hinweise.length > 0 && (
          <Zeile label="Wechsel in der Leitung">
            {hinweise.map((h) => (
              <span key={h} className="fk-block">
                {h}
              </span>
            ))}
          </Zeile>
        )}
        {p.bewertung && (
          <Zeile label="Bewertung">
            {p.bewertung.note} ★{p.bewertung.anzahl !== null && <span className="muted"> ({p.bewertung.anzahl.toLocaleString("de-DE")} Bewertungen)</span>}
          </Zeile>
        )}
      </dl>
    </article>
  );
}

export function Uebersicht(p: UebersichtProps) {
  const stichworte = (p.profil?.keywords ?? []).slice(0, 8);
  const wichtig = wichtigstePersonen(p.personen);
  return (
    <div className="fk-uebersicht">
      <div className="fk-spalte">
        <article className="panel">
          <h3>Was die Firma macht</h3>
          {p.profil?.ersatz === "radar" && (
            <p className="muted">Kurzprofil aus dem Firmen-Radar. Die vollständige Auswertung läuft noch und ersetzt es, sobald sie fertig ist.</p>
          )}
          {p.profilText ? (
            <div className="markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{p.profilText}</ReactMarkdown>
            </div>
          ) : (
            <p className="muted">{p.laedt ? "Lädt …" : "Noch kein Profil. Es entsteht aus der Website der Firma, sobald sie verarbeitet ist."}</p>
          )}
          {stichworte.length > 0 && (
            <ul className="chips">
              {stichworte.map((k) => (
                <li key={k} className="chip">
                  {k}
                </li>
              ))}
            </ul>
          )}
        </article>
        <Abschluss pubs={p.pubs} onReiter={p.onReiter} />
        <Neuestes p={p} />
        {p.zusatz}
      </div>
      <div className="fk-spalte">
        {wichtig.length > 0 && (
          <article className="panel">
            <h3>Wichtigste Personen</h3>
            <ul className="fk-liste">
              {wichtig.map((x) => (
                <li key={x.schluessel}>
                  <span className="fk-liste__text">{x.name}</span>
                  <span className="muted small fk-liste__rolle">{positionText(x) ?? `laut ${registerName(p.country)}`}</span>
                </li>
              ))}
            </ul>
            {p.personen.length > wichtig.length && <Mehr onClick={() => p.onReiter("personen")}>Alle {p.personen.length.toLocaleString("de-DE")} Personen</Mehr>}
          </article>
        )}
        <Steckbrief p={p} />
      </div>
      <CompanyCrmPanel companyId={p.companyId} companyName={p.companyName} />
      {p.fuss && <div>{p.fuss}</div>}
    </div>
  );
}

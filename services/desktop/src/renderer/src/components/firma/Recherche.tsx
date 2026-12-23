// Reiter „Recherche“: Stellenanzeigen, Expansion & Ausschreibungen und die Fokus-Themen des
// Nutzers. Jeder Abschnitt traegt seinen Suchknopf mit dem letzten Lauf direkt ueber den
// Ergebnissen; ein leerer Abschnitt bleibt sichtbar, denn hier startet man die Suche.
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { fmtDate } from "../../lib/format";
import { RechercheKnopf, RechercheVerlauf, useRecherche, type Recherche, type RechercheFeature } from "../RechercheLauf";
import { domain } from "./Uebersicht";

export interface DeepResearch {
  type?: string;
  title?: string;
  company?: string | null;
  country?: string | null;
  date?: string | null;
  url?: string | null;
  citations?: string[];
  [k: string]: unknown;
}
export interface JobPosting {
  title?: string;
  location?: string | null;
  workingModel?: string | null;
  releaseDate?: string | null;
  sourceUrl?: string | null;
  description?: string | null;
  requirements?: string[];
  technologies?: string[];
  benefits?: string[];
  [k: string]: unknown;
}
export interface FokusBefund {
  schluessel: string;
  name: string;
  status: "gefunden" | "nicht_gefunden" | "unklar";
  zitat: string | null;
  quelleUrl: string | null;
  ueberschrift: string | null;
  begruendung: string | null;
  erstgesehenAt: string | null;
  updatedAt: string;
}
/** Karriereseite: Leistungen für Beschäftigte (z. B. betriebliche Altersvorsorge). */
export interface Karriere {
  benefits: string[];
  quelleUrl: string | null;
  auszug: string | null;
  updatedAt: string;
}

const EXPANSION_ART: Record<string, string> = {
  EXPANSION: "Expansion",
  TENDER: "Ausschreibung",
  PROCUREMENT: "Beschaffung",
};
const FOKUS_STATUS: Record<FokusBefund["status"], { text: string; klasse: string }> = {
  gefunden: { text: "Gefunden", klasse: "badge ok" },
  unklar: { text: "Unklar", klasse: "badge warn" },
  nicht_gefunden: { text: "Nicht gefunden", klasse: "badge" },
};
const STELLEN_MAX = 4;
const EXPANSION_MAX = 6;

/** Gleiche Adresse trotz Schraegstrich, Gross-/Kleinschreibung oder http/https. */
function urlGleich(a: string, b: string): boolean {
  const n = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return n(a) === n(b);
}

function Abschnitt({ titel, anzahl, recherche, feature, children }: { titel: string; anzahl: number; recherche: Recherche; feature: RechercheFeature | null; children: ReactNode }) {
  return (
    <section className="fk-abschnitt">
      <header className="fk-abschnitt__kopf">
        <h3>
          {titel}
          {anzahl > 0 && <span className="tab__zahl">{anzahl}</span>}
        </h3>
        {feature && <RechercheKnopf recherche={recherche} feature={feature} />}
      </header>
      {children}
    </section>
  );
}

/** Zeigt die ersten `max` Eintraege, den Rest auf Klick. */
function Gekuerzt<T>({ items, max, zeile }: { items: T[]; max: number; zeile: (x: T, i: number) => ReactNode }) {
  const [alle, setAlle] = useState(false);
  return (
    <>
      <div className="grid-2">{(alle ? items : items.slice(0, max)).map(zeile)}</div>
      {items.length > max && (
        <button type="button" className="btn small fk-alle" onClick={() => setAlle((v) => !v)}>
          {alle ? "Weniger anzeigen" : `Alle ${items.length} anzeigen`}
        </button>
      )}
    </>
  );
}

const Quelle = ({ url, zusatz }: { url: string; zusatz?: string | null }) => (
  <p className="fk-quelle">
    <a href={url} target="_blank" rel="noreferrer">
      Quelle: {domain(url)}
      {zusatz ? ` · ${zusatz}` : ""} ↗
    </a>
  </p>
);

function Chips({ titel, items }: { titel: string; items?: string[] }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <>
      <h4>{titel}</h4>
      <ul className="chips">
        {items.map((x, i) => (
          <li key={i} className="chip">
            {x}
          </li>
        ))}
      </ul>
    </>
  );
}

function Stelle({ j }: { j: JobPosting }) {
  const lage = [j.location, j.workingModel, j.releaseDate ? fmtDate(j.releaseDate) : null].filter(Boolean).join(" · ");
  return (
    <article className="panel">
      <h3>{j.title ?? "Ohne Titel"}</h3>
      {lage && <p className="muted small">{lage}</p>}
      {j.description && <p>{j.description}</p>}
      {Array.isArray(j.requirements) && j.requirements.length > 0 && (
        <>
          <h4>Anforderungen</h4>
          <ul className="fk-punkte">
            {j.requirements.map((r, k) => (
              <li key={k}>{r}</li>
            ))}
          </ul>
        </>
      )}
      <Chips titel="Technologien" items={j.technologies} />
      {j.sourceUrl && <Quelle url={j.sourceUrl} />}
    </article>
  );
}

function Expansion({ r }: { r: DeepResearch }) {
  const belege = (r.citations ?? []).filter((c, i, arr) => c && !(r.url && urlGleich(c, r.url)) && arr.findIndex((x) => urlGleich(x, c)) === i);
  return (
    <article className="panel">
      <div className="fk-kopfzeile">
        <span className="badge">{EXPANSION_ART[(r.type ?? "").toUpperCase()] ?? "Sonstiges"}</span>
        <span className="muted small">{[r.country, r.date ? fmtDate(r.date) : null].filter(Boolean).join(" · ")}</span>
      </div>
      <h3>{r.title ?? "Ohne Titel"}</h3>
      {r.company && <p className="muted small">{r.company}</p>}
      {typeof r.value === "string" && r.value && <p>{r.value}</p>}
      {r.url && <Quelle url={r.url} />}
      {belege.length > 0 && (
        <p className="muted small">
          Weitere Belege:{" "}
          {belege.slice(0, 3).map((c, j) => (
            <span key={j}>
              {j > 0 ? ", " : ""}
              <a href={c} target="_blank" rel="noreferrer">
                {domain(c)}
              </a>
            </span>
          ))}
        </p>
      )}
    </article>
  );
}

function Fokus({ b }: { b: FokusBefund }) {
  return (
    <article className="panel">
      <div className="fk-kopfzeile">
        <span className={FOKUS_STATUS[b.status].klasse}>{FOKUS_STATUS[b.status].text}</span>
        <span className="muted small">{b.updatedAt ? fmtDate(b.updatedAt) : ""}</span>
      </div>
      <h3>{b.name}</h3>
      {b.zitat && <blockquote className="fk-zitat">„{b.zitat}“</blockquote>}
      {b.begruendung && <p className="muted small">{b.begruendung}</p>}
      {b.quelleUrl && <Quelle url={b.quelleUrl} zusatz={b.ueberschrift} />}
    </article>
  );
}

export function RechercheTab({
  companyId,
  jobs,
  karriere,
  expansion,
  befunde,
  themen,
}: {
  companyId: string;
  jobs: JobPosting[];
  karriere: Karriere | null;
  expansion: DeepResearch[];
  befunde: FokusBefund[];
  themen: Array<{ id: string; name: string; aktiv: boolean }>;
}) {
  const recherche = useRecherche(companyId);
  // Leistungen aus Karriereseite und Anzeigen zusammen, Karriereseite zuerst.
  const leistungen = [...new Set([...(karriere?.benefits ?? []), ...jobs.flatMap((j) => j.benefits ?? [])])];
  const aktive = themen.filter((t) => t.aktiv);
  const ungeprueft = aktive.filter((t) => !befunde.some((b) => b.name.toLowerCase() === t.name.toLowerCase()));
  return (
    <div className="fk-recherche">
      <Abschnitt titel="Stellenanzeigen" anzahl={jobs.length} recherche={recherche} feature="jobs">
        {jobs.length === 0 && <p className="muted">Noch keine Stellenanzeigen gefunden.</p>}
        {jobs.length > 0 && <Gekuerzt items={jobs} max={STELLEN_MAX} zeile={(j, i) => <Stelle key={i} j={j} />} />}
        {leistungen.length > 0 && (
          <article className="panel">
            <h3>Was die Firma Beschäftigten bietet</h3>
            <ul className="chips">
              {leistungen.map((l) => (
                <li key={l} className="chip">
                  {l}
                </li>
              ))}
            </ul>
            <p className="muted small">
              {karriere?.quelleUrl ? (
                <>
                  Laut{" "}
                  <a href={karriere.quelleUrl} target="_blank" rel="noreferrer">
                    Karriereseite
                  </a>
                  {jobs.some((j) => (j.benefits ?? []).length > 0) ? " und Stellenanzeigen" : ""}.
                </>
              ) : (
                "Laut Stellenanzeigen."
              )}
              {karriere?.auszug ? ` „${karriere.auszug}“` : ""}
            </p>
          </article>
        )}
      </Abschnitt>

      <Abschnitt titel="Expansion & Ausschreibungen" anzahl={expansion.length} recherche={recherche} feature="expansion">
        {expansion.length === 0 ? (
          <p className="muted">Noch keine Expansion, Ausschreibung oder Beschaffung gefunden.</p>
        ) : (
          <Gekuerzt items={expansion} max={EXPANSION_MAX} zeile={(r, i) => <Expansion key={i} r={r} />} />
        )}
      </Abschnitt>

      <Abschnitt titel="Mein Fokus" anzahl={befunde.length} recherche={recherche} feature={aktive.length > 0 ? "themen" : null}>
        {befunde.length === 0 && (
          <p className="muted">
            {aktive.length > 0
              ? `Auf der Website dieser Firma noch nicht geprüft: ${aktive.map((t) => t.name).join(", ")}.`
              : "Lege Themen fest, die dich bei jeder Firma interessieren. AVA prüft sie auf der Website, mit wörtlichem Zitat und Quelle."}
          </p>
        )}
        {befunde.length > 0 && (
          <div className="grid-2">
            {befunde.map((b) => (
              <Fokus key={b.schluessel} b={b} />
            ))}
          </div>
        )}
        {befunde.length > 0 && ungeprueft.length > 0 && <p className="muted small">Noch nicht geprüft: {ungeprueft.map((t) => t.name).join(", ")}.</p>}
        <p className="small">
          <Link to="/settings/recherche#themen-section">{aktive.length > 0 ? "Fokus-Themen bearbeiten" : "Fokus-Themen festlegen"}</Link>
        </p>
      </Abschnitt>

      <RechercheVerlauf items={recherche.items} />
    </div>
  );
}

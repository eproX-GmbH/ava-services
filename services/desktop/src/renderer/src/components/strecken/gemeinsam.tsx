// Seite „Strecken“: gemeinsame Helfer der Reiter. Laden mit eigenem Lade-, Leer- und
// Fehlerzustand, Datumstexte, kleine Bausteine. Alle Daten kommen ueber
// window.api.kontaktstrecke.* (Antwort ist { daten } oder { error }).

import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { Link } from "react-router-dom";
import { LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import type { StreckenAntwort } from "../../../../shared/kontaktstrecke-ansicht";
import { ergebnisName, klasseName, sperrArtName } from "../../../../shared/kontaktstrecke-ansicht";
import type { KontaktLead, Kontaktstrecke, StreckenStufe } from "../../../../shared/kontaktstrecke-types";

export class StreckenFehler extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

/** Packt eine IPC-Antwort aus; ein `{ error }` wird zur Ausnahme mit lesbarem Text. */
export async function hole<T>(p: Promise<StreckenAntwort<T>>): Promise<T> {
  let r: StreckenAntwort<T>;
  try {
    r = await p;
  } catch {
    throw new StreckenFehler("Das hat nicht geklappt. Versuch es noch einmal.");
  }
  if (r.error !== undefined) throw new StreckenFehler(r.error, r.status);
  return r.daten;
}

export const fehlerText = (e: unknown): string => (e instanceof Error && e.message ? e.message : "Das hat nicht geklappt. Versuch es noch einmal.");

export interface Abruf<T> {
  daten: T | null;
  laedt: boolean;
  fehler: string | null;
  neu: () => void;
}

/**
 * Lädt beim Einhängen und immer, wenn sich `deps` ändern. Eine ältere Antwort, die nach
 * einer neueren eintrifft, wird verworfen. Beim Nachladen bleiben die alten Daten stehen.
 */
export function useAbruf<T>(fn: () => Promise<T>, deps: ReadonlyArray<unknown>): Abruf<T> {
  const [daten, setDaten] = useState<T | null>(null);
  const [laedt, setLaedt] = useState(true);
  const [fehler, setFehler] = useState<string | null>(null);
  const lauf = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const laden = useCallback(() => {
    const nr = ++lauf.current;
    setLaedt(true);
    setFehler(null);
    fnRef
      .current()
      .then((d) => {
        if (nr !== lauf.current) return;
        setDaten(d);
        setLaedt(false);
      })
      .catch((e: unknown) => {
        if (nr !== lauf.current) return;
        setFehler(fehlerText(e));
        setLaedt(false);
      });
  }, []);
  useEffect(() => {
    laden();
    return () => {
      // Antworten nach dem Aushängen oder nach einem Wechsel der Abhängigkeiten verwerfen.
      lauf.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { daten, laedt, fehler, neu: laden };
}

// ---- Datum -------------------------------------------------------------------

const zwei = (n: number): string => String(n).padStart(2, "0");

/** Heutiges Datum in Ortszeit als JJJJ-MM-TT. */
export function heuteIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

/** Erster Tag des laufenden Monats als JJJJ-MM-TT. */
export function monatsanfangIso(): string {
  return `${heuteIso().slice(0, 8)}01`;
}

/** Datum in `tage` Tagen als JJJJ-MM-TT. */
export function inTagenIso(tage: number): string {
  const d = new Date();
  d.setDate(d.getDate() + tage);
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

/** „12.12.2026“ aus JJJJ-MM-TT oder einem ISO-Zeitpunkt; leer bei Unsinn. */
export function datumText(v: string | null | undefined): string {
  if (!v) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** „12.12.2026, 09:30“ aus einem ISO-Zeitpunkt. */
export function zeitText(v: string | null | undefined): string {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const tageZwischen = (von: string, bis: string): number => Math.round((Date.parse(`${bis}T00:00:00Z`) - Date.parse(`${von}T00:00:00Z`)) / 86_400_000);

/** „seit heute“, „seit gestern“, „seit 4 Tagen“ für ein Fälligkeitsdatum. */
export function seitText(faelligAb: string, heute: string): string {
  const tage = tageZwischen(faelligAb, heute);
  if (!Number.isFinite(tage) || tage <= 0) return "seit heute";
  if (tage === 1) return "seit gestern";
  return `seit ${tage} Tagen`;
}

/** „heute“, „morgen“, „am 15.12.2026“ für ein Datum ab heute; Vergangenes als „seit …“. */
export function abText(datum: string, heute: string): string {
  const tage = tageZwischen(heute, datum);
  if (!Number.isFinite(tage)) return "";
  if (tage < 0) return `fällig ${seitText(datum, heute)}`;
  if (tage === 0) return "heute fällig";
  if (tage === 1) return "ab morgen";
  return `ab ${datumText(datum)}`;
}

// ---- Stand eines Leads -----------------------------------------------------------

/** Der offene Schritt mit der frühesten Fälligkeit (nur bei Leads in der Strecke). */
export function naechsterSchritt(lead: KontaktLead, strecke: Kontaktstrecke | null): { stufe: StreckenStufe; faelligAb: string; wartet: boolean; fehlt: string | null } | null {
  if (lead.status !== "aktiv" || !strecke) return null;
  let bester: ReturnType<typeof naechsterSchritt> = null;
  for (const s of strecke.stufen) {
    const st = lead.stand?.[s.id];
    if (!st?.faelligAb || st.erledigtAm || st.uebersprungenAm) continue;
    if (!bester || st.faelligAb < bester.faelligAb) bester = { stufe: s, faelligAb: st.faelligAb, wartet: Boolean(st.vorbereitetAm), fehlt: st.wartetSeit ? (st.grund ?? "Eine Angabe fehlt.") : null };
  }
  return bester;
}

/** Grund aus dem Verlauf lesbar machen („Antwort: spaeter“ → „Antwort: später melden“). */
export function grundText(g: string | null | undefined): string {
  if (!g) return "";
  const antwort = /^Antwort: ([a-z_]+)$/.exec(g);
  if (antwort) return `Antwort: ${klasseName(antwort[1]!)}`;
  const anruf = /^Anruf: ([a-z_ ]+)$/.exec(g);
  if (anruf) return `Anruf: ${ergebnisName(anruf[1]!.replace(/ /g, "_"))}`;
  const sperre = /^Kontaktsperre: ([a-z_]+)$/.exec(g);
  if (sperre) return `Kontaktsperre: ${sperrArtName(sperre[1]!)}`;
  return g;
}

/** Zahl von 0 bis 100 ohne Nachkommastellen; „–“ wenn unbekannt. */
export const wertText = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? "–" : String(Math.round(n)));

// ---- Bausteine -----------------------------------------------------------------

/** Wen ein Lead meint, für Rückmeldungen: „Max Muster (Muster GmbH)“ oder nur die Firma. */
export function leadName(l: { companyName?: string | null; personName?: string | null }, sonst = "Lead"): string {
  return l.personName ? (l.companyName ? `${l.personName} (${l.companyName})` : l.personName) : l.companyName || sonst;
}

export function FirmaLink({ companyId, name, className }: { companyId: string; name?: string | null; className?: string }): JSX.Element {
  return (
    <Link to={`/companies/${encodeURIComponent(companyId)}`} className={className ?? "strecken-firma"} onClick={(e) => e.stopPropagation()}>
      {name || "Firma ohne Namen"}
    </Link>
  );
}

export function Laedt({ text = "Lädt …" }: { text?: string }): JSX.Element {
  return (
    <p className="strecken-zustand" role="status" aria-live="polite">
      <LoaderCircle size={15} className="strecken-dreht" aria-hidden /> {text}
    </p>
  );
}

export function Fehler({ text, onNeu }: { text: string; onNeu?: () => void }): JSX.Element {
  return (
    <div className="strecken-zustand strecken-zustand--fehler" role="alert">
      <TriangleAlert size={15} aria-hidden />
      <span>{text}</span>
      {onNeu && (
        <button type="button" className="btn strecken-klein" onClick={onNeu}>
          <RotateCcw size={13} aria-hidden /> Erneut versuchen
        </button>
      )}
    </div>
  );
}

export function Leer({ titel, children }: { titel: string; children?: ReactNode }): JSX.Element {
  return (
    <div className="strecken-leer">
      <strong>{titel}</strong>
      {children && <span>{children}</span>}
    </div>
  );
}

/** Rückmeldung nach einer Aktion (Erfolg oder Fehler), über der Liste. */
export function Meldung({ meldung, onWeg }: { meldung: { text: string; fehler?: boolean } | null; onWeg: () => void }): JSX.Element | null {
  if (!meldung) return null;
  return (
    <div className={meldung.fehler ? "radar-error" : "radar-notice"} role={meldung.fehler ? "alert" : "status"}>
      <span className="strecken-meldung">
        <span>{meldung.text}</span>
        <button type="button" className="link strecken-klein" onClick={onWeg}>
          Ausblenden
        </button>
      </span>
    </div>
  );
}

export type MeldungZustand = { text: string; fehler?: boolean } | null;

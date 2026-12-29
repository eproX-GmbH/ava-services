// Sammelaktion im Radar (PM-2026-0079): viele Firmen auf einmal importieren oder ignorieren, ausgewählt
// nach Score, Rechtsform und ob sie schon bekannt sind, oder nach dem Grund, warum es keinen Score gibt
// (PM-2026-0103). Gilt für die ganze Liste, nicht nur die gezeigten
// Zeilen. Erst die Vorschau mit Zahl und Namen, jede Firma abwählbar, dann ein Knopf, der sagt, was
// passiert. Ausgeführt wird über dieselbe Warteschlange wie jeder Klick in der Tabelle.

import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { useUsage } from "../api/usage";
import { auswahlTreffer, hatEingrenzung, OHNE_SCORE_GRUENDE, OHNE_SCORE_TEXT, ohneScoreGrund, ohneScoreZahlen, SAMMEL_IMPORT_MAX, type AuswahlRegel, type AuswahlZeile, type OhneScoreGrund } from "../../../shared/radar-auswahl";
import { RADAR_PASSEND_AB } from "../../../shared/radar-ziel";
import { RECHTSFORMEN } from "../../../shared/rechtsform";

type Aktion = "imported" | "dismissed";

/** So viele Zeilen der Vorschau auf einmal; „Weitere anzeigen“ holt die nächsten. */
const ZEILEN_JE_SCHRITT = 100;
/** Kosten je Firma und Monat (Einstellungen → Plan): klein bis groß. */
const JE_FIRMA_CENTS = { von: 50, bis: 150 };

const zahl = (n: number): string => n.toLocaleString("de-DE");
const eur = (c: number): string => (c / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const firmen = (n: number): string => `${zahl(n)} ${n === 1 ? "Firma" : "Firmen"}`;
const score = (s: string): number | null => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Math.min(100, Math.max(0, Math.round(Number(s)))));

export function RadarSammelaktion({ ausblenden, onSchliessen, onAusfuehren }: {
  /** Firmen, die schon in der Warteschlange stehen. */
  ausblenden: ReadonlySet<string>;
  onSchliessen: () => void;
  onAusfuehren: (firmen: AuswahlZeile[], aktion: Aktion) => void;
}): JSX.Element {
  const [daten, setDaten] = useState<{ zeilen: AuswahlZeile[] } | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [aktion, setAktion] = useState<Aktion>("dismissed");
  const [von, setVon] = useState("");
  const [bis, setBis] = useState("");
  const [formen, setFormen] = useState<string[]>([]);
  const [gruende, setGruende] = useState<OhneScoreGrund[]>([]);
  const [status, setStatus] = useState<NonNullable<AuswahlRegel["status"]>>("alle");
  const [abgewaehlt, setAbgewaehlt] = useState<Set<string>>(new Set());
  const [sichtbar, setSichtbar] = useState(ZEILEN_JE_SCHRITT);
  const usage = useUsage();

  useEffect(() => {
    void window.api.discovery
      .auswahl()
      .then((r) => ("error" in r ? setFehler(r.error) : setDaten(r)))
      .catch((e: unknown) => setFehler(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onSchliessen();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onSchliessen]);

  const zeilen = useMemo(() => (daten?.zeilen ?? []).filter((z) => !ausblenden.has(z.discoveryId)), [daten, ausblenden]);
  const regel: AuswahlRegel = { scoreVon: score(von), scoreBis: score(bis), rechtsformen: formen, status, ohneScore: gruende };
  const eingegrenzt = hatEingrenzung(regel);
  const treffer = eingegrenzt ? auswahlTreffer(zeilen, regel) : [];
  const gewaehlt = treffer.filter((z) => !abgewaehlt.has(z.discoveryId));
  const zuViele = aktion === "imported" && gewaehlt.length > SAMMEL_IMPORT_MAX;
  const los = zuViele ? gewaehlt.slice(0, SAMMEL_IMPORT_MAX) : gewaehlt;
  const neu = los.filter((z) => !z.bereitsInAva).length;
  const vorhandeneFormen = RECHTSFORMEN.filter((f) => formen.includes(f) || zeilen.some((z) => z.rechtsform === f));
  const ohneScore = ohneScoreZahlen(zeilen, { rechtsformen: formen, status });
  const vorhandeneGruende = OHNE_SCORE_GRUENDE.filter((g) => gruende.includes(g) || zeilen.some((z) => ohneScoreGrund(z) === g));
  const davonOhneScore = treffer.filter((z) => z.matchScore === null).length;
  // Mit Rechtsform-Filter: wie viele sonst dabei wären, deren Form aber nicht feststeht.
  const formOffen = formen.length > 0 ? auswahlTreffer(zeilen, { ...regel, rechtsformen: [] }).filter((z) => z.rechtsform === null).length : 0;

  const wechseln = (a: Aktion): void => {
    setAktion(a);
    // Importieren beginnt bei dem, was AVA „passend“ nennt; fürs Ignorieren gibt es keine Vorgabe.
    setVon(a === "imported" ? String(RADAR_PASSEND_AB) : "");
    setBis("");
    setStatus(a === "imported" ? "neu" : "alle");
    setGruende([]);
    setAbgewaehlt(new Set());
  };
  const umschalten = (id: string): void =>
    setAbgewaehlt((alt) => {
      const next = new Set(alt);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const k = usage.data?.kontingent;
  const kontingent =
    aktion !== "imported" || los.length === 0
      ? null
      : [
          neu > 0 ? `${firmen(neu)} ${neu === 1 ? "ist" : "sind"} neu und ${neu === 1 ? "zählt" : "zählen"} gegen dein Kontingent` : "Keine davon verbraucht Kontingent",
          los.length > neu ? `${zahl(los.length - neu)} ${los.length - neu === 1 ? "steht" : "stehen"} schon in „Meine Firmen“` : "",
          neu > 0 && k && k.uebrigCents !== null
            ? `Voraussichtlich ${eur(neu * JE_FIRMA_CENTS.von)} bis ${eur(neu * JE_FIRMA_CENTS.bis)} im Monat, übrig sind ${eur(k.uebrigCents)}`
            : neu > 0 && !k && usage.data && usage.data.remaining >= 0
              ? `Übrig: ${firmen(usage.data.remaining)}`
              : "",
        ]
          .filter(Boolean)
          .join(". ") + ".";

  return (
    <div className="ek-dialog__hintergrund" role="presentation" onClick={onSchliessen}>
      <div className="ek-dialog radar-sammel" role="dialog" aria-modal="true" aria-labelledby="radar-sammel-titel" onClick={(e) => e.stopPropagation()}>
        <h4 id="radar-sammel-titel">Sammelaktion</h4>
        <div className="radar-sammel__wahl" role="radiogroup" aria-label="Was soll passieren?">
          {(["dismissed", "imported"] as const).map((a) => (
            <label key={a}>
              <input type="radio" name="radar-sammel-aktion" checked={aktion === a} onChange={() => wechseln(a)} />
              {a === "dismissed" ? "Ignorieren" : "Importieren"}
            </label>
          ))}
        </div>
        <div className="radar-sammel__felder">
          <label>
            Score von
            <input type="number" min={0} max={100} value={von} onChange={(e) => setVon(e.target.value)} placeholder="0" autoFocus />
          </label>
          <label>
            bis
            <input type="number" min={0} max={100} value={bis} onChange={(e) => setBis(e.target.value)} placeholder="100" />
          </label>
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="alle">alle</option>
              <option value="neu">noch nicht in Meine Firmen</option>
              <option value="bekannt">schon in Meine Firmen</option>
            </select>
          </label>
        </div>
        {vorhandeneFormen.length > 0 && (
          <fieldset className="icp-formen">
            <legend>Rechtsform (nichts angehakt: alle)</legend>
            <div className="icp-formen__liste">
              {vorhandeneFormen.map((f) => (
                <label key={f}>
                  <input type="checkbox" checked={formen.includes(f)} onChange={() => setFormen((alt) => (alt.includes(f) ? alt.filter((x) => x !== f) : [...alt, f]))} />
                  {f}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {vorhandeneGruende.length > 0 && (
          <fieldset className="icp-formen">
            <legend>Firmen ohne Score, weil …</legend>
            <div className="icp-formen__liste radar-sammel__gruende">
              {vorhandeneGruende.map((g) => (
                <label key={g}>
                  <input type="checkbox" checked={gruende.includes(g)} onChange={() => setGruende((alt) => (alt.includes(g) ? alt.filter((x) => x !== g) : [...alt, g]))} />
                  <span>
                    {OHNE_SCORE_TEXT[g]} <span className="muted">({zahl(ohneScore.gruende[g] ?? 0)})</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {fehler ? (
          <p className="error">{fehler}</p>
        ) : !daten ? (
          <p className="muted small">Lade Firmen …</p>
        ) : (
          <>
            <p className="radar-sammel__zahl" role="status">
              {!eingegrenzt
                ? "Grenze die Firmen ein, zum Beispiel mit einem Score oder einem Grund."
                : `${firmen(treffer.length)} ${treffer.length === 1 ? "trifft" : "treffen"} zu${davonOhneScore > 0 && davonOhneScore < treffer.length ? `, ${zahl(davonOhneScore)} davon ohne Score` : ""}${gewaehlt.length < treffer.length ? `, ${zahl(gewaehlt.length)} davon gewählt` : ""}.`}
              {formOffen > 0 && ` Bei ${zahl(formOffen)} weiteren steht die Rechtsform nicht fest, sie sind nicht dabei.`}
              {ohneScore.ausstehend > 0 && ` ${firmen(ohneScore.ausstehend)} ${ohneScore.ausstehend === 1 ? "wartet" : "warten"} noch auf die Bewertung und ${ohneScore.ausstehend === 1 ? "bleibt" : "bleiben"} unberührt.`}
            </p>
            {treffer.length > 0 && (
              <ul className="radar-sammel__liste">
                {treffer.slice(0, sichtbar).map((z) => (
                  <li key={z.discoveryId}>
                    <label>
                      <input type="checkbox" checked={!abgewaehlt.has(z.discoveryId)} onChange={() => umschalten(z.discoveryId)} />
                      <span className="radar-sammel__score">{z.matchScore ?? "–"}</span>
                      <span className="radar-sammel__name">{z.name}</span>
                      <span className="muted small">{(z.matchScore === null ? [OHNE_SCORE_TEXT[ohneScoreGrund(z) as OhneScoreGrund], z.ort, z.rechtsform, z.bereitsInAva ? "bekannt" : null] : [z.ort, z.rechtsform ?? (z.rechtsformStand === "ausstehend" ? "Rechtsform wird geprüft" : "Rechtsform unklar"), z.bereitsInAva ? "bekannt" : null]).filter(Boolean).join(" · ")}</span>
                    </label>
                  </li>
                ))}
                {treffer.length > sichtbar && (
                  <li>
                    <button type="button" className="btn" onClick={() => setSichtbar((n) => n + ZEILEN_JE_SCHRITT)}>
                      Weitere anzeigen ({zahl(treffer.length - sichtbar)})
                    </button>
                  </li>
                )}
              </ul>
            )}
            {zuViele && <p className="muted small">Auf einmal gehen höchstens {SAMMEL_IMPORT_MAX} Importe. Die {SAMMEL_IMPORT_MAX} besten kommen zuerst dran, der Rest bleibt offen.</p>}
            {kontingent && <p className="muted small">{kontingent}</p>}
            {aktion === "dismissed" && los.length > 0 && <p className="muted small">Ignorierte Firmen verschwinden aus dem Radar. Direkt danach kannst du das zurücknehmen.</p>}
          </>
        )}
        <div className="ek-dialog__aktionen">
          <button type="button" className="btn" onClick={onSchliessen}>
            Abbrechen
          </button>
          <button type="button" className="btn btn--primaer" disabled={los.length === 0} onClick={() => onAusfuehren(los, aktion)}>
            {los.length === 0 ? (aktion === "imported" ? "Importieren" : "Ignorieren") : `${firmen(los.length)} ${aktion === "imported" ? "importieren" : "ignorieren"}`}
          </button>
        </div>
      </div>
    </div>
  );
}

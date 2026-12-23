// Gezielte Recherche je Firma (2026-09-24): Stellenanzeigen oder
// Ausschreibungen/Expansion anstossen, plus Protokoll (wann, was, wie viele
// Ergebnisse). Der Laufzustand kommt aus dem Protokoll des Gateways, nicht
// aus dem Seitenzustand: Nach Seitenwechsel oder Neuladen steht der
// Indikator wieder da, solange der Lauf nicht abgeschlossen ist.
//
// Seit 2026-11-02 (Vorgabe Joyce) nur Stufe Standard ueber die Betreiber-Spur:
// kein Schluessel, keine Kosten fuer den Nutzer, kein Deep-Research-Knopf.
// Alte Laeufe mit Stufe Deep bleiben im Protokoll lesbar.

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { gatewayFetch } from "../api/gateway";
import { bestaetigen } from "./Bestaetigung";

export type RechercheFeature = "jobs" | "expansion" | "themen";
type Stufe = "standard" | "deep";
export interface Lauf {
  id: string; feature: RechercheFeature; stufe: Stufe;
  state: "laufend" | "fertig" | "fehler" | "unbekannt";
  ergebnisse: number | null; fehler: string | null;
  gestartetAt: string; beendetAt: string | null; eigener: boolean;
}

const FEATURE_TEXT: Record<RechercheFeature, string> = { jobs: "Stellenanzeigen", expansion: "Expansion & Ausschreibungen", themen: "Fokus-Themen" };
const POLL_MS = 10_000;

function zeit(iso: string): string {
  return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}
const ergebnisText = (n: number) => `${n} ${n === 1 ? "Ergebnis" : "Ergebnisse"}`;

export interface Recherche {
  items: Lauf[];
  meldung: { feature: RechercheFeature; text: string } | null;
  starten: (feature: RechercheFeature) => Promise<void>;
}

export function useRecherche(companyId: string): Recherche {
  const qc = useQueryClient();
  const verlauf = useQuery({
    queryKey: ["company", companyId, "research-verlauf"],
    queryFn: () => gatewayFetch<{ items: Lauf[] }>(`/v1/companies/${encodeURIComponent(companyId)}/research/verlauf`),
    refetchInterval: (q) => ((q.state.data?.items ?? []).some((l) => l.state === "laufend") ? POLL_MS : false),
  });
  const [meldung, setMeldung] = useState<Recherche["meldung"]>(null);
  const items = verlauf.data?.items ?? [];

  // Sobald ein Lauf endet, die Website-Daten neu laden (Treffer erscheinen).
  const [vorher, setVorher] = useState<number>(0);
  const anzahlLaufend = items.filter((l) => l.state === "laufend").length;
  useEffect(() => {
    if (vorher > 0 && anzahlLaufend < vorher) {
      void qc.invalidateQueries({ queryKey: ["company", companyId, "website"] });
    }
    setVorher(anzahlLaufend);
  }, [anzahlLaufend, vorher, qc, companyId]);

  const starten = async (feature: RechercheFeature): Promise<void> => {
    const frage = feature === "themen"
      ? "Fokus-Themen für diese Firma jetzt prüfen?\n\nLäuft auf deinem allgemeinen KI-Modell, etwa eine Minute."
      : `${FEATURE_TEXT[feature]} jetzt suchen?\n\nLäuft über AVA, ohne Kosten für dich. Dauert etwa eine Minute, die Ergebnisse erscheinen hier.`;
    if (!(await bestaetigen({ titel: FEATURE_TEXT[feature], text: frage, bestaetigen: "Starten" }))) return;
    setMeldung(null);
    try {
      const r = await gatewayFetch<{ angestossen: boolean; grund?: string }>(`/v1/companies/${encodeURIComponent(companyId)}/research`, {
        method: "POST",
        body: { feature, stufe: "standard" },
      });
      if (!r.angestossen) setMeldung({ feature, text: r.grund ?? "Nicht gestartet." });
      await qc.invalidateQueries({ queryKey: ["company", companyId, "research-verlauf"] });
    } catch (e) {
      setMeldung({ feature, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return { items, meldung, starten };
}

/** Knopf mit dem Stand des letzten Laufs; waehrend eines Laufs steht dort der Fortschritt. */
export function RechercheKnopf({ recherche, feature }: { recherche: Recherche; feature: RechercheFeature }) {
  // Neueste zuerst, so liefert es das Gateway.
  const letzter = recherche.items.find((l) => l.feature === feature);
  const text = feature === "themen" ? "Jetzt prüfen" : "Jetzt suchen";
  const wort = feature === "themen" ? "geprüft" : "gesucht";
  return (
    <div className="rl rl--kompakt">
      {letzter?.state === "laufend" ? (
        <span className="rl__laeuft small">
          <span className="rl__spinner" aria-hidden="true" /> Läuft seit {zeit(letzter.gestartetAt)} …
        </span>
      ) : (
        <>
          <span className="muted small">
            {!letzter
              ? `Noch nicht gezielt ${wort}`
              : letzter.state === "fertig"
                ? `Zuletzt ${wort} am ${zeit(letzter.gestartetAt)}${letzter.ergebnisse === null ? "" : `, ${ergebnisText(letzter.ergebnisse)}`}`
                : `Letzter Lauf am ${zeit(letzter.gestartetAt)} ${letzter.state === "fehler" ? "gescheitert" : "ohne Rückmeldung"}`}
          </span>
          <button type="button" className="btn small" onClick={() => void recherche.starten(feature)}>
            {text}
          </button>
        </>
      )}
      {recherche.meldung?.feature === feature && <p className="small rl__meldung">{recherche.meldung.text}</p>}
    </div>
  );
}

export function RechercheVerlauf({ items }: { items: Lauf[] }) {
  if (items.length === 0) return null;
  return (
    <details className="bc-verlauf rl-verlauf">
      <summary>
        <span className="bc-verlauf__kopf">
          <span>Bisherige Läufe ({items.length})</span>
        </span>
      </summary>
      <ul className="bc-verlauf__liste">
        {items.map((l) => (
          <li key={l.id}>
            <span className="muted small">{zeit(l.gestartetAt)}</span>
            <span className="bc-verlauf__art">
              {FEATURE_TEXT[l.feature]}
              {l.stufe === "deep" ? " · Deep Research" : ""}
            </span>
            <span className="small">
              {l.state === "laufend" && "läuft …"}
              {l.state === "fertig" && (l.ergebnisse === null ? "abgeschlossen" : `${ergebnisText(l.ergebnisse)}${l.beendetAt ? `, ${Math.max(1, Math.round((Date.parse(l.beendetAt) - Date.parse(l.gestartetAt)) / 60000))} Min.` : ""}`)}
              {l.state === "fehler" && <span className="rl__fehler">Fehler: {l.fehler ?? "unbekannt"}</span>}
              {l.state === "unbekannt" && <span className="muted">keine Rückmeldung (Lauf abgebrochen?)</span>}
              {!l.eigener && <span className="muted"> · Kollege</span>}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

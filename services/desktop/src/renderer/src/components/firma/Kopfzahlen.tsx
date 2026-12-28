// Die Zahlen unter dem Firmennamen: hoechstens vier, je mit Jahr und Vorjahr. Was der Abschluss
// nicht nennt, faellt weg; ohne Abschluss steht dort der Standort. Summen des Konzerns tragen ihre
// Kennzeichnung, und aeltere Zahlen neben einem neueren Abschluss eine Erklaerung.
import { useMemo } from "react";
import { kopfHinweis, kopfKacheln, type Publikation } from "../../lib/finanzen";

export function KopfzahlenZeile({ pubs, standort }: { pubs: Publikation[]; standort: string | null }) {
  const kacheln = useMemo(() => kopfKacheln(pubs), [pubs]);
  if (kacheln.length === 0 && !standort) return null;
  const hinweis = kopfHinweis(pubs, kacheln);
  return (
    <>
      <dl className="fk-zahlen">
        {kacheln.length === 0 && (
          <div className="fk-zahl">
            <dt>Standort</dt>
            <dd className="fk-zahl__wert">{standort}</dd>
          </div>
        )}
        {kacheln.map((k) => (
          <div key={k.feld} className="fk-zahl" title={k.titel ?? undefined}>
            <dt>
              {k.label}
              {k.marke && <span className={`fk-zahl__ebene${k.ebene === "konzern" ? " fk-zahl__ebene--konzern" : ""}`}>{k.marke}</span>}
            </dt>
            <dd className="fk-zahl__wert">{k.wert}</dd>
            <dd className="fk-zahl__zusatz">{k.zusatz ?? ""}</dd>
          </div>
        ))}
      </dl>
      {hinweis && <p className="fk-zahlen__hinweis muted small">{hinweis}</p>}
    </>
  );
}

// Die Zahlen unter dem Firmennamen: hoechstens vier, je mit Jahr und Vorjahr. Was der Abschluss
// nicht nennt, faellt weg; ohne Abschluss steht dort der Standort.
import { useMemo } from "react";
import { kopfKacheln, type Publikation } from "../../lib/finanzen";

export function KopfzahlenZeile({ pubs, standort }: { pubs: Publikation[]; standort: string | null }) {
  const kacheln = useMemo(() => kopfKacheln(pubs), [pubs]);
  if (kacheln.length === 0 && !standort) return null;
  return (
    <dl className="fk-zahlen">
      {kacheln.length === 0 && (
        <div className="fk-zahl">
          <dt>Standort</dt>
          <dd className="fk-zahl__wert">{standort}</dd>
        </div>
      )}
      {kacheln.map((k) => (
        <div key={k.feld} className="fk-zahl" title={k.titel ?? undefined}>
          <dt>{k.label}</dt>
          <dd className="fk-zahl__wert">{k.wert}</dd>
          <dd className="fk-zahl__zusatz">{k.zusatz ?? ""}</dd>
        </div>
      ))}
    </dl>
  );
}

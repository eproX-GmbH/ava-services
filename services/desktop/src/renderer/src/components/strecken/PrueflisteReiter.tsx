// Seite „Strecken“, Reiter „Prüfliste“: Leads, bei denen ein Pflichtkriterium nicht
// belegt ist oder etwas einen Menschen braucht. Je Lead die offenen Kriterien mit dem
// Hinweis, was fehlt, und die Entscheidung: in die Strecke oder passt nicht.

import { useState } from "react";
import type { JSX } from "react";
import type { KontaktLead, Kontaktstrecke } from "../../../../shared/kontaktstrecke-types";
import { KriteriumZeile } from "./Pruefergebnis";
import { Fehler, FirmaLink, Laedt, Leer, Meldung, fehlerText, grundText, hole, leadName, useAbruf, wertText, type MeldungZustand } from "./gemeinsam";

export function PrueflisteReiter({
  strecke,
  version,
  onGeaendert,
  onDetails,
}: {
  strecke: Kontaktstrecke;
  version: number;
  onGeaendert: () => void;
  /** Lead mit Schritten und Verlauf im Reiter „Leads“ zeigen. */
  onDetails: (leadId: string) => void;
}): JSX.Element {
  const abruf = useAbruf(() => hole(window.api.kontaktstrecke.leads({ streckeId: strecke.id, status: ["pruefliste"], limit: 200 })), [strecke.id, version]);
  const [busy, setBusy] = useState<string | null>(null);
  const [meldung, setMeldung] = useState<MeldungZustand>(null);

  const entscheiden = async (l: KontaktLead, art: "aufnehmen" | "vorrat" | "passt_nicht"): Promise<void> => {
    setBusy(l.id);
    setMeldung(null);
    try {
      await hole(window.api.kontaktstrecke.leadAendern(l.id, { art }));
      const name = leadName(l, "Der Lead");
      setMeldung({ text: art === "aufnehmen" ? `${name} ist jetzt in der Strecke.` : art === "vorrat" ? `${name} wartet im Vorrat auf die nächste Tagesfreigabe.` : `${name} ist als „passt nicht“ aussortiert.` });
      onGeaendert();
    } catch (e) {
      setMeldung({ text: fehlerText(e), fehler: true });
    } finally {
      setBusy(null);
    }
  };

  if (abruf.fehler && !abruf.daten) return <Fehler text={`Die Prüfliste konnte nicht geladen werden: ${abruf.fehler}`} onNeu={abruf.neu} />;
  if (!abruf.daten) return <Laedt text="Prüfliste laden …" />;

  const { items, gesamt } = abruf.daten;
  return (
    <div className="strecken-pruef">
      <Meldung meldung={meldung} onWeg={() => setMeldung(null)} />
      {abruf.fehler && <Fehler text={`Die Liste konnte nicht aktualisiert werden: ${abruf.fehler}`} onNeu={abruf.neu} />}
      {items.length === 0 ? (
        <Leer titel="Die Prüfliste ist leer">Hier landen Leads, bei denen ein Pflichtkriterium nicht belegt ist oder eine Antwort deine Einschätzung braucht.</Leer>
      ) : (
        <>
          <p className="strecken-ueberblick">
            {gesamt === 1 ? "1 Lead braucht" : `${gesamt} Leads brauchen`} deine Entscheidung. Weißt du selbst, dass ein offenes Kriterium passt, nimm den Lead in die Strecke.
          </p>
          <ul className="strecken-pruef__liste">
            {items.map((l) => {
              const offen = (l.pruefung ?? []).filter((p) => p.status !== "erfuellt");
              return (
                <li key={l.id} className="ct-card strecken-karte strecken-pruef__lead">
                  <div className="strecken-pruef__kopf">
                    <div className="strecken-heute__wer">
                      <FirmaLink companyId={l.companyId} name={l.companyName} />
                      {l.personName && <span className="strecken-leise">{l.personName}</span>}
                    </div>
                    <span className="strecken-leise">
                      {l.score != null ? `Bewertung ${wertText(l.score)} von 100` : "noch ohne Bewertung"}
                      {l.zustaendigName ? ` · ${l.zustaendigName}` : ""}
                    </span>
                  </div>
                  {l.stoppGrund && <p className="strecken-pruef__grund">Anlass: {grundText(l.stoppGrund)}</p>}
                  {offen.length > 0 ? (
                    <ul className="strecken-pruef__offen">
                      {offen.map((p) => (
                        <KriteriumZeile key={p.id} p={p} />
                      ))}
                    </ul>
                  ) : (
                    !l.stoppGrund && <p className="strecken-leise">Zu diesem Lead ist kein offenes Kriterium vermerkt. Sieh dir den Verlauf an, bevor du entscheidest.</p>
                  )}
                  <div className="heute__aktionen">
                    <button type="button" className="heute__knopf heute__knopf--haupt" disabled={busy === l.id} title="Der Lead geht sofort in die Strecke" onClick={() => void entscheiden(l, "aufnehmen")}>
                      In die Strecke
                    </button>
                    {strecke.tagesziel != null && (
                      <button type="button" className="heute__knopf" disabled={busy === l.id} title="Der Lead wartet im Vorrat und geht mit der Tagesfreigabe in die Strecke" onClick={() => void entscheiden(l, "vorrat")}>
                        In den Vorrat
                      </button>
                    )}
                    <button type="button" className="heute__knopf" disabled={busy === l.id} onClick={() => void entscheiden(l, "passt_nicht")}>
                      Passt nicht
                    </button>
                    <button type="button" className="heute__knopf heute__knopf--leise" onClick={() => onDetails(l.id)}>
                      Schritte und Verlauf
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {items.length < gesamt && <p className="strecken-leise">Angezeigt werden die ersten {items.length}. Die übrigen erscheinen, sobald du hier entschieden hast.</p>}
        </>
      )}
    </div>
  );
}

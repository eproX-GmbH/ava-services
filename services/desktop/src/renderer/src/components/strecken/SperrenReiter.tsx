// Seite „Strecken“, Reiter „Sperren“: Kontaktsperren der Organisation. Aufheben mit
// Rückfrage; einen Widerspruch heben nur Admins auf (sonst lehnt die Gegenstelle ab und
// der Grund steht als Meldung über der Liste).

import { useState } from "react";
import type { JSX } from "react";
import type { KontaktSperre } from "../../../../shared/kontaktstrecke-types";
import { kanalName, sperrArtName } from "../../../../shared/kontaktstrecke-ansicht";
import { bestaetigen } from "../Bestaetigung";
import { Fehler, FirmaLink, Laedt, Leer, Meldung, datumText, fehlerText, grundText, hole, useAbruf, type MeldungZustand } from "./gemeinsam";

function werText(s: KontaktSperre): string {
  return [s.companyName, s.personName].filter(Boolean).join(", ") || (s.adresse ? "gesperrte Adresse" : "Kontakt");
}

function Wer({ s }: { s: KontaktSperre }): JSX.Element {
  const hatFirma = Boolean(s.companyId);
  const hatPerson = Boolean(s.personId || s.personName);
  return (
    <>
      {hatFirma && <FirmaLink companyId={s.companyId!} name={s.companyName} />}
      {hatPerson && <span className={hatFirma ? "strecken-zweit" : undefined}>{s.personName || "Person ohne Namen"}</span>}
      {s.adresse && <span className={hatFirma || hatPerson ? "strecken-zweit" : undefined}>gesperrte Adresse</span>}
      {!hatFirma && !hatPerson && !s.adresse && <span className="strecken-leise">–</span>}
    </>
  );
}

export function SperrenReiter({ version, onGeaendert }: { version: number; onGeaendert: () => void }): JSX.Element {
  const abruf = useAbruf(() => hole(window.api.kontaktstrecke.sperren(500)), [version]);
  const [busy, setBusy] = useState<string | null>(null);
  const [meldung, setMeldung] = useState<MeldungZustand>(null);

  const aufheben = async (s: KontaktSperre): Promise<void> => {
    const ok = await bestaetigen({
      titel: "Kontaktsperre aufheben",
      text: `${werText(s)} darf danach wieder angesprochen werden.${s.art === "widerspruch" ? "\n\nDas ist ein Widerspruch: Aufheben können ihn nur Admins, und nur, wenn die Person es ausdrücklich so will." : ""}`,
      bestaetigen: "Aufheben",
      zerstoerend: true,
    });
    if (!ok) return;
    setBusy(s.id);
    setMeldung(null);
    try {
      await hole(window.api.kontaktstrecke.sperreAufheben(s.id));
      setMeldung({ text: `Kontaktsperre für ${werText(s)} aufgehoben.` });
      onGeaendert();
    } catch (e) {
      setMeldung({ text: fehlerText(e), fehler: true });
    } finally {
      setBusy(null);
    }
  };

  if (abruf.fehler && !abruf.daten) return <Fehler text={`Die Kontaktsperren konnten nicht geladen werden: ${abruf.fehler}`} onNeu={abruf.neu} />;
  if (!abruf.daten) return <Laedt text="Kontaktsperren laden …" />;

  const sperren = abruf.daten;
  const mitWiderspruch = sperren.some((s) => s.art === "widerspruch");
  return (
    <div className="strecken-sperren">
      <Meldung meldung={meldung} onWeg={() => setMeldung(null)} />
      {abruf.fehler && <Fehler text={`Die Liste konnte nicht aktualisiert werden: ${abruf.fehler}`} onNeu={abruf.neu} />}
      {sperren.length === 0 ? (
        <Leer titel="Keine Kontaktsperren">Eine Sperre entsteht bei einem Widerspruch von selbst. Von Hand setzt du sie in den Details eines Leads oder im Chat.</Leer>
      ) : (
        <>
          <p className="strecken-ueberblick">
            Für gesperrte Kontakte wird nichts vorbereitet und nichts versendet. Die Sperren gelten für deine ganze Organisation.
            {mitWiderspruch ? " Einen Widerspruch können nur Admins aufheben." : ""}
          </p>
          <div className="radar-tablewrap">
            <table className="radar-table strecken-tabelle">
              <thead>
                <tr>
                  <th>Wer</th>
                  <th>Art</th>
                  <th>Kanal</th>
                  <th>Bis</th>
                  <th>Grund</th>
                  <th>Seit</th>
                  <th>
                    <span className="sr-only">Aktion</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sperren.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Wer s={s} />
                    </td>
                    <td>
                      <span className={`pill ${s.art === "widerspruch" ? "pill--error" : "pill--connecting"}`}>{sperrArtName(s.art)}</span>
                    </td>
                    <td>{s.kanal ? kanalName(s.kanal) : "alle Kanäle"}</td>
                    <td className="strecken-nowrap">{s.bis ? datumText(s.bis) : "unbefristet"}</td>
                    <td>{grundText(s.grund) || <span className="strecken-leise">–</span>}</td>
                    <td className="strecken-nowrap">{datumText(s.createdAt)}</td>
                    <td className="strecken-aktion">
                      <button type="button" className="btn strecken-klein" disabled={busy === s.id} title={s.art === "widerspruch" ? "Einen Widerspruch können nur Admins aufheben" : undefined} onClick={() => void aufheben(s)}>
                        Aufheben
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

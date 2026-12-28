// Seite „Strecken“, Reiter „Heute“: was heute fällig ist, gruppiert nach Schritt.
//
// Zeilen „wartet auf dich“ tragen die Bestätigungen als Knöpfe. Welche es sind, folgt
// aus den Daten des Schritts (erledigtDurch bzw. der Standard seines Kanals); bei einem
// Anruf sind es die Gesprächsergebnisse. Kein Kanal ist hier fest verdrahtet.
//
// Schritte, die AVA selbst ausführt (ausfuehrung „ava“, z. B. ein Brief über einen
// Dienst), lassen sich hier nicht von Hand als erledigt bestätigen: Die Freigabe der
// vorbereiteten Fassung läuft im Chat. Hier gibt es dafür nur „Ansehen und freigeben“
// (öffnet den Chat mit dem Auftrag) und „Auslassen“.

import { useMemo, useState } from "react";
import type { JSX } from "react";
import { useNavigate } from "react-router-dom";
import { ANRUF_ERGEBNISSE, type Kontaktstrecke, type StreckenStufe } from "../../../../shared/kontaktstrecke-types";
import { ereignisName, ergebnisName, erledigtEreignisse, gross, kanalName, wirkungSatz, type StreckenFaelligEintrag, type StreckenMeldung } from "../../../../shared/kontaktstrecke-ansicht";
import { bestaetigen } from "../Bestaetigung";
import { Vorbereitet } from "./Vorbereitet";
import { Fehler, FirmaLink, Laedt, Leer, Meldung, datumText, fehlerText, hole, inTagenIso, leadName, seitText, useAbruf, type MeldungZustand } from "./gemeinsam";

type Eingabe = { art: "spaeter"; datum: string } | { art: "auslassen"; grund: string } | null;
type Frage = { titel: string; text: string };

/** Auftrag für den Chat: vorbereitete Fassung zeigen und nach Zustimmung freigeben. */
function freigabeAuftrag(f: StreckenFaelligEintrag): string {
  const name = (f.lead.companyName ?? "").replace(/[[\]]/g, "").trim();
  const firma = name ? `[${name}](company:${f.lead.companyId})` : "diese Firma";
  const person = (f.lead.personName ?? "").replace(/[[\]]/g, "").trim();
  return `Zeig mir die vorbereitete Fassung für ${person ? `${person} bei ` : ""}${firma} (${f.stufe.name}) und gib sie frei, wenn ich zustimme.`;
}

function Zeile({
  f,
  heute,
  busy,
  onMelden,
  onChat,
  onFehler,
}: {
  f: StreckenFaelligEintrag;
  heute: string;
  busy: boolean;
  onMelden: (f: StreckenFaelligEintrag, m: StreckenMeldung, frage?: Frage) => void;
  onChat: (auftrag: string) => void;
  onFehler: (text: string) => void;
}): JSX.Element {
  const [eingabe, setEingabe] = useState<Eingabe>(null);
  const wartet = f.zustand === "warten";
  const vonAva = f.stufe.ausfuehrung === "ava";
  const ereignisse = erledigtEreignisse(f.stufe);
  // Gesprächsergebnisse: beim Anruf immer, sonst wenn der Schritt mit „ergebnis“ erledigt wird.
  const mitErgebnis = f.stufe.kanal === "telefon" || ereignisse.includes("ergebnis");
  const schlicht = ereignisse.filter((e) => e !== "ergebnis");
  const basis = { kanal: f.stufe.kanal, stufe: f.stufe.id };
  const versuche = f.lead.stand?.[f.stufe.id]?.versuche ?? 0;
  const auslassen = (
    <button type="button" className="heute__knopf heute__knopf--leise" disabled={busy} onClick={() => setEingabe({ art: "auslassen", grund: "" })}>
      Auslassen
    </button>
  );

  return (
    <li className="strecken-heute__zeile">
      <div className="strecken-heute__wer">
        <FirmaLink companyId={f.lead.companyId} name={f.lead.companyName} />
        {f.lead.personName && <span className="strecken-leise">{f.lead.personName}</span>}
      </div>
      <div className="strecken-heute__stand">
        <span className={`pill ${wartet ? "pill--paused" : "pill--connecting"}`}>{!wartet ? "AVA bereitet vor" : vonAva ? "wartet auf deine Freigabe" : "wartet auf dich"}</span>
        <span className="strecken-leise" title={`Fällig ab ${datumText(f.faelligAb)}`}>
          {seitText(f.faelligAb, heute)} fällig
          {versuche > 0 ? ` · ${versuche} ${versuche === 1 ? "Versuch" : "Versuche"}` : ""}
        </span>
      </div>
      {wartet && f.vorbereitet && (
        <div className="strecken-heute__vorb">
          <Vorbereitet v={f.vorbereitet} onFehler={onFehler} />
        </div>
      )}
      {wartet && eingabe === null && vonAva && (
        <div className="heute__aktionen strecken-heute__aktionen">
          <button type="button" className="heute__knopf heute__knopf--haupt" disabled={busy} onClick={() => onChat(freigabeAuftrag(f))}>
            Ansehen und freigeben
          </button>
          {auslassen}
        </div>
      )}
      {wartet && eingabe === null && !vonAva && (
        <div className="heute__aktionen strecken-heute__aktionen">
          {schlicht.map((e, i) => (
            <button key={e} type="button" className={`heute__knopf${i === 0 && !mitErgebnis ? " heute__knopf--haupt" : ""}`} disabled={busy} onClick={() => onMelden(f, { ...basis, ereignis: e })}>
              {gross(ereignisName(e))}
            </button>
          ))}
          {mitErgebnis &&
            ANRUF_ERGEBNISSE.map((r, i) => (
              <button
                key={r}
                type="button"
                className={`heute__knopf${i === 0 ? " heute__knopf--haupt" : ""}`}
                disabled={busy}
                onClick={() => {
                  if (r === "spaeter") setEingabe({ art: "spaeter", datum: inTagenIso(14) });
                  else if (r === "widerspruch")
                    onMelden(f, { ...basis, ereignis: "ergebnis", ergebnis: r }, { titel: "Widerspruch festhalten", text: "Damit gilt eine Kontaktsperre für diese Firma und Person, für deine ganze Organisation und auf allen Kanälen.\n\nAufheben können sie später nur Admins." });
                  else onMelden(f, { ...basis, ereignis: "ergebnis", ergebnis: r });
                }}
              >
                {gross(ergebnisName(r))}
              </button>
            ))}
          {auslassen}
        </div>
      )}
      {wartet && eingabe?.art === "spaeter" && (
        <form
          className="strecken-eingabe strecken-heute__aktionen"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!eingabe.datum) return;
            onMelden(f, { ...basis, ereignis: "ergebnis", ergebnis: "spaeter", wiedervorlage: eingabe.datum });
            setEingabe(null);
          }}
        >
          <label className="strecken-eingabe__feld">
            <span>Wieder melden am</span>
            <input type="date" min={heute} value={eingabe.datum} onChange={(ev) => setEingabe({ art: "spaeter", datum: ev.target.value })} required autoFocus />
          </label>
          <button type="submit" className="heute__knopf heute__knopf--haupt" disabled={busy || !eingabe.datum}>
            Festhalten
          </button>
          <button type="button" className="heute__knopf" onClick={() => setEingabe(null)}>
            Abbrechen
          </button>
        </form>
      )}
      {wartet && eingabe?.art === "auslassen" && (
        <form
          className="strecken-eingabe strecken-heute__aktionen"
          onSubmit={(ev) => {
            ev.preventDefault();
            const grund = eingabe.grund.trim();
            if (!grund) return;
            onMelden(f, { ...basis, ereignis: "uebersprungen", notiz: grund });
            setEingabe(null);
          }}
        >
          <label className="strecken-eingabe__feld strecken-eingabe__feld--breit">
            <span>Warum lässt du den Schritt aus?</span>
            <input type="text" maxLength={200} value={eingabe.grund} onChange={(ev) => setEingabe({ art: "auslassen", grund: ev.target.value })} placeholder="z. B. schon persönlich gesprochen" required autoFocus />
          </label>
          <button type="submit" className="heute__knopf heute__knopf--haupt" disabled={busy || !eingabe.grund.trim()}>
            Auslassen
          </button>
          <button type="button" className="heute__knopf" onClick={() => setEingabe(null)}>
            Abbrechen
          </button>
        </form>
      )}
    </li>
  );
}

export function HeuteReiter({ strecke, version, onGeaendert }: { strecke: Kontaktstrecke; version: number; onGeaendert: () => void }): JSX.Element {
  const navigate = useNavigate();
  const abruf = useAbruf(() => hole(window.api.kontaktstrecke.faellig({ streckeId: strecke.id, limit: 500 })), [strecke.id, version]);
  const [busy, setBusy] = useState<string | null>(null);
  const [meldung, setMeldung] = useState<MeldungZustand>(null);

  const items = abruf.daten?.items ?? [];
  const wartend = items.filter((f) => f.zustand === "warten").length;

  const gruppen = useMemo(() => {
    const reihenfolge = new Map(strecke.stufen.map((s, i) => [s.id, i]));
    const m = new Map<string, { stufe: StreckenStufe; items: StreckenFaelligEintrag[] }>();
    for (const f of items) {
      const g = m.get(f.stufe.id) ?? { stufe: f.stufe, items: [] };
      g.items.push(f);
      m.set(f.stufe.id, g);
    }
    return [...m.values()]
      .map((g) => ({ ...g, items: [...g.items].sort((a, b) => (a.zustand === b.zustand ? a.faelligAb.localeCompare(b.faelligAb) : a.zustand === "warten" ? -1 : 1)) }))
      .sort((a, b) => (reihenfolge.get(a.stufe.id) ?? 99) - (reihenfolge.get(b.stufe.id) ?? 99));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abruf.daten, strecke.stufen]);

  const melden = async (f: StreckenFaelligEintrag, m: StreckenMeldung, frage?: Frage): Promise<void> => {
    if (frage && !(await bestaetigen({ titel: frage.titel, text: frage.text, bestaetigen: "Festhalten", zerstoerend: true }))) return;
    const key = `${f.lead.id}:${f.stufe.id}`;
    setBusy(key);
    setMeldung(null);
    try {
      const r = await hole(window.api.kontaktstrecke.melden(f.lead.id, m));
      const wer = leadName(f.lead);
      const was = m.ereignis === "ergebnis" && m.ergebnis ? ergebnisName(m.ergebnis) : ereignisName(m.ereignis);
      const teile = [`${wer}: „${f.stufe.name}“ festgehalten (${was}).`, wirkungSatz(r.fortschritt.wirkung), r.fortschritt.hinweis].filter(Boolean);
      setMeldung({ text: teile.join(" ") });
      onGeaendert();
    } catch (e) {
      setMeldung({ text: fehlerText(e), fehler: true });
    } finally {
      setBusy(null);
    }
  };

  if (abruf.fehler && !abruf.daten) return <Fehler text={`Die fälligen Schritte konnten nicht geladen werden: ${abruf.fehler}`} onNeu={abruf.neu} />;
  if (!abruf.daten) return <Laedt text="Fällige Schritte laden …" />;

  const heute = abruf.daten.heute;
  const vorbereiten = items.length - wartend;

  return (
    <div className="strecken-heute">
      <Meldung meldung={meldung} onWeg={() => setMeldung(null)} />
      {abruf.fehler && <Fehler text={`Die Liste konnte nicht aktualisiert werden: ${abruf.fehler}`} onNeu={abruf.neu} />}
      {!strecke.aktiv && <div className="radar-hint">Diese Strecke ist angehalten. Solange wird nichts Neues fällig.</div>}
      {items.length === 0 ? (
        <Leer titel="Für heute ist nichts fällig">Sobald ein Schritt dran ist, steht er hier: erst bereitet AVA ihn vor, dann wartet er auf dich.</Leer>
      ) : (
        <>
          <p className="strecken-ueberblick">
            Stand {datumText(heute)}: {wartend === 1 ? "1 Schritt wartet" : `${wartend} Schritte warten`} auf dich, {vorbereiten === 1 ? "1 bereitet" : `${vorbereiten} bereitet`} AVA gerade vor.
          </p>
          {gruppen.map((g) => {
            const w = g.items.filter((f) => f.zustand === "warten").length;
            const vonAva = g.stufe.ausfuehrung === "ava";
            return (
              <section key={g.stufe.id} className="ct-card strecken-karte" aria-label={g.stufe.name}>
                <header className="strecken-karte__kopf">
                  <h3>{g.stufe.name}</h3>
                  <span className="radar-badge">{kanalName(g.stufe.kanal)}</span>
                  <span className="strecken-leise strecken-karte__zahl">
                    {w > 0 ? `${w} ${w === 1 ? "wartet" : "warten"} auf ${vonAva ? "deine Freigabe" : "dich"}` : "nichts wartet auf dich"}
                    {g.items.length - w > 0 ? ` · ${g.items.length - w} in Vorbereitung` : ""}
                  </span>
                </header>
                {vonAva && w > 0 && <p className="strecken-leise strecken-karte__hinweis">Diesen Schritt führt AVA aus, sobald du die vorbereitete Fassung im Chat freigegeben hast.</p>}
                <ul className="strecken-heute__liste">
                  {g.items.map((f) => (
                    <Zeile
                      key={`${f.lead.id}:${f.stufe.id}`}
                      f={f}
                      heute={heute}
                      busy={busy === `${f.lead.id}:${f.stufe.id}`}
                      onMelden={(x, m, frage) => void melden(x, m, frage)}
                      onChat={(auftrag) => navigate("/chat", { state: { prefill: auftrag } })}
                      onFehler={(text) => setMeldung({ text, fehler: true })}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}

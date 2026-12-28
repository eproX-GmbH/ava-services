// Seite „Strecken“ (docs/PLAN_KONTAKTSTRECKE.md KS1/KS2/KS10): mehrstufige Ansprache je
// Lead. Die Seite zeigt, was in den Daten steht: Schritte, Kanäle und Stände kommen aus
// der Strecke, nichts davon ist hier verdrahtet. Eingerichtet und geändert wird eine
// Strecke im Chat; von hier führt ein Knopf mit vorbefülltem Auftrag dorthin.
//
// Adresse: /strecken, optional ?reiter=heute|leads|pruefliste|sperren|kennzahlen,
// ?strecke=<Kennung> und ?lead=<Kennung> (Details im Reiter „Leads“).
// Geladen wird beim Öffnen und über „Aktualisieren“; nach jeder Aktion zählt `version`
// hoch, und die betroffenen Listen laden neu.

import { Fragment, useCallback, useState } from "react";
import type { JSX } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ChevronRight, MessageCircle, RotateCcw } from "lucide-react";
import type { Kontaktstrecke } from "../../../shared/kontaktstrecke-types";
import { kanalName } from "../../../shared/kontaktstrecke-ansicht";
import { XIcon } from "../components/icons";
import { HeuteReiter } from "../components/strecken/HeuteReiter";
import { KennzahlenReiter } from "../components/strecken/KennzahlenReiter";
import { LeadsReiter } from "../components/strecken/LeadsReiter";
import { PrueflisteReiter } from "../components/strecken/PrueflisteReiter";
import { SperrenReiter } from "../components/strecken/SperrenReiter";
import { Fehler, Laedt, fehlerText, hole, useAbruf } from "../components/strecken/gemeinsam";

const REITER = ["heute", "leads", "pruefliste", "sperren", "kennzahlen"] as const;
type Reiter = (typeof REITER)[number];
const REITER_TEXT: Record<Reiter, string> = { heute: "Heute", leads: "Leads", pruefliste: "Prüfliste", sperren: "Sperren", kennzahlen: "Kennzahlen" };

const AUFTRAG_NEU =
  "Ich möchte eine Kontaktstrecke einrichten: mehrere Schritte je Lead über verschiedene Kanäle. Frag mich nach meinem Ablauf (Schritte, Kanäle, Wartezeiten, Kriterien, Tagesziel) und richte die Strecke dann ein.";
const auftragAendern = (s: Kontaktstrecke): string => `Ich möchte meine Kontaktstrecke „${s.name}“ ändern. Zeig mir zuerst kurz, wie sie eingerichtet ist, und frag mich dann, was sich ändern soll.`;

export function Strecken(): JSX.Element {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [version, setVersion] = useState(0);
  const neuLaden = useCallback(() => setVersion((v) => v + 1), []);

  const strecken = useAbruf(() => hole(window.api.kontaktstrecke.strecken()), [version]);
  // Darf das Mitglied die Leads aller sehen? Scheitert die Abfrage, bleibt es bei den eigenen.
  const einsicht = useAbruf(() => hole(window.api.kontaktstrecke.einsicht()), []);

  const liste = strecken.daten ?? [];
  const strecke = liste.find((s) => s.id === params.get("strecke")) ?? liste.find((s) => s.aktiv) ?? liste[0] ?? null;
  const reiterRoh = params.get("reiter");
  const reiter: Reiter = (REITER as readonly string[]).includes(reiterRoh ?? "") ? (reiterRoh as Reiter) : "heute";
  const leadId = params.get("lead");

  const setze = (neu: Record<string, string | null>): void => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(neu)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    setParams(p, { replace: true });
  };

  // Marken an den Reitern: was auf den Menschen wartet und was in der Prüfliste liegt.
  const streckeId = strecke?.id ?? null;
  const marken = useAbruf(async () => {
    if (!streckeId) return null;
    const [wartend, pruefliste] = await Promise.all([
      hole(window.api.kontaktstrecke.faellig({ streckeId, zustand: "warten", limit: 500, mitVorbereitetem: false })),
      hole(window.api.kontaktstrecke.leads({ streckeId, status: ["pruefliste"], limit: 1 })),
    ]);
    return { heute: wartend.items.length, pruefliste: pruefliste.gesamt };
  }, [streckeId, version]);
  const marke = (r: Reiter): number => (r === "heute" ? (marken.daten?.heute ?? 0) : r === "pruefliste" ? (marken.daten?.pruefliste ?? 0) : 0);

  const [erklaerung, setErklaerung] = useState<{ streckeId: string; text: string | null; fehler: string | null } | null>(null);
  const erklaeren = (s: Kontaktstrecke): void => {
    if (erklaerung?.streckeId === s.id) {
      setErklaerung(null);
      return;
    }
    setErklaerung({ streckeId: s.id, text: null, fehler: null });
    hole(window.api.kontaktstrecke.erklaeren(s.id))
      .then((r) => setErklaerung((alt) => (alt?.streckeId === s.id ? { streckeId: s.id, text: r.text, fehler: null } : alt)))
      .catch((e: unknown) => setErklaerung((alt) => (alt?.streckeId === s.id ? { streckeId: s.id, text: null, fehler: fehlerText(e) } : alt)));
  };
  const erklaerungOffen = strecke !== null && erklaerung?.streckeId === strecke.id ? erklaerung : null;

  const imChat = (auftrag: string): void => navigate("/chat", { state: { prefill: auftrag } });

  const kopf = (aktionen: JSX.Element | null): JSX.Element => (
    <div className="radar-head">
      <div>
        <h1>Strecken</h1>
        <p className="radar-sub">
          Mehrstufige Ansprache je Lead über mehrere Kanäle. AVA bereitet jeden Schritt vor, du führst ihn aus und bestätigst ihn. Eingerichtet und geändert wird eine Strecke im Chat.
        </p>
      </div>
      {aktionen}
    </div>
  );

  if (!strecken.daten) {
    return (
      <div className="radar-page strecken-page">
        {kopf(null)}
        {strecken.fehler ? <Fehler text={`Die Strecken konnten nicht geladen werden: ${strecken.fehler}`} onNeu={strecken.neu} /> : <Laedt text="Strecken laden …" />}
      </div>
    );
  }

  if (!strecke) {
    return (
      <div className="radar-page strecken-page">
        {kopf(
          <div className="radar-actions strecken-kopf__aktionen">
            <button type="button" className="proc-toggle" onClick={neuLaden}>
              <RotateCcw size={14} aria-hidden /> Aktualisieren
            </button>
          </div>,
        )}
        {strecken.fehler && <Fehler text={`Die Strecken konnten nicht aktualisiert werden: ${strecken.fehler}`} onNeu={strecken.neu} />}
        <div className="ct-card strecken-start">
          <h2>Noch keine Strecke eingerichtet</h2>
          <p>
            Eine Strecke legt fest, in welchen Schritten und über welche Kanäle du einen Lead ansprichst, wie lange dazwischen gewartet wird und was eine Antwort bewirkt. Beschreib AVA deinen Ablauf im Chat; danach
            siehst du hier jeden Tag, was fällig ist.
          </p>
          <button type="button" className="primary strecken-start__knopf" onClick={() => imChat(AUFTRAG_NEU)}>
            <MessageCircle size={15} aria-hidden /> Neue Strecke einrichten
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="radar-page strecken-page">
      {kopf(
        <div className="radar-actions strecken-kopf__aktionen">
          {liste.length > 1 && (
            <select className="strecken-wahl" aria-label="Strecke" value={strecke.id} onChange={(e) => setze({ strecke: e.target.value, lead: null })}>
              {liste.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.aktiv ? "" : " (angehalten)"}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="proc-toggle" aria-expanded={erklaerungOffen !== null} onClick={() => erklaeren(strecke)}>
            Erklären
          </button>
          <button type="button" className="proc-toggle" onClick={() => imChat(auftragAendern(strecke))}>
            <MessageCircle size={14} aria-hidden /> Strecke ändern
          </button>
          <button type="button" className="proc-toggle" onClick={neuLaden}>
            <RotateCcw size={14} aria-hidden /> Aktualisieren
          </button>
        </div>,
      )}

      <div className="strecken-streifen">
        <strong className="strecken-streifen__name">{strecke.name}</strong>
        {!strecke.aktiv && <span className="pill pill--paused">angehalten</span>}
        <span className="strecken-streifen__schritte" aria-label="Schritte der Strecke">
          {strecke.stufen.map((s, i) => (
            <Fragment key={s.id}>
              {i > 0 && <ChevronRight size={13} aria-hidden className="strecken-streifen__pfeil" />}
              <span className="radar-badge" title={kanalName(s.kanal)}>
                {s.name}
              </span>
            </Fragment>
          ))}
        </span>
        {strecke.tagesziel != null && <span className="strecken-leise">bis zu {strecke.tagesziel} neue Leads je Arbeitstag</span>}
        <span className="strecken-leise">
          {strecke.zufuhr ? `neue Kandidaten: ${strecke.zufuhr.radiusKm} km um ${strecke.zufuhr.near}` : "neue Leads nur aus einem Workflow oder von Hand"}
        </span>
        <button type="button" className="link strecken-klein strecken-streifen__neu" onClick={() => imChat(AUFTRAG_NEU)}>
          Neue Strecke einrichten
        </button>
      </div>

      {strecken.fehler && <Fehler text={`Die Strecken konnten nicht aktualisiert werden: ${strecken.fehler}`} onNeu={strecken.neu} />}

      {erklaerungOffen && (
        <section className="ct-card strecken-erklaerung" aria-label={`So läuft „${strecke.name}“`}>
          <header className="strecken-detail__kopf">
            <div className="strecken-detail__titel">
              <h3>So läuft „{strecke.name}“</h3>
            </div>
            <button type="button" className="strecken-zu" aria-label="Erklärung schließen" title="Erklärung schließen" onClick={() => setErklaerung(null)}>
              <XIcon size={16} />
            </button>
          </header>
          {erklaerungOffen.fehler ? (
            <Fehler text={`Die Erklärung konnte nicht geladen werden: ${erklaerungOffen.fehler}`} />
          ) : erklaerungOffen.text === null ? (
            <Laedt text="Erklärung laden …" />
          ) : (
            <p className="strecken-erklaerung__text">{erklaerungOffen.text}</p>
          )}
        </section>
      )}

      <div className="tabs strecken-reiter" role="tablist" aria-label="Bereiche der Strecke">
        {REITER.map((r) => (
          <button key={r} type="button" role="tab" aria-selected={reiter === r} className={`tab${reiter === r ? " active" : ""}`} onClick={() => setze({ reiter: r === "heute" ? null : r, lead: null })}>
            {REITER_TEXT[r]}
            {marke(r) > 0 && <span className="strecken-marke">{marke(r)}</span>}
          </button>
        ))}
      </div>

      <div className="strecken-inhalt" role="tabpanel" aria-label={REITER_TEXT[reiter]}>
        {reiter === "heute" && <HeuteReiter strecke={strecke} version={version} onGeaendert={neuLaden} />}
        {reiter === "leads" && (
          <LeadsReiter strecke={strecke} version={version} onGeaendert={neuLaden} darfAlle={einsicht.daten?.ich === true} gewaehlt={leadId} onWahl={(id) => setze({ lead: id })} />
        )}
        {reiter === "pruefliste" && <PrueflisteReiter strecke={strecke} version={version} onGeaendert={neuLaden} onDetails={(id) => setze({ reiter: "leads", lead: id })} />}
        {reiter === "sperren" && <SperrenReiter version={version} onGeaendert={neuLaden} />}
        {reiter === "kennzahlen" && <KennzahlenReiter version={version} />}
      </div>
    </div>
  );
}

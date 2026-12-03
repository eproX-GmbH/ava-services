// Einstellungen: Heute-Liste (docs/PLAN_DASHBOARD.md, H6). Hat die Organisation die
// Liste abgeschaltet, erscheint der Abschnitt gar nicht (gesperrte Funktionen
// werden ausgeblendet, nicht ausgegraut).
import { useEffect, useState } from "react";
import type { JSX } from "react";
import type { HeuteArt, HeuteEinstellungen } from "../../../../shared/heute-types";

const ARTEN: Array<{ art: HeuteArt; text: string }> = [
  { art: "anruf", text: "Anrufe mit Anlass" },
  { art: "freigabe", text: "Offene Freigaben von Workflows" },
  { art: "lead", text: "LinkedIn-Leads ohne Entscheidung" },
  { art: "radar", text: "Heiße Radar-Treffer ohne Entscheidung" },
];

export function HeuteSection(): JSX.Element | null {
  const [s, setS] = useState<(HeuteEinstellungen & { orgErlaubt: boolean; telegramBereit: boolean }) | null>(null);
  useEffect(() => {
    void window.api.heute.getSettings().then(setS);
  }, []);
  if (!s || !s.orgErlaubt) return null;
  const setze = (patch: Parameters<typeof window.api.heute.setSettings>[0]): void => void window.api.heute.setSettings(patch).then(setS);
  return (
    <section className="provider-section alerts-prefs" id="heute-section">
      <h3>Heute-Liste</h3>
      <p className="muted">
        Im leeren Chat zeigt AVA dir, was jetzt dran ist: wen du anrufen solltest, unter welcher Nummer und warum, dazu Entscheidungen, die schon
        auf dich warten. Die Liste entsteht aus deinen Meldungen und Kontakten und aktualisiert sich von selbst.
      </p>
      <div className="alerts-prefs__row">
        <label className="alerts-prefs__check">
          <input type="checkbox" checked={s.an} onChange={(e) => setze({ an: e.target.checked })} />
          <span>Heute-Liste zeigen</span>
        </label>
      </div>
      {s.an && (
        <>
          <div className="alerts-prefs__row">
            <label className="alerts-prefs__check">
              <input type="checkbox" checked={s.startansicht} onChange={(e) => setze({ startansicht: e.target.checked })} />
              <span>Beim Start mit der Liste beginnen, wenn etwas wartet</span>
            </label>
            <p className="muted small">Ausgeschaltet öffnet AVA wie früher die letzte Unterhaltung; die Liste erreichst du über „Heute“ in der Seitenleiste des Chats.</p>
          </div>
          <div className="alerts-prefs__row">
            <label className="field heute-einst__zahl">
              <span>Höchstens so viele Einträge</span>
              <select value={s.hoechstens} onChange={(e) => setze({ hoechstens: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <h4 className="vs-anzeige__titel">Was auf der Liste stehen darf</h4>
          {ARTEN.map((a) => (
            <div key={a.art} className="alerts-prefs__row">
              <label className="alerts-prefs__check">
                <input type="checkbox" checked={s.arten[a.art]} onChange={(e) => setze({ arten: { [a.art]: e.target.checked } })} />
                <span>{a.text}</span>
              </label>
            </div>
          ))}
          {/* Morgentext nur anbieten, wenn Telegram verbunden und erlaubt ist (sonst ausblenden statt ausgrauen). */}
          {s.telegramBereit && (
            <>
              <h4 className="vs-anzeige__titel">Morgens aufs Handy</h4>
              <div className="alerts-prefs__row">
                <label className="alerts-prefs__check">
                  <input type="checkbox" checked={s.telegram.an} onChange={(e) => setze({ telegram: { an: e.target.checked } })} />
                  <span>Die Liste werktags per Telegram schicken</span>
                </label>
                <p className="muted small">Eine kurze Textnachricht mit Namen, Nummern und Anlässen. An Tagen ohne Eintrag kommt keine Nachricht.</p>
              </div>
              {s.telegram.an && (
                <div className="alerts-prefs__row">
                  <label className="field heute-einst__zahl">
                    <span>Uhrzeit</span>
                    <input type="time" value={s.telegram.uhrzeit} onChange={(e) => e.target.value && setze({ telegram: { uhrzeit: e.target.value } })} />
                  </label>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

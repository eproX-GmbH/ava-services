// Einstellungen: Heute-Liste (docs/PLAN_DASHBOARD.md, H6). Hat die Organisation die
// Liste abgeschaltet, erscheint der Abschnitt gar nicht (gesperrte Funktionen
// werden ausgeblendet, nicht ausgegraut).
// B26 (2026-12-23): Startansicht und Auswahl der Arten stehen nicht mehr hier,
// nur noch im Chat (heute_einstellen). Wer etwas davon umgestellt hat, sieht es
// als Satz und weiss, wie es zurueckgeht.
import { useEffect, useState } from "react";
import type { JSX } from "react";
import type { HeuteArt, HeuteEinstellungen } from "../../../../shared/heute-types";

const ARTEN: Array<{ art: HeuteArt; text: string }> = [
  { art: "anruf", text: "Anrufe mit Anlass" },
  { art: "vorgemerkt", text: "vorgemerkte Anrufe" },
  { art: "freigabe", text: "offene Freigaben von Workflows" },
  { art: "lead", text: "LinkedIn-Leads" },
  { art: "radar", text: "Radar-Treffer" },
];

export function HeuteSection(): JSX.Element | null {
  const [s, setS] = useState<(HeuteEinstellungen & { orgErlaubt: boolean; telegramBereit: boolean }) | null>(null);
  useEffect(() => {
    void window.api.heute.getSettings().then(setS);
  }, []);
  if (!s || !s.orgErlaubt) return null;
  const setze = (patch: Parameters<typeof window.api.heute.setSettings>[0]): void => void window.api.heute.setSettings(patch).then(setS);
  const ausgeblendet = ARTEN.filter((a) => !s.arten[a.art]).map((a) => a.text);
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
          {ausgeblendet.length > 0 && (
            <p className="muted small">Ausgeblendet auf deinen Wunsch: {ausgeblendet.join(", ")}. Zurück geht es im Chat: „Zeig wieder alles auf der Heute-Liste“.</p>
          )}
          {!s.startansicht && (
            <p className="muted small">AVA startet mit deiner letzten Unterhaltung. Im Chat umstellen: „Starte mit der Heute-Liste“.</p>
          )}
          {/* Morgentext nur anbieten, wenn Telegram verbunden und erlaubt ist (sonst ausblenden statt ausgrauen). */}
          {s.telegramBereit && (
            <>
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

// Text zum Kopieren im Chat (docs/PLAN_KONTAKTSTRECKE.md, KS5/KS8): zeigt den Inhalt eines
// ```kopiertext-Blocks (LinkedIn-Text, Anrufleitfaden) mit Kopieren-Knopf und, wenn die
// Kopfzeile einen Link trägt, einem Knopf zum Profil bzw. Beitrag. AVA sendet nichts:
// Der Mensch kopiert, fügt ein und sendet selbst.
//
// Gestaltung: dieselbe Kartenfamilie wie der Mail-Entwurf, deshalb dessen Klassen
// (.mail-entwurf…) statt eigener Regeln; Knöpfe als Flex mit SVG-Symbol.

import { useState } from "react";
import {
  KOPIERTEXT_LINK_TEXT,
  kopiertextLesen,
  kopiertextLinkArt,
  kopiertextTitel,
  kopiertextZeichen,
} from "../../../shared/kopiertext";
import { CopyIcon, ExternalLinkIcon, LinkedInIcon, MailIcon, PhoneIcon } from "./icons";

async function kopieren(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Zwischenablage verweigert (Fenster ohne Fokus): weiter mit dem alten Weg.
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(ta);
  if (!ok) throw new Error("Kopieren nicht möglich");
}

function KanalSymbol({ kanal }: { kanal: string | null }) {
  if (kanal === "linkedin") return <LinkedInIcon width={16} height={16} />;
  if (kanal === "telefon") return <PhoneIcon width={16} height={16} />;
  if (kanal === "mail" || kanal === "brief") return <MailIcon width={16} height={16} />;
  return <CopyIcon width={16} height={16} />;
}

export function KopiertextKarte({ raw }: { raw: string }) {
  const r = kopiertextLesen(raw);
  const [meldung, setMeldung] = useState<{ text: string; fehler: boolean } | null>(null);

  if ("fehler" in r) {
    return (
      <div className="chart-fallback">
        <div className="hint">Der Text konnte nicht angezeigt werden: {r.fehler}</div>
        <details className="chart-fallback-details">
          <summary>Rohdaten</summary>
          <pre>{raw}</pre>
        </details>
      </div>
    );
  }
  const k = r.kopiertext;
  const zeichen = kopiertextZeichen(k.text);
  const zuLang = k.maxZeichen !== null && zeichen > k.maxZeichen;
  const linkText = k.link ? KOPIERTEXT_LINK_TEXT[kopiertextLinkArt(k.link)] : null;

  const textKopieren = async () => {
    try {
      await kopieren(k.text);
      setMeldung({ text: k.kanal === "linkedin" ? "Kopiert. Füge den Text auf LinkedIn ein und sende ihn dort selbst." : "Kopiert.", fehler: false });
    } catch {
      setMeldung({ text: "Kopieren ging nicht.", fehler: true });
    }
  };
  const linkOeffnen = () => {
    if (k.link) void window.api.shell.openExternal(k.link);
  };
  // Eine Zeile unter den Knöpfen: Rückmeldung nach dem Kopieren, sonst bei LinkedIn der feste Hinweis.
  const hinweis = meldung?.text ?? (k.kanal === "linkedin" ? "AVA sendet nichts auf LinkedIn. Du kopierst den Text und sendest ihn selbst." : null);

  return (
    <div className="mail-entwurf kopiertext">
      <div className="mail-entwurf__kopf">
        <KanalSymbol kanal={k.kanal} />
        <span>{kopiertextTitel(k)}</span>
      </div>
      {/* Ohne Höhengrenze: Ein Leitfaden muss beim Telefonieren ganz zu sehen sein, ohne in der Karte zu blättern. */}
      <div className="mail-entwurf__text" style={{ maxHeight: "none" }}>
        {k.text}
      </div>

      <div className="mail-entwurf__aktionen">
        <button type="button" className="mail-entwurf__haupt" onClick={() => void textKopieren()}>
          <CopyIcon width={15} height={15} /> Kopieren
        </button>
        {k.link && linkText && (
          <button type="button" className="btn small" title={k.link} onClick={linkOeffnen}>
            <ExternalLinkIcon width={14} height={14} /> {linkText}
          </button>
        )}
      </div>

      {(k.maxZeichen !== null || hinweis) && (
        <p className="mail-entwurf__hinweis">
          {k.maxZeichen !== null && (
            <span className={zuLang ? "mail-entwurf__hinweis--fehler" : undefined}>
              {zeichen} von {k.maxZeichen} Zeichen{zuLang ? `: ${zeichen - k.maxZeichen} zu viel, so passt der Text nicht ins Feld.` : ""}
            </span>
          )}
          {hinweis && <span className={meldung?.fehler ? "mail-entwurf__hinweis--fehler" : undefined}>{hinweis}</span>}
        </p>
      )}
    </div>
  );
}

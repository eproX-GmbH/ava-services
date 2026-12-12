// Seite „Strecken“: was AVA für einen Schritt vorbereitet hat. Text zum Kopieren
// (aufklappbar), Link zum Profil oder Beitrag, erzeugtes Dokument. AVA sendet davon
// nichts selbst: Der Mensch kopiert, öffnet und handelt.

import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { Check, FileText } from "lucide-react";
import { KOPIERTEXT_LINK_TEXT, kopiertextLinkArt } from "../../../../shared/kopiertext";
import type { StreckenVorbereitet } from "../../../../shared/kontaktstrecke-ansicht";
import { CopyIcon, ExternalLinkIcon } from "../icons";
import { fehlerText, hole } from "./gemeinsam";

export function Vorbereitet({ v, onFehler }: { v: StreckenVorbereitet; onFehler?: (text: string) => void }): JSX.Element | null {
  const [kopiert, setKopiert] = useState(false);
  const [oeffnet, setOeffnet] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const uhr = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (uhr.current !== null) window.clearTimeout(uhr.current);
    },
    [],
  );

  const melde = (text: string): void => {
    if (onFehler) onFehler(text);
    else setFehler(text);
  };

  const kopieren = async (): Promise<void> => {
    if (!v.entwurf) return;
    setFehler(null);
    try {
      await window.api.shell.copyText(v.entwurf);
      setKopiert(true);
      if (uhr.current !== null) window.clearTimeout(uhr.current);
      uhr.current = window.setTimeout(() => setKopiert(false), 2000);
    } catch {
      melde("Der Text ließ sich nicht kopieren. Klapp ihn auf und markiere ihn von Hand.");
    }
  };

  const dokument = async (): Promise<void> => {
    if (!v.dokumentId) return;
    setOeffnet(true);
    setFehler(null);
    try {
      await hole(window.api.kontaktstrecke.dokumentOeffnen(v.dokumentId));
    } catch (e) {
      melde(fehlerText(e));
    } finally {
      setOeffnet(false);
    }
  };

  if (!v.entwurf && !v.link && !v.dokumentId) return null;
  return (
    <div className="strecken-vorb">
      {v.entwurf && (
        <details className="strecken-vorb__text">
          <summary>Vorbereiteter Text</summary>
          <p>{v.entwurf}</p>
        </details>
      )}
      <div className="strecken-vorb__knoepfe">
        {v.entwurf && (
          <button type="button" className="heute__knopf" onClick={() => void kopieren()}>
            {kopiert ? <Check size={14} aria-hidden /> : <CopyIcon size={14} />}
            {kopiert ? "Kopiert" : "Text kopieren"}
          </button>
        )}
        {v.link && (
          <a className="heute__knopf" href={v.link} target="_blank" rel="noreferrer">
            <ExternalLinkIcon size={14} />
            {KOPIERTEXT_LINK_TEXT[kopiertextLinkArt(v.link)]}
          </a>
        )}
        {v.dokumentId && (
          <button type="button" className="heute__knopf" disabled={oeffnet} onClick={() => void dokument()}>
            <FileText size={14} aria-hidden />
            Dokument öffnen
          </button>
        )}
      </div>
      {fehler && (
        <p className="error strecken-vorb__fehler" role="alert">
          {fehler}
        </p>
      )}
    </div>
  );
}

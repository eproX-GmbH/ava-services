// Seite „Strecken“: Prüfergebnis eines Kriteriums als Zeile. Dreiwertig (erfüllt, nicht
// erfüllt, unbekannt), mit Wert, Quelle (als Link, wenn es eine Fundstelle gibt) und dem
// Tag der Prüfung. Gebraucht in den Details eines Leads und in der Prüfliste.

import type { JSX } from "react";
import type { KriteriumErgebnis } from "../../../../shared/kontaktstrecke-types";
import { kriteriumStatusName } from "../../../../shared/kontaktstrecke-ansicht";
import { ExternalLinkIcon } from "../icons";
import { datumText } from "./gemeinsam";

const PILLE: Record<string, string> = { erfuellt: "pill--connected", nicht_erfuellt: "pill--error", unbekannt: "pill--paused" };

function wertText(p: KriteriumErgebnis): string | null {
  if (p.wert == null || p.wert === "") return null;
  if (typeof p.wert === "boolean") return p.wert ? "ja" : "nein";
  return typeof p.wert === "number" ? p.wert.toLocaleString("de-DE") : String(p.wert);
}

export function KriteriumZeile({ p }: { p: KriteriumErgebnis }): JSX.Element {
  const wert = wertText(p);
  const geprueft = datumText(p.geprueftAm);
  return (
    <li>
      <span className={`pill ${PILLE[p.status] ?? "pill--connecting"}`}>{kriteriumStatusName(p.status)}</span>
      <span className="strecken-pruef__text">
        <strong>{p.name ?? p.feld}</strong>
        {p.muss ? <span className="strecken-leise"> · Pflicht</span> : null}
        {(wert || p.geschaeftsjahr) && (
          <span className="strecken-zweit">
            {wert ? `Wert: ${wert}` : ""}
            {wert && p.geschaeftsjahr ? " · " : ""}
            {p.geschaeftsjahr ? `Geschäftsjahr ${p.geschaeftsjahr}` : ""}
          </span>
        )}
        {p.hinweis && <span className="strecken-zweit">{p.hinweis}</span>}
        {p.status === "unbekannt" && !p.hinweis && <span className="strecken-zweit">Dafür gibt es noch keinen Beleg.</span>}
        <span className="strecken-zweit">
          {p.quelleUrl ? (
            <a href={p.quelleUrl} target="_blank" rel="noreferrer" className="strecken-quelle">
              <ExternalLinkIcon size={12} />
              <span>{p.quelle || "Quelle öffnen"}</span>
            </a>
          ) : p.quelle ? (
            <>Quelle: {p.quelle}</>
          ) : (
            <>ohne Quelle</>
          )}
          {geprueft ? ` · geprüft am ${geprueft}` : ""}
        </span>
      </span>
    </li>
  );
}

export function Pruefergebnis({ pruefung }: { pruefung: KriteriumErgebnis[] }): JSX.Element {
  return (
    <ul className="strecken-pruef__offen">
      {pruefung.map((p) => (
        <KriteriumZeile key={p.id} p={p} />
      ))}
    </ul>
  );
}

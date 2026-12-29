// Kontaktwege einer Person: Telefon, E-Mail, LinkedIn. Ueberall in dieser Reihenfolge, gleich gross
// und gleich beschriftet (PM-2026-0099); fehlt ein Weg, bleibt sein Platz stehen. Was zur Firma
// gehoert (Zentrale, Anschrift), steht getrennt darunter (PM-2026-0105). Heute-Liste und
// Kontaktstrecken zeigen dieselben Bausteine.

import type { JSX, ReactNode } from "react";
import { Link } from "react-router-dom";
import { Mail, Phone } from "lucide-react";
import { LinkedInIcon as Linkedin } from "./icons";
import type { HeuteFirmenangaben, HeuteKanal, HeuteVielleicht } from "../../../shared/heute-types";

/** Bei kleinen Firmen ist die Firmennummer oft ein Handy; „Zentrale“ waere dann falsch. */
const zentraleName = (nummer: string): string => (/^(\+49|0049|0)\s?1[5-7]/.test(nummer) ? "Firmennummer" : "Zentrale");
const telLink = (nummer: string): string => `tel:${nummer.replace(/[^\d+]/g, "")}`;

/** In die Firmenansicht, Reiter „Personen“, zur Karte dieser Person. */
export function personenLink(companyId: string, personId: string | null, name: string): string {
  return `/companies/${encodeURIComponent(companyId)}?${new URLSearchParams({ ...(personId ? { person: personId } : {}), name }).toString()}#personen`;
}

interface WegAnzeige {
  art: "telefon" | "mail" | "linkedin";
  name: string;
  symbol: ReactNode;
  /** „Zentrale“, „ungeprüft“ … */
  zusatz: string | null;
  wert: string | null;
  href: string | null;
  title: string | undefined;
}

function anzeigen(kanaele: HeuteKanal[], groesse: number): WegAnzeige[] {
  const da = kanaele.filter((k) => k.wert);
  const tel = da.find((k) => k.art === "durchwahl" || k.art === "zentrale");
  const mail = da.find((k) => k.art === "mail");
  const profil = da.find((k) => k.art === "linkedin");
  return [
    { art: "telefon", name: "Telefon", symbol: <Phone size={groesse} aria-hidden="true" />, zusatz: tel?.art === "zentrale" ? zentraleName(tel.wert!) : null, wert: tel?.wert ?? null, href: tel ? telLink(tel.wert!) : null, title: tel ? `${tel.wert} anrufen` : undefined },
    { art: "mail", name: "E-Mail", symbol: <Mail size={groesse} aria-hidden="true" />, zusatz: mail?.pruefung ?? null, wert: mail?.wert ?? null, href: mail ? `mailto:${mail.wert}` : null, title: mail ? [mail.wert, mail.herkunft].filter(Boolean).join("\n") : undefined },
    { art: "linkedin", name: "LinkedIn", symbol: <Linkedin size={groesse} aria-hidden="true" />, zusatz: null, wert: profil ? "Profil öffnen" : null, href: profil?.wert ?? null, title: profil ? "LinkedIn-Profil öffnen" : undefined },
  ];
}

function Platz({ w }: { w: WegAnzeige }): JSX.Element {
  const inhalt = (
    <>
      {w.symbol}
      <span className="wege__text">
        <span className="wege__name">
          {w.name}
          {w.zusatz && <span className="wege__zusatz">{w.zusatz}</span>}
        </span>
        <span className="wege__wert">{w.wert ?? "nicht bekannt"}</span>
      </span>
    </>
  );
  return w.href ? (
    <a className="wege__platz" href={w.href} title={w.title}>
      {inhalt}
    </a>
  ) : (
    <span className="wege__platz wege__platz--leer" aria-disabled="true">
      {inhalt}
    </span>
  );
}

export function KontaktWege({
  companyId,
  person,
  kanaele,
  firma,
  vielleicht,
  untereinander,
}: {
  companyId: string;
  person: string | null;
  kanaele: HeuteKanal[];
  firma?: HeuteFirmenangaben | null;
  vielleicht?: HeuteVielleicht[];
  /** In schmalen Spalten: die Plätze untereinander. */
  untereinander?: boolean;
}): JSX.Element {
  const ueberZentrale = kanaele.some((k) => k.art === "zentrale" && k.wert);
  const firmennummer = firma?.telefon && !ueberZentrale ? firma.telefon : null;
  const nachfragen = ueberZentrale ? person : null;
  return (
    <>
      <div className={`wege${untereinander ? " wege--untereinander" : ""}`}>
        {anzeigen(kanaele, 15).map((w) => (
          <Platz key={w.art} w={w} />
        ))}
      </div>
      {(nachfragen || firmennummer || firma?.anschrift) && (
        <p className="wege__firma">
          {nachfragen && <span>nach {nachfragen} fragen</span>}
          {firmennummer && (
            <span>
              {zentraleName(firmennummer)} <a href={telLink(firmennummer)}>{firmennummer}</a>
            </span>
          )}
          {firma?.anschrift && <span title="Anschrift der Firma">{firma.anschrift}</span>}
        </p>
      )}
      {(vielleicht ?? []).length > 0 && (
        <p className="wege__firma">
          <span>
            Vielleicht dieselbe Person:{" "}
            {vielleicht!.map((v, i) => (
              <span key={v.personId ?? v.name}>
                {i > 0 && ", "}
                <Link to={personenLink(companyId, v.personId, v.name)}>{v.name}</Link>
              </span>
            ))}
          </span>
        </p>
      )}
    </>
  );
}

/** Dieselben drei Plätze als Symbole für Tabellen; was einzuordnen ist, steht darunter in Worten. */
export function KontaktWegeKurz({ kanaele }: { kanaele: HeuteKanal[] }): JSX.Element {
  const wege = anzeigen(kanaele, 15);
  const [tel, mail] = [wege[0]!, wege[1]!];
  const zusatz = [tel.zusatz, mail.zusatz && `E-Mail ${mail.zusatz}`].filter(Boolean).join(" · ");
  return (
    <span className="wege-kurz">
      <span className="wege-kurz__reihe">
        {wege.map((w) =>
          w.href ? (
            <a key={w.art} className="wege-kurz__weg" href={w.href} title={[w.name, w.zusatz].filter(Boolean).join(" · ") + `\n${w.title}`} aria-label={`${w.name}: ${w.wert}`} onClick={(e) => e.stopPropagation()}>
              {w.symbol}
            </a>
          ) : (
            <span key={w.art} className="wege-kurz__weg wege-kurz__weg--leer" title={`${w.name} nicht bekannt`} role="img" aria-label={`${w.name} nicht bekannt`}>
              {w.symbol}
            </span>
          ),
        )}
      </span>
      {zusatz && <span className="strecken-zweit">{zusatz}</span>}
    </span>
  );
}

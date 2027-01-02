// Was sich zwischen Desktop-App und Web-App unterscheidet. Alles andere in diesem Ordner ist in
// beiden Apps Zeile fuer Zeile gleich; nur diese Datei hat in der Web-App ihre eigene Fassung.

import type { ComponentProps, JSX } from "react";
import { Link, useNavigate } from "react-router-dom";
import { morgenAb } from "../../../../../shared/heute-termine";
import { angabenTeile } from "../../../../../shared/person-dauer";
import type { HeuteEintrag } from "../../../../../shared/heute-types";
import { useFirmenLogos } from "../../../lib/firmen-logos-laden";
import { logoFuerFlaeche } from "../../FirmenLogo";
import { personenLink } from "../../KontaktWege";
import { LinkedInIcon } from "../../icons";
import type { KartenEintrag } from "./ablauf";

/** Verweis innerhalb von AVA. */
export const Verweis = ({ href, ...rest }: Omit<ComponentProps<"a">, "href" | "ref"> & { href: string }): JSX.Element => <Link to={href} {...rest} />;

/** Links nach aussen: Das Hauptfenster gibt sie an Browser, Mail und Telefon weiter. */
export const AUSSEN: { target?: string; rel?: string } = {};

export const useOeffnen = (): ((ziel: string) => void) => {
  const navigate = useNavigate();
  return (ziel) => void navigate(ziel);
};

export const LinkedInZeichen = ({ size }: { size: number }): JSX.Element => <LinkedInIcon size={size} aria-hidden="true" />;

export const firmenZiel = (e: KartenEintrag): string => `/companies/${encodeURIComponent(e.companyId)}`;
export const personenZiel = (e: KartenEintrag): string => (e.person ? personenLink(e.companyId, e.person.personId, e.person.name) : firmenZiel(e));
/** Seite, auf der entschieden wird; null = geht in dieser App nicht. */
export const entscheidungsZiel = (e: KartenEintrag): string | null => e.ziel ?? null;

/** Alter, Dauer und Beteiligung, soweit belegt. */
export const angaben = (e: KartenEintrag): string[] => (e.person ? angabenTeile((e as HeuteEintrag).angaben).map((t) => t.text) : []);

export const morgen = (): string => morgenAb().toISOString();

/** Logo fuer die grosse Kartenflaeche; ein winziges Favicon taugt dafuer nicht. */
export function useKartenLogo(companyId: string | null): { src: string; breite: number; hoehe: number; zeichen: boolean; hoechstens: number | null } | null {
  const { logos } = useFirmenLogos(companyId);
  const wahl = logoFuerFlaeche(logos, { groesse: 96, breit: true });
  if (!wahl || wahl.art === "klein") return null;
  const { sha256, breite, hoehe, mime } = wahl.logo;
  return { src: `ava-logo://${sha256}`, breite, hoehe, zeichen: wahl.art === "zeichen", hoechstens: mime?.includes("svg") || !breite ? null : Math.round(breite * 1.4) };
}

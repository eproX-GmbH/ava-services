// Social-Media-Profile der Firma im Kopf der Firmenansicht: in jedem Reiter sichtbar und mit einem
// Klick offen (PM-2026-0083). Die Profile der Ansprechpartner stehen an deren Karten.
import { useMemo } from "react";
import { netzProfile } from "../../lib/firma-netz";
import { FacebookIcon, GlobeIcon, InstagramIcon, LinkedInIcon, TikTokIcon, XingIcon, XNetzIcon, YouTubeIcon } from "../icons";

const ZEICHEN: Record<string, typeof GlobeIcon> = {
  linkedin: LinkedInIcon,
  xing: XingIcon,
  facebook: FacebookIcon,
  instagram: InstagramIcon,
  youtube: YouTubeIcon,
  x: XNetzIcon,
  tiktok: TikTokIcon,
};

export function Netzprofile({ links }: { links: Array<{ platform: string; url: string }> | null | undefined }) {
  const profile = useMemo(() => netzProfile(links), [links]);
  if (profile.length === 0) return null;
  return (
    <ul className="fk-netz" aria-label="Social-Media-Profile der Firma">
      {profile.map((p) => {
        const Zeichen = ZEICHEN[p.netz] ?? GlobeIcon;
        return (
          <li key={p.netz}>
            <a className="fk-netz__link" href={p.url} target="_blank" rel="noreferrer" title={p.url}>
              <Zeichen size={14} /> {p.name}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

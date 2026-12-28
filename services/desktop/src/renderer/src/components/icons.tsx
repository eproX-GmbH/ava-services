// Inline SVG icons. Two flavours mixed in one file so route code can
// import a single module:
//
//   - Brand glyphs (LinkedIn, XING): Simple-Icons-style monochrome paths,
//     `fill="currentColor"`. Filled rather than stroked so the small 16 px
//     sizes the app uses stay legible and read as actual brand marks.
//   - UI glyphs (Globe, ExternalLink): Lucide-style line icons,
//     `stroke="currentColor"`, no fill — matches the rest of the app's
//     existing inline SVGs (chat composer, bell, etc.).
//
// We don't pull `lucide-react` or `simple-icons-react` because:
//   - The handful of icons we need fits in one file.
//   - It keeps the renderer bundle lean (no runtime icon library).
//   - Tree-shaking these libraries through Electron's CSP-friendlier
//     fetch path is fiddly when they ship as ESM with sub-imports.
//
// All icons accept a `size` prop (default 16) and inherit color from
// their parent — pair with `aria-label` on the wrapping link/button.

import type { SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "children" | "ref"> & {
  size?: number;
};

function withDefaults(p: IconProps): SVGProps<SVGSVGElement> {
  const { size = 16, ...rest } = p;
  return {
    width: size,
    height: size,
    "aria-hidden": rest["aria-label"] ? undefined : true,
    focusable: "false",
    ...rest,
  };
}

/** LinkedIn brand glyph (Simple Icons). Filled, square viewBox. */
export function LinkedInIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...withDefaults(props)}>
      <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.063 2.063 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
    </svg>
  );
}

/** XING brand glyph (Simple Icons). Filled. */
export function XingIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...withDefaults(props)}>
      <path d="M18.188 0c-.517 0-.741.325-.927.66 0 0-7.455 13.224-7.702 13.657.015.024 4.919 9.023 4.919 9.023.17.308.436.66.967.66h3.454c.211 0 .375-.078.463-.22.089-.151.089-.346-.009-.539l-4.879-8.916c-.004-.006-.004-.016 0-.022L22.139.756c.095-.193.097-.387.006-.535C22.056.078 21.894 0 21.683 0h-3.495zM3.648 4.74c-.211 0-.385.074-.473.226-.09.149-.078.339.02.531l2.34 4.05c.004.01.004.016 0 .021L1.86 16.051c-.099.188-.093.381 0 .529.085.142.239.234.45.234h3.453c.518 0 .766-.348.945-.667l3.74-6.609-2.378-4.155c-.172-.315-.434-.659-.962-.659H3.648z" />
    </svg>
  );
}

/** Facebook brand glyph (Simple Icons). Filled. */
export function FacebookIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...withDefaults(props)}>
      <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
    </svg>
  );
}

/** Instagram: Kamera als Umriss. */
export function InstagramIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <rect x="2" y="2" width="20" height="20" rx="5" />
      <circle cx="12" cy="12" r="4.2" />
      <path d="M17.5 6.5h.01" />
    </svg>
  );
}

/** YouTube brand glyph (Simple Icons). Filled. */
export function YouTubeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...withDefaults(props)}>
      <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </svg>
  );
}

/** Netzwerk X (frueher Twitter), nicht das Kreuz zum Schliessen (XIcon). */
export function XNetzIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...withDefaults(props)}>
      <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </svg>
  );
}

/** TikTok: Note. */
export function TikTokIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="M13.5 3v12.5a4 4 0 1 1-4-4" />
      <path d="M13.5 3c.3 3 2.3 5 5.5 5.3" />
    </svg>
  );
}

/** Lucide globe — used for non-branded URL fields (websiteUrl, etc.). */
export function GlobeIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...withDefaults(props)}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

/** Lucide external-link — annotates clickable URL text with a tiny chip. */
export function ExternalLinkIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...withDefaults(props)}
    >
      <path d="M15 3h6v6" />
      <path d="M10 14L21 3" />
      <path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" />
    </svg>
  );
}

/** Umschlag (Outline, 24er-Raster) — Kontaktkarte: E-Mail schreiben. */
export function MailIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <rect x="2" y="4" width="20" height="16" rx="2.5" />
      <path d="M2 6.5l10 6.5 10-6.5" />
    </svg>
  );
}

/** Telefonhoerer (Outline) — Kontaktkarte: Anrufen. */
export function PhoneIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.8 2z" />
    </svg>
  );
}

/** Auge (Outline) — Kontaktkarte: Person beobachten. */
export function EyeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/**
 * Kreuz (Outline) — Eingabe leeren.
 *
 * Bewusst gezeichnet statt als Zeichen "×": Dessen Tinte sitzt je nach
 * Schriftschnitt rund anderthalb Pixel unter der optischen Zeilenmitte, und
 * dann steht es in einem zentrierten Knopf sichtbar schief. Ein SVG ist
 * geometrisch symmetrisch und in einem Flex-Kasten exakt mittig.
 */
export function XIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

/** Zwei Blaetter (Outline) — Kopieren in die Zwischenablage. */
export function CopyIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

/** Haus (Outline) — Kontaktkarte: Anschrift. */
export function HomeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
    </svg>
  );
}

/** Punkt — Sammelzeichen fuer Felder ohne eigenes Glyph. */
export function DotIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...withDefaults(props)}>
      <circle cx="12" cy="12" r="3.5" />
    </svg>
  );
}

/** Bueroklammer (Outline) — Anhaenge eines Mail-Entwurfs. */
export function PaperclipIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

/** Winkel nach unten — Aufklappmenue. */
export function ChevronDownIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...withDefaults(props)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

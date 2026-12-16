// Rechtsformen als Filter im Radar (Umsetzungskatalog 2026-12-13, B21).
//
// Die Werte sind die des Gateways (services/db-gateway/src/lib/kontaktstrecke/felder.ts,
// RECHTSFORMEN); der Gateway leitet die Rechtsform je Kandidat aus dem Namen der zugeordneten
// Registerfirma ab. Hier steht nur, was die App braucht: die Liste fuer Werkzeug und Anzeige
// und ein nachsichtiger Abgleich der Angaben ("gmbh", "GmbH & Co KG", "gmbh und co. kg").

export const RECHTSFORMEN = [
  "GmbH",
  "UG",
  "gGmbH",
  "GmbH & Co. KG",
  "UG & Co. KG",
  "AG",
  "SE",
  "KGaA",
  "KG",
  "OHG",
  "GbR",
  "eG",
  "e.K.",
  "e.V.",
  "Stiftung",
  "PartG",
  "Ltd.",
  "sonstige",
] as const;

export type Rechtsform = (typeof RECHTSFORMEN)[number];

/** Schreibweisen angleichen: Gross/Klein, Punkte, Leerzeichen, "und"/"+" statt "&". */
export function rechtsformSchluessel(s: string): string {
  return s
    .toLowerCase()
    .replace(/\bund\b|\+/g, "&")
    .replace(/[^a-z&]/g, "");
}

const NACH_SCHLUESSEL = new Map<string, Rechtsform>(RECHTSFORMEN.map((r) => [rechtsformSchluessel(r), r]));
/** Gaengige ausgeschriebene Formen. */
const LANGFORMEN: Readonly<Record<string, Rechtsform>> = {
  gesellschaftmitbeschrnkterhaftung: "GmbH",
  aktiengesellschaft: "AG",
  kommanditgesellschaft: "KG",
  offenehandelsgesellschaft: "OHG",
  unternehmergesellschaft: "UG",
  genossenschaft: "eG",
  eingetragenerkaufmann: "e.K.",
  verein: "e.V.",
  limited: "Ltd.",
};

/** Eine Angabe des Nutzers einer Rechtsform der Liste zuordnen; null, wenn sie keine ist. */
export function rechtsformAusAngabe(angabe: string): Rechtsform | null {
  const k = rechtsformSchluessel(angabe);
  return NACH_SCHLUESSEL.get(k) ?? LANGFORMEN[k] ?? null;
}

/** Angaben in bekannte Rechtsformen und Unbekanntes trennen (ohne Dopplungen). */
export function rechtsformenAbgleich(angaben: readonly string[]): { bekannt: Rechtsform[]; unbekannt: string[] } {
  const bekannt: Rechtsform[] = [];
  const unbekannt: string[] = [];
  for (const a of angaben) {
    const r = rechtsformAusAngabe(String(a ?? ""));
    if (r) {
      if (!bekannt.includes(r)) bekannt.push(r);
    } else if (String(a ?? "").trim()) unbekannt.push(String(a).trim());
  }
  return { bekannt, unbekannt };
}

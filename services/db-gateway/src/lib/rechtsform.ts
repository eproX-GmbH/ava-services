// Rechtsform einer Firma aus ihrem Namen.
//
// Ein eigenes, leichtes Modul (kein Datenbankzugriff, keine Umgebung), damit auch das Radar
// die Rechtsform je Kandidat ausweisen kann (Umsetzungskatalog 2026-12-13, B21: "nur GmbHs
// verarbeiten"). Vorher lag die Ableitung im Feld-Lader der Kontaktstrecke und der kurze
// Vorlaeufer in web-firma.ts; beide Stellen nehmen sie jetzt von hier.
//
// Die Werte sind die der Liste RECHTSFORMEN (lib/kontaktstrecke/felder.ts).

import { RECHTSFORMEN } from "./kontaktstrecke/felder";

/** Rechtsform aus dem Namen, soweit sie im Namen steht (e. K., GbR, Einzelunternehmen …). */
export function rechtsformAusName(name: string): string | null {
  const n = name.toLowerCase();
  if (/\be\.\s?k\.|\beingetragene[rn]? kaufmann|\beingetragene kauffrau/.test(n)) return "Eingetragener Kaufmann";
  if (/\bgbr\b|gesellschaft bürgerlichen rechts/.test(n)) return "Gesellschaft bürgerlichen Rechts";
  if (/\bgmbh\b/.test(n)) return "Gesellschaft mit beschränkter Haftung";
  if (/\bug\b|haftungsbeschränkt/.test(n)) return "Unternehmergesellschaft (haftungsbeschränkt)";
  if (/\bag\b/.test(n)) return "Aktiengesellschaft";
  if (/\bkg\b/.test(n)) return "Kommanditgesellschaft";
  if (/\bohg\b/.test(n)) return "Offene Handelsgesellschaft";
  if (/\be\.\s?v\.|eingetragener verein/.test(n)) return "Eingetragener Verein";
  return null;
}

/** Langnamen aus rechtsformAusName (lib/web-firma.ts) → Kurzform des Katalogs. */
const LANG_ZU_KURZ: Readonly<Record<string, string>> = {
  "Eingetragener Kaufmann": "e.K.",
  "Gesellschaft bürgerlichen Rechts": "GbR",
  "Gesellschaft mit beschränkter Haftung": "GmbH",
  "Unternehmergesellschaft (haftungsbeschränkt)": "UG",
  Aktiengesellschaft: "AG",
  Kommanditgesellschaft: "KG",
  "Offene Handelsgesellschaft": "OHG",
  "Eingetragener Verein": "e.V.",
};

/** „… & Co. KG“ / „… & Co. OHG“ im Namen. */
export const CO_RE = /(?:&|\+|\bund\b|\bu\.)\s*(?:co|cie|comp|compagnie)\b\.?\s*(kg|kommanditgesellschaft|ohg|offene handelsgesellschaft)\b/;

/**
 * Rechtsform aus dem Registernamen, als Wert der Liste RECHTSFORMEN. Grundlage ist
 * rechtsformAusName; davor stehen die Faelle, die jene Funktion nicht trennt:
 * „GmbH & Co. KG“ (dort GmbH), „UG … & Co. KG“, „gGmbH“ (dort nichts), KGaA. Danach
 * die Formen, die sie nicht kennt (SE, eG, PartG, Stiftung, Ltd., mbH). null, wenn der
 * Name keine Rechtsform nennt.
 */
export function rechtsformAusRegisternamen(name: string | null | undefined): string | null {
  const n = (name ?? "").replace(/\s+/g, " ").trim();
  if (!n) return null;
  const k = n.toLowerCase();
  if (/\bkgaa\b|kommanditgesellschaft auf aktien/.test(k)) return "KGaA";
  const co = CO_RE.exec(k);
  if (co) {
    if (co[1]!.startsWith("o")) return "OHG";
    const davor = k.slice(0, co.index);
    if (/\bg?ug\b|unternehmergesellschaft|haftungsbeschränkt/.test(davor)) return "UG & Co. KG";
    if (/gmbh\b|\bmbh\b|gesellschaft mit beschränkter haftung/.test(davor)) return "GmbH & Co. KG";
    return "KG";
  }
  if (/\bggmbh\b|gemeinnützige (gmbh|gesellschaft mit beschränkter haftung)/.test(k)) return "gGmbH";
  if (/\bgug\b/.test(k)) return "UG";
  const lang = rechtsformAusName(n);
  if (lang && LANG_ZU_KURZ[lang]) return LANG_ZU_KURZ[lang]!;
  if (/\bmbh\b|gesellschaft mit beschränkter haftung/.test(k)) return "GmbH";
  if (/\be\.\s?k(fm|fr)\b|eingetragene[rn]? kauf(mann|frau)/.test(k)) return "e.K.";
  if (/\begbr\b/.test(k)) return "GbR";
  // „SE“ nur als eigenes Wort hinter dem Namen; am Anfang sind es Initialen („SE Handel“).
  if (/[\s,]SE(?:$|[\s,])/.test(n) || /societas europaea|europäische (aktien)?gesellschaft/.test(k)) return "SE";
  if (/(?:^|[\s,])e\.?\s?G\.?(?:$|[\s,])/.test(n) || /eingetragene genossenschaft/.test(k)) return "eG";
  if (/\bpartg\b|partnerschaft/.test(k)) return "PartG";
  if (/stiftung\b/.test(k)) return "Stiftung";
  if (/\bltd\b|\blimited\b/.test(k)) return "Ltd.";
  if (/\bvvag\b|versicherungsverein|\bewiv\b|\ba\.?ö\.?r\b|anstalt des öffentlichen rechts|körperschaft des öffentlichen rechts/.test(k)) return "sonstige";
  return null;
}

/** Angabe „GmbH,AG“ aus einer Abfrage; Unbekanntes faellt weg. */
export function rechtsformenAusAngabe(angabe: string | undefined): string[] {
  return (angabe ?? "").split(",").map((x) => x.trim()).filter((x) => RECHTSFORMEN.includes(x));
}

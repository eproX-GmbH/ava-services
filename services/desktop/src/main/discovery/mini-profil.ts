// Mini-Profil des Radars: Schema mit Vorverarbeitung (Befund Patrick, Dezember 2026).
//
// Das Modell liefert das Profil als JSON. Bisher verwarf ein einziger Formfehler das ganze
// Profil (kein Mini-Profil, kein Score): in drei Tagen 58 Mal, z. B. "branche must be at least
// 2 characters" (29-mal), "kurzbeschreibung must be at least 20 characters", "keywords field
// must have less than or equal to 12 items", "leistungen … 10 items", "mitarbeiterLeistungen …
// 20 items", "[6] must be at most 80 characters", "systeme[9] must be at least 2 characters".
//
// Jetzt wird vor der Pruefung aufgeraeumt, die Pruefung selbst bleibt:
//   * Listen: Eintraege zu Text, leere und zu kurze entfernen, zu lange kuerzen, Doppelte weg,
//     auf die Hoechstzahl kuerzen (auch "a, b, c" als Text wird zur Liste);
//   * Texte: null/Zahl zu Text, zu lange kuerzen (an einer Wortgrenze, mit "…");
//   * branche: leer oder zu kurz → null (statt Ablehnung);
//   * kurzbeschreibung: zu kurz → aus Branche und Leistungen ergaenzt; die Mindestlaenge gilt
//     nicht mehr fuer sich, sondern als Teil der Inhaltsregel unten;
//   * verworfen wird nur ein Profil ohne Inhalt (keine Beschreibung, keine Branche, keine
//     Leistungen, keine Stichworte) oder eine Antwort, die kein Objekt ist.
// Eigene Datei ohne Electron, damit sich das Schema ohne App pruefen laesst
// (scripts/test-mini-profil.mjs).

import * as yup from "yup";

export const MINI_PROFIL_GRENZEN = {
  branche: { min: 2, max: 120 },
  kurzbeschreibung: { min: 20, max: 500 },
  zielkunden: 300,
  region: 160,
  groessenIndiz: 200,
  ort: 120,
  firmenname: 160,
  plz: 10,
  leistungen: { eintraege: 10, min: 2, max: 120 },
  keywords: { eintraege: 12, min: 2, max: 60 },
  systeme: { eintraege: 12, min: 2, max: 60 },
  mitarbeiterLeistungen: { eintraege: 20, min: 2, max: 80 },
} as const;

type ListenGrenze = { eintraege: number; min: number; max: number };

function alsText(v: unknown): string {
  if (typeof v === "string") return v.replace(/\s+/g, " ").trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

/** Auf `max` Zeichen kuerzen, moeglichst an einer Wortgrenze, mit "…" am Ende. */
export function kuerzen(s: string, max: number): string {
  if (s.length <= max) return s;
  let schnitt = s.slice(0, Math.max(1, max - 1));
  // Mitten im Wort abgeschnitten: bis zur letzten Wortgrenze zuruecknehmen (nicht zu weit).
  const leer = schnitt.lastIndexOf(" ");
  if (s[schnitt.length] !== " " && leer >= Math.floor(max * 0.6)) schnitt = schnitt.slice(0, leer);
  return `${schnitt.replace(/[\s,;:.\-–]+$/, "")}…`.slice(0, max);
}

/** Liste bereinigen: Text je Eintrag, zu kurze und Doppelte weg, zu lange gekuerzt, Hoechstzahl. */
export function listeBereinigen(v: unknown, g: ListenGrenze): string[] {
  const roh = Array.isArray(v) ? v : typeof v === "string" && v.trim() ? v.split(/[;,\n]/) : [];
  const gesehen = new Set<string>();
  const out: string[] = [];
  for (const e of roh) {
    const t = alsText(e);
    if (t.length < g.min) continue;
    const k = kuerzen(t, g.max);
    const schluessel = k.toLowerCase();
    if (gesehen.has(schluessel)) continue;
    gesehen.add(schluessel);
    out.push(k);
    if (out.length >= g.eintraege) break;
  }
  return out;
}

/** Postleitzahl: vier- oder fuenfstellige Zahl aus dem Text, sonst der kurze Text, sonst leer. */
function plzAus(v: unknown): string {
  const t = alsText(v);
  const m = /\b\d{4,5}\b/.exec(t);
  if (m) return m[0];
  return t.length <= MINI_PROFIL_GRENZEN.plz ? t : "";
}

function wahrheitswert(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return !/^(false|nein|no|0)$/i.test(v.trim());
  if (typeof v === "number") return v !== 0;
  return true;
}

/** Rohantwort des Modells in die Form bringen, die das Schema prueft. Kein Objekt bleibt unveraendert. */
export function miniProfilVorbereiten(roh: unknown): unknown {
  if (!roh || typeof roh !== "object" || Array.isArray(roh)) return roh;
  const r = roh as Record<string, unknown>;
  const G = MINI_PROFIL_GRENZEN;
  const brancheText = alsText(r.branche);
  const branche = brancheText.length >= G.branche.min ? kuerzen(brancheText, G.branche.max) : null;
  const leistungen = listeBereinigen(r.leistungen, G.leistungen);
  let kurzbeschreibung = alsText(r.kurzbeschreibung);
  if (kurzbeschreibung.length < G.kurzbeschreibung.min) {
    // Zu knapp: mit Branche und Leistungen ergaenzen, damit Embedding und Urteil etwas haben.
    const teile = [kurzbeschreibung.replace(/[.\s]+$/, ""), branche && !kurzbeschreibung.toLowerCase().includes(branche.toLowerCase()) ? `Branche: ${branche}` : "", leistungen.length > 0 ? `Leistungen: ${leistungen.slice(0, 4).join(", ")}` : ""].filter(Boolean);
    const ergaenzt = teile.join(". ");
    if (ergaenzt.length > kurzbeschreibung.length) kurzbeschreibung = `${ergaenzt}.`;
  }
  return {
    branche,
    kurzbeschreibung: kuerzen(kurzbeschreibung, G.kurzbeschreibung.max),
    leistungen,
    zielkunden: kuerzen(alsText(r.zielkunden), G.zielkunden),
    region: kuerzen(alsText(r.region), G.region),
    groessenIndiz: kuerzen(alsText(r.groessenIndiz), G.groessenIndiz),
    keywords: listeBereinigen(r.keywords, G.keywords),
    systeme: listeBereinigen(r.systeme, G.systeme),
    ort: kuerzen(alsText(r.ort), G.ort),
    plz: plzAus(r.plz),
    firmenname: kuerzen(alsText(r.firmenname), G.firmenname),
    mitarbeiterLeistungen: listeBereinigen(r.mitarbeiterLeistungen, G.mitarbeiterLeistungen),
    websitePasst: r.websitePasst === undefined || r.websitePasst === null ? true : wahrheitswert(r.websitePasst),
  };
}

const G = MINI_PROFIL_GRENZEN;
const liste = (g: ListenGrenze) => yup.array().of(yup.string().min(g.min).max(g.max).required()).max(g.eintraege).default([]);

export const miniProfilSchema = yup
  .object({
    branche: yup.string().min(G.branche.min).max(G.branche.max).nullable().default(null),
    kurzbeschreibung: yup.string().max(G.kurzbeschreibung.max).default(""),
    // PM-2026-0046: eine leere Liste verwarf das ganze Profil (Berater, Freiberufler,
    // knappe Startseiten); Branche und Kurzbeschreibung tragen das Profil auch allein.
    leistungen: liste(G.leistungen),
    zielkunden: yup.string().max(G.zielkunden).default(""),
    region: yup.string().max(G.region).default(""),
    groessenIndiz: yup.string().max(G.groessenIndiz).default(""),
    keywords: liste(G.keywords),
    /** T4 — eingesetzte Systeme/Dienstleister, ausschliesslich aus dem
     *  Datenschutz-Abschnitt (CRM, Hosting, Marketing-Tools ...). */
    systeme: liste(G.systeme),
    /** 2026-10-22 — Sitz laut Impressum/Kontakt: Kandidaten aus dem Personen-Radar kommen
     *  ohne Ort an und waren dadurch nicht importierbar (Befund Patrick). */
    ort: yup.string().max(G.ort).default(""),
    plz: yup.string().max(G.plz).default(""),
    /** B33 (2026-12-26): voller Name laut Impressum. Treffer aus Google und Karten heissen „DENIOS“;
     *  die Rechtsform („DENIOS SE“) steht nur dort, und das Gateway leitet sie daraus ab. */
    firmenname: yup.string().max(G.firmenname).default(""),
    /** docs/PLAN_STELLEN_SIGNALE.md — Leistungen fuer Beschaeftigte laut Karriereseite, woertlich
     *  (nicht zu verwechseln mit `leistungen` = Angebot der Firma). */
    mitarbeiterLeistungen: liste(G.mitarbeiterLeistungen),
    /** PM-2026-0012 — gehoert die Website erkennbar zu dieser Firma? false = andere Firma,
     *  Plattform, Verzeichnis oder Domain-Parkplatz: dann kein Profil (falsche Zuordnung). */
    websitePasst: yup.boolean().default(true),
  })
  .transform((wert, original) => miniProfilVorbereiten(original ?? wert))
  .test("inhalt", "Mini-Profil ohne Inhalt (keine Beschreibung, Branche, Leistungen oder Stichworte)", (p) =>
    Boolean(p && ((p.kurzbeschreibung ?? "").length >= G.kurzbeschreibung.min || p.branche || (p.leistungen ?? []).length > 0 || (p.keywords ?? []).length > 0)),
  );

export type MiniProfile = yup.InferType<typeof miniProfilSchema>;

/** Rohantwort pruefen; wirft nur bei echter Unbrauchbarkeit (yup.ValidationError). */
export function miniProfilPruefen(roh: unknown): MiniProfile {
  return miniProfilSchema.validateSync(roh, { abortEarly: true });
}

// Wisch-Ansicht der Heute-Liste: reine Logik ohne React und ohne Plattform.
// Der Ordner `heute-karten` ist in der Desktop-App und in der Web-App (ava-app,
// src/components/chat/heute-karten) derselbe. Aenderungen immer an beiden Stellen.

export type Richtung = "rechts" | "links" | "hoch";

/** Ab diesem Weg (px) gilt eine Karte als gewischt; schneller Wisch genuegt schon kuerzer. */
const WEG = 95;
const WEG_SCHNELL = 30;
const TEMPO = 0.55;
/** Darunter war es ein Tippen. */
const TIPP = 7;

/** Was ein Loslassen bedeutet; auf der umgedrehten Karte gibt es kein „hoch“ (dort wird gerollt). */
export function wertung(z: { dx: number; dy: number; ms: number; um: boolean }): Richtung | "tipp" | "zurueck" {
  const { dx, dy, um } = z;
  if (Math.hypot(dx, dy) < TIPP) return "tipp";
  if (!um && dy < -WEG && -dy > Math.abs(dx)) return "hoch";
  if (Math.abs(dx) > WEG || (Math.abs(dx) > WEG_SCHNELL && Math.abs(dx) / Math.max(1, z.ms) > TEMPO)) return dx > 0 ? "rechts" : "links";
  return "zurueck";
}

/** Wie deutlich der Stempel einer Richtung beim Ziehen erscheint (0 bis 1). */
export function stempelStaerke(dx: number, dy: number): Record<Richtung, number> {
  const hoch = dy < -30 && -dy > Math.abs(dx);
  const grenze = (v: number): number => Math.max(0, Math.min(1, v));
  return { rechts: hoch ? 0 : grenze((dx - 20) / 80), links: hoch ? 0 : grenze((-dx - 20) / 80), hoch: hoch ? grenze((-dy - 30) / 70) : 0 };
}

export type SchrittArt = "erreicht" | "termin" | "nicht_erreicht" | "erledigt" | "passt_nicht" | "spaeter";

export interface KartenTag {
  schritte: Array<{ id: string; art: SchrittArt; anzahl: number }>;
  zurueck: { schritt: string; id: string; name: string } | null;
  serie: number;
}

export interface KartenKanal {
  art: "durchwahl" | "zentrale" | "mail" | "linkedin" | "keiner";
  wert: string | null;
  pruefung?: string | null;
}

/** Was die Karten von einem Eintrag brauchen; die Typen beider Apps passen hinein. */
export interface KartenEintrag {
  id: string;
  art: string;
  ziel?: string;
  anzahl?: number;
  companyId: string;
  companyName: string;
  person: { personId: string | null; name: string; rolle: string | null } | null;
  kanal: KartenKanal;
  weitereKanaele: KartenKanal[];
  firma?: { telefon: string | null; anschrift: string | null; website?: string | null } | null;
  vielleicht?: Array<{ personId: string | null; name: string }>;
  grund: string;
  einordnung: string;
  signalArt?: string;
  signalAm: string;
  quellen: Array<{ url: string; titel: string }>;
}

export type Grund = "person" | "anlass" | "kontakt" | "firma";
export type Rueckmeldung = { art: "erledigt"; ergebnis?: "erreicht" | "nicht_erreicht" | "termin" } | { art: "spaeter"; bis: string } | { art: "passt_nicht"; grund?: Grund };

/**
 * Den Schritt sofort zaehlen, bevor AVA antwortet, damit Zaehler und Balken nicht springen. Ein
 * nachgereichter Grund ersetzt den Schritt ohne Grund. Zuruecknehmen geht erst mit der Antwort.
 */
export function mitSchritt(tag: KartenTag, id: string, r: Rueckmeldung): KartenTag {
  const art: SchrittArt = r.art === "erledigt" ? (r.ergebnis ?? "erledigt") : r.art;
  const letzter = tag.schritte.at(-1);
  if (r.art === "passt_nicht" && r.grund && letzter?.id === id && letzter.art === "passt_nicht") return { ...tag, zurueck: null };
  return { ...tag, schritte: [...tag.schritte, { id, art, anzahl: 1 }], zurueck: null };
}

/** Zahlen fuer die Abschlusskarte. */
export function bilanz(tag: KartenTag): { erledigt: number; termine: number; wieder: number; weg: number; bearbeitet: number } {
  const n = (...arten: SchrittArt[]): number => tag.schritte.reduce((s, x) => s + (arten.includes(x.art) ? x.anzahl : 0), 0);
  return { erledigt: n("erreicht", "termin", "erledigt"), termine: n("termin"), wieder: n("spaeter", "nicht_erreicht"), weg: n("passt_nicht"), bearbeitet: n("erreicht", "termin", "erledigt", "nicht_erreicht", "passt_nicht") };
}

/** Farbe eines Abschnitts im Fortschrittsbalken. */
export const balkenArt = (a: SchrittArt): "termin" | "gut" | "spaeter" | "weg" => (a === "termin" ? "termin" : a === "passt_nicht" ? "weg" : a === "spaeter" || a === "nicht_erreicht" ? "spaeter" : "gut");

/** Abschnitte des Balkens: bis 14 Karten einer je Karte, darueber nach Art zusammengefasst. */
export function balken(tag: KartenTag, offen: number): Array<{ art: string; breite: number }> {
  const fertig = tag.schritte.flatMap((s) => Array.from({ length: Math.min(s.anzahl, 200) }, () => balkenArt(s.art) as string));
  if (fertig.length + offen <= 14) return [...fertig.map((art) => ({ art, breite: 1 })), ...Array.from({ length: offen }, (_, i) => ({ art: i === 0 ? "jetzt" : "offen", breite: 1 }))];
  const je = ["termin", "gut", "spaeter", "weg"].map((art) => ({ art, breite: fertig.filter((x) => x === art).length })).filter((x) => x.breite > 0);
  return offen > 0 ? [...je, { art: "offen", breite: offen }] : je;
}

/** „74321 Musterstadt“ am Ende einer Anschrift → „Musterstadt“. */
export function ortAus(anschrift: string | null | undefined): string | null {
  const m = /\b\d{4,5}\s+([^,\d][^,]*?)(?:,\s*[^,]*)?$/.exec((anschrift ?? "").trim());
  return m?.[1]?.trim() || null;
}

/** „www.muster.de“ statt der ganzen Adresse. */
export function hostAus(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Nur echte Webadressen werden zu Links nach aussen. */
export const istWeb = (url: string | null | undefined): url is string => /^https?:\/\//i.test(url ?? "");

/** Bei kleinen Firmen ist die Firmennummer oft ein Handy; „Zentrale“ waere dann falsch. */
export const zentraleName = (nummer: string): string => (/^(\+49|0049|0)\s?1[5-7]/.test(nummer) ? "Firmennummer" : "Zentrale");
export const telLink = (nummer: string): string => `tel:${nummer.replace(/[^\d+]/g, "")}`;

/** Alle Wege eines Anrufs, so wie Karte und Kontakt-Ansicht sie brauchen. */
export function wege(e: KartenEintrag): {
  nummer: string | null;
  zentrale: boolean;
  /** Firmennummer, wenn zusaetzlich eine Durchwahl bekannt ist. */
  firmennummer: string | null;
  mail: string | null;
  mailPruefung: string | null;
  linkedin: string | null;
  website: string | null;
} {
  const da = [e.kanal, ...e.weitereKanaele].filter((k) => k.wert);
  const tel = da.find((k) => k.art === "durchwahl") ?? da.find((k) => k.art === "zentrale");
  const mail = da.find((k) => k.art === "mail");
  const profil = da.find((k) => k.art === "linkedin");
  return {
    nummer: tel?.wert ?? null,
    zentrale: tel?.art === "zentrale",
    firmennummer: tel?.art === "durchwahl" && e.firma?.telefon && e.firma.telefon !== tel.wert ? e.firma.telefon : null,
    mail: mail?.wert ?? null,
    mailPruefung: mail?.pruefung ?? null,
    linkedin: istWeb(profil?.wert) ? profil!.wert! : null,
    website: istWeb(e.firma?.website) ? e.firma!.website! : null,
  };
}

const MARKEN: Record<string, string> = {
  "profile-change": "Änderung bei der Firma",
  "contact-change": "Wechsel bei Kontakten",
  "customer-change": "Kunden und Referenzen",
  "job-posting": "Neue Stellen",
  "fokus-thema": "Fokus-Thema",
  publication: "Neue Veröffentlichung",
  "linkedin-signal": "LinkedIn",
  vorgemerkt: "Vorgemerkt",
};
const ENTSCHEIDUNGEN: Record<string, string> = { freigabe: "Freigabe", lead: "LinkedIn-Leads", radar: "Radar" };

/** Das Schildchen oben links auf der Karte. */
export const marke = (e: KartenEintrag): string => (e.art === "anruf" ? (MARKEN[e.signalArt ?? ""] ?? "Anruf") : (ENTSCHEIDUNGEN[e.art] ?? "Entscheidung"));

/** Beschriftung des Knopfes zur Seite, auf der entschieden wird. */
export const zielName = (e: KartenEintrag): string => (e.ziel?.startsWith("/strecken") ? "Zur Kontaktstrecke" : e.art === "freigabe" ? "Zur Freigabe" : e.art === "lead" ? "Zu den Leads" : e.art === "radar" ? "Zum Radar" : "Ansehen");

/** Anfangsbuchstaben fuer Karten ohne Logo: „Nordwerk Anlagenbau GmbH“ → „NA“. */
export function buchstaben(name: string): string {
  const w = name.split(/[\s-]+/).filter((x) => /^[\p{L}\d]/u.test(x) && !/^(gmbh|ag|kg|ohg|se|ug|mbh|co|gbr|ek|und|the)\.?$/i.test(x));
  return ((w[0]?.[0] ?? "") + (w[1]?.[0] ?? w[0]?.[1] ?? "")).toUpperCase() || "?";
}

/**
 * Reihenfolge des Stapels: Was oben liegt, bleibt oben; Neues kommt dahinter, damit niemandem die
 * Karte unter dem Finger wechselt. Eine zurueckgeholte Karte liegt ganz oben.
 */
export function stapelfolge(alt: string[] | null, ids: string[], oben: string | null): string[] {
  const soll = alt === null ? ids : [...alt.filter((id) => ids.includes(id)), ...ids.filter((id) => !alt.includes(id))];
  return oben !== null && ids.includes(oben) ? [oben, ...soll.filter((id) => id !== oben)] : soll;
}

/** Ruhige Farbverlaeufe fuer Karten ohne Logo; dieselbe Firma bekommt immer denselben. */
const VERLAEUFE = ["#005d51, #00a08c", "#155e75, #0891b2", "#1e3a5f, #0e7490", "#14532d, #059669", "#3b3a6b, #4f6bb0", "#0f3d4c, #0f766e"];
export function verlauf(e: KartenEintrag): string {
  if (e.art === "freigabe") return "#92400e, #d97706";
  if (e.art !== "anruf") return e.art === "lead" ? "#155e75, #0891b2" : "#0f3d4c, #0f766e";
  let h = 0;
  for (const z of e.companyId) h = (h * 31 + z.charCodeAt(0)) >>> 0;
  return VERLAEUFE[h % VERLAEUFE.length]!;
}

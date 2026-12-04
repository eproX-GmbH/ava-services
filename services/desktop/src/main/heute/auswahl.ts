// Heute-Liste: reine Auswahl-Logik ohne Ein- und Ausgabe (docs/PLAN_DASHBOARD.md §3.2).
// Aus Meldung, Kontakten und Relevanz wird: wer, auf welchem Weg, mit welchem Rang.
// Bewusst eine feste Rechnung statt eines Modellaufrufs: Die Liste muss sofort
// laden, nichts kosten und sich erklaeren lassen.

import type { Alert, AlertKind } from "../../shared/types";
import { HEUTE_TAGE, type AlertBezug, type HeuteAblehnGrund, type HeuteErgebnis, type HeuteKanal, type HeutePerson, type HeuteZustand } from "../../shared/heute-types";

/** Meldungsarten, aus denen ein Anruf folgen kann. */
export const ANRUF_ARTEN: ReadonlySet<AlertKind> = new Set<AlertKind>([
  "profile-change",
  "contact-change",
  "customer-change",
  "job-posting",
  "fokus-thema",
  "publication",
  "linkedin-signal",
]);

/** Kontakte einer Firma in der kompakten Form (main/agent/tools/kontakte-kompakt.ts). */
export interface KontakteFuerHeute {
  firmenkontakt: Record<string, string[]>;
  personen: Array<Record<string, string | string[]>>;
}

/** Was der Dienst je Anlass speichert; die Oberflaeche bekommt daraus HeuteEintrag. */
export interface GespeicherterEintrag {
  id: string;
  sourceRef: string;
  alertId: string;
  companyId: string;
  companyName: string;
  signalArt: AlertKind;
  signalAm: string;
  grund: string;
  einordnung: string;
  quellen: Array<{ url: string; titel: string }>;
  /** Staerke des Anlasses (Art und Dringlichkeit), 0 bis rund 1,15. */
  staerke: number;
  /** Erst nach der Anreicherung (Kontakte, Relevanz) erscheint ein Eintrag. */
  bereit: boolean;
  angereichertAt: string | null;
  person: HeutePerson | null;
  kanal: HeuteKanal;
  weitereKanaele: HeuteKanal[];
  /** RelevanzWert.rang der Firma (1 bis 10), null = unbekannt. */
  relevanz: number | null;
  zustand: HeuteZustand;
  faelligAb: string | null;
  ablehnGrund: HeuteAblehnGrund | null;
  /** Wie der Anruf ausging (H5); „nicht erreicht“ zaehlt die Versuche hoch. */
  ergebnis?: HeuteErgebnis | null;
  versuche?: number;
  /**
   * Reiner Abgang (die Person hat die Firma verlassen) und niemand sonst, den man anrufen
   * koennte: kein Anruf. Die Meldung bleibt unter Meldungen stehen. undefined = noch nicht
   * beurteilt (Eintraege aus aelteren Versionen).
   */
  ohneZiel?: boolean;
  erstelltAt: string;
  geaendertAt: string;
}

const TAG_MS = 86_400_000;

const klein = (s: string): string =>
  s
    .toLowerCase()
    .replace(/\b(dr|prof|dipl|ing|mba|msc|bsc)\b\.?/g, " ")
    .replace(/[^a-zäöüß\- ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Nummern vergleichbar machen: nur Ziffern, fuehrende Laenderkennung egal. */
const ziffern = (n: string): string => n.replace(/\D/g, "").replace(/^(00)?49/, "0");

const LEITUNG_GF = /geschäftsführ|geschaeftsfuehr|inhaber|vorstand|\bceo\b|managing director|geschäftsleitung|gesellschafter/i;
const LEITUNG = /leiter|leitung|head of|director|prokurist|\bc[a-z]o\b|chief/i;
const KEIN_ANSPRECHPARTNER = /auszubild|azubi|praktik|werkstudent|trainee|student/i;

/**
 * Staerke eines Anlasses. Die Rangfolge folgt der Erstansprache (Personalwechsel
 * vor Neuigkeit vor Stellen vor Finanzen); Stammdaten-Korrekturen und geaenderte
 * Zentralnummern sind kein Grund fuer einen Anruf.
 */
export function staerke(a: Pick<Alert, "kind" | "severity" | "headline" | "rationale" | "sourceRef">, bezug?: AlertBezug | null): number {
  const text = `${a.headline} ${a.rationale}`;
  let art: number;
  switch (a.kind) {
    case "profile-change":
      art = /geschäftsführ|geschaeftsfuehr|vorstand|c-level|prokur/i.test(text) ? 1 : 0.3;
      break;
    case "contact-change":
      if (/(telefonnummer|e-mail-adresse)[^.]{0,40}geändert/i.test(text)) art = 0;
      else if (a.sourceRef.startsWith("new-contacts:")) art = 0.6;
      else art = bezug?.personen.some((p) => p.richtung !== "weg") ? 0.85 : 0.75;
      break;
    case "fokus-thema":
      art = 0.65;
      break;
    case "customer-change":
      art = 0.6;
      break;
    case "job-posting":
    case "linkedin-signal":
      art = 0.55;
      break;
    case "publication":
      art = 0.5;
      break;
    default:
      art = 0;
  }
  const dringlich = a.severity === "urgent" ? 1.15 : a.severity === "info" ? 0.8 : 1;
  return art * dringlich;
}

/** Frische: am ersten Tag voll, faellt bis zum Verfall auf ein knappes Drittel. */
export function frische(alterTage: number): number {
  if (alterTage < 0) return 1;
  if (alterTage > HEUTE_TAGE) return 0;
  return Math.max(0.3, 1 - 0.05 * alterTage);
}

const ERREICHBAR: Record<HeuteKanal["art"], number> = { durchwahl: 1, zentrale: 0.9, mail: 0.7, linkedin: 0.6, keiner: 0.45 };

/** Ab wann ein Eintrag zaehlt: der Tag des Signals, bei „Spaeter“ der gewaehlte Tag. */
export function wirksamAb(e: Pick<GespeicherterEintrag, "signalAm" | "zustand" | "faelligAb">): number {
  return e.zustand === "spaeter" && e.faelligAb ? Date.parse(e.faelligAb) : Date.parse(e.signalAm);
}

export function rang(e: GespeicherterEintrag, jetzt: number): number {
  const alter = (jetzt - wirksamAb(e)) / TAG_MS;
  const rel = e.relevanz == null ? 1 : 0.7 + 0.06 * Math.min(10, Math.max(1, e.relevanz));
  return Math.round(100 * e.staerke * frische(alter) * rel * ERREICHBAR[e.kanal.art] * 10) / 10;
}

/** Unterhalb dieser Schwelle ist ein Anlass zu schwach; die Liste wird nie aufgefuellt. */
export const MINDEST_RANG = 20;

// ---- Person und Weg ---------------------------------------------------------

/** Nummern, die als Zentrale gelten: die ersten beiden der Firma und jede, die drei Personen teilen. */
function zentralNummern(k: KontakteFuerHeute): Set<string> {
  const zentral = new Set<string>((k.firmenkontakt["telefon"] ?? []).slice(0, 2).map(ziffern));
  const zaehler = new Map<string, number>();
  for (const p of k.personen) {
    for (const feld of ["telefon", "mobil"]) {
      const n = typeof p[feld] === "string" ? ziffern(p[feld] as string) : "";
      if (n) zaehler.set(n, (zaehler.get(n) ?? 0) + 1);
    }
  }
  for (const [n, anzahl] of zaehler) if (anzahl >= 3) zentral.add(n);
  return zentral;
}

const text = (p: Record<string, string | string[]>, feld: string): string | null => (typeof p[feld] === "string" && (p[feld] as string).trim() ? (p[feld] as string).trim() : null);

function nameTrifft(kontaktName: string, gesucht: string): boolean {
  const a = klein(kontaktName);
  const b = klein(gesucht);
  if (!a || !b) return false;
  if (a === b) return true;
  // Vor- und Nachname muessen beide vorkommen (zweite Vornamen und Titel stoeren nicht).
  const ta = a.split(" ");
  const tb = b.split(" ");
  const [kurz, lang] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return kurz.length >= 2 && kurz[0] === lang[0] && kurz[kurz.length - 1] === lang[lang.length - 1];
}

/** Personenbezug aus dem Text aelterer Meldungen, die noch keinen `bezug` tragen. */
export function bezugAusText(alertText: string, k: KontakteFuerHeute): AlertBezug {
  const personen: AlertBezug["personen"] = [];
  const roh = alertText;
  for (const p of k.personen) {
    const name = text(p, "name");
    if (!name || name.split(/\s+/).length < 2) continue;
    const i = roh.toLowerCase().indexOf(name.toLowerCase());
    if (i < 0) continue;
    const danach = roh.slice(i + name.length, i + name.length + 60);
    const davor = roh.slice(Math.max(0, i - 40), i);
    const weg = /^[^.;]{0,45}(wechselt von|ausgeschieden|verlässt|verlassen|nicht mehr|hat den arbeitgeber)/i.test(danach) || /(bisherige[rn]?|ehemalige[rn]?|frühere[rn]?)\s[^.;]{0,30}$/i.test(davor);
    personen.push({ name, rolle: text(p, "rolle"), richtung: weg ? "weg" : "wechsel" });
  }
  return { personen };
}

/** Nennt der Anlass nur Personen, die gegangen sind? Dann gibt es an dieser Firma zunaechst niemanden, den er betrifft. */
export const nurAbgang = (bezug: AlertBezug | null): boolean => !!bezug && bezug.personen.length > 0 && bezug.personen.every((p) => p.richtung === "weg");

export interface PersonUndWeg {
  person: HeutePerson | null;
  kanal: HeuteKanal;
  weitereKanaele: HeuteKanal[];
}

/**
 * Wen anrufen und wie. Reihenfolge der Person: die im Signal genannte (sofern
 * sie nicht gegangen ist), sonst die Geschaeftsfuehrung, sonst niemand
 * Bestimmtes. Reihenfolge des Wegs: eigene Durchwahl, Zentrale, Mail, LinkedIn.
 */
export function personUndWeg(bezug: AlertBezug | null, k: KontakteFuerHeute, ausgeschlossen: ReadonlySet<string> = new Set()): PersonUndWeg {
  const zentral = zentralNummern(k);
  const gegangen = (bezug?.personen ?? []).filter((p) => p.richtung === "weg").map((p) => p.name);
  // Bei kleinen Firmen ist die Firmennummer oft das Handy einer Person. Ist genau diese
  // Person gegangen, fuehrt die Nummer zu ihr und nicht mehr in die Firma (Befund Joyce
  // 2026-12-04, KP2): solche Nummern gelten nicht als Zentrale.
  const nummernGegangener = new Set(
    k.personen
      .filter((p) => text(p, "name") && gegangen.some((g) => nameTrifft(text(p, "name")!, g)))
      .flatMap((p) => ["telefon", "mobil"].map((feld) => text(p, feld)))
      .filter((n): n is string => n !== null)
      .map(ziffern),
  );
  const zentrale = (k.firmenkontakt["telefon"] ?? []).find((n) => !nummernGegangener.has(ziffern(n))) ?? null;
  const darf = (name: string): boolean => !ausgeschlossen.has(klein(name)) && !gegangen.some((g) => nameTrifft(name, g));

  const eigeneNummer = (p: Record<string, string | string[]>): string | null => {
    for (const feld of ["telefon", "mobil"]) {
      const n = text(p, feld);
      if (n && !zentral.has(ziffern(n))) return n;
    }
    return null;
  };
  const weg = (p: Record<string, string | string[]> | null): { kanal: HeuteKanal; weitere: HeuteKanal[] } => {
    const mail = p && text(p, "email") && text(p, "emailStatus") !== "ungeprüft" ? text(p, "email") : null;
    const linkedin = p ? text(p, "linkedin") : null;
    const durchwahl = p ? eigeneNummer(p) : null;
    const wege: HeuteKanal[] = [];
    if (durchwahl) wege.push({ art: "durchwahl", wert: durchwahl });
    else if (zentrale) wege.push({ art: "zentrale", wert: zentrale });
    if (mail) wege.push({ art: "mail", wert: mail });
    if (linkedin) wege.push({ art: "linkedin", wert: linkedin });
    const [erster, ...rest] = wege;
    return { kanal: erster ?? { art: "keiner", wert: null }, weitere: rest };
  };
  const alsPerson = (p: Record<string, string | string[]>): HeutePerson => ({ personId: text(p, "personId"), name: text(p, "name") ?? "", rolle: text(p, "rolle") });

  // 1. Die Person aus dem Signal, sofern sie bleibt oder neu ist.
  for (const b of (bezug?.personen ?? []).filter((p) => p.richtung !== "weg")) {
    if (!darf(b.name)) continue;
    const kontakt = k.personen.find((p) => text(p, "name") && nameTrifft(text(p, "name")!, b.name)) ?? null;
    const w = weg(kontakt);
    return { person: kontakt ? { ...alsPerson(kontakt), rolle: text(kontakt, "rolle") ?? b.rolle ?? null } : { personId: null, name: b.name, rolle: b.rolle ?? null }, kanal: w.kanal, weitereKanaele: w.weitere };
  }

  // 2. Sonst die Leitung: Geschaeftsfuehrung zuerst, mit eigener Durchwahl bevorzugt.
  const kandidaten = k.personen
    .filter((p) => text(p, "name") && darf(text(p, "name")!))
    .filter((p) => !KEIN_ANSPRECHPARTNER.test(`${text(p, "rolle") ?? ""} ${text(p, "abteilung") ?? ""}`))
    .map((p) => {
      const rolle = `${text(p, "rolle") ?? ""} ${text(p, "abteilung") ?? ""}`;
      const stufe = LEITUNG_GF.test(rolle) ? 2 : LEITUNG.test(rolle) ? 1 : 0;
      return { p, stufe, punkte: stufe * 10 + (eigeneNummer(p) ? 3 : 0) + (text(p, "email") ? 1 : 0) };
    })
    .filter((x) => x.stufe > 0)
    .sort((a, b) => b.punkte - a.punkte);
  const beste = kandidaten[0]?.p ?? null;
  const w = weg(beste);
  return { person: beste ? alsPerson(beste) : null, kanal: w.kanal, weitereKanaele: w.weitere };
}

// ---- Auswahl ----------------------------------------------------------------

/** Schluessel fuer „diese Person passt nicht“ je Firma. */
export const personSchluessel = (name: string): string => klein(name);

/**
 * Welche Anrufe jetzt dran sind: offen oder faellig, bereit, frisch genug,
 * stark genug, hoechstens einer je Firma. Nach Rang, ohne Obergrenze.
 * `gesperrt` sind Firmen mit Statuswarnung oder abgelehnter Firma.
 */
export function waehle(
  alle: GespeicherterEintrag[],
  jetzt: number,
  gesperrt: ReadonlySet<string> = new Set(),
  /** „Anlass uninteressant“: Schluessel `companyId|Meldungsart`, die gerade ruhen. */
  gesperrteArt: ReadonlySet<string> = new Set(),
): { oben: Array<GespeicherterEintrag & { rangWert: number }>; wartend: number } {
  // Nach „Erledigt“ ruht die Firma fuer aeltere Anlaesse: Wer gerade dort
  // angerufen hat, soll nicht den naechsten Eintrag derselben Firma sehen.
  const ruhtSeit = new Map<string, number>();
  for (const e of alle) {
    if (e.zustand !== "erledigt") continue;
    const t = Date.parse(e.geaendertAt);
    if (t > (ruhtSeit.get(e.companyId) ?? 0)) ruhtSeit.set(e.companyId, t);
  }
  const jeFirma = new Map<string, GespeicherterEintrag & { rangWert: number }>();
  for (const e of alle) {
    if (!e.bereit || e.ohneZiel === true || gesperrt.has(e.companyId) || gesperrteArt.has(`${e.companyId}|${e.signalArt}`)) continue;
    const faellig = e.zustand === "offen" || (e.zustand === "spaeter" && e.faelligAb != null && Date.parse(e.faelligAb) <= jetzt);
    if (!faellig) continue;
    const ab = wirksamAb(e);
    if (jetzt - ab > HEUTE_TAGE * TAG_MS) continue;
    if (Date.parse(e.signalAm) <= (ruhtSeit.get(e.companyId) ?? 0)) continue;
    const rangWert = rang(e, jetzt);
    if (rangWert < MINDEST_RANG) continue;
    const bisher = jeFirma.get(e.companyId);
    if (!bisher || rangWert > bisher.rangWert) jeFirma.set(e.companyId, { ...e, rangWert });
  }
  // Alle faelligen Anlaesse nach Rang; die Obergrenze setzt der Dienst, weil
  // dort noch die wartenden Entscheidungen dazukommen.
  const sortiert = [...jeFirma.values()].sort((a, b) => b.rangWert - a.rangWert);
  return { oben: sortiert, wartend: sortiert.length };
}

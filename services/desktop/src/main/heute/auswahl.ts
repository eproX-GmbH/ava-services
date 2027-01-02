// Heute-Liste: reine Auswahl-Logik ohne Ein- und Ausgabe (docs/PLAN_DASHBOARD.md §3.2).
// Aus Meldung, Kontakten und Relevanz wird: wer, auf welchem Weg, mit welchem Rang.
// Bewusst eine feste Rechnung statt eines Modellaufrufs: Die Liste muss sofort
// laden, nichts kosten und sich erklaeren lassen.

import type { Alert, AlertKind } from "../../shared/types";
import { HEUTE_TAGE, type AlertBezug, type HeuteAblehnGrund, type HeuteErgebnis, type HeuteFirmenangaben, type HeuteKanal, type HeutePerson, type HeuteSignalArt, type HeuteVielleicht, type HeuteVormerkQuelle, type HeuteZustand } from "../../shared/heute-types";
import { gleicherName, ordneZu } from "../../shared/personen-name";
import type { PersonAngaben } from "../../shared/person-dauer";

/** Signalart der Eintraege, die ein Workflow oder der Chat vorgemerkt hat (Umsetzungskatalog B4). */
export const VORGEMERKT = "vorgemerkt" as const;

/** Was zu einem vorgemerkten Eintrag gespeichert wird: die vorgegebene Person und die mitgegebenen Wege. */
export interface Vormerkung {
  personId: string | null;
  name: string | null;
  rolle: string | null;
  /** Mitgegebene Wege (Telefon, Mail, LinkedIn); die Anreicherung ergaenzt Durchwahl oder Zentrale. */
  kanaele: HeuteKanal[];
  quelle: HeuteVormerkQuelle;
}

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
  /** Die Firma steht in „Meine Firmen“, ihre Kontakte sind aber noch nicht recherchiert (PM-2026-0106). */
  nochKeine?: boolean;
  /** Firmenwebsite, wie sie am Kontakt-Tab steht. */
  website?: string | null;
  firmenkontakt: Record<string, string[]>;
  personen: Array<Record<string, string | string[]>>;
  /**
   * Personen ohne aktuelle Beschaeftigung bei der Firma (Befund Patrick 2026-12-17): Nennt das
   * LinkedIn-Profil eines Geschaeftsfuehrers einen anderen Arbeitgeber (etwa die Betriebsfirma
   * statt der Holding), schliesst die Profil-Pruefung die Beschaeftigung. Der Kontakt-Tab zeigt
   * die Person weiter mit Profil, die Heute-Liste fand sie nicht. Genutzt wird von dort nur das
   * Profil einer namentlich gesuchten Person; es gehoert zur Person, nicht zur Firma.
   */
  ehemalige?: Array<Record<string, string | string[]>>;
}

/** Was der Dienst je Anlass speichert; die Oberflaeche bekommt daraus HeuteEintrag. */
export interface GespeicherterEintrag {
  id: string;
  sourceRef: string;
  alertId: string;
  companyId: string;
  companyName: string;
  signalArt: HeuteSignalArt;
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
  /** Alter, Beteiligung und Dauer der Rollen dieser Person (PM-2026-0090); null = nichts bekannt. */
  angaben?: PersonAngaben | null;
  kanal: HeuteKanal;
  weitereKanaele: HeuteKanal[];
  /** Telefon und Anschrift der Firma; undefined = Eintrag aus einer aelteren Version. */
  firma?: HeuteFirmenangaben | null;
  /** Kontakte, die dieselbe Person sein koennten, solange Wege fehlen. */
  vielleicht?: HeuteVielleicht[];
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
  /** Nur bei „vorgemerkt“: vorgegebene Person, Wege und Quelle. */
  vormerkung?: Vormerkung;
  /** Nur bei „vorgemerkt“: ISO, bis wann der Eintrag unbearbeitet stehen bleibt. */
  ablaufAm?: string;
  /** Nur bei „vorgemerkt“: Ablauf in Tagen ab Faelligkeit (fuer „Spaeter“ und „nicht erreicht“). */
  ablaufTage?: number;
  /**
   * ISO: Die Firma wurde nach dem Vormerken aus dem Bestand genommen oder ruht (Abschluss eines
   * Workflows, PM-2026-0093). Der Eintrag traegt seitdem alles selbst: Er entfaellt nicht, und
   * die gespeicherten Wege und Angaben gehen nicht mehr verloren.
   */
  festgehaltenAm?: string;
  erstelltAt: string;
  geaendertAt: string;
}

const TAG_MS = 86_400_000;

export const istVorgemerkt = (e: Pick<GespeicherterEintrag, "signalArt">): boolean => e.signalArt === VORGEMERKT;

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

/**
 * Rang vorgemerkter Anrufe (Umsetzungskatalog B4): ein eigenes Band zwischen den heissen
 * Radar-Treffern (40) und den LinkedIn-Leads (50), also unter frischen Signalen und ueber
 * Radar-Treffern. Sie altern nicht wie ein Signal (dafuer gibt es den Ablauf); die Relevanz
 * der Firma verschiebt sie nur innerhalb des Bands.
 */
export const VORGEMERKT_RANG = 45;

function rangVorgemerkt(e: Pick<GespeicherterEintrag, "relevanz">): number {
  const rel = e.relevanz == null ? 0 : (Math.min(10, Math.max(1, e.relevanz)) - 5.5) * 0.8;
  return Math.round((VORGEMERKT_RANG + rel) * 10) / 10;
}

/** Steht der Eintrag noch? Signale 14 Tage ab Signal (bzw. „Spaeter“), vorgemerkte bis zu ihrem Ablauf. */
export function nochGueltig(e: Pick<GespeicherterEintrag, "signalArt" | "signalAm" | "zustand" | "faelligAb" | "ablaufAm">, jetzt: number): boolean {
  if (istVorgemerkt(e) && e.ablaufAm) return Date.parse(e.ablaufAm) >= jetzt;
  return jetzt - wirksamAb(e) <= HEUTE_TAGE * TAG_MS;
}

export function rang(e: GespeicherterEintrag, jetzt: number): number {
  if (istVorgemerkt(e)) return rangVorgemerkt(e);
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

type Kontakt = Record<string, string | string[]>;
const VON = { name: (p: Kontakt) => text(p, "name"), profil: (p: Kontakt) => text(p, "linkedin") };

/** Belastbarkeit einer Adresse fuer die Auswahl der besten; fehlt der Status, ist sie bestaetigt. */
const MAIL_GUETE: Record<string, number> = { wahrscheinlich: 1, "ungeprüft": 2 };
const mailGuete = (p: Kontakt): number => MAIL_GUETE[text(p, "emailStatus") ?? ""] ?? 0;

/**
 * Eine Person, gleich wie oft sie bei der Firma angelegt ist (Website, LinkedIn-Firmenseite,
 * gezielte Recherche). Der erste Eintrag gibt Name und Rolle vor; fehlende Wege kommen aus den
 * anderen, von mehreren Adressen gilt die belastbarste. Aus Eintraegen ohne aktuelle
 * Beschaeftigung kommt nur das LinkedIn-Profil.
 */
function vereint(treffer: Kontakt[], ehemalige: Kontakt[] = []): Kontakt | null {
  if (treffer.length === 0 && ehemalige.length === 0) return null;
  const v: Kontakt = { ...(treffer[0] ?? {}) };
  for (const p of treffer.slice(1)) for (const feld of ["telefon", "mobil", "linkedin"]) if (!text(v, feld) && text(p, feld)) v[feld] = text(p, feld)!;
  const mail = treffer.filter((p) => text(p, "email")).sort((a, b) => mailGuete(a) - mailGuete(b))[0];
  if (mail) for (const feld of ["email", "emailStatus", "emailHerkunft"]) {
    if (text(mail, feld)) v[feld] = text(mail, feld)!;
    else delete v[feld];
  }
  if (!text(v, "linkedin")) {
    const profil = ehemalige.map((p) => text(p, "linkedin")).find((x): x is string => !!x);
    if (profil) v["linkedin"] = profil;
  }
  return Object.keys(v).length > 0 ? v : null;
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
  firma: HeuteFirmenangaben;
  vielleicht: HeuteVielleicht[];
}

/**
 * Wege in die Firma: Zentrale, eigene Nummer einer Person und der beste Weg zu ihr.
 * Gemeinsam fuer Anrufe aus Meldungen und fuer vorgemerkte Anrufe.
 */
/** Nur http(s) kommt als Link auf die Karte; eine Adresse ohne Schema bekommt https. */
export function webAdresse(v: string | null | undefined): string | null {
  const roh = (v ?? "").trim();
  if (!roh) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(roh) ? roh : `https://${roh}`);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") ? u.href : null;
  } catch {
    return null;
  }
}

function wegeRechner(k: KontakteFuerHeute, gegangen: string[] = []) {
  const zentral = zentralNummern(k);
  // Bei kleinen Firmen ist die Firmennummer oft das Handy einer Person. Ist genau diese
  // Person gegangen, fuehrt die Nummer zu ihr und nicht mehr in die Firma (Befund Joyce
  // 2026-12-04, KP2): solche Nummern gelten nicht als Zentrale.
  const nummernGegangener = new Set(
    k.personen
      .filter((p) => text(p, "name") && gegangen.some((g) => gleicherName(text(p, "name")!, g)))
      .flatMap((p) => ["telefon", "mobil"].map((feld) => text(p, feld)))
      .filter((n): n is string => n !== null)
      .map(ziffern),
  );
  const zentrale = (k.firmenkontakt["telefon"] ?? []).find((n) => !nummernGegangener.has(ziffern(n))) ?? null;
  const eigeneNummer = (p: Record<string, string | string[]>): string | null => {
    for (const feld of ["telefon", "mobil"]) {
      const n = text(p, feld);
      if (n && !zentral.has(ziffern(n))) return n;
    }
    return null;
  };
  const firma: HeuteFirmenangaben = { telefon: zentrale, anschrift: (k.firmenkontakt["adressen"] ?? [])[0] ?? null, website: webAdresse(k.website) };
  // Alle gespeicherten Wege (PM-2026-0105): Auch eine ungepruefte Adresse gehoert dazu, mit ihrem
  // Stand; sie steht hinter dem Profil, damit sie nie der empfohlene erste Weg ist.
  const weg = (p: Kontakt | null): { kanal: HeuteKanal; weitere: HeuteKanal[] } => {
    const adresse = p ? text(p, "email") : null;
    const stand = p ? text(p, "emailStatus") : null;
    const pruefung = stand === "ungeprüft" || stand === "wahrscheinlich" ? stand : null;
    const herkunft = p && pruefung ? text(p, "emailHerkunft") : null;
    const mail: HeuteKanal | null = adresse && stand !== "abgelehnt" ? { art: "mail", wert: adresse, ...(pruefung ? { pruefung } : {}), ...(herkunft ? { herkunft } : {}) } : null;
    const linkedin = p ? text(p, "linkedin") : null;
    const durchwahl = p ? eigeneNummer(p) : null;
    const wege: HeuteKanal[] = [];
    if (durchwahl) wege.push({ art: "durchwahl", wert: durchwahl });
    else if (zentrale) wege.push({ art: "zentrale", wert: zentrale });
    if (mail) wege.push(mail);
    if (linkedin) wege.push({ art: "linkedin", wert: linkedin });
    const [erster, ...rest] = wege.sort((a, b) => kanalRang(a) - kanalRang(b));
    return { kanal: erster ?? { art: "keiner", wert: null }, weitere: rest };
  };
  /**
   * Wer ist gemeint, und wie erreicht man die Person? Mit Kontakt-Id gilt dieser Eintrag, sonst der
   * Name; doppelt angelegte Eintraege derselben Person zaehlen mit. Fehlen Wege, nennt
   * `vielleicht` Kontakte, die dieselbe Person sein koennten.
   */
  const fuerPerson = (gesucht: { personId?: string | null; name?: string | null }): { kontakt: Kontakt | null; kanal: HeuteKanal; weitere: HeuteKanal[]; vielleicht: HeuteVielleicht[] } => {
    const perId = gesucht.personId ? (k.personen.find((p) => text(p, "personId") === gesucht.personId) ?? null) : null;
    const name = (perId ? text(perId, "name") : null) ?? gesucht.name ?? null;
    const z = ordneZu(k.personen, name, VON);
    const treffer = perId ? [perId, ...(z.person.includes(perId) ? z.person.filter((p) => p !== perId) : [])] : z.person;
    const kontakt = treffer[0] ?? null;
    const w = weg(vereint(treffer, ordneZu(k.ehemalige ?? [], name, VON).person));
    const profil = [w.kanal, ...w.weitere].some((x) => x.art === "linkedin");
    const vielleicht = kontakt && profil ? [] : z.pruefen.filter((p) => !treffer.includes(p)).slice(0, 2).map((p) => ({ personId: text(p, "personId"), name: text(p, "name") ?? "" }));
    return { kontakt, kanal: w.kanal, weitere: w.weitere, vielleicht };
  };
  return { zentral, firma, eigeneNummer, fuerPerson };
}

const alsPerson = (p: Kontakt): HeutePerson => ({ personId: text(p, "personId"), name: text(p, "name") ?? "", rolle: text(p, "rolle") });

/**
 * Wen anrufen und wie. Reihenfolge der Person: die im Signal genannte (sofern
 * sie nicht gegangen ist), sonst die Geschaeftsfuehrung, sonst niemand
 * Bestimmtes. Reihenfolge des Wegs: eigene Durchwahl, Zentrale, Mail, LinkedIn.
 */
export function personUndWeg(bezug: AlertBezug | null, k: KontakteFuerHeute, ausgeschlossen: ReadonlySet<string> = new Set()): PersonUndWeg {
  const gegangen = (bezug?.personen ?? []).filter((p) => p.richtung === "weg").map((p) => p.name);
  const { eigeneNummer, fuerPerson, firma } = wegeRechner(k, gegangen);
  const darf = (name: string): boolean => !ausgeschlossen.has(klein(name)) && !gegangen.some((g) => gleicherName(name, g));

  // 1. Die Person aus dem Signal, sofern sie bleibt oder neu ist.
  for (const b of (bezug?.personen ?? []).filter((p) => p.richtung !== "weg")) {
    if (!darf(b.name)) continue;
    const w = fuerPerson({ name: b.name });
    const person = w.kontakt ? { ...alsPerson(w.kontakt), rolle: text(w.kontakt, "rolle") ?? b.rolle ?? null } : { personId: null, name: b.name, rolle: b.rolle ?? null };
    return { person, kanal: w.kanal, weitereKanaele: w.weitere, firma, vielleicht: w.vielleicht };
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
  const w = fuerPerson({ personId: beste ? text(beste, "personId") : null, name: beste ? text(beste, "name") : null });
  return { person: beste ? alsPerson(beste) : null, kanal: w.kanal, weitereKanaele: w.weitere, firma, vielleicht: w.vielleicht };
}

const KANAL_GUETE: Record<HeuteKanal["art"], number> = { durchwahl: 0, zentrale: 1, mail: 2, linkedin: 3, keiner: 5 };
/** Reihenfolge der Wege; eine ungepruefte Adresse steht hinter dem Profil. */
const kanalRang = (x: HeuteKanal): number => (x.art === "mail" && x.pruefung === "ungeprüft" ? 4 : KANAL_GUETE[x.art]);

/**
 * Person und Weg eines vorgemerkten Anrufs (Umsetzungskatalog B4). Die Person steht fest (der
 * Workflow oder der Nutzer hat sie gewaehlt); die Kontakte liefern dazu Durchwahl, Mail und
 * LinkedIn, und ohne eigene Nummer die Zentrale, wie bei Anrufen aus Meldungen. Mitgegebene
 * Wege gehen vor gleichartigen aus den Kontakten. Ohne Person: die Leitung wie bei Meldungen.
 */
export function wegFuerVorgemerkt(v: Pick<Vormerkung, "personId" | "name" | "rolle" | "kanaele">, k: KontakteFuerHeute, ausgeschlossen: ReadonlySet<string> = new Set()): PersonUndWeg {
  if (!v.personId && !v.name) {
    const w = personUndWeg(null, k, ausgeschlossen);
    return mitVorgaben(w, v.kanaele, wegeRechner(k).zentral);
  }
  const { zentral, firma, fuerPerson } = wegeRechner(k);
  // Die Person ueber ihre Kontakt-Id, sonst ueber den Namen.
  const w = fuerPerson(v);
  const person: HeutePerson = {
    personId: (w.kontakt ? text(w.kontakt, "personId") : null) ?? v.personId ?? null,
    name: v.name ?? (w.kontakt ? text(w.kontakt, "name") : null) ?? "",
    rolle: v.rolle ?? (w.kontakt ? text(w.kontakt, "rolle") : null) ?? null,
  };
  return mitVorgaben({ person: person.name ? person : null, kanal: w.kanal, weitereKanaele: w.weitere, firma, vielleicht: w.vielleicht }, v.kanaele, zentral);
}

/** Mitgegebene Wege einmischen: eine Nummer ist Zentrale, wenn die Firma sie als Zentrale fuehrt. */
function mitVorgaben(w: PersonUndWeg, vorgaben: HeuteKanal[], zentral: ReadonlySet<string>): PersonUndWeg {
  const gefunden = [w.kanal, ...w.weitereKanaele];
  const eigene = vorgaben
    .filter((x) => x.wert)
    .map((x): HeuteKanal => {
      if (x.art === "durchwahl" && zentral.has(ziffern(x.wert!))) return { art: "zentrale", wert: x.wert };
      // Reicht ein Workflow eine gespeicherte Adresse weiter, gilt der heutige Pruefstand der Kontakte.
      return (x.art === "mail" ? gefunden.find((g) => g.art === "mail" && g.wert?.toLowerCase() === x.wert!.toLowerCase()) : undefined) ?? x;
    });
  const alle = [...eigene, ...gefunden].filter((x) => x.art !== "keiner" && x.wert);
  // Je Art ein Weg, der mitgegebene zuerst; mit eigener Nummer entfaellt die Zentrale (sie steht bei der Firma).
  const jeArt = new Map<HeuteKanal["art"], HeuteKanal>();
  for (const x of alle) if (!jeArt.has(x.art)) jeArt.set(x.art, x);
  if (jeArt.has("durchwahl")) jeArt.delete("zentrale");
  const [erster, ...rest] = [...jeArt.values()].sort((a, b) => kanalRang(a) - kanalRang(b));
  return { ...w, kanal: erster ?? { art: "keiner", wert: null }, weitereKanaele: rest };
}

/** Dieselbe Person? Kontakt-IDs, wenn beide eine haben; sonst der Name (Titel und zweite Vornamen egal). */
export function gleichePerson(a: { personId?: string | null; name?: string | null }, b: { personId?: string | null; name?: string | null }): boolean {
  if (a.personId && b.personId) return a.personId === b.personId;
  if (a.name && b.name) return gleicherName(a.name, b.name);
  return !a.personId && !a.name && !b.personId && !b.name;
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
  // Anrufe aus Meldungen: einer je Firma. Vorgemerkte Anrufe (B4) stehen je Person auf der
  // Liste: Mehrere Personen derselben Firma sind ausdruecklich gewollt, und das Abhaken einer
  // Person laesst die anderen stehen (die Firma ruht nach „Erledigt“ nur fuer Meldungen).
  const jeFirma = new Map<string, GespeicherterEintrag & { rangWert: number }>();
  for (const e of alle) {
    if (!e.bereit || e.ohneZiel === true || gesperrt.has(e.companyId) || gesperrteArt.has(`${e.companyId}|${e.signalArt}`)) continue;
    const faellig = e.zustand === "offen" || (e.zustand === "spaeter" && e.faelligAb != null && Date.parse(e.faelligAb) <= jetzt);
    if (!faellig) continue;
    if (!nochGueltig(e, jetzt)) continue;
    const vorgemerkt = istVorgemerkt(e);
    if (!vorgemerkt && Date.parse(e.signalAm) <= (ruhtSeit.get(e.companyId) ?? 0)) continue;
    const rangWert = rang(e, jetzt);
    if (rangWert < MINDEST_RANG) continue;
    const schluessel = vorgemerkt ? `v|${e.id}` : e.companyId;
    const bisher = jeFirma.get(schluessel);
    if (!bisher || rangWert > bisher.rangWert) jeFirma.set(schluessel, { ...e, rangWert });
  }
  // Alle faelligen Anlaesse nach Rang; die Obergrenze setzt der Dienst, weil
  // dort noch die wartenden Entscheidungen dazukommen.
  const sortiert = [...jeFirma.values()].sort((a, b) => b.rangWert - a.rangWert);
  return { oben: sortiert, wartend: sortiert.length };
}

// Heute-Liste: reine Auswahl-Logik ohne Ein- und Ausgabe (docs/PLAN_DASHBOARD.md §3.2).
// Aus Meldung, Kontakten und Relevanz wird: wer, auf welchem Weg, mit welchem Rang.
// Bewusst eine feste Rechnung statt eines Modellaufrufs: Die Liste muss sofort
// laden, nichts kosten und sich erklaeren lassen.

import type { Alert, AlertKind } from "../../shared/types";
import { HEUTE_TAGE, type AlertBezug, type HeuteAblehnGrund, type HeuteErgebnis, type HeuteKanal, type HeutePerson, type HeuteSignalArt, type HeuteVormerkQuelle, type HeuteZustand } from "../../shared/heute-types";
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

/**
 * Schreibweisen eines Namens zum Vergleichen, als Wortlisten: Umlaute umschrieben, Akzente und
 * Bindestriche weg, Klammerzusaetze („(he/him)“) weg. Mit Komma auch die umgekehrte Folge
 * („Müller, Hans“). Nur fuer den Vergleich; Schluessel auf der Platte bildet weiter `klein`.
 */
function namensFormen(name: string): string[][] {
  const grund = name
    .replace(/\([^)]*\)/g, " ")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const formen = [grund.replace(/,/g, " ")];
  const komma = /^([^,]+),([^,]+)$/.exec(grund);
  if (komma) formen.push(`${komma[2]} ${komma[1]}`);
  return formen.map((f) => klein(f).replace(/-/g, " ").split(" ").filter(Boolean)).filter((w) => w.length > 0);
}

function nameTrifft(kontaktName: string, gesucht: string): boolean {
  // Vor- und Nachname muessen beide vorkommen (zweite Vornamen und Titel stoeren nicht).
  for (const ta of namensFormen(kontaktName)) {
    for (const tb of namensFormen(gesucht)) {
      if (ta.join(" ") === tb.join(" ")) return true;
      const [kurz, lang] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
      if (kurz.length >= 2 && kurz[0] === lang[0] && kurz[kurz.length - 1] === lang[lang.length - 1]) return true;
    }
  }
  return false;
}

/**
 * Eine Person, gleich wie oft sie bei der Firma angelegt ist (Website, LinkedIn-Firmenseite,
 * gezielte Recherche): Gleicher Name bei derselben Firma ist dieselbe Person (wie im
 * Entscheider-Abgleich des Gateways). Der erste Eintrag gibt Name und Rolle vor; fehlende Wege
 * (Durchwahl, Mail, LinkedIn) kommen aus den anderen. Aus Eintraegen ohne aktuelle
 * Beschaeftigung kommt nur das LinkedIn-Profil.
 */
function vereint(treffer: Array<Record<string, string | string[]>>, ehemalige: Array<Record<string, string | string[]>> = []): Record<string, string | string[]> | null {
  if (treffer.length === 0 && ehemalige.length === 0) return null;
  const v: Record<string, string | string[]> = { ...(treffer[0] ?? {}) };
  for (const p of treffer.slice(1)) {
    for (const feld of ["telefon", "mobil", "linkedin"]) if (!text(v, feld) && text(p, feld)) v[feld] = text(p, feld)!;
    if (!text(v, "email") && text(p, "email")) {
      v["email"] = text(p, "email")!;
      if (text(p, "emailStatus")) v["emailStatus"] = text(p, "emailStatus")!;
    }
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
}

/**
 * Wege in die Firma: Zentrale, eigene Nummer einer Person und der beste Weg zu ihr.
 * Gemeinsam fuer Anrufe aus Meldungen und fuer vorgemerkte Anrufe.
 */
function wegeRechner(k: KontakteFuerHeute, gegangen: string[] = []) {
  const zentral = zentralNummern(k);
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
  return { zentral, zentrale, eigeneNummer, weg };
}

const alsPerson = (p: Record<string, string | string[]>): HeutePerson => ({ personId: text(p, "personId"), name: text(p, "name") ?? "", rolle: text(p, "rolle") });

/**
 * Wen anrufen und wie. Reihenfolge der Person: die im Signal genannte (sofern
 * sie nicht gegangen ist), sonst die Geschaeftsfuehrung, sonst niemand
 * Bestimmtes. Reihenfolge des Wegs: eigene Durchwahl, Zentrale, Mail, LinkedIn.
 */
export function personUndWeg(bezug: AlertBezug | null, k: KontakteFuerHeute, ausgeschlossen: ReadonlySet<string> = new Set()): PersonUndWeg {
  const gegangen = (bezug?.personen ?? []).filter((p) => p.richtung === "weg").map((p) => p.name);
  const { eigeneNummer, weg } = wegeRechner(k, gegangen);
  const darf = (name: string): boolean => !ausgeschlossen.has(klein(name)) && !gegangen.some((g) => nameTrifft(name, g));

  // 1. Die Person aus dem Signal, sofern sie bleibt oder neu ist.
  for (const b of (bezug?.personen ?? []).filter((p) => p.richtung !== "weg")) {
    if (!darf(b.name)) continue;
    const heisst = (p: Record<string, string | string[]>): boolean => !!text(p, "name") && nameTrifft(text(p, "name")!, b.name);
    const treffer = k.personen.filter(heisst);
    const kontakt = treffer[0] ?? null;
    const w = weg(vereint(treffer, (k.ehemalige ?? []).filter(heisst)));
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

const KANAL_GUETE: Record<HeuteKanal["art"], number> = { durchwahl: 0, zentrale: 1, mail: 2, linkedin: 3, keiner: 4 };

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
  const { zentral, weg } = wegeRechner(k);
  // Die Person ueber ihre Kontakt-Id, sonst ueber den Namen; doppelt angelegte Eintraege zaehlen mit.
  const perId = v.personId ? k.personen.find((p) => text(p, "personId") === v.personId) : undefined;
  const heisst = (p: Record<string, string | string[]>): boolean => !!v.name && !!text(p, "name") && nameTrifft(text(p, "name")!, v.name);
  const namensgleich = (perId ? [perId, ...k.personen.filter((p) => p !== perId && text(p, "name") && text(perId, "name") && nameTrifft(text(p, "name")!, text(perId, "name")!))] : []).concat(
    k.personen.filter((p) => p !== perId && heisst(p)),
  );
  const treffer = [...new Set(namensgleich)];
  const kontakt = treffer[0] ?? null;
  const w = weg(vereint(treffer, (k.ehemalige ?? []).filter((p) => heisst(p) || (perId && text(perId, "name") && text(p, "name") ? nameTrifft(text(p, "name")!, text(perId, "name")!) : false))));
  const person: HeutePerson = {
    personId: (kontakt ? text(kontakt, "personId") : null) ?? v.personId ?? null,
    name: v.name ?? (kontakt ? text(kontakt, "name") : null) ?? "",
    rolle: v.rolle ?? (kontakt ? text(kontakt, "rolle") : null) ?? null,
  };
  return mitVorgaben({ person: person.name ? person : null, kanal: w.kanal, weitereKanaele: w.weitere }, v.kanaele, zentral);
}

/** Mitgegebene Wege einmischen: eine Nummer ist Zentrale, wenn die Firma sie als Zentrale fuehrt. */
function mitVorgaben(w: PersonUndWeg, vorgaben: HeuteKanal[], zentral: ReadonlySet<string>): PersonUndWeg {
  const eigene = vorgaben
    .filter((x) => x.wert)
    .map((x): HeuteKanal => (x.art === "durchwahl" && zentral.has(ziffern(x.wert!)) ? { art: "zentrale", wert: x.wert } : x));
  const alle = [...eigene, w.kanal, ...w.weitereKanaele].filter((x) => x.art !== "keiner" && x.wert);
  // Je Art ein Weg, der mitgegebene zuerst; mit eigener Nummer entfaellt die Zentrale.
  const jeArt = new Map<HeuteKanal["art"], HeuteKanal>();
  for (const x of alle) if (!jeArt.has(x.art)) jeArt.set(x.art, x);
  if (jeArt.has("durchwahl")) jeArt.delete("zentrale");
  const sortiert = [...jeArt.values()].sort((a, b) => KANAL_GUETE[a.art] - KANAL_GUETE[b.art]);
  const [erster, ...rest] = sortiert;
  // Neben dem Hauptweg zeigt die Liste nur Mail und LinkedIn als kleine Symbole.
  return { person: w.person, kanal: erster ?? { art: "keiner", wert: null }, weitereKanaele: rest.filter((x) => x.art === "mail" || x.art === "linkedin") };
}

/** Dieselbe Person? Kontakt-IDs, wenn beide eine haben; sonst der Name (Titel und zweite Vornamen egal). */
export function gleichePerson(a: { personId?: string | null; name?: string | null }, b: { personId?: string | null; name?: string | null }): boolean {
  if (a.personId && b.personId) return a.personId === b.personId;
  if (a.name && b.name) return nameTrifft(a.name, b.name);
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

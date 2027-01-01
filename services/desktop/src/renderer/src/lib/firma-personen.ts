// Personen der Firmenansicht: Rolle aus dem Register lesbar machen, Registerperson und Kontakt
// als dieselbe Person erkennen, Beschriftungen nach Registerart.

import { rangFuerTitel } from "../routes/kontakt-rang";
import { fmtDate } from "./format";
import { gleicherName, nameVergleich, namensTeile, ordneZu } from "../../../shared/personen-name";
import { angabenTeile, anteilText, volleJahreSeit, type Beginn, type PersonAngaben } from "../../../shared/person-dauer";

export interface Registerperson {
  id?: string;
  firstName?: string;
  lastName?: string;
  birthDay?: string | null;
  city?: string | null;
  /** Rolle laut Register im Klartext; null = noch nicht gelesen. */
  rolle?: string | null;
  rollenArt?: "organ" | "prokura" | "sonstige" | null;
}

export const vollerName = (p: Registerperson) => [p.firstName, p.lastName].filter(Boolean).join(" ").trim();

/** Kennt AVA nur das Amt (chronologischer Abdruck), nicht den Klartext der Rolle. */
const AMT_TEXT = { organ: "Vertretungsberechtigt laut Register", prokura: "Prokura", sonstige: null } as const;
/** „Geschäftsführer(in); Prokurist(in)“ → „Geschäftsführer:in, Prokurist:in“; null = Rolle noch nicht gelesen. */
export function rolleText(p: Pick<Registerperson, "rolle" | "rollenArt">): string | null {
  const teile = (p.rolle ?? "")
    .split(";")
    .map((t) => t.replace(/\((in|r|e|n)\)/gi, ":$1").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return teile.length > 0 ? teile.join(", ") : p.rollenArt ? AMT_TEXT[p.rollenArt] : null;
}

const RANG: Record<string, number> = { organ: 0, sonstige: 2, prokura: 1 };
/** Vertretungsorgan vor Prokura vor sonstigen; ohne Rolle in der Reihenfolge des Registers am Ende. */
export function nachRolle<T extends Pick<Registerperson, "rollenArt">>(personen: T[]): T[] {
  return personen
    .map((p, i) => ({ p, i, r: p.rollenArt ? RANG[p.rollenArt]! : 3 }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}

/** Bei HRB liefert das Register die erste Satzung der heutigen Rechtsform, nicht die Gründung. */
export function gruendungsLabel(registerType: string | null | undefined): { label: string; titel: string | null } {
  return /HRB/i.test(registerType ?? "")
    ? { label: "Satzung von", titel: "Erste Satzung der heutigen Rechtsform laut Handelsregister. Die Firma selbst kann älter sein, etwa nach einer Umwandlung." }
    : { label: "Gegründet", titel: null };
}

/** AG, SE und KGaA haben ein Grundkapital, die GmbH ein Stammkapital, eine KG weder noch. */
export function kapitalLabel(rechtsform: string | null | undefined): string {
  const r = rechtsform ?? "";
  if (/aktiengesellschaft|auf aktien|kgaa|\b(ag|se)\b/i.test(r)) return "Grundkapital";
  return /kommanditgesellschaft|\bkg\b/i.test(r) ? "Kapital laut Register" : "Stammkapital";
}

const REGISTER_NAME: Record<string, string> = { AT: "Firmenbuch", UK: "Companies House", NO: "Enhetsregisteret", FI: "Kaupparekisteri" };
export const registerName = (land: string | null | undefined): string => REGISTER_NAME[land ?? ""] ?? "Handelsregister";

/** Companies House nennt nur Monat und Jahr; gespeichert ist dann der Monatserste, kein echter Geburtstag. */
const ohneGeburtstag = (registerAls: string): boolean => registerAls === REGISTER_NAME["UK"];
export function geburtText(birthDay: string | null | undefined, registerAls: string): string | null {
  if (!birthDay) return null;
  const m = ohneGeburtstag(registerAls) ? /^(\d{4})-(\d{2})/.exec(birthDay) : null;
  return m ? `geboren ${m[2]}/${m[1]}` : `geboren am ${fmtDate(birthDay)}`;
}

// ---- Register und Kontakte zusammen ----------------------------------------

export interface KontaktPerson {
  id: string;
  name: string;
  titel: string | null;
  profil?: string | null;
}
export interface FirmenPerson {
  schluessel: string;
  name: string;
  register: Registerperson | null;
  kontaktId: string | null;
  /** Dieselbe Person, noch einmal angelegt (Website, LinkedIn, Recherche): ihre Angaben gehoeren auf dieselbe Karte. */
  weitereIds: string[];
  /** Vielleicht dieselbe Person: nur der Hinweis, nie zugeordnet. */
  pruefen: Array<{ id: string; name: string }>;
  titel: string | null;
}

const VON = { name: (k: KontaktPerson) => k.name, profil: (k: KontaktPerson) => k.profil };
const ersterTitel = (kontakte: KontaktPerson[]): string | null => kontakte.find((k) => k.titel)?.titel ?? null;

/**
 * Jede Person einmal: erst die aus dem Register (Vertretungsorgan zuerst) mit ihren Kontakten,
 * danach die uebrigen Kontakte. Dieselbe Regel wie auf der Heute-Liste (shared/personen-name.ts,
 * PM-2026-0098): Wer doppelt angelegt ist, bekommt eine Karte; wer nur vielleicht gemeint ist,
 * bleibt eine eigene Karte mit einem Hinweis an der ersten.
 */
export function firmenPersonen(register: Registerperson[], kontakte: KontaktPerson[]): FirmenPerson[] {
  const personen = nachRolle(register).map((r) => ({ r, name: vollerName(r) || "Unbekannt" }));
  // Passt ein Kontakt zu mehreren Registerpersonen, zaehlt die genau gleich geschriebene; sonst keine.
  const besitzer = (k: KontaktPerson): number | null => {
    const passende = personen.flatMap((p, i) => (gleicherName(p.name, k.name) ? [i] : []));
    if (passende.length <= 1) return passende[0] ?? null;
    const form = namensTeile(k.name).join(" ");
    const genau = passende.filter((i) => namensTeile(personen[i]!.name).join(" ") === form);
    return genau.length === 1 ? genau[0]! : null;
  };
  const jeKontakt = new Map(kontakte.map((k) => [k.id, besitzer(k)]));
  const vergeben = new Set<string>();
  const leitung = personen.map(({ r, name }, i): FirmenPerson => {
    const z = ordneZu(kontakte.filter((k) => jeKontakt.get(k.id) === i || (jeKontakt.get(k.id) === null && nameVergleich(k.name, name) === "moeglich")), name, VON);
    for (const k of z.person) vergeben.add(k.id);
    const [erster, ...weitere] = z.person;
    return { schluessel: `r-${r.id ?? i}`, name, register: r, kontaktId: erster?.id ?? null, weitereIds: weitere.map((k) => k.id), pruefen: z.pruefen.slice(0, 2).map((k) => ({ id: k.id, name: k.name })), titel: ersterTitel(z.person) };
  });
  const genannt = new Set(leitung.flatMap((p) => p.pruefen.map((x) => x.id)));
  const rest = kontakte.filter((k) => !vergeben.has(k.id));
  const uebrige: FirmenPerson[] = [];
  for (const k of rest) {
    if (vergeben.has(k.id)) continue;
    const z = ordneZu(rest, k.name, VON);
    // Zusammen gehoert nur, was von beiden Seiten zusammengehoert.
    const gruppe = z.person.includes(k) ? [k, ...z.person.filter((x) => x !== k && !vergeben.has(x.id) && ordneZu(rest, x.name, VON).person.includes(k))] : [k];
    for (const x of gruppe) vergeben.add(x.id);
    // Der ausfuehrlichste Name steht auf der Karte; der Hinweis erscheint nur an einer der beiden.
    const name = [...gruppe].sort((a, b) => b.name.length - a.name.length)[0]!.name;
    const pruefen = genannt.has(k.id) ? [] : z.pruefen.filter((x) => !gruppe.includes(x) && !genannt.has(x.id)).slice(0, 2);
    if (pruefen.length > 0) for (const x of [k, ...pruefen]) genannt.add(x.id);
    uebrige.push({ schluessel: `k-${k.id}`, name, register: null, kontaktId: k.id, weitereIds: gruppe.slice(1).map((x) => x.id), pruefen: pruefen.map((x) => ({ id: x.id, name: x.name })), titel: ersterTitel(gruppe) });
  }
  return [...leitung, ...uebrige];
}

/** Die Person zu einer Kontakt-Id oder einem Namen, etwa aus einem Link der Heute-Liste. */
export function personFinden(personen: FirmenPerson[], gesucht: string): FirmenPerson | null {
  return personen.find((p) => p.kontaktId === gesucht || p.weitereIds.includes(gesucht)) ?? ordneZu(personen, gesucht, { name: (p) => p.name, profil: () => null }).person[0] ?? null;
}

/** Position der Person: Vertretungsorgane nach Register, alle anderen nach ihrer Aufgabe im Betrieb. */
export function positionText(p: FirmenPerson): string | null {
  const rolle = p.register ? rolleText(p.register) : null;
  return p.register?.rollenArt === "organ" && p.register.rolle ? rolle : (p.titel ?? rolle);
}

function gewicht(p: FirmenPerson): number {
  const art = p.register?.rollenArt;
  const ausRegister = !p.register ? 0 : art === "organ" ? 10 : art === "prokura" ? 4 : art === "sonstige" ? 1 : 8;
  return Math.max(ausRegister, [0, 5, 6, 9][rangFuerTitel(p.titel)] ?? 0);
}
/** Die wichtigsten Personen der Firma; wer weder Rolle noch passende Position hat, fehlt hier. */
export function wichtigstePersonen(personen: FirmenPerson[], max = 5): FirmenPerson[] {
  return personen
    .map((p, i) => ({ p, i, g: gewicht(p) }))
    .filter((x) => x.g > 0)
    .sort((a, b) => b.g - a.g || a.i - b.i)
    .slice(0, max)
    .map((x) => x.p);
}

/** Anfangsbuchstaben fuer die Karte, ohne Titel („Dr. Eva Kern“ → „EK“). */
export function initialen(name: string): string {
  return name
    .split(/\s+/)
    .filter((t) => t && !/^(dr|prof|dipl|ing)\.?$/i.test(t))
    .slice(0, 2)
    .map((t) => t.charAt(0).toUpperCase())
    .join("");
}

/** Einordnung fuer Reihenfolge und Beschriftung: die hoehere aus Position und Register (Organ vor Prokura). */
export const personRang = (titel: string | null | undefined, register: Pick<Registerperson, "rollenArt"> | null): number =>
  Math.max(rangFuerTitel(titel), register?.rollenArt === "organ" ? 3 : register?.rollenArt === "prokura" ? 2 : 0);

// ---- Alter, Dauer und Beteiligung ------------------------------------------

/** Person aus GET /v1/companies/:id/entscheider; ein aelteres Gateway liefert die Zeitangaben noch nicht. */
export interface EntscheiderPerson {
  name: string;
  geburtsjahr?: number | null;
  alter?: number | null;
  geschaeftsfuehrerSeit?: Beginn | null;
  gesellschafterSeit?: Beginn | null;
  anteilProzent?: number | null;
  anteilMittelbarProzent?: number | null;
  anteilGesamtProzent?: number | null;
}
export type KartenAngaben = PersonAngaben & {
  /** Aufteilung, wenn jemand unmittelbar und ueber eine Firma beteiligt ist. */
  anteilBeleg?: string | null;
};

const jahrAus = (datum: string | null | undefined): number | null => (/^\d{4}/.test(datum ?? "") ? Number(datum!.slice(0, 4)) : null);

function anteile(e: EntscheiderPerson): Pick<KartenAngaben, "anteilProzent" | "anteilMittelbar" | "anteilBeleg"> {
  const [direkt, ueber] = [e.anteilProzent ?? 0, e.anteilMittelbarProzent ?? 0];
  if (direkt > 0 && ueber > 0) {
    return { anteilProzent: e.anteilGesamtProzent ?? direkt + ueber, anteilBeleg: `Laut Gesellschafterlisten: ${anteilText(direkt)} unmittelbar, ${anteilText(ueber)} über eine andere Firma` };
  }
  if (direkt > 0) return { anteilProzent: direkt };
  if (ueber > 0) return { anteilProzent: ueber, anteilMittelbar: true, anteilBeleg: "Über eine andere Firma, laut Gesellschafterlisten" };
  return {};
}

/**
 * Alter, Dauer und Anteil je Registerperson (Schluessel aus firmenPersonen), aus derselben Quelle
 * wie die Heute-Liste. Zugeordnet wird ueber Vor- und Nachnamen, solange kein Geburtsjahr
 * widerspricht und auf beiden Seiten genau eine Person gemeint sein kann. Das Alter kommt
 * ersatzweise aus dem Geburtstag im Register, den die Karte ohnehin zeigt; ohne Tag kein Alter.
 */
export function personenAngaben(personen: FirmenPerson[], entscheider: EntscheiderPerson[], registerAls: string, heute: Date = new Date()): Map<string, KartenAngaben> {
  const passt = (p: FirmenPerson, e: EntscheiderPerson): boolean => {
    const jahr = jahrAus(p.register?.birthDay);
    return p.register !== null && gleicherName(vollerName(p.register), e.name) && (jahr === null || e.geburtsjahr == null || jahr === e.geburtsjahr);
  };
  const out = new Map<string, KartenAngaben>();
  for (const p of personen) {
    if (!p.register) continue;
    const treffer = entscheider.filter((e) => passt(p, e));
    const e = treffer.length === 1 && personen.filter((x) => passt(x, treffer[0]!)).length === 1 ? treffer[0]! : null;
    out.set(p.schluessel, {
      alter: e?.alter ?? (ohneGeburtstag(registerAls) ? null : volleJahreSeit(p.register.birthDay, heute)),
      geschaeftsfuehrerSeit: e?.geschaeftsfuehrerSeit ?? null,
      gesellschafterSeit: e?.gesellschafterSeit ?? null,
      ...(e ? anteile(e) : {}),
    });
  }
  return out;
}

/**
 * Die Angaben als kurze Teile mit Beleg. Die Schreibweise kommt aus shared/person-dauer; nur wer
 * kein Geschaeftsfuehrer ist (Vorstand, Liquidator), wird hier nicht so genannt.
 */
export function kartenTeile(a: KartenAngaben | null | undefined, rolle: string | null | undefined, heute: Date = new Date()): Array<{ art: string; text: string; beleg: string | null }> {
  return angabenTeile(a, heute).map((t) => {
    if (t.art === "anteil") return { ...t, beleg: a?.anteilBeleg ?? t.beleg };
    if (t.art !== "geschaeftsfuehrer" || !rolle || /gesch(ä|ae)ftsf/i.test(rolle)) return t;
    return { ...t, text: t.text.replace(/^Geschäftsführer/, /vorstand/i.test(rolle) ? "Vorstand" : "In dieser Rolle") };
  });
}

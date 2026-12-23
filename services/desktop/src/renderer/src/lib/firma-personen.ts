// Personen der Firmenansicht: Rolle aus dem Register lesbar machen, Registerperson und Kontakt
// als dieselbe Person erkennen, Beschriftungen nach Registerart.

import { rangFuerTitel } from "../routes/kontakt-rang";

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

/** „Geschäftsführer(in); Prokurist(in)“ → „Geschäftsführer:in, Prokurist:in“; null = Rolle noch nicht gelesen. */
export function rolleText(p: Pick<Registerperson, "rolle">): string | null {
  const teile = (p.rolle ?? "")
    .split(";")
    .map((t) => t.replace(/\((in|r|e|n)\)/gi, ":$1").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return teile.length > 0 ? teile.join(", ") : null;
}

const RANG: Record<string, number> = { organ: 0, sonstige: 2, prokura: 1 };
/** Vertretungsorgan vor Prokura vor sonstigen; ohne Rolle in der Reihenfolge des Registers am Ende. */
export function nachRolle<T extends Pick<Registerperson, "rollenArt">>(personen: T[]): T[] {
  return personen
    .map((p, i) => ({ p, i, r: p.rollenArt ? RANG[p.rollenArt]! : 3 }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}

const TITEL = /^(dr|prof|dipl|ing|kfm|betriebsw|med|jur|rer|nat|phil|h|c|hc|mba|msc|bsc|ma|ba|herr|frau)$/;
/** Vor- und Nachname ohne Titel, Umlaute ausgeschrieben („Dr. Jürgen Müller“ → „juergen mueller“). */
export function namensSchluessel(name: string | null | undefined): string | null {
  const worte = (name ?? "")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !TITEL.test(w));
  return worte.length >= 2 ? `${worte[0]} ${worte[worte.length - 1]}` : null;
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

// ---- Register und Kontakte zusammen ----------------------------------------

export interface KontaktPerson {
  id: string;
  name: string;
  titel: string | null;
}
export interface FirmenPerson {
  schluessel: string;
  name: string;
  register: Registerperson | null;
  kontaktId: string | null;
  titel: string | null;
}

/**
 * Jede Person einmal: erst die aus dem Register (Vertretungsorgan zuerst), mit ihrem Kontakt, wenn
 * Vor- und Nachname passen; danach die uebrigen Kontakte. Tragen mehrere Kontakte denselben Namen,
 * bleibt offen, wer gemeint ist: Dann wird nicht zugeordnet.
 */
export function firmenPersonen(register: Registerperson[], kontakte: KontaktPerson[]): FirmenPerson[] {
  const jeName = new Map<string, KontaktPerson[]>();
  for (const k of kontakte) {
    const s = namensSchluessel(k.name);
    if (s) jeName.set(s, [...(jeName.get(s) ?? []), k]);
  }
  const imRegister = new Map<string, number>();
  for (const r of register) {
    const s = namensSchluessel(vollerName(r));
    if (s) imRegister.set(s, (imRegister.get(s) ?? 0) + 1);
  }
  const vergeben = new Set<string>();
  const leitung = nachRolle(register).map((r, i): FirmenPerson => {
    const name = vollerName(r) || "Unbekannt";
    const s = namensSchluessel(name);
    const treffer = s && imRegister.get(s) === 1 ? jeName.get(s) : undefined;
    const kontakt = treffer?.length === 1 ? treffer[0]! : null;
    if (kontakt) vergeben.add(kontakt.id);
    return { schluessel: `r-${r.id ?? i}`, name, register: r, kontaktId: kontakt?.id ?? null, titel: kontakt?.titel ?? null };
  });
  const uebrige = kontakte.filter((k) => !vergeben.has(k.id)).map((k): FirmenPerson => ({ schluessel: `k-${k.id}`, name: k.name, register: null, kontaktId: k.id, titel: k.titel }));
  return [...leitung, ...uebrige];
}

/** Position der Person: Vertretungsorgane nach Register, alle anderen nach ihrer Aufgabe im Betrieb. */
export function positionText(p: FirmenPerson): string | null {
  const rolle = p.register ? rolleText(p.register) : null;
  return p.register?.rollenArt === "organ" ? rolle : (p.titel ?? rolle);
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

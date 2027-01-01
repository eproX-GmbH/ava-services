// Geschaeftsfuehrung und Gesellschafter: Es gilt NUR, was im Handelsregister steht
// (Grundsatz Joyce, 2027-01-01, PM-2027-0135).
//
// Anlass: AVA meldete einen Geschaeftsfuehrer als "Ausgeschieden", der im Register durchgehend
// eingetragen war. Die LinkedIn-Mitarbeiterliste einer anderen Firma hatte dieselbe Person
// geliefert; weil der Kontaktbestand nur einen aktuellen Arbeitgeber je Person kennt, wurde die
// Beschaeftigung bei der eigenen Firma beendet. Website, Impressum, LinkedIn und Websuche sind
// keine Quelle dafuer, ob jemand eine Firma fuehrt oder haelt.
//
// Daraus folgen drei Regeln, die alle hier stehen:
//   1. Ereignisse zur Geschaeftsfuehrung oder zu Gesellschaftern (neu, ausgeschieden, Wechsel der
//      Rolle) kommen nie aus den Kontaktquellen (`istRegisterSache`).
//   2. Wer im Registerblatt der Firma als Leitung steht, scheidet durch Kontaktquellen nicht aus,
//      egal unter welchem Titel er dort gefuehrt wird (`imAmt`). Das gilt beim Schreiben
//      (Beschaeftigung bleibt offen) und beim Lesen (`aktuellLautRegister`), denn der Bestand
//      enthaelt noch zu Unrecht beendete Zeilen.
//   3. Ist die Rolle im Registerblatt nicht bekannt, gilt die Person als eingetragen (nie als
//      ausgeschieden); nur ausdrueckliche Prokura schuetzt nicht.

import { gleicherName, nachnameMuster } from "./personen-regel";
import { rollenArtPerson } from "./register-rolle";
import { rolleEinordnen } from "./rollengruppe";
import { istKeinePerson } from "./stammdaten-vergleich";

// Datenbank und Protokoll erst beim Gebrauch laden: die Regeln oben sind ohne Umgebung pruefbar.
const db = async (name: "structured-content" | "company-contact") => (await import("./producer-pools")).getProducerPool(name);
const warnen = async (daten: Record<string, unknown>, text: string) => (await import("./logger")).logger.warn(daten, text);

/** Namen der Personen, die das Registerblatt als Leitung fuehrt (oder ohne bekannte Rolle), je Firma. */
export type RegisterLeitung = Map<string, string[]>;

/** Nennt der Titel eine Stellung, ueber die allein das Handelsregister entscheidet? */
export function istRegisterSache(titel: string | null | undefined): boolean {
  if (!titel?.trim()) return false;
  return rolleEinordnen(titel).gruppe === "geschaeftsfuehrung" || /gesellschafter|\bshareholder\b/i.test(titel);
}

/** Steht die Person im Registerblatt der Firma als Leitung? */
export function imAmt(leitung: RegisterLeitung | null | undefined, companyId: string | null | undefined, name: string | null | undefined): boolean {
  if (!leitung || !companyId || !name?.trim()) return false;
  return (leitung.get(companyId) ?? []).some((n) => gleicherName(n, name));
}

/** Registerzeilen → Leitung je Firma (ohne Prokura und sonstige Rollen). */
export function leitungAus(zeilen: Array<{ companyId: string; firstName: string | null; lastName: string | null; rolle?: string | null; bestelltAmt?: unknown }>): RegisterLeitung {
  const out: RegisterLeitung = new Map();
  for (const z of zeilen) {
    if (istKeinePerson({ firstName: z.firstName ?? "", lastName: z.lastName ?? "" })) continue;
    const art = rollenArtPerson(z, z.companyId);
    if (art === "prokura" || art === "sonstige") continue;
    const name = `${z.firstName ?? ""} ${z.lastName ?? ""}`.replace(/\s+/g, " ").trim();
    if (name) out.set(z.companyId, [...(out.get(z.companyId) ?? []), name]);
  }
  return out;
}

/** Leitung laut Register fuer mehrere Firmen; null, wenn der Registerbestand nicht lesbar ist. */
export async function registerLeitungLaden(companyIds: string[]): Promise<RegisterLeitung | null> {
  const ids = [...new Set(companyIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  try {
    const r = await (await db("structured-content")).query<{ companyId: string; firstName: string | null; lastName: string | null; rolle: string | null; bestelltAmt: string | null }>(
      `SELECT "companyId", "firstName", "lastName", to_jsonb(m)->>'rolle' AS rolle, to_jsonb(m)->>'bestelltAmt' AS "bestelltAmt"
         FROM "ManagingDirector" m WHERE "companyId" = ANY($1::text[])`,
      [ids],
    );
    return leitungAus(r.rows);
  } catch (err) {
    await warnen({ err: err instanceof Error ? err.message : String(err), firmen: ids.length }, "register-leitung: Registerbestand nicht lesbar");
    return null;
  }
}

const MERKEN_MS = 60_000;
const gemerkt = new Map<string, { bis: number; leitung: Promise<RegisterLeitung | null> }>();

/** Wie `registerLeitungLaden` fuer eine Firma, eine Minute gemerkt (Mitarbeiterlisten fragen je Person). */
export function registerLeitungEinerFirma(companyId: string): Promise<RegisterLeitung | null> {
  const jetzt = Date.now();
  const da = gemerkt.get(companyId);
  if (da && da.bis > jetzt) return da.leitung;
  if (gemerkt.size > 500) gemerkt.clear();
  const leitung = registerLeitungLaden([companyId]);
  gemerkt.set(companyId, { bis: jetzt + MERKEN_MS, leitung });
  return leitung;
}

/**
 * Darf eine Kontaktquelle die Beschaeftigung dieser Person bei dieser Firma beenden? Nein, wenn das
 * Register sie als Leitung fuehrt. Ist das Register gerade nicht lesbar, wird nichts beendet; der
 * naechste Lauf entscheidet.
 */
export async function darfBeendetWerden(companyId: string, name: string | null | undefined): Promise<boolean> {
  const leitung = await registerLeitungEinerFirma(companyId);
  return leitung !== null && !imAmt(leitung, companyId, name);
}

/**
 * Beschaeftigungszeilen: Wer laut Register die Firma leitet, ist dort aktuell, auch wenn eine
 * Kontaktquelle die Zeile beendet hat. Je Person und Firma wird die juengste Zeile als aktuell
 * ausgegeben; an den Daten aendert das nichts (der naechste Lauf der Firma oeffnet sie wieder).
 */
export function aktuellLautRegister<T extends { companyId: string; personId?: string | null; fullName?: string | null; isCurrent?: boolean | null; lastSeen?: Date | string | null }>(zeilen: T[], leitung: RegisterLeitung | null): T[] {
  if (!leitung) return zeilen;
  const k = (z: T) => `${z.personId}|${z.companyId}`;
  const mitAktueller = new Set(zeilen.filter((z) => z.isCurrent !== false && z.personId).map(k));
  const juengste = new Map<string, T>();
  for (const z of zeilen) {
    if (!z.personId || mitAktueller.has(k(z)) || !imAmt(leitung, z.companyId, z.fullName)) continue;
    const da = juengste.get(k(z));
    if (!da || new Date(z.lastSeen ?? 0).getTime() > new Date(da.lastSeen ?? 0).getTime()) juengste.set(k(z), z);
  }
  if (juengste.size === 0) return zeilen;
  return zeilen.map((z) => (z.personId && juengste.get(k(z)) === z ? { ...z, isCurrent: true, endDate: null } : z));
}

/**
 * Ids der beendeten Beschaeftigungen, die laut Register weiter gelten, fuer Abfragen, die nur
 * aktuelle Zeilen lesen: `… AND (e."isCurrent" OR e.id = ANY($n::text[]))`.
 */
export async function beschaeftigungenLautRegister(
  companyIds: string[],
  /** Schon geladene Leitung und eigene Verbindung zur Kontaktdatenbank (Felder-Lader). */
  da: { leitung?: RegisterLeitung | null; kontakte?: { query<T>(sql: string, werte: unknown[]): Promise<{ rows: T[] }> } } = {},
): Promise<string[]> {
  const leitung = da.leitung !== undefined ? da.leitung : await registerLeitungLaden(companyIds);
  const paare = [...(leitung ?? new Map<string, string[]>()).entries()]
    .map(([id, namen]) => [id, [...new Set(namen.flatMap((n) => nachnameMuster(n.split(" ").pop())))]] as const)
    .filter(([, muster]) => muster.length > 0);
  if (paare.length === 0) return [];
  try {
    const r = await (da.kontakte ?? (await db("company-contact"))).query<{ id: string; companyId: string; personId: string; fullName: string | null; isCurrent: boolean; lastSeen: Date }>(
      `SELECT e.id, e."companyId", e."personId", p."fullName", e."isCurrent", e."lastSeen"
         FROM unnest($1::text[], $2::text[]) AS gf(company_id, muster)
         JOIN "Employment" e ON e."companyId" = gf.company_id
         JOIN "Person" p ON p.id = e."personId"
        WHERE lower(p."fullName") ~ gf.muster`,
      [paare.map(([id]) => id), paare.map(([, m]) => `(${m.join("|")})`)],
    );
    const vorher = new Set(r.rows.filter((z) => z.isCurrent).map((z) => z.id));
    return aktuellLautRegister(r.rows, leitung).filter((z) => z.isCurrent && !vorher.has(z.id)).map((z) => z.id);
  } catch (err) {
    await warnen({ err: err instanceof Error ? err.message : String(err) }, "register-leitung: Kontakte nicht lesbar");
    return [];
  }
}

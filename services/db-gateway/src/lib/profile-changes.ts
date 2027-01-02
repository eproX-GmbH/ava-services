// Profil-Änderungs-Ereignisse (v0.1.460) — "Geschäftsführer-Wechsel".
//
// Entsteht als Nebenprodukt des structured-content-Persists
// (persist-bus.ts → applyStructuredContent): Bevor die
// ManagingDirector-Kinder per Replace-All überschrieben werden, wird
// der Bestand gegen die neue Liste diffed. Gab es VORHER Daten und
// weicht die Namensmenge ab, entsteht hier eine Ereignis-Zeile.
//
// Konsument: der Desktop-Heartbeat (real-candidate-source.ts) liest
// `GET /v1/companies/:id/profile-changes` und macht daraus Kandidaten
// vom kind "profile-change" — der Alert-Judge entscheidet dann wie bei
// Publikationen, ob eine Meldung entsteht.
//
// Bewusste Eigenschaften:
//   * Die Tabelle lebt in der GATEWAY-DB (abgeleitetes Signal), nicht
//     im structured-content-Producer-Schema.
//   * Schreiben ist best-effort: Ein Fehler hier darf den Persist-Pfad
//     NIE brechen (gleiche Haltung wie recordUsage).
//   * Erst-Verarbeitung (kein Altbestand) erzeugt KEIN Ereignis —
//     ohne Vergleichsbasis gibt es keinen "Wechsel".
//   * Identische Namensmengen erzeugen kein Ereignis; ein erneuter
//     Scrape ohne Änderung bleibt still.

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Logger } from "pino";
import { getGatewayPool } from "./producer-pools";
import { rollenArtPerson, type RollenArt } from "./register-rolle";
import { adresseGeaendert, gfDiffBereinigen, istEchteAenderung, istKeinePerson, personSchluessel } from "./stammdaten-vergleich";

export interface DirectorName {
  firstName: string;
  lastName: string;
  /** Weder Registerinhalt noch Abdruck nennen die Rolle; die Person kann auch Prokura gehabt haben. */
  rolleOffen?: boolean;
}

type DirectorMitRolle = Pick<DirectorName, "firstName" | "lastName"> & { rolle?: string | null; bestelltAmt?: unknown };

export interface ManagingDirectorDiff {
  added: DirectorName[];
  removed: DirectorName[];
}

export interface ProfileChangeRow {
  id: string;
  companyId: string;
  kind: string;
  added: DirectorName[];
  removed: DirectorName[];
  createdAt: string;
  /** Letzte Bestaetigung des alten Stands (null bei Altbestand). */
  bestandVon: string | null;
}

let schemaReady: Promise<void> | null = null;

/** Tabelle und Spalten anlegen, soweit sie fehlen. */
export async function ensureProfileChangeSchema(pool: Pool): Promise<void> {
  if (!schemaReady) {
    schemaReady = pool
      .query(
        `CREATE TABLE IF NOT EXISTS "ProfileChangeEvent" (
           id          TEXT PRIMARY KEY,
           "companyId" TEXT NOT NULL,
           kind        TEXT NOT NULL,
           added       JSONB NOT NULL DEFAULT '[]'::jsonb,
           removed     JSONB NOT NULL DEFAULT '[]'::jsonb,
           "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
         );
         CREATE INDEX IF NOT EXISTS "ProfileChangeEvent_company_idx"
           ON "ProfileChangeEvent" ("companyId", "createdAt" DESC);
         -- 2026-10-05: Wann wurde der ALTE Stand zuletzt bestaetigt? Das
         -- Ereignis liegt irgendwo zwischen bestandVon und createdAt; ist
         -- dieses Fenster gross, ist der Wechsel vermutlich alt.
         ALTER TABLE "ProfileChangeEvent"
           ADD COLUMN IF NOT EXISTS "bestandVon" TIMESTAMPTZ;
         -- 2027-01-02: Stellt sich ein Ereignis als Lesefehler heraus, bleibt die Zeile
         -- liegen, aber kein Leser zeigt sie mehr (register-berichtigung.ts).
         ALTER TABLE "ProfileChangeEvent"
           ADD COLUMN IF NOT EXISTS "widerlegtAm" TIMESTAMPTZ;`,
      )
      .then(() => undefined)
      .catch((err) => {
        schemaReady = null; // nächster Aufruf versucht es erneut
        throw err;
      });
  }
  return schemaReady;
}

/**
 * Namensmengen-Diff: Wer ist neu, wer ist raus? Reihenfolge und
 * Nebenfelder (birthDay, city) sind bewusst egal — ein "Wechsel" ist
 * eine Änderung der Personenmenge, nicht ein aktualisiertes Geburtsdatum.
 */
export function diffManagingDirectors(
  existing: DirectorMitRolle[],
  incoming: DirectorMitRolle[],
  companyId = "",
): ManagingDirectorDiff {
  // Seit 2026-11-24 zaehlt nicht die Schreibweise: „Gunter“ (Altbestand ohne Umlaute)
  // und „Günter“ sind dieselbe Person (stammdaten-vergleich.ts); „Amtsgericht Hamburg“ ist keine.
  const existingKeys = new Map(existing.filter((d) => !istKeinePerson(d)).map((d) => [personSchluessel(d), d]));
  const incomingKeys = new Map(incoming.filter((d) => !istKeinePerson(d)).map((d) => [personSchluessel(d), d]));
  // Seit 2027-01-01 zaehlt die Rolle (PM-2027-0133): Das Registerblatt fuehrt auch Prokuristen, und
  // ein Wechsel in der Prokura ist kein Wechsel in der Geschaeftsfuehrung. Kennt nur eine Seite die
  // Rolle einer Person, gilt sie fuer beide; wird aus Prokura Geschaeftsfuehrung, ist das ein Wechsel.
  const art = (d: DirectorMitRolle | undefined) => (d ? rollenArtPerson(d, companyId) : null);
  const zaehlt = (a: RollenArt | null) => a === null || a === "organ";
  const eintrag = (d: DirectorMitRolle, a: RollenArt | null): DirectorName => ({ firstName: d.firstName.trim(), lastName: d.lastName.trim(), ...(a === null ? { rolleOffen: true } : {}) });
  const added: DirectorName[] = [];
  const removed: DirectorName[] = [];
  for (const k of new Set([...incomingKeys.keys(), ...existingKeys.keys()])) {
    const neu = incomingKeys.get(k);
    const alt = existingKeys.get(k);
    const artNeu = art(neu) ?? art(alt);
    const artAlt = art(alt) ?? art(neu);
    const jetzt = neu !== undefined && zaehlt(artNeu);
    const vorher = alt !== undefined && zaehlt(artAlt);
    if (jetzt && !vorher) added.push(eintrag(neu, artNeu));
    if (vorher && !jetzt) removed.push(eintrag(alt, artAlt));
  }
  return { added, removed };
}

/**
 * Ereignis persistieren. Best-effort — Fehler werden geloggt, nie
 * geworfen. Wird NACH dem COMMIT des eigentlichen Persists gerufen.
 */
export async function recordManagingDirectorChange(
  log: Logger,
  companyId: string,
  diff: ManagingDirectorDiff,
  bestandVon: Date | null = null,
): Promise<void> {
  if (diff.added.length === 0 && diff.removed.length === 0) return;
  try {
    const pool = getGatewayPool();
    await ensureProfileChangeSchema(pool);
    await pool.query(
      `INSERT INTO "ProfileChangeEvent" (id, "companyId", kind, added, removed, "bestandVon")
       VALUES ($1, $2, 'managing-directors', $3::jsonb, $4::jsonb, $5)`,
      [
        randomUUID(),
        companyId,
        JSON.stringify(diff.added),
        JSON.stringify(diff.removed),
        bestandVon,
      ],
    );
    log.info(
      {
        companyId,
        added: diff.added.length,
        removed: diff.removed.length,
      },
      "profile-change recorded (managing-directors)",
    );
  } catch (err) {
    log.warn(
      { err, companyId },
      "profile-change record failed (best-effort, persist unaffected)",
    );
  }
}

/**
 * Altbestand filtern (2026-11-24): Ereignisse, die nach dem heutigen Vergleich keine
 * Aenderung sind („25000.00 → 25000“, „beschrankter → beschränkter“, gleiche Person anders
 * geschrieben), kommen bei keinem Leser mehr an (Zeitachse, Heartbeat, Neuigkeiten-Mail,
 * Firmen-Ereignisse). Geschaeftsfuehrer-Ereignisse verlieren nur die Schein-Paare.
 *
 * Ereignisse aus Konzernabschluessen ("managing-directors:konzernabschluss …", bis 2027-01-01
 * geschrieben) gelten nicht mehr: Ueber Geschaeftsfuehrer entscheidet allein das Register
 * (register-leitung.ts, PM-2027-0135).
 */
export function profilAenderungBereinigen<R extends { kind: string; added: unknown[]; removed: unknown[] }>(row: R): R | null {
  if (row.kind.startsWith("managing-directors:")) return null;
  if (row.kind === "managing-directors") {
    const d = gfDiffBereinigen(row.added as DirectorName[], row.removed as DirectorName[]);
    if (d.added.length === 0 && d.removed.length === 0) return null;
    return { ...row, added: d.added, removed: d.removed };
  }
  const wert = (l: unknown[]): string => {
    const v = (l?.[0] as { value?: unknown } | undefined)?.value;
    return v == null ? "" : String(v);
  };
  return istEchteAenderung(row.kind, wert(row.removed), wert(row.added)) ? row : null;
}

const nurEchte = <R extends { kind: string; added: unknown[]; removed: unknown[] }>(rows: R[]): R[] =>
  rows.map(profilAenderungBereinigen).filter((r): r is R => r !== null);

/** Jüngste Ereignisse einer Firma (für den Heartbeat-Kandidaten-Fetch). */
export async function listProfileChanges(
  companyId: string,
  limit = 20,
): Promise<ProfileChangeRow[]> {
  const pool = getGatewayPool();
  await ensureProfileChangeSchema(pool);
  const r = await pool.query<{
    id: string;
    companyId: string;
    kind: string;
    added: DirectorName[];
    removed: DirectorName[];
    createdAt: Date;
    bestandVon: Date | null;
  }>(
    `SELECT id, "companyId", kind, added, removed, "createdAt", "bestandVon"
       FROM "ProfileChangeEvent"
      WHERE "companyId" = $1 AND "widerlegtAm" IS NULL
      ORDER BY "createdAt" DESC
      LIMIT $2`,
    // Mehr lesen als zurueckgeben: Schein-Aenderungen fallen danach heraus.
    [companyId, Math.max(1, Math.min(100, limit)) * 3],
  );
  const zeilen = r.rows.map((row) => ({
    id: row.id,
    companyId: row.companyId,
    kind: row.kind,
    added: Array.isArray(row.added) ? row.added : [],
    removed: Array.isArray(row.removed) ? row.removed : [],
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
    bestandVon: row.bestandVon ? new Date(row.bestandVon).toISOString() : null,
  }));
  return nurEchte(zeilen).slice(0, Math.max(1, Math.min(100, limit)));
}

// ---- 2026-10-05: alle Neuheiten einer Firma ------------------------------
//
// Der Heartbeat soll "alles Neue" bewerten, nicht nur Geschaeftsfuehrer.
// Deshalb schreibt der structured-content-Persist seit heute auch Diffs
// fuer Name, Rechtsform, Adresse, Stammkapital und Gegenstand als
// ProfileChangeEvent (kind = "name" | "legal-form" | "address" |
// "share-capital" | "purpose"). added/removed tragen dann je EIN Objekt
// { value }. Die Tabelle bleibt dieselbe; der Desktop unterscheidet nach
// kind.

export type ProfileChangeKind =
  | "managing-directors"
  | "name"
  | "legal-form"
  | "address"
  | "share-capital"
  | "purpose";

export interface FeldAenderung {
  kind: Exclude<ProfileChangeKind, "managing-directors">;
  vorher: string;
  nachher: string;
}

/** Feld-Diff zweier Stammdaten-Staende; leer, wenn nichts abweicht. */
export function diffStammdaten(
  alt: {
    name?: string | null;
    legalForm?: string | null;
    street?: string | null;
    houseNumber?: string | null;
    zipCode?: string | null;
    city?: string | null;
    shareCapital?: number | string | null;
    corporatePurpose?: string | null;
  },
  neu: typeof alt,
): FeldAenderung[] {
  const norm = (v: unknown): string =>
    v == null ? "" : String(v).replace(/\s+/g, " ").trim();
  const adresse = (x: typeof alt): string =>
    norm(`${norm(x.street)} ${norm(x.houseNumber)}, ${norm(x.zipCode)} ${norm(x.city)}`);
  const out: FeldAenderung[] = [];
  const pruefe = (
    kind: FeldAenderung["kind"],
    vorher: string,
    nachher: string,
    geaendert = istEchteAenderung(kind, vorher, nachher),
  ): void => {
    // Leeres Neu ueberschreibt nichts Sinnvolles, leeres Alt ist Erstbefuellung,
    // andere Schreibweise ist kein Wechsel (stammdaten-vergleich.ts).
    if (!vorher || !nachher || !geaendert) return;
    out.push({ kind, vorher, nachher });
  };
  pruefe("name", norm(alt.name), norm(neu.name));
  pruefe("legal-form", norm(alt.legalForm), norm(neu.legalForm));
  pruefe("address", adresse(alt), adresse(neu), adresseGeaendert(alt, neu));
  pruefe("share-capital", norm(alt.shareCapital), norm(neu.shareCapital));
  pruefe("purpose", norm(alt.corporatePurpose), norm(neu.corporatePurpose));
  return out;
}

/** Feld-Aenderungen persistieren (best-effort, nach dem COMMIT). */
export async function recordStammdatenAenderungen(
  log: Logger,
  companyId: string,
  aenderungen: FeldAenderung[],
  bestandVon: Date | null = null,
): Promise<void> {
  if (aenderungen.length === 0) return;
  try {
    const pool = getGatewayPool();
    await ensureProfileChangeSchema(pool);
    for (const a of aenderungen) {
      await pool.query(
        `INSERT INTO "ProfileChangeEvent" (id, "companyId", kind, added, removed, "bestandVon")
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
        [
          randomUUID(),
          companyId,
          a.kind,
          JSON.stringify([{ value: a.nachher }]),
          JSON.stringify([{ value: a.vorher }]),
          bestandVon,
        ],
      );
    }
    log.info(
      { companyId, kinds: aenderungen.map((a) => a.kind) },
      "profile-change recorded (stammdaten)",
    );
  } catch (err) {
    log.warn(
      { err, companyId },
      "profile-change record failed (best-effort, persist unaffected)",
    );
  }
}

/** Alle Ereignisse mehrerer Firmen seit einem Zeitpunkt (Heartbeat-Buendel). */
export async function listeProfilAenderungen(
  companyIds: string[],
  seit: Date,
  limit = 500,
): Promise<ProfileChangeRow[]> {
  if (companyIds.length === 0) return [];
  const pool = getGatewayPool();
  await ensureProfileChangeSchema(pool);
  const r = await pool.query<{
    id: string;
    companyId: string;
    kind: string;
    added: DirectorName[];
    removed: DirectorName[];
    createdAt: Date;
    bestandVon: Date | null;
  }>(
    `SELECT id, "companyId", kind, added, removed, "createdAt", "bestandVon"
       FROM "ProfileChangeEvent"
      WHERE "companyId" = ANY($1::text[]) AND "createdAt" > $2 AND "widerlegtAm" IS NULL
      ORDER BY "createdAt" DESC
      LIMIT $3`,
    [companyIds, seit, Math.max(1, Math.min(2000, limit)) * 2],
  );
  const zeilen = r.rows.map((row) => ({
    id: row.id,
    companyId: row.companyId,
    kind: row.kind,
    added: Array.isArray(row.added) ? row.added : [],
    removed: Array.isArray(row.removed) ? row.removed : [],
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    bestandVon: row.bestandVon ? new Date(row.bestandVon).toISOString() : null,
  }));
  return nurEchte(zeilen).slice(0, Math.max(1, Math.min(2000, limit)));
}

/**
 * Kennungen der Ereignisse, die sich in den letzten 90 Tagen als falsch erwiesen haben. Die App zieht
 * damit Meldungen zurueck, die sie schon angezeigt hat.
 */
export async function listeWiderlegteAenderungen(companyIds: string[]): Promise<string[]> {
  if (companyIds.length === 0) return [];
  const pool = getGatewayPool();
  await ensureProfileChangeSchema(pool);
  const r = await pool.query<{ id: string }>(
    `SELECT id FROM "ProfileChangeEvent"
      WHERE "companyId" = ANY($1::text[]) AND "widerlegtAm" > NOW() - INTERVAL '90 days'
      ORDER BY "widerlegtAm" DESC LIMIT 2000`,
    [companyIds],
  );
  return r.rows.map((z) => z.id);
}

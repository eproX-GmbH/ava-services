// GET /v1/discovery/candidates: Seitenabruf ueber alle offenen Kandidaten und die
// Angabe „steht in Meine Firmen“ je Kandidat (Umsetzungskatalog 2026-12-13, B6/B7).
//
// B7: Die Rangliste im Desktop ordnet nach dem ICP-Score, und der liegt nur lokal beim
// Nutzer (das Idealkundenprofil ist privat). Bisher bekam der Desktop hoechstens die 500
// zuletzt GEAENDERTEN offenen Kandidaten; aeltere fehlten in der Rangliste, ohne dass es
// jemand merkte. Jetzt holt er alle offenen seitenweise. Die Seiten laufen nach
// discoveryId (Primaerschluessel, stabil), nicht nach updatedAt: Der Profil-Worker
// aendert updatedAt laufend, Seiten nach Aenderungsdatum wuerden Kandidaten doppelt
// liefern oder auslassen.
//
// B6: `inMeinerListe` = die Registerfirma des Kandidaten (masterCompanyId) steht in
// „Meine Firmen“ des Nutzers. Gleiche Regeln wie firmenDesNutzers() in
// neuigkeiten-cron.ts (Importe aller Mitglieder der Organisation, ohne geloeschte und
// ohne ruhende Firmen), aber ohne deren Deckel von 500 Firmen: Fuer die Frage „steht
// diese Firma in meiner Liste?“ muss die Menge vollstaendig sein, sonst gaelte eine
// Firma faelschlich als neu. Einmal je Abruf (und 30 Sekunden je Nutzer gemerkt, damit
// die Seiten einer Rangliste den Bestand nicht mehrfach bei master-data erfragen).

import type { Pool } from "pg";
import type { CandidateRow, RadarLand } from "./discovery";
import { masterData } from "./register-jobs";
import { rechtsformAusRegisternamen } from "./rechtsform";

type Abfrage = { query: Pool["query"] };

/** Hoechstens so viele Kandidaten je Seite (wie die bisherige Obergrenze der Route). */
export const SEITE_MAX = 500;

/** Ein nicht lesbares Impressum gilt so lange als geprueft, danach wird es neu versucht (PM-2026-0085). */
export const IMPRESSUM_NEU_NACH_TAGEN = 30;

export interface SeitenArgs {
  userId: string;
  limit: number;
  /** discoveryId des letzten Kandidaten der vorigen Seite; "" = erste Seite. */
  nach: string;
  includeDecided?: boolean;
  country?: RadarLand;
  excludeSource?: string;
  lat?: number;
  lon?: number;
  radiusKm?: number;
}

export interface KandidatenSeite {
  candidates: CandidateRow[];
  /** discoveryId fuer die naechste Seite; null = das war die letzte. */
  naechsteSeite: string | null;
}

function zeile(row: Record<string, unknown>): CandidateRow {
  return {
    discoveryId: String(row.discoveryId),
    name: String(row.name),
    country: typeof row.country === "string" ? row.country : "DE",
    city: (row.city as string | null) ?? null,
    plz: (row.plz as string | null) ?? null,
    lat: (row.lat as number | null) ?? null,
    lon: (row.lon as number | null) ?? null,
    domain: String(row.domain),
    category: (row.category as string | null) ?? null,
    source: String(row.source),
    masterCompanyId: (row.masterCompanyId as string | null) ?? null,
    profiledAt: row.profiledAt ? new Date(row.profiledAt as string).toISOString() : null,
    // Ein Mini-Profil loescht den Grund; ein aelterer Rest zaehlt dann nicht mehr.
    profilFehler: row.profiledAt ? null : ((row.profilFehler as string | null) ?? null),
    decision: (row.decision as string | null) ?? null,
    ...(row.impressumName ? { impressumName: String(row.impressumName) } : {}),
    ...(row.impressumGelesen !== undefined ? { impressumGelesen: row.impressumGelesen as boolean | null } : {}),
    ...(row.impressumGelesen === false && row.impressumGrund ? { impressumGrund: String(row.impressumGrund) } : {}),
  };
}

/**
 * Bestimmte Kandidaten nach ihrer ID, auch entschiedene (Uebernahme, Bewertung, Suche: „kennt der
 * Bestand diese Website schon?“). Unbekannte IDs fehlen in der Antwort.
 */
export async function kandidatenNachschlagen(pool: Abfrage, userId: string, discoveryIds: string[], mitProfil: boolean): Promise<CandidateRow[]> {
  if (discoveryIds.length === 0) return [];
  try {
    const r = await pool.query(
      `SELECT dc."discoveryId", dc.name, dc.country, dc.city, dc.plz, dc.lat, dc.lon,
              dc.domain, dc.category, dc.source, dc."masterCompanyId",
              dc."profiledAt", dc."metaJson"->'profilFehler'->>'grund' AS "profilFehler", dd.decision
              ${mitProfil ? `, dc."profileJson", dc."profileText", dc.embedding` : ""}
         FROM "DiscoveredCompany" dc
         LEFT JOIN "DiscoveryDecision" dd
           ON dd."discoveryId" = dc."discoveryId" AND dd."userId" = $1
        WHERE dc."discoveryId" = ANY($2::text[])`,
      [userId, [...new Set(discoveryIds)]],
    );
    return (r.rows as Array<Record<string, unknown>>).map((row) => ({
      ...zeile(row),
      ...(mitProfil
        ? {
            profileJson: (row.profileJson as Record<string, unknown> | null) ?? null,
            profileText: (row.profileText as string | null) ?? null,
            embedding: (row.embedding as number[] | null) ?? null,
          }
        : {}),
    }));
  } catch (err) {
    if ((err as { code?: string }).code === "42P01") return [];
    throw err;
  }
}

/** Eine Seite offener (bzw. mit includeDecided aller) Kandidaten, geordnet nach discoveryId. */
export async function kandidatenSeite(pool: Abfrage, args: SeitenArgs): Promise<KandidatenSeite> {
  const limit = Math.max(1, Math.min(SEITE_MAX, Math.floor(args.limit)));
  const params: unknown[] = [args.userId];
  const conditions: string[] = [];
  if (args.nach) {
    params.push(args.nach);
    conditions.push(`dc."discoveryId" > $${params.length}`);
  }
  if (args.excludeSource) {
    params.push(args.excludeSource);
    conditions.push(`dc.source <> $${params.length}`);
  }
  if (args.country) {
    params.push(args.country);
    conditions.push(`dc.country = $${params.length}`);
  }
  if (!args.includeDecided) conditions.push("dd.decision IS NULL");
  if (args.lat !== undefined && args.lon !== undefined && args.radiusKm !== undefined) {
    // Gleiche Begrenzung wie listCandidates: Kandidaten ohne Koordinaten bleiben drin.
    const latDelta = args.radiusKm / 111;
    const lonDelta = args.radiusKm / (111 * Math.max(0.2, Math.cos((args.lat * Math.PI) / 180)));
    params.push(args.lat - latDelta, args.lat + latDelta, args.lon - lonDelta, args.lon + lonDelta);
    const n = params.length;
    conditions.push(`((dc.lat BETWEEN $${n - 3} AND $${n - 2} AND dc.lon BETWEEN $${n - 1} AND $${n}) OR dc.lat IS NULL)`);
  }
  // Eine Zeile mehr holen: Daran erkennt die Route, ob es eine weitere Seite gibt.
  params.push(limit + 1);
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  let rows: Array<Record<string, unknown>>;
  try {
    const r = await pool.query(
      `SELECT dc."discoveryId", dc.name, dc.country, dc.city, dc.plz, dc.lat, dc.lon,
              dc.domain, dc.category, dc.source, dc."masterCompanyId",
              dc."profiledAt", dc."metaJson"->'profilFehler'->>'grund' AS "profilFehler", dd.decision,
              dc."profileJson"->>'firmenname' AS "impressumName",
              CASE WHEN dc."metaJson"->'impressum'->>'gelesen' = 'true' THEN TRUE
                   WHEN dc."metaJson"->'impressum'->>'gelesen' = 'false'
                        AND (dc."metaJson"->'impressum'->>'am')::timestamptz > NOW() - INTERVAL '${IMPRESSUM_NEU_NACH_TAGEN} days' THEN FALSE
              END AS "impressumGelesen",
              dc."metaJson"->'impressum'->>'grund' AS "impressumGrund"
         FROM "DiscoveredCompany" dc
         LEFT JOIN "DiscoveryDecision" dd
           ON dd."discoveryId" = dc."discoveryId" AND dd."userId" = $1
        ${where}
        ORDER BY dc."discoveryId" ASC
        LIMIT $${params.length}`,
      params,
    );
    rows = r.rows as Array<Record<string, unknown>>;
  } catch (err) {
    // Noch nie gescannt: Die Tabellen legt die Kandidaten-Ablage erst beim ersten Zugriff an.
    if ((err as { code?: string }).code === "42P01") return { candidates: [], naechsteSeite: null };
    throw err;
  }
  const mehr = rows.length > limit;
  const seite = (mehr ? rows.slice(0, limit) : rows).map(zeile);
  return { candidates: seite, naechsteSeite: mehr ? (seite.at(-1)?.discoveryId ?? null) : null };
}

/** Vorgaenge je Nutzer bei master-data; im Test ersetzbar. */
export type VorgaengeJeNutzer = (userIds: string[]) => Promise<Array<{ userId: string; companyId: string }>>;

const vorgaengeAusMasterData: VorgaengeJeNutzer = async (userIds) =>
  (await masterData<{ rows?: Array<{ userId: string; companyId: string }> }>("POST", "/internal/transactions/companies-by-users", { userIds })).rows ?? [];

const MERKEN_MS = 30_000;
const gemerkt = new Map<string, { am: number; ids: Set<string> }>();

/**
 * Firmen in „Meine Firmen“ des Nutzers, vollstaendig. Regeln wie firmenDesNutzers():
 * Importe aller Mitglieder der Organisation(en) des Nutzers, ohne geloeschte
 * (CompanyTombstone je Paar) und ohne ruhende (FirmenZustand).
 */
export async function meineFirmenMenge(
  pool: Abfrage,
  actorId: string,
  opts: { vorgaenge?: VorgaengeJeNutzer; jetzt?: number; frisch?: boolean } = {},
): Promise<Set<string>> {
  const jetzt = opts.jetzt ?? Date.now();
  const alt = gemerkt.get(actorId);
  if (!opts.frisch && alt && jetzt - alt.am < MERKEN_MS) return alt.ids;
  const m = await pool.query<{ actorId: string }>(
    `SELECT DISTINCT "actorId" FROM "TenantMember"
      WHERE "tenantId" IN (SELECT "tenantId" FROM "TenantMember" WHERE "actorId" = $1)`,
    [actorId],
  );
  const userIds = [...new Set([actorId, ...m.rows.map((r) => r.actorId)])];
  const zeilen = await (opts.vorgaenge ?? vorgaengeAusMasterData)(userIds);
  const ids = new Set<string>();
  if (zeilen.length > 0) {
    const tomb = await pool
      .query<{ userId: string; companyId: string }>(`SELECT "userId", "companyId" FROM "CompanyTombstone" WHERE "userId" = ANY($1::text[])`, [userIds])
      .catch(() => ({ rows: [] as Array<{ userId: string; companyId: string }> }));
    const weg = new Set(tomb.rows.map((t) => `${t.userId}|${t.companyId}`));
    const { ruhendePaare } = await import("./firmen-zustand");
    const ruhend = await ruhendePaare(pool, userIds).catch(() => new Set<string>());
    for (const z of zeilen) {
      if (!z.companyId) continue;
      const k = `${z.userId}|${z.companyId}`;
      if (!weg.has(k) && !ruhend.has(k)) ids.add(z.companyId);
    }
  }
  gemerkt.set(actorId, { am: jetzt, ids });
  // Kleiner Speicher: alte Eintraege anderer Nutzer verwerfen.
  if (gemerkt.size > 500) for (const [k, v] of gemerkt) if (jetzt - v.am >= MERKEN_MS) gemerkt.delete(k);
  return ids;
}

/** Je Kandidat: steht seine Registerfirma in „Meine Firmen“? Ohne Registerzuordnung nie. */
export function mitInMeinerListe<T extends { masterCompanyId: string | null }>(rows: T[], meine: ReadonlySet<string>): Array<T & { inMeinerListe: boolean }> {
  return rows.map((r) => ({ ...r, inMeinerListe: r.masterCompanyId !== null && meine.has(r.masterCompanyId) }));
}

// ---- Rechtsform je Kandidat (Umsetzungskatalog 2026-12-13, B21) -----------------------
//
// Patrick will in seinem Workflow nur GmbHs verarbeiten; das Radar kannte keine Rechtsform.
// Der Name eines Treffers aus dem Web ("DENIOS", "IMA Schelling") nennt sie meist nicht, der
// Name der zugeordneten Registerfirma schon ("DENIOS SE", "IMA Schelling Deutschland GmbH").
// Darum zaehlt zuerst der Registername; ohne Zuordnung der Name des Treffers. Steht in keinem
// eine Rechtsform, bleibt das Feld null: lieber unbekannt als geraten.

/** Namen der Registerfirmen zu einer Menge von companyIds; im Test ersetzbar. */
export type RegisterNamen = (companyIds: string[]) => Promise<Map<string, string>>;

/** Liest die Namen aus den Stammdaten (Primaerschluessel, eine Abfrage je Seite). */
export const registerNamenAusStammdaten: RegisterNamen = async (companyIds) => {
  const aus = new Map<string, string>();
  if (companyIds.length === 0) return aus;
  const { getMasterDataPool } = await import("./discovery");
  const r = await getMasterDataPool().query<{ companyId: string; name: string | null }>(
    `SELECT "companyId", name FROM "GermanCompany" WHERE "companyId" = ANY($1::text[])`,
    [companyIds],
  );
  for (const z of r.rows) if (z.name) aus.set(z.companyId, z.name);
  return aus;
};

/** Registerart aus der Firmen-ID ("BADOEYNHAUSEN_HRB_7747" → "HRB"); null bei WEB_ und Auslandsformen. */
export function registerartAusCompanyId(companyId: string | null | undefined): string | null {
  const m = /^[A-Z0-9]+_(HRA|HRB|GnR|PR|VR|GsR)_/.exec(companyId ?? "");
  return m ? m[1]! : null;
}

/**
 * `rechtsform` (Wert der Liste RECHTSFORMEN oder null), `registerart` und, wenn zugeordnet,
 * `registerName` an jeden Kandidaten haengen. Ohne Registerzuordnung zaehlt der Firmenname aus dem
 * Impressum (Mini-Profil, seit B33), dann der Name des Treffers. Sind die Stammdaten nicht lesbar, wirft die
 * Funktion; die Route liefert die Liste dann ohne diese Felder.
 */
export async function mitRechtsform<T extends { name: string; masterCompanyId: string | null; impressumName?: string }>(
  kandidaten: T[],
  namen: RegisterNamen = registerNamenAusStammdaten,
): Promise<Array<T & { rechtsform: string | null; registerart: string | null; registerName?: string }>> {
  const ids = [...new Set(kandidaten.map((k) => k.masterCompanyId).filter((x): x is string => typeof x === "string" && x.length > 0))];
  const registerNamen = await namen(ids);
  return kandidaten.map((k) => {
    const registerName = k.masterCompanyId ? registerNamen.get(k.masterCompanyId) : undefined;
    return {
      ...k,
      rechtsform: rechtsformAusRegisternamen(registerName) ?? rechtsformAusRegisternamen(k.impressumName) ?? rechtsformAusRegisternamen(k.name),
      registerart: registerartAusCompanyId(k.masterCompanyId),
      ...(registerName ? { registerName } : {}),
    };
  });
}

/** So viele ungelesene Firmen werden angesehen, wenn nur bestimmte Rechtsformen gelesen werden sollen. */
export const FENSTER_MIT_RECHTSFORM = 5000;

/**
 * B33 (2026-12-26): Firmen einer erkennbar anderen Rechtsform gar nicht erst zum Lesen ausgeben, das
 * spart je Firma einen Website-Abruf und einen KI-Aufruf. Nicht erkennbare Formen bleiben.
 */
export async function ohneAndereRechtsform<T extends { name: string; masterCompanyId: string | null }>(kandidaten: T[], formen: string[], namen: RegisterNamen = registerNamenAusStammdaten): Promise<T[]> {
  return (await mitRechtsform(kandidaten, namen)).filter((k) => k.rechtsform === null || formen.includes(k.rechtsform));
}

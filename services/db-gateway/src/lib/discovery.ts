// Phase 1 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — zentrale
// Kandidaten-Ablage + Scan-Quota.
//
// DiscoveredCompany ist GETEILTER Bestand (Muster PublicationBlock /
// CompanyNameCache): ein Nutzer scannt eine Region, alle profitieren
// von den gefundenen Kandidaten. Nutzer-spezifisch sind nur die
// Entscheidungen (DiscoveryDecision, Phase 3) — importiert/verworfen.
//
// Quota (Entscheidung O3): Scans/Tag und Kandidaten/Scan sind zentral
// begrenzt — Env-Default fuer alle, Override pro Tenant in
// DiscoveryQuotaOverride (Muster ProxyQuotaOverride). Der Scan-Verlauf
// (DiscoveryScan) ist zugleich Audit-Trail und Zaehlbasis.
//
// Spalten profileJson/profileText/embedding werden erst in Phase 2
// (Mini-Profile) befuellt; sie sind hier schon angelegt, damit Phase 2
// ohne Schema-Drift aufsetzen kann.

import { createHash } from "node:crypto";
import pg, { type Pool } from "pg";
import { loadEnv } from "./env";
import { rechtsformAusRegisternamen } from "./rechtsform";

let schemaReady = false;

async function ensureSchema(pool: Pool): Promise<void> {
  if (schemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "DiscoveredCompany" (
      "discoveryId"     TEXT PRIMARY KEY,
      name              TEXT NOT NULL,
      "nameNormalized"  TEXT NOT NULL,
      city              TEXT,
      plz               TEXT,
      lat               DOUBLE PRECISION,
      lon               DOUBLE PRECISION,
      domain            TEXT NOT NULL,
      category          TEXT,
      "metaJson"        JSONB,
      source            TEXT NOT NULL,
      "masterCompanyId" TEXT,
      "profileJson"     JSONB,
      "profileText"     TEXT,
      embedding         REAL[],
      "profiledAt"      TIMESTAMPTZ,
      "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "DiscoveredCompany_nameNorm_idx"
      ON "DiscoveredCompany" ("nameNormalized");
    CREATE INDEX IF NOT EXISTS "DiscoveredCompany_latlon_idx"
      ON "DiscoveredCompany" (lat, lon);
    ALTER TABLE "DiscoveredCompany" ADD COLUMN IF NOT EXISTS tsv tsvector;
    CREATE INDEX IF NOT EXISTS "DiscoveredCompany_tsv_idx"
      ON "DiscoveredCompany" USING GIN (tsv);
    CREATE TABLE IF NOT EXISTS "DiscoveryScan" (
      "scanId"          TEXT PRIMARY KEY,
      "tenantId"        TEXT NOT NULL,
      "actorId"         TEXT NOT NULL,
      ort               TEXT NOT NULL,
      "radiusKm"        INTEGER NOT NULL,
      "candidatesAdded" INTEGER NOT NULL DEFAULT 0,
      "startedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "DiscoveryScan_tenant_day_idx"
      ON "DiscoveryScan" ("tenantId", "startedAt");
    CREATE TABLE IF NOT EXISTS "DiscoveryDecision" (
      "userId"      TEXT NOT NULL,
      "discoveryId" TEXT NOT NULL,
      decision      TEXT NOT NULL,
      reason        TEXT,
      "decidedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "discoveryId")
    );
    CREATE TABLE IF NOT EXISTS "DiscoveryQuotaOverride" (
      "tenantId"             TEXT PRIMARY KEY,
      "maxScansPerDay"       INTEGER,
      "maxCandidatesPerScan" INTEGER
    );
    -- v0.1.466 — Erst-Backlog-Scan: zaehlt NICht gegen Quota/Gebiete.
    ALTER TABLE "DiscoveryScan"
      ADD COLUMN IF NOT EXISTS "isInitial" BOOLEAN NOT NULL DEFAULT FALSE;
    -- v0.1.480 — Personen-Radar: 'direct'-Scans buendeln Kandidaten
    -- aus dem Engagement-Trichter (kein Orts-Scan, eigener Deckel).
    ALTER TABLE "DiscoveryScan"
      ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'scan';
    -- docs/PLAN_RADAR_LAENDER.md (R-L1): Land je Scan und je Kandidat (DE | AT | CH | UK).
    ALTER TABLE "DiscoveryScan"
      ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'DE';
    ALTER TABLE "DiscoveredCompany"
      ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'DE';
  `);
  schemaReady = true;
}

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

// ---- Plan-Staffelung (v0.1.466, PLAN_FIRMEN_DISCOVERY.md O3) ---------------
//
// Der teure Teil eines Scans sind die SERP-Calls (Operator-Kosten) —
// genau die werden pro Plan gestaffelt, zusammen mit Frequenz, Radius
// und Gebieten. Mini-Profile (lokales Compute) bleiben bewusst fuer
// alle ungedrosselt: der Kandidaten-Pool ist geteilt.
//
// Free zaehlt pro WOCHE (windowDays 7), bezahlte Plaene pro Tag.
// DiscoveryQuotaOverride bleibt der Operator-Notausgang und schlaegt
// die Plan-Defaults fuer Scans/Kandidaten.

export interface DiscoveryLimits {
  tier: string;
  /** Scans pro Zeitfenster (windowDays). */
  maxScansPerWindow: number;
  windowDays: number;
  maxCandidatesPerScan: number;
  /** SERP-Calls, die der Desktop fuer DIESEN Scan ausgeben darf. */
  serpBudget: number;
  maxRadiusKm: number;
  /** Verschiedene Orte (7-Tage-Fenster). */
  maxGebiete: number;
}

const PLAN_DISCOVERY: Record<string, Omit<DiscoveryLimits, "tier">> = {
  free: {
    maxScansPerWindow: 1,
    windowDays: 7,
    maxCandidatesPerScan: 50,
    serpBudget: 8,
    maxRadiusKm: 25,
    maxGebiete: 1,
  },
  // Z9 (Joyce, 2026-10-13): bezahlte Plaene ohne Einschraenkungen — Scan-,
  // Radius- und Gebiete-Gates greifen nur im Free-Plan; Starter = Altvertrag.
  starter: {
    maxScansPerWindow: 10,
    windowDays: 1,
    maxCandidatesPerScan: 300,
    serpBudget: 30,
    maxRadiusKm: 250,
    maxGebiete: 20,
  },
  pro: {
    maxScansPerWindow: 10,
    windowDays: 1,
    maxCandidatesPerScan: 300,
    serpBudget: 30,
    maxRadiusKm: 250,
    maxGebiete: 20,
  },
  enterprise: {
    maxScansPerWindow: 10,
    windowDays: 1,
    maxCandidatesPerScan: 300,
    serpBudget: 30,
    maxRadiusKm: 250,
    maxGebiete: 20,
  },
};

/** Erst-Backlog-Scan: fuer ALLE Plaene mit Pro-Parametern — der beste
 *  Aha-Moment entsteht beim ersten grossen Schwung. Zaehlt nicht gegen
 *  Quota oder Gebiete (User-Entscheidung 2026-08-30). */
const INITIAL_SCAN_PARAMS = PLAN_DISCOVERY.pro!;

// B1 — Tier des ABRECHNUNGSKONTOS (docs/PLAN_ABRECHNUNG_SEATS.md):
// Mitglieder einer Organisation ohne Sammelabrechnung bringen ihren
// eigenen Plan mit; ohne actorId (Alt-Aufrufer) zaehlt der Tenant.
async function tenantTier(pool: Pool, tenantId: string, actorId?: string | null): Promise<string> {
  try {
    const { resolveBillingAccountId, readBillingAccount, effectiveTier } = await import("./billing");
    const id = await resolveBillingAccountId(pool, { tenantId, actorId: actorId ?? null });
    const acc = await readBillingAccount(pool, id);
    const t = acc ? effectiveTier(acc) : "free";
    return t && PLAN_DISCOVERY[t] ? t : "free";
  } catch {
    return "free";
  }
}

async function effectiveLimits(pool: Pool, tenantId: string, actorId?: string | null): Promise<DiscoveryLimits> {
  const tier = await tenantTier(pool, tenantId, actorId);
  const plan = PLAN_DISCOVERY[tier] ?? PLAN_DISCOVERY.free!;
  const r = await pool.query<{
    maxScansPerDay: number | null;
    maxCandidatesPerScan: number | null;
  }>(
    `SELECT "maxScansPerDay", "maxCandidatesPerScan"
       FROM "DiscoveryQuotaOverride" WHERE "tenantId" = $1`,
    [tenantId],
  );
  const o = r.rows[0];
  return {
    tier,
    ...plan,
    // Operator-Override: Scans/Tag-Semantik (windowDays 1), wenn gesetzt.
    ...(o?.maxScansPerDay != null
      ? { maxScansPerWindow: o.maxScansPerDay, windowDays: 1 }
      : {}),
    ...(o?.maxCandidatesPerScan != null
      ? { maxCandidatesPerScan: o.maxCandidatesPerScan }
      : {}),
  };
}

/** Firmennamen normalisieren: lowercase, Rechtsformen + Satzzeichen raus.
 *  Dient als Dedup-/Vergleichsschluessel, nie als Anzeige. */
export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(gmbh & co\.? kga?a?|gmbh & co\.? kg|se & co\.? kga?a?|ag & co\.? kg|gmbh|mbh|ag|se|kgaa|kg|ohg|gbr|ug|e\.?\s?k\.?|e\.?\s?v\.?|inc\.?|ltd\.?|co\.?)\b/g, " ")
    .replace(/\(haftungsbeschraenkt\)|\(haftungsbeschränkt\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * URL/Hostname → normierte KERN-Domain (Zielbild-Entscheidung: die
 * Website-Domain IST die Firmen-ID im Discovery-Kontext, weil die
 * HRB+Registergericht-ID der normalen Verarbeitung hier nicht
 * zuverlaessig vorliegt). Normierung: lowercase, www.-Praefix und
 * Sub-Domains runter auf die registrierbare Domain (Heuristik mit
 * den gaengigen Second-Level-TLDs), kein Pfad/Slash/Port.
 * null, wenn keine brauchbare Domain extrahierbar ist.
 */
export function normalizeDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let host = input.trim().toLowerCase();
  try {
    host = new URL(host.startsWith("http") ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu"]);
  const tld = labels[labels.length - 1];
  // Zahl oder IP-Adresse: "47" als Website wird zu 0.0.0.47 und waere die Domain "0.47".
  if (!/^[a-z]/.test(tld)) return null;
  const sld = labels[labels.length - 2];
  const take =
    labels.length > 2 && tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  const core = labels.slice(-take).join(".");
  if (core.length < 4 || core.length > 100) return null;
  return core;
}

/** Discovery-ID = normierte Kern-Domain. Kandidaten ohne Website haben
 *  keine ID und werden nicht aufgenommen (Zielbild: komplett skippen). */
export function discoveryIdFor(c: { domain?: string | null }): string | null {
  return normalizeDomain(c.domain);
}

export type StartScanResult =
  | {
      ok: true;
      scanId: string;
      limits: DiscoveryLimits;
      scansUsedInWindow: number;
      /** Erst-Backlog-Scan: Pro-Parameter, zaehlt nicht gegen Quota. */
      isInitial: boolean;
      /** Effektive Parameter fuer DIESEN Scan (bei isInitial Pro-Level). */
      serpBudget: number;
      maxCandidatesPerScan: number;
    }
  | {
      ok: false;
      reason: "quota" | "radius" | "gebiete";
      limits: DiscoveryLimits;
      scansUsedInWindow: number;
    };

export type RadarLand = "DE" | "AT" | "CH" | "UK" | "NO" | "FI";

export async function startScan(
  pool: Pool,
  args: { tenantId: string; actorId: string; ort: string; radiusKm: number; country?: RadarLand },
): Promise<StartScanResult> {
  await ensureSchema(pool);
  const limits = await effectiveLimits(pool, args.tenantId, args.actorId);

  // Erst-Backlog: noch NIE ein Scan fuer diesen Tenant → grosszuegiger
  // Pro-Level-Lauf, der weder Quota noch Gebiete/Radius-Gates beruehrt.
  const total = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM "DiscoveryScan" WHERE "tenantId" = $1`,
    [args.tenantId],
  );
  const isInitial = (total.rows[0]?.n ?? 0) === 0;

  // Quota-Zaehlung im Plan-Fenster — der Erst-Scan zaehlt nicht mit.
  const used = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM "DiscoveryScan"
      WHERE "tenantId" = $1
        AND "isInitial" = FALSE
        AND kind = 'scan'
        AND "startedAt" >= NOW() - make_interval(days => $2)`,
    [args.tenantId, limits.windowDays],
  );
  const scansUsedInWindow = used.rows[0]?.n ?? 0;

  // Z9 — nur Free wird gedrosselt (Scans je Woche, Radius, Gebiete); bezahlte
  // Plaene und Enterprise haben keine Grenzen, ein Operator-Override (Scans/Tag)
  // greift weiterhin.
  const gedrosselt = limits.tier === "free";
  const override = limits.maxScansPerWindow !== (PLAN_DISCOVERY[limits.tier] ?? PLAN_DISCOVERY.free!).maxScansPerWindow;
  if (!isInitial) {
    if (gedrosselt && args.radiusKm > limits.maxRadiusKm) {
      return { ok: false, reason: "radius", limits, scansUsedInWindow };
    }
    if ((gedrosselt || override) && scansUsedInWindow >= limits.maxScansPerWindow) {
      return { ok: false, reason: "quota", limits, scansUsedInWindow };
    }
    // Gebiete-Gate: verschiedene Orte im 7-Tage-Fenster (Erst-Scan
    // ausgenommen). Ein bereits bescannter Ort ist immer erlaubt.
    // Gebiet = Ort + Land (Neustadt in DE und AT sind zwei Gebiete).
    const orte = await pool.query<{ ort: string }>(
      `SELECT DISTINCT country || '|' || lower(trim(ort)) AS ort FROM "DiscoveryScan"
        WHERE "tenantId" = $1
          AND "isInitial" = FALSE
          AND kind = 'scan'
          AND "startedAt" >= NOW() - interval '7 days'`,
      [args.tenantId],
    );
    const known = new Set(orte.rows.map((r) => r.ort));
    const requested = `${args.country ?? "DE"}|${args.ort.trim().toLowerCase()}`;
    if (gedrosselt && !known.has(requested) && known.size >= limits.maxGebiete) {
      return { ok: false, reason: "gebiete", limits, scansUsedInWindow };
    }
  }

  const effective = isInitial ? INITIAL_SCAN_PARAMS : limits;
  const scanId = createHash("sha256")
    .update(`${args.tenantId}|${args.actorId}|${Date.now()}|${Math.random()}`)
    .digest("hex")
    .slice(0, 24);
  await pool.query(
    `INSERT INTO "DiscoveryScan" ("scanId", "tenantId", "actorId", ort, "radiusKm", "isInitial", country)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      scanId,
      args.tenantId,
      args.actorId,
      args.ort.slice(0, 120),
      args.radiusKm,
      isInitial,
      args.country ?? "DE",
    ],
  );
  return {
    ok: true,
    scanId,
    limits,
    scansUsedInWindow: scansUsedInWindow + (isInitial ? 0 : 1),
    isInitial,
    serpBudget: effective.serpBudget,
    maxCandidatesPerScan: effective.maxCandidatesPerScan,
  };
}

export interface CandidateInput {
  name: string;
  city?: string | null;
  plz?: string | null;
  lat?: number | null;
  lon?: number | null;
  /** Website — Pflicht. Kandidaten ohne verwertbare Domain werden
   *  verworfen (Zielbild: ohne Website keine Beruecksichtigung). */
  domain: string;
  /** Quell-Kategorie (z. B. Google-Places-Kategorie, OSM office-Tag). */
  category?: string | null;
  /** Weitere Quell-Metadaten (Rating, Telefon, …) — roh, klein halten. */
  meta?: Record<string, unknown> | null;
  /** Vom Aufrufer bereits bekannte master-data-ID (Register-Kanal) —
   *  hat Vorrang vor dem Fuzzy-Dedup der Route. */
  masterCompanyId?: string | null;
  source: string;
}

export interface AddCandidatesResult {
  added: number;
  updated: number;
  /** Wegen Kandidaten-Cap des Scans verworfen. */
  capped: number;
  /** Ohne verwertbare Website-Domain verworfen (Zielbild-Regel). */
  skippedNoDomain: number;
  /** discoveryId → masterCompanyId fuer bereits bekannte Firmen. */
  known: Record<string, string>;
}

/**
 * Kandidaten-Batch in den geteilten Bestand mergen. Upsert per
 * discoveryId; vorhandene Zeilen werden nur mit BESSEREN Daten
 * angereichert (COALESCE-Richtung: Bestand gewinnt, Luecken werden
 * gefuellt). masterCompanyIds kommen vom Aufrufer (Dedup-Hook in der
 * Route — master-data-Fuzzy per Dry-Run).
 */
export async function addCandidates(
  pool: Pool,
  args: {
    scanId: string;
    tenantId: string;
    candidates: CandidateInput[];
    masterIds: Map<string, string>;
  },
): Promise<AddCandidatesResult | { error: "scan_not_found" | "cap_exhausted" }> {
  await ensureSchema(pool);
  const scan = await pool.query<{
    tenantId: string;
    candidatesAdded: number;
    isInitial: boolean;
    country: string;
  }>(
    `SELECT "tenantId", "candidatesAdded", "isInitial", country
       FROM "DiscoveryScan" WHERE "scanId" = $1`,
    [args.scanId],
  );
  if (scan.rows.length === 0 || scan.rows[0].tenantId !== args.tenantId) {
    return { error: "scan_not_found" };
  }
  const limits = await effectiveLimits(pool, args.tenantId);
  // Erst-Backlog-Scan laeuft mit Pro-Cap, egal welcher Plan.
  const cap = scan.rows[0].isInitial
    ? INITIAL_SCAN_PARAMS.maxCandidatesPerScan
    : limits.maxCandidatesPerScan;
  const room = cap - scan.rows[0].candidatesAdded;
  if (room <= 0) return { error: "cap_exhausted" };

  const seen = new Set<string>();
  const rows: Array<CandidateInput & { discoveryId: string; nameNormalized: string }> = [];
  let skippedNoDomain = 0;
  for (const c of args.candidates) {
    const name = c.name?.trim();
    if (!name) continue;
    const discoveryId = discoveryIdFor(c);
    if (!discoveryId) {
      skippedNoDomain++;
      continue;
    }
    if (seen.has(discoveryId)) continue;
    seen.add(discoveryId);
    rows.push({
      ...c,
      name: name.slice(0, 300),
      domain: discoveryId,
      discoveryId,
      nameNormalized: normalizeCompanyName(name).slice(0, 300),
    });
  }
  const capped = Math.max(0, rows.length - room);
  const batch = rows.slice(0, room);
  if (batch.length === 0) {
    return { added: 0, updated: 0, capped, skippedNoDomain, known: {} };
  }

  let added = 0;
  let updated = 0;
  const known: Record<string, string> = {};
  for (const r of batch) {
    const masterId =
      r.masterCompanyId ?? args.masterIds.get(r.discoveryId) ?? null;
    if (masterId) known[r.discoveryId] = masterId;
    const res = await pool.query<{ inserted: boolean }>(
      `INSERT INTO "DiscoveredCompany"
         ("discoveryId", name, "nameNormalized", city, plz, lat, lon, domain, category, "metaJson", source, "masterCompanyId", country)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT ("discoveryId") DO UPDATE SET
         city = COALESCE("DiscoveredCompany".city, EXCLUDED.city),
         plz = COALESCE("DiscoveredCompany".plz, EXCLUDED.plz),
         lat = COALESCE("DiscoveredCompany".lat, EXCLUDED.lat),
         lon = COALESCE("DiscoveredCompany".lon, EXCLUDED.lon),
         category = COALESCE("DiscoveredCompany".category, EXCLUDED.category),
         "metaJson" = COALESCE("DiscoveredCompany"."metaJson", EXCLUDED."metaJson"),
         "masterCompanyId" = COALESCE("DiscoveredCompany"."masterCompanyId", EXCLUDED."masterCompanyId"),
         "updatedAt" = NOW()
       RETURNING (xmax = 0) AS inserted`,
      [
        r.discoveryId,
        r.name,
        r.nameNormalized,
        r.city?.trim().slice(0, 120) ?? null,
        r.plz?.trim().slice(0, 10) ?? null,
        r.lat ?? null,
        r.lon ?? null,
        r.domain,
        r.category?.trim().slice(0, 120) ?? null,
        r.meta ? JSON.stringify(r.meta).slice(0, 4000) : null,
        r.source.slice(0, 20),
        masterId,
        scan.rows[0].country ?? "DE",
      ],
    );
    if (res.rows[0]?.inserted) added++;
    else updated++;
  }
  await pool.query(
    `UPDATE "DiscoveryScan" SET "candidatesAdded" = "candidatesAdded" + $2
      WHERE "scanId" = $1`,
    [args.scanId, batch.length],
  );
  return { added, updated, capped, skippedNoDomain, known };
}

// ---- Kanal 3 (Phase 4): Register-Bestand im Umkreis ------------------------
//
// master-data's globale GermanCompany-Tabelle (HRB-basiert) liegt auf
// demselben MPG-Cluster in der DB ava_master_data — nur das
// Datenbank-Segment der URL unterscheidet sich (Muster db-urls.ts).
// Lesender Zugriff mit hartem Pool-Cap 2 (geteiltes
// Verbindungsbudget!).

let masterPool: Pool | null = null;

export function getMasterDataPool(): Pool {
  if (masterPool) return masterPool;
  const url = new URL(loadEnv().DATABASE_URL);
  url.pathname = "/ava_master_data";
  masterPool = new pg.Pool({
    connectionString: url.toString(),
    max: 2,
    idleTimeoutMillis: 30_000,
  });
  masterPool.on("error", (err) => {
    console.warn("[discovery] master-data pool error:", err.message);
  });
  return masterPool;
}

export interface RegisterCandidate {
  companyId: string;
  name: string;
  location: string;
}

/** Registered-Office-Agenten (UK): ab so vielen Firmen je Adresse ist es ein Scheinsitz. */
const UK_AGENTEN_SCHWELLE = envInt("DISCOVERY_UK_AGENT_THRESHOLD", 500);

/** So viele Registerfirmen je Abfrage, und so viele Abfragen je Aufruf. */
const REGISTER_SEITE = 500;
const REGISTER_SEITEN_MAX = 4;
/** Mit Rechtsform groesser lesen: Nur jede hundertste Firma ist eine AG. Bewusst kein Namensfilter in
 *  der Abfrage, der liesse die Datenbank bei seltenen Formen beliebig weit suchen. */
const REGISTER_SEITE_RECHTSFORM = 2000;

/**
 * Leseposition im Register (B28, 2026-12-25): "o:<companyId>" = Firmen mit Sitz in den Orten des
 * Umkreises, "g:<companyId>" = dieselben Amtsgerichtsbezirke, fremder Ortstext. Ohne Position las
 * jeder Aufruf dieselben ersten Zeilen: Waren sie bekannt oder ohne Website, kam nie etwas nach.
 */
type RegisterStand = { phase: "o" | "g"; nach: string };

function registerStand(nach: string | undefined): RegisterStand {
  const m = /^([og]):(.*)$/s.exec(nach ?? "");
  return m ? { phase: m[1] as "o" | "g", nach: m[2]! } : { phase: "o", nach: "" };
}

export interface RegisterSeite {
  candidates: RegisterCandidate[];
  /** Leseposition fuer den naechsten Aufruf; null = der Umkreis ist einmal ganz durchgesehen. */
  naechster: string | null;
}

/**
 * Firmen aus dem globalen Register-Bestand (GermanCompany), deren
 * Sitzort in der uebergebenen Ortsmenge liegt und die im Radar noch
 * NICHT als Kandidat existieren und noch nie in AVA verarbeitet
 * wurden (Proxy: CompanyNameCache). Der Aufrufer (Desktop-Scan)
 * ermittelt anschliessend die Website — ohne Website kein Kandidat
 * (A8).
 */
export async function findRegisterCandidates(
  gatewayPool: Pool,
  placeNames: string[],
  limit: number,
  opts: { country?: RadarLand; outwardCodes?: string[]; nach?: string; rechtsformen?: string[] } = {},
  /** Im Test ersetzbar. */
  masterPool: Pick<Pool, "query"> = getMasterDataPool(),
): Promise<RegisterSeite> {
  await ensureSchema(gatewayPool);
  const country = opts.country ?? "DE";
  const places = [...new Set(placeNames.map((p) => p.trim()).filter(Boolean))];
  if (places.length === 0 && (opts.outwardCodes ?? []).length === 0) return { candidates: [], naechster: null };
  let stand = registerStand(opts.nach);
  const formen = opts.rechtsformen ?? [];
  const seite = formen.length > 0 ? REGISTER_SEITE_RECHTSFORM : REGISTER_SEITE;
  const treffer: RegisterCandidate[] = [];
  let gerichte: string[] | null = null;
  try {
    for (let i = 0; i < REGISTER_SEITEN_MAX; i++) {
      let rows: RegisterCandidate[];
      if (country === "UK") rows = await registerSeiteUk(opts.outwardCodes ?? [], limit, stand.nach, seite);
      else if (stand.phase === "o") rows = await registerSeiteOrte(masterPool, country, places, stand.nach, seite);
      else {
        gerichte ??= await gerichteDerOrte(masterPool, places);
        rows = gerichte.length > 0 ? await registerSeiteGerichte(masterPool, gerichte, places, stand.nach, seite) : [];
      }
      const passende = formen.length > 0 ? rows.filter((x) => formen.includes(rechtsformAusRegisternamen(x.name) ?? "")) : rows;
      const bekannt = await bekannteRegisterfirmen(gatewayPool, passende.map((x) => x.companyId));
      for (const row of passende) {
        if (bekannt.has(row.companyId)) continue;
        treffer.push({ companyId: row.companyId, name: row.name, location: row.location });
        // Genug gefunden: beim naechsten Mal hinter dieser Firma weiterlesen.
        if (treffer.length >= limit) return { candidates: treffer, naechster: `${stand.phase}:${row.companyId}` };
      }
      if (rows.length === seite) {
        stand = { ...stand, nach: rows.at(-1)!.companyId };
        continue;
      }
      // Diese Stufe ist zu Ende. Den Bezirks-Rueckfall gibt es nur fuer DE (AT hat 16 Gerichte,
      // CH ein Amt je Kanton, UK drei Registerstellen).
      if (country === "DE" && stand.phase === "o") {
        stand = { phase: "g", nach: "" };
        continue;
      }
      return { candidates: treffer, naechster: null };
    }
  } catch (err) {
    console.warn("[discovery] register query failed:", err);
  }
  return { candidates: treffer, naechster: `${stand.phase}:${stand.nach}` };
}

/** Firmen mit Sitz in den Orten des Umkreises. Geloeschte und zu loeschende bleiben draussen. */
async function registerSeiteOrte(pool: Pick<Pool, "query">, country: RadarLand, places: string[], nach: string, seite: number): Promise<RegisterCandidate[]> {
  const r = await pool.query<RegisterCandidate>(
    `SELECT "companyId", name, location FROM "GermanCompany"
      WHERE country = $3 AND location = ANY($1::text[]) AND "registerStatus" = 'ACTIVE' AND "companyId" > $4
      ORDER BY "companyId"
      LIMIT $2`,
    [places, seite, country, nach],
  );
  return r.rows;
}

/**
 * A6 (PLAN_FIRMEN_DISCOVERY.md §3) — Gerichtsbezirks-Rueckfall. Die Orts-Treffer sind exakte
 * Freitext-Matches gegen GeoPlace-Namen; Ortsteile und Schreibvarianten ("Porta
 * Westfalica-Barkhausen") fallen durch. Welche Gerichte den Umkreis abdecken, zeigen die Firmen,
 * die exakt passen. Bewusst unscharf (Bezirk ~ Kreis-Skala), deshalb erst danach an der Reihe.
 */
async function gerichteDerOrte(pool: Pick<Pool, "query">, places: string[]): Promise<string[]> {
  const r = await pool.query<{ districtCourt: string | null }>(
    `SELECT "districtCourt" FROM "GermanCompany" WHERE country = 'DE' AND location = ANY($1::text[]) LIMIT 300`,
    [places],
  );
  const n = new Map<string, number>();
  for (const x of r.rows) {
    const c = x.districtCourt?.trim();
    if (c) n.set(c, (n.get(c) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
}

async function registerSeiteGerichte(pool: Pick<Pool, "query">, gerichte: string[], places: string[], nach: string, seite: number): Promise<RegisterCandidate[]> {
  const r = await pool.query<RegisterCandidate>(
    `SELECT "companyId", name, location FROM "GermanCompany"
      WHERE country = 'DE' AND "districtCourt" = ANY($1::text[]) AND NOT (location = ANY($2::text[]))
        AND "registerStatus" = 'ACTIVE' AND "companyId" > $4
      ORDER BY "companyId"
      LIMIT $3`,
    [gerichte, places, seite, nach],
  );
  return r.rows;
}

/**
 * docs/PLAN_RADAR_LAENDER.md (L3): PostTown ist zu grob (London ~1 Mio.), deshalb Outward-Code der
 * Postleitzahl; kein neuer Index auf dem Cluster, dafuer harte Zeitgrenze. Registered-Office-Agenten
 * (Hunderttausende Briefkaesten) werden ueber die Adresshaeufigkeit ausgeschlossen.
 */
async function registerSeiteUk(outwardCodes: string[], limit: number, nach: string, seite: number): Promise<RegisterCandidate[]> {
  const codes = [...new Set(outwardCodes.map((c) => c.trim().toUpperCase()).filter(Boolean))].slice(0, 400);
  if (codes.length === 0) return [];
  const client = await getMasterDataPool().connect();
  try {
    await client.query("SET LOCAL statement_timeout = '8s'");
    const r = await client.query<RegisterCandidate>(
      `WITH kandidaten AS (
         SELECT "companyId", name, location, "zipCode"
           FROM "GermanCompany"
          WHERE country = 'UK' AND "registerStatus" = 'ACTIVE'
            AND "zipCode" LIKE ANY($1::text[]) AND "companyId" > $4
          LIMIT $2
       ),
       adressen AS (
         SELECT location, "zipCode", COUNT(*) AS n FROM "GermanCompany"
          WHERE country = 'UK' AND ("zipCode", location) IN (SELECT "zipCode", location FROM kandidaten)
          GROUP BY 1, 2
       )
       SELECT k."companyId", k.name, k.location
         FROM kandidaten k JOIN adressen a ON a.location = k.location AND a."zipCode" = k."zipCode"
        WHERE a.n < $3
        ORDER BY k."companyId"
        LIMIT $5`,
      [codes.map((c) => `${c} %`), Math.min(2000, limit * 40), UK_AGENTEN_SCHWELLE, nach, seite],
    );
    return r.rows;
  } finally {
    client.release();
  }
}

/** Schon Radar-Treffer oder schon einmal in AVA verarbeitet (CompanyNameCache). */
async function bekannteRegisterfirmen(gatewayPool: Pool, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [known, cached] = await Promise.all([
    gatewayPool.query<{ masterCompanyId: string }>(`SELECT "masterCompanyId" FROM "DiscoveredCompany" WHERE "masterCompanyId" = ANY($1::text[])`, [ids]),
    gatewayPool
      .query<{ companyId: string }>(`SELECT "companyId" FROM "CompanyNameCache" WHERE "companyId" = ANY($1::text[])`, [ids])
      .catch(() => ({ rows: [] as Array<{ companyId: string }> })),
  ]);
  return new Set([...known.rows.map((x) => x.masterCompanyId), ...cached.rows.map((x) => x.companyId)]);
}

/**
 * v0.1.480 — Personen-Radar: Kandidaten OHNE Orts-Scan einspeisen.
 * Buendelt sie in einem taeglichen 'direct'-Scan je Tenant (Audit +
 * Cap-Basis); eigener Tages-Deckel unabhaengig von der Scan-Quota.
 * Danach laufen die Kandidaten durch den NORMALEN Trichter (Profiler,
 * ICP-Match, Radar-Tabelle, Import).
 */
const DIRECT_DAILY_CAP = envInt("DISCOVERY_DIRECT_DAILY_CAP", 50);

export async function addDirectCandidates(
  pool: Pool,
  args: {
    tenantId: string;
    actorId: string;
    source: string;
    candidates: CandidateInput[];
    masterIds: Map<string, string>;
  },
): Promise<AddCandidatesResult | { error: "cap_exhausted" }> {
  await ensureSchema(pool);
  // Heutigen direct-Scan holen/anlegen.
  const existing = await pool.query<{ scanId: string; candidatesAdded: number }>(
    `SELECT "scanId", "candidatesAdded" FROM "DiscoveryScan"
      WHERE "tenantId" = $1 AND kind = 'direct'
        AND "startedAt" >= date_trunc('day', NOW())
      ORDER BY "startedAt" DESC LIMIT 1`,
    [args.tenantId],
  );
  let scanId: string;
  let usedToday = 0;
  if (existing.rows.length > 0) {
    scanId = existing.rows[0]!.scanId;
    usedToday = existing.rows[0]!.candidatesAdded;
  } else {
    scanId = createHash("sha256")
      .update(`direct|${args.tenantId}|${Date.now()}|${Math.random()}`)
      .digest("hex")
      .slice(0, 24);
    await pool.query(
      `INSERT INTO "DiscoveryScan" ("scanId", "tenantId", "actorId", ort, "radiusKm", kind)
       VALUES ($1, $2, $3, $4, 0, 'direct')`,
      [scanId, args.tenantId, args.actorId, args.source.slice(0, 120)],
    );
  }
  if (usedToday >= DIRECT_DAILY_CAP) return { error: "cap_exhausted" };
  const room = DIRECT_DAILY_CAP - usedToday;
  return addCandidates(pool, {
    scanId,
    tenantId: args.tenantId,
    candidates: args.candidates.slice(0, room),
    masterIds: args.masterIds,
  }) as Promise<AddCandidatesResult | { error: "cap_exhausted" }>;
}

/** ALLE Entscheidungen eines Nutzers loeschen (Werksreset): ignorierte
 *  und importierte Firmen tauchen danach wieder als offene Kandidaten
 *  auf. Der geteilte Bestand (DiscoveredCompany) bleibt unberuehrt. */
export async function clearDecisions(
  pool: Pool,
  userId: string,
): Promise<{ deleted: number }> {
  await ensureSchema(pool);
  const r = await pool.query(
    `DELETE FROM "DiscoveryDecision" WHERE "userId" = $1`,
    [userId],
  );
  return { deleted: r.rowCount ?? 0 };
}

/** Juengste Verwerf-Entscheidungen MIT Grund (Feedback-Loop Phase 4):
 *  fliessen als Nutzer-Praeferenzen in den Match-Prompt ein. */
export async function listDismissedWithReasons(
  pool: Pool,
  userId: string,
  limit: number,
): Promise<Array<{ discoveryId: string; name: string; reason: string; decidedAt: string }>> {
  await ensureSchema(pool);
  const r = await pool.query(
    `SELECT dd."discoveryId", dc.name, dd.reason, dd."decidedAt"
       FROM "DiscoveryDecision" dd
       JOIN "DiscoveredCompany" dc ON dc."discoveryId" = dd."discoveryId"
      WHERE dd."userId" = $1 AND dd.decision = 'dismissed'
        AND dd.reason IS NOT NULL AND length(trim(dd.reason)) > 0
      ORDER BY dd."decidedAt" DESC
      LIMIT $2`,
    [userId, limit],
  );
  return r.rows.map((row) => ({
    discoveryId: row.discoveryId,
    name: row.name,
    reason: row.reason,
    decidedAt: new Date(row.decidedAt).toISOString(),
  }));
}

export type SaveProfileResult =
  | { saved: true }
  | { skipped: "fresh"; profiledAt: string }
  | { error: "not_found" };

/**
 * Mini-Profil (Phase 2) speichern. Setzt profiledAt = NOW() und baut
 * den deutschen tsvector fuer die BM25-Suche (Phase 3).
 *
 * Verarbeitungs-Sperre A9: Ist bereits ein Profil juenger als 6 Monate
 * vorhanden, wird NICHT ueberschrieben — der Aufrufer bekommt
 * {skipped: "fresh"} samt Zeitstempel. So koennen sich mehrere Nutzer
 * nicht gegenseitig Verarbeitungs-Kosten verursachen.
 */
export async function saveProfile(
  pool: Pool,
  args: {
    discoveryId: string;
    profileJson: Record<string, unknown>;
    profileText: string;
    embedding: number[] | null;
    /** Wurde dabei das Impressum gelesen? Fehlt: nicht festgestellt (aeltere Desktop-Version, Einseiter). */
    impressum?: ImpressumStand;
  },
): Promise<SaveProfileResult> {
  await ensureSchema(pool);
  const updated = await pool.query(
    `UPDATE "DiscoveredCompany" SET
       "profileJson" = $2,
       "profileText" = $3,
       tsv = to_tsvector('german', left($3, 20000)),
       embedding = $4,
       "profiledAt" = NOW(),
       "updatedAt" = NOW(),
       "metaJson" = NULLIF((COALESCE("metaJson", '{}'::jsonb) - 'profilFehler' - 'impressum') || $5::jsonb, '{}'::jsonb)
     WHERE "discoveryId" = $1
       AND ("profiledAt" IS NULL OR "profiledAt" < NOW() - INTERVAL '6 months')`,
    [
      args.discoveryId,
      JSON.stringify(args.profileJson).slice(0, 8000),
      args.profileText.slice(0, 20000),
      args.embedding,
      JSON.stringify(args.impressum ? { impressum: impressumVermerk(args.impressum) } : {}),
    ],
  );
  if ((updated.rowCount ?? 0) > 0) return { saved: true };
  const existing = await pool.query<{ profiledAt: Date | null }>(
    `SELECT "profiledAt" FROM "DiscoveredCompany" WHERE "discoveryId" = $1`,
    [args.discoveryId],
  );
  if (existing.rows.length === 0) return { error: "not_found" };
  const at = existing.rows[0].profiledAt;
  return { skipped: "fresh", profiledAt: at ? at.toISOString() : "" };
}

/** Wie lange ein dauerhafter Profil-Fehler (robots.txt, keine Firmen-Website)
 *  den Kandidaten aus dem Profil-Backlog nimmt. Danach wird er neu versucht. */
export const PROFIL_FEHLER_SPERRE_TAGE = 30;

/**
 * Pause nach einem Profil-Fehler in Tagen: dauerhafte Gruende 30, sonst wachsend mit der Zahl der
 * Fehlversuche (1, 7, 30). Der Bestand ist geteilt: Ohne Pause versuchte jeder Rechner nach jedem
 * Start dieselben toten Websites, und die frischen Funde warteten dahinter (echte Suche 2026-12-25:
 * 287 Firmen, fast nur alte Fehlschlaege). Aussetzer des KI-Modells zaehlen nicht als Versuch.
 */
const PROFIL_FEHLER_PAUSE = `(CASE
    WHEN COALESCE((dc."metaJson"->'profilFehler'->>'dauerhaft')::boolean, FALSE) THEN ${PROFIL_FEHLER_SPERRE_TAGE}
    WHEN (dc."metaJson"->'profilFehler'->>'grund') ~ '^KI' THEN 0
    WHEN COALESCE((dc."metaJson"->'profilFehler'->>'versuche')::int, 1) <= 1 THEN 1
    WHEN (dc."metaJson"->'profilFehler'->>'versuche')::int = 2 THEN 7
    ELSE ${PROFIL_FEHLER_SPERRE_TAGE}
  END)`;

/**
 * PM-2026-0046 (Patrick): Kandidaten, deren Website sich nicht lesen laesst,
 * standen in den Leads ewig auf "noch nicht gelesen", und jeder Rechner
 * versuchte es nach jedem Neustart erneut. Der Grund liegt jetzt am Kandidaten
 * (metaJson.profilFehler); dauerhafte Gruende sperren den Backlog fuer
 * PROFIL_FEHLER_SPERRE_TAGE. updatedAt bleibt unberuehrt (Sortierung der Liste).
 */
export async function profilFehlerMerken(
  pool: Pool,
  args: { discoveryId: string; grund: string; dauerhaft: boolean },
): Promise<boolean> {
  await ensureSchema(pool);
  const r = await pool.query(
    `UPDATE "DiscoveredCompany"
        SET "metaJson" = COALESCE("metaJson", '{}'::jsonb)
              || jsonb_build_object('profilFehler', jsonb_build_object('grund', $2::text, 'dauerhaft', $3::boolean, 'am', NOW(),
                   'versuche', COALESCE(("metaJson"->'profilFehler'->>'versuche')::int, 0) + CASE WHEN $2::text ~ '^KI' THEN 0 ELSE 1 END))
      WHERE "discoveryId" = $1 AND "profiledAt" IS NULL`,
    [args.discoveryId, args.grund.slice(0, 200), args.dauerhaft],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Was die App ueber das Impressum eines Kandidaten herausgefunden hat. */
export interface ImpressumStand {
  gelesen: boolean;
  /** Warum nicht („kein Impressum gefunden“). */
  grund?: string | null;
}
const impressumVermerk = (i: ImpressumStand) => ({ gelesen: i.gelesen, ...(i.gelesen || !i.grund ? {} : { grund: i.grund.slice(0, 200) }), am: new Date().toISOString() });

/**
 * PM-2026-0085 (Patrick, 2026-12-26): „Rechtsform nicht erkennbar“ stand auch bei Firmen, deren Impressum
 * nie gelesen wurde. Mini-Profile aus der Zeit vor B33 kennen den Namen aus dem Impressum nicht, und sechs
 * Monate lang entsteht kein neues. Die App holt das ohne KI-Modell nach und meldet hier, was sie fand.
 * profiledAt und updatedAt bleiben unberuehrt. false = unbekannter Kandidat oder noch kein Profil.
 */
export async function impressumMerken(pool: Pool, args: { discoveryId: string; firmenname?: string | null } & ImpressumStand): Promise<boolean> {
  await ensureSchema(pool);
  const firmenname = args.gelesen ? (args.firmenname ?? "").trim().slice(0, 200) : "";
  const r = await pool.query(
    `UPDATE "DiscoveredCompany"
        SET "metaJson" = COALESCE("metaJson", '{}'::jsonb) || $2::jsonb,
            "profileJson" = CASE WHEN $3::text = '' THEN "profileJson" ELSE COALESCE("profileJson", '{}'::jsonb) || jsonb_build_object('firmenname', $3::text) END
      WHERE "discoveryId" = $1 AND "profiledAt" IS NOT NULL`,
    [args.discoveryId, JSON.stringify({ impressum: impressumVermerk(args) }), firmenname],
  );
  return (r.rowCount ?? 0) > 0;
}

export interface CandidateRow {
  discoveryId: string;
  name: string;
  /** Land des Kandidaten (DE | AT | CH | UK). */
  country: string;
  city: string | null;
  plz: string | null;
  lat: number | null;
  lon: number | null;
  domain: string;
  category: string | null;
  source: string;
  masterCompanyId: string | null;
  profiledAt: string | null;
  /** Warum es kein Mini-Profil gibt; nur beim Seitenabruf und beim Nachschlagen. */
  profilFehler?: string | null;
  decision: string | null;
  /** Nur bei withProfiles=true befuellt (Match-Lauf, Phase 3). */
  profileJson?: Record<string, unknown> | null;
  /** Firmenname laut Impressum (Mini-Profil); nur beim Seitenabruf. */
  impressumName?: string;
  /** Impressum gelesen? null = noch nicht geprueft; nur beim Seitenabruf. */
  impressumGelesen?: boolean | null;
  impressumGrund?: string;
  profileText?: string | null;
  embedding?: number[] | null;
}

/** Entscheidungen (imported/dismissed) fuer einen Nutzer upserten.
 *  Idempotent; eine neue Entscheidung ueberschreibt die alte. */
export async function saveDecisions(
  pool: Pool,
  args: {
    userId: string;
    decisions: Array<{ discoveryId: string; decision: "imported" | "dismissed"; reason?: string | null }>;
  },
): Promise<{ saved: number }> {
  await ensureSchema(pool);
  let saved = 0;
  for (const d of args.decisions) {
    const r = await pool.query(
      `INSERT INTO "DiscoveryDecision" ("userId", "discoveryId", decision, reason)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ("userId", "discoveryId") DO UPDATE SET
         decision = EXCLUDED.decision,
         reason = EXCLUDED.reason,
         "decidedAt" = NOW()`,
      [args.userId, d.discoveryId, d.decision, d.reason?.slice(0, 500) ?? null],
    );
    saved += r.rowCount ?? 0;
  }
  return { saved };
}

/**
 * „Ignorieren“ zuruecknehmen (PM-2026-0079): Die Firmen sind fuer diesen Nutzer wieder offen. Nur
 * ignorierte; ein Import laesst sich so nicht ungeschehen machen.
 */
export async function ignorierteZurueckholen(pool: Pool, args: { userId: string; discoveryIds: string[] }): Promise<{ zurueckgeholt: number }> {
  await ensureSchema(pool);
  const r = await pool.query(
    `DELETE FROM "DiscoveryDecision" WHERE "userId" = $1 AND decision = 'dismissed' AND "discoveryId" = ANY($2::text[])`,
    [args.userId, args.discoveryIds],
  );
  return { zurueckgeholt: r.rowCount ?? 0 };
}

/** Kandidaten im Radius (oder alle neuesten), mit der Entscheidung des
 *  anfragenden Nutzers gejoint. Default: bereits ENTSCHIEDENE
 *  (importiert/verworfen) fliegen raus — Zielbild: die Kandidaten-
 *  Tabelle zeigt nur Offenes und macht nach einer Entscheidung Platz. */
/** v0.1.638 — Anzahl offener (unentschiedener) Kandidaten des Nutzers;
 *  Grundlage fuer den konfigurierbaren Radar-Deckel im Desktop. */
export async function countOpenCandidates(pool: Pool, userId: string): Promise<{ offen: number; ohneProfil: number }> {
  await ensureSchema(pool);
  const r = await pool.query<{ offen: number; ohneprofil: number }>(
    `SELECT COUNT(*)::int AS offen,
            COUNT(*) FILTER (WHERE dc."profiledAt" IS NULL)::int AS ohneprofil
       FROM "DiscoveredCompany" dc
       LEFT JOIN "DiscoveryDecision" dd
         ON dd."discoveryId" = dc."discoveryId" AND dd."userId" = $1
      WHERE dd.decision IS NULL`,
    [userId],
  );
  return { offen: r.rows[0]?.offen ?? 0, ohneProfil: r.rows[0]?.ohneprofil ?? 0 };
}

export async function listCandidates(
  pool: Pool,
  args: {
    userId: string;
    lat?: number;
    lon?: number;
    radiusKm?: number;
    limit: number;
    includeDecided?: boolean;
    /** Profil-Text + Embedding mitliefern (Match-Lauf). Impliziert
     *  "nur profilierte Kandidaten". */
    withProfiles?: boolean;
    /** v0.1.636 — nur unprofilierte Kandidaten (Profil-Worker-Backlog). */
    withoutProfiles?: boolean;
    /** docs/PLAN_RADAR_LAENDER.md: nur Kandidaten dieses Landes. */
    country?: RadarLand;
    /** Kandidaten dieser Quelle auslassen (z. B. personen-radar). */
    excludeSource?: string;
  },
): Promise<CandidateRow[]> {
  await ensureSchema(pool);
  const params: unknown[] = [args.userId];
  const conditions: string[] = [];
  if (args.excludeSource) {
    params.push(args.excludeSource);
    conditions.push(`dc.source <> $${params.length}`);
  }
  if (args.country) {
    params.push(args.country);
    conditions.push(`dc.country = $${params.length}`);
  }
  if (!args.includeDecided) {
    conditions.push("dd.decision IS NULL");
  }
  if (args.withProfiles) {
    conditions.push(`dc."profiledAt" IS NOT NULL`);
  }
  if (args.withoutProfiles && !args.withProfiles) {
    conditions.push(`dc."profiledAt" IS NULL`);
    conditions.push(
      `(dc."metaJson"->'profilFehler' IS NULL
            OR (dc."metaJson"->'profilFehler'->>'am')::timestamptz <= NOW() - ${PROFIL_FEHLER_PAUSE} * INTERVAL '1 day')`,
    );
  }
  if (
    args.lat !== undefined &&
    args.lon !== undefined &&
    args.radiusKm !== undefined
  ) {
    const latDelta = args.radiusKm / 111;
    const lonDelta =
      args.radiusKm / (111 * Math.max(0.2, Math.cos((args.lat * Math.PI) / 180)));
    params.push(
      args.lat - latDelta,
      args.lat + latDelta,
      args.lon - lonDelta,
      args.lon + lonDelta,
    );
    // Kandidaten OHNE Koordinaten (v. a. Register-Kanal: nur Sitzort-
    // Name) duerfen nicht stillschweigend am Geo-Filter scheitern —
    // NULL BETWEEN waere NULL und die Zeile fiele raus, obwohl sie aus
    // einem ortsgebundenen Scan stammt. Der LLM-Match sieht den Ort im
    // Profil und kann selbst abwerten.
    conditions.push(
      `((dc.lat BETWEEN $${params.length - 3} AND $${params.length - 2} AND dc.lon BETWEEN $${params.length - 1} AND $${params.length}) OR dc.lat IS NULL)`,
    );
  }
  params.push(args.limit);
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const profileCols = args.withProfiles
    ? `, dc."profileJson", dc."profileText", dc.embedding`
    : "";
  const r = await pool.query(
    `SELECT dc."discoveryId", dc.name, dc.country, dc.city, dc.plz, dc.lat, dc.lon,
            dc.domain, dc.category, dc.source, dc."masterCompanyId",
            dc."profiledAt", dd.decision${profileCols}
       FROM "DiscoveredCompany" dc
       LEFT JOIN "DiscoveryDecision" dd
         ON dd."discoveryId" = dc."discoveryId" AND dd."userId" = $1
      ${where}
      ORDER BY ${args.withoutProfiles && !args.withProfiles ? `(dc."metaJson"->'profilFehler') IS NOT NULL, ` : ""}dc."updatedAt" DESC
      LIMIT $${params.length}`,
    params,
  );
  return r.rows.map((row) => ({
    discoveryId: row.discoveryId,
    name: row.name,
    country: row.country ?? "DE",
    city: row.city,
    plz: row.plz,
    lat: row.lat,
    lon: row.lon,
    domain: row.domain,
    category: row.category,
    source: row.source,
    masterCompanyId: row.masterCompanyId,
    profiledAt: row.profiledAt ? new Date(row.profiledAt).toISOString() : null,
    decision: row.decision,
    ...(args.withProfiles
      ? {
          profileJson: row.profileJson ?? null,
          profileText: row.profileText ?? null,
          embedding: row.embedding ?? null,
        }
      : {}),
  }));
}

// LinkedIn-Leads (docs/PLAN_LINKEDIN_LEADS.md L1): Personen, die auf einen beobachteten
// Post reagiert oder kommentiert haben, je Tenant. Einheit ist die Person mit Anlass;
// die Firma haengt als Kontext dran (Domain = Discovery-ID, Mini-Profil ueber
// DiscoveredCompany). Kein ICP-Tor: der Score wird nur gespiegelt.
//
// Aufbewahrung: offene/ungeklaerte Leads verfallen nach AUFBEWAHRUNG_TAGE (Verhaltens-
// daten Unbeteiligter, PLAN_LINKEDIN_WATCHLIST §8.2). Uebernommene und ignorierte
// bleiben als Protokoll, Kommentartexte werden beim Ignorieren geleert.

import { createHash } from "node:crypto";
import type { Pool } from "pg";

export const AUFBEWAHRUNG_TAGE = 90;

export type LeadStatus = "offen" | "uebernommen" | "ignoriert" | "ungeklaert";

export interface LeadEingabe {
  postUrl: string;
  postTitel?: string | null;
  personName: string | null;
  profileUrl: string;
  headline?: string | null;
  rolle?: string | null;
  aktivitaet: "reaction" | "comment";
  reactionType?: string | null;
  kommentar?: string | null;
  firmaDomain?: string | null;
  firmaName?: string | null;
  konfidenz?: number | null;
  /** ungeklaert = keine belastbare Firma (kein Raten). */
  status?: "offen" | "ungeklaert";
  grund?: string | null;
}

export interface LeadZeile {
  id: string;
  postUrl: string;
  postTitel: string | null;
  personName: string | null;
  profileUrl: string;
  headline: string | null;
  rolle: string | null;
  aktivitaet: string;
  reactionType: string | null;
  kommentar: string | null;
  firmaDomain: string | null;
  firmaName: string | null;
  companyId: string | null;
  konfidenz: number | null;
  status: LeadStatus;
  grund: string | null;
  ignoriertGrund: string | null;
  personId: string | null;
  uebernommenAt: string | null;
  /** Leads gelten je Organisation: wer uebernommen/ignoriert hat (Name oder E-Mail aus der Mitgliederliste). */
  uebernommenVon: string | null;
  ignoriertVon: string | null;
  /** Ein Kollege hat dieselbe Person (aus seinem Lead) bereits uebernommen. */
  kollegeUebernommen: string | null;
  actorId: string | null;
  createdAt: string;
  /** Aus DiscoveredCompany (Mini-Profil), wenn vorhanden. */
  firmaOrt: string | null;
  firmaPlz: string | null;
  firmaBranche: string | null;
  firmaKurz: string | null;
  /** Warum das Mini-Profil fehlt (robots.txt, keine Firmen-Website …), falls bekannt. */
  firmaProfilFehler: string | null;
  masterCompanyId: string | null;
  /** Wie oft dieselbe Person insgesamt reagiert hat (ueber alle Posts). */
  reaktionen: number;
}

let schemaReady = false;

export async function ensureLeadsSchema(pool: Pool): Promise<void> {
  if (schemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "LinkedInLead" (
      "id"            TEXT PRIMARY KEY,
      "tenantId"      TEXT NOT NULL,
      "actorId"       TEXT,
      "postUrl"       TEXT NOT NULL,
      "postTitel"     TEXT,
      "personName"    TEXT,
      "profileUrl"    TEXT NOT NULL,
      "headline"      TEXT,
      "rolle"         TEXT,
      "aktivitaet"    TEXT NOT NULL,
      "reactionType"  TEXT,
      "kommentar"     TEXT,
      "firmaDomain"   TEXT,
      "firmaName"     TEXT,
      "companyId"     TEXT,
      "konfidenz"     DOUBLE PRECISION,
      "status"        TEXT NOT NULL DEFAULT 'offen',
      "grund"         TEXT,
      "ignoriertGrund" TEXT,
      "personId"      TEXT,
      "uebernommenAt" TIMESTAMPTZ,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "loeschenAb"    TIMESTAMPTZ
    );
    -- 2026-10-22 (Feedback Patrick): Leads gehoeren dem Nutzer, dessen AVA den Post beobachtet;
    -- dieselbe Person darf bei zwei Kollegen je ein Lead sein. Alter Org-weiter Index weicht.
    DROP INDEX IF EXISTS "LinkedInLead_tenant_person_post_idx";
    CREATE UNIQUE INDEX IF NOT EXISTS "LinkedInLead_tenant_actor_person_post_idx"
      ON "LinkedInLead" ("tenantId", "actorId", "profileUrl", "postUrl");
    CREATE INDEX IF NOT EXISTS "LinkedInLead_tenant_status_idx"
      ON "LinkedInLead" ("tenantId", "status", "createdAt" DESC);
    ALTER TABLE "LinkedInLead" ADD COLUMN IF NOT EXISTS "uebernommenVon" TEXT;
    ALTER TABLE "LinkedInLead" ADD COLUMN IF NOT EXISTS "ignoriertVon" TEXT;
  `);
  schemaReady = true;
}

function leadId(tenantId: string, actorId: string | null, profileUrl: string, postUrl: string): string {
  return createHash("sha256").update(`${tenantId}|${actorId ?? ""}|${profileUrl}|${postUrl}`).digest("hex").slice(0, 24);
}

/** Leads eines Laufs ablegen; je (Nutzer, Person, Post) genau einer. Vorhandene bleiben unveraendert,
 *  ausser ein bisher ungeklaerter Lead bekommt jetzt eine Firma. */
export async function leadsAblegen(pool: Pool, tenantId: string, actorId: string | null, leads: LeadEingabe[]): Promise<{ neu: number; aktualisiert: number; vorhanden: number; ids: Array<{ profileUrl: string; postUrl: string; id: string; neu: boolean }> }> {
  await ensureLeadsSchema(pool);
  let neu = 0;
  let aktualisiert = 0;
  let vorhanden = 0;
  // 2026-10-31: IDs zurueckgeben, damit der Desktop das Workflow-Ereignis linkedin.lead
  // mit leadId ausloesen kann (linkedin_lead_uebernehmen braucht sie).
  const ids: Array<{ profileUrl: string; postUrl: string; id: string; neu: boolean }> = [];
  for (const l of leads) {
    const id = leadId(tenantId, actorId, l.profileUrl, l.postUrl);
    const status = l.status ?? (l.firmaDomain ? "offen" : "ungeklaert");
    const r = await pool.query<{ eingefuegt: boolean; aktualisiert: boolean }>(
      `INSERT INTO "LinkedInLead" ("id", "tenantId", "actorId", "postUrl", "postTitel", "personName", "profileUrl", "headline", "rolle",
                                   "aktivitaet", "reactionType", "kommentar", "firmaDomain", "firmaName", "konfidenz", "status", "grund", "loeschenAb")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NOW() + ($18 || ' days')::interval)
       ON CONFLICT ("tenantId", "actorId", "profileUrl", "postUrl") DO UPDATE SET
         "firmaDomain" = COALESCE("LinkedInLead"."firmaDomain", EXCLUDED."firmaDomain"),
         "firmaName"   = COALESCE("LinkedInLead"."firmaName", EXCLUDED."firmaName"),
         "rolle"       = COALESCE("LinkedInLead"."rolle", EXCLUDED."rolle"),
         "konfidenz"   = COALESCE("LinkedInLead"."konfidenz", EXCLUDED."konfidenz"),
         "postTitel"   = COALESCE("LinkedInLead"."postTitel", EXCLUDED."postTitel"),
         "status"      = CASE WHEN "LinkedInLead"."status" = 'ungeklaert' AND EXCLUDED."firmaDomain" IS NOT NULL THEN 'offen' ELSE "LinkedInLead"."status" END,
         "updatedAt"   = NOW()
       RETURNING (xmax = 0) AS eingefuegt,
                 (xmax <> 0 AND "LinkedInLead"."status" = 'offen' AND "LinkedInLead"."firmaDomain" IS NOT NULL) AS aktualisiert`,
      [id, tenantId, actorId, l.postUrl, l.postTitel ?? null, l.personName, l.profileUrl, l.headline ?? null, l.rolle ?? null,
       l.aktivitaet, l.reactionType ?? null, l.kommentar?.slice(0, 200) ?? null, l.firmaDomain ?? null, l.firmaName ?? null, l.konfidenz ?? null, status, l.grund ?? null, String(AUFBEWAHRUNG_TAGE)],
    );
    if (r.rows[0]?.eingefuegt) neu++;
    else if (r.rows[0]?.aktualisiert) aktualisiert++;
    else vorhanden++;
    ids.push({ profileUrl: l.profileUrl, postUrl: l.postUrl, id, neu: !!r.rows[0]?.eingefuegt });
  }
  return { neu, aktualisiert, vorhanden, ids };
}

/** Abgelaufene offene/ungeklaerte Leads entfernen (bei jedem Listenaufruf, billig). */
async function aufraeumen(pool: Pool, tenantId: string): Promise<void> {
  await pool.query(`DELETE FROM "LinkedInLead" WHERE "tenantId" = $1 AND "status" IN ('offen', 'ungeklaert') AND "loeschenAb" < NOW()`, [tenantId]).catch(() => undefined);
}

// ---- Lead schon als Kontakt im Bestand (PM-2026-0063) -------------------------------------------
// Nimmt ein Nutzer die Firma auf anderem Weg auf (Chat, Import) und die Person des Leads ist dort
// danach Kontakt, stand am Lead weiter keine Firma. Der Abgleich traegt Firma und Person nach; der
// Lead bleibt "offen" (die Reaktion hat vielleicht noch niemand gesehen), zeigt aber "Firma
// bestaetigt", und die Uebernahme geht ohne Suche. Bedingung: Die Person ist bei der Firma aktuell
// beschaeftigt UND die eigene Organisation hat sie dort selbst beobachtet (also die Firma selbst
// aufbereitet); Kontakte aus dem Bestand anderer Organisationen zaehlen nicht.

export interface KontaktTreffer {
  personId: string;
  companyId: string;
  profilUrl: string;
}

/** Welche offenen Leads einen Kontakt im eigenen Bestand haben (reine Zuordnung, ohne Datenbank). */
export function abgleichPlan(leads: Array<{ id: string; profileUrl: string }>, kontakte: KontaktTreffer[]): Array<{ id: string; personId: string; companyId: string }> {
  const jeSlug = new Map<string, KontaktTreffer>();
  for (const k of kontakte) {
    const slug = profilSlug(k.profilUrl);
    if (slug && !jeSlug.has(slug)) jeSlug.set(slug, k);
  }
  const out: Array<{ id: string; personId: string; companyId: string }> = [];
  for (const l of leads) {
    const k = jeSlug.get(profilSlug(l.profileUrl) ?? "");
    if (k) out.push({ id: l.id, personId: k.personId, companyId: k.companyId });
  }
  return out;
}

const ABGLEICH_ABSTAND_MS = 10 * 60_000;
const letzterAbgleich = new Map<string, number>();

/** Abgleich je Organisation, hoechstens alle zehn Minuten; Fehler bleiben folgenlos (Liste kommt trotzdem). */
export async function leadsAbgleichen(pool: Pool, tenantId: string, kontaktPool: Pool, jetzt = Date.now()): Promise<number> {
  if (jetzt - (letzterAbgleich.get(tenantId) ?? 0) < ABGLEICH_ABSTAND_MS) return 0;
  letzterAbgleich.set(tenantId, jetzt);
  const offen = await pool.query<{ id: string; profileUrl: string }>(
    `SELECT id, "profileUrl" FROM "LinkedInLead" WHERE "tenantId" = $1 AND status IN ('offen', 'ungeklaert') AND "personId" IS NULL ORDER BY "createdAt" DESC LIMIT 200`,
    [tenantId],
  );
  const schluessel = [...new Set(offen.rows.map((l) => profilSlug(l.profileUrl)).filter((x): x is string => Boolean(x)))].map((slug) => `url:https://www.linkedin.com/in/${slug}`);
  if (schluessel.length === 0) return 0;
  // Wie beim Anlegen von Personen: ueber den Identitaetsschluessel des Profils.
  const kontakte = await kontaktPool.query<KontaktTreffer>(
    `SELECT DISTINCT ON (f."entityId") f."entityId" AS "personId", e."companyId", substring(f.value from 5) AS "profilUrl"
       FROM "Fact" f
       JOIN "Employment" e ON e."personId" = f."entityId" AND e."isCurrent"
      WHERE f."entityType" = 'PERSON' AND f.field = 'identityKey' AND f.status = 'ACTIVE' AND lower(f.value) = ANY($1::text[])
        AND EXISTS (SELECT 1 FROM "Observation" o WHERE o."personId" = f."entityId" AND o."companyId" = e."companyId" AND o."tenantId" = $2)
      ORDER BY f."entityId", e."lastSeen" DESC`,
    [schluessel.map((k) => k.toLowerCase()), tenantId],
  );
  const plan = abgleichPlan(offen.rows, kontakte.rows);
  for (const p of plan) {
    await pool.query(
      `UPDATE "LinkedInLead" SET "companyId" = $3, "personId" = $4, status = 'offen', "updatedAt" = NOW()
        WHERE "tenantId" = $1 AND id = $2 AND status IN ('offen', 'ungeklaert') AND "personId" IS NULL`,
      [tenantId, p.id, p.companyId, p.personId],
    );
  }
  return plan.length;
}

export async function leadsListe(pool: Pool, tenantId: string, q: { status?: LeadStatus | "alle"; postUrl?: string; nurKommentare?: boolean; seite: number; groesse: number; actorId?: string | null }): Promise<{ gesamt: number; items: LeadZeile[] }> {
  await ensureLeadsSchema(pool);
  await aufraeumen(pool, tenantId);
  const params: unknown[] = [tenantId];
  const bed: string[] = [`l."tenantId" = $1`];
  // Standard: nur die eigenen Leads (Post von der eigenen AVA beobachtet); actorId null = alle der Organisation.
  if (q.actorId) { params.push(q.actorId); bed.push(`l."actorId" = $${params.length}`); }
  if (q.status && q.status !== "alle") { params.push(q.status); bed.push(`l."status" = $${params.length}`); }
  else if (!q.status) bed.push(`l."status" IN ('offen', 'ungeklaert')`);
  if (q.postUrl) { params.push(q.postUrl); bed.push(`l."postUrl" = $${params.length}`); }
  if (q.nurKommentare) bed.push(`l."aktivitaet" = 'comment'`);
  const where = bed.join(" AND ");
  const n = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM "LinkedInLead" l WHERE ${where}`, params);
  params.push(q.groesse, (q.seite - 1) * q.groesse);
  const rows = await pool.query<Record<string, unknown>>(
    `SELECT l.*, dc."city" AS "firmaOrt", dc."plz" AS "firmaPlz", dc."masterCompanyId",
            dc."profileJson"->>'branche' AS "firmaBranche", dc."profileJson"->>'kurzbeschreibung' AS "firmaKurz",
            dc."metaJson"->'profilFehler'->>'grund' AS "firmaProfilFehler",
            (SELECT COUNT(*) FROM "LinkedInLead" x WHERE x."tenantId" = l."tenantId" AND x."profileUrl" = l."profileUrl")::int AS "reaktionen",
            COALESCE(mu."name", mu."email") AS "uebernommenVonName", COALESCE(mi."name", mi."email") AS "ignoriertVonName",
            (SELECT COALESCE(m2."name", m2."email", y."uebernommenVon") FROM "LinkedInLead" y LEFT JOIN "TenantMember" m2 ON m2."actorId" = y."uebernommenVon"
              WHERE y."tenantId" = l."tenantId" AND y."profileUrl" = l."profileUrl" AND y."status" = 'uebernommen' AND y."id" <> l."id" LIMIT 1) AS "kollegeUebernommen"
       FROM "LinkedInLead" l
       LEFT JOIN "DiscoveredCompany" dc ON dc."discoveryId" = l."firmaDomain"
       LEFT JOIN "TenantMember" mu ON mu."actorId" = l."uebernommenVon"
       LEFT JOIN "TenantMember" mi ON mi."actorId" = l."ignoriertVon"
      WHERE ${where}
      ORDER BY (l."aktivitaet" = 'comment') DESC, l."createdAt" DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { gesamt: Number(n.rows[0]?.n ?? 0), items: rows.rows.map(zeile) };
}

function zeile(r: Record<string, unknown>): LeadZeile {
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : null);
  return {
    id: String(r.id),
    postUrl: String(r.postUrl),
    postTitel: s("postTitel"),
    personName: s("personName"),
    profileUrl: String(r.profileUrl),
    headline: s("headline"),
    rolle: s("rolle"),
    aktivitaet: String(r.aktivitaet),
    reactionType: s("reactionType"),
    kommentar: s("kommentar"),
    firmaDomain: s("firmaDomain"),
    firmaName: s("firmaName"),
    companyId: s("companyId"),
    konfidenz: typeof r.konfidenz === "number" ? r.konfidenz : null,
    status: String(r.status) as LeadStatus,
    grund: s("grund"),
    ignoriertGrund: s("ignoriertGrund"),
    personId: s("personId"),
    uebernommenAt: iso(r.uebernommenAt),
    uebernommenVon: s("uebernommenVonName") ?? s("uebernommenVon"),
    ignoriertVon: s("ignoriertVonName") ?? s("ignoriertVon"),
    kollegeUebernommen: s("kollegeUebernommen"),
    actorId: s("actorId"),
    createdAt: iso(r.createdAt) ?? new Date().toISOString(),
    firmaOrt: s("firmaOrt"),
    firmaPlz: s("firmaPlz"),
    firmaBranche: s("firmaBranche"),
    firmaKurz: s("firmaKurz"),
    firmaProfilFehler: s("firmaProfilFehler"),
    masterCompanyId: s("masterCompanyId"),
    reaktionen: Number(r.reaktionen ?? 1),
  };
}

export async function leadsPosts(pool: Pool, tenantId: string, actorId: string | null = null): Promise<Array<{ postUrl: string; postTitel: string | null; leads: number; offen: number; kommentare: number; uebernommen: number; ungeklaert: number; zuletzt: string }>> {
  await ensureLeadsSchema(pool);
  const r = await pool.query<Record<string, unknown>>(
    `SELECT "postUrl", MAX("postTitel") AS "postTitel", COUNT(*)::int AS leads,
            COUNT(*) FILTER (WHERE "status" = 'offen')::int AS offen,
            COUNT(*) FILTER (WHERE "aktivitaet" = 'comment')::int AS kommentare,
            COUNT(*) FILTER (WHERE "status" = 'uebernommen')::int AS uebernommen,
            COUNT(*) FILTER (WHERE "status" = 'ungeklaert')::int AS ungeklaert,
            MAX("createdAt") AS zuletzt
       FROM "LinkedInLead" WHERE "tenantId" = $1 AND ($2::text IS NULL OR "actorId" = $2) GROUP BY "postUrl" ORDER BY MAX("createdAt") DESC`,
    [tenantId, actorId],
  );
  return r.rows.map((x) => ({
    postUrl: String(x.postUrl),
    postTitel: typeof x.postTitel === "string" ? x.postTitel : null,
    leads: Number(x.leads), offen: Number(x.offen), kommentare: Number(x.kommentare), uebernommen: Number(x.uebernommen), ungeklaert: Number(x.ungeklaert),
    zuletzt: x.zuletzt instanceof Date ? x.zuletzt.toISOString() : String(x.zuletzt),
  }));
}

export async function leadAendern(pool: Pool, tenantId: string, id: string, patch: { status?: LeadStatus; ignoriertGrund?: string | null; companyId?: string | null; personId?: string | null; firmaDomain?: string | null; firmaName?: string | null }, actorId: string | null = null): Promise<LeadZeile | null> {
  await ensureLeadsSchema(pool);
  const sets: string[] = [`"updatedAt" = NOW()`];
  const params: unknown[] = [tenantId, id];
  const setze = (spalte: string, wert: unknown) => { params.push(wert); sets.push(`"${spalte}" = $${params.length}`); };
  if (patch.status) {
    setze("status", patch.status);
    if (patch.status === "uebernommen") { sets.push(`"uebernommenAt" = NOW()`, `"loeschenAb" = NULL`); setze("uebernommenVon", actorId); }
    if (patch.status === "ignoriert") { sets.push(`"kommentar" = NULL`, `"loeschenAb" = NOW() + interval '365 days'`); setze("ignoriertVon", actorId); }
    if (patch.status === "offen") sets.push(`"uebernommenAt" = NULL`, `"uebernommenVon" = NULL`, `"ignoriertVon" = NULL`, `"loeschenAb" = NOW() + interval '${AUFBEWAHRUNG_TAGE} days'`);
  }
  if (patch.ignoriertGrund !== undefined) setze("ignoriertGrund", patch.ignoriertGrund);
  if (patch.companyId !== undefined) setze("companyId", patch.companyId);
  if (patch.personId !== undefined) setze("personId", patch.personId);
  if (patch.firmaDomain !== undefined) setze("firmaDomain", patch.firmaDomain);
  if (patch.firmaName !== undefined) setze("firmaName", patch.firmaName);
  const r = await pool.query<Record<string, unknown>>(`UPDATE "LinkedInLead" SET ${sets.join(", ")} WHERE "tenantId" = $1 AND "id" = $2 RETURNING *`, params);
  const row = r.rows[0];
  return row ? zeile({ ...row, reaktionen: 1 }) : null;
}

export async function leadLesen(pool: Pool, tenantId: string, id: string): Promise<LeadZeile | null> {
  const r = await leadsListeNachId(pool, tenantId, id);
  return r;
}

async function leadsListeNachId(pool: Pool, tenantId: string, id: string): Promise<LeadZeile | null> {
  await ensureLeadsSchema(pool);
  const rows = await pool.query<Record<string, unknown>>(
    `SELECT l.*, dc."city" AS "firmaOrt", dc."plz" AS "firmaPlz", dc."masterCompanyId",
            dc."profileJson"->>'branche' AS "firmaBranche", dc."profileJson"->>'kurzbeschreibung' AS "firmaKurz",
            dc."metaJson"->'profilFehler'->>'grund' AS "firmaProfilFehler", 1 AS reaktionen,
            COALESCE(mu."name", mu."email") AS "uebernommenVonName", COALESCE(mi."name", mi."email") AS "ignoriertVonName"
       FROM "LinkedInLead" l LEFT JOIN "DiscoveredCompany" dc ON dc."discoveryId" = l."firmaDomain"
       LEFT JOIN "TenantMember" mu ON mu."actorId" = l."uebernommenVon"
       LEFT JOIN "TenantMember" mi ON mi."actorId" = l."ignoriertVon"
      WHERE l."tenantId" = $1 AND l."id" = $2`,
    [tenantId, id],
  );
  return rows.rows[0] ? zeile(rows.rows[0]) : null;
}

// ---- Lead-Herkunft am Kontakt (PM-2026-0063) ---------------------------------------------------
// Ein Kontakt, dessen LinkedIn-Profil zu einem Lead der Organisation gehoert, soll das zeigen,
// egal auf welchem Weg er in den Bestand kam (Uebernahme des Leads, Firmenaufnahme im Chat,
// Mitarbeiterliste). Reiner Lesezugriff: Abgleich ueber den Profil-Slug.

/** Slug eines LinkedIn-Profils ("christian-sedlmayr-32aa14165"), sonst null. */
export function profilSlug(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /linkedin\.com\/in\/([^/?#]+)/i.exec(url);
  if (!m?.[1]) return null;
  let slug = m[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* unveraendert */
  }
  slug = slug.trim().toLowerCase();
  return slug || null;
}

export interface PersonLead {
  personId: string;
  leadId: string;
  aktivitaet: string;
  postUrl: string | null;
  postTitel: string | null;
  kommentar: string | null;
  status: string;
  createdAt: string;
}

/** Ordnet Leads den Personen zu; je Person der juengste Lead zuerst, hoechstens drei. */
export function leadsJePerson(
  profile: Array<{ personId: string; url: string | null | undefined }>,
  leads: Array<{ id: string; profileUrl: string; aktivitaet: string; postUrl: string | null; postTitel: string | null; kommentar: string | null; status: string; createdAt: Date | string }>,
): PersonLead[] {
  const jeSlug = new Map<string, Set<string>>();
  for (const p of profile) {
    const slug = profilSlug(p.url);
    if (!slug || !p.personId) continue;
    jeSlug.set(slug, (jeSlug.get(slug) ?? new Set()).add(p.personId));
  }
  const out: PersonLead[] = [];
  const zahl = new Map<string, number>();
  const sortiert = [...leads].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  for (const l of sortiert) {
    const slug = profilSlug(l.profileUrl);
    for (const personId of slug ? (jeSlug.get(slug) ?? []) : []) {
      const n = zahl.get(personId) ?? 0;
      if (n >= 3) continue;
      zahl.set(personId, n + 1);
      out.push({ personId, leadId: l.id, aktivitaet: l.aktivitaet, postUrl: l.postUrl ?? null, postTitel: l.postTitel ?? null, kommentar: l.kommentar ? l.kommentar.slice(0, 300) : null, status: l.status, createdAt: new Date(l.createdAt).toISOString() });
    }
  }
  return out;
}

/** Leads der Organisation zu den LinkedIn-Profilen der Kontakte einer Firma. */
export async function leadsZuProfilen(pool: Pool, tenantId: string, profile: Array<{ personId: string; url: string | null | undefined }>): Promise<PersonLead[]> {
  const slugs = [...new Set(profile.map((p) => profilSlug(p.url)).filter((s): s is string => Boolean(s)))].slice(0, 500);
  if (slugs.length === 0) return [];
  await ensureLeadsSchema(pool);
  const r = await pool.query(
    `SELECT id, "profileUrl", aktivitaet, "postUrl", "postTitel", kommentar, status, "createdAt" FROM "LinkedInLead"
      WHERE "tenantId" = $1 AND lower(substring("profileUrl" from 'linkedin\\.com/in/([^/?#]+)')) = ANY($2::text[])
      ORDER BY "createdAt" DESC LIMIT 600`,
    [tenantId, slugs],
  );
  return leadsJePerson(profile, r.rows as never);
}


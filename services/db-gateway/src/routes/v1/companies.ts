import { firmenWebsite, passtZurFirma } from "../../lib/firmen-domain";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { requireScope } from "../../middleware/auth";
import { callUpstream } from "../../lib/upstream";
import { getGatewayPool, getProducerPool } from "../../lib/producer-pools";
import { vollstaendigeAdresse } from "../../lib/website-adresse";
import { vorgabeLesen } from "../../lib/website-vorgabe";
import { logoInhalt, logosFuerListe, logosLesen, type FirmenLogos } from "../../lib/firmen-logos";
import { leadsZuProfilen, type PersonLead } from "../../lib/linkedin-leads";
import { websiteAusRadar } from "../../lib/radar-website";
import { resolveCompanyNames } from "../../lib/company-names";
import { aktuellTrotzGeteilterSeite, GETEILTE_SEITE_SQL } from "../../lib/contact-extraction/geteilte-seite";
import { aktuellLautRegister, beschaeftigungenLautRegister, registerLeitungLaden } from "../../lib/register-leitung";
import { ladeWebsiteRecherche } from "../../lib/website-research";
import { clearHold, setHold } from "../../lib/company-holds";
import { tombstoneCompany } from "../../lib/company-tombstones";
import { listProfileChanges } from "../../lib/profile-changes";
import { listeRegisterVerlauf } from "../../lib/register-verlauf";
import { applySingleEmployeeCandidate } from "../../lib/contact-extraction-apply";
import { normalizeLinkedInProfileUrl } from "../../lib/contact-extraction/employee-contact";
import { logger } from "../../lib/logger";
import { konzernzahlen, kopfzahlenJeAbschluss, ladeKopfzahlen, type AbschlussEingabe } from "../../lib/abschluss-kennzahlen";
import { rollenArtPerson } from "../../lib/register-rolle";
import { radarErsatz } from "../../lib/radar-ersatz";
import { firmenNachGruendungsjahr, gruendungsFilterAktiv } from "../../lib/companies-gruendungsjahr";
import { requireFeature } from "../../lib/policy-guard";
import { ensurePersonComplianceSchema, isPersonTombstoned } from "../../lib/person-compliance";
import {
  CompanyContactShape,
  CompanyIdParam,
  CompanyKeywordShape,
  CompanyProfileShape,
  CompanyPublicationShape,
  CompanyShape,
  ErrorShape,
  GruendungsjahrQuery,
  PaginatedShape,
  PaginationQuery,
  ProfileChangeShape,
  SearchQuery,
  SearchResultShape,
  StructuredContentShape,
  WebsiteShape, publikationsArt } from "./schemas";

// §4.1 Company reads.
//
// Q1 resolved: companyId is GLOBAL — no tenant filtering. Gateway fans out
// by companyId only; any tenant can read any company.
//
// All routes require `company:read` scope. Handlers proxy to the upstream
// service's existing REST surface; see DESKTOP_DATA_FLOW.md §4.1 for the
// source-of-truth workflow mapping.

export const companiesRouter = new OpenAPIHono();
companiesRouter.use("*", requireScope("company:read"));

// ---- Helpers ---------------------------------------------------------------

const tag = "companies";
const errorResponses = {
  401: { content: { "application/json": { schema: ErrorShape } }, description: "unauthenticated" },
  403: { content: { "application/json": { schema: ErrorShape } }, description: "forbidden" },
  404: { content: { "application/json": { schema: ErrorShape } }, description: "not found" },
  429: { content: { "application/json": { schema: ErrorShape } }, description: "rate limited" },
  502: { content: { "application/json": { schema: ErrorShape } }, description: "upstream failure" },
} as const;

// ---- GET /v1/companies/search ---------------------------------------------

const searchRoute = createRoute({
  method: "get",
  path: "/companies/search",
  tags: [tag],
  summary: "Fuzzy search companies (W6)",
  request: { query: SearchQuery.merge(GruendungsjahrQuery) },
  responses: {
    200: {
      content: { "application/json": { schema: SearchResultShape(CompanyShape) } },
      description: "matches",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(searchRoute, async (c) => {
  const { q, limit, country, gruendungVon, gruendungBis, sortierung, website } = c.req.valid("query");
  // Filter oder Sortierung nach Gruendungsjahr: Das Jahr steht in einer anderen
  // Datenbank als der Suchindex, deshalb laeuft die Abfrage ueber
  // structured-content (siehe lib/companies-gruendungsjahr.ts). Der Namensteil
  // wird dort woertlich gesucht, nicht unscharf wie im Suchindex.
  if (gruendungsFilterAktiv({ von: gruendungVon, bis: gruendungBis, sortierung })) {
    const { items, total } = await firmenNachGruendungsjahr({
      von: gruendungVon,
      bis: gruendungBis,
      sortierung,
      suche: q,
      country,
      page: 1,
      pageSize: limit,
    });
    return c.json({ items: items as Array<z.infer<typeof CompanyShape>>, total }, 200);
  }
  const upstream = await callUpstream<unknown>(c, "masterData", "/api/germany/v1/companies/fuzzy/search", {
    query: { q, limit, ...(country ? { country } : {}) },
  });
  // master-data canonical shape is `{ count, germanCompanies }` (see
  // master-data/src/application/germany/companies/queries/fuzzy-search-companies).
  // Tolerate `items`/array too in case some other upstream ever ends up here,
  // but read the canonical fields first or the search will silently look empty.
  const u = upstream as
    | unknown[]
    | { germanCompanies?: unknown[]; items?: unknown[]; count?: number; total?: number }
    | null
    | undefined;
  const items = (
    Array.isArray(u) ? u : (u?.germanCompanies ?? u?.items ?? [])
  ) as Array<z.infer<typeof CompanyShape>>;
  const total = (Array.isArray(u) ? u.length : (u?.count ?? u?.total ?? items.length));
  const vorne = await websiteTrefferLaden(c, website, country);
  if (vorne.length === 0) return c.json({ items, total }, 200);
  const ids = new Set(vorne.map((f) => f.companyId));
  return c.json({ items: [...vorne, ...items.filter((f) => !ids.has(f.companyId))].slice(0, Math.max(limit, vorne.length)), total: total + vorne.filter((f) => !items.some((i) => i.companyId === f.companyId)).length }, 200);
});

/**
 * PM-2026-0059: Nennt der Nutzer eine Website, gehen Firmen mit genau dieser Website
 * der Namenssuche voraus. Name und Ort kommen aus den Stammdaten (aktueller als der
 * Suchindex, der Umbenennungen erst beim monatlichen Abgleich sieht).
 */
async function websiteTrefferLaden(
  c: Parameters<typeof callUpstream>[0],
  website: string | undefined,
  country: string | undefined,
): Promise<Array<z.infer<typeof CompanyShape>>> {
  if (!website) return [];
  const { websiteDomain, firmenMitWebsite } = await import("../../lib/firma-nach-website");
  const domain = websiteDomain(website);
  if (!domain) return [];
  const treffer = await firmenMitWebsite(domain).catch(() => []);
  const out: Array<z.infer<typeof CompanyShape>> = [];
  for (const t of treffer) {
    try {
      const m = await callUpstream<z.infer<typeof CompanyShape>>(c, "masterData", `/api/germany/v1/companies/${encodeURIComponent(t.companyId)}`);
      if (!m?.companyId) continue;
      if (country && (m.country ?? "DE") !== country) continue;
      out.push({ ...m, websiteTreffer: true, website: t.url });
    } catch {
      /* Firma nicht mehr in den Stammdaten: weglassen */
    }
  }
  return out;
}

// ---- GET /v1/companies -----------------------------------------------------

const listRoute = createRoute({
  method: "get",
  path: "/companies",
  tags: [tag],
  summary: "List companies (W7)",
  // `q` wirkt nur zusammen mit dem Gruendungsjahr-Filter: dieser Weg sucht den
  // Namensteil woertlich in structured-content, statt den Suchindex zu befragen.
  request: { query: PaginationQuery.merge(GruendungsjahrQuery).extend({ q: z.string().max(200).optional() }) },
  responses: {
    200: {
      content: { "application/json": { schema: PaginatedShape(CompanyShape) } },
      description: "page of companies",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(listRoute, async (c) => {
  const { page, pageSize, country, gruendungVon, gruendungBis, sortierung, q } = c.req.valid("query");
  if (gruendungsFilterAktiv({ von: gruendungVon, bis: gruendungBis, sortierung })) {
    const { items, total } = await firmenNachGruendungsjahr({ von: gruendungVon, bis: gruendungBis, sortierung, suche: q, country, page, pageSize });
    return c.json({ items: items as Array<z.infer<typeof CompanyShape>>, page, pageSize, total }, 200);
  }
  // master-data list is POST /api/germany/v1/companies with pagination in query.
  // Canonical response shape is `{count, pageNumber, pageSize, germanCompanies}`
  // (see master-data list-companies query). Tolerate `items`/`total` as a
  // fallback in case anything else ever ends up wired here.
  const upstream = await callUpstream<unknown>(
    c,
    "masterData",
    "/api/germany/v1/companies",
    { method: "POST", query: { pageNumber: page, pageSize }, body: country ? { country } : {} },
  );
  const u = upstream as
    | { germanCompanies?: unknown[]; items?: unknown[]; count?: number; total?: number }
    | null
    | undefined;
  const items = (u?.germanCompanies ?? u?.items ?? []) as Array<z.infer<typeof CompanyShape>>;
  const total = u?.count ?? u?.total ?? items.length;
  return c.json({ items, page, pageSize, total }, 200);
});

// ---- GET /v1/companies/:companyId ------------------------------------------

const detailRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}",
  tags: [tag],
  summary: "Get company (W6 drill-down)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: { "application/json": { schema: CompanyShape } },
      description: "company",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(detailRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const upstream = await callUpstream<z.infer<typeof CompanyShape>>(
    c,
    "masterData",
    `/api/germany/v1/companies/${encodeURIComponent(companyId)}`,
  );
  return c.json(upstream, 200);
});

// ---- GET /v1/companies/:companyId/insolvency-events -------------------------
// Insolvenz-Delta (docs/PLAN_INSOLVENZEN.md): Status und Veroeffentlichungen des
// Insolvenzportals, wie master-data sie gespeichert hat.

const InsolvencyEventsShape = z
  .object({
    companyId: z.string(),
    insolvencyStatus: z.string(),
    insolvencyAt: z.string().nullable(),
    insolvencyCheckedAt: z.string().nullable(),
    events: z.array(
      z.object({
        id: z.number(),
        aktenzeichen: z.string(),
        insolvenzgericht: z.string(),
        datum: z.string(),
        gegenstand: z.string(),
        text: z.string(),
        gesehenAt: z.string(),
      }),
    ),
  })
  .openapi("InsolvencyEvents");

const insolvencyRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/insolvency-events",
  tags: [tag],
  summary: "Insolvenzstatus und Veroeffentlichungen des Insolvenzportals zu einer Firma",
  request: { params: CompanyIdParam },
  responses: {
    200: { content: { "application/json": { schema: InsolvencyEventsShape } }, description: "events" },
    ...errorResponses,
  },
});

companiesRouter.openapi(insolvencyRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const upstream = await callUpstream<z.infer<typeof InsolvencyEventsShape>>(
    c,
    "masterData",
    `/api/germany/v1/companies/${encodeURIComponent(companyId)}/insolvency-events`,
  );
  return c.json(upstream, 200);
});

// ---- GET /v1/companies/:companyId/profile ----------------------------------

const profileRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/profile",
  tags: [tag],
  summary: "Get company profile (W8); ?ersatz=radar liefert ohne Profil das Radar-Kurzprofil (nur bei sicherer Zuordnung, ersatz: \"radar\")",
  request: { params: CompanyIdParam, query: z.object({ ersatz: z.literal("radar").optional() }) },
  responses: {
    200: { content: { "application/json": { schema: CompanyProfileShape } }, description: "profile" },
    ...errorResponses,
  },
});

// §8.v3: company-profile lives only on the user's device now (compute
// path) + cloud db-gateway (persist path + reads). Gateway reads MPG
// directly via the producer-pool helper instead of proxying to a fly
// upstream that no longer exists.
companiesRouter.openapi(profileRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const pool = getProducerPool("company-profile");
  // CompanyProfile.businessPurpose lives in the joined
  // CompanyBusinessPurpose table (1:N via businessPurposeId FK), not
  // as a column on CompanyProfile itself. Pre-fix this query
  // referenced a non-existent "businessPurpose" column on the parent
  // and threw 500 on every call. LEFT JOIN so rows without a linked
  // business purpose still return (the FK is nullable in prod).
  const profileRow = await pool.query<{
    id: string;
    profile: string;
    url: string | null;
    businessPurpose: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `SELECT cp.id, cp.profile, cp.url, cbp."businessPurpose" AS "businessPurpose",
            cp."createdAt", cp."updatedAt"
     FROM "CompanyProfile" cp
     LEFT JOIN "CompanyBusinessPurpose" cbp ON cbp.id = cp."businessPurposeId"
     WHERE cp.id = $1 LIMIT 1`,
    [companyId],
  );
  if (profileRow.rowCount === 0) {
    // Onboarding O10: Radar-Kurzprofil als Ersatz, nur bei sicherer Zuordnung und nur
    // auf ausdruecklichen Wunsch der Firmenseite (?ersatz=radar). CRM-Abgleich, Werkzeuge
    // und MCP bekommen weiter 404 und schreiben so nie ein vorlaeufiges Profil weg.
    const ersatz = c.req.query("ersatz") === "radar" ? await radarErsatz(companyId) : null;
    if (!ersatz) throw new HTTPException(404, { message: "not_found" });
    return c.json({ id: companyId, profile: ersatz.profil, url: ersatz.url, businessPurpose: null, keywords: ersatz.keywords, createdAt: ersatz.stand, updatedAt: ersatz.stand, ersatz: "radar" as const }, 200);
  }
  const row = profileRow.rows[0];
  const keywordsRows = await pool.query<{ keyword: string }>(
    `SELECT keyword FROM "CompanyKeyword" WHERE "companyId" = $1 ORDER BY keyword`,
    [companyId],
  );
  const payload: z.infer<typeof CompanyProfileShape> = {
    id: row.id,
    profile: row.profile,
    url: vollstaendigeAdresse(row.url) ?? row.url ?? null,
    businessPurpose: row.businessPurpose ?? null,
    keywords: keywordsRows.rows.map((r) => r.keyword),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  return c.json(payload, 200);
});

// ---- GET /v1/companies/:companyId/keywords ---------------------------------

const keywordsRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/keywords",
  tags: [tag],
  summary: "Get company keywords (W9)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ items: z.array(CompanyKeywordShape) }) } },
      description: "keywords",
    },
    ...errorResponses,
  },
});

// §8.v3 — direct MPG read (see profileRoute above).
companiesRouter.openapi(keywordsRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const pool = getProducerPool("company-profile");
  const rows = await pool.query<{
    companyId: string;
    keyword: string;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `SELECT "companyId", keyword, "createdAt", "updatedAt"
     FROM "CompanyKeyword" WHERE "companyId" = $1 ORDER BY keyword`,
    [companyId],
  );
  const items: Array<z.infer<typeof CompanyKeywordShape>> = rows.rows.map((r) => ({
    companyId: r.companyId,
    keyword: r.keyword,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
  return c.json({ items }, 200);
});

// ---- GET /v1/companies/:companyId/website ----------------------------------

const websiteRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/website",
  tags: [tag],
  summary: "Get company website (W10)",
  request: { params: CompanyIdParam },
  responses: {
    200: { content: { "application/json": { schema: WebsiteShape } }, description: "website" },
    ...errorResponses,
  },
});

// §8.v3 — website is localized; gateway reads MPG directly. The
// composite shape merges Website + CompanySerp; deepResearches +
// jobPostings still come from their owners later (placeholders for
// now since their producers haven't localized yet).
companiesRouter.openapi(websiteRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const pool = getProducerPool("website");
  const websiteRow = await pool.query<{
    companyId: string;
    siteName: string | null;
    description: string | null;
    tags: string[];
    socialLinks: Array<{ platform: string; url: string }> | null;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `SELECT "companyId", "siteName", description, tags, "socialLinks", "createdAt", "updatedAt"
     FROM "Website" WHERE "companyId" = $1 LIMIT 1`,
    [companyId],
  );
  const serpRow = await pool.query<{
    companyId: string;
    url: string | null;
    companyNickname: string | null;
    category: string | null;
    latitude: number | null;
    longitude: number | null;
    address: string | null;
    phone: string | null;
    rating: number | null;
    reviewCount: number | null;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `SELECT "companyId", url, "companyNickname", category, latitude, longitude,
            address, phone, rating, "reviewCount", "createdAt", "updatedAt"
     FROM "CompanySerp" WHERE "companyId" = $1 LIMIT 1`,
    [companyId],
  );
  const payload: z.infer<typeof WebsiteShape> = {
    website: websiteRow.rows[0]
      ? {
          companyId: websiteRow.rows[0].companyId,
          siteName: websiteRow.rows[0].siteName ?? null,
          description: websiteRow.rows[0].description ?? null,
          tags: websiteRow.rows[0].tags ?? [],
          socialLinks: websiteRow.rows[0].socialLinks ?? [],
          createdAt: websiteRow.rows[0].createdAt.toISOString(),
          updatedAt: websiteRow.rows[0].updatedAt.toISOString(),
        }
      : undefined,
    companySerp: serpRow.rows[0]
      ? {
          companyId: serpRow.rows[0].companyId,
          // Aeltere Anlagen ohne Registereintrag tragen nur die Domain (lib/website-adresse.ts).
          url: vollstaendigeAdresse(serpRow.rows[0].url) ?? serpRow.rows[0].url ?? null,
          companyNickname: serpRow.rows[0].companyNickname ?? null,
          category: serpRow.rows[0].category ?? null,
          latitude: serpRow.rows[0].latitude ?? null,
          longitude: serpRow.rows[0].longitude ?? null,
          address: serpRow.rows[0].address ?? null,
          phone: serpRow.rows[0].phone ?? null,
          rating: serpRow.rows[0].rating ?? null,
          reviewCount: serpRow.rows[0].reviewCount ?? null,
          createdAt: serpRow.rows[0].createdAt.toISOString(),
          updatedAt: serpRow.rows[0].updatedAt.toISOString(),
        }
      : undefined,
    deepResearches: [],
    jobPostings: [],
    themen: [],
  };
  // Stellen, Karriereseite, Expansionen aus der Website-DB (docs/PLAN_RECHERCHE_PERSIST.md).
  const recherche = await ladeWebsiteRecherche(companyId, ((c.get("auth") as { actorId?: string | null } | undefined)?.actorId) ?? "-ohne-nutzer-", logger);
  payload.jobPostings = recherche.jobPostings;
  payload.deepResearches = recherche.deepResearches;
  if (recherche.karriere) payload.karriere = recherche.karriere;
  payload.themen = recherche.themen;
  const vorgabe = await vorgabeLesen(companyId, pool).catch(() => null);
  payload.websiteVorgabe = vorgabe ? { url: vorgabe.url, domain: vorgabe.domain, updatedAt: vorgabe.updatedAt } : null;
  // PM-2026-0064: Hat die Firma noch keine Website (weder gefunden noch vorgegeben), aber der
  // Firmenradar kennt sie, geht dessen Domain als Vorgabe an die Website-Stufe. Vorher suchte die
  // Stufe nach dem Namen neu und fand bei Radar-Firmen oft nur Verzeichnisse.
  if (!payload.websiteVorgabe && !payload.website && !payload.companySerp?.url) {
    try {
      // Umsetzungskatalog 2026-12-13 (B2): Der Namens-Cache fuellt sich nur ueber die
      // Firmen-Matrix und ist bei frisch aufgenommenen Firmen meist leer; dann den Namen
      // aus den Stammdaten holen, sonst fiel der Namensweg genau dort aus.
      let name = (await resolveCompanyNames(getGatewayPool(), [companyId])).get(companyId) ?? null;
      if (!name) {
        name = await callUpstream<{ name?: string }>(c, "masterData", `/api/germany/v1/companies/${encodeURIComponent(companyId)}`)
          .then((m) => m?.name ?? null)
          .catch(() => null);
      }
      const radar = await websiteAusRadar(getGatewayPool(), companyId, name);
      if (radar) payload.websiteVorgabe = { url: radar.url, domain: radar.domain, updatedAt: new Date().toISOString(), quelle: "radar" };
    } catch (err) {
      logger.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "website: Radar-Vorgabe nicht lesbar (weiter ohne)");
    }
  }
  // Firmenlogos (docs/PLAN_FIRMENLOGOS.md): nur die Angaben; das Bild liefert /v1/logos/{sha256}.
  const logos = (await logosLesen([companyId], pool).catch(() => new Map<string, FirmenLogos>())).get(companyId);
  if (logos && (logos.zeichen || logos.wortmarke)) payload.logos = logos;
  return c.json(payload, 200);
});

// ---- GET /v1/logos/:sha256 ---------------------------------------------------
// Bild eines Firmenlogos nach Pruefsumme. Die Adresse zeigt fuer immer auf denselben Inhalt,
// deshalb darf der Client dauerhaft zwischenspeichern. Nur mit Anmeldung (wie alle Firmendaten);
// ausgeliefert wird nur, was als Logo einer Firma eingetragen ist. SVG kommt mit einer
// Richtlinie, die beim direkten Oeffnen nichts ausfuehrt und nichts nachlaedt.
companiesRouter.get("/logos/:sha256", async (c) => {
  const sha256 = (c.req.param("sha256") ?? "").toLowerCase().replace(/\.[a-z]+$/, "");
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new HTTPException(404, { message: "not_found" });
  const etag = `"${sha256}"`;
  if (c.req.header("if-none-match") === etag) return c.body(null, 304, { etag, "cache-control": "private, max-age=31536000, immutable" });
  const logo = await logoInhalt(sha256);
  if (!logo) throw new HTTPException(404, { message: "not_found" });
  return c.body(new Uint8Array(logo.inhalt), 200, {
    "content-type": logo.mime,
    "content-length": String(logo.inhalt.length),
    "cache-control": "private, max-age=31536000, immutable",
    etag,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "content-disposition": "inline",
  });
});

// ---- POST /v1/companies/logos/batch ----------------------------------------
// Logos mehrerer Firmen fuer Listen (Meine Firmen, Bausteine im Chat): eine Abfrage statt einer
// je Zeile. Nur die Angaben wie in /v1/companies/{id}/website; das Bild liefert /v1/logos/{sha256}.
// Firmen ohne Logo fehlen in der Antwort.
companiesRouter.post("/companies/logos/batch", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { companyIds?: unknown } | null;
  const logos = await logosFuerListe(body?.companyIds);
  if (!logos) throw new HTTPException(400, { message: "invalid_body" });
  return c.json({ logos }, 200);
});

// ---- GET /v1/companies/:companyId/publications -----------------------------

const publicationsRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/publications",
  tags: [tag],
  summary: "Get company publications (W11)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: {
        "application/json": { schema: z.object({ items: z.array(CompanyPublicationShape) }) },
      },
      description: "publications",
    },
    ...errorResponses,
  },
});

// §8.v3 — direct MPG read (see profileRoute above). Two queries:
// (1) parent + 1:1 money children via LEFT JOIN, (2) KPIs by
// (publicationId)→(aggregateId)→KPI rows. We then assemble the
// stateOfAffairs object in TS — the upstream schema has it as
// typed columns (isRelevant/topic/bullets/guidance/
// risksOpportunities) plus a child KPI table, NOT a JSONB blob.
companiesRouter.openapi(publicationsRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const pool = getProducerPool("company-publication");
  const rows = await pool.query<{
    publicationId: number;
    companyId: string;
    name: string | null;
    year: number | null;
    begin: Date | null;
    end: Date | null;
    employeeCount: number | null;
    createdAt: Date;
    updatedAt: Date;
    salesValue: string | null;
    salesCurrency: string | null;
    revenueValue: string | null;
    revenueCurrency: string | null;
    totalAssetsValue: string | null;
    totalAssetsCurrency: string | null;
    soaId: number | null;
    soaIsRelevant: boolean | null;
    soaTopic: string | null;
    soaBullets: string[] | null;
    soaGuidance: string[] | null;
    soaRisksOpportunities: string[] | null;
  }>(
    `SELECT
       cp.id AS "publicationId",
       cp."companyId", cp.name, cp.year, cp."begin", cp."end",
       cp."employeeCount", cp."createdAt", cp."updatedAt",
       sv.value::text AS "salesValue", sv.currency AS "salesCurrency",
       rv.value::text AS "revenueValue", rv.currency AS "revenueCurrency",
       tv.value::text AS "totalAssetsValue", tv.currency AS "totalAssetsCurrency",
       soa.id AS "soaId",
       soa."isRelevant" AS "soaIsRelevant",
       soa.topic::text AS "soaTopic",
       soa.bullets AS "soaBullets",
       soa.guidance AS "soaGuidance",
       soa."risksOpportunities" AS "soaRisksOpportunities"
     FROM "CompanyPublication" cp
     LEFT JOIN "SalesVolume" sv ON sv."companyPublicationId" = cp.id
     LEFT JOIN "RevenueVolume" rv ON rv."companyPublicationId" = cp.id
     LEFT JOIN "TotalAssetsVolume" tv ON tv."companyPublicationId" = cp.id
     LEFT JOIN "StateOfAffairsAggregate" soa ON soa."companyPublicationId" = cp.id
     WHERE cp."companyId" = $1
     ORDER BY cp.year DESC NULLS LAST, (cp.name ILIKE '%konzern%') ASC, cp.name`,
    [companyId],
  );

  // Pull KPI rows for the aggregates we found. One query, group by
  // aggregateId in TS.
  const aggregateIds = rows.rows
    .map((r) => r.soaId)
    .filter((id): id is number => id !== null);
  const kpisByAggregate = new Map<
    number,
    Array<{
      name: string;
      value: string;
      period: string | null;
      // v0.1.197 — LLM-assigned Bilanz-Kategorie. NULL on rows
      // persisted before the categoriser shipped.
      category: string | null;
    }>
  >();
  if (aggregateIds.length > 0) {
    const kpiRes = await pool.query<{
      aggregateId: number;
      name: string;
      value: string;
      period: string | null;
      category: string | null;
    }>(
      `SELECT "aggregateId", name, value, period, category
       FROM "StateOfAffairsKPI"
       WHERE "aggregateId" = ANY($1::int[])
       ORDER BY id`,
      [aggregateIds],
    );
    for (const row of kpiRes.rows) {
      let arr = kpisByAggregate.get(row.aggregateId);
      if (!arr) {
        arr = [];
        kpisByAggregate.set(row.aggregateId, arr);
      }
      arr.push({
        name: row.name,
        value: row.value,
        period: row.period,
        category: row.category,
      });
    }
  }

  const eingaben = rows.rows.map(
    (r): AbschlussEingabe => ({
      year: r.year,
      end: r.end,
      art: publikationsArt(r.name),
      employeeCount: r.employeeCount,
      umsatz: r.salesValue !== null && r.salesCurrency === "EURO" ? Number(r.salesValue) : null,
      jahresergebnis: r.revenueValue !== null && r.revenueCurrency === "EURO" ? Number(r.revenueValue) : null,
      kpis: r.soaId === null ? [] : (kpisByAggregate.get(r.soaId) ?? []),
    }),
  );
  const kopf = kopfzahlenJeAbschluss(eingaben);
  const items: Array<z.infer<typeof CompanyPublicationShape>> = rows.rows.map(
    (r, i) => ({
      companyId: r.companyId,
      name: r.name ?? null,
      year: r.year ?? null,
      begin: r.begin ? r.begin.toISOString() : null,
      end: r.end ? r.end.toISOString() : null,
      employeeCount: kopf[i].mitarbeiter?.wert ?? null,
      kennzahlen: kopf[i],
      konzernzahlen: konzernzahlen(eingaben[i]!),
      art: publikationsArt(r.name),
      salesVolume: r.salesValue
        ? { value: Number(r.salesValue), currency: r.salesCurrency ?? "EURO" }
        : null,
      revenueVolume: r.revenueValue
        ? {
            value: Number(r.revenueValue),
            currency: r.revenueCurrency ?? "EURO",
          }
        : null,
      totalAssetsVolume: r.totalAssetsValue
        ? {
            value: Number(r.totalAssetsValue),
            currency: r.totalAssetsCurrency ?? "EURO",
          }
        : null,
      stateOfAffairs:
        r.soaId !== null
          ? {
              isRelevant: r.soaIsRelevant ?? false,
              topic: r.soaTopic ?? "NOTHING",
              bullets: r.soaBullets ?? [],
              guidance: r.soaGuidance ?? [],
              risksOpportunities: r.soaRisksOpportunities ?? [],
              kpis: (kpisByAggregate.get(r.soaId) ?? []).map((k) => ({
                name: k.name,
                value: k.value,
                period: k.period ?? undefined,
                category: k.category ?? undefined,
              })),
            }
          : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }),
  );
  return c.json({ items }, 200);
});

// ---- POST /v1/contacts/linkedin-profiles -----------------------------------
//
// v0.1.479 — Watchlist-Bestands-Rotation: liefert alle Kontakte MIT
// LinkedIn-Profil-URL fuer eine Firmen-Liste (die Firmen des Tenants,
// vom Desktop aus den eigenen Transaktionen gesammelt). Eine Abfrage
// statt N Kontakt-Detail-Calls.

const linkedinProfilesRoute = createRoute({
  method: "post",
  path: "/contacts/linkedin-profiles",
  tags: [tag],
  summary: "Kontakte mit LinkedIn-Profil je Firmen-Liste (Watchlist-Pool)",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            companyIds: z.array(z.string().min(2)).min(1).max(300),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            items: z.array(
              z.object({
                // BC4 — personId, damit Buying-Center-Mitglieder ohne
                // Namensvergleich zugeordnet werden koennen.
                personId: z.string(),
                fullName: z.string(),
                companyId: z.string(),
                linkedinUrl: z.string(),
                title: z.string().nullable(),
              }),
            ),
          }),
        },
      },
      description: "Kontakte mit Profil-URL",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(linkedinProfilesRoute, async (c) => {
  await requireFeature(getGatewayPool(), c.get("auth"), "kontakte");
  const { companyIds } = c.req.valid("json");
  const pool = getProducerPool("company-contact");
  const r = await pool.query<{
    personId: string;
    fullName: string;
    companyId: string;
    linkedinUrl: string;
    title: string | null;
  }>(
    `SELECT DISTINCT ON (f.value, e."companyId")
            p.id AS "personId",
            p."fullName" AS "fullName",
            e."companyId" AS "companyId",
            f.value AS "linkedinUrl",
            e.title AS title
       FROM "Fact" f
       JOIN "Person" p ON p.id = f."personId"
       JOIN "Employment" e ON e."personId" = p.id AND (e."isCurrent" OR e.id = ANY($2::text[]))
      WHERE f.field = 'linkedinUrl' AND f.status = 'ACTIVE'
        AND f.value ~ 'linkedin\\.com/in/'
        AND e."companyId" = ANY($1::text[])
      ORDER BY f.value, e."companyId", e."isCurrent" DESC
      LIMIT 1000`,
    [companyIds, await beschaeftigungenLautRegister(companyIds)],
  );
  return c.json({ items: r.rows }, 200);
});

// ---- POST /v1/companies/web -------------------------------------------------
//
// docs/PLAN_FIRMEN_OHNE_REGISTER.md §2.2/§2.3 (F3): Firma ohne Registereintrag
// aus einem Google-Eintrag mit eigener, vom Desktop geprüfter Website anlegen.
// Die Kern-Domain ist die ID (WEB_…). Das Gateway prüft die Sperrliste erneut,
// legt die Firma in den Stammdaten an (registerType WEB, source google-places),
// sät den Website-Kanon (CompanySerp) und die Stammdaten-Zeile in
// structured-content mit Frische, damit die Pipeline die Registerstufe
// überspringt und Website → Profil → Kontakt → E-Mail mit der bekannten URL
// laufen. Eine zweite Firma mit derselben Domain entsteht nie: bestehende
// WEB-Firma → dieselbe ID; Register-Firma mit dieser Website → Konflikt.

const WebFirmaEingabe = z.object({
  name: z.string().trim().min(2).max(300),
  website: z.string().trim().min(4).max(500),
  ort: z.string().trim().min(1).max(200),
  plz: z.string().trim().max(20).optional(),
  strasse: z.string().trim().max(200).optional(),
  land: z.enum(["DE", "AT", "CH", "UK", "NO", "FI"]).default("DE"),
  bundesland: z.string().trim().max(100).optional(),
  telefon: z.string().trim().max(60).optional(),
  kategorie: z.string().trim().max(120).optional(),
  adresse: z.string().trim().max(300).optional(),
  bewertung: z.number().min(0).max(5).optional(),
  bewertungen: z.number().int().nonnegative().optional(),
  lat: z.number().optional(),
  lon: z.number().optional(),
  quelle: z.string().trim().max(40).default("google-places"),
  urteil: z.object({ konfidenz: z.number().min(0).max(1), begruendung: z.string().max(600) }).optional(),
});

const webFirmaRoute = createRoute({
  method: "post",
  path: "/companies/web",
  tags: [tag],
  summary: "Firma ohne Registereintrag anlegen (Kern-Domain als ID)",
  request: { body: { content: { "application/json": { schema: WebFirmaEingabe } } } },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            companyId: z.string(),
            domain: z.string(),
            neu: z.boolean(),
            konflikt: z.array(z.object({ companyId: z.string(), name: z.string().nullable() })).optional(),
            /** Registerfirma ueber den Namen gefunden (nicht ueber die Website): Stufe und Hinweis. */
            zuordnung: z.object({ stufe: z.string(), hinweis: z.string().nullable() }).optional(),
          }),
        },
      },
      description: "angelegt oder vorhanden; konflikt = Register-Firmen mit derselben Website",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(webFirmaRoute, async (c) => {
  const auth = c.get("auth") as { actorId?: string | null; tenantId?: string | null } | undefined;
  if (!auth?.tenantId) throw new HTTPException(401, { message: "auth_context_missing" });
  const e = c.req.valid("json");
  const { webKernDomain, webSperrgrund, webCompanyId, rechtsformAusName } = await import("../../lib/web-firma");
  const domain = webKernDomain(e.website);
  if (!domain) throw new HTTPException(400, { message: "website_ungueltig" });
  const sperre = webSperrgrund(domain);
  if (sperre) throw new HTTPException(400, { message: `domain_gesperrt:${sperre}` });
  const companyId = webCompanyId(domain);

  // Register-Firma mit dieser Website? Dann keine Doppelanlage, sondern Konflikt.
  const konflikt: Array<{ companyId: string; name: string | null }> = [];
  try {
    const r = await getProducerPool("company-profile").query<{ id: string }>(
      `SELECT id FROM "CompanyProfile" WHERE url ILIKE $1 AND id NOT LIKE 'WEB_%' LIMIT 3`,
      [`%${domain}%`],
    );
    for (const row of r.rows) {
      const { normalizeDomain } = await import("../../lib/discovery");
      const u = await getProducerPool("company-profile").query<{ url: string | null }>(`SELECT url FROM "CompanyProfile" WHERE id = $1`, [row.id]);
      if (normalizeDomain(u.rows[0]?.url ?? null) !== domain) continue;
      let name: string | null = null;
      try {
        const m = await callUpstream<{ name?: string }>(c, "masterData", `/api/germany/v1/companies/${encodeURIComponent(row.id)}`);
        name = m?.name ?? null;
      } catch { /* Name ist Komfort */ }
      konflikt.push({ companyId: row.id, name });
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err), domain }, "[web-firma] Konfliktpruefung uebersprungen");
  }
  if (konflikt.length > 0) return c.json({ companyId: konflikt[0]!.companyId, domain, neu: false, konflikt }, 200);

  // Umsetzungskatalog 2026-12-13 (B3): Schranke fuer ALLE Wege (Radar, Lead, Chat). Steht
  // die Firma sicher im Register (gleiche Suche und Stufen wie die Zuordnung), gibt es
  // keine Firma ohne Registereintrag, sondern die Registerfirma als Konflikt. Ein Fehler
  // der Suche haelt die Anlage nicht auf (sie war vorher auch ohne diese Pruefung moeglich).
  try {
    const { zuordnen, istSicher } = await import("../../lib/firmen-zuordnung");
    const { zuordnungsDienste } = await import("../../lib/firmen-zuordnung-dienste");
    const z0 = await zuordnen({ name: e.name, ort: e.ort, land: e.land, website: e.website }, zuordnungsDienste(c));
    if (istSicher(z0)) {
      logger.info({ domain, companyId: z0.companyId, stufe: z0.stufe }, "[web-firma] Registerfirma gefunden, keine Anlage");
      return c.json({ companyId: z0.companyId!, domain, neu: false, konflikt: [{ companyId: z0.companyId!, name: z0.name }], zuordnung: { stufe: z0.stufe!, hinweis: z0.hinweis } }, 200);
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err), domain }, "[web-firma] Registerpruefung uebersprungen");
  }

  // Stammdaten: Zeile wie beim Register-Delta, nur mit WEB als Registerart.
  const { masterData, nameNormalisiert } = await import("../../lib/register-jobs");
  const strasse = e.strasse ?? "";
  const delta = await masterData<{ neu: number; geaendert: number; unveraendert: number }>("POST", "/internal/companies/register-delta", {
    companies: [
      {
        companyId,
        name: e.name,
        nameNormalized: nameNormalisiert(e.name),
        registerType: "WEB",
        registerNumber: domain,
        location: e.ort,
        districtCourt: "",
        state: e.bundesland ?? "",
        registerStatus: "ACTIVE",
        formerCourt: null,
        country: e.land,
        legalForm: rechtsformAusName(e.name),
        street: strasse || null,
        zipCode: e.plz ?? null,
        history: [],
      },
    ],
    source: e.quelle,
    gesehenAt: new Date().toISOString(),
  });
  const neu = delta.neu > 0;

  // Website-Kanon: die geprüfte URL ist die Website — der Website-Producer
  // sucht für WEB-Firmen nicht mehr selbst.
  const jetzt = new Date();
  await getProducerPool("website").query(
    `INSERT INTO "CompanySerp" ("companyId", url, "companyNickname", category, latitude, longitude, address, phone, rating, "reviewCount", "createdAt", "updatedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, NOW(), $11)
     ON CONFLICT ("companyId") DO UPDATE SET url = EXCLUDED.url, "companyNickname" = EXCLUDED."companyNickname", category = EXCLUDED.category,
       latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, address = EXCLUDED.address, phone = EXCLUDED.phone,
       rating = EXCLUDED.rating, "reviewCount" = EXCLUDED."reviewCount", "updatedAt" = EXCLUDED."updatedAt"`,
    [companyId, vollstaendigeAdresse(e.website) ?? `https://${domain}`, e.name, e.kategorie ?? null, e.lat ?? null, e.lon ?? null, e.adresse ?? null, e.telefon ?? null, e.bewertung ?? null, e.bewertungen ?? null, jetzt],
  );

  // Stammdaten-Zeile in structured-content mit Frische: der Producer nimmt
  // den Frisch-Pfad (kein Register-Scrape) und stößt Website/Profil/Kontakt an.
  try {
    const { recordFreshness, schreibeStructuredContent } = await import("../../lib/persist-bus");
    const m = /^(.*?)\s+(\d+[a-zA-Z]?(?:\s?[-/]\s?\d+[a-zA-Z]?)?)$/.exec(strasse);
    await schreibeStructuredContent(
      getProducerPool("structured-content"),
      {
        companyId,
        name: e.name,
        legalForm: rechtsformAusName(e.name) ?? "",
        street: m ? m[1]! : strasse,
        houseNumber: m ? m[2]! : "",
        zipCode: e.plz ?? "",
        city: e.ort,
        corporatePurpose: null,
        shareCapital: null,
        foundingYear: null,
        managingDirectors: [],
        lastRegisterEntry: null,
        lastRegisterModification: null,
      } as never,
      jetzt,
      logger,
      { runId: `web-firma:${auth.actorId ?? "?"}`, tenantId: auth.tenantId },
    );
    await recordFreshness(companyId, "structured-content", null, null, "web-firma");
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err), companyId }, "[web-firma] Stammdaten-Zeile fuer structured-content nicht geschrieben");
  }
  logger.info({ companyId, domain, neu, actorId: auth.actorId ?? null, konfidenz: e.urteil?.konfidenz ?? null }, "[web-firma] angelegt");
  return c.json({ companyId, domain, neu }, 200);
});

// ---- POST /v1/companies/zuordnen -------------------------------------------
//
// Umsetzungskatalog 2026-12-13 (B3): EINE Register-Zuordnung fuer Radar, Workflows,
// LinkedIn-Leads und Chat, ueber dieselbe Suche wie das Suchfeld der App und feste
// Stufen (lib/firmen-zuordnung.ts). Antwort je Firma: companyId + Stufe + Hinweis,
// sonst Kandidaten zur Auswahl. Ein Suchfehler steht als `fehler` im Ergebnis und ist
// nie ein stilles „nicht gefunden“.

const ZuordnungShape = z.object({
  companyId: z.string().nullable(),
  name: z.string().nullable(),
  ort: z.string().nullable(),
  stufe: z.enum(["website", "exakt", "kernname", "aehnlich", "name_im_land", "kernname_im_land"]).nullable(),
  mehrdeutig: z.array(z.object({ companyId: z.string(), name: z.string(), ort: z.string().nullable() })),
  hinweis: z.string().nullable(),
  /** B30 (2026-12-25): aus dem Registernamen; null = nicht zugeordnet oder nicht erkennbar. */
  rechtsform: z.string().nullable(),
  /** Steht schon in „Meine Firmen“ des Nutzers; fehlt, wenn der Bestand nicht lesbar war. */
  inMeinerListe: z.boolean().optional(),
  fehler: z.string().optional(),
});

const zuordnenRoute = createRoute({
  method: "post",
  path: "/companies/zuordnen",
  tags: [tag],
  summary: "Registerfirma zu Name, Ort und Website finden (in Stufen, wie die Stammdaten-Suche)",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            firmen: z
              .array(
                z.object({
                  name: z.string().trim().min(2).max(300),
                  ort: z.string().trim().max(200).nullable().optional(),
                  land: z.enum(["DE", "AT", "CH", "UK", "NO", "FI"]).optional(),
                  website: z.string().trim().max(300).nullable().optional(),
                  discoveryId: z.string().trim().max(300).nullable().optional(),
                }),
              )
              .min(1)
              .max(50),
          }),
        },
      },
    },
  },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ergebnisse: z.array(ZuordnungShape) }) } }, description: "je Firma in der Reihenfolge der Anfrage" },
    ...errorResponses,
  },
});

companiesRouter.openapi(zuordnenRoute, async (c) => {
  const { firmen } = c.req.valid("json");
  const { zuordnenListe } = await import("../../lib/firmen-zuordnung-dienste");
  const { meineFirmenMenge } = await import("../../lib/discovery-kandidaten");
  const { rechtsformAusRegisternamen } = await import("../../lib/rechtsform");
  const [ergebnisse, meine] = await Promise.all([
    zuordnenListe(c, firmen, getGatewayPool()),
    // Wer eine feste Zahl NEUER Firmen aufnimmt, muss wissen, welche schon da sind (B30).
    meineFirmenMenge(getGatewayPool(), c.get("auth").actorId).catch((err: unknown) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[zuordnung] Meine Firmen nicht lesbar");
      return null;
    }),
  ]);
  return c.json({ ergebnisse: ergebnisse.map((e) => ({ ...e, rechtsform: rechtsformAusRegisternamen(e.name), ...(meine ? { inMeinerListe: e.companyId !== null && meine.has(e.companyId) } : {}) })) }, 200);
});

// ---- POST /v1/companies/icp-felder -----------------------------------------
//
// docs/PLAN_BEWERTUNG_ABKLEMMEN.md (2026-10-12): kompakte Felder je Firma fuer
// den lokalen ICP-Abgleich des Bestands (Desktop-Werkzeug icp_bestand_abgleich).
// Profil, Gegenstand, Stichworte aus company-profile, juengste Kennzahlen aus
// company-publication — in EINEM Aufruf fuer bis zu 300 Firmen, damit der
// Desktop nicht je Firma drei Abschnitte laden muss. Name/Ort kommen aus der
// Matrix, die der Desktop ohnehin hat.

const IcpFelderShape = z.object({
  companyId: z.string(),
  profil: z.string().nullable(),
  gegenstand: z.string().nullable(),
  stichworte: z.array(z.string()),
  mitarbeiter: z.number().int().nullable(),
  umsatz: z.number().nullable(),
  jahr: z.number().int().nullable(),
  /** Offene Stellen (Titel) und Arbeitgeberleistungen (docs/PLAN_STELLEN_SIGNALE.md). */
  stellen: z.array(z.string()).default([]),
  leistungen: z.array(z.string()).default([]),
});

const icpFelderRoute = createRoute({
  method: "post",
  path: "/companies/icp-felder",
  tags: [tag],
  summary: "Kompakte Profil- und Kennzahlfelder je Firmen-Liste (ICP-Abgleich des Bestands)",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ companyIds: z.array(z.string().min(2)).min(1).max(300) }),
        },
      },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ items: z.array(IcpFelderShape) }) } },
      description: "Felder je Firma; Firmen ohne Profil und Kennzahlen fehlen in der Liste",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(icpFelderRoute, async (c) => {
  const { companyIds } = c.req.valid("json");
  const PROFIL_MAX = 700;
  const GEGENSTAND_MAX = 300;
  const [profile, stichworte, kennzahlen] = await Promise.all([
    getProducerPool("company-profile").query<{ id: string; profile: string; businessPurpose: string | null }>(
      `SELECT cp.id, left(cp.profile, $2) AS profile, left(cbp."businessPurpose", $3) AS "businessPurpose"
         FROM "CompanyProfile" cp
         LEFT JOIN "CompanyBusinessPurpose" cbp ON cbp.id = cp."businessPurposeId"
        WHERE cp.id = ANY($1::text[])`,
      [companyIds, PROFIL_MAX, GEGENSTAND_MAX],
    ),
    getProducerPool("company-profile").query<{ companyId: string; keyword: string }>(
      `SELECT "companyId", keyword FROM "CompanyKeyword" WHERE "companyId" = ANY($1::text[]) ORDER BY "companyId", keyword`,
      [companyIds],
    ),
    // Juengster Abschluss je Firma, Einzelabschluss vor Konzernabschluss; Zahlen geprueft gelesen.
    getProducerPool("company-publication").query<{ id: number; companyId: string; year: number | null }>(
      `SELECT DISTINCT ON (cp."companyId") cp.id, cp."companyId", cp.year
         FROM "CompanyPublication" cp
        WHERE cp."companyId" = ANY($1::text[])
        ORDER BY cp."companyId", cp.year DESC NULLS LAST, (cp.name ILIKE '%konzern%') ASC`,
      [companyIds],
    ),
  ]);
  const zahlen = await ladeKopfzahlen(companyIds, (sql, werte) => getProducerPool("company-publication").query(sql, werte) as never);
  // docs/PLAN_STELLEN_SIGNALE.md: offene Stellen (Titel) und Arbeitgeberleistungen
  // (aus Anzeigen und Karriereseite), damit ein ICP wie "bietet betriebliche
  // Altersvorsorge" oder "sucht SAP-Entwickler" im Bestand matchbar ist.
  const [stellen, karriere] = await Promise.all([
    getProducerPool("website").query<{ companyId: string; title: string; benefits: string[] | null }>(
      `SELECT "companyId", title, benefits FROM "JobPosting" WHERE "companyId" = ANY($1::text[]) ORDER BY "companyId", "releaseDate" DESC NULLS LAST`,
      [companyIds],
    ).catch(() => ({ rows: [] as Array<{ companyId: string; title: string; benefits: string[] | null }> })),
    getProducerPool("website").query<{ companyId: string; benefits: string[] | null }>(
      `SELECT "companyId", benefits FROM "CompanyKarriere" WHERE "companyId" = ANY($1::text[])`,
      [companyIds],
    ).catch(() => ({ rows: [] as Array<{ companyId: string; benefits: string[] | null }> })),
  ]);
  const je = new Map<string, z.infer<typeof IcpFelderShape>>();
  const hole = (id: string) => {
    let x = je.get(id);
    if (!x) {
      x = { companyId: id, profil: null, gegenstand: null, stichworte: [], mitarbeiter: null, umsatz: null, jahr: null, stellen: [], leistungen: [] };
      je.set(id, x);
    }
    return x;
  };
  for (const r of stellen.rows) {
    const x = hole(r.companyId);
    if (x.stellen.length < 10) x.stellen.push(r.title);
    for (const b of r.benefits ?? []) if (!x.leistungen.includes(b) && x.leistungen.length < 20) x.leistungen.push(b);
  }
  for (const r of karriere.rows) {
    const x = hole(r.companyId);
    for (const b of r.benefits ?? []) if (!x.leistungen.includes(b) && x.leistungen.length < 20) x.leistungen.push(b);
  }
  for (const r of profile.rows) {
    const x = hole(r.id);
    x.profil = r.profile || null;
    x.gegenstand = r.businessPurpose || null;
  }
  for (const r of stichworte.rows) {
    const x = hole(r.companyId);
    if (x.stichworte.length < 12) x.stichworte.push(r.keyword);
  }
  for (const r of kennzahlen.rows) {
    const x = hole(r.companyId);
    const z = zahlen.get(r.id)?.zahlen;
    x.mitarbeiter = z?.mitarbeiter?.wert ?? null;
    x.umsatz = z?.umsatz?.wert ?? null;
    x.jahr = r.year ?? null;
  }
  return c.json({ items: [...je.values()] }, 200);
});

// ---- POST /v1/companies/tech-stack -----------------------------------------
//
// T5 (v0.1.510) — firmenuebergreifende Abfrage der eingesetzten Systeme
// ("Welche meiner Firmen nutzen HubSpot?"). Quelle sind die
// `tech:<kategorie>`-Fakten, die der company-contact-Producer aus der
// Datenschutzerklaerung schreibt. Gleiches Muster wie die
// Watchlist-Pool-Route: der Desktop schickt seine Firmen-Liste mit.

const techStackRoute = createRoute({
  method: "post",
  path: "/companies/tech-stack",
  tags: [tag],
  summary: "Eingesetzte Systeme je Firmen-Liste (aus Datenschutzerklaerung)",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            companyIds: z.array(z.string().min(2)).min(1).max(300),
            /** Optionaler Anbieter-Filter, Teiltreffer, case-insensitiv. */
            vendor: z.string().min(2).max(80).optional(),
            /** Optionaler Kategorie-Filter, z. B. "crm". */
            kategorie: z.string().min(2).max(40).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            items: z.array(
              z.object({
                companyId: z.string(),
                companyName: z.string().nullable(),
                kategorie: z.string(),
                vendor: z.string(),
                evidenceUrl: z.string().nullable(),
              }),
            ),
          }),
        },
      },
      description: "eingesetzte Systeme",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(techStackRoute, async (c) => {
  const { companyIds, vendor, kategorie } = c.req.valid("json");
  const pool = getProducerPool("company-contact");
  const r = await pool.query<{
    companyId: string;
    companyName: string | null;
    kategorie: string;
    vendor: string;
    evidenceUrl: string | null;
  }>(
    `SELECT f."companyId"                     AS "companyId",
            co.name                           AS "companyName",
            substring(f.field from 6)         AS kategorie,
            f.value                           AS vendor,
            o."evidenceUrl"                   AS "evidenceUrl"
       FROM "Fact" f
       LEFT JOIN "Company" co ON co.id = f."companyId"
       LEFT JOIN "Observation" o ON o.id = f."lastObsId"
      WHERE f."entityType" = 'COMPANY'
        AND f.status = 'ACTIVE'
        AND f.field LIKE 'tech:%'
        AND f."companyId" = ANY($1::text[])
        AND ($2::text IS NULL OR f.value ILIKE '%' || $2 || '%')
        AND ($3::text IS NULL OR f.field = 'tech:' || $3)
      ORDER BY co.name NULLS LAST, f.field, f.value
      LIMIT 1000`,
    [companyIds, vendor ?? null, kategorie ?? null],
  );
  return c.json({ items: r.rows }, 200);
});

// ---- GET /v1/companies/:companyId/profile-changes --------------------------
//
// v0.1.460 — Geschäftsführer-Wechsel (und künftige Profil-Diffs).
// Quelle: ProfileChangeEvent in der Gateway-DB, geschrieben vom
// structured-content-Persist-Handler beim ManagingDirector-Diff.
// Konsument: Desktop-Heartbeat (Kandidaten-Kind "profile-change").

const profileChangesRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/profile-changes",
  tags: [tag],
  summary: "Profil-Änderungs-Ereignisse (Geschäftsführer-Wechsel)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({ items: z.array(ProfileChangeShape) }),
        },
      },
      description: "profile changes, newest first",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(profileChangesRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const items = await listProfileChanges(companyId, 20);
  return c.json({ items }, 200);
});

// ---- POST /v1/companies/:companyId/contacts/linkedin-url -------------------
//
// v0.1.476 — WL0-Konsequenz 3: gezielter LinkedIn-URL-Nachschlag.
// Der Desktop hat per SERP + Plausibilitaetscheck ein Profil zu einem
// bekannten Kontakt gefunden; persistiert wird ueber das VOLLE
// Sanitierungs-Nadeloehr (applySingleEmployeeCandidate) — nie direkt.
// Das Pfad-Gate (nur /in/-Profile, kanonische Form) wird hier
// zusaetzlich serverseitig erzwungen (400 bei Nicht-Profil-URLs).

const contactLinkedinRoute = createRoute({
  method: "post",
  path: "/companies/{companyId}/contacts/linkedin-url",
  tags: [tag],
  summary: "LinkedIn-Profil-URL fuer einen Kontakt nachtragen (Nadeloehr-Persist)",
  request: {
    params: CompanyIdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            fullName: z.string().min(3).max(200),
            linkedinUrl: z.string().min(10).max(500),
            title: z.string().max(200).optional(),
            evidenceUrl: z.string().max(1000).optional(),
            /** Ein Satz zum Anlass (LinkedIn-Lead: "Hat am … den Post … kommentiert"). */
            beschreibung: z.string().max(300).optional(),
            /** Herkunft des Kontakts; Standard agent:linkedin_lookup. */
            source: z.enum(["agent:linkedin_lookup", "linkedin-lead"]).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            saved: z.boolean(),
            personId: z.string(),
            created: z.boolean(),
            normalizedUrl: z.string(),
          }),
        },
      },
      description: "persistiert (kanonische Profil-URL)",
    },
    400: {
      content: { "application/json": { schema: ErrorShape } },
      description: "keine gueltige LinkedIn-Profil-URL (/in/)",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(contactLinkedinRoute, async (c) => {
  // O3 — Organisationsvorgabe „Kontakt-Recherche aus" gilt auch serverseitig.
  await requireFeature(getGatewayPool(), c.get("auth"), "kontakte");
  const { companyId } = c.req.valid("param");
  const body = c.req.valid("json");
  const normalized = normalizeLinkedInProfileUrl(body.linkedinUrl);
  if (!normalized) {
    throw new HTTPException(400, {
      message:
        "linkedinUrl ist keine LinkedIn-PROFIL-URL (erwartet linkedin.com/in/<slug>).",
    });
  }
  const auth = c.get("auth");
  let result: { personId: string; created: boolean };
  try {
    result = await applySingleEmployeeCandidate({
      companyId,
      candidate: {
        fullName: body.fullName,
        linkedinUrl: normalized,
        ...(body.title ? { title: body.title } : {}),
        ...(body.beschreibung ? { beschreibung: body.beschreibung } : {}),
      },
      source: body.source ?? "agent:linkedin_lookup",
      evidenceUrl: body.evidenceUrl ?? null,
      runId: `linkedin-lookup:${auth?.tenantId ?? "?"}:${Date.now()}`,
    });
  } catch (err) {
    // 2026-10-22: Uebernahmen aus LinkedIn-Leads scheiterten hier mit 500 ohne Spur im Log.
    logger.error({ err: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack?.split("\n").slice(0, 8).join(" | ") : undefined, companyId, source: body.source ?? "agent:linkedin_lookup" }, "[contacts/linkedin-url] Kontakt nicht angelegt");
    throw new HTTPException(500, { message: `Kontakt nicht angelegt: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}` });
  }
  return c.json(
    {
      saved: true,
      personId: result.personId,
      created: result.created,
      normalizedUrl: normalized,
    },
    200,
  );
});

// ---- POST /v1/companies/:companyId/contacts/person ---------------------------
// PM-2026-0061: gezielt recherchierte Einzelperson als Kontakt anlegen, auch ohne LinkedIn-Profil
// (Fund auf der Firmenwebsite oder XING). Gleiches Nadeloehr wie alle Kontakte; Pflicht ist ein
// Beleg: ein Profil oder die Seite, auf der Name und Firma stehen.
const contactPersonBody = z.object({
  fullName: z.string().min(3).max(200),
  title: z.string().max(200).optional(),
  linkedinUrl: z.string().max(500).optional(),
  xingUrl: z.string().max(500).optional(),
  evidenceUrl: z.string().max(1000).optional(),
  /** Ohne Rueckfrage beim Nutzer gefunden (Profilsuche des Kontakt-Producers, PM-2026-0089). */
  automatisch: z.boolean().optional(),
});
companiesRouter.post("/companies/:companyId/contacts/person", async (c) => {
  await requireFeature(getGatewayPool(), c.get("auth"), "kontakte");
  const companyId = c.req.param("companyId") ?? "";
  const body = contactPersonBody.safeParse(await c.req.json().catch(() => null));
  if (!companyId || !body.success) throw new HTTPException(400, { message: "invalid_body" });
  const linkedin = body.data.linkedinUrl ? normalizeLinkedInProfileUrl(body.data.linkedinUrl) : null;
  if (body.data.linkedinUrl && !linkedin) throw new HTTPException(400, { message: "linkedinUrl ist keine LinkedIn-Profil-URL (erwartet linkedin.com/in/<slug>)." });
  const xing = body.data.xingUrl && /^https:\/\/(www\.)?xing\.com\/profile\/[^/?#]+/i.test(body.data.xingUrl) ? body.data.xingUrl.split(/[?#]/)[0]! : null;
  const beleg = body.data.evidenceUrl && /^https?:\/\//i.test(body.data.evidenceUrl) ? body.data.evidenceUrl : null;
  if (!linkedin && !xing && !beleg) throw new HTTPException(400, { message: "Ohne Beleg wird keine Person angelegt: Profil-URL oder Fundstelle (evidenceUrl) angeben." });
  const auth = c.get("auth");
  // Wiedererfassungs-Sperre (C1): Eine auf Wunsch geloeschte Person legt keine Automatik neu an.
  if (body.data.automatisch && (await isPersonTombstoned(getProducerPool("company-contact"), { fullName: body.data.fullName, linkedinUrl: linkedin, xingUrl: xing }))) {
    return c.json({ saved: false, gesperrt: true }, 200);
  }
  try {
    const r = await applySingleEmployeeCandidate({
      companyId,
      candidate: { fullName: body.data.fullName, ...(body.data.title ? { title: body.data.title } : {}), ...(linkedin ? { linkedinUrl: linkedin } : {}), ...(xing ? { xingUrl: xing } : {}) },
      source: "agent:person_recherche",
      evidenceUrl: beleg ?? linkedin ?? xing,
      runId: `person-recherche:${auth?.tenantId ?? "?"}:${Date.now()}`,
      herkunft: { tenantId: auth?.tenantId ?? null, actorId: auth?.actorId ?? null },
    });
    return c.json({ saved: true, personId: r.personId, created: r.created, linkedinUrl: linkedin, xingUrl: xing }, 200);
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err), companyId }, "contacts/person: Kontakt nicht angelegt");
    throw new HTTPException(500, { message: `Kontakt nicht angelegt: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}` });
  }
});

/** Personen-Fakten, die firmenuebergreifend gelten (wer jemand ist, nicht wo erreichbar). */
const PERSON_IDENTITAET = new Set(["fullName", "firstName", "lastName", "linkedinUrl", "xingUrl"]);

// ---- GET /v1/companies/:companyId/contacts ---------------------------------

const contactsRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/contacts",
  tags: [tag],
  summary: "Get company contacts (W12)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: { "application/json": { schema: CompanyContactShape } },
      description: "contacts",
    },
    ...errorResponses,
  },
});

// §8.v3 — direct MPG read against `ava_company_contact`. The legacy
// fly upstream was destroyed in Phase 4; the company-contact compute-
// worker on the desktop now feeds reconciliation events to gateway's
// applyCompanyContactPersist, which writes Company + Fact +
// Observation + SignalEvent + Employment rows. We aggregate them per
// companyId here and return the same shape the legacy upstream did.
companiesRouter.openapi(contactsRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  try {
    const pool = getProducerPool("company-contact");

    const companyRes = await pool.query<{
      id: string;
      name: string | null;
      websiteUrl: string | null;
      createdAt: Date;
      updatedAt: Date;
    }>(
      `SELECT id, name, "websiteUrl", "createdAt", "updatedAt"
       FROM "Company" WHERE id = $1 LIMIT 1`,
      [companyId],
    );
    if (companyRes.rowCount === 0) {
      const { warumKeineKontakte } = await import("../../lib/kontakte-fehlen");
      throw new HTTPException(404, { message: await warumKeineKontakte(getGatewayPool(), c.get("auth").actorId, companyId) });
    }
    const company = companyRes.rows[0];

    // Pull the four child collections in parallel. Each is a
    // tenant-scoped, opaque-shape JSON blob from the renderer's
    // perspective (CompanyContactShape declares them as
    // record<string, unknown>[]) — we just SELECT * and pass through.
    const [facts, observations, signals, employments] = await Promise.all([
      // Fakten der Firma UND alle Fakten der Personen, die zu ihr gehoeren.
      //
      // Befund 2026-09-19: In der Firmenansicht standen Karten mit
      // "Unbekannte Person". Die Personen waren zuerst bei einer ANDEREN
      // Firma erfasst worden — dort liegen Name, Position und Profil. Kam
      // dieselbe Person spaeter hier dazu, entstand nur ein
      // `employmentCompanyId`-Fakt mit dieser companyId. Ein Filter allein
      // auf `companyId` fand den Namen deshalb nicht, und die Oberflaeche
      // setzte ihren Platzhalter ein. Im Herkunftsnachweis stand der Name
      // die ganze Zeit, weil der ueber die Person laedt statt ueber die
      // Firma — genau das ist hier nachgezogen.
      //
      // Sortiert: Fakten DIESER Firma zuerst. Traegt eine Person bei
      // mehreren Firmen eine Position, soll die hiesige gewinnen; die
      // Oberflaeche nimmt den ersten passenden Eintrag.
      pool.query(
        `SELECT f.*, (SELECT o."source" FROM "Observation" o WHERE o."id" = f."lastObsId") AS "lastSource"
           FROM "Fact" f
          WHERE f."companyId" = $1
             OR (f."entityType" = 'PERSON' AND f."entityId" IN (
                  SELECT DISTINCT "entityId" FROM "Fact"
                   WHERE "companyId" = $1 AND "entityType" = 'PERSON'
                ))
          ORDER BY (f."companyId" = $1) DESC, f."lastSeen" DESC`,
        [companyId],
      ),
      pool.query(`SELECT * FROM "Observation" WHERE "companyId" = $1`, [companyId]),
      pool.query(`SELECT * FROM "SignalEvent" WHERE "companyId" = $1`, [companyId]),
      // PM-2026-0062: Wer hier nur wegen der geteilten LinkedIn-Firmenseite einer Schwesterfirma
      // "beendet" wurde, bleibt in der Kontaktliste (aktuellTrotzGeteilterSeite).
      pool.query(`SELECT e.*, p."fullName", (NOT e."isCurrent" AND ${GETEILTE_SEITE_SQL}) AS "geteilteSeite" FROM "Employment" e LEFT JOIN "Person" p ON p.id = e."personId" WHERE e."companyId" = $1`, [companyId]),
    ]);
    employments.rows = aktuellTrotzGeteilterSeite(employments.rows as Array<{ personId?: string; isCurrent?: boolean; lastSeen?: Date; geteilteSeite?: boolean }>);
    // PM-2027-0135: Wer die Firma laut Handelsregister leitet, bleibt aktueller Kontakt, auch wenn
    // Website oder LinkedIn die Beschaeftigung beendet haben.
    const beschaeftigt = employments.rows as Array<{ companyId: string; personId?: string; fullName?: string | null; isCurrent?: boolean; lastSeen?: Date }>;
    if (beschaeftigt.some((e) => e.isCurrent === false)) employments.rows = aktuellLautRegister(beschaeftigt, await registerLeitungLaden([companyId]));

    // C1 — „Informiert am" (Art. 14) je Person fuer den aufrufenden Tenant.
    let personNotices: Array<{ personId: string; informedAt: string; channel: string | null }> = [];
    try {
      await ensurePersonComplianceSchema(pool);
      const pids = Array.from(new Set((employments.rows as Array<{ personId?: string }>).map((e) => e.personId).filter((x): x is string => !!x)));
      if (pids.length > 0) {
        const n = await pool.query<{ personId: string; informedAt: Date; channel: string | null }>(
          `SELECT "personId", "informedAt", "channel" FROM "PersonNotice" WHERE "tenantId" = $1 AND "personId" = ANY($2::text[])`,
          [c.get("auth").tenantId, pids],
        );
        personNotices = n.rows.map((x) => ({ personId: x.personId, informedAt: new Date(x.informedAt).toISOString(), channel: x.channel }));
      }
    } catch {
      /* Compliance-Tabellen optional */
    }

    // PM-2026-0063: Kontakte, deren LinkedIn-Profil zu einem Lead der Organisation gehoert,
    // tragen den Hinweis darauf, egal wie sie in den Bestand kamen. Nur lesend; ohne Leads leer.
    let personLeads: PersonLead[] = [];
    try {
      const profile = (facts.rows as Array<Record<string, unknown>>)
        .filter((f) => f.entityType === "PERSON" && f.field === "linkedinUrl" && f.status === "ACTIVE" && typeof f.value === "string")
        .map((f) => ({ personId: String(f.entityId ?? f.personId ?? ""), url: f.value as string }));
      personLeads = await leadsZuProfilen(getGatewayPool(), c.get("auth").tenantId, profile);
    } catch (err) {
      logger.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "contacts: Lead-Herkunft nicht lesbar (weiter ohne)");
    }

    // Befund 2026-10-10: Die Personen-Fakten anderer Firmen kamen vollstaendig mit
    // (joyce@quikk.de von QUIKK stand bei Strategic IT und wurde dort Beleg fuer
    // ein Adressmuster). Aus anderen Firmen nur noch die Identitaet (Name, Profile);
    // E-Mail, Telefon, Position usw. nur, wenn sie zu DIESER Firma gespeichert sind,
    // eine E-Mail ausserdem, wenn ihre Domain zur Website dieser Firma passt.
    const website = await firmenWebsite(companyId, company.websiteUrl);
    // 2026-10-12: Inaktive Ableitungen (pattern:*/zuordnung:*) und per Bounce,
    // Bereinigung oder Zusammenfuehrung deaktivierte Kontaktangaben sind keine
    // nuetzliche Historie — sie bleiben in der Datenbank (Herkunftsnachweis),
    // kommen aber nicht mehr auf die Kontaktkarte.
    const VERBORGENE_GRUENDE = new Set(["bounce", "fremde-domain", "zusammengefuehrt"]);
    const eigeneFakten = (facts.rows as Array<Record<string, unknown>>).filter((f) => {
      if (f.entityType === "PERSON" && f.status !== "ACTIVE") {
        const quelle = typeof f.lastSource === "string" ? f.lastSource : "";
        const grund = typeof f.deactivatedReason === "string" ? f.deactivatedReason : "";
        if ((f.field === "email" || f.field === "phone") && (/^(pattern|zuordnung):/.test(quelle) || VERBORGENE_GRUENDE.has(grund))) return false;
      }
      if (f.entityType !== "PERSON" || f.companyId === companyId) return true;
      const feld = String(f.field ?? "");
      if (PERSON_IDENTITAET.has(feld)) return true;
      if (feld === "email" && typeof f.value === "string") return passtZurFirma(f.value, website) === true;
      return false;
    });
    // Mehrere Namen einer Person (nach dem Zusammenfuehren „Christian“ und
    // „Christian Krebel“): nur die vollste Form ausliefern, damit ein spaeter
    // erneut gefundener Kurzname die Karte nicht wieder verkuerzt.
    const namensLaenge = (v: unknown) => (typeof v === "string" ? v.trim().split(/\s+/).length : 0);
    const vollsterName = new Map<string, number>();
    for (const f of eigeneFakten) {
      if (f.entityType === "PERSON" && f.field === "fullName" && f.status === "ACTIVE") {
        const k = String(f.entityId);
        vollsterName.set(k, Math.max(vollsterName.get(k) ?? 0, namensLaenge(f.value)));
      }
    }
    const angezeigteFakten = eigeneFakten.filter(
      (f) => !(f.entityType === "PERSON" && f.field === "fullName" && f.status === "ACTIVE" && namensLaenge(f.value) < (vollsterName.get(String(f.entityId)) ?? 0)),
    );

    return c.json(
      {
        id: company.id,
        companyName: company.name,
        // Website aus dem Firmenprofil, wenn die Kontakt-Datenbank keine hat (AVA leitet daraus die Mail-Domain ab).
        websiteUrl: website,
        companyFacts: angezeigteFakten,
        companyObservations: observations.rows as Array<Record<string, unknown>>,
        companySignals: signals.rows as Array<Record<string, unknown>>,
        employments: employments.rows as Array<Record<string, unknown>>,
        personNotices,
        personLeads,
        createdAt: company.createdAt.toISOString(),
        updatedAt: company.updatedAt.toISOString(),
      },
      200,
    );
  } catch (err) {
    // Re-throw HTTPExceptions (404 etc.) untouched. Anything else gets
    // logged with full detail so prod 500s aren't a black box; we've
    // hit two column-drift bugs (CompanyProfile.businessPurpose,
    // unknown contacts failure) without log visibility. Until we wire
    // proper structured logging across every route, an explicit catch
    // on the user-facing query routes is the smallest patch that buys
    // us forensics.
    if (err instanceof HTTPException) throw err;
    logger.error(
      {
        companyId,
        route: "/v1/companies/:companyId/contacts",
        err: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      },
      "contacts route 500",
    );
    throw err;
  }
});

// ---- GET /v1/companies/:companyId/structured-content -----------------------

const structuredContentRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/structured-content",
  tags: [tag],
  summary: "Get structured content (W13)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: { "application/json": { schema: StructuredContentShape } },
      description: "structured content",
    },
    ...errorResponses,
  },
});

// §8.v3 — structured-content lives only on the user's device now;
// gateway reads MPG directly. JOINs the ManagingDirector children
// in a second query to keep the two SQL statements simple.
companiesRouter.openapi(structuredContentRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const pool = getProducerPool("structured-content");
  const sc = await pool.query<{
    companyId: string;
    name: string | null;
    corporatePurpose: string | null;
    shareCapital: string | null;
    legalForm: string | null;
    street: string | null;
    houseNumber: string | null;
    zipCode: string | null;
    city: string | null;
    foundingYear: number | null;
    lastRegisterEntry: Date | null;
    lastRegisterModification: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `SELECT "companyId", name, "corporatePurpose", "shareCapital", "legalForm",
            street, "houseNumber", "zipCode", city, "foundingYear",
            "lastRegisterEntry", "lastRegisterModification", "createdAt", "updatedAt"
     FROM "StructuredContent" WHERE "companyId" = $1 LIMIT 1`,
    [companyId],
  );
  if (sc.rowCount === 0) {
    throw new HTTPException(404, { message: "not_found" });
  }
  const row = sc.rows[0];
  const mds = await pool.query<{
    firstName: string;
    lastName: string;
    birthDay: Date | null;
    city: string | null;
    rolle: string | null;
    bestelltAmt: string | null;
  }>(
    // "rolle" und "bestelltAmt" legt persist-bus (ensureGfSchema) erst beim Schreiben an; ueber den
    // Datensatz gelesen fehlen sie notfalls einfach, statt die Seite abzubrechen.
    `SELECT "firstName", "lastName", "birthDay", city, to_jsonb(md) ->> 'rolle' AS rolle, to_jsonb(md) ->> 'bestelltAmt' AS "bestelltAmt"
     FROM "ManagingDirector" md WHERE "companyId" = $1
     ORDER BY id`,
    [companyId],
  );
  const payload: z.infer<typeof StructuredContentShape> = {
    companyId: row.companyId,
    name: row.name ?? null,
    corporatePurpose: row.corporatePurpose ?? null,
    // Existing schema declares shareCapital + foundingYear as strings
    // for OpenAPI compatibility; coerce numerics to strings here.
    shareCapital:
      row.shareCapital === null || row.shareCapital === undefined
        ? null
        : String(row.shareCapital),
    legalForm: row.legalForm ?? null,
    street: row.street ?? null,
    houseNumber: row.houseNumber ?? null,
    zipCode: row.zipCode ?? null,
    city: row.city ?? null,
    foundingYear:
      row.foundingYear === null || row.foundingYear === undefined
        ? null
        : String(row.foundingYear),
    lastRegisterEntry: row.lastRegisterEntry
      ? row.lastRegisterEntry.toISOString()
      : null,
    lastRegisterModification: row.lastRegisterModification
      ? row.lastRegisterModification.toISOString()
      : null,
    managingDirectors: mds.rows.map((md) => ({
      firstName: md.firstName,
      lastName: md.lastName,
      birthDay: md.birthDay ? md.birthDay.toISOString() : null,
      city: md.city ?? null,
      rolle: md.rolle ?? null,
      rollenArt: rollenArtPerson(md, companyId),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  return c.json(payload, 200);
});


// ---------------------------------------------------------------------------
// v0.1.427 — PB3: Hybrid-Suche ueber die Publikations-Bloecke.
//
// BM25 laeuft ZENTRAL (tsvector german + ts_rank_cd ueber PublicationBlock);
// die Kandidaten gehen samt ihrer (beim Ingest lokal berechneten)
// Embeddings zurueck an den Desktop, der das Vektor-Reranking clientseitig
// macht — das Gateway braucht damit weder Embedder noch ANN-Index.
// Mehrere Queries pro Aufruf (LLM-Zerlegung der Nutzerfrage im Desktop);
// Deduplizierung hier, damit nicht dieselben Bloecke mehrfach reisen.

const publicationBlockSearchRoute = createRoute({
  method: "post",
  path: "/companies/{companyId}/publication-blocks/search",
  tags: [tag],
  summary: "Hybrid search over stored publication blocks (PB3)",
  request: {
    params: CompanyIdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            queries: z.array(z.string().min(2).max(200)).min(1).max(5),
            perQuery: z.number().int().min(5).max(50).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            candidates: z.array(
              z.object({
                runId: z.string(),
                ordinal: z.number(),
                year: z.number().nullable(),
                docName: z.string().nullable(),
                type: z.string(),
                text: z.string(),
                truncated: z.boolean(),
                bm25Ranks: z.array(z.number().nullable()),
                embedding: z.array(z.number()).nullable(),
              }),
            ),
          }),
        },
      },
      description: "BM25 candidates incl. stored embeddings",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(publicationBlockSearchRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const { queries, perQuery } = c.req.valid("json");
  const limit = perQuery ?? 30;
  const pool = getProducerPool("company-publication");

  interface Row {
    runId: string;
    ordinal: number;
    year: number | null;
    docName: string | null;
    type: string;
    text: string;
    embedding: number[] | null;
    rank: number;
  }

  const byKey = new Map<
    string,
    Omit<Row, "rank"> & { bm25Ranks: (number | null)[] }
  >();

  for (let qi = 0; qi < queries.length; qi++) {
    let rows: Row[] = [];
    try {
      const res = await pool.query<Row>(
        `SELECT "runId", ordinal, year, "docName", type, text, embedding,
                ts_rank_cd(tsv, websearch_to_tsquery('german', $2)) AS rank
         FROM "PublicationBlock"
         WHERE "companyId" = $1
           AND tsv @@ websearch_to_tsquery('german', $2)
         ORDER BY rank DESC
         LIMIT $3`,
        [companyId, queries[qi], limit],
      );
      rows = res.rows;
    } catch (err) {
      // 42P01 = Tabelle existiert noch nicht (nie Bloecke persistiert) —
      // leeres Ergebnis statt 500.
      if ((err as { code?: string }).code === "42P01") continue;
      throw err;
    }
    rows.forEach((r, rankIdx) => {
      const key = r.runId + "\u0000" + String(r.ordinal);
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          runId: r.runId,
          ordinal: r.ordinal,
          year: r.year,
          docName: r.docName,
          type: r.type,
          text: r.text,
          embedding: r.embedding,
          bm25Ranks: queries.map(() => null),
        };
        byKey.set(key, entry);
      }
      entry.bm25Ranks[qi] = rankIdx;
    });
  }

  const MAX_TEXT = 6000;
  const candidates = [...byKey.values()].map((e) => ({
    runId: e.runId,
    ordinal: e.ordinal,
    year: e.year,
    docName: e.docName,
    type: e.type,
    text: e.text.length > MAX_TEXT ? e.text.slice(0, MAX_TEXT) : e.text,
    truncated: e.text.length > MAX_TEXT,
    bm25Ranks: e.bm25Ranks,
    embedding: e.embedding,
  }));

  return c.json({ candidates }, 200);
});


// ---------------------------------------------------------------------------
// v0.1.430 — P2: Verarbeitung pro Firma aussetzen/fortsetzen.

const holdPutRoute = createRoute({
  method: "put",
  path: "/companies/{companyId}/hold",
  tags: [tag],
  summary: "Pause processing for one company (P2)",
  request: {
    params: CompanyIdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({ reason: z.string().max(300).optional() }),
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: z.object({ held: z.boolean() }) },
      },
      description: "company processing held",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(holdPutRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const { reason } = c.req.valid("json");
  await setHold(getGatewayPool(), companyId, reason ?? null);
  return c.json({ held: true }, 200);
});

const holdDeleteRoute = createRoute({
  method: "delete",
  path: "/companies/{companyId}/hold",
  tags: [tag],
  summary: "Resume processing for one company (P2)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: {
        "application/json": { schema: z.object({ held: z.boolean() }) },
      },
      description: "company processing resumed",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(holdDeleteRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  await clearHold(getGatewayPool(), companyId);
  return c.json({ held: false }, 200);
});


// ---------------------------------------------------------------------------
// v0.1.431 — P3: Firma aus der eigenen Sicht loeschen.
//
// Firmen sind geteilte Stammdaten — geloescht wird die NUTZER-Sicht:
// Tombstone + Purge der EntityProgress-Zeilen der EIGENEN Transaktionen;
// dadurch leergewordene Transaktionen verschwinden aus der Vorgaenge-Liste.
// Geteilte abgeleitete Daten (Publikations-Bloecke, Freshness) bleiben.

const companyDeleteRoute = createRoute({
  method: "delete",
  path: "/companies/{companyId}",
  tags: [tag],
  summary: "Delete company from the user's view (P3)",
  request: { params: CompanyIdParam },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            deleted: z.boolean(),
            removedRows: z.number(),
            hiddenTransactions: z.number(),
          }),
        },
      },
      description: "company removed from this user's view",
    },
    ...errorResponses,
  },
});

companiesRouter.openapi(companyDeleteRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  // Auth-Middleware garantiert einen Actor; defensiver Fallback haelt den
  // Tombstone wenigstens nutzerneutral fern statt zu crashen.
  const userId =
    (c.get("auth") as { actorId?: string | null })?.actorId ?? "__unknown__";

  // Eigene Transaktionen holen (Scope des Purges).
  let myTxIds: string[] = [];
  try {
    const list = await callUpstream<{
      transactions?: Array<{ id?: string }>;
    }>(c, "masterData", "/api/v1/transactions/users/user", {
      query: { pageNumber: 1, pageSize: 200 },
    });
    myTxIds = (list.transactions ?? [])
      .map((t) => t.id)
      .filter((id): id is string => typeof id === "string");
  } catch {
    // Upstream nicht erreichbar → Tombstone trotzdem setzen (Sicht-Filter
    // greift), Purge holt der naechste Loeschversuch nach.
  }

  const res = await tombstoneCompany(
    getGatewayPool(),
    userId,
    companyId,
    myTxIds,
  );
  return c.json({ deleted: true, ...res }, 200);
});

// ---- GET /v1/companies/:companyId/register-verlauf --------------------------
//
// Burggraben 1 (docs/PLAN_BURGGRABEN.md): jeder fruehere Registerstand, den der
// structured-content-Persist ueberschrieben hat (RegisterSnapshot, Gateway-DB),
// juengster zuerst. Der aktuelle Stand steht in /structured-content.

const RegisterVerlaufShape = z
  .object({
    id: z.string(),
    companyId: z.string(),
    quelle: z.string(),
    /** Felder, die sich beim Ersetzen geaendert haben (name, address, shareCapital, geschaeftsfuehrung, ...). */
    felder: z.array(z.string()),
    /** Letzte Bestaetigung dieses Stands. */
    bestandVon: z.string().nullable(),
    /** Zeitpunkt des neuen Stands, der diesen ersetzt hat. */
    ersetztAm: z.string(),
    stand: z.record(z.string(), z.unknown()),
  })
  .openapi("RegisterVerlauf");

const registerVerlaufRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/register-verlauf",
  tags: [tag],
  summary: "Register-Verlauf: fruehere Registerstaende mit geaenderten Feldern",
  request: { params: CompanyIdParam, query: z.object({ limit: z.coerce.number().int().min(1).max(500).optional() }) },
  responses: {
    200: { content: { "application/json": { schema: z.object({ items: z.array(RegisterVerlaufShape) }) } }, description: "Snapshots, juengster zuerst" },
    ...errorResponses,
  },
});

companiesRouter.openapi(registerVerlaufRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const { limit } = c.req.valid("query");
  const items = await listeRegisterVerlauf(companyId, limit ?? 50);
  return c.json({ items: items.map((i) => ({ ...i, stand: i.stand as unknown as Record<string, unknown> })) }, 200);
});

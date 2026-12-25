// v0.1.61 — global per-tenant company-matrix view.
//
// Backs the desktop's "Alle Firmen" / Globaler Status route. Reads
// every distinct companyId the tenant has touched (across every
// transaction of every user in the tenant), enriches each with the
// LATEST per-stage state from EntityProgress, and returns a paginated
// matrix.
//
// Why a dedicated endpoint instead of reusing /v1/transactions/:id/
// entities: that endpoint is per-transaction. A user with 30+ batches
// would have to flip through 30+ matrices to find "is Foo GmbH's
// profile done somewhere?". This collapses everything to the company
// level so a single view answers that question for every company.
//
// Aggregation logic, per (companyId, producer):
//   - der aktuelle Stand nach lib/stufen-stand.ts: ein Lauf mit frischem Lebenszeichen,
//     sonst der neueste Endzustand ("uebersprungen" nach "fertig" bleibt "fertig")
//   - state matches EntityProgress: completed | failed | skipped |
//     in_progress | pending. If no row exists for a stage, we default
//     to "pending" since the company has been dispatched (otherwise
//     it wouldn't be in master-data) but the producer hasn't touched
//     it yet OR the producer was disabled in the original transaction.
//
// Pagination comes from master-data as long as nothing has to be taken out.
// Deleted (tombstoned) and dormant companies only exist in the gateway DB, so
// with any of those the gateway loads the list and pages itself — see
// lib/meine-firmen-seite.ts.

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { callUpstream } from "../../lib/upstream";
import { getGatewayPool, getProducerPool } from "../../lib/producer-pools";
import { heldSubset } from "../../lib/company-holds";
import { alleGeloeschten } from "../../lib/company-tombstones";
import { firmenSeite } from "../../lib/meine-firmen-seite";
import { cacheCompanyNames } from "../../lib/company-names";
import { PROGRESS_PRODUCER_NAMES } from "../../lib/db-urls";
import { ErrorShape } from "./schemas";
import { aktuelleStufenZeile } from "../../lib/stufen-stand";

export const companiesMatrixRouter = new OpenAPIHono();

const StageStateShape = z
  .object({
    state: z.enum([
      "pending",
      "in_progress",
      "completed",
      "failed",
      "skipped",
    ]),
    updatedAt: z.string().nullable(),
    errorMessage: z.string().nullable(),
  })
  .openapi("CompanyMatrixStageState");

const CompanyMatrixRowShape = z
  .object({
    companyId: z.string(),
    name: z.string(),
    location: z.string(),
    /** ISO; the most-recent transaction.startTime that included this
     *  company. Surfaced so the desktop can show "last seen 2 days
     *  ago" next to the row. */
    lastSeenAt: z.string(),
    /** Register-Delta: ACTIVE | CLOSED | LOESCHUNG_ANGEKUENDIGT (Chip in der App). */
    registerStatus: z.string().optional(),
    insolvencyStatus: z.string().optional(),
    /** DE | AT | CH und amtliche Kennung (HRB 1234, FN 56247t). */
    country: z.string().optional(),
    registerType: z.string().optional(),
    registerNumber: z.string().optional(),
    /** Firmen-Verflechtungen: "<listeDatum>|<Hash der Gesellschafter>" der neuesten Liste (Statuswaechter Gesellschafterwechsel). */
    gesellschafterStand: z.string().nullable().optional(),
    /** Z5 (docs/PLAN_ABRECHNUNG_ZUGANG.md): Stufe der juengsten Aufnahme dieser Firma. */
    zugang: z.object({ stufe: z.string(), preisCents: z.number().int() }).nullable().optional(),
    /** P10 (docs/PLAN_PRICING_TIERS.md): aktiv | ruhend je Nutzer; geplant = Vormerkung zum Monatswechsel. */
    zustand: z.enum(["aktiv", "ruhend"]).optional(),
    geplant: z.object({ zustand: z.enum(["aktiv", "ruhend"]), ab: z.string() }).nullable().optional(),
    /** Per-producer latest state. Keys match PRODUCER_NAMES. */
    stages: z.record(z.string(), StageStateShape),
  })
  .openapi("CompanyMatrixRow");

const CompaniesMatrixResponseShape = z
  .object({
    pageNumber: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    count: z.number().int().nonnegative(),
    companies: z.array(CompanyMatrixRowShape),
  })
  .openapi("CompaniesMatrixResponse");

const CompaniesMatrixQuery = z.object({
  pageNumber: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().min(1).max(200).optional(),
  /** Laenderfilter DE | AT | CH | UK; fehlt = alle. */
  country: z.enum(["DE", "AT", "CH", "UK", "NO", "FI"]).optional(),
  /** Nur diese eine Firma. Die Firmenansicht fragt damit "steht sie in
   *  Meine Firmen?", ohne die ganze Liste zu holen: count ist 0 oder 1. */
  companyId: z.string().min(1).max(200).optional(),
  /** Nur Firmen, bei denen dieses Fokus-Thema (Schluessel) auf der Website gefunden wurde (docs/PLAN_THEMEN.md T5). */
  thema: z.string().min(1).max(80).optional(),
  /** P10: nur ruhende bzw. nur aktive Firmen des Nutzers (Vorfilter ueber die Firmen-IDs). */
  zustand: z.enum(["ruhend", "aktiv"]).optional(),
});

interface UpstreamCompany {
  companyId: string;
  name: string;
  location: string;
  lastSeenAt: string;
  registerStatus?: string;
  insolvencyStatus?: string;
  country?: string;
  registerType?: string;
  registerNumber?: string;
  gesellschafterStand?: string | null;
}
interface UpstreamPage {
  pageNumber: number;
  pageSize: number;
  count: number;
  companies: UpstreamCompany[];
}

/** Bis zu so vielen Firmen-IDs gehen als Parameter an master-data. */
const ID_PARAMETER_MAX = 300;

const matrixRoute = createRoute({
  method: "get",
  path: "/companies/matrix",
  tags: ["companies"],
  summary:
    "Global per-tenant company-matrix view (every company × per-producer latest state)",
  request: { query: CompaniesMatrixQuery },
  responses: {
    200: {
      content: { "application/json": { schema: CompaniesMatrixResponseShape } },
      description: "paginated list with per-stage state per company",
    },
    401: {
      content: { "application/json": { schema: ErrorShape } },
      description: "unauthenticated",
    },
  },
});

companiesMatrixRouter.openapi(matrixRoute, async (c) => {
  const auth = c.get("auth");
  if (!auth?.tenantId) {
    throw new HTTPException(401, { message: "auth_context_missing" });
  }
  const { pageNumber, pageSize, search, country, companyId, thema, zustand } = c.req.valid("query");
  const actorIdFuerZustand = (auth as { actorId?: string | null }).actorId ?? "";

  // ---- 0. Vorfilter Fokus-Thema: fuehrende Menge aus der Website-DB (Weg B, docs/PLAN_FILTER_TOOL.md) ----
  let themaIds: string[] | null = null;
  if (thema) {
    const r = await getProducerPool("website")
      .query<{ companyId: string }>(`SELECT DISTINCT "companyId" FROM "CompanyThema" WHERE schluessel = $1 AND "actorId" = $2 AND status = 'gefunden' LIMIT 5000`, [thema, actorIdFuerZustand || "-ohne-nutzer-"])
      .catch(() => ({ rows: [] as Array<{ companyId: string }> }));
    themaIds = r.rows.map((x) => x.companyId);
    if (themaIds.length === 0) return c.json({ pageNumber, pageSize, count: 0, companies: [] }, 200);
  }
  // ---- 0b. Was die Liste nicht zeigt (B31): geloeschte Firmen immer, ruhende je nach Filter (P10) ----
  const weg = await alleGeloeschten(getGatewayPool(), actorIdFuerZustand);
  let nurDiese: Set<string> | null = themaIds ? new Set(themaIds) : null;
  if (zustand) {
    const { ruhendeIds } = await import("../../lib/firmen-zustand");
    const ruhend = await ruhendeIds(getGatewayPool(), actorIdFuerZustand);
    if (zustand === "aktiv") for (const id of ruhend) weg.add(id);
    else nurDiese = new Set(nurDiese ? [...ruhend].filter((id) => nurDiese!.has(id)) : ruhend);
  }
  if (nurDiese) {
    for (const id of weg) nurDiese.delete(id);
    if (nurDiese.size === 0) return c.json({ pageNumber, pageSize, count: 0, companies: [] }, 200);
  }
  // Eine kurze Auswahl filtert master-data selbst; eine lange sprengte die Adresszeile (16 KB).
  const alsParameter = nurDiese !== null && nurDiese.size <= ID_PARAMETER_MAX ? [...nurDiese] : null;
  const behalten = alsParameter ? null : nurDiese ? (id: string) => nurDiese!.has(id) : weg.size > 0 ? (id: string) => !weg.has(id) : null;

  // ---- 1. master-data: page of {companyId, name, location, lastSeenAt} ----
  const upstream = await firmenSeite<UpstreamCompany>(
    (seite, groesse) =>
      callUpstream<UpstreamPage>(c, "masterData", "/api/v1/tenants/me/companies", {
        query: {
          pageNumber: seite,
          pageSize: groesse,
          ...(search ? { search } : {}),
          ...(country ? { country } : {}),
          ...(companyId ? { companyId } : {}),
          ...(alsParameter ? { companyIds: alsParameter.join(",") } : {}),
        },
      }),
    { pageNumber, pageSize, behalten },
  );
  const companyIds = upstream.companies.map((c) => c.companyId);

  // ---- 2. gateway: latest per-stage state for those companies ----
  //
  // Welche Zeile den aktuellen Stand zeigt, entscheidet lib/stufen-stand.ts (Umsetzungskatalog
  // 2026-12-13, B13): ein Lauf mit frischem Lebenszeichen gewinnt, sonst der neueste Endzustand.
  // Bis v0.1.1008 gewann jedes fruehere "fertig" (v0.1.279, gegen haengende gelbe Punkte); beim
  // Neu-Verarbeiten blieb der Punkt deshalb gruen, und ein spaeterer Fehler war nie zu sehen. Der
  // Schutz gegen haengendes Gelb bleibt: Ein "laeuft" ohne Lebenszeichen in den letzten
  // 30 Minuten zaehlt nicht.
  let stageRows: Array<{
    companyId: string;
    producer: string;
    state: string;
    errorMessage: string | null;
    updatedAt: Date;
    transactionId: string | null;
  }> = [];
  if (companyIds.length > 0) {
    const pool = getGatewayPool();
    const res = await pool.query(
      // Je Firma, Stufe und Zustand die juengste Zeile (hoechstens fuenf je Stufe); die Auswahl
      // daraus trifft aktuelleStufenZeile.
      `SELECT DISTINCT ON ("companyId", producer, state)
         "companyId", producer, state, "errorMessage", "updatedAt",
         "transactionId"
       FROM "EntityProgress"
       WHERE "companyId" = ANY($1::text[])
       ORDER BY "companyId", producer, state, "updatedAt" DESC`,
      [companyIds],
    );
    const jeStufe = new Map<string, typeof stageRows>();
    for (const r of res.rows as typeof stageRows) {
      const k = `${r.companyId}\u0000${r.producer}`;
      const liste = jeStufe.get(k);
      if (liste) liste.push(r);
      else jeStufe.set(k, [r]);
    }
    const jetzt = Date.now();
    for (const liste of jeStufe.values()) {
      const z = aktuelleStufenZeile(liste, jetzt);
      if (z) stageRows.push(z);
    }
  }

  // ---- 3. assemble the matrix shape ----
  // Group stageRows by companyId for O(1) lookup during the page walk.
  const byCompany = new Map<
    string,
    Map<
      string,
      {
        state: string;
        updatedAt: Date;
        errorMessage: string | null;
        transactionId: string | null;
      }
    >
  >();
  for (const r of stageRows) {
    let m = byCompany.get(r.companyId);
    if (!m) {
      m = new Map();
      byCompany.set(r.companyId, m);
    }
    m.set(r.producer, {
      state: r.state,
      updatedAt: r.updatedAt,
      errorMessage: r.errorMessage,
      transactionId: r.transactionId,
    });
  }

  // v0.1.434 — Namens-Cache als Nebeneffekt pflegen (fire-and-forget):
  // der Verarbeitungs-Feed loest Firmennamen serverseitig dagegen auf.
  void cacheCompanyNames(
    getGatewayPool(),
    upstream.companies.map((co) => ({
      companyId: co.companyId,
      name: (co as { name?: string }).name ?? "",
    })),
  );

  // v0.1.430 — P2: Ausgesetzt-Status je Firma mitliefern (Pause-Knopf).
  const heldSet = await heldSubset(
    getGatewayPool(),
    upstream.companies.map((co) => co.companyId),
  );

  // Z5 — Stufe je Firma aus der juengsten Zuordnung (konto-unabhaengig, die
  // Stufe gehoert zum Pool-Datensatz).
  const stufen = new Map<string, { stufe: string; preisCents: number }>();
  if (upstream.companies.length > 0) {
    const st = await getGatewayPool().query<{ companyId: string; stufe: string; preisCents: number | null }>(
      `SELECT DISTINCT ON ("companyId") "companyId", "stufe", "preisCents" FROM "UsageEntry"
        WHERE "companyId" = ANY($1::text[]) AND "stufe" IS NOT NULL
        ORDER BY "companyId", "zugeordnetAm" DESC NULLS LAST`,
      [upstream.companies.map((co) => co.companyId)],
    );
    for (const r of st.rows) stufen.set(r.companyId, { stufe: r.stufe, preisCents: r.preisCents ?? 0 });
  }
  // P10 — Zustand je Firma (ohne Zeile: aktiv).
  const { zustaende } = await import("../../lib/firmen-zustand");
  const zust = await zustaende(getGatewayPool(), actorIdFuerZustand, upstream.companies.map((co) => co.companyId));
  const companies = upstream.companies.map((co) => {
    type StageCell = {
      state: "pending" | "in_progress" | "completed" | "failed" | "skipped";
      updatedAt: string | null;
      errorMessage: string | null;
      /** v0.1.429 — Transaktion des Gewinner-Rows: der Renderer baut daraus
       *  die runId (tx:companyId) fuer Screenshots + Log-Filter. */
      transactionId: string | null;
    };
    const stages: Record<string, StageCell> = {};
    const found = byCompany.get(co.companyId) ?? new Map();
    for (const producer of PROGRESS_PRODUCER_NAMES) {
      const row = found.get(producer);
      if (row) {
        stages[producer] = {
          // Defensive: clamp to the enum we advertise to the client.
          state: normalizeState(row.state),
          updatedAt: row.updatedAt.toISOString(),
          errorMessage: row.errorMessage,
          transactionId: row.transactionId,
        };
      } else {
        // No EntityProgress row for this (company, producer) — the
        // producer was either never dispatched (services array
        // excluded it) or pre-§8.v3 (no EntityProgress seeding). We
        // surface "pending" rather than guessing; the desktop renders
        // it the same as a fresh import row.
        stages[producer] = {
          state: "pending",
          updatedAt: null,
          errorMessage: null,
          transactionId: null,
        };
      }
    }

    // v0.1.363 — company-profile / company-contact hängen vom
    // website-URL-Treffer ab (Producer dispatcht ihre Trigger nur bei
    // gefundener URL). Fand der LLM-Judge keine Webseite, läuft website
    // auf `failed` und es entsteht nie eine EntityProgress-Zeile für
    // Profil/Kontakt → die Zelle bliebe ewig `pending` (gelb). In genau
    // diesem Fall als `skipped` ableiten, damit die Matrix terminal wird.
    // (Spiegelt deriveDependentOnWebsite in transactions.ts.)
    {
      const websiteCell = stages["website"];
      const websiteTerminalNoResult =
        websiteCell?.state === "failed" || websiteCell?.state === "skipped";
      for (const dep of ["company-profile", "company-contact"] as const) {
        const cell = stages[dep];
        if (cell && cell.state === "pending" && websiteTerminalNoResult) {
          stages[dep] = {
            state: "skipped",
            updatedAt: websiteCell?.updatedAt ?? null,
            errorMessage: null,
            transactionId: null,
          };
        }
      }
      // E-Mail-Stufe: wird nur vom Contact-Lauf angestossen (auch bei dessen
      // skipped, nicht bei failed). Lief Kontakt fehl oder gar nicht, bleibt die
      // eigene Zeile sonst ewig pending.
      const kontakt = stages["company-contact"];
      const email = stages["company-email"];
      if (email && email.state === "pending" && kontakt && (kontakt.state === "failed" || (kontakt.state === "skipped" && websiteTerminalNoResult))) {
        stages["company-email"] = { state: "skipped", updatedAt: kontakt.updatedAt ?? null, errorMessage: null, transactionId: null };
      }
    }

    return {
      held: heldSet.has(co.companyId),
      companyId: co.companyId,
      name: co.name,
      location: co.location,
      lastSeenAt: co.lastSeenAt,
      registerStatus: co.registerStatus ?? "ACTIVE",
      insolvencyStatus: co.insolvencyStatus ?? "NONE",
      country: co.country ?? "DE",
      registerType: co.registerType,
      registerNumber: co.registerNumber,
      gesellschafterStand: co.gesellschafterStand ?? null,
      zugang: stufen.get(co.companyId) ?? null,
      zustand: zust.get(co.companyId)?.zustand ?? "aktiv",
      geplant: (() => {
        const z = zust.get(co.companyId);
        return z?.geplant && z.geplantAb ? { zustand: z.geplant, ab: z.geplantAb } : null;
      })(),
      stages,
    };
  });

  return c.json(
    {
      pageNumber: upstream.pageNumber,
      pageSize: upstream.pageSize,
      count: upstream.count,
      companies,
    },
    200,
  );
});

function normalizeState(
  s: string,
): "pending" | "in_progress" | "completed" | "failed" | "skipped" {
  if (
    s === "pending" ||
    s === "in_progress" ||
    s === "completed" ||
    s === "failed" ||
    s === "skipped"
  ) {
    return s;
  }
  return "pending";
}

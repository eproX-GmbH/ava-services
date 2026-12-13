import { startpaketVormerken } from "../../lib/startpaket";
import { resolveBillingAccountId } from "../../lib/billing";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { requireScope } from "../../middleware/auth";
import { callUpstream, callUpstreamBinary, callUpstreamBinaryExpectJson } from "../../lib/upstream";
import { setTransactionName } from "../../lib/transaction-names";
import { seedEntityProgressForTransaction } from "../../lib/entity-progress-seed";
import { buildXlsx } from "../../lib/xlsx-mini";
import { getGatewayPool } from "../../lib/producer-pools";
import { logger } from "../../lib/logger";
import {
  parseXlsxFirstSheet,
  buildRowMappings,
  detectCrmColumns,
} from "../../lib/xlsx-read";
import {
  upsertCrmLink,
  toCrmType,
  type ConfirmedSource,
} from "../../lib/crm-links";
import {
  CompanyIngestBody,
  CompanyIngestResponseShape,
  ErrorShape,
  FromListIngestBody,
  FromListIngestResponseShape,
  ImportExcelQuery,
  ImportExcelResponseShape,
  ImportPreviewShape,
} from "./schemas";

// =============================================================================
// §5.1 Excel import (W1 — start a transaction).
//
// Pipeline shape:
//
//   Desktop ──multipart──▶ db-gateway ──octet-stream──▶ master-data
//                                                          │
//                                                          ├─ create transaction row
//                                                          ├─ publish 6× CloudEvents
//                                                          │  (createStructuredContent,
//                                                          │   createWebsite, …)
//                                                          └─ Transaction-Id response header
//                                                          ▼
//                                                   gateway returns { transactionId }
//                                                          ▼
//                                              Desktop opens SSE on /v1/transactions/:id
//
// Why we route the binary through the gateway rather than letting Desktop
// hit master-data directly: scope/audit/JWT enforcement live here, the
// upstream URLs aren't reachable from outside the cluster, and uploads are
// the single largest payload we proxy — keeping the limit centralized
// (env: GATEWAY_MAX_UPLOAD_BYTES) avoids each upstream tuning its own.
// =============================================================================

export const importsRouter = new OpenAPIHono();
importsRouter.use("*", requireScope("import:write"));

const tag = "imports";
const errorResponses = {
  400: { content: { "application/json": { schema: ErrorShape } }, description: "bad request" },
  401: { content: { "application/json": { schema: ErrorShape } }, description: "unauthenticated" },
  403: { content: { "application/json": { schema: ErrorShape } }, description: "forbidden" },
  413: { content: { "application/json": { schema: ErrorShape } }, description: "payload too large" },
  429: { content: { "application/json": { schema: ErrorShape } }, description: "rate limited" },
  502: { content: { "application/json": { schema: ErrorShape } }, description: "upstream failure" },
} as const;

// ---- POST /v1/imports/excel ------------------------------------------------
//
// Spec (DESKTOP_DATA_FLOW.md §5.1):
//   Body:    multipart/form-data; the xlsx file under the `file` field.
//   Query:   companyNameIdentifiers[], city, name?, isFuzzy?
//   Returns: 202 { transactionId }
//
// We document multipart as the input contract because that's what HTML form
// uploads / fetch+FormData produce. Internally we extract the file's bytes
// and POST them as `application/octet-stream` to master-data — the existing
// upstream contract — capturing the `Transaction-Id` response header.

const importExcelRoute = createRoute({
  method: "post",
  path: "/imports/excel",
  tags: [tag],
  summary: "Upload companies excel and start a transaction (W1)",
  request: {
    query: ImportExcelQuery,
    body: {
      content: {
        "multipart/form-data": {
          schema: z
            .object({
              file: z
                .any()
                .openapi({ type: "string", format: "binary", description: "xlsx file" }),
            })
            .openapi("ImportExcelMultipart"),
        },
      },
      required: true,
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ImportPreviewShape } },
      description: "dry-run preview (when ?dryRun=true)",
    },
    202: {
      content: { "application/json": { schema: ImportExcelResponseShape } },
      description: "transaction accepted; pipeline events published",
    },
    ...errorResponses,
  },
});

importsRouter.openapi(importExcelRoute, async (c) => {
  const { companyNameIdentifiers, city, name, isFuzzy, dryRun, expectedCount } =
    c.req.valid("query");

  // Q-track v0.1.137 — Imports now ACCEPT UNCONDITIONALLY. The per-
  // company producer-trigger publish in master-data is the new quota
  // gate: each company calls `POST /internal/quota/try-reserve`; over-
  // quota companies get parked in `ParkedCompany` for the resume-worker.
  // No 402 from this endpoint anymore — that flow is dead.
  //
  // `expectedCount` stays in the request schema for backwards-compat
  // (older desktops still send it) but is informational only.
  void expectedCount;

  // Pull the file out of the multipart form. Hono's parseBody returns a File
  // (Web API) for binary parts. We accept either field name `file` or the
  // first binary part (forgiving for clients that name it `excel`/`xlsx`).
  const form = await c.req.parseBody().catch(() => null);
  if (!form || typeof form !== "object") {
    throw new HTTPException(400, { message: "expected multipart/form-data body" });
  }

  let file: File | undefined;
  const named = (form as Record<string, unknown>)["file"];
  if (named instanceof File) {
    file = named;
  } else {
    for (const v of Object.values(form)) {
      if (v instanceof File) { file = v; break; }
    }
  }
  if (!file) {
    throw new HTTPException(400, { message: "missing file part" });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  // v0.1.57 — dry-run path returns the JSON preview from master-data
  // verbatim, no transaction created.
  if (dryRun) {
    const { body } = await callUpstreamBinaryExpectJson(
      c,
      "masterData",
      "/api/v1/data-care",
      bytes,
      {
        contentType: "application/octet-stream",
        query: {
          companyNameIdentifiers,
          city,
          name,
          isFuzzy: String(isFuzzy),
          dryRun: "true",
        },
      },
    );
    return c.json(body as object, 200);
  }

  // Workstream C — peek at the xlsx headers; if any typed CRM-id
  // columns are present, pre-run a dry-run to resolve master-data
  // companyIds so we can persist CompanyCrmLink rows after commit.
  // Skipped entirely when no CRM headers are detected (the common
  // case — most uploads don't carry CRM ids), so the standard upload
  // path stays a single upstream call.
  let rowMappings: ReturnType<typeof buildRowMappings> = [];
  let hasCrmColumns = false;
  try {
    const sheet = parseXlsxFirstSheet(bytes);
    if (sheet) {
      const hits = detectCrmColumns(sheet);
      hasCrmColumns = hits.length > 0;
      if (hasCrmColumns) {
        rowMappings = buildRowMappings(sheet, companyNameIdentifiers, city);
      }
    }
  } catch (err) {
    logger.warn({ err }, "imports/excel: xlsx peek failed (continuing without CRM detection)");
  }

  const preMatchById = hasCrmColumns
    ? await resolveCompanyIdsViaDryRunRaw(
        c,
        bytes,
        companyNameIdentifiers,
        city,
        name ?? "",
        String(isFuzzy),
      )
    : new Map<string, string>();

  const { headers } = await callUpstreamBinary(
    c,
    "masterData",
    "/api/v1/data-care",
    bytes,
    {
      contentType: "application/octet-stream",
      query: { companyNameIdentifiers, city, name, isFuzzy: String(isFuzzy) },
    },
  );

  const transactionId = headers.get("transaction-id") ?? headers.get("Transaction-Id");
  if (!transactionId) {
    // Defensive: master-data >= the version that adds the header always sets
    // it. If it's missing we have a deploy mismatch — fail loudly rather than
    // hand back a useless 202.
    throw new HTTPException(502, { message: "upstream omitted Transaction-Id header" });
  }

  // Master-data accepts the `name` query param but doesn't currently
  // propagate it to the company-profile transaction record that backs
  // the read endpoints. Persist the gateway-side annotation so the
  // list / detail routes can overlay it. Idempotent: re-uploading the
  // same file with the same name is a no-op.
  setTransactionName(transactionId, name ?? null);

  // §8.v3 — populate the per-(company × producer) matrix with
  // pending rows immediately so the desktop transaction view is
  // non-empty before any producer has finished its first company.
  // Best-effort: failures are logged + swallowed inside the helper.
  await seedEntityProgressForTransaction(c, transactionId);

  if (hasCrmColumns && rowMappings.length > 0 && preMatchById.size > 0) {
    const auth = c.get("auth");
    if (auth?.tenantId) {
      for (const row of rowMappings) {
        const companyId = preMatchById.get(mappingKey(row.name, row.location));
        if (!companyId) continue;
        for (const link of row.crmLinks) {
          try {
            await upsertCrmLink(getGatewayPool(), {
              tenantId: auth.tenantId,
              companyId,
              crmType: link.crmType,
              crmExternalId: link.externalId,
              confirmedSource: "EXACT_MATCH",
            });
          } catch (err) {
            logger.warn(
              { err, companyId, crmType: link.crmType, externalId: link.externalId },
              "imports/excel: upsertCrmLink failed (continuing)",
            );
          }
        }
      }
    }
  }

  return c.json({ transactionId }, 202);
});

/**
 * Dry-run preview against master-data using a raw xlsx blob the user
 * uploaded. Returns a map keyed by `mappingKey(name, location)` →
 * companyId. Same shape + semantics as
 * `resolveCompanyIdsViaDryRun`, but used by the binary upload path
 * where the xlsx is the user's own and the query params have to
 * mirror the actual upload.
 */
async function resolveCompanyIdsViaDryRunRaw(
  c: Parameters<typeof callUpstreamBinaryExpectJson>[0],
  bytes: Uint8Array,
  companyNameIdentifiers: string[],
  city: string[],
  name: string,
  isFuzzy: string,
): Promise<Map<string, string>> {
  try {
    const { body } = await callUpstreamBinaryExpectJson(
      c,
      "masterData",
      "/api/v1/data-care",
      bytes,
      {
        contentType: "application/octet-stream",
        query: {
          companyNameIdentifiers,
          city,
          ...(name ? { name } : {}),
          isFuzzy,
          dryRun: "true",
        },
      },
    );
    const preview = body as MasterDataPreview;
    const out = new Map<string, string>();
    for (const m of preview.matched ?? []) {
      out.set(mappingKey(m.name, m.location), m.companyId);
    }
    return out;
  } catch (err) {
    logger.warn({ err }, "imports/excel: pre-commit dry-run failed (skipping CRM link persistence)");
    return new Map();
  }
}

// ---- POST /v1/companies (Phase 8.h) ----------------------------------------
//
// Single-row sibling of `/v1/imports/excel`. The body is JSON `{name, city,
// transactionName?, isFuzzy?}`; the gateway hand-encodes a 2-column,
// 1-data-row xlsx (see lib/xlsx-mini.ts) and POSTs it to the same upstream
// `/api/v1/data-care` endpoint as the bulk import. Response shape matches
// the bulk endpoint exactly (`{transactionId}`) so the desktop client
// can subscribe to the same SSE progress stream regardless of how the
// transaction was started.
//
// Why not let upstream accept JSON directly: master-data's xlsx parser is
// the only ingest path, and gating one extra route at the gateway keeps
// upstream untouched. If/when master-data grows a JSON ingest, swap the
// internals here without changing the desktop-facing shape.
//
// `companyNameIdentifiers` and `city` query strings on the upstream call
// must match the xlsx column headers — we pin both to "company"/"city"
// in the encoder and the URL so the parser correctly picks up the row.

const COMPANY_HEADER = "company";
const CITY_HEADER = "city";

const companyIngestRoute = createRoute({
  method: "post",
  path: "/companies",
  tags: [tag],
  summary: "Ingest one company (single-row sibling of /imports/excel)",
  request: {
    body: {
      content: { "application/json": { schema: CompanyIngestBody } },
      required: true,
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ImportPreviewShape } },
      description: "dry-run preview (when body.dryRun=true)",
    },
    202: {
      content: { "application/json": { schema: CompanyIngestResponseShape } },
      description: "transaction accepted; pipeline events published",
    },
    ...errorResponses,
  },
});

importsRouter.openapi(companyIngestRoute, async (c) => {
  const { name, city, transactionName, isFuzzy, dryRun, crm } = c.req.valid("json");

  // Q-track v0.1.137 — Single-row ingest accepts unconditionally.
  // Quota gating moved to master-data's per-company publish step.

  const xlsx = buildXlsx({
    headers: [COMPANY_HEADER, CITY_HEADER],
    rows: [[name, city]],
  });

  const effectiveTxName = transactionName ?? `Single ingest: ${name}`;

  // v0.1.57 — dry-run preview path.
  if (dryRun) {
    const { body } = await callUpstreamBinaryExpectJson(
      c,
      "masterData",
      "/api/v1/data-care",
      xlsx,
      {
        contentType: "application/octet-stream",
        query: {
          companyNameIdentifiers: COMPANY_HEADER,
          city: CITY_HEADER,
          name: effectiveTxName,
          isFuzzy: String(isFuzzy ?? false),
          dryRun: "true",
        },
      },
    );
    return c.json(body as object, 200);
  }

  // Workstream C — single-row sibling of the from-list flow. When the
  // caller named a source CRM, resolve the resulting companyId via a
  // dry-run preview before commit so we can persist the link with
  // confirmedSource=SINGLE_IMPORT.
  const preMatchById = crm
    ? await resolveCompanyIdsViaDryRun(
        c,
        xlsx,
        effectiveTxName,
        String(isFuzzy ?? false),
      )
    : new Map<string, string>();

  const { headers } = await callUpstreamBinary(
    c,
    "masterData",
    "/api/v1/data-care",
    xlsx,
    {
      contentType: "application/octet-stream",
      query: {
        companyNameIdentifiers: COMPANY_HEADER,
        city: CITY_HEADER,
        // Mirror the bulk endpoint's default-fallback name shape.
        name: effectiveTxName,
        isFuzzy: String(isFuzzy ?? false),
      },
    },
  );

  const transactionId =
    headers.get("transaction-id") ?? headers.get("Transaction-Id");
  if (!transactionId) {
    throw new HTTPException(502, {
      message: "upstream omitted Transaction-Id header",
    });
  }
  // Persist the gateway-side annotation so list/detail reads can
  // surface it; same rationale as POST /v1/imports/excel.
  setTransactionName(transactionId, effectiveTxName);
  // §8.v3 — same matrix-seeding rationale as the bulk endpoint above.
  await seedEntityProgressForTransaction(c, transactionId);

  if (crm) {
    const auth = c.get("auth");
    const companyId = preMatchById.get(mappingKey(name, city));
    const crmType = toCrmType(crm.type);
    if (auth?.tenantId && companyId && crmType) {
      try {
        await upsertCrmLink(getGatewayPool(), {
          tenantId: auth.tenantId,
          companyId,
          crmType,
          crmExternalId: crm.externalId,
          crmDisplayName: crm.displayName ?? null,
          confirmedSource: "SINGLE_IMPORT",
        });
      } catch (err) {
        logger.warn(
          { err, companyId, crmType },
          "single-ingest: upsertCrmLink failed (continuing)",
        );
      }
    }
  }
  return c.json({ transactionId }, 202);
});

// ---- POST /v1/imports/from-list (v0.1.57 — CRM Phase 2) --------------------
//
// Bulk JSON ingest used by the desktop's CRM-import flow. The agent fetches
// companies from the user's connected CRM (HubSpot/Salesforce/Dynamics),
// shapes them into `[{name, city}]`, and POSTs here. The gateway hand-encodes
// a multi-row xlsx and forwards it to master-data exactly like the file-
// upload endpoint — same upstream contract, same downstream pipeline.
//
// Why JSON-in / xlsx-out: master-data's xlsx parser is the canonical ingest
// path; teaching it a second JSON path doubles the surface area of the
// trickiest service in the cluster. The xlsx-mini encoder is already in the
// gateway and was always designed for multi-row output (this just exercises
// the path the single-row endpoint above doesn't).
//
// One transaction with N companies — NOT N transactions with 1 each — so the
// resulting matrix view stays coherent and SSE progress updates land on the
// same view the user opened after the import.

const fromListIngestRoute = createRoute({
  method: "post",
  path: "/imports/from-list",
  tags: [tag],
  summary:
    "Ingest a list of companies (JSON) and start one transaction. Used by the CRM-import flow; otherwise prefer /imports/excel for file uploads.",
  request: {
    body: {
      content: { "application/json": { schema: FromListIngestBody } },
      required: true,
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: ImportPreviewShape } },
      description: "dry-run preview (when body.dryRun=true)",
    },
    202: {
      content: { "application/json": { schema: FromListIngestResponseShape } },
      description: "transaction accepted; pipeline events published",
    },
    ...errorResponses,
  },
});

/** Hoechstens so viele ungefundene Zeilen je Import durch die zentrale Zuordnung. */
const VORAB_ZUORDNUNG_MAX = 200;

/**
 * Trockenlauf bei master-data (genauer Abgleich), dann fuer die nicht gefundenen Zeilen die
 * zentrale Zuordnung; sicher zugeordnete Zeilen bekommen Registername und -ort. Best-effort:
 * Jeder Fehler laesst die Eingabe unveraendert (der Import laeuft wie bisher).
 */
async function vorabZuordnen<R extends { name: string; city: string }>(
  c: Parameters<typeof callUpstreamBinaryExpectJson>[0],
  zeilen: R[],
  txName: string,
  country: string | undefined,
): Promise<R[]> {
  try {
    const xlsx = buildXlsx({ headers: [COMPANY_HEADER, CITY_HEADER], rows: zeilen.map((z) => [z.name, z.city]) });
    const { body } = await callUpstreamBinaryExpectJson(c, "masterData", "/api/v1/data-care", xlsx, {
      contentType: "application/octet-stream",
      query: { companyNameIdentifiers: COMPANY_HEADER, city: CITY_HEADER, name: txName, isFuzzy: "false", dryRun: "true", ...(country ? { country } : {}) },
    });
    const offen = new Set(((body as { unmatched?: Array<{ name: string; location: string }> }).unmatched ?? []).map((u) => `${u.name.trim().toLowerCase()}|${u.location.trim().toLowerCase()}`));
    const idx = zeilen
      .map((z, i) => ({ z, i }))
      .filter(({ z }) => offen.has(`${z.name.trim().toLowerCase()}|${z.city.trim().toLowerCase()}`))
      .slice(0, VORAB_ZUORDNUNG_MAX);
    if (idx.length === 0) return zeilen;
    const { zuordnenListe } = await import("../../lib/firmen-zuordnung-dienste");
    const { istSicher } = await import("../../lib/firmen-zuordnung");
    const z = await zuordnenListe(c, idx.map(({ z }) => ({ name: z.name, ort: z.city || null, land: country ?? "DE" })));
    const out = [...zeilen];
    let n = 0;
    idx.forEach(({ i }, k) => {
      const r = z[k];
      if (r && istSicher(r) && r.name && r.ort) {
        out[i] = { ...out[i]!, name: r.name, city: r.ort };
        n++;
      }
    });
    if (n > 0) logger.info({ zeilen: zeilen.length, offen: idx.length, zugeordnet: n }, "from-list: Zuordnung in Stufen");
    return out;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "from-list: Zuordnung in Stufen uebersprungen");
    return zeilen;
  }
}

importsRouter.openapi(fromListIngestRoute, async (c) => {
  const { companies: eingabe, transactionName, isFuzzy, dryRun, country, startpaket } = c.req.valid("json");
  // P2/P10 — keine Vorabpruefung des ganzen Imports mehr: master-data entscheidet je Firma
  // (try-reserve), was nicht passt, wird ruhend (docs/PLAN_PRICING_TIERS.md P10).
  void dryRun;

  // Q-track v0.1.137 — From-list ingest accepts unconditionally too.
  // Over-quota rows park in master-data's per-company publish step.

  const effectiveTxName =
    transactionName ?? `CRM import: ${eingabe.length} companies`;

  // Umsetzungskatalog 2026-12-13 (B3): Zeilen, die master-data nicht genau findet, gehen
  // durch die zentrale Zuordnung (Stammdaten-Suche wie im Suchfeld + Stufen). Sicher
  // zugeordnete Zeilen tragen danach den Registernamen und -ort, damit master-data sie
  // genau findet. So findet jeder Listenimport (Chat, CRM) dieselben Firmen wie die Suche.
  const companies = await vorabZuordnen(c, eingabe, effectiveTxName, country);

  const xlsx = buildXlsx({
    headers: [COMPANY_HEADER, CITY_HEADER],
    rows: companies.map((c) => [c.name, c.city]),
  });

  // v0.1.57 — dry-run preview path. Returns master-data's JSON envelope.
  if (dryRun) {
    const { body } = await callUpstreamBinaryExpectJson(
      c,
      "masterData",
      "/api/v1/data-care",
      xlsx,
      {
        contentType: "application/octet-stream",
        query: {
          companyNameIdentifiers: COMPANY_HEADER,
          city: CITY_HEADER,
          name: effectiveTxName,
          isFuzzy: String(isFuzzy ?? false),
          dryRun: "true",
          ...(country ? { country } : {}),
        },
      },
    );
    return c.json(body as object, 200);
  }

  // Workstream C — when any row carries a `crm` payload, resolve the
  // master-data companyId for each via a dry-run preview BEFORE
  // committing the actual import. Matched rows get persisted as
  // CompanyCrmLink entries. Rows that come back unmatched here are
  // skipped for linking on this pass (master-data will create new
  // companyIds on the commit but the response doesn't echo them — a
  // future backfill pass can pick those up).
  const hasCrm = companies.some((row) => row.crm);
  const preMatchById = hasCrm
    ? await resolveCompanyIdsViaDryRun(
        c,
        xlsx,
        effectiveTxName,
        String(isFuzzy ?? false),
        country,
      )
    : new Map<string, string>();

  // Ohne unscharfe Zuordnung uebernimmt master-data nur eindeutig gefundene
  // Zeilen. Findet sich keine einzige, entstuende ein leerer Vorgang, der nie
  // fertig wird (2026-10-11: UK-Firma ohne country gegen das deutsche Register).
  // Deshalb vorher pruefen und gar keinen Vorgang anlegen.
  if (!isFuzzy) {
    const gefunden = preMatchById.size > 0 ? preMatchById.size : await zugeordneteAnzahl(c, xlsx, effectiveTxName, country);
    if (gefunden === 0) {
      throw new HTTPException(422, {
        message:
          `keine_firma_zugeordnet: Keine der ${companies.length} Firmen wurde im Register (${country ?? "DE"}) eindeutig gefunden; es wurde kein Vorgang angelegt. ` +
          "Genaue Schreibweise und Ort per Firmensuche pruefen; Firmen ausserhalb Deutschlands brauchen das Land (AT, UK).",
      });
    }
  }

  const { headers } = await callUpstreamBinary(
    c,
    "masterData",
    "/api/v1/data-care",
    xlsx,
    {
      contentType: "application/octet-stream",
      query: {
        companyNameIdentifiers: COMPANY_HEADER,
        city: CITY_HEADER,
        name: effectiveTxName,
        isFuzzy: String(isFuzzy ?? false),
        ...(country ? { country } : {}),
      },
    },
  );

  const transactionId =
    headers.get("transaction-id") ?? headers.get("Transaction-Id");
  // Zugeordnete Firmen = veroeffentlicht + geparkt (Kontingent); fehlen die
  // Header (aeltere master-data), bleibt es bei der Zahl der Zeilen.
  const veroeffentlicht = Number(headers.get("x-published-count") ?? NaN);
  const geparkt = Number(headers.get("x-parked-count") ?? NaN);
  const zugeordnet =
    Number.isFinite(veroeffentlicht) && Number.isFinite(geparkt) ? veroeffentlicht + geparkt : companies.length;
  if (!transactionId) {
    throw new HTTPException(502, {
      message: "upstream omitted Transaction-Id header",
    });
  }
  setTransactionName(transactionId, effectiveTxName);
  // O4 — Startpaket VOR dem Seed vormerken (der bucht bezahlte Konten sofort).
  if (startpaket) {
    try {
      const auth = c.get("auth");
      const res = await callUpstream<{ companyIds?: string[] }>(c, "masterData", `/api/v1/transactions/${encodeURIComponent(transactionId)}/companies`);
      const billingAccountId = await resolveBillingAccountId(getGatewayPool(), { tenantId: auth.tenantId, actorId: auth.actorId ?? null });
      await startpaketVormerken(getGatewayPool(), { billingAccountId, transactionId, companyIds: res?.companyIds ?? [] });
    } catch (err) {
      logger.warn({ transactionId, err: err instanceof Error ? err.message : String(err) }, "from-list: Startpaket nicht vorgemerkt");
    }
  }
  await seedEntityProgressForTransaction(c, transactionId);

  // Persist CRM links for rows we resolved a companyId for.
  if (hasCrm) {
    const auth = c.get("auth");
    if (auth?.tenantId) {
      const source: ConfirmedSource = "EXACT_MATCH";
      for (const row of companies) {
        if (!row.crm) continue;
        const key = mappingKey(row.name, row.city);
        const companyId = preMatchById.get(key);
        if (!companyId) continue;
        const crmType = toCrmType(row.crm.type);
        if (!crmType) continue;
        try {
          await upsertCrmLink(getGatewayPool(), {
            tenantId: auth.tenantId,
            companyId,
            crmType,
            crmExternalId: row.crm.externalId,
            crmDisplayName: row.crm.displayName ?? null,
            confirmedSource: source,
          });
        } catch (err) {
          logger.warn(
            { err, companyId, crmType, externalId: row.crm.externalId },
            "from-list: upsertCrmLink failed (continuing)",
          );
        }
      }
    }
  }

  return c.json(
    { transactionId, companyCount: zugeordnet, providedCount: companies.length },
    202,
  );
});

// ---- POST /v1/imports/by-ids (2026-10-11) -----------------------------------
//
// Vorgang direkt aus Firmen-IDs (Firmensuche, MCP, Chat). Keine Zuordnung über
// Name und Ort, daher fuer alle Register gleich (DE, AT_…, UK_…). master-data
// legt den Vorgang wie beim Listenimport an (gemeinsamer Ablauf
// transaktion-starten); hier nur Name, Fortschritts-Zeilen und Antwort.

const byIdsRoute = createRoute({
  method: "post",
  path: "/imports/by-ids",
  tags: [tag],
  summary: "Start one transaction for known companies by their companyId (e.g. from company search). Works for every register country.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            companyIds: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
            transactionName: z.string().trim().min(1).max(200).optional(),
            /** Z10 — ganze Firma erneut verarbeiten: Frische-Markierungen aller
             *  Pool-Stufen loeschen (kostenpflichtig zum Stufensatz). Nur Admins. */
            erzwingen: z.boolean().optional(),
            /** P10: ausdrueckliche Aktivierung — bei vollem Kontingent 402 statt ruhend. */
            aktivieren: z.boolean().optional(),
            /** O4: Import des Start-Workflows zaehlt als Startpaket nicht aufs Kontingent (wie from-list). */
            startpaket: z.boolean().optional(),
            /** Umsetzungskatalog 2026-12-13 (B2/B3): Radar-Eintraege zu den Firmen; das Gateway merkt
             *  sich die Zuordnung (masterCompanyId), damit u. a. die Radar-Website die Firma findet. */
            discoveryIds: z.array(z.object({ discoveryId: z.string().trim().min(1).max(300), companyId: z.string().trim().min(1).max(64) })).max(500).optional(),
          }),
        },
      },
      required: true,
    },
  },
  responses: {
    202: {
      content: {
        "application/json": {
          schema: z
            .object({
              transactionId: z.string(),
              companyCount: z.number().int().nonnegative(),
              nichtGefunden: z.array(z.string()),
              /** P10: sofort aktive bzw. ruhend gelegte Firmen (null bei aelterem master-data). */
              aktiv: z.number().int().nullable(),
              ruhend: z.number().int().nullable(),
              ruhendIds: z.array(z.string()),
            })
            .openapi("ByIdsIngestResponse"),
        },
      },
      description: "transaction accepted; pipeline events published",
    },
    ...errorResponses,
  },
});

importsRouter.openapi(byIdsRoute, async (c) => {
  const { companyIds, transactionName, erzwingen, aktivieren, startpaket, discoveryIds } = c.req.valid("json");
  const name = transactionName ?? `Liste: ${companyIds.length} ${companyIds.length === 1 ? "Firma" : "Firmen"}`;
  if (discoveryIds && discoveryIds.length > 0) {
    const pool = getGatewayPool();
    for (const d of discoveryIds) {
      if (!companyIds.includes(d.companyId)) continue;
      await pool
        .query(`UPDATE "DiscoveredCompany" SET "masterCompanyId" = $1 WHERE "discoveryId" = $2 AND "masterCompanyId" IS NULL`, [d.companyId, d.discoveryId])
        .catch((err: unknown) => logger.warn({ err: err instanceof Error ? err.message : String(err), discoveryId: d.discoveryId }, "[imports] by-ids: Radar-Zuordnung nicht gemerkt"));
    }
  }
  // docs/PLAN_PRICING_TIERS.md P2/P10 — Vorabpruefung nur bei Neuverarbeitung (zaehlt wie eine
  // weitere Aufnahme) und ausdruecklicher Aktivierung; ein normaler Import teilt je Firma auf
  // (try-reserve: aktiv oder ruhend).
  const kontingentKonto = erzwingen || aktivieren
    ? await kontingentVorabpruefung(c, { companyIds, neuverarbeitung: Boolean(erzwingen) })
    : null;
  if (erzwingen) {
    const auth = c.get("auth");
    const { darfFirmaErzwingen, frischeLoeschen } = await import("../../lib/rollen");
    if (!(await darfFirmaErzwingen(getGatewayPool(), auth))) {
      throw new HTTPException(403, { message: "Erneute Verarbeitung erzwingen duerfen nur Owner oder Admins." });
    }
    const n = await frischeLoeschen(getGatewayPool(), companyIds);
    const { erzwingen: gesellschafterErzwingen } = await import("../../lib/verflechtungen");
    for (const id of companyIds) await gesellschafterErzwingen(getGatewayPool(), id).catch(() => undefined);
    logger.info({ companyIds: companyIds.length, geloescht: n, actorId: auth.actorId }, "[imports] by-ids erzwungen: Frische geloescht");
  }
  {
    // P10 — ein Import per ID ist der Wunsch, die Firma aktiv zu haben: vorher aktiv setzen,
    // damit try-reserve entscheidet (passt nicht → wieder ruhend) statt sie als ruhend abzuweisen.
    const auth = c.get("auth");
    if (auth.actorId) {
      await getGatewayPool().query(`UPDATE "FirmenZustand" SET zustand = 'aktiv', seit = NOW(), geplant = NULL, "geplantAb" = NULL, "geplantTausch" = '{}', "updatedAt" = NOW() WHERE "actorId" = $1 AND "companyId" = ANY($2::text[]) AND zustand = 'ruhend'`, [auth.actorId, companyIds]).catch(() => undefined);
    }
  }
  let r: { transactionId?: string; companyCount?: number; nichtGefunden?: string[]; publishedCount?: number; parkedCount?: number; geparkt?: string[] };
  try {
    r = await callUpstream(c, "masterData", "/api/v1/data-care/companies", { method: "POST", body: { companyIds, name } });
  } catch (err) {
    if (err instanceof HTTPException && err.status === 404) {
      throw new HTTPException(422, { message: `keine_firma_bekannt: Keine der ${companyIds.length} Firmen-IDs ist im Register bekannt. Erst per Firmensuche gueltige IDs holen.` });
    }
    throw err;
  }
  if (!r?.transactionId) throw new HTTPException(502, { message: "upstream omitted transactionId" });
  setTransactionName(r.transactionId, name);
  // O4 — Startpaket VOR dem Seed vormerken (der bucht bezahlte Konten sofort), wie bei from-list.
  if (startpaket) {
    try {
      const auth = c.get("auth");
      const billingAccountId = await resolveBillingAccountId(getGatewayPool(), { tenantId: auth.tenantId, actorId: auth.actorId ?? null });
      const nicht = new Set(r.nichtGefunden ?? []);
      await startpaketVormerken(getGatewayPool(), { billingAccountId, transactionId: r.transactionId, companyIds: companyIds.filter((id) => !nicht.has(id)) });
    } catch (err) {
      logger.warn({ transactionId: r.transactionId, err: err instanceof Error ? err.message : String(err) }, "by-ids: Startpaket nicht vorgemerkt");
    }
  }
  await seedEntityProgressForTransaction(c, r.transactionId);
  if (erzwingen && kontingentKonto) {
    const auth = c.get("auth");
    void neuverarbeitungVerbuchen(kontingentKonto, auth.actorId ?? null, companyIds).catch((err: unknown) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[imports] Neuverarbeitung nicht verbucht"));
  }
  {
    // P10 — aktivierte Firmen wieder aktiv setzen (falls sie ruhend waren) und Tombstones loesen.
    const auth = c.get("auth");
    if (auth.actorId) {
      const pool = getGatewayPool();
      const ruhend = new Set(r.geparkt ?? []);
      const aktiv = companyIds.filter((id) => !ruhend.has(id) && !(r.nichtGefunden ?? []).includes(id));
      if (aktiv.length > 0) {
        await pool.query(`DELETE FROM "CompanyTombstone" WHERE "userId" = $1 AND "companyId" = ANY($2::text[])`, [auth.actorId, aktiv]).catch(() => undefined);
      }
    }
  }
  return c.json({
    transactionId: r.transactionId, companyCount: r.companyCount ?? 0, nichtGefunden: r.nichtGefunden ?? [],
    aktiv: r.publishedCount ?? null, ruhend: r.parkedCount ?? null, ruhendIds: r.geparkt ?? [],
  }, 202);
});

/** P2 — wirft 402 kontingent_erschoepft (oder firmen_limit) mit Nutzlast fuer den Aufnahme-Dialog;
 *  gibt das Abrechnungskonto zurueck, wenn das Sitz-Modell greift (sonst null). */
async function kontingentVorabpruefung(
  c: { get: (k: "auth") => { tenantId: string; actorId: string | null } },
  args: { companyIds?: string[]; anzahl?: number; neuverarbeitung?: boolean },
): Promise<string | null> {
  const { kontingentPruefen } = await import("../../lib/kontingent");
  const auth = c.get("auth");
  const p = await kontingentPruefen(getGatewayPool(), { tenantId: auth.tenantId, actorId: auth.actorId ?? null, ...args });
  if (p.ok) return p.billingAccountId;
  const res = new Response(JSON.stringify({ error: p.code, ...p, ok: undefined }), { status: 402, headers: { "content-type": "application/json" } });
  throw new HTTPException(402, { res, message: p.meldung });
}

/** P2 — Neuverarbeitung ganzer Firmen durch den Kunden: Zeile je Firma, die im Monat schon im Bestand ist. */
async function neuverarbeitungVerbuchen(billingAccountId: string, actorId: string | null, companyIds: string[]): Promise<void> {
  const pool = getGatewayPool();
  const { readBillingAccount, effectiveTier, periodKeyFor } = await import("../../lib/billing");
  const { kostenSchaetzung } = await import("../../lib/kontingent");
  const acc = await readBillingAccount(pool, billingAccountId);
  if (!acc || acc.mode === "enterprise") return;
  const periodKey = periodKeyFor(effectiveTier(acc));
  const kosten = await kostenSchaetzung(pool, billingAccountId, periodKey, companyIds, { neuverarbeitung: true });
  const { randomUUID } = await import("node:crypto");
  for (const k of kosten) {
    if (!k.imBestand) continue; // neue Firmen zaehlen ueber den Bestand, nicht doppelt
    await pool.query(
      `INSERT INTO "NeuverarbeitungEntry" ("id", "billingAccountId", "periodKey", "companyId", "stufe", "preisCents", "actorId") VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), billingAccountId, periodKey, k.companyId, k.stufe, k.cents, actorId],
    );
  }
}

// =============================================================================
// Workstream C helpers
// =============================================================================

/** Key used to look up name+city → companyId in the dry-run result. */
function mappingKey(name: string, city: string): string {
  return `${name.trim().toLowerCase()}|${city.trim().toLowerCase()}`;
}

interface MasterDataPreview {
  matched?: Array<{
    name: string;
    location: string;
    companyId: string;
  }>;
}

/**
 * Run a dry-run preview against master-data and index its matched
 * rows by `mappingKey(name, location)`. Used to resolve master-data
 * companyIds before committing an import, so we can persist
 * CompanyCrmLink rows for matched companies in one pass.
 *
 * Returns an empty map on any upstream failure — CRM linking is a
 * best-effort side effect, not gate of the import.
 */
async function resolveCompanyIdsViaDryRun(
  c: Parameters<typeof callUpstreamBinaryExpectJson>[0],
  xlsx: Uint8Array,
  effectiveTxName: string,
  isFuzzy: string,
  country?: string,
): Promise<Map<string, string>> {
  try {
    const { body } = await callUpstreamBinaryExpectJson(
      c,
      "masterData",
      "/api/v1/data-care",
      xlsx,
      {
        contentType: "application/octet-stream",
        query: {
          companyNameIdentifiers: COMPANY_HEADER,
          city: CITY_HEADER,
          name: effectiveTxName,
          isFuzzy,
          dryRun: "true",
          ...(country ? { country } : {}),
        },
      },
    );
    const preview = body as MasterDataPreview;
    const out = new Map<string, string>();
    for (const m of preview.matched ?? []) {
      out.set(mappingKey(m.name, m.location), m.companyId);
    }
    return out;
  } catch (err) {
    logger.warn({ err }, "resolveCompanyIdsViaDryRun: pre-commit dry-run failed");
    return new Map();
  }
}

/**
 * Wie viele Zeilen master-data eindeutig zuordnet (Trockenlauf). Bei einem
 * Fehler des Trockenlaufs null: dann nicht blockieren, der Import laeuft wie bisher.
 */
async function zugeordneteAnzahl(
  c: Parameters<typeof callUpstreamBinaryExpectJson>[0],
  xlsx: Uint8Array,
  effectiveTxName: string,
  country?: string,
): Promise<number | null> {
  try {
    const { body } = await callUpstreamBinaryExpectJson(c, "masterData", "/api/v1/data-care", xlsx, {
      contentType: "application/octet-stream",
      query: {
        companyNameIdentifiers: COMPANY_HEADER,
        city: CITY_HEADER,
        name: effectiveTxName,
        isFuzzy: "false",
        dryRun: "true",
        ...(country ? { country } : {}),
      },
    });
    return ((body as MasterDataPreview).matched ?? []).length;
  } catch (err) {
    logger.warn({ err }, "from-list: Trockenlauf zur Zuordnungspruefung fehlgeschlagen (Import laeuft weiter)");
    return null;
  }
}

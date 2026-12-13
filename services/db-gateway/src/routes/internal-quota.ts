// Q-track v0.1.137 — Gateway-internal quota / park-state surface.
//
// HMAC-authed sibling of /v1. Master-data is the sole caller today; the
// resume-worker fan-out uses the same endpoints in the reverse
// direction. All routes are POST/GET/DELETE with JSON bodies; OpenAPI
// is intentionally skipped (this is an internal contract, not a public
// API), so we use plain Hono routes instead of @hono/zod-openapi.

import { Hono } from "hono";
import { getGatewayPool } from "../lib/producer-pools";
import { ensureBillingRowForQuota, periodKeyFor, isUnlimited, resolveBillingAccountId, UNLIMITED, readBillingAccount, zugangStand, ausgabenlimitReicht } from "../lib/billing";
import { internalAuthMiddleware } from "../middleware/internal-auth";
import { logger } from "../lib/logger";
import { VORPRUEFUNG_MONATSLIMIT, vorpruefungMonat } from "../lib/kontaktstrecke/store";

export const internalQuotaRouter = new Hono();

internalQuotaRouter.use("*", internalAuthMiddleware);

/** Parse the cached raw body (captured by the HMAC middleware) into JSON. */
function parseBody<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// POST /internal/quota/try-reserve
//
// Atomic "may this work proceed" gate. Locks the tenant's billing row,
// re-reads `used` from UsageEntry plus the live `parkedCount`, and
// returns `granted` when `used + parkedCount + count <= limit`. We DO
// NOT decrement here — the actual debit still happens via the persist-
// bus listener (`recordUsage`) when the structured-content persist
// event lands. This is just a gate that respects in-flight parks so
// two parallel imports don't race past the limit by their combined
// size.
//
// Body: { tenantId, userId?, count }
// Returns: { granted, used, limit, parkedCount, reason? }
//
// B1 — `userId` (master-data kennt ihn je Transaktion) loest das
// Abrechnungskonto auf: Organisation mit Sammelabrechnung → Organisation,
// sonst das persoenliche Konto des Nutzers. Ohne userId (Alt-Client)
// bleibt es der Tenant. Ein gesperrtes Konto (Zahlungsstoerung ueber die
// Karenz hinaus) wird wie „kein Kontingent" behandelt: parken, spaeter
// automatisch nachspielen (K7/K8).
internalQuotaRouter.post("/quota/try-reserve", async (c) => {
  const raw = c.get("internalRawBody");
  const body = parseBody<{ tenantId?: string; userId?: string | null; count?: number; companyId?: string | null; zweck?: string | null }>(raw);
  if (!body?.tenantId || typeof body.count !== "number" || body.count <= 0) {
    return c.json({ error: "bad_request" }, 400);
  }
  const { tenantId, count } = body;

  const pool = getGatewayPool();
  const billingAccountId = await resolveBillingAccountId(pool, { tenantId, actorId: body.userId ?? null });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Ensure billing row + lock it for the duration of the decision.
    const billing = await ensureBillingRowForQuota(client, billingAccountId);
    const periodKey = periodKeyFor(billing.tier);

    if (billing.status === "suspended") {
      await client.query("COMMIT");
      return c.json({ granted: false, used: 0, limit: billing.quotaLimit, parkedCount: 0, reason: "billing_suspended" });
    }

    // Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md, E4): Die Vorpruefung eines Kandidaten laedt nur
    // Registerdaten und zaehlt nicht als aktive Firma. Sie wird je Organisation und Monat gezaehlt
    // und gedeckelt; dieselbe Firma zaehlt im Monat einmal. Erst wer als Lead vollstaendig
    // aufbereitet wird, laeuft durch die gewoehnliche Reservierung weiter unten.
    if (body.zweck === "vorpruefung") {
      if (!body.companyId) {
        await client.query("COMMIT");
        return c.json({ error: "bad_request" }, 400);
      }
      const { reserviereVorpruefung } = await import("../lib/kontaktstrecke/store");
      const v = await reserviereVorpruefung(client, { tenantId, monat: vorpruefungMonat(), companyId: body.companyId, actorId: body.userId ?? null, limit: VORPRUEFUNG_MONATSLIMIT });
      await client.query("COMMIT");
      return c.json({ granted: v.granted, used: v.used, limit: VORPRUEFUNG_MONATSLIMIT, parkedCount: 0, ...(v.granted ? {} : { reason: "vorpruefung_limit" }) });
    }

    // Umsetzungskatalog 2026-12-13 (B1): Die Nachholung liest nur Register und Gesellschafterliste
    // einer Firma neu, die schon im Bestand des Nutzers ist (Auswahl in
    // lib/gesellschafterliste-nachholung.ts, nur ohne ruhende und geloeschte). Das zaehlt weder als
    // neue aktive Firma noch gegen die Vorpruefungen der Kontaktstrecke. Der Zweck kommt nur aus
    // dem Gateway selbst (interner, signierter Weg ueber master-data).
    if (body.zweck === "nachholung") {
      await client.query("COMMIT");
      return c.json({ granted: true, used: 0, limit: UNLIMITED, parkedCount: 0 });
    }

    // docs/PLAN_PRICING_TIERS.md P2 — Sitz-Modell: Kontingent je Nutzer bzw. Enterprise-
    // Firmen-Limit. Greift nur mit PRICING_TIERS=1 und nur fuer Konten im Modus sitz/enterprise;
    // alle anderen laufen unten den bisherigen Weg.
    {
      const { pricingAktiv, kontingentPruefen } = await import("../lib/kontingent");
      // P10 — eine vom Nutzer ruhend gelegte Firma wird durch Auffrischung oder
      // Listenimport nicht still aktiv; nur die Aktivierung (setzt vorher aktiv) darf das.
      if (pricingAktiv() && body.userId && body.companyId) {
        const { ruhendeIds } = await import("../lib/firmen-zustand");
        const r = await ruhendeIds(client, body.userId, [body.companyId]);
        if (r.has(body.companyId)) {
          await client.query("COMMIT");
          return c.json({ granted: false, used: 0, limit: UNLIMITED, parkedCount: 0, reason: "ruhend" });
        }
      }
      const konto = await readBillingAccount(client, billingAccountId);
      if (pricingAktiv() && konto && (konto.mode === "sitz" || konto.mode === "enterprise")) {
        const p = await kontingentPruefen(client, {
          tenantId,
          actorId: body.userId ?? null,
          ...(body.companyId ? { companyIds: [body.companyId] } : { anzahl: count }),
        });
        await client.query("COMMIT");
        if (p.ok) {
          // P10 — die Firma zaehlt ab jetzt im Monatsbestand (vorher im Seed fuer den ganzen Import).
          if (body.companyId && konto.mode === "sitz") {
            const { bestandAufnahme } = await import("../lib/bestand");
            await bestandAufnahme(pool, { tenantId, actorId: body.userId ?? null, companyIds: [body.companyId] });
          }
          return c.json({ granted: true, used: 0, limit: UNLIMITED, parkedCount: 0 });
        }
        return c.json({ granted: false, used: 0, limit: UNLIMITED, parkedCount: 0, reason: p.code, fehltCents: p.fehltCents, naechsterPlan: p.naechsterPlan });
      }
    }

    if (isUnlimited(billing.tier)) {
      await client.query("COMMIT");
      return c.json({
        granted: true,
        used: 0,
        limit: UNLIMITED,
        parkedCount: 0,
      });
    }

    const usedRes = await client.query<{ used: string }>(
      `SELECT COUNT(*)::text AS used
         FROM "UsageEntry"
        WHERE "billingAccountId" = $1 AND "periodKey" = $2`,
      [billingAccountId, periodKey],
    );
    // Geparkte Zeilen haengen am Daten-Tenant; sie zaehlen nur mit,
    // wenn der Tenant selbst das Abrechnungskonto ist (sonst gehoeren
    // sie anderen Mitgliedern mit eigenem Kontingent).
    const parkedRes = billingAccountId === tenantId
      ? await client.query<{ parked: string }>(
          `SELECT COUNT(*)::text AS parked FROM "ParkedCompany" WHERE "tenantId" = $1`,
          [tenantId],
        )
      : { rows: [{ parked: "0" }] };
    const used = Number(usedRes.rows[0]?.used ?? 0);
    const parkedCount = Number(parkedRes.rows[0]?.parked ?? 0);
    const limit = billing.quotaLimit;
    // Z9 — bezahlte Plaene ohne Firmen-Deckel; nur das Ausgabenlimit unten greift.
    let granted = limit === UNLIMITED || used + parkedCount + count <= limit;
    // Z7 — Ausgabenlimit des Kunden (nur bezahlte Plaene): geparkte Firmen zaehlen
    // vorsichtig mit, damit das Limit nicht ueber die Warteschlange umgangen wird.
    if (granted && billing.tier !== "free") {
      const konto = await readBillingAccount(client, billingAccountId);
      // 2026-10-15: wirksam ist das kleinere aus Kundenlimit (nur Pay-as-you-go)
      // und Betreiber-Limit (auch Enterprise, Fixpreis-Vertraege).
      const kundeLimit = isUnlimited(billing.tier) ? null : (konto?.ausgabenLimitCents ?? null);
      const betreiberLimit = konto?.betreiberLimitCents ?? null;
      const wirksam = betreiberLimit != null && (kundeLimit == null || betreiberLimit <= kundeLimit) ? betreiberLimit : kundeLimit;
      if (wirksam != null) {
        const z = await zugangStand(client, billingAccountId, periodKey, 0, wirksam);
        if (!ausgabenlimitReicht(z, count + parkedCount)) {
          granted = false;
          await client.query("COMMIT");
          return c.json({ granted: false, used, limit, parkedCount, reason: wirksam === betreiberLimit && betreiberLimit != null ? "betreiberlimit" : "ausgabenlimit" });
        }
      }
    }
    await client.query("COMMIT");
    return c.json({ granted, used, limit, parkedCount });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    logger.error(
      { err: err instanceof Error ? err.message : String(err), tenantId },
      "try-reserve failed",
    );
    return c.json({ error: "internal_error" }, 500);
  } finally {
    client.release();
  }
});

// POST /internal/quota/park
//
// Idempotent park insert. ON CONFLICT DO NOTHING so a retry-in-flight
// double-park collapses to a single row.
//
// Body: { tenantId, germanCompanyId, transactionId?, userId? }
// Returns: { parked: true, ruhend?: true }
//
// docs/PLAN_PRICING_TIERS.md P10 — im Sitz-Modell (PRICING_TIERS=1) wird aus
// "parken" "ruhend": die Firma bleibt im Vorgang des Nutzers (steht in Meine
// Firmen), wird aber nicht verarbeitet und nicht gezaehlt, bis der Nutzer sie
// aktiviert. Kein Resume-Worker fuer diese Zeilen.
internalQuotaRouter.post("/quota/park", async (c) => {
  const raw = c.get("internalRawBody");
  const body = parseBody<{
    tenantId?: string;
    germanCompanyId?: string;
    transactionId?: string | null;
    userId?: string | null;
  }>(raw);
  if (!body?.tenantId || !body.germanCompanyId) {
    return c.json({ error: "bad_request" }, 400);
  }
  {
    const { pricingAktiv } = await import("../lib/kontingent");
    if (pricingAktiv() && body.userId) {
      const { ruhendDurchKontingent } = await import("../lib/firmen-zustand");
      await ruhendDurchKontingent(body.userId, body.germanCompanyId);
      return c.json({ parked: true, ruhend: true });
    }
  }
  await getGatewayPool().query(
    `INSERT INTO "ParkedCompany"
       ("tenantId", "germanCompanyId", "transactionId", "parkedAt")
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT ("tenantId", "germanCompanyId") DO NOTHING`,
    [body.tenantId, body.germanCompanyId, body.transactionId ?? null],
  );
  return c.json({ parked: true });
});

// GET /internal/quota/parked-batch?tenantId=...&limit=...
internalQuotaRouter.get("/quota/parked-batch", async (c) => {
  const tenantId = c.req.query("tenantId");
  const limitRaw = c.req.query("limit");
  const limit = Math.min(Math.max(Number(limitRaw ?? 20), 1), 100);
  if (!tenantId) return c.json({ error: "bad_request" }, 400);
  const res = await getGatewayPool().query<{
    germanCompanyId: string;
    transactionId: string | null;
    parkedAt: Date;
  }>(
    `SELECT "germanCompanyId", "transactionId", "parkedAt"
       FROM "ParkedCompany"
      WHERE "tenantId" = $1
      ORDER BY "parkedAt" ASC
      LIMIT $2`,
    [tenantId, limit],
  );
  return c.json({
    items: res.rows.map((r) => ({
      germanCompanyId: r.germanCompanyId,
      transactionId: r.transactionId,
      parkedAt: r.parkedAt.toISOString(),
    })),
  });
});

// DELETE /internal/quota/parked/:tenantId/:germanCompanyId
internalQuotaRouter.delete("/quota/parked/:tenantId/:germanCompanyId", async (c) => {
  const tenantId = c.req.param("tenantId");
  const germanCompanyId = c.req.param("germanCompanyId");
  await getGatewayPool().query(
    `DELETE FROM "ParkedCompany"
       WHERE "tenantId" = $1 AND "germanCompanyId" = $2`,
    [tenantId, germanCompanyId],
  );
  return c.json({ deleted: true });
});

// GET /internal/quota/parked-count?tenantId=...
internalQuotaRouter.get("/quota/parked-count", async (c) => {
  const tenantId = c.req.query("tenantId");
  if (!tenantId) return c.json({ error: "bad_request" }, 400);
  const res = await getGatewayPool().query<{ parked: string }>(
    `SELECT COUNT(*)::text AS parked FROM "ParkedCompany" WHERE "tenantId" = $1`,
    [tenantId],
  );
  return c.json({ parkedCount: Number(res.rows[0]?.parked ?? 0) });
});

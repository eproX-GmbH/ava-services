import { mitStripeModus, stripeModusVon } from "../lib/stripe-client";
import { OpenAPIHono } from "@hono/zod-openapi";
import { authMiddleware } from "../middleware/auth";
import { ensureTenantForAuth, DEFAULT_POLICY } from "../lib/tenants";
import { getGatewayPool } from "../lib/producer-pools";
import { logger } from "../lib/logger";
import { rateLimitMiddleware } from "../middleware/rate-limit";
import { auditMiddleware } from "../middleware/audit";
import { companiesRouter } from "./v1/companies";
import { companyWritesRouter } from "./v1/company-writes";
import { websiteVorgabeRouter } from "./v1/website-vorgabe";
import { importsRouter } from "./v1/imports";
import { transactionsRouter } from "./v1/transactions";
import { localAmqpRouter } from "./v1/local-amqp";
import { proxyRouter } from "./v1/proxy";
import { tenantsRouter } from "./v1/tenants";
import { sitzeRouter } from "./v1/sitze";
import { firmenZustandRouter } from "./v1/firmen-zustand";
import { problemMeldungenRouter } from "./v1/problem-meldungen";
import { notizenRouter } from "./v1/notizen";
import { llmProxyRouter } from "./v1/llm-proxy";
import { personsRouter } from "./v1/persons";
import { producersRouter } from "./v1/producers";
import { crmRouter } from "./v1/crm";
import { usageRouter } from "./v1/usage";
import { vorabanalyseRouter } from "./v1/vorabanalyse";
import { stammdatenRouter } from "./v1/stammdaten";
import { betreiberNutzerRouter } from "./v1/betreiber-nutzer";
import { betreiberCloudRouter } from "./v1/betreiber-cloud";
import { betreiberStagingRouter } from "./v1/betreiber-staging";
import { cloudRouter } from "./v1/cloud";
import { linkedinLeadsRouter } from "./v1/linkedin-leads";
import { billingRouter } from "./v1/billing";
import { seatBillingRouter } from "./v1/seat-billing";
import { companiesMatrixRouter } from "./v1/companies-matrix";
import { bestandssucheRouter } from "./v1/bestandssuche";
import { dienstWebhooksRouter } from "./v1/dienst-webhooks";
import { kontaktstreckeRouter } from "./v1/kontaktstrecke";
import { companyStateRouter } from "./v1/company-state";
import { verflechtungenRouter } from "./v1/verflechtungen";
import { companiesVerflechtungenRouter } from "./v1/companies-verflechtungen";
import { companiesResearchRouter } from "./v1/companies-research";
import { companiesCrmRouter } from "./v1/companies-crm";
import { geoRouter } from "./v1/geo";
import { discoveryRouter } from "./v1/discovery";
import { emailPatternsRouter } from "./v1/email-patterns";
import { kontakteAbgleichRouter } from "./v1/kontakte-abgleich";
import { registerJobsRouter } from "./v1/register-jobs";
import { relevanzRouter } from "./v1/relevanz";
import { alertsNeuheitenRouter } from "./v1/alerts-neuheiten";
import { firmenEreignisseRouter } from "./v1/firmen-ereignisse";
import { companiesKundenRouter } from "./v1/companies-kunden";
import { verbindungenRouter } from "./v1/verbindungen";
import { buyingCenterRouter } from "./v1/buying-center";
import { onboardingRouter } from "./v1/onboarding";
import { kontoRouter } from "./v1/konto";

// /v1 router.
//
// Scope is governed by `DESKTOP_DATA_FLOW.md` — every endpoint mounted here
// must trace back to a workflow (W1..W25). Implementation order is locked
// in that doc's §11:
//   1. §4.1 Company reads     ← done
//   2. §6  SSE bridge         ← done
//   3. §4.2 Transaction reads ← done (snapshot views; live progress via SSE)
//   4. §4.3 Evaluation reads  ← done (cluster GET stubbed 501 — upstream gap)
//   5. §5.1 Excel import      ← done
//   6. §5.2 Evaluation writes ← done
//   7. §5.3 Corrections       ← done — Step 5 endpoints complete
//
// Every /v1 route runs: auth → rate-limit → audit.
export const v1 = new OpenAPIHono();

v1.use("*", authMiddleware);
// Staging (docs/PLAN_STAGING.md ST4): Stripe-Aufrufe im Zahlungsmodus der Organisation (live/test).
v1.use("*", async (c, next) => {
  const tenantId = (c.get("auth") as { tenantId?: string } | undefined)?.tenantId;
  if (!tenantId) return next();
  const modus = await stripeModusVon(getGatewayPool(), tenantId).catch(() => "live" as const);
  return mitStripeModus(modus, () => next());
});
v1.use("*", rateLimitMiddleware);
v1.use("*", auditMiddleware);

// v0.1.64 — Hono matches in registration order. The companies router
// owns `/companies/{companyId}` (literal-vs-param matching is FIFO,
// not "longest-literal-wins"), so it would catch `/companies/matrix`
// with companyId="matrix" before the dedicated matrix router gets a
// chance. Mounting matrix-router FIRST ensures the literal path
// resolves correctly.
v1.route("/", companiesMatrixRouter);
// Bestandssuche: fester Pfad /companies/bestand/suche vor den /companies/{companyId}-Routen.
v1.route("/", bestandssucheRouter);
v1.route("/", dienstWebhooksRouter);
// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md) — eigener Pfad /kontaktstrecke/…
v1.route("/", kontaktstreckeRouter);
// P10 — aktiv/ruhend je Nutzer (vor companiesRouter wegen /firmen/... Praefix).
v1.route("/", firmenZustandRouter);
// docs/PLAN_PROBLEM_MELDEN.md — Problemmeldungen (Nutzer) und Triage (Betreiber).
v1.route("/", problemMeldungenRouter);

// Workstream C — /companies/:id/crm reads. Must mount BEFORE the
// generic companiesRouter so its `/companies/{companyId}` glob
// doesn't swallow the more-specific `/companies/{id}/crm[/...]`
// paths (same FIFO rationale as companiesMatrixRouter above).
v1.route("/", companiesCrmRouter);

// §4.1 Company reads (W6-W13).
// M3 (E-Mail-Muster) — vor dem generischen companiesRouter (Glob).
v1.route("/", emailPatternsRouter);
// Doppelte Personen zusammenführen (2026-10-10) — vor dem Glob des companiesRouter.
v1.route("/", kontakteAbgleichRouter);
// Relevanz (docs/PLAN_RELEVANZ.md) — eigener Pfad, keine Glob-Kollision.
v1.route("/", relevanzRouter);
// Neuheiten fuer den Heartbeat (2026-10-05) — eigener Pfad /alerts/…
v1.route("/", alertsNeuheitenRouter);
v1.route("/", firmenEreignisseRouter);
// Buying Center (docs/PLAN_BUYING_CENTER.md) — eigener Pfad.
v1.route("/", buyingCenterRouter);
// Kunden/Referenzen (docs/PLAN_KUNDEN.md) — vor dem generischen companiesRouter (Glob).
v1.route("/", companiesKundenRouter);
v1.route("/", verbindungenRouter);
// PM-2026-0045 — Website von Hand vorgeben; vor dem generischen companiesRouter.
v1.route("/", websiteVorgabeRouter);
v1.route("/", companiesRouter);

// §4.2 Transaction reads (W2-W5) + §6 SSE bridge (W4).
v1.route("/", transactionsRouter);
// Vorabanalyse (Betreiber-Werkzeug, docs/PLAN_VORABANALYSE.md).
v1.route("/", vorabanalyseRouter);
// Stammdatenpflege (Betreiber, 2026-10-18).
v1.route("/", stammdatenRouter);
v1.route("/", betreiberNutzerRouter);
// AVA Cloud in Selbstbedienung, Z1 (docs/PLAN_CLOUD_SELBSTBEDIENUNG.md).
v1.route("/", betreiberCloudRouter);
v1.route("/", betreiberStagingRouter);
v1.route("/", cloudRouter);
v1.route("/", linkedinLeadsRouter);

// §5.1 Excel import (W1).
v1.route("/", importsRouter);

// §5.3 Manual corrections (W23, W24, W25).
v1.route("/", companyWritesRouter);

// 8.v1.3 — local-producer AMQP credential handout. Bearer-gated;
// returns the broker URL the desktop's ProducerSupervisor injects
// into spawned producer Node subprocesses.
v1.route("/", localAmqpRouter);

// §8.v3 — operator-paid API key proxies (today: valueserp). The
// localized website + company-contact producers POST here instead
// of holding the operator's key on-device.
v1.route("/", proxyRouter);

// §8.v3 cosmetics — per-producer queue depth (Settings panel).
v1.route("/", producersRouter);

// §8.v3 CRM — OAuth code-exchange + refresh proxy for Salesforce /
// HubSpot / Dynamics. Tokens never persist on the gateway; desktop
// stores them in the OS keychain via Electron safeStorage.
v1.route("/", crmRouter);

// M1 monetization (v0.1.59) — read-only quota snapshot. Writes happen
// via persist-bus side effect (lib/billing.ts) and the M3 Stripe
// webhook; the desktop just reads.
v1.route("/", usageRouter);

// M3 monetization (v0.1.73) — Stripe Checkout + Customer Portal.
// Webhook is mounted SEPARATELY at app-level (see index.ts) because
// it's signature-authed, not JWT-authed, and the v1 chain would
// reject it.
v1.route("/", billingRouter);

// v0.1.63 — F3 producer pre-check. /v1/companies/:id/state returns
// per-stage ContentFreshness (updatedAt + llmTier). Producers query
// this at compute start and skip if data is fresh+same-or-better-tier.
v1.route("/", companyStateRouter);
v1.route("/", verflechtungenRouter);
v1.route("/", companiesVerflechtungenRouter);
v1.route("/", companiesResearchRouter);

// Phase 0 Firmen-Discovery (PLAN_FIRMEN_DISCOVERY.md) — Ortsgraph.
// GET /geo/places?near=…&radiusKm=… (GeoPlace lazy-geseedet aus dem
// eingecheckten GeoNames-Destillat).
v1.route("/", geoRouter);

// Phase 1 Firmen-Discovery — Scan-Quota + geteilter Kandidaten-Bestand.
v1.route("/", discoveryRouter);

// O1 — Organisationen (docs/PLAN_ORGANISATIONEN.md).
v1.route("/", tenantsRouter);
// docs/PLAN_PRICING_TIERS.md P2 — Sitze, Plan-Anfrage, Pay-as-you-go-Freigabe.
v1.route("/", sitzeRouter);
v1.route("/", notizenRouter);

// B2 — Seat-Sammelabrechnung (docs/PLAN_ABRECHNUNG_SEATS.md).
v1.route("/", seatBillingRouter);

// O4 — Stellvertreter-Proxy (Organisationsschluessel, Metering, Prompt-Audit).
v1.route("/", llmProxyRouter);

// C1 — Personen: Herkunftsnachweis, Loeschung, Art. 14.
v1.route("/", personsRouter);

// Onboarding O1/O2 — Start-Analyse und einmalige Abholung des ICP-Vorschlags.
v1.route("/", onboardingRouter);

// Konto loeschen / deaktivieren (docs/PLAN_KONTO_LOESCHEN.md).
v1.route("/", kontoRouter);

// Register-Delta S3 (docs/PLAN_STAMMDATEN_DELTA.md) — Job-Queue fuer Worker.
v1.route("/", registerJobsRouter);

// Retained for smoke-testing auth end-to-end. Safe to remove once clients
// exist — no workflow reference.
// T4 — liefert zusaetzlich tenantName/role/memberCount/email und stellt
// Tenant + Mitgliedschaft sicher (Upsert, nur hier — nicht pro Request).
v1.get("/whoami", async (c) => {
  const auth = c.get("auth");
  try {
    return c.json(await ensureTenantForAuth(getGatewayPool(), auth));
  } catch (err) {
    // Tenant-Tabellen fehlen (Migration ausstehend) → alte Antwort.
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "whoami: tenant lookup failed");
    return c.json({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      scopes: auth.scopes,
      tenantName: auth.tenantName ?? null,
      role: "member",
      memberCount: 0,
      email: auth.email ?? null,
      tenantSource: auth.tenantSource,
      tenantKind: "personal",
      policy: DEFAULT_POLICY,
      openJoinRequest: null,
    });
  }
});

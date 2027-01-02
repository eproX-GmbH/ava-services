// Load gateway-local .env BEFORE anything reads process.env. dev.sh exports
// the shared root .env.dev (JWKS, AMQP, upstream URLs, etc.) into the shell;
// the gateway's own audit DATABASE_URL/DIRECT_URL must NOT live there because
// the producers each have their own per-service Postgres on :5434 and would
// otherwise inherit the gateway's URL via dev.sh's `set -a; source` and
// silently connect to the wrong DB (dotenv won't override exported vars).
import { updatesFeedRouter } from "./routes/v1/updates-feed";
import { aktualisieren, flyAppVon, neuesteVersion, updateEingerichtet, updateStand, versionNeuer } from "./lib/instanz-update";
import "dotenv/config";
import { serve } from "@hono/node-server";
import { kopfRelais } from "./lib/kopf-relais";
import { mitgliederFuerAdmin } from "./lib/tenants";
import { TenantError } from "./lib/tenant-error";
import { MODELL_KATALOG } from "./lib/modell-katalog.generated";
import { authMiddleware } from "./middleware/auth";
import { swaggerUI } from "@hono/swagger-ui";
import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { loadEnv } from "./lib/env";
import { logger } from "./lib/logger";
import { healthRouter } from "./routes/health";
import { v1 } from "./routes/v1";
import { billingWebhookRouter } from "./routes/v1/billing";
import { publicAuthRouter } from "./routes/v1/auth";
import { mailLinksRouter } from "./routes/mail-links";
import { cloudLinksRouter } from "./routes/cloud-links";
import { plaeneRouter } from "./routes/v1/plaene";
import { cloudAngebotRouter } from "./routes/v1/cloud-angebot";
import { internalQuotaRouter } from "./routes/internal-quota";
import { internalRegisterJobsRouter } from "./routes/internal-register-jobs";
import { startQuotaResumeCron } from "./lib/quota-resume-worker";
import { startStuckProgressReaperCron } from "./lib/stuck-progress-reaper";
import { startPersonRetentionCron } from "./lib/person-retention-reaper";
import { startBillingCron } from "./lib/billing-cron";
import { cloudNutzungMelden, cloudWachtAufSeit, startCloudAbgleich } from "./lib/cloud/betrieb";
import { startRelevanzCron } from "./lib/relevanz-cron";
import { startNeuigkeitenCron } from "./lib/neuigkeiten-cron";
import { startRegisterBerichtigung } from "./lib/register-berichtigung";
import { startRegisterrollenNachtrag } from "./lib/registerrollen-nachtrag";
import { startVerflechtungenCron } from "./lib/verflechtungen";
import { getGatewayPool } from "./lib/producer-pools";
import { startRegisterJobCron } from "./lib/register-jobs";
import { mcpOauthRouter } from "./routes/mcp-oauth";
import { makeMcpRouter } from "./routes/mcp";
import { makeA2aRouter } from "./routes/a2a";
import { webhookEmpfangRouter } from "./routes/v1/dienst-webhooks";
import { startA2aTakt } from "./lib/a2a-tasks";
import { appRouter } from "./routes/app";
import { instanzRouter } from "./lib/instanz-router";
import { gatewayRolle, startKanalCache } from "./lib/kanal";
import { relaisWeiche, stagingWaechter, stagingWeiche } from "./lib/staging-weiche";

const env = loadEnv();
const app = new OpenAPIHono();
// Kunden-Instanzen <slug>.ava.bi per fly-replay, vor allem anderen (kein CORS, keine Anmeldung).
app.use("*", instanzRouter);
// Staging (docs/PLAN_STAGING.md): Prod reicht Staging-Konten weiter, Staging weist alle anderen ab.
app.use("*", stagingWeiche);
app.use("*", stagingWaechter);

// CORS.
//
// The Electron renderer loads from `file://` (prod) or
// `http://localhost:<vite-port>` (dev). Both are cross-origin to the
// gateway, so without this middleware the browser blocks every fetch.
//
// Allow-list strategy:
//   - In dev (`NODE_ENV !== "production"`) we mirror back the request's
//     Origin so any localhost port works without config churn.
//   - In prod we restrict to GATEWAY_ALLOWED_ORIGINS (comma-separated),
//     which production deployments set explicitly. `null` origin (the
//     `file://` Electron prod load) is allow-listed when the env var
//     contains the literal string `electron`.
const allowedOrigins = (env.GATEWAY_ALLOWED_ORIGINS ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);
app.use(
  "*",
  cors({
    origin: (origin) => {
      if (env.NODE_ENV !== "production") return origin ?? "*";
      if (!origin || origin === "null") {
        return allowedOrigins.includes("electron") ? "null" : "";
      }
      return allowedOrigins.includes(origin) ? origin : "";
    },
    allowHeaders: [
      "Authorization",
      "Content-Type",
      "X-Request-Id",
      "Idempotency-Key",
      // Option D — BYO-key passthrough. Browser CORS preflight rejects
      // unlisted custom headers; the renderer attaches these on every
      // dispatch request when the user has configured an LLM provider.
      "X-Ava-User-Llm-Provider",
      "X-Ava-User-Llm-Key",
      "X-Ava-User-Llm-Model",
    ],
    exposeHeaders: ["X-Request-Id", "Transaction-Id"],
    credentials: true,
    maxAge: 600,
  }),
);

// Public routes — no auth.
app.route("/health", healthRouter);

// M3 — Stripe webhook. Mounted BEFORE the /v1 router so Hono's FIFO
// route matching delivers `/v1/billing/webhook` here (signature-authed,
// raw body) instead of the JWT-gated v1 chain.
app.route("/", billingWebhookRouter);
// C4 (docs/PLAN_CLOSE_MCP.md) — Ereignisse fremder Dienste, Token in der Adresse statt JWT.
app.route("/", webhookEmpfangRouter);

// Self-serve registration. Mounted BEFORE /v1 so anonymous calls
// reach the handler (the /v1 chain requires a Bearer token). See
// routes/v1/auth.ts — implements POST /v1/auth/register.
app.route("/", publicAuthRouter);
// Onboarding O5 — Bestaetigen/Abmelden aus den Mails (oeffentlich, Token im Link).
app.route("/", mailLinksRouter);
app.route("/", cloudLinksRouter);
// docs/PLAN_PRICING_TIERS.md P1 — Plan-Katalog ohne Auth (Listenpreise fuer App, Konsole, Website).
app.route("/v1", plaeneRouter);
// docs/PLAN_CLOUD_SELBSTBEDIENUNG.md Z6 — Angebot des AVA-Servers ohne Auth (Website).
app.route("/v1", cloudAngebotRouter);
// Staging (docs/PLAN_STAGING.md ST5): Desktop-Update-Feed je Kanal (öffentlich).
app.route("/v1", updatesFeedRouter);

// Q-track v0.1.137 — Internal HMAC-authed surface for the gateway ↔
// master-data quota / park-state channel. Mounted OUTSIDE /v1 so it
// bypasses the JWT auth + audit chain (the peer is a service, not a
// user). HMAC middleware lives on the router itself.
app.route("/internal", internalQuotaRouter);
// Register-Delta S5 — Betreiber-Worker (Fly) ueber denselben HMAC-Kanal.
app.route("/internal", internalRegisterJobsRouter);

// Versioned API.
// App-Kanal (docs/PLAN_APP_PWA.md): vor /v1, eigene Auth je Route.
app.route("/", appRouter);
app.route("/v1", v1);
// docs/PLAN_MCP_OEFFNUNG.md: OAuth-Discovery/Registrierung (oeffentlich) und
// der MCP-Endpunkt (Bearer wie /v1); die Werkzeuge rufen /v1 im Prozess auf.
app.route("/", mcpOauthRouter);
app.route("/", makeMcpRouter(app));
// docs/PLAN_MCP_OEFFNUNG.md §14: A2A-Fassade (Agentenkarte + JSON-RPC /a2a).
app.route("/", makeA2aRouter(app));

// OpenAPI spec + Swagger UI. Per D3 the REST + OpenAPI combo replaces tRPC.
app.doc("/openapi.json", {
  openapi: "3.1.0",
  info: { title: "AVA DB Gateway", version: "0.1.0" },
});
app.get("/docs", swaggerUI({ url: "/openapi.json" }));

// Kopf-Relais (docs/PLAN_AVA_CLOUD.md §11.2): die laufende AVA des Nutzers
// verbindet sich ausgehend per WebSocket; die Token-Pruefung laeuft ueber die
// normale Auth-Middleware auf dieser kleinen Route.
app.get("/v1/kopf-relais/wer", authMiddleware, (c) => {
  const auth = c.get("auth");
  return c.json({ actorId: auth.actorId, tenantId: auth.tenantId });
});
// docs/PLAN_AVA_CLOUD.md §13.1 — die AVAs (Desktop/Server) des angemeldeten Nutzers.
app.get("/v1/instanzen", authMiddleware, async (c) => {
  const auth = c.get("auth");
  if (c.req.header("x-ava-client") === "app") await cloudNutzungMelden(auth.actorId);
  return c.json({ items: kopfRelais.instanzen(auth.actorId), wachtAufSeit: cloudWachtAufSeit(auth.actorId) });
});

// docs/PLAN_ADMIN_WEB.md §3.3 — Instanzen aller Mitglieder für Admins der
// Organisation. Nur Betriebsdaten (E9): keine Inhalte wie ICP, Telegram, Radar.
app.get("/v1/tenants/me/instanzen", authMiddleware, async (c) => {
  const auth = c.get("auth");
  try {
    const mitglieder = await mitgliederFuerAdmin(getGatewayPool(), auth);
    const neueste = await neuesteVersion();
    return c.json({
      // §14.5: neueste gebaute Server-Version (null = Aktualisieren nicht eingerichtet)
      neuesteVersion: neueste,
      items: mitglieder.map((m) => ({
        actorId: m.actorId,
        name: m.name,
        email: m.email,
        role: m.role,
        instanzen: kopfRelais.instanzen(m.actorId).map((i) => {
          const app = i.art === "server" ? flyAppVon(i.flyApp, i.name) : null;
          return {
            id: i.id,
            art: i.art,
            name: i.name,
            version: i.version,
            verbunden: i.verbunden,
            seit: i.seit,
            zuletzt: i.zuletzt,
            adresse: typeof i.zustand.adresse === "string" ? i.zustand.adresse : null,
            aktualisierbar: !!app && !!neueste && versionNeuer(neueste, i.version),
            update: updateStand(app),
          };
        }),
      })),
    });
  } catch (err) {
    if (err instanceof TenantError) return c.json({ error: "forbidden", message: err.message }, err.status);
    throw err;
  }
});
// docs/PLAN_AVA_CLOUD.md §14.5 — Server-Instanz eines Mitglieds auf die neueste
// gebaute Version bringen (nur Admins; der Gateway tauscht das Image über Fly).
app.post("/v1/tenants/me/instanzen/:id/aktualisieren", authMiddleware, async (c) => {
  const auth = c.get("auth");
  try {
    const mitglieder = await mitgliederFuerAdmin(getGatewayPool(), auth);
    let treffer: { m: (typeof mitglieder)[number]; i: ReturnType<typeof kopfRelais.instanzen>[number] } | null = null;
    for (const m of mitglieder) {
      const i = kopfRelais.instanzen(m.actorId).find((x) => x.id === c.req.param("id"));
      if (i) treffer = { m, i };
    }
    if (!treffer || treffer.i.art !== "server") return c.json({ error: "not_found", message: "Server-Instanz nicht gefunden (sie muss sich zuletzt mit dem Gateway verbunden haben)." }, 404);
    if (!updateEingerichtet()) return c.json({ error: "not_configured", message: "Aktualisieren ist am Gateway nicht eingerichtet." }, 501);
    const app = flyAppVon(treffer.i.flyApp, treffer.i.name);
    if (!app) return c.json({ error: "forbidden", message: "Diese Instanz kann nicht über die Konsole aktualisiert werden." }, 403);
    const ziel = await neuesteVersion();
    if (!ziel || !versionNeuer(ziel, treffer.i.version)) return c.json({ error: "conflict", message: "Es gibt keine neuere Version für diese Instanz." }, 409);
    const stand = await aktualisieren(app, treffer.i.version, ziel, [treffer.m.email, treffer.m.actorId]);
    logger.info({ actorId: auth.actorId, app, von: treffer.i.version, ziel }, "[instanz-update] gestartet");
    return c.json({ update: stand }, 202);
  } catch (err) {
    if (err instanceof TenantError) return c.json({ error: "forbidden", message: err.message }, err.status);
    return c.json({ error: "update_failed", message: err instanceof Error ? err.message : String(err) }, 400);
  }
});

// Modellkatalog für Vorgaben-Oberflächen ohne lokalen Katalog (Web-Konsole).
app.get("/v1/modelle", authMiddleware, (c) => c.json({ items: MODELL_KATALOG }));

// Vorgangsnamen aus der Datenbank ins Speicherabbild laden (lib/transaction-names.ts).
void import("./lib/transaction-names").then((m) => m.vorladenTransaktionsnamen()).catch(() => undefined);
const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  logger.info({ port: info.port }, "db-gateway listening");
});
kopfRelais.attach(server as import("node:http").Server, async (token) => {
  if (!token) return null;
  const res = await app.request(`/v1/kopf-relais/wer?access_token=${encodeURIComponent(token)}`);
  if (!res.ok) return null;
  const wer = (await res.json()) as { actorId?: string; tenantId?: string };
  return wer.actorId && wer.tenantId ? { actorId: wer.actorId, tenantId: wer.tenantId } : null;
}, relaisWeiche);

// §8.v3 — gateway is now the single persist service. Subscribe the
// 5 `tenant.persist.<producer>.v1` queues at boot. A failure here
// must not crash the HTTP server (read paths still work without
// persist), but it's loud in logs.
// Staging (docs/PLAN_STAGING.md): Kanal je Konto laden (Weiche, Jobs, Kopfzeile).
startKanalCache(getGatewayPool());
const PROD = gatewayRolle() === "prod";
if (!PROD) logger.info("GATEWAY_ROLLE=staging: nur Anfragen und Cloud-Abgleich für Staging-Konten, keine globalen Jobs");

// Persist-Bus nur im Prod-Gateway (Staging würde Producer-Ergebnisse mit Kandidaten-Code speichern).
// 2026-12-03: mit Wiederholung (persistBus.starten). Ein einziger gescheiterter Verbindungsaufbau
// beim Start hat am 02.12. dazu gefuehrt, dass 31 Stunden lang nichts gespeichert wurde.
if (PROD) import("./lib/persist-bus")
  .then(({ persistBus }) => persistBus.starten())
  .catch((err) => {
    logger.error({ err }, "persist-bus failed to start");
  });

// 2026-10-03: Statusmeldungen der Producer (transaction.progress) beim Start
// abonnieren. Vorher verband sich der Bus erst, wenn jemand die SSE-
// Detailansicht einer Transaktion oeffnete; nach jedem Neustart/Deploy gingen
// "laeuft", "uebersprungen" und Producer-Fehler bis dahin nicht in die
// Datenbank (letzte Meldung vor der Entdeckung: 30.09. 07:12).
{
  const verbinden = (): void => {
    void import("./lib/event-bus")
      .then(({ transactionProgressBus }) => transactionProgressBus.ensureConnected())
      .catch((err) => {
        logger.error({ err: err instanceof Error ? err.message : String(err) }, "progress-bus Start fehlgeschlagen, neuer Versuch in 30 s");
        setTimeout(verbinden, 30_000).unref?.();
      });
  };
  // Nach einem Verbindungsabbruch verbindet der AMQPClient sich selbst neu
  // und haengt getListener-Konsumenten wieder an (anders als beim Persist-Bus,
  // der roh auf dem Kanal konsumiert). Kein eigener Waechter, sonst laufen
  // zwei Konsumenten parallel.
  verbinden();
}

// Q-track v0.1.137 — Resume-worker 5-min cron tick. Scans for tenants
// with parked rows + headroom and asks master-data to replay producer
// triggers in batches. Stripe webhook trigger lives inside billing.ts.
if (PROD) startQuotaResumeCron();

// Firmen-Verflechtungen V4 — wartende und geparkte Firmen-Gesellschafter
// stuendlich erneut anstossen (docs/PLAN_VERFLECHTUNGEN.md §4 Nr. 6).
if (PROD) startVerflechtungenCron(getGatewayPool());

// v0.1.378 — Stuck-progress reaper. Flips EntityProgress rows that hang
// in `in_progress` past STUCK_PROGRESS_TIMEOUT_MINUTES to `failed`, so a
// dead/crashed/offline producer step shows RED in the pipeline instead
// of a frozen yellow "läuft". Self-healing — a later `completed` wins.
if (PROD) startStuckProgressReaperCron();

// C1 — Aufbewahrung: Personen ohne Beobachtung seit N Tagen tilgen.
if (PROD) startPersonRetentionCron();

// B1/B2 — Abrechnung: Seat-Monatsabschluss, vorgemerkte Tier-Aenderungen,
// Zahlungsstoerungen (Karenz → Sperre), taeglicher Stripe-Abgleich.
if (PROD) startBillingCron();
// AVA Cloud Z2: Soll-Ist-Abgleich der Kunden-Instanzen (docs/PLAN_CLOUD_SELBSTBEDIENUNG.md §3.4).
startCloudAbgleich();
// A2A: offene Tasks pruefen, Push an fremde Agenten.
if (PROD) startA2aTakt();
// Vorabanalyse: Laeufe weiterfuehren, die beim letzten Neustart liefen.
if (PROD) void import("./lib/vorabanalyse/laeufer").then(({ laeuferStarten }) => laeuferStarten(getGatewayPool())).catch(() => undefined);

// Onboarding O1 — Start-Analysen beim Registrieren (Wiederholungen aus der DB).
if (PROD) void import("./lib/start-analyse/auftrag").then(({ startLaeuferStarten }) => startLaeuferStarten(getGatewayPool())).catch(() => undefined);

// Registerrollen des Bestands berichtigen: Wer im Registerblatt ohne bekannte Rolle stand, galt als
// Geschaeftsfuehrer (PM-2027-0132). Einmaliger Durchgang in kleinen Buendeln; endet von selbst.
if (PROD) startRegisterrollenNachtrag();

// Falsch gemeldete Registeraenderungen zuruecknehmen: Ein unvollstaendig gelesener Abdruck hatte
// Personen als ausgeschieden gemeldet (2027-01-02). Einmaliger Durchgang; endet von selbst.
if (PROD) startRegisterBerichtigung();

// Kontaktstrecke — Leads je Person: alten Schluessel je Firma entfernen, sobald nur noch neuer Code laeuft.
if (PROD) void import("./lib/kontaktstrecke/firmenschluessel").then(({ starteFirmenschluesselUmstellung }) => starteFirmenschluesselUmstellung(getGatewayPool(), logger)).catch(() => undefined);

// Relevanz — taegliche Tilgung der Rohsignale (400 Tage), abgelaufene
// Sperren aufraeumen, verfallene Werte nachrechnen.
if (PROD) startRelevanzCron();

// Burggraben 3 (docs/PLAN_BURGGRABEN.md) — Neuigkeiten-Mail vom Server, wenn die
// AVA des Nutzers seit einem Tag nicht lief (sonst mailt der Desktop-Takt mit Urteil).
if (PROD) startNeuigkeitenCron();

// Register-Delta S3 — Ersteller-Cron: Front-Jobs je Gericht, Bekanntmachungs-
// Jobs je Tag im 8-Wochen-Fenster (taeglich ab 02:00 UTC, idempotent).
if (PROD) startRegisterJobCron();

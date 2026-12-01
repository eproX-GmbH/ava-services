// §8.v3 — operator-paid API key proxies (today: valueserp).
//
// Some producer code paths use APIs the operator pays for, not the
// user (today: only valueserp). Localizing those producers naively
// would require shipping the operator's key inside the desktop
// binary, which is a fundamental DRM problem — any user who reads
// the binary recovers the key. We mediate instead: the desktop POSTs
// to `/v1/proxy/<service>` with a JWT, the gateway reads its own
// fly-secret, makes the upstream call, and returns the response.
//
// Hardening on top of the bare proxy (added 2026-05-06):
//
//   1. JWT scope gate — `valueserp:enabled` must be present. Keycloak
//      grants it to every realm user by default; the operator can
//      flip it off per-user/per-role from the admin UI to disable a
//      tenant's access without redeploying.
//
//   2. Per-tenant rate limit — token bucket implemented as a count
//      of `ProxyAudit` rows in four overlapping windows (minute /
//      hour / day / month). The first window that's saturated wins.
//      Limits live in env (`VALUESERP_RATE_*`) so the operator can
//      tune via `fly secrets set` — no code change. Per-tenant
//      overrides come from `ProxyQuotaOverride`; null override =
//      env default. The override row also carries an `enabled`
//      kill-switch for incident response.
//
//   3. Same-query cache — sha256(canonicalized request body) keyed
//      `ProxyCache` row, TTL `VALUESERP_CACHE_TTL_HOURS`. Set TTL=0
//      to disable. Cache hits still get an audit row (with
//      `cacheHit=true`) so the rate-limit window includes them —
//      otherwise a tenant could hammer cached queries to bypass the
//      cap. Audit row's `latencyMs` is the local lookup time, not
//      the (saved) upstream call.
//
//   4. Per-call audit — `ProxyAudit` row written for every accepted
//      and every denied request. `qHash` (sha256 of canonicalized
//      params) lets the operator correlate spikes / bill back
//      without storing the literal query (PII risk).
//
//   5. Param whitelist — same as before; prevents a malicious client
//      from pointing the upstream call at e.g. a different valueserp
//      endpoint.
//
// Compute (parsing/scoring/classification) still runs locally in the
// producer subprocess. Only the upstream HTTP hop is server-mediated.

import { OpenAPIHono } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { createHash } from "node:crypto";
import type pg from "pg";
import { loadEnv } from "../../lib/env";
import { logger } from "../../lib/logger";
import { getGatewayPool } from "../../lib/producer-pools";
import { requireScope } from "../../middleware/auth";

export const proxyRouter = new OpenAPIHono();

const env = loadEnv();

// ---- valueserp ------------------------------------------------------------

interface ValueserpRequest {
  q: string;
  // Pass-through whitelist. Caller-supplied values override the
  // operator's gateway defaults.
  search_type?: string;
  engine?: string;
  num?: number;
  location?: string;
  location_auto?: boolean;
  gl?: string;
  hl?: string;
  google_domain?: string;
}

const VALUESERP_ENDPOINT = "https://api.valueserp.com/search";

const ALLOWED_PARAMS: ReadonlySet<keyof ValueserpRequest> = new Set([
  "q",
  "search_type",
  "engine",
  "num",
  "location",
  "location_auto",
  "gl",
  "hl",
  "google_domain",
]);

interface RateLimitDecision {
  allowed: boolean;
  // Which window failed, for the 429 response body. Helps the
  // producer log a useful "wait until X" rather than a generic 429.
  failedWindow?: "minute" | "hour" | "day" | "month";
  retryAfterSeconds?: number;
}

interface EffectiveLimits {
  perMinute: number;
  perHour: number;
  perDay: number;
  perMonth: number;
  enabled: boolean;
}

interface QuotaOverrideRow {
  enabled: boolean;
  perMinute: number | null;
  perHour: number | null;
  perDay: number | null;
  perMonth: number | null;
}

const PROXY_NAME = "valueserp";
/** Pausen vor den Wiederholungen, wenn der Suchdienst selbst mit 429 drosselt (PM-2026-0060). */
const UPSTREAM_429_PAUSEN_MS = [1_500, 4_000];
/** Frist je Abruf beim Suchdienst; die Aufrufer (Producer 60 s) warten laenger als Frist plus Wiederholungen. */
const UPSTREAM_FRIST_MS = 30_000;

/**
 * Resolve the effective per-(tenant, proxy) limits by overlaying
 * `ProxyQuotaOverride` (if any) on top of the env defaults. Each
 * override column is independently nullable — null = "use env
 * default" — so a tenant can have e.g. only `perMonth` raised
 * without touching the smaller windows.
 */
async function effectiveLimits(
  pool: pg.Pool,
  tenantId: string,
): Promise<EffectiveLimits> {
  const res = await pool.query<QuotaOverrideRow>(
    `SELECT enabled, "perMinute", "perHour", "perDay", "perMonth"
     FROM "ProxyQuotaOverride"
     WHERE "tenantId" = $1 AND proxy = $2`,
    [tenantId, PROXY_NAME],
  );
  const o = res.rows[0];
  return {
    enabled: o ? o.enabled : true,
    perMinute: o?.perMinute ?? env.VALUESERP_RATE_PER_MINUTE,
    perHour:   o?.perHour   ?? env.VALUESERP_RATE_PER_HOUR,
    perDay:    o?.perDay    ?? env.VALUESERP_RATE_PER_DAY,
    perMonth:  o?.perMonth  ?? env.VALUESERP_RATE_PER_MONTH,
  };
}

/**
 * Single-pass rate check. We issue ONE query that returns four
 * counts via FILTER clauses — much cheaper than four sequential
 * round-trips and the count windows don't drift between them.
 *
 * Returns the first window that's saturated (smallest window first
 * — minute beats month for the 429 message), or `allowed:true` when
 * everything is clear.
 */
async function checkRateLimit(
  pool: pg.Pool,
  tenantId: string,
  limits: EffectiveLimits,
): Promise<RateLimitDecision> {
  if (!limits.enabled) {
    return {
      allowed: false,
      failedWindow: "minute",
      retryAfterSeconds: 60,
    };
  }
  const res = await pool.query<{
    last_minute: string;
    last_hour: string;
    last_day: string;
    last_month: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE "createdAt" > NOW() - INTERVAL '1 minute') AS last_minute,
       COUNT(*) FILTER (WHERE "createdAt" > NOW() - INTERVAL '1 hour')   AS last_hour,
       COUNT(*) FILTER (WHERE "createdAt" > NOW() - INTERVAL '1 day')    AS last_day,
       COUNT(*) FILTER (WHERE "createdAt" > NOW() - INTERVAL '30 days')  AS last_month
     FROM "ProxyAudit"
     WHERE proxy = $1 AND "tenantId" = $2`,
    [PROXY_NAME, tenantId],
  );
  const row = res.rows[0]!;
  const m = Number(row.last_minute);
  const h = Number(row.last_hour);
  const d = Number(row.last_day);
  const mo = Number(row.last_month);

  if (m >= limits.perMinute) return { allowed: false, failedWindow: "minute", retryAfterSeconds: 60 };
  if (h >= limits.perHour)   return { allowed: false, failedWindow: "hour",   retryAfterSeconds: 3600 };
  if (d >= limits.perDay)    return { allowed: false, failedWindow: "day",    retryAfterSeconds: 86400 };
  if (mo >= limits.perMonth) return { allowed: false, failedWindow: "month",  retryAfterSeconds: 30 * 86400 };
  return { allowed: true };
}

/**
 * Canonicalize the request body before hashing, so two callers
 * sending the same params in different key order hash to the same
 * value (and hit the same cache). Drop nullish, sort keys, JSON.
 */
function canonicalizeBody(body: ValueserpRequest): string {
  const filtered: Record<string, string | number | boolean> = {};
  for (const k of Object.keys(body).sort()) {
    if (!ALLOWED_PARAMS.has(k as keyof ValueserpRequest)) continue;
    const v = (body as unknown as Record<string, unknown>)[k];
    if (v == null) continue;
    filtered[k] = v as string | number | boolean;
  }
  return JSON.stringify(filtered);
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/**
 * v0.1.506 — Antwort von Operator-Zugangsdaten und Abrechnungs-Interna
 * befreien. `search_metadata` enthaelt `html_url`/`json_url` MIT dem
 * api_key-Query-Parameter, `request_info` die Guthaben-Zaehler des
 * Operators. Beides braucht kein Producer. Defensive Kopie — die
 * Nutzdaten (organic_results, places_results, …) bleiben unangetastet.
 */
function scrubValueserpResponse(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return parsed;
  }
  const out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  delete out.search_metadata;
  delete out.request_info;
  return out;
}

async function readCache(
  pool: pg.Pool,
  cacheKey: string,
): Promise<unknown | null> {
  if (env.VALUESERP_CACHE_TTL_HOURS <= 0) return null;
  const res = await pool.query<{ responseJson: string }>(
    `SELECT "responseJson" FROM "ProxyCache"
     WHERE "cacheKey" = $1 AND "expiresAt" > NOW()`,
    [cacheKey],
  );
  if (res.rowCount === 0) return null;
  try {
    return JSON.parse(res.rows[0]!.responseJson);
  } catch {
    // Bad row — ignore + let the upstream call refresh it.
    return null;
  }
}

async function writeCache(
  pool: pg.Pool,
  cacheKey: string,
  responseJson: string,
): Promise<void> {
  if (env.VALUESERP_CACHE_TTL_HOURS <= 0) return;
  await pool
    .query(
      `INSERT INTO "ProxyCache" ("cacheKey", proxy, "responseJson", "expiresAt", "createdAt")
       VALUES ($1, $2, $3, NOW() + ($4 || ' hours')::interval, NOW())
       ON CONFLICT ("cacheKey") DO UPDATE
       SET "responseJson" = EXCLUDED."responseJson",
           "expiresAt"    = EXCLUDED."expiresAt"`,
      [cacheKey, PROXY_NAME, responseJson, String(env.VALUESERP_CACHE_TTL_HOURS)],
    )
    .catch((err: unknown) => {
      // Cache write failures are non-fatal — log + drop.
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "valueserp: cache write failed",
      );
    });
}

async function recordAudit(
  pool: pg.Pool,
  row: {
    tenantId: string;
    actorId: string;
    qHash: string;
    status: number;
    latencyMs: number;
    cacheHit: boolean;
  },
): Promise<void> {
  // 2026-10-15 — je Abfrage den geltenden Tarif und Preis festhalten; Cache-Treffer
  // und Fehler kosten beim Anbieter nichts.
  const { valueserpTarif } = await import("../../lib/anbieter-kosten");
  const t = valueserpTarif();
  const kosten = row.cacheHit || row.status >= 400 ? 0 : t.preisMicroUsd;
  await pool
    .query(
      `INSERT INTO "ProxyAudit"
         (proxy, "tenantId", "actorId", "qHash", status, "latencyMs", "cacheHit", "tarif", "kostenMicroUsd", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())`,
      [
        PROXY_NAME,
        row.tenantId,
        row.actorId,
        row.qHash,
        row.status,
        row.latencyMs,
        row.cacheHit,
        t.name,
        kosten,
      ],
    )
    .catch((err: unknown) => {
      // Audit failures are non-fatal — we'd rather serve the call than
      // 500. The accounting is still on the upstream's bill, so this
      // is a logging gap, not a money gap.
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "valueserp: audit write failed",
      );
    });
}

// Path is RELATIVE to the proxyRouter's mount point (`v1.route("/", proxyRouter)`
// inside `/v1` app). Don't prefix with `/v1` here — Hono would concatenate
// to `/v1/v1/proxy/valueserp` and producers (which hit `/v1/proxy/valueserp`)
// would 404. v0.1.58 cosmetic fix.
proxyRouter.post(
  "/proxy/valueserp",
  requireScope("valueserp:enabled"),
  async (c) => {
    if (!env.VALUESERP_API_KEY) {
      logger.error("VALUESERP_API_KEY not set on gateway");
      throw new HTTPException(503, { message: "valueserp_proxy_unconfigured" });
    }

    let body: ValueserpRequest;
    try {
      body = (await c.req.json()) as ValueserpRequest;
    } catch {
      throw new HTTPException(400, { message: "invalid_json" });
    }
    if (!body?.q || typeof body.q !== "string") {
      throw new HTTPException(400, { message: "missing_query_param_q" });
    }

    const auth = c.get("auth");
    if (!auth?.tenantId || !auth?.actorId) {
      throw new HTTPException(401, { message: "auth_context_missing" });
    }
    const { tenantId, actorId } = auth;

    const pool = getGatewayPool();

    // ---- 1. Rate limit -----------------------------------------------------
    const limits = await effectiveLimits(pool, tenantId);
    const decision = await checkRateLimit(pool, tenantId, limits);
    if (!decision.allowed) {
      const qHash = sha256(canonicalizeBody(body));
      // Audit the denied request too — counts toward operator's
      // visibility, doesn't count toward valueserp's bill (no
      // upstream call). Status=429 to distinguish from upstream 429.
      await recordAudit(pool, {
        tenantId,
        actorId,
        qHash,
        status: 429,
        latencyMs: 0,
        cacheHit: false,
      });
      logger.warn(
        {
          tenantId,
          actorId,
          window: decision.failedWindow,
          enabled: limits.enabled,
        },
        "valueserp: rate-limit deny",
      );
      c.header(
        "retry-after",
        String(decision.retryAfterSeconds ?? 60),
      );
      return c.json(
        {
          error: limits.enabled ? "rate_limited" : "tenant_disabled",
          window: decision.failedWindow,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
        429,
      );
    }

    // ---- 2. Cache lookup ---------------------------------------------------
    const canonical = canonicalizeBody(body);
    const qHash = sha256(canonical);
    // ":de1" — seit 2026-10-03 lokalisiert die organische Suche (siehe unten);
    // alte, unlokalisierte Cache-Eintraege duerfen nicht mehr greifen.
    const cacheKey = sha256(`${PROXY_NAME}:de1:${canonical}`);

    const cacheStart = Date.now();
    const cached = await readCache(pool, cacheKey);
    if (cached !== null) {
      const latencyMs = Date.now() - cacheStart;
      await recordAudit(pool, {
        tenantId,
        actorId,
        qHash,
        status: 200,
        latencyMs,
        cacheHit: true,
      });
      return c.json(cached);
    }

    // ---- 3. Upstream call --------------------------------------------------
    const params = new URLSearchParams();
    params.set("api_key", env.VALUESERP_API_KEY);

    // v0.1.363 — Geo-Lokalisierung (google_domain/hl/gl/location) NUR für
    // die Places-Suche. Empirisch belegt (Diamant Software GmbH Bielefeld):
    // bei der ORGANISCHEN Websuche degradiert die DE-Lokalisierung das
    // Ergebnis massiv — Google liefert dann nur ~6 organische Treffer,
    // dominiert von Verzeichnissen (kununu/northdata/softguide), und die
    // ECHTE Unternehmens-Homepage fällt komplett aus dem Fenster. Ohne
    // Lokalisierung kommen die regulären 10 organischen Treffer inkl. der
    // echten Seite (#2) zurück. Places hingegen BRAUCHT die Lokalisierung,
    // um deutsche Einträge zu finden — dort bleibt sie aktiv.
    // (Caller-Overrides unten greifen weiterhin, falls jemand bewusst
    // lokalisieren will.)
    //
    // 2026-10-03 — Gegenprobe an 20 Firmen mit bekannter Website (Anlass:
    // QUIKK Software GmbH Minden, Treffer ohne Lokalisierung waren Fachartikel
    // und US-Produktseiten): ohne Lokalisierung fand die Suche die echte
    // Website bei 8 von 20, mit google.de + gl=de + hl=de bei 19 von 20
    // (18 davon auf Platz 1-3). Die Verschlechterung von damals kam vom
    // Orts-Parameter `location`; der bleibt der Places-Suche vorbehalten.
    // Domain, Land und Sprache gelten jetzt auch fuer die organische Suche.
    const isPlaces = body.search_type === "places";
    if (env.VALUESERP_DOMAIN) params.set("google_domain", env.VALUESERP_DOMAIN);
    if (env.VALUESERP_UI_LANGUAGE) params.set("hl", env.VALUESERP_UI_LANGUAGE);
    if (env.VALUESERP_LOCATION) params.set("gl", env.VALUESERP_LOCATION);
    if (isPlaces && env.VALUESERP_COUNTRY) params.set("location", env.VALUESERP_COUNTRY);
    if (env.VALUESERP_PAGINATION_SIZE) {
      params.set("num", String(env.VALUESERP_PAGINATION_SIZE));
    }
    params.set("engine", "google");
    params.set("location_auto", "false");

    // docs/PLAN_RADAR_LAENDER.md (L4): der Radar lokalisiert je Suchgebiet;
    // google_domain nur aus der Allowlist der abgedeckten Laender.
    const ERLAUBTE_DOMAINS = new Set(["google.de", "google.at", "google.co.uk", "google.com"]);
    for (const [k, v] of Object.entries(body)) {
      if (v == null) continue;
      if (!ALLOWED_PARAMS.has(k as keyof ValueserpRequest)) continue;
      if (k === "google_domain" && !ERLAUBTE_DOMAINS.has(String(v))) continue;
      params.set(k, String(v));
    }

    const url = `${VALUESERP_ENDPOINT}?${params.toString()}`;
    const upstreamStart = Date.now();
    // PM-2026-0060: Der Suchdienst drosselt kurzzeitig (429), wenn mehrere Abfragen dicht
    // hintereinander kommen; Sekunden spaeter geht dieselbe Abfrage durch. Vorher reichte der
    // Gateway das 429 sofort durch und beim Aufrufer brach die ganze Stufe ab. Jetzt: bis zu
    // zwei weitere Versuche mit Pause, erst danach 429 an den Aufrufer.
    // Befund 2026-12-01 (Echttest person_recherche): Eine Abfrage `site:<domain> "Name"` kam vom
    // Suchdienst nie zurueck; ohne Frist hing der Aufrufer endlos. Jetzt: Frist je Versuch,
    // danach 504 mit Eintrag im Audit.
    const abruf = async (): Promise<{ status: number; ok: boolean; text: string }> => {
      const r = await fetch(url, { method: "GET", signal: AbortSignal.timeout(UPSTREAM_FRIST_MS) });
      return { status: r.status, ok: r.ok, text: await r.text() };
    };
    let upstream: { status: number; ok: boolean; text: string };
    try {
      upstream = await abruf();
      for (const pauseMs of UPSTREAM_429_PAUSEN_MS) {
        if (upstream.status !== 429) break;
        await new Promise((r) => setTimeout(r, pauseMs));
        upstream = await abruf();
      }
    } catch (err) {
      await recordAudit(pool, { tenantId, actorId, qHash, status: 504, latencyMs: Date.now() - upstreamStart, cacheHit: false });
      logger.warn({ tenantId, actorId, err: err instanceof Error ? err.message : String(err) }, "valueserp upstream: keine Antwort in der Frist");
      throw new HTTPException(504, { message: "valueserp_upstream_timeout" });
    }
    const text = upstream.text;
    const latencyMs = Date.now() - upstreamStart;

    if (!upstream.ok) {
      await recordAudit(pool, {
        tenantId,
        actorId,
        qHash,
        status: upstream.status,
        latencyMs,
        cacheHit: false,
      });
      logger.warn(
        {
          tenantId,
          actorId,
          status: upstream.status,
          // Don't log `q` at warn level — it's user search content
          // (potentially PII / business-sensitive).
          bodySnippet: text.slice(0, 200),
        },
        "valueserp upstream non-2xx",
      );
      if (upstream.status === 401 || upstream.status === 403) {
        throw new HTTPException(503, { message: "valueserp_auth_failed" });
      }
      if (upstream.status === 429) {
        // Auch nach den Wiederholungen gedrosselt: dem Aufrufer sagen, wann es sich lohnt.
        throw new HTTPException(429, {
          res: new Response("valueserp_rate_limited", { status: 429, headers: { "retry-after": "15" } }),
        });
      }
      throw new HTTPException(502, { message: "valueserp_upstream_failed" });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      await recordAudit(pool, {
        tenantId,
        actorId,
        qHash,
        status: 502,
        latencyMs,
        cacheHit: false,
      });
      throw new HTTPException(502, {
        message: "valueserp_upstream_invalid_json",
      });
    }

    // ---- 4. Fachlicher Fehler trotz HTTP 200 -------------------------------
    //
    // v0.1.506 — ValueSerp meldet Stoerungen NICHT per HTTP-Status,
    // sondern im Body: {"request_info":{"success":false,"message":"…"}}
    // (Live-Befund 2026-09-01, Zimmer Group: 174 ms, HTTP 200, kein
    // organic_results). Bis hierher galt jede 200 als Erfolg — die
    // Fehlantwort wurde GECACHT und der Producer schloss daraus
    // "keine Website gefunden". Ein Neuversuch lieferte 24 h lang
    // denselben leeren Treffer. Solche Fehlschlaege duerfen nie still
    // als Ergebnis durchgehen (siehe docs/ZUVERLAESSIGKEIT.md).
    const info = (parsed as { request_info?: { success?: unknown; message?: unknown } })
      ?.request_info;
    if (info && info.success === false) {
      await recordAudit(pool, {
        tenantId,
        actorId,
        qHash,
        status: 502,
        latencyMs,
        cacheHit: false,
      });
      const msg =
        typeof info.message === "string" ? info.message.slice(0, 300) : "";
      logger.warn(
        { tenantId, actorId, latencyMs, msg },
        "valueserp meldet Fehler im Body (HTTP 200)",
      );
      // KEIN writeCache — sonst friert die Stoerung fuer die TTL ein.
      throw new HTTPException(502, {
        message: `valueserp_upstream_failed${msg ? `: ${msg}` : ""}`,
      });
    }

    // ---- 5. Operator-Zugangsdaten aus der Antwort entfernen ---------------
    //
    // v0.1.506 — SICHERHEIT: ValueSerp spiegelt den API-Key in
    // `search_metadata.html_url` / `json_url` zurueck. Der Body ging
    // unveraendert an die Producer — die auf NUTZER-Maschinen laufen.
    // Damit landete der Operator-Schluessel bei jedem Nutzer, obwohl
    // genau das der Zweck dieses Proxys verhindern soll. Die
    // Metadaten braucht kein Aufrufer; wir entfernen sie ganz (und
    // damit auch die Guthaben-Zaehler aus request_info).
    const scrubbed = scrubValueserpResponse(parsed);

    await recordAudit(pool, {
      tenantId,
      actorId,
      qHash,
      status: 200,
      latencyMs,
      cacheHit: false,
    });
    // Cache den BEREINIGTEN Body — sonst liegt der Schluessel weiter in
    // der Datenbank und wird bei Cache-Treffern erneut ausgeliefert.
    await writeCache(pool, cacheKey, JSON.stringify(scrubbed));

    return c.json(scrubbed);
  },
);

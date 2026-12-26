// Phase 1 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Scan-Lauf.
//
// Laeuft LOKAL auf der Nutzer-Maschine (Compute-Locality, A2). Ablauf:
//   1. Ortsgraph:  GET /v1/geo/places      → Origin, bbox, Nachbarorte
//   2. Scan-Start: POST /v1/discovery/scans → scanId + Caps (Quota O3)
//   3. Kanaele:
//      a. OSM Overpass (oeffentliche Instanz, EIN Request pro Scan,
//         Timeout 30 s — Fair-Use per O2): benannte office/craft-POIs
//         in der bbox, Feinfilter Haversine auf den Radius.
//      b. valueserp ueber den Gateway-Proxy (Operator-Key bleibt in der
//         Cloud): eine places-Suche pro Branchenbegriff, max. 8 Queries
//         pro Scan (deutlich unter dem O1-Budget von 30).
//   4. Merge + Priorisierung (Kandidaten MIT Website zuerst — Phase 2
//      braucht sie fuers Mini-Profil), Batches a 100 ans Gateway.
//
// Bot-Detection-Policy (A7) betrifft diesen Code nicht — beide Kanaele
// sind APIs, kein Browser-Scraping.

import * as yup from "yup";
import type { GatewayClient } from "../agent/gateway-client";
import { radarActivity } from "./activity";
import type { LlmProviderManager } from "../agent/providers";
import { sanitizeCategory } from "./category";
import { KartenKategorien } from "./karten-kategorien";
import { hashText } from "./matcher";
import { RegisterStand } from "./register-stand";
import { LAND_PROFILE, SPRACHE_NAME, parseAdresse, type RadarLand } from "./land";
import {
  buildMessages,
  parseJsonObject,
  streamToText,
} from "../link-monitor/llm";

const OVERPASS_URL =
  process.env.AVA_OVERPASS_URL ?? "https://overpass-api.de/api/interpreter";
const MAX_SERP_QUERIES = 8;

/**
 * v0.1.466 — Plan-Staffelung: Das Gateway gibt pro Scan ein SERP-Budget
 * vor (free 8, starter 20, pro/Erst-Scan 30). Der Split verteilt es auf
 * die drei SERP-Konsumenten; der LLM-Query-Planner lohnt erst ab einem
 * Budget von ~12 (darunter: "Branche Ort"-Fallback).
 */
function splitSerpBudget(budget: number): {
  planner: number;
  register: number;
  followup: number;
  usePlanner: boolean;
} {
  const b = Math.max(1, Math.floor(budget));
  const planner = Math.min(15, Math.max(2, Math.floor(b * 0.5)));
  const register = Math.min(12, Math.max(1, Math.floor(b * 0.35)));
  const followup = Math.min(6, Math.max(0, b - planner - register));
  return { planner, register, followup, usePlanner: b >= 12 };
}
const BATCH_SIZE = 100;

export interface ScanArgs {
  ort: string;
  /** docs/PLAN_RADAR_LAENDER.md: Land des Suchgebiets (Standard DE). */
  land?: RadarLand;
  radiusKm: number;
  /** Branchenbegriffe — Fallback fuer den SERP-Kanal, wenn der
   *  LLM-Query-Planner nicht verfuegbar ist. Leer + kein icpText →
   *  SERP-Kanal wird uebersprungen (nur OSM/Register). */
  branchen: string[];
  /** ICP-Text ohne Rechtsform (icp.bewertungsText()) — aktiviert den
   *  LLM-Query-Planner: gezielte Places-Suchen wie ein menschlicher
   *  Rechercheur statt stumpfem "Branche Ort". */
  icpText?: string;
  /** Rechtsformen aus dem ICP (B33): Das Register liefert nur diese. Gibt es
   *  sonst kein Kriterium, wird auch bei Google danach gesucht ("GmbH Bielefeld"). */
  rechtsformen?: readonly string[];
  /** v0.1.582 — zuletzt verwendete SERP-Suchanfragen (Rotation): der
   *  Planner soll andere Synonyme/Orte waehlen, sonst liefert jeder Lauf
   *  dieselben Treffer und der Zulauf versiegt. */
  recentQueries?: string[];
  /** v0.1.582 — fortlaufender Laufindex fuer die Orts-Rotation. */
  runIndex?: number;
}

export interface ScanSummary {
  scanId: string;
  origin: { name: string; kreis: string };
  orteImRadius: number;
  quellen: { osm: number; serp: number; register: number };
  kandidatenGesamt: number;
  added: number;
  updated: number;
  bereitsBekannt: number;
  capped: number;
  serpQueries: string[];
  /** Wie die SERP-Queries entstanden: LLM-Planner, Branche-Ort-Fallback
   *  oder gar nicht (kein ICP/Branchen). */
  queryPlanung: "llm" | "fallback" | "keine";
  hinweise: string[];
}

interface Candidate {
  name: string;
  city?: string | null;
  plz?: string | null;
  lat?: number | null;
  lon?: number | null;
  /** Pflicht (Zielbild): ohne Website wird eine Firma komplett
   *  uebersprungen — die normierte Kern-Domain ist die Discovery-ID. */
  domain: string;
  category?: string | null;
  meta?: Record<string, unknown> | null;
  /** Register-Kanal: master-data-companyId ist hier schon bekannt. */
  masterCompanyId?: string | null;
  source: "osm" | "serp" | "register";
}

interface GeoResponse {
  country?: RadarLand;
  origin: { name: string; kreis: string; lat: number; lon: number };
  /** plz-Anzahl dient als Groessen-Proxy des Orts (Query-Planner). */
  places: Array<{ name: string; plz?: string[] }>;
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number };
}

function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) *
      Math.cos((bLat * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** URL → normierte KERN-Domain. MUSS mit `normalizeDomain` im Gateway
 *  (services/db-gateway/src/lib/discovery.ts) uebereinstimmen — die
 *  Kern-Domain ist die Discovery-ID. */
export function domainFromUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url.startsWith("http") ? url : `https://${url}`).hostname;
  } catch {
    return null;
  }
  host = host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  // Social-Profile sind keine Firmen-Domains — fuers Mini-Profil nutzlos.
  if (/facebook\.com|instagram\.com|linkedin\.com|xing\.com/.test(host)) {
    return null;
  }
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu"]);
  const tld = labels[labels.length - 1] ?? "";
  if (!/^[a-z]/.test(tld)) return null; // Zahl oder IP-Adresse
  const sld = labels[labels.length - 2] ?? "";
  const take =
    labels.length > 2 && tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  const core = labels.slice(-take).join(".");
  if (core.length < 4 || core.length > 100) return null;
  return core;
}

/** Kanal a: OSM Overpass — benannte Gewerbe-POIs in der bbox. */
// v0.1.582 — Overpass kippt bei grossen Flaechen (ein 150-km-Radius ist
// eine 300 x 300 km Box) in Timeouts/504 und lieferte dann "OSM 0". Die
// Box wird deshalb in Kacheln von max. ~OSM_TILE_KM Kantenlaenge zerlegt
// und mit begrenzter Parallelitaet abgefragt.
const OSM_TILE_KM = 45;
const OSM_MAX_TILES = 25;
const OSM_TILE_PARALLEL = 3;

async function fetchOsmCandidates(
  geo: GeoResponse,
  radiusKm: number,
  hinweise: string[],
): Promise<Candidate[]> {
  const { minLat, minLon, maxLat, maxLon } = geo.bbox;
  const midLat = (minLat + maxLat) / 2;
  const hoeheKm = (maxLat - minLat) * 111;
  const breiteKm = (maxLon - minLon) * 111 * Math.cos((midLat * Math.PI) / 180);
  let nLat = Math.max(1, Math.ceil(hoeheKm / OSM_TILE_KM));
  let nLon = Math.max(1, Math.ceil(breiteKm / OSM_TILE_KM));
  while (nLat * nLon > OSM_MAX_TILES) {
    if (nLat >= nLon) nLat--;
    else nLon--;
  }
  const tiles: string[] = [];
  for (let i = 0; i < nLat; i++) {
    for (let j = 0; j < nLon; j++) {
      const a = minLat + ((maxLat - minLat) * i) / nLat;
      const b = minLat + ((maxLat - minLat) * (i + 1)) / nLat;
      const c = minLon + ((maxLon - minLon) * j) / nLon;
      const d = minLon + ((maxLon - minLon) * (j + 1)) / nLon;
      tiles.push(`${a},${c},${b},${d}`);
    }
  }
  const out: Candidate[] = [];
  const gesehen = new Set<string>();
  let fehler = 0;
  let letzterFehler = "";
  const queue = [...tiles];
  await Promise.all(
    Array.from({ length: Math.min(OSM_TILE_PARALLEL, queue.length) }, async () => {
      for (;;) {
        const bbox = queue.shift();
        if (!bbox) return;
        const r = await fetchOsmTile(geo, radiusKm, bbox);
        if ("error" in r) {
          fehler++;
          letzterFehler = r.error;
          continue;
        }
        for (const c of r) {
          if (gesehen.has(c.domain)) continue;
          gesehen.add(c.domain);
          out.push(c);
        }
      }
    }),
  );
  if (fehler > 0) {
    hinweise.push(
      fehler === tiles.length
        ? `OSM-Kanal fehlgeschlagen (${letzterFehler}) — alle ${tiles.length} Kacheln.`
        : `OSM-Kanal teilweise: ${fehler} von ${tiles.length} Kacheln fehlgeschlagen (${letzterFehler}).`,
    );
  }
  return out;
}

/** Der Radar sucht mehrmals am Tag, die Karte aendert sich kaum: jede Kachel gilt sieben Tage. Das
 *  schont die oeffentliche Overpass-Instanz. Nur im Speicher; Fehler werden nicht gemerkt. */
const OSM_GILT_MS = 7 * 24 * 3600_000;
const osmKacheln = new Map<string, { am: number; treffer: Candidate[] }>();

async function fetchOsmTile(
  geo: GeoResponse,
  radiusKm: number,
  bbox: string,
): Promise<Candidate[] | { error: string }> {
  const schluessel = `${geo.origin.lat}|${geo.origin.lon}|${radiusKm}|${bbox}`;
  const gemerkt = osmKacheln.get(schluessel);
  if (gemerkt && Date.now() - gemerkt.am < OSM_GILT_MS) return gemerkt.treffer;
  const r = await ladeOsmTile(geo, radiusKm, bbox);
  if (!("error" in r)) osmKacheln.set(schluessel, { am: Date.now(), treffer: r });
  return r;
}

async function ladeOsmTile(
  geo: GeoResponse,
  radiusKm: number,
  bbox: string,
): Promise<Candidate[] | { error: string }> {
  const query = `[out:json][timeout:30];
(
  nwr["office"]["name"](${bbox});
  nwr["craft"]["name"](${bbox});
);
out center 800;`;
  try {
    // User-Agent ist Pflicht: die oeffentliche Overpass-Instanz lehnt
    // anonyme Clients mit Apache-406 ab (empirisch verifiziert).
    const res = await fetch(OVERPASS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": "AVA-Desktop-Discovery/0.1 (+https://github.com/eproX-GmbH)",
        accept: "application/json",
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      return { error: `Overpass antwortete ${res.status} — oeffentliche Instanz ggf. ausgelastet` };
    }
    const body = (await res.json()) as {
      elements?: Array<{
        lat?: number;
        lon?: number;
        center?: { lat: number; lon: number };
        tags?: Record<string, string>;
      }>;
    };
    const out: Candidate[] = [];
    // Nicht-kommerzielle office-Typen raus — der Hannover-Testlauf war
    // voll mit Landesbehoerden und Vereinen.
    const NON_COMMERCIAL = new Set([
      "government",
      "religion",
      "association",
      "ngo",
      "political_party",
      "educational_institution",
      "diplomatic",
    ]);
    for (const el of body.elements ?? []) {
      const tags = el.tags ?? {};
      const name = tags.name?.trim();
      if (!name || name.length < 2) continue;
      if (tags.office && NON_COMMERCIAL.has(tags.office)) continue;
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (lat === undefined || lon === undefined) continue;
      // bbox-Ecken liegen ausserhalb des Radius — Feinfilter.
      if (haversineKm(geo.origin.lat, geo.origin.lon, lat, lon) > radiusKm) {
        continue;
      }
      const domain = domainFromUrl(tags.website ?? tags["contact:website"]);
      if (!domain) continue; // Zielbild: ohne Website komplett ueberspringen
      out.push({
        name,
        city: tags["addr:city"] ?? null,
        plz: tags["addr:postcode"] ?? null,
        lat,
        lon,
        domain,
        category: sanitizeCategory(
          tags.office ?? (tags.craft ? `craft:${tags.craft}` : null),
        ),
        source: "osm",
      });
    }
    return out;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ---- LLM-Query-Planner (SERP-Kanal) ----------------------------------------
//
// Imitiert einen menschlichen Rechercheur: aus dem vollen ICP-Kontext
// und der Ortsliste im Radius entsteht ein Recherche-Plan aus 12-15
// gezielten Places-Suchen — verschiedene Zielgruppen-Richtungen,
// Synonym-Varianten, verteilt ueber die groesseren Orte. Ein billiger
// LLM-Call (Producer-Modell); Fallback bleibt "Branche Ort".
// Budget-Invariante O1: max 15 Planner-Queries + max 12 Register-
// Lookups = 27 < 30.

const MAX_PLANNED_QUERIES = 15;

const plannedQueriesSchema = yup
  .array()
  .of(yup.string().trim().min(4).max(80).required())
  .min(3)
  .max(MAX_PLANNED_QUERIES);

async function planSerpQueries(
  providers: LlmProviderManager,
  icpText: string,
  ort: string,
  geo: GeoResponse,
  hinweise: string[],
  maxQueries: number = MAX_PLANNED_QUERIES,
  rotation: { recentQueries: string[]; runIndex: number } = { recentQueries: [], runIndex: 0 },
  land: RadarLand = "DE",
): Promise<string[] | null> {
  if (!providers.getStatus().ready) return null;
  // Groessere Orte zuerst (plz-Anzahl als Proxy). v0.1.582 — Orts-
  // Rotation: nicht immer dieselben 12 groessten Orte, sondern ein
  // wanderndes Fenster ueber alle Orte im Radius (Zentrum bleibt drin),
  // sonst sucht jeder Lauf am selben Fleck und findet nichts Neues.
  const sortiert = [...geo.places]
    .sort((a, b) => (b.plz?.length ?? 0) - (a.plz?.length ?? 0))
    .map((p) => p.name);
  const fenster = 12;
  const start = sortiert.length > fenster ? (rotation.runIndex * 6) % sortiert.length : 0;
  const orte = [
    ...new Set([
      ...sortiert.slice(0, 3),
      ...sortiert.slice(start, start + fenster),
      ...sortiert.slice(0, Math.max(0, start + fenster - sortiert.length)),
    ]),
  ].slice(0, fenster + 3);
  const system =
    "Du planst eine B2B-Lead-Recherche ueber die Google-Places-Suche, " +
    "wie ein Mensch, der systematisch googelt. Erstelle 10 bis " +
    `${MAX_PLANNED_QUERIES} kurze Suchanfragen, die zum Idealkundenprofil ` +
    "(ICP) passen. Regeln fuer Places-Suchen:\n" +
    "- Muster: <Zielgruppen-/Kategoriebegriff> <Ort> (z. B. " +
    '"Immobilienmakler Hannover"). KEINE Attribute wie Mitarbeiterzahl, ' +
    "KEINE Filter-Phrasen, KEINE Anfuehrungszeichen — Places matcht nur " +
    "Kategorie/Name/Ort.\n" +
    "- Verschiedene Zielgruppen-Richtungen des ICP abdecken UND pro " +
    "Zielgruppe Synonym-Varianten ausprobieren (z. B. Steuerkanzlei / " +
    "Steuerberater / Wirtschaftspruefer).\n" +
    "- Die Suchen ueber mehrere der genannten Orte verteilen (groessere " +
    "Orte bevorzugen), nicht alles auf den Zentrums-Ort.\n" +
    "- Ausschluesse im ICP respektieren: danach gar nicht erst suchen.\n" +
    (LAND_PROFILE[land].sprache === "de"
      ? `- Das Suchgebiet liegt in ${LAND_PROFILE[land].name}: Suchanfragen auf Deutsch, landesuebliche Begriffe.\n`
      : `- Das Suchgebiet liegt in ${LAND_PROFILE[land].name}: Suchanfragen auf ${SPRACHE_NAME[LAND_PROFILE[land].sprache].toUpperCase()} formulieren (Kategoriebegriffe, wie jemand vor Ort googelt).\n`) +
    'Antworte NUR als JSON: {"queries": ["...", "..."]}';
  // Suche an Suche: ein ganzer Tag (bis zehn Suchen) muss hineinpassen, sonst wiederholt sich der Planer.
  const zuletzt = rotation.recentQueries.slice(-150);
  const user =
    `ICP:\n${icpText}\n\nZentrums-Ort: ${ort}\n` +
    `Orte im Radius (nach Groesse): ${orte.join(", ")}` +
    (zuletzt.length > 0
      ? `\n\nZuletzt bereits gesuchte Anfragen (NICHT wiederholen — andere Synonyme, andere Zielgruppen-Richtungen des ICP und andere Orte waehlen): ${zuletzt.join(" | ")}`
      : "");
  try {
    const raw = await streamToText(
      providers,
      buildMessages(system, user, "serpplan"),
      {
        timeoutMs: 45_000,
        ...(providers.getProducerModelOverride()
          ? { modelOverride: providers.getProducerModelOverride() }
          : {}),
      },
    );
    const parsed = parseJsonObject(raw) as { queries?: unknown } | null;
    const queries = plannedQueriesSchema.validateSync(parsed?.queries ?? [], {
      abortEarly: true,
    });
    return queries && queries.length > 0
      ? [...new Set(queries)].slice(0, Math.min(maxQueries, MAX_PLANNED_QUERIES))
      : null;
  } catch (err) {
    hinweise.push(
      `Query-Planner fehlgeschlagen (${err instanceof Error ? err.message : String(err)}) — Fallback "Branche Ort".`,
    );
    return null;
  }
}


/** Kanal b: valueserp places ueber den Gateway-Proxy — mit fertiger
 *  Query-Liste (vom LLM-Planner oder dem Branche-Ort-Fallback). */
/** Places-Treffer ohne Website — Rohdaten fuer den optionalen
 *  SERP-Website-Nachschlag (nur bei duenner Ausbeute, Budget-gedeckelt). */
interface PlacesHitOhneWebsite {
  name: string;
  city: string | null;
  plz: string | null;
  lat: number | null;
  lon: number | null;
  category: string | null;
  meta: Record<string, unknown> | null;
}

async function fetchSerpCandidates(
  gateway: GatewayClient,
  queries: string[],
  hinweise: string[],
  land: RadarLand = "DE",
): Promise<{
  candidates: Candidate[];
  queries: string[];
  ohneWebsite: PlacesHitOhneWebsite[];
}> {
  const candidates: Candidate[] = [];
  const ohneWebsite: PlacesHitOhneWebsite[] = [];
  const skippedNames = new Set<string>();
  radarActivity.scanQueries(queries);
  for (const q of queries) {
    const vorher = candidates.length;
    radarActivity.scanQuery(q);
    try {
      const body = await gateway.request<{
        places_results?: Array<{
          title?: string;
          address?: string;
          category?: string;
          rating?: number;
          reviews?: number;
          phone?: string;
          gps_coordinates?: { latitude?: number; longitude?: number };
          website?: string;
          link?: string;
        }>;
      }>("/v1/proxy/valueserp", {
        method: "POST",
        // Lokalisierung je Suchgebiet (docs/PLAN_RADAR_LAENDER.md L4).
        body: { q, search_type: "places", num: 20, ...LAND_PROFILE[land].serp },
      });
      for (const p of body.places_results ?? []) {
        const name = p.title?.trim();
        if (!name) continue;
        const domain = domainFromUrl(p.website ?? p.link);
        const { plz, city } = parseAdresse(p.address, land);
        const meta: Record<string, unknown> = {};
        if (p.rating !== undefined) meta.rating = p.rating;
        if (p.reviews !== undefined) meta.reviews = p.reviews;
        if (p.phone) meta.phone = p.phone;
        if (!domain) {
          // Zielbild: ohne Website ueberspringen — aber die Treffer
          // merken, damit ein Nachschlag (Schritt 3b) die Website per
          // organischer SERP-Suche aufloesen kann, wenn die Ausbeute
          // sonst zu duenn ist.
          const key = `${name.toLowerCase()}|${city ?? ""}`;
          if (!skippedNames.has(key)) {
            skippedNames.add(key);
            ohneWebsite.push({
              name,
              city,
              plz,
              lat: p.gps_coordinates?.latitude ?? null,
              lon: p.gps_coordinates?.longitude ?? null,
              category: sanitizeCategory(p.category),
              meta: Object.keys(meta).length > 0 ? meta : null,
            });
          }
          continue;
        }
        candidates.push({
          name,
          city,
          plz,
          lat: p.gps_coordinates?.latitude ?? null,
          lon: p.gps_coordinates?.longitude ?? null,
          domain,
          category: sanitizeCategory(p.category),
          meta: Object.keys(meta).length > 0 ? meta : null,
          source: "serp",
        });
      }
      radarActivity.scanQuery(q, candidates.length - vorher);
    } catch (err) {
      hinweise.push(
        `SERP-Query "${q}" fehlgeschlagen (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }
  return { candidates, queries, ohneWebsite };
}

// ---- SERP-Website-Nachschlag (Backlog v0.1.459) ----------------------------
//
// Places liefert nicht fuer jeden Treffer eine Website. Statt diese
// Firmen pauschal zu verwerfen, wird bei DUENNER Ausbeute (weniger als
// SPARSE_SERP_THRESHOLD Places-Kandidaten mit Website) fuer einen Teil
// der uebersprungenen Treffer eine normale organische SERP-Suche
// "Name Ort" gefahren — gleiches Muster wie der Register-Kanal, mit
// demselben Verzeichnis-Filter. Hartes Budget: O1 (30 SERP-Calls/Scan)
// minus bereits verbrauchter Queries/Lookups, zusaetzlich gedeckelt.

const SPARSE_SERP_THRESHOLD = 10;
const MAX_WEBSITE_FOLLOWUPS = 6;

async function resolveWebsitesViaSerp(
  gateway: GatewayClient,
  hits: PlacesHitOhneWebsite[],
  budget: number,
  hinweise: string[],
): Promise<Candidate[]> {
  const limit = Math.min(hits.length, budget, MAX_WEBSITE_FOLLOWUPS);
  if (limit <= 0) return [];
  const out: Candidate[] = [];
  let versucht = 0;
  for (const hit of hits.slice(0, limit)) {
    versucht++;
    try {
      const body = await gateway.request<{
        organic_results?: Array<{ link?: string; domain?: string }>;
      }>("/v1/proxy/valueserp", {
        method: "POST",
        body: { q: `${hit.name} ${hit.city ?? ""}`.trim(), num: 5 },
      });
      const domain = (body.organic_results ?? [])
        .map((o) => domainFromUrl(o.link ?? o.domain))
        .find((d) => d && !DIRECTORY_DOMAIN_RE.test(d));
      if (!domain) continue;
      out.push({
        name: hit.name,
        city: hit.city,
        plz: hit.plz,
        lat: hit.lat,
        lon: hit.lon,
        domain,
        category: hit.category,
        meta: hit.meta,
        source: "serp",
      });
    } catch {
      hinweise.push(
        `Website-Nachschlag nach ${versucht} Suchen abgebrochen (SERP-Fehler/Quota).`,
      );
      break;
    }
  }
  if (out.length > 0) {
    hinweise.push(
      `Website-Nachschlag: ${out.length} von ${versucht} Places-Treffern ohne Website per SERP-Suche aufgeloest.`,
    );
  }
  return out;
}

// ---- Kanal c (Phase 4): Register-Bestand im Umkreis ------------------------
//
// master-data-Firmen mit Sitzort im Radius, die AVA noch nie verarbeitet
// hat. Website-Ermittlung per normaler SERP-Suche (1 Query/Firma, hartes
// Budget) mit Verzeichnis-Filter — Portale wie Northdata sind nicht die
// Firmen-Website. A8 gilt: ohne aufgeloeste Website kein Kandidat.

const DIRECTORY_DOMAIN_RE =
  /northdata|unternehmensregister|handelsregister|bundesanzeiger|creditreform|dnb\.com|firmenwissen|firmeneintrag|wlw\.de|gelbeseiten|11880|dasoertliche|kununu|linkedin|xing|facebook|instagram|moneyhouse|companyhouse|implisense|genios|websiteprofile|branchenbuch|cylex|yelp|herold|stepstone|indeed|wikipedia|youtube|northd/i;

const MAX_REGISTER_LOOKUPS = 12;

async function fetchRegisterCandidates(
  gateway: GatewayClient,
  ort: string,
  radiusKm: number,
  hinweise: string[],
  maxLookups: number = MAX_REGISTER_LOOKUPS,
  land: RadarLand = "DE",
  rechtsformen: readonly string[] = [],
  stand: RegisterStand = new RegisterStand(),
): Promise<{ candidates: Candidate[]; lookups: number }> {
  let regs: Array<{ companyId: string; name: string; location: string }>;
  // Je Auswahl eine eigene Leseposition: Wer von AG auf GmbH wechselt, hat noch keine GmbH gesehen.
  const gebiet = [land, ort.trim().toLowerCase(), radiusKm, ...rechtsformen].join("|");
  const nach = stand.lesen(gebiet);
  if (nach === null) return { candidates: [], lookups: 0 };
  // Fehlt in der Antwort eines aelteren Gateways: dann gibt es keine Position zu merken.
  let naechster: string | null | undefined;
  try {
    const qs = new URLSearchParams({
      ...(nach ? { nach } : {}),
      near: ort,
      radiusKm: String(radiusKm),
      limit: String(Math.min(maxLookups, MAX_REGISTER_LOOKUPS)),
      country: land,
      ...(rechtsformen.length > 0 ? { rechtsformen: rechtsformen.join(",") } : {}),
    });
    const r = await gateway.request<{
      candidates: Array<{ companyId: string; name: string; location: string }>;
      naechster?: string | null;
    }>(`/v1/discovery/register-candidates?${qs.toString()}`);
    regs = r.candidates;
    naechster = r.naechster;
  } catch (err) {
    hinweise.push(
      `Register-Kanal uebersprungen (${err instanceof Error ? err.message : String(err)}).`,
    );
    return { candidates: [], lookups: 0 };
  }
  const out: Candidate[] = [];
  let lookups = 0;
  let ohneWebsite = 0;
  for (const reg of regs) {
    lookups++;
    try {
      const body = await gateway.request<{
        organic_results?: Array<{ link?: string; domain?: string }>;
      }>("/v1/proxy/valueserp", {
        method: "POST",
        body: { q: `${reg.name} ${reg.location}`, num: 5, google_domain: LAND_PROFILE[land].serp.google_domain, gl: LAND_PROFILE[land].serp.gl, hl: LAND_PROFILE[land].serp.hl },
      });
      const hit = (body.organic_results ?? [])
        .map((o) => domainFromUrl(o.link ?? o.domain))
        .find((d) => d && !DIRECTORY_DOMAIN_RE.test(d));
      if (!hit) {
        ohneWebsite++;
        continue;
      }
      out.push({
        name: reg.name,
        city: reg.location,
        domain: hit,
        masterCompanyId: reg.companyId,
        source: "register",
      });
    } catch {
      // Quota/Netz — Kanal bricht leise ab, Rest der Quellen laeuft.
      hinweise.push(
        `Register-Kanal nach ${lookups} Website-Lookups abgebrochen (SERP-Fehler/Quota).`,
      );
      // Nicht alle angesehen: Position stehen lassen, naechstes Mal dieselben.
      naechster = undefined;
      break;
    }
  }
  if (naechster !== undefined) stand.merken(gebiet, naechster);
  if (ohneWebsite > 0) {
    hinweise.push(
      `${ohneWebsite} Register-Firmen ohne aufloesbare Website uebersprungen.`,
    );
  }
  return { candidates: out, lookups };
}

/** So viele IDs nimmt das Gateway je Nachschlag an. */
const NACHSCHLAGEN_BATCH = 500;

/** Welche Websites stehen schon im gemeinsamen Radar-Bestand? Nicht pruefbar: dann wie frueher alle melden. */
async function schonImBestand(gateway: GatewayClient, domains: string[], hinweise: string[]): Promise<Set<string>> {
  const bekannt = new Set<string>();
  try {
    for (let i = 0; i < domains.length; i += NACHSCHLAGEN_BATCH) {
      const r = await gateway.request<{ candidates: Array<{ discoveryId: string }> }>("/v1/discovery/candidates/nachschlagen", {
        method: "POST",
        body: { discoveryIds: domains.slice(i, i + NACHSCHLAGEN_BATCH) },
      });
      for (const c of r.candidates) bekannt.add(c.discoveryId);
    }
  } catch (err) {
    hinweise.push(`Abgleich mit dem Radar-Bestand nicht moeglich (${err instanceof Error ? err.message : String(err)}).`);
    bekannt.clear();
  }
  return bekannt;
}

export async function runDiscoveryScan(
  gateway: GatewayClient,
  providers: LlmProviderManager | null,
  args: ScanArgs,
): Promise<ScanSummary | { error: string }> {
  const hinweise: string[] = [];
  const land: RadarLand = args.land ?? "DE";

  // 1. Ortsgraph (je Land, docs/PLAN_RADAR_LAENDER.md).
  let geo: GeoResponse;
  try {
    const qs = new URLSearchParams({
      near: args.ort,
      radiusKm: String(args.radiusKm),
      country: land,
    });
    geo = await gateway.request<GeoResponse>(`/v1/geo/places?${qs.toString()}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("404")) {
      return { error: `Ort "${args.ort}" in ${LAND_PROFILE[land].name} nicht gefunden — Schreibweise pruefen (Land per Kuerzel, z. B. "Wien (AT)").` };
    }
    return { error: `Ortsaufloesung fehlgeschlagen: ${msg}` };
  }

  // 2. Scan-Start (Quota-Gate — Plan-Staffelung v0.1.466). Das Gateway
  //    liefert das SERP-Budget und den Kandidaten-Cap fuer DIESEN Scan
  //    (Erst-Backlog-Scan: Pro-Level, zaehlt nicht gegen die Quota).
  let scan: {
    scanId: string;
    maxCandidatesPerScan: number;
    serpBudget?: number;
    tier?: string;
    isInitial?: boolean;
  };
  try {
    scan = await gateway.request<{
      scanId: string;
      maxCandidatesPerScan: number;
      serpBudget?: number;
      tier?: string;
      isInitial?: boolean;
    }>(
      "/v1/discovery/scans",
      { method: "POST", body: { ort: args.ort, radiusKm: args.radiusKm, country: land } },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("SCAN_QUOTA") || msg.includes("429")) {
      // v0.1.637 — das Gateway nennt Limit, Fenster und (bei Organisationen)
      // dass alle Mitglieder zusammen zaehlen; diese Meldung durchreichen.
      const detail = msg.replace(/^.*?SCAN_QUOTA:\s*/, "").trim();
      return {
        error:
          detail && detail !== msg
            ? `Scan-Limit erreicht: ${detail}`
            : "Scan-Limit deines Plans erreicht — spaeter wieder verfuegbar. " +
              "Mehr Scans, groessere Radien und mehrere Gebiete gibt es in " +
              "hoeheren Plaenen (Einstellungen → Abo).",
      };
    }
    if (msg.includes("RADIUS_LIMIT") || msg.includes("GEBIETE_LIMIT")) {
      // Gateway-Message ist bereits deutsch und nennt das Limit.
      return { error: msg.replace(/^.*?(RADIUS|GEBIETE)_LIMIT:\s*/, "") };
    }
    return { error: `Scan-Start fehlgeschlagen: ${msg}` };
  }
  // Aeltere Gateways ohne Plan-Staffelung: volles O1-Budget.
  const serpBudget = scan.serpBudget ?? 30;
  const split = splitSerpBudget(serpBudget);
  if (scan.isInitial) {
    hinweise.push(
      "Erst-Backlog-Scan: einmalig mit vollen Pro-Parametern, zaehlt nicht gegen dein Scan-Kontingent.",
    );
  }

  // 2b. SERP-Recherche-Plan: LLM-Planner aus dem ICP-Kontext (wie ein
  //     menschlicher Rechercheur), Fallback "Branche Ort". Das Budget
  //     kommt aus der Plan-Staffelung; unter ~12 Calls lohnt der
  //     Planner nicht (Fallback-Queries sind dann guenstiger), ausser es
  //     gibt keine Branchen, aus denen der Fallback etwas bauen koennte.
  const branchen = args.branchen.map((b) => b.trim()).filter((b) => b.length >= 2);
  let queries: string[] = [];
  let queryPlanung: "llm" | "fallback" | "keine" = "keine";
  if (args.icpText && providers && (split.usePlanner || branchen.length === 0)) {
    radarActivity.schritt("Suchanfragen planen (KI)");
    const planned = await planSerpQueries(
      providers,
      args.icpText,
      args.ort,
      geo,
      hinweise,
      split.planner,
      { recentQueries: args.recentQueries ?? [], runIndex: args.runIndex ?? 0 },
      land,
    );
    if (planned) {
      queries = planned;
      queryPlanung = "llm";
    }
  }
  if (queries.length === 0) {
    // v0.1.582 — auch der Fallback rotiert ueber die Orte im Radius.
    const orte = geo.places.map((p) => p.name);
    const idx = args.runIndex ?? 0;
    const anzahl = Math.min(MAX_SERP_QUERIES, split.planner);
    if (branchen.length > 0) {
      queries = branchen.slice(0, anzahl).map((b, i) => `${b} ${orte.length > 1 ? orte[(idx + i) % orte.length] : args.ort}`);
    } else if (!args.icpText && (args.rechtsformen ?? []).length > 0) {
      // Nur die Rechtsform ist bekannt: je Suche die naechsten Orte des Umkreises.
      queries = Array.from({ length: Math.min(anzahl, Math.max(1, orte.length)) }, (_, i) => `${args.rechtsformen![i % args.rechtsformen!.length]} ${orte[(idx * anzahl + i) % orte.length] ?? args.ort}`);
    }
    if (queries.length > 0) queryPlanung = "fallback";
  }
  if (queries.length === 0) {
    hinweise.push(
      "SERP-Kanal uebersprungen: kein ICP fuer den Query-Planner und keine Branchenbegriffe vorhanden.",
    );
  }

  // 3. Kanaele (parallel).
  radarActivity.schritt("Karten-, Google- und Register-Suche");
  const [osm, serp, register] = await Promise.all([
    fetchOsmCandidates(geo, args.radiusKm, hinweise).then((r) => {
      radarActivity.scanQuelle("osm", r.length);
      return r;
    }),
    queries.length > 0
      ? fetchSerpCandidates(gateway, queries, hinweise, land)
      : Promise.resolve({
          candidates: [] as Candidate[],
          queries: [] as string[],
          ohneWebsite: [] as PlacesHitOhneWebsite[],
        }),
    fetchRegisterCandidates(gateway, args.ort, args.radiusKm, hinweise, split.register, land, args.rechtsformen).then((r) => {
      radarActivity.scanQuelle("register", r.candidates.length);
      return r;
    }),
  ]);
  radarActivity.scanQuery(null);

  // 3b. Website-Nachschlag — nur bei duenner Ausbeute. Budget: O1 laesst
  //     30 SERP-Calls pro Scan zu; Queries + Register-Lookups sind schon
  //     verbraucht, der Rest deckelt den Nachschlag (zusaetzlich hart
  //     auf MAX_WEBSITE_FOLLOWUPS begrenzt).
  if (
    serp.ohneWebsite.length > 0 &&
    serp.candidates.length < SPARSE_SERP_THRESHOLD
  ) {
    const budget = Math.min(
      split.followup,
      Math.max(0, serpBudget - serp.queries.length - register.lookups),
    );
    const resolved = await resolveWebsitesViaSerp(
      gateway,
      serp.ohneWebsite,
      budget,
      hinweise,
    );
    serp.candidates.push(...resolved);
    const rest = serp.ohneWebsite.length - resolved.length;
    if (rest > 0) {
      hinweise.push(
        `${rest} Places-Treffer ohne Website uebersprungen (Zielbild: nur Firmen mit Website).`,
      );
    }
  } else if (serp.ohneWebsite.length > 0) {
    hinweise.push(
      `${serp.ohneWebsite.length} Places-Treffer ohne Website uebersprungen (Ausbeute ausreichend, kein Nachschlag noetig).`,
    );
  }

  // 4. Lokal per Domain deduplizieren (Domain = Discovery-ID),
  //    Naehe-priorisieren fuers Cap.
  const merged: Candidate[] = [];
  const seen = new Set<string>();
  for (const c of [...osm, ...serp.candidates, ...register.candidates]) {
    if (seen.has(c.domain)) continue;
    seen.add(c.domain);
    merged.push(c);
  }
  // Google- und Registertreffer zuerst: Sie passen zur Branche und haben eine Abfrage gekostet. Die
  // Karte fuellt den Rest auf, was heute nicht hineinpasst, kommt mit der naechsten Suche.
  merged.sort((a, b) => {
    if ((a.source === "osm") !== (b.source === "osm")) return a.source === "osm" ? 1 : -1;
    const da =
      a.lat != null && a.lon != null
        ? haversineKm(geo.origin.lat, geo.origin.lon, a.lat, a.lon)
        : Number.MAX_SAFE_INTEGER;
    const db =
      b.lat != null && b.lon != null
        ? haversineKm(geo.origin.lat, geo.origin.lon, b.lat, b.lon)
        : Number.MAX_SAFE_INTEGER;
    return da - db;
  });
  // Bekannte VOR dem Deckel abziehen (B28): In dichten Gegenden fuellten dieselben naechstgelegenen
  // 300 jede Suche, neue Firmen weiter draussen kamen nie an die Reihe.
  const bekannt = await schonImBestand(gateway, merged.map((c) => c.domain), hinweise);
  const unbekannt = merged.filter((c) => !bekannt.has(c.domain));
  // Die Karte kennt nur die Art des Betriebs, nicht das Profil: Arten, die nicht passen koennen, vorab
  // aussortieren. Google- und Registertreffer nicht, die sind schon passend gesucht.
  const arten = unbekannt.flatMap((c) => (c.source === "osm" && c.category ? [c.category] : []));
  const unpassend =
    arten.length > 0 && args.icpText
      ? await new KartenKategorien().unpassende(providers, { kennung: hashText(args.icpText), text: args.icpText }, arten, hinweise)
      : new Set<string>();
  const neue = unbekannt.filter((c) => !(c.source === "osm" && c.category && unpassend.has(c.category)));
  if (neue.length < unbekannt.length) {
    hinweise.push(`${unbekannt.length - neue.length} Betriebe von der Karte ausgelassen, deren Art nicht zum Idealkundenprofil passt.`);
  }
  const capped = neue.slice(0, scan.maxCandidatesPerScan);
  if (neue.length > capped.length) {
    hinweise.push(
      `${neue.length - capped.length} Kandidaten wegen Scan-Cap (${scan.maxCandidatesPerScan}) nicht uebertragen — die naechstgelegenen wurden bevorzugt.`,
    );
  }

  // 5. Batches ans Gateway.
  radarActivity.schritt(`${capped.length} Kandidaten speichern`);
  let added = 0;
  let updated = 0;
  let cappedRemote = 0;
  const bereitsBekannt = bekannt.size;
  for (let i = 0; i < capped.length; i += BATCH_SIZE) {
    const batch = capped.slice(i, i + BATCH_SIZE);
    try {
      const r = await gateway.request<{
        added: number;
        updated: number;
        capped: number;
        known: Record<string, string>;
      }>(`/v1/discovery/scans/${scan.scanId}/candidates`, {
        method: "POST",
        body: { candidates: batch },
      });
      added += r.added;
      updated += r.updated;
      cappedRemote += r.capped;
      radarActivity.scanHochgeladen(batch.length);
    } catch (err) {
      hinweise.push(
        `Kandidaten-Batch ${i / BATCH_SIZE + 1} fehlgeschlagen (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }

  return {
    scanId: scan.scanId,
    origin: { name: geo.origin.name, kreis: geo.origin.kreis },
    orteImRadius: geo.places.length,
    quellen: {
      osm: osm.length,
      serp: serp.candidates.length,
      register: register.candidates.length,
    },
    kandidatenGesamt: merged.length,
    added,
    updated,
    bereitsBekannt,
    capped: cappedRemote,
    serpQueries: serp.queries,
    queryPlanung,
    hinweise,
  };
}

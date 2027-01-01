// MCP-Endpunkt /mcp (docs/PLAN_MCP_OEFFNUNG.md, P1/P3).
//
// Streamable HTTP ohne Sitzungen: jeder POST ist eine JSON-RPC-Nachricht
// (oder ein Stapel), die Antwort ist JSON. Kein SSE, kein Server-Push — die
// proaktive Rueckmeldung geht ueber AVA selbst an den Nutzer (Telegram,
// Meldungen). Bewusst ohne MCP-SDK: das Protokoll ist fuer diesen Umfang
// klein (initialize, ping, tools/list, tools/call), und der Gateway-Prozess
// bleibt frei von langlebigen Verbindungen.
//
// Jedes Werkzeug ruft eine bestehende /v1-Route IM Prozess auf
// (`app.request`), mit dem Bearer-Token des Nutzers. Damit gelten Auth,
// Policy, Rate-Limit und Audit der Routen unveraendert; der Nutzer sieht
// ueber MCP exakt seine eigenen Daten. Kein LLM in der Cloud.
//
// Org-Schalter (TenantPolicy.features): `mcp` (Hauptschalter, muss
// ausdruecklich true sein), `mcp.lesen` (Standard an), `mcp.auftraege`
// (Standard an), `mcp.kontakte` (Standard aus).

import { Hono } from "hono";
import { verarbeitungsstand, juengsteTransaktion, type MatrixZeile } from "../lib/verarbeitungsstand";
import type { Context } from "hono";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import { authMiddleware } from "../middleware/auth";
import { loadEnv } from "../lib/env";
import { logger } from "../lib/logger";
import { kopfRelais } from "../lib/kopf-relais";
import { getGatewayPool } from "../lib/producer-pools";
import { mcpClient, vermerkeNutzung } from "../lib/nutzer-aktivitaet";
import { loadFeatures } from "../lib/policy-guard";
import { istMcpHost, mcpBasis, pluginBasis } from "./mcp-oauth";
import { avaKontext, KONTEXT_BESCHREIBUNG, KONTEXT_WERKZEUG } from "../lib/mcp-kontext";
import { ANNOTATIONEN, PLUGIN_PFAD, PLUGIN_TOOLS, pluginAntwort, pluginFehlertext, pluginSperre, pluginToolListe } from "../lib/mcp-plugin";
import { anfrageHost } from "../lib/anfrage-host";

const PROTOKOLL_VERSIONEN = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "ava", version: "1.0.0" };
const MAX_TEXT = 60_000;
const MAX_FIRMEN_MELDUNGEN = 300;

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  schalter: "lesen" | "auftraege" | "kontakte";
}

/** MCP-Annotationen je Werkzeug (lib/mcp-plugin.ts, gilt fuer /mcp und /chatgpt): lesende ohne
 *  Bestaetigungsdialog im Client; destructiveHint immer ausdruecklich, sonst gilt laut Standard true. */
function annotationen(t: ToolDef): Record<string, unknown> {
  return { ...(ANNOTATIONEN[t.name] ?? (t.schalter === "auftraege" ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false } : { readOnlyHint: true, destructiveHint: false, openWorldHint: false })) };
}

export const TOOLS: ToolDef[] = [
  {
    name: KONTEXT_WERKZEUG,
    schalter: "lesen",
    description: KONTEXT_BESCHREIBUNG,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "firma_suchen",
    schalter: "lesen",
    description:
      "Firmen im Stammdaten-Bestand von AVA suchen (10,5 Mio. Firmen aus Deutschland, Oesterreich, der Schweiz, Norwegen, Finnland und dem Vereinigten Koenigreich, unscharf nach Name/Ort). Liefert companyId, Name, Ort, Land, Registerstatus. Mit der companyId weiter zu firma_lesen.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Suchbegriff, mindestens 2 Zeichen (Name, Ort, Registernummer)" },
        land: { type: "string", enum: ["DE", "AT", "CH", "UK", "NO", "FI"], description: "Optional: nur dieses Land" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Standard 10" },
      },
      required: ["q"],
    },
  },
  {
    name: "firma_lesen",
    schalter: "lesen",
    description:
      "Eine Firma lesen: Stammdaten plus gewuenschte Bereiche. bereiche: profil (KI-Kurzprofil, Website), register (Handelsregister: Geschaeftsfuehrung, Kapital, Gegenstand), publikationen (Jahres-/Konzernabschluesse mit Kennzahlen und Lagebericht), kunden (Kunden/Partner laut Website), konzern (Toechter und Konzernmutter laut Konzernabschluss), gesellschafter (Gesellschafterliste, nur DE/HRB; `prozentGerechnet` = Quote aus Nennbetrag und Stammkapital gerechnet; `ehemaligeGesellschafter` stehen nur in aelteren Listen und sind heute NICHT mehr beteiligt, immer als frueher nennen), entscheider (Personen des Registerblatts mit Rolle, Beteiligung unmittelbar oder ueber eine Holding samt Quote, zugeordnetem LinkedIn-Profil und Kontaktstand; `geschaeftsfuehrenderGesellschafter` true/false/null, Gruende in `hinweise`; `beherrschend` = haelt mehr als die Haelfte (Zusatzangabe); `luecken` nennt, welche Registerdaten fuer ein Urteil noch fehlen oder gerade abgerufen werden, die AVA des Nutzers holt sie beim Nachfragen dort selbst nach; fuer Fragen nach geschaeftsfuehrenden Gesellschaftern IMMER diesen Bereich statt register + gesellschafter selbst zu verbinden), aenderungen (Geschaeftsfuehrer-/Stammdatenwechsel), verlauf (Register-Verlauf: jeder fruehere Registerstand mit Datum und geaenderten Feldern, fuer Fragen wie 'was hat sich seit 2024 geaendert'), fluktuation (Zu- und Abgaenge der Leitung je Bereich in 24 Monaten, Verweildauer; einzelne Personen ueber firmen_ereignisse). Ohne bereiche nur Stammdaten. `verarbeitung` sagt, ob die Firma im Bestand des Nutzers aufbereitet ist (stand fehlt | laeuft | unvollstaendig | vollstaendig) und was zu tun ist: bei fehlt SOFORT import_anlegen mit der companyId, bei unvollstaendig neu_verarbeiten, ohne Rueckfrage an den Nutzer. Fuer den Nutzer gibt es 'verarbeiten' nicht; leere Bereiche einer nicht aufbereiteten Firma sind kein Befund und nie 'liegt nicht vor'.",
    inputSchema: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        bereiche: { type: "array", items: { type: "string", enum: ["profil", "register", "publikationen", "kunden", "konzern", "gesellschafter", "entscheider", "aenderungen", "verlauf", "notizen", "fluktuation"] } },
      },
      required: ["companyId"],
    },
  },
  {
    name: "protokoll_ablegen",
    schalter: "auftraege",
    description:
      "Gespraechsprotokoll oder Hinweis zu einer Firma bei AVA ablegen (optional zu einer Person per personId aus firma_kontakte). Fuer Notizen aus Teams, Outlook, Dynamics oder dem Chat. " +
      "AVA aendert dabei nichts im CRM des Nutzers; die Notiz erscheint in AVA bei der Firma (firma_lesen, Bereich notizen). datum = Zeitpunkt des Gespraechs (ISO), sonst jetzt.",
    inputSchema: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        text: { type: "string", description: "Inhalt, 3 bis 20.000 Zeichen" },
        personId: { type: "string", description: "Optional: Person, um die es ging" },
        datum: { type: "string", description: "Optional: ISO-Zeitpunkt des Gespraechs" },
      },
      required: ["companyId", "text"],
    },
  },
  {
    name: "firma_kontakte",
    schalter: "kontakte",
    description: "Ansprechpartner einer Firma mit Rolle, Quelle und (falls vorhanden) E-Mail-Adresse. Personendaten: nur nennen, was fuer die Frage noetig ist.",
    inputSchema: { type: "object", properties: { companyId: { type: "string" } }, required: ["companyId"] },
  },
  {
    name: "meine_firmen",
    schalter: "lesen",
    description: "Firmen in „Meine Firmen“ des Nutzers (importiert und verarbeitet), seitenweise mit Verarbeitungsstand je Stufe. Optional Suchbegriff und Land.",
    inputSchema: {
      type: "object",
      properties: {
        suche: { type: "string" },
        land: { type: "string", enum: ["DE", "AT", "CH", "UK", "NO", "FI"] },
        seite: { type: "integer", minimum: 1 },
        proSeite: { type: "integer", minimum: 1, maximum: 200, description: "Standard 50" },
        zustand: { type: "string", enum: ["ruhend"], description: "Nur ruhende Firmen (stehen in der Liste, werden aber nicht aufbereitet und zaehlen nicht im Kontingent)" },
      },
    },
  },
  {
    name: "meldungen",
    schalter: "lesen",
    description:
      "Neuigkeiten zu Firmen des Nutzers seit einem Zeitpunkt: Geschaeftsfuehrer- und Stammdatenwechsel, neue Jahresabschluesse, Kontaktwechsel, neue Kunden/Referenzen. Ohne companyIds werden die ersten 300 Firmen aus „Meine Firmen“ genommen.",
    inputSchema: {
      type: "object",
      properties: {
        companyIds: { type: "array", items: { type: "string" } },
        seit: { type: "string", description: "ISO-Zeitpunkt, z. B. 2026-10-01T00:00:00Z; Standard: 14 Tage" },
      },
    },
  },
  {
    name: "firmen_ereignisse",
    schalter: "lesen",
    description:
      "Firmenhistorie: Personal- und Geschaeftsfuehrungswechsel bei den Firmen des Nutzers (alle Firmen der Organisation) oder bei einzelnen Firmen, ohne Zeitgrenze. " +
      "Fuer Fragen wie „Welche neuen Vertriebsleiter gab es in letzter Zeit?“, „Wo hat die Geschaeftsfuehrung gewechselt?“, „Wer hat bei Firma X die IT verlassen?“. " +
      "Arten: neu (Person neu in der Rolle), verlassen (nicht mehr bei der Firma), wechsel (Aufstieg oder anderer Bereich; reine Umformulierungen zaehlen nicht), geschaeftsfuehrung (Bestellung/Abberufung laut Register; zu Geschaeftsfuehrern und Gesellschaftern gibt es nur diese Art, nie neu/verlassen/wechsel, denn darueber entscheidet allein das Handelsregister). " +
      "Je Ereignis Person, Rolle vorher/nachher, Firma, Zeitpunkt mit zeitpunktArt (laut_profil = Datum aus dem Profil; erstmals_gesehen/festgestellt = wann AVA es bemerkt hat, kann spaeter sein als der echte Wechsel; register) und Beleg-URL. In der Antwort die Zeitpunkt-Art nennen.",
    inputSchema: {
      type: "object",
      properties: {
        companyIds: { type: "array", items: { type: "string" }, description: "Nur diese Firmen; ohne Angabe alle Firmen des Nutzers" },
        gruppen: { type: "array", items: { type: "string", enum: ["geschaeftsfuehrung", "aufsicht", "vertrieb", "marketing", "einkauf", "it", "personal", "finanzen", "technik", "service"] }, description: "Rollenbereiche, z. B. ['vertrieb']" },
        ebene: { type: "string", enum: ["leitung", "mitarbeit"], description: "leitung = Leiter, Head, Director, Chief, VP, Geschaeftsfuehrer" },
        arten: { type: "array", items: { type: "string", enum: ["neu", "verlassen", "wechsel", "geschaeftsfuehrung"] } },
        seitTage: { type: "integer", minimum: 1, maximum: 3650, description: "Zeitraum in Tagen zurueck; Standard 90" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Standard 100" },
      },
    },
  },
  {
    name: "import_anlegen",
    schalter: "auftraege",
    description:
      "Firmen in AVA importieren und die Verarbeitung anstossen (Register, Website, Jahresabschluesse, Kontakte, Bewertung). Empfohlener Weg: zuerst firma_suchen (Registersuche) und bei eindeutigem Treffer companyIds uebergeben; so wird genau die gefundene Firma importiert. Meldet firma_lesen verarbeitung.stand = fehlt, sofort aufrufen, ohne den Nutzer zu fragen. Nur bei mehreren plausiblen Treffern vorher klaeren, welche Firma gemeint ist. Alternativ eine Liste {name, ort, land} (unscharfe Zuordnung zu den Stammdaten, kann daneben liegen) oder eine Excel-/CSV-Datei als Base64 (bis 5 MB) mit den Spaltennamen fuer Firma und Ort. Die Verarbeitung laeuft, sobald AVA beim Nutzer laeuft (Desktop-App oder Server); das kann Stunden dauern. Antwort enthaelt die transactionId fuer auftrag_status. Zaehlt gegen das Kontingent des Nutzers wie ein Import in der App.",
    inputSchema: {
      type: "object",
      properties: {
        companyIds: { type: "array", items: { type: "string" }, maxItems: 500, description: "Firmen-IDs aus firma_suchen (bevorzugt)" },
        firmen: { type: "array", items: { type: "object", properties: { name: { type: "string" }, ort: { type: "string" }, land: { type: "string", enum: ["DE", "AT", "CH", "UK", "NO", "FI"] } }, required: ["name", "ort"] }, maxItems: 500 },
        dateiBase64: { type: "string", description: "xlsx oder csv, Base64" },
        dateiName: { type: "string" },
        spalteFirma: { type: "string", description: "Spaltenueberschrift mit dem Firmennamen (bei Datei)" },
        spalteOrt: { type: "string", description: "Spaltenueberschrift mit dem Ort (bei Datei)" },
        name: { type: "string", description: "Bezeichnung des Vorgangs" },
        unscharf: { type: "boolean", description: "Unscharfe Zuordnung zu den Stammdaten (Standard true)" },
      },
    },
  },
  {
    name: "recherche_anstossen",
    schalter: "auftraege",
    description:
      "Recherche zu einer bereits verarbeiteten Firma anstossen: Stellenanzeigen (jobs) oder Ausschreibungen/Expansion (expansion), Stufe standard (Web-Recherche) oder deep (Deep Research, braucht OpenAI-Schluessel des Nutzers). Laeuft auf dem Rechner des Nutzers, sobald die AVA-App laeuft. Antwort: angestossen oder Grund; Ergebnisse spaeter ueber firma_lesen.",
    inputSchema: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        feature: { type: "string", enum: ["jobs", "expansion"] },
        stufe: { type: "string", enum: ["standard", "deep"], description: "Standard: standard" },
      },
      required: ["companyId", "feature"],
    },
  },
  {
    name: "neu_verarbeiten",
    schalter: "auftraege",
    description:
      "Eine Stufe der Verarbeitung fuer eine Firma erneut anstossen: structuredContent (Register), companyPublication (Jahres-/Konzernabschluesse), website, companyProfile, companyContact (Kontakte). Laeuft auf dem Rechner des Nutzers, sobald die AVA-App laeuft, und zaehlt wie in der App.",
    inputSchema: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        stufe: { type: "string", enum: ["structuredContent", "companyPublication", "website", "companyProfile", "companyContact"] },
      },
      required: ["companyId", "stufe"],
    },
  },
  {
    name: "auftrag_status",
    schalter: "lesen",
    description: "Stand eines Vorgangs (transactionId aus import_anlegen oder auftraege): Firmen gesamt/fertig/mit Fehler, offene Schritte, letztes Lebenszeichen, Fehlerbeispiele.",
    inputSchema: { type: "object", properties: { transactionId: { type: "string" } }, required: ["transactionId"] },
  },
  {
    name: "auftraege",
    schalter: "lesen",
    description: "Vorgaenge des Nutzers (Importe und Verarbeitungen), neueste zuerst, seitenweise.",
    inputSchema: { type: "object", properties: { seite: { type: "integer", minimum: 1 }, proSeite: { type: "integer", minimum: 1, maximum: 100 } } },
  },
];

const BEREICH_ROUTEN: Record<string, string> = {
  profil: "/profile",
  register: "/structured-content",
  publikationen: "/publications",
  kunden: "/kunden",
  konzern: "/konzern-angaben",
  gesellschafter: "/shareholders",
  entscheider: "/entscheider",
  aenderungen: "/profile-changes",
  verlauf: "/register-verlauf",
  notizen: "/notizen",
  fluktuation: "/fluktuation",
};

/** Interner Aufruf einer /v1-Route mit dem Token des Nutzers. */
export async function apiAufruf(app: OpenAPIHono, token: string, method: "GET" | "POST", path: string, body?: unknown, extra?: { formData?: FormData; quelle?: string }): Promise<{ ok: boolean; status: number; json: unknown }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json", "x-ava-quelle": extra?.quelle ?? "mcp" };
  let init: RequestInit = { method, headers };
  if (extra?.formData) init = { ...init, body: extra.formData };
  else if (body !== undefined) init = { ...init, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) };
  const res = await app.request(path, init);
  const text = await res.text();
  let json: unknown = text;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* Text bleibt */
  }
  return { ok: res.ok, status: res.status, json };
}

function fehlerText(r: { status: number; json: unknown }): string {
  const j = r.json as { message?: string; error?: string } | null;
  return `Gateway ${r.status}: ${j?.message ?? j?.error ?? (typeof r.json === "string" ? r.json.slice(0, 200) : "Fehler")}`;
}

function matrixZeile(json: unknown, companyId: string): MatrixZeile | null {
  const rows = (json as { companies?: MatrixZeile[] } | null)?.companies ?? [];
  return rows.find((z) => z?.companyId === companyId) ?? null;
}

function kompakt(v: unknown): string {
  const s = JSON.stringify(v, (_k, val) => (Array.isArray(val) && val.length > 200 && typeof val[0] === "number" ? undefined : val));
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (gekuerzt, ${s.length} Zeichen)` : s;
}

/** Ergebnis mit Text (fuer /mcp, A2A) und den Rohdaten (fuer die schlanke Plugin-Fassung). */
function antwort(v: unknown): { text: string; daten: unknown } {
  return { text: kompakt(v), daten: v };
}

function qs(obj: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export async function fuehreAus(app: OpenAPIHono, token: string, name: string, args: Record<string, unknown>, quelle = "mcp"): Promise<{ text: string; isError?: boolean; daten?: unknown }> {
  // Herkunft (mcp | a2a) an jeder /v1-Anfrage dieses Aufrufs.
  const api = (a: OpenAPIHono, t: string, m: "GET" | "POST", p: string, b?: unknown, e?: { formData?: FormData }) => apiAufruf(a, t, m, p, b, { ...e, quelle });
  switch (name) {
    case "firma_suchen": {
      const q = String(args.q ?? "").trim();
      if (q.length < 2) return { text: "q braucht mindestens 2 Zeichen.", isError: true };
      const r = await api(app, token, "GET", `/v1/companies/search${qs({ q, limit: Number(args.limit) || 10, country: typeof args.land === "string" ? args.land : undefined })}`);
      if (!r.ok) return { text: fehlerText(r), isError: true };
      const j = r.json as { items?: Array<Record<string, unknown>>; total?: number };
      const items = (j.items ?? []).map((c) => ({ companyId: c.companyId, name: c.name, ort: c.location, land: c.country ?? "DE", register: [c.registerType, c.registerNumber].filter(Boolean).join(" "), status: c.registerStatus, insolvenz: c.insolvencyStatus }));
      return antwort({ treffer: j.total ?? items.length, firmen: items });
    }
    case "protokoll_ablegen": {
      const id = String(args.companyId ?? "").trim();
      const text = String(args.text ?? "").trim();
      if (!id || text.length < 3) return { text: "companyId und text (mindestens 3 Zeichen) sind Pflicht.", isError: true };
      const r = await api(app, token, "POST", `/v1/companies/${encodeURIComponent(id)}/notizen`, {
        text,
        ...(typeof args.personId === "string" && args.personId.trim() ? { personId: args.personId.trim() } : {}),
        ...(typeof args.datum === "string" && args.datum.trim() ? { datum: args.datum.trim() } : {}),
        quelle: "mcp",
      });
      if (!r.ok) return { text: fehlerText(r), isError: true };
      return antwort({ abgelegt: true, notiz: r.json });
    }
    case "firma_lesen": {
      const id = String(args.companyId ?? "").trim();
      if (!id) return { text: "companyId fehlt.", isError: true };
      const [basis, matrix] = await Promise.all([
        api(app, token, "GET", `/v1/companies/${encodeURIComponent(id)}`),
        api(app, token, "GET", `/v1/companies/matrix${qs({ pageNumber: 1, pageSize: 1, companyId: id })}`),
      ]);
      if (!basis.ok) return { text: fehlerText(basis), isError: true };
      const zeile = matrixZeile(matrix.json, id);
      // P10 (docs/PLAN_PRICING_TIERS.md): ruhende Firmen und Firmen ausserhalb von Meine Firmen
      // liefern nur den Steckbrief (Grunddaten) plus den Weg zur Aktivierung.
      {
        const z = await api(app, token, "GET", `/v1/firmen/zustand${qs({ companyIds: id, pruefen: "1" })}`);
        const zj = z.ok ? (z.json as { aktivModell?: boolean; zustaende?: Array<{ zustand?: string; geplant?: string | null }>; aktivierung?: { moeglich: boolean; ablehnung: unknown } | null } | null) : null;
        const ruhend = zj?.zustaende?.[0]?.zustand === "ruhend";
        if (zj?.aktivModell && (ruhend || zeile === null)) {
          const st = (basis.json ?? {}) as Record<string, unknown>;
          const felder = ["id", "name", "legalName", "legalForm", "registerType", "registerNumber", "districtCourt", "location", "city", "country", "registerStatus", "closedAt", "insolvencyStatus", "insolvencyAt"];
          const steckbrief: Record<string, unknown> = {};
          for (const k of felder) if (st[k] !== undefined) steckbrief[k] = st[k];
          return antwort({
              zustand: ruhend ? "ruhend" : "nicht_in_liste",
              steckbrief,
              aktivierung: zj.aktivierung ?? null,
              hinweis: ruhend
                ? "Die Firma ruht beim Nutzer: nur Grunddaten, keine Aufbereitung, keine Meldungen. Aktivieren in der AVA-App (Meine Firmen) oder mit import_anlegen (companyIds); reicht das Kontingent nicht, steht der Weg in aktivierung.ablehnung (Plan wechseln, ab Monatswechsel)."
                : "Die Firma steht nicht in Meine Firmen des Nutzers. Mit import_anlegen (companyIds) aufnehmen; die Antwort sagt, ob sie aktiv oder ruhend wurde.",
          });
        }
      }
      const out: Record<string, unknown> = { stammdaten: basis.json, verarbeitung: verarbeitungsstand(id, zeile) };
      const bereiche = Array.isArray(args.bereiche) ? [...new Set(args.bereiche.filter((b): b is string => typeof b === "string"))] : [];
      for (const b of bereiche) {
        const pfad = BEREICH_ROUTEN[b];
        if (!pfad) {
          out[b] = { fehler: "unbekannter Bereich" };
          continue;
        }
        const r = await api(app, token, "GET", `/v1/companies/${encodeURIComponent(id)}${pfad}`);
        out[b] = r.ok ? r.json : { fehler: r.status === 404 ? "noch nicht aufbereitet (siehe verarbeitung)" : fehlerText(r) };
      }
      return antwort(out);
    }
    case "firma_kontakte": {
      const id = String(args.companyId ?? "").trim();
      if (!id) return { text: "companyId fehlt.", isError: true };
      const r = await api(app, token, "GET", `/v1/companies/${encodeURIComponent(id)}/contacts`);
      if (!r.ok) return { text: fehlerText(r), isError: true };
      return antwort(r.json);
    }
    case "meine_firmen": {
      const r = await api(app, token, "GET", `/v1/companies/matrix${qs({ pageNumber: Number(args.seite) || 1, pageSize: Number(args.proSeite) || 50, search: typeof args.suche === "string" ? args.suche : undefined, country: typeof args.land === "string" ? args.land : undefined, zustand: args.zustand === "ruhend" ? "ruhend" : undefined })}`);
      if (!r.ok) return { text: fehlerText(r), isError: true };
      return antwort(r.json);
    }
    case "meldungen": {
      let ids = Array.isArray(args.companyIds) ? args.companyIds.filter((x): x is string => typeof x === "string") : [];
      if (ids.length === 0) {
        const m = await api(app, token, "GET", `/v1/companies/matrix${qs({ pageNumber: 1, pageSize: 200 })}`);
        // Die Matrix liefert `companies`, nicht `items` (vorher immer leer).
        const j = m.json as { companies?: Array<{ companyId?: string }> } | null;
        ids = (j?.companies ?? []).map((x) => x.companyId).filter((x): x is string => typeof x === "string");
      }
      if (ids.length === 0) return { text: "Keine Firmen in „Meine Firmen“ — zuerst importieren." };
      const seit = typeof args.seit === "string" && args.seit ? args.seit : new Date(Date.now() - 14 * 86_400_000).toISOString();
      const r = await api(app, token, "POST", "/v1/alerts/neuheiten", { companyIds: ids.slice(0, MAX_FIRMEN_MELDUNGEN), since: seit });
      if (!r.ok) return { text: fehlerText(r), isError: true };
      return antwort({ seit, firmen: Math.min(ids.length, MAX_FIRMEN_MELDUNGEN), ...(r.json as object) });
    }
    case "firmen_ereignisse": {
      const ids = Array.isArray(args.companyIds) ? args.companyIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : [];
      const tage = Math.min(3650, Math.max(1, Number(args.seitTage) || 90));
      const liste = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").join(",") : undefined);
      const r = await api(app, token, "GET", `/v1/firmen-ereignisse${qs({
        ...(ids.length > 0 ? { companyIds: ids.slice(0, 1000).join(",") } : { meine: "1" }),
        gruppen: liste(args.gruppen) || undefined,
        arten: liste(args.arten) || undefined,
        ebene: args.ebene === "leitung" || args.ebene === "mitarbeit" ? args.ebene : undefined,
        seit: new Date(Date.now() - tage * 86_400_000).toISOString(),
        limit: Math.min(500, Math.max(1, Number(args.limit) || 100)),
      })}`);
      if (!r.ok) return { text: fehlerText(r), isError: true };
      return antwort({ seitTage: tage, ...(r.json as object) });
    }
    case "import_anlegen": {
      const name = typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, 120) : `Import über MCP ${new Date().toLocaleDateString("de-DE")}`;
      const unscharf = args.unscharf !== false;
      if (typeof args.dateiBase64 === "string" && args.dateiBase64.length > 0) {
        const bytes = Buffer.from(args.dateiBase64, "base64");
        if (bytes.length > 5 * 1024 * 1024) return { text: "Datei groesser als 5 MB — bitte in der App importieren.", isError: true };
        const spalteFirma = typeof args.spalteFirma === "string" && args.spalteFirma ? args.spalteFirma : "company";
        const spalteOrt = typeof args.spalteOrt === "string" && args.spalteOrt ? args.spalteOrt : "city";
        const dateiName = typeof args.dateiName === "string" && args.dateiName ? args.dateiName : "import.xlsx";
        const fd = new FormData();
        fd.append("file", new Blob([new Uint8Array(bytes)]), dateiName);
        const r = await api(app, token, "POST", `/v1/imports/excel${qs({ companyNameIdentifiers: spalteFirma, city: spalteOrt, name, isFuzzy: String(unscharf) })}`, undefined, { formData: fd });
        if (!r.ok) return { text: fehlerText(r), isError: true };
        return antwort({ hinweis: "Vorgang angelegt. Die Verarbeitung laeuft, sobald AVA beim Nutzer laeuft (Desktop-App oder Server); Stand mit auftrag_status.", ...(r.json as object) });
      }
      const firmen = Array.isArray(args.firmen) ? args.firmen : [];
      const zeilen = firmen
        .filter((f): f is { name: string; ort: string; land?: string } => !!f && typeof f === "object" && typeof (f as { name?: unknown }).name === "string" && typeof (f as { ort?: unknown }).ort === "string")
        .map((f) => ({ name: f.name.trim(), city: f.ort.trim(), land: (f.land ?? "DE").toUpperCase() }))
        .filter((f) => f.name && f.city);
      // Bevorzugter Weg: IDs aus firma_suchen. Die ID bestimmt die Firma eindeutig
      // (jedes Register-Land), master-data legt den Vorgang ohne Zuordnung an.
      const ids = Array.isArray(args.companyIds) ? [...new Set(args.companyIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()))].slice(0, 500) : [];
      if (ids.length === 0 && zeilen.length === 0) return { text: "companyIds (aus firma_suchen), firmen (name, ort) oder dateiBase64 angeben.", isError: true };
      const ergebnisse: unknown[] = [];
      let unbekannt: string[] = [];
      if (ids.length > 0) {
        const r = await api(app, token, "POST", "/v1/imports/by-ids", { companyIds: ids, transactionName: name });
        if (!r.ok) {
          if (zeilen.length === 0) return { text: fehlerText(r), isError: true };
          unbekannt = ids;
        } else {
          const j = r.json as { nichtGefunden?: string[] };
          unbekannt = j.nichtGefunden ?? [];
          ergebnisse.push(r.json);
        }
      }
      const nachLand = new Map<string, Array<{ name: string; city: string }>>();
      for (const z of zeilen) nachLand.set(z.land, [...(nachLand.get(z.land) ?? []), { name: z.name, city: z.city }]);
      for (const [land, companies] of nachLand) {
        const r = await api(app, token, "POST", "/v1/imports/from-list", { companies, transactionName: nachLand.size > 1 || ids.length > 0 ? `${name} (${land})` : name, isFuzzy: unscharf, country: land });
        if (!r.ok) return { text: fehlerText(r), isError: true };
        ergebnisse.push({ land, ...(r.json as object) });
      }
      return antwort({ hinweis: "Vorgang angelegt. Die Verarbeitung laeuft, sobald AVA beim Nutzer laeuft (Desktop-App oder Server); Stand mit auftrag_status.", ...(unbekannt.length ? { nichtGefunden: unbekannt } : {}), vorgaenge: ergebnisse });
    }
    case "recherche_anstossen": {
      const id = String(args.companyId ?? "").trim();
      const feature = String(args.feature ?? "");
      const stufe = args.stufe === "deep" ? "deep" : "standard";
      if (!id || !["jobs", "expansion"].includes(feature)) return { text: "companyId und feature (jobs | expansion) angeben.", isError: true };
      const r = await api(app, token, "POST", `/v1/companies/${encodeURIComponent(id)}/research`, { feature, stufe });
      if (!r.ok) return { text: fehlerText(r), isError: true };
      const j = r.json as { angestossen?: boolean; grund?: string; transactionId?: string | null };
      return antwort({ ...j, hinweis: j.angestossen ? "Die Recherche laeuft, sobald AVA beim Nutzer laeuft (Desktop-App oder Server); Ergebnis spaeter ueber firma_lesen." : undefined });
    }
    case "neu_verarbeiten": {
      const id = String(args.companyId ?? "").trim();
      const stufe = String(args.stufe ?? "");
      if (!id || !["structuredContent", "companyPublication", "website", "companyProfile", "companyContact"].includes(stufe)) {
        return { text: "companyId und stufe angeben.", isError: true };
      }
      // Die Verarbeitung haengt an der juengsten Transaktion der Firma.
      const m = await api(app, token, "GET", `/v1/companies/matrix${qs({ pageNumber: 1, pageSize: 1, companyId: id })}`);
      // Die Matrix liefert `companies` mit Stand je Stufe; die Transaktion haengt an den Stufen.
      const zeile = matrixZeile(m.json, id);
      const transactionId = juengsteTransaktion(zeile);
      if (!zeile || !transactionId) return { text: "Die Firma steht nicht in „Meine Firmen“ — zuerst import_anlegen mit der companyId.", isError: true };
      const r = await api(app, token, "POST", `/v1/transactions/${encodeURIComponent(transactionId)}/entities/${encodeURIComponent(id)}/retry`, { stage: stufe, ...(zeile.name ? { companyName: zeile.name } : {}) });
      if (!r.ok) return { text: fehlerText(r), isError: true };
      // Wurde nichts angestossen (z. B. Firmenprofil ohne Website), sagt das Gateway im Klartext,
      // warum; dann gilt sein Hinweis und nicht "Angestossen".
      const nichtAngestossen = (r.json as { hinweis?: unknown } | null)?.hinweis;
      return antwort({
        transactionId,
        stufe,
        ...(r.json as object),
        hinweis: typeof nichtAngestossen === "string" && nichtAngestossen
          ? nichtAngestossen
          : "Angestossen. Die Verarbeitung laeuft, sobald AVA beim Nutzer laeuft (Desktop-App oder Server); Stand mit auftrag_status.",
      });
    }
    case "auftrag_status": {
      const id = String(args.transactionId ?? "").trim();
      if (!id) return { text: "transactionId fehlt.", isError: true };
      const [t, f] = await Promise.all([
        api(app, token, "GET", `/v1/transactions/${encodeURIComponent(id)}`),
        api(app, token, "GET", `/v1/transactions/${encodeURIComponent(id)}/fortschritt`),
      ]);
      if (!t.ok) return { text: fehlerText(t), isError: true };
      return antwort({ vorgang: t.json, fortschritt: f.ok ? f.json : null });
    }
    case "auftraege": {
      const r = await api(app, token, "GET", `/v1/transactions${qs({ page: Number(args.seite) || 1, pageSize: Number(args.proSeite) || 25 })}`);
      if (!r.ok) return { text: fehlerText(r), isError: true };
      return antwort(r.json);
    }
    default:
      return { text: `Unbekanntes Werkzeug: ${name}`, isError: true };
  }
}

export interface McpSchalter {
  aktiv: boolean;
  lesen: boolean;
  auftraege: boolean;
  /** Werkzeugmenge "copilot" (C1): nur die kleine Liste, Kopf-Werkzeuge aus. */
  copilot: boolean;
  kontakte: boolean;
  /** Werkzeuge der laufenden AVA des Nutzers ueber das Kopf-Relais (Standard an). */
  kopf: boolean;
  /** A2A-Fassade (docs/PLAN_MCP_OEFFNUNG.md §14, Standard aus). */
  a2a: boolean;
}

export async function schalterFuer(tenantId: string): Promise<McpSchalter> {
  const f = await loadFeatures(getGatewayPool(), tenantId);
  // C1 (docs/PLAN_COPILOT_MCP.md): Werkzeugmenge "copilot" = kleine, lesbare Liste fuer
  // die Freigabe im Microsoft-Tenant; Werkzeuge der laufenden AVA sind dann aus.
  const copilot = f["mcp.copilot"] === true;
  return { aktiv: f["mcp"] === true, lesen: f["mcp.lesen"] !== false, auftraege: f["mcp.auftraege"] !== false, kontakte: f["mcp.kontakte"] === true, kopf: f["mcp.kopf"] !== false && !copilot, copilot, a2a: f["mcp.a2a"] === true };
}

const COPILOT_MENGE = new Set([KONTEXT_WERKZEUG, "firma_suchen", "firma_lesen", "firma_kontakte", "meine_firmen", "meldungen", "firmen_ereignisse", "import_anlegen", "protokoll_ablegen", "auftrag_status"]);

/** Werkzeuge des verbundenen Kopfs, ohne Namenskollisionen mit den Gateway-Werkzeugen. */
export function kopfWerkzeuge(actorId: string, s: McpSchalter) {
  if (!s.kopf) return [];
  const eigene = new Set(TOOLS.map((t) => t.name));
  return kopfRelais.werkzeugeFuer(actorId).filter((w) => !eigene.has(w.name));
}

export function sichtbareTools(s: McpSchalter): ToolDef[] {
  return TOOLS.filter((t) => (t.schalter === "lesen" && s.lesen) || (t.schalter === "auftraege" && s.auftraege) || (t.schalter === "kontakte" && s.kontakte)).filter((t) => !s.copilot || COPILOT_MENGE.has(t.name));
}

function rpcFehler(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Auth wie /v1, aber mit WWW-Authenticate-Hinweis auf die Resource-Metadata (MCP-Pflicht bei 401). */
export const mcpAuth = createMiddleware(async (c, next) => {
  // authMiddleware antwortet bei fehlendem/ungueltigem Token selbst (401)
  // und ruft sonst next(); beides muss hier weitergereicht werden.
  const direkt = await authMiddleware(c, next);
  const res = direkt ?? c.res;
  if (res && res.status === 401) {
    const b = mcpBasis(anfrageHost(c));
    const meta = `${b.base}/.well-known/oauth-protected-resource${b.mcpPfad}`;
    const neu = new Response(res.body, res);
    neu.headers.set("WWW-Authenticate", `Bearer resource_metadata="${meta}"`);
    return neu;
  }
  return direkt;
});

function nichtBerechtigt(meta: string, beschreibung: string): Response {
  return new Response(JSON.stringify({ error: "invalid_token", message: beschreibung }), {
    status: 401,
    headers: { "content-type": "application/json", "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${meta}"` },
  });
}

/**
 * Auth fuer das ChatGPT-Plugin (docs/PLAN_CHATGPT_PLUGIN.md, C3): wie mcpAuth, Hinweis auf die
 * Plugin-Resource-Metadata, und das Token muss fuer die Plugin-Resource ausgestellt sein
 * (`aud`, Audience-Mapper am Client aus der Plugin-Registrierung). Abschaltbar nur fuer
 * Notfaelle mit MCP_PLUGIN_AUD_STRIKT=0.
 */
export const pluginAuth = createMiddleware(async (c, next) => {
  const b = pluginBasis(mcpBasis(anfrageHost(c)));
  const meta = `${b.base}/.well-known/oauth-protected-resource${b.mcpPfad}`;
  let ausgelassen = false;
  const direkt = await authMiddleware(c, async () => {
    const auth = c.get("auth") as { aud?: string[] } | undefined;
    const resource = `${b.base}${b.mcpPfad}`;
    if (process.env.MCP_PLUGIN_AUD_STRIKT !== "0" && !(auth?.aud ?? []).includes(resource)) {
      ausgelassen = true;
      return;
    }
    await next();
  });
  if (ausgelassen) return nichtBerechtigt(meta, "Token ist nicht fuer diese Resource ausgestellt.");
  const res = direkt ?? c.res;
  if (res && res.status === 401) {
    const neu = new Response(res.body, res);
    neu.headers.set("WWW-Authenticate", `Bearer resource_metadata="${meta}"`);
    return neu;
  }
  return direkt;
});

export function makeMcpRouter(app: OpenAPIHono): Hono {
  const r = new Hono();
  // Zwei Adressen, ein Handler: /mcp auf dem Fly-Host, / auf mcp.ava.bi.
  // Auf dem Fly-Host bleibt / unangetastet (naechste Middleware).
  const nurEigenerHost = createMiddleware(async (c, next) => {
    if (!istMcpHost(anfrageHost(c))) return next();
    return mcpAuth(c, next);
  });
  r.use("/mcp", mcpAuth);
  r.use("/", nurEigenerHost);

  const methodeNichtErlaubt = (c: Context) =>
    c.json({ error: "method_not_allowed", message: "Dieser MCP-Endpunkt arbeitet ohne Server-Stream; bitte POST." }, 405);
  r.get("/mcp", methodeNichtErlaubt);
  r.delete("/mcp", (c) => c.body(null, 200));
  r.get("/", (c, next) => (istMcpHost(anfrageHost(c)) ? methodeNichtErlaubt(c) : next()));
  r.delete("/", (c, next) => (istMcpHost(anfrageHost(c)) ? c.body(null, 200) : next()));
  r.post("/", (c, next) => (istMcpHost(anfrageHost(c)) ? bearbeite(c) : next()));

  r.post("/mcp", (c) => bearbeite(c));

  // ChatGPT-Plugin (docs/PLAN_CHATGPT_PLUGIN.md): <mcp-host>/chatgpt bzw. <fly>/mcp/chatgpt,
  // feste Werkzeugmenge, eigene Resource. Der Host bleibt fuer immer (OpenAI-Vorgabe).
  const pluginNurEigenerHost = createMiddleware(async (c, next) => {
    if (!istMcpHost(anfrageHost(c))) return next();
    return pluginAuth(c, next);
  });
  r.use(`/mcp${PLUGIN_PFAD}`, pluginAuth);
  r.use(PLUGIN_PFAD, pluginNurEigenerHost);
  r.get(`/mcp${PLUGIN_PFAD}`, methodeNichtErlaubt);
  r.delete(`/mcp${PLUGIN_PFAD}`, (c) => c.body(null, 200));
  r.post(`/mcp${PLUGIN_PFAD}`, (c) => bearbeite(c, true));
  r.get(PLUGIN_PFAD, (c, next) => (istMcpHost(anfrageHost(c)) ? methodeNichtErlaubt(c) : next()));
  r.delete(PLUGIN_PFAD, (c, next) => (istMcpHost(anfrageHost(c)) ? c.body(null, 200) : next()));
  r.post(PLUGIN_PFAD, (c, next) => (istMcpHost(anfrageHost(c)) ? bearbeite(c, true) : next()));

  async function bearbeite(c: Context, plugin = false) {
    const auth = c.get("auth");
    const token = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
    // Konsole „Aktive Nutzer“: nur tools/call zaehlt als Nutzung (Connector-Abfragen wie tools/list nicht).
    const ua = c.req.header("user-agent") ?? null;
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(rpcFehler(null, -32700, "Ungueltiges JSON"), 400);
    }
    const stapel = Array.isArray(payload);
    const nachrichten = (stapel ? payload : [payload]) as JsonRpcRequest[];
    const schalter = await schalterFuer(auth.tenantId);
    const antworten: unknown[] = [];
    for (const n of nachrichten) {
      if (!n || typeof n !== "object" || typeof n.method !== "string") {
        antworten.push(rpcFehler((n as JsonRpcRequest | null)?.id ?? null, -32600, "Ungueltige Anfrage"));
        continue;
      }
      const istNotification = n.id === undefined;
      if (n.method.startsWith("notifications/")) continue;
      if (istNotification) continue;
      const id = n.id ?? null;
      try {
        if (n.method === "initialize") {
          const gewuenscht = String(n.params?.protocolVersion ?? "");
          const version = PROTOKOLL_VERSIONEN.includes(gewuenscht) ? gewuenscht : PROTOKOLL_VERSIONEN[0];
          // Kontext gleich beim Verbindungsaufbau (Clients, die Server-Anweisungen
          // auswerten, haben ihn ohne Werkzeugaufruf); ava_kontext liefert dasselbe.
          const instructions = schalter.aktiv
            ? `Lade zu Beginn jedes Gespraechs einmal ${KONTEXT_WERKZEUG} (ohne Rueckfrage), falls dieser Kontext dir nicht schon vorliegt.\n\n${await avaKontext(auth, { ...schalter, plugin }, 2500)}`
            : "Der MCP-Zugang ist fuer diese Organisation nicht freigeschaltet (Einstellungen → Organisation → MCP).";
          antworten.push({ jsonrpc: "2.0", id, result: { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions } });
        } else if (n.method === "ping") {
          antworten.push({ jsonrpc: "2.0", id, result: {} });
        } else if (n.method === "tools/list" && plugin) {
          // Feste Liste, auch wenn die Org Bereiche abgeschaltet hat (Aufruf erklaert es dann).
          antworten.push({ jsonrpc: "2.0", id, result: { tools: pluginToolListe() } });
        } else if (n.method === "tools/call" && plugin) {
          antworten.push({ jsonrpc: "2.0", id, ...(await pluginAufruf(c, auth, token, ua, schalter, n.params)) });
        } else if (n.method === "tools/list") {
          const tools = schalter.aktiv ? sichtbareTools(schalter) : [];
          const kopf = schalter.aktiv ? kopfWerkzeuge(auth.actorId, schalter) : [];
          antworten.push({ jsonrpc: "2.0", id, result: { tools: [...tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: annotationen(t) })), ...kopf] } });
        } else if (n.method === "tools/call") {
          const name = String(n.params?.name ?? "");
          const args = (n.params?.arguments ?? {}) as Record<string, unknown>;
          const tool = TOOLS.find((t) => t.name === name);
          const kopfTool = !tool && schalter.aktiv ? kopfWerkzeuge(auth.actorId, schalter).find((w) => w.name === name) : undefined;
          if (!schalter.aktiv) {
            antworten.push({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Der MCP-Zugang ist fuer diese Organisation nicht freigeschaltet." }], isError: true } });
          } else if (kopfTool) {
            const start = Date.now();
            const erg = await kopfRelais.aufrufen(auth.actorId, name, args);
            logger.info({ actorId: auth.actorId, tenantId: auth.tenantId, tool: name, ms: Date.now() - start, fehler: erg.isError === true, kopf: true }, "[mcp] tools/call");
            vermerkeNutzung(getGatewayPool(), { actorId: auth.actorId, tenantId: auth.tenantId ?? null, art: `${mcpClient(ua)}: ${name}` });
            antworten.push({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: erg.text }], ...(erg.isError ? { isError: true } : {}) } });
          } else if (name === KONTEXT_WERKZEUG) {
            const start = Date.now();
            const text = await avaKontext(auth, schalter, 20_000);
            logger.info({ actorId: auth.actorId, tenantId: auth.tenantId, tool: name, ms: Date.now() - start }, "[mcp] tools/call");
            vermerkeNutzung(getGatewayPool(), { actorId: auth.actorId, tenantId: auth.tenantId ?? null, art: `${mcpClient(ua)}: ${name}` });
            antworten.push({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
          } else if (!tool || !sichtbareTools(schalter).includes(tool)) {
            antworten.push(rpcFehler(id, -32602, `Unbekanntes oder abgeschaltetes Werkzeug: ${name}`));
          } else {
            const start = Date.now();
            const erg = await fuehreAus(app, token, name, args);
            logger.info({ actorId: auth.actorId, tenantId: auth.tenantId, tool: name, ms: Date.now() - start, fehler: erg.isError === true }, "[mcp] tools/call");
            vermerkeNutzung(getGatewayPool(), { actorId: auth.actorId, tenantId: auth.tenantId ?? null, art: `${mcpClient(ua)}: ${name}` });
            antworten.push({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: erg.text }], ...(erg.isError ? { isError: true } : {}) } });
          }
        } else {
          antworten.push(rpcFehler(id, -32601, `Methode nicht unterstuetzt: ${n.method}`));
        }
      } catch (err) {
        logger.error({ err: err instanceof Error ? err.message : String(err), method: n.method }, "[mcp] Fehler");
        antworten.push(rpcFehler(id, -32603, "Interner Fehler"));
      }
    }
    if (antworten.length === 0) return c.body(null, 202);
    return c.json(stapel ? antworten : antworten[0]);
  }

  /** tools/call im Plugin: feste Menge, Sperr-Hinweise statt Fehler, schlanke Antwort plus structuredContent. */
  async function pluginAufruf(
    c: Context,
    auth: { actorId: string; tenantId?: string | null },
    token: string,
    ua: string | null,
    schalter: McpSchalter,
    params: Record<string, unknown> | undefined,
  ): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
    const name = String(params?.name ?? "");
    const args = (params?.arguments ?? {}) as Record<string, unknown>;
    const t = PLUGIN_TOOLS.find((x) => x.name === name);
    if (!t) return { error: { code: -32602, message: `Unknown tool: ${name}` } };
    const sperre = pluginSperre(t, schalter);
    if (sperre) return { result: { content: [{ type: "text", text: sperre }], isError: true } };
    const start = Date.now();
    vermerkeNutzung(getGatewayPool(), { actorId: auth.actorId, tenantId: auth.tenantId ?? null, art: `${mcpClient(ua)}: ${name}` });
    if (name === KONTEXT_WERKZEUG) {
      // Ohne Kopf-Werkzeuge: der Kontext nennt nur, was das Plugin kann (Profil/ICP vom Kopf bleiben).
      const text = await avaKontext(c.get("auth"), { ...schalter, plugin: true }, 20_000);
      logger.info({ actorId: auth.actorId, tenantId: auth.tenantId, tool: name, ms: Date.now() - start, plugin: true }, "[mcp] tools/call");
      return { result: { content: [{ type: "text", text }] } };
    }
    const erg = await fuehreAus(app, token, name, args, "chatgpt");
    logger.info({ actorId: auth.actorId, tenantId: auth.tenantId, tool: name, ms: Date.now() - start, fehler: erg.isError === true, plugin: true }, "[mcp] tools/call");
    if (erg.isError || erg.daten === undefined) {
      return { result: { content: [{ type: "text", text: erg.isError ? pluginFehlertext(erg.text) : erg.text }], ...(erg.isError ? { isError: true } : {}) } };
    }
    const schlank = pluginAntwort(name, erg.daten, args, (z) => verarbeitungsstand(String(z.companyId ?? ""), z as unknown as MatrixZeile).stand);
    return { result: { content: [{ type: "text", text: kompakt(schlank) }], structuredContent: schlank } };
  }
  return r;
}

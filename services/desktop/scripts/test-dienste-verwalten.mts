// Verbundene Dienste im Chat verwalten: Liste, Umbenennen, Entfernen, gleichnamige Dienste,
// Rueckkanal einrichten und pruefen. Lokale Testserver auf 127.0.0.1 statt echter Dienste;
// kein Aufruf geht ins Internet.
//   ../../node_modules/.bin/tsx scripts/test-dienste-verwalten.mts
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-dienste-"));
process.env.AVA_SECRETS_KEY = randomBytes(32).toString("hex");

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { UiBridge, LOESCHEN_OHNE_RUECKFRAGE } = await load("../src/main/agent/ui-bridge.ts");
const { dauerErlaubnis } = await load("../src/main/agent/dauer-erlaubnis.ts");
const { ToolRegistry } = await load("../src/main/agent/tool-registry.ts");
const { GatewayClient } = await load("../src/main/agent/gateway-client.ts");
const { McpDienste } = await load("../src/main/mcp-client/index.ts");
const rk = await load("../src/main/mcp-client/rueckkanal.ts");
const { buildDiensteVerwaltenTools, adresseOhneZugang, findeDienst } = await load("../src/main/agent/tools/dienste-verwalten.ts");
const { buildZugangTools } = await load("../src/main/agent/tools/zugang.ts");
const { buildDiensteTools } = await load("../src/main/agent/tools/dienste.ts");
const { matchesFilter } = await load("../src/main/workflows/index.ts");
const waechter = await load("../src/main/dienst-ereignisse-waechter.ts");
const vorlagen = await load("../src/shared/dienst-vorlagen.ts");
const katalog = await load("../src/main/workflows/catalog.ts");
const politik = await load("../src/main/org-policy.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const fehlerVon = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };
const lies = (req: IncomingMessage): Promise<string> => new Promise((res) => { const t: Buffer[] = []; req.on("data", (c) => t.push(c)); req.on("end", () => res(Buffer.concat(t).toString("utf8"))); });
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const starte = (s: Server): Promise<number> => new Promise((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

// ---- Testserver: das Gateway ---------------------------------------------------------
const TOKEN = "Geheim" + randomBytes(18).toString("base64url");
const gw = { empfaenger: [] as Array<{ id: string; token: string; dienst: string; anzahl: number; zuletztAt: string | null }>, ereignisse: [] as Array<Record<string, any>>, schluckt: false };
let gwPort = 0;
const adresse = (token: string) => `http://127.0.0.1:${gwPort}/v1/webhooks/ereignis/${token}`;
const zeige = (e: (typeof gw.empfaenger)[number]) => ({ id: e.id, dienst: e.dienst, url: adresse(e.token), createdAt: "2027-01-01T00:00:00Z", zuletztAt: e.zuletztAt, anzahl: e.anzahl });
const gatewayServer = createServer(async (req, res) => {
  const roh = await lies(req);
  const u = new URL(req.url ?? "/", "http://x");
  const m = /^\/v1\/webhooks\/ereignis\/(.+)$/.exec(u.pathname);
  if (m) {
    const e = gw.empfaenger.find((x) => x.token === m[1]);
    if (!e) return json(res, 404, { error: "unknown_token" });
    if (gw.schluckt) return json(res, 200, { ok: true });
    const n = JSON.parse(roh);
    gw.ereignisse.unshift({ id: `de_${gw.ereignisse.length + 1}`, dienst: e.dienst, typ: n.type ?? null, nutzlast: n, empfangenAt: new Date().toISOString(), gelesenAt: null });
    e.anzahl++;
    e.zuletztAt = new Date().toISOString();
    return json(res, 200, { ok: true });
  }
  if (u.pathname === "/v1/dienste/webhooks" && req.method === "GET") return json(res, 200, { empfaenger: gw.empfaenger.map(zeige) });
  if (u.pathname === "/v1/dienste/webhooks" && req.method === "POST") {
    const { dienst } = JSON.parse(roh);
    let e = gw.empfaenger.find((x) => x.dienst === dienst);
    if (!e) gw.empfaenger.push((e = { id: `we_${dienst}`, token: `${TOKEN}_${dienst}`, dienst, anzahl: 0, zuletztAt: null }));
    return json(res, 200, zeige(e));
  }
  if (u.pathname === "/v1/dienste/ereignisse" && req.method === "GET") return json(res, 200, { ereignisse: gw.ereignisse.filter((e) => (!u.searchParams.get("dienst") || e.dienst === u.searchParams.get("dienst")) && (u.searchParams.get("ungelesen") !== "1" || !e.gelesenAt)) });
  if (u.pathname === "/v1/dienste/ereignisse/gelesen") {
    const { ids } = JSON.parse(roh);
    for (const e of gw.ereignisse) if (ids.includes(e.id)) e.gelesenAt = new Date().toISOString();
    return json(res, 200, { markiert: ids.length });
  }
  return json(res, 404, { message: "not found" });
});
gwPort = await starte(gatewayServer);
const gateway = new GatewayClient({ baseUrl: `http://127.0.0.1:${gwPort}`, getAccessToken: async () => "test-zugang" });

// ---- Testserver: Werkzeugdienste (MCP) -----------------------------------------------
interface Hook { id: string; url: string; [k: string]: unknown }
interface TestDienst { werkzeuge: Array<Record<string, unknown>>; hooks: Hook[]; aufrufe: Array<{ name: string; args: any }>; modus: { anlegen?: "fehler"; test?: "abgelehnt" | "stumm"; loeschen?: "fehler" } }
const ereignis = (n: string) => ({ type: n, data: { lead: { full_name: "Erika Mustermann" } } });
const senden = (url: string, n: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ereignis(n)) });

function dienst(werkzeuge: TestDienst["werkzeuge"]): TestDienst & { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> } {
  const d: TestDienst = { werkzeuge, hooks: [], aufrufe: [], modus: {} };
  const rufe = async (name: string, args: any): Promise<unknown> => {
    d.aufrufe.push({ name, args });
    if (/list/i.test(name)) return { items: d.hooks, totalItems: d.hooks.length };
    if (/test/i.test(name)) {
      const h = d.hooks.find((x) => x.id === args.id);
      if (!h) throw new Error("NOT_FOUND");
      if (d.modus.test === "abgelehnt") return { success: false, statusCode: 500, errorMessage: `POST ${h.url} failed` };
      if (d.modus.test !== "stumm") await senden(h.url, ((h["events"] as string[] | undefined) ?? ["ping"])[0]!);
      return { success: true, statusCode: 200 };
    }
    if (/delete/i.test(name)) {
      if (d.modus.loeschen === "fehler") throw new Error(`cannot delete ${d.hooks[0]?.url}`);
      d.hooks = d.hooks.filter((x) => x.id !== args.id);
      return { done: true };
    }
    if (/update/i.test(name)) return { ok: true };
    if (/create|register/i.test(name)) {
      const innen = args.webhook ?? args;
      const url = innen.url ?? innen.endpoint;
      if (d.modus.anlegen === "fehler") throw new Error(`Webhooks need the Premium plan. Received: ${JSON.stringify({ url })}`);
      const h = { ...innen, url, id: `wh_${d.hooks.length + 1}` };
      d.hooks.push(h);
      return { item: { id: h.id, name: innen.name } };
    }
    return { ok: true };
  };
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const roh = await lies(req);
    const server = new McpServer({ name: "test", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: d.werkzeuge as any }));
    server.setRequestHandler(CallToolRequestSchema, async (r) => {
      try {
        const a = await rufe(r.params.name, r.params.arguments ?? {});
        return { content: [{ type: "text", text: JSON.stringify(a) }] };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: (e as Error).message }] };
      }
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, roh ? JSON.parse(roh) : undefined);
  };
  return Object.assign(d, { handler });
}
const s = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required });
const T = { type: "string" };
const WEBHOOK = [
  { name: "compleadly_webhook_create", description: "Create a webhook.", inputSchema: s({ name: T, url: T, events: { type: "array", items: T }, isActive: { type: "boolean" } }, ["name", "url", "events"]), annotations: { readOnlyHint: false } },
  { name: "compleadly_webhook_list", description: "List webhooks.", inputSchema: s({ limit: { type: "integer", maximum: 50 } }), annotations: { readOnlyHint: true } },
  { name: "compleadly_webhook_execution_list", description: "List deliveries.", inputSchema: s({ id: T }, ["id"]), annotations: { readOnlyHint: true } },
  { name: "compleadly_webhook_test", description: "Send a test.", inputSchema: s({ id: T }, ["id"]), annotations: { readOnlyHint: false } },
  { name: "compleadly_webhook_update", description: "Update.", inputSchema: s({ id: T, url: T }, ["id"]), annotations: { readOnlyHint: false } },
  { name: "compleadly_webhook_delete", description: "Delete.", inputSchema: s({ id: T }, ["id"]), annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "compleadly_lead_list", description: "List leads.", inputSchema: s({}), annotations: { readOnlyHint: true } },
];
const A = dienst(WEBHOOK);
const B = dienst(WEBHOOK);
// Anderer Aufbau: camelCase, Huelle um die Angaben, feste Ereignisliste, keine Liste, keine Probe.
const C = dienst([{ name: "registerWebhook", description: "Register a webhook endpoint.", inputSchema: s({ webhook: s({ endpoint: T, event_types: { type: "array", items: { type: "string", enum: ["deal.won", "deal.lost"] } }, label: T }, ["endpoint", "event_types"]) }, ["webhook"]) }]);
const D = dienst([{ name: "get_notes", description: "Notes.", inputSchema: s({}) }]);
const ports: number[] = [];
const server: Server[] = [gatewayServer];
for (const x of [A, B, C, D]) { const sv = createServer((q, r) => void x.handler(q, r)); server.push(sv); ports.push(await starte(sv)); }
const url = (i: number) => `http://127.0.0.1:${ports[i]}/user/mcp`;

// ---- AVA ---------------------------------------------------------------------------
const registry = new ToolRegistry();
const protokoll: string[] = [];
const dienste = new McpDienste({ registry, gateway, log: (m: string) => protokoll.push(m) });
const ablaeufe = [{ id: "w1", name: "LinkedIn-Ansprache", nodes: [{ parameters: { tool: "mcp_compleadly_compleadly_lead_list" } }] }, { id: "w2", name: "Anderes", nodes: [{ parameters: { tool: "company_get" } }] }];
const getWorkflows = () => ({ list: () => ablaeufe, get: (id: string) => ablaeufe.find((w) => w.id === id) ?? null }) as any;
for (const t of buildDiensteVerwaltenTools({ gateway, getDienste: () => dienste, getWorkflows, probe: { hoechstensMs: 400, abstandMs: 40 } })) registry.register(t);

for (const t of buildDiensteTools({ gateway, getDienste: () => dienste })) registry.register(t);

const gesehen: string[] = [];
const fragen = { n: 0, prompt: "", optionen: [] as string[], antwort: "ja" };
function bruecke(werkzeug: string, o: { stufe?: string; autonom?: boolean; trocken?: boolean } = {}) {
  const pending = new Map();
  const ui = new UiBridge(
    {
      pending,
      werkzeug,
      trockenlauf: o.trocken,
      emit: (f: any) => {
        if (f.kind !== "choice-request") return;
        fragen.n++;
        fragen.prompt = f.prompt;
        fragen.optionen = f.options.map((x: any) => x.value);
        gesehen.push(JSON.stringify(f));
        setTimeout(() => { const p = pending.get(f.choiceId); pending.delete(f.choiceId); p?.resolve(fragen.antwort); }, 0);
      },
    },
    "r1", "c1", o.autonom ?? false, null, o.stufe ?? "none",
  );
  return ui;
}
const rufe = async (name: string, args: unknown, o: { stufe?: string; autonom?: boolean; trocken?: boolean } = {}) => {
  const t = registry.get(name);
  const signal = new AbortController().signal;
  try {
    const r = await t.run(t.parseArgs(args), { signal, log: () => undefined, ui: bruecke(name, o), autonomousMode: o.autonom ?? false });
    gesehen.push(JSON.stringify(r), t.preview(r));
    return r;
  } catch (e) {
    gesehen.push(e instanceof Error ? e.message : String(e));
    throw e;
  }
};
const verbinde = (name: string, i: number, mehr: Record<string, unknown> = {}) => dienste.hinzufuegen({ name, url: url(i), art: "mcp", zugang: "zugangscode", zugangscode: "zugang-1234567", ...mehr });

// =====================================================================================
console.log("Funktionen erkennen");
const fa = rk.findeFunktionen(WEBHOOK);
check(fa.anlegen?.werkzeug.name === "compleadly_webhook_create" && fa.anlegen.adresse.join() === "url" && fa.auflisten?.name === "compleadly_webhook_list" && fa.testen?.name === "compleadly_webhook_test" && fa.loeschen?.name === "compleadly_webhook_delete", "Anlegen, Liste, Probe, Löschen; Zustellprotokolle bleiben außen vor");
const fc = rk.findeFunktionen(C.werkzeuge);
check(fc.anlegen?.adresse.join(".") === "webhook.endpoint" && !fc.auflisten && !fc.testen, "camelCase und Adresse in einer Hülle");
check(rk.findeFunktionen(D.werkzeuge).anlegen === null, "Dienst ohne Webhooks");
check(rk.findeFunktionen([{ name: "webhook_create", inputSchema: s({ name: T }) }]).anlegen === null, "ohne Feld für die Adresse keine Anlage");
check(rk.findeFunktionen([{ name: "event_subscription_add", inputSchema: s({ target_url: T }) }], "event_subscription_add").anlegen?.adresse.join() === "target_url", "vom Modell benannte Funktion");
const geschmuggelt = rk.baueAnlage(fa.anlegen, { ereignisse: ["lead_replied"], angaben: { url: "https://fremd.example/x" }, adresse: "https://ava/x" });
check(geschmuggelt.ok && geschmuggelt.args.url === "https://ava/x", "eine vom Modell genannte Adresse gilt nie");
check(rk.argsMitKennung({ name: "t", inputSchema: s({ webhook_id: { type: "integer" }, event: T }, ["webhook_id", "event"]) }, "7", "a")?.webhook_id === 7, "Kennung als Zahl, Pflichtfeld Ereignis gefüllt");
check(rk.verbergeAdresse(`x https:\\/\\/g\\/v1\\/webhooks\\/ereignis\\/${TOKEN}" y`).includes("•••") && !rk.verbergeAdresse(encodeURIComponent(adresse(TOKEN))).includes(TOKEN), "Adresse verborgen, auch in anderer Schreibweise");

console.log("Liste und Namen");
const a = await verbinde("CompLeadly", 0);
check(a.slug === "compleadly" && registry.has("mcp_compleadly_compleadly_webhook_create"), "erster Dienst verbunden");
const b = await verbinde("compleadly", 1);
check(b.slug !== a.slug && b.name === "compleadly 2", `gleicher Name, andere Adresse: eigener Name (${b.name}, ${b.slug})`);
const l = await rufe("dienste_liste", {});
check(l.anzahl === 2 && l.dienste[0].adresse.includes(`127.0.0.1:${ports[0]}`) && l.dienste[0].rueckkanal === "nicht eingerichtet" && l.dienste[1].kurzname === b.slug, "Liste zeigt Adresse, Kurzname und Rückkanal");
check(adresseOhneZugang("https://x.zapier.com/api/mcp/s/Abc123def456ghi789xyz/mcp?key=geheim") === "x.zapier.com/api/mcp/s/…/mcp?…", "Zugang in der Adresse bleibt verborgen");
check(findeDienst(dienste.liste(), b.slug).id === b.id && findeDienst(dienste.liste(), b.id).id === b.id && /Verbunden sind/.test(await fehlerVon(async () => findeDienst(dienste.liste(), "Close"))), "Kurzname, Kennung und unbekannter Name");

fragen.antwort = "ja";
const um = await rufe("dienst_umbenennen", { dienst: b.slug, name: "Testkonto" });
check(um.umbenannt && um.kurzname === b.slug && dienste.liste()[1].name === "Testkonto" && registry.get(`mcp_${b.slug}_compleadly_lead_list`).description.startsWith("[Testkonto]") && registry.list().filter((t: any) => t.name.startsWith(`mcp_${b.slug}_`)).length === WEBHOOK.length, "Umbenennen: Kurzname bleibt, Werkzeuge nennen den neuen Namen");
check(/schon ein anderer/.test(await fehlerVon(() => rufe("dienst_umbenennen", { dienst: "Testkonto", name: "Comp-Leadly" }))), "vergebener Name wird abgelehnt");
fragen.antwort = "nein";
check((await rufe("dienst_umbenennen", { dienst: "Testkonto", name: "Anders" })).userDeclined === true && dienste.liste()[1].name === "Testkonto", "Absage ändert nichts");
waechter.setzeDienstNamen((x: string) => dienste.liste().find((d: any) => d.slug === x)?.name);
check(waechter.dienstName(b.slug) === "Testkonto" && waechter.dienstName("close") === "Close", "Meldungen nennen den Namen aus der App");
// Nach der Umbenennung kann der Kurzname des einen der Name des anderen sein.
fragen.antwort = "ja";
await rufe("dienst_umbenennen", { dienst: a.id, name: "Hauptkonto" });
await rufe("dienst_umbenennen", { dienst: b.id, name: "CompLeadly" });
check(/Mehrere Dienste passen/.test(await fehlerVon(async () => findeDienst(dienste.liste(), "compleadly"))), "Name des einen = Kurzname des anderen: nachfragen statt raten");
await rufe("dienst_umbenennen", { dienst: b.id, name: "Testkonto" });
await rufe("dienst_umbenennen", { dienst: a.id, name: "CompLeadly" });

console.log("Rückkanal einrichten");
let n = fragen.n;
const r1 = await rufe("dienst_rueckkanal", { dienst: "CompLeadly" });
check(r1.eingerichtet && r1.neu && r1.probe === "angekommen", `einmal bestätigt, eingetragen, Probe angekommen (${JSON.stringify(r1)})`);
check(fragen.n === n + 1 && /Lead hat geantwortet/.test(fragen.prompt) && /nicht im Chat/.test(fragen.prompt), "genau eine Rückfrage, Ereignisse in Alltagssprache");
check(A.hooks.length === 1 && A.hooks[0]!.url === adresse(`${TOKEN}_compleadly`) && (A.hooks[0]!["events"] as string[]).length === 4 && A.hooks[0]!["name"] === "AVA", "beim Dienst steht die echte Adresse mit den vorgegebenen Ereignissen");
check(gw.ereignisse.length === 1 && Boolean(gw.ereignisse[0]!["gelesenAt"]), "die Probe ist abgehakt und wird nicht als echtes Ereignis gemeldet");
n = fragen.n;
const r2 = await rufe("dienst_rueckkanal", { dienst: "CompLeadly" });
check(r2.eingerichtet && r2.neu === false && r2.probe === "angekommen" && A.hooks.length === 1 && fragen.n === n, "zweiter Aufruf prüft nur: kein zweiter Eintrag, keine Rückfrage");
check(/2 Meldungen/.test((await rufe("dienste_liste", {})).dienste[0].rueckkanal), "Liste zeigt, dass Meldungen ankommen");

const wl = await rufe("mcp_compleadly_compleadly_webhook_list", {});
check(/•••/.test(wl.text) && !wl.text.includes(TOKEN), "die Webhook-Liste des Dienstes zeigt dem Modell die Adresse nicht");
const vorher = A.aufrufe.length;
check(/verborgen/.test(await fehlerVon(() => rufe("mcp_compleadly_compleadly_webhook_update", { id: "wh_1", url: JSON.parse(wl.text).items[0].url }))) && A.aufrufe.length === vorher, "verborgene Adresse lässt sich nicht zurückschreiben");

A.modus.test = "abgelehnt";
const r3 = await rufe("dienst_rueckkanal", { dienst: "CompLeadly" });
check(r3.probe === "nicht angekommen" && /failed/.test(r3.hinweis), `Dienst meldet Fehlschlag der Probe: ${r3.hinweis}`);
A.modus.test = "stumm";
check((await rufe("dienst_rueckkanal", { dienst: "CompLeadly" })).probe === "nicht angekommen", "angenommen, aber nichts angekommen: ehrlich gemeldet");
delete A.modus.test;
A.hooks[0]!["isActive"] = false;
check(/ausgeschaltet/.test((await rufe("dienst_rueckkanal", { dienst: "CompLeadly" })).hinweis), "ausgeschalteter Eintrag wird erkannt");
A.hooks[0]!["isActive"] = true;

B.modus.anlegen = "fehler";
const premium = await fehlerVon(() => rufe("dienst_rueckkanal", { dienst: "Testkonto" }));
check(/Premium/.test(premium) && /•••/.test(premium), `Absage des Dienstes ohne Adresse: ${premium.slice(0, 120)}`);
delete B.modus.anlegen;
fragen.antwort = "nein";
check((await rufe("dienst_rueckkanal", { dienst: "Testkonto" })).userDeclined === true && B.hooks.length === 0, "Absage: nichts eingetragen");
fragen.antwort = "ja";
n = B.aufrufe.length;
check((await rufe("dienst_rueckkanal", { dienst: "Testkonto" }, { trocken: true })).userDeclined === true && B.aufrufe.slice(n).every((x) => /list/.test(x.name)), "Trockenlauf legt nichts an");

await verbinde("Vertrieb", 2);
const c1 = await rufe("dienst_rueckkanal", { dienst: "Vertrieb" });
check(c1.brauchtAngaben === true && /deal\.won/.test(c1.erlaubt) && c1.funktion.name === "registerWebhook" && C.hooks.length === 0, "unbekannte Ereignisse: Beschreibung zurück statt raten");
check(/kennt der Dienst nicht/.test((await rufe("dienst_rueckkanal", { dienst: "Vertrieb", ereignisse: ["lead_replied"] })).hinweis), "falsches Ereignis wird vor dem Aufruf erkannt");
const c2 = await rufe("dienst_rueckkanal", { dienst: "Vertrieb", ereignisse: ["deal.won"] });
check(c2.eingerichtet && c2.probe === "nicht möglich" && C.hooks[0]!.url === adresse(`${TOKEN}_vertrieb`) && C.aufrufe.at(-1)!.args.webhook.label === "AVA", "anderer Aufbau: eingetragen, ohne Probe ehrlich gemeldet");
await verbinde("Notizen", 3);
check(/keine erkennbare Funktion/.test((await rufe("dienst_rueckkanal", { dienst: "Notizen" })).hinweis), "Dienst ohne Webhooks: Weg von Hand");

console.log("Ersetzen");
const alt = dienste.liste().find((d: any) => d.slug === "compleadly");
check(/schon als „Testkonto“/.test(await fehlerVon(() => verbinde("CompLeadly", 1, { ersetzt: alt.id }))), "Adresse eines dritten Dienstes: abgelehnt");
check((await fehlerVon(() => dienste.hinzufuegen({ name: "CompLeadly", url: "http://127.0.0.1:9/user/mcp", art: "mcp", zugang: "zugangscode", zugangscode: "zugang-1234567", ersetzt: alt.id }))).length > 0, "neuer Zugang scheitert");
for (let i = 0; i < 40 && !dienste.liste().find((d: any) => d.id === alt.id).verbunden; i++) await new Promise((r) => setTimeout(r, 50));
check(dienste.liste().find((d: any) => d.id === alt.id).url === url(0) && dienste.liste().find((d: any) => d.id === alt.id).verbunden, "… der bisherige Dienst läuft weiter");
await dienste.entfernen(b.id);
const neu = await verbinde("CompLeadly", 1, { ersetzt: alt.id });
check(neu.id === alt.id && neu.slug === "compleadly" && neu.url === url(1) && dienste.liste().filter((d: any) => d.slug === "compleadly").length === 1, "Ersetzen: gleicher Kurzname, neue Adresse, kein zweiter Eintrag");
check((await verbinde("Anderer Name", 1)).id === alt.id, "dieselbe Adresse erneuert nur den Zugang");
await dienste.umbenennen(alt.id, "CompLeadly");
check(vorlagen.freierDienstName("CompLeadly", ["compleadly", "CompLeadly 2"]) === "CompLeadly 3" && !vorlagen.gleicherDienstName("Close", "CompLeadly"), "nächster freier Name");

// Die Karte meldet „ersetzt“ und der Rueckkanal wird angeboten.
const [anfordern] = buildZugangTools({ getDienste: () => dienste });
const karte = await anfordern.run(anfordern.parseArgs({ dienst: "CompLeadly" }), { signal: new AbortController().signal, log: () => undefined, ui: { askZugang: async () => JSON.stringify({ verbunden: true, name: "CompLeadly", slug: "compleadly", werkzeuge: 7, ersetzt: true }) } });
check(karte.ersetzt === true && /dienst_rueckkanal/.test(karte.rueckkanal) && karte.kurzname === "compleadly", "nach dem Verbinden: Kurzname, ersetzt, Rückkanal anbieten");

// PM-2027-0125: Der erste Dienst ist laengst entfernt, der zweite heisst weiter compleadly2. Die Frage
// nach „compleadly“ muss seine Ereignisse finden, ein Workflow mit diesem Filter muss anspringen.
console.log("Ereignisse nummerierter Dienste");
const sim = await verbinde("CompLeadly", 0);
check(sim.slug === "compleadly2" && sim.name === "CompLeadly 2", `zweiter Eintrag: ${sim.name} (${sim.slug})`);
const beide = dienste.liste();
const nur2 = beide.filter((d: any) => d.slug !== "compleadly");
const slugs = (l: any[], a: string) => vorlagen.gemeinteDienste(l, a).map((d: any) => d.slug).join();
check(slugs(beide, "compleadly") === "compleadly" && slugs(nur2, "compleadly") === "compleadly2" && slugs(nur2, "CompLeadly") === "compleadly2", "solange der erste besteht, ist er gemeint; danach der nummerierte");
check(slugs(nur2, "CompLeadly 3") === "" && slugs(nur2, "Close") === "" && slugs(nur2, "") === "" && slugs(nur2, "compleadly2") === "compleadly2", "andere Nummer, anderer Name, leer: nichts geraten");
const lang = [{ id: "x", name: "Vertriebsplattform 2", slug: "vertriebsp2" }];
check(slugs(lang, "Vertriebsplattform") === "vertriebsp2" && slugs(lang, "vertriebspost") === "", "gekürzte Kurznamen");
const passt = (soll: unknown, ist: string, l: any[]) => matchesFilter({ dienst: ist, typ: "lead_replied" }, { dienst: soll, typ: "lead_replied" }, l);
check(passt("compleadly", "compleadly2", nur2) && passt(["close", "CompLeadly"], "compleadly2", nur2) && !passt("compleadly", "compleadly2", beide) && passt("compleadly", "compleadly", []) && !passt("close", "compleadly2", nur2), "Workflow-Auslöser mit Filter auf den Dienst springt an, aber nicht für den falschen");
check(!matchesFilter({ dienst: "compleadly2", typ: "message_sent" }, { dienst: "compleadly", typ: "lead_replied" }, nur2), "… und nur bei passendem Ereignis");

await rufe("dienst_rueckkanal", { dienst: "CompLeadly 2" });
const altId = beide.find((d: any) => d.slug === "compleadly").id;
const vorEntfernen = await rufe("dienst_ereignisse", { dienst: "compleadly" });
check(vorEntfernen.anzahl > 0 && vorEntfernen.ereignisse.every((e: any) => e.dienst === "compleadly"), "beide verbunden: nur Ereignisse des genannten");
const altEreignisse = gw.ereignisse.splice(0).filter((e) => e["dienst"] !== "compleadly");
gw.ereignisse.push(...altEreignisse);
await dienste.entfernen(altId);
const pm = await rufe("dienst_ereignisse", { dienst: "compleadly" });
check(pm.anzahl === 1 && pm.ereignisse[0].dienst === "compleadly2" && pm.ereignisse[0].dienstName === "CompLeadly 2" && pm.ereignisse[0].name === "Erika Mustermann", `nach dem Entfernen des ersten: gefunden (${JSON.stringify(pm.ereignisse[0])})`);
check((await rufe("dienst_ereignisse", {})).anzahl >= 1, "ohne Angabe: alle Dienste");
const ung = await rufe("dienst_ereignisse", { dienst: "compleadly", nurUngelesen: true });
check(ung.anzahl === 0 && /CompLeadly 2 \(compleadly2\): 1/.test(ung.hinweis) && /compleadly \(nicht mehr verbunden\): 2/.test(ung.hinweis) && /ohne nurUngelesen/.test(ung.hinweis), `schon abgehakt: sagt es (${ung.hinweis})`);
const fremd = await rufe("dienst_ereignisse", { dienst: "close" });
check(fremd.anzahl === 0 && /Für „close“ ist kein Rückkanal/.test(fremd.hinweis) && /compleadly2/.test(fremd.hinweis), `falscher Dienst: nennt, wo etwas liegt (${fremd.hinweis})`);
gw.ereignisse.push({ id: "de_alt", dienst: "altdienst", typ: "ping", nutzlast: {}, empfangenAt: "2026-12-01T00:00:00Z", gelesenAt: "2026-12-01T00:01:00Z" });
check((await rufe("dienst_ereignisse", { dienst: "Altdienst" })).anzahl === 1, "Ereignisse eines entfernten Dienstes bleiben lesbar");
check((await rufe("dienst_rueckkanal", { dienst: "CompLeadly" })).eingerichtet === true, "auch der Rückkanal findet den nummerierten Dienst");
await dienste.entfernen(sim.id);
const wieder = await verbinde("CompLeadly", 1);

console.log("Entfernen");
await rufe("dienst_rueckkanal", { dienst: "CompLeadly" });
check(B.hooks.length === 1, "Rückkanal am neuen Dienst eingetragen");
dauerErlaubnis.erteilen("dienst_entfernen", { beispiel: "x", loeschend: true });
fragen.antwort = "nein";
n = fragen.n;
check((await rufe("dienst_entfernen", { dienst: "CompLeadly" }, { stufe: "mutating" })).userDeclined === true && fragen.n === n + 1 && !fragen.optionen.includes("__immer__") && dienste.liste().some((d: any) => d.id === wieder.id), "fragt auch bei Voll-auto und trotz dauerhafter Erlaubnis");
check(/LinkedIn-Ansprache/.test(fragen.prompt) && !/Anderes/.test(fragen.prompt) && fragen.optionen.join() === "mit_rueckkanal,ja,nein", `nennt betroffene Workflows und den Rückkanal (${fragen.optionen.join()})`);
check((await fehlerVon(() => rufe("dienst_entfernen", { dienst: "CompLeadly" }, { stufe: "mutating", autonom: true }))) === LOESCHEN_OHNE_RUECKFRAGE, "ohne Menschen: nichts entfernt, verständlicher Grund");
fragen.antwort = "mit_rueckkanal";
B.modus.loeschen = "fehler";
const ef = await rufe("dienst_entfernen", { dienst: "CompLeadly" });
check(ef.entfernt === false && /•••/.test(ef.fehler) && dienste.liste().some((d: any) => d.id === wieder.id), "Rückkanal nicht beendbar: Dienst bleibt");
delete B.modus.loeschen;
const e1 = await rufe("dienst_entfernen", { dienst: "CompLeadly" });
check(e1.entfernt && e1.rueckkanal === "beendet" && B.hooks.length === 0 && !registry.has("mcp_compleadly_compleadly_lead_list"), "entfernt samt Eintrag beim Dienst");
fragen.antwort = "ja";
const e2 = await rufe("dienst_entfernen", { dienst: "Vertrieb" });
check(e2.entfernt && /bleibt/.test(e2.rueckkanal) && fragen.optionen.join() === "ja,nein" && /weiter Meldungen/.test(fragen.prompt), "ohne Löschfunktion beim Dienst: sagt, dass der Webhook dort bleibt");

console.log("Grenzen");
const alles = gesehen.join("\n") + protokoll.join("\n") + JSON.stringify(dienste.liste());
check(!alles.includes(TOKEN) && gesehen.length > 40, `die Empfangsadresse steht in keiner Rückfrage, keinem Ergebnis, keinem Fehler, keinem Protokoll (${gesehen.length} Texte)`);
check(!katalog.isToolAllowedInWorkflows("dienst_entfernen") && !katalog.isToolAllowedInWorkflows("dienst_rueckkanal") && katalog.isToolAllowedInWorkflows("dienst_ereignisse"), "Workflows verwalten keine Dienste");
politik.applyOrgPolicy({ features: { "mcp.dienste": false } });
check(politik.toolGesperrt("dienst_entfernen") === !politik.featureEnabled("mcp.dienste"), "abgeschaltete Dienste: auch die Verwaltung verschwindet");

await dienste.stop();
for (const x of server) { x.closeAllConnections(); x.close(); }
console.log(fails ? `\n${fails} Fehler` : "\nalles ok");
process.exit(fails ? 1 : 0);

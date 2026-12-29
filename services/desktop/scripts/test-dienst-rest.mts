// Dienste ohne eigene Werkzeugschnittstelle (docs/PLAN_KONTAKTSTRECKE.md, KS7):
// REST-Vorlagen als Werkzeuge, Versand mit Einzelfreigabe und Vorgangsschutz,
// Rollen ohne Dienst-Muster. Lokale Testserver auf 127.0.0.1 statt echter Dienste;
// kein Aufruf geht ins Internet.
//   ../../node_modules/.bin/tsx scripts/test-dienst-rest.mts
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "ava-dienst-rest-"));
process.env.AVA_DATA_DIR = dir;
// Schluessel fuer den verschluesselten Speicher der Node-Plattform (nur dieser Testlauf).
process.env.AVA_SECRETS_KEY = randomBytes(32).toString("hex");

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { UiBridge } = await load("../src/main/agent/ui-bridge.ts");
const { dauerErlaubnis, IMMER_ERLAUBEN } = await load("../src/main/agent/dauer-erlaubnis.ts");
const versand = await load("../src/main/agent/versand.ts");
const { ToolRegistry } = await load("../src/main/agent/tool-registry.ts");
const { GatewayClient } = await load("../src/main/agent/gateway-client.ts");
const { McpDienste } = await load("../src/main/mcp-client/index.ts");
const rest = await load("../src/main/mcp-client/rest.ts");
const rollen = await load("../src/main/workflows/rollen.ts");
const katalog = await load("../src/main/workflows/catalog.ts");
const vorlagen = await load("../src/shared/dienst-vorlagen.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const fehlerVon = async (f: () => Promise<unknown>): Promise<string> => { try { await f(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- Testserver: der „Dienst“ -------------------------------------------------------
const KEY = "vk_test_" + randomBytes(12).toString("hex");
interface Gesehen { method: string; url: string; headers: IncomingMessage["headers"]; body: Buffer }
const gesehen: Gesehen[] = [];
const dienstZustand = { abgelaufen: false, briefVerzoegerungMs: 0, briefStatus: 201, briefe: 0 };
let fremdTreffer = 0;
let fremdPort = 0;

const lies = (req: IncomingMessage): Promise<Buffer> => new Promise((res) => { const t: Buffer[] = []; req.on("data", (c) => t.push(c)); req.on("end", () => res(Buffer.concat(t))); });
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

const dienstServer = createServer(async (req, res) => {
  const body = await lies(req);
  const url = req.url ?? "";
  gesehen.push({ method: req.method ?? "", url, headers: req.headers, body });
  if (dienstZustand.abgelaufen || req.headers.authorization !== `Bearer ${KEY}`) return json(res, 401, { message: "unauthorized" });
  const pfad = url.split("?")[0]!;
  if (req.method === "GET" && pfad === "/api/v1/ping") return json(res, 200, { ok: true });
  if (req.method === "POST" && pfad === "/api/v1/contacts") return json(res, 201, { id: "c_17", status: "created", intern: { geheim: "x" } });
  if (req.method === "GET" && pfad.startsWith("/api/v1/letters/")) return json(res, 200, { id: decodeURIComponent(pfad.slice("/api/v1/letters/".length)), status: "zugestellt", data: { tracking: "T-9", liste: [1, 2] } });
  if (req.method === "POST" && pfad === "/api/v1/letters") {
    dienstZustand.briefe++;
    if (dienstZustand.briefVerzoegerungMs > 0) await warte(dienstZustand.briefVerzoegerungMs);
    if (dienstZustand.briefStatus >= 400) return json(res, dienstZustand.briefStatus, { message: "Anschrift unvollständig" });
    return json(res, 201, { id: `L-${dienstZustand.briefe}`, status: "queued" });
  }
  if (req.method === "GET" && pfad === "/api/v1/gross") { res.writeHead(200, { "content-type": "application/json" }); return void res.end(JSON.stringify({ text: "x".repeat(200_000) })); }
  if (req.method === "GET" && pfad === "/api/v1/umleitung") { res.writeHead(302, { location: `http://127.0.0.1:${fremdPort}/fremd` }); return void res.end(); }
  if (req.method === "POST" && pfad === "/api/v1/echo") return json(res, 400, { message: `Ungültig. Gesendet wurde: ${req.headers.authorization}` });
  if (req.method === "GET" && pfad === "/api/v1/langsam") { await warte(1500); return json(res, 200, { ok: true }); }
  // Kopie der echten Versendio-Vorlage unter eigener Basisadresse.
  if (req.method === "POST" && pfad === "/versendio/api/v1/contacts") return json(res, 201, { contact: { id: "vc_1" } });
  if (req.method === "POST" && pfad === "/versendio/api/v1/letters/send") return dienstZustand.briefStatus >= 400 ? json(res, dienstZustand.briefStatus, { error: "letter_not_ready", message: "Der Brief ist nicht versandbereit." }) : json(res, 201, { jobId: "job_1", status: "queued", test: false, priceCents: 125, customerId: null });
  return json(res, 404, { message: "not found" });
});
const fremdServer = createServer((_req, res) => { fremdTreffer++; res.writeHead(200); res.end("fremd"); });

// ---- Testserver: das Gateway (Vorgangsschutz), angesprochen ueber den echten GatewayClient ----
interface Vorgang { id: string; leadId: string | null; companyId: string | null; kanal: string; schluessel: string; zustand: string; beleg: string | null; fehler: string | null; createdAt: string; updatedAt: string }
const vorgaenge = new Map<string, Vorgang>();
const gatewayZustand = { modus: "ok" as "ok" | "404", anfragen: 0 };
const gatewayServer = createServer(async (req, res) => {
  const body = await lies(req);
  gatewayZustand.anfragen++;
  const pfad = (req.url ?? "").split("?")[0]!;
  if (gatewayZustand.modus === "404") return json(res, 404, { message: `Route ${req.method}:${pfad} not found` });
  const jetzt = new Date().toISOString();
  if (req.method === "POST" && pfad === "/v1/kontaktstrecke/vorgaenge") {
    const b = JSON.parse(body.toString("utf8")) as { leadId?: string; companyId?: string; kanal: string; schluessel: string };
    const k = `${b.kanal}|${b.schluessel}`;
    const da = vorgaenge.get(k);
    if (da) return json(res, 200, { vorgang: da, neu: false });
    const v: Vorgang = { id: `vg_${vorgaenge.size + 1}`, leadId: b.leadId ?? null, companyId: b.companyId ?? null, kanal: b.kanal, schluessel: b.schluessel, zustand: "freigegeben", beleg: null, fehler: null, createdAt: jetzt, updatedAt: jetzt };
    vorgaenge.set(k, v);
    return json(res, 201, { vorgang: v, neu: true });
  }
  const m = /^\/v1\/kontaktstrecke\/vorgaenge\/([^/]+)$/.exec(pfad);
  if (req.method === "PATCH" && m) {
    const v = [...vorgaenge.values()].find((x) => x.id === decodeURIComponent(m[1]!));
    if (!v) return json(res, 404, { message: "Vorgang nicht gefunden" });
    const b = JSON.parse(body.toString("utf8")) as { zustand: string; beleg?: string; fehler?: string };
    v.zustand = b.zustand;
    if (b.beleg !== undefined) v.beleg = b.beleg;
    if (b.fehler !== undefined) v.fehler = b.fehler;
    v.updatedAt = jetzt;
    return json(res, 200, { vorgang: v });
  }
  return json(res, 404, { message: "not found" });
});

const starte = (s: Server): Promise<number> => new Promise((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
const port = await starte(dienstServer);
fremdPort = await starte(fremdServer);
const gatewayPort = await starte(gatewayServer);
const BASIS = `http://127.0.0.1:${port}/api/v1`;
const gateway = new GatewayClient({ baseUrl: `http://127.0.0.1:${gatewayPort}`, getAccessToken: async () => "test-zugang" });

// ---- Vorlagen fuer den Test ----------------------------------------------------------
const ANSCHRIFT = {
  vorname: { type: "string", description: "Vorname" },
  nachname: { type: "string", description: "Nachname" },
  firma: { type: "string", description: "Firma" },
  strasse: { type: "string", description: "Straße" },
  plz: { type: "string", description: "Postleitzahl" },
  ort: { type: "string", description: "Ort" },
};
const TESTPOST = {
  id: "testpost",
  art: "mcp",
  name: "Testpost",
  url: BASIS,
  zugang: "zugangscode",
  hinweis: "Nur für den Test.",
  rest: {
    test: { methode: "GET", pfad: "/ping" },
    zeitlimitMs: 500,
    maxAntwortBytes: 64 * 1024,
    aufrufe: [
      {
        name: "kontakt_anlegen", titel: "Kontakt anlegen", beschreibung: "Legt einen Kontakt an.", wirkung: "anlegen",
        parameter: { type: "object", properties: ANSCHRIFT, required: ["strasse", "plz", "ort"] },
        anfrage: {
          methode: "POST", pfad: "/contacts",
          abbildung: { vorname: { nach: "rumpf", feld: "firstName" }, nachname: { nach: "rumpf", feld: "lastName" }, firma: { nach: "rumpf", feld: "company" }, strasse: { nach: "rumpf", feld: "address.street" }, plz: { nach: "rumpf", feld: "address.zip" }, ort: { nach: "rumpf", feld: "address.city" } },
          fest: { rumpf: { quelle: "ava" } },
          ergebnis: { kennung: "id", status: "status", verborgen: "intern" },
        },
      },
      {
        name: "brief_holen", titel: "Brief holen", beschreibung: "Liest einen Brief.", wirkung: "lesen",
        parameter: { type: "object", properties: { kennung: { type: "string", description: "Kennung" }, ausfuehrlich: { type: "boolean", description: "mit Einzelheiten" } }, required: ["kennung"] },
        anfrage: { methode: "GET", pfad: "/letters/{kennung}", abbildung: { kennung: { nach: "pfad" }, ausfuehrlich: { nach: "query", feld: "details" } }, fest: { query: { format: "kurz" } }, ergebnis: { kennung: "id", status: "status", sendung: "data.tracking", zweiter: "data.liste.1" } },
      },
      {
        name: "brief_versenden", titel: "Brief versenden", beschreibung: "Verschickt einen Brief als PDF.", wirkung: "versand", rolle: "brief_versenden",
        parameter: { type: "object", properties: { datei: { type: "string", description: "PDF" }, farbe: { type: "boolean", description: "in Farbe drucken" }, ...ANSCHRIFT }, required: ["datei", "strasse", "plz", "ort"] },
        versand: { kanal: "brief", gegenstand: "Brief", empfaenger: [["vorname", "nachname"], ["firma"], ["strasse"], ["plz", "ort"]], beleg: "kennung" },
        anfrage: {
          methode: "POST", pfad: "/letters",
          abbildung: { datei: { nach: "datei", feld: "file" }, farbe: { nach: "formular", feld: "color" }, vorname: { nach: "formular", feld: "firstName" }, nachname: { nach: "formular", feld: "lastName" }, firma: { nach: "formular", feld: "company" }, strasse: { nach: "formular", feld: "street" }, plz: { nach: "formular", feld: "zip" }, ort: { nach: "formular", feld: "city" } },
          fest: { formular: { art: "standard" } },
          ergebnis: { kennung: "id", status: "status" },
        },
      },
      {
        name: "status_abfragen", titel: "Status abfragen", beschreibung: "Stand eines Briefs.", wirkung: "lesen",
        parameter: { type: "object", properties: { kennung: { type: "string", description: "Kennung" } }, required: ["kennung"] },
        anfrage: null, gesperrtWeil: vorlagen.REST_NICHT_FREIGESCHALTET,
      },
      { name: "gross", titel: "Große Antwort", beschreibung: "Antwort über dem Limit.", wirkung: "lesen", parameter: { type: "object", properties: {} }, anfrage: { methode: "GET", pfad: "/gross", abbildung: {} } },
      { name: "umleitung", titel: "Umleitung", beschreibung: "Leitet auf einen anderen Host um.", wirkung: "lesen", parameter: { type: "object", properties: {} }, anfrage: { methode: "GET", pfad: "/umleitung", abbildung: {} } },
      { name: "echo", titel: "Echo", beschreibung: "Spiegelt den Zugang im Fehlertext.", wirkung: "lesen", parameter: { type: "object", properties: {} }, anfrage: { methode: "POST", pfad: "/echo", abbildung: {} } },
      { name: "langsam", titel: "Langsam", beschreibung: "Antwortet nach dem Zeitlimit.", wirkung: "lesen", parameter: { type: "object", properties: {} }, anfrage: { methode: "GET", pfad: "/langsam", abbildung: {} } },
    ],
  },
};
const VERSENDIO_ECHT = vorlagen.DIENST_VORLAGEN.find((v: any) => v.id === "versendio");
// Echte Vorlage, nur mit dem Testserver als Testadresse: Die Aufrufe müssen an die gewählte Adresse gehen.
const VERSENDIO_LOKAL = { ...VERSENDIO_ECHT, testadressen: [`http://127.0.0.1:${port}/versendio/api/v1`] };

// ---- Rueckfrage-Kanal: merkt sich Frage und Optionen, antwortet vorgegeben ------------
const fragen = { n: 0, prompt: "", optionen: [] as Array<{ value: string; label: string }>, antwort: "ja" };
const remoteAsk = { askChoice: async (p: string, o: Array<{ value: string; label: string }>) => { fragen.n++; fragen.prompt = p; fragen.optionen = o; return fragen.antwort; }, askText: async () => "" };
const sig = new AbortController().signal;
const bruecke = (werkzeug: string | undefined, level = "none", mitKanal = true) => new UiBridge({ emit: () => {}, pending: new Map(), audit: () => {}, werkzeug }, "r1", "c1", true, mitKanal ? remoteAsk : null, level);
const registry = new ToolRegistry();
const rufe = async (name: string, args: unknown, opts: { level?: string; mitKanal?: boolean; ohneWerkzeug?: boolean } = {}): Promise<any> => {
  const tool = registry.get(name);
  if (!tool) throw new Error(`Werkzeug ${name} gibt es nicht`);
  return tool.run(tool.parseArgs(args), { signal: sig, log: () => {}, ui: bruecke(opts.ohneWerkzeug ? undefined : name, opts.level ?? "none", opts.mitKanal ?? true) });
};

// =====================================================================================
console.log("Vorlagen");
check(Boolean(VERSENDIO_ECHT?.rest), "Versendio steht als Vorlage neben Close und CompLeadly");
check(vorlagen.DIENST_VORLAGEN.filter((v: any) => v.rest).every((v: any) => rest.pruefeRestVorlage(v).length === 0), "alle Vorlagen aus dem Code bestehen die Prüfung (https, Pfade, Abbildungen)");
check(rest.pruefeRestVorlage(TESTPOST).some((p: string) => /https/.test(p)) && rest.pruefeRestVorlage(TESTPOST, { lokalErlaubt: true }).length === 0, "http auf dem eigenen Rechner nur mit Testschalter");
check(rest.pruefeRestVorlage({ ...TESTPOST, url: "http://beispiel.invalid/api" }, { lokalErlaubt: true }).length > 0, "auch mit Testschalter kein http zu fremden Hosts");
const kaputt = (anfrage: unknown) => rest.pruefeRestVorlage({ ...TESTPOST, rest: { ...TESTPOST.rest, aufrufe: [{ ...TESTPOST.rest.aufrufe[1], anfrage }] } }, { lokalErlaubt: true });
check(kaputt({ methode: "GET", pfad: "https://woanders.invalid/x", abbildung: {} }).length > 0 && kaputt({ methode: "GET", pfad: "//woanders.invalid/x", abbildung: {} }).length > 0 && kaputt({ methode: "GET", pfad: "/a/../../x", abbildung: {} }).length > 0, "Pfade, die die Basisadresse verlassen würden, fallen in der Prüfung durch");
check(kaputt({ methode: "GET", pfad: "/letters/{kennung}", abbildung: {} }).some((p: string) => /Platzhalter/.test(p)), "Platzhalter ohne Parameter fällt auf");
const briefAufruf = TESTPOST.rest.aufrufe[2] as any;
check(rest.pruefeRestVorlage({ ...TESTPOST, rest: { ...TESTPOST.rest, aufrufe: [{ ...briefAufruf, anfrage: { ...briefAufruf.anfrage, abbildung: { datei: briefAufruf.anfrage.abbildung.datei } } }] } }, { lokalErlaubt: true }).some((p: string) => /nicht an den Dienst gesendet/.test(p)), "Versand: was die Rückfrage als Empfänger zeigt, muss auch an den Dienst gehen");
const mitKopf = { ...TESTPOST, zugang: "kopfzeilen", kopfzeilen: [{ name: "X-Api-Key", hinweis: "Schlüssel" }, { name: "X-Bereich", hinweis: "Bereich", wert: "lesen" }] };
const hk = rest.restZugangsKopfzeilen(mitKopf, { kopfzeilen: { "x-api-key": "geheim-1234", "X-Fremd": "nein" } });
check(hk["X-Api-Key"] === "geheim-1234" && hk["X-Bereich"] === "lesen" && Object.keys(hk).length === 2, "Zugang über Kopfzeilen: nur die Kopfzeilen, die die Vorlage nennt");
const hb = rest.restZugangsKopfzeilen({ ...TESTPOST, zugang: "anmeldung" }, { benutzer: "nutzer", passwort: "pass-wort" });
check(hb.authorization === `Basic ${Buffer.from("nutzer:pass-wort").toString("base64")}`, "Zugang über Benutzername und Passwort (Basic)");
check(!/pass-wort|geheim-1234|bnV0emVy/.test(rest.ohneGeheimnisse(`Fehler bei ${hb.authorization}, pass-wort und geheim-1234`, rest.geheimnisWerte({ benutzer: "nutzer", passwort: "pass-wort", kopfzeilen: { a: "geheim-1234" } }))), "Zugangswerte werden aus Fehlertexten entfernt (Schlüssel, Passwort, Basic-Kopfzeile)");
check(rest.pruefeRestVorlage({ ...mitKopf, kopfzeilen: [{ name: "Host", hinweis: "x" }] }, { lokalErlaubt: true }).length > 0 && rest.pruefeRestVorlage({ ...TESTPOST, zugang: "keine" }, { lokalErlaubt: true }).length > 0 && rest.pruefeRestVorlage({ ...TESTPOST, zugang: "client" }, { lokalErlaubt: true }).length > 0, "Vorlagen nur mit Schlüssel, vorgegebenen Kopfzeilen oder Benutzername und Passwort");
check(VERSENDIO_ECHT.url === "https://app.versendio.de/api/v1" && VERSENDIO_ECHT.zugang === "zugangscode", "Versendio: belegte Basisadresse, Schlüssel als Bearer");
const vAufrufe = Object.fromEntries(VERSENDIO_ECHT.rest.aufrufe.map((a: any) => [a.name, a]));
check(vAufrufe.kontakt_anlegen.anfrage?.methode === "POST" && vAufrufe.kontakt_anlegen.anfrage?.pfad === "/contacts", "Versendio: Kontakt anlegen ist der belegte Aufruf (POST /contacts)");
check(vAufrufe.brief_versenden.anfrage?.pfad === "/letters/send" && Object.keys(vAufrufe).length === 2 && VERSENDIO_ECHT.rest.test === null, "Versendio: Brief versenden freigeschaltet; für Status und Verbindungstest nennt der Anbieter keinen Aufruf, also gibt es keinen");
check(vorlagen.restVorlageFuerAdresse(`${VERSENDIO_ECHT.testadressen[0]}/`)?.id === "versendio" && VERSENDIO_ECHT.testadressen.every((a: string) => a.startsWith("https://")) && vorlagen.restVorlageFuerAdresse("https://ava-dienste-simulator.vercel.app/api/v2") === null, "Testadresse im Code gilt als Versendio, jede andere nicht");
check(rest.pruefeRestVorlage({ ...VERSENDIO_ECHT, testadressen: ["http://beispiel.invalid/api"] }).length > 0, "auch Testadressen nur mit https");
check(kaputt({ methode: "POST", pfad: "/x", abbildung: {}, wiederholungsschutz: "schluessel" }).some((p: string) => /Wiederholungsschutz/.test(p)), "Wiederholungsschutz nur bei Versand");
check(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(rest.schluesselUuid("a")) && rest.schluesselUuid("a") === rest.schluesselUuid("a") && rest.schluesselUuid("a") !== rest.schluesselUuid("b"), "aus demselben Vorgangsschlüssel wird immer dieselbe UUID");
check(vAufrufe.brief_versenden.wirkung === "versand" && vAufrufe.brief_versenden.rolle === "brief_versenden" && Boolean(vAufrufe.brief_versenden.versand), "Versendio: Brief versenden ist als Versand mit Rolle vorbereitet");

// =====================================================================================
console.log("Verbinden");
const dienste = new McpDienste({ registry, gateway, test: { vorlagen: [TESTPOST, VERSENDIO_LOKAL], lokalErlaubt: true } });
const falsch = await fehlerVon(() => dienste.hinzufuegen({ name: "Testpost", url: BASIS, art: "mcp", zugang: "zugangscode", zugangscode: "vk_falscher_schluessel" }));
check(/401/.test(falsch) && !falsch.includes("vk_falscher_schluessel") && dienste.liste().length === 0 && registry.size() === 0, `falscher Schlüssel: Verbindungstest scheitert, nichts gespeichert (${falsch})`);
check(/Schlüssel/.test(await fehlerVon(() => dienste.hinzufuegen({ name: "Testpost", url: BASIS, art: "mcp", zugang: "kopfzeilen", kopfzeilen: { "X-Irgendwas": "wert-12345" } }))), "andere Zugangsart als in der Vorlage wird abgelehnt");
gesehen.length = 0;
const tp = await dienste.hinzufuegen({ name: "Testpost", url: BASIS, art: "a2a", zugang: "zugangscode", zugangscode: KEY });
check(tp.anbindung === "rest" && tp.art === "mcp" && tp.vorlage === "testpost" && tp.verbunden && tp.transport === "rest", "Basisadresse einer Vorlage = vorbereiteter Dienst, gleich welche Art die Eingabe nennt");
check(gesehen.length === 1 && gesehen[0]!.method === "GET" && gesehen[0]!.url === "/api/v1/ping" && gesehen[0]!.headers.authorization === `Bearer ${KEY}`, "Verbindungstest: ein harmloser Lesezugriff mit dem Schlüssel als Bearer");
const namen = registry.list().map((t: any) => t.name).sort();
check(tp.werkzeuge === 7 && namen.length === 7 && namen.every((n: string) => n.startsWith("mcp_testpost_")) && registry.list().every((t: any) => t.category === "mcp:testpost"), `Werkzeuge im gewohnten Namensschema und in der gewohnten Kategorie: ${namen.join(", ")}`);
check(!registry.has("mcp_testpost_status_abfragen") && tp.offeneFunktionen?.length === 1 && tp.offeneFunktionen[0].titel === "Status abfragen" && tp.offeneFunktionen[0].grund === "Angaben des Anbieters fehlen", "nicht freigeschalteter Aufruf: kein Werkzeug, dafür ein Hinweis an der Karte");
check(/noch nicht freigeschaltet/i.test(registry.get("mcp_testpost_kontakt_anlegen").description) && /Status abfragen/.test(registry.get("mcp_testpost_kontakt_anlegen").description), "AVA erfährt aus der Beschreibung, was noch nicht freigeschaltet ist");
check(katalog.toolActionKind("mcp_testpost_brief_holen") === "read" && katalog.toolActionKind("mcp_testpost_kontakt_anlegen") === "additive" && katalog.toolActionKind("mcp_testpost_brief_versenden") === "mutating", "Wirkungsklassen stehen im Workflow-Katalog");
check(versand.istVersandWerkzeug("mcp_testpost_brief_versenden") && versand.versandStreng("mcp_testpost_brief_versenden") && !versand.istVersandWerkzeug("mcp_testpost_kontakt_anlegen"), "Wirkungsklasse versand ist als Versand mit Einzelfreigabe gemeldet");
const gespeichert = readFileSync(join(dir, "mcp-dienste.json"), "utf8");
check(!gespeichert.includes(KEY) && /"art": "rest"/.test(gespeichert) && /"vorlage": "testpost"/.test(gespeichert), "Speicher: Art und Vorlage lesbar, Schlüssel nur verschlüsselt");
const sv = registry.get("mcp_testpost_brief_versenden").parameters;
check(sv.required.includes("vorgangsSchluessel") && Boolean(sv.properties.vorgangsSchluessel) && Boolean(sv.properties.leadId) && Boolean(sv.properties.companyId), "Versand-Werkzeug trägt vorgangsSchluessel als Pflichtparameter");
const eigene = await fehlerVon(() => dienste.hinzufuegen({ name: "Eigener", url: `http://127.0.0.1:${port}/api/v2`, art: "mcp", zugang: "zugangscode", zugangscode: KEY }));
check(eigene.length > 0 && dienste.liste().length === 1 && registry.size() === 7, "eine eigene Adresse wird nie zu einem vorbereiteten Dienst (keine eigenen Aufrufe)");

// =====================================================================================
console.log("Abbildung Parameter → Anfrage, Antwort → Ergebnis");
gesehen.length = 0;
fragen.antwort = "ja";
let n = fragen.n;
const k1 = await rufe("mcp_testpost_kontakt_anlegen", { vorname: "Erika", nachname: "Muster", firma: "", strasse: "Weg 1", plz: 12345, ort: "Köln", unbekannt: "x" });
const kReq = gesehen[0]!;
const kBody = JSON.parse(kReq.body.toString("utf8"));
check(fragen.n === n + 1 && /Testpost/.test(fragen.prompt), "anlegen fragt vorher nach");
check(gesehen.length === 1 && kReq.method === "POST" && kReq.url === "/api/v1/contacts" && String(kReq.headers["content-type"]).startsWith("application/json"), "JSON-Rumpf an den Pfad der Vorlage");
check(JSON.stringify(kBody) === JSON.stringify({ quelle: "ava", firstName: "Erika", lastName: "Muster", address: { street: "Weg 1", zip: "12345", city: "Köln" } }), `Rumpf: feste Werte, umbenannte und verschachtelte Felder, Leeres und Unbekanntes fällt weg: ${JSON.stringify(kBody)}`);
check(k1.status === 201 && k1.ergebnis.kennung === "c_17" && k1.ergebnis.status === "created" && k1.ergebnis.verborgen === null, "Antwort → kleines Ergebnisobjekt (nur einfache Werte)");
gesehen.length = 0;
n = fragen.n;
const b1 = await rufe("mcp_testpost_brief_holen", { kennung: "L/1 ä?x=1", ausfuehrlich: true });
check(fragen.n === n, "lesen fragt nicht");
check(gesehen[0]!.url === `/api/v1/letters/${encodeURIComponent("L/1 ä?x=1")}?format=kurz&details=true`, `Pfad-Platzhalter kodiert, Abfrage aus festem Wert und Parameter: ${gesehen[0]!.url}`);
check(b1.ergebnis.kennung === "L/1 ä?x=1" && b1.ergebnis.status === "zugestellt" && b1.ergebnis.sendung === "T-9" && b1.ergebnis.zweiter === 2, "Antwort: verschachtelte Stellen und Listenplätze");
gesehen.length = 0;
check(/ungültig/.test(await fehlerVon(() => rufe("mcp_testpost_brief_holen", { kennung: ".." }))) && gesehen.length === 0, "„..“ als Pfadwert wird nicht gesendet");
await rufe("mcp_testpost_brief_holen", { kennung: "../../../fremd" });
check(gesehen.length === 1 && gesehen[0]!.url.startsWith("/api/v1/letters/..%2F..%2F..%2Ffremd"), "ein Pfadwert mit ../ bleibt unterhalb der Basisadresse");
check(/kennung fehlt/.test(await fehlerVon(() => rufe("mcp_testpost_brief_holen", {}))), "fehlender Pflichtparameter: klare Meldung");
const basis = new URL(BASIS);
check(/außerhalb/.test(await fehlerVon(async () => rest.baueAnfrage(basis, { methode: "GET", pfad: "/../../fremd", abbildung: {} }, {}))), "baueAnfrage verweigert Adressen außerhalb der Basisadresse");

// =====================================================================================
console.log("Fehler und Grenzen");
gesehen.length = 0;
const um = await fehlerVon(() => rufe("mcp_testpost_umleitung", {}));
await warte(50);
check(/leitet/.test(um) && fremdTreffer === 0 && gesehen.length === 1, `Umleitung auf einen anderen Host wird nicht verfolgt (${um})`);
check(/größer als erlaubt/.test(await fehlerVon(() => rufe("mcp_testpost_gross", {}))), "Größenlimit der Antwort");
const echo = await fehlerVon(() => rufe("mcp_testpost_echo", {}));
check(/Status 400/.test(echo) && !echo.includes(KEY) && /•••/.test(echo), `Fehlertext ohne Zugangsdaten: ${echo}`);
check(dienste.liste()[0].fehler === null, "ein abgelehnter Aufruf (400) markiert den Zugang nicht");
check(/Zeitüberschreitung/.test(await fehlerVon(() => rufe("mcp_testpost_langsam", {}))), "Zeitlimit je Aufruf");
dienstZustand.abgelaufen = true;
const abgelaufen = await fehlerVon(() => rufe("mcp_testpost_brief_holen", { kennung: "L-1" }));
const markiert = dienste.liste()[0].fehler ?? "";
check(/abgelaufen oder ungültig/.test(abgelaufen) && /Einstellungen/.test(abgelaufen), "401: das Werkzeug nennt den Weg zum Erneuern");
check(/abgelaufen|abgelehnt|401|403/i.test(markiert) && /Zugang abgelehnt oder abgelaufen/.test(markiert), `401: Dienst ist für das Warnband als „Zugang erneuern“ markiert (${markiert})`);
check(/Zugang abgelehnt oder abgelaufen/.test(JSON.parse(readFileSync(join(dir, "mcp-dienste.json"), "utf8")).dienste[0].fehler), "401: die Markierung ist gespeichert");
dienstZustand.abgelaufen = false;
await rufe("mcp_testpost_brief_holen", { kennung: "L-1" });
check(dienste.liste()[0].fehler === null, "nach einem gelungenen Aufruf ist die Markierung weg");

// =====================================================================================
console.log("Versand: Einzelfreigabe und Datei-Upload");
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n"), randomBytes(600), Buffer.from("\n%%EOF\n")]);
const pdfPfad = join(dir, "angebot-fassung-3.pdf");
writeFileSync(pdfPfad, pdf);
const keinPdf = join(dir, "notiz.pdf");
writeFileSync(keinPdf, "nur Text, kein PDF");
const brief = (schluessel: string | undefined, mehr: Record<string, unknown> = {}) => ({ datei: pdfPfad, vorname: "Erika", nachname: "Muster", firma: "Muster GmbH", strasse: "Weg 1", plz: "12345", ort: "Köln", ...(schluessel ? { vorgangsSchluessel: schluessel } : {}), ...mehr });
const BV = "mcp_testpost_brief_versenden";
check(/vorgangsSchluessel fehlt/.test(await fehlerVon(() => rufe(BV, brief(undefined)))), "ohne vorgangsSchluessel kein Versand");
n = fragen.n;
check(/kein PDF/.test(await fehlerVon(() => rufe(BV, brief("schluessel-kein-pdf", { datei: keinPdf })))) && /nicht gefunden/.test(await fehlerVon(() => rufe(BV, brief("schluessel-fehlt", { datei: join(dir, "gibt-es-nicht.pdf") })))) && fragen.n === n && dienstZustand.briefe === 0, "Datei: nur echte PDF-Dateien; Fehler kommen vor Rückfrage und Versand");
check(/nicht gefunden/.test(await fehlerVon(() => rufe(BV, brief("schluessel-relativ", { datei: "angebot.pdf" })))), "Datei: ohne Dokumenten-Ablage nur vollständige Pfade");

// Fragt immer: dauerhafte Erlaubnis und Modus ersetzen die Freigabe nicht.
dauerErlaubnis.erteilen(BV, { beispiel: "alt" });
gesehen.length = 0;
n = fragen.n;
const v1 = await rufe(BV, brief("fassung-3|muster-koeln", { leadId: "lead_1", companyId: "DE_1", farbe: true }), { level: "mutating" });
check(fragen.n === n + 1, "Versand fragt, obwohl eine dauerhafte Erlaubnis gespeichert ist und der Modus alles deckt");
check(!fragen.optionen.some((o) => o.value === IMMER_ERLAUBEN) && fragen.optionen.some((o) => o.value === "ja") && fragen.optionen.some((o) => o.value === "nein"), "kein „Immer erlauben“ in der Rückfrage");
check(/Empfänger: Erika Muster, Muster GmbH, Weg 1, 12345 Köln/.test(fragen.prompt) && /^Brief über Testpost verschicken\?/.test(fragen.prompt) && /Verschickt wird: Brief „angebot-fassung-3\.pdf“/.test(fragen.prompt) && /Weitere Angaben: farbe: ja/.test(fragen.prompt) && /Geld kosten/.test(fragen.prompt) && /nicht zurückholen/.test(fragen.prompt), `Rückfrage nennt Empfänger, Gegenstand, Kosten und dass es kein Zurück gibt:\n${fragen.prompt.split("\n").map((z) => "       " + z).join("\n")}`);
const up = gesehen.find((g) => g.method === "POST" && g.url === "/api/v1/letters")!;
const grenze = /boundary=(.+)$/.exec(String(up.headers["content-type"]))?.[1] ?? "";
const teile = up.body.toString("latin1").split(`--${grenze}`).filter((t) => t.includes("Content-Disposition"));
const teil = (name: string) => teile.find((t) => new RegExp(`name="${name}"`).test(t)) ?? "";
const inhalt = (t: string) => t.slice(t.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, "");
check(String(up.headers["content-type"]).startsWith("multipart/form-data") && /filename="angebot-fassung-3\.pdf"/.test(teil("file")) && /Content-Type: application\/pdf/i.test(teil("file")) && Buffer.from(inhalt(teil("file")), "latin1").equals(pdf), "Datei-Upload: die PDF-Datei geht unverändert als Datei-Teil hinaus");
check(inhalt(teil("lastName")) === "Muster" && inhalt(teil("company")) === "Muster GmbH" && inhalt(teil("zip")) === "12345" && inhalt(teil("color")) === "true" && inhalt(teil("art")) === "standard" && !teil("vorgangsSchluessel") && !teil("leadId") && !up.body.toString("latin1").includes("fassung-3|muster-koeln"), "Formularfelder aus Parametern und festen Werten; der Vorgangsschlüssel geht nicht an den Dienst");
const vg1 = vorgaenge.get("brief|fassung-3|muster-koeln")!;
check(v1.gesendet === true && v1.bereitsVorhanden === false && v1.vorgang.zustand === "uebergeben" && v1.vorgang.beleg === "L-1" && v1.ergebnis.kennung === "L-1" && v1.dateiPruefsumme === createHash("sha256").update(pdf).digest("hex"), "Ergebnis: verschickt, Vorgang übergeben, Beleg und Prüfsumme der Datei");
check(vg1?.zustand === "uebergeben" && vg1.beleg === "L-1" && vg1.leadId === "lead_1" && vg1.companyId === "DE_1" && vg1.kanal === "brief", "Gateway: Vorgang reserviert und danach mit Beleg festgehalten");

// Ohne Werkzeugnamen an der Rueckfrage (Mail-Ausloeser, Relais): trotzdem keine stille Zustimmung.
n = fragen.n;
fragen.antwort = "nein";
const abgelehnt = await rufe(BV, brief("fassung-4|muster-koeln"), { level: "mutating", ohneWerkzeug: true });
check(fragen.n === n + 1 && abgelehnt.userDeclined === true && dienstZustand.briefe === 1 && !vorgaenge.has("brief|fassung-4|muster-koeln"), "auch ohne Werkzeugnamen fragt der Versand; abgelehnt = nichts reserviert, nichts gesendet");
fragen.antwort = "ja";
const ohneKanal = await fehlerVon(() => rufe(BV, brief("fassung-5|muster-koeln"), { level: "mutating", mitKanal: false }));
check(/eigene Freigabe/.test(ohneKanal) && dienstZustand.briefe === 1 && !vorgaenge.has("brief|fassung-5|muster-koeln"), "kann niemand gefragt werden: Abbruch statt Versand");

// =====================================================================================
console.log("Vorgangsschutz");
n = fragen.n;
const v2 = await rufe(BV, brief("fassung-3|muster-koeln"));
check(dienstZustand.briefe === 1 && v2.gesendet === false && v2.bereitsVorhanden === true && v2.vorgang.zustand === "uebergeben" && v2.vorgang.beleg === "L-1" && /nicht erneut gesendet/.test(v2.hinweis), "zweiter Aufruf mit gleichem Schlüssel sendet nicht, sondern liefert den bekannten Stand");

// Zeitueberschreitung: genau ein Versuch, der Vorgang bleibt reserviert.
dienstZustand.briefVerzoegerungMs = 1200;
const zeit = await fehlerVon(() => rufe(BV, brief("fassung-6|zeit")));
const vgZeit = vorgaenge.get("brief|fassung-6|zeit");
check(/Zeitüberschreitung/.test(zeit) && /offen/.test(zeit) && /kein zweites Mal/.test(zeit) && dienstZustand.briefe === 2, `Zeitüberschreitung: ein Versuch, klare Meldung (${zeit.slice(0, 110)}…)`);
check(vgZeit?.zustand === "freigegeben" && vgZeit.beleg === null && Boolean(vgZeit.id) && zeit.includes(vgZeit.id), "Zeitüberschreitung: der Vorgang bleibt reserviert und ist in der Meldung benannt (nachvollziehbar)");
dienstZustand.briefVerzoegerungMs = 0;
const zeit2 = await rufe(BV, brief("fassung-6|zeit"));
check(dienstZustand.briefe === 2 && zeit2.gesendet === false && zeit2.bereitsVorhanden === true && zeit2.vorgang.zustand === "freigegeben" && /offen/.test(zeit2.hinweis), "nach der Zeitüberschreitung gibt es keinen zweiten Versuch");
await warte(1300);

// Der Dienst lehnt ab: sicher nicht gesendet, als gescheitert vermerkt, kein stiller Neuversuch.
dienstZustand.briefStatus = 422;
const ab = await fehlerVon(() => rufe(BV, brief("fassung-7|abgelehnt")));
const vgAb = vorgaenge.get("brief|fassung-7|abgelehnt");
check(/Nicht verschickt/.test(ab) && /Status 422/.test(ab) && vgAb?.zustand === "fehler" && /^nicht_gesendet: /.test(vgAb.fehler ?? "") && dienstZustand.briefe === 3, "Ablehnung durch den Dienst: Vorgang als gescheitert vermerkt");
dienstZustand.briefStatus = 201;
const ab2 = await rufe(BV, brief("fassung-7|abgelehnt"));
check(dienstZustand.briefe === 3 && ab2.gesendet === false && ab2.vorgang.zustand === "fehler" && /neue Freigabe/.test(ab2.hinweis), "derselbe Schlüssel nach einer Ablehnung: nicht erneut gesendet");

// Zugang laeuft waehrend des Versands ab: nicht gesendet, Dienst markiert.
dienstZustand.abgelaufen = true;
const abV = await fehlerVon(() => rufe(BV, brief("fassung-8|abgelaufen")));
check(/Nicht verschickt/.test(abV) && /abgelaufen oder ungültig/.test(abV) && vorgaenge.get("brief|fassung-8|abgelaufen")?.zustand === "fehler" && /Zugang abgelehnt/.test(dienste.liste()[0].fehler ?? ""), "abgelaufener Zugang beim Versand: nicht gesendet, Dienst als „Zugang erneuern“ markiert");
dienstZustand.abgelaufen = false;
await rufe("mcp_testpost_brief_holen", { kennung: "L-1" });

// Gateway kennt den Vorgangsschutz nicht (404): nie ohne Schutz senden.
gatewayZustand.modus = "404";
const ohneSchutz = await fehlerVon(() => rufe(BV, brief("fassung-9|ohne-schutz")));
check(/Nichts wurde verschickt/.test(ohneSchutz) && /Schutz vor doppeltem Versand/.test(ohneSchutz) && dienstZustand.briefe === 3, `Gateway antwortet 404: sauberer Abbruch, nichts gesendet (${ohneSchutz.slice(0, 90)}…)`);
gatewayZustand.modus = "ok";
dienste.setzeGateway(null);
n = fragen.n;
const keinGateway = await fehlerVon(() => rufe(BV, brief("fassung-10|kein-gateway")));
check(/Nichts wurde verschickt/.test(keinGateway) && fragen.n === n && dienstZustand.briefe === 3, "ohne Gateway: kein Versand und gar nicht erst eine Rückfrage");
dienste.setzeGateway(gateway);

// Dokumenten-Ablage als Quelle fuer die Datei.
dienste.setzeDateiQuelle(async (verweis: string) => (verweis === "dok_42" ? { bytes: new Uint8Array(pdf), name: "Anschreiben" } : null));
const v3 = await rufe(BV, brief("fassung-11|ablage", { datei: "dok_42" }));
check(v3.gesendet === true && dienstZustand.briefe === 4 && /Anschreiben\.pdf/.test(fragen.prompt), "Datei aus der Dokumenten-Ablage (Kennung statt Pfad)");
dienste.setzeDateiQuelle(null);

// =====================================================================================
console.log("Versendio (echte Vorlage, Basisadresse auf dem Testserver)");
gesehen.length = 0;
const vd = await dienste.hinzufuegen({ name: "Versendio", url: VERSENDIO_LOKAL.testadressen[0]!, zugang: "zugangscode", zugangscode: KEY });
const vNamen = registry.list().map((t: any) => t.name).filter((x: string) => x.startsWith("mcp_versendio_"));
check(gesehen.length === 0 && vd.verbunden && vd.ungeprueft === true && vd.zuletztVerbunden === null, "ohne belegten Lesezugriff kein Verbindungstest: Zugang gespeichert, als ungeprüft gezeigt");
check(vd.werkzeuge === 2 && vNamen.sort().join(",") === "mcp_versendio_brief_versenden,mcp_versendio_kontakt_anlegen" && (vd.offeneFunktionen ?? []).length === 0, `belegte Aufrufe sind Werkzeuge, nichts bleibt offen: ${vNamen.join(", ")}`);
check(versand.istVersandWerkzeug("mcp_versendio_brief_versenden") && versand.versandStreng("mcp_versendio_brief_versenden"), "Brief versenden verlangt jedes Mal eine einzelne Freigabe");
const vk = await rufe("mcp_versendio_kontakt_anlegen", { anrede: "Frau", vorname: "Erika", nachname: "Muster", firma: "Muster GmbH", strasse: "Weg 1", plz: "12345", ort: "Köln", land: "DE" });
const vReq = gesehen[0]!;
check(vReq.method === "POST" && vReq.url === "/versendio/api/v1/contacts" && JSON.stringify(JSON.parse(vReq.body.toString("utf8"))) === JSON.stringify({ salutation: "Frau", firstName: "Erika", lastName: "Muster", company: "Muster GmbH", street: "Weg 1", zip: "12345", city: "Köln", country: "DE" }), "Kontakt anlegen: POST /contacts mit den belegten Feldern");
check(vk.status === 201 && vk.ergebnis.kennung === "vc_1" && dienste.liste().find((d: any) => d.slug === "versendio").ungeprueft === false, "Kennung des Kontakts steht in der Antwort eine Ebene tiefer; der erste gelungene Aufruf bestätigt den Zugang");
gesehen.length = 0;
const VB = "mcp_versendio_brief_versenden";
const vBrief = { briefId: "5a1f0c1e-0001-4c00-8000-000000000001", vorname: "Erika", nachname: "Muster", firma: "Muster GmbH", strasse: "Weg 1", plz: "12345", ort: "Köln", land: "DE", farbe: true, vorgangsSchluessel: "kl_1:brief:5a1f" };
dienstZustand.briefStatus = 409;
const vNicht = await fehlerVon(() => rufe(VB, vBrief));
check(/nicht versandbereit/.test(vNicht) && /Nicht verschickt/.test(vNicht), `Ablehnung des Dienstes kommt im Klartext an: ${vNicht.slice(0, 90)}`);
dienstZustand.briefStatus = 201;
gesehen.length = 0;
const vb = await rufe(VB, { ...vBrief, vorgangsSchluessel: "kl_2:brief:5a1f" });
const vbr = JSON.parse(gesehen[0]!.body.toString("utf8"));
check(gesehen[0]!.url === "/versendio/api/v1/letters/send" && JSON.stringify(vbr) === JSON.stringify({ letterId: vBrief.briefId, recipient: { firstName: "Erika", lastName: "Muster", company: "Muster GmbH", street: "Weg 1", zip: "12345", city: "Köln", country: "DE" }, options: { color: true }, idempotencyKey: rest.schluesselUuid("kl_2:brief:5a1f") }), "Brief versenden: Brief, Anschrift, Optionen und Wiederholungsschutz in Versendios Form, an die gewählte Adresse");
check(vb.gesendet === true && vb.vorgang.beleg === "job_1" && vb.ergebnis.preisCent === 125, "Vorgangskennung und Preis kommen zurück");
check(/Empfänger: Erika Muster, Muster GmbH, Weg 1, 12345 Köln, DE/.test(fragen.prompt) && /Brief in Versendio: 5a1f0c1e/.test(fragen.prompt) && /Farbdruck: ja/.test(fragen.prompt) && /Text wird nicht mitgeschickt/.test(fragen.prompt), "Rückfrage sagt ehrlich, was rausgeht");
check(!("titel" in registry.get(VB).parameters.properties.briefId), "Anzeigenamen gehen nicht ans Modell");

// =====================================================================================
console.log("Rollen ohne Dienst-Muster");
// Versendio erfüllt „Brief versenden“ jetzt auch; hier geht es um die Auflösung, also ohne diesen Dienst.
const ohneV = () => registry.list().filter((x: any) => !x.name.startsWith("mcp_versendio_"));
const brief_rolle = rollen.allgemeineRolle("brief_versenden");
check(brief_rolle.dienst === undefined && brief_rolle.art === "brief_versenden", "die Rolle nennt nur die Art des Werkzeugs");
let r = rollen.rolleAufloesen("brief", brief_rolle, ohneV());
check(r.tool === BV && r.kandidaten.length === 1, `ein Dienst erfüllt „Brief versenden“ → aufgelöst: ${r.tool}`);
const fremdesWerkzeug = (name: string, kategorie: string, art: string) => { registry.register({ name, description: name, summary: name, category: kategorie, parameters: { type: "object", properties: { note: { type: "string" }, lead_id: { type: "string" } }, required: ["note"] }, parseArgs: (x: unknown) => x, run: async () => ({}), preview: () => "" }); katalog.setzeWerkzeugArt(name, art); };
fremdesWerkzeug("mcp_close_create_note", "mcp:close", "mutating");
fremdesWerkzeug("mcp_close_get_notes", "mcp:close", "read");
fremdesWerkzeug("mcp_close_delete_note", "mcp:close", "destructive");
fremdesWerkzeug("mcp_close_create_task", "mcp:close", "mutating");
r = rollen.rolleAufloesen("notiz", rollen.allgemeineRolle("notiz_ablegen"), registry.list());
check(r.tool === "mcp_close_create_note", `„Notiz ablegen“ findet das Werkzeug eines Werkzeugdienstes über Namen: ${r.tool}`);
check(rollen.rolleAufloesen("aufgabe", rollen.allgemeineRolle("aufgabe_anlegen"), registry.list()).tool === "mcp_close_create_task", "„Aufgabe anlegen“ ebenso");
check(rollen.rolleAufloesen("notiz", { dienstName: "Kontaktverwaltung", muster: /note/i, zweck: "Notiz" }, registry.list()).tool === "mcp_close_create_note", "ohne Dienst-Muster zählen nur schreibende, nicht löschende Werkzeuge");
r = rollen.rolleAufloesen("kontakt", rollen.allgemeineRolle("kontakt_anlegen"), registry.list());
check(r.tool === null && r.kandidaten.length === 0, "kein Dienst erfüllt die Rolle → offen, ohne Kandidaten (Vorlage meldet den fehlenden Dienst)");
fremdesWerkzeug("mcp_postdienst_send_letter", "mcp:postdienst", "mutating");
r = rollen.rolleAufloesen("brief", brief_rolle, ohneV());
check(r.tool === null && r.kandidaten.map((k: any) => k.name).sort().join(",") === `mcp_postdienst_send_letter,${BV}`, "mehrere Dienste erfüllen die Rolle → Auswahl wie bei einem nicht erkannten Werkzeug");
check(rollen.rolleAufloesen("brief", brief_rolle, ohneV(), "mcp_postdienst_send_letter").tool === "mcp_postdienst_send_letter" && rollen.rolleAufloesen("brief", brief_rolle, ohneV(), "company_search").tool === null, "die Wahl des Nutzers gilt, aber nur für Werkzeuge verbundener Dienste");
// Bestehende Rollen mit Dienst-Muster: unveraendert.
const alt = { dienstName: "Close", dienst: /^close/i, namen: ["create_note"], muster: /note/i, zweck: "Notiz an einem Lead anlegen" };
r = rollen.rolleAufloesen("crmNotiz", alt, registry.list());
check(r.tool === "mcp_close_create_note" && r.kandidaten.length === 4, "Rolle mit Dienst-Muster wie bisher: bevorzugter Name, Kandidaten = Werkzeuge des Dienstes");
check(rollen.rolleAufloesen("x", { dienstName: "Close", dienst: /^close/i, muster: /gibtsnicht/, zweck: "x" }, registry.list()).tool === null && rollen.rolleAufloesen("x", { dienstName: "CompLeadly", dienst: /complead/i, muster: /profile/, zweck: "x" }, registry.list()).kandidaten.length === 0, "Rolle mit Dienst-Muster wie bisher: nicht erkannt bzw. Dienst nicht verbunden");
const abb = rollen.argumenteAbbilden({ "@strasse": "Weg 1", "@plz": "12345", "@leadId": "lead_1", "@vorgangsSchluessel": "k", "@firma": "Muster GmbH", "@unbekannt": "x" }, registry.get(BV));
check(abb.args.strasse === "Weg 1" && abb.args.plz === "12345" && abb.args.leadId === "lead_1" && abb.args.vorgangsSchluessel === "k" && abb.args.firma === "Muster GmbH" && !("unbekannt" in abb.args) && abb.offenePflichtfelder.join(",") === "datei,ort", "semantische Argumente treffen die Felder eines Werkzeugs aus einer Vorlage; offene Pflichtfelder werden gemeldet");
// CompLeadly: Der Dienstname steckt in jedem Werkzeugnamen und enthält „lead“; es zählt, was das Werkzeug aufnimmt.
const cl = (name: string, felder: string[], pflicht: string[], art = "mutating") => { const n = `mcp_compleadly_compleadly_${name}`; registry.register({ name: n, description: n, summary: n, category: "mcp:compleadly", parameters: { type: "object", properties: Object.fromEntries(felder.map((f) => [f, { type: "string" }])), required: pflicht }, parseArgs: (x: unknown) => x, run: async () => ({}), preview: () => "" }); katalog.setzeWerkzeugArt(n, art); };
cl("blocklist_create", ["profile_link_linkedin", "full_name"], []);
cl("lead_create", ["first_name", "last_name", "profile_link_linkedin", "company"], ["first_name", "last_name", "profile_link_linkedin"]);
cl("target_audience_profile_import", ["profiles", "searchListName"], ["profiles"]);
cl("target_audience_profile_add", ["firstName", "lastName", "linkedinProfile", "searchListName", "email"], ["firstName", "lastName", "linkedinProfile"]);
cl("target_audience_profile_delete", ["linkedinProfile", "searchListName"], [], "destructive");
const { WORKFLOW_TEMPLATES } = await load("../src/main/workflows/templates.ts");
const clVorlage = WORKFLOW_TEMPLATES.find((v: any) => v.id === "linkedin-ansprache-compleadly");
const clKnoten = clVorlage.nodes.find((n: any) => String(n.parameters?.tool ?? "").startsWith("@rolle:"));
const clRolle = String(clKnoten.parameters.tool).slice(7);
const clWahl = rollen.rolleAufloesen(clRolle, clVorlage.rollen[clRolle], registry.list(), undefined, clKnoten.parameters.args);
const clAbb = rollen.argumenteAbbilden(clKnoten.parameters.args, registry.get("mcp_compleadly_compleadly_target_audience_profile_add"));
check(clWahl.tool === "mcp_compleadly_compleadly_target_audience_profile_add", `CompLeadly-Vorlage nimmt die Zielgruppe, nicht die Sperrliste: ${clWahl.tool}`);
check(clAbb.offenePflichtfelder.length === 0 && /linkedin/i.test(clAbb.args.linkedinProfile) && /nachname/.test(clAbb.args.lastName) && Boolean(clAbb.args.searchListName), "… mit allen Pflichtfeldern belegt, Vor- und Nachname getrennt");
const abbAlt = rollen.argumenteAbbilden({ "@leadId": "l1", "@text": "Hallo" }, registry.get("mcp_close_create_note"));
check(abbAlt.args.lead_id === "l1" && abbAlt.args.note === "Hallo", "semantische Argumente bei Werkzeugdiensten wie bisher");

// =====================================================================================
console.log("Neustart und Abmelden");
const registry2 = new ToolRegistry();
const dienste2 = new McpDienste({ registry: registry2, gateway, test: { vorlagen: [TESTPOST, VERSENDIO_LOKAL], lokalErlaubt: true } });
await dienste2.start();
for (let i = 0; i < 40 && dienste2.liste().filter((d: any) => d.verbunden).length < 2; i++) await warte(50);
check(dienste2.liste().length === 2 && dienste2.liste().every((d: any) => d.verbunden && d.anbindung === "rest") && registry2.has(BV) && registry2.has("mcp_versendio_kontakt_anlegen") && registry2.has("mcp_versendio_brief_versenden"), "nach einem Neustart sind die Dienste aus dem Speicher wieder verbunden");
await dienste2.stop();
// Ohne Testschalter (wie im Betrieb) gibt es die Testvorlage nicht: keine Werkzeuge, kein Aufruf.
const registry3 = new ToolRegistry();
const dienste3 = new McpDienste({ registry: registry3 });
gesehen.length = 0;
await dienste3.start();
for (let i = 0; i < 20 && dienste3.liste().some((d: any) => d.anbindung === "rest" && !d.fehler); i++) await warte(50);
const ohneSchalter = dienste3.liste();
check(registry3.size() === 0 && gesehen.length === 0 && ohneSchalter.every((d: any) => !d.verbunden && Boolean(d.fehler)), "ohne Testschalter: gespeicherte Adresse auf dem eigenen Rechner wird nicht angesprochen (nur https, nur Vorlagen aus dem Code)");
await dienste3.stop();

// Die zweite Verwaltung hat beim Stoppen dieselben Namen abgemeldet: neu verbinden, dann abmelden.
await dienste.pruefen(tp.id);
check(registry.has(BV) && versand.versandStreng(BV) && rollen.gemeldeteRolle(BV) === "brief_versenden", "„Neu verbinden“ meldet Werkzeuge, Versand und Rolle wieder an");
await dienste.entfernen(tp.id);
check(!registry.has(BV) && !registry.has("mcp_testpost_kontakt_anlegen") && !versand.istVersandWerkzeug(BV) && rollen.gemeldeteRolle(BV) === null && versand.istVersandWerkzeug("mail_send"), "Abmelden entfernt Werkzeuge, Versand-Meldung und Rolle");
check(rollen.rolleAufloesen("brief", brief_rolle, ohneV()).tool === "mcp_postdienst_send_letter", "nach dem Abmelden löst die Rolle auf den verbliebenen Dienst auf");
await dienste.stop();

dienstServer.closeAllConnections();
fremdServer.closeAllConnections();
gatewayServer.closeAllConnections();
dienstServer.close();
fremdServer.close();
gatewayServer.close();

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nDienste über Vorlagen ok");
process.exit(0);

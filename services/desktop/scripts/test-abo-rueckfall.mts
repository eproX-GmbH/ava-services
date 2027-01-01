// ChatGPT-Abo: Rangfolge der Zugaenge, Rueckfall bei erschoepftem Kontingent, Anzeige des
// wirksamen Modells (src/main/agent/providers/abo-rueckfall.ts, src/shared/modell-zeile.ts).
//   ../../node_modules/.bin/tsx scripts/test-abo-rueckfall.mts
//
// Teil 1 prueft die reine Logik. Teil 2 faehrt den echten Anbieter (AiSdkProvider) gegen
// nachgestellte Antworten von OpenAI: Der Abruf ueber das Abo endet mit „Kontingent
// erschoepft“, derselbe Aufruf muss sofort ueber den Schluessel durchlaufen.
import { MockAgent, setGlobalDispatcher } from "undici";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { AboPause, erkenneAboLimit, openaiZugangsart, mitAboRueckfall, ABO_PAUSE_STUFEN_MIN, ABO_PAUSE_TAKT_MIN, PLAN_LIMIT_TEXT, PLAN_LIMIT_CODE } = await load("../src/main/agent/providers/abo-rueckfall.ts");
const { modellZeile } = await load("../src/shared/modell-zeile.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const MIN = 60_000;

// ---- Teil 1: Logik -----------------------------------------------------------------

console.log("Limit erkennen");
const abo = { kind: "openai", authMode: "subscription" as const };
check(erkenneAboLimit({ ...abo, text: `x {"code":"subscription_sharing_usage_limit_exceeded"}`, status: 429 })?.kontingent === true, "Code von OpenAI: Kontingent erschöpft");
check(erkenneAboLimit({ ...abo, text: `ChatGPT {"error":{"code":"${PLAN_LIMIT_CODE}"}}`, status: 400 })?.kontingent === true, "eigener Code des Abo-Abrufs (Status 400): Kontingent erschöpft");
const takt = erkenneAboLimit({ ...abo, text: `Failed after 5 attempts. Last error: ${PLAN_LIMIT_TEXT}` });
check(takt !== null && takt.kontingent === false, "429 ohne Kontingent-Code: Limit, aber nicht als Kontingent");
check(erkenneAboLimit({ ...abo, text: "x", status: 429 })?.kontingent === false, "nackter Status 429 zählt als Limit");
check(erkenneAboLimit({ kind: "openai", authMode: "api-key", text: "rate limit 429", status: 429 }) === null, "429 des API-Schlüssels ist kein Anlass für den Rückfall");
check(erkenneAboLimit({ kind: "anthropic", authMode: "subscription", text: "429", status: 429 }) === null, "anderer Anbieter: nie");
check(erkenneAboLimit({ ...abo, text: "subscription_sharing_invalid_user", status: 401 }) === null, "abgelaufene Anmeldung ist kein Limit");
check(erkenneAboLimit({ ...abo, text: "Das Modell kennt das Werkzeug nicht", status: 400 }) === null, "anderer Fehler ist kein Limit");
check(erkenneAboLimit({ ...abo, text: `{"code":"${PLAN_LIMIT_CODE}","retry_after_s":1200}` })?.retryAfterS === 1200, "Wartezeit aus der Antwort wird gelesen");

console.log("Pause");
const t0 = 1_800_000_000_000;
const p = new AboPause();
check(!p.aktiv(t0) && p.bis(t0) === null, "anfangs keine Pause");
const b1 = p.melden({ kontingent: true }, t0);
check(b1 === t0 + ABO_PAUSE_STUFEN_MIN[0] * MIN && p.aktiv(t0 + MIN), `erste Meldung: ${ABO_PAUSE_STUFEN_MIN[0]} Minuten`);
check(p.melden({ kontingent: true }, t0 + 5_000) === b1, "zweite Meldung in derselben Pause ändert nichts (gleichzeitige Aufrufe)");
const t1 = b1 + 1;
check(!p.aktiv(t1), "nach Ablauf wird das Abo wieder versucht");
check(p.melden({ kontingent: true }, t1) === t1 + ABO_PAUSE_STUFEN_MIN[1] * MIN, `scheitert der Versuch wieder: ${ABO_PAUSE_STUFEN_MIN[1]} Minuten`);
const t2 = t1 + ABO_PAUSE_STUFEN_MIN[1] * MIN + 1;
check(p.melden({ kontingent: true }, t2) === t2 + ABO_PAUSE_STUFEN_MIN[2] * MIN, `dann ${ABO_PAUSE_STUFEN_MIN[2]} Minuten`);
const t3 = t2 + ABO_PAUSE_STUFEN_MIN[2] * MIN + 1;
check(p.melden({ kontingent: true }, t3) === t3 + ABO_PAUSE_STUFEN_MIN[2] * MIN, "die letzte Stufe bleibt die Obergrenze");
check(p.erfolg() === true && !p.aktiv(t3) && p.erfolg() === false, "Erfolg über das Abo beendet die Pause");
check(p.melden({ kontingent: true }, t3) === t3 + ABO_PAUSE_STUFEN_MIN[0] * MIN, "nach einem Erfolg beginnt die Stufe wieder vorn");
const q = new AboPause();
check(q.melden({ kontingent: false }, t0) === t0 + ABO_PAUSE_TAKT_MIN * MIN, `„zu viele Anfragen“: ${ABO_PAUSE_TAKT_MIN} Minuten`);
check(new AboPause().melden({ kontingent: true, retryAfterS: 1200 }, t0) === t0 + 20 * MIN, "nennt die Antwort eine Wartezeit, gilt sie");
check(new AboPause().melden({ kontingent: true, retryAfterS: 3 }, t0) === t0 + MIN, "Wartezeit mindestens eine Minute");
check(new AboPause().melden({ kontingent: true, retryAfterS: 999_999 }, t0) === t0 + 6 * 60 * MIN, "Wartezeit höchstens sechs Stunden");

console.log("Rangfolge der Zugänge");
const z = (o: Partial<Parameters<typeof openaiZugangsart>[0]>) => openaiZugangsart({ aboVerbunden: false, pausiert: false, rueckfall: false, gesperrt: false, planErlaubt: true, gespeichert: "api-key", ...o });
check(z({ aboVerbunden: true, rueckfall: true }) === "subscription", "Abo verbunden, Schlüssel hinterlegt: das Abo geht vor");
check(z({ aboVerbunden: true, pausiert: true, rueckfall: true }) === "api-key", "Kontingent aufgebraucht und Schlüssel da: der Schlüssel");
check(z({ aboVerbunden: true, pausiert: true, rueckfall: false }) === "subscription", "Kontingent aufgebraucht ohne anderen Zugang: weiter das Abo (mit Meldung)");
check(z({ aboVerbunden: true, gesperrt: true }) === "subscription", "freigegebenes Abo gilt auch unter Anbieter-Sperre");
check(z({ gespeichert: "subscription", gesperrt: true }) === "api-key", "kein nutzbares Abo unter Sperre: Schlüssel");
check(z({ gespeichert: "subscription", planErlaubt: false }) === "api-key", "Abo von der Organisation nicht erlaubt: Schlüssel");
check(z({ gespeichert: "subscription" }) === "subscription" && z({}) === "api-key", "sonst der gespeicherte Modus");

console.log("Aufruf mit Rückfall");
type R = { done: boolean; contentDelta?: string; errorMessage?: string; aboLimit?: { kontingent: boolean } };
const sammle = async (g: AsyncGenerator<any>) => { const a: any[] = []; for await (const f of g) a.push(f); return a; };
{
  let n = 0; const gemeldet: unknown[] = [];
  const versuch = async function* (): AsyncGenerator<R, void, void> {
    n++;
    if (n === 1) { yield { done: true, errorMessage: "Limit", aboLimit: { kontingent: true } }; return; }
    yield { done: false, contentDelta: "Hallo" }; yield { done: true };
  };
  const f = await sammle(mitAboRueckfall(versuch, (l: unknown) => { gemeldet.push(l); return true; }));
  check(n === 2 && f.length === 2 && f[0].contentDelta === "Hallo" && f[1].done && !f[1].errorMessage, "Limit vor der ersten Ausgabe: derselbe Aufruf läuft über den anderen Zugang durch");
  check(gemeldet.length === 1 && f.every((x) => !("aboLimit" in x)), "das Limit wird einmal gemeldet und verlässt den Anbieter nicht");
}
{
  let n = 0;
  const versuch = async function* (): AsyncGenerator<R, void, void> { n++; yield { done: true, errorMessage: "Limit", aboLimit: { kontingent: true } }; };
  const f = await sammle(mitAboRueckfall(versuch, () => false));
  check(n === 1 && f.length === 1 && f[0].errorMessage === "Limit" && !("aboLimit" in f[0]), "kein anderer Zugang: die Meldung bleibt, kein zweiter Versuch");
}
{
  let n = 0; let gemeldet = 0;
  const versuch = async function* (): AsyncGenerator<R, void, void> { n++; yield { done: false, contentDelta: "Teil" }; yield { done: true, errorMessage: "Limit", aboLimit: { kontingent: true } }; };
  const f = await sammle(mitAboRueckfall(versuch, () => { gemeldet++; return true; }));
  check(n === 1 && gemeldet === 1 && f.length === 2 && f[1].errorMessage === "Limit", "Limit mitten in der Antwort: gemeldet, aber nicht wiederholt (sonst stünde der Anfang doppelt da)");
}
{
  let n = 0; let gemeldet = 0;
  const versuch = async function* (): AsyncGenerator<R, void, void> { n++; yield { done: true, errorMessage: "Limit", aboLimit: { kontingent: true } }; };
  const f = await sammle(mitAboRueckfall(versuch, () => { gemeldet++; return true; }));
  check(n === 2 && gemeldet === 1 && f.length === 1 && f[0].errorMessage === "Limit", "der Rückfall selbst wird nicht noch einmal umgeleitet (keine Schleife)");
}
{
  let n = 0;
  const versuch = async function* (): AsyncGenerator<R, void, void> { n++; yield { done: true, errorMessage: "API-Key ungültig" }; };
  const f = await sammle(mitAboRueckfall(versuch, () => { throw new Error("darf nicht gefragt werden"); }));
  check(n === 1 && f[0].errorMessage === "API-Key ungültig", "anderer Fehler: kein Rückfall");
}

console.log("Statuszeile im Chat");
const jetzt = Date.parse("2026-12-16T10:00:00+01:00");
const spaeter = new Date(jetzt + 30 * MIN).toISOString();
const uhr = (() => { const d = new Date(spaeter); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; })();
check(modellZeile({ model: "gpt-6.1-sol", zugang: "schluessel" }, jetzt) === "gpt-6.1-sol", "Schlüssel: wie bisher nur das Modell");
check(modellZeile({ model: "gpt-6.1-sol" }, jetzt) === "gpt-6.1-sol", "ohne Angabe zum Zugang: wie bisher");
check(modellZeile({ model: "gpt-6.1-sol", zugang: "abo", wirksamesModell: "gpt-6.3-astra", wirksamesModellName: "GPT-6.3-Astra" }, jetzt) === "GPT-6.3-Astra · ChatGPT-Abo", "Abo: das Modell des Abos, nicht das des Schlüssels");
check(modellZeile({ model: "gpt-6.1-sol", zugang: "abo", wirksamesModell: null }, jetzt) === "ChatGPT-Abo", "Abo, Modell noch unbekannt: nie das Modell des Schlüssels");
check(modellZeile({ model: "gpt-6.1-sol", zugang: "schluessel", aboPausiertBis: spaeter }, jetzt) === `gpt-6.1-sol · eigener Schlüssel (Abo-Kontingent aufgebraucht, neuer Versuch ${uhr} Uhr)`, "Rückfall: Modell des Schlüssels mit Grund und Uhrzeit");
check(modellZeile({ model: "gpt-6.1-sol", zugang: "organisation", aboPausiertBis: spaeter }, jetzt).includes("Schlüssel der Organisation"), "Rückfall auf die Organisation wird so genannt");
check(modellZeile({ model: "gpt-6.1-sol", zugang: "abo", wirksamesModellName: "GPT-6.3-Astra", aboPausiertBis: spaeter }, jetzt) === "GPT-6.3-Astra · ChatGPT-Abo (Kontingent aufgebraucht)", "Pause ohne anderen Zugang");
check(modellZeile({ model: "gpt-6.1-sol", zugang: "schluessel", aboPausiertBis: new Date(jetzt - MIN).toISOString() }, jetzt) === "gpt-6.1-sol", "abgelaufene Pause wird nicht mehr gezeigt");

// ---- Teil 2: der echte Anbieter gegen nachgestellte Antworten ------------------------

console.log("Anbieter: Abo erschöpft, weiter über den Schlüssel");
const agent = new MockAgent();
agent.disableNetConnect();
setGlobalDispatcher(agent);
const openai = agent.get("https://api.openai.com");
// Abo und Schluessel rufen dieselbe Adresse (Responses API); sie unterscheiden sich am Zugang
// im Kopf der Anfrage. Der Abruf ueber das Abo bekommt `planAntwort`, der ueber den Schluessel
// eine fertige Antwort.
const ABO_TOKEN = "abo-token-0123456789abcdefghijklmnop";
const SCHLUESSEL = "sk-test-schluessel";
let planAufrufe = 0;
let planAnfrage: any = null;
let planAntwort: () => { status: number; body: string; typ?: string } = () => ({ status: 500, body: "{}" });
let schluesselAufrufe: Array<{ modell: string | null }> = [];
const sse = (zeilen: unknown[]) => zeilen.map((z) => `data: ${typeof z === "string" ? z : JSON.stringify(z)}\n\n`).join("");
const antwortStrom = (text: string, ein: number, aus: number) =>
  sse([
    { type: "response.created", response: { id: "resp_1", created_at: 1, model: "m", service_tier: null } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } },
    { type: "response.output_text.delta", item_id: "msg_1", delta: text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1" } },
    { type: "response.completed", response: { incomplete_details: null, usage: { input_tokens: ein, output_tokens: aus } } },
  ]);
openai
  .intercept({ path: "/v1/responses", method: "POST" })
  .reply((o: any) => {
    const kopf = JSON.stringify(o.headers ?? {});
    const strom = { "content-type": "text/event-stream" };
    if (kopf.includes(SCHLUESSEL)) {
      let modell: string | null = null;
      try { modell = JSON.parse(String(o.body ?? "{}")).model ?? null; } catch { /* egal */ }
      schluesselAufrufe.push({ modell });
      return { statusCode: 200, data: antwortStrom("Hallo vom Schlüssel", 7, 3), responseOptions: { headers: strom } };
    }
    if (!kopf.includes(ABO_TOKEN)) return { statusCode: 401, data: JSON.stringify({ error: { message: `unerwarteter Zugang: ${kopf.slice(0, 200)}` } }) };
    planAufrufe++;
    try { planAnfrage = JSON.parse(String(o.body ?? "{}")); } catch { planAnfrage = null; }
    // Wie OpenAI: Ueber das Abo gibt es nur gestreamte Antworten (PM-2027-0130).
    if (planAnfrage?.stream !== true) return { statusCode: 400, data: JSON.stringify({ detail: "Stream must be set to true" }), responseOptions: { headers: { "content-type": "application/json" } } };
    const a = planAntwort();
    return { statusCode: a.status, data: a.body, responseOptions: { headers: { "content-type": a.typ ?? "application/json" } } };
  })
  .persist();

const { AiSdkProvider } = await load("../src/main/agent/providers/ai-sdk-provider.ts");
const stumm = console.error; const stummLog = console.log;
const leise = async <T,>(f: () => Promise<T>): Promise<T> => { console.error = () => {}; const l = console.log; console.log = () => {}; try { return await f(); } finally { console.error = stumm; console.log = l === stummLog ? stummLog : l; } };

function anbieter(o: { rueckfall: boolean }) {
  const stand = { modus: "subscription" as "subscription" | "api-key", limits: [] as any[], erfolge: 0 };
  const a = new AiSdkProvider({
    kind: "openai",
    getModel: () => "gpt-6.1-sol",
    getApiKey: async () => SCHLUESSEL,
    hasStoredKey: () => true,
    onKeyChanged: () => () => {},
    getOpenAIAuthMode: () => stand.modus,
    getOpenAISubscriptionToken: async () => ABO_TOKEN,
    getOpenAISubscriptionRecord: async () => ({ accessToken: ABO_TOKEN, flow: "plan", planModel: "gpt-6.3-astra", scopes: ["chatgpt.tokens.use.direct"] }),
    hasStoredOpenAISubscriptionToken: () => true,
    // Wie der Manager: Pause merken; gibt es einen anderen Zugang, gilt ab jetzt der Schluessel.
    onOpenAIPlanLimit: (l: unknown) => { stand.limits.push(l); if (o.rueckfall) stand.modus = "api-key"; return o.rueckfall; },
    onOpenAIPlanErfolg: () => { stand.erfolge++; },
  });
  return { a, stand };
}
const frage = () => ({ messages: [{ id: "m1", role: "user", content: "Sag Hallo", createdAt: 1 }], signal: new AbortController().signal });
const kontingentAntwort = () => ({ status: 429, body: JSON.stringify({ error: { message: "You have reached your usage limit.", type: "invalid_request_error", code: "subscription_sharing_usage_limit_exceeded" } }) });

{
  planAufrufe = 0; schluesselAufrufe = []; planAntwort = kontingentAntwort;
  const { a, stand } = anbieter({ rueckfall: true });
  const start = Date.now();
  const f = await leise(() => sammle(a.streamChat(frage())));
  const dauer = Date.now() - start;
  const text = f.map((x) => x.contentDelta ?? "").join("");
  const ende = f.at(-1);
  check(text === "Hallo vom Schlüssel" && ende?.done === true && !ende?.errorMessage, `der Aufruf läuft über den Schlüssel durch: „${text}“${ende?.errorMessage ? ` / Fehler: ${ende.errorMessage}` : ""}`);
  check(planAufrufe === 1, `das Abo wird genau einmal versucht, ohne Wiederholungen mit Wartezeit (${planAufrufe} Abrufe, ${dauer} ms)`);
  check(dauer < 5_000, `der Rückfall greift sofort (${dauer} ms)`);
  check(stand.limits.length === 1 && stand.limits[0]?.kontingent === true, "gemeldet als erschöpftes Kontingent");
  check(schluesselAufrufe.length === 1 && schluesselAufrufe[0]!.modell === "gpt-6.1-sol", `mit dem API-Schlüssel und dessen Modell, nicht dem des Abos (${schluesselAufrufe[0]?.modell})`);
  check(ende?.usage?.inputTokens === 7 && ende?.usage?.outputTokens === 3, "der Verbrauch des zweiten Versuchs kommt an");
  check(f.every((x) => !("aboLimit" in x)), "kein internes Merkmal in den Rahmen");
}

console.log("Anbieter: Abo erschöpft, kein anderer Zugang");
{
  planAufrufe = 0; schluesselAufrufe = []; planAntwort = kontingentAntwort;
  const { a, stand } = anbieter({ rueckfall: false });
  const f = await leise(() => sammle(a.streamChat(frage())));
  const ende = f.at(-1);
  check(f.length === 1 && ende?.done === true && String(ende?.errorMessage ?? "").includes("ChatGPT-Abo") && String(ende?.errorMessage ?? "").includes("Nutzungslimit"), `verständliche Meldung statt Rohfehler: ${ende?.errorMessage}`);
  check(planAufrufe === 1 && schluesselAufrufe.length === 0 && stand.limits.length === 1, "ein Versuch, das Limit ist gemeldet, kein Aufruf über einen Schlüssel");
}

console.log("Anbieter: Abo läuft durch");
{
  planAufrufe = 0; schluesselAufrufe = [];
  planAntwort = () => ({ status: 200, typ: "text/event-stream", body: antwortStrom("Hallo vom Abo", 5, 2) });
  const { a, stand } = anbieter({ rueckfall: true });
  const f = await leise(() => sammle(a.streamChat(frage())));
  const text = f.map((x) => x.contentDelta ?? "").join("");
  const ende = f.at(-1);
  check(text === "Hallo vom Abo" && !ende?.errorMessage, `Antwort über das Abo: „${text}“${ende?.errorMessage ? ` / Fehler: ${ende.errorMessage}` : ""}`);
  check(planAufrufe === 1 && schluesselAufrufe.length === 0 && stand.limits.length === 0, "kein Schlüssel im Spiel, solange das Abo trägt");
  check(stand.erfolge === 1, "der Erfolg wird gemeldet (beendet eine Pause)");
}

console.log("Aufruf ohne Streaming (generateText) über das Abo");
{
  const { generateText } = await load("ai");
  const { createOpenAIPlanModel } = await load("../src/main/agent/providers/openai-subscription-model.ts");
  const modell = createOpenAIPlanModel({ model: "gpt-6.3-astra", accessToken: ABO_TOKEN });
  const ruf = (): Promise<any> => leise(() => generateText({ model: modell, system: "Antworte knapp.", prompt: "Sag Hallo", maxRetries: 0 }));
  planAufrufe = 0; planAnfrage = null;
  planAntwort = () => ({ status: 200, typ: "text/event-stream", body: antwortStrom("Hallo vom Abo", 5, 2) });
  const r = await ruf();
  check(planAufrufe === 1 && planAnfrage?.stream === true && planAnfrage?.store === false, "die Anfrage geht gestreamt und ohne Speicherung raus");
  check(r.text === "Hallo vom Abo" && r.finishReason === "stop", `der Text kommt vollständig an: „${r.text}“ (${r.finishReason})`);
  check(r.usage.inputTokens === 5 && r.usage.outputTokens === 2 && r.response.id === "resp_1", "Verbrauch und Kennung der Antwort auch");
  const fehler = async (): Promise<string> => ruf().then(() => "", (e: any) => String(e?.message ?? e));
  planAntwort = () => ({ status: 200, typ: "text/event-stream", body: sse([{ type: "response.created", response: { id: "resp_2", created_at: 1, model: "m", service_tier: null } }, { type: "error", sequence_number: 1, error: { type: "server_error", code: "server_error", message: "Modell überlastet", param: null } }]) });
  const f1 = await fehler();
  check(f1 === "Modell überlastet", `Fehler mitten in der Antwort kommt als Fehler an: ${f1.slice(0, 120)}`);
  planAntwort = () => ({ status: 200, typ: "text/event-stream", body: antwortStrom("halbe Antw", 5, 2).split("\n\n").slice(0, 3).join("\n\n") + "\n\n" });
  const f3 = await fehler();
  check(f3.includes("brach vor dem Ende ab"), `abgebrochene Antwort gilt nicht als fertig: ${f3.slice(0, 120)}`);
  planAntwort = kontingentAntwort;
  const f2 = await fehler();
  check(f2.length > 0, `erschöpftes Kontingent ist ein Fehler, kein leerer Text: ${f2.slice(0, 120)}`);
}

// ---- Teil 3: der Manager (Pause merken, Zugang waehlen, Status) ----------------------

console.log("Manager: Zugang, Status und Schlüsselquelle");
{
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-abo-rueckfall-"));
  // Wegwerf-Schluessel nur fuer diesen Lauf: Die Node-Plattform verschluesselt Geheimnisse damit.
  process.env.AVA_SECRETS_KEY = (await import("node:crypto")).randomBytes(32).toString("base64");
  const { setPlatform } = await load("../src/core/platform.ts");
  const { createNodePlatform } = await load("../src/core/platform-node.ts");
  setPlatform(createNodePlatform());
  const { ProviderConfigStore } = await load("../src/main/agent/providers/store.ts");
  const { LlmProviderManager } = await load("../src/main/agent/providers/manager.ts");
  const store = ProviderConfigStore.shared();
  const supervisor = { getStatus: () => ({ state: "stopped", host: null, errorMessage: null }), on: () => {}, removeListener: () => {} };
  const warten = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // Ausgangslage wie bei Joyce: OpenAI aktiv, API-Schluessel hinterlegt, Abo verbunden mit gewaehltem Modell.
  store.setKey("openai", SCHLUESSEL);
  store.setConfig({ kind: "openai", models: { openai: "gpt-6.1-sol" } });
  store.setOpenAISubscriptionRecord({ accessToken: ABO_TOKEN, refreshToken: "r", expiresAt: Date.now() + 3_600_000, flow: "plan", subject: "u1", email: "nutzer@example.org", scopes: ["chatgpt.tokens.use.direct"], planModel: "gpt-6.3-astra" });
  const m = new LlmProviderManager(supervisor);
  const statusWechsel: any[] = [];
  m.onStatusChanged((s: any) => statusWechsel.push(s));
  await warten(50); // Kurzfassung der Verbindung wird asynchron gelesen

  let s = m.getStatus();
  check(s.zugang === "abo" && s.wirksamesModell === "gpt-6.3-astra" && s.model === "gpt-6.1-sol" && !s.aboPausiertBis, `Abo und Schlüssel hinterlegt: Zugang Abo, wirksames Modell das des Abos (${s.zugang}, ${s.wirksamesModell}; eingestellt ${s.model})`);
  check(m.keySource("openai") === "eigen" && m.openaiUeberAbo() === true, "Schlüsselquelle eigen, Chat über das Abo");
  check(modellZeile(s) === "gpt-6.3-astra · ChatGPT-Abo", `Statuszeile: ${modellZeile(s)}`);

  // Kontingent erschoepft, eigener Schluessel da.
  const vorher = statusWechsel.length;
  const leiseWarn = console.warn; console.warn = () => {};
  const rueckfall = (m as any).aboLimitGemeldet({ kontingent: true });
  console.warn = leiseWarn;
  s = m.getStatus();
  check(rueckfall === true, "Limit gemeldet: es gibt einen anderen Zugang");
  check(s.zugang === "schluessel" && !s.wirksamesModell && typeof s.aboPausiertBis === "string" && s.model === "gpt-6.1-sol", `Status: Schlüssel mit dessen Modell, Pause sichtbar (${s.zugang}, bis ${s.aboPausiertBis})`);
  check(statusWechsel.length === vorher + 1, "der Wechsel wird gemeldet (Statuszeile und Einstellungen ziehen nach)");
  check(m.openaiUeberAbo() === false && m.keySource("openai") === "eigen", "Chat nicht mehr über das Abo, Quelle der eigene Schlüssel");
  const stand = await m.chatgptPlanStand();
  check(stand.verbunden === true && typeof stand.pausiertBis === "string" && stand.ausgewichenAuf === "schluessel", "AVAs Auskunft zum Abo nennt Pause und Ausweichzugang");
  check((m as any).producerUeberAbo() === true, "die Producer bleiben am Abo (sie warten selbst und sollen nicht neu starten)");

  // Der echte Aufruf nimmt jetzt den Schluessel, ohne das Abo anzufassen.
  planAufrufe = 0; schluesselAufrufe = []; planAntwort = kontingentAntwort;
  const f1 = await leise(() => sammle(m.streamChat({ ...frage(), interaktiv: true })));
  check(f1.map((x) => x.contentDelta ?? "").join("") === "Hallo vom Schlüssel" && planAufrufe === 0 && schluesselAufrufe.length === 1, `in der Pause geht der Aufruf direkt über den Schlüssel (${planAufrufe} Abo-Abrufe)`);

  // Ein Aufruf ueber das Abo laeuft durch: Pause vorbei.
  (m as any).aboErfolgGemeldet();
  s = m.getStatus();
  check(s.zugang === "abo" && !s.aboPausiertBis && m.openaiUeberAbo() === true, "nach einem Erfolg über das Abo ist die Pause vorbei");

  // Voller Durchlauf ueber den Manager: Abo meldet das Limit, derselbe Aufruf laeuft ueber den Schluessel.
  planAufrufe = 0; schluesselAufrufe = []; planAntwort = kontingentAntwort;
  console.warn = () => {};
  const f2 = await leise(() => sammle(m.streamChat({ ...frage(), interaktiv: true })));
  console.warn = leiseWarn;
  check(f2.map((x) => x.contentDelta ?? "").join("") === "Hallo vom Schlüssel" && planAufrufe === 1 && schluesselAufrufe.length === 1 && !f2.at(-1)?.errorMessage, "Manager von Ende zu Ende: ein Abo-Abruf, dann die Antwort über den Schlüssel");
  check(m.getStatus().zugang === "schluessel", "danach steht der Status auf dem Schlüssel");
  (m as any).aboErfolgGemeldet();

  // Antworten einordnen (Mail, Rueckkanal der Dienste) laeuft denselben Weg wie der Chat.
  {
    const { verfolgungModell } = await load("../src/main/mail-entwurf/verfolgung/modell.ts");
    const einordnen = verfolgungModell(m);
    planAntwort = () => ({ status: 200, typ: "text/event-stream", body: antwortStrom('{"klasse":"interesse"}', 5, 2) });
    planAufrufe = 0; schluesselAufrufe = [];
    check((await leise(() => einordnen({ system: "Ordne ein.", prompt: "Klingt gut" }))) === '{"klasse":"interesse"}' && planAufrufe === 1 && schluesselAufrufe.length === 0, "Antwort einordnen: über das Abo");
    planAntwort = kontingentAntwort;
    console.warn = () => {};
    const ueberSchluessel = await leise(() => einordnen({ system: "Ordne ein.", prompt: "Klingt gut" }));
    console.warn = leiseWarn;
    check(ueberSchluessel === "Hallo vom Schlüssel", "Antwort einordnen: ist das Kontingent erschöpft, über den Schlüssel");
    (m as any).aboErfolgGemeldet();
    check((await verfolgungModell({ getStatus: () => ({ ready: false, model: null }), streamChat: () => { throw new Error("darf nicht gerufen werden"); } } as any)({ system: "", prompt: "" })) === null, "ohne bereites Modell: kein Aufruf");
  }

  // Ohne eigenen Schluessel und ohne Organisation: kein anderer Zugang.
  store.clearKey("openai");
  console.warn = () => {};
  const ohne = (m as any).aboLimitGemeldet({ kontingent: true });
  console.warn = leiseWarn;
  s = m.getStatus();
  check(ohne === false && s.zugang === "abo" && typeof s.aboPausiertBis === "string", "kein Schlüssel hinterlegt: kein Rückfall, das Abo bleibt der Weg und die Pause ist sichtbar");
  check(modellZeile(s) === "gpt-6.3-astra · ChatGPT-Abo (Kontingent aufgebraucht)", `Statuszeile: ${modellZeile(s)}`);
  const standOhne = await m.chatgptPlanStand();
  check(standOhne.ausgewichenAuf === null && typeof standOhne.pausiertBis === "string", "Auskunft: Pause ohne Ausweichzugang");

  // Schluessel der Organisation als zweiter Rueckfall.
  m.setOrgContext({ providers: { openai: "sk-…org" }, gatewayUrl: "https://gateway.example", getToken: async () => "jwt" });
  s = m.getStatus();
  check(s.zugang === "organisation" && m.keySource("openai") === "organisation", "ohne eigenen Schlüssel, aber mit dem der Organisation: Rückfall dorthin");
  (m as any).aboErfolgGemeldet();
  check(m.getStatus().zugang === "abo" && m.keySource("openai") === "eigen", "ohne Pause geht das Abo auch dem Schlüssel der Organisation vor");

  // Eigener Schluessel UND Organisation: erst der eigene.
  store.setKey("openai", SCHLUESSEL);
  console.warn = () => {};
  (m as any).aboLimitGemeldet({ kontingent: true });
  console.warn = leiseWarn;
  check(m.getStatus().zugang === "schluessel" && m.keySource("openai") === "eigen", "eigener Schlüssel und Organisation: erst der eigene");
  m.dispose();
}

await agent.close();
if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nAbo-Rückfall ok");

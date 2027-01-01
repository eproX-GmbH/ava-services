// Angaben in Workflows (Befund Patrick 2027-01-01, Altersgrenze): Was liefert ein Schritt, gibt es
// das Feld an der Stelle, und wer faellt warum heraus?
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
const load = async (p) => { const m = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { WorkflowRunner } = await load("../src/main/workflows/runner.ts");
const { feldPruefung } = await load("../src/main/workflows/feld-pruefung.ts");
const F = await load("../src/main/workflows/ergebnisfelder.ts");
const { evaluate } = await load("../src/main/workflows/expressions.ts");
const { WORKFLOW_TEMPLATES, templateToDefinition } = await load("../src/main/workflows/templates.ts");
const { nachAltersgrenze } = await load("../src/main/agent/tools/companies.ts");
const { resultToItems } = await load("../src/main/workflows/runner-items.ts");
const { DEFAULT_WORKFLOW_SETTINGS } = await load("../src/shared/workflow-types.ts");

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log("  FAIL", msg); } else console.log("  ok  ", msg); };
const ordner = mkdtempSync(join(tmpdir(), "ava-felder-"));
const datei = join(ordner, "beobachtet.json");
F.setzeBeobachtungsDatei(datei);

const P = (name, alter, geburtsjahr, linkedin = "x") => ({ companyId: "c1", firma: "Muster GmbH", name, rolle: "Geschäftsführer", istOrgan: true, geschaeftsfuehrenderGesellschafter: true, alter, geburtsjahr, linkedin });
const leute = [P("Anna Jung", 49, 1977), P("Bert Alt", 63, 1963), P("Cora Jahrgang", null, 1975), P("Dirk Ohne", null, null)];
const heute = [];
const tool = (name, run) => ({ name, description: name, parameters: { type: "object", properties: {} }, parseArgs: (r) => r, run: async (a, c) => run(a, c), preview: () => name });
const tools = new Map([
  ["company_entscheider", tool("company_entscheider", (a) => {
    const r = nachAltersgrenze(leute, { mindestens: a.alterMindestens, hoechstens: a.alterHoechstens }, new Date(2027, 0, 1));
    return { companyId: "c1", name: "Muster GmbH", stand: {}, personen: r.personen, luecken: {}, hinweise: [], ...(r.ausgelassen.length ? { ausgelassen: r.ausgelassen } : {}) };
  })],
  ["person_recherche", tool("person_recherche", () => ({ stand: "eindeutig", angelegt: true, linkedinUrl: "neu", belege: [], rolle: null, geprueft: "3 Suchen" }))],
  ["heute_vormerken", tool("heute_vormerken", (a) => { heute.push(a.personName); return { eintraege: [{ person: a.personName }], hinweise: [] }; })],
  ["mcp_probe_leads", tool("mcp_probe_leads", () => ({ dienst: "Probe", werkzeug: "leads", text: "", strukturiert: { leads: [{ vorname: "A", score: 3 }], K1101R_HRB_8059: 1 } }))],
]);
const runner = new WorkflowRunner({
  registry: { get: (n) => tools.get(n), list: () => [...tools.values()] },
  store: { saveExecution: () => {}, getState: () => ({ processedKeys: {}, mailsToday: { day: "", count: 0 }, scopeRuns: {} }), saveState: () => {}, pruneExecutions: () => {}, listApprovals: () => [], saveApprovals: () => {} },
  providers: { getStatus: () => ({ ready: false }), getProducerModelOverride: () => undefined },
  getAutonomyLevel: () => "mutating", emit: () => {}, audit: () => {}, getDefinition: () => null, gatewayRequest: async () => ({}), notify: () => {},
});
const n = (name, type, parameters, extra = {}) => ({ id: name, name, type, position: [0, 0], parameters, ...extra });
const kette = (nodes) => Object.fromEntries(nodes.slice(0, -1).map((x, i) => [x.name, { main: [[{ node: nodes[i + 1].name, index: 0 }]] }]));
const def = (nodes) => ({ id: "wf", name: "Probe", version: 1, enabled: true, createdAt: "", updatedAt: "", description: "", variables: {}, trigger: { kind: "manual" }, nodes, connections: kette(nodes), settings: { ...DEFAULT_WORKFLOW_SETTINGS, scope: "none" } });
const ggf = (args = {}) => n("GGF", "tool", { tool: "company_entscheider", args: { companyId: "c1", nur: "ggf", ...args } });
const filter = (c) => n("Alter prüfen", "filter", { condition: `{{ ${c} }}` });
const suche = n("Profil suchen", "tool", { tool: "person_recherche", args: { fullName: "{{ $json.name }}" } }, { confirmed: true });
const aufHeute = n("Heute", "tool", { tool: "heute_vormerken", args: { companyId: "c1", personName: "{{ $json.name }}" } }, { confirmed: true });
const pruefe = (d) => feldPruefung(d, (w, outputPath) => F.ergebnisFelder(w, outputPath ? { outputPath } : {}));
const lauf = async (mitte, g = ggf()) => {
  heute.length = 0;
  const d = def([n("Start", "trigger", {}), g, ...mitte, aufHeute]);
  const ex = await runner.run(d, { trigger: "manual" });
  return { d, ex, heute: [...heute], hinweise: (s) => (ex.nodeRuns[s]?.at(-1)?.hinweise ?? []).join(" | ") };
};

console.log("Ergebnisfelder je Werkzeug");
{
  const e = F.ergebnisFelder("company_entscheider");
  check(e.liste === "personen" && e.vollstaendig && ["name", "alter", "geburtsjahr", "geschaeftsfuehrerSeit", "gesellschafterSeit", "anteilGesamtProzent"].every((f) => f in e.felder), `company_entscheider nennt Alter, Geburtsjahr und Dauer: ${Object.keys(e.felder).length} Felder`);
  // Vertrag mit dem Gateway: Ein dort neues Feld muss hier ankommen.
  const quelle = readFileSync(new URL("../../db-gateway/src/lib/entscheider.ts", import.meta.url), "utf8");
  const block = quelle.slice(quelle.indexOf("export interface EntscheiderPerson {"), quelle.indexOf("\n}", quelle.indexOf("export interface EntscheiderPerson {")));
  const imGateway = [...block.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]).sort();
  check(imGateway.length > 20 && JSON.stringify(imGateway) === JSON.stringify(Object.keys(e.felder).sort()), `Felder wie im Gateway (${imGateway.length}): fehlend ${imGateway.filter((f) => !(f in e.felder))}, zu viel ${Object.keys(e.felder).filter((f) => !imGateway.includes(f))}`);
  const s = F.ergebnisFelder("company_shareholders");
  check(s.liste === null && !("personName" in s.felder) && "ehemaligeGesellschafter" in s.felder, "company_shareholders bleibt ein Eintrag; Ehemalige stehen in einem eigenen Feld");
  check(F.ergebnisFelder("mail_send").vollstaendig === false, "nicht sicher aufgeteilt (mail_send): nicht abschliessend, also nie beanstandet");
  check(F.ergebnisFelder("gibt_es_nicht") === null, "unbekanntes Werkzeug: nichts behaupten");
  const p = F.ergebnisFelder("person_recherche");
  check(p.liste === null && p.vollstaendig && "linkedinUrl" in p.felder && !("alter" in p.felder), "person_recherche: ein Eintrag je Person, ohne Alter");
  const schema = { type: "object", properties: { leads: { type: "array", items: { type: "object", properties: { vorname: { type: "string" } } } } } };
  check("strukturiert.leads[].vorname" in F.ergebnisFelder("mcp_neu_x", { schema }).felder, "Ergebnis-Schema eines verbundenen Dienstes wird gelesen");
  check(/alter: zahl\|null/.test(F.ergebnisText(e)), "Katalogtext nennt das Alter und dass es fehlen kann");
}

console.log("Feldpruefung beim Speichern");
{
  const nachSuche = pruefe(def([n("Start", "trigger", {}), ggf(), suche, filter("$json.alter <= 59"), aufHeute]));
  check(nachSuche.length === 2 && nachSuche[0].node === "Alter prüfen" && nachSuche[0].message.includes("$('GGF').item.json.alter") && nachSuche[1].message.includes("$('GGF').item.json.name"), `nach der Personensuche: nennt den Schritt mit dem Alter: ${nachSuche.map((p) => p.message).join(" // ").slice(0, 400)}`);
  check(pruefe(def([n("Start", "trigger", {}), ggf(), suche, filter("$('GGF').item.json.alter <= 59")])).length === 0, "Zugriff auf den frueheren Schritt: kein Hinweis");
  const geraten = pruefe(def([n("Start", "trigger", {}), ggf(), filter("($json.age ?? 0) <= 59")]));
  check(geraten.length === 1 && /„age“ gibt es hier nicht/.test(geraten[0].message) && /alter/.test(geraten[0].message), "geratenes Feld trotz Ersatzwert erkannt, vorhandene Felder genannt");
  check(pruefe(def([n("Start", "trigger", {}), ggf(), filter("($json.age ?? $json.alter) <= 59"), aufHeute])).length === 0, "Alternative mit vorhandenem Feld: kein Hinweis");
  check(pruefe(def([n("Start", "trigger", {}), ggf(), n("Felder", "transform", { fields: { jung: "{{ $json.alter < 60 }}" } }), filter("$json.jung && $json.alter"), aufHeute])).length === 0, "eigene Felder aus „Felder setzen“ zaehlen");
  check(pruefe(def([n("Start", "trigger", {}), filter("$json.irgendwas > 3"), aufHeute])).length === 0, "nach dem Ausloeser ist nichts sicher: kein Hinweis");
  check(pruefe(def([n("Start", "trigger", {}), n("Dienst", "tool", { tool: "mcp_x_y", args: {} }), filter("$json.irgendwas > 3")])).length === 0, "nach einem unbekannten Dienst: kein Hinweis");
  const ohneTypFehler = WORKFLOW_TEMPLATES.map((t) => [t.id, pruefe(templateToDefinition(t, "wf_sub"))]).filter(([, p]) => p.length > 0);
  check(ohneTypFehler.length === 0, `mitgelieferte Vorlagen ohne Beanstandung: ${JSON.stringify(ohneTypFehler).slice(0, 600)}`);
}

console.log("Im Lauf: niemand faellt still heraus");
{
  const ctx = (json) => ({ json, itemIndex: 0, inputItems: [], nodeOutput: () => undefined, vars: {}, run: { index: 0, executionId: "", workflowName: "", dryRun: false } });
  check(["$json.a <= 59", "$json.a < 1", "$json.a >= 0", "59 > $json.a"].every((c) => evaluate(c, ctx({ a: null })) === false) && evaluate("$json.a <= 59", ctx({ a: 59 })) === true, "ohne Angabe ist kein Groessenvergleich erfuellt");
  const a = await lauf([filter("$json.alter <= 59")]);
  check(a.heute.join() === "Anna Jung", `Filter auf das Alter: nur wer belegt jung genug ist: ${a.heute}`);
  check(/3 von 4 aussortiert \(Bert Alt, Muster GmbH; Cora Jahrgang, Muster GmbH; Dirk Ohne, Muster GmbH\)/.test(a.hinweise("Alter prüfen")) && /Bei 2 Einträgen fehlt die Angabe „alter“ \(Cora Jahrgang, Muster GmbH; Dirk Ohne, Muster GmbH\)/.test(a.ex.summary), `Protokoll und Ergebnis nennen Anzahl, Namen und Angabe: ${a.ex.summary}`);
  const b = await lauf([suche, filter("$('GGF').item.json.alter <= 59")]);
  check(/Dirk Ohne/.test(b.ex.summary), `auch nach der Personensuche mit Namen: ${b.ex.summary}`);
  const c = await lauf([filter("($json.alter ?? 0) <= 59")]);
  check(c.heute.length === 3 && /trotzdem durchgelassen/.test(c.ex.summary), `Ersatzwert: durchgelassen, aber genannt: ${c.ex.summary}`);
  const d = await lauf([filter("$json.istOrgan")]);
  check(d.heute.length === 4 && !/fehlt/.test(d.ex.summary), "alles vorhanden: kein Wort dazu");
  const e = await lauf([], ggf({ alterHoechstens: 59 }));
  check(e.heute.join() === "Anna Jung,Cora Jahrgang", `Altersgrenze am Schritt: Jahrgang 1975 zaehlt mit: ${e.heute}`);
  check(/Bert Alt, Muster GmbH\): Außerhalb der Altersgrenze \(höchstens 59 Jahre\)/.test(e.hinweise("GGF")) && /Dirk Ohne, Muster GmbH\): Ohne Altersangabe/.test(e.ex.summary) && !/Bert Alt/.test(e.ex.summary), `mit Grund; im Ergebnis nur, wem die Angabe fehlt: ${e.ex.summary}`);
}

console.log("Herkunft: jeder Eintrag gehoert zu seiner eigenen Person");
{
  const { Herkunft, personImEintrag } = await load("../src/main/workflows/herkunft.ts");
  const zeigen = n("Zeigen", "transform", { keepOnly: true, fields: { wer: "{{ $('GGF').item.json.name }}", alter: "{{ $('GGF').item.json.alter }}" } });
  const werte = (ex) => (ex.nodeRuns["Zeigen"]?.at(-1)?.output?.[0] ?? []).map((i) => `${i.json.wer}:${i.json.alter}`).join();
  const a = await runner.run(def([n("Start", "trigger", {}), ggf(), suche, zeigen]), { trigger: "manual" });
  check(werte(a) === "Anna Jung:49,Bert Alt:63,Cora Jahrgang:null,Dirk Ohne:null", `Personensuche laeuft fuer jede Person der Firma, nicht nur fuer die erste: ${werte(a)}`);
  const nurAlte = filter("$json.name != 'Anna Jung' && $json.name != 'Cora Jahrgang'");
  const b = await runner.run(def([n("Start", "trigger", {}), ggf(), nurAlte, suche, zeigen]), { trigger: "manual" });
  check(werte(b) === "Bert Alt:63,Dirk Ohne:null", `nach einem Filter verrutscht nichts (vorher: Name und Alter der Nachbarperson): ${werte(b)}`);
  const c = await runner.run(def([n("Start", "trigger", {}), ggf(), suche, { ...nurAlte, name: "Filter 2", parameters: { condition: "{{ $('GGF').item.json.alter == null }}" } }, zeigen]), { trigger: "manual" });
  check(werte(c) === "Cora Jahrgang:null,Dirk Ohne:null", `Filter nach der Suche: ${werte(c)}`);
  const aus = { ...suche, disabled: true };
  const d = await runner.run(def([n("Start", "trigger", {}), ggf(), nurAlte, aus, zeigen]), { trigger: "manual" });
  check(werte(d) === "Bert Alt:63,Dirk Ohne:null", `abgeschalteter Schritt dazwischen: ${werte(d)}`);
  const schleife = { nodes: [n("Start", "trigger", {}), ggf(), nurAlte, n("Schleife", "loop", { batchSize: 1 }), suche, zeigen] };
  const e = await runner.run({ ...def(schleife.nodes), connections: { Start: { main: [[{ node: "GGF", index: 0 }]] }, GGF: { main: [[{ node: "Alter prüfen", index: 0 }]] }, "Alter prüfen": { main: [[{ node: "Schleife", index: 0 }]] }, Schleife: { main: [[{ node: "Profil suchen", index: 0 }], [{ node: "Zeigen", index: 0 }]] }, "Profil suchen": { main: [[{ node: "Schleife", index: 0 }]] } } }, { trigger: "manual" });
  check(werte(e) === "Bert Alt:63,Dirk Ohne:null", `durch eine Schleife hindurch: ${werte(e)}`);
  // Fortgesetzter Lauf: Ausgaben aus dem Speicher, Verweise aus den Positionen.
  const h = new Herkunft();
  const dd = def([n("Start", "trigger", {}), ggf(), nurAlte, suche]);
  const aus2 = new Map([["Start", [[{ json: {} }]]], ["GGF", [leute.map((json) => ({ json, pairedItem: { item: 0 } }))]], ["Alter prüfen", [[1, 3].map((i) => ({ json: leute[i], pairedItem: { item: i } }))]], ["Profil suchen", [[0, 1].map((i) => ({ json: { stand: "x" }, pairedItem: { item: i } }))]]]);
  h.ausGespeichertem(dd, aus2);
  check(aus2.get("Profil suchen")[0].map((it) => h.von("GGF", it)?.json.name).join() === "Bert Alt,Dirk Ohne", "nach einem Neustart fortgesetzt: gleiche Zuordnung");
  check(personImEintrag({ companyId: "c", name: "Muster GmbH" }) === "" && personImEintrag({ companyId: "c", firma: "Muster GmbH", name: "Anna Jung" }) === "Anna Jung" && personImEintrag({ firstName: "A", lastName: "B" }) === "A B", "Person oder Firma im Eintrag");

  // „Schon verarbeitet“ je Person; fruehere Sperren an der Firma gelten weiter.
  let stand = { processedKeys: {}, mailsToday: { day: "", count: 0 }, scopeRuns: {} };
  const r2 = new WorkflowRunner({
    registry: { get: (x) => tools.get(x), list: () => [...tools.values()] },
    store: { saveExecution: () => {}, getState: () => structuredClone(stand), saveState: (_id, z) => { stand = z; }, pruneExecutions: () => {}, listApprovals: () => [], saveApprovals: () => {} },
    providers: { getStatus: () => ({ ready: false }), getProducerModelOverride: () => undefined },
    getAutonomyLevel: () => "mutating", emit: () => {}, audit: () => {}, getDefinition: () => null, gatewayRequest: async () => ({}), notify: () => {},
  });
  const ablauf = def([n("Start", "trigger", {}), ggf({ alterHoechstens: 59 }), suche]);
  await r2.run(ablauf, { trigger: "manual" });
  const alle = def([n("Start", "trigger", {}), ggf(), suche]);
  const zweiter = await r2.run(alle, { trigger: "manual" });
  const pr = zweiter.nodeRuns["Profil suchen"].at(-1);
  check(pr.outputItems[0] === 2 && /2 bereits verarbeitete Einträge übersprungen \(Anna Jung, Muster GmbH; Cora Jahrgang, Muster GmbH\)/.test(pr.error ?? ""), `zweiter Lauf: nur die neuen Personen, die anderen mit Namen genannt: ${pr.outputItems} ${pr.error}`);
  stand = { processedKeys: { "Profil suchen": ["companyId:c1"] }, mailsToday: { day: "", count: 0 }, scopeRuns: {} };
  const alt = (await r2.run(alle, { trigger: "manual" })).nodeRuns["Profil suchen"].at(-1);
  check(alt.outputItems[0] === 0, "Firma aus einem Lauf vor dem Update: bleibt gesperrt, niemand wird doppelt angeschrieben");
}

console.log("Beobachtete Feldnamen (verbundene Dienste)");
{
  const d = def([n("Start", "trigger", {}), n("Dienst", "tool", { tool: "mcp_probe_leads", args: {} })]);
  await runner.run(d, { trigger: "manual" });
  const f = F.ergebnisFelder("mcp_probe_leads");
  check(f && "strukturiert.leads[].vorname" in f.felder && !f.vollstaendig && existsSync(datei), `nach dem ersten Lauf bekannt: ${Object.keys(f?.felder ?? {})}`);
  const roh = readFileSync(datei, "utf8");
  check(!/HRB_8059|"A"|Probe/.test(roh), "gemerkt werden nur Feldnamen, keine Werte und keine Kennungen");
  // Die statische Sicht muss zur Aufteilung im Lauf passen.
  const items = resultToItems({ companyId: "c", stand: null, gesellschafter: [{ personName: "x" }], beteiligungen: [], gelesenListen: ["2020-01-01"], ehemaligeGesellschafter: [{ name: "y" }] }, undefined, 0);
  check(items.length === 1 && Array.isArray(items[0].json.ehemaligeGesellschafter), "company_shareholders im Lauf: ein Eintrag, Ehemalige nie als eigene Eintraege");
}
rmSync(ordner, { recursive: true, force: true });
if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nFelder-Tests ok");
